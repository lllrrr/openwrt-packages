# Zora v4.x Architecture — Pure Rust + CO-RE eBPF (`zorad`)

> **Branch**: `feat/v4-integration` / v4.x pure-Rust runtime (11-package pure-Rust workspace; zero Lua runtime, zero `jq`, zero shell `zora-update`/`zora-autodirect` scripts).
> **Target platform**: OpenWrt 23.05 / 24.10 / 25.12+ (`apk` and `opkg`) · Linux `6.6+` for TCX eBPF, with pure-Rust fallbacks on older kernels (e.g. 5.15) · `x86_64` / `aarch64` static `musl` · 2 GB RAM budget.
> **Runtime status**: `zorad` v4.4.x exposes **177 RPCs** (`72` read-only + `95` admin write + `10` internal-only) over `zora-ubus` (`zora.core` primary, `zora.v4` shadow) and **9 live HTTP/WS routes** on the `:9530` External Panel API (`167` external RPCs = `72` `readonly` + `95` `admin`; `10` internal permanently `403`). Background schedulers run in-process on Tokio. The canonical HTTP/WS contract is [`docs/openapi-v4.yaml`](openapi-v4.yaml) (OpenAPI 3.1.0, drift-checked by `test/check_openapi.mjs`).
> **Verified PVE CT 102 / VM 200 footprint**: stripped `zorad-x86_64-musl` `~8.2 MiB` (`8.17 MiB`), `zorad-aarch64-musl` `~6.4 MiB`; VM 200 idle `VmRSS` `~8.1–8.9 MiB`; `history.db` steady `VmRSS` `~3.65 MiB` (`Tiny`, `-512`) / `~4.2–4.4 MiB` (`Balanced`/`Archive`, `-2000`); `logs.db` steady `VmRSS` `~2.1–2.4 MiB` (`<3.8 MiB` at 50k rows). See Section 9 for full Flash and allocator measurements.

---

## 1. Vision & Design Principles

Zora v4 replaces the retired multi-process Lua/shell backend with **`zorad`**: a single static `musl` binary written in Rust with embedded Clang CO-RE eBPF TCX programs loaded via `aya 0.16`. Config and rules stay JSON under `/etc/zora/*.json`; long-term telemetry is SQLite WAL.

### Core invariants

1. **Zero Lua runtime & zero shell helper scripts**: `zora-core` is an arch-specific OpenWrt package (`LUCI_PKGARCH:=$(ARCH_PACKAGES)`) bundling `/usr/sbin/zorad` and `/etc/init.d/zorad`; install/upgrade scripts remove legacy Lua files and shell `zora-update`/`zora-autodirect` scripts and never require any Lua runtime or `jq` package. `zorad` is statically linked against `musl` with no dependency on `libubus.so`, `libubox.so`, `libblobmsg_json.so`, `libbpf.so`, or `libelf.so`.
2. **Never interrupt the LAN**: scheduled paths never run `fw4 reload`, `dnsmasq restart`, or any service restart. `dnsmasq` changes use `chmod 644` + `SIGHUP`; nftables changes use validated atomic `nft -c -f -` / `nft -f -` batches.
3. **Never block a trusted proxy**: addresses in `/etc/zora/trusted_proxies.json` are permanently exempt from auto-ban, `realip-patch` accepts forwarding headers only from them, and the External API rate limiter honors `X-Forwarded-For` / `X-Real-IP` only from trusted peers.
4. **Reconcile from scratch**: derived artifacts (`zora_block`, `zora_limit`, `zora_tag`, DSCP maps, honk bypass include) are rebuilt declaratively; deleting a rule deletes its entries.
5. **Honest shadow mode**: `--read-only` rejects all writes and internal RPCs before handler entry and keeps schedulers 100% passive — no `history.db`/`logs.db` creation or mutation, no JSON import, no nftables/dnsmasq writes.
6. **Monotonic time for logic**: timers, rates, cooldowns, supervisor backoff and pre-NTP temporary-ban deadlines use `std::time::Instant` / monotonic deadlines; wall clock is limited to display timestamps and DB day/hour keys.
7. **Flash wear protection**: high-frequency samples live in memory and `/tmp/zora-*` (tmpfs); SQLite writes are batched on the 900s checkpoint and graceful shutdown, never on the 1s/2s hot path.

