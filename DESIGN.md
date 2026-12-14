# Chrome Tab Group Cookie 隔离扩展设计文档

> **文档状态**：Draft v1.0  
> **目标平台**：Google Chrome（Manifest V3，推荐 Chrome 120+；标签页右键菜单在 Chrome 150+ 自动增强）  
> **核心目标**：为 Chrome 原生标签组（Tab Group）提供按需开启的 Cookie 隔离与跨组 Cookie 覆盖能力，同时保证未配置标签组零侵入、默认透传原生 Cookie 管理器。

---

## 1. 背景与核心需求

Chrome 原生支持标签组（Tab Group）用于组织标签页，但与 Firefox 的 Multi-Account Containers 不同，Chrome 在同一个 Profile 下所有标签页与标签组共享同一个全局 Cookie Store，无法在同窗口内按标签组隔离登录态或快速复制某个账号的会话。

### 1.1 功能需求清单

| 编号 | 需求描述 | 验收标准 |
| :--- | :--- | :--- |
| **REQ-0** | **默认零侵入**：如果不进行任何操作，所有标签组（及未分组标签页）默认使用 Chrome 当前原生 Cookie 管理器。 | 未开启隔离的标签组不生成任何网络拦截规则、不注入 `document.cookie` Hook；其读写 Cookie 行为与未安装本扩展时完全一致，且不受其他已隔离标签组污染。 |
| **REQ-1** | **开启空 Cookie 隔离**：支持在 Chrome 标签组/标签页右键菜单或扩展管理界面中，为指定标签组开启「空 Cookie 隔离」。 | 开启后，该标签组内已有及新建标签页立即拥有独立且初始为空的虚拟 Cookie 空间（Virtual Cookie Jar）；访问已登录网站呈未登录状态，且在该组内的新登录态仅归属该组，不泄露给默认管理器或其他组。支持随时关闭并恢复默认管理器。 |
| **REQ-2** | **跨标签组 Cookie 覆盖**：支持将指定源标签组的 Cookie 覆盖到另一个指定目标标签组。 | 支持「隔离组 → 隔离组」、「默认管理器 → 隔离组」、「隔离组 → 默认管理器（二次确认）」三种实际覆盖路径；覆盖后目标组的 Cookie 与源组快照一致（支持全量覆盖或按域名筛选覆盖），并可选择自动刷新目标组标签页立即生效。 |

### 1.2 非功能需求

- **并发无串号**：支持多标签组同时活跃（例如分屏双开、后台标签页定时轮询/SSE），不因切换焦点标签页导致串号。
- **MV3 休眠安全**：完全适配 Manifest V3 Event-driven Service Worker 休眠/唤醒机制，休眠恢复后隔离状态不丢失。
- **隐私与本地化**：所有隔离 Cookie 仅保存在浏览器本地（`chrome.storage.local` / `chrome.storage.session`），无任何外部网络请求。
- **可观测与可调试**：管理界面清晰展示各组隔离状态、Cookie 数量、DNR 规则配额占用及异常告警。

---

## 2. Chrome Manifest V3 技术可行性与架构选型（ADR）

在 Chrome MV3 中实现标签组级 Cookie 隔离面临两个平台级约束：
1. Chrome 没有类似 Firefox `contextualIdentities` 的原生多 Cookie Store API（同一普通 Profile 只有一个原生 Cookie Store）。
2. MV3 移除了普通扩展的同步阻塞式 `chrome.webRequest`（`webRequestBlocking`），改由声明式 `chrome.declarativeNetRequest`（DNR）修改请求/响应头。

### 2.1 三种架构方案对比

| 维度 | 方案 A：虚拟 Cookie Jar + DNR Session Rules + `webRequest` 观测 + 默认库影子回滚 + JS Hook（**推荐主方案**） | 方案 B：Active-Tab 全局 Cookie 切换（切换焦点时清空并重写原生 Cookie Store） | 方案 C：`chrome.debugger`（CDP `Fetch` 同步拦截请求与响应） |
| :--- | :--- | :--- | :--- |
| **多窗口/后台标签并发** | **优秀**：DNR 按 `tabIds` 精准生效，后台轮询/分屏互不干扰 | **差**：同一时刻全局仅生效一个组的 Cookie，后台标签页 XHR 会串号 | **优秀**：按 Tab Target 独立同步拦截 |
| **未隔离组零侵入（REQ-0）** | **优秀**：未隔离 Tab 无任何规则与脚本注入 | **差**：切到隔离组时会清空原生库，影响其他普通窗口 | **优秀**：仅附加到已隔离 Tab |
| **302 重定向链与竞态** | **轻微风险**：DNR 规则异步更新（~1-5ms），极端快速连续 302 存在微小竞态 | **无竞态**：原生网络栈直接处理 | **零竞态**：同步暂停响应并剥离 `Set-Cookie` |
| **原生 Cookie 污染防护** | 通过「默认库影子镜像 + 事务回滚」防污染（存在微秒级回滚窗口） | 切换期间直接替换原生库，扩展崩溃可能导致原生库残留隔离态 | **100% 零污染**：响应在写入原生 CookieStore 前已被彻底剥离 |
| **用户体验侵入性** | **无侵入**：无任何浏览器警告横幅 | **无侵入** | **强侵入**：Chrome 顶部常驻黄色横幅“XXX 开始调试此浏览器”，且与 DevTools 冲突 |
| **权限与上架难度** | 标准扩展权限（`declarativeNetRequest` + `cookies` + `webRequest`） | 仅需 `cookies` + `tabs` | `debugger` 权限敏感，上架审核严格 |

### 2.2 最终架构决策

采用 **「方案 A 为默认核心引擎 + 方案 C 为可选严格模式（Phase 4 可选插件能力）」** 的分层架构：

1. **默认模式（Standard Isolation Engine — 方案 A）**：无调试横幅、支持并发多组隔离、对未隔离标签组零侵入，覆盖 95%+ 日常与开发测试场景。
2. **可选严格模式（Strict CDP Engine — 方案 C，默认关闭）**：通过 `optional_permissions: ["debugger"]` 提供，面向对 302 SSO 登录链零竞态、原生库 0ms 零触碰有极致要求的特定标签组，按组单独开启。

