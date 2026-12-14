import { createTranslator, type TranslateFn } from '../shared/i18n';
import {
  buildUrlForCookie,
  chromeCookieToVirtualCookie,
  domainMatches,
  isCookieExpired,
  normalizeDomainKey,
  virtualCookieToChromeSetDetails,
} from '../shared/rfc6265';
import type {
  CookieTransferRequest,
  CookieTransferResult,
  TransferEndpoint,
  TransferScope,
  VirtualCookie,
} from '../shared/types';
import type { VirtualCookieJarStore } from './cookie-jar';
import type { DefaultJarGuardian } from './default-guardian';
import {
  extractOriginHostname,
  normalizeOrigin,
  type VirtualLocalStorageStore,
} from './local-storage-jar';

export interface TransferContext {
  jarStore: VirtualCookieJarStore;
  lsStore: VirtualLocalStorageStore;
  guardian: DefaultJarGuardian;
  resolveEndpointProfileId: (endpoint: TransferEndpoint) => string | null;
  isTabIsolated: (tabId: number) => boolean;
  getEndpointTabIds: (endpoint: TransferEndpoint) => Promise<number[]>;
  getEndpointOpenDomains: (endpoint: TransferEndpoint) => Promise<string[]>;
  syncProfileAfterJarChange: (profileId: string) => Promise<void>;
  getDefaultStoreId: () => Promise<string | undefined>;
  t?: TranslateFn;
}

function matchesScopeDomains(cookieDomain: string, scopeDomains: string[]): boolean {
  const cDom = normalizeDomainKey(cookieDomain);
  return scopeDomains.some((raw) => {
    const sDom = normalizeDomainKey(raw);
    return (
      cDom === sDom ||
      domainMatches(cDom, sDom, false) ||
      domainMatches(sDom, cDom, false)
    );
  });
}

function endpointsEqual(a: TransferEndpoint, b: TransferEndpoint): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'group' && b.type === 'group') return a.groupId === b.groupId;
  if (a.type === 'tab' && b.type === 'tab') return a.tabId === b.tabId;
  return true;
}

async function resolveScopeDomains(
  request: CookieTransferRequest,
  ctx: TransferContext
): Promise<string[] | undefined> {
  const scope: TransferScope = request.scope;
  if (scope.mode === 'all') {
    return undefined;
  }
  if (scope.mode === 'domains') {
    return Array.from(new Set(scope.domains.map(normalizeDomainKey).filter(Boolean)));
  }
  // mode === 'source_open_tabs'
  if (request.source.type !== 'default') {
    return ctx.getEndpointOpenDomains(request.source);
  }
  const tabs = await chrome.tabs.query({});
  const domains = new Set<string>();
  for (const t of tabs) {
    if (!t.url || (t.id !== undefined && ctx.isTabIsolated(t.id))) continue;
    try {
      const u = new URL(t.url);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        domains.add(normalizeDomainKey(u.hostname));
      }
    } catch {
      // ignore non-http URLs
    }
  }
  return Array.from(domains);
}

async function readNativeLocalStorageFromOpenTabs(
  ctx: TransferContext,
  scopeDomains: string[] | undefined,
  preferredEndpoint?: TransferEndpoint
): Promise<Record<string, Record<string, string>>> {
  const result: Record<string, Record<string, string>> = {};
  if (!chrome.scripting?.executeScript) return result;

  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return result;
  }

  const sortedTabs = [...tabs].sort((a, b) => {
    const isPref = (t: chrome.tabs.Tab) => {
      if (!preferredEndpoint) return false;
      if (preferredEndpoint.type === 'group') return t.groupId === preferredEndpoint.groupId;
      if (preferredEndpoint.type === 'tab') return t.id === preferredEndpoint.tabId;
      return false;
    };
    return (isPref(a) ? 0 : 1) - (isPref(b) ? 0 : 1);
  });

  const seenOrigins = new Set<string>();

  for (const tab of sortedTabs) {
    if (tab.id === undefined || !tab.url) continue;
    if (ctx.isTabIsolated(tab.id)) continue;

    const origin = normalizeOrigin(tab.url);
    if (!origin || seenOrigins.has(origin)) continue;

    const host = extractOriginHostname(origin);
    if (scopeDomains && scopeDomains.length > 0 && host && !matchesScopeDomains(host, scopeDomains)) {
      continue;
    }

    seenOrigins.add(origin);
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        func: () => {
          const out: Record<string, string> = {};
          try {
            for (let i = 0; i < window.localStorage.length; i++) {
              const k = window.localStorage.key(i);
              if (k !== null) {
                const v = window.localStorage.getItem(k);
                if (v !== null) out[k] = v;
              }
            }
          } catch {
            // blocked by sandboxed origin / storage disabled
          }
          return out;
        },
      });
      const entries = res?.[0]?.result as Record<string, string> | undefined;
      if (entries && Object.keys(entries).length > 0) {
        result[origin] = entries;
      }
    } catch {
      // ignore restricted tabs
    }
  }

  return result;
}