---

## 2. Unified Workspace (11 packages — all LIVE)

`zorad/Cargo.toml` is a single Cargo workspace containing the `zorad` binary plus ten crates (11 packages total). `zora-core` is split into `rpc/`, `scheduler/`, and domain bridge modules; all four domain crates (`zora-module`, `zora-ctnetlink`, `zora-logs-db`, `zora-device-id`) are LIVE and wired into `zorad` and `luci-theme-zora`.

| Package / crate | Status | Responsibility |
|---|---|---|
| `zorad` (`zorad/src/main.rs`) | LIVE / Wired | CLI (`serve`, `token create|list|revoke`, `realip-patch`, `doctor`, `backup`, `restore`, `diag-bundle`, `update`, `--version`, `--help`), startup `ZORAD_OOM_SCORE_ADJ` self-application, dual transport startup, signal handling, final WAL/state flush |
| `zora-core` | LIVE / Wired | Shared async dispatcher (177 RPCs), state, schedulers, storage, kernel reconciliation, module/ctnetlink/logs-db/device-id bridges (layout below) |
| `zora-ubus` | LIVE / Wired | Pure-Rust `ubus` wire protocol + `blobmsg` codec server/client; no `libubus.so` |
| `zora-api` | LIVE / Wired | `axum 0.8` HTTP/WS External Panel API on `127.0.0.1:9530` (OpenAPI 3.1.0, 9 live routes including module broker & CSP static UI) |
| `zora-ebpf` | LIVE / Wired | `aya 0.16` CO-RE TCX L2/L3 observer, passive DNS ringbuf, PERCPU maps, fallback state |
| `zora-geoip` | LIVE / Wired | Offline `ip2region` `.xdb` GeoIP manager |
| `zora-module` | LIVE / Wired | Built-in L1 `zora.autodirect` + hardened L2 UDS broker (`SO_PEERCRED`, `openat2` confinement, strict manifest, Ed25519 verifier, atomic installer, supervisor backoff), live ubus/HTTP broker + `Settings -> Modules` CSP sandboxed iframe UI |
| `zora-module-example` | Reference L2 | Minimal low-privilege L2 reference module (`ui/index.html` + external `ui/index.js` postMessage bridge) |
| `zora-ctnetlink` | LIVE / Wired | Pure-Rust `nfnetlink`/`ctnetlink` collector, delta tracker, dump loop (`NLM_F_DUMP_INTR`), Software Flow Offloading detection + procfs fallback |
| `zora-logs-db` | LIVE / Wired | Dedicated `logs.db` WAL SQLite high-churn rings + `timeslice-blobs.db` gzip blob store (`Tiny` places `/tmp/zora-logs.db` on tmpfs) |
| `zora-device-id` | LIVE / Wired | Stable opaque `DeviceId`, `IdentityMode`, dual-stack resolver, shared AP MAC & Docker `02:42:*` safe single-IP nftables blocking, reversible merge/undo + UI in Device Inspector |

### 2.1 `zora-core` layout

