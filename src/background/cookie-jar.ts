import {
  domainMatches,
  getCookieIdentityKey,
  isCookieExpired,
  matchCookiesForUrl,
  normalizeDomainKey,
  parseSetCookieHeader,
} from '../shared/rfc6265';
import type {
  DomainCookieSummary,
  VirtualCookie,
  VirtualCookieJar,
} from '../shared/types';
import {
  loadJarFromStorage,
  removeJarFromStorage,
  saveJarToStorage,
} from './storage';

export interface JarMutationResult {
  changed: boolean;
  domainKey: string | null;
  cookie: VirtualCookie | null;
  removed: boolean;
}

export class VirtualCookieJarStore {
  private readonly cache = new Map<string, VirtualCookieJar>();

  async getOrCreateJar(profileId: string): Promise<VirtualCookieJar> {
    const cached = this.cache.get(profileId);
    if (cached) return cached;

    const loaded = await loadJarFromStorage(profileId);
    if (loaded) {
      this.cache.set(profileId, loaded);
      return loaded;
    }

    const fresh: VirtualCookieJar = {
      profileId,
      domains: {},
      updatedAt: Date.now(),
    };
    this.cache.set(profileId, fresh);
    await saveJarToStorage(fresh);
    return fresh;
  }

  async createEmptyJar(profileId: string): Promise<VirtualCookieJar> {
    const fresh: VirtualCookieJar = {
      profileId,
      domains: {},
      updatedAt: Date.now(),
    };
    this.cache.set(profileId, fresh);
    await saveJarToStorage(fresh);
    return fresh;
  }

  async deleteJar(profileId: string): Promise<void> {
    this.cache.delete(profileId);
    await removeJarFromStorage(profileId);
  }

  clearMemoryCache(): void {
    this.cache.clear();
  }

  async applySetCookie(
    profileId: string,
    headerValue: string,
    requestUrl: string,
    options?: {
      fromDocumentJs?: boolean;
      nowMs?: number;
    }
  ): Promise<JarMutationResult> {
    const nowMs = options?.nowMs ?? Date.now();
    const fromDocumentJs = options?.fromDocumentJs ?? false;

    const parsed = parseSetCookieHeader(headerValue, requestUrl, {
      nowMs,
      fromDocumentJs,
    });
    if (!parsed) {
      return { changed: false, domainKey: null, cookie: null, removed: false };
    }

    const jar = await this.getOrCreateJar(profileId);
    const domainKey = normalizeDomainKey(parsed.domain);
    const bucket = jar.domains[domainKey] ?? [];
    const targetId = getCookieIdentityKey(parsed);
    const existingIdx = bucket.findIndex(
      (c) => getCookieIdentityKey(c) === targetId
    );

    // RFC 6265 §5.3: non-HTTP API cannot overwrite or delete an existing HttpOnly cookie
    if (fromDocumentJs && existingIdx !== -1 && bucket[existingIdx].httpOnly) {
      return { changed: false, domainKey, cookie: null, removed: false };
    }

    const expired = isCookieExpired(parsed, nowMs);

    if (expired) {
      if (existingIdx === -1) {
        return { changed: false, domainKey, cookie: null, removed: false };
      }
      bucket.splice(existingIdx, 1);
      if (bucket.length === 0) {
        delete jar.domains[domainKey];
      } else {
        jar.domains[domainKey] = bucket;
      }
      jar.updatedAt = nowMs;
      await saveJarToStorage(jar);
      return { changed: true, domainKey, cookie: parsed, removed: true };
    }

    if (existingIdx !== -1) {
      // Preserve original creationTime per RFC 6265 §5.3 step 11
      parsed.creationTime = bucket[existingIdx].creationTime;
      bucket[existingIdx] = parsed;
    } else {
      bucket.push(parsed);
    }

    jar.domains[domainKey] = bucket;
    jar.updatedAt = nowMs;
    await saveJarToStorage(jar);
    return { changed: true, domainKey, cookie: parsed, removed: false };
  }

