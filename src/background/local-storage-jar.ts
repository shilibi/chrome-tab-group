import { domainMatches, normalizeDomainKey } from '../shared/rfc6265';
import type {
  LocalStorageEntry,
  VirtualLocalStorageJar,
} from '../shared/types';
import {
  loadLocalStorageJarFromStorage,
  removeLocalStorageJarFromStorage,
  saveLocalStorageJarToStorage,
} from './storage';

export function normalizeOrigin(urlOrOrigin: string): string | null {
  try {
    const parsed = new URL(urlOrOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function extractOriginHostname(origin: string): string | null {
  try {
    return normalizeDomainKey(new URL(origin).hostname);
  } catch {
    return null;
  }
}

function originMatchesDomains(origin: string, domains: string[]): boolean {
  const host = extractOriginHostname(origin);
  if (!host) return false;
  return domains.some((raw) => {
    const d = normalizeDomainKey(raw);
    return (
      host === d ||
      domainMatches(host, d, false) ||
      domainMatches(d, host, false)
    );
  });
}

/**
 * Manages per-group isolated localStorage data, sharded per profileId
 * in chrome.storage.local (key: `tgci:ls:${profileId}`).
 */
export class VirtualLocalStorageStore {
  private readonly cache = new Map<string, VirtualLocalStorageJar>();

  async getOrCreateJar(profileId: string): Promise<VirtualLocalStorageJar> {
    const cached = this.cache.get(profileId);
    if (cached) return cached;

    const loaded = await loadLocalStorageJarFromStorage(profileId);
    if (loaded) {
      this.cache.set(profileId, loaded);
      return loaded;
    }

    const fresh: VirtualLocalStorageJar = {
      profileId,
      origins: {},
      updatedAt: Date.now(),
    };
    this.cache.set(profileId, fresh);
    await saveLocalStorageJarToStorage(fresh);
    return fresh;
  }

  async createEmptyJar(profileId: string): Promise<VirtualLocalStorageJar> {
    const fresh: VirtualLocalStorageJar = {
      profileId,
      origins: {},
      updatedAt: Date.now(),
    };
    this.cache.set(profileId, fresh);
    await saveLocalStorageJarToStorage(fresh);
    return fresh;
  }

  async deleteJar(profileId: string): Promise<void> {
    this.cache.delete(profileId);
    await removeLocalStorageJarFromStorage(profileId);
  }

  clearMemoryCache(): void {
    this.cache.clear();
  }

  async getOriginEntries(
    profileId: string,
    urlOrOrigin: string
  ): Promise<Record<string, string>> {
    const origin = normalizeOrigin(urlOrOrigin);
    if (!origin) return {};
    const jar = await this.getOrCreateJar(profileId);
    return { ...(jar.origins[origin] ?? {}) };
  }

  async getAllOriginsMap(
    profileId: string
  ): Promise<Record<string, Record<string, string>>> {
    const jar = await this.getOrCreateJar(profileId);
    const out: Record<string, Record<string, string>> = {};
    for (const [origin, map] of Object.entries(jar.origins)) {
      if (Object.keys(map).length > 0) {
        out[origin] = { ...map };
      }
    }
    return out;
  }

  async getAllEntries(
    profileId: string,
    originFilter?: string
  ): Promise<LocalStorageEntry[]> {
    const jar = await this.getOrCreateJar(profileId);
    const entries: LocalStorageEntry[] = [];
    const filter = originFilter?.trim().toLowerCase();

    for (const [origin, map] of Object.entries(jar.origins)) {
      if (filter && !origin.toLowerCase().includes(filter)) continue;
      for (const [key, value] of Object.entries(map)) {
        entries.push({ origin, key, value });
      }
    }

    entries.sort((a, b) => {
      if (a.origin !== b.origin) return a.origin.localeCompare(b.origin);
      return a.key.localeCompare(b.key);
    });
    return entries;
  }

  async getStats(
    profileId: string
  ): Promise<{ entryCount: number; originCount: number }> {
    const jar = await this.getOrCreateJar(profileId);
    let entryCount = 0;
    let originCount = 0;
    for (const map of Object.values(jar.origins)) {
      const count = Object.keys(map).length;
      if (count > 0) {
        originCount++;
        entryCount += count;
      }
    }
    return { entryCount, originCount };
  }

  async setItem(
    profileId: string,
    urlOrOrigin: string,
    key: string,
    value: string
  ): Promise<{
    changed: boolean;
    origin: string | null;
    oldValue: string | null;
  }> {
    const origin = normalizeOrigin(urlOrOrigin);
    if (!origin) return { changed: false, origin: null, oldValue: null };

    const jar = await this.getOrCreateJar(profileId);
    const map = jar.origins[origin] ?? {};
    const oldValue = Object.prototype.hasOwnProperty.call(map, key)
      ? map[key]
      : null;

    if (oldValue === value) {
      return { changed: false, origin, oldValue };
    }

    map[key] = value;
    jar.origins[origin] = map;
    jar.updatedAt = Date.now();
    await saveLocalStorageJarToStorage(jar);
    return { changed: true, origin, oldValue };
  }

  async removeItem(
    profileId: string,
    urlOrOrigin: string,
    key: string
  ): Promise<{
    changed: boolean;
    origin: string | null;
    oldValue: string | null;
  }> {
    const origin = normalizeOrigin(urlOrOrigin);
    if (!origin) return { changed: false, origin: null, oldValue: null };

    const jar = await this.getOrCreateJar(profileId);
    const map = jar.origins[origin];
    if (!map || !Object.prototype.hasOwnProperty.call(map, key)) {
      return { changed: false, origin, oldValue: null };
    }

    const oldValue = map[key];
    delete map[key];
    if (Object.keys(map).length === 0) {
      delete jar.origins[origin];
    }
    jar.updatedAt = Date.now();
    await saveLocalStorageJarToStorage(jar);
    return { changed: true, origin, oldValue };
  }

  async clearOrigin(
    profileId: string,
    urlOrOrigin: string
  ): Promise<{ changed: boolean; origin: string | null; removedCount: number }> {
    const origin = normalizeOrigin(urlOrOrigin);
    if (!origin) return { changed: false, origin: null, removedCount: 0 };

    const jar = await this.getOrCreateJar(profileId);
    const map = jar.origins[origin];
    const removedCount = map ? Object.keys(map).length : 0;
    if (removedCount === 0) {
      return { changed: false, origin, removedCount: 0 };
    }

    delete jar.origins[origin];
    jar.updatedAt = Date.now();
    await saveLocalStorageJarToStorage(jar);
    return { changed: true, origin, removedCount };
  }

  async clearJar(
    profileId: string,
    domains?: string[]
  ): Promise<{ removedCount: number }> {
    const jar = await this.getOrCreateJar(profileId);
    let removedCount = 0;

    if (domains && domains.length > 0) {
      for (const origin of Object.keys(jar.origins)) {
        if (originMatchesDomains(origin, domains)) {
          removedCount += Object.keys(jar.origins[origin] ?? {}).length;
          delete jar.origins[origin];
        }
      }
    } else {
      for (const map of Object.values(jar.origins)) {
        removedCount += Object.keys(map).length;
      }
      jar.origins = {};
    }

    jar.updatedAt = Date.now();
    await saveLocalStorageJarToStorage(jar);
    return { removedCount };
  }

  async replaceJar(
    profileId: string,
    sourceOrigins: Record<string, Record<string, string>>,
    options?: {
      domains?: string[];
    }
  ): Promise<{
    copiedCount: number;
    removedCount: number;
    affectedOrigins: string[];
  }> {
    const jar = await this.getOrCreateJar(profileId);
    const affected = new Set<string>();
    let removedCount = 0;

    if (options?.domains && options.domains.length > 0) {
      for (const existingOrigin of Object.keys(jar.origins)) {
        if (originMatchesDomains(existingOrigin, options.domains)) {
          removedCount += Object.keys(jar.origins[existingOrigin] ?? {}).length;
          delete jar.origins[existingOrigin];
          affected.add(existingOrigin);
        }
      }
    } else {
      for (const [existingOrigin, map] of Object.entries(jar.origins)) {
        removedCount += Object.keys(map).length;
        affected.add(existingOrigin);
      }
      jar.origins = {};
    }

    let copiedCount = 0;
    for (const [rawOrigin, entries] of Object.entries(sourceOrigins)) {
      const origin = normalizeOrigin(rawOrigin);
      if (!origin) continue;
      if (
        options?.domains &&
        options.domains.length > 0 &&
        !originMatchesDomains(origin, options.domains)
      ) {
        continue;
      }

      const cloned: Record<string, string> = {};
      for (const [k, v] of Object.entries(entries)) {
        cloned[k] = String(v);
        copiedCount++;
      }

      if (Object.keys(cloned).length > 0) {
        jar.origins[origin] = cloned;
        affected.add(origin);
      }
    }

    jar.updatedAt = Date.now();
    await saveLocalStorageJarToStorage(jar);

    return {
      copiedCount,
      removedCount,
      affectedOrigins: Array.from(affected).sort(),
    };
  }
}