async function writeLocalStorageToOpenNativeTabs(
  ctx: TransferContext,
  sourceOrigins: Record<string, Record<string, string>>,
  scopeDomains: string[] | undefined
): Promise<{ copiedCount: number; removedCount: number }> {
  let copiedCount = 0;
  let removedCount = 0;
  if (!chrome.scripting?.executeScript) return { copiedCount, removedCount };

  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return { copiedCount, removedCount };
  }

  const appliedOrigins = new Set<string>();

  for (const tab of tabs) {
    if (tab.id === undefined || !tab.url) continue;
    if (ctx.isTabIsolated(tab.id)) continue;

    const origin = normalizeOrigin(tab.url);
    if (!origin || appliedOrigins.has(origin)) continue;

    const host = extractOriginHostname(origin);
    const hasSourceOrigin = Object.prototype.hasOwnProperty.call(sourceOrigins, origin);
    const inScope =
      hasSourceOrigin ||
      (scopeDomains && scopeDomains.length > 0 && host && matchesScopeDomains(host, scopeDomains));

    if (!inScope) continue;

    appliedOrigins.add(origin);
    const entries = sourceOrigins[origin] ?? {};

    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        func: (nextEntries: Record<string, string>) => {
          let prevCount = 0;
          let nextCount = 0;
          try {
            prevCount = window.localStorage.length;
            window.localStorage.clear();
            for (const [k, v] of Object.entries(nextEntries)) {
              window.localStorage.setItem(k, v);
              nextCount++;
            }
          } catch {
            // ignore storage errors
          }
          return { prevCount, nextCount };
        },
        args: [entries],
      });
      const stats = res?.[0]?.result as
        | { prevCount: number; nextCount: number }
        | undefined;
      if (stats) {
        removedCount += stats.prevCount;
        copiedCount += stats.nextCount;
      }
    } catch {
      // ignore restricted tabs
    }
  }

  return { copiedCount, removedCount };
}

/**
 * Executes REQ-2: Overwrite cookies (and optionally localStorage) across any combination of
 * Single Isolated Tab, Isolated Tab Group, and Chrome Default Cookie Manager.
 */
