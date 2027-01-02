# Zora Module SDK（模块开发指南）

本指南面向 Zora v4.4+ 的社区与官方 **L1 / L2 模块作者**，涵盖独立 crate `zora-module` 的核心契约、安全模型、固定 broker 接口、原子安装与回滚、三层 UI 渲染体系（Tier 1 `ui_schema` SDUI / Tier 2 `postMessage` `zora-module-request` ↔ `zora-module-response` 沙盒桥 / Tier 3 官方 `luci/*.js`）以及从零开发到签名发布的完整流程。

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
- `module_manage(op, id, path)` — 管理员生命周期操作。ubus 保持固定 3 参数 `(op, id, path)`，结构化选项以 JSON 字符串传入 `path`（HTTP 桥亦支持顶层 JSON 字段）：
  - `catalog`：`path = '{"refresh":true}'`（手动拉取并校验所有已启用目录源的 `index.json`，5 分钟内存缓存；打开设置页时永不自动联网；可选 `url` 临时覆盖单源）
  - `catalog_sources`：列出所有已配置目录源（持久化在 `<state_dir>/module_catalog.json`，最多 `MAX_CATALOG_SOURCES = 8` 个；官方源 `"official"` 固定置顶且不可移除）
  - `catalog_add_source`：`path = '{"url":"https://...","name":"Community","pubkey_hex":"<64-hex>"}'`（添加自定义 HTTPS 目录源，`name` 与该源专属 64 位 Ed25519 `pubkey_hex` 可选）
  - `catalog_remove_source`：`id = "<source_id>"`（移除非官方目录源，拒绝删除 `"official"`）
  - `catalog_toggle_source`：`id = "<source_id>"`，`path = '{"enabled":true}'`（启停指定目录源；省略 `enabled` 时自动取反）
  - `set_catalog_url`：`path = '{"url":"https://..."}'`（兼容旧单源覆写，也可传纯 URL 字符串，留空恢复官方默认源）
  - `install` / `upgrade`：`id = <mod_id>`，远程安装可选 `path = '{"version":"0.2.0","source_id":"official","source_url":"https://...","allow_unsigned":false}'`（指定历史版本、目录源 ID 或源 URL）；本地目录安装传 `path = "/tmp/staged-dir"`。**未签名安装安全门禁**：仅当磁盘上存在标记文件 `/etc/zora/modules.d/.allow_unsigned` 时才允许未签名包，仅通过 RPC 传 `{"allow_unsigned":true}` 而无磁盘标记会被直接拒绝（`403`）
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
- **严禁在 `manifest.json` 中声明 `"ui_module"`**：`ModuleManifest` 与 `ModuleLimits` 均启用 `#[serde(deny_unknown_fields)]`，写入未知字段（包括 `"ui_module"`）会在解析阶段直接报错。`ui_module`（如 `"zora.modules.ap_ssh"`）完全由宿主在运行时按 `is_official_verified_module_dir()` 检测已安装目录内的合法 `luci/<stem>.js` 后自动合成，仅对官方公钥验签模块生效。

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
      },
      "versions": [
        {
          "version": "0.1.0",
          "min_zorad_version": "4.4.0",
          "changelog": "Initial release",
          "artifacts": {
            "x86_64": { "...": "..." },
            "aarch64": { "...": "..." }
          }
        }
      ]
    }
  ],
  "signature": "optional-hex-ed25519-signature"
}
```

- **历史版本列表 `CatalogModule.versions[]`**：可选 `CatalogVersion` 数组（每模块上限 `MAX_MODULE_VERSIONS = 20`），每项含 `version`、`min_zorad_version?`、`changelog?`、`artifacts`。管理员可通过 `module_manage(install|upgrade)` 传入 `version` 安装指定版本或回退到历史版本。当 `versions` 为空时，`CatalogIndex::signing_bytes()` 不追加版本段，与未含 `versions` 的 v1 目录签名保持 100% 字节一致。
- **结构与体量限制**：`index.json` ≤ `1 MiB`、模块数 ≤ `256`、每模块历史版本数 ≤ `20`、归档 ≤ `32 MiB`、解压总大小 ≤ `64 MiB`、仅允许 `https://` URL 与 `x86_64` / `aarch64` 架构。`CatalogIndex` / `CatalogModule` / `CatalogVersion` / `CatalogArchArtifact` 均启用 `#[serde(deny_unknown_fields)]`；`CatalogIndex::signing_bytes()` 按模块 ID 排序并对所有字段做 `u64` 大端长度前缀。

