# Zora Module SDK（模块开发指南）

本指南面向 Zora v4.4+ 的 **L1 / L2 模块作者**，说明独立 crate `zora-module` 的契约、安全模型、固定 broker 接口、安装/回滚、CSP UI 桥（`ZoraModuleUI`）与参考实现 `zora-module-example`。

> Scope 原则：**配置与规则继续是 JSON**；模块 SDK 只定义低权限扩展契约。宿主永远不向模块暴露代理密钥、WireGuard 私钥、root 凭据或任意 host RPC。

---

## 1. L1 vs L2 模块

| 类型 | 运行位置 | 适用场景 | 生命周期 |
|---|---|---|---|
| **L1** | 与 `zorad` 同进程（Rust `ZoraModule` trait） | 轻量计算、只读聚合、无隔离需求的可信内置扩展 | `start` → `tick` → `read` / `write` → `stop` |
| **L2** | 独立低权限进程，通过 Unix Domain Socket（UDS）通信 | 第三方模块、需要崩溃隔离/重启退避的扩展 | `hello` → `status` / `read` / `write` → `stop`；宿主 supervisor 管理重启 |

L1 实现 `zora_module::ZoraModule` trait（`id`、`manifest`、`start`、`tick`、`read`、`write`、`stop`），通过 `ModuleContext { data_dir, module_id }` 获取受限数据根目录。L2 使用相同的逻辑动作集合，但通过第 4 节的 UDS 协议传输。

---

## 2. 固定 Broker 契约（Fixed Broker — LIVE）

模块作者**不能注册新的宿主 RPC**。宿主已提供以下 **LIVE** 固定入口（统一接入 `zorad`、`zora-api` `:9530` 与 `Settings -> Modules` 前端）：

> **状态说明（LIVE）**：内置 L1 模块 `zora.autodirect`、受监管 L2 UDS broker、ubus 固定入口、`:9530` HTTP broker 与 `/api/v1/modules/{id}/ui/{path}` CSP 静态 UI 服务，以及 `Settings -> Modules` 双区模块管理器（已安装 + 手动 HTTPS 目录）与原生配置面板均已上线并在 `docs/openapi-v4.yaml` 中由 CI 持续校验。

### ubus（`zora.core` / `zora.v4`，LIVE）

- `module_list()` — 列出已注册的 L1 / L2 模块与 manifest 摘要（含 `name`、`description`、`scope`、`source`、`min_zorad_version`、`has_prev`、`state`、`verified`）
- `module_status(id)` — 查询模块状态、supervisor/熔断器状态（同含 `scope`、`source`、`has_prev`）
- `module_read(id, action, params)` — **只读**动作代理，ACL 强制只允许 `read_actions`
- `module_write(id, action, params)` — 管理员写动作代理，允许声明的 `read_actions` / `write_actions`（`BrokerAccess::ModuleWrite`）
- `module_manage(op, id, path)` — 管理员生命周期操作。ubus 保持固定 3 参数 `(op, id, path)`，结构化选项以 JSON 字符串传入 `path`：
  - `catalog`：`path = '{"refresh":true}'`（手动拉取并校验 `index.json`，5 分钟内存缓存；打开设置页时永不自动联网）
  - `set_catalog_url`：`path = '{"url":"https://..."}'`（也可传纯 URL 字符串，留空恢复官方默认源）
  - `install` / `upgrade`：`id = <mod_id>`，`path = '{"allow_unsigned":false}'`（或本地目录安装传 `path = "/dir"`）
  - `rollback`：`id = <mod_id>`（保留 `data/`，原子切回 `.prev/<id>`）
  - `uninstall`：`id = <mod_id>`，`path = '{"purge_data":false}'`（默认保留 `data/`；内置 L1 拒绝卸载）
  - `enable` / `disable` / `reload`：启停 procd 实例、清理熔断器或重载 `modules.d/*.json`

### HTTP Bridge（`zora-api` `:9530`，LIVE）

统一使用固定路径模板 `http_module_action_path(id, action)` 生成的 **`/api/v1/modules/{id}/{action}`**，并配套沙箱 UI 静态托管端点（OpenAPI 3.1.0）：

