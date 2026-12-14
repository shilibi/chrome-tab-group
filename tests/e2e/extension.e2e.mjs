import { chromium } from 'playwright';
import http from 'node:http';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '../..');
const distDir = resolve(rootDir, 'dist');

function findChromiumExecutable() {
  const cacheRoot = join(
    process.env.HOME || '',
    'Library/Caches/ms-playwright'
  );
  if (existsSync(cacheRoot)) {
    const dirs = readdirSync(cacheRoot)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const d of dirs) {
      const candidates = [
        join(
          cacheRoot,
          d,
          'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
        ),
        join(
          cacheRoot,
          d,
          'chrome-mac/Chromium.app/Contents/MacOS/Chromium'
        ),
        join(
          cacheRoot,
          d,
          'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium'
        ),
        join(
          cacheRoot,
          d,
          'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
        ),
      ];
      for (const c of candidates) {
        if (existsSync(c)) return c;
      }
    }
  }
  return undefined;
}

function parseCookieHeader(header) {
  const map = {};
  if (!header) return map;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    map[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return map;
}

async function startMockAuthServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const cookieHeader = req.headers.cookie || '';
    const cookies = parseCookieHeader(cookieHeader);

    if (url.pathname === '/api/whoami') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ cookieHeader, cookies }));
      return;
    }

    if (url.pathname === '/api/login') {
      const user = url.searchParams.get('user') || 'guest';
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Set-Cookie': [
          `sid=${user}; Path=/; HttpOnly`,
          `ui_user=${user}; Path=/`,
        ],
      });
      res.end(JSON.stringify({ loggedInAs: user }));
      return;
    }

    if (url.pathname === '/api/logout') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Clear-Site-Data': '"cookies"',
        'Set-Cookie': [
          'sid=; Path=/; Max-Age=0; HttpOnly',
          'ui_user=; Path=/; Max-Age=0',
        ],
      });
      res.end(JSON.stringify({ loggedOut: true }));
      return;
    }

    if (url.pathname === '/favicon.svg') {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'no-store',
      });
      res.end(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0f172a"/><circle cx="16" cy="16" r="8" fill="#38bdf8"/></svg>'
      );
      return;
    }

    // Main test page at /app (includes synchronous <head> script simulating SPA bootstrap like shop.jd.com!)
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>Cookie Isolation Test App</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <script>
      window.__HEAD_COOKIE__ = document.cookie;
      window.__HEAD_LS_JWT__ = window.localStorage.getItem('jwt');
      window.__HEAD_SS_VAL__ = window.sessionStorage.getItem('ss_flag');
    </script>
  </head>
  <body>
    <h1 id="title">Test App</h1>
    <pre id="server-cookies">${JSON.stringify({ cookieHeader, cookies })}</pre>
    <pre id="js-cookies"></pre>
    <script>
      document.getElementById('js-cookies').textContent = document.cookie;
    </script>
  </body>