> [!IMPORTANT]
> **关键 Chromium 管线陷阱说明（为什么不能用 DNR 直接 `remove` `Set-Cookie`）**：  
> 在 Chromium 网络请求管线中，`declarativeNetRequest` 的 `modifyHeaders` 阶段**先于**非阻塞式 `chrome.webRequest.onHeadersReceived` 执行。如果用 DNR 规则直接移除响应头 `Set-Cookie`，`webRequest.onHeadersReceived` 将完全观测不到服务端下发的 Cookie，导致隔离组永远无法登录。  
> 因此，默认模式采用：**DNR 仅接管出站 `Cookie` 请求头**，入站 `Set-Cookie` 由 `webRequest.onHeadersReceived`（带 `extraHeaders`）按 `details.tabId` 精准捕获至虚拟 Jar，同时由 **DefaultJarGuardian（默认库影子守护器）** 立即将原生 Cookie Store 回滚到隔离请求前的真实状态。

---

## 3. 系统总体架构

```mermaid
flowchart TB
    subgraph UI["表现层 (UI & Entry Points)"]
        Popup["Popup 快捷面板"]
        SidePanel["Side Panel 管理台"]
        CtxMenu["动态右键菜单 (tab / page)"]
    end

    subgraph SW["Background Service Worker (核心引擎)"]
        Hydrator["StateHydrator — SW 休眠恢复与互斥锁"]
        GroupReg["GroupRegistry — TabGroup 与 Tab 生命周期追踪"]
        JarStore["VirtualCookieJarStore — 隔离组虚拟 Cookie 仓库与 RFC6265 匹配"]
        DnrCompiler["DnrRuleCompiler — 虚拟 Jar 到 DNR Session Rules 编译与配额管理"]
        NetObs["NetworkObserver — webRequest.onHeadersReceived 捕获 Set-Cookie"]
        Guardian["DefaultJarGuardian — 原生 Cookie 影子镜像与事务回滚"]
        Transfer["CookieTransferService — 跨组覆盖与克隆引擎"]
        StrictCDP["StrictCdpEngine — 可选 chrome.debugger 严格零泄漏模式"]
    end

    subgraph Content["页面注入层 (仅注入已隔离 Tab)"]
        Bridge["ISOLATED World Bridge — runtime Port 双向同步"]
        Hook["MAIN World Cookie Hook — document.cookie 与 cookieStore 代理"]
    end

    subgraph ChromeAPI["Chrome 浏览器原生层"]
        DNR["chrome.declarativeNetRequest (Session Rules, 上限 5000)"]
        NativeCookie["chrome.cookies (原生默认 Cookie Store)"]
        TabGroupsAPI["chrome.tabGroups 与 chrome.tabs"]
        Storage["chrome.storage.local 与 session"]
    end

    Popup & SidePanel & CtxMenu -->|Message RPC| GroupReg & Transfer & JarStore
    GroupReg <--> TabGroupsAPI
    GroupReg --> DnrCompiler
    JarStore --> DnrCompiler
    DnrCompiler --> DNR
    NetObs -->|解析 Set-Cookie| JarStore
    NetObs -->|触发回滚| Guardian
    Guardian <--> NativeCookie
    Transfer <--> JarStore
    Transfer <--> NativeCookie
    Transfer --> DnrCompiler
    JarStore <--> Bridge
    Bridge <--> Hook
    Hydrator <--> Storage
    GroupReg & JarStore & Guardian <--> Storage
    StrictCDP -.->|可选严格模式| JarStore
```

### 3.1 核心模块职责

| 模块 | 文件路径（规划） | 核心职责 |
| :--- | :--- | :--- |
| **StateHydrator** | `src/background/hydrator.ts` | 处理 MV3 Service Worker 冷启动/唤醒，从 `chrome.storage.session` 与 `local` 恢复内存索引；提供按组/按域名的异步串行队列防止并发写竞争。 |
| **GroupRegistry** | `src/background/group-registry.ts` | 监听 `chrome.tabGroups` 与 `chrome.tabs` 全部生命周期事件，维护 `groupId ↔ profileId` 及 `tabId → groupId` 实时映射；处理标签页拖入/拖出/跨组迁移/关闭。 |
| **VirtualCookieJarStore** | `src/background/cookie-jar.ts` | 管理每个隔离组的独立 Cookie 仓库，实现完整 RFC 6265 解析（`Set-Cookie` 解析、Domain/Path/Secure/SameSite 匹配、过期清理与容量限制）。 |
| **DnrRuleCompiler** | `src/background/dnr-compiler.ts` | 将每个隔离组的虚拟 Cookie Jar 编译为最少且精确的 DNR Session Rules；负责 Rule ID 分配、5000 条规则上限监控与 LRU 压缩。 |
| **NetworkObserver** | `src/background/network-observer.ts` | 监听 `webRequest.onBeforeRequest`（触发默认库懒快照）与 `webRequest.onHeadersReceived`（带 `extraHeaders` 捕获隔离 Tab 的 `Set-Cookie`）。 |
| **DefaultJarGuardian** | `src/background/default-guardian.ts` | 维护被隔离组触碰域名的原生 Cookie 影子镜像；在隔离 Tab 触发 `Set-Cookie` 写入原生库后立即回滚，同时跟踪非隔离 Tab 的合法变更保持镜像最新。 |
| **CookieTransferService** | `src/background/cookie-transfer.ts` | 实现 REQ-2：在「隔离组」「默认原生库」之间执行全量或按域名的 Cookie 覆盖、事务备份、规则重编译及可选页面刷新。 |
| **Content Cookie Hook** | `src/content/bridge.ts` & `src/content/main-hook.ts` | 仅对已隔离 Tab 生效：拦截 `document.cookie` 与 `window.cookieStore`，防止页面 JS 读取原生 Cookie 或写入污染原生库。 |

---

## 4. 关键核心机制详细设计

### 4.1 出站请求隔离：DNR Session Rules 编译算法

Chrome 120+ 提供最多 **5,000 条 Session Rules**（`chrome.declarativeNetRequest.MAX_NUMBER_OF_SESSION_RULES`），仅在当前浏览器会话内存有效，并原生支持 `condition.tabIds` 过滤。

#### Rule ID 区间规划
为避免规则 ID 冲突并支持按组增量更新，采用固定分段分配：

