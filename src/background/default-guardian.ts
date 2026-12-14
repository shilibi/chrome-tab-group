import {
  buildUrlForCookie,
  chromeCookieToVirtualCookie,
  domainMatches,
  getCookieIdentityKey,
  isCookieExpired,
  normalizeDomainKey,
  virtualCookieToChromeSetDetails,
} from '../shared/rfc6265';
import type { VirtualCookie } from '../shared/types';
import { KeyedMutex } from './mutex';
import { loadShadowMirror, saveShadowMirror } from './storage';

const DEFAULT_STORE_KEY = '__default__';
const ISOLATED_WRITE_WINDOW_MS = 2500;
const ISOLATED_REQUEST_GRACE_MS = 3500;
const DEFERRED_MIRROR_COMMIT_MS = 300;
const ROLLBACK_SUPPRESS_MS = 250;

interface PendingIsolatedWrite {
  value: string;
  isRemoval: boolean;
  expiresAt: number;
}

interface DeferredMirrorUpdate {
  timer: ReturnType<typeof setTimeout>;
  bucketKey: string;
  idKey: string;
  changeInfo: chrome.cookies.CookieChangeInfo;
  vCookie: VirtualCookie;
}

/**
 * Protects Chrome's native default cookie store from being polluted when isolated
 * tab groups receive Set-Cookie headers.
 *
 * Handles BOTH possible Chromium event orderings:
 *   1. webRequest.onHeadersReceived arrives BEFORE chrome.cookies.onChanged
 *   2. chrome.cookies.onChanged arrives BEFORE webRequest.onHeadersReceived
 */
export class DefaultJarGuardian {
  /** Key: `${storeKey}::${domainKey}` -> snapshot of native cookies */
  private mirror: Record<string, VirtualCookie[]> = {};
  private hydrated = false;
  private readonly mutex = new KeyedMutex();

  /** Tracks rollbacks currently being applied so we avoid re-entrant loops */
  private readonly inFlightRollbacks = new Set<string>();

  /** Tracks rollbacks recently applied (for non-isolated/no-original edge cases) */
  private readonly suppressedKeys = new Map<string, number>();

  /** Tracks expected pollution writes from isolated tabs' Set-Cookie responses */
  private readonly recentIsolatedWrites = new Map<string, PendingIsolatedWrite>();

  /** Tracks hosts currently undergoing isolated network requests (domain -> expiry timestamp) */
  private readonly activeIsolatedHosts = new Map<string, number>();

  /** Deferred mirror updates buffered while an isolated request is in flight for that host */
  private readonly deferredUpdates = new Map<string, DeferredMirrorUpdate>();

  /** Stores temporarily suppressed during intentional isolated -> default transfer */
  private readonly suppressedStores = new Set<string>();

  async hydrate(): Promise<void> {
    if (this.hydrated) return;
    this.mirror = await loadShadowMirror();
    this.hydrated = true;
  }

  private mirrorBucketKey(storeId: string | undefined, domainKey: string): string {
    return `${storeId || DEFAULT_STORE_KEY}::${normalizeDomainKey(domainKey)}`;
  }

  private suppressKey(storeId: string | undefined, identityKey: string): string {
    return `${storeId || DEFAULT_STORE_KEY}::${identityKey}`;
  }

  private incrementSuppression(storeId: string | undefined, identityKey: string): void {
    const key = this.suppressKey(storeId, identityKey);
    this.suppressedKeys.set(key, (this.suppressedKeys.get(key) ?? 0) + 1);
  }

  private decrementSuppression(storeId: string | undefined, identityKey: string): void {
    const key = this.suppressKey(storeId, identityKey);
    const cur = this.suppressedKeys.get(key) ?? 0;
    if (cur <= 1) {
      this.suppressedKeys.delete(key);
    } else {
      this.suppressedKeys.set(key, cur - 1);
    }
  }

