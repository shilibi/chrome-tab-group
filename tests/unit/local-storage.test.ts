import { beforeEach, describe, expect, it } from 'vitest';
import { IsolationEngine } from '../../src/background/engine';
import { VirtualLocalStorageStore } from '../../src/background/local-storage-jar';
import { installMockChrome } from './chrome-mock';

describe('VirtualLocalStorageStore & IsolationEngine localStorage support', () => {
  beforeEach(() => {
    installMockChrome();
  });

  it('stores, updates, removes, clears, and domain-scopes virtual localStorage per profile', async () => {
    const store = new VirtualLocalStorageStore();
    await store.createEmptyJar('p1');

    expect(await store.getOriginEntries('p1', 'https://app.example.com/a')).toEqual({});

    await store.setItem('p1', 'https://app.example.com/login', 'jwt', 'tok_1');
    await store.setItem('p1', 'https://app.example.com/home', 'theme', 'dark');
    await store.setItem('p1', 'https://other.site', 'keep', 'yes');

    expect(await store.getOriginEntries('p1', 'https://app.example.com')).toEqual({
      jwt: 'tok_1',
      theme: 'dark',
    });
    expect(await store.getStats('p1')).toEqual({ entryCount: 3, originCount: 2 });

    // Remove single key
    const rm = await store.removeItem('p1', 'https://app.example.com', 'theme');
    expect(rm.changed).toBe(true);
    expect(rm.oldValue).toBe('dark');
    expect(await store.getOriginEntries('p1', 'https://app.example.com')).toEqual({
      jwt: 'tok_1',
    });

    // Replace scoped to example.com preserves other.site
    const rep = await store.replaceJar(
      'p1',
      { 'https://app.example.com': { jwt: 'tok_2', role: 'admin' } },
      { domains: ['example.com'] }
    );
    expect(rep.copiedCount).toBe(2);
    expect(rep.removedCount).toBe(1);
    expect(await store.getOriginEntries('p1', 'https://app.example.com')).toEqual({
      jwt: 'tok_2',
      role: 'admin',
    });
    expect(await store.getOriginEntries('p1', 'https://other.site')).toEqual({
      keep: 'yes',
    });

    // Clear single origin
    const cleared = await store.clearOrigin('p1', 'https://app.example.com');
    expect(cleared.removedCount).toBe(2);
    expect(await store.getStats('p1')).toEqual({ entryCount: 1, originCount: 1 });
  });

  it('overwrites isolated localStorage from Group 1 -> Group 2 via transferCookies', async () => {
    const engine = new IsolationEngine();
    const t1 = await chrome.tabs.create({ url: 'https://app.test/' });
    const g1 = await chrome.tabs.group({ tabIds: [t1.id!] });
    await chrome.tabGroups.update(g1, { title: 'G1', color: 'blue' });

    const t2 = await chrome.tabs.create({ url: 'https://app.test/' });
    const g2 = await chrome.tabs.group({ tabIds: [t2.id!] });
    await chrome.tabGroups.update(g2, { title: 'G2', color: 'green' });

    const { profileId: p1 } = await engine.enableIsolation({
      groupId: g1,
      reloadTabs: false,
    });
    const { profileId: p2 } = await engine.enableIsolation({
      groupId: g2,
      reloadTabs: false,
    });

    await engine.lsStore.setItem(p1, 'https://app.test', 'jwt', 'BOB_JWT');
    await engine.lsStore.setItem(p2, 'https://app.test', 'jwt', 'CHARLIE_JWT');
    await engine.lsStore.setItem(p2, 'https://app.test', 'stale', '1');

    const res = await engine.transferCookies({
      source: { type: 'group', groupId: g1 },
      target: { type: 'group', groupId: g2 },
      scope: { mode: 'all' },
      includeLocalStorage: true,
      autoReloadTargetTabs: false,
    });

    expect(res.copiedLocalStorageCount).toBe(1);
    expect(res.removedLocalStorageCount).toBe(2);

    const g2Entries = await engine.getGroupLocalStorage(g2);
    expect(g2Entries).toEqual([
      { origin: 'https://app.test', key: 'jwt', value: 'BOB_JWT' },
    ]);

    // Clearing group clears localStorage too
    const clearRes = await engine.clearGroupCookies({ groupId: g2 });
    expect(clearRes.removedCount).toBe(1);
    expect(await engine.getGroupLocalStorage(g2)).toEqual([]);
  });
});
