# AGENTS.md

Working notes for anyone changing this repository. Read this before editing code; most of it was learned from breaking a live router.

## What this is

`zora` (`zora-core` / `zorad` + `luci-theme-zora`) is a decoupled, zero-Lua OpenWrt console for access control, 4-way telemetry, passive AppID and QoS, WireGuard management, and SHA-256 verified hot updates. Repository: `https://github.com/rheatin/zora`.

The backend is the pure-Rust `zorad` daemon (v4.4.x) built from an **11-package pure-Rust workspace**: the `zorad` binary plus ten crates. Config and rules remain JSON under `/etc/zora/*.json`; long-term telemetry uses SQLite WAL (`history.db`), while high-churn logs and compressed timeslice snapshots live in dedicated `logs.db` + `timeslice-blobs.db` (all LIVE). There is zero Lua runtime, zero `jq`, and zero legacy shell `zora-update`/`zora-autodirect` scripts in `zora-core` or on the router.

## Branches

| Branch | Meaning |
|---|---|
| `main` | Stable release branch; v4 pure-Rust `zorad` + zero-build `luci-theme-zora` (arch-specific `zora-core` APK bundling `/usr/sbin/zorad`) |
| `feat/v4-integration` | Integration line for v4.x work: 11-package Rust workspace, SQLite history, module SDK, ctnetlink/logs-db/device-id crates, OpenAPI contract, WS/lazy-UI frontend |

## The router this runs on

```
OpenWrt 25.12.6 · kernel 6.12.112 · x86_64 · 2 GB RAM (keep at 2 GB)
package manager: apk (not opkg) · nftables 1.1.6 · iproute2 6.18 + libbpf
lucky (reverse proxy) on :1443 · honk (eBPF TPROXY) · wg-home (sing-box)
qosmate: hfsc + cake on pppoe-wan / ifb-pppoe-wan (do not modify upstream scripts)
```

Persistent config lives in `/etc/zora/*.json`; `/etc/zora/version` holds the current version string (`4.5.1`). Long-term telemetry lives in `<state_dir>/history.db` (SQLite WAL), and high-churn rings + compressed timeslice blobs live in `logs.db` (`Tiny` tier places `/tmp/zora-logs.db` on tmpfs) + `timeslice-blobs.db`; hot samples live in `/tmp/zora-*` and `/tmp/zora-v4-wal` on tmpfs to prevent flash wear. Direct router SSH runs on port `8622`; verify file permissions and LF line endings when deploying manually via `scp` or `ssh`. `zorad` is a compiled static musl binary; `luci-theme-zora` has no build step.

## Non-negotiable constraints

1. Never interrupt the LAN. Do not run `fw4 reload`, `dnsmasq restart`, or any service restart on a scheduled path. A scheduled feed refresh once reloaded the firewall and broke LAN connectivity. `dnsmasq` blocklist changes use `chmod 644` + `SIGHUP` only.
2. Never block a trusted proxy. Every reverse-proxied service sits behind the address in `trusted_proxies.json`; `realip-patch` and the external API rate limiter validate `X-Forwarded-For` / `X-Real-IP` only from trusted peers.
3. Reconcile derived artifacts instead of appending. Recompute QoS nft sets, the honk bypass include, and `zora_block` / `zora_limit` / `zora_tag` from scratch on every apply (`nft_batch.rs` dry-runs with `nft -c -f -`, then applies over stdin) so deleting a rule deletes its entries.
4. Keep every state and kernel mismatch fixable from the UI rather than requiring SSH.
5. `--read-only` must remain 100% passive: no `history.db`/`logs.db` creation or mutation, no JSON import, no nftables/dnsmasq writes, no background scheduler side effects.
6. Never regress the eBPF coexistence contract: TCX programs attach with `BPF_F_BEFORE` and return `TCX_NEXT (-1)` on every path; never return `TCX_PASS`/`TCX_DROP`, never attach to bridge slaves, `pppoe-*`, `ifb-*`, or PPPoE parent NICs.

## Environment traps that have already bitten