- `GET /api/v1/modules` — 对应 `module_list`
- `GET /api/v1/modules/{id}/status` — 对应 `module_status`（`POST /api/v1/modules/{id}/status` 通过 `{action}` 调度 `"status"` 动作）
- `POST /api/v1/modules/{id}/{action}` — 由固定 broker 按 Token scope 路由（`readonly` 走 `module_read`；`admin` 走 `module_write`）
- `GET /api/v1/modules/{id}/ui/{path}` — 托管已验签/启用模块的静态 UI 文件（对 `ui/` 根目录与目标路径执行 `canonicalize` 防穿越与符号链接逃逸，单文件上限 4 MiB），强制下发严格 `Content-Security-Policy`、`Allow-CSP-From: *`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`

授权契约区分：

- `authorize_read(manifest, action)` / `authorize(..., BrokerAccess::ModuleRead, action)`：仅 `read_actions`；对 `write_actions` 或未声明动作返回 **typed `EACCES`**。
- `authorize_write(manifest, action)`：严格写通道（L2 `WireRequest::Write`），**仅允许 `write_actions`**；把 declared read action 发到写通道同样返回 `EACCES`。
- `authorize_admin(manifest, action)` / `authorize(..., BrokerAccess::ModuleWrite, action)`：管理员 broker，允许声明的 `read_actions` 或 `write_actions`。
- 所有 authorize 入口先校验 `is_safe_action(action)`（非法 token 返回 `EINVAL`），再判定 ACL。

`zora_module::broker::BROKER_UBUS_METHODS` 与 `http_module_action_path(id, action)` 暴露固定常量与路径校验。

---

## 3. Manifest 与严格校验

`ModuleManifest`（`manifest.json`）：

```json
{
  "id": "zora.example.probe",
  "version": "0.1.0",
  "kind": "l2",
  "scope": "local",
  "min_zorad_version": "4.4.0",
  "display_name": "Example Probe",
  "description": "Synthetic probe module",
  "read_actions": ["status", "probe"],
  "write_actions": ["ping", "echo"],
  "allowed_paths": ["data"],
  "ui_entry": "ui/index.html",
  "sha256": "64-lowercase-hex-package-digest",
  "signature": "optional-hex-ed25519-signature",
  "limits": {
    "mem_mb": 16,
    "rpc_timeout_ms": 2000,
    "job_timeout_ms": 5000
  }
}
```

- **`scope`**：`local`（默认，仅访问本机资源）或 `remote`（跨网络访问 SSH / HTTP / 云 API，前端 Lane C 默认采用更宽松的 `30s / 8s` 轮询与超时；`local` 默认 `15s / 4s`）。
- **`min_zorad_version`**：可选最低 `zorad` semver 版本要求；目录与安装时自动校验兼容性。
- **`display_name` / `description`**：可选展示名称与简介，透出给 `module_list` / `module_status` 与设置页模块卡片。

### 远程目录 `index.json` Schema（`CATALOG_SCHEMA_VERSION = 1`）

```json
{
  "schema_version": 1,
  "generated_at": 1735516800,
  "modules": [
    {
      "id": "zora.ap.ssh",
      "name": "AP SSH",
      "description": "Read-only wireless AP telemetry collector",
      "version": "0.2.0",
      "kind": "l2",
      "scope": "remote",
      "min_zorad_version": "4.4.0",
      "homepage": "https://github.com/rheatin/zora-modules",
      "changelog": "Preserve existing SSH key when omitted",
      "artifacts": {
        "x86_64": {
          "url": "https://github.com/rheatin/zora-modules/releases/download/...",
          "archive_sha256": "64-lowercase-hex",
          "package_sha256": "64-lowercase-hex",
          "size_bytes": 524288,
          "signature": "optional-hex-ed25519-signature"
        },
        "aarch64": { "...": "..." }
      }
    }
  ],
  "signature": "optional-hex-ed25519-signature"
}
```

限制：`index.json` ≤ `1 MiB`、模块数 ≤ `256`、归档 ≤ `32 MiB`、解压总大小 ≤ `64 MiB`、仅允许 `https://` URL 与 `x86_64` / `aarch64` 架构。`CatalogIndex::signing_bytes()` 按模块 ID 排序并对所有字段做 `u64` 大端长度前缀。