| Rule ID 区间 | 优先级 (`priority`) | 用途 | 规则数量估算 |
| :--- | :--- | :--- | :--- |
| `1 ~ 999` | `10` | **隔离组兜底剥离规则**：每个隔离组占 1 条，对其所有 `tabIds` 无条件移除 `cookie` 请求头 | 1 条 / 隔离组 |
| `1000 ~ 4999` | `20 ~ 999` | **隔离组 Cookie 注入规则**：按 `(groupId, host/domain, pathPrefix, protocol, partyType)` 聚合生成 `set cookie` 规则 | 约 1~4 条 / 活跃域名 |

#### 兜底剥离规则示例（空 Cookie 状态即刻生效）
当标签组 `G`（内含 `tabIds: [101, 102]`）开启「空 Cookie 隔离」时，立即下发：

```json
{
  "id": 12,
  "priority": 10,
  "action": {
    "type": "modifyHeaders",
    "requestHeaders": [
      { "header": "cookie", "operation": "remove" }
    ]
  },
  "condition": {
    "tabIds": [101, 102],
    "resourceTypes": [
      "main_frame", "sub_frame", "stylesheet", "script", "image", "font",
      "object", "xmlhttprequest", "ping", "media", "websocket", "webtransport", "other"
    ]
  }
}
```
- **效果**：当 `Jar[G]` 为空时，没有任何更高优先级的规则命中，该标签组内任何请求发往任何网站时，浏览器内核都会先剥离原生 `Cookie` 头，实现**真正的零 Cookie 净空启动**。

#### 精确 Cookie 组合与优先级编译（处理 Path / Subdomain / Secure / SameSite）
假设隔离组 `G` 在 `example.com` 下拥有以下 Cookie：
- `c1`: `name=sid, domain=.example.com, path=/, secure=true, sameSite=lax`
- `c2`: `name=pref, domain=app.example.com, hostOnly=true, path=/, secure=false, sameSite=none`
- `c3`: `name=admin_tok, domain=app.example.com, hostOnly=true, path=/admin, secure=true, sameSite=strict`

编译器的核心规则：
1. **路径叠加与优先级递增**：
   - 浏览器发送 Cookie 时，请求 `/admin/users` 需要同时携带 `/` 和 `/admin` 的 Cookie；而 DNR 对同一请求头的多个 `set` 规则只取**最高优先级**那一条！
   - 因此，对于同一主机下的每个不同 `path`，编译器必须**预合并所有前缀匹配的父路径 Cookie**，并按 `priority = 20 + pathDepth * 10 + (hostOnly ? 5 : 0) + (secure ? 2 : 0) + (firstParty ? 1 : 0)` 递增赋值。
   - 例如：
     - `https://app.example.com/`（firstParty）→ priority `38`，注入 `Cookie: sid=...; pref=...`
     - `https://app.example.com/admin`（firstParty）→ priority `48`，注入 `Cookie: admin_tok=...; sid=...; pref=...`
2. **协议隔离（`Secure` 属性保护）**：
   - 若某域名同时存在 `Secure` 与非 `Secure` Cookie，编译为两条规则：
     - `urlFilter: "https://app.example.com/..."`（高优先级，含 `Secure` + 非 `Secure`）
     - `urlFilter: "http://app.example.com/..."`（低优先级，仅含非 `Secure`），确保 `Secure` Cookie 绝不通过明文 HTTP 发出。
3. **跨站隔离（`SameSite` 属性保护）**：
   - `condition.domainType: "firstParty"` 规则携带 `Strict + Lax + None` Cookie（更高优先级）；
   - `condition.domainType: "thirdParty"` 规则仅携带 `SameSite=None; Secure` 的 Cookie（较低优先级），避免跨站嵌入/CSRF 场景泄露登录态。
4. **配额保护（5,000 条上限防溢出）**：
   - 仅对当前处于打开状态的隔离组编译 DNR 规则；
   - 当总规则数超过阈值（如 `4,200` 条）时，自动按 `lastAccessedTime` LRU 清理长时间未访问的冷门第三方域名规则（Cookie 数据仍保留在 `VirtualCookieJarStore`，当该域名再次在 `onBeforeRequest` 被访问时按需热编译回 DNR）。

---

### 4.2 入站响应捕获与默认库影子守护（DefaultJarGuardian）

```mermaid
sequenceDiagram
    autonumber
    participant Tab as 隔离组 Tab (T1)
    participant Net as Chrome 网络栈
    participant SW as Service Worker (Observer & Guardian)
    participant Jar as VirtualCookieJar[G]
    participant Native as 原生 Cookie Store
    participant DNR as DNR Session Rules

    Tab->>Net: 发起请求 POST https://a.com/login
    Net-->>SW: webRequest.onBeforeRequest (tabId=T1, url=a.com)
    SW->>SW: 检查 ShadowMirror 是否已有 a.com 快照
    alt 首次访问 a.com
        SW->>Native: chrome.cookies.getAll({ domain: "a.com" })
        Native-->>SW: 返回原生 Cookie 列表 (原始态)
        SW->>SW: 缓存至 DefaultShadowMirror["a.com"]
    end

    Note over Net: DNR 自动移除原生 Cookie 头并注入 Jar[G] 的 Cookie
    Net->>Net: 发送请求到服务端，收到 200 + Set-Cookie: session=G_TOKEN

    par 网络栈写入原生库 & 通知观测器
        Net->>Native: 写入 session=G_TOKEN (产生短暂污染)
        Net-->>SW: webRequest.onHeadersReceived (extraHeaders, tabId=T1)
    end

    SW->>SW: 判定 T1 属于隔离组 G
    SW->>Jar: 解析 Set-Cookie 并写入 Jar[G]
    SW->>DNR: 增量重编译组 G 在 a.com 的 Session Rules
    SW->>SW: 标记回滚事务 suppressKey = (a.com, session)
    alt DefaultShadowMirror 中原本存在 session=ORIG_TOKEN
        SW->>Native: chrome.cookies.set(ORIG_TOKEN) 恢复原值
    else DefaultShadowMirror 中原本无 session
        SW->>Native: chrome.cookies.remove(a.com, session) 清除污染项
    end
    Note over Native: 原生默认库恢复无污染状态，未隔离标签组不受影响
```