  /**
   * Applies multiple Set-Cookie headers from a single HTTP response in-memory first,
   * then persists once. Allows callers to rebuild DNR rules immediately before disk I/O
   * completes (critical for fast 302 SSO login redirects like passport.shop.jd.com).
   */
  async applySetCookiesBatch(
    profileId: string,
    headerValues: string[],
    requestUrl: string,
    options?: {
      fromDocumentJs?: boolean;
      nowMs?: number;
    }
  ): Promise<{
    changed: boolean;
    parsedCookies: VirtualCookie[];
    flush: () => Promise<void>;
  }> {
    const nowMs = options?.nowMs ?? Date.now();
    const fromDocumentJs = options?.fromDocumentJs ?? false;
    const jar = await this.getOrCreateJar(profileId);

    let changed = false;
    const parsedCookies: VirtualCookie[] = [];

    for (const headerValue of headerValues) {
      const parsed = parseSetCookieHeader(headerValue, requestUrl, {
        nowMs,
        fromDocumentJs,
      });
      if (!parsed) continue;

      const domainKey = normalizeDomainKey(parsed.domain);
      const bucket = jar.domains[domainKey] ?? [];
      const targetId = getCookieIdentityKey(parsed);
      const existingIdx = bucket.findIndex(
        (c) => getCookieIdentityKey(c) === targetId
      );

      if (fromDocumentJs && existingIdx !== -1 && bucket[existingIdx].httpOnly) {
        continue;
      }

      parsedCookies.push(parsed);
      const expired = isCookieExpired(parsed, nowMs);

      if (expired) {
        if (existingIdx !== -1) {
          bucket.splice(existingIdx, 1);
          if (bucket.length === 0) {
            delete jar.domains[domainKey];
          } else {
            jar.domains[domainKey] = bucket;
          }
          changed = true;
        }
      } else {
        if (existingIdx !== -1) {
          parsed.creationTime = bucket[existingIdx].creationTime;
          bucket[existingIdx] = parsed;
        } else {
          bucket.push(parsed);
        }
        jar.domains[domainKey] = bucket;
        changed = true;
      }
    }

    if (changed) {
      jar.updatedAt = nowMs;
    }

    return {
      changed,
      parsedCookies,
      flush: async () => {
        if (changed) {
          await saveJarToStorage(jar);
        }
      },
    };
  }

  async getAllCookies(
    profileId: string,
    nowMs: number = Date.now()
  ): Promise<VirtualCookie[]> {
    const jar = await this.getOrCreateJar(profileId);
    const all: VirtualCookie[] = [];
    for (const list of Object.values(jar.domains)) {
      for (const cookie of list) {
        if (!isCookieExpired(cookie, nowMs)) {
          all.push(cookie);
        }
      }
    }
    return all;
  }

  async getCookiesForUrl(
    profileId: string,
    url: string,
    options?: {
      includeHttpOnly?: boolean;
      isThirdParty?: boolean;
      nowMs?: number;
    }
  ): Promise<VirtualCookie[]> {
    const all = await this.getAllCookies(profileId, options?.nowMs);
    return matchCookiesForUrl(all, url, options);
  }

  async getDomainSummaries(
    profileId: string,
    nowMs: number = Date.now()
  ): Promise<DomainCookieSummary[]> {
    const jar = await this.getOrCreateJar(profileId);
    const summaries: DomainCookieSummary[] = [];

    for (const [domain, list] of Object.entries(jar.domains)) {
      const valid = list.filter((c) => !isCookieExpired(c, nowMs));
      if (valid.length === 0) continue;
      summaries.push({
        domain,
        cookieCount: valid.length,
        httpOnlyCount: valid.filter((c) => c.httpOnly).length,
        secureCount: valid.filter((c) => c.secure).length,
      });
    }

    summaries.sort((a, b) => a.domain.localeCompare(b.domain));
    return summaries;
  }

  async getStats(
    profileId: string,
    nowMs: number = Date.now()
  ): Promise<{ cookieCount: number; domainCount: number }> {
    const summaries = await this.getDomainSummaries(profileId, nowMs);
    let cookieCount = 0;
    for (const s of summaries) {
      cookieCount += s.cookieCount;
    }
    return { cookieCount, domainCount: summaries.length };
  }

