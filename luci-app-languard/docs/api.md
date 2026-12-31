# Zora Core API 参考文档

面向第三方仪表盘、自动化脚本与自定义前端的 **Zora Core API** 完整参考。内容与当前源码（`zorad/crates/zora-api` 与 `zorad/crates/zora-core/src/lib.rs`）保持一致；HTTP/WebSocket 的规范契约以 [`docs/openapi-v4.yaml`](openapi-v4.yaml)（OpenAPI 3.1，CI 由 `test/check_openapi.mjs` 校验）为准。

> **运行时**：v4.x 纯 Rust `zorad`（11 包纯 Rust 统一工作区：`zorad`、`zora-core`、`zora-ubus`、`zora-api`、`zora-ebpf`、`zora-geoip`、`zora-module`、`zora-module-example`、`zora-ctnetlink`、`zora-logs-db`、`zora-device-id`），零 Lua 运行时、零 `jq`、零 `zora-update`/`zora-autodirect` Shell 脚本；配置/规则仍为 JSON，长期遥测使用 SQLite WAL（`history.db`），高周转日志与压缩时刻切片使用独立 `logs.db` + `timeslice-blobs.db`（全量上线）。`luci-theme-zora` 的所有读写 RPC 永久走 `/ubus`，`:9530` WebSocket 仅作为显式启用的实时遥测流。

---

## 1. 双传输架构概览

Zora Core（`zorad`）同时暴露两条传输通道，共用同一套 `RpcDispatcher` 与 **177 个 RPC 方法**（`72` 读 + `95` 写 + `10` 内部）：

| 通道 | 默认入口 | 鉴权方式 | 可调用方法 | 适用场景 |
| --- | --- | --- | --- | --- |
| **External Panel HTTP / WebSocket API** | `http://127.0.0.1:9530/api/v1/*`（`--http-bind` 可改，**9 条实时路由**） | `Authorization: Bearer zora_tok_...`（WS 用 `?ticket=` 或首帧鉴权） | **167 个**（72 读 + 95 写；严禁 10 个内部方法） | 第三方 Web 面板、移动 App、监控脚本、Home Assistant 集成、沙箱模块 UI |
| **OpenWrt ubus / rpcd** | `ubus call zora.core <method> '{...}'` | LuCI / `rpcd` ACL 会话 | 全部 **177 个**（含 10 个本地内部调度方法） | `luci-theme-zora` 原版前端、本机 Shell 与守护脚本 |

> 实时自描述 Schema 始终以路由器运行态返回为准：调用 `GET /api/v1/schema` 即可拿到当前实例支持的全部 **167 个外部方法**、读写属性、参数名与 `--read-only` 影子模式状态。
> 模块固定 Broker 路由（`/api/v1/modules`、`/api/v1/modules/{id}/status`、`/api/v1/modules/{id}/{action}`、`/api/v1/modules/{id}/ui/{path}`）与 ubus 方法（`module_list` / `module_status` / `module_read` / `module_write` / `module_manage`）均已 **LIVE** 上线（见 [`docs/module-sdk.md`](module-sdk.md)）。

---

## 2. 启动配置与 Token 管理

### 2.1 API 配置文件（`/etc/zora/api_config.json`）

```json
{
  "bind_addr": "127.0.0.1:9530",
  "allowed_origins": [
    "https://panel.example.com"
  ],
  "max_ws_clients": 16
}
```

- 默认仅监听回环地址 `127.0.0.1:9530`；对外访问请放在反向代理（HTTPS + TLS）后面，或显式通过 `--http-bind` 调整。
- **`allowed_origins` 严禁通配符 `*`**（源码会自动过滤掉 `"*"`），防止跨站读取或 CSWSH。
- `max_ws_clients` 默认上限 `16`；单次 HTTP RPC 请求体上限 `1 MiB`。

### 2.2 Token 管理 CLI（`zorad token`）

Token 以 `zora_tok_` + 32 字节随机 base64url 字符串生成；磁盘（`/etc/zora/api_tokens.json`，权限 `0600`）**只存 SHA-256 摘要**，明文仅在创建时打印一次，验证时对全部存储摘要做常量时间比对。

```sh
# 创建只读 Token（适合只做展示的第三方大屏/监控面板）
zorad token create --name "grafana-board" --scope readonly

# 创建读写 Token（完整控制能力）
zorad token create --name "my-panel" --scope admin --json

# 查看已签发 Token 元数据（不含明文）
zorad token list [--json]

# 吊销指定 ID 的 Token
zorad token revoke <ID>
```

> 认证失败会触发按来源 IP 的限流保护，超限返回 **`429 Too Many Requests`** 与 `Retry-After` 响应头。