### Ed25519 信任链（Fail-Closed）

`zorad` 按以下分层加载受信任 Ed25519 公钥（任一验签通过即标记 `verified: true`）：

1. `<state_dir>/module-pubkey.hex`（管理员覆盖/单钥）
2. `<state_dir>/module-trusted-keys/*.hex`（自托管/社区附加公钥）
3. 内置官方 `rheatin/zora-modules` CI 签名公钥：`129768ad90d3dd27d9a506db8582173d838ccc80ad597949a817f017cc11698b`
4. **多目录源按源绑定 `pubkey_hex`**：通过 `catalog_add_source` 写入 `<state_dir>/module_catalog.json` 的自定义源可附带专属 64 位小写 hex `pubkey_hex`；校验该源的 `index.json` 与安装包时，宿主使用 `verifiers_for_source()`（全局 keyring + 该源 `pubkey_hex`），而内置 `"official"` 源**严格只信任内置官方公钥**。

默认目录地址：`https://github.com/rheatin/zora-modules/releases/latest/download/index.json`（多源配置持久化在 `<state_dir>/module_catalog.json`，可通过 `catalog_add_source` / `catalog_toggle_source` / `catalog_remove_source` 或 `set_catalog_url` 管理）。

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

- **L2 进程命令行参数约定（必须实现）**：宿主生成的 procd 服务固定以 `--socket "<sock>" --data-dir "<data>"` 启动 L2 二进制（详见第 6 节），因此所有生产级 L2 模块**必须**接受以下三个参数：
  - `--socket <path>`：监听的 Unix Domain Socket 路径（例如 `/tmp/run/zora-modules/<id>.sock`）
  - `--data-dir <path>`：模块受限持久化数据目录（例如 `/etc/zora/modules/<id>/data`，所有读写须经 `ConfinedDir` 约束）
  - `--manifest`：向 stdout 打印规范化 `manifest.json` 后以退出码 `0` 退出（便于打包脚本与 CI 校验）
- 参考实现 `zora-module-example` 是一个最小化的 UDS 探针骨架（仅解析 `--socket <path>` 与 `--manifest`），实现 `hello/status/read(probe,status)/write(ping,echo)`，只返回合成探针信息（`secrets_exposed: false`、`privileged: false`），不读取任何宿主密钥；构建正式持久化 L2 模块时请务必补充 `--data-dir <path>` 支持。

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
7. **官方签名模块 LuCI 资源同步（`sync_luci_assets` / `remove_luci_assets`）**：
   - 安装、升级、回滚前，宿主先调用 `remove_luci_assets(&existing_dir)` 仅移除该模块自有旧资产；
   - 激活新包后（及回滚恢复后），若目标目录通过 `is_official_verified_module_dir()`（仅内置官方公钥），宿主调用 `sync_luci_assets(&installed_dir)` 将包内合法 `luci/<stem>.js` 原子写入 `/www/luci-static/resources/zora/modules/<stem>.js`（权限 `0644`）；非官方签名或未签名模块直接跳过且不触碰 `/www/luci-static/resources/zora/modules/`；
   - 卸载时 `uninstall_module_files` 同样调用 `remove_luci_assets` 精确清理该模块对应的 `.js` 文件。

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

## 8. 3-Tier UI 渲染体系（社区开发者重点）

Zora 模块前端采用**三层开放渲染体系（3-Tier UI Architecture）**，社区作者无需修改 LuCI 或接触宿主特权上下文，即可获得与原生控制台一致的视觉、深浅色主题、双语与设备交互体验：

| 层级 | 技术方案 | 适用场景 | 谁可用 | 安全与信任门禁 |
|---|---|---|---|---|
| **Tier 1（推荐，覆盖 90% 模块）** | 只读动作 `"ui_schema"` 返回纯 JSON（`schema_version: 1`） | 首页 Bento 状态卡片、KPI / KV / 列表展示、设备选择器与配置表单（零前端代码、前端无关） | **所有社区与官方模块** | 纯 JSON + 宿主文本转义，零代码执行面；无需签名即可在开发期预览 |
| **Tier 2（沙盒 SPA）** | `manifest.json` 声明 `"ui_entry": "ui/index.html"`，由 `:9530` 静态托管 + `postMessage` 桥接 | 自定义画布、网络拓扑图、交互式高频图表等重度前端视图 | **所有社区与官方模块** | 严格 CSP（`connect-src 'none'`、`sandbox allow-scripts`、单文件 ≤ 4 MiB、禁 `.svg`、禁路径穿越），仅通过 `postMessage` 调固定 broker |
| **Tier 3（原生 LuCI 皮肤）** | 包内提供 `luci/<stem>.js`，宿主运行时合成 `ui_module: "zora.modules.<stem>"` | 深度侵入 LuCI 宿主页面（如向「终端」卡片注入无线 AP 客户端元数据 `ov.setClientMeta`） | **仅官方 Ed25519 签名模块** | 强门禁 `is_official_verified_module_dir()`（**仅内置官方公钥**；自定义公钥与 `.allow_unsigned` 永不放行） |

