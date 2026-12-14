# Tab Group Cookie Isolator — 激活码（License Key）授权系统设计文档

> **版本**：v1.0  
> **适用对象**：Tab Group Cookie Isolator (Chrome Manifest V3)  
> **目标**：在不引入复杂注册/登录体系、不牺牲本地隐私承诺的前提下，为扩展提供可落地、低运维成本、具备基础防篡改与设备数管控能力的 Freemium + License Key 商业化授权体系。

---

## 1. 设计目标与核心原则

1. **零账号摩擦**：购买即得激活码（`TGCI-XXXX-XXXX-XXXX-XXXX`），插件内粘贴即可激活，无需注册密码或手机号。
2. **隐私红线（Cookie 插件的信任生命线）**：
   - 授权网络请求**仅**包含：`licenseKey`、`deviceId`（本地随机生成的 UUIDv4）、`extensionVersion`、`browserPlatform`（如 `macOS` / `Windows`）。
   - **绝不上传**任何网站 URL、Cookie、`localStorage`、标签页标题或硬件唯一指纹。
3. **离线宽容（Grace Period）**：
   - 服务端每次校验返回带 **Ed25519 数字签名** 的离线租约凭证（默认有效期 **7 天**）。
   - 断网、代理异常或服务端短时维护时，只要在 7 天租约内，用户仍可无缝使用所有 Pro 功能，不弹窗打扰。
4. **到期优雅降级（绝不破坏用户数据）**：
   - Pro 到期或降级回 Free 时，如果用户当前已有超过 Free 上限的隔离标签/标签组，**绝不强制关闭、删除或清空已有会话 Cookie**，仅禁止继续新建超出配额的隔离会话，并提示续费。
5. **低成本 & 可切换后端**：
   - 客户端抽象 `LicenseProvider` 接口，同时支持：
     - **路线 A（国内推荐）**：自建 Cloudflare Workers + D1 SQLite（免费额度即可支撑数万日活，月成本近 `$0`，无缝对接面包多 / 爱发电 / 发卡网 / 微信手动发码）。
     - **路线 B（海外推荐）**：直接对接 Lemon Squeezy / Paddle 官方 License API（全球代收税、自动发码与退款吊销，零后端运维）。
6. **务实的防破解定位**：
   - Chrome 扩展前端源码天然可被查看，客户端防护的目标是**防普通用户直接改 `chrome.storage.local` 绕过（通过 Ed25519 公钥验签）** + **服务端控制设备绑定数与恶意分享吊销**，不过度做高侵入混淆（避免触发 Chrome Web Store 审核拒审）。

---

## 2. 权益矩阵与配额门禁（Entitlements）

### 2.1 套餐与权益定义

| 权益项 (`FeatureKey`) | Free（免费版） | Pro（月付 / 年付 / 买断） | 说明 |
| :--- | :---: | :---: | :--- |
| `maxActiveProfiles`（同时活跃隔离会话数） | **2**（单标签 + 标签组合计） | **无限制**（受 Chrome DNR 规则上限约束） | 满足个人「工作号 + 个人号」双开；第 3 个号自然触发升级 |
| `singleTabVisualBadges`（Favicon 角标 + `[#N]` 前缀） | ✅ 支持 | ✅ 支持（后续可扩展自定义别名） | 免费版即可体验完整视觉区分能力 |
| `crossSessionTransfer`（跨会话覆盖） | 仅支持 **全量覆盖**（或限制每日次数） | ✅ **不限次** + 按域名/当前打开页精细覆盖 | 电商/开发者高频刚需 |
| `inspectorWriteAndTransfer`（检视器导出/导入/编辑） | 仅查看与搜索 | ✅ **Cookie JSON 导入/导出** + 单条删除/编辑 | 跨电脑迁移、与同事交接会话刚需 |
| `archiveRetention`（关闭后归档恢复） | 临时保留 24 小时（最多 2 份） | ✅ **永久工作区快照**（无数量限制） | 防止误关店铺标签组，重启一键恢复 |
| `maxDevices`（单激活码可绑定浏览器实例数） | — | **3 台设备**（可自助解绑迁移） | 覆盖公司电脑 + 家里电脑 + 备用机，防群发白嫖 |

### 2.2 与现有引擎的门禁挂载点