#### 影子镜像一致性维护策略
为了确保 `DefaultShadowMirror` 始终准确反映**普通（未隔离）标签页**对原生库的合法修改：
- 监听 `chrome.cookies.onChanged`：
  - 若该 Cookie 的 `(domain, path, name)` 正处于 `Guardian` 正在执行的**回滚抑制集合（`inFlightRollback`）**或刚由隔离组 `onHeadersReceived` 触发的**隔离写入窗口（`recentIsolatedWrite`, 300ms 滑动窗口内值完全匹配）**中 → 忽略，不更新影子镜像；
  - 否则判定为**普通标签页或用户在 DevTools 中的合法变更** → 同步更新 `DefaultShadowMirror` 中对应域名的条目！
- **关键边界说明**：
  - 若用户在隔离标签页与普通标签页**同一毫秒内**对完全相同的 `(domain, name)` 写入不同值，由于 MV3 非阻塞限制存在极低概率竞态。对于有极端要求的场景，用户可在管理面板为该组开启 **Strict CDP Mode**（基于 `chrome.debugger` 的 `Fetch.enable` 在响应进入 CookieStore 前直接剥离 `Set-Cookie`，彻底根除该窗口）。

---

### 4.3 页面 JS 层 Cookie 隔离（`document.cookie` & `window.cookieStore`）

许多现代 Web 应用（SPA、CSRF Double-Submit Token、前端埋点、鉴权 SDK）会直接读写 `document.cookie` 或 `window.cookieStore`。仅拦截 HTTP 头会导致：
- 页面读 `document.cookie` 时看到原生默认库的非 HttpOnly Cookie（信息泄漏 / CSRF Token 不匹配）；
- 页面写 `document.cookie = "csrf=123"` 时写入了原生默认库，既污染默认库，又不会出现在隔离组的 DNR 请求头中。

#### 双 World 协作设计
1. **按需注入原则（满足 REQ-0）**：
   - **绝不在 `manifest.json` 中全局静态声明 `content_scripts` 劫持 `document.cookie`**，确保未隔离标签页零性能开销、零兼容风险。
   - 仅当标签组开启隔离时，通过 `chrome.scripting.executeScript` / 动态 `chrome.scripting.registerContentScripts` 结合 `tabId` 白名单判定，仅对隔离标签页激活 Hook。
   - 更稳妥的 `document_start` 时机保证：由于 `registerContentScripts` 不支持按 `tabIds` 过滤，采用极轻量级 `ISOLATED` 引导脚本（`<1KB`，`run_at: "document_start"`）：
     - 首先检查快速标记：若当前无任何隔离组（可通过 `chrome.storage.session` 标志判断）直接 `return`；
     - 若当前 Tab 属于隔离组，立即向 Background 建立 `Port` 并接收该组当前 URL 对应的**非 HttpOnly Cookie 快照**，同时同步激活 `MAIN` world Hook（通过 `Object.defineProperty(Document.prototype, 'cookie', ...)` 与 Proxy 包装 `window.cookieStore`）。
2. **同步读取一致性优化**：
   - 在隔离组标签页发生导航（`chrome.webNavigation.onCommitted`）时，Background 主动调用 `chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', injectImmediately: true, func: initCookieVault, args: [initialCookies] })`，尽量早于站点业务脚本执行，提供同步内存快照给 `document.cookie` getter。
3. **双向同步**：
   - `MAIN` world 拦截 `document.cookie = str` → 解析并在本地快照即时生效（保证下一行 JS 立刻 `document.cookie` 可读）→ 通过 `window.postMessage` / 私有 `CustomEvent`（带随机 nonce 防页面伪造）发给 `ISOLATED` bridge → 发往 Background Service Worker 更新 `VirtualCookieJarStore` 并重编译 DNR 规则。
   - 当 Background 收到该组的新非 HttpOnly `Set-Cookie` 或发生 **REQ-2 跨组 Cookie 覆盖** 时，通过长连接 `Port` 主动推送最新快照给该组内所有已打开的 Tab，实时刷新 `MAIN` world 内存缓存。

---

### 4.4 跨标签组 Cookie 覆盖机制（REQ-2）

支持用户将 **源（Source）** 的 Cookie 覆盖到 **目标（Target）**。

#### 覆盖语义与 4 种源/目标组合矩阵

| 源（Source） | 目标（Target） | 处理逻辑 | 安全确认 & 交互 |
| :--- | :--- | :--- | :--- |
| **隔离组 A** | **隔离组 B** | 1. 读取 `Jar[A]` 快照（全量或所选域名）；<br>2. 若全量覆盖，清空 `Jar[B]`，否则仅清空所选域名；<br>3. 深拷贝并写入 `Jar[B]`；<br>4. 重编译 B 的 DNR Rules 并推送更新到 B 的所有 Content Scripts。 | 直接执行，可选“覆盖后刷新目标组标签页”（默认勾选）。 |
| **默认管理器（或任意未隔离组）** | **隔离组 B** | 1. 调用 `chrome.cookies.getAll({ storeId })` 读取 Chrome 原生 Cookie Store（全量或按源组已打开域名/所选域名过滤）；<br>2. 覆盖写入 `Jar[B]`；<br>3. 重编译 B 的 DNR Rules 并推送到 B 的标签页。 | **高频实用场景**（如把当前已登录的默认环境克隆到隔离组做测试/多开），建议默认提供“仅复制源组打开网站的相关域名”与“复制全部默认 Cookie”两个选项。 |
| **隔离组 A** | **默认管理器（或未隔离组）** | 1. 先暂停/抑制 `Guardian` 对目标域名的误判；<br>2. 仅删除原生库中对应范围的 Cookie（强烈建议默认「按源组已有域名覆盖」，避免清空用户浏览器所有其他网站的登录态！）；<br>3. 通过 `chrome.cookies.set()` 写入 `Jar[A]` 的 Cookie；<br>4. 同步更新 `DefaultShadowMirror`。 | **高危操作强制二次确认**：清晰提示会影响默认浏览器及所有未隔离标签组，默认限定为“仅覆盖源组包含的域名”，全量清空需额外手动勾选确认。 |
| **未隔离组 A** | **未隔离组 B** | 两者当前均直接使用 Chrome 原生默认管理器，共享同一份 Cookie，无需覆盖。 | UI 友好提示原因，并提供一键引导：“将目标组开启隔离，并将默认 Cookie 复制过去”。 |