> **选型建议**：优先实现 **Tier 1 `ui_schema` v1**——零前端构建链、自动适配 LuCI / 外部 `:9530` 面板 / 第三方客户端、天然防 XSS；仅当确需自定义 `<canvas>` / 图表交互时补充 **Tier 2 `ui/index.html`**；**Tier 3 `luci/*.js`** 仅限官方仓库模块。

---

### 8.1 Tier 1：`ui_schema` v1 完整规范（SDUI）

模块在 `manifest.json` 的 `read_actions` 中声明 `"ui_schema"` 后，宿主（`zorad` / LuCI `zora.module_sdui` / 外部 `:9530` 面板通过 `POST /api/v1/modules/{id}/ui_schema`）即可自动发现该模块，零硬编码动态注册首页 Bento 卡片并在 `Settings -> Modules` 中渲染「配置」抽屉。

- **双语文本 `I18nText`**：所有文案字段均支持纯字符串（`"Gaming"`）或双语对象（`{ "zh": "游戏", "en": "Gaming" }`），由客户端按当前语言选取。
- **语义色调 `Tone`**：`"ok"`（绿）、`"warn"`（黄）、`"danger"`（红）、`"accent"`（主题色）、`"muted"`（中性灰）。
- **严格防 XSS**：前端渲染器只允许将 JSON 字段作为纯文本与受控属性输出，**绝不解析或注入原始 HTML/脚本**。

#### 完整 JSON 示例（`schema_version: 1`）

