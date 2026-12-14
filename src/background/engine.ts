import {
  ARCHIVE_RETENTION_MS,
  DEFAULT_SETTINGS,
  DNR_LIMITS,
  DYNAMIC_SCRIPT_IDS,
  MAX_ARCHIVED_PROFILES,
  TAB_BADGE_COLOR_PALETTE,
  TAB_GROUP_COLOR_HEX,
} from '../shared/constants';
import { createTranslator, type MessageKey } from '../shared/i18n';
import type {
  BackgroundToContentPortMessage,
  ContentToBackgroundMessage,
} from '../shared/messages';
import {
  chromeCookieToVirtualCookie,
  matchCookiesForUrl,
  normalizeDomainKey,
} from '../shared/rfc6265';
import type {
  AppSnapshot,
  ArchivedProfileItem,
  CookieTransferRequest,
  CookieTransferResult,
  DnrQuotaStats,
  DomainCookieSummary,
  ExtensionSettings,
  GroupViewItem,
  IsolationProfile,
  LocalStorageEntry,
  SessionRuntimeState,
  TabBadgeMeta,
  TabGroupColor,
  TabIsolationViewItem,
  TransferEndpoint,
  VirtualCookie,
} from '../shared/types';
import { VirtualCookieJarStore } from './cookie-jar';
import { executeCookieTransfer } from './cookie-transfer';
import { DefaultJarGuardian } from './default-guardian';
import { compileGroupDnrRules } from './dnr-compiler';
import {
  normalizeOrigin,
  VirtualLocalStorageStore,
} from './local-storage-jar';
import { KeyedMutex } from './mutex';
import {
  createEmptySessionState,
  loadProfiles,
  loadSessionState,
  loadSettings,
  saveProfiles,
  saveSessionState,
  saveSettings,
} from './storage';

const TAB_GROUP_ID_NONE = -1;