export async function executeCookieTransfer(
  request: CookieTransferRequest,
  ctx: TransferContext
): Promise<CookieTransferResult> {
  const nowMs = Date.now();
  const t = ctx.t ?? createTranslator();
  const includeLocalStorage = request.includeLocalStorage !== false;
  const defaultStoreId = await ctx.getDefaultStoreId();

  const sourceProfileId = ctx.resolveEndpointProfileId(request.source);
  const targetProfileId = ctx.resolveEndpointProfileId(request.target);

  const sourceIsDefault = request.source.type === 'default' || sourceProfileId === null;
  const targetIsDefault = request.target.type === 'default' || targetProfileId === null;

  if (endpointsEqual(request.source, request.target)) {
    throw new Error(t('err.sameEndpoint'));
  }

  if (sourceProfileId && targetProfileId && sourceProfileId === targetProfileId) {
    throw new Error(t('err.sameProfile'));
  }

  if (sourceIsDefault && targetIsDefault) {
    throw new Error(t('err.bothDefault'));
  }

  const scopeDomains = await resolveScopeDomains(request, ctx);
  if (request.scope.mode === 'domains' && (!scopeDomains || scopeDomains.length === 0)) {
    throw new Error(t('err.selectDomain'));
  }

  // 1. Read source cookies & localStorage
  let sourceCookies: VirtualCookie[] = [];
  let sourceLocalStorage: Record<string, Record<string, string>> = {};

  if (sourceIsDefault) {
    const storeId =
      request.source.type === 'default'
        ? request.source.storeId ?? defaultStoreId
        : defaultStoreId;
    const raw = await chrome.cookies.getAll(storeId ? { storeId } : {});
    sourceCookies = raw
      .map((c) => chromeCookieToVirtualCookie(c, nowMs))
      .filter((c) => !isCookieExpired(c, nowMs));

    if (includeLocalStorage) {
      sourceLocalStorage = await readNativeLocalStorageFromOpenTabs(
        ctx,
        scopeDomains,
        request.source
      );
    }
  } else {
    sourceCookies = await ctx.jarStore.getAllCookies(sourceProfileId!, nowMs);
    if (includeLocalStorage) {
      sourceLocalStorage = await ctx.lsStore.getAllOriginsMap(sourceProfileId!);
    }
  }

  if (scopeDomains && scopeDomains.length > 0) {
    sourceCookies = sourceCookies.filter((c) =>
      matchesScopeDomains(c.domain, scopeDomains)
    );
  }

  // 2. Write to target
  let copiedCount = 0;
  let removedCount = 0;
  let copiedLocalStorageCount = 0;
  let removedLocalStorageCount = 0;
  const affectedDomainsSet = new Set<string>();

  if (!targetIsDefault && targetProfileId) {
    const replaceResult = await ctx.jarStore.replaceJar(
      targetProfileId,
      sourceCookies,
      {
        domains: scopeDomains,
        nowMs,
      }
    );
    copiedCount = replaceResult.copiedCount;
    removedCount = replaceResult.removedCount;
    for (const d of replaceResult.affectedDomains) affectedDomainsSet.add(d);

    if (includeLocalStorage) {
      const lsRes = await ctx.lsStore.replaceJar(
        targetProfileId,
        sourceLocalStorage,
        { domains: scopeDomains }
      );
      copiedLocalStorageCount = lsRes.copiedCount;
      removedLocalStorageCount = lsRes.removedCount;
      for (const origin of lsRes.affectedOrigins) {
        const host = extractOriginHostname(origin);
        if (host) affectedDomainsSet.add(host);
      }
    }

    await ctx.syncProfileAfterJarChange(targetProfileId);
  } else {
    if (!request.confirmOverwriteDefault) {
      throw new Error(t('err.confirmOverwriteDefault'));
    }

    const storeId =
      request.target.type === 'default'
        ? request.target.storeId ?? defaultStoreId
        : defaultStoreId;

    const targetDomains =
      scopeDomains && scopeDomains.length > 0
        ? scopeDomains
        : Array.from(
            new Set([
              ...sourceCookies.map((c) => normalizeDomainKey(c.domain)),
              ...Object.keys(sourceLocalStorage)
                .map((o) => extractOriginHostname(o))
                .filter((h): h is string => Boolean(h)),
            ])
          );

    for (const d of targetDomains) affectedDomainsSet.add(d);

    await ctx.guardian.runWithNativeMutation(targetDomains, storeId, async () => {
      const allNative = await chrome.cookies.getAll(storeId ? { storeId } : {});
      for (const existing of allNative) {
        if (matchesScopeDomains(existing.domain, targetDomains)) {
          try {
            await chrome.cookies.remove({
              url: buildUrlForCookie({
                domain: existing.domain,
                path: existing.path,
                secure: existing.secure,
              }),
              name: existing.name,
              storeId: existing.storeId,
            });
            removedCount++;
          } catch {
            // ignore unremovable system cookies
          }
        }
      }

      for (const cookie of sourceCookies) {
        try {
          await chrome.cookies.set(
            virtualCookieToChromeSetDetails(cookie, storeId)
          );
          copiedCount++;
        } catch {
          // ignore cookies rejected by Chrome
        }
      }
    });

    if (includeLocalStorage) {
      const lsRes = await writeLocalStorageToOpenNativeTabs(
        ctx,
        sourceLocalStorage,
        scopeDomains
      );
      copiedLocalStorageCount = lsRes.copiedCount;
      removedLocalStorageCount = lsRes.removedCount;
    }
  }

  // 3. Optionally reload target tabs
  let reloadedTabCount = 0;
  if (request.autoReloadTargetTabs && request.target.type !== 'default') {
    const tabIds = await ctx.getEndpointTabIds(request.target);
    for (const tabId of tabIds) {
      try {
        await chrome.tabs.reload(tabId, { bypassCache: true });
        reloadedTabCount++;
      } catch {
        // tab may have closed
      }
    }
  }

  return {
    copiedCount,
    removedCount,
    copiedLocalStorageCount,
    removedLocalStorageCount,
    affectedDomains: Array.from(affectedDomainsSet).sort(),
    reloadedTabCount,
  };
}