```json
{
  "schema_version": 1,
  "module_id": "zora.example.monitor",
  "poll_sec": 5,
  "card": {
    "widget_id": "example_monitor",
    "title": { "zh": "示例监控", "en": "Example Monitor" },
    "badge": { "zh": "L2 · SDUI", "en": "L2 · SDUI" },
    "desc": { "zh": "纯 JSON 声明式状态卡片", "en": "Pure-JSON declarative status card" },
    "default_w": 4,
    "default_h": 2,
    "status_pill": { "text": { "zh": "运行中", "en": "Active" }, "tone": "ok" },
    "blocks": [
      {
        "type": "kpi",
        "items": [
          { "value": "3", "label": { "zh": "活跃流", "en": "Active" }, "sub": "UDP", "tone": "accent" },
          { "value": "12", "label": { "zh": "已学习", "en": "Learned" } }
        ]
      },
      {
        "type": "kv",
        "title": { "zh": "运行参数", "en": "Runtime" },
        "rows": [
          { "key": { "zh": "引擎", "en": "Engine" }, "value": "v0.1.0", "mono": true },
          { "key": { "zh": "模式", "en": "Mode" }, "value": "auto", "mono": false, "tone": "ok" }
        ]
      },
      {
        "type": "list",
        "title": { "zh": "最近会话", "en": "Recent Sessions" },
        "collapsible": true,
        "default_open": false,
        "empty": { "zh": "暂无记录", "en": "No items yet" },
        "items": [
          {
            "title": "192.168.1.42",
            "meta": "203.0.113.10:30001 · 12 ms",
            "inspect_ip": "192.168.1.42",
            "geo_cc": "JP",
            "geo_label": "Tokyo",
            "badges": [
              { "text": "Valorant", "kind": "app", "app_class": "gaming" },
              { "text": "EF" }
            ]
          }
        ]
      },
      {
        "type": "badge",
        "items": [
          { "text": "SG", "geo_cc": "SG" },
          { "text": "Zero-HTML", "tone": "muted" }
        ]
      }
    ]
  },
  "config": {
    "write_action": "config_set",
    "submit_label": { "zh": "保存配置", "en": "Save Config" },
    "fields": [
      {
        "key": "enabled",
        "type": "bool",
        "label": { "zh": "启用模块", "en": "Enable Module" },
        "desc": { "zh": "关闭后保留配置但暂停调度", "en": "Pause scheduling while keeping config" },
        "value": true
      },
      {
        "key": "mode",
        "type": "select",
        "label": { "zh": "工作模式", "en": "Mode" },
        "value": "auto",
        "options": [
          { "value": "auto", "label": { "zh": "自动", "en": "Auto" } },
          { "value": "manual", "label": { "zh": "手动", "en": "Manual" } }
        ]
      },
      {
        "key": "threshold",
        "type": "number",
        "label": { "zh": "触发阈值", "en": "Threshold" },
        "value": 15,
        "min": 1,
        "max": 100,
        "step": 1,
        "hint": { "zh": "单位：pps", "en": "Unit: pps" }
      },
      {
        "key": "label",
        "type": "text",
        "label": { "zh": "备注", "en": "Note" },
        "value": "",
        "placeholder": { "zh": "可选说明", "en": "optional note" }
      },
      {
        "key": "allow_ips",
        "type": "list_ip",
        "label": { "zh": "优先设备（IP）", "en": "Priority Devices (IP)" },
        "desc": { "zh": "支持直接勾选局域网在线设备或手动输入 IPv4", "en": "Pick LAN devices or enter IPv4 manually" },
        "max_items": 32,
        "value": ["192.168.1.10"]
      },
      {
        "key": "allow_macs",
        "type": "list_mac",
        "label": { "zh": "绑定设备（MAC）", "en": "Pinned Devices (MAC)" },
        "desc": { "zh": "自动规范化为小写 aa:bb:cc:dd:ee:ff", "en": "Normalized to lowercase aa:bb:cc:dd:ee:ff" },
        "max_items": 32,
        "value": ["aa:bb:cc:dd:ee:ff"]
      },
      {
        "key": "probe",
        "type": "action",
        "label": { "zh": "主动探测", "en": "Active Probe" },
        "button_label": { "zh": "立即探测", "en": "Run Probe" },
        "desc": { "zh": "触发一次即时健康检查", "en": "Run an immediate health probe" },
        "action": "probe_now",
        "params": {},
        "tone": "accent",
        "confirm": { "zh": "确认立即执行一次探测？", "en": "Run probe now?" }
      }
    ],
    "sections": [
      {
        "title": { "zh": "已学习节点", "en": "Learned Nodes" },
        "empty": { "zh": "尚未学习到节点", "en": "No learned nodes yet" },
        "header_action": {
          "label": { "zh": "清空", "en": "Clear" },
          "action": "items_clear",
          "params": {},
          "tone": "danger",
          "confirm": { "zh": "确认清空所有已学习节点？", "en": "Clear all learned nodes?" }
        },
        "items": [
          {
            "title": "203.0.113.10",
            "meta": "hits: 8",
            "badges": [{ "text": "EF" }],
            "actions": [
              {
                "label": { "zh": "删除", "en": "Delete" },
                "action": "item_delete",
                "params": { "ip": "203.0.113.10" },
                "tone": "danger",
                "confirm": true
              }
            ]
          }
        ]
      }
    ]
  }
}
```

#### 字段级完整参考

