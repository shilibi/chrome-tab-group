# Tab & Group Cookie Isolator

**English** | [简体中文](./README.zh-CN.md)

> A Chrome Manifest V3 extension that provides hybrid per-**Single Tab** and per-**Tab Group** isolation for **Cookies**, `localStorage`, and `sessionStorage`, with 1-click cross-session overwrite — completely zero-intrusion for unisolated tabs.

![Chrome Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)
![i18n](https://img.shields.io/badge/i18n-English%20%7C%20中文-188038)
![License](https://img.shields.io/badge/License-MIT-green)

---

## Table of Contents

- [Why Tab & Group Cookie Isolator?](#why-tab--group-cookie-isolator)
- [Key Features](#key-features)
- [Quick Start](#quick-start)
- [User Guide](#user-guide)
  - [Keyboard Shortcuts](#keyboard-shortcuts)
  - [Popup & Side Panel Workspace](#popup--side-panel-workspace)
  - [Context Menus](#context-menus)
  - [Settings Reference](#settings-reference)
- [How It Works & Architecture](#how-it-works--architecture)
- [Project Structure](#project-structure)
- [Development, Testing & Packaging](#development-testing--packaging)
- [Permissions & Privacy](#permissions--privacy)
- [Known Limitations & FAQ](#known-limitations--faq)
- [Roadmap](#roadmap)
- [License](#license)

---

## Why Tab & Group Cookie Isolator?

By default, every tab and tab group within a Chrome profile shares the exact same Cookie jar and Web Storage. When you need to handle multi-account workflows inside a **single browser window**, you are normally forced to juggle separate browser profiles, Incognito windows, or constant sign-out/sign-in cycles:

- **Simultaneous multi-account logins**: Stay signed into work, personal, staging, admin, and test accounts on the same website side by side without cross-talk.
- **Clean-slate debugging**: Open a completely empty Cookie & `localStorage` tab in one click to test logged-out states, onboarding flows, or A/B experiments without touching your primary session.
- **1-click session cloning & overwrite**: Copy an active session from Chrome's default store (or another isolated tab/group) into a new isolated container; subsequent sign-outs or cookie clears remain completely independent.
- **Native Tab Group boundaries**: Reuse Chrome's built-in colored Tab Groups as session boundaries without maintaining multiple heavy browser profiles.

---

## Key Features

### 1. Zero-Intrusion by Default
- Unisolated tabs, unisolated tab groups, and ungrouped tabs **pass through 100% natively** to Chrome's default Cookie store and `localStorage`.
- When no isolation session is active:
  - Zero `declarativeNetRequest` session rules are created.
  - All dynamic `document_start` content scripts are unregistered.
  - Page titles, favicons, and HTTP headers remain completely untouched.

### 2. Hybrid Isolation & Precedence Model
Single-Tab isolation and Tab-Group isolation work together seamlessly with a clear precedence order:

```text
Single-Tab Isolation  >  Tab-Group Isolation  >  Chrome Default Store
```

- **Single-Tab Isolation (with Visual Badges)**:
  - Start an isolated session on any individual tab without creating a group.
  - Automatically composites a **colored numbered Favicon badge** (`#1`, `#2`, … via Canvas with graceful fallback for missing or cross-origin favicons), prepends a **`[#N]` title prefix** (maintained across SPA `document.title` updates), and displays the active badge on the toolbar extension icon.
  - **Child-tab auto-inheritance**: Popup/child tabs opened from an isolated single tab via `target="_blank"` or OAuth `window.open()` automatically inherit the same isolated session (manual `Cmd/Ctrl+T` new tabs are never mistakenly inherited; configurable in Settings).
- **Tab-Group Isolation**:
  - Reuses Chrome's native Tab Groups so every tab inside an isolated group shares one virtual Cookie & `localStorage` jar.
  - Drag-and-drop friendly: dragging a tab into an isolated group attaches it to that group's session; dragging it out restores Chrome's native default environment.
- **Smooth Precedence Fallback**:
  - Even inside an isolated Tab Group, you can isolate one specific tab independently; disabling single-tab isolation smoothly falls back to its parent group's session.

### 3. Full-Stack Session Isolation
- **HTTP Network Layer**: Covers outbound `Cookie` headers and inbound `Set-Cookie` headers with RFC 6265 compliance (`HttpOnly`, `Secure`, `SameSite`, `Domain`, `Path`, `Max-Age`, `Expires`, plus `__Secure-` and `__Host-` prefix validation).
- **Client-Side JS Layer**: Proxies `document.cookie`, `window.cookieStore`, `window.localStorage`, and `window.sessionStorage`, with live bidirectional sync across tabs in the same session over `runtime.Port`.
- **Race-Free First Paint**: Combines `document_start` `MAIN`-world injection with a `Server-Timing` header hydration channel so isolated cookies are ready before synchronous `<head>` scripts run.
- **Default Store Protection**: Built-in `DefaultJarGuardian` shadow mirror with dual-order rollback prevents `Set-Cookie` responses in isolated tabs from polluting Chrome's native default Cookie store.

### 4. Three-Way Cross-Session Overwrite (Session Transfer)
Transfer sessions freely across **Single Tabs**, **Tab Groups**, and **Chrome's Default Store**:

- Single Tab ↔ Single Tab
- Single Tab ↔ Tab Group
- Tab Group ↔ Tab Group
- Default Store → Single Tab / Tab Group (clone an existing login into an isolated space)
- Single Tab / Tab Group → Default Store (protected by an explicit confirmation prompt, overwriting **only selected domains** without deleting unrelated sites)

Transfer options include:
- **Domain scope**: All domains, only domains currently open in the source, or custom cherry-picked domains.
- **Storage scope**: Cookies plus optional `localStorage` overwrite.
- **Auto-reload**: Optionally bypass-cache reload target tabs right after transfer.

### 5. Inspector, 24-Hour Archive Recovery & i18n
- **Built-in Inspector**: Search, filter, inspect, and delete individual Cookies or `localStorage` entries for any isolated tab or group, plus **Cookie JSON import/export**.
- **24-Hour Archive Snapshots**: Closing an isolated tab or group automatically preserves a recovery snapshot (up to 15 archives, retained for 24 hours) for 1-click restoration.
- **Bilingual i18n**: Full **English** and **Simplified Chinese** UI, auto-detected from Chrome's locale or manually selectable.

---

## Quick Start

### Prerequisites

- **Node.js** `>= 20`
- **Google Chrome** (or Chromium-based browser) `>= 120` (recommended latest version for full Side Panel & Manifest V3 dynamic content script support)

### 1. Clone & Build

```bash
git clone https://github.com/shilibi/chrome-tab-group.git
cd chrome-tab-group
npm install
npm run build
```

This generates the ready-to-load unpacked extension in `dist/`.

### 2. Load into Chrome

1. Navigate to `chrome://extensions/`.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the generated `dist/` folder.
4. Pin **Tab & Group Cookie Isolator** to the Chrome toolbar for quick access and live badge indicators.

---

## User Guide

### Keyboard Shortcuts

Two shortcuts are registered out of the box (customizable at `chrome://extensions/shortcuts`):

| Shortcut (macOS / Windows / Linux) | Action |
| :--- | :--- |
| `Alt + Shift + T` | Open a new empty isolated single tab next to the current tab |
| `Alt + Shift + G` | Create a new empty isolated tab group next to the current tab |

### Popup & Side Panel Workspace

- **Toolbar Popup**:
  - Instant status and 1-click isolation toggle for the **currently active tab**.
  - Quick buttons to create a new isolated tab or isolated tab group.
  - At-a-glance list of isolated single tabs, tab groups, and Cookie / `localStorage` counts.
  - Quick launch into cross-session transfer or the full Side Panel workspace.
- **Side Panel** (5 dedicated views):
  1. **Tabs**: Manage the active tab, launch a new isolated tab with custom URL & badge color, and jump to any active isolated tab.
  2. **Groups**: Inspect all Chrome Tab Groups, toggle isolation, clear group cookies, and restore 24-hour archived sessions.
  3. **Transfer**: Visually pick source, target, and domain scope (All / Source open tabs / Custom selection) to copy/overwrite sessions.
  4. **Inspector**: Search, inspect, delete individual Cookie & `localStorage` items, and import/export Cookie JSON.
  5. **Settings**: Configure language, visual badges, auto-reload rules, archive retention, DNR rule quota monitoring, and full local data reset.

### Context Menus

- **Page / Tab context menu**:
  - Open a new blank isolated tab, open the **current URL** in a new isolated tab, or create a new isolated tab group.
  - Enable, disable, or clear isolation for the current tab or current tab group.
  - Quick-overwrite to or import from Chrome's default store or any active isolated tab/group.
- **Link context menu**:
  - **Open link in new isolated tab** or **Open link in new isolated tab group**.
- **Toolbar icon (`action`) context menu**:
  - Quick create isolated tab, create isolated group, or open the Side Panel directly.

### Settings Reference

All settings are stored locally in `chrome.storage.local` (defined in [src/shared/constants.ts](./src/shared/constants.ts)):

| Setting Key | Default | Description |
| :--- | :---: | :--- |
| `language` | `auto` | Follows Chrome UI language automatically, or overrides to `en` / `zh_CN` |
| `autoReloadOnEnableIsolation` | `true` | Reloads affected tab(s) when isolation is enabled |
| `autoReloadOnDisableIsolation` | `true` | Reloads affected tab(s) when returning to Chrome's default store |
| `autoReloadOnTabMovedIn` | `false` | Reloads a tab automatically when dragged into an isolated group |
| `archiveOnGroupClose` | `true` | Saves a 24-hour recovery snapshot when closing an isolated group/tab (max 15) |
| `clearSessionCookiesOnStartup` | `true` | Clears non-persistent session cookies when the browser restarts |
| `defaultOverwriteScope` | `all` | Default Transfer scope: `all` or `source_open_tabs` |
| `showTabTitlePrefix` | `true` | Prepends `[#N]` to single-tab isolated page titles |
| `showTabFaviconBadge` | `true` | Renders a colored Canvas `#N` badge on single-tab isolated favicons |
| `inheritTabIsolationOnChildTab` | `true` | Child tabs opened via links / `window.open()` inherit single-tab isolation |

---

## How It Works & Architecture

```mermaid
flowchart LR
    Tab["Isolated Tab / Tab Group"] -->|Outbound HTTP Request| DNR["DNR Session Rules\nStrip native Cookie & inject virtual Cookie by tabIds"]
    DNR -->|Isolated Cookie Header| Server["Target Web Server"]
    Server -->|Set-Cookie Response| NetObs["webRequest.onHeadersReceived\nRFC 6265 parse into Virtual Cookie Jar"]
    NetObs -->|Rollback Check| Guardian["DefaultJarGuardian\nRestore native Chrome Cookie Store from shadow mirror"]
    Tab <-->|document.cookie / cookieStore\nlocalStorage / sessionStorage| Hook["MAIN World Hook + ISOLATED Bridge\nDynamically registered only while isolation is active"]
    Hook <-->|Real-time runtime.Port Sync| Engine["Background Service Worker\nIsolationEngine / CookieJar / LocalStorageJar"]
```

### Core Mechanisms

1. **Outbound Request Isolation (DNR Session Rules Compiler)**
   - [dnr-compiler.ts](./src/background/dnr-compiler.ts) compiles each active isolated jar into Chrome `declarativeNetRequest` Session Rules scoped strictly by `tabIds`, prioritized by domain depth, path depth, `Secure` scheme, and `SameSite` policy.
   - Base strip rules (priority `10`) strip Chrome's native `Cookie` header on isolated tabs; inject rules (priority `20+`) set the matching virtual `Cookie` header and append a `Server-Timing` hydration header for zero-race `document.cookie` reads.
   - Tracks Chrome's `5,000` session rule cap with a `4,200` soft budget and graceful truncation reporting.
2. **Inbound Capture & Rollback (`RFC 6265` + `DefaultJarGuardian`)**
   - [index.ts](./src/background/index.ts) observes `webRequest.onHeadersReceived` (`extraHeaders`) non-blockingly, parsing `Set-Cookie` headers via [rfc6265.ts](./src/shared/rfc6265.ts) into the corresponding `VirtualCookieJar`.
   - [default-guardian.ts](./src/background/default-guardian.ts) maintains a domain-scoped shadow mirror of Chrome's native cookies and handles both possible Chromium event orderings (`webRequest.onHeadersReceived` vs `chrome.cookies.onChanged`) so isolated traffic never pollutes your default session.
3. **Client-Side Storage Hooks (`MAIN` Hook + `ISOLATED` Bridge)**
   - [main-hook.ts](./src/content/main-hook.ts) proxies `document.cookie`, `window.cookieStore`, `window.localStorage`, and `window.sessionStorage` at `document_start`.
   - [bridge.ts](./src/content/bridge.ts) maintains a persistent `runtime.Port` to the background Service Worker for real-time cross-tab sync within the same group, while [tab-visual.ts](./src/content/tab-visual.ts) renders Canvas favicon badges and `[#N]` title prefixes.

For full architectural decision records (ADRs), DNR priority algorithms, and lifecycle state machines, see [DESIGN.md](./DESIGN.md).

---

## Project Structure

```text
chrome-tab-group/
├── manifest.json                    # Chrome Extension Manifest V3 manifest
├── popup.html / sidepanel.html      # Popup & Side Panel entry HTML
├── _locales/                        # Extension i18n bundles (en / zh_CN)
├── assets/                          # Source SVGs & pre-generated PNG icons
├── scripts/
│   ├── build.mjs                    # Multi-entry Vite build (UI + SW + Content IIFE + icons)
│   └── generate-icons.mjs           # Icon generation helper
├── src/
│   ├── shared/
│   │   ├── types.ts                 # Domain models, runtime state & RPC types
│   │   ├── constants.ts             # Storage keys, DNR quotas, palette & default settings
│   │   ├── messages.ts              # UI / Content / Background RPC protocol
│   │   ├── i18n.ts                  # Runtime bilingual translator (en / zh_CN)
│   │   └── rfc6265.ts               # RFC 6265 parser, prefix validation & domain/path matcher
│   ├── background/
│   │   ├── index.ts                 # Service Worker entry & Chrome API listeners
│   │   ├── engine.ts                # Lifecycle state machine & rule synchronization
│   │   ├── cookie-jar.ts            # Per-profile virtual Cookie store
│   │   ├── local-storage-jar.ts     # Per-profile virtual localStorage store
│   │   ├── dnr-compiler.ts          # Virtual Jar → DNR Session Rules compiler
│   │   ├── default-guardian.ts      # Native cookie shadow mirror & rollback guardian
│   │   ├── cookie-transfer.ts       # 3-way cross-session Cookie & localStorage transfer
│   │   ├── context-menus.ts         # Dynamic multi-level context menu manager
│   │   ├── storage.ts               # Sharded chrome.storage.local / session persistence
│   │   └── mutex.ts                 # Keyed async mutex
│   ├── content/
│   │   ├── main-hook.ts             # MAIN world Cookie & Web Storage proxy
│   │   ├── tab-visual.ts            # Single-tab Canvas favicon badge & [#N] title decorator
│   │   └── bridge.ts                # ISOLATED world message bridge
│   └── ui/
│       ├── styles.css               # Shared Popup & Side Panel stylesheet
│       ├── popup/                   # Popup quick-control UI (React 19)
│       ├── sidepanel/               # Side Panel workspace UI (React 19)
│       └── components/              # Shared components (TransferPanel)
├── tests/
│   ├── unit/                        # Vitest unit tests (RFC6265 / DNR / Engine / SingleTab / LocalStorage)
│   └── e2e/                         # Playwright real Chromium extension E2E suite
├── DESIGN.md                        # Detailed architecture design document
├── README.md                        # English README (default)
└── README.zh-CN.md                  # Chinese README
```

---

## Development, Testing & Packaging

```bash
# 1. Strict TypeScript type-checking
npm run typecheck

# 2. Production build (outputs to dist/)
npm run build

# 3. Run all unit tests (Vitest)
npm test

# 4. Run unit tests in watch mode
npm run test:watch

# 5. Run end-to-end tests in real Chromium (Playwright)
npm run test:e2e
```

### Test Coverage

- **Unit tests (`tests/unit/`)**:
  - `rfc6265.test.ts`: `Set-Cookie` parsing, domain/path matching, `__Host-`/`__Secure-` prefix enforcement.
  - `dnr-compiler.test.ts`: DNR rule compilation, specificity priority, non-ASCII header sanitization, and quota truncation.
  - `engine.test.ts`: Tab group lifecycle, cross-group tab moves, session transfers, and archive recovery.
  - `single-tab.test.ts`: Single-tab precedence over group isolation, child-tab inheritance, and smooth fallback.
  - `local-storage.test.ts`: Virtual `localStorage` persistence and synchronization.
- **E2E tests (`tests/e2e/extension.e2e.mjs`)**: Launches real Chromium with `dist/` loaded against a local mock auth server to verify zero-intrusion defaults, 3-way concurrent session isolation without default-jar pollution, 3-way session transfers, Canvas favicon badges & SPA title preservation, and Popup/Side Panel UI flows.

### Packaging for Chrome Web Store

```bash
npm run build
cd dist && zip -r "../tab-group-cookie-isolator.zip" .
```

---

## Permissions & Privacy

**This extension runs 100% locally with zero remote servers, zero analytics, and zero telemetry.** All isolated Cookies, Web Storage entries, archive snapshots, and settings stay strictly inside your browser's local `chrome.storage.local` and `chrome.storage.session`.

| Permission | Purpose |
| :--- | :--- |
| `tabs`, `tabGroups` | Identify tab/group membership, sync group names & colors, handle drag-in/drag-out and optional reload |
| `cookies` | Support bidirectional transfer with Chrome's default store and `DefaultJarGuardian` native cookie rollback |
| `declarativeNetRequest`, `declarativeNetRequestWithHostAccess` | Strip native `Cookie` headers and inject isolated virtual `Cookie` headers scoped by `tabIds` |
| `webRequest` | Non-blockingly observe `Set-Cookie` response headers on isolated tabs and store them in the virtual jar |
| `webNavigation`, `scripting` | Dynamically register `document_start` hooks only while isolation is active, plus child-tab inheritance tracking |
| `storage`, `unlimitedStorage` | Persist sharded virtual Cookie jars, virtual `localStorage`, archive snapshots, and settings locally |
| `contextMenus`, `sidePanel`, `alarms` | Provide dynamic context menus, the Side Panel management workspace, and periodic expired-cookie cleanup |
| `host_permissions` (`<all_urls>`) | Required because users isolate arbitrary websites (including intranets, localhost, and multi-domain OAuth/SSO redirects) across navigations, subframes, and background tabs, which cannot be satisfied by `activeTab` or fixed domain allowlists |

---

## Known Limitations & FAQ

### Known Platform Boundaries
- **Tab Group header pill context menu**: Chrome's `chrome.contextMenus` API does not currently support attaching items directly to the colored Tab Group header pill itself; all actions are available via the **Popup**, **Side Panel**, **page/tab/link context menus**, and **keyboard shortcuts**.
- **Storage scope**: Fully isolates **HTTP Cookies**, **`document.cookie`**, **`window.cookieStore`**, **`localStorage`**, and **`sessionStorage`**. **`IndexedDB`** and origin-scoped **`Service Worker` / `CacheStorage`** are not isolated yet.
- **Ultra-fast local 302 redirect chains**: Under MV3, `declarativeNetRequest.updateSessionRules` is asynchronous (millisecond-level), so extremely fast local/intranet back-to-back 302 `Set-Cookie` chains may occasionally encounter a tiny race window.

### FAQ
- **Q: Will isolating a tab affect my already logged-in regular tabs?**
  A: No. Unisolated tabs are excluded from all DNR `tabIds` and hooks, and `DefaultJarGuardian` rolls back any native cookie side effects caused by isolated tabs.
- **Q: Do I have to create a Tab Group every time I want a separate login?**
  A: No. Press `Alt + Shift + T` (or right-click any link → *Open in new isolated tab*) to spin up a standalone isolated tab with a numbered `#1` / `#2` badge.
- **Q: What if I accidentally close an isolated tab or group?**
  A: By default, closed sessions are archived for **24 hours** and can be restored in one click from the Side Panel.

---

## Roadmap

- [x] Per-Tab-Group HTTP Cookie isolation (`HttpOnly` / `Secure` / `SameSite` / `Path`) + `document.cookie` & `window.cookieStore`
- [x] Single-Tab isolation with Canvas Favicon color badges, `[#N]` title prefixes, and child-tab inheritance
- [x] `window.localStorage` & `window.sessionStorage` isolation with real-time cross-tab sync
- [x] Three-way cross-session overwrite (Single Tab ↔ Tab Group ↔ Chrome Default) with domain filtering & safety confirmation
- [x] Popup quick panel, 5-tab Side Panel workspace, dynamic context menus, global shortcuts, and English/Chinese i18n
- [ ] Optional Service Worker registration suppression inside isolated sessions
- [ ] `IndexedDB` database-name prefix isolation
- [ ] Optional strict mode via `optional_permissions: ["debugger"]` (CDP `Fetch` zero-race synchronous interception)

---

## License

MIT