</html>`);
  });

  await new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function readPageState(page) {
  await page.waitForSelector('#server-cookies');
  const serverJson = await page.locator('#server-cookies').textContent();
  const liveFetch = await page.evaluate(async () => {
    const res = await fetch('/api/whoami', { cache: 'no-store' });
    const data = await res.json();
    const lsEntries = {};
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k !== null) {
        lsEntries[k] = window.localStorage.getItem(k);
      }
    }
    return {
      fetchCookieHeader: data.cookieHeader,
      fetchCookies: data.cookies,
      documentCookie: document.cookie,
      headCookie: window.__HEAD_COOKIE__,
      headLsJwt: window.__HEAD_LS_JWT__,
      headSsVal: window.__HEAD_SS_VAL__,
      lsEntries,
      lsKeys: Object.keys(window.localStorage),
      lsLength: window.localStorage.length,
      lsInstanceOfStorage: window.localStorage instanceof Storage,
    };
  });
  return {
    initialServer: JSON.parse(serverJson || '{}'),
    ...liveFetch,
  };
}

async function runE2E() {
  const { server, baseUrl } = await startMockAuthServer();
  const userDataDir = await mkdtemp(join(tmpdir(), 'tgci-e2e-'));
  const executablePath = findChromiumExecutable();

  console.log(`🚀 Mock Auth Server running at ${baseUrl}`);
  console.log(`📦 Loading extension from ${distDir}`);
  if (executablePath) {
    console.log(`🌐 Using Chromium: ${executablePath}`);
  }

  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      executablePath,
      headless: false,
      args: [
        '--headless=new',
        `--disable-extensions-except=${distDir}`,
        `--load-extension=${distDir}`,
        '--no-sandbox',
      ],
    });

    // Wait for extension service worker to boot
    let sw = context.serviceWorkers()[0];
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    }
    const extensionId = new URL(sw.url()).host;
    console.log(`✅ Extension Service Worker booted: ${extensionId}`);

    // Open an extension helper page (sidepanel.html) to call chrome.* & extension RPCs
    const panelPage = await context.newPage();
    const consoleErrors = [];
    panelPage.on('pageerror', (err) => consoleErrors.push(err.message));
    await panelPage.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
      waitUntil: 'domcontentloaded',
    });

    const rpc = async (msg) => {
      const res = await panelPage.evaluate(async (m) => {
        return chrome.runtime.sendMessage(m);
      }, msg);
      if (!res || !res.ok) {
        throw new Error(`RPC ${msg.type} failed: ${res?.error || 'no response'}`);
      }
      return res.data;
    };

    const getTabIdByUrlMarker = async (marker) => {
      return panelPage.evaluate(async (m) => {
        const tabs = await chrome.tabs.query({});
        const match = tabs.find((t) => (t.url || '').includes(m));
        return match ? match.id : null;
      }, marker);
    };

    const groupTab = async (tabId, title, color) => {
      return panelPage.evaluate(
        async ({ tabId: tid, title: t, color: c }) => {
          const gid = await chrome.tabs.group({ tabIds: [tid] });
          await chrome.tabGroups.update(gid, { title: t, color: c });
          return gid;
        },
        { tabId, title, color }
      );
    };

    // =========================================================================
    // E2E-01: REQ-0 — Default non-isolated tabs & groups share native cookies
    // =========================================================================
    console.log('\n🧪 [E2E-01] REQ-0: Default zero-interference behavior...');
    const defaultPage = await context.newPage();
    await defaultPage.goto(`${baseUrl}/app?tab=default`);

    const defaultGroupPage = await context.newPage();
    await defaultGroupPage.goto(`${baseUrl}/app?tab=defaultGroup`);
    const defGroupTabId = await getTabIdByUrlMarker('tab=defaultGroup');
    await groupTab(defGroupTabId, 'Normal Group', 'grey');

    // Login as Alice on defaultPage (both Cookie + localStorage JWT)
    await defaultPage.evaluate(async () => {
      await fetch('/api/login?user=Alice');
      window.localStorage.setItem('jwt', 'ALICE_JWT');
      window.localStorage.theme = 'light';
    });

    await defaultGroupPage.reload({ waitUntil: 'networkidle' });
    const defGroupState = await readPageState(defaultGroupPage);
    assert.equal(defGroupState.fetchCookies.sid, 'Alice');
    assert.equal(defGroupState.fetchCookies.ui_user, 'Alice');
    assert.ok(defGroupState.documentCookie.includes('ui_user=Alice'));
    assert.equal(defGroupState.lsEntries.jwt, 'ALICE_JWT');
    assert.equal(defGroupState.lsEntries.theme, 'light');

    const snap0 = await rpc({ type: 'GET_SNAPSHOT' });
    assert.equal(snap0.quota.usedSessionRules, 0, 'Expected 0 DNR rules before isolation');
    console.log('   ✔ Passed: Default & unconfigured tab group share native Alice cookies & localStorage with 0 DNR rules');

    // =========================================================================
    // E2E-02: REQ-1 — Enable Empty Cookie & localStorage Isolation on Group 1
    // =========================================================================
    console.log('\n🧪 [E2E-02] REQ-1: Enable empty cookie & localStorage isolation on Group 1...');
    const g1Page = await context.newPage();
    await g1Page.goto(`${baseUrl}/app?tab=g1`);
    const g1TabId = await getTabIdByUrlMarker('tab=g1');
    const g1Id = await groupTab(g1TabId, 'Group 1 (Bob)', 'blue');

    await rpc({
      type: 'ENABLE_ISOLATION',
      groupId: g1Id,
      startEmpty: true,
      reloadTabs: true,
    });
    await g1Page.waitForLoadState('networkidle');
    await sleep(300);

    const g1EmptyState = await readPageState(g1Page);
    assert.equal(
      g1EmptyState.fetchCookieHeader,
      '',
      `Expected empty HTTP Cookie header in G1, got "${g1EmptyState.fetchCookieHeader}"`
    );
    assert.equal(
      g1EmptyState.documentCookie,
      '',
      `Expected empty document.cookie in G1, got "${g1EmptyState.documentCookie}"`
    );
    assert.equal(
      g1EmptyState.headCookie,
      '',
      `Expected ZERO <head> inline script cookie leak in G1, got "${g1EmptyState.headCookie}"`
    );
    assert.equal(
      g1EmptyState.headLsJwt,
      null,
      `Expected ZERO <head> inline script localStorage leak in G1, got "${g1EmptyState.headLsJwt}"`
    );
    assert.equal(g1EmptyState.lsLength, 0, 'Expected empty localStorage in G1');
    assert.deepEqual(g1EmptyState.lsKeys, []);
    assert.equal(g1EmptyState.lsInstanceOfStorage, true);
    console.log('   ✔ Passed: Group 1 starts with completely empty HTTP, <head> JS cookies & localStorage (zero race!)');

    // Login as Bob in Group 1 + set JS cookie + set localStorage (setItem + direct property)
    await g1Page.evaluate(async () => {
      await fetch('/api/login?user=Bob');
      document.cookie = 'js_flag=bob_js; Path=/';
      window.localStorage.setItem('jwt', 'BOB_JWT');
      window.localStorage.role = 'admin_bob';
    });
    await sleep(400);

    await g1Page.reload({ waitUntil: 'networkidle' });
    await sleep(250);
    const g1BobState = await readPageState(g1Page);
    assert.equal(g1BobState.initialServer.cookies.sid, 'Bob', 'main_frame document request itself must carry Bob cookie');
    assert.equal(g1BobState.fetchCookies.sid, 'Bob');
    assert.equal(g1BobState.fetchCookies.ui_user, 'Bob');
    assert.equal(g1BobState.fetchCookies.js_flag, 'bob_js');
    assert.ok(g1BobState.headCookie.includes('ui_user=Bob'), 'Synchronous <head> script must see Bob cookie');
    assert.ok(!g1BobState.headCookie.includes('Alice'), 'Synchronous <head> script must NEVER see Alice cookie');
    assert.equal(g1BobState.headLsJwt, 'BOB_JWT', 'Synchronous <head> script must see Bob localStorage JWT on reload');
    assert.ok(g1BobState.documentCookie.includes('ui_user=Bob'));
    assert.ok(g1BobState.documentCookie.includes('js_flag=bob_js'));
    assert.ok(
      !g1BobState.documentCookie.includes('sid='),
      'HttpOnly cookie must NOT leak to document.cookie'
    );
    assert.equal(g1BobState.lsEntries.jwt, 'BOB_JWT');
    assert.equal(g1BobState.lsEntries.role, 'admin_bob');
    assert.equal(g1BobState.lsEntries.theme, undefined);
    assert.equal(g1BobState.lsLength, 2);

    // Verify Default Tab STILL sees Alice (neither Cookie nor localStorage polluted!)
    await defaultPage.reload({ waitUntil: 'networkidle' });
    const defAfterBob = await readPageState(defaultPage);
    assert.equal(
      defAfterBob.fetchCookies.sid,
      'Alice',
      'Native default store must NOT be polluted by Group 1 login!'
    );
    assert.equal(defAfterBob.fetchCookies.js_flag, undefined);
    assert.equal(defAfterBob.lsEntries.jwt, 'ALICE_JWT');
    assert.equal(defAfterBob.lsEntries.role, undefined);
    console.log('   ✔ Passed: Group 1 logged in as Bob (HTTP + JS + localStorage), Default remains unpolluted Alice');

    // =========================================================================
    // E2E-03: Concurrent Multi-Group Isolation (Default=Alice, G1=Bob, G2=Charlie)
    // =========================================================================
    console.log('\n🧪 [E2E-03] Concurrent 3-way isolation (Alice / Bob / Charlie)...');
    const g2Page = await context.newPage();
    await g2Page.goto(`${baseUrl}/app?tab=g2`);
    const g2TabId = await getTabIdByUrlMarker('tab=g2');
    const g2Id = await groupTab(g2TabId, 'Group 2 (Charlie)', 'green');

    await rpc({
      type: 'ENABLE_ISOLATION',
      groupId: g2Id,
      startEmpty: true,
      reloadTabs: true,
    });
    await g2Page.waitForLoadState('networkidle');
    await sleep(300);

    await g2Page.evaluate(async () => {
      await fetch('/api/login?user=Charlie');
      window.localStorage.setItem('jwt', 'CHARLIE_JWT');
    });
    await sleep(400);

    // Concurrently verify all three tabs without switching/swapping hacks!
    const [sDef, sG1, sG2] = await Promise.all([
      readPageState(defaultPage),
      readPageState(g1Page),
      readPageState(g2Page),
    ]);
    assert.equal(sDef.fetchCookies.sid, 'Alice');
    assert.equal(sDef.lsEntries.jwt, 'ALICE_JWT');
    assert.equal(sG1.fetchCookies.sid, 'Bob');
    assert.equal(sG1.lsEntries.jwt, 'BOB_JWT');
    assert.equal(sG2.fetchCookies.sid, 'Charlie');
    assert.equal(sG2.lsEntries.jwt, 'CHARLIE_JWT');
    console.log('   ✔ Passed: Default=Alice, Group 1=Bob, Group 2=Charlie concurrently isolated (Cookies + localStorage)');

    // =========================================================================
    // E2E-04: REQ-2 — Overwrite Group 1 (Bob) -> Group 2 (Charlie)
    // =========================================================================
    console.log('\n🧪 [E2E-04] REQ-2: Overwrite Group 1 cookies & localStorage -> Group 2...');
    const transferRes = await rpc({
      type: 'TRANSFER_COOKIES',
      payload: {
        source: { type: 'group', groupId: g1Id },
        target: { type: 'group', groupId: g2Id },
        scope: { mode: 'all' },
        includeLocalStorage: true,
        autoReloadTargetTabs: true,
      },
    });
    assert.ok(transferRes.copiedCount >= 3);
    assert.equal(transferRes.copiedLocalStorageCount, 2);
    await g2Page.waitForLoadState('networkidle');
    await sleep(300);

    const g2AfterOverwrite = await readPageState(g2Page);
    assert.equal(g2AfterOverwrite.fetchCookies.sid, 'Bob');
    assert.equal(g2AfterOverwrite.fetchCookies.ui_user, 'Bob');
    assert.equal(g2AfterOverwrite.fetchCookies.js_flag, 'bob_js');
    assert.ok(g2AfterOverwrite.documentCookie.includes('ui_user=Bob'));
    assert.equal(g2AfterOverwrite.lsEntries.jwt, 'BOB_JWT');
    assert.equal(g2AfterOverwrite.lsEntries.role, 'admin_bob');

    // Default must STILL be Alice
    const defCheck = await readPageState(defaultPage);
    assert.equal(defCheck.fetchCookies.sid, 'Alice');
    assert.equal(defCheck.lsEntries.jwt, 'ALICE_JWT');
    console.log('   ✔ Passed: Group 2 overwritten with Group 1 (Bob) cookies & localStorage seamlessly');

    // =========================================================================
    // E2E-05: REQ-2 — Overwrite Default (Alice) -> Group 3, then logout & clear Group 3
    // =========================================================================
    console.log('\n🧪 [E2E-05] REQ-2: Clone Default (Alice) -> Group 3, verify independent logout & clear...');
    const g3Page = await context.newPage();
    await g3Page.goto(`${baseUrl}/app?tab=g3`);
    const g3TabId = await getTabIdByUrlMarker('tab=g3');
    const g3Id = await groupTab(g3TabId, 'Group 3 (Clone)', 'orange');

    await rpc({
      type: 'ENABLE_ISOLATION',
      groupId: g3Id,
      startEmpty: true,
      reloadTabs: false,
    });

    await rpc({
      type: 'TRANSFER_COOKIES',
      payload: {
        source: { type: 'default' },
        target: { type: 'group', groupId: g3Id },
        scope: { mode: 'domains', domains: ['127.0.0.1'] },
        includeLocalStorage: true,
        autoReloadTargetTabs: true,
      },
    });
    await g3Page.waitForLoadState('networkidle');
    await sleep(300);

    const g3Cloned = await readPageState(g3Page);
    assert.equal(g3Cloned.fetchCookies.sid, 'Alice');
    assert.equal(g3Cloned.lsEntries.jwt, 'ALICE_JWT');

    // Logout & clear localStorage inside Group 3 -> must NOT affect Default Tab!
    await g3Page.evaluate(async () => {
      await fetch('/api/logout');
      window.localStorage.clear();
    });
    await sleep(400);
    await g3Page.reload({ waitUntil: 'networkidle' });
    const g3LoggedOut = await readPageState(g3Page);
    assert.equal(g3LoggedOut.fetchCookies.sid, undefined);
    assert.equal(g3LoggedOut.lsLength, 0);

    await defaultPage.reload({ waitUntil: 'networkidle' });
    const defStillAlice = await readPageState(defaultPage);
    assert.equal(defStillAlice.fetchCookies.sid, 'Alice');
    assert.equal(defStillAlice.lsEntries.jwt, 'ALICE_JWT');
    console.log('   ✔ Passed: Cloned Default->Group 3 works & clearing Group 3 keeps Default Alice intact');

    // =========================================================================
    // E2E-06: Disable Isolation restores native Default Cookie & localStorage
    // =========================================================================
    console.log('\n🧪 [E2E-06] Disable isolation on Group 1 restores native Alice...');
    await rpc({
      type: 'DISABLE_ISOLATION',
      groupId: g1Id,
      reloadTabs: true,
    });
    await g1Page.waitForLoadState('networkidle');
    await sleep(300);

    const g1Restored = await readPageState(g1Page);
    assert.equal(g1Restored.fetchCookies.sid, 'Alice');
    assert.equal(g1Restored.lsEntries.jwt, 'ALICE_JWT');
    console.log('   ✔ Passed: Disabling isolation cleanly restored native default Cookie & localStorage');

    // =========================================================================
    // E2E-07: Popup & Side Panel Interactive UI + Bilingual i18n Switch Test
    // =========================================================================
    console.log('\n🧪 [E2E-07] Verifying Popup & Side Panel interactive UI (EN & ZH)...');
    const popupPage = await context.newPage();
    popupPage.on('pageerror', (err) => consoleErrors.push(err.message));
    await popupPage.goto(`chrome-extension://${extensionId}/popup.html`, {
      waitUntil: 'networkidle',
    });
    await popupPage.waitForSelector('.brand-title');
    // Auto-detects host Chromium UI language (zh-CN or en-US)
    const popupBrandAuto = await popupPage.locator('.brand-title').innerText();
    assert.ok(
      popupBrandAuto.includes('Cookie Isolator') ||
        popupBrandAuto.includes('标签 & 标签组 Cookie 隔离'),
      `Unexpected brand title: "${popupBrandAuto}"`
    );
    await popupPage.getByRole('button', { name: /Groups|标签组/ }).click();
    const popupText = await popupPage.locator('body').innerText();
    assert.ok(popupText.includes('Group 2 (Charlie)'), 'Popup should render live Tab Groups');
    assert.ok(
      popupText.includes('Overwrite') || popupText.includes('Cookie 覆盖'),
      'Popup should show Overwrite tab'
    );

    // Click Overwrite tab in Popup and verify TransferPanel renders cleanly
    await popupPage.getByRole('button', { name: /Overwrite|Cookie 覆盖/ }).click();
    await popupPage.waitForSelector('#tgci-source-select');
    await popupPage.waitForSelector('#tgci-target-select');

    // Open Side Panel "Inspector" tab and verify Group 2's Bob cookies & localStorage appear
    const snapForInspector = await rpc({ type: 'GET_SNAPSHOT' });
    const g2View = snapForInspector.groups.find((g) => g.groupId === g2Id);
    assert.ok(g2View?.profileId, 'Expected Group 2 to have an active profileId');

    await panelPage.reload({ waitUntil: 'networkidle' });
    const sideText = await panelPage.locator('body').innerText();
    assert.ok(
      sideText.includes('Cookie Isolator Console') ||
        sideText.includes('Tab Group Cookie 管理台')
    );
    await panelPage.getByRole('button', { name: /Inspector|检视器/ }).click();
    await panelPage.locator('select.select').selectOption(g2View.profileId);
    await panelPage.waitForSelector('.cookie-table');
    const inspectorText = await panelPage.locator('.cookie-table').innerText();
    assert.ok(inspectorText.includes('sid'), 'Inspector should display sid cookie');
    assert.ok(inspectorText.includes('Bob'), 'Inspector should display Bob cookie value');

    await panelPage.getByRole('button', { name: /localStorage/ }).click();
    await panelPage.waitForSelector('.cookie-table');
    const lsInspectorText = await panelPage.locator('.cookie-table').innerText();
    assert.ok(lsInspectorText.includes('jwt'), 'Inspector should display jwt localStorage key');
    assert.ok(lsInspectorText.includes('BOB_JWT'), 'Inspector should display BOB_JWT value');

    // Switch language to Simplified Chinese in Settings and verify immediate UI update
    await panelPage.getByRole('button', { name: /Settings|设置/ }).click();
    await panelPage.locator('#tgci-language-select').selectOption('zh_CN');
    await sleep(200);
    const sideBrandZh = await panelPage.locator('.brand-title').innerText();
    assert.equal(
      sideBrandZh,
      'Tab Group Cookie 管理台',
      `Expected Chinese title after switching to zh_CN, got "${sideBrandZh}"`
    );
    // Switch back to English and verify immediate UI update in both SidePanel and Popup
    await panelPage.locator('#tgci-language-select').selectOption('en');
    await sleep(200);
    const sideBrandEn = await panelPage.locator('.brand-title').innerText();
    assert.equal(
      sideBrandEn,
      'Cookie Isolator Console',
      `Expected English title after switching to en, got "${sideBrandEn}"`
    );
    await popupPage.reload({ waitUntil: 'networkidle' });
    await popupPage.waitForSelector('.brand-title');
    const popupBrandEn = await popupPage.locator('.brand-title').innerText();
    assert.equal(
      popupBrandEn,
      'Tab & Group Cookie Isolator',
      `Expected English Popup title after switching to en, got "${popupBrandEn}"`
    );

    // =========================================================================
    // E2E-08: REQ-2 — Overwrite Isolated Group 2 (Bob) -> Default Cookie & localStorage
    // =========================================================================
    console.log('\n🧪 [E2E-08] REQ-2: Overwrite Isolated Group 2 (Bob) -> Default Manager...');
    await rpc({
      type: 'TRANSFER_COOKIES',
      payload: {
        source: { type: 'group', groupId: g2Id },
        target: { type: 'default' },
        scope: { mode: 'all' },
        includeLocalStorage: true,
        autoReloadTargetTabs: false,
        confirmOverwriteDefault: true,
      },
    });
    await defaultPage.reload({ waitUntil: 'networkidle' });
    const defAfterOverwriteFromG2 = await readPageState(defaultPage);
    assert.equal(defAfterOverwriteFromG2.fetchCookies.sid, 'Bob');
    assert.equal(defAfterOverwriteFromG2.fetchCookies.js_flag, 'bob_js');
    assert.equal(defAfterOverwriteFromG2.lsEntries.jwt, 'BOB_JWT');
    assert.equal(defAfterOverwriteFromG2.lsEntries.role, 'admin_bob');

    // =========================================================================
    // E2E-09: Hybrid Single-Tab Isolation + Favicon Badge + [#N] Title Prefix
    // =========================================================================
    console.log('\n🧪 [E2E-09] Hybrid Single-Tab Isolation, Favicon Badge & [#N] Title Prefix...');
    const s1Page = await context.newPage();
    await s1Page.goto(`${baseUrl}/app?tab=single1`);
    const s1TabId = await getTabIdByUrlMarker('tab=single1');

    const enableS1 = await rpc({
      type: 'ENABLE_TAB_ISOLATION',
      tabId: s1TabId,
      reloadTab: true,
    });
    assert.equal(enableS1.badgeIndex, 1);
    await s1Page.waitForLoadState('networkidle');
    await sleep(400);

    // 1. Empty Cookie + Empty <head> JS cookie + Empty localStorage
    const s1Empty = await readPageState(s1Page);
    assert.equal(s1Empty.fetchCookieHeader, '', 'Single-tab #1 must start with empty HTTP Cookie');
    assert.equal(s1Empty.headCookie, '', 'Single-tab #1 must have 0 <head> cookie leak');
    assert.equal(s1Empty.headLsJwt, null, 'Single-tab #1 must have 0 <head> localStorage leak');
    assert.equal(s1Empty.lsLength, 0, 'Single-tab #1 must start with empty localStorage');

    // 2. Verify [#1] Title Prefix + dynamic SPA document.title persistence + Canvas Favicon Badge
    const s1Visual = await s1Page.evaluate(async () => {
      const initialTitle = document.title;
      document.title = 'SPA Dashboard';
      await new Promise((r) => setTimeout(r, 120));
      const updatedTitle = document.title;
      const badgeLink = document.querySelector('link[data-tgci-badge-icon="1"]');
      return {
        initialTitle,
        updatedTitle,
        hasBadgeLink: Boolean(badgeLink),
        badgeHref: badgeLink ? badgeLink.getAttribute('href') : null,
      };
    });
    assert.ok(
      s1Visual.initialTitle.startsWith('[#1] '),
      `Expected [#1] title prefix, got "${s1Visual.initialTitle}"`
    );
    assert.equal(
      s1Visual.updatedTitle,
      '[#1] SPA Dashboard',
      `Expected SPA title change to preserve [#1] prefix, got "${s1Visual.updatedTitle}"`
    );
    assert.equal(s1Visual.hasBadgeLink, true, 'Expected composited Favicon badge <link>');
    assert.ok(
      (s1Visual.badgeHref || '').startsWith('data:image/png;base64,'),
      'Expected canvas PNG data URL on Favicon badge'
    );

    // Non-isolated Default tab must have ZERO title prefix & ZERO badge link (REQ-0)
    const defVisual = await defaultPage.evaluate(() => ({
      title: document.title,
      hasBadgeLink: Boolean(document.querySelector('link[data-tgci-badge-icon="1"]')),
    }));
    assert.equal(defVisual.title, 'Cookie Isolation Test App');
    assert.equal(defVisual.hasBadgeLink, false);

    // 3. Log in as Dave in Single Tab #1, reload, confirm persistence while Default stays Bob
    await s1Page.evaluate(async () => {
      await fetch('/api/login?user=Dave');
      window.localStorage.setItem('jwt', 'DAVE_JWT');
    });
    await sleep(400);
    await s1Page.reload({ waitUntil: 'networkidle' });
    await sleep(300);

    const s1Dave = await readPageState(s1Page);
    assert.equal(s1Dave.initialServer.cookies.sid, 'Dave');
    assert.equal(s1Dave.fetchCookies.sid, 'Dave');
    assert.equal(s1Dave.lsEntries.jwt, 'DAVE_JWT');

    // 4. Open Single Tab #2, verify [#2] prefix, overwrite Tab #1 -> Tab #2
    const s2Page = await context.newPage();
    await s2Page.goto(`${baseUrl}/app?tab=single2`);
    const s2TabId = await getTabIdByUrlMarker('tab=single2');
    const enableS2 = await rpc({
      type: 'ENABLE_TAB_ISOLATION',
      tabId: s2TabId,
      reloadTab: true,
    });
    assert.equal(enableS2.badgeIndex, 2);
    await s2Page.waitForLoadState('networkidle');
    await sleep(350);

    const s2TitleBefore = await s2Page.evaluate(() => document.title);
    assert.ok(s2TitleBefore.startsWith('[#2] '), `Expected [#2] prefix, got "${s2TitleBefore}"`);

    await rpc({
      type: 'TRANSFER_COOKIES',
      payload: {
        source: { type: 'tab', tabId: s1TabId },
        target: { type: 'tab', tabId: s2TabId },
        scope: { mode: 'all' },
        includeLocalStorage: true,
        autoReloadTargetTabs: true,
      },
    });
    await s2Page.waitForLoadState('networkidle');
    await sleep(350);

    const s2AfterCopy = await readPageState(s2Page);
    assert.equal(s2AfterCopy.fetchCookies.sid, 'Dave');
    assert.equal(s2AfterCopy.lsEntries.jwt, 'DAVE_JWT');
    const s2TitleAfter = await s2Page.evaluate(() => document.title);
    assert.ok(s2TitleAfter.startsWith('[#2] '), 'Tab #2 must keep its own [#2] badge after overwrite');

    // 4b. Isolated Account B (Tab #2 = Dave) logs out via Set-Cookie + Clear-Site-Data + BroadcastChannel + sendBeacon:
    //     Non-isolated Account A (defaultPage = Bob) MUST NOT be logged out or receive logout BroadcastChannel!
    await defaultPage.evaluate(() => {
      window.__RECEIVED_LOGOUT_BC__ = [];
      const bc = new BroadcastChannel('jdm_auth');
      bc.onmessage = (ev) => {
        window.__RECEIVED_LOGOUT_BC__.push(ev.data);
      };
    });

    await s2Page.evaluate(async () => {
      const bc = new BroadcastChannel('jdm_auth');
      bc.postMessage('LOGOUT_FROM_B');
      navigator.sendBeacon('/api/logout', 'bye');
      await fetch('/api/logout', { cache: 'no-store' });
      // Simulate second hop logout deletion (like JD passport multi-hop)
      await new Promise((r) => setTimeout(r, 350));
      await fetch('/api/logout', { cache: 'no-store' });
    });
    await sleep(450);

    await s2Page.reload({ waitUntil: 'networkidle' });
    const s2AfterLogout = await readPageState(s2Page);
    assert.equal(s2AfterLogout.fetchCookies.sid, undefined, 'Tab #2 (B) must be logged out');

    const bcEventsOnDefault = await defaultPage.evaluate(
      () => window.__RECEIVED_LOGOUT_BC__
    );
    assert.deepEqual(
      bcEventsOnDefault,
      [],
      'Non-isolated Default tab (A) must NEVER receive BroadcastChannel logout from isolated tab (B)'
    );

    await defaultPage.reload({ waitUntil: 'networkidle' });
    const defAfterBLogout = await readPageState(defaultPage);
    assert.equal(
      defAfterBLogout.fetchCookies.sid,
      'Bob',
      'Non-isolated Default tab (A) MUST remain logged in after isolated tab (B) logs out!'
    );
    assert.equal(
      defAfterBLogout.lsEntries.jwt,
      'BOB_JWT',
      'Non-isolated Default tab (A) localStorage MUST survive isolated tab Clear-Site-Data logout!'
    );

    // 5. Disable single-tab isolation on Tab #1 -> restores native Bob + removes [#1] & badge link
    await rpc({
      type: 'DISABLE_TAB_ISOLATION',
      tabId: s1TabId,
      reloadTab: true,
    });
    await s1Page.waitForLoadState('networkidle');
    await sleep(350);

    const s1Restored = await readPageState(s1Page);
    assert.equal(s1Restored.fetchCookies.sid, 'Bob');
    assert.equal(s1Restored.lsEntries.jwt, 'BOB_JWT');
    const s1RestoredVisual = await s1Page.evaluate(() => ({
      title: document.title,
      hasBadgeLink: Boolean(document.querySelector('link[data-tgci-badge-icon="1"]')),
    }));
    assert.equal(
      s1RestoredVisual.title,
      'Cookie Isolation Test App',
      `Expected clean title after disabling single-tab isolation, got "${s1RestoredVisual.title}"`
    );
    assert.equal(s1RestoredVisual.hasBadgeLink, false);

    assert.equal(
      consoleErrors.length,
      0,
      `Unexpected UI page errors: ${consoleErrors.join('; ')}`
    );
    console.log('   ✔ Passed: Single-tab isolation, Favicon badge, [#N] title prefix, tab->tab overwrite & clean disable restoration!');

    console.log('\n🎉 ALL REAL CHROME E2E TESTS PASSED!');
  } finally {
    if (context) {
      await context.close();
    }
    server.close();
    await rm(userDataDir, { recursive: true, force: true });
  }
}

runE2E().catch((err) => {
  console.error('\n❌ E2E FAILED:', err);
  process.exit(1);
});