1. **`card.blocks[]` 区块类型**：
   - **`kpi`**：自适应等宽数字指标网格。`items[]` 每项支持 `{ value, label, sub?, tone? }`。
   - **`kv`**：键值对明细卡片。支持可选 `title`，`rows[]` 每项 `{ key, value, mono?, tone? }`（`mono` 默认为 `true`，设为 `false` 时用常规字体）。
   - **`list`**：带标题与空态文案的条目列表。支持 `title?`、`collapsible?`、`default_open?`、`meta?`、`empty?`、`items[]`：
     - `collapsible?`（`boolean`）：控制两级 Bento 列表头形态。实时/主列表（如 `活跃对局流`）应设为 `false`，渲染为无箭头常驻展开的 `.zora-sec-head`；历史/次级/参考列表（如 `最近对局`、`直连规则`）应设为 `true`，渲染为 `.zora-fold` 折叠块（默认收起）。省略时宿主按向后兼容规则根据标题关键词（`/最近|历史|规则|明细|Recent|History|Rules|Archive/i`）自动判定：历史/次级列表折叠，其余实时/主列表常驻展开。
     - `default_open?`（`boolean`）：仅当 `collapsible` 生效为 `true` 时可用；设为 `true` 时初始默认展开（默认 `false` 收起），用户展开/收起状态在实时轮询重绘期间自动保留。
     - `meta?`（`string | I18nText`）：标题栏右侧等宽计数/比例文案（如 `"3/8"` 或 `{ zh: "3 条", en: "3 flows" }`）；省略时默认显示 `items.length`。
     - `title`、`meta?`（行项字段）：主标题与等宽副文本。
     - `inspect_ip?`：合法 IPv4 / IPv6 地址；宿主自动将其渲染为可点击/可键盘触发的行，点击打开 Zora 设备详情透视抽屉。
     - `geo_cc?` + `geo_label?` / `geo_text?`：2 位 ISO 3166-1 国家码（如 `"JP"`、`"US"`）；若 `badges[]` 中未显式包含 `geo_cc` 徽章，宿主会自动前置一枚离线 SVG 国旗徽章（附带 `geo_label` 或 `geo_text` 文案）。
     - `badges[]` 徽章智能渲染规则（同样适用于 `badge` 区块与 `config.sections[].items[].badges`）：
       - **应用微徽章**：`{ text, kind: "app", app_class? }`（或 `app: true`），宿主自动匹配内置图标库（`zicons.appBadgeHTML`）渲染为应用胶囊。
       - **国旗徽章**：`{ geo_cc: "SG", text?, tone? }`，渲染离线 SVG 国旗（不请求任何外部 CDN）。
       - **自动 DSCP 胶囊**：当徽章不含 `geo_cc` 且 `text` 匹配标准 DSCP 标识（如 `EF`、`CS4`、`CS5`、`AF41`、`LE`、`CS0`）时，宿主自动套用 Zora DSCP 语义胶囊样式（无需手动指定 `tone`）。
       - **状态/常规徽章**：带 `tone` 渲染为带色点状态胶囊，无 `tone` 渲染为中性标签。
   - **`badge`**：内联标签胶囊条（`items[]` 遵循上述徽章规则）。
   - **`empty`**：居中静音空态提示（`{ type: "empty", text }`）。

2. **`config.fields[]` 表单字段类型**：
   所有字段均支持可选 `desc` / `hint`（显示在控件下方的说明文案，二者等价）与 `placeholder`（`I18nText`）。提交时按 `config.write_action` 通过 `module_write(id, write_action, JSON.stringify(payload))` 发送表单键值映射：
   - **`bool`**：开关控件，提交 `boolean`。
   - **`text`**：单行文本输入，提交 `string`。
   - **`number`**：数值输入，支持 `min` / `max` / `step` 约束与提交前校验，提交 `number`。
   - **`select`**：下拉选择，`options[]` 支持 `{ value, label }` 对象或纯字符串数组，提交选中的 `string`。
   - **`list_ip`**：由宿主自动渲染为 **LAN 设备多选选择器（LAN Device Multi-Select Picker）+ 手动 IPv4 输入框**，支持 `max_items`（别名 `max`）条目上限与合法 IPv4 校验，提交时自动去重并序列化为 `string[]`（例如 `["192.168.1.10", "192.168.1.20"]`）。
   - **`list_mac`**：由宿主自动渲染为 **LAN 设备多选选择器（LAN Device Multi-Select Picker）+ 手动 MAC 输入框**，支持 `max_items`（别名 `max`）条目上限，自动校验并规范化为小写冒号格式 `aa:bb:cc:dd:ee:ff`，提交时自动去重并序列化为 `string[]`。
   - **`action`**：独立即时动作按钮（不随主表单提交），需提供合法 `action`（匹配 `^[a-z0-9][a-z0-9._:-]{0,63}$`），支持 `params`、`tone`、`button_label`（按钮文案，省略时回退到 `label`）及 `confirm`（`boolean` 或自定义提示语 `I18nText`）。

3. **`config.sections[]` 交互式列表区**：
   - 每个 section 表示一个只读/可操作列表（`title`、`empty?`、`header_action?`、`items[]`）。
   - `header_action` 与每行 `items[].actions[]` 均为 `ModuleUiAction`（`{ label, action, params?, tone?, confirm? }`），点击后先按 `confirm`（`true` 使用默认确认文案，或传 `{ zh, en }` 自定义文案）二次确认，再调用 `module_write(id, act.action, JSON.stringify(act.params || {}))`，完成后自动刷新 `ui_schema` 与首页卡片。

4. **实时轮询安全保证（Live Poll Safety Guarantee）**：
   - 配置抽屉打开期间，宿主按 `Math.max(2, poll_sec || 5)` 秒周期性轮询 `ui_schema`；
   - 后台轮询**仅局部更新实时预览区（`card.blocks`）与标题栏 `status_pill`，绝不重绘或覆盖用户正在编辑的表单字段（`config.fields`）**；仅在用户主动点击「保存配置」或触发动作按钮成功后，才全量重绘最新配置与列表。

