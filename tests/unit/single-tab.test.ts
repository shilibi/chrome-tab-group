import { beforeEach, describe, expect, it } from 'vitest';
import { IsolationEngine } from '../../src/background/engine';
import { installMockChrome, type MockChromeEnv } from './chrome-mock';

describe('Hybrid Single-Tab + Tab Group Isolation', () => {
  let env: MockChromeEnv;
  let engine: IsolationEngine;

  beforeEach(async () => {
    env = installMockChrome();
    engine = new IsolationEngine();

    chrome.cookies.onChanged.addListener((info) => {
      void engine.guardian.handleNativeCookieChanged(info);
    });

    await chrome.cookies.set({
      url: 'https://app.test/',
      name: 'session',
      value: 'USER_A_NATIVE',
      path: '/',
      secure: true,
      httpOnly: true,
    });
  });

  it('enables single-tab isolation with sequential #1/#2 badges, tgci_b Server-Timing, action badge, and idempotent re-enable', async () => {
    const t1 = await chrome.tabs.create({ url: 'https://app.test/1', active: true });
    const t2 = await chrome.tabs.create({ url: 'https://app.test/2' });

    const p1 = await engine.enableTabIsolation({
      tabId: t1.id!,
      reloadTab: true,
    });
    const p2 = await engine.enableTabIsolation({
      tabId: t2.id!,
      reloadTab: false,
    });

    expect(p1.badgeIndex).toBe(1);
    expect(p2.badgeIndex).toBe(2);
    expect(p1.color).not.toBe(p2.color);
    expect(env.reloadedTabIds).toContain(t1.id!);
    expect(env.actionBadges.get(t1.id!)?.text).toBe('#1');
    expect(env.actionBadges.get(t2.id!)?.text).toBe('#2');

    // Check DNR base rule carries Server-Timing tgci_b badge directive
    const t1BaseRule = env.sessionRules.find(
      (r) =>
        r.condition.tabIds?.includes(t1.id!) &&
        r.action.requestHeaders?.[0]?.operation === 'remove'
    );
    expect(t1BaseRule).toBeDefined();
    const stHeaders = (t1BaseRule!.action.responseHeaders || [])
      .filter((h) => h.header.toLowerCase() === 'server-timing')
      .map((h) => h.value || '');
    expect(stHeaders.some((v) => v.includes(`tgci;desc="${p1.profileId}"`))).toBe(true);
    expect(stHeaders.some((v) => v.startsWith('tgci_b;dur=1;desc="'))).toBe(true);

    // Log in as Bob in Tab #1
    await engine.handleBeforeRequest({ tabId: t1.id!, url: 'https://app.test/login' });
    await engine.handleHeadersReceived({
      tabId: t1.id!,
      url: 'https://app.test/login',
      responseHeaders: [
        { name: 'Set-Cookie', value: 'session=BOB_TAB1; Path=/; Secure; HttpOnly' },
      ],
    });
    await engine.lsStore.setItem(p1.profileId, 'https://app.test', 'jwt', 'BOB_TAB1_JWT');

    // Re-enabling single-tab isolation is idempotent (keeps data & does not reload)
    const reloadsBefore = env.reloadedTabIds.length;
    const p1Again = await engine.enableTabIsolation({
      tabId: t1.id!,
      reloadTab: true,
    });
    expect(p1Again.profileId).toBe(p1.profileId);
    expect(env.reloadedTabIds.length).toBe(reloadsBefore);
    expect(
      (await engine.getGroupCookies(undefined, undefined, p1.profileId))[0].value
    ).toBe('BOB_TAB1');
    expect(
      await engine.getGroupLocalStorage(undefined, undefined, p1.profileId)
    ).toEqual([{ origin: 'https://app.test', key: 'jwt', value: 'BOB_TAB1_JWT' }]);

    // Verify snapshot exposes activeTab and isolatedTabs
    const snap = await engine.getSnapshot();
    expect(snap.activeTab?.tabId).toBe(t1.id!);
    expect(snap.activeTab?.effectiveMode).toBe('tab');
    expect(snap.activeTab?.badgeIndex).toBe(1);
    expect(snap.isolatedTabs).toHaveLength(2);
    expect(snap.quota.isolatedSingleTabCount).toBe(2);
  });

  it('gives single-tab isolation priority over isolated Tab Group and restores group isolation on disable', async () => {
    const t1 = await chrome.tabs.create({ url: 'https://app.test/a' });
    const t2 = await chrome.tabs.create({ url: 'https://app.test/b' });
    const gid = await chrome.tabs.group({ tabIds: [t1.id!, t2.id!] });
    await chrome.tabGroups.update(gid, { title: 'Work Group', color: 'blue' });

    const groupProfile = await engine.enableIsolation({
      groupId: gid,
      startEmpty: true,
      reloadTabs: false,
    });
    expect(engine.getEffectiveProfileIdForTab(t1.id!)).toBe(groupProfile.profileId);
    expect(engine.getEffectiveProfileIdForTab(t2.id!)).toBe(groupProfile.profileId);

    // Override t1 with single-tab isolation
    const tabProfile = await engine.enableTabIsolation({
      tabId: t1.id!,
      reloadTab: false,
    });
    expect(engine.getEffectiveProfileIdForTab(t1.id!)).toBe(tabProfile.profileId);
    expect(engine.getEffectiveProfileIdForTab(t2.id!)).toBe(groupProfile.profileId);

    // DNR rules for groupProfile must now only target t2, while tabProfile targets t1
    const groupBaseRule = env.sessionRules.find((r) =>
      (r.action.responseHeaders || []).some((h) =>
        (h.value || '').includes(`tgci;desc="${groupProfile.profileId}"`)
      )
    );
    const tabBaseRule = env.sessionRules.find((r) =>
      (r.action.responseHeaders || []).some((h) =>
        (h.value || '').includes(`tgci;desc="${tabProfile.profileId}"`)
      )
    );
    expect(groupBaseRule?.condition.tabIds).toEqual([t2.id!]);
    expect(tabBaseRule?.condition.tabIds).toEqual([t1.id!]);

    // Disabling single-tab isolation on t1 falls back cleanly to groupProfile
    await engine.disableTabIsolation({ tabId: t1.id!, reloadTab: false });
    expect(engine.getEffectiveProfileIdForTab(t1.id!)).toBe(groupProfile.profileId);
    const restoredGroupBaseRule = env.sessionRules.find((r) =>
      (r.action.responseHeaders || []).some((h) =>
        (h.value || '').includes(`tgci;desc="${groupProfile.profileId}"`)
      )
    );
    expect(restoredGroupBaseRule?.condition.tabIds?.sort()).toEqual(
      [t1.id!, t2.id!].sort()
    );
  });

  it('inherits single-tab isolation on child tabs opened via openerTabId when enabled', async () => {
    const parent = await chrome.tabs.create({ url: 'https://app.test/parent' });
    const tabProfile = await engine.enableTabIsolation({
      tabId: parent.id!,
      reloadTab: false,
    });

    const child = await chrome.tabs.create({ url: 'https://app.test/oauth' });
    child.openerTabId = parent.id!;
    await engine.handleTabCreated(child);

    expect(engine.getEffectiveProfileIdForTab(child.id!)).toBe(tabProfile.profileId);
    expect(env.actionBadges.get(child.id!)?.text).toBe('#1');

    // Manual new tab (chrome://newtab/ or about:blank) with openerTabId must NOT inherit
    const manualNewTab = await chrome.tabs.create({ url: 'chrome://newtab/' });
    manualNewTab.openerTabId = parent.id!;
    await engine.handleTabCreated(manualNewTab);
    expect(engine.getEffectiveProfileIdForTab(manualNewTab.id!)).toBeNull();

    // JS window.open('about:blank') OAuth popup via webNavigation.onCreatedNavigationTarget DOES inherit
    const popupBlank = await chrome.tabs.create({ url: 'about:blank' });
    await engine.handleCreatedNavigationTarget({
      sourceTabId: parent.id!,
      tabId: popupBlank.id!,
      url: 'about:blank',
    });
    expect(engine.getEffectiveProfileIdForTab(popupBlank.id!)).toBe(tabProfile.profileId);

    // Disable inheritance setting -> new child should stay default
    await engine.updateSettings({ inheritTabIsolationOnChildTab: false });
    const child2 = await chrome.tabs.create({ url: 'https://app.test/other' });
    child2.openerTabId = parent.id!;
    await engine.handleTabCreated(child2);
    expect(engine.getEffectiveProfileIdForTab(child2.id!)).toBeNull();
  });

  it('supports cross-session overwrite between tab <-> tab, tab <-> group, and default -> tab', async () => {
    const t1 = await chrome.tabs.create({ url: 'https://app.test/1' });
    const t2 = await chrome.tabs.create({ url: 'https://app.test/2' });
    const t3 = await chrome.tabs.create({ url: 'https://app.test/3' });
    const g1 = await chrome.tabs.group({ tabIds: [t3.id!] });
    await chrome.tabGroups.update(g1, { title: 'Group Target', color: 'green' });

    const p1 = await engine.enableTabIsolation({ tabId: t1.id!, reloadTab: false });
    const p2 = await engine.enableTabIsolation({ tabId: t2.id!, reloadTab: false });
    await engine.enableIsolation({ groupId: g1, reloadTabs: false });

    // Seed Tab #1
    await engine.handleHeadersReceived({
      tabId: t1.id!,
      url: 'https://app.test/login',
      responseHeaders: [
        { name: 'Set-Cookie', value: 'session=TAB1_USER; Path=/; Secure; HttpOnly' },
      ],
    });
    await engine.lsStore.setItem(p1.profileId, 'https://app.test', 'jwt', 'TAB1_JWT');

    // 1. Tab #1 -> Tab #2
    const resTabToTab = await engine.transferCookies({
      source: { type: 'tab', tabId: t1.id! },
      target: { type: 'tab', tabId: t2.id! },
      scope: { mode: 'all' },
      includeLocalStorage: true,
      autoReloadTargetTabs: false,
    });
    expect(resTabToTab.copiedCount).toBe(1);
    expect(resTabToTab.copiedLocalStorageCount).toBe(1);
    expect(
      (await engine.getGroupCookies(undefined, undefined, p2.profileId))[0].value
    ).toBe('TAB1_USER');
    expect(
      await engine.getGroupLocalStorage(undefined, undefined, p2.profileId)
    ).toEqual([{ origin: 'https://app.test', key: 'jwt', value: 'TAB1_JWT' }]);

    // 2. Tab #1 -> Group Target
    await engine.transferCookies({
      source: { type: 'tab', tabId: t1.id! },
      target: { type: 'group', groupId: g1 },
      scope: { mode: 'all' },
      includeLocalStorage: true,
      autoReloadTargetTabs: false,
    });
    expect((await engine.getGroupCookies(g1))[0].value).toBe('TAB1_USER');

    // 3. Default -> Tab #2
    await engine.transferCookies({
      source: { type: 'default' },
      target: { type: 'tab', tabId: t2.id! },
      scope: { mode: 'domains', domains: ['app.test'] },
      includeLocalStorage: false,
      autoReloadTargetTabs: false,
    });
    expect(
      (await engine.getGroupCookies(undefined, undefined, p2.profileId))[0].value
    ).toBe('USER_A_NATIVE');
  });

  it('protects Account A native .jd.com cookies when isolated Account B performs multi-hop logout with out-of-order onChanged', async () => {
    // Seed native default Account A on .jd.com (parent domain of shop.jd.com & passport.jd.com)
    await chrome.cookies.set({
      url: 'https://jd.com/',
      domain: '.jd.com',
      name: 'thor',
      value: 'ACCOUNT_A_THOR',
      path: '/',
      secure: true,
      httpOnly: true,
    });
    await chrome.cookies.set({
      url: 'https://jd.com/',
      domain: '.jd.com',
      name: 'pin',
      value: 'ACCOUNT_A_PIN',
      path: '/',
      secure: true,
    });

    const tabB = await chrome.tabs.create({
      url: 'https://shop.jd.com/jdm/trade/orders/order-list?tabType=allOrders',
    });
    const profB = await engine.enableTabIsolation({
      tabId: tabB.id!,
      reloadTab: false,
    });

    // 1. Account B logs in on passport.jd.com (sets .jd.com thor & pin)
    await engine.handleBeforeRequest({
      tabId: tabB.id!,
      url: 'https://passport.jd.com/uc/login',
    });
    await chrome.cookies.set({
      url: 'https://jd.com/',
      domain: '.jd.com',
      name: 'thor',
      value: 'ACCOUNT_B_THOR',
      path: '/',
      secure: true,
      httpOnly: true,
    });
    await engine.handleHeadersReceived({
      tabId: tabB.id!,
      url: 'https://passport.jd.com/uc/login',
      responseHeaders: [
        {
          name: 'Set-Cookie',
          value: 'thor=ACCOUNT_B_THOR; Domain=.jd.com; Path=/; Secure; HttpOnly',
        },
        {
          name: 'Set-Cookie',
          value: 'pin=ACCOUNT_B_PIN; Domain=.jd.com; Path=/; Secure',
        },
      ],
    });

    // Account A must remain intact while B is logged in
    const nativeAfterBLogin = await chrome.cookies.getAll({ domain: 'jd.com' });
    expect(nativeAfterBLogin.find((c) => c.name === 'thor')?.value).toBe(
      'ACCOUNT_A_THOR'
    );

    // 2. Account B logs out via multi-hop redirect (shop.jd.com -> passport.shop.jd.com -> passport.jd.com)
    // Hop 1: Chrome deletes native thor BEFORE onHeadersReceived arrives (out-of-order!)
    await engine.handleBeforeRequest({
      tabId: tabB.id!,
      url: 'https://shop.jd.com/logout',
    });
    await engine.handleBeforeRedirect({
      tabId: tabB.id!,
      url: 'https://shop.jd.com/logout',
      redirectUrl: 'https://passport.jd.com/uc/login?ltype=logout',
    });
    // Native store experiences deletion first (out-of-order cookies.onChanged with value = ACCOUNT_A_THOR!)
    await chrome.cookies.remove({ url: 'https://jd.com/', name: 'thor' });
    await engine.handleHeadersReceived({
      tabId: tabB.id!,
      url: 'https://passport.shop.jd.com/logout',
      responseHeaders: [
        {
          name: 'Set-Cookie',
          value:
            'thor=; Domain=.jd.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly',
        },
      ],
    });

    // Wait past DEFERRED_MIRROR_COMMIT_MS (300ms) so any buggy deferred mirror wipe would have fired!
    await new Promise((r) => setTimeout(r, 380));

    // Hop 2: Second logout redirect sends another Set-Cookie deletion for thor & pin
    await chrome.cookies.remove({ url: 'https://jd.com/', name: 'thor' });
    await chrome.cookies.remove({ url: 'https://jd.com/', name: 'pin' });
    await engine.handleHeadersReceived({
      tabId: tabB.id!,
      url: 'https://passport.jd.com/uc/login?ltype=logout',
      responseHeaders: [
        {
          name: 'Set-Cookie',
          value:
            'thor=; Domain=.jd.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly',
        },
        {
          name: 'Set-Cookie',
          value:
            'pin=; Domain=.jd.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure',
        },
      ],
    });

    // Account B's isolated jar is logged out (empty)
    const bCookies = await engine.getGroupCookies(
      undefined,
      undefined,
      profB.profileId
    );
    expect(bCookies.find((c) => c.name === 'thor')).toBeUndefined();
    expect(bCookies.find((c) => c.name === 'pin')).toBeUndefined();

    // Account A's native cookies MUST STILL BE 100% INTACT!
    const nativeAfterBLogout = await chrome.cookies.getAll({ domain: 'jd.com' });
    expect(nativeAfterBLogout.find((c) => c.name === 'thor')?.value).toBe(
      'ACCOUNT_A_THOR'
    );
    expect(nativeAfterBLogout.find((c) => c.name === 'pin')?.value).toBe(
      'ACCOUNT_A_PIN'
    );

    // 3. Even a Clear-Site-Data: "cookies" response without Set-Cookie restores Account A!
    await chrome.cookies.remove({ url: 'https://jd.com/', name: 'thor' });
    await engine.handleHeadersReceived({
      tabId: tabB.id!,
      url: 'https://shop.jd.com/logout-csd',
      responseHeaders: [{ name: 'Clear-Site-Data', value: '"cookies"' }],
    });
    const nativeAfterCsd = await chrome.cookies.getAll({ domain: 'jd.com' });
    expect(nativeAfterCsd.find((c) => c.name === 'thor')?.value).toBe(
      'ACCOUNT_A_THOR'
    );
  });
});