interface ConnectedPortEntry {
  port: chrome.runtime.Port;
  tabId: number;
  frameId: number;
  url: string;
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `prof-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function extractHttpHostname(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return normalizeDomainKey(parsed.hostname);
    }
    return null;
  } catch {
    return null;
  }
}

export class IsolationEngine {
  readonly jarStore = new VirtualCookieJarStore();
  readonly lsStore = new VirtualLocalStorageStore();
  readonly guardian = new DefaultJarGuardian();

  private profiles: Record<string, IsolationProfile> = {};
  private settings: ExtensionSettings = { ...DEFAULT_SETTINGS };
  private sessionState: SessionRuntimeState = createEmptySessionState();
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;

  private readonly mutex = new KeyedMutex();
  private readonly ports = new Map<string, ConnectedPortEntry>();
  private readonly onStateChangedListeners = new Set<() => void>();

  private t(key: MessageKey, params?: Record<string, string | number>): string {
    return createTranslator(this.settings.language)(key, params);
  }

  onStateChanged(listener: () => void): () => void {
    this.onStateChangedListeners.add(listener);
    return () => this.onStateChangedListeners.delete(listener);
  }

  private emitStateChanged(): void {
    for (const listener of this.onStateChangedListeners) {
      try {
        listener();
      } catch {
        // ignore listener errors
      }
    }
  }

  async ensureHydrated(): Promise<void> {
    if (this.hydrated) return;
    if (this.hydratePromise) return this.hydratePromise;

    this.hydratePromise = (async () => {
      const [profiles, settings, sessionState] = await Promise.all([
        loadProfiles(),
        loadSettings(),
        loadSessionState(),
        this.guardian.hydrate(),
      ]);

      this.profiles = profiles;
      this.settings = settings;
      this.sessionState = sessionState;

      // Migrate legacy groupDnrRules -> profileDnrRules seamlessly
      if (
        sessionState.groupDnrRules &&
        Object.keys(sessionState.groupDnrRules).length > 0 &&
        Object.keys(sessionState.profileDnrRules).length === 0
      ) {
        for (const [gidStr, alloc] of Object.entries(sessionState.groupDnrRules)) {
          const profId = sessionState.activeGroupToProfile[gidStr];
          if (profId) {
            sessionState.profileDnrRules[profId] = alloc;
          }
        }
        delete sessionState.groupDnrRules;
      }

      this.hydrated = true;
      await this.reconcileWithBrowserTabs();
    })();

    try {
      await this.hydratePromise;
    } finally {
      this.hydratePromise = null;
    }
  }

  /**
   * Reconciles persisted sessionState with live Chrome tabGroups & tabs
   * (essential after Service Worker wake-up or browser restart).
   */
  async reconcileWithBrowserTabs(): Promise<void> {
    let liveGroups: chrome.tabGroups.TabGroup[] = [];
    let liveTabs: chrome.tabs.Tab[] = [];
    try {
      [liveGroups, liveTabs] = await Promise.all([
        chrome.tabGroups.query({}),
        chrome.tabs.query({}),
      ]);
    } catch {
      return;
    }

    const liveGroupIds = new Set(liveGroups.map((g) => g.id));
    const liveTabIds = new Set(
      liveTabs
        .map((t) => t.id)
        .filter((id): id is number => typeof id === 'number')
    );

    let sessionDirty = false;
    let profilesDirty = false;

    // 1. Clean up stale isolated tab groups that no longer exist
    for (const [groupIdStr, profileId] of Object.entries(
      this.sessionState.activeGroupToProfile
    )) {
      const gid = Number(groupIdStr);
      if (!liveGroupIds.has(gid)) {
        delete this.sessionState.activeGroupToProfile[groupIdStr];
        await this.removeProfileDnrRules(profileId);
        sessionDirty = true;

        const profile = this.profiles[profileId];
        if (profile && profile.status === 'active') {
          await this.archiveOrDeleteProfileUnsafe(profileId);
          profilesDirty = true;
        }
      }
    }

    // 2. Clean up closed single-tab isolated tabs
    const staleTabProfiles = new Set<string>();
    for (const [tabIdStr, profileId] of Object.entries(
      this.sessionState.activeTabToProfile
    )) {
      if (!liveTabIds.has(Number(tabIdStr))) {
        delete this.sessionState.activeTabToProfile[tabIdStr];
        staleTabProfiles.add(profileId);
        sessionDirty = true;
      }
    }

    // If a single-tab profile has no remaining live tabs, archive/delete it
    for (const profileId of staleTabProfiles) {
      const stillReferenced = Object.values(
        this.sessionState.activeTabToProfile
      ).includes(profileId);
      if (!stillReferenced) {
        await this.removeProfileDnrRules(profileId);
        if (this.profiles[profileId]?.status === 'active') {
          await this.archiveOrDeleteProfileUnsafe(profileId);
          profilesDirty = true;
        }
      }
    }

    // 3. Rebuild effective isolatedTabToProfile (priority: single-tab > tab-group > default)
    const rebuiltTabToProfile: Record<string, string> = {};
    const rebuiltTabToGroup: Record<string, number> = {};
    for (const tab of liveTabs) {
      if (tab.id === undefined) continue;
      const tidStr = String(tab.id);
      const singleTabProf = this.sessionState.activeTabToProfile[tidStr];
      if (singleTabProf) {
        rebuiltTabToProfile[tidStr] = singleTabProf;
        continue;
      }
      if (
        tab.groupId !== undefined &&
        tab.groupId !== TAB_GROUP_ID_NONE &&
        this.sessionState.activeGroupToProfile[String(tab.groupId)]
      ) {
        const groupProf =
          this.sessionState.activeGroupToProfile[String(tab.groupId)];
        rebuiltTabToProfile[tidStr] = groupProf;
        rebuiltTabToGroup[tidStr] = tab.groupId;
      }
    }

    if (
      JSON.stringify(this.sessionState.isolatedTabToProfile) !==
        JSON.stringify(rebuiltTabToProfile) ||
      JSON.stringify(this.sessionState.isolatedTabToGroup) !==
        JSON.stringify(rebuiltTabToGroup)
    ) {
      this.sessionState.isolatedTabToProfile = rebuiltTabToProfile;
      this.sessionState.isolatedTabToGroup = rebuiltTabToGroup;
      sessionDirty = true;
    }

    // 4. Archive/delete any 'active' profiles in local storage that are no longer referenced
    //    in sessionState (e.g. after extension disable/re-enable or browser restart clears storage.session)
    const activeProfileIds = this.getActiveProfileIds();
    for (const profile of Object.values(this.profiles)) {
      if (
        profile.status === 'active' &&
        !activeProfileIds.has(profile.profileId)
      ) {
        await this.archiveOrDeleteProfileUnsafe(profile.profileId);
        profilesDirty = true;
      }
    }

    // 5. Reconcile tracked profileDnrRules & Chrome live session rules to purge orphans
    if (await this.reconcileDnrRulesWithChrome()) {
      sessionDirty = true;
    }

    if (profilesDirty) {
      await saveProfiles(this.profiles);
    }
    if (sessionDirty) {
      await saveSessionState(this.sessionState);
    }
    await this.syncDynamicContentScripts();
  }

  private async archiveOrDeleteProfileUnsafe(profileId: string): Promise<void> {
    const profile = this.profiles[profileId];
    if (!profile) return;
    const hasAnyData =
      profile.cookieCount > 0 || (profile.localStorageCount ?? 0) > 0;
    if (this.settings.archiveOnGroupClose && hasAnyData) {
      profile.status = 'archived';
      profile.mode = 'default';
      profile.runtimeGroupId = null;
      profile.runtimeTabId = null;
      profile.windowId = null;
      profile.updatedAt = Date.now();
      await this.enforceArchiveRetention();
    } else {
      delete this.profiles[profileId];
      await Promise.all([
        this.jarStore.deleteJar(profileId),
        this.lsStore.deleteJar(profileId),
      ]);
    }
  }

  private hasAnyActiveIsolation(): boolean {
    return (
      Object.keys(this.sessionState.activeGroupToProfile).length > 0 ||
      Object.keys(this.sessionState.activeTabToProfile).length > 0
    );
  }

  /**
   * Registers document_start MAIN + ISOLATED content scripts ONLY while at least one
   * tab or tab group is isolated (zero scripts registered when nothing is isolated -> REQ-0).
   */
  async syncDynamicContentScripts(): Promise<void> {
    if (!chrome.scripting?.registerContentScripts) return;
    const hasIsolated = this.hasAnyActiveIsolation();
    const ids = [
      DYNAMIC_SCRIPT_IDS.MAIN_HOOK,
      DYNAMIC_SCRIPT_IDS.ISOLATED_BRIDGE,
    ];

    try {
      const existing = await chrome.scripting.getRegisteredContentScripts({ ids });
      if (hasIsolated) {
        if (existing.length === ids.length) return;
        if (existing.length > 0) {
          await chrome.scripting.unregisterContentScripts({
            ids: existing.map((s) => s.id),
          });
        }
        await chrome.scripting.registerContentScripts([
          {
            id: DYNAMIC_SCRIPT_IDS.MAIN_HOOK,
            js: ['content-main-hook.js'],
            matches: ['http://*/*', 'https://*/*'],
            runAt: 'document_start',
            world: 'MAIN',
            allFrames: true,
            persistAcrossSessions: false,
          },
          {
            id: DYNAMIC_SCRIPT_IDS.ISOLATED_BRIDGE,
            js: ['content-bridge.js'],
            matches: ['http://*/*', 'https://*/*'],
            runAt: 'document_start',
            world: 'ISOLATED',
            allFrames: true,
            persistAcrossSessions: false,
          },
        ]);
      } else if (existing.length > 0) {
        await chrome.scripting.unregisterContentScripts({
          ids: existing.map((s) => s.id),
        });
      }
    } catch {
      // Ignore transient scripting registration errors
    }
  }

  async handleBrowserStartup(): Promise<void> {
    await this.ensureHydrated();
    if (this.settings.clearSessionCookiesOnStartup) {
      for (const profile of Object.values(this.profiles)) {
        await this.jarStore.clearSessionCookies(profile.profileId);
        const stats = await this.jarStore.getStats(profile.profileId);
        profile.cookieCount = stats.cookieCount;
        profile.domainCount = stats.domainCount;
      }
      await saveProfiles(this.profiles);
    }
    await this.rebuildAllActiveDnrRules();
  }

  // ==================== Profile & Tab Resolution Helpers ====================

  isTabIsolated(tabId: number): boolean {
    return this.sessionState.isolatedTabToProfile[String(tabId)] !== undefined;
  }

  getEffectiveProfileIdForTab(tabId: number): string | null {
    return this.sessionState.isolatedTabToProfile[String(tabId)] ?? null;
  }

  getSingleTabProfileId(tabId: number): string | null {
    return this.sessionState.activeTabToProfile[String(tabId)] ?? null;
  }

  getProfileIdForGroup(groupId: number): string | null {
    return this.sessionState.activeGroupToProfile[String(groupId)] ?? null;
  }

  getGroupIdForIsolatedTab(tabId: number): number | null {
    const gid = this.sessionState.isolatedTabToGroup[String(tabId)];
    return gid !== undefined ? gid : null;
  }

  getTabBadgeMetaForProfile(profileId: string): TabBadgeMeta | null {
    const profile = this.profiles[profileId];
    if (!profile || profile.scope !== 'tab') return null;
    const color = profile.colorSnapshot || 'blue';
    return {
      index: profile.badgeIndex ?? 1,
      color,
      colorHex: TAB_GROUP_COLOR_HEX[color] || '#1a73e8',
      showTitlePrefix: this.settings.showTabTitlePrefix,
      showFaviconBadge: this.settings.showTabFaviconBadge,
    };
  }

  private async syncActionBadgeForTab(tabId: number): Promise<void> {
    if (!chrome.action?.setBadgeText) return;
    const profileId = this.getEffectiveProfileIdForTab(tabId);
    try {
      if (!profileId) {
        await chrome.action.setBadgeText({ tabId, text: '' });
        return;
      }
      const profile = this.profiles[profileId];
      if (!profile) {
        await chrome.action.setBadgeText({ tabId, text: '' });
        return;
      }
      const hex = TAB_GROUP_COLOR_HEX[profile.colorSnapshot] || '#1a73e8';
      const text =
        profile.scope === 'tab' ? `#${profile.badgeIndex ?? 1}` : 'G';
      await chrome.action.setBadgeText({ tabId, text });
      if (chrome.action.setBadgeBackgroundColor) {
        await chrome.action.setBadgeBackgroundColor({ tabId, color: hex });
      }
    } catch {
      // tab may have closed
    }
  }

  private getActiveProfileIds(): Set<string> {
    return new Set<string>([
      ...Object.values(this.sessionState.activeGroupToProfile),
      ...Object.values(this.sessionState.activeTabToProfile),
    ]);
  }

  private isProfileActiveInSession(profileId: string): boolean {
    const profile = this.profiles[profileId];
    if (!profile || profile.status !== 'active') return false;
    return this.getActiveProfileIds().has(profileId);
  }

  private getSafeProfileToken(profileId: string): string {
    return profileId.replace(/[^a-zA-Z0-9_-]/g, '');
  }

  private extractRuleProfileToken(
    rule: chrome.declarativeNetRequest.Rule
  ): string | null {
    const headers = rule.action?.responseHeaders;
    if (!headers) return null;
    for (const h of headers) {
      if (h.header.toLowerCase() !== 'server-timing' || !h.value) continue;
      const match = /^tgci;desc="([^"]+)"/.exec(h.value);
      if (match) return match[1];
    }
    return null;
  }

  private hasActiveProfileWithToken(
    activeProfileIds: ReadonlySet<string>,
    token: string
  ): boolean {
    for (const pid of activeProfileIds) {
      if (this.getSafeProfileToken(pid) === token) {
        return true;
      }
    }
    return false;
  }

  private allocateBaseStripRuleId(
    profileId: string,
    extraUsedIds?: ReadonlySet<number>
  ): number {
    const used = new Set<number>(extraUsedIds);
    for (const [pid, alloc] of Object.entries(
      this.sessionState.profileDnrRules
    )) {
      if (pid === profileId) continue;
      used.add(alloc.baseStripRuleId);
    }
    const existing = this.sessionState.profileDnrRules[profileId];
    if (
      existing?.baseStripRuleId &&
      existing.baseStripRuleId >= DNR_LIMITS.BASE_STRIP_RULE_MIN &&
      existing.baseStripRuleId <= DNR_LIMITS.BASE_STRIP_RULE_MAX &&
      !used.has(existing.baseStripRuleId)
    ) {
      return existing.baseStripRuleId;
    }
    for (
      let id = DNR_LIMITS.BASE_STRIP_RULE_MIN;
      id <= DNR_LIMITS.BASE_STRIP_RULE_MAX;
      id++
    ) {
      if (!used.has(id)) {
        return id;
      }
    }
    throw new Error(this.t('err.maxSessions'));
  }

  private createInjectRuleAllocator(
    excludeProfileId: string,
    extraUsedIds?: ReadonlySet<number>
  ): () => number | null {
    const used = new Set<number>(extraUsedIds);
    for (const [profId, alloc] of Object.entries(
      this.sessionState.profileDnrRules
    )) {
      if (profId === excludeProfileId) continue;
      for (const id of alloc.injectRuleIds) {
        used.add(id);
      }
    }
    let cursor = DNR_LIMITS.INJECT_RULE_MIN;
    return () => {
      while (cursor <= DNR_LIMITS.INJECT_RULE_MAX && used.has(cursor)) {
        cursor++;
      }
      if (cursor > DNR_LIMITS.INJECT_RULE_MAX) {
        return null;
      }
      const allocated = cursor++;
      used.add(allocated);
      return allocated;
    };
  }

  private async getGroupTabs(groupId: number): Promise<chrome.tabs.Tab[]> {
    try {
      return await chrome.tabs.query({ groupId });
    } catch {
      return [];
    }
  }

  /**
   * Returns all live tabIds currently bound to a given active profileId.
   * For a group profile, excludes tabs overridden by single-tab isolation.
   */
  private async getTabIdsForProfile(profileId: string): Promise<number[]> {
    const profile = this.profiles[profileId];
    if (!profile) return [];

    if (profile.scope === 'tab') {
      const ids: number[] = [];
      for (const [tidStr, pid] of Object.entries(
        this.sessionState.activeTabToProfile
      )) {
        if (pid === profileId) ids.push(Number(tidStr));
      }
      return ids;
    }

    // Group profile
    const gid = profile.runtimeGroupId;
    if (gid === null) return [];
    const tabs = await this.getGroupTabs(gid);
    return tabs
      .map((t) => t.id)
      .filter(
        (id): id is number =>
          typeof id === 'number' &&
          id >= 0 &&
          this.sessionState.activeTabToProfile[String(id)] === undefined
      );
  }

  private async getDefaultStoreId(): Promise<string | undefined> {
    try {
      const stores = await chrome.cookies.getAllCookieStores();
      if (stores.length === 0) return undefined;
      const normal = stores.find((s) => s.id === '0');
      return normal ? normal.id : stores[0].id;
    } catch {
      return undefined;
    }
  }

  // ==================== DNR Session Rules (Profile-Centric) ====================

  private async reconcileDnrRulesWithChrome(): Promise<boolean> {
    return this.mutex.runExclusive('dnr:global', async () => {
      const activeProfileIds = this.getActiveProfileIds();
      let dirty = false;

      const trackedActiveRuleIds = new Set<number>();
      const orphanRuleIds = new Set<number>();
      let allActiveProfilesTracked = true;

      for (const [pid, alloc] of Object.entries(
        this.sessionState.profileDnrRules
      )) {
        if (!activeProfileIds.has(pid)) {
          orphanRuleIds.add(alloc.baseStripRuleId);
          for (const id of alloc.injectRuleIds) {
            orphanRuleIds.add(id);
          }
          delete this.sessionState.profileDnrRules[pid];
          dirty = true;
        }
      }

      for (const pid of activeProfileIds) {
        const alloc = this.sessionState.profileDnrRules[pid];
        if (!alloc) {
          allActiveProfilesTracked = false;
          continue;
        }
        trackedActiveRuleIds.add(alloc.baseStripRuleId);
        for (const id of alloc.injectRuleIds) {
          trackedActiveRuleIds.add(id);
        }
      }

      const liveRules = await chrome.declarativeNetRequest
        .getSessionRules()
        .catch(() => null);

      if (liveRules) {
        for (const rule of liveRules) {
          if (trackedActiveRuleIds.has(rule.id)) continue;
          if (activeProfileIds.size === 0 || allActiveProfilesTracked) {
            orphanRuleIds.add(rule.id);
          } else {
            const ownerToken = this.extractRuleProfileToken(rule);
            if (
              ownerToken &&
              !this.hasActiveProfileWithToken(activeProfileIds, ownerToken)
            ) {
              orphanRuleIds.add(rule.id);
            }
          }
        }
      }

      // Never remove a rule currently claimed by an active tracked profile
      for (const id of trackedActiveRuleIds) {
        orphanRuleIds.delete(id);
      }

      if (orphanRuleIds.size > 0) {
        try {
          await chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: Array.from(orphanRuleIds),
          });
        } catch {
          // ignore if already removed
        }
      }

      return dirty;
    });
  }

  private async removeProfileDnrRulesLocked(profileId: string): Promise<void> {
    const activeProfileIds = this.getActiveProfileIds();
    const otherTrackedRuleIds = new Set<number>();
    for (const pid of activeProfileIds) {
      if (pid === profileId) continue;
      const alloc = this.sessionState.profileDnrRules[pid];
      if (!alloc) continue;
      otherTrackedRuleIds.add(alloc.baseStripRuleId);
      for (const id of alloc.injectRuleIds) {
        otherTrackedRuleIds.add(id);
      }
    }

    const removeIds = new Set<number>();
    const alloc = this.sessionState.profileDnrRules[profileId];
    if (alloc) {
      if (!otherTrackedRuleIds.has(alloc.baseStripRuleId)) {
        removeIds.add(alloc.baseStripRuleId);
      }
      for (const id of alloc.injectRuleIds) {
        if (!otherTrackedRuleIds.has(id)) {
          removeIds.add(id);
        }
      }
    }

    const safeToken = this.getSafeProfileToken(profileId);
    const liveRules = await chrome.declarativeNetRequest
      .getSessionRules()
      .catch(() => null);
    if (liveRules) {
      for (const rule of liveRules) {
        if (otherTrackedRuleIds.has(rule.id)) continue;
        if (this.extractRuleProfileToken(rule) === safeToken) {
          removeIds.add(rule.id);
        }
      }
    }

    if (removeIds.size > 0) {
      try {
        await chrome.declarativeNetRequest.updateSessionRules({
          removeRuleIds: Array.from(removeIds),
        });
      } catch {
        // ignore if already removed
      }
    }
    delete this.sessionState.profileDnrRules[profileId];
  }

  private async removeProfileDnrRules(profileId: string): Promise<void> {
    await this.mutex.runExclusive('dnr:global', async () => {
      await this.removeProfileDnrRulesLocked(profileId);
    });
  }

  async rebuildProfileDnrRules(profileId: string): Promise<void> {
    await this.ensureHydrated();
    await this.mutex.runExclusive('dnr:global', async () => {
      if (!this.isProfileActiveInSession(profileId)) {
        await this.removeProfileDnrRulesLocked(profileId);
        await saveSessionState(this.sessionState);
        return;
      }

      const [initialTabIds, cookies, liveRules] = await Promise.all([
        this.getTabIdsForProfile(profileId),
        this.jarStore.getAllCookies(profileId),
        chrome.declarativeNetRequest.getSessionRules().catch(() => null),
      ]);

      // Re-validate after awaits in case the tab/group was closed or disabled mid-flight
      if (!this.isProfileActiveInSession(profileId)) {
        await this.removeProfileDnrRulesLocked(profileId);
        await saveSessionState(this.sessionState);
        return;
      }

      const profile = this.profiles[profileId];
      const tabIds =
        profile?.scope === 'tab'
          ? await this.getTabIdsForProfile(profileId)
          : initialTabIds;

      if (tabIds.length === 0) {
        await this.removeProfileDnrRulesLocked(profileId);
        await saveSessionState(this.sessionState);
        return;
      }

      const activeProfileIds = this.getActiveProfileIds();

      // Purge stale profileDnrRules entries belonging to non-active profiles
      const staleProfileRuleIds: number[] = [];
      for (const [pid, alloc] of Object.entries(
        this.sessionState.profileDnrRules
      )) {
        if (!activeProfileIds.has(pid)) {
          staleProfileRuleIds.push(alloc.baseStripRuleId, ...alloc.injectRuleIds);
          delete this.sessionState.profileDnrRules[pid];
        }
      }

      // Collect all rule IDs owned by OTHER active profiles
      const otherTrackedRuleIds = new Set<number>();
      let allOtherActiveProfilesTracked = true;
      for (const pid of activeProfileIds) {
        if (pid === profileId) continue;
        const alloc = this.sessionState.profileDnrRules[pid];
        if (!alloc) {
          allOtherActiveProfilesTracked = false;
          continue;
        }
        otherTrackedRuleIds.add(alloc.baseStripRuleId);
        for (const id of alloc.injectRuleIds) {
          otherTrackedRuleIds.add(id);
        }
      }

      // Schedule removal of this profile's previous rules + stale profiles' rules
      const oldAlloc = this.sessionState.profileDnrRules[profileId];
      const oldRuleIds: number[] = oldAlloc
        ? [oldAlloc.baseStripRuleId, ...oldAlloc.injectRuleIds]
        : [];
      const removeRuleIdSet = new Set<number>();
      for (const id of [...oldRuleIds, ...staleProfileRuleIds]) {
        if (!otherTrackedRuleIds.has(id)) {
          removeRuleIdSet.add(id);
        }
      }

      // Cross-check Chrome's live session rules so untracked/orphaned IDs can NEVER collide
      const liveReservedIds = new Set<number>();
      const safeToken = this.getSafeProfileToken(profileId);
      if (liveRules) {
        for (const rule of liveRules) {
          if (otherTrackedRuleIds.has(rule.id)) {
            liveReservedIds.add(rule.id);
            continue;
          }
          if (removeRuleIdSet.has(rule.id)) {
            continue;
          }
          const ruleOwnerToken = this.extractRuleProfileToken(rule);
          if (ruleOwnerToken && ruleOwnerToken === safeToken) {
            removeRuleIdSet.add(rule.id);
          } else if (
            ruleOwnerToken &&
            !this.hasActiveProfileWithToken(activeProfileIds, ruleOwnerToken)
          ) {
            removeRuleIdSet.add(rule.id);
          } else if (allOtherActiveProfilesTracked) {
            removeRuleIdSet.add(rule.id);
          } else {
            liveReservedIds.add(rule.id);
          }
        }
      }

      const baseStripRuleId = this.allocateBaseStripRuleId(
        profileId,
        liveReservedIds
      );
      const allocateInjectRuleId = this.createInjectRuleAllocator(
        profileId,
        liveReservedIds
      );

      const perProfileBudget = Math.max(
        40,
        Math.floor(
          DNR_LIMITS.SOFT_RULE_BUDGET / Math.max(1, activeProfileIds.size)
        )
      );

      const tabBadge = this.getTabBadgeMetaForProfile(profileId);

      const compiled = compileGroupDnrRules({
        profileId,
        tabBadge: tabBadge
          ? {
              index: tabBadge.index,
              colorHex: tabBadge.colorHex,
              showTitlePrefix: tabBadge.showTitlePrefix,
              showFaviconBadge: tabBadge.showFaviconBadge,
            }
          : null,
        baseStripRuleId,
        allocateInjectRuleId,
        tabIds,
        cookies,
        maxInjectRules: perProfileBudget,
      });

      const removeRuleIds = Array.from(removeRuleIdSet);

      try {
        await chrome.declarativeNetRequest.updateSessionRules({
          removeRuleIds,
          addRules: compiled.rules,
        });
        this.sessionState.profileDnrRules[profileId] = {
          baseStripRuleId: compiled.baseStripRuleId,
          injectRuleIds: compiled.injectRuleIds,
        };
      } catch (err) {
        console.error(
          '[TGCI] updateSessionRules failed for profile',
          profileId,
          err
        );
        if (compiled.rules.length > 0) {
          try {
            const fallbackLive = await chrome.declarativeNetRequest
              .getSessionRules()
              .catch(() => []);
            const fallbackUsed = new Set<number>(otherTrackedRuleIds);
            for (const r of fallbackLive) {
              if (!removeRuleIdSet.has(r.id)) {
                fallbackUsed.add(r.id);
              }
            }
            const fallbackId = fallbackUsed.has(compiled.baseStripRuleId)
              ? this.allocateBaseStripRuleId(profileId, fallbackUsed)
              : compiled.baseStripRuleId;
            const fallbackBaseRule: chrome.declarativeNetRequest.Rule = {
              ...compiled.rules[0],
              id: fallbackId,
            };
            await chrome.declarativeNetRequest.updateSessionRules({
              removeRuleIds,
              addRules: [fallbackBaseRule],
            });
            this.sessionState.profileDnrRules[profileId] = {
              baseStripRuleId: fallbackBaseRule.id,
              injectRuleIds: [],
            };
          } catch (fallbackErr) {
            console.error(
              '[TGCI] Fallback base strip rule update failed for profile',
              profileId,
              fallbackErr
            );
          }
        }
      }
      await saveSessionState(this.sessionState);
    });
  }

  /** Backward-compatible helper for group callers */
  async rebuildGroupDnrRules(groupId: number): Promise<void> {
    const profileId = this.getProfileIdForGroup(groupId);
    if (profileId) {
      await this.rebuildProfileDnrRules(profileId);
    }
  }

  async rebuildAllActiveDnrRules(): Promise<void> {
    await this.ensureHydrated();
    const activeProfileIds = new Set<string>([
      ...Object.values(this.sessionState.activeGroupToProfile),
      ...Object.values(this.sessionState.activeTabToProfile),
    ]);
    for (const pid of activeProfileIds) {
      await this.rebuildProfileDnrRules(pid);
    }
  }

  // ==================== Single-Tab Isolation Operations ====================

  async enableTabIsolation(params: {
    tabId: number;
    color?: TabGroupColor;
    reloadTab?: boolean;
    restoreProfileId?: string;
  }): Promise<{
    profileId: string;
    tabId: number;
    badgeIndex: number;
    color: TabGroupColor;
  }> {
    await this.ensureHydrated();
    const {
      tabId,
      reloadTab = this.settings.autoReloadOnEnableIsolation,
      restoreProfileId,
    } = params;

    return this.mutex.runExclusive(`tab:${tabId}`, async () => {
      const existingSingleProfId = this.getSingleTabProfileId(tabId);
      if (existingSingleProfId && !restoreProfileId) {
        const prof = this.profiles[existingSingleProfId];
        return {
          profileId: existingSingleProfId,
          tabId,
          badgeIndex: prof?.badgeIndex ?? 1,
          color: prof?.colorSnapshot ?? 'blue',
        };
      }

      const tab = await chrome.tabs.get(tabId);
      const now = Date.now();
      const prevGroupProfId =
        tab.groupId !== undefined && tab.groupId !== TAB_GROUP_ID_NONE
          ? this.getProfileIdForGroup(tab.groupId)
          : null;

      let profileId: string;
      let badgeIndex: number;
      let color: TabGroupColor;

      if (restoreProfileId && this.profiles[restoreProfileId]) {
        profileId = restoreProfileId;
        const prof = this.profiles[profileId];
        badgeIndex = prof.badgeIndex ?? this.sessionState.nextTabBadgeIndex++;
        color =
          params.color ??
          prof.colorSnapshot ??
          TAB_BADGE_COLOR_PALETTE[(badgeIndex - 1) % TAB_BADGE_COLOR_PALETTE.length];
        prof.scope = 'tab';
        prof.runtimeTabId = tabId;
        prof.runtimeGroupId = null;
        prof.windowId = tab.windowId;
        prof.badgeIndex = badgeIndex;
        prof.colorSnapshot = color;
        prof.titleSnapshot =
          tab.title || tab.url || this.t('common.autoTabTitle', { index: badgeIndex });
        prof.mode = 'isolated';
        prof.status = 'active';
        prof.updatedAt = now;
      } else {
        profileId = generateUuid();
        badgeIndex = this.sessionState.nextTabBadgeIndex++;
        color =
          params.color ??
          TAB_BADGE_COLOR_PALETTE[(badgeIndex - 1) % TAB_BADGE_COLOR_PALETTE.length];
        this.profiles[profileId] = {
          profileId,
          scope: 'tab',
          runtimeGroupId: null,
          runtimeTabId: tabId,
          badgeIndex,
          windowId: tab.windowId,
          mode: 'isolated',
          titleSnapshot:
            tab.title || tab.url || this.t('common.autoTabTitle', { index: badgeIndex }),
          colorSnapshot: color,
          status: 'active',
          createdAt: now,
          updatedAt: now,
          cookieCount: 0,
          domainCount: 0,
          localStorageCount: 0,
          localStorageOriginCount: 0,
        };
        await Promise.all([
          this.jarStore.createEmptyJar(profileId),
          this.lsStore.createEmptyJar(profileId),
        ]);
      }

      const [stats, lsStats] = await Promise.all([
        this.jarStore.getStats(profileId),
        this.lsStore.getStats(profileId),
      ]);
      this.profiles[profileId].cookieCount = stats.cookieCount;
      this.profiles[profileId].domainCount = stats.domainCount;
      this.profiles[profileId].localStorageCount = lsStats.entryCount;
      this.profiles[profileId].localStorageOriginCount = lsStats.originCount;
      this.profiles[profileId].updatedAt = now;

      this.sessionState.activeTabToProfile[String(tabId)] = profileId;
      this.sessionState.isolatedTabToProfile[String(tabId)] = profileId;
      delete this.sessionState.isolatedTabToGroup[String(tabId)];

      const tabUrl = tab.url || tab.pendingUrl;
      const host = extractHttpHostname(tabUrl);
      if (host) {
        await this.guardian.ensureDomainSnapshot(
          host,
          tab.incognito ? undefined : await this.getDefaultStoreId()
        );
      }

      await Promise.all([
        saveProfiles(this.profiles),
        saveSessionState(this.sessionState),
      ]);

      await this.syncDynamicContentScripts();
      // If this tab previously belonged to an isolated group, remove tabId from that group's DNR rules
      if (prevGroupProfId) {
        await this.rebuildProfileDnrRules(prevGroupProfId);
      }
      await this.rebuildProfileDnrRules(profileId);
      await this.syncActionBadgeForTab(tabId);

      if (tabUrl && /^https?:\/\//i.test(tabUrl)) {
        await this.injectHookIntoTab(tabId, tabUrl, profileId);
        // Push updated badge & state to any already-connected bridge port on this tab
        await this.pushFullStateToTabPorts(tabId, profileId);
        if (reloadTab) {
          try {
            await chrome.tabs.reload(tabId, { bypassCache: true });
          } catch {
            // ignore
          }
        }
      }

      this.emitStateChanged();
      return { profileId, tabId, badgeIndex, color };
    });
  }

  async disableTabIsolation(params: {
    tabId: number;
    deleteJar?: boolean;
    reloadTab?: boolean;
  }): Promise<{ tabId: number }> {
    await this.ensureHydrated();
    const {
      tabId,
      deleteJar = !this.settings.archiveOnGroupClose,
      reloadTab = this.settings.autoReloadOnDisableIsolation,
    } = params;

    return this.mutex.runExclusive(`tab:${tabId}`, async () => {
      const profileId = this.getSingleTabProfileId(tabId);
      if (!profileId) {
        return { tabId };
      }

      delete this.sessionState.activeTabToProfile[String(tabId)];

      // Check whether this tab belongs to an isolated tab group (smooth fallback)
      let tab: chrome.tabs.Tab | null = null;
      try {
        tab = await chrome.tabs.get(tabId);
      } catch {
        tab = null;
      }

      const fallbackGroupId =
        tab &&
        tab.groupId !== undefined &&
        tab.groupId !== TAB_GROUP_ID_NONE &&
        this.getProfileIdForGroup(tab.groupId)
          ? tab.groupId
          : null;
      const fallbackGroupProfId =
        fallbackGroupId !== null
          ? this.getProfileIdForGroup(fallbackGroupId)
          : null;

      if (fallbackGroupProfId && fallbackGroupId !== null) {
        this.sessionState.isolatedTabToProfile[String(tabId)] =
          fallbackGroupProfId;
        this.sessionState.isolatedTabToGroup[String(tabId)] = fallbackGroupId;
      } else {
        delete this.sessionState.isolatedTabToProfile[String(tabId)];
        delete this.sessionState.isolatedTabToGroup[String(tabId)];
        this.notifyTabDisabled(tabId);
      }

      // Check if any other child tab still uses this single-tab profileId
      const remainingTabs = Object.entries(this.sessionState.activeTabToProfile)
        .filter(([, pid]) => pid === profileId)
        .map(([tid]) => Number(tid));

      if (remainingTabs.length === 0) {
        await this.removeProfileDnrRules(profileId);
        const profile = this.profiles[profileId];
        if (profile) {
          if (deleteJar) {
            delete this.profiles[profileId];
            await Promise.all([
              this.jarStore.deleteJar(profileId),
              this.lsStore.deleteJar(profileId),
            ]);
          } else {
            await this.archiveOrDeleteProfileUnsafe(profileId);
          }
        }
      } else {
        await this.rebuildProfileDnrRules(profileId);
      }

      await Promise.all([
        saveProfiles(this.profiles),
        saveSessionState(this.sessionState),
      ]);
      await this.syncDynamicContentScripts();

      if (fallbackGroupProfId) {
        await this.rebuildProfileDnrRules(fallbackGroupProfId);
        await this.pushFullStateToTabPorts(tabId, fallbackGroupProfId);
      }

      await this.syncActionBadgeForTab(tabId);

      const tabUrl = tab?.url || tab?.pendingUrl;
      if (reloadTab && tabUrl && /^https?:\/\//i.test(tabUrl)) {
        try {
          await chrome.tabs.reload(tabId, { bypassCache: true });
        } catch {
          // ignore
        }
      }

      this.emitStateChanged();
      return { tabId };
    });
  }

  async clearTabCookies(params: {
    tabId: number;
    domains?: string[];
    reloadTab?: boolean;
  }): Promise<{ removedCount: number }> {
    await this.ensureHydrated();
    const { tabId, domains, reloadTab = false } = params;
    const profileId = this.getEffectiveProfileIdForTab(tabId);
    if (!profileId) {
      throw new Error(this.t('err.tabNotIsolated'));
    }

    return this.mutex.runExclusive(`prof:${profileId}`, async () => {
      const [result, lsResult] = await Promise.all([
        this.jarStore.clearJar(profileId, domains),
        this.lsStore.clearJar(profileId, domains),
      ]);
      await this.refreshProfileStats(profileId);
      await this.rebuildProfileDnrRules(profileId);
      await this.broadcastProfileCookiesToPorts(profileId);
      await this.broadcastProfileLocalStorageToPorts(profileId);

      if (reloadTab) {
        const tabIds = await this.getTabIdsForProfile(profileId);
        for (const tid of tabIds) {
          try {
            await chrome.tabs.reload(tid, { bypassCache: true });
          } catch {
            // ignore
          }
        }
      }

      this.emitStateChanged();
      return { removedCount: result.removedCount + lsResult.removedCount };
    });
  }

  async createIsolatedTab(params: {
    url?: string;
    color?: TabGroupColor;
    windowId?: number;
    index?: number;
  }): Promise<{
    tabId: number;
    profileId: string;
    badgeIndex: number;
    color: TabGroupColor;
  }> {
    await this.ensureHydrated();
    const createProps: chrome.tabs.CreateProperties = {
      url: 'about:blank',
      active: true,
    };
    if (params.windowId !== undefined) {
      createProps.windowId = params.windowId;
    }
    if (params.index !== undefined && params.index >= 0) {
      createProps.index = params.index;
    }

    const tab = await chrome.tabs.create(createProps);
    if (tab.id === undefined) {
      throw new Error(this.t('err.createTabFailed'));
    }

    const enabled = await this.enableTabIsolation({
      tabId: tab.id,
      color: params.color,
      reloadTab: false,
    });

    if (params.url && /^https?:\/\//i.test(params.url)) {
      const host = extractHttpHostname(params.url);
      if (host) {
        await this.guardian.ensureDomainSnapshot(
          host,
          tab.incognito ? undefined : await this.getDefaultStoreId()
        );
      }
      await chrome.tabs.update(tab.id, { url: params.url });
    }

    return enabled;
  }

  // ==================== Tab Group Isolation Operations (REQ-1) ====================

  async enableIsolation(params: {
    groupId: number;
    startEmpty?: boolean;
    reloadTabs?: boolean;
    restoreProfileId?: string;
  }): Promise<{ profileId: string; groupId: number }> {
    await this.ensureHydrated();
    const {
      groupId,
      reloadTabs = this.settings.autoReloadOnEnableIsolation,
      restoreProfileId,
    } = params;

    return this.mutex.runExclusive(`group:${groupId}`, async () => {
      const existingProfileId = this.getProfileIdForGroup(groupId);

      // Idempotent guard: already-isolated group keeps existing cookies & localStorage intact
      if (existingProfileId && !restoreProfileId) {
        return { profileId: existingProfileId, groupId };
      }

      const group = await chrome.tabGroups.get(groupId);
      const now = Date.now();

      let profileId: string;

      if (restoreProfileId && this.profiles[restoreProfileId]) {
        profileId = restoreProfileId;
        const prof = this.profiles[profileId];
        prof.scope = 'group';
        prof.runtimeGroupId = groupId;
        prof.runtimeTabId = null;
        prof.windowId = group.windowId;
        prof.mode = 'isolated';
        prof.status = 'active';
        prof.titleSnapshot = group.title || '';
        prof.colorSnapshot = group.color as TabGroupColor;
        prof.updatedAt = now;
      } else {
        profileId = generateUuid();
        this.profiles[profileId] = {
          profileId,
          scope: 'group',
          runtimeGroupId: groupId,
          runtimeTabId: null,
          windowId: group.windowId,
          mode: 'isolated',
          titleSnapshot: group.title || '',
          colorSnapshot: group.color as TabGroupColor,
          status: 'active',
          createdAt: now,
          updatedAt: now,
          cookieCount: 0,
          domainCount: 0,
          localStorageCount: 0,
          localStorageOriginCount: 0,
        };
        await Promise.all([
          this.jarStore.createEmptyJar(profileId),
          this.lsStore.createEmptyJar(profileId),
        ]);
      }

      const [stats, lsStats] = await Promise.all([
        this.jarStore.getStats(profileId),
        this.lsStore.getStats(profileId),
      ]);
      this.profiles[profileId].cookieCount = stats.cookieCount;
      this.profiles[profileId].domainCount = stats.domainCount;
      this.profiles[profileId].localStorageCount = lsStats.entryCount;
      this.profiles[profileId].localStorageOriginCount = lsStats.originCount;
      this.profiles[profileId].updatedAt = now;

      this.sessionState.activeGroupToProfile[String(groupId)] = profileId;

      const tabs = await this.getGroupTabs(groupId);
      const affectedGroupTabs: chrome.tabs.Tab[] = [];
      for (const tab of tabs) {
        if (tab.id === undefined) continue;
        // Tabs with single-tab override keep their own single-tab profile!
        if (this.sessionState.activeTabToProfile[String(tab.id)]) {
          continue;
        }
        affectedGroupTabs.push(tab);
        this.sessionState.isolatedTabToProfile[String(tab.id)] = profileId;
        this.sessionState.isolatedTabToGroup[String(tab.id)] = groupId;
        const tabUrl = tab.url || tab.pendingUrl;
        const host = extractHttpHostname(tabUrl);
        if (host) {
          await this.guardian.ensureDomainSnapshot(
            host,
            tab.incognito ? undefined : await this.getDefaultStoreId()
          );
        }
      }

      await Promise.all([
        saveProfiles(this.profiles),
        saveSessionState(this.sessionState),
      ]);

      await this.syncDynamicContentScripts();
      await this.rebuildProfileDnrRules(profileId);

      for (const tab of affectedGroupTabs) {
        if (tab.id === undefined) continue;
        await this.syncActionBadgeForTab(tab.id);
        const tabUrl = tab.url || tab.pendingUrl;
        if (tabUrl && /^https?:\/\//i.test(tabUrl)) {
          await this.injectHookIntoTab(tab.id, tabUrl, profileId);
        }
      }

      if (reloadTabs) {
        for (const tab of affectedGroupTabs) {
          const tabUrl = tab.url || tab.pendingUrl;
          if (tab.id !== undefined && tabUrl && /^https?:\/\//i.test(tabUrl)) {
            try {
              await chrome.tabs.reload(tab.id, { bypassCache: true });
            } catch {
              // ignore
            }
          }
        }
      }

      this.emitStateChanged();
      return { profileId, groupId };
    });
  }

  async disableIsolation(params: {
    groupId: number;
    deleteJar?: boolean;
    reloadTabs?: boolean;
  }): Promise<{ groupId: number }> {
    await this.ensureHydrated();
    const {
      groupId,
      deleteJar = !this.settings.archiveOnGroupClose,
      reloadTabs = this.settings.autoReloadOnDisableIsolation,
    } = params;

    return this.mutex.runExclusive(`group:${groupId}`, async () => {
      const profileId = this.getProfileIdForGroup(groupId);
      if (!profileId) {
        return { groupId };
      }

      const tabs = await this.getGroupTabs(groupId);
      const affectedTabs: chrome.tabs.Tab[] = [];
      for (const tab of tabs) {
        if (tab.id === undefined) continue;
        if (this.sessionState.activeTabToProfile[String(tab.id)]) continue;
        affectedTabs.push(tab);
        delete this.sessionState.isolatedTabToProfile[String(tab.id)];
        delete this.sessionState.isolatedTabToGroup[String(tab.id)];
        this.notifyTabDisabled(tab.id);
        await this.syncActionBadgeForTab(tab.id);
      }

      delete this.sessionState.activeGroupToProfile[String(groupId)];
      await this.removeProfileDnrRules(profileId);

      const profile = this.profiles[profileId];
      if (profile) {
        if (deleteJar) {
          delete this.profiles[profileId];
          await Promise.all([
            this.jarStore.deleteJar(profileId),
            this.lsStore.deleteJar(profileId),
          ]);
        } else {
          await this.archiveOrDeleteProfileUnsafe(profileId);
        }
      }

      await Promise.all([
        saveProfiles(this.profiles),
        saveSessionState(this.sessionState),
      ]);
      await this.syncDynamicContentScripts();

      if (reloadTabs) {
        for (const tab of affectedTabs) {
          const tabUrl = tab.url || tab.pendingUrl;
          if (tab.id !== undefined && tabUrl && /^https?:\/\//i.test(tabUrl)) {
            try {
              await chrome.tabs.reload(tab.id, { bypassCache: true });
            } catch {
              // ignore
            }
          }
        }
      }

      this.emitStateChanged();
      return { groupId };
    });
  }

  async clearGroupCookies(params: {
    groupId: number;
    domains?: string[];
    reloadTabs?: boolean;
  }): Promise<{ removedCount: number }> {
    await this.ensureHydrated();
    const { groupId, domains, reloadTabs = false } = params;

    return this.mutex.runExclusive(`group:${groupId}`, async () => {
      const profileId = this.getProfileIdForGroup(groupId);
      if (!profileId) {
        throw new Error(this.t('err.groupNotIsolated'));
      }

      const [result, lsResult] = await Promise.all([
        this.jarStore.clearJar(profileId, domains),
        this.lsStore.clearJar(profileId, domains),
      ]);
      await this.refreshProfileStats(profileId);
      await this.rebuildProfileDnrRules(profileId);
      await this.broadcastProfileCookiesToPorts(profileId);
      await this.broadcastProfileLocalStorageToPorts(profileId);

      if (reloadTabs) {
        const tabIds = await this.getTabIdsForProfile(profileId);
        for (const tid of tabIds) {
          try {
            await chrome.tabs.reload(tid, { bypassCache: true });
          } catch {
            // ignore
          }
        }
      }

      this.emitStateChanged();
      return { removedCount: result.removedCount + lsResult.removedCount };
    });
  }

  // ==================== REQ-2: Cross-Session Overwrite (Tab / Group / Default) ====================

  private resolveEndpointProfileId(endpoint: TransferEndpoint): string | null {
    if (endpoint.type === 'default') return null;
    if (endpoint.type === 'group') {
      return this.getProfileIdForGroup(endpoint.groupId);
    }
    return this.getEffectiveProfileIdForTab(endpoint.tabId);
  }

  private async getEndpointTabIds(endpoint: TransferEndpoint): Promise<number[]> {
    if (endpoint.type === 'default') return [];
    if (endpoint.type === 'tab') {
      const profId = this.getSingleTabProfileId(endpoint.tabId);
      if (profId) {
        return this.getTabIdsForProfile(profId);
      }
      return [endpoint.tabId];
    }
    const tabs = await this.getGroupTabs(endpoint.groupId);
    return tabs
      .map((t) => t.id)
      .filter((id): id is number => typeof id === 'number' && id >= 0);
  }

  private async getEndpointOpenDomains(
    endpoint: TransferEndpoint
  ): Promise<string[]> {
    const tabIds = await this.getEndpointTabIds(endpoint);
    const set = new Set<string>();
    for (const tid of tabIds) {
      try {
        const tab = await chrome.tabs.get(tid);
        const host = extractHttpHostname(tab.url || tab.pendingUrl);
        if (host) set.add(host);
      } catch {
        // ignore
      }
    }
    return Array.from(set).sort();
  }

  async transferCookies(
    request: CookieTransferRequest
  ): Promise<CookieTransferResult> {
    await this.ensureHydrated();
    return this.mutex.runExclusive('transfer:global', async () => {
      const result = await executeCookieTransfer(request, {
        jarStore: this.jarStore,
        lsStore: this.lsStore,
        guardian: this.guardian,
        resolveEndpointProfileId: (ep) => this.resolveEndpointProfileId(ep),
        isTabIsolated: (tid) => this.isTabIsolated(tid),
        getEndpointTabIds: (ep) => this.getEndpointTabIds(ep),
        getEndpointOpenDomains: (ep) => this.getEndpointOpenDomains(ep),
        syncProfileAfterJarChange: async (profileId) => {
          await this.refreshProfileStats(profileId);
          await this.rebuildProfileDnrRules(profileId);
          await this.broadcastProfileCookiesToPorts(profileId);
          await this.broadcastProfileLocalStorageToPorts(profileId);
        },
        getDefaultStoreId: () => this.getDefaultStoreId(),
        t: (key, params) => this.t(key, params),
      });

      this.emitStateChanged();
      return result;
    });
  }

  async createIsolatedGroup(params: {
    title?: string;
    color?: TabGroupColor;
    url?: string;
    windowId?: number;
    index?: number;
  }): Promise<{ groupId: number; tabId: number; profileId: string }> {
    await this.ensureHydrated();
    const createProps: chrome.tabs.CreateProperties = {
      url: 'about:blank',
      active: true,
    };
    if (params.windowId !== undefined) {
      createProps.windowId = params.windowId;
    }
    if (params.index !== undefined && params.index >= 0) {
      createProps.index = params.index;
    }

    const existingIsolatedGroupCount = Object.keys(
      this.sessionState.activeGroupToProfile
    ).length;
    const resolvedTitle =
      params.title?.trim() ||
      this.t('common.autoGroupTitle', { index: existingIsolatedGroupCount + 1 });
    const resolvedColor =
      params.color ??
      TAB_BADGE_COLOR_PALETTE[
        existingIsolatedGroupCount % TAB_BADGE_COLOR_PALETTE.length
      ];

    const tab = await chrome.tabs.create(createProps);
    if (tab.id === undefined) {
      throw new Error(this.t('err.createTabFailed'));
    }

    const groupId = await chrome.tabs.group({
      tabIds: [tab.id],
      createProperties:
        tab.windowId !== undefined ? { windowId: tab.windowId } : undefined,
    });

    await chrome.tabGroups.update(groupId, {
      title: resolvedTitle,
      color: resolvedColor,
    });

    const { profileId } = await this.enableIsolation({
      groupId,
      startEmpty: true,
      reloadTabs: false,
    });

    if (params.url && /^https?:\/\//i.test(params.url)) {
      const host = extractHttpHostname(params.url);
      if (host) {
        await this.guardian.ensureDomainSnapshot(
          host,
          tab.incognito ? undefined : await this.getDefaultStoreId()
        );
      }
      await chrome.tabs.update(tab.id, { url: params.url });
    }

    return { groupId, tabId: tab.id, profileId };
  }

  // ==================== Network Observation & Set-Cookie Capture ====================

  async handleBeforeRequest(
    details: Pick<chrome.webRequest.WebRequestBodyDetails, 'tabId' | 'url'>
  ): Promise<void> {
    await this.ensureHydrated();
    if (details.tabId < 0) return;
    if (!this.isTabIsolated(details.tabId)) return;

    const host = extractHttpHostname(details.url);
    if (!host) return;

    this.guardian.markIsolatedRequestStart(host);
    const storeId = await this.getDefaultStoreId();
    await this.guardian.ensureDomainSnapshot(host, storeId);
  }

  async handleBeforeRedirect(
    details: Pick<
      chrome.webRequest.WebRedirectionResponseDetails,
      'tabId' | 'url' | 'redirectUrl'
    >
  ): Promise<void> {
    await this.ensureHydrated();
    if (details.tabId < 0) return;
    if (!this.isTabIsolated(details.tabId)) return;

    const storeId = await this.getDefaultStoreId();
    const hosts = [
      extractHttpHostname(details.url),
      extractHttpHostname(details.redirectUrl),
    ].filter((h): h is string => Boolean(h));

    for (const h of hosts) {
      this.guardian.markIsolatedRequestStart(h);
    }
    await Promise.all(
      hosts.map((h) => this.guardian.ensureDomainSnapshot(h, storeId))
    );
  }

  async handleHeadersReceived(
    details: Pick<
      chrome.webRequest.WebResponseHeadersDetails,
      'tabId' | 'url' | 'responseHeaders'
    >
  ): Promise<void> {
    await this.ensureHydrated();
    if (details.tabId < 0 || !details.responseHeaders) return;

    const profileId = this.getEffectiveProfileIdForTab(details.tabId);
    if (!profileId) return;

    const setCookieHeaders = details.responseHeaders.filter(
      (h: chrome.webRequest.HttpHeader) =>
        h.name.toLowerCase() === 'set-cookie' && typeof h.value === 'string'
    );
    const clearSiteDataHeaders = details.responseHeaders.filter(
      (h: chrome.webRequest.HttpHeader) =>
        h.name.toLowerCase() === 'clear-site-data' &&
        typeof h.value === 'string' &&
        /("cookies"|"\*")/i.test(h.value)
    );

    if (setCookieHeaders.length === 0 && clearSiteDataHeaders.length === 0) {
      return;
    }

    const host = extractHttpHostname(details.url);
    const storeId = await this.getDefaultStoreId();
    if (host) {
      this.guardian.markIsolatedRequestStart(host);
    }

    let jarChanged = false;

    if (clearSiteDataHeaders.length > 0 && host) {
      const cleared = await this.jarStore.clearJar(profileId, [host]);
      if (cleared.removedCount > 0) {
        jarChanged = true;
      }
      await this.guardian.restoreDomainHierarchyFromMirror(host, storeId);
    }

    if (setCookieHeaders.length > 0) {
      const batch = await this.jarStore.applySetCookiesBatch(
        profileId,
        setCookieHeaders.map((h) => h.value!),
        details.url,
        { fromDocumentJs: false }
      );
      if (batch.changed) {
        jarChanged = true;
      }

      // Pre-register ALL parsed cookies synchronously BEFORE any async DNR rebuild or I/O
      // so out-of-order cookies.onChanged events (especially logout deletions) can NEVER
      // corrupt the shadow mirror while rollback is pending.
      this.guardian.preRegisterIsolatedCookies(batch.parsedCookies, storeId);

      // Ensure snapshots exist for any un-mirrored domains before rollback
      const snapshotDomains = new Set<string>();
      if (host) snapshotDomains.add(host);
      for (const cookie of batch.parsedCookies) {
        const cookieDom = normalizeDomainKey(cookie.domain);
        if (cookieDom) snapshotDomains.add(cookieDom);
      }
      await Promise.all(
        Array.from(snapshotDomains).map((d) =>
          this.guardian.ensureDomainSnapshot(d, storeId)
        )
      );

      // Execute native cookie rollback IN PARALLEL with DNR rebuild to minimize the
      // window where Chrome's native default store lacks Account A's cookies.
      await Promise.all([
        ...batch.parsedCookies.map((cookie) =>
          this.guardian.rollbackIsolatedSetCookie(cookie, storeId)
        ),
        jarChanged ? this.rebuildProfileDnrRules(profileId) : Promise.resolve(),
        batch.flush(),
      ]);
    } else if (jarChanged) {
      await this.rebuildProfileDnrRules(profileId);
    }

    if (jarChanged) {
      await this.refreshProfileStats(profileId);
      await this.broadcastProfileCookiesToPorts(profileId);
      this.emitStateChanged();
    }
  }

  // ==================== Content Script Injection & Port Messaging ====================

  async injectHookIntoTab(
    tabId: number,
    url: string,
    profileId: string,
    frameId?: number
  ): Promise<void> {
    if (!/^https?:\/\//i.test(url)) return;

    const [nonHttpOnlyCookies, lsEntries] = await Promise.all([
      this.jarStore.getCookiesForUrl(profileId, url, { includeHttpOnly: false }),
      this.lsStore.getOriginEntries(profileId, url),
    ]);

    const tabBadge = this.getTabBadgeMetaForProfile(profileId);
    const channelToken = `tgci_ch_${profileId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const target: chrome.scripting.InjectionTarget =
      frameId !== undefined
        ? { tabId, frameIds: [frameId] }
        : { tabId, allFrames: true };

    try {
      await Promise.all([
        chrome.scripting.executeScript({
          target,
          world: 'MAIN',
          injectImmediately: true,
          func: (
            token: string,
            profId: string,
            cookies: VirtualCookie[],
            localStorage: Record<string, string>
          ) => {
            const w = window as unknown as Record<string, unknown>;
            w.__TGCI_BOOTSTRAP__ = {
              token,
              profileId: profId,
              cookies,
              localStorage,
              isolated: true,
            };
          },
          args: [channelToken, profileId, nonHttpOnlyCookies, lsEntries],
        }),
        chrome.scripting.executeScript({
          target,
          world: 'MAIN',
          injectImmediately: true,
          files: ['content-main-hook.js'],
        }),
        chrome.scripting.executeScript({
          target,
          world: 'ISOLATED',
          injectImmediately: true,
          func: (token: string, badge: TabBadgeMeta | null) => {
            const w = window as unknown as Record<string, unknown>;
            w.__TGCI_CHANNEL__ = token;
            w.__TGCI_TAB_BADGE__ = badge;
          },
          args: [channelToken, tabBadge],
        }),
        chrome.scripting.executeScript({
          target,
          world: 'ISOLATED',
          injectImmediately: true,
          files: ['content-bridge.js'],
        }),
      ]);
    } catch {
      // Ignore restricted pages
    }
  }

  async handleNavigationCommitted(
    details: chrome.webNavigation.WebNavigationTransitionCallbackDetails
  ): Promise<void> {
    await this.ensureHydrated();
    const profileId = this.getEffectiveProfileIdForTab(details.tabId);
    if (!profileId) return;
    if (details.frameId === 0) {
      await this.syncActionBadgeForTab(details.tabId);
    }
    await this.injectHookIntoTab(
      details.tabId,
      details.url,
      profileId,
      details.frameId
    );
  }

  handlePortConnect(port: chrome.runtime.Port): void {
    const tabId = port.sender?.tab?.id;
    const frameId = port.sender?.frameId ?? 0;
    const url = port.sender?.url ?? port.sender?.tab?.url ?? '';
    if (tabId === undefined) return;

    const portKey = `${tabId}:${frameId}`;
    this.ports.set(portKey, { port, tabId, frameId, url });

    port.onDisconnect.addListener(() => {
      // Consume bfcache / navigation disconnect lastError to avoid
      // "Unchecked runtime.lastError" warnings in chrome://extensions.
      void chrome.runtime?.lastError;
      if (this.ports.get(portKey)?.port === port) {
        this.ports.delete(portKey);
      }
    });

    port.onMessage.addListener((rawMsg: unknown) => {
      void this.handleContentPortMessage(
        portKey,
        rawMsg as ContentToBackgroundMessage
      );
    });
  }

  private async handleContentPortMessage(
    portKey: string,
    msg: ContentToBackgroundMessage
  ): Promise<void> {
    await this.ensureHydrated();
    const entry = this.ports.get(portKey);
    if (!entry) return;

    if (msg.url) {
      entry.url = msg.url;
    }

    const profileId = this.getEffectiveProfileIdForTab(entry.tabId);
    const groupId = this.getGroupIdForIsolatedTab(entry.tabId);

    if (msg.type === 'CONTENT_INIT') {
      if (!profileId) {
        this.safePostToPort(entry.port, {
          type: 'ISOLATION_STATE',
          isolated: false,
          groupId: null,
          profileId: null,
          tabBadge: null,
          cookies: [],
          localStorage: {},
        });
        return;
      }

      const [cookies, lsEntries] = await Promise.all([
        this.jarStore.getCookiesForUrl(profileId, entry.url, {
          includeHttpOnly: false,
        }),
        this.lsStore.getOriginEntries(profileId, msg.origin || entry.url),
      ]);
      this.safePostToPort(entry.port, {
        type: 'ISOLATION_STATE',
        isolated: true,
        groupId,
        profileId,
        tabBadge: this.getTabBadgeMetaForProfile(profileId),
        cookies,
        localStorage: lsEntries,
      });
      return;
    }

    if (!profileId) return;

    if (msg.type === 'CONTENT_SET_COOKIE') {
      const res = await this.jarStore.applySetCookie(
        profileId,
        msg.cookieString,
        msg.url || entry.url,
        { fromDocumentJs: true }
      );
      if (res.changed) {
        await this.refreshProfileStats(profileId);
        await this.rebuildProfileDnrRules(profileId);
        await this.broadcastProfileCookiesToPorts(profileId);
        this.emitStateChanged();
      }
    } else if (msg.type === 'CONTENT_DELETE_COOKIE') {
      const host = msg.domain || extractHttpHostname(msg.url || entry.url);
      if (host) {
        const deleted = await this.jarStore.deleteSingleCookie(
          profileId,
          host,
          msg.path || '/',
          msg.name
        );
        if (deleted) {
          await this.refreshProfileStats(profileId);
          await this.rebuildProfileDnrRules(profileId);
          await this.broadcastProfileCookiesToPorts(profileId);
          this.emitStateChanged();
        }
      }
    } else if (msg.type === 'CONTENT_LS_SET') {
      const res = await this.lsStore.setItem(
        profileId,
        msg.origin || entry.url,
        msg.key,
        msg.value
      );
      if (res.changed && res.origin) {
        await this.refreshProfileStats(profileId);
        await this.broadcastProfileLocalStorageToPorts(profileId, {
          origin: res.origin,
          excludePortKey: portKey,
          changedKey: msg.key,
          oldValue: res.oldValue,
          newValue: msg.value,
        });
        this.emitStateChanged();
      }
    } else if (msg.type === 'CONTENT_LS_REMOVE') {
      const res = await this.lsStore.removeItem(
        profileId,
        msg.origin || entry.url,
        msg.key
      );
      if (res.changed && res.origin) {
        await this.refreshProfileStats(profileId);
        await this.broadcastProfileLocalStorageToPorts(profileId, {
          origin: res.origin,
          excludePortKey: portKey,
          changedKey: msg.key,
          oldValue: res.oldValue,
          newValue: null,
        });
        this.emitStateChanged();
      }
    } else if (msg.type === 'CONTENT_LS_CLEAR') {
      const res = await this.lsStore.clearOrigin(
        profileId,
        msg.origin || entry.url
      );
      if (res.changed && res.origin) {
        await this.refreshProfileStats(profileId);
        await this.broadcastProfileLocalStorageToPorts(profileId, {
          origin: res.origin,
          excludePortKey: portKey,
          changedKey: null,
          oldValue: null,
          newValue: null,
        });
        this.emitStateChanged();
      }
    }
  }

  private safePostToPort(
    port: chrome.runtime.Port,
    msg: BackgroundToContentPortMessage
  ): void {
    try {
      port.postMessage(msg);
    } catch {
      // port disconnected
    }
  }

  private notifyTabDisabled(tabId: number): void {
    for (const entry of this.ports.values()) {
      if (entry.tabId === tabId) {
        this.safePostToPort(entry.port, {
          type: 'ISOLATION_STATE',
          isolated: false,
          groupId: null,
          profileId: null,
          tabBadge: null,
          cookies: [],
          localStorage: {},
        });
      }
    }
  }

  private async pushFullStateToTabPorts(
    tabId: number,
    profileId: string
  ): Promise<void> {
    const groupId = this.getGroupIdForIsolatedTab(tabId);
    const tabBadge = this.getTabBadgeMetaForProfile(profileId);
    for (const entry of this.ports.values()) {
      if (entry.tabId !== tabId) continue;
      const [cookies, lsEntries] = await Promise.all([
        this.jarStore.getCookiesForUrl(profileId, entry.url, {
          includeHttpOnly: false,
        }),
        this.lsStore.getOriginEntries(profileId, entry.url),
      ]);
      this.safePostToPort(entry.port, {
        type: 'ISOLATION_STATE',
        isolated: true,
        groupId,
        profileId,
        tabBadge,
        cookies,
        localStorage: lsEntries,
      });
    }
  }

  async broadcastProfileCookiesToPorts(profileId: string): Promise<void> {
    for (const entry of this.ports.values()) {
      if (this.getEffectiveProfileIdForTab(entry.tabId) === profileId) {
        const cookies = await this.jarStore.getCookiesForUrl(
          profileId,
          entry.url,
          { includeHttpOnly: false }
        );
        this.safePostToPort(entry.port, {
          type: 'COOKIES_UPDATED',
          cookies,
        });
      }
    }
  }

  async broadcastProfileLocalStorageToPorts(
    profileId: string,
    options?: {
      origin?: string;
      excludePortKey?: string;
      changedKey?: string | null;
      oldValue?: string | null;
      newValue?: string | null;
    }
  ): Promise<void> {
    for (const [key, entry] of this.ports.entries()) {
      if (options?.excludePortKey && key === options.excludePortKey) continue;
      if (this.getEffectiveProfileIdForTab(entry.tabId) !== profileId) continue;

      const portOrigin = normalizeOrigin(entry.url);
      if (!portOrigin) continue;
      if (options?.origin && portOrigin !== options.origin) continue;

      const entries = await this.lsStore.getOriginEntries(profileId, portOrigin);
      this.safePostToPort(entry.port, {
        type: 'LOCAL_STORAGE_UPDATED',
        origin: portOrigin,
        entries,
        changedKey: options?.changedKey ?? null,
        oldValue: options?.oldValue ?? null,
        newValue: options?.newValue ?? null,
      });
    }
  }

  private broadcastAllSingleTabBadges(): void {
    for (const entry of this.ports.values()) {
      const pid = this.getSingleTabProfileId(entry.tabId);
      if (pid) {
        this.safePostToPort(entry.port, {
          type: 'TAB_BADGE_UPDATED',
          tabBadge: this.getTabBadgeMetaForProfile(pid),
        });
      }
    }
  }

  // ==================== Tab & TabGroup Lifecycle Events ====================

  private async inheritSingleTabProfile(
    childTabId: number,
    openerTabId: number
  ): Promise<boolean> {
    if (!this.settings.inheritTabIsolationOnChildTab) return false;
    if (this.getSingleTabProfileId(childTabId)) return true;

    const openerSingleProfId = this.getSingleTabProfileId(openerTabId);
    if (!openerSingleProfId) return false;

    this.sessionState.activeTabToProfile[String(childTabId)] = openerSingleProfId;
    this.sessionState.isolatedTabToProfile[String(childTabId)] =
      openerSingleProfId;
    await saveSessionState(this.sessionState);
    await this.rebuildProfileDnrRules(openerSingleProfId);
    await this.syncActionBadgeForTab(childTabId);
    this.emitStateChanged();
    return true;
  }

  async handleCreatedNavigationTarget(details: {
    sourceTabId: number;
    tabId: number;
    url?: string;
  }): Promise<void> {
    await this.ensureHydrated();
    if (details.sourceTabId < 0 || details.tabId < 0) return;
    await this.inheritSingleTabProfile(details.tabId, details.sourceTabId);
  }

  async handleTabCreated(tab: chrome.tabs.Tab): Promise<void> {
    await this.ensureHydrated();
    if (tab.id === undefined) return;

    // 1. Child tab opened from a single-tab isolated tab inherits its isolated session
    // ONLY when navigating to a real http(s) target (never for Cmd+T chrome://newtab/ or blank tabs).
    // JS window.open('about:blank') OAuth popups are handled by webNavigation.onCreatedNavigationTarget.
    const targetUrl = tab.pendingUrl || tab.url || '';
    if (
      this.settings.inheritTabIsolationOnChildTab &&
      tab.openerTabId !== undefined &&
      /^https?:\/\//i.test(targetUrl)
    ) {
      if (await this.inheritSingleTabProfile(tab.id, tab.openerTabId)) {
        return;
      }
    }

    // 2. Tab created inside an isolated Tab Group inherits the group's profile
    if (
      tab.groupId !== undefined &&
      tab.groupId !== TAB_GROUP_ID_NONE &&
      this.getProfileIdForGroup(tab.groupId)
    ) {
      const groupProfId = this.getProfileIdForGroup(tab.groupId)!;
      this.sessionState.isolatedTabToProfile[String(tab.id)] = groupProfId;
      this.sessionState.isolatedTabToGroup[String(tab.id)] = tab.groupId;
      await saveSessionState(this.sessionState);
      await this.rebuildProfileDnrRules(groupProfId);
      await this.syncActionBadgeForTab(tab.id);
      this.emitStateChanged();
    }
  }

  async handleTabUpdated(
    tabId: number,
    changeInfo: chrome.tabs.TabChangeInfo,
    tab: chrome.tabs.Tab
  ): Promise<void> {
    await this.ensureHydrated();

    // If this tab has single-tab isolation, keep its title snapshot updated and ignore group changes
    const singleProfId = this.getSingleTabProfileId(tabId);
    if (singleProfId) {
      const prof = this.profiles[singleProfId];
      if (prof && prof.runtimeTabId === tabId && changeInfo.title) {
        const cleanTitle = changeInfo.title.replace(/^\[#\d+\]\s*/, '');
        if (cleanTitle && cleanTitle !== prof.titleSnapshot) {
          prof.titleSnapshot = cleanTitle;
          prof.updatedAt = Date.now();
          await saveProfiles(this.profiles);
        }
      }
      if (changeInfo.status === 'loading') {
        await this.syncActionBadgeForTab(tabId);
      }
      return;
    }

    // Group-based isolation transition
    const prevProfId = this.getEffectiveProfileIdForTab(tabId);
    const nextRawGroupId =
      tab.groupId !== undefined ? tab.groupId : TAB_GROUP_ID_NONE;
    const nextGroupProfId =
      nextRawGroupId !== TAB_GROUP_ID_NONE
        ? this.getProfileIdForGroup(nextRawGroupId)
        : null;

    if (prevProfId === nextGroupProfId) {
      return;
    }

    if (nextGroupProfId !== null) {
      this.sessionState.isolatedTabToProfile[String(tabId)] = nextGroupProfId;
      this.sessionState.isolatedTabToGroup[String(tabId)] = nextRawGroupId;
    } else {
      delete this.sessionState.isolatedTabToProfile[String(tabId)];
      delete this.sessionState.isolatedTabToGroup[String(tabId)];
    }
    await saveSessionState(this.sessionState);

    if (prevProfId !== null) {
      await this.rebuildProfileDnrRules(prevProfId);
      if (nextGroupProfId === null) {
        this.notifyTabDisabled(tabId);
      }
    }

    if (nextGroupProfId !== null) {
      await this.rebuildProfileDnrRules(nextGroupProfId);
      const url = changeInfo.url || tab.url || tab.pendingUrl;
      if (url && /^https?:\/\//i.test(url)) {
        const host = extractHttpHostname(url);
        if (host) {
          await this.guardian.ensureDomainSnapshot(
            host,
            await this.getDefaultStoreId()
          );
        }
        await this.injectHookIntoTab(tabId, url, nextGroupProfId);
        if (this.settings.autoReloadOnTabMovedIn) {
          try {
            await chrome.tabs.reload(tabId, { bypassCache: true });
          } catch {
            // ignore
          }
        }
      }
    }

    await this.syncActionBadgeForTab(tabId);
    this.emitStateChanged();
  }

  async handleTabAttached(tabId: number): Promise<void> {
    await this.ensureHydrated();
    try {
      const tab = await chrome.tabs.get(tabId);
      await this.handleTabUpdated(tabId, {}, tab);
    } catch {
      // tab may have closed
    }
  }

  async handleTabReplaced(
    addedTabId: number,
    removedTabId: number
  ): Promise<void> {
    await this.ensureHydrated();
    const prevSingleProfId = this.getSingleTabProfileId(removedTabId);
    if (prevSingleProfId) {
      delete this.sessionState.activeTabToProfile[String(removedTabId)];
      delete this.sessionState.isolatedTabToProfile[String(removedTabId)];
      this.sessionState.activeTabToProfile[String(addedTabId)] =
        prevSingleProfId;
      this.sessionState.isolatedTabToProfile[String(addedTabId)] =
        prevSingleProfId;
      const prof = this.profiles[prevSingleProfId];
      if (prof && prof.runtimeTabId === removedTabId) {
        prof.runtimeTabId = addedTabId;
        await saveProfiles(this.profiles);
      }
      await saveSessionState(this.sessionState);
      await this.rebuildProfileDnrRules(prevSingleProfId);
      await this.syncActionBadgeForTab(addedTabId);
      this.emitStateChanged();
      return;
    }

    const prevGroupId = this.getGroupIdForIsolatedTab(removedTabId);
    const prevGroupProfId =
      prevGroupId !== null ? this.getProfileIdForGroup(prevGroupId) : null;
    if (prevGroupId !== null && prevGroupProfId) {
      delete this.sessionState.isolatedTabToGroup[String(removedTabId)];
      delete this.sessionState.isolatedTabToProfile[String(removedTabId)];
      this.sessionState.isolatedTabToGroup[String(addedTabId)] = prevGroupId;
      this.sessionState.isolatedTabToProfile[String(addedTabId)] =
        prevGroupProfId;
      await saveSessionState(this.sessionState);
      await this.rebuildProfileDnrRules(prevGroupProfId);
      await this.syncActionBadgeForTab(addedTabId);
      this.emitStateChanged();
    } else {
      await this.handleTabAttached(addedTabId);
    }
  }

  async handleTabRemoved(tabId: number): Promise<void> {
    await this.ensureHydrated();
    const singleProfId = this.getSingleTabProfileId(tabId);
    if (singleProfId) {
      delete this.sessionState.activeTabToProfile[String(tabId)];
      delete this.sessionState.isolatedTabToProfile[String(tabId)];
      delete this.sessionState.isolatedTabToGroup[String(tabId)];

      const remaining = Object.entries(this.sessionState.activeTabToProfile)
        .filter(([, pid]) => pid === singleProfId)
        .map(([tid]) => Number(tid));

      if (remaining.length === 0) {
        await this.removeProfileDnrRules(singleProfId);
        await this.archiveOrDeleteProfileUnsafe(singleProfId);
        await saveProfiles(this.profiles);
      } else {
        const prof = this.profiles[singleProfId];
        if (prof && prof.runtimeTabId === tabId) {
          prof.runtimeTabId = remaining[0];
          await saveProfiles(this.profiles);
        }
        await this.rebuildProfileDnrRules(singleProfId);
      }

      await saveSessionState(this.sessionState);
      await this.syncDynamicContentScripts();
      this.emitStateChanged();
      return;
    }

    const prevProfId = this.getEffectiveProfileIdForTab(tabId);
    if (!prevProfId) return;

    delete this.sessionState.isolatedTabToProfile[String(tabId)];
    delete this.sessionState.isolatedTabToGroup[String(tabId)];
    await saveSessionState(this.sessionState);
    await this.rebuildProfileDnrRules(prevProfId);
    this.emitStateChanged();
  }

  async handleTabGroupUpdated(group: chrome.tabGroups.TabGroup): Promise<void> {
    await this.ensureHydrated();
    const profileId = this.getProfileIdForGroup(group.id);
    if (!profileId) {
      this.emitStateChanged();
      return;
    }

    const profile = this.profiles[profileId];
    if (profile) {
      profile.titleSnapshot = group.title || '';
      profile.colorSnapshot = group.color as TabGroupColor;
      profile.windowId = group.windowId;
      profile.updatedAt = Date.now();
      await saveProfiles(this.profiles);
    }
    this.emitStateChanged();
  }

  async handleTabGroupRemoved(group: chrome.tabGroups.TabGroup): Promise<void> {
    await this.ensureHydrated();
    const profileId = this.getProfileIdForGroup(group.id);
    if (!profileId) {
      this.emitStateChanged();
      return;
    }

    await this.mutex.runExclusive(`group:${group.id}`, async () => {
      delete this.sessionState.activeGroupToProfile[String(group.id)];
      for (const [tabIdStr, gid] of Object.entries(
        this.sessionState.isolatedTabToGroup
      )) {
        if (gid === group.id) {
          delete this.sessionState.isolatedTabToGroup[tabIdStr];
          if (!this.sessionState.activeTabToProfile[tabIdStr]) {
            delete this.sessionState.isolatedTabToProfile[tabIdStr];
          }
        }
      }
      await this.removeProfileDnrRules(profileId);
      await this.archiveOrDeleteProfileUnsafe(profileId);

      await Promise.all([
        saveProfiles(this.profiles),
        saveSessionState(this.sessionState),
      ]);
      await this.syncDynamicContentScripts();
      this.emitStateChanged();
    });
  }

  // ==================== Inspector, Settings & Maintenance ====================

  private resolveInspectorProfileId(params: {
    groupId?: number;
    profileId?: string;
  }): string | null {
    if (params.profileId && this.profiles[params.profileId]) {
      return params.profileId;
    }
    if (params.groupId !== undefined) {
      return this.getProfileIdForGroup(params.groupId);
    }
    return null;
  }

  private async refreshProfileStats(profileId: string): Promise<void> {
    const profile = this.profiles[profileId];
    if (!profile) return;
    const [stats, lsStats] = await Promise.all([
      this.jarStore.getStats(profileId),
      this.lsStore.getStats(profileId),
    ]);
    profile.cookieCount = stats.cookieCount;
    profile.domainCount = stats.domainCount;
    profile.localStorageCount = lsStats.entryCount;
    profile.localStorageOriginCount = lsStats.originCount;
    profile.updatedAt = Date.now();
    await saveProfiles(this.profiles);
  }

  private async enforceArchiveRetention(): Promise<void> {
    const now = Date.now();
    const archived = Object.values(this.profiles)
      .filter((p) => p.status === 'archived')
      .sort((a, b) => b.updatedAt - a.updatedAt);

    for (let i = 0; i < archived.length; i++) {
      const p = archived[i];
      if (i >= MAX_ARCHIVED_PROFILES || now - p.updatedAt > ARCHIVE_RETENTION_MS) {
        delete this.profiles[p.profileId];
        await Promise.all([
          this.jarStore.deleteJar(p.profileId),
          this.lsStore.deleteJar(p.profileId),
        ]);
      }
    }
  }

  async runGarbageCollection(): Promise<void> {
    await this.ensureHydrated();
    let changed = false;
    for (const profile of Object.values(this.profiles)) {
      const pruned = await this.jarStore.pruneExpired(profile.profileId);
      if (pruned > 0) {
        const stats = await this.jarStore.getStats(profile.profileId);
        profile.cookieCount = stats.cookieCount;
        profile.domainCount = stats.domainCount;
        changed = true;
      }
    }
    await this.enforceArchiveRetention();
    if (changed) {
      await saveProfiles(this.profiles);
      await this.rebuildAllActiveDnrRules();
      this.emitStateChanged();
    }
  }

  async getEndpointDomains(
    endpoint: TransferEndpoint
  ): Promise<DomainCookieSummary[]> {
    await this.ensureHydrated();
    const profileId = this.resolveEndpointProfileId(endpoint);

    if (profileId) {
      return this.jarStore.getDomainSummaries(profileId);
    }

    const storeId =
      endpoint.type === 'default'
        ? endpoint.storeId ?? (await this.getDefaultStoreId())
        : await this.getDefaultStoreId();
    const native = await chrome.cookies.getAll(storeId ? { storeId } : {});
    const map = new Map<string, DomainCookieSummary>();
    for (const c of native) {
      const dom = normalizeDomainKey(c.domain);
      const entry = map.get(dom) ?? {
        domain: dom,
        cookieCount: 0,
        httpOnlyCount: 0,
        secureCount: 0,
      };
      entry.cookieCount++;
      if (c.httpOnly) entry.httpOnlyCount++;
      if (c.secure) entry.secureCount++;
      map.set(dom, entry);
    }
    return Array.from(map.values()).sort((a, b) =>
      a.domain.localeCompare(b.domain)
    );
  }

  async getGroupCookies(
    groupId?: number,
    domainFilter?: string,
    profileIdOverride?: string
  ): Promise<VirtualCookie[]> {
    await this.ensureHydrated();
    const profileId = this.resolveInspectorProfileId({
      groupId,
      profileId: profileIdOverride,
    });
    if (!profileId) return [];
    const all = await this.jarStore.getAllCookies(profileId);
    if (!domainFilter) return all;
    const norm = normalizeDomainKey(domainFilter);
    return all.filter((c) => normalizeDomainKey(c.domain).includes(norm));
  }

  async deleteGroupCookie(
    groupId: number | undefined,
    domain: string,
    path: string,
    name: string,
    profileIdOverride?: string
  ): Promise<{ deleted: boolean }> {
    await this.ensureHydrated();
    const profileId = this.resolveInspectorProfileId({
      groupId,
      profileId: profileIdOverride,
    });
    if (!profileId) return { deleted: false };

    const deleted = await this.jarStore.deleteSingleCookie(
      profileId,
      domain,
      path,
      name
    );
    if (deleted) {
      await this.refreshProfileStats(profileId);
      await this.rebuildProfileDnrRules(profileId);
      await this.broadcastProfileCookiesToPorts(profileId);
      this.emitStateChanged();
    }
    return { deleted };
  }

  async importGroupCookies(
    groupId: number | undefined,
    cookies: VirtualCookie[],
    replaceExisting: boolean,
    profileIdOverride?: string
  ): Promise<{ importedCount: number }> {
    await this.ensureHydrated();
    const profileId = this.resolveInspectorProfileId({
      groupId,
      profileId: profileIdOverride,
    });
    if (!profileId) {
      throw new Error(this.t('err.enableBeforeImport'));
    }

    if (replaceExisting) {
      const res = await this.jarStore.replaceJar(profileId, cookies);
      await this.refreshProfileStats(profileId);
      await this.rebuildProfileDnrRules(profileId);
      await this.broadcastProfileCookiesToPorts(profileId);
      this.emitStateChanged();
      return { importedCount: res.copiedCount };
    }

    const existing = await this.jarStore.getAllCookies(profileId);
    const merged = [...existing, ...cookies];
    const res = await this.jarStore.replaceJar(profileId, merged);
    await this.refreshProfileStats(profileId);
    await this.rebuildProfileDnrRules(profileId);
    await this.broadcastProfileCookiesToPorts(profileId);
    this.emitStateChanged();
    return { importedCount: cookies.length > 0 ? res.copiedCount : 0 };
  }

  async getGroupLocalStorage(
    groupId?: number,
    originFilter?: string,
    profileIdOverride?: string
  ): Promise<LocalStorageEntry[]> {
    await this.ensureHydrated();
    const profileId = this.resolveInspectorProfileId({
      groupId,
      profileId: profileIdOverride,
    });
    if (!profileId) return [];
    return this.lsStore.getAllEntries(profileId, originFilter);
  }

  async deleteGroupLocalStorageKey(
    groupId: number | undefined,
    origin: string,
    key: string,
    profileIdOverride?: string
  ): Promise<{ deleted: boolean }> {
    await this.ensureHydrated();
    const profileId = this.resolveInspectorProfileId({
      groupId,
      profileId: profileIdOverride,
    });
    if (!profileId) return { deleted: false };

    const res = await this.lsStore.removeItem(profileId, origin, key);
    if (res.changed && res.origin) {
      await this.refreshProfileStats(profileId);
      await this.broadcastProfileLocalStorageToPorts(profileId, {
        origin: res.origin,
        changedKey: key,
        oldValue: res.oldValue,
        newValue: null,
      });
      this.emitStateChanged();
    }
    return { deleted: res.changed };
  }

  async deleteArchivedProfile(profileId: string): Promise<{ deleted: boolean }> {
    await this.ensureHydrated();
    const profile = this.profiles[profileId];
    if (!profile || profile.status !== 'archived') {
      return { deleted: false };
    }
    delete this.profiles[profileId];
    await Promise.all([
      this.jarStore.deleteJar(profileId),
      this.lsStore.deleteJar(profileId),
    ]);
    await saveProfiles(this.profiles);
    this.emitStateChanged();
    return { deleted: true };
  }

  async updateSettings(
    patch: Partial<ExtensionSettings>
  ): Promise<ExtensionSettings> {
    await this.ensureHydrated();
    const visualChanged =
      patch.showTabTitlePrefix !== undefined ||
      patch.showTabFaviconBadge !== undefined;
    this.settings = { ...this.settings, ...patch };
    await saveSettings(this.settings);

    if (visualChanged) {
      // Update single-tab Server-Timing flags & push live badge updates to open tabs
      const singleProfileIds = new Set(
        Object.values(this.sessionState.activeTabToProfile)
      );
      for (const pid of singleProfileIds) {
        await this.rebuildProfileDnrRules(pid);
      }
      this.broadcastAllSingleTabBadges();
    }

    this.emitStateChanged();
    return this.settings;
  }

  async resetAllData(): Promise<{ cleared: boolean }> {
    await this.ensureHydrated();

    await this.mutex.runExclusive('dnr:global', async () => {
      const allRuleIds = new Set<number>();
      for (const alloc of Object.values(this.sessionState.profileDnrRules)) {
        allRuleIds.add(alloc.baseStripRuleId);
        for (const id of alloc.injectRuleIds) {
          allRuleIds.add(id);
        }
      }
      const liveRules = await chrome.declarativeNetRequest
        .getSessionRules()
        .catch(() => []);
      for (const rule of liveRules) {
        allRuleIds.add(rule.id);
      }
      if (allRuleIds.size > 0) {
        try {
          await chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: Array.from(allRuleIds),
          });
        } catch {
          // ignore
        }
      }
    });

    for (const entry of this.ports.values()) {
      this.safePostToPort(entry.port, {
        type: 'ISOLATION_STATE',
        isolated: false,
        groupId: null,
        profileId: null,
        tabBadge: null,
        cookies: [],
        localStorage: {},
      });
    }

    for (const tidStr of Object.keys(this.sessionState.isolatedTabToProfile)) {
      try {
        await chrome.action?.setBadgeText({ tabId: Number(tidStr), text: '' });
      } catch {
        // ignore
      }
    }

    for (const profileId of Object.keys(this.profiles)) {
      await Promise.all([
        this.jarStore.deleteJar(profileId),
        this.lsStore.deleteJar(profileId),
      ]);
    }

    this.profiles = {};
    this.sessionState = createEmptySessionState();
    this.settings = { ...DEFAULT_SETTINGS };
    this.jarStore.clearMemoryCache();
    this.lsStore.clearMemoryCache();
    await this.guardian.reset();

    await Promise.all([
      saveProfiles(this.profiles),
      saveSessionState(this.sessionState),
      saveSettings(this.settings),
    ]);
    await this.syncDynamicContentScripts();

    this.emitStateChanged();
    return { cleared: true };
  }

  // ==================== UI Snapshot Builder ====================

  private async buildTabViewItem(
    tab: chrome.tabs.Tab
  ): Promise<TabIsolationViewItem> {
    const tid = tab.id!;
    const singleProfId = this.getSingleTabProfileId(tid);
    const groupProfId =
      tab.groupId !== undefined && tab.groupId !== TAB_GROUP_ID_NONE
        ? this.getProfileIdForGroup(tab.groupId)
        : null;

    const effectiveMode: 'default' | 'tab' | 'group' = singleProfId
      ? 'tab'
      : groupProfId
        ? 'group'
        : 'default';
    const profileId = singleProfId ?? groupProfId ?? null;
    const profile = profileId ? this.profiles[profileId] : null;

    let cookieCount = 0;
    let domainCount = 0;
    let localStorageCount = 0;
    if (profileId) {
      const [stats, lsStats] = await Promise.all([
        this.jarStore.getStats(profileId),
        this.lsStore.getStats(profileId),
      ]);
      cookieCount = stats.cookieCount;
      domainCount = stats.domainCount;
      localStorageCount = lsStats.entryCount;
    }

    const cleanTitle = (tab.title || tab.url || 'New Tab').replace(
      /^\[#\d+\]\s*/,
      ''
    );

    return {
      tabId: tid,
      windowId: tab.windowId,
      groupId: tab.groupId ?? TAB_GROUP_ID_NONE,
      title: cleanTitle,
      url: tab.url || tab.pendingUrl || '',
      domain: extractHttpHostname(tab.url || tab.pendingUrl),
      favIconUrl: tab.favIconUrl,
      active: Boolean(tab.active),
      effectiveMode,
      profileId,
      badgeIndex:
        effectiveMode === 'tab' ? (profile?.badgeIndex ?? 1) : null,
      badgeColor: profile ? profile.colorSnapshot : null,
      cookieCount,
      domainCount,
      localStorageCount,
    };
  }

  async getSnapshot(preferredWindowId?: number): Promise<AppSnapshot> {
    await this.ensureHydrated();
    await this.reconcileWithBrowserTabs();

    const [allGroups, allTabs, sessionRules, defaultStoreId] = await Promise.all([
      chrome.tabGroups.query({}),
      chrome.tabs.query({}),
      chrome.declarativeNetRequest.getSessionRules().catch(() => []),
      this.getDefaultStoreId(),
    ]);

    let currentWindowId: number | null = preferredWindowId ?? null;
    if (currentWindowId === null) {
      try {
        const win = await chrome.windows.getLastFocused();
        currentWindowId = win.id ?? null;
      } catch {
        currentWindowId = null;
      }
    }

    let defaultCookieCount = 0;
    try {
      const nativeCookies = await chrome.cookies.getAll(
        defaultStoreId ? { storeId: defaultStoreId } : {}
      );
      defaultCookieCount = nativeCookies.length;
    } catch {
      defaultCookieCount = 0;
    }

    const tabsByGroup = new Map<number, chrome.tabs.Tab[]>();
    let ungroupedTabCount = 0;
    let activeTabRaw: chrome.tabs.Tab | null = null;
    const isolatedSingleTabsRaw: chrome.tabs.Tab[] = [];

    for (const tab of allTabs) {
      if (tab.id !== undefined) {
        if (
          tab.active &&
          (currentWindowId === null || tab.windowId === currentWindowId) &&
          !activeTabRaw
        ) {
          activeTabRaw = tab;
        }
        if (this.getSingleTabProfileId(tab.id)) {
          isolatedSingleTabsRaw.push(tab);
        }
      }
      if (tab.groupId === undefined || tab.groupId === TAB_GROUP_ID_NONE) {
        ungroupedTabCount++;
      } else {
        const arr = tabsByGroup.get(tab.groupId) ?? [];
        arr.push(tab);
        tabsByGroup.set(tab.groupId, arr);
      }
    }

    const activeTab = activeTabRaw
      ? await this.buildTabViewItem(activeTabRaw)
      : null;

    const isolatedTabs: TabIsolationViewItem[] = [];
    for (const t of isolatedSingleTabsRaw) {
      isolatedTabs.push(await this.buildTabViewItem(t));
    }
    isolatedTabs.sort((a, b) => {
      const aCur = a.windowId === currentWindowId ? 0 : 1;
      const bCur = b.windowId === currentWindowId ? 0 : 1;
      if (aCur !== bCur) return aCur - bCur;
      return (a.badgeIndex ?? 999) - (b.badgeIndex ?? 999);
    });

    const groups: GroupViewItem[] = [];
    for (const g of allGroups) {
      const profileId = this.getProfileIdForGroup(g.id);
      const isIsolated = profileId !== null;
      let cookieCount = 0;
      let domainCount = 0;
      let localStorageCount = 0;
      let localStorageOriginCount = 0;

      if (profileId) {
        const [stats, lsStats] = await Promise.all([
          this.jarStore.getStats(profileId),
          this.lsStore.getStats(profileId),
        ]);
        cookieCount = stats.cookieCount;
        domainCount = stats.domainCount;
        localStorageCount = lsStats.entryCount;
        localStorageOriginCount = lsStats.originCount;
      }

      const groupTabs = tabsByGroup.get(g.id) ?? [];
      const openDomainsSet = new Set<string>();
      const tabs = groupTabs
        .filter((t) => t.id !== undefined)
        .map((t) => {
          const host = extractHttpHostname(t.url);
          if (host) openDomainsSet.add(host);
          return {
            id: t.id!,
            title: t.title || t.url || 'New Tab',
            url: t.url || '',
            favIconUrl: t.favIconUrl,
            active: Boolean(t.active),
          };
        });

      groups.push({
        groupId: g.id,
        windowId: g.windowId,
        title: g.title || '',
        color: g.color as TabGroupColor,
        collapsed: g.collapsed,
        mode: isIsolated ? 'isolated' : 'default',
        profileId,
        cookieCount,
        domainCount,
        localStorageCount,
        localStorageOriginCount,
        tabs,
        openDomains: Array.from(openDomainsSet).sort(),
      });
    }

    groups.sort((a, b) => {
      const aCur = a.windowId === currentWindowId ? 0 : 1;
      const bCur = b.windowId === currentWindowId ? 0 : 1;
      if (aCur !== bCur) return aCur - bCur;
      if (a.mode !== b.mode) return a.mode === 'isolated' ? -1 : 1;
      return a.groupId - b.groupId;
    });

    const archivedProfiles: ArchivedProfileItem[] = Object.values(this.profiles)
      .filter((p) => p.status === 'archived')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => ({
        profileId: p.profileId,
        titleSnapshot: p.titleSnapshot,
        colorSnapshot: p.colorSnapshot,
        cookieCount: p.cookieCount,
        domainCount: p.domainCount,
        localStorageCount: p.localStorageCount ?? 0,
        updatedAt: p.updatedAt,
      }));

    const quota: DnrQuotaStats = {
      usedSessionRules: sessionRules.length,
      maxSessionRules: DNR_LIMITS.MAX_SESSION_RULES,
      isolatedGroupCount: Object.keys(this.sessionState.activeGroupToProfile)
        .length,
      isolatedSingleTabCount: Object.keys(this.sessionState.activeTabToProfile)
        .length,
      isolatedTabCount: Object.keys(this.sessionState.isolatedTabToProfile)
        .length,
    };

    return {
      currentWindowId,
      activeTab,
      isolatedTabs,
      groups,
      archivedProfiles,
      ungroupedTabCount,
      defaultCookieCount,
      quota,
      settings: this.settings,
    };
  }
}

export { chromeCookieToVirtualCookie, matchCookiesForUrl };