#### 覆盖执行时序图

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as SidePanel / Popup
    participant TS as CookieTransferService
    participant Jar as VirtualCookieJarStore
    participant Native as chrome.cookies
    participant DNR as DnrRuleCompiler
    participant Tabs as 目标组 Tabs

    User->>UI: 选择 源组(A) → 目标组(B), 范围(全量/指定域名), 自动刷新=true
    UI->>TS: transferCookies({ source, target, scope, autoReload })
    TS->>TS: 获取双组串行操作锁 (Lock A & B)

    alt source 为隔离组
        TS->>Jar: exportSnapshot(source.profileId, scope)
        Jar-->>TS: cookies[]
    else source 为默认管理器
        TS->>Native: getAll({ storeId }) 并按 scope 过滤
        Native-->>TS: cookies[]
    end

    alt target 为隔离组
        TS->>Jar: replaceJar(target.profileId, cookies, scope)
        TS->>DNR: rebuildGroupRules(target.groupId)
        TS->>Tabs: 通过 Port 广播最新非 HttpOnly Cookie 快照
    else target 为默认管理器
        TS->>Native: 批量移除目标范围旧 Cookie 并写入 cookies[]
        TS->>TS: 同步刷新 DefaultShadowMirror
    end

    opt autoReload === true
        TS->>Tabs: chrome.tabs.reload(tabId)
    end

    TS-->>UI: 返回结果 { copiedCount, affectedDomains, reloadedTabs }
    UI-->>User: 显示成功 Toast 通知
```

---

## 5. 标签组生命周期与边界场景处理

Chrome 的标签与标签组动态变化非常频繁，以下所有边界场景必须有明确的行为定义：

| 场景 | 触发事件 | 系统行为 |
| :--- | :--- | :--- |
| **在隔离组内新建标签页**（点击 `+`、中键打开链接、`target="_blank"`） | `tabs.onCreated` / `tabs.onUpdated` | 检测到 `tab.groupId` 属于隔离组 → 立即将该 `tabId` 加入该组的 DNR Session Rules（优先级最高，在首次请求前尽可能完成更新）并标记为隔离 Tab。 |
| **将普通标签页拖入隔离组** | `tabs.onUpdated` (`groupId` 变化) | 将 `tabId` 加入该隔离组的 DNR Rules，推送隔离 Cookie 快照到该 Tab；若配置了「拖入自动刷新」则重载该 Tab，否则展示徽章提示“刷新页面以完全应用隔离 Cookie”。 |
| **将隔离标签页拖出到未分组或普通组** | `tabs.onUpdated` (`groupId` 变化) | 立即从原隔离组 DNR Rules 移除该 `tabId`，通知 Content Script 停用/卸载 Hook，恢复使用 Chrome 原生 Cookie 管理器。 |
| **将标签页从隔离组 A 拖入隔离组 B** | `tabs.onUpdated` (`groupId` 变化) | 原子化地从 A 的 DNR Rules 移除 `tabId`、加入 B 的 DNR Rules，并推送 `Jar[B]` 快照。 |
| **关闭隔离组内的部分标签页** | `tabs.onRemoved` | 从 DNR Rules 的 `tabIds` 中移除已关闭的 `tabId`，组内其余标签页及 `Jar[G]` 不受影响。 |
| **整个隔离标签组被解散或关闭** | `tabGroups.onRemoved` | 立即删除该组的所有 DNR Session Rules 释放配额；其 `VirtualCookieJar` 默认移入「已归档快照」（保留 24 小时或最多保留 10 个，可在设置中改为“关闭即销毁”），方便用户误关闭后一键恢复或导入新组。 |
| **隔离组重命名或修改颜色** | `tabGroups.onUpdated` | 同步更新 `IsolatedGroupConfig` 的 `titleSnapshot` 与 `colorSnapshot`，不影响底层 `profileId` 与隔离 Cookie。 |
| **用户对隔离组执行「恢复默认 Cookie」** | 用户点击关闭隔离 | 移除该组所有 DNR Session Rules，通知组内所有 Tab 停用 Hook；可选“保留虚拟 Cookie 快照以备下次启用”或“彻底清空”，并可选刷新组内标签页。 |
| **浏览器重启（`groupId` 变更）** | `runtime.onStartup` | Chrome 重启后 `tabGroup.id` 可能会重新分配。策略：<br>1. 默认会话恢复：若启用“重启后自动关联”，根据 `(title, color)` 尝试重新绑定持久化 `profileId`；<br>2. 安全兜底：未匹配到的历史孤儿规则一律清理，并在管理面板提示“检测到上次会话的隔离 Cookie 档案，是否重新绑定到当前标签组？”。 |
| **无痕模式（Incognito）** | `tab.incognito === true` | 无痕窗口本身拥有独立的原生 `storeId`（通常为 `"1"`），扩展在 `getAllCookieStores()` 中按 `tab.incognito` 区分 `storeId`，避免将无痕窗口 Cookie 与普通窗口原生库混淆。 |
| **Service Worker 30s 休眠唤醒** | 任意 Chrome Event 唤醒 SW | 所有事件入口首行 `await stateHydrator.ensureReady()`；DNR Session Rules 由浏览器内核常驻保存，即使 SW 处于休眠状态，**出站请求的 Cookie 隔离与剥离依然 100% 持续生效**！ |

---

## 6. 数据模型与持久化设计

### 6.1 核心 TypeScript 数据结构

```typescript
/** 标签组模式 */
export type GroupIsolationMode = 'default' | 'isolated';

/** 虚拟 Cookie（兼容 chrome.cookies.Cookie + RFC 6265） */
export interface VirtualCookie {
  name: string;
  value: string;
  domain: string;           // 规范化小写，hostOnly=false 时以 '.' 开头（如 ".example.com"）
  hostOnly: boolean;
  path: string;             // 规范化路径，默认 "/"
  secure: boolean;
  httpOnly: boolean;
  sameSite: 'no_restriction' | 'lax' | 'strict' | 'unspecified';
  session: boolean;         // true 表示会话级 Cookie（浏览器重启清除）
  expirationDate?: number;  // Unix 时间戳（秒）
  partitionKey?: {
    topLevelSite?: string;
  };
  creationTime: number;     // 毫秒时间戳
  lastAccessedTime: number; // 毫秒时间戳
}