### Ed25519 信任链（Fail-Closed）

`zorad` 按顺序加载以下受信任 Ed25519 公钥（任一验签通过即标记 `verified: true`）：

1. `<state_dir>/module-pubkey.hex`（管理员覆盖/单钥）
2. `<state_dir>/module-trusted-keys/*.hex`（自托管/社区附加公钥）
3. 内置官方 `rheatin/zora-modules` CI 签名公钥：`129768ad90d3dd27d9a506db8582173d838ccc80ad597949a817f017cc11698b`

默认目录地址：`https://github.com/rheatin/zora-modules/releases/latest/download/index.json`（可通过 `set_catalog_url` 覆写至 `<state_dir>/module_catalog.json`）。

`validate_manifest` 严格拒绝：

- **ID**：仅允许 `[a-z0-9][a-z0-9._-]{0,63}`，禁止大写、空白、`/`、`..`、尾部 `. - _`；用于路径/URL 前再次校验。
- **版本**：非空 `[A-Za-z0-9._+-]`，禁止 `..`/空白/路径字符。
- **动作**：`read_actions` 与 `write_actions` 各自唯一、合法 token，且两个集合**互不相交**（overlap 即 `EINVAL`）。
- **路径**：`allowed_paths`、`ui_entry` 必须是安全相对路径；拒绝绝对路径、`..`、`.` 段、空段、反斜杠、引号/控制字符。`ui_entry` 仅允许静态 UI 扩展名（`.html/.htm/.js/.mjs/.css/.png/.jpg/.jpeg/.webp`，**明确禁止 `.svg`**）。
- **严格字段**：`ModuleManifest` / `ModuleLimits` 使用 `#[serde(deny_unknown_fields)]`，未知字段直接拒绝。
- **摘要/签名**：`sha256` 必须 64 位**小写**十六进制；签名可选但必须是可验证格式，生产环境配置 `Verifier` 后才接受签名包。
- **规范签名载荷**：`ModuleManifest::signing_bytes()` 对所有字段和列表元素做 `u64` 大端长度前缀（不仅 `.join(",")`），因此 `["a,b"]` 与 `["a","b"]` 不会产生 canonical collision。
- **限额**：`limits.mem_mb` `1..=1024`，`rpc_timeout_ms` `10..=60000`，`job_timeout_ms` `10..=600000`。

`allowed_paths` 只是声明；运行时所有文件访问还必须走 `ConfinedDir`。

---

## 4. L2 UDS 线协议与 Peer 凭据

帧格式：**4 字节大端长度 + UTF-8 JSON**，最大帧 `1 MiB`（`MAX_FRAME_BYTES`），超限直接拒绝。

- 请求 (`WireRequest`)：`hello`（**必须显式带 `protocol` 字段**，无默认值）、`status`、`read { action, params }`、`write { action, params }`、`stop`；`len == 0` 帧直接拒绝，干净 EOF 由 `read_frame_opt`/`serve_connection` 正常处理。
- 响应 (`WireResponse`)：`hello`、`status`、`read { data }`、`write { data }`、`stop { ok }`、`error { code, message }`
- 协议版本：`L2_PROTOCOL_VERSION = 1`
- 同步 SDK 辅助：`write_frame` / `read_frame` / `read_frame_opt` / `exchange`（`std::os::unix::net::UnixStream`）；`set_socket_timeouts`、`configure_stream_timeouts`、`exchange_with_timeout`、`exchange_with_manifest_timeout` 强制 `limits.rpc_timeout_ms` 的读写超时。
- `path_confinement` 的 `open_read` 使用 `O_NONBLOCK` 并在 `fstat` 后拒绝目录；`validate_relative` 与 `manifest::is_safe_relative_path` 对齐；Linux `openat2` 使用 `libc::SYS_openat2` 并对 `EAGAIN` 重试。
- **SO_PEERCRED**：Linux 上 `peer_credentials` 通过 `getsockopt(SOL_SOCKET, SO_PEERCRED)` 读取真实 `uid/gid/pid`，`verify_peer_credentials` 可限制 `uid/gid`；macOS 等非 Linux 平台返回明确的 `ENOSYS` 占位错误（**绝不伪造凭据**）。