### 2.3 存储与 SQLite 双库字段

- **JSON 配置与规则**继续保存在 `/etc/zora/*.json`；仅长期遥测历史进入 SQLite。
- **`history.db`**（`zora-core::history_db`，已上线）：SQLite WAL，保存 1m/1h/1d 流量（90d 小时聚合折叠为日聚合）、应用小时/日聚合、账本与在线状态历史；`meta.sqlite_only == "1"` 时启用 SQLite-only 历史（配置/规则 JSON 不受影响），分层自适应 `cache_size`（`Tiny` `-512`，`Balanced`/`Archive` `-2000`），900s 检查点与优雅退出时批写。
- **`logs.db` + `timeslice-blobs.db`**（`zora-logs-db`，已上线）：独立高周转 WAL 库，隔离 `dns_log` / `flow_log` / `evlog` 环形表与 gzip 压缩 `timeslice_blobs`（`Tiny` 层将 `/tmp/zora-logs.db` 置于 tmpfs），避免日志写放大污染长期 `history.db`。
- `capabilities` 与 `storagestatus` 暴露：`sqlite_only`、`history_mode`（`sqlite`/`json`）、`storage_tier`（`tiny`/`balanced`/`archive`）、`history_db_path`、`active_history_db_path`、`configured_history_db_path`、`restart_required`。
- `--read-only` 影子模式永不创建/修改 `history.db`/`logs.db`，也不执行 JSON 导入或任何内核写入。

---

## 3. HTTP / WebSocket 端点参考（9 条实时路由）

所有错误响应统一为：

```json
{
  "success": false,
  "error": "error message"
}
```

| # | 端点 | 方法 | 鉴权 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | `/api/v1/health` | `GET` | 无需鉴权 | 存活探针，返回 `{ "ok": true, "service": "zorad", "version": "4.5.3" }` |
| 2 | `/api/v1/schema` | `GET` | Bearer (`readonly` / `admin`) | 返回全部 **167 个外部 RPC** 的 JSON Schema；支持弱 `ETag` / `304 Not Modified` 与 `gzip`（≥ 1 KB） |
| 3 | `/api/v1/rpc/{method}` | `POST` | Bearer（写方法需 `admin`） | 调用单个 RPC 方法。请求体为 JSON 对象（空体等同 `{}`）；读方法支持弱 `ETag` / `304`，响应 ≥ 1 KB 自动 `gzip` |
| 4 | `/api/v1/ws-ticket` | `POST` | Bearer (`readonly` / `admin`) | 签发一次性 30 秒 WebSocket 票据 `{ "ticket": "...", "expires_in": 30 }`（浏览器连接 WS 前使用） |
| 5 | `/api/v1/ws` | `GET` (WS) | `?ticket=` 或首帧 `{ "type": "auth", "token": "..." }` | 1 Hz 实时遥测推送（支持 RFC 7396 JSON Merge Patch 增量帧） |
| 6 | `/api/v1/modules` | `GET` | Bearer (`readonly` / `admin`) | 通过 `module_list` 列出全部内置 L1（如 `zora.autodirect`）与受监管 L2 模块 |
| 7 | `/api/v1/modules/{id}/status` | `GET`（另 `POST` 可走 `{action}` `"status"`） | Bearer (`readonly` / `admin`) | 通过 `module_status` 返回模块健康度、manifest 元数据与 supervisor 状态 |
| 8 | `/api/v1/modules/{id}/{action}` | `POST` | Bearer（`readonly` 走 `module_read`，`admin` 走 `module_write`） | 按 manifest `read_actions`/`write_actions` ACL 调度固定模块动作；未声明或越权返回 `403`，未知模块返回 `404` |
| 9 | `/api/v1/modules/{id}/ui/{path}` | `GET` | Bearer (`readonly` / `admin`) | 托管已验签/启用模块的沙箱静态 UI 文件（`ui/` 目录严格 canonicalize 校验防符号链接逃逸，单文件上限 4 MiB），强制下发严格 `Content-Security-Policy`、`Allow-CSP-From: *`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` |

### 3.1 `POST /api/v1/rpc/{method}` 状态码

- `200 OK`：RPC 返回 JSON 对象。
- `304 Not Modified`：只读方法命中 `If-None-Match` 弱 `ETag`。
- `400 Bad Request`：请求体不是合法 JSON 对象。
- `401 Unauthorized`：缺失或无效 Bearer Token（带 `WWW-Authenticate: Bearer`）。
- `403 Forbidden`：
  - 方法属于 **内部方法**（External API 严禁调用）；
  - `readonly` Token 调用了写方法。
- `429 Too Many Requests`：连续鉴权失败触发限流。

### 3.2 `GET /api/v1/ws` 协议与安全规则

- **严禁 `?token=<永久Token>`**（会直接返回 `400 Bad Request`，防止永久密钥泄露到反代访问日志）。
- **CSWSH 保护**：若请求带 `Origin` 头且与 `Host` 不同源，必须精确匹配 `allowed_origins` 之一，否则返回 `403 Forbidden`。
- **两种合法鉴权方式**：
  1. 先 `POST /api/v1/ws-ticket` 换一次性票据，再用 `wss://<host>/api/v1/ws?ticket=<ticket>` 连接；
  2. 直接建立连接后，在 **3 秒内**发送首帧文本消息：`{"type":"auth","token":"zora_tok_..."}`（超时或失败以关闭码 **`4001`** 断开）。