- **`rpc/` split**: `mod.rs` (`ZoraDispatcher`, `ZoraConfig`, shared state, history DB handle, storage tier cache, monotonic demand tracking), `dispatch.rs`, `devices.rs`, `system.rs`, `telemetry.rs`, `helpers.rs`, tests.
- **Domain RPC modules & live bridges**: `rpc_appid.rs`, `rpc_policy.rs`, `rpc_security.rs`, `rpc_system.rs`, `rpc_telemetry.rs`, `rpc_write_{apps_feeds,config,firewall,notify,proxy_wg,qos_domains}.rs`, `write_util.rs`, plus `autodirect_l1.rs`, `ctnetlink_bridge.rs`, `device_id_bridge.rs`, `logs_bridge.rs`, `module_broker.rs`, `ops.rs`, `ustar.rs`.
  - **`72` read-only RPCs** (`18` M1 + `54` M2, including `doctor`, `module_list`, `module_status`, `module_read`), **`95` admin write RPCs** (including `backupcreate`, `backuprestore`, `module_write`, `module_manage`, `devicemerge`, `devicemergeundo`, `devicepinmode`), and **`10` internal-only RPCs** (permanently `403` on `:9530`).
  - Read-only methods include `flowlog`, `snapshotslice`, `dnslog`, `autodirectstatus`, `doctor`, and storage fields on `capabilities` / `storagestatus`: `sqlite_only`, `history_mode`, `storage_tier`, `history_db_path`, `active_history_db_path`, `configured_history_db_path`, `restart_required`.
- **`scheduler/` split**: `runner.rs` (in-process Tokio loop), `honk_poll.rs` (1s while a 1s live viewer is demanded / 2s idle honk + conntrack poll, 10s QoS refresh, 15s WAN pulse/presence, 55s tick, 6h wallpaper), `appstats.rs`, `presence.rs`, `maintenance.rs`, `parsers.rs`, tests. `--read-only` keeps all loops passive.
- **Storage/state**: `state.rs` (atomic JSON state, `StorageTier`, memory watermarks), `history_db.rs`, `logs_bridge.rs`, `app_ledger.rs`, `timeslice.rs`, `snapshot.rs` (1s `arc-swap` single-flight hub for 4 heavy telemetry RPCs), `ringlog.rs`, `wal.rs` (append-only delta WAL in `/tmp/zora-v4-wal`), `nft_batch.rs`, `netlink.rs`, `honk.rs`, `realip.rs`, `dns_fallback.rs`.

### 2.2 Dual transport & permanent `/ubus` RPCs

- **Transport A — `zora-ubus`** on `/var/run/ubus/ubus.sock`: dedicated server socket registers `zora.core` in primary mode (`zora.v4` + `--read-only` in shadow mode); independent client sockets invoke system objects. Method signatures include `ubus_rpc_session`; replies frame `UBUS_MSG_DATA` + `UBUS_MSG_STATUS`; `UBUS_MAX_MSGLEN = 1048576` is enforced.
- **Transport B — `zora-api`** on `127.0.0.1:9530` (`--http-bind` overridable, intended behind Lucky TLS `:1443`) exposes **9 live HTTP/WS routes** (OpenAPI 3.1.0):
  1. `GET /api/v1/health` (public liveness probe)
  2. `GET /api/v1/schema` (167 external RPC catalog)
  3. `POST /api/v1/rpc/{method}` (scoped JSON RPC dispatch)
  4. `POST /api/v1/ws-ticket` (30s single-use WS ticket)
  5. `GET /api/v1/ws` (1 Hz RFC 7396 telemetry WebSocket)
  6. `GET /api/v1/modules` (list L1/L2 modules via `module_list`)
  7. `GET /api/v1/modules/{id}/status` (module status via `module_status`; `POST` routes `"status"` through `{action}`)
  8. `POST /api/v1/modules/{id}/{action}` (scoped broker action via `module_read` / `module_write`)
  9. `GET /api/v1/modules/{id}/ui/{path}` (sandboxed static module UI with strict `Content-Security-Policy`, `Allow-CSP-From: *`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, canonicalized symlink-escape protection, 4 MiB asset cap)
  - Bearer tokens (`zora_tok_<base64url>`) stored as SHA-256 digests in `/etc/zora/api_tokens.json` (`0600`), constant-time verification, `readonly` vs `admin` scopes.
  - Strict CORS/Origin allowlist (no `*`), auth-failure rate limit, 1 MiB request body cap, gzip for JSON bodies ≥ 1024 bytes, weak `ETag: W/"<16hex>"` + `304` on read-only schema/RPC responses only.
