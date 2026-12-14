# Tab & Group Cookie Isolator

[English](./README.md) | **简体中文**

> 为 Chrome **单标签页（Single Tab）** 与原生 **标签组（Tab Group）** 提供混合模式独立 **Cookie**、`localStorage` 与 `sessionStorage` 隔离，以及三端跨会话一键覆盖能力的 Manifest V3 扩展。

![Chrome Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)
![i18n](https://img.shields.io/badge/i18n-English%20%7C%20中文-188038)
![License](https://img.shields.io/badge/License-MIT-green)

---

## 目录

- [为什么需要它？](#为什么需要它)
- [核心特性](#核心特性)
- [快速开始](#快速开始)
- [使用指南](#使用指南)
  - [全局快捷键](#全局快捷键)
  - [Popup 快捷面板与 Side Panel 管理台](#popup-快捷面板与-side-panel-管理台)
  - [右键快捷菜单](#右键快捷菜单)
  - [设置项说明](#设置项说明)
- [工作原理与架构](#工作原理与架构)
- [项目结构](#项目结构)
- [开发、测试与打包](#开发测试与打包)
- [权限与隐私说明](#权限与隐私说明)
- [已知边界与常见问题（FAQ）](#已知边界与常见问题faq)
- [Roadmap](#roadmap)
- [License](#license)

---

## 为什么需要它？

Chrome 在同一个用户配置文件（Profile）下，所有标签页与标签组默认共享同一套 Cookie 与 Web Storage。当你需要在**同一个浏览器窗口**中处理以下高频场景时，往往不得不反复切换 Profile、开无痕窗口或频繁登出重登：

- **同站多账号并行操作**：同时登录工作号、个人号、运营号或不同权限的测试账号（如管理员 / 普通用户），彼此互不串号；
- **洁净环境排障**：一键打开完全空白的 Cookie / `localStorage` 标签页，验证未登录态、注册引导或 A/B 实验流程，不污染主账号；
- **跨会话登录态复制**：将 Chrome 默认管理器或某个隔离会话中的登录态一键复制/覆盖到另一标签页或标签组继续操作，后续任意一方登出或清空 Cookie 均互不影响；
- **按项目分组管理会话**：直接复用 Chrome 原生标签组作为隔离边界，无需创建和维护多个臃肿的浏览器 Profile。

---

## 核心特性

### 1. 默认零侵入（Zero-Intrusion by Default）
- 未开启隔离的普通标签页、未隔离标签组以及未分组标签页 **100% 透传 Chrome 原生 Cookie 管理器与 `localStorage`**。
- 当浏览器中没有任何激活的隔离会话时：
  - 不创建任何 `declarativeNetRequest` 网络规则；
  - 动态注销所有 `document_start` 内容脚本；
  - 不修改页面标题、Favicon 或任何网络请求头。

### 2. 混合模式隔离与优先级模型
支持 **单标签隔离** 与 **标签组隔离** 两种粒度并存，生效优先级严格遵循：

```text
单标签隔离（Single Tab） > 标签组隔离（Tab Group） > Chrome 原生默认（Default）
```

- **单标签独立隔离（带可视化角标）**：
  - 无需建组，直接在任意标签页开启空白独立会话。
  - 自动在页面 Favicon 合成**彩色数字角标**（`#1`、`#2`…，基于 Canvas 合成，对无图标/跨域图标优雅降级），并在标题前添加 **`[#N]` 前缀**（通过监听适配 SPA 动态修改 `document.title`），同时在扩展工具栏图标显示当前激活标签页的角标编号与颜色。
  - **子标签自动继承**：从已隔离单标签页通过 `target="_blank"` 或第三方 OAuth `window.open()` 弹出的子标签自动继承同一隔离会话（手动 `Cmd/Ctrl+T` 新建空白页不会误继承，且可在设置中随时开关）。
- **标签组隔离**：
  - 复用 Chrome 原生 Tab Group，组内所有标签页共享同一套虚拟 Cookie 与 `localStorage`。
  - 支持自由拖拽：将标签页拖入隔离组即自动接入该组会话，拖出隔离组自动恢复 Chrome 原生环境。
- **平滑优先级切换**：
  - 即使在已隔离的标签组内，也可为某一个特定标签单独开启单标签隔离；关闭单标签隔离后自动平滑回退到所属标签组的隔离会话。

### 3. 全链路隔离能力
- **HTTP 网络层**：完整覆盖请求 `Cookie` 与响应 `Set-Cookie`（遵循 RFC 6265，支持 `HttpOnly`、`Secure`、`SameSite`、`Domain`、`Path`、`Max-Age`、`Expires` 以及 `__Secure-` / `__Host-` 前缀校验）。
- **前端 JS 层**：代理 `document.cookie`、`window.cookieStore`、`window.localStorage` 与 `window.sessionStorage`，并与同一隔离会话内的其他标签页通过 `runtime.Port` 实时双向同步。
- **零竞态首屏隔离**：结合 `document_start` MAIN World 注入与 `Server-Timing` 响应头通道，在页面 `<head>` 同步脚本执行前即完成首屏隔离 Cookie 水合。
- **原生默认库防污染**：内置 `DefaultJarGuardian` 影子镜像与双序回滚机制，防止隔离标签页收到的 `Set-Cookie` 响应污染 Chrome 原生默认 Cookie 库。

### 4. 三端跨会话一键覆盖（Session Transfer）
支持 **单标签**、**标签组** 与 **Chrome 默认管理器** 之间的自由双向覆盖：

- 单标签 ↔ 单标签
- 单标签 ↔ 标签组
- 标签组 ↔ 标签组
- 默认管理器 → 单标签 / 标签组（快速把现有登录态克隆进隔离空间）
- 单标签 / 标签组 → 默认管理器（写回原生默认库内置高危二次确认，且**仅覆盖选定域名**，绝不误删其他站点的登录态）

覆盖选项支持：
- **粒度控制**：全量覆盖 / 仅覆盖源端当前打开页面的域名 / 自定义勾选指定域名；
- **存储范围**：可同时覆盖 Cookie 与 `localStorage`（可选）；
- **自动刷新**：覆盖完成后可选自动绕过缓存刷新目标标签页立即生效。

### 5. 检视器、归档恢复与多语言
- **Inspector 检视器**：实时查看、搜索、按域过滤并单条删除任意隔离单标签或标签组中的 Cookie 与 `localStorage`，支持 **Cookie JSON 导入 / 导出**。
- **24 小时归档恢复**：关闭隔离标签组或隔离单标签时自动保留快照（最多保留 15 份，24 小时后自动清理），可一键恢复到新标签或新标签组。
- **完整国际化（i18n）**：内置 **简体中文** 与 **English**，支持跟随浏览器语言自动切换或手动指定。

---

## 快速开始

### 环境要求

- **Node.js**：`>= 20`
- **Google Chrome**（或 Chromium 内核浏览器）：`>= 120`（推荐最新版本，完整支持 Side Panel 与 Manifest V3 `registerContentScripts`）

### 1. 克隆并构建

```bash
git clone https://github.com/shilibi/chrome-tab-group.git
cd chrome-tab-group
npm install
npm run build
```

构建完成后会在项目根目录生成可直接加载的 `dist/` 产物目录。

### 2. 在 Chrome 中加载扩展

1. 在 Chrome 地址栏打开 `chrome://extensions/`。
2. 打开右上角的 **「开发者模式」**（Developer mode）。
3. 点击 **「加载已解压的扩展程序」**（Load unpacked），选择本项目生成的 `dist/` 目录。
4. 建议点击地址栏右侧拼图图标，将 **Tab & Group Cookie Isolator** 固定到工具栏，方便随时查看角标与打开快捷面板。

---

## 使用指南

### 全局快捷键

扩展内置两条开箱即用的全局快捷键（可在 `chrome://extensions/shortcuts` 中自定义）：

| 快捷键（macOS / Windows / Linux） | 功能说明 |
| :--- | :--- |
| `Alt + Shift + T` | 新建一个空白独立隔离标签页（位于当前标签右侧） |
| `Alt + Shift + G` | 新建一个空白独立隔离标签组（位于当前标签右侧） |

### Popup 快捷面板与 Side Panel 管理台

- **点击工具栏扩展图标（Popup）**：
  - 顶部直接展示**当前激活标签页**的隔离状态与一键开关；
  - 一键新建空白隔离单标签或隔离标签组；
  - 快速浏览已隔离单标签列表与所有标签组状态、Cookie / `localStorage` 计数；
  - 快捷触发跨会话覆盖或打开完整 Side Panel 管理台。
- **侧边栏管理台（Side Panel）** 提供五大工作区：
  1. **单标签（Tabs）**：管理当前标签页、新建带预设 URL / 颜色的隔离单标签、查看并切换所有已隔离单标签。
  2. **标签组（Groups）**：查看所有 Chrome 标签组、一键开启/关闭隔离、清空组内 Cookie、恢复最近 24 小时归档的会话快照。
  3. **跨会话覆盖（Transfer）**：可视化选择源端、目标端、域名范围（全量 / 源端打开域名 / 自定义勾选）并执行覆盖。
  4. **检视器（Inspector）**：搜索、查看、单条删除指定隔离会话的 Cookie 与 `localStorage`，以及 JSON 格式导入导出。
  5. **设置（Settings）**：配置语言、视觉角标、自动刷新策略、归档与配额监控，以及一键重置所有扩展本地数据。

### 右键快捷菜单

- **网页空白处 / 标签页右键**：
  - 一键新建空白隔离标签页、以**当前网址**新建隔离标签页、新建隔离标签组；
  - 管理当前标签页 / 当前所属标签组（开启、关闭、清空 Cookie）；
  - 快速将当前会话覆盖到目标隔离标签/组，或从默认管理器 / 其他隔离会话导入。
- **网页链接右键**：
  - 直接**在新建独立隔离标签页中打开链接**或**在新建隔离标签组中打开链接**。
- **工具栏扩展图标右键**：
  - 快速新建隔离标签页、新建隔离标签组或直接打开 Side Panel 管理台。

### 设置项说明

所有设置均在本地 `chrome.storage.local` 持久化，默认值如下（定义于 [src/shared/constants.ts](./src/shared/constants.ts)）：

| 设置项 | 默认值 | 说明 |
| :--- | :---: | :--- |
| 界面语言（`language`） | `auto` | 自动跟随 Chrome 语言，可手动切换 `简体中文` / `English` |
| 开启隔离后自动刷新（`autoReloadOnEnableIsolation`） | `true` | 为标签页或标签组启用隔离后自动重载使隔离立即生效 |
| 关闭隔离后自动刷新（`autoReloadOnDisableIsolation`） | `true` | 关闭隔离切回原生默认库后自动重载 |
| 拖入隔离组自动刷新（`autoReloadOnTabMovedIn`） | `false` | 将普通标签页拖入已隔离标签组时是否自动重载 |
| 关闭时保留 24 小时归档（`archiveOnGroupClose`） | `true` | 关闭隔离组/单标签时保留快照供误关恢复（最多 15 份） |
| 启动时清理会话 Cookie（`clearSessionCookiesOnStartup`） | `true` | 浏览器重启时按规范清理未设置过期时间的 Session Cookie |
| 默认覆盖范围（`defaultOverwriteScope`） | `all` | 跨会话覆盖面板默认选中「全量」或「仅源端已打开页面域名」 |
| 显示 `[#N]` 标题前缀（`showTabTitlePrefix`） | `true` | 单标签隔离时在页面标题前展示 `[#1]` 等编号前缀 |
| 显示 Favicon 彩色角标（`showTabFaviconBadge`） | `true` | 单标签隔离时通过 Canvas 在网站图标上叠加彩色数字角标 |
| 子标签自动继承隔离（`inheritTabIsolationOnChildTab`） | `true` | 从隔离单标签通过链接或 `window.open` 打开的子标签自动继承同会话 |

---

## 工作原理与架构

```mermaid
flowchart LR
    Tab["已隔离标签页 / 标签组"] -->|出站 HTTP 请求| DNR["DNR Session Rules\n按 tabIds 剥离原生 Cookie 并注入虚拟 Cookie"]
    DNR -->|携带隔离 Cookie| Server["目标站点服务端"]
    Server -->|响应 Set-Cookie| NetObs["webRequest.onHeadersReceived\n解析 RFC 6265 写入虚拟 Jar"]
    NetObs -->|触发回滚校验| Guardian["DefaultJarGuardian\n影子镜像还原 Chrome 原生默认库"]
    Tab <-->|document.cookie / cookieStore\nlocalStorage / sessionStorage| Hook["MAIN World Hook + ISOLATED Bridge\n仅在存在隔离会话时动态注册"]
    Hook <-->|runtime.Port 实时同步| Engine["Background Service Worker\nIsolationEngine / CookieJar / LocalStorageJar"]
```

### 关键技术机制

1. **出站隔离（DNR Session Rules 编译器）**
   - [dnr-compiler.ts](./src/background/dnr-compiler.ts) 将每个激活隔离会话的虚拟 Cookie 仓库按 `tabIds`、域名深度、路径深度、协议（`Secure`）与 `SameSite` 规则编译为 Chrome `declarativeNetRequest` Session Rules。
   - 基础规则（优先级 `10`）先剥离匹配标签页上的原生 `Cookie` 请求头；注入规则（优先级 `20+`）按最精确匹配注入对应虚拟 Cookie，并附带 `Server-Timing` 首屏水合头。
   - 内置配额治理（Chrome Session Rules 上限 `5000`，软预算 `4200`），实时展示规则占用并在超预算时优雅降级提示。
2. **入站捕获与防污染（RFC 6265 + `DefaultJarGuardian`）**
   - [index.ts](./src/background/index.ts) 通过非阻塞 `webRequest.onHeadersReceived`（`extraHeaders`）捕获隔离标签页的 `Set-Cookie`，经 [rfc6265.ts](./src/shared/rfc6265.ts) 解析后写入对应隔离会话的 `VirtualCookieJar`。
   - [default-guardian.ts](./src/background/default-guardian.ts) 维护原生默认库的域级影子镜像，并妥善处理 Chromium 中 `webRequest.onHeadersReceived` 与 `chrome.cookies.onChanged` 的两种乱序到达场景，确保隔离标签页的登录/登出不会污染默认账号。
3. **前端存储同步（MAIN Hook + ISOLATED Bridge）**
   - [main-hook.ts](./src/content/main-hook.ts) 在 `document_start` 拦截 `document.cookie`、`window.cookieStore`、`window.localStorage` 与 `window.sessionStorage`。
   - [bridge.ts](./src/content/bridge.ts) 负责与后台 Service Worker 保持长连接 `Port`，实现同组多标签实时增量广播，并通过 [tab-visual.ts](./src/content/tab-visual.ts) 渲染单标签 Favicon 彩色角标与 `[#N]` 标题前缀。

更完整的架构决策（ADR）、DNR 优先级编译算法与状态机说明请参阅 [DESIGN.md](./DESIGN.md)。

---

## 项目结构

```text
chrome-tab-group/
├── manifest.json                    # Chrome Extension Manifest V3 清单配置
├── popup.html / sidepanel.html      # Popup 与 Side Panel 入口页面
├── _locales/                        # Chrome 扩展国际化文案（en / zh_CN）
├── assets/                          # 扩展源 SVG 与预生成 PNG 图标
├── scripts/
│   ├── build.mjs                    # 多入口打包脚本（UI + Service Worker + Content IIFE + 图标复制）
│   └── generate-icons.mjs           # 图标生成脚本
├── src/
│   ├── shared/
│   │   ├── types.ts                 # 核心领域模型与 RPC/状态类型定义
│   │   ├── constants.ts             # 存储键、DNR 配额常量、调色板与默认设置
│   │   ├── messages.ts              # UI / Content / Background 通信协议
│   │   ├── i18n.ts                  # 运行时双语翻译引擎（zh_CN / en）
│   │   └── rfc6265.ts               # RFC 6265 Cookie 解析、前缀校验与域名/路径匹配
│   ├── background/
│   │   ├── index.ts                 # Service Worker 入口与 Chrome 事件监听注册
│   │   ├── engine.ts                # 单标签/标签组生命周期、规则同步与核心状态机
│   │   ├── cookie-jar.ts            # 隔离会话虚拟 Cookie 仓库
│   │   ├── local-storage-jar.ts     # 隔离会话虚拟 localStorage 仓库
│   │   ├── dnr-compiler.ts          # 虚拟 Jar → DNR Session Rules 编译器
│   │   ├── default-guardian.ts      # 原生默认 Cookie 影子镜像与乱序回滚保护
│   │   ├── cookie-transfer.ts       # 三端跨会话 Cookie & localStorage 覆盖引擎
│   │   ├── context-menus.ts         # 动态多级右键菜单管理
│   │   ├── storage.ts               # chrome.storage.local / session 分片持久化封装
│   │   └── mutex.ts                 # 按键串行异步互斥锁
│   ├── content/
│   │   ├── main-hook.ts             # MAIN World Cookie / Storage 代理钩子
│   │   ├── tab-visual.ts            # 单标签 Canvas Favicon 角标与 [#N] 标题前缀
│   │   └── bridge.ts                # ISOLATED World 通信桥接脚本
│   └── ui/
│       ├── styles.css               # Popup 与 Side Panel 统一样式
│       ├── popup/                   # Popup 快捷面板（React 19）
│       ├── sidepanel/               # Side Panel 管理台（React 19）
│       └── components/              # 共享组件（TransferPanel）
├── tests/
│   ├── unit/                        # Vitest 单元测试（RFC6265 / DNR / Engine / SingleTab / LocalStorage）
│   └── e2e/                         # Playwright 真实 Chromium 扩展端到端测试
├── DESIGN.md                        # 详细架构设计文档
├── README.md                        # 英文默认文档
└── README.zh-CN.md                  # 中文文档
```

---

## 开发、测试与打包

```bash
# 1. TypeScript 严格类型检查
npm run typecheck

# 2. 生产构建（输出到 dist/）
npm run build

# 3. 运行全部单元测试（Vitest）
npm test

# 4. 监听模式运行单元测试
npm run test:watch

# 5. 运行真实 Chromium 扩展端到端测试（Playwright）
npm run test:e2e
```

### 测试覆盖范围

- **单元测试（`tests/unit/`）**：
  - `rfc6265.test.ts`：RFC 6265 `Set-Cookie` 解析、域/路径匹配、`__Host-`/`__Secure-` 前缀校验；
  - `dnr-compiler.test.ts`：DNR 规则生成、优先级排序、非 ASCII Header 清洗与规则预算控制；
  - `engine.test.ts`：标签组生命周期、跨组拖拽、覆盖逻辑与归档恢复；
  - `single-tab.test.ts`：单标签隔离优先级、子标签继承、回退至标签组隔离；
  - `local-storage.test.ts`：虚拟 `localStorage` 仓库读写与多端同步。
- **端到端测试（`tests/e2e/extension.e2e.mjs`）**：启动真实 Chromium 加载 `dist/` 与本地 Mock 鉴权服务，完整验证默认零侵入、三组并发隔离、默认库零污染、三向会话覆盖、单标签角标与 SPA 标题保持、Popup 与 Side Panel 交互无报错。

### 打包提交 Chrome Web Store

```bash
npm run build
cd dist && zip -r "../tab-group-cookie-isolator.zip" .
```

---

## 权限与隐私说明

**本扩展 100% 本地运行，不包含任何远程服务器、统计埋点或第三方遥测。** 所有隔离会话的 Cookie、Web Storage 与设置均仅存储在你本机浏览器的 `chrome.storage.local` 与 `chrome.storage.session` 中。

| 权限 | 用途说明 |
| :--- | :--- |
| `tabs`, `tabGroups` | 识别标签页与标签组归属、同步组名称/颜色、处理拖拽移入移出与按需刷新 |
| `cookies` | 支持与原生默认管理器双向覆盖，以及 `DefaultJarGuardian` 回滚保护原生 Cookie |
| `declarativeNetRequest`, `declarativeNetRequestWithHostAccess` | 按 `tabIds` 精准剥离原生 `Cookie` 并注入对应隔离会话的 `Cookie` |
| `webRequest` | 非阻塞观测已隔离标签页的 `Set-Cookie` 响应头并写入本地虚拟 Cookie 仓库 |
| `webNavigation`, `scripting` | 仅在存在激活隔离会话时按需动态注册脚本，隔离 `document.cookie` / `localStorage` 并支持子标签继承 |
| `storage`, `unlimitedStorage` | 在本地分片持久化保存隔离会话的虚拟 Cookie、虚拟 `localStorage`、归档快照与用户设置 |
| `contextMenus`, `sidePanel`, `alarms` | 提供页面/链接/图标右键菜单、侧边栏管理台，以及定时清理过期 Cookie 与归档 |
| `host_permissions` (`<all_urls>`) | 用户会在任意自选网站（含内网、本地环境与跨域名 OAuth/SSO 跳转链）开启隔离，且隔离需在后台标签、重定向与子框架上持续生效，因此无法以 `activeTab` 或固定域名替代 |

---

## 已知边界与常见问题（FAQ）

### 已知平台边界
- **标签组彩色标题胶囊右键**：Chrome 原生 `chrome.contextMenus` 暂不支持直接挂载到 Tab Group 彩色标题胶囊本身；目前通过 **Popup / Side Panel 管理界面** + **页面/标签页/链接右键菜单** + **全局快捷键** 覆盖全部高频操作。
- **暂未隔离的浏览器存储**：当前已完整隔离 **HTTP Cookie**、**`document.cookie`**、**`window.cookieStore`**、**`localStorage`** 与 **`sessionStorage`**；暂未隔离 **`IndexedDB`** 与站点级 **`Service Worker` / `CacheStorage`**。
- **极速本地 302 跳转链**：MV3 下 `declarativeNetRequest.updateSessionRules` 为异步更新（毫秒级），极少数本地/内网微秒级连续 302 `Set-Cookie` 跳转链可能存在极小竞态窗口。

### 常见问题
- **Q：开启隔离后，为什么原先普通标签页的登录态不受影响？**
  A：未隔离标签页完全不在 DNR `tabIds` 范围内且不执行隔离代理，同时 `DefaultJarGuardian` 会拦截并回滚隔离标签页造成的原生库副作用。
- **Q：如何避免每次都要新建标签组才能多开账号？**
  A：直接使用 `Alt + Shift + T` 或在链接上右键选择「在独立隔离标签页中打开」，无需建组即可通过彩色角标 `#1` / `#2` 直观区分。
- **Q：关闭隔离标签页或标签组后，里面的登录态会立刻丢失吗？**
  A：默认开启「24 小时归档快照」，可在 Side Panel 的标签组/归档列表中一键恢复。

---

## Roadmap

- [x] 按标签组隔离 HTTP Cookie（含 `HttpOnly` / `Secure` / `SameSite` / `Path`）与 `document.cookie` / `window.cookieStore`
- [x] 单标签独立隔离、Canvas 合成 Favicon 彩色角标、`[#N]` 标题前缀与子标签自动继承
- [x] `window.localStorage` 与 `window.sessionStorage` 隔离及同会话多标签实时同步
- [x] 单标签 / 标签组 / 默认管理器三端跨会话覆盖（支持按域筛选与默认库写回二次确认）
- [x] Popup 快捷面板、Side Panel 五大工作区、动态右键菜单、全局快捷键与中英双语国际化
- [ ] 可选隔离会话内禁用站点 `Service Worker` 注册
- [ ] `IndexedDB` 数据库名前缀隔离
- [ ] 可选严格模式（基于 `optional_permissions: ["debugger"]` 的 CDP `Fetch` 零竞态同步拦截）

---

## License

MIT