所有门禁校验统一收口在 Background Service Worker 层的 `LicenseManager`，**绝不介入已隔离标签页的请求拦截与 `document_start` 主链路**（保证 REQ-0 零性能开销）：

| 业务动作 | 现有方法（`src/background/engine.ts`） | 门禁规则 |
| :--- | :--- | :--- |
| 开启单标签隔离 | `enableTabIsolation` | 幂等重复开启**直接放行**；新建会话前检查 `activeCount < entitlements.maxActiveProfiles` |
| 开启标签组隔离 | `enableIsolation` | 同上（幂等放行，仅新增时校验配额） |
| 新建隔离单标签 / 标签组 | `createIsolatedTab` / `createIsolatedGroup` | 创建前预先校验配额，超限直接返回 `LICENSE_QUOTA_EXCEEDED` 错误码，不创建多余空白标签 |
| 跨会话覆盖 | `transferCookies` | 若 `scope.mode !== 'all'`，校验 `entitlements.allowScopedTransfer` |
| 导入/导出 Cookie | `importGroupCookies` / UI 导出按钮 | 校验 `entitlements.allowInspectorImportExport` |
| 关闭隔离 / 清空数据 | `disableTabIsolation` / `disableIsolation` / `clear*` | **永远放行**（任何状态都允许用户退出隔离与清理数据） |

---

## 3. 整体架构与交互流程

### 3.1 系统架构

```mermaid
flowchart LR
    subgraph Pay["发卡与收款渠道"]
        CN["面包多 / 爱发电 / 发卡网 / 微信"]
        Global["Lemon Squeezy / Stripe"]
    end

    subgraph Server["授权服务端（Cloudflare Workers + D1）"]
        Webhook["Webhook / 管理端发码"]
        API["License API\nactivate / validate / deactivate"]
        DB[("D1 SQLite\nlicenses / activations / logs")]
        Key["Ed25519 Private Key\n(Worker Secret)"]
    end

    subgraph Ext["Chrome 扩展（MV3）"]
        UI["Popup / SidePanel\n激活入口与付费墙"]
        LM["LicenseManager\nWeb Crypto Ed25519 验签 + Alarms 心跳"]
        Store[("chrome.storage.local\n签名凭证 + deviceId")]
        Engine["IsolationEngine\n门禁检查"]
    end

    CN --> Webhook
    Global --> Webhook
    Webhook --> DB
    UI <--> LM
    LM <--> API
    API <--> DB
    API --> Key
    LM <--> Store
    Engine --> LM
```

### 3.2 激活、静默续期与离线宽限流程

```mermaid
sequenceDiagram
    participant U as 用户 (Popup / SidePanel)
    participant LM as LicenseManager (SW)
    participant API as Cloudflare Worker API
    participant DB as D1 Database

    Note over U,DB: 1. 首次激活
    U->>LM: ACTIVATE_LICENSE(licenseKey)
    LM->>LM: 校验格式与校验位 (TGCI-XXXX-...)
    LM->>API: POST /v1/license/activate {key, deviceId, deviceLabel, extVersion}
    API->>DB: 检查 key 状态、到期时间、已绑设备数 <= maxDevices
    DB-->>API: 绑定成功 (幂等)
    API->>API: 使用 Ed25519 私钥签发 SignedToken (leaseExp = now + 7d)
    API-->>LM: 200 { signedToken, licenseSummary }
    LM->>LM: 内置 Ed25519 公钥验签通过
    LM-->>U: 持久化到 chrome.storage.local，广播状态更新，立即解锁 Pro

    Note over U,DB: 2. 后台定时静默续期 (chrome.alarms 每 24h 触发)
    LM->>API: POST /v1/license/validate {key, deviceId, extVersion}
    alt 正常在线且有效
        API-->>LM: 200 { signedToken (刷新 leaseExp = now + 7d) }
        LM->>LM: 验签并覆盖本地凭证
    else 服务端返回 revoked / expired / device_removed
        API-->>LM: 200 { valid: false, reason }
        LM->>LM: 降级为 Free（保留已有隔离数据不清空）
    else 网络超时 / 5xx 异常
        LM->>LM: 检查 now < localToken.leaseExp 且防时钟回拨
        Note right of LM: 7 天离线宽限期内保持 Pro 可用
    end
```

---

## 4. 激活码格式与离线验签协议