| Trap | Symptom | Rule |
|---|---|---|
| `zora-core` APK arch mismatch | APK installs on the wrong arch or fails because `/usr/sbin/zorad` is missing | Keep `LUCI_PKGARCH:=$(ARCH_PACKAGES)`; `zora-core` bundles the target-arch static `/usr/sbin/zorad` (build CI downloads/verifies `zorad-<arch>-musl` first) |
| `tar` deploy from the workspace | Static web assets return `403 Forbidden` and LuCI breaks | Run `chmod 644` on web assets and `755` on directories after every deploy because uhttpd runs as non-root |
| Python/Windows editor writes CRLF | `#!/bin/sh\r` init script or JS/ucode breaks; hot update rejects CRLF | Normalize every edited file to LF; verify before deploying |
| `git reset --hard` moves the working tree | The next `scp` deploys stale code to the router | Check `git status` before deploying |
| `/etc/nftables.d/*.nft` is included inside the fw4 table | A `table` declaration causes a syntax error and fw4 drops every rule | Put only bare chains and sets in `/etc/nftables.d/*.nft`; standalone tables live elsewhere and are loaded via `nft -f` |
| dnsmasq drops the AD bit | `dnscheck.tools` marks every DNSSEC row as FAIL even when upstream validates | Append `proxy-dnssec` to `/etc/dnsmasq.conf` because UCI `proxy_dnssec` is ignored, then restart dnsmasq |
| dnsmasq ignores mode `600` include files | Blocklist silently not loaded | `zorad` writes dnsmasq-visible files `0644`; verify after any manual deploy |
| honk exits on NFQUEUE netlink errors | `NFQUEUE listener failed: unexpected netfilter netlink message`; procd stops respawning after 5 tries per hour and DNS/proxy stop | Keep `/etc/init.d/honk-watch` polling every 30s to restart honk instead of relying on procd alone |
| eBPF BTF stripped from `.bpf.o` | `aya` cannot load TCX programs or verifier rejects | Compile with `clang -O2 -g -target bpf -mcpu=v3` and never `llvm-strip -g` the BPF object |
| SQLite opened `immutable=1` while live WAL exists | Stale reads / missing latest commits | Live read-only opens use `mode=ro` whenever `-wal` exists; `immutable=1` only for explicit static snapshots with no WAL |
| Fresh SQLite DB without `auto_vacuum=INCREMENTAL` | DB cannot shrink after pruning | Set `PRAGMA auto_vacuum=INCREMENTAL` before WAL/table creation on fresh DBs |
| Monotonic vs wall clock mixed in timers | NTP step causes bans/rates/backoff to jump or expire incorrectly | Use `std::time::Instant` / monotonic deadlines for timers, rates, cooldowns and backoff; wall clock only for display/DB day keys |
| `PACKET_IGNORE_OUTGOING` unsupported | Linux 5.15 AF_PACKET fallback setsockopt fails | Ignore `ENOPROTOOPT` on the optional socket option; keep cBPF filter masks aligned with `extract_udp53_dns_payload` |

## Architecture and module layout

### Backend workspace (`zorad/`, 11 packages = `zorad` binary + 10 crates)

- `zorad/src/main.rs` — CLI (`serve`, `token create|list|revoke`, `realip-patch`, `doctor`, `backup`, `restore`, `diag-bundle`, `update`, `--version`, `--help`), config flags, startup `ZORAD_OOM_SCORE_ADJ=300` self-application via `/proc/self/oom_score_adj`, dual transport startup, signal handling and final WAL/state flush.
- `zora-core` — dispatcher and runtime state:
  - `rpc/` split: `mod.rs` (`ZoraDispatcher`, config, shared state), `dispatch.rs`, `devices.rs`, `system.rs`, `telemetry.rs`, `helpers.rs`, tests.
  - Domain RPC modules: `rpc_appid.rs`, `rpc_policy.rs`, `rpc_security.rs`, `rpc_system.rs`, `rpc_telemetry.rs`, `rpc_write_{apps_feeds,config,firewall,notify,proxy_wg,qos_domains}.rs`, `write_util.rs`, plus live bridges `autodirect_l1.rs`, `ctnetlink_bridge.rs`, `device_id_bridge.rs`, `logs_bridge.rs`, `module_broker.rs`, `ops.rs`. Total **177 RPCs**: **72 read-only + 95 admin writes + 10 internal-only** (including `doctor`, `backupcreate`, `backuprestore`, `module_list`, `module_status`, `module_read`, `module_write`, `module_manage`, `devicemerge`, `devicemergeundo`, `devicepinmode`).
  - `scheduler/` split: `runner.rs` (in-process Tokio loops), `honk_poll.rs` (1s demanded / 2s idle honk+conntrack poll, 10s QoS refresh, 15s WAN pulse/presence, 55s tick, 6h wallpaper), `appstats.rs`, `presence.rs`, `maintenance.rs`, `parsers.rs`, tests.
  - Storage/state: `state.rs` (JSON atomic state, `StorageTier`, memory watermarks), `history_db.rs` (SQLite WAL long-term history), `logs_bridge.rs` (`logs.db` + `timeslice-blobs.db`), `app_ledger.rs`, `timeslice.rs`, `snapshot.rs` (1s `arc-swap` single-flight hub), `ringlog.rs`, `wal.rs` (crash-safe delta WAL), `nft_batch.rs` (validated atomic `nft -c -f -` / `nft -f -` batches), `netlink.rs` (rtnetlink + nfnetlink), `honk.rs` (HTTP/1.1 keep-alive client), `realip.rs` (`zorad realip-patch`), `dns_fallback.rs` (Linux 5.15 AF_PACKET cBPF passive DNS fallback + `logread` fallback).