参考实现 `zora-module-example` 监听 `--socket <path>`，实现 `hello/status/read(probe,status)/write(ping,echo)`，只返回合成探针信息（`secrets_exposed: false`、`privileged: false`），不读取任何宿主密钥；`--manifest` 可打印 manifest。

---

## 5. 安全模型（Security Model）

1. **最小权限**：L2 以低权限用户运行；manifest + broker ACL 是唯一授权来源。`module_read` 永远不能调用 `write_action`（`EACCES`）。
2. **路径限制**：所有相对路径通过 `ConfinedDir`：
   - 根目录 `open(base, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)`；
   - Linux 5.6+ 使用 `openat2(RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS)`；
   - Linux 旧内核 / macOS 使用逐段 `openat` + `O_NOFOLLOW`/`O_DIRECTORY` 的 fd walk（等价 realpath + fd ancestor symlink 检查），任何 symlink 或 `..`/绝对路径都被拒绝为 `PermissionDenied`。
3. **摘要与签名（fail-closed）**：包摘要 `package_sha256` 对除根 `manifest.json` 外的 payload 按相对路径排序后计算 `len(path)||path||exec_bit||len(bytes)||bytes` 的 SHA-256（`exec_bit` 绑定 `0o111`，重复路径返回 `EINVAL`）；必须与 `manifest.sha256` 一致。`Ed25519Verifier` 使用 `ed25519-dalek` 对 `manifest.signing_bytes()` 做真实 `verify_strict`，不提供“假通过”验证器。`PackageInstaller::new()` **默认要求签名**；未配置 `Verifier` 时签名包失败（`ESIGNATURE`），未签名包在委托 verifier 前即被拒绝；仅开发/测试可显式 `.allow_unsigned(true)`。
4. **无宿主秘密**：模块只看到 `ModuleContext.data_dir` 与公开动作参数；host proxy secrets / WG keys / root-only paths 不下发。
5. **资源上限**：manifest `limits` 约束内存/RPC/job 超时；UI 只通过固定 CSP bridge 访问，不直接持有 token。

---

## 6. 原子安装与回滚

`PackageInstaller` 目录布局：

```
<root>/.staging/<id>   # 暂存目录（校验 manifest / 摘要 / 可选签名）
<root>/<id>            # 当前激活包
<root>/.prev/<id>      # 上一版本备份（用于自动回滚/手动 rollback）
```

流程：

1. 通过 `openat(O_RDONLY\|O_NOFOLLOW\|O_NONBLOCK\|O_CLOEXEC)` / `O_DIRECTORY` + `fstatat`/`fstat` 遍历源目录，拒绝符号链接、FIFO/设备等特殊文件、非 UTF-8 名称、原始名称含 `/` 或 `\`、重复路径；限制最大深度 `16`、文件数 `256`、单文件 `2 MiB`、总字节 `8 MiB`（有界 `.take(cap+1)` 读取，无 TOCTOU/无 RAM 无界）。
2. 读取并 `validate_manifest`；计算 `package_sha256`（含 exec bit）比对；`PackageInstaller::new()` fail-closed 默认要求签名——无签名在委托 verifier 前直接拒绝，有签名必须配置 `Verifier` 并通过验证；仅显式 `.allow_unsigned(true)` 允许开发期未签名包。
3. 用 `symlink_metadata` 检查并创建真实目录（显式 `0755`，拒绝 symlink/非目录）；写入 `.staging/<id>` 与规范化 `manifest.json`（文件 `0644`，可执行 `0755`），每个文件 `sync_all()`，并 fsync staging 与父目录。
4. 将现有 `<root>/<id>` 备份到 `.prev/<id>`，fsync 目录后原子 `rename(.staging/<id> -> <id>)`，再次 fsync 父目录；任何错误都清理 `.staging/<id>` 并传播 rollback/chmod/fsync 错误。
5. 对新激活目录执行 `hello_check`；失败时自动把 `.prev/<id>` 恢复回 `<id>`（首次安装失败则移除新目录），任何清理/回滚/fsync 错误都不会被吞掉。
6. 成功保留 `.prev/<id>`；`rollback(id)` 把当前包移入 `.staging/<id>.failed` 并恢复 `.prev/<id>`。

### OpenWrt 标准化 procd 服务布局

通过 `module_manage(install|upgrade|rollback|enable|disable)` 管理的 L2 模块由宿主自动生成 `/etc/init.d/zora-mod-<id-with-dashes>`（`START=96`、`USE_PROCD=1`）：

```sh
procd_set_param command "<state_dir>/modules/<id>/bin/<binary>" \
  --socket "/tmp/run/zora-modules/<id>.sock" \
  --data-dir "<state_dir>/modules/<id>/data"