---

### 8.2 Tier 2：沙盒 SPA（`ui/index.html`）完整桥接协议

当模块需要自定义 `<canvas>`、拓扑图或复杂交互图表时，可在包内提供 `ui/` 目录并在 `manifest.json` 声明 `"ui_entry": "ui/index.html"`。

- **访问入口**：`GET http://<router>:9530/api/v1/modules/<id>/ui/index.html`（同目录下的相对静态资源通过 `/api/v1/modules/<id>/ui/<path>` 访问；宿主对 `ui/` 根目录与目标文件执行 `canonicalize` 防穿越，单文件上限 `4 MiB`，明确禁止 `.svg`）。
- **宿主强制下发的安全响应头**：
  ```http
  Content-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; form-action 'none'; sandbox allow-scripts
  Allow-CSP-From: *
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  ```
  > 注意：`connect-src 'none'` 与 `sandbox allow-scripts`（不含 `allow-same-origin`）意味着沙盒页面拥有 opaque origin，**无法直接发起 `fetch` / `XMLHttpRequest` / `WebSocket`，也无法访问宿主 `localStorage` 或 cookie**。为保证最强安全性与向前兼容，请始终使用外部脚本（`<script src="./index.js" defer></script>`），**不要写内联 `<script>` 或 `onclick=` 等内联事件处理器**。

#### `postMessage` 通信线协议与深浅色主题同步

沙盒页面与宿主容器之间采用精确的 `zora-module-request` → `zora-module-response` 协议（必须校验 `ev.source === window.parent`）：

```js
// ui/index.js（仅通过外链 <script src="./index.js" defer></script> 引入）
(function () {
  'use strict';
  var MODULE_ID = 'zora.example.probe';
  var pending = Object.create(null);
  var seq = 0;

  window.addEventListener('message', function (ev) {
    // 严格校验来源必须为父窗口，忽略其他窗口消息
    if (window.parent && window.parent !== window && ev.source !== window.parent) {
      return;
    }
    var msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    // 1. 宿主深浅色主题同步（light / dark）
    if (msg.type === 'zora-theme' && (msg.theme === 'light' || msg.theme === 'dark')) {
      document.documentElement.dataset.theme = msg.theme;
      document.documentElement.style.colorScheme = msg.theme;
      return;
    }

    // 2. 固定 broker RPC 响应
    if (msg.type !== 'zora-module-response') return;
    var slot = pending[msg.requestId];
    if (!slot) return;
    delete pending[msg.requestId];
    if (msg.ok) {
      slot.resolve(msg.data);
    } else {
      slot.reject(new Error(msg.error || 'module request failed'));
    }
  });

  function callModule(action, params) {
    return new Promise(function (resolve, reject) {
      var requestId = ++seq;
      pending[requestId] = { resolve: resolve, reject: reject };
      var target = (window.parent && window.parent !== window) ? window.parent : window;
      target.postMessage({
        type: 'zora-module-request',
        requestId: requestId,
        moduleId: MODULE_ID,
        action: action,
        params: params || {}
      }, '*');
    });
  }

  // 示例：按钮事件用 addEventListener 绑定，不使用 inline on*=
  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.getElementById('probe');
    if (btn) {
      btn.addEventListener('click', function () {
        callModule('probe', {}).then(console.log, console.error);
      });
    }
  });
})();
```

---

### 8.3 Tier 3：`luci/*.js` 安全门禁与官方联调口径

由于 LuCI 静态脚本与路由器管理会话同源运行，宿主对 Tier 3 施加**硬编码官方信任门禁**以彻底杜绝特权源 XSS：

1. **强验签门禁 `is_official_verified_module_dir()`**：
   - `detect_luci_module_name()` 与 `sync_luci_assets()` 均先校验 `<mod_dir>/manifest.json` 合法且**严格通过内置 `OFFICIAL_MODULES_PUBKEY_HEX` 验签**；
   - `<state_dir>/module-pubkey.hex`、`<state_dir>/module-trusted-keys/*.hex`、自定义目录源 `pubkey_hex` 以及 `.allow_unsigned` **均永不解锁 `luci/*.js`**，不会同步任何文件到 `/www/luci-static/resources/zora/modules/`，也不会向前端返回 `ui_module`。