- **鉴权确认帧**：鉴权成功后服务端先发送 `{"type":"auth_ok","scope":"readonly"|"admin"}`，之后才开始遥测推送；客户端必须在收到 `auth_ok` 后才将 WS 视为已连接。
- **客户端控制帧**：`{"type":"resync"}` 立即请求完整帧；`{"type":"subscribe","delta":bool,"want_1s":bool,"interval":N,"poll_sec":N,"sample_sec":N}` 控制增量模式与按需 1s 采样。
- **推送帧格式**（默认每秒 1 帧，每 `30` 帧发一次完整检查点）：
  - 全量帧：
    ```json
    {
      "type": "telemetry",
      "mode": "full",
      "seq": 1,
      "data": { "...": "..." }
    }
    ```
  - 增量帧（RFC 7396 JSON Merge Patch：仅含变化字段，删除字段为 `null`）：
    ```json
    {
      "type": "telemetry",
      "mode": "delta",
      "seq": 2,
      "base_seq": 1,
      "patch": { "...": "..." }
    }
    ```

---

## 4. 快速上手示例

### 4.1 cURL

```sh
export ZORA_API="http://127.0.0.1:9530"
export ZORA_TOKEN="zora_tok_your_token_here"

# 1. 健康检查
curl -s "$ZORA_API/api/v1/health"

# 2. 拉取自描述 Schema（167 个外部方法）
curl -s -H "Authorization: Bearer $ZORA_TOKEN" "$ZORA_API/api/v1/schema" | jq '.read_only_count, .write_count'

# 3. 查询实时 4 向流量与在线设备快照
curl -s -X POST \
  -H "Authorization: Bearer $ZORA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"wants":"live_chart,proxy_map,device_timeline"}' \
  "$ZORA_API/api/v1/rpc/modules_snapshot"
```

### 4.2 JavaScript（Fetch + WebSocket Ticket）

```js
const API = 'https://zora.example.com';
const TOKEN = 'zora_tok_your_token_here';

async function zoraRpc(method, params = {}) {
  const res = await fetch(`${API}/api/v1/rpc/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params),
  });
  if (!res.ok) throw new Error(`${method} failed: ${res.status}`);
  return res.json();
}