### 4.1 激活码编码规范

- **格式**：`TGCI-XXXX-XXXX-XXXX-XXXX`（共 4 组 × 4 字符 + 固定前缀 `TGCI`）。
- **字符集**：Crockford Base32（`0123456789ABCDEFGHJKMNPQRSTVWXYZ`，去掉易混淆的 `I / L / O / U`），输入时自动转大写、去除首尾空格并容错连字符。
- **结构划分**（16 个 Base32 字符 = 80 bit）：
  - 前 14 字符（70 bit）：密码学安全随机数（`crypto.getRandomValues`），抗暴力枚举（$2^{70}$ 空间）。
  - 后 2 字符（10 bit）：对前 14 字符计算的 CRC-10 / HMAC-SHA256 截断校验位。
  - **收益**：用户输错任意一位字符时，客户端在发网络请求前即可秒提示「激活码格式有误，请检查拼写」，同时可拦截垃圾扫描流量。

### 4.2 Ed25519 离线签名凭证（Signed Entitlement Token）

扩展端内置一个 **Ed25519 公钥**（32 字节 Base64，公开安全，无泄露风险），直接使用 Chrome 原生 **Web Crypto API**（`crypto.subtle.verify('Ed25519', ...)`，Chrome 113+ 原生支持，**零额外 npm 依赖**）。

凭证格式为紧凑两段式：`<base64url(payloadJson)>.<base64url(ed25519Signature)>`

**Payload 示例：**

```json
{
  "ver": 1,
  "kid": "2026-01",
  "lic": "TGCI-7K3M-9P2Q-4W8X-2N5R",
  "did": "9c3d4f6a-7b12-4a8e-91f2-1d6a7b8c9e01",
  "plan": "pro_yearly",
  "tier": "pro",
  "maxDevices": 3,
  "activeDevices": 1,
  "iat": 1765296000,
  "exp": 1796832000,
  "leaseExp": 1765900800,
  "serverTime": 1765296000,
  "features": [
    "unlimited_profiles",
    "scoped_transfer",
    "inspector_import_export",
    "permanent_archive"
  ]
}
```

**字段说明与安全校验规则：**
1. `did` 必须严格等于本地 `chrome.storage.local` 中的 `deviceId`，防止直接把 A 电脑的本地凭证原样复制到 B 电脑的存储里。
2. `exp` 为授权实际到期时间（Unix 秒）；**终身买断版（`pro_lifetime`）** 设为 `null`。
3. `leaseExp` 为本次离线租约截止时间（每次 `validate` 刷新为 `serverTime + 7 * 86400`）。
4. **防系统时钟回拨**：本地存储 `maxObservedTime`（记录历次见过的最大 `serverTime` 与本地时间戳）；如果 `Date.now()/1000 < maxObservedTime - 3600`（检测到大幅调慢系统时间超过 1 小时），强制触发一次在线 `validate`。
5. `kid` 支持密钥轮换（Key Rotation）：扩展内置公钥字典 `{ "2026-01": "..." }`，方便未来无痛更换签名密钥。

---

## 5. 后端 API 与数据库设计（路线 A：Cloudflare Workers + D1）

### 5.1 D1 数据库表结构