2. **命名与体量约束**：
   - 必须平铺放置在包内 `luci/<stem>.js`（禁止子目录、禁止符号链接）；
   - `<stem>` 仅允许匹配 `^[a-z0-9_]{1,48}$`；
   - 必须为有效 UTF-8 普通文件，且单文件大小 `<= 256 KiB`（`MAX_LUCI_JS_BYTES`）；
   - 同步目标为 `/www/luci-static/resources/zora/modules/<stem>.js`（`0644`），前端对应模块名为 `zora.modules.<stem>`。
3. **官方 `luci/*.js` 推荐联调流程**：
   - 第一阶段：在本地使用 Node VM 单元测试验证模块导出、DOM 渲染与 RPC 状态机，同时用 Tier 1 / Tier 2 验证后端 L2 动作契约；
   - 第二阶段：推送预发布标签（如 `<mod>-v0.1.0-rc.1`）交由官方 CI 使用 `OFFICIAL_MODULES_PUBKEY_HEX` 对应私钥签名发布，在测试路由器上走真实安装/升级/回滚闭环验证。

---

## 9. 社区模块从开发到发布全流程（Quickstart & Publishing）

下面以创建一个名为 `zora.community.demo` 的持久化 L2 模块为例，给出从代码骨架到签名目录发布的端到端步骤。

### Step 1：搭建工程骨架与 `manifest.json`

最小目录结构：

```text
zora-mod-demo/
├── Cargo.toml
├── src/main.rs
├── manifest.json        # 注意：严禁包含 "ui_module" 字段
└── ui/                  # 可选（仅 Tier 2 沙盒 SPA 需要）
    ├── index.html
    └── index.js
```

关键约束：
- `Cargo.toml` 引入 `zora-module`（复用 `ModuleManifest`、`ConfinedDir`、`read_frame_opt` / `write_frame`、超时与 `SO_PEERCRED` 校验）与 `serde` / `serde_json`。
- `src/main.rs` 必须支持宿主 procd 调用的全部参数：
  - `--socket <path>`：绑定 UDS，处理 `hello` / `status` / `read` / `write` / `stop`（强烈建议实现 `read("ui_schema")` 启用 Tier 1 SDUI）；
  - `--data-dir <path>`：用 `ConfinedDir::open(data_dir)` 包裹后读写持久化状态（如 `config.json`），绝不越权访问宿主机目录；
  - `--manifest`：输出规范化 `manifest.json` JSON 并退出 `0`。
- `manifest.json` 必须满足第 3 节校验规则：`read_actions` 与 `write_actions` 互斥，**不得包含 `ui_module` 等未知字段**，`allowed_paths` 仅声明受限相对路径（如 `["data"]`）。

### Step 2：静态 `musl` 交叉编译（`x86_64` & `aarch64`）

OpenWrt 路由器运行 musl libc，需编译完全静态二进制并裁剪符号以控制归档体量（单文件 ≤ 2 MiB 打包限制内；如含大型依赖注意评估体积与 `limits.mem_mb`）：

```sh
# 推荐在 Cargo.toml 的 [profile.release] 中开启 opt-level = "z"、lto = true、codegen-units = 1、strip = true
# 方式 A：cargo-zigbuild / cross / musl 工具链编译 x86_64 与 aarch64
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl

cargo build --release --target x86_64-unknown-linux-musl
cargo build --release --target aarch64-unknown-linux-musl

# 如未在 Cargo.toml 开启 strip = true，可手动裁剪：
strip target/x86_64-unknown-linux-musl/release/zora-mod-demo
```

### Step 3：组织发行包与计算 `package_sha256` / `archive_sha256`

标准压缩包（`.tar.gz`）解压后的顶层目录布局：

```text
staged/
├── manifest.json          # 含精确的 sha256 (= package_sha256) 与可选 signature
├── bin/
│   └── zora-mod-demo      # 权限 0755，且 bin/ 下仅放置该模块主二进制
└── ui/                    # 可选（Tier 2 静态资源，权限 0644，禁 .svg）
    ├── index.html
    └── index.js
```

两个校验摘要的区别（切勿混淆）：
- **`package_sha256`**（填入 `manifest.json` 的 `"sha256"` 与 `index.json` 的 `"package_sha256"`）：对除根 `manifest.json` 外的所有载荷文件按相对路径字典序计算 `len(path) || path || exec_bit || len(bytes) || bytes` 的 SHA-256（直接调用 `zora_module::package_sha256(&[(rel_path, bytes, mode)])` 计算，确保 `exec_bit` 与宿主 100% 一致）。
- **`archive_sha256`**（填入 `index.json` 的 `"archive_sha256"`）：最终 `.tar.gz` 压缩包本身的常规文件 SHA-256（`sha256sum zora-mod-demo-0.1.0-x86_64.tar.gz`）。