/** 隔离标签组档案（持久化于 chrome.storage.local） */
export interface IsolationProfile {
  profileId: string;                 // UUID v4，内部稳定主键
  runtimeGroupId: number | null;     // 当前绑定的 Chrome tabGroup.id，归档时为 null
  windowId: number | null;
  mode: GroupIsolationMode;          // 'isolated' 表示启用隔离
  strictCdpMode: boolean;            // 是否开启可选的 chrome.debugger 严格模式
  titleSnapshot: string;             // 最近一次同步的标签组名称
  colorSnapshot: chrome.tabGroups.ColorEnum;
  status: 'active' | 'archived';
  createdAt: number;
  updatedAt: number;
  cookieCount: number;               // 冗余计数，加速 UI 列表渲染
  domainCount: number;
}

/** 单组 Cookie Jar 存储结构（独立 Key 分片存储，避免单 Key 膨胀） */
// Storage Key: `jar:${profileId}`
export interface VirtualCookieJar {
  profileId: string;
  /** Key 为规范化域名（不含前导点，如 "example.com"） */
  domains: Record<string, VirtualCookie[]>;
  updatedAt: number;
}

/** 运行时热索引（存于 chrome.storage.session，SW 休眠恢复用） */
export interface SessionRuntimeState {
  /** runtimeGroupId -> profileId（仅含当前处于 isolated 状态的组） */
  activeGroupToProfile: Record<number, string>;
  /** tabId -> runtimeGroupId（仅记录已隔离组内的 tabId，O(1) 判定） */
  isolatedTabToGroup: Record<number, number>;
  /** runtimeGroupId -> 已分配的 DNR Rule IDs */
  groupDnrRules: Record<number, {
    baseStripRuleId: number;
    injectRuleIds: number[];
  }>;
  /** 全局递增 Rule ID 分配水位 */
  nextBaseRuleId: number;    // [1..999]
  nextInjectRuleId: number;  // [1000..4999]
}

/** 跨组覆盖请求参数（REQ-2） */
export interface CookieTransferRequest {
  source:
    | { type: 'default'; storeId?: string }
    | { type: 'group'; groupId: number };
  target:
    | { type: 'default'; storeId?: string }
    | { type: 'group'; groupId: number };
  scope:
    | { mode: 'all' }
    | { mode: 'domains'; domains: string[] }
    | { mode: 'source_open_tabs' }; // 仅复制源组当前打开标签页对应的域名
  autoReloadTargetTabs: boolean;
}