- **Frontend transport rule**: `luci-theme-zora` keeps **all RPC reads and writes permanently on LuCI `/ubus`**, with **9 lazy-loaded Settings tabs** (`Appearance`, `Guard`, `Feeds`, `QoS`, `Tunnel (WG)`, `Notify`, `Modules`, `System`, `Logs` via `L.require('zora.settings.<tab>')`). WebSocket is used only for the real `zora-api` telemetry stream, and only when explicitly opted in (`window.__ZORA_WS_URL` or standalone token/ticket). Stock LuCI pages never probe an implicit WS endpoint.

### 2.3 WebSocket contract (`/api/v1/ws`)

- **No permanent secrets in query strings**: `?token=` / `?access_token=` is rejected `400`. Use either a single-use **30-second** ticket from `POST /api/v1/ws-ticket` (`?ticket=...`) or first-frame auth within **3 seconds** (`{"type":"auth","token":"zora_tok_..."}`). Missing/invalid/expired auth closes with code **`4001`**.
- **Authentication acknowledgement**: after auth, server sends `{"type":"auth_ok","scope":"readonly"|"admin"}` before any telemetry. Clients must not mark WS active before `auth_ok`.
- **Telemetry frames**: 1 Hz full/delta stream, `30`-tick full checkpoint:
  - `{"type":"telemetry","mode":"full","seq":N,"data":{...}}`
  - `{"type":"telemetry","mode":"delta","seq":N,"base_seq":M,"patch":{...}}` (RFC 7396 JSON Merge Patch; deleted keys are `null`; arrays replaced wholesale).
- **Client controls**: `{"type":"resync"}` requests an immediate full frame; `{"type":"subscribe","delta":bool,"want_1s":bool,"interval":N,"poll_sec":N,"sample_sec":N}` controls delta mode and on-demand 1s sampling. Broadcast lag forces a full checkpoint.
- **Frontend fallback**: on 4001/auth/ticket failure or static-ticket burn, `zora/rpc.js` latches permanent `/ubus` fallback; after an authenticated drop it reconnects with capped backoff (max 30s). It merges full/delta snapshots locally and exposes `wsResync()` / `wsSubscribe()`.

---

## 3. Storage: SQLite-only history + dual-DB design

Config and rules remain JSON in `/etc/zora/*.json`. Only long-term telemetry history lives in SQLite.

### 3.1 `history.db` (LIVE in `zora-core`)

- SQLite WAL (`<state_dir>/history.db` or validated absolute external `history_db_path`) with `auto_vacuum=INCREMENTAL`, `synchronous=NORMAL`, `busy_timeout=5000`, and tier-adaptive `cache_size` (`-512` on `Tiny`, `-2000` on `Balanced`/`Archive`).
- Tables cover 1m/1h/1d traffic (with 90d hourly → daily fold), app hourly/daily, ledger devices and presence history. `meta.sqlite_only == "1"` gates SQLite-only history; legacy full-cycle JSON history writes are skipped, while config/rules JSON is untouched.
- Writes are batched in single transactions on the 900s checkpoint and graceful shutdown (`wal_checkpoint(TRUNCATE)` + incremental vacuum), never on the live hot path.
- Corrupt DBs are quarantined with sidecars; live read-only opens use `mode=ro` when `-wal` exists (including 0-byte), while `immutable=1` is only for explicit static snapshots with no WAL.
- Optional external path migration runs flush → `VACUUM INTO` temp → sidecar move → atomic rename → reopen → handle swap inside one blocking task; failures roll policy back and expose `active_history_db_path` / `configured_history_db_path` / `restart_required`.
- Adaptive `StorageTier` (`state.rs`): `tiny` (`<384 MB RAM` or `<32 MB free`), `balanced` (`<1 GB RAM` or `<256 MB free`), `archive` (`>=1 GB RAM` and `>=256 MB free`). `tiny` uses lower retention/ring caps, `-512` SQLite page cache, and places `/tmp/zora-logs.db` on tmpfs.
- `--read-only` never creates or modifies `history.db`, never runs JSON import, and opens an existing DB read-only only.

### 3.2 `logs.db` + `timeslice-blobs.db` (LIVE via `zora-logs-db`)

