export type GroupIsolationMode = 'default' | 'isolated';

export type IsolationScope = 'group' | 'tab';

export type SameSiteStatus = 'no_restriction' | 'lax' | 'strict' | 'unspecified';

export type TabGroupColor =
  | 'grey'
  | 'blue'
  | 'red'
  | 'yellow'
  | 'green'
  | 'pink'
  | 'purple'
  | 'cyan'
  | 'orange';

export interface VirtualCookie {
  name: string;
  value: string;
  /** Lowercase domain. When hostOnly is false, starts with '.' (e.g. ".example.com"). */
  domain: string;
  hostOnly: boolean;
  /** Normalized path starting with '/' (defaults to "/"). */
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: SameSiteStatus;
  /** True for session cookies (no Expires / Max-Age). */
  session: boolean;
  /** Expiration time in Unix seconds (compatible with chrome.cookies.Cookie). */
  expirationDate?: number;
  creationTime: number;
  lastAccessedTime: number;
}

export interface TabBadgeMeta {
  index: number;
  color: TabGroupColor;
  colorHex: string;
  showTitlePrefix: boolean;
  showFaviconBadge: boolean;
}

export interface IsolationProfile {
  profileId: string;
  /** 'group' for Tab Group isolation, 'tab' for Single-Tab isolation (defaults to 'group' for legacy data). */
  scope?: IsolationScope;
  runtimeGroupId: number | null;
  /** Primary tabId when scope === 'tab'. */
  runtimeTabId?: number | null;
  /** Sequential visual badge number (#1, #2, ...) for single-tab isolated sessions. */
  badgeIndex?: number;
  windowId: number | null;
  mode: GroupIsolationMode;
  titleSnapshot: string;
  colorSnapshot: TabGroupColor;
  status: 'active' | 'archived';
  createdAt: number;
  updatedAt: number;
  cookieCount: number;
  domainCount: number;
  localStorageCount?: number;
  localStorageOriginCount?: number;
}

export interface VirtualCookieJar {
  profileId: string;
  /** Key is normalized domain without leading dot (e.g. "example.com"). */
  domains: Record<string, VirtualCookie[]>;
  updatedAt: number;
}

export interface VirtualLocalStorageJar {
  profileId: string;
  /** Key is exact origin (e.g. "https://example.com" or "http://127.0.0.1:4567"). */
  origins: Record<string, Record<string, string>>;
  updatedAt: number;
}

export interface LocalStorageEntry {
  origin: string;
  key: string;
  value: string;
}

export interface GroupDnrRuleAllocation {
  baseStripRuleId: number;
  injectRuleIds: number[];
}

export interface SessionRuntimeState {
  /** runtimeGroupId (stringified number key in JSON) -> profileId */
  activeGroupToProfile: Record<string, string>;
  /** tabId (stringified number key) -> profileId for single-tab isolated tabs (takes precedence over group) */
  activeTabToProfile: Record<string, string>;
  /** tabId (stringified number key) -> effective active profileId (from either single-tab or group) */
  isolatedTabToProfile: Record<string, string>;
  /** Legacy mirror kept for compatibility: tabId -> runtimeGroupId (only for group-isolated tabs) */
  isolatedTabToGroup: Record<string, number>;
  /** profileId -> rule allocation (replaces legacy group-only map) */
  profileDnrRules: Record<string, GroupDnrRuleAllocation>;
  /** Legacy field for smooth migration */
  groupDnrRules?: Record<string, GroupDnrRuleAllocation>;
  nextBaseRuleId: number;
  nextInjectRuleId: number;
  nextTabBadgeIndex: number;
}

export type TransferEndpoint =
  | { type: 'default'; storeId?: string }
  | { type: 'group'; groupId: number }
  | { type: 'tab'; tabId: number };

export type TransferScope =
  | { mode: 'all' }
  | { mode: 'source_open_tabs' }
  | { mode: 'domains'; domains: string[] };

export interface CookieTransferRequest {
  source: TransferEndpoint;
  target: TransferEndpoint;
  scope: TransferScope;
  autoReloadTargetTabs: boolean;
  /** Whether to also overwrite isolated localStorage alongside cookies (defaults to true). */
  includeLocalStorage?: boolean;
  /** Safety guard required when writing into Chrome's native default cookie store. */
  confirmOverwriteDefault?: boolean;
}

export interface CookieTransferResult {
  copiedCount: number;
  removedCount: number;
  copiedLocalStorageCount: number;
  removedLocalStorageCount: number;
  affectedDomains: string[];
  reloadedTabCount: number;
}

export type LanguageSetting = 'auto' | 'zh_CN' | 'en';
export type ResolvedLocale = 'zh_CN' | 'en';

export interface ExtensionSettings {
  language: LanguageSetting;
  autoReloadOnEnableIsolation: boolean;
  autoReloadOnDisableIsolation: boolean;
  autoReloadOnTabMovedIn: boolean;
  archiveOnGroupClose: boolean;
  clearSessionCookiesOnStartup: boolean;
  defaultOverwriteScope: 'all' | 'source_open_tabs';
  showTabTitlePrefix: boolean;
  showTabFaviconBadge: boolean;
  inheritTabIsolationOnChildTab: boolean;
}

export interface TabSummary {
  id: number;
  title: string;
  url: string;
  favIconUrl?: string;
  active: boolean;
}

export interface TabIsolationViewItem {
  tabId: number;
  windowId: number;
  groupId: number;
  title: string;
  url: string;
  domain: string | null;
  favIconUrl?: string;
  active: boolean;
  /** Effective isolation source for this tab */
  effectiveMode: 'default' | 'tab' | 'group';
  profileId: string | null;
  badgeIndex: number | null;
  badgeColor: TabGroupColor | null;
  cookieCount: number;
  domainCount: number;
  localStorageCount: number;
}

export interface GroupViewItem {
  groupId: number;
  windowId: number;
  title: string;
  color: TabGroupColor;
  collapsed: boolean;
  mode: GroupIsolationMode;
  profileId: string | null;
  cookieCount: number;
  domainCount: number;
  localStorageCount: number;
  localStorageOriginCount: number;
  tabs: TabSummary[];
  openDomains: string[];
}

export interface ArchivedProfileItem {
  profileId: string;
  titleSnapshot: string;
  colorSnapshot: TabGroupColor;
  cookieCount: number;
  domainCount: number;
  localStorageCount: number;
  updatedAt: number;
}

export interface DnrQuotaStats {
  usedSessionRules: number;
  maxSessionRules: number;
  isolatedGroupCount: number;
  isolatedSingleTabCount: number;
  isolatedTabCount: number;
}

export interface DomainCookieSummary {
  domain: string;
  cookieCount: number;
  httpOnlyCount: number;
  secureCount: number;
}

export interface AppSnapshot {
  currentWindowId: number | null;
  activeTab: TabIsolationViewItem | null;
  isolatedTabs: TabIsolationViewItem[];
  groups: GroupViewItem[];
  archivedProfiles: ArchivedProfileItem[];
  ungroupedTabCount: number;
  defaultCookieCount: number;
  quota: DnrQuotaStats;
  settings: ExtensionSettings;
}