- `zora-ubus` — pure-Rust ubus wire/blobmsg server/client (`zora.core` primary, `zora.v4` shadow); no `libubus.so`/`libubox.so`.
- `zora-api` — `axum 0.8` HTTP/WS External Panel API on `127.0.0.1:9530` (OpenAPI 3.1.0, **9 live routes**: `GET /api/v1/health`, `GET /api/v1/schema`, `POST /api/v1/rpc/{method}`, `POST /api/v1/ws-ticket`, `GET /api/v1/ws`, `GET /api/v1/modules`, `GET /api/v1/modules/{id}/status`, `POST /api/v1/modules/{id}/{action}`, `GET /api/v1/modules/{id}/ui/{path}`): token digests/scopes, 30s single-use WS tickets, first-frame auth → `auth_ok`, RFC 7396 telemetry deltas with 30-tick full checkpoints, `resync`/`subscribe`, ETag/gzip/CORS/rate-limit, and CSP-sandboxed static module UI serving. **167 external RPCs** exposed; 10 internal RPCs permanently `403`.
- `zora-ebpf` — `aya 0.16` CO-RE TCX L2/L3 observer, passive DNS ringbuf, PERCPU maps, fallback mode.
- `zora-geoip` — offline `ip2region` `.xdb` GeoIP manager.
- `zora-module` + `zora-module-example` — **LIVE** L1/L2 module SDK wired into `zorad` & UI: built-in L1 `zora.autodirect` + hardened L2 UDS broker (`SO_PEERCRED`, `openat2` confinement, strict manifest, Ed25519 verification, atomic installer, supervisor backoff), live ubus methods (`module_list`, `module_status`, `module_read`, `module_write`, `module_manage`), live HTTP broker & CSP static UI routes, `Settings -> Modules` tab, and reference L2 module. See `docs/module-sdk.md`.
- `zora-ctnetlink` — **LIVE** pure-Rust Netlink Conntrack collector wired into `zorad`: UAPI parser, delta tracker, dump loop (`NLM_F_DUMP_INTR`), Software Flow Offloading detection, and procfs fallback.
- `zora-logs-db` — **LIVE** dedicated high-churn `logs.db` SQLite WAL + `timeslice-blobs.db` gzip blob store (`dns_log`, `flow_log`, `evlog`, `timeslice_blobs`) wired into `zorad`; tier-aware path (`Tiny` → `/tmp/zora-logs.db`, `Balanced`/`Archive` beside `history.db`).
- `zora-device-id` — **LIVE** stable device identity (`dev_<32 hex>`) wired into `zorad` & Device Inspector UI: dual-stack resolver, shared AP MAC & Docker `02:42:*` safe single-IP nftables blocking, reversible merge/undo (`devicemerge`, `devicemergeundo`), and mode pinning (`devicepinmode`).

### Storage design, allocator & PVE measured footprint