- `zora-logs-db` is wired into `zorad` (`logs_bridge.rs`) and runs a dedicated high-churn SQLite WAL database with bounded rings `dns_log`, `flow_log`, `evlog` plus a gzip-compressed `timeslice-blobs.db` store (`BlobStore`).
- Tier-aware path: `Tiny` → `/tmp/zora-logs.db` (tmpfs); `Balanced` / `Archive` → `logs.db` beside `history.db`.
- Isolation prevents short-retention log churn from bloating the 1-year `history.db` (keeping `logs.db` steady `VmRSS` around `~2.1–2.4 MiB`, capped `<3.8 MiB` at 50k rows). Open/backup/corruption handling uses typed `LogsError`, `quick_check` classification, `VACUUM INTO` staging, `OpenLock` (`O_NOFOLLOW|O_NONBLOCK`), and strict `--read-only` passive behavior.

---

## 4. CO-RE eBPF, `honk` coexistence & fallbacks

### 4.1 TCX pipeline

- `zorad/ebpf/zora_tcx.bpf.c` compiles with `clang -O2 -g -target bpf -mcpu=v3` preserving BTF (never strip `-g`), embedded in `zorad` and loaded by `aya 0.16` with lazy system BTF (0 field relocations).
- L2 programs (`ARPHRD_ETHER`: `br-lan`, VLANs) peel up to 2 VLAN tags; L3 programs (`ARPHRD_NONE`: `wg0` / WireGuard) inspect the first nibble directly and never cast Ethernet headers.
- TCX attaches with `BPF_F_BEFORE` and returns **`TCX_NEXT (-1)`** on every path — never `TCX_PASS` (would skip `honk`) or `TCX_DROP` (drops belong in nftables). Bridge slaves, `pppoe-*`, `ifb-*`, `lo`, `dae*`, `sit*`, `teql*` and PPPoE parent NICs are skipped.
- PERCPU maps (`GLOBAL_STATS`, `IP_STATS` dual-stack `struct ip_key`) avoid cross-core contention; UDP/53 packets are copied to a bounded `DNS_EVENTS` ring buffer for passive learning. Unsupported kernels or `--no-ebpf` fall back cleanly (`ebpf.mode = "fallback"`).

### 4.2 Pure-Rust fallbacks (no `tcpdump` fork)

- **Passive DNS on older kernels / `--no-ebpf`**: Linux `AF_PACKET` `SOCK_DGRAM` + kernel cBPF (`SO_ATTACH_FILTER`) captures IPv4/IPv6 UDP source port 53 responses; `PACKET_IGNORE_OUTGOING` is best-effort (ignores `ENOPROTOOPT` on 5.15), receive buffer is capped, and packet masks align with `extract_udp53_dns_payload`. If `CAP_NET_RAW` is unavailable, dnsmasq `logread -f` query/reply lines feed the same bounded DNS cache.
- **Netlink**: `netlink.rs` speaks raw `AF_NETLINK` for rtnetlink neighbor/address dumps and read-only nfnetlink nftables queries (with `nft` subprocess fallback on unsupported/ambiguous sets).
- **Honk client**: pooled HTTP/1.1 keep-alive client to `127.0.0.1:9527` and optional Clash API, bounded body/timeouts, single reconnect on stale EOF.

### 4.3 4-way traffic and DSCP limits