async function connectTelemetry(onState) {
  const res = await fetch(`${API}/api/v1/ws-ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  const { ticket } = await res.json();
  const wsUrl = API.replace(/^http/, 'ws') + `/api/v1/ws?ticket=${encodeURIComponent(ticket)}`;
  const ws = new WebSocket(wsUrl);
  let state = {};
  let authed = false;
  const mergePatch = (base, patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
    const out = { ...(base && typeof base === 'object' ? base : {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete out[k];
      else out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? mergePatch(out[k], v) : v;
    }
    return out;
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'auth_ok') { authed = true; return; }
    if (!authed || msg.type !== 'telemetry') return;
    state = msg.mode === 'full' ? msg.data : mergePatch(state, msg.patch);
    onState(state, msg.seq);
  };
  return ws;
}
```

> 安全提示：浏览器端公开访问时，切勿把 `admin` Token 写死在前端静态代码中；建议通过自建反代/BFF 注入鉴权，或仅分发 `readonly` Token 并在 `api_config.json` 配置精确的 `allowed_origins`。`luci-theme-zora` 的 RPC 读写永久走 LuCI `/ubus`，仅可选消费该遥测 WS。

---

## 5. RPC 方法全表（177 个）

所有参数在 `ubus_method_specs()` 中默认类型为 `string`（`wallpaperupload.seq` 为 `integer`）。通过 HTTP 调用时，按 `POST /api/v1/rpc/<方法名>` 发送 JSON 对象即可。

### 5.1 只读方法（72 个 — `readonly` / `admin` 均可）

#### M1 核心状态、代理与能力（18）

| 方法 | 参数 |
| --- | --- |
| `status` | — |
| `capabilities` | — |
| `syshealth` | — |
| `ipv6get` | — |
| `trafficlive` | `range`, `day`, `start_at`, `end_at`, `start_ts`, `end_ts`, `want_1s` |
| `liveflows` | `limit`, `mode`, `ip` |
| `proxymap` | — |
| `modules_snapshot` | `wants`（逗号分隔，如 `live_chart,proxy_map,device_timeline`） |
| `devicetimeline` | — |
| `dashboard` | — |
| `selfcheck` | — |
| `feedlist` | — |
| `feedpresets` | — |
| `geoipstatus` | — |
| `wgget` | — |
| `tunnelsget` | — |
| `list` | `probe` |
| `ebpfstats` | — |

#### M2 遥测与流量明细（9）

| 方法 | 参数 |
| --- | --- |
| `trafficseries` | `span`, `start_ts`, `end_ts`, `max_points` |
| `trend` | — |
| `devicetraffic` | `ip`, `day` |
| `wanpulse` | — |
| `wanpulseseries` | `span`, `start_ts`, `end_ts`, `max_points` |
| `proxyledger` | `range`, `show_stale` |
| `flows` | — |
| `snapshotslice` | `ts`, `window_sec` |
| `flowlog` | `q`, `client`, `mode`, `app`, `offset`, `limit` |

#### M2 应用识别 AppID（5）

| 方法 | 参数 |
| --- | --- |
| `applist` | — |
| `appstats` | `range`, `start`, `end`（支持 `today` / `week` / `custom` + `YYYY-MM-DD`） |
| `appendpoints` | `app`, `ip`, `mac` |
| `devapps` | `ip`, `mac`, `range` |
| `siglist` | `name` |

#### M2 安全、DNS 与入站雷达（8）

| 方法 | 参数 |
| --- | --- |
| `dnsradar` | `range` |
| `dnslog` | `q`, `client`, `status`, `qtype`, `offset`, `limit` |
| `domainhits` | `limit`, `range` |
| `domainlist` | `q`, `limit` |
| `ingressradar` | — |
| `iplist` | `limit`, `cat` |
| `blockaudit` | `limit` |
| `loglist` | `limit` |

#### M2 策略、QoS 与访问控制（13）

| 方法 | 参数 |
| --- | --- |
| `grouplist` | — |
| `schedlist` | — |
| `portlist` | — |
| `portpresets` | — |
| `qoslist` | — |
| `gameqosget` | — |
| `tagview` | — |
| `wllist` | — |
| `knownlist` | — |
| `proxylist` | — |
| `autoget` | — |
| `autodirectview` | — |
| `autodirectstatus` | — |

#### M2 系统、存储、STUN 与更新（15）

| 方法 | 参数 |
| --- | --- |
| `storagestatus` | — |
| `evloglist` | `level`, `source`, `q`, `limit` |
| `prefsget` | — |
| `featuresget` | — |
| `customiconsget` | — |
| `iconsearch` | `q`, `limit` |
| `notifyget` | — |
| `alertcfgget` | — |
| `dailyreportpreview` | `report_opts` |
| `exportconfig` | — |
| `adguardstatus` | — |
| `stuncheck` | — |
| `updatecheck` | `force` |
| `updatestatus` | — |
| `wallpaperget` | — |

#### M2 模块 Broker 与运维诊断（4）

| 方法 | 参数 |
| --- | --- |
| `doctor` | —（检查 WAL、`logs.db`、软件流卸载、模块与运行时健康状态） |
| `module_list` | —（列出已注册的 L1 / L2 模块与 manifest 摘要） |
| `module_status` | `id`（查询指定模块状态与 supervisor / 熔断器信息） |
| `module_read` | `id`, `action`, `params`（执行 manifest 声明的只读动作） |

### 5.2 写方法（95 个 — 仅 `admin` Token 可调用）

#### M3A 配置、存储、日志、壁纸与热更新（16）

`prefsset(payload)` · `featuresset(payload)` · `customiconset(key, label, bg, stroke, body, vb)` · `deviceiconset(mac, icon)` · `rename(mac, name)` · `knownadd(mac)` · `evlogclear()` · `evlogdebug(enabled)` · `storageclean(target, confirm)` · `storagepolicyset(payload)` · `importconfig(payload)` · `importfile(name)` · `wallpaperrefresh(force)` · `wallpaperupload(action, data, seq:int)` · `updateapply(version)` · `trafficreset()`

#### M3A 通知、告警、自动封禁与受信任反代（11）

`notifyadd(type_, name, url, token, chat)` · `notifydel(id)` · `notifytoggle(id, enabled)` · `notifyevents(events)` · `notifychannelset(id, events)` · `notifytest(id)` · `alertcfgset(report_hour, report_top, ct_pct, mem_avail_mb, oom_enabled, sys_cooldown_min, qos_check_down, qos_rt_drop_min, qos_cooldown_min, report_opts)` · `dailyreporttest()` · `autoset(enabled, threshold, window, ttl, ssh_password, ssh_user, web_auth)` · `proxyadd(ip)` · `proxydel(ip)`

#### M3A 代理、WireGuard、GeoIP 与日志扫描（14）

`proxyselect(group, node)` · `proxybudgetset(payload)` · `proxyledgerprune(mode)` · `autodirectact(action, target, group)` · `wgadd(name)` · `wgdel(pubkey)` · `wgpeerips(pubkey, allowed_ips)` · `wgrename(pubkey, name)` · `wgset(listen_port, address, mtu)` · `wgservice(action)` · `geoipset(payload)` · `geoipdownload(id, url)` · `geoipdel(target)` · `scan()`

#### M3A 应用、订阅源与自检修复（10）

`appdel(id, confirm)` · `appseed()` · `sigadd(name, proto, dport, host, ip)` · `sigdel(name, idx)` · `sigrestore(name)` · `feedadd(name, url, interval, kind, cls)` · `feeddel(id)` · `feedset(id, interval)` · `feedrefresh(id)` · `fix(id)`

#### M3B 防火墙、封禁、分组、宵禁、定时与端口规则（24）

`block(mac, host, ip, source, minutes)` · `unblock(mac)` · `unblock_all(confirm)` · `expire()` · `panic(on_)` · `wladd(mac)` · `wldel(mac)` · `groupadd(name, macs, schedules, policy)` · `groupdel(id)` · `groupset(id, name, macs, schedules, policy)` · `curfew(id, minutes)` · `ipadd(ip, note, source, fast, evidence, minutes)` · `ipdel(ip)` · `ipflush(confirm)` · `schedadd(mac, days, start, stop, name, mode, month_days, start_at, end_at)` · `scheddel(id)` · `schedset(id, days, start, stop, name, mode, month_days, start_at, end_at)` · `schedtoggle(id, enabled)` · `schedeval()` · `portadd(mac, proto, port, note)` · `portdel(id)` · `porttoggle(id, enabled)` · `porttemplate(macs, preset)` · `sync()`

#### M3B QoS、限速、IPv6 与域名拦截（13）

`limitset(ip, mac, up_mbps, down_mbps, ct_limit, days, start, stop, enabled, note)` · `limitdel(ip)` · `qosadd(ip, app, dscp, schedule)` · `qosdel(id)` · `gameqosset(enabled, devices, extra_ports, interval, dry_run)` · `ipv6set(on_)` · `domainadd(name, note)` · `domaindel(name)` · `domainallow(name, note)` · `domainallowdel(name)` · `domaintoggle(on_)` · `domainpause(seconds)` · `domaintogglelog(on_)`

#### M3B 模块 Broker、设备身份与备份恢复（7）

`module_write(id, action, params)` · `module_manage(op, id, path)` · `devicemerge(src_id, dst_id)` · `devicemergeundo(alias_key, src_id)` · `devicepinmode(id, mode)` · `backupcreate(kind)` · `backuprestore(kind, source)`

### 5.3 内部方法（10 个 — 仅本机 `ubus`，External API 永远拒绝）

`ensure_dnsmasq` · `exportfile` · `feedrefreshdue` · `honkpoll` · `logevent(epoch, kind, result, ip, user, detail)` · `ouienrich` · `probe` · `qosrefresh` · `tick` · `wanpulsesample`

---

## 6. 相关文档

- 规范 API 契约：[docs/openapi-v4.yaml](openapi-v4.yaml)（OpenAPI 3.1.0，9 条实时路由，含模块 Broker 与 CSP 沙箱 UI）
- 模块 SDK 与固定 broker：[docs/module-sdk.md](module-sdk.md)
- 架构说明：[docs/v4-architecture.md](v4-architecture.md)
- 前端解耦与主题架构：[docs/adr/0001-zero-react-hybrid-luci-theme-shell.md](adr/0001-zero-react-hybrid-luci-theme-shell.md) · [docs/adr/0002-two-package-capability-adaptive-architecture.md](adr/0002-two-package-capability-adaptive-architecture.md)
- 静态演示站（Cloudflare Pages）：[demo/README.md](../demo/README.md)