- `history.db` (**LIVE** in `zora-core`): long-term traffic 1m/1h/1d, app hourly/daily, ledger and presence; `meta.sqlite_only == "1"` gates SQLite-only history (config/rules JSON untouched). Tier-adaptive SQLite `cache_size` (`-512` Tiny, `-2000` Balanced/Archive), batched single-transaction writes on 900s checkpoint + graceful shutdown `wal_checkpoint(TRUNCATE)`; corrupt DBs are quarantined, not silently discarded. Adaptive `StorageTier`: `tiny` (<384 MB RAM or <32 MB free), `balanced` (<1 GB RAM or <256 MB free), `archive` (otherwise). Optional external `history_db_path` is validated, migrated live via `VACUUM INTO`, and exposed through `sqlite_only`, `history_mode`, `storage_tier`, `active_history_db_path`, `configured_history_db_path`, `restart_required`.
- `logs.db` + `timeslice-blobs.db` (**LIVE** via `zora-logs-db`): isolated high-churn rings (`dns_log`, `flow_log`, `evlog`) + gzip-compressed timeslice blobs (`Tiny` places `/tmp/zora-logs.db` on tmpfs) so log churn never bloats the 1-year `history.db`. `--read-only` never creates/mutates either DB or runs JSON import.
- **PVE CT 102 / VM 200 verified measurements & guardrails**: stripped static musl binaries `zorad-x86_64-musl` ~8.2 MiB (`8.17 MiB`), `zorad-aarch64-musl` ~6.4 MiB; VM 200 idle `VmRSS` `~8.1–8.9 MiB`; `history.db` steady `VmRSS` `~3.65 MiB` (`Tiny`, `-512`) / `~4.2–4.4 MiB` (`Balanced`/`Archive`, `-2000`); `logs.db` steady `VmRSS` `~2.1–2.4 MiB` (`<3.8 MiB` at 50k rows); SQLite-only `history.db` steady Flash `1.91 MiB` (`Tiny 3d`) / `3.57 MiB` (`Default 7d`) / `10.08 MiB` (`Balanced 30d`) / `34.82 MiB` (`Half-Year 180d`) / `51.56 MiB` (`Year 365d`, 90d hourly → daily fold). Retain `musl mallocng` (returns 92.3% freed ring RSS vs `mimalloc` 0% returned); run with `ZORAD_NICE=5` via procd + `ZORAD_OOM_SCORE_ADJ=300` self-applied via `/proc/self/oom_score_adj` at startup.

### Frontend (`luci-theme-zora/`)

- Zero-build theme shell in `ucode/template/themes/zora/{header,footer,sysauth}.ut` and flat Light/Dark token CSS in `htdocs/luci-static/zora/{cascade.css,logo.svg}`.
- Vanilla JS LuCI `baseclass` modules under `htdocs/luci-static/resources/`: `menu-zora.js`, split `view/zora/overview.js` + `zora/overview/{bento,format,time_slice,trend_drawer,icon_picker,inspector,inspector_apps,inspector_endpoints,inspector_flows_history}.js` (including Device Inspector merge/undo and identity-mode pinning), and `zora/settings.js` + **9 lazily loaded Settings tabs** `zora/settings/{appearance,guard,feeds,qos,wg,notify,modules,system,logs}.js` via `L.require('zora.settings.<tab>')`.
- All RPC reads/writes stay permanently on LuCI `/ubus` (`zora/rpc.js`). WebSocket is strictly the real `zora-api` telemetry stream, explicitly opted in (`window.__ZORA_WS_URL` or standalone token/ticket), requires `auth_ok`, handles full/delta RFC 7396 snapshots, and latches permanent `/ubus` fallback on 4001/auth failure. Stock LuCI pages never probe an implicit WS endpoint.
- Card titles use short 1-word English labels (`Clients`, `Gateway`, `Real-Time`, `Topology`, `Activity`, `History`, `Latency`, `Apps`, `Flows`, `Direct`, `Security`, `Domains`, `Curfew`, `QoS`) and concise Chinese labels switched live by `zora/i18n.js`, persisted in `localStorage` and `/etc/zora/ui_prefs.json`.
- `luci-theme-bootstrap` remains installed as the Theme Fallback. `docs/openapi-v4.yaml` is the canonical External Panel API contract (OpenAPI 3.1.0, 9 live routes, drift-checked by `test/check_openapi.mjs`).

### Kernel nftables tables

```
nft table inet zora_block (/usr/share/nftables.d/ruleset-post/90-zora-block.nft)
  user_pre_input / user_pre_forward / user_ip_input / user_ip_forward (O(1) set counters)

nft table inet zora_limit (/usr/share/nftables.d/ruleset-post/92-zora-limit.nft)
  limit_fwd / limit_in / limit_out (per-device rate limit + hysteresis soft conntrack cap)

nft table inet zora_tag   (postrouting -160, pure DSCP tagger before qosmate)
  oifname != "pppoe-wan" return; auto-washes untrusted client DSCP to cs0 before tagging

nft table inet dscptag    (qosmate, postrouting mangle = -150)
  meta priority set ip dscp map @priomap  -> hfsc class
```

