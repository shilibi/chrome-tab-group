import { beforeEach, describe, expect, it } from 'vitest';
import { IsolationEngine } from '../../src/background/engine';
import { installMockChrome, type MockChromeEnv } from './chrome-mock';

describe('IsolationEngine End-to-End Logic (REQ-0, REQ-1, REQ-2)', () => {
  let env: MockChromeEnv;
  let engine: IsolationEngine;

  beforeEach(async () => {
    env = installMockChrome();
    engine = new IsolationEngine();

    // Wire native cookie onChanged to guardian just like background/index.ts
    chrome.cookies.onChanged.addListener((info) => {
      void engine.guardian.handleNativeCookieChanged(info);
    });

    // Seed native browser cookie (User A logged in on default Chrome)
    await chrome.cookies.set({
      url: 'https://app.test/',
      name: 'session',
      value: 'USER_A_NATIVE',
      path: '/',
      secure: true,
      httpOnly: true,
    });
    await chrome.cookies.set({
      url: 'https://other.test/',
      name: 'keep',
      value: 'OTHER_SITE_NATIVE',
      path: '/',
      secure: true,
    });

    // Create 3 tab groups: G1 (tab 1), G2 (tab 2), G3 (tab 3) + 1 ungrouped tab (tab 4)
    const t1 = await chrome.tabs.create({ url: 'https://app.test/' });
    const g1 = await chrome.tabs.group({ tabIds: [t1.id!] });
    await chrome.tabGroups.update(g1, { title: 'Group 1', color: 'blue' });

    const t2 = await chrome.tabs.create({ url: 'https://app.test/' });
    const g2 = await chrome.tabs.group({ tabIds: [t2.id!] });
    await chrome.tabGroups.update(g2, { title: 'Group 2', color: 'green' });

    const t3 = await chrome.tabs.create({ url: 'https://app.test/' });
    const g3 = await chrome.tabs.group({ tabIds: [t3.id!] });
    await chrome.tabGroups.update(g3, { title: 'Group 3', color: 'orange' });

    await chrome.tabs.create({ url: 'https://app.test/' }); // ungrouped
  });

  it('REQ-0: leaves all tab groups untouched with 0 DNR rules by default', async () => {
    const snap = await engine.getSnapshot();
    expect(snap.groups).toHaveLength(3);
    expect(snap.groups.every((g) => g.mode === 'default')).toBe(true);
    expect(snap.quota.usedSessionRules).toBe(0);
    expect(env.sessionRules).toHaveLength(0);
    expect(snap.ungroupedTabCount).toBe(1);
  });

  it('REQ-1: enables empty cookie isolation, captures isolated Set-Cookie, and protects native default cookies', async () => {
    const snapBefore = await engine.getSnapshot();
    const g1 = snapBefore.groups.find((g) => g.title === 'Group 1')!;
    const g1TabId = g1.tabs[0].id;

    // Enable empty cookie isolation on Group 1
    await engine.enableIsolation({
      groupId: g1.groupId,
      startEmpty: true,
      reloadTabs: true,
    });

    expect(env.reloadedTabIds).toContain(g1TabId);
    // Only base strip rule exists initially (empty cookies)
    expect(env.sessionRules).toHaveLength(1);
    expect(env.sessionRules[0].action.requestHeaders).toEqual([
      { header: 'cookie', operation: 'remove' },
    ]);
    expect(env.sessionRules[0].condition.tabIds).toEqual([g1TabId]);

    // Simulate Group 1 logging in as USER_B:
    // Chrome's network stack writes Set-Cookie to native store while notifying onHeadersReceived
    await engine.handleBeforeRequest({ tabId: g1TabId, url: 'https://app.test/login' });
    await chrome.cookies.set({
      url: 'https://app.test/',
      name: 'session',
      value: 'USER_B_ISOLATED',
      path: '/',
      secure: true,
      httpOnly: true,
    });
    await engine.handleHeadersReceived({
      tabId: g1TabId,
      url: 'https://app.test/login',
      responseHeaders: [
        {
          name: 'Set-Cookie',
          value: 'session=USER_B_ISOLATED; Path=/; Secure; HttpOnly',
        },
        {
          name: 'Set-Cookie',
          value: 'only_in_g1=hello; Path=/; Secure',
        },
      ],
    });

    // 1. Group 1's virtual jar now contains USER_B_ISOLATED and only_in_g1
    const g1Cookies = await engine.getGroupCookies(g1.groupId);
    expect(g1Cookies.map((c) => `${c.name}=${c.value}`).sort()).toEqual([
      'only_in_g1=hello',
      'session=USER_B_ISOLATED',
    ]);

    // 2. Group 1's DNR rules now inject USER_B_ISOLATED
    const injectRule = env.sessionRules.find(
      (r) =>
        r.condition.tabIds?.includes(g1TabId) &&
        r.action.requestHeaders?.[0].operation === 'set'
    );
    expect(injectRule).toBeDefined();
    expect(injectRule!.action.requestHeaders![0].value).toContain(
      'session=USER_B_ISOLATED'
    );

    // 3. Chrome's native default store was rolled back cleanly to USER_A_NATIVE (zero pollution!)
    const nativeApp = await chrome.cookies.getAll({ domain: 'app.test' });
    expect(nativeApp).toHaveLength(1);
    expect(nativeApp[0].name).toBe('session');
    expect(nativeApp[0].value).toBe('USER_A_NATIVE');

    // 4. Calling enableIsolation again on an already-isolated group is idempotent (preserves data)
    const profileId = engine.getProfileIdForGroup(g1.groupId)!;
    await engine.lsStore.setItem(profileId, 'https://app.test', 'jwt', 'BOB_JWT');
    const reloadsBefore = env.reloadedTabIds.length;

    await engine.enableIsolation({
      groupId: g1.groupId,
      startEmpty: true,
      reloadTabs: true,
    });

    expect(env.reloadedTabIds.length).toBe(reloadsBefore);
    expect((await engine.getGroupCookies(g1.groupId)).length).toBe(2);
    expect(await engine.getGroupLocalStorage(g1.groupId)).toEqual([
      { origin: 'https://app.test', key: 'jwt', value: 'BOB_JWT' },
    ]);
  });

  it('REQ-2: overwrites cookies from Group 1 -> Group 2, Default -> Group 3, and Group 1 -> Default', async () => {
    const snap = await engine.getSnapshot();
    const g1 = snap.groups.find((g) => g.title === 'Group 1')!;
    const g2 = snap.groups.find((g) => g.title === 'Group 2')!;
    const g3 = snap.groups.find((g) => g.title === 'Group 3')!;

    await engine.enableIsolation({ groupId: g1.groupId, reloadTabs: false });
    await engine.enableIsolation({ groupId: g2.groupId, reloadTabs: false });
    await engine.enableIsolation({ groupId: g3.groupId, reloadTabs: false });

    // Seed G1 with USER_B, G2 with USER_C
    await engine.handleHeadersReceived({
      tabId: g1.tabs[0].id,
      url: 'https://app.test/login',
      responseHeaders: [
        { name: 'Set-Cookie', value: 'session=USER_B; Path=/; Secure; HttpOnly' },
      ],
    });
    await engine.handleHeadersReceived({
      tabId: g2.tabs[0].id,
      url: 'https://app.test/login',
      responseHeaders: [
        { name: 'Set-Cookie', value: 'session=USER_C; Path=/; Secure; HttpOnly' },
        { name: 'Set-Cookie', value: 'stale_c=old; Path=/; Secure' },
      ],
    });

    // 1. Overwrite Group 1 -> Group 2 (all)
    const res12 = await engine.transferCookies({
      source: { type: 'group', groupId: g1.groupId },
      target: { type: 'group', groupId: g2.groupId },
      scope: { mode: 'all' },
      autoReloadTargetTabs: true,
    });
    expect(res12.copiedCount).toBe(1);
    expect(res12.removedCount).toBe(2);
    expect(res12.reloadedTabCount).toBe(1);

    const g2Cookies = await engine.getGroupCookies(g2.groupId);
    expect(g2Cookies).toHaveLength(1);
    expect(g2Cookies[0].value).toBe('USER_B');

    // 2. Overwrite Default -> Group 3 (scoped to source_open_tabs -> app.test only!)
    const resDef3 = await engine.transferCookies({
      source: { type: 'default' },
      target: { type: 'group', groupId: g3.groupId },
      scope: { mode: 'source_open_tabs' },
      autoReloadTargetTabs: false,
    });
    expect(resDef3.copiedCount).toBe(1);
    const g3Cookies = await engine.getGroupCookies(g3.groupId);
    expect(g3Cookies).toHaveLength(1);
    expect(g3Cookies[0].value).toBe('USER_A_NATIVE');

    // 3. Overwrite Group 1 -> Default requires confirmation
    await expect(
      engine.transferCookies({
        source: { type: 'group', groupId: g1.groupId },
        target: { type: 'default' },
        scope: { mode: 'all' },
        autoReloadTargetTabs: false,
        confirmOverwriteDefault: false,
      })
    ).rejects.toThrow(/二次确认|confirmation/i);

    // Confirmed Group 1 -> Default replaces app.test but preserves unrelated other.test!
    const res1Def = await engine.transferCookies({
      source: { type: 'group', groupId: g1.groupId },
      target: { type: 'default' },
      scope: { mode: 'all' },
      autoReloadTargetTabs: false,
      confirmOverwriteDefault: true,
    });
    expect(res1Def.copiedCount).toBe(1);
    const nativeApp = await chrome.cookies.getAll({ domain: 'app.test' });
    const nativeOther = await chrome.cookies.getAll({ domain: 'other.test' });
    expect(nativeApp[0].value).toBe('USER_B');
    expect(nativeOther[0].value).toBe('OTHER_SITE_NATIVE');
  });

  it('handles tab move out, group close archiving, and Service Worker re-hydration cleanly', async () => {
    const snap = await engine.getSnapshot();
    const g1 = snap.groups.find((g) => g.title === 'Group 1')!;
    const tabId = g1.tabs[0].id;

    await engine.enableIsolation({ groupId: g1.groupId, reloadTabs: false });
    await engine.handleHeadersReceived({
      tabId,
      url: 'https://app.test/login',
      responseHeaders: [
        { name: 'Set-Cookie', value: 'session=PERSISTED; Path=/; Secure' },
      ],
    });

    // Simulate Service Worker restart: instantiate fresh IsolationEngine over same storage!
    const restartedEngine = new IsolationEngine();
    await restartedEngine.ensureHydrated();
    expect(restartedEngine.isTabIsolated(tabId)).toBe(true);
    const cookiesAfterRestart = await restartedEngine.getGroupCookies(g1.groupId);
    expect(cookiesAfterRestart[0].value).toBe('PERSISTED');

    // Move tab out of isolated group (to ungrouped)
    const liveTab = env.tabs.get(tabId)!;
    liveTab.groupId = -1;
    await restartedEngine.handleTabUpdated(tabId, {}, liveTab);
    expect(restartedEngine.isTabIsolated(tabId)).toBe(false);
    expect(env.sessionRules).toHaveLength(0);

    // Close the isolated group -> archived cleanly
    const liveGroup = env.groups.get(g1.groupId)!;
    env.groups.delete(g1.groupId);
    await restartedEngine.handleTabGroupRemoved(liveGroup);

    const finalSnap = await restartedEngine.getSnapshot();
    expect(finalSnap.archivedProfiles).toHaveLength(1);
    expect(finalSnap.archivedProfiles[0].cookieCount).toBe(1);
  });

  it('prevents duplicate DNR rule IDs under concurrent multi-tab creation and cookie updates', async () => {
    const [tabA, tabB, tabC] = await Promise.all([
      engine.createIsolatedTab({ url: 'https://app.test/a' }),
      engine.createIsolatedTab({ url: 'https://app.test/b' }),
      engine.createIsolatedTab({ url: 'https://app.test/c' }),
    ]);

    expect(new Set([tabA.profileId, tabB.profileId, tabC.profileId]).size).toBe(3);

    const baseIds = env.sessionRules.map((r) => r.id);
    expect(baseIds).toHaveLength(3);
    expect(new Set(baseIds).size).toBe(3);

    // Concurrent Set-Cookie arrivals across all 3 tabs must never collide on injectRuleIds
    await Promise.all([
      engine.handleHeadersReceived({
        tabId: tabA.tabId,
        url: 'https://app.test/a',
        responseHeaders: [
          { name: 'Set-Cookie', value: 'session=USER_A; Path=/; Secure; HttpOnly' },
        ],
      }),
      engine.handleHeadersReceived({
        tabId: tabB.tabId,
        url: 'https://app.test/b',
        responseHeaders: [
          { name: 'Set-Cookie', value: 'session=USER_B; Path=/; Secure; HttpOnly' },
        ],
      }),
      engine.handleHeadersReceived({
        tabId: tabC.tabId,
        url: 'https://app.test/c',
        responseHeaders: [
          { name: 'Set-Cookie', value: 'session=USER_C; Path=/; Secure; HttpOnly' },
        ],
      }),
    ]);

    const allRuleIds = env.sessionRules.map((r) => r.id);
    expect(allRuleIds.length).toBeGreaterThanOrEqual(6);
    expect(new Set(allRuleIds).size).toBe(allRuleIds.length);
  });

  it('self-heals when an orphaned Chrome DNR rule id=1 exists outside sessionState', async () => {
    // Seed an orphaned live session rule with id=1 (e.g. left behind after SW termination/desync)
    env.sessionRules.push({
      id: 1,
      priority: 10,
      action: {
        type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
        requestHeaders: [
          {
            header: 'cookie',
            operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation,
          },
        ],
        responseHeaders: [
          {
            header: 'server-timing',
            operation: 'append' as chrome.declarativeNetRequest.HeaderOperation,
            value: 'tgci;desc="dead-profile-id"',
          },
        ],
      },
      condition: {
        tabIds: [99999],
        resourceTypes: ['main_frame' as chrome.declarativeNetRequest.ResourceType],
      },
    });

    // Creating two isolated tabs sequentially must NOT fail with "Rule with id 1 does not have a unique ID"
    const first = await engine.createIsolatedTab({ url: 'https://app.test/1' });
    const second = await engine.createIsolatedTab({ url: 'https://app.test/2' });

    const ids = env.sessionRules.map((r) => r.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(
      env.sessionRules.some((r) => r.condition.tabIds?.includes(first.tabId))
    ).toBe(true);
    expect(
      env.sessionRules.some((r) => r.condition.tabIds?.includes(second.tabId))
    ).toBe(true);
    expect(
      env.sessionRules.some((r) => r.condition.tabIds?.includes(99999))
    ).toBe(false);
  });

  it('does not leak orphaned DNR rules when a tab closes concurrently with a Set-Cookie DNR rebuild', async () => {
    const created = await engine.createIsolatedTab({ url: 'https://app.test/1' });

    // Race Set-Cookie rebuild against tab closure
    await Promise.all([
      engine.handleHeadersReceived({
        tabId: created.tabId,
        url: 'https://app.test/login',
        responseHeaders: [
          { name: 'Set-Cookie', value: 'session=RACE; Path=/; Secure' },
        ],
      }),
      (async () => {
        env.tabs.delete(created.tabId);
        await engine.handleTabRemoved(created.tabId);
      })(),
    ]);

    // Zero rules should remain after the closed tab's operations settle
    expect(env.sessionRules).toHaveLength(0);

    // Creating a new isolated tab afterwards must succeed cleanly
    const next = await engine.createIsolatedTab({ url: 'https://app.test/2' });
    expect(env.sessionRules).toHaveLength(1);
    expect(env.sessionRules[0].condition.tabIds).toEqual([next.tabId]);
  });

  it('clears orphaned live DNR rules during resetAllData', async () => {
    env.sessionRules.push({
      id: 1,
      priority: 10,
      action: {
        type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
        requestHeaders: [
          {
            header: 'cookie',
            operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation,
          },
        ],
      },
      condition: {
        tabIds: [88888],
        resourceTypes: ['main_frame' as chrome.declarativeNetRequest.ResourceType],
      },
    });

    await engine.resetAllData();
    expect(env.sessionRules).toHaveLength(0);
  });

  it('recovers cleanly after extension disable/re-enable (session storage wiped while DNR session rules survive)', async () => {
    // 1. Before disabling: user has an isolated tab with a cookie and live DNR rule id=1
    const oldTab = await engine.createIsolatedTab({ url: 'https://app.test/before' });
    await engine.handleHeadersReceived({
      tabId: oldTab.tabId,
      url: 'https://app.test/before',
      responseHeaders: [
        { name: 'Set-Cookie', value: 'session=BEFORE_DISABLE; Path=/; Secure' },
      ],
    });
    expect(env.sessionRules.some((r) => r.id === 1)).toBe(true);

    // 2. Simulate extension disable -> re-enable:
    //    chrome.storage.session is wiped, while chrome.storage.local and live DNR sessionRules still exist
    env.sessionStore.clear();

    // 3. New Service Worker starts up after re-enable
    const reenabledEngine = new IsolationEngine();

    // Creating a new isolated tab via context menu must succeed without "Rule with id 1 does not have a unique ID"
    const newTab = await reenabledEngine.createIsolatedTab({
      url: 'https://app.test/after',
    });

    expect(env.sessionRules).toHaveLength(1);
    expect(env.sessionRules[0].id).toBe(1);
    expect(env.sessionRules[0].condition.tabIds).toEqual([newTab.tabId]);

    // Old active profile with cookies was cleanly archived rather than left as an invisible zombie
    const snap = await reenabledEngine.getSnapshot();
    expect(snap.archivedProfiles.some((p) => p.profileId === oldTab.profileId)).toBe(true);
  });
});