  async replaceJar(
    profileId: string,
    cookies: VirtualCookie[],
    options?: {
      domains?: string[];
      nowMs?: number;
    }
  ): Promise<{ copiedCount: number; removedCount: number; affectedDomains: string[] }> {
    const nowMs = options?.nowMs ?? Date.now();
    const jar = await this.getOrCreateJar(profileId);
    const affected = new Set<string>();
    let removedCount = 0;

    if (options?.domains && options.domains.length > 0) {
      const normalizedScope = options.domains.map(normalizeDomainKey);
      for (const existingDomain of Object.keys(jar.domains)) {
        if (
          normalizedScope.some(
            (scopeDomain) =>
              existingDomain === scopeDomain ||
              domainMatches(existingDomain, scopeDomain, false) ||
              domainMatches(scopeDomain, existingDomain, false)
          )
        ) {
          removedCount += jar.domains[existingDomain]?.length ?? 0;
          delete jar.domains[existingDomain];
          affected.add(existingDomain);
        }
      }
    } else {
      for (const [existingDomain, list] of Object.entries(jar.domains)) {
        removedCount += list.length;
        affected.add(existingDomain);
      }
      jar.domains = {};
    }

    let copiedCount = 0;
    for (const rawCookie of cookies) {
      if (isCookieExpired(rawCookie, nowMs)) continue;
      const cloned: VirtualCookie = {
        ...rawCookie,
        lastAccessedTime: nowMs,
      };
      const domainKey = normalizeDomainKey(cloned.domain);
      const bucket = jar.domains[domainKey] ?? [];
      const targetId = getCookieIdentityKey(cloned);
      const idx = bucket.findIndex((c) => getCookieIdentityKey(c) === targetId);
      if (idx !== -1) {
        bucket[idx] = cloned;
      } else {
        bucket.push(cloned);
      }
      jar.domains[domainKey] = bucket;
      affected.add(domainKey);
      copiedCount++;
    }

    jar.updatedAt = nowMs;
    await saveJarToStorage(jar);

    return {
      copiedCount,
      removedCount,
      affectedDomains: Array.from(affected).sort(),
    };
  }

  async clearJar(
    profileId: string,
    domains?: string[]
  ): Promise<{ removedCount: number }> {
    const jar = await this.getOrCreateJar(profileId);
    let removedCount = 0;

    if (domains && domains.length > 0) {
      const normalized = new Set(domains.map(normalizeDomainKey));
      for (const key of Object.keys(jar.domains)) {
        if (normalized.has(key)) {
          removedCount += jar.domains[key]?.length ?? 0;
          delete jar.domains[key];
        }
      }
    } else {
      for (const list of Object.values(jar.domains)) {
        removedCount += list.length;
      }
      jar.domains = {};
    }

    jar.updatedAt = Date.now();
    await saveJarToStorage(jar);
    return { removedCount };
  }

  async deleteSingleCookie(
    profileId: string,
    domain: string,
    path: string,
    name: string
  ): Promise<boolean> {
    const jar = await this.getOrCreateJar(profileId);
    const domainKey = normalizeDomainKey(domain);
    const bucket = jar.domains[domainKey];
    if (!bucket) return false;

    const before = bucket.length;
    const filtered = bucket.filter(
      (c) =>
        !(
          c.name === name &&
          c.path === path &&
          normalizeDomainKey(c.domain) === domainKey
        )
    );
    if (filtered.length === before) return false;

    if (filtered.length === 0) {
      delete jar.domains[domainKey];
    } else {
      jar.domains[domainKey] = filtered;
    }
    jar.updatedAt = Date.now();
    await saveJarToStorage(jar);
    return true;
  }

  async pruneExpired(
    profileId: string,
    nowMs: number = Date.now()
  ): Promise<number> {
    const jar = await this.getOrCreateJar(profileId);
    let pruned = 0;
    for (const [domainKey, list] of Object.entries(jar.domains)) {
      const kept = list.filter((c) => !isCookieExpired(c, nowMs));
      pruned += list.length - kept.length;
      if (kept.length === 0) {
        delete jar.domains[domainKey];
      } else {
        jar.domains[domainKey] = kept;
      }
    }
    if (pruned > 0) {
      jar.updatedAt = nowMs;
      await saveJarToStorage(jar);
    }
    return pruned;
  }

  async clearSessionCookies(profileId: string): Promise<number> {
    const jar = await this.getOrCreateJar(profileId);
    let removed = 0;
    for (const [domainKey, list] of Object.entries(jar.domains)) {
      const kept = list.filter((c) => !c.session);
      removed += list.length - kept.length;
      if (kept.length === 0) {
        delete jar.domains[domainKey];
      } else {
        jar.domains[domainKey] = kept;
      }
    }
    if (removed > 0) {
      jar.updatedAt = Date.now();
      await saveJarToStorage(jar);
    }
    return removed;
  }
}