/** 全局扩展设置 */
export interface ExtensionSettings {
  autoReloadOnEnableIsolation: boolean;  // 开启空 Cookie 时自动刷新该组标签页（默认 true）
  autoReloadOnTabMovedIn: boolean;       // 拖入标签页到隔离组时自动刷新（默认 false，提示用户）
  archiveOnGroupClose: boolean;          // 标签组关闭时归档 Cookie 24h（默认 true）
  clearSessionCookiesOnStartup: boolean; // 浏览器重启时清理 session Cookie（默认 true）
  defaultOverwriteScope: 'all' | 'source_open_tabs';
}
```

### 6.2 存储分片与性能策略

- **分片存储**：每个隔离组的 Cookie Jar 单独存在 `chrome.storage.local` 的 `jar:${profileId}` 键中，避免修改一个组的单个 Cookie 时反复序列化所有组的全部数据。
- **写合并防抖（Write Coalescing）**：高频 `Set-Cookie`（如单页加载触发 20+ 次响应写 Cookie）在内存 `VirtualCookieJarStore` 中立即生效并触发 30ms 防抖批量编译 DNR Rules 与持久化落盘，减少 I/O 与 `updateSessionRules` 调用频次。
- **容量监控**：`chrome.storage.local` 申请 `unlimitedStorage` 权限（或默认 10MB 限额告警），并通过 `chrome.alarms` 每 30 分钟清理过期 Cookie。

---

## 7. 交互与界面设计（UI / UX）

### 7.1 交互入口矩阵（满足 REQ-1 & REQ-2）

> [!NOTE]
> **关于 Chrome 原生「标签组标题栏右键菜单」的平台限制说明**：  
> Chrome 扩展 API (`chrome.contextMenus.ContextType`) 目前**不提供**直接挂载到「Tab Group 彩色标题胶囊（Group Header）」右键菜单的能力。  
> 为提供最贴近原生直觉的右键体验，本设计采用 **「标签页/网页动态右键菜单 + 扩展 Popup / Side Panel 管理界面」** 双通道方案：

1. **右键菜单快捷入口（`chrome.contextMenus`）**
   - **标签页右键（`contexts: ["tab"]`）**：在支持 `tab` 上下文的 Chrome 版本（Chrome 150+）中，右键点击标签组内的任意标签页，直接显示本扩展菜单。
   - **网页右键（`contexts: ["page"]`）**：兼容全部 Chrome MV3 版本，在标签组内任意网页空白处右键即可操作当前所属标签组。
   - **菜单结构（根据当前 Tab 所属标签组动态展示）**：
     ```text
     Tab Group Cookie 隔离
     ├── [当前组] 开启空 Cookie 隔离 / 关闭隔离（恢复默认）
     ├── [当前组] 清空本组 Cookie
     ├── ─────────────────────────
     ├── 将当前组 Cookie 覆盖到...  ▶  (动态列出其他所有 Tab Groups + 默认管理器)
     ├── 从其他组覆盖 Cookie 到当前组... ▶ (动态列出默认管理器 + 其他所有 Tab Groups)
     ├── ─────────────────────────
     └── 打开标签组 Cookie 管理面板 (Side Panel)
     ```
   - *注：通过监听 `tabGroups.onCreated/Updated/Removed` 与 `tabs.onActivated` 动态刷新二级菜单中的标签组列表；若右键点击的是未分组标签页，菜单项自动提示「请先将该标签页加入标签组」或提供「新建独立隔离标签组」快捷项。*

2. **Popup 快捷面板（点击浏览器工具栏图标）**
   - 适用于快速查看与单步操作（宽度 `380px`，高度自适应上限 `560px`）：
     - **顶部状态栏**：显示「已隔离组数」、「DNR 规则配额（如 `18 / 5000`）」以及「打开侧边栏管理台」按钮。
     - **当前窗口标签组列表**：每个 Tab Group 一张卡片：
       - 左侧：同步 Chrome 原生标签组颜色点 + 组标题（无标题时显示“未命名组 #ID”）+ 标签页数量。
       - 状态胶囊：`默认 Cookie`（灰色）或 `已隔离 · 空 / N 条 Cookie`（主题色，若开启严格模式附带盾牌图标）。
       - 操作区：
         - 主开关 Toggle：**「开启空 Cookie 隔离」**（开启时弹出极简确认或直接生效并按配置刷新该组 Tab）。
         - 快捷按钮：`清空`、`覆盖到...`、`查看 Cookie`。
     - **未分组标签页区（折叠提示）**：明确提示“未分组标签页默认使用 Chrome 原生 Cookie 管理器”。

3. **Side Panel 管理界面（完整管理台）**
   - 通过 `chrome.sidePanel` 提供常驻侧边栏体验，包含 4 个功能页签：
     1. **标签组总览（Groups）**：支持跨所有 Chrome 窗口查看/管理标签组、批量开启/关闭隔离、新建“开箱即用空 Cookie 标签组”、归档档案恢复。
     2. **Cookie 覆盖工具（Transfer — REQ-2 专属工作台）**：
        - 左右两栏卡片式选择器：**源（Source）** `[选择标签组 或 原生默认管理器]` → **目标（Target）** `[选择标签组 或 原生默认管理器]`。
        - 覆盖范围单选：
          - `全量覆盖`（源组全部 Cookie 替换目标组）
          - `仅覆盖源组当前打开标签页的域名`（尤其适合从默认管理器复制单个网站的登录态）
          - `自定义勾选域名`（展示源组域名列表与各域 Cookie 数量，支持搜索与多选）
        - 选项勾选：`覆盖完成后自动刷新目标组内所有标签页`。
        - 预览摘要：`即将把 14 条 Cookie（3 个域名）从「账号A」覆盖到「账号B」，「账号B」原有 6 条 Cookie 将被替换`。
     3. **Cookie 检视器（Inspector）**：选择任意隔离组，按域名树状浏览/搜索/编辑/单条删除/导出 JSON / 导入 JSON 该组的虚拟 Cookie。
     4. **高级设置（Settings）**：自动刷新策略、归档保留策略、严格 CDP 模式开关（附带调试横幅说明）、排除域名白名单、一键重置全部隔离数据。

---

## 8. 权限清单与安全设计（`manifest.json` 规划）

```json
{
  "manifest_version": 3,
  "name": "Tab Group Cookie Isolator",
  "version": "0.1.0",
  "permissions": [
    "tabs",
    "tabGroups",
    "cookies",
    "declarativeNetRequest",
    "declarativeNetRequestWithHostAccess",
    "webRequest",
    "webNavigation",
    "scripting",
    "storage",
    "unlimitedStorage",
    "contextMenus",
    "sidePanel",
    "alarms"
  ],
  "optional_permissions": [
    "debugger"
  ],
  "host_permissions": [
    "<all_urls>"
  ],
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "action": {
    "default_popup": "popup.html"
  },
  "side_panel": {
    "default_path": "sidepanel.html"
  }
}
```

### 安全与隐私保障
- **最小影响面**：未开启隔离的标签组不进入 DNR `tabIds`、不执行 JS Hook、不参与任何 Cookie 写入。
- **防页面脚本伪造**：`MAIN` world 与 `ISOLATED` world 之间的事件通信使用每次注入随机生成的 `Symbol`/随机事件通道名与 nonce，防止恶意网页伪造事件篡改其他域名或跨组 Cookie。
- **HttpOnly 严格边界**：`VirtualCookieJarStore` 下发给 Content Script 的快照**严格过滤掉 `httpOnly === true` 的 Cookie**，保持与浏览器原生安全模型一致（页面 JS 无法窃取 HttpOnly Cookie）。
- **高危操作防误触**：任何将隔离组 Cookie 反向覆盖写入「Chrome 原生默认管理器」的操作均需二次确认弹窗，且默认限制为仅覆盖源组所含域名。

---

## 9. 已知技术局限与缓解措施（诚实边界说明）

由于 Chrome 浏览器内核并未开放原生容器化 Storage Partition API，纯浏览器扩展方案存在以下已知边界，设计中需明确告知用户并提供缓解方案：

| 局限项 | 原因分析 | 缓解措施 / 后续演进 |
| :--- | :--- | :--- |
| **1. 本期范围聚焦 Cookie，不含 `localStorage` / `IndexedDB` / `ServiceWorker` 隔离** | 现代部分站点将 JWT Token 存在 `localStorage` 而非 Cookie。 | 本期专注把 Cookie 隔离与覆盖做到极致可靠；架构上 `MAIN` world Hook 已预留扩展点，v2 可按需扩展 `localStorage` / `sessionStorage` 命名空间前缀隔离。 |
| **2. 极速 302 跳转链的 `Set-Cookie` 竞态** | MV3 下 DNR `updateSessionRules` 为异步调用，极速内网/本地 302 连续跳转可能先于规则更新发出下一跳请求。 | 1. 收到 `Set-Cookie` 时优先单域增量更新 DNR（耗时控制在 ~1-3ms）；<br>2. 对存在此类问题的复杂 SSO 站点，可为该组开启 **Strict CDP Mode**（可选 `debugger` 权限）实现 100% 同步拦截。 |
| **3. WebSocket / Service Worker 子请求中的 Cookie** | 页面注册的站点级 Service Worker 不绑定单个 `tabId`（`details.tabId === -1`），无法归属到特定 Tab Group。 | 在管理界面对包含站点 Service Worker 的隔离域名给予提示；或在 Strict CDP 模式下拦截。 |
| **4. 浏览器标签组标题栏原生右键不支持** | Chrome `contextMenus` 暂无 `tab_group` 上下文类型。 | 通过「标签页右键 (`tab`) + 网页右键 (`page`) + Popup/Side Panel 管理界面」实现完整流畅的操作闭环。 |

---

## 10. 工程目录结构与技术栈选型

### 10.1 推荐技术栈
- **语言**：TypeScript（严格模式 `strict: true`）
- **构建工具**：Vite + `@crxjs/vite-plugin`（原生支持 MV3 HMR 与多入口打包）
- **UI 框架**：React 19 + Tailwind CSS（轻量组件库，支持亮/暗色主题自动跟随 Chrome）
- **测试体系**：
  - 单元测试：**Vitest**（重点覆盖 RFC 6265 解析/匹配引擎、DNR 规则编译器、覆盖逻辑、状态恢复）
  - 端到端集成测试：**Playwright**（加载真实 unpacked Chrome Extension，启动本地测试 HTTP Server 验证真实 Cookie 隔离、多组登录态并发、302 跳转、跨组覆盖与默认库零污染！）

### 10.2 规划目录结构

```text
chrome-tab-group/
├── DESIGN.md                        # 本设计文档
├── package.json
├── tsconfig.json
├── vite.config.ts
├── manifest.config.ts               # MV3 Manifest 定义
├── src/
│   ├── shared/
│   │   ├── types.ts                 # 核心数据结构定义
│   │   ├── messages.ts              # UI ↔ Background ↔ Content RPC 协议
│   │   ├── rfc6265.ts               # Set-Cookie 解析、规范化与域名/路径匹配
│   │   └── constants.ts             # DNR Rule ID 区间、默认配置常量
│   ├── background/
│   │   ├── index.ts                 # Service Worker 入口与事件注册
│   │   ├── hydrator.ts              # 休眠恢复与异步锁
│   │   ├── group-registry.ts        # TabGroup / Tab 生命周期状态机
│   │   ├── cookie-jar.ts            # VirtualCookieJarStore 实现
│   │   ├── dnr-compiler.ts          # 虚拟 Jar → DNR Session Rules 编译器
│   │   ├── network-observer.ts      # webRequest 捕获 Set-Cookie
│   │   ├── default-guardian.ts      # 原生默认库影子镜像与事务回滚
│   │   ├── cookie-transfer.ts       # REQ-2 跨组覆盖引擎
│   │   ├── context-menus.ts         # 动态右键菜单管理
│   │   └── strict-cdp.ts            # (Phase 4) 可选 chrome.debugger 引擎
│   ├── content/
│   │   ├── bridge.ts                # ISOLATED world 桥接脚本
│   │   └── main-hook.ts             # MAIN world document.cookie / cookieStore Hook
│   └── ui/
│       ├── popup/                   # Popup 快捷面板
│       └── sidepanel/               # Side Panel 管理台 (Groups / Transfer / Inspector / Settings)
└── tests/
    ├── unit/                        # rfc6265 / dnr-compiler / cookie-jar / transfer 单元测试
    └── e2e/                         # Playwright + 本地 Mock Auth Server 真实浏览器验证