- Direct flows come from conntrack/TCX; proxied flows come from honk native + Clash-compatible `/connections` (OpenClash/Mihomo/Nikki/sing-box across TPROXY, Redirect, TUN gVisor/System/Mixed, Fake-IP, and Redir-Host). The two honk APIs do not share connection IDs, so joins use the four-tuple `srcIP:srcPort|dstIP:dstPort` (plus L4 protocol), never `id`.
- Both `rpc_honkpoll` and `build_liveflows` share `ProxyFlowDedup` + `is_local_redirect_dnat` + RFC 2544 Fake-IP (`198.18.0.0/15`) exclusion: Fake-IP conntrack entries and local `REDIRECT` DNAT entries (`reply.src` private/router) are skipped, TCP deduplicates on `(src_ip, src_port, dst_port)` when the proxy API omits or rewrites `destinationIP`, and UDP keeps exact 4-tuple isolation whenever real `dst_ip` is present (preventing false drops on multiplexed BitTorrent/QUIC sockets). Policy groups resolving to non-proxy leaf nodes (`DIRECT`, `REJECT`, `REJECT-DROP`, `PASS`, `COMPATIBLE`) are never counted as proxy egress. Passive DNS caches (`zora-ebpf` & `dns_fallback`) also ignore `198.18.0.0/15`.
- Explicit accounting boundaries: direct-only IPv6 bypassing the proxy core is not yet converted by `ctnetlink_bridge` (IPv4 only; proxy-core IPv6 via `/connections` is counted); Fake-IP mode cannot reverse-lookup domains for raw-IP direct flows bypassing the proxy; software/hardware flow offloading may bypass conntrack/TCX counters (surfaced via `doctor`/`capabilities`).
- `honk` and OpenClash/sing-box terminate intercepted TCP and open a fresh outbound socket, so per-app DSCP applies only to direct/bypassed traffic (e.g. game UDP), never proxied TCP. This is a kernel behavior shared across transparent proxies and is not promised as proxied per-app shaping.
- `qosmate` remains upstream: `zora_tag` (postrouting -160) washes untrusted client DSCP and tags before `qosmate`'s `dscptag` (-150); DSCP→HFSC mapping stays `ef/cs5→1:11`, `cs4/af41→1:12`, `cs0→1:13`, `af11/cs2→1:14`, `cs1→1:15`.

---

## 5. Kernel reconciliation, real-IP patch & monotonic runtime

- **`nft_batch.rs`**: validates every identifier/interface/MAC/CIDR/port/comment/rate bound, rejects injection, pipes `nft -c -f -` dry-run then `nft -f -` apply over stdin (no temp files), and reconciles derived tables/sets from scratch. Standalone tables remain `inet zora_block`, `inet zora_limit`, `inet zora_tag`; `/etc/nftables.d/*.nft` only contains bare chains/sets.
- **`realip.rs` / `zorad realip-patch`**: pure-Rust idempotent patcher for `/usr/share/ucode/luci/dispatcher.uc` supporting OpenWrt 23.05/24.10/25.12 `readfile` import layouts. It validates forwarded headers against `trusted_proxies.json` and `/proc/net/nf_conntrack`, rejects symlinks/non-regular inputs, writes atomically with `O_NOFOLLOW`, sets `0644`, fsyncs file + parent, and preserves `.zora-orig`. Package post-install and `zorad update` invoke it after binary placement.
- **Monotonic timers/rates**: scheduler cadence, cache TTLs, flow rates, cooldowns, pre-NTP ban deadlines, retry backoff and supervisor state use monotonic `Instant`/deadlines. Wall clock (`SystemTime`/`now_unix_secs`) is used only for persisted timestamps and day/hour keys.
- **Schedulers**: writable mode runs boot-time `sync` + `schedeval`, supervised `logread -f`, 1s base ticker (honkpoll every 1s while a live 1s viewer is active, else 2s), 10s QoS refresh, 15s WAN pulse + presence, 55s maintenance tick, and startup + 6h wallpaper refresh. Shutdown flushes WAL/dirty state and exits cleanly; `--read-only` is passive.

---

## 6. Device identity, ctnetlink & module SDK (LIVE in `zorad` & UI)

### 6.1 `zora-device-id` (LIVE)