procd_set_param nice 5
procd_set_param respawn 3600 5 5
procd_set_param stdout 1
procd_set_param stderr 1
```

卸载默认保留 `<state_dir>/modules/<id>/data`，仅当传入 `{"purge_data":true}` 时清除。

---

## 7. Supervisor 重启退避与熔断

`Supervisor` 是确定性状态机，宿主调度器直接驱动：

- `SupervisorPolicy` 默认：`initial_backoff_secs=1`、`max_backoff_secs=60`、`circuit_breaker_crashes=5`、`circuit_breaker_window_secs=120`。
- 时间参数 `now_secs` 必须来自**单调时钟**（使用 `zora_module::MonotonicClock::now_secs()` 或 `Instant` 派生值，禁止 wall clock/`SystemTime`）。
- 熔断一旦触发即为 sticky：`record_crash()` 顶部检查 `self.tripped` 并持续返回 `CircuitOpen`，直到管理员 `reset()`。
- `record_crash(now)` 返回：
  - `SupervisorDecision::RestartAfter { delay_secs, crashes_in_window }`，退避序列 `1s -> 2s -> 4s -> 8s -> 16s -> 32s -> 60s`（封顶 60s）；
  - 当 120 秒滑动窗口内崩溃达到 5 次：`SupervisorDecision::CircuitOpen { crashes_in_window, window_secs }` 并 `is_tripped() == true`，停止自动拉起。
- `record_healthy()` 把指数退避恢复为初始值（保留窗口内崩溃历史）；`reset()` 供管理员手动清零熔断状态。
- 窗口判定使用闭区间 `now - ts <= window_secs`，窗口外旧崩溃自动淘汰。

---

## 8. 声明式 `ui_schema` v1（面向社区开放前端的 SDUI 契约）

Zora 模块前端采用**三层开放架构（3-Tier Open Frontend）**，既保证官方 LuCI 体验零妥协，又让任何社区前端（React、Vue、SwiftUI、CLI 等）都能零硬编码消费所有 L1/L2 模块：

| 层级 | 方式 | 适用场景 | 安全与信任要求 |
|---|---|---|---|
| **Tier 1（推荐，覆盖 90% 模块）** | 可选只读动作 `"ui_schema"` 返回纯 JSON（`schema_version: 1`） | 绝大多数状态卡片、KPI/列表展示与表单配置（100% 前端无关，零 JS/HTML 打包） | **纯 JSON + 宿主文本转义**，无代码执行风险；未签名或无 `ui_module` 模块亦可安全渲染 |
| **Tier 2（复杂可视化）** | `manifest.json` 声明 `"ui_entry": "ui/index.html"`，由 `GET /api/v1/modules/{id}/ui/{path}` 托管 | 自定义画布、拓扑图、交互式图表等重前端视图 | 严格 CSP 沙箱（`Allow-CSP-From: *`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、单文件 ≤ 4 MiB、禁 `.svg`、禁外联），需已验签/启用 |
| **Tier 3（可选 LuCI 皮肤）** | `luci/*.js`（`ui_module: "zora.modules.*"`） | 官方/验签模块的 LuCI 深度集成（如 `zora.ap.ssh` 通过 `ov.setClientMeta(sourceId, map)` 向「终端」卡片注入无线标识） | 仅受信任 Ed25519 官方签名源允许下发原生 LuCI 懒加载 JS 模块 |

### 8.1 Tier 1 契约：`module_read(id, "ui_schema", "{}")`

模块在 `manifest.json` 的 `read_actions` 中声明 `"ui_schema"` 后，宿主（`zorad` / LuCI `zora.module_sdui` / 外部 `:9530` 面板通过 `POST /api/v1/modules/{id}/ui_schema`）即可自动发现该模块，零硬编码动态注册首页 Bento 卡片并在 `Settings -> Modules` 中提供「配置」抽屉。

- **双语文本 `I18nText`**：所有文案字段均支持纯字符串（`"Gaming"`）或双语对象（`{ "zh": "游戏", "en": "Gaming" }`），由客户端按当前语言选取。
- **语义色调 `Tone`**：`"ok"`（绿）、`"warn"`（黄）、`"danger"`（红）、`"accent"`（主题色）、`"muted"`（中性灰）。
- **严格防 XSS**：前端渲染器只允许将 JSON 字段作为纯文本与受控属性输出，**绝不解析或注入原始 HTML/脚本**。

#### 响应结构（`schema_version: 1`）

```json
{
  "schema_version": 1,
  "module_id": "zora.example.monitor",
  "poll_sec": 5,
  "card": {
    "widget_id": "example_monitor",
    "title": { "zh": "示例监控", "en": "Example" },
    "badge": { "zh": "L2 · SDUI", "en": "L2 · SDUI" },
    "desc": { "zh": "纯 JSON 声明式状态卡片", "en": "Pure-JSON declarative status card" },
    "default_w": 4,
    "default_h": 2,
    "status_pill": { "text": { "zh": "运行中", "en": "Active" }, "tone": "ok" },
    "blocks": [
      {
        "type": "kpi",
        "items": [
          { "value": "3", "label": { "zh": "活跃项", "en": "Active" }, "sub": "UDP", "tone": "accent" },
          { "value": "12", "label": { "zh": "已学习", "en": "Learned" } }
        ]
      },
      {
        "type": "kv",
        "rows": [
          { "key": { "zh": "引擎", "en": "Engine" }, "value": "v0.1.0", "mono": true }
        ]
      },
      {
        "type": "list",
        "title": { "zh": "最近记录", "en": "Recent Items" },
        "empty": { "zh": "暂无记录", "en": "No items yet" },
        "items": [
          {
            "title": "192.168.1.42",
            "meta": "203.0.113.10:30001 · 12 ms",
            "inspect_ip": "192.168.1.42",
            "badges": [{ "text": "EF", "tone": "ok" }]
          }
        ]
      },
      {
        "type": "badge",
        "items": [{ "text": "Zero-HTML", "tone": "muted" }]
      }
    ]
  },
  "config": {
    "write_action": "config_set",
    "submit_label": { "zh": "保存配置", "en": "Save Config" },
    "fields": [
      { "key": "enabled", "type": "bool", "label": { "zh": "启用模块", "en": "Enable" }, "value": true },
      { "key": "mode", "type": "select", "label": { "zh": "模式", "en": "Mode" }, "value": "auto", "options": [{ "value": "auto", "label": "Auto" }, { "value": "manual", "label": "Manual" }] },
      { "key": "threshold", "type": "number", "label": { "zh": "阈值", "en": "Threshold" }, "value": 15, "min": 1, "max": 100, "step": 1 },
      { "key": "label", "type": "text", "label": { "zh": "备注", "en": "Note" }, "value": "", "placeholder": "optional" },
      { "key": "allow_ips", "type": "list_ip", "label": { "zh": "白名单 IP", "en": "Allowed IPs" }, "value": ["192.168.1.10"] },
      { "key": "probe", "type": "action", "label": { "zh": "立即探测", "en": "Run Probe" }, "action": "probe_now", "params": {}, "tone": "accent" }
    ],
    "sections": [
      {
        "title": { "zh": "已学习节点", "en": "Learned Nodes" },
        "empty": { "zh": "尚未学习到节点", "en": "No learned nodes yet" },
        "header_action": { "label": { "zh": "清空", "en": "Clear" }, "action": "items_clear", "params": {}, "tone": "danger", "confirm": true },
        "items": [
          {
            "title": "203.0.113.10",
            "meta": "hits: 8",
            "badges": [{ "text": "EF", "tone": "ok" }],
            "actions": [
              { "label": { "zh": "删除", "en": "Delete" }, "action": "item_delete", "params": { "ip": "203.0.113.10" }, "tone": "danger", "confirm": true }
            ]
          }
        ]
      }
    ]
  }
}
```

#### 支持的区块与表单类型

- **`card.blocks[]`**：
  - `kpi`：2–3 列等宽数字指标条（`items[]: { value, label, sub?, tone? }`）。
  - `kv`：键值对明细行（`title?`, `rows[]: { key, value, mono?, tone? }`）。
  - `list`：带可选标题与空态文案的列表（`title?`, `empty?`, `items[]: { title, meta?, badges?, inspect_ip? }`）；带 `inspect_ip` 的条目在支持设备透视的前端可点击打开设备详情抽屉。
  - `badge`：内联标签胶囊条（`items[]: { text, tone? }`）。
  - `empty`：居中静音空态提示（`text`）。
- **`config.fields[]`**：`bool`（开关）、`text`（文本输入）、`number`（数值输入，支持 `min`/`max`/`step`）、`select`（下拉选择 `options[]`）、`list_ip`（逗号分隔 IPv4 列表，提交时序列化为 `string[]`）、`action`（直接触发写动作的按钮，支持 `confirm`）。
- **`config.sections[]`**：交互式只读/操作列表区，支持 `header_action` 与逐行 `actions[]`（触发 `module_write(id, act.action, JSON.stringify(act.params || {}))`，`confirm: true` 时先弹确认框，完成后自动刷新 `ui_schema`）。配置抽屉打开期间，实时预览区按 `Math.max(2, poll_sec || 5)` 秒自动刷新，**且仅增量更新预览与列表区，绝不覆盖用户正在编辑的表单字段**。

### 8.2 Tier 2 与 Tier 3：静态沙箱 UI 与原生 LuCI 皮肤

- `Settings -> Modules`（`zora/settings/modules.js`）采用**双区管理器**（模块商店 + 已安装模块），优先加载官方验签的 Tier 3 `ui_module` 懒加载模块（如 `zora/modules/ap_ssh.js`），若无 `ui_module` 且声明了 `"ui_schema"` 则自动使用通用 Tier 1 `zora.module_sdui` 渲染器，不内嵌 `<iframe>` 查看器。
- 外部面板或需要重度交互画布的模块仍可通过 Tier 2 端点 `GET /api/v1/modules/{id}/ui/{path}` 获取已验签/启用模块的静态文件（严格 `Content-Security-Policy`、`Allow-CSP-From: *`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`，单文件上限 4 MiB，禁止 `.svg` 入口，禁止 `connect-src` 外联）。模块 UI 永不接收 `host proxy secrets`、WireGuard 私钥或无限制的 `module_manage` 能力。

---

## 9. 构建与测试

```sh
# 在 zorad/ 11 包统一工作区内运行模块 SDK 与参考 L2 模块测试（真实 tempdir Unix socket、真实 Ed25519、真实路径限制）
cd zorad
cargo test -p zora-module -p zora-module-example
cargo clippy -p zora-module -p zora-module-example --all-targets -- -D warnings
```

`zora-module` 与 `zora-module-example` 均为 `zorad/Cargo.toml` 11 包统一纯 Rust 工作区成员，并由 `cargo test --workspace` 与 `test/check_openapi.mjs` 联合回归校验。