打包命令示例：

```sh
chmod 0755 staged/bin/zora-mod-demo
chmod 0644 staged/manifest.json
tar -C staged -czf zora-mod-demo-0.1.0-x86_64.tar.gz .
sha256sum zora-mod-demo-0.1.0-x86_64.tar.gz
```

### Step 4：在 OpenWrt 测试路由器上本地开发安装

开发阶段在路由器上先开启未签名标记文件，再通过 `module_manage` 本地目录安装：

```sh
# 1. 将 staged/ 上传到路由器 /tmp/staged-demo
scp -O -r staged/ root@<router-ip>:/tmp/staged-demo

# 2. 在路由器上开启开发期未签名安装标记（仅限开发测试环境！）
ssh root@<router-ip> '
  mkdir -p /etc/zora/modules.d
  touch /etc/zora/modules.d/.allow_unsigned
  ubus call zora.core module_manage "{\"op\":\"install\",\"id\":\"zora.community.demo\",\"path\":\"/tmp/staged-demo\"}"
'

# 3. 调试完成或切回正式签名包后，务必移除标记文件恢复 fail-closed 保护：
ssh root@<router-ip> 'rm -f /etc/zora/modules.d/.allow_unsigned'
```

### Step 5：Ed25519 签名与托管自定义 HTTPS 目录源

1. **生成 Ed25519 密钥对**：使用 `ed25519-dalek`（32 字节私钥严格保存在 CI Secret，绝不提交仓库；32 字节公钥编码为 64 位小写 hex 分发给用户）。
2. **签署 `manifest.json`**：计算 `manifest.signing_bytes()`（注意：必须先填入正确的 `sha256 = package_sha256`，签名覆盖除 `signature` 外全部字段），用 Ed25519 私钥签名并将 128 位小写 hex 写入 `manifest.json` 的 `"signature"`。
3. **生成并签署 `index.json`**：将各架构 `.tar.gz` 上传至 HTTPS 静态托管（如 GitHub Releases），组装符合第 3 节格式的 `index.json`（可选保留最近最多 20 个历史版本于 `versions[]`），对 `CatalogIndex::signing_bytes()` 签名并填入顶层 `"signature"`。
4. **用户在路由器上订阅该社区目录源**（无需 SSH 拷贝密钥文件，一条 RPC 或在 `Settings -> Modules` 中添加即可）：
   ```sh
   ubus call zora.core module_manage '{
     "op": "catalog_add_source",
     "path": "{\"url\":\"https://example.com/zora-modules/index.json\",\"name\":\"Community Repo\",\"pubkey_hex\":\"<64-lowercase-hex-ed25519-pubkey>\"}"
   }'
   # 手动刷新目录并安装：
   ubus call zora.core module_manage '{"op":"catalog","path":"{\"refresh\":true}"}'
   ubus call zora.core module_manage '{"op":"install","id":"zora.community.demo","path":"{\"source_url\":\"https://example.com/zora-modules/index.json\"}"}'
   ```

### Step 6：发布前验证清单

**本地编译与 SDK 回归**：

```sh
# 1. 模块自身测试与严格 Clippy 检查
cargo test
cargo clippy --all-targets -- -D warnings

# 2. 在 Zora 主仓内运行 SDK / 示例模块与 OpenAPI 漂移校验
cd zorad
cargo test -p zora-module -p zora-module-example
cargo clippy -p zora-module -p zora-module-example --all-targets -- -D warnings
cd .. && node test/check_openapi.mjs
```

**路由器实机验收**：

```sh
# 1. 宿主健康与模块注册状态（确认 verified、state、has_prev、scope 均正常）
ubus call zora.core selfcheck
ubus call zora.core module_list
ubus call zora.core module_status '{"id":"zora.community.demo"}'

# 2. Tier 1 ui_schema 响应校验（schema_version === 1，所有字段类型合法）
ubus call zora.core module_read '{"id":"zora.community.demo","action":"ui_schema","params":"{}"}'

# 3. 越权 ACL 负向验证（module_read 调用 write_action 必须返回 EACCES）
ubus call zora.core module_read '{"id":"zora.community.demo","action":"config_set","params":"{}"}'
```

`zora-module` 与 `zora-module-example` 均为 `zorad/Cargo.toml` 11 包统一纯 Rust 工作区成员，并由 `cargo test --workspace` 与 `test/check_openapi.mjs` 联合回归校验。