- Wired into `zorad` (`device_id_bridge.rs`) and `luci-theme-zora` Device Inspector: opaque `DeviceId` (`dev_<32 lowercase hex>`) avoids raw MAC/IP foreign keys. `IdentityMode` is `mac` or `ip`; Docker `02:42:*` and detected shared AP/repeater MACs default to `Ip`, while normal private Wi-Fi locally-administered MACs remain `Mac` unless shared or explicitly pinned.
- Shared-MAC detection uses monotonic grace/TTL, per-IP split on shared MACs, IPv6 privacy correlation per non-shared MAC, and sticky `known_shared` protection against cap eviction.
- Merges preserve immutable base records with exact reversible undo in any order; `emit_nft_match` returns safe single-IP match expressions for shared AP MAC / Docker `02:42:*` hosts (`ip saddr` / `ip6 saddr` in IP mode; sorted `ether saddr { ... }` for alias MACs) and fails closed on unsafe/empty sets.
- Live RPCs (`devicemerge`, `devicemergeundo`, `devicepinmode`) and merge/undo + mode-pinning controls in Device Inspector are active in production.

### 6.2 `zora-ctnetlink` (LIVE)

- Wired into `zorad` (`ctnetlink_bridge.rs`): pure-Rust Netlink Conntrack collector with typed UAPI parser (no JSON DOM), `Option` byte counters so missing counters never look like resets, `NLM_F_DUMP_INTR` surfaced through `DumpResult`, bounded dump loops, Software Flow Offloading detection (`detect_flow_offload`), and automatic `/proc/net/nf_conntrack` procfs fallback.
- Offloaded flows may bypass TC/TCX after the first packet, so host reconciliation combines conntrack counters with interface statistics rather than relying on TCX alone.

### 6.3 `zora-module` / `zora-module-example` (LIVE)

- Wired into `zorad` (`module_broker.rs`, `autodirect_l1.rs`), `zora-api`, and `luci-theme-zora` (`Settings -> Modules`): built-in L1 `zora.autodirect` implements `ZoraModule` in-process, while L2 modules run as low-privilege processes over UDS (`hello` → `status`/`read`/`write` → `stop`) with `SO_PEERCRED`, `openat2` confinement, strict manifest validation (`deny_unknown_fields`, safe paths, no `.svg` UI), Ed25519 verification, atomic staging/rollback and supervisor crash backoff/circuit breaker.
- Live fixed broker RPCs are `module_list`, `module_status`, `module_read`, `module_write`, `module_manage`; live HTTP routes are `GET /api/v1/modules`, `GET /api/v1/modules/{id}/status`, `POST /api/v1/modules/{id}/{action}`, and `GET /api/v1/modules/{id}/ui/{path}` (strict CSP + `Allow-CSP-From: *` + `X-Content-Type-Options: nosniff` + `Referrer-Policy: no-referrer` + canonicalized symlink-escape protection). `Settings -> Modules` hosts module UIs in a CSP-sandboxed `iframe` bridged via `postMessage`. See [`docs/module-sdk.md`](module-sdk.md).

---

## 7. External Panel API & OpenAPI contract

- [`docs/openapi-v4.yaml`](openapi-v4.yaml) is the canonical OpenAPI 3.1.0 contract for all **9 live routes** (`/api/v1/health`, `/api/v1/schema`, `/api/v1/rpc/{method}`, `/api/v1/ws-ticket`, `/api/v1/ws`, `/api/v1/modules`, `/api/v1/modules/{id}/status`, `/api/v1/modules/{id}/{action}`, `/api/v1/modules/{id}/ui/{path}`) and CORS `OPTIONS 204`. `test/check_openapi.mjs` validates structure, unique operationIds, `$ref` resolution and cross-checks live routes against `zora-api/src/router.rs`; drift fails CI.
- Quickstart: `zorad token create --name panel --scope readonly|admin`, call `GET /api/v1/schema` (167 external RPCs), `POST /api/v1/rpc/{method}`, `/api/v1/modules*`, or mint a 30s ticket via `POST /api/v1/ws-ticket` then connect `/api/v1/ws?ticket=...`; never put permanent tokens in WS query strings. See [`docs/api.md`](api.md) for the full 177-RPC table.

---

## 8. Packaging, service lifecycle & zero-Lua deployment