DSCP values map to HFSC classes as follows:

- `ef` and `cs5` map to `1:11`
- `cs4` and `af41` map to `1:12`
- `cs0` maps to `1:13`
- `af11` and `cs2` map to `1:14`
- `cs1` maps to `1:15`

## Proxied traffic shaping limit

honk terminates every intercepted TCP connection and opens its own outbound socket. Any DSCP value marked on a client packet never reaches the WAN because honk generates a fresh outbound skb.

Per-app DSCP therefore applies only to traffic that bypasses honk, such as game UDP and flows resolved to a real address. Testing under OpenClash measured 930 marked packets on the LAN leg and zero `tos 0x80` packets on `pppoe-wan`; honk shares this kernel behavior.

Do not promise per-app shaping for proxied apps. The only viable choices are assigning a separate honk outbound per app or accepting the limit.

## Application identification and live telemetry

honk replaces OpenClash on this router and changes the telemetry source:

- The native API (`/api/v1/connections`, `127.0.0.1:9527`) reports the real client address, domain, outbound group, and byte counters. Because `dial_mode: domain++` preserves real destination addresses, no fake-IP reversal or conntrack join is needed.
- Proxied flows bypass conntrack. honk intercepts with eBPF TPROXY, so `/proc/net/nf_conntrack` records direct traffic only. Accounting built solely on conntrack silently drops every proxied byte.
- Short connections live roughly ten seconds. A 55-second poll misses most of them, so the in-process scheduler runs `honkpoll` every 1s while a live 1s viewer is active and every 2s idle, `qosrefresh` every 10s, `wanpulsesample` + presence every 15s, and `tick` every 55s.
- The two honk APIs do not share connection IDs. Node names appear only in the Clash-compatible `/connections` endpoint (`chains[1]` is the leaf and `chains[#]` is the group), while the native API leaves `chain` empty. Join both feeds on the four-tuple `srcIP:srcPort|dstIP:dstPort` rather than `id`.
- Match applications by hostname or address only. Port-only guesses create false positives; `tcp/6000-9000` carries Home Assistant, access points, and torrent clients, which once misattributed 8 MB of Home Assistant traffic to King of Glory.
- Passive DNS uses eBPF TCX ringbuf capture on Linux 6.6+; on Linux 5.15 or `--no-ebpf`, `dns_fallback.rs` uses pure-Rust Linux `AF_PACKET` + cBPF UDP/53 capture (no `tcpdump` fork), falling back to dnsmasq `logread` lines when `CAP_NET_RAW` is unavailable.

## Verification recipes

```sh
# daemon health, version, service status, self-diagnostics, external API liveness
/usr/sbin/zorad --version
/etc/init.d/zorad status_detail
/etc/init.d/zorad doctor
curl -fsS http://127.0.0.1:9530/api/v1/health

# health, diagnostics, modules, and QoSmate 5-tier read-only summary
ubus call zora.core selfcheck
ubus call zora.core syshealth
ubus call zora.core doctor
ubus call zora.core module_list

# capability discovery, storage tier/DB paths, and dashboard snapshot
ubus call zora.core capabilities
ubus call zora.core storagestatus
ubus call zora.core modules_snapshot '{"wants":"live_chart,proxy_map,device_timeline"}'
ubus call zora.core proxymap
ubus call zora.core devicetimeline
ubus call zora.core ebpfstats

# state vs kernel (standalone table)
ubus call zora.core iplist '{"limit":"0"}'
nft list set inet zora_block blocked_ip4

# verify the pure DSCP tagger fired
nft list table inet zora_tag | grep 'ip dscp'

# dual-source 4-way traffic (direct/proxy x in/out)
ubus call zora.core trafficlive '{"range":"today"}'

# feed refresh must not rebuild the ruleset
nft -a list set inet zora_block blocked_ip4 | grep -o 'handle [0-9]*'   # before/after

# verify scheduler / tmpfs telemetry and history DB
ubus call zora.core honkpoll
ls -lh /etc/zora/history.db* /tmp/zora-* /tmp/zora-v4-wal

# version and hot update check
cat /etc/zora/version
ubus call zora.core updatecheck

# workspace tests + OpenAPI drift + frontend invariants
cd zorad && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings
node test/check_openapi.mjs
node test/pbt_js.mjs
```

## Style

Write terse code with comments that explain why. Do not add new dependencies without asking. Delete dead code instead of keeping it behind a flag.