```sql
-- 1. 激活码主表
CREATE TABLE licenses (
  license_key     TEXT PRIMARY KEY,              -- TGCI-XXXX-XXXX-XXXX-XXXX
  plan            TEXT NOT NULL,                 -- 'pro_monthly' | 'pro_yearly' | 'pro_lifetime'
  tier            TEXT NOT NULL DEFAULT 'pro',   -- 'pro' | 'team'
  status          TEXT NOT NULL DEFAULT 'active',-- 'active' | 'revoked' | 'expired'
  max_devices     INTEGER NOT NULL DEFAULT 3,
  duration_days   INTEGER,                       -- 首次激活起算天数（如 30/365；买断为 NULL）
  activated_at    INTEGER,                       -- 首次激活时间戳（秒），未激活为 NULL
  expires_at      INTEGER,                       -- 绝对到期时间戳（秒）；买断为 NULL
  order_source    TEXT,                          -- 'mbd' | 'afdian' | 'lemonsqueezy' | 'manual'
  order_id        TEXT,                          -- 外部订单号（用于退款自动吊销 & 客服查询）
  buyer_email     TEXT,                          -- 可选，用于自助找回/解绑
  note            TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX idx_licenses_order ON licenses(order_source, order_id);

-- 2. 设备绑定表
CREATE TABLE license_activations (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  license_key     TEXT NOT NULL,
  device_id       TEXT NOT NULL,
  device_label    TEXT NOT NULL DEFAULT 'Chrome', -- 如 'Chrome on macOS'
  ext_version     TEXT NOT NULL,
  activated_at    INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL,
  deactivated_at  INTEGER,                        -- 非 NULL 表示已解绑
  FOREIGN KEY (license_key) REFERENCES licenses(license_key)
);

CREATE UNIQUE INDEX idx_activations_active
  ON license_activations(license_key, device_id)
  WHERE deactivated_at IS NULL;

-- 3. 审计日志表（排查异常分享、退款吊销）
CREATE TABLE license_audit_logs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  license_key     TEXT NOT NULL,
  device_id       TEXT,
  action          TEXT NOT NULL,                 -- 'create' | 'activate' | 'validate' | 'deactivate' | 'revoke'
  ip_hash         TEXT,                          -- SHA-256(ip + dailySalt)，不存明文 IP
  detail          TEXT,
  created_at      INTEGER NOT NULL
);
```

> **首次激活起算设计（`duration_days`）**：发卡网提前批量生成的年卡/月卡，在售出前 `activated_at` 为空；用户真正输入激活码时才写入 `activated_at = now` 并计算 `expires_at = now + duration_days * 86400`，避免库存卡提前开始计费。

### 5.2 REST API 契约

所有客户端接口统一走 HTTPS + JSON：

#### 1. 激活设备：`POST /v1/license/activate`
- **请求**：
  ```json
  {
    "licenseKey": "TGCI-7K3M-9P2Q-4W8X-2N5R",
    "deviceId": "9c3d4f6a-7b12-4a8e-91f2-1d6a7b8c9e01",
    "deviceLabel": "Chrome on macOS",
    "extVersion": "1.1.0",
    "replaceOldest": false
  }
  ```
- **行为**：
  - 校验激活码存在、未吊销、未过期。
  - 若该 `deviceId` 已在活跃绑定中，**幂等成功**并刷新 `last_seen_at` 与 `signedToken`。
  - 若活跃设备数已达 `max_devices`：
    - 当 `replaceOldest: false` 时，返回 `409 Conflict`（错误码 `DEVICE_LIMIT_REACHED`）并附带脱敏的活跃设备列表（如 `[{ deviceLabel: "Chrome on Windows", lastSeenAt: ... }]`），前端可引导用户点击「踢出最久未使用的设备并激活本机」。
    - 当 `replaceOldest: true` 时，自动解绑 `last_seen_at` 最早的那台设备并绑定当前设备（极大减少换电脑找不到旧机器的客服工单）。
- **响应（200）**：
  ```json
  {
    "ok": true,
    "signedToken": "<base64url(payload)>.<base64url(sig)>",
    "serverTime": 1765296000
  }
  ```

#### 2. 心跳续签：`POST /v1/license/validate`
- **请求**：`{ "licenseKey", "deviceId", "extVersion" }`
- **响应（200）**：
  - 有效：`{ "ok": true, "valid": true, "signedToken": "...", "serverTime": 1765382400 }`
  - 失效（被踢出 / 过期 / 退款吊销）：`{ "ok": true, "valid": false, "reason": "EXPIRED" | "REVOKED" | "DEVICE_DEACTIVATED", "serverTime": 1765382400 }`

#### 3. 主动解绑本机：`POST /v1/license/deactivate`
- **请求**：`{ "licenseKey", "deviceId" }`
- **行为**：将该 `deviceId` 标记 `deactivated_at = now`，立即释放 1 个设备名额。
- **响应（200）**：`{ "ok": true, "deactivated": true }`

#### 4. 管理与支付回调（仅服务端调用，需管理员 Token / 平台签名验签）
- `POST /v1/admin/licenses/batch`：批量生成指定套餐、数量与 `durationDays` 的激活码，导出 CSV 直接导入面包多 / 发卡网。
- `POST /v1/admin/licenses/revoke`：按激活码或 `orderId` 手动吊销。
- `POST /v1/webhook/payment`：接收支付平台成单/退款 Webhook，自动生成发码或退款自动吊销。