- **Arch-specific APK**: `Makefile` sets `LUCI_PKGARCH:=$(ARCH_PACKAGES)` and `zora-core` requires `/usr/sbin/zorad` at build/install time. CI builds target-matching `zorad-<arch>-musl` artifacts (`x86_64`/`aarch64`) before APK compilation; release archives include the matching static binary. Zero Lua runtime, zero `jq`, zero shell `zora-update`/`zora-autodirect` scripts.
- **Service & stability guardrails**: `/etc/init.d/zorad` uses procd (`START=11`, `STOP=85`, respawn, `term_timeout 10`, `nofile=4096`), reads `/etc/zora/zorad.conf` (`ZORAD_MODE=primary|shadow`, `ZORAD_HTTP`, `ZORAD_HTTP_BIND`, `ZORAD_NICE=5`, `ZORAD_OOM_SCORE_ADJ=300`, `ZORAD_EXTRA_ARGS`), and exposes `status_detail` and `doctor`. `procd` applies `ZORAD_NICE=5`, and `zorad` self-applies `ZORAD_OOM_SCORE_ADJ=300` via `/proc/self/oom_score_adj` at startup so routing/DNS (`honk`, `dnsmasq`, `uhttpd`) always outlive telemetry under CPU/memory pressure. Primary mode registers `zora.core`; shadow mode registers `zora.v4` with `--read-only`.
- **Built-in ops & hot update**: `zorad` natively implements `doctor`, `backup` / `restore` (also wired as RPCs `doctor`, `backupcreate`, `backuprestore`), `diag-bundle`, and `update` (`updateapply`) — verifying SHA-256, pre-flighting the target-arch `zorad --version`, replacing `/usr/sbin/zorad` atomically, preserving `/etc/zora/*.json`, running `zorad realip-patch`, and never restarting `fw4`/`dnsmasq`.
- **Legacy cleanup**: package post-install/pre-remove and installers idempotently remove old Lua files, legacy shell scripts, and legacy init scripts while preserving `/etc/zora` state on normal upgrades.

---

## 9. Build, test & PVE CT 102 / VM 200 measured benchmarks

```sh
# From repository root
cd zorad
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cd ..
node test/check_openapi.mjs
node test/pbt_js.mjs
```

- Never commit compiled binaries (`zorad`, `*.bpf.o`); `.gitignore` excludes `zorad/target/`, `zorad/out/`, and BPF objects.
- Build CI compiles target-matching `zora_tcx.bpf.o` with `-mcpu=v3`, builds static `musl` `zorad-<arch>-musl`, asserts static linkage, and feeds the APK/release packaging jobs.

### 9.1 Verified PVE CT 102 / VM 200 measurements & runtime decisions

| Metric / Decision | Measured Value / Outcome |
|---|---|
| Stripped static `musl` binaries | `zorad-x86_64-musl` `~8.2 MiB` (`8.17 MiB`) · `zorad-aarch64-musl` `~6.4 MiB` |
| Live VM 200 idle `VmRSS` | `~8.1–8.9 MiB` |
| SQLite `history.db` steady `VmRSS` | `~3.65 MiB` (`Tiny`, `cache_size=-512`) / `~4.2–4.4 MiB` (`Balanced`/`Archive`, `cache_size=-2000`) |
| SQLite `logs.db` steady `VmRSS` | `~2.1–2.4 MiB` (capped `<3.8 MiB` at 50k rows) |
| SQLite-only `history.db` Flash (steady) | `Tiny (3d)` `1.91 MiB` · `Default (7d)` `3.57 MiB` · `Balanced (30d)` `10.08 MiB` · `Half-Year (180d)` `34.82 MiB` · `Year (365d)` `51.56 MiB` (with 90d hourly → daily fold) |
| Allocator decision (data-driven) | Retain **`musl mallocng`**: returns **92.3%** of freed ring RSS to the OS vs `mimalloc` **0%** returned |
| SQLite cache & procd guardrails | Tier-adaptive SQLite `cache_size` (`-512` `Tiny`, `-2000` `Balanced`/`Archive`); `ZORAD_NICE=5` via procd + `ZORAD_OOM_SCORE_ADJ=300` self-applied via `/proc/self/oom_score_adj` at startup |