  private expandDomainHierarchy(domain: string): string[] {
    const baseDomain = normalizeDomainKey(domain);
    if (!baseDomain) return [];
    const candidates = [baseDomain];
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(baseDomain) && !baseDomain.includes(':')) {
      const parts = baseDomain.split('.');
      for (let i = 1; i <= parts.length - 2; i++) {
        candidates.push(parts.slice(i).join('.'));
      }
    }
    return candidates;
  }

  /**
   * Marks that an isolated tab is initiating a network request to `host` (and its parent domains).
   * Any chrome.cookies.onChanged events for matching domains during this window
   * are deferred so an out-of-order onChanged cannot corrupt the shadow mirror
   * before webRequest.onHeadersReceived triggers rollback.
   */
  markIsolatedRequestStart(host: string): void {
    const expiresAt = Date.now() + ISOLATED_REQUEST_GRACE_MS;
    for (const dom of this.expandDomainHierarchy(host)) {
      this.activeIsolatedHosts.set(dom, expiresAt);
    }
  }

  /**
   * Synchronously pre-registers parsed Set-Cookie mutations from an isolated tab
   * BEFORE any async DNR rebuild or disk I/O runs, cancelling buffered out-of-order
   * onChanged timers immediately so logout deletions can never wipe the shadow mirror.
   */
  preRegisterIsolatedCookies(
    cookies: VirtualCookie[],
    storeId?: string
  ): void {
    const now = Date.now();
    for (const cookie of cookies) {
      this.markIsolatedRequestStart(cookie.domain);
      const idKey = getCookieIdentityKey(cookie);
      const sKey = this.suppressKey(storeId, idKey);

      const deferred = this.deferredUpdates.get(sKey);
      if (deferred) {
        clearTimeout(deferred.timer);
        this.deferredUpdates.delete(sKey);
      }

      this.recentIsolatedWrites.set(sKey, {
        value: cookie.value,
        isRemoval: isCookieExpired(cookie, now),
        expiresAt: now + ISOLATED_WRITE_WINDOW_MS,
      });
    }
  }

  private hasActiveIsolatedRequestForDomain(cookieDomain: string): boolean {
    const now = Date.now();
    const cleanCookieDom = normalizeDomainKey(cookieDomain);
    for (const [reqHost, expiresAt] of this.activeIsolatedHosts.entries()) {
      if (expiresAt <= now) {
        this.activeIsolatedHosts.delete(reqHost);
        continue;
      }
      if (
        reqHost === cleanCookieDom ||
        domainMatches(reqHost, cleanCookieDom, false) ||
        domainMatches(cleanCookieDom, reqHost, false)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Lazily snapshots Chrome's native cookies for a domain AND all of its parent domains
   * (e.g. "shop.jd.com" -> ["shop.jd.com", "jd.com"]) before an isolated tab receives
   * responses that may set parent-domain cookies (e.g. Domain=.jd.com).
   */
  async ensureDomainSnapshot(
    domain: string,
    storeId?: string
  ): Promise<void> {
    await this.hydrate();
    const baseDomain = normalizeDomainKey(domain);
    if (!baseDomain) return;

    const candidates = this.expandDomainHierarchy(baseDomain);

    for (const domainKey of candidates) {
      const bucketKey = this.mirrorBucketKey(storeId, domainKey);
      if (this.mirror[bucketKey] !== undefined) {
        continue;
      }

      await this.mutex.runExclusive(`snap:${bucketKey}`, async () => {
        if (this.mirror[bucketKey] !== undefined) return;
        await this.captureSnapshotUnsafe(domainKey, storeId);
      });
    }
  }

  private async captureSnapshotUnsafe(
    domainKey: string,
    storeId?: string
  ): Promise<void> {
    const bucketKey = this.mirrorBucketKey(storeId, domainKey);
    try {
      const query: chrome.cookies.GetAllDetails = { domain: domainKey };
      if (storeId) query.storeId = storeId;
      const nativeCookies = await chrome.cookies.getAll(query);
      const now = Date.now();
      this.mirror[bucketKey] = nativeCookies
        .filter((c) => normalizeDomainKey(c.domain) === domainKey)
        .map((c) => chromeCookieToVirtualCookie(c, now));
      await saveShadowMirror(this.mirror);
    } catch {
      this.mirror[bucketKey] = [];
    }
  }

  private async reconcileCookieToMirror(
    cookie: VirtualCookie,
    storeId?: string
  ): Promise<void> {
    const domainKey = normalizeDomainKey(cookie.domain);
    const bucketKey = this.mirrorBucketKey(storeId, domainKey);
    const idKey = getCookieIdentityKey(cookie);
    const sKey = this.suppressKey(storeId, idKey);

    if (this.inFlightRollbacks.has(sKey)) {
      return;
    }

    await this.mutex.runExclusive(`rb:${bucketKey}`, async () => {
      if (this.inFlightRollbacks.has(sKey)) return;
      const snapshotList = this.mirror[bucketKey] ?? [];
      const original = snapshotList.find(
        (c) => getCookieIdentityKey(c) === idKey
      );

      this.inFlightRollbacks.add(sKey);
      this.incrementSuppression(storeId, idKey);
      try {
        if (original) {
          await chrome.cookies.set(
            virtualCookieToChromeSetDetails(original, storeId)
          );
        } else {
          const removeDetails: chrome.cookies.CookieDetails = {
            url: buildUrlForCookie(cookie),
            name: cookie.name,
          };
          if (storeId) removeDetails.storeId = storeId;
          await chrome.cookies.remove(removeDetails);
        }
      } catch {
        // Best effort: restricted cookies or invalid URLs may throw
      } finally {
        this.inFlightRollbacks.delete(sKey);
        setTimeout(() => {
          this.decrementSuppression(storeId, idKey);
        }, ROLLBACK_SUPPRESS_MS);
      }
    });
  }

  /**
   * Records that an isolated tab triggered a native cookie write via Set-Cookie,
   * cancels any buffered onChanged update for that cookie, and rolls Chrome's
   * native store back to the shadow mirror.
   */
  async rollbackIsolatedSetCookie(
    cookie: VirtualCookie,
    storeId?: string
  ): Promise<void> {
    await this.hydrate();
    const domainKey = normalizeDomainKey(cookie.domain);
    const idKey = getCookieIdentityKey(cookie);
    const sKey = this.suppressKey(storeId, idKey);

    this.markIsolatedRequestStart(domainKey);

    // Cancel any buffered out-of-order cookies.onChanged update for this exact cookie
    const deferred = this.deferredUpdates.get(sKey);
    if (deferred) {
      clearTimeout(deferred.timer);
      this.deferredUpdates.delete(sKey);
    }

    this.recentIsolatedWrites.set(sKey, {
      value: cookie.value,
      isRemoval: isCookieExpired(cookie),
      expiresAt: Date.now() + ISOLATED_WRITE_WINDOW_MS,
    });

    await this.reconcileCookieToMirror(cookie, storeId);
  }

  /**
   * Restores ALL snapshotted native cookies across `host` and its parent domains.
   * Used when an isolated tab receives `Clear-Site-Data: "cookies"` (which Chromium's
   * Network Service executes upstream of DNR responseHeaders).
   */
  async restoreDomainHierarchyFromMirror(
    host: string,
    storeId?: string
  ): Promise<void> {
    await this.hydrate();
    this.markIsolatedRequestStart(host);

    const domains = this.expandDomainHierarchy(host);
    const toRestore: VirtualCookie[] = [];

    for (const domainKey of domains) {
      const bucketKey = this.mirrorBucketKey(storeId, domainKey);
      const list = this.mirror[bucketKey];
      if (!list || list.length === 0) continue;
      for (const c of list) {
        toRestore.push(c);
      }
    }

    if (toRestore.length === 0) return;

    this.preRegisterIsolatedCookies(
      toRestore.map((c) => ({ ...c, value: '', session: false, expirationDate: 0 })),
      storeId
    );

    await Promise.all(
      toRestore.map((c) => this.reconcileCookieToMirror(c, storeId))
    );
  }

  private async commitMirrorChange(
    bucketKey: string,
    idKey: string,
    removed: boolean,
    vCookie: VirtualCookie
  ): Promise<void> {
    await this.mutex.runExclusive(`mirror:${bucketKey}`, async () => {
      const list = this.mirror[bucketKey] ?? [];
      const idx = list.findIndex((c) => getCookieIdentityKey(c) === idKey);

      if (removed) {
        if (idx !== -1) {
          list.splice(idx, 1);
          this.mirror[bucketKey] = list;
          await saveShadowMirror(this.mirror);
        }
      } else {
        if (idx !== -1) {
          list[idx] = vCookie;
        } else {
          list.push(vCookie);
        }
        this.mirror[bucketKey] = list;
        await saveShadowMirror(this.mirror);
      }
    });
  }

  /**
   * Handles chrome.cookies.onChanged to keep the shadow mirror synchronized
   * with legitimate changes made by non-isolated tabs or the user.
   */
  async handleNativeCookieChanged(
    changeInfo: chrome.cookies.CookieChangeInfo
  ): Promise<void> {
    await this.hydrate();
    const storeId = changeInfo.cookie.storeId;
    if (this.suppressedStores.has(storeId || DEFAULT_STORE_KEY)) {
      return;
    }

    const vCookie = chromeCookieToVirtualCookie(changeInfo.cookie);
    const domainKey = normalizeDomainKey(vCookie.domain);
    const bucketKey = this.mirrorBucketKey(storeId, domainKey);

    // Only track domains we actively mirror
    if (this.mirror[bucketKey] === undefined) {
      return;
    }

    const idKey = getCookieIdentityKey(vCookie);
    const sKey = this.suppressKey(storeId, idKey);

    // Ignore events fired synchronously while our own rollback API call is in flight
    if (this.inFlightRollbacks.has(sKey)) {
      return;
    }

    // Convergent rollback guard for recent isolated Set-Cookie mutations:
    // Because webRequest.onHeadersReceived can fire BEFORE Chromium's CookieMonster
    // actually commits the Set-Cookie mutation, we MUST verify whether the native store
    // now diverges from the shadow mirror and re-apply rollback immediately if needed!
    const pending = this.recentIsolatedWrites.get(sKey);
    if (pending) {
      if (Date.now() <= pending.expiresAt) {
        const snapshotList = this.mirror[bucketKey] ?? [];
        const original = snapshotList.find(
          (c) => getCookieIdentityKey(c) === idKey
        );

        if (original) {
          // Intermediate event emitted by Chrome when any set() overwrites an existing cookie;
          // the accompanying removed=false event will immediately report the resulting value.
          if (changeInfo.removed && changeInfo.cause === 'overwrite') {
            return;
          }
          // Desired native state is `original`:
          // - If Chrome just set it back to `original.value`, we've converged -> ignore.
          // - If Chrome just deleted it (logout Set-Cookie!) or overwrote it with isolated B's
          //   value, re-apply rollback immediately!
          if (!changeInfo.removed && vCookie.value === original.value) {
            return;
          }
          if (
            changeInfo.removed ||
            vCookie.value === pending.value
          ) {
            void this.reconcileCookieToMirror(vCookie, storeId);
            return;
          }
        } else {
          // Desired native state is ABSENT (only isolated tab B created this cookie):
          // - If removed -> converged!
          // - If newly written by isolated tab B -> remove it immediately!
          if (changeInfo.removed) {
            return;
          }
          if (vCookie.value === pending.value) {
            void this.reconcileCookieToMirror(vCookie, storeId);
            return;
          }
        }
      } else {
        this.recentIsolatedWrites.delete(sKey);
      }
    }

    // Ignore trailing events caused by our own rollback
    if ((this.suppressedKeys.get(sKey) ?? 0) > 0) {
      return;
    }

    // If an isolated tab currently has a network request in flight for this domain,
    // defer committing this change to the shadow mirror briefly so an out-of-order
    // cookies.onChanged does not overwrite the mirror before onHeadersReceived rolls it back!
    if (this.hasActiveIsolatedRequestForDomain(domainKey)) {
      const prevDeferred = this.deferredUpdates.get(sKey);
      if (prevDeferred) {
        clearTimeout(prevDeferred.timer);
      }
      const timer = setTimeout(() => {
        this.deferredUpdates.delete(sKey);
        if ((this.suppressedKeys.get(sKey) ?? 0) > 0) return;
        const recent = this.recentIsolatedWrites.get(sKey);
        if (
          recent &&
          Date.now() <= recent.expiresAt &&
          (changeInfo.removed || recent.value === vCookie.value)
        ) {
          return;
        }
        // Guard against slow multi-hop isolated logout chains (e.g. JD passport redirects)
        // where expired_overwrite/overwrite removals arrive while the isolated request is still active
        if (
          changeInfo.removed &&
          (changeInfo.cause === 'overwrite' ||
            changeInfo.cause === 'expired_overwrite') &&
          this.hasActiveIsolatedRequestForDomain(domainKey)
        ) {
          return;
        }
        void this.commitMirrorChange(
          bucketKey,
          idKey,
          changeInfo.removed,
          vCookie
        );
      }, DEFERRED_MIRROR_COMMIT_MS);

      this.deferredUpdates.set(sKey, {
        timer,
        bucketKey,
        idKey,
        changeInfo,
        vCookie,
      });
      return;
    }

    await this.commitMirrorChange(bucketKey, idKey, changeInfo.removed, vCookie);
  }

  /**
   * Runs an intentional mutation against the native store (e.g., isolated -> default transfer)
   * while suppressing false-positive rollback/mirror drift, then refreshes affected snapshots.
   */
  async runWithNativeMutation<T>(
    affectedDomains: string[],
    storeId: string | undefined,
    fn: () => Promise<T>
  ): Promise<T> {
    await this.hydrate();
    const storeKey = storeId || DEFAULT_STORE_KEY;
    this.suppressedStores.add(storeKey);
    try {
      return await fn();
    } finally {
      this.suppressedStores.delete(storeKey);
      for (const domain of affectedDomains) {
        const domainKey = normalizeDomainKey(domain);
        const bucketKey = this.mirrorBucketKey(storeId, domainKey);
        if (this.mirror[bucketKey] !== undefined) {
          await this.captureSnapshotUnsafe(domainKey, storeId);
        }
      }
    }
  }

  async reset(): Promise<void> {
    for (const d of this.deferredUpdates.values()) {
      clearTimeout(d.timer);
    }
    this.deferredUpdates.clear();
    this.activeIsolatedHosts.clear();
    this.mirror = {};
    this.inFlightRollbacks.clear();
    this.suppressedKeys.clear();
    this.recentIsolatedWrites.clear();
    this.hydrated = true;
    await saveShadowMirror(this.mirror);
  }
}