### 5.3 安全与防刷措施
- **IP 速率限制**（Cloudflare WAF / KV 计数）：同一 IP 每分钟最多 10 次 `activate` 请求，连续 5 次无效 key 触发 15 分钟冷却，防止暴力撞库。
- **幂等事务**：设备名额检查与插入在 D1 事务内完成，防止并发激活突破 `max_devices`。

### 5.4 路线 B（Lemon Squeezy 零后端替代）
如果面向海外 Chrome Web Store 且不想维护 Worker/D1，可直接将 `LicenseProvider` 切换到 Lemon Squeezy License API：
- `POST https://api.lemonsqueezy.com/v1/licenses/activate`
- `POST https://api.lemonsqueezy.com/v1/licenses/validate`
- `POST https://api.lemonsqueezy.com/v1/licenses/deactivate`
- 唯一区别：Lemon Squeezy 不返回自定义 Ed25519 签名，客户端可在本地做缓存校验，或仅用一层 30 行代码的 Cloudflare Worker 代理转发并顺手盖上你的 Ed25519 签名（**最佳折中：零数据库 + 依然拥有离线防篡改签发能力**）。

---

## 6. 扩展端实现方案（精准对接当前代码库）

### 6.1 新增与修改文件清单

| 文件 | 变更类型 | 职责说明 |
| :--- | :---: | :--- |
| `manifest.json` | 修改 | `permissions` 新增 `"alarms"`（用于 24h 定时静默续期，不依赖 SW 常驻）；已有 `<all_urls>`，**不会**触发 Chrome 商店额外权限警告 |
| `src/shared/license-types.ts` | 新增 | `LicenseTier`、`LicenseStatus`、`Entitlements`、`LicenseSnapshot`、`LICENSE_LIMITS` 常量及错误码枚举 |
| `src/shared/license-format.ts` | 新增 | `normalizeLicenseKey()`、`isValidLicenseKeyFormat()`、CRC 校验位验证、脱敏显示 `maskLicenseKey()` |
| `src/background/license-crypto.ts` | 新增 | Web Crypto API Ed25519 公钥验签与 Payload 解析（纯函数，易于单元测试） |
| `src/background/license-manager.ts` | 新增 | `deviceId` 管理、激活/续期/解绑、7 天离线宽限期状态机、时钟回拨检测、`getEntitlements()`、`assertCanCreateProfile()` |
| `src/background/engine.ts` | 修改 | 持有 `licenseManager`；在新增会话、精细覆盖、导入 Cookie 处接入轻量门禁；在 `getSnapshot()` 中注入 `license: LicenseSnapshot` |
| `src/shared/messages.ts` & `src/background/index.ts` | 修改 | 新增 `ACTIVATE_LICENSE`、`DEACTIVATE_LICENSE`、`REFRESH_LICENSE` RPC；注册 `chrome.alarms.onAlarm` 定时触发续期 |
| `src/ui/components/UpgradeModal.tsx` | 新增 | 触发付费墙时展示的升级弹窗（支持直接粘贴激活码 + 跳转购买页 + 显示当前配额） |
| `src/ui/popup/App.tsx` & `src/ui/sidepanel/App.tsx` | 修改 | 顶部 `FREE` / `PRO` 徽章；捕获 `LICENSE_QUOTA_EXCEEDED` / `LICENSE_FEATURE_LOCKED` 弹出 `UpgradeModal`；SidePanel「设置」页新增「授权与激活」卡片 |

### 6.2 本地存储结构（`chrome.storage.local`）

```ts
export interface PersistedLicenseRecord {
  deviceId: string;                  // 首次安装生成的 UUIDv4，永久保留
  licenseKey: string | null;         // 当前激活的激活码
  signedToken: string | null;        // 服务端签发的 Ed25519 Token
  lastValidatedAt: number | null;    // 上次成功联网校验时间（秒）
  maxObservedTime: number;           // 防时钟回拨水位线（秒）
  lastError: string | null;          // 最近一次网络异常（仅展示提示，不降级）
}
```

### 6.3 授权状态机（`LicenseStatus`）