```

---

## 11. 分阶段实施路线图与验收测试计划

### 11.1 实施里程碑

- **Phase 1：工程骨架与核心隔离内核（MVP）**
  - 搭建 Vite + TypeScript + MV3 工程与 Vitest 测试环境。
  - 实现 `rfc6265.ts`、`VirtualCookieJarStore`、`DnrRuleCompiler`、`GroupRegistry`、`StateHydrator`。
  - 实现 `NetworkObserver` + `DefaultJarGuardian`（原生库保护）+ `Content Cookie Hook`。
  - **里程碑验收**：未配置组零影响（REQ-0）；任意组开启空 Cookie 后完全独立登录（REQ-1）。

- **Phase 2：跨组覆盖引擎与交互界面**
  - 实现 `CookieTransferService`（全量/按域覆盖、默认库 ↔ 隔离组双向覆盖、自动刷新）。
  - 实现动态右键菜单（`tab` 能力探测 + `page` 兜底）。
  - 完成 Popup 快捷面板与 Side Panel 管理台（标签组总览 + Cookie 覆盖工作台 + Cookie 检视器）。
  - **里程碑验收**：完整通过 REQ-0、REQ-1、REQ-2 所有交互路径。

- **Phase 3：真实浏览器 E2E 自动化验证与稳定性打磨**
  - 搭建本地多域名 Mock Web Server（覆盖 `HttpOnly`、`Secure`、`SameSite`、`Path`、`document.cookie`、302 登录跳转、并发轮询）。
  - 编写 Playwright 真实 Chrome 扩展 E2E 测试套件，覆盖 Service Worker 休眠恢复、标签页拖拽跨组、关闭归档等全部边界场景。

- **Phase 4（可选增强）：严格 CDP 模式与高级能力**
  - 实现可选 `StrictCdpEngine`（`optional_permissions: ["debugger"]`）解决极端 302 竞态与 0ms 零触碰原生库。
  - 按需扩展 `localStorage` 隔离与 Cookie 导入/导出功能。

### 11.2 核心 E2E 验收用例矩阵

| 用例编号 | 测试场景 | 预期结果 |
| :--- | :--- | :--- |
| **E2E-01** | 安装扩展后不做任何配置，在普通标签页与普通标签组登录账号 A | 所有标签页共享原生登录态 A；DNR Session Rules 数量为 0。 |
| **E2E-02** | 原生已登录账号 A，新建标签组 G1 并开启「空 Cookie 隔离」，在 G1 打开同一站点 | G1 显示未登录（服务端收到空 `Cookie` 头，`document.cookie` 为空）；原生标签页仍保持账号 A 登录态。 |
| **E2E-03** | 在 G1 登录账号 B，新建标签组 G2 开启隔离并登录账号 C | 原生组=A、G1=B、G2=C 三组同时并发请求与刷新，各自身份 100% 稳定无串号。 |
| **E2E-04** | 将 G1（账号 B）的 Cookie 覆盖到 G2（账号 C）并刷新 G2 | G2 刷新后立即变为账号 B，且原有账号 C Cookie 被清除；G1 仍为账号 B，原生组仍为账号 A。 |
| **E2E-05** | 将原生默认管理器（账号 A）的 Cookie 按域名覆盖到新隔离组 G3 | G3 立即获得账号 A 的独立副本；此后在 G3 退出登录，原生组的账号 A 不受影响！ |
| **E2E-06** | 将 G1 内的标签页拖出到未分组，或关闭隔离 | 刷新后该标签页恢复看到原生账号 A，且 DNR 规则正确清理无残留。 |
| **E2E-07** | 手动终止 Background Service Worker 后继续在 G1 浏览并刷新 | 隔离态与虚拟 Cookie 完整保持，不泄露原生账号 A。 |