| 状态 | 判定条件 | 生效权益 | UI 展示 |
| :--- | :--- | :---: | :--- |
| `free` | 无 `signedToken` | Free | 顶部灰底 `FREE` 标签，可随时点击升级 |
| `active` | 验签通过 && 未过 `exp` && `now <= leaseExp` && 上次联网 < 48h | **Pro** | 顶部彩底 `PRO` 标签，显示到期日 / `终身版` |
| `grace_offline` | 验签通过 && 未过 `exp` && `now <= leaseExp` && 联网失败 | **Pro** | `PRO（离线宽限中）`，静默重试，不打断使用 |
| `expired` | 验签通过但 `now > exp` 或服务端返回 `EXPIRED` | Free | 顶部提示「Pro 已到期，已有会话不受影响」，可重新激活 |
| `revoked` | 服务端返回 `REVOKED` 或 `DEVICE_DEACTIVATED` | Free | 提示激活码已失效或已从其他设备移除 |

---

## 7. UI/UX 交互细节

1. **非侵入式展示**：
   - Popup 与 SidePanel 标题栏右侧仅放一个小巧的 `FREE` / `PRO` 胶囊按钮；用户正常使用免费额度内（≤ 2 个隔离会话）**绝不弹出任何推销广告**。
2. **自然触发付费墙（Contextual Paywall）**：
   - 当用户尝试开启第 3 个隔离会话、点击「导入/导出 Cookie」或选择「按域名精细覆盖」时，弹窗明确告知原因（例如：「免费版最多同时开启 2 个独立隔离会话，升级 Pro 解锁不限数量单标签与标签组隔离」），下方直接提供：
     - **获取激活码**（跳转你的发卡/定价页）
     - **已有激活码？直接粘贴激活**（输入框 + 激活按钮，激活成功后自动继续刚才的操作）。
3. **设置页「授权与激活」管理卡片**：
   - 显示：当前套餐、脱敏激活码（`TGCI-7K3M-****-****-2N5R`）、有效期、本机设备名、已绑设备数（`1 / 3`）。
   - 操作：**立即刷新状态**（手动联网续期）、**解绑本机**（换电脑前一键释放名额，二次确认）。
   - 超设备数冲突时：弹窗展示当前绑定的设备列表与最近活跃时间，支持一键「替换最久未使用的设备」。

---

## 8. 边界场景与合规清单

1. **Chrome Web Store 审核合规**：
   - 商店隐私政策（Privacy Policy）明确写明：授权校验仅发送激活码与随机设备 ID，不采集浏览历史与 Cookie。
   - 不使用任何第三方远程动态加载 JS 代码（MV3 严格禁止远程代码执行；所有 Pro 功能代码打包在扩展内部，仅通过验签控制开关）。
   - 保持构建产物常规 Vite minify 即可，不做对抗审核的强代码混淆。
2. **重装扩展 / 清除浏览器数据**：
   - 重装后 `deviceId` 会重新生成，用户重新输入激活码时若已满 3 台设备，可通过「替换最久未使用设备」无缝自助恢复，不卡死。
3. **开发与测试模式**：
   - 构建脚本支持通过环境变量注入 `VITE_LICENSE_API_URL` 与测试公钥；单元测试使用本地临时生成的 Ed25519 密钥对验证正常签发、过期、篡改 Payload、伪造签名、时钟回拨、7 天离线宽限与设备超限全路径。

---

## 9. 分阶段落地计划

- **Phase 1 — 极速跑通闭环（约 1~2 天）**
  1. 搭建 Cloudflare Worker + D1 最小服务（`activate` / `validate` / `deactivate` + 管理端批量生码脚本）。
  2. 扩展端实现 `LicenseManager`（Web Crypto Ed25519 验签 + `chrome.alarms` 心跳）与 `IsolationEngine` 门禁。
  3. 补齐 Popup / SidePanel 激活卡片与 `UpgradeModal`，并编写完整单元测试。
  4. 批量生成 100 个激活码上架面包多 / 爱发电 / 发卡网，立即开始验证付费转化。
- **Phase 2 — 自动化与规模化（约 1 天）**
  1. 接入支付平台 Webhook（成单自动发码、退款自动 `revoke`）。
  2. 上线极简网页版「自助查询 / 解绑设备」工具页，降低售后人力成本。
  3. 如出海同步上架 Chrome Web Store，接入 Lemon Squeezy 覆盖海外信用卡与 PayPal 付款。
