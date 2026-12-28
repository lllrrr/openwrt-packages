# Zora v4.0 Architecture — Pure Rust + CO-RE eBPF (`zorad`)

> **Branch**: `main` (hybrid v3 Lua + v4 `zorad` release line; `v4/rust-ebpf-core` merged).
> **Target platform**: OpenWrt 25.12.6+ (live-validated on OpenWrt 25.12.7 · Linux kernel `6.12.122`, CO-RE BTF + TCX) · `x86_64` / `aarch64` · 2 GB RAM budget.
> **Milestone Status**: **M4 CODE-COMPLETE & LIVE-VALIDATED** — **`162/162` RPCs** (`18` M1 read-only + `46` M2 read-only + `88` M3 write RPCs + `10` internal RPCs / `2s`/`10s`/`15s`/`55s` Tokio background schedulers) across `zora-ubus` and `:9530` External Panel API (`152` external = `64` `readonly` + `88` `admin`; `10` internal permanently blocked `403` on `:9530`), plus procd service lifecycle (`/etc/init.d/zorad`), automated shadow parity diff (`scripts/v4-shadow-diff.sh`), dual-arch hybrid release packaging, and 1-command rollback. See [Section 9](#9-m4-shadow-validation-cutover--rollback-runbook).

---

## 1. Vision & Design Principles

Zora v4.0 replaces the v3 multi-process Lua 5.1 / shell stack (`rpcd/zora.core` + 19 Lua modules + `zora-watch` + `zora-dnslearn` + `tcpdump` polling) with **`zorad`**: a **single static `musl` binary** written in Rust with embedded Clang CO-RE eBPF TCX programs loaded via `aya`.

### Core Invariants

1. **Zero Runtime Dependencies**: `zorad` is statically linked against `musl` (`statically linked` / `not a dynamic executable`). It requires **zero** Lua, **zero** ucode backend scripts, **zero** `zora-watch`, **zero** `tcpdump`, and **zero** shared libraries (`libubus.so`, `libubox.so`, `libblobmsg_json.so`, `libbpf.so`, `libelf.so`).
2. **Non-Negotiable Router Constraints Preserved**:
   - **Never interrupt the LAN**: scheduled paths never run `fw4 reload`, `dnsmasq restart`, or any service restart.
   - **Never block a trusted proxy**: addresses in `/etc/zora/trusted_proxies.json` are permanently exempt from auto-ban and respected when resolving `X-Forwarded-For`.
   - **Reconcile from scratch**: derived artifacts (`nftables` sets, DSCP maps, `honk` bypass includes) are always recomputed declaratively rather than appended.
   - **Flash wear protection**: persistent config remains in `/etc/zora/*.json` (wire- and file-compatible with v3.10.x); high-frequency telemetry samples live exclusively in memory and `/tmp/zora-*` (tmpfs).
3. **Zero-Downtime Shadow Rollout (M1 -> M2 -> M3)**:
   - In **M1 & M2 (COMPLETE — `64/162` read-only RPCs)**, `zorad` registers on ubus as **`zora.v4`** alongside production `zora.core` (strictly read-only), enabling side-by-side parity verification across 100% of read-only RPCs without touching LuCI, `/etc/zora/*`, or firewall tables.
   - In **M3 (CODE-COMPLETE — `162/162` RPCs + 10 Tokio schedulers)**, all `88` write/kernel RPCs and `10` internal RPCs (`2s`/`10s`/`15s`/`55s` Tokio background loops) are implemented. Operators first run a **`--read-only` shadow soak** on `zora.v4` (rejecting write/internal RPCs and keeping schedulers 100% passive with zero disk/kernel mutations), then cut over live to **`zora.core`** and retire `zora-watch` / `zora-dnslearn` / `rpcd/zora.core`.

---

## 2. Dual Transport Architecture

Both transports feed a **single shared async RPC Dispatcher** (`Arc<AppState>`), guaranteeing identical semantics, JSON schemas, and relaxed parameter handling between local LuCI/CLI callers and remote web/mobile panels.

```text
  +--------------------------+              +-------------------------------------+
  | LuCI / ubus CLI / scripts|              | External Web / Mobile Panel         |
  | (on-router ubus caller)  |              |  └─► Lucky TLS Reverse Proxy (:1443)|
  +------------+-------------+              +------------------+------------------+
               | /var/run/ubus/ubus.sock                       | HTTP/1.1 + WS (127.0.0.1:9530)
               v                                               v
  +------------+-------------+              +------------------+------------------+
  | Transport A: zora-ubus   |              | Transport B: axum 0.8 API Server    |
  |  • Pure-Rust ubus wire   |              |  • GET  /api/v1/health              |
  |  • Server/Client split   |              |  • GET  /api/v1/schema (ETag/gzip)  |
  |  • UBUS_MAX_MSGLEN 1 MiB |              |  • POST /api/v1/rpc/{method}        |
  |  • M1/M2: zora.v4        |              |  • POST /api/v1/ws-ticket           |
  |  • M3:    zora.core      |              |  • GET  /api/v1/ws (full+delta push)|
  +------------+-------------+              |  • Optional --web-dir static SPA    |
               |                            +------------------+------------------+
               |                                               | Auth + RBAC + CORS + RL
               |                                               | (10 internal RPCs blocked)
               +-----------------------+-----------------------+
                                       v
                     +-----------------+-----------------+
                     |   Shared Async RPC Dispatcher     |
                     |   • Relaxed param compat layer    |
                     |   • arc-swap Hot Snapshot Hub     |
                     |   • Delta WAL (/tmp/zora-v4-wal)  |
                     |   • /etc/zora/*.json atomic store |
                     +--------+-----------------+--------+
                              |                 |
                              v                 v
                 +------------+---+       +-----+--------------------+
                 | aya 0.16 eBPF  |       | Honk Keep-Alive Pool +   |
                 | PERCPU TCX     |       | Pure-Rust Netlink + /proc|
                 +----------------+       +--------------------------+
```

### 2.1 Transport A — Pure-Rust `zora-ubus` (`/var/run/ubus/ubus.sock`)

`zorad` implements the OpenWrt `ubus` binary protocol and `blobmsg` codec directly in Rust without linking `libubus.so`:

- **Server/Client Socket Split**:
  - **Server socket**: dedicated long-lived Unix domain connection to `/var/run/ubus/ubus.sock` that registers the object (`zora.v4` in M1/M2; `zora.core` in M3), publishes method signatures, and services inbound `UBUS_MSG_INVOKE` requests concurrently on Tokio tasks.
  - **Client socket(s)**: independent outbound Unix socket(s) used whenever `zorad` invokes system objects (e.g., `network.interface.*`, `system`, `luci-rpc`). Separating client and server sockets eliminates self-deadlock and head-of-line blocking under bursty LuCI dashboard polling.
- **Signature & Session Compatibility**:
  - Every published method includes `UBUS_ATTR_SIGNATURE` containing its parameter policy **plus** `ubus_rpc_session` (`BLOBMSG_TYPE_STRING`), ensuring `uhttpd-mod-ubus` and LuCI `rpc.declare` pass session tokens without schema rejection.
- **Wire Reply Framing**:
  - Each invocation emits `UBUS_MSG_DATA` carrying the serialized `blobmsg` table followed immediately by `UBUS_MSG_STATUS` with status code `0` (`UBUS_STATUS_OK`), or an appropriate `UBUS_STATUS_*` error frame on invalid input / permission error.
- **Message Size Bound (`UBUS_MAX_MSGLEN = 1048576`)**:
  - Enforces the 1 MiB `ubusd` wire limit (`1048576` bytes, matching OpenWrt 24.10/25.12 `ubusd`). Oversized list/series responses apply deterministic truncation or pagination before framing so `ubusd` never drops the peer socket.
- **Parallel Coexistence & Cutover**:
  - **Shadow Soak (`--read-only`)**: registers `zora.v4` (non-invasive shadow object; legacy `zora.core` continues serving LuCI untouched while write/internal RPCs are rejected and background schedulers stay passive).
  - **M3 Live Cutover**: removes `--read-only` and switches `--ubus-object` to `zora.core` with full `162/162` RPC parity and active Tokio schedulers.

### 2.2 Transport B — `axum 0.8` External Panel API (`127.0.0.1:9530`)

Built with `axum 0.8` and `tokio`, listening on loopback **`127.0.0.1:9530`** by default (intended to sit behind **Lucky** TLS reverse proxy on `:1443`). Passing `--web-dir <dir>` optionally serves a standalone static SPA from disk (with `index.html` fallback and canonical path-traversal rejection).

#### Endpoints

| Method & Path | Auth Required | Scope | Purpose |
|---|---|---|---|
| `GET /api/v1/health` | No | Public | Minimal liveness probe (`status`, `version`, `ebpf_mode`, `uptime_sec`); leaks no LAN/client data |
| `GET /api/v1/schema` | Bearer | `readonly`+ | Machine-readable catalog of externally exposed RPCs, required scopes, and parameter schemas |
| `POST /api/v1/rpc/{method}` | Bearer | `readonly` or `admin` | Invokes any non-internal RPC method with a JSON object body; returns JSON result |
| `POST /api/v1/ws-ticket` | Bearer | `readonly`+ | Mints a **30-second single-use** opaque WebSocket ticket bound to token scope and `Origin` |
| `GET /api/v1/ws` | First-Frame | `readonly`+ | Full-duplex WebSocket for real-time telemetry push + multiplexed RPC calls |

#### Security Model

1. **Token CLI Management**:
   - `zorad token create --name <label> --scope <readonly|admin>` generates a cryptographically random bearer token (`zora_tok_<base64url>`), prints the plaintext **once**, and persists only its metadata and SHA-256 hex digest.
   - `zorad token list` displays token IDs, labels, scopes, creation timestamps, and last-used timestamps (never secrets).
   - `zorad token revoke <id>` atomically removes the digest from `/etc/zora/api_tokens.json` (`0600`). **M1 note**: `zorad` loads `/etc/zora/api_tokens.json` read-only at startup, so atomic `0600` token `create`/`revoke` changes take effect on `zorad` reload/restart (live hot-reload planned for M2/M3).
2. **At-Rest Digest Storage**:
   - Stored in `/etc/zora/api_tokens.json` via atomic write-then-rename with strict **`0600`** permissions (`root:root`). Raw tokens are never written to disk or logs.
3. **Constant-Time Verification**:
   - Incoming bearer tokens are SHA-256 hashed and compared against stored 32-byte digests using **`subtle::ConstantTimeEq`** to eliminate timing side-channels.
4. **Scope-Based RBAC (`readonly` vs `admin`)**:
   - `readonly`: permitted to call `GET /api/v1/schema`, all 64 M1+M2 read-only RPCs (100% read-only coverage), and subscribe to read-only WS telemetry channels.
   - `admin`: permitted to call all 152 externally exposed RPCs (`64` read-only + `88` M3 write RPCs). When `--read-only` shadow mode is enabled, all `88` write RPCs (and `10` internal RPCs on ubus) are rejected before handler entry with HTTP `403` / `UBUS_STATUS_PERMISSION_DENIED`.
5. **WebSocket Authentication (Zero Query-String Secrets)**:
   - **Query-string `?token=...` is strictly banned**: any upgrade request carrying `token` or `access_token` in the URL query string is rejected immediately (`400 Bad Request`) so bearer credentials never enter Lucky access logs, proxy caches, or browser `Referer` headers.
   - **First-Frame Auth**: after upgrade, the client has a **3-second deadline** to send `{"type":"auth","token":"zora_tok_..."}` (or `{"type":"auth","ticket":"..."}` using a 30s single-use ticket from `POST /api/v1/ws-ticket`). Missing, invalid, or expired auth closes the socket immediately with WebSocket close code **`4001`**.
6. **Strict CORS Allowlist & CSWSH Defense**:
   - HTTP responses apply an explicit origin allowlist (`--cors-origin` / config file; wildcard `*` is rejected for authenticated routes).
   - `GET /api/v1/ws` strictly validates the `Origin` header against the same allowlist before upgrading, blocking Cross-Site WebSocket Hijacking (CSWSH).
7. **Auth-Failure Rate Limiter**:
   - Per-client-IP sliding window capped at **10 authentication failures per minute** (`429 Too Many Requests` on HTTP; immediate close on WS). `X-Forwarded-For` / `X-Real-IP` is honored **only** when the direct peer address matches `/etc/zora/trusted_proxies.json`.
8. **10 Internal RPCs Never Exposed Externally**:
   - The 10 scheduler/daemon-internal RPCs (`ensure_dnsmasq`, `exportfile`, `feedrefreshdue`, `honkpoll`, `logevent`, `ouienrich`, `probe`, `qosrefresh`, `tick`, `wanpulsesample`) are **never routed** on `:9530` — requests are permanently blocked with `403` even with an `admin` token.
9. **Relaxed Parameter Compatibility Layer**:
   - Legacy v3 callers (LuCI JS / `ubus call`) often serialize booleans and integers as strings (`"1"`, `"0"`, `"true"`, `"30"`) and escape Lua keywords (`on_`, `type_`).
   - The shared dispatcher's serde deserializer accepts both native JSON types (`true`, `30`) and v3 string representations (`"true"`, `"1"`, `"30"`), as well as legacy field aliases (`on_` / `on`, `type_` / `type`), ensuring 100% backward compatibility while keeping external panel APIs ergonomic.

### 2.3 HTTP Compression, Weak `ETag` & WebSocket Delta Protocol

To minimize WAN/mobile bandwidth and CPU overhead behind Lucky `:1443`, `zora-api` optimizes both HTTP and WebSocket framing without external C dependencies:

#### HTTP `:9530` (`flate2` Pure-Rust `gzip` + RFC 9110 Weak `ETag`)

- **Transparent `gzip` Compression**: uses `flate2` (`rust_backend`, zero `libz` C linkage). When a client sends `Accept-Encoding: gzip` (without disabling via `q=0` / `q=0.0`) and the serialized JSON body is **`>= 1024` bytes**, the response is compressed with `Content-Encoding: gzip` and `Vary: Accept-Encoding, Origin`. Bodies `< 1024` bytes stay uncompressed.
- **Weak `ETag` & `304 Not Modified`**: enabled on `GET /api/v1/schema` and read-only `POST /api/v1/rpc/{method}` responses (never emitted on write RPCs).
  - Tag format: `ETag: W/"<16hex>"` computed from the first 8 bytes of the SHA-256 digest of the **uncompressed** JSON payload (consistent across compressed and uncompressed requests).
  - Conditional requests carrying `If-None-Match` (supporting `*`, weak/strong prefix stripping, and comma-separated lists) return **`304 Not Modified`** with an empty body and matching `ETag` / `Vary` headers.

#### WebSocket `/api/v1/ws` Monotonic Delta Push

After `auth_ok`, the server streams 1-second telemetry ticks using a sequence-tracked RFC 7396 JSON Merge Patch protocol (`WS_FULL_CHECKPOINT_INTERVAL = 30`):

| Frame Direction | `type` / `mode` | Payload Structure | Behavior |
|---|---|---|---|
| Server -> Client | `telemetry` / `mode: "full"` | `{"type":"telemetry","mode":"full","seq":N,"data":{...}}` | Sent on initial connect, every **30 ticks** (automatic checkpoint), after broadcast lag (`RecvError::Lagged`), after client `resync`, or when delta mode is opted out |
| Server -> Client | `telemetry` / `mode: "delta"` | `{"type":"telemetry","mode":"delta","seq":N,"base_seq":N-1,"patch":{...}}` | RFC 7396 JSON Merge Patch against `base_seq`: unchanged keys omitted, deleted keys set to `null`, nested objects diffed recursively, changed primitives/arrays replaced wholesale |
| Client -> Server | `resync` | `{"type":"resync"}` | Immediately replies with a `mode: "full"` frame carrying the latest cached broadcast snapshot (resets checkpoint counter) |
| Client -> Server | `subscribe` | `{"type":"subscribe","delta":false}` | Opts out of RFC 7396 patches (`delta: false` forces `mode: "full"` on every tick; `delta: true` re-enables delta mode starting from a fresh full frame) |

### 2.4 Modular `zora-core` RPC Layout (`162/162` RPCs + Background Schedulers)

To keep the shared async dispatcher clean and maintainable across all `162/162` RPCs, `zora-core` organizes read-only handlers (`64`), shared write/security primitives (`write_util.rs`), domain-scoped M3 write modules (`88`), and internal RPCs / background Tokio schedulers (`10`) into dedicated modules:

| Module (`zorad/crates/zora-core/src/`) | Count | Scope | Implemented RPC Methods & Responsibilities |
|---|---:|---|---|
| `rpc.rs` | **18** | M1 Core (`readonly`) | Dispatcher core, relaxed param layer, `--read-only` pre-dispatch gate, `arc-swap` hub & 18 M1 read-only RPCs (`status`, `capabilities`, `syshealth`, `ipv6get`, `trafficlive`, `liveflows`, `proxymap`, `modules_snapshot`, `devicetimeline`, `dashboard`, `selfcheck`, `feedlist`, `feedpresets`, `geoipstatus`, `wgget`, `tunnelsget`, `list`, `ebpfstats`) |
| `rpc_telemetry.rs` | **7** | M2 Telemetry (`readonly`) | `trafficseries`, `trend`, `devicetraffic`, `wanpulse`, `wanpulseseries`, `proxyledger`, `flows` |
| `rpc_appid.rs` | **5** | M2 AppID (`readonly`) | `applist`, `appstats`, `appendpoints`, `devapps`, `siglist` |
| `rpc_security.rs` | **7** | M2 Security / DNS / Ingress (`readonly`) | `dnsradar`, `domainhits`, `domainlist`, `ingressradar`, `iplist`, `blockaudit`, `loglist` |
| `rpc_policy.rs` | **12** | M2 Policy & Rules (`readonly`) | `grouplist`, `schedlist`, `portlist`, `portpresets`, `qoslist`, `gameqosget`, `tagview`, `wllist`, `knownlist`, `proxylist`, `autoget`, `autodirectview` |
| `rpc_system.rs` | **15** | M2 System & Config (`readonly`) | `storagestatus`, `evloglist`, `prefsget`, `featuresget`, `customiconsget`, `iconsearch`, `notifyget`, `alertcfgget`, `dailyreportpreview`, `exportconfig`, `adguardstatus`, `stuncheck`, `updatecheck`, `updatestatus`, `wallpaperget` |
| `write_util.rs` | — | M3 Shared Write Primitives | Atomic `0644`/`0600` pre-write persistence, unified `ParsedCidr::overlaps` trusted-proxy engine, hardened SSRF guard (manual redirect re-validation + DNS IP pinning + streaming cap), symlink-safe canonicalization |
| `rpc_write_config.rs` | **16** | M3 Config / Storage / Update (`admin`) | 16 config, storage, logs, wallpaper & hot-update write RPCs (`prefsset`, `featuresset`, `customiconset`, `deviceiconset`, `rename`, `knownadd`, `storageclean`, `storagepolicyset`, `evlogclear`, `evlogdebug`, `importconfig`, `importfile`, `trafficreset`, `wallpaperrefresh`, `wallpaperupload`, `updateapply`) |
| `rpc_write_notify.rs` | **11** | M3 Notify / Alert / Auto (`admin`) | 11 notification, alert, auto-ban & trusted-proxy write RPCs (`notifyadd`, `notifydel`, `notifytoggle`, `notifyevents`, `notifychannelset`, `notifytest`, `alertcfgset`, `dailyreporttest`, `autoset`, `proxyadd`, `proxydel`) |
| `rpc_write_proxy_wg.rs` | **14** | M3 Proxy / WG / GeoIP / Scan (`admin`) | 14 proxy, WireGuard, GeoIP & LAN scan write RPCs (`proxyselect`, `proxybudgetset`, `proxyledgerprune`, `autodirectact`, `wgset`, `wgadd`, `wgdel`, `wgrename`, `wgpeerips`, `wgservice`, `geoipset`, `geoipdownload`, `geoipdel`, `scan`) |
| `rpc_write_apps_feeds.rs` | **10** | M3 AppID / Feeds / Fix (`admin`) | 10 AppID, external feed & selfcheck-fix write RPCs (`appseed`, `appdel`, `sigadd`, `sigdel`, `sigrestore`, `feedadd`, `feeddel`, `feedset`, `feedrefresh`, `fix`) |
| `rpc_write_firewall.rs` | **24** | M3 Firewall (`admin`) | 24 MAC/IP/group/schedule/port/panic firewall write RPCs (`block`, `unblock`, `unblock_all`, `ipadd`, `ipdel`, `ipflush`, `wladd`, `wldel`, `groupadd`, `groupset`, `groupdel`, `curfew`, `schedadd`, `schedset`, `scheddel`, `schedtoggle`, `schedeval`, `portadd`, `portdel`, `porttoggle`, `porttemplate`, `panic`, `expire`, `sync`); standalone `inet zora_block` w/ `nft -c -f` temp dry-run before rule-file write |
| `rpc_write_qos_domains.rs` | **13** | M3 QoS / Limit / Domains (`admin`) | 13 QoS, rate-limit, IPv6 & domain-blocking write RPCs (`qosadd`, `qosdel`, `gameqosset`, `limitset`, `limitdel`, `ipv6set`, `domainadd`, `domaindel`, `domainallow`, `domainallowdel`, `domaintoggle`, `domaintogglelog`, `domainpause`); standalone `inet zora_limit`/`inet zora_tag`, dnsmasq `0644` + `SIGHUP` only |
| `scheduler.rs` | **10** | M3 Internal / Tokio Loops *(local ubus only)* | 10 internal RPCs (`ensure_dnsmasq`, `exportfile`, `feedrefreshdue`, `honkpoll`, `logevent`, `ouienrich`, `probe`, `qosrefresh`, `tick`, `wanpulsesample`) + `2s`/`10s`/`15s`/`55s` Tokio background loops (100% passive under `--read-only`; permanently blocked `403` on `:9530`) |

---

## 3. Clang CO-RE eBPF + `aya` Design & `honk` Coexistence

### 3.1 Compile Once – Run Everywhere (CO-RE) Pipeline

- Kernel program source: `zorad/ebpf/zora_tcx.bpf.c`.
- Compiled with `clang -O2 -g -target bpf -mcpu=v3 -D__TARGET_ARCH_<x86|arm64>` preserving `.BTF` and `.BTF.ext` debug sections (**never** run `llvm-strip -g` on `.bpf.o`, as BTF metadata is required by `aya`). `-mcpu=v3` ensures 32-bit/64-bit register sub-operations stay verifier-friendly on Linux 6.12 without register-split rejections.
- Embedded inside the `zorad` binary at compile time (`include_bytes!` with 32-byte alignment) and loaded at runtime by **`aya 0.16`** via `EbpfLoader::new()` — zero runtime `clang`, zero kernel headers, zero `libbpf.so` on the router.
- **Lazy BTF Loading (`TargetBtf::System`)**: `zora_tcx.bpf.o` uses only standard `__sk_buff` / UAPI structs and emits **0 CO-RE field relocations**. `aya 0.16` resolves `TargetBtf::System` lazily and skips parsing `/sys/kernel/btf/vmlinux` entirely when relocation count is zero, eliminating the ~20 MiB startup `VmHWM` spike on 2 GB routers.

### 3.2 L2 vs L3 TCX Program Split

Linux interfaces have different link-layer framing (`if_arp.h` `ARPHRD_*`). Casting an Ethernet header on a Layer-3 tunnel corrupts offsets or triggers BPF verifier rejection. `zorad` inspects `/sys/class/net/<iface>/type` before attaching and selects the matching TCX pair:

| Program Pair (ELF Section) | Interface `ARPHRD` Type | Target Interfaces | Packet Parsing Rule |
|---|---|---|---|
| `SEC("classifier/tcx_l2_ingress")` / `SEC("classifier/tcx_l2_egress")` | `ARPHRD_ETHER` (`1`) | `br-lan`, tagged VLANs (`br-lan.10`, etc.) | Bounds-checked `struct ethhdr`, bounded loop peeling up to 2 VLAN tags (`0x8100` 802.1Q / `0x88A8` 802.1ad), then dispatch on EtherType `0x0800` (IPv4) / `0x86DD` (IPv6) |
| `SEC("classifier/tcx_l3_ingress")` / `SEC("classifier/tcx_l3_egress")` | `ARPHRD_NONE` (`65534`) | `wg0` (`wg-home` / kernel WireGuard tunnels) | **Raw L3 IP packets — NEVER cast `struct ethhdr` on `wg0`!** Inspect first nibble `(data[0] >> 4)` directly (`4` = IPv4, `6` = IPv6) |

- **Passive DNS Ringbuf Capture**: UDP/53 packets observed by either L2 or L3 entrypoints are copied read-only via `bpf_skb_load_bytes()` into the `DNS_EVENTS` ring buffer (`256 KiB`) up to `DNS_MAX_PAYLOAD = 512` bytes.

### 3.3 Lock-Free PERCPU Maps, IPv6 Dual-Stack & PPPoE Parent Skip

- **Lock-Free Per-CPU Maps (Zero `lock xadd` Contention)**:
  - `GLOBAL_STATS` (`BPF_MAP_TYPE_PERCPU_ARRAY`, **6 slots**): `0 = l2`, `1 = l3`, `2 = dns_sent`, `3 = dns_dropped`, `4 = v4`, `5 = v6`.
  - `IP_STATS` (`BPF_MAP_TYPE_PERCPU_HASH`, **4096 entries**): maps dual-stack `struct ip_key` to `struct ip_counters { u64 rx_bytes, tx_bytes, rx_pkts, tx_pkts }`:
    ```c
    struct ip_key {
        __u8 family;   /* 4 = IPv4, 6 = IPv6 */
        __u8 pad[3];   /* zeroed */
        __u8 addr[16]; /* IPv4 in addr[0..4] (NBO) + 12 zero bytes; IPv6 in addr[0..16] */
    };
    ```
  - Each CPU updates its local slot with plain non-atomic increments (no cross-core cacheline ping-pong). Userspace aggregates online CPU slots via `aya 0.16` `PerCpuArray` and `PerCpuHashMap` on read.
- **Automatic PPPoE Physical WAN Parent NIC Skip**:
  - When PPPoE is active, attaching TCX to the underlying physical/VLAN carrier NIC (e.g., `eth1` or `eth1.10`) alongside `br-lan` would double-count WAN frames.
  - `discover_interfaces()` automatically excludes WAN carrier NICs using two checks:
    1. **UCI `/etc/config/network`**: parses every `config interface` section with `option proto 'pppoe'` and skips all declared `device` / `ifname` targets (`parse_uci_pppoe_devices`).
    2. **Route Heuristic**: when any `pppoe-*` interface exists in `/sys/class/net` during auto-discovery, L2 interfaces lacking an active (`RTF_UP`) non-default private LAN route (`RFC 1918` / `RFC 6598` CGNAT in `/proc/net/route`, via `has_private_lan_route`) are skipped while bridges, VLANs, and `wg*` L3 interfaces are preserved.

### 3.4 `honk` & `qosmate` Coexistence Redlines

Breaking `honk` (eBPF TPROXY) or `qosmate` (`hfsc + cake` + `inet dscptag`) breaks internet connectivity on the live router. The following rules are **hard architectural redlines**:

1. **`SEC("classifier/tcx_*")` + `-mcpu=v3` + `BPF_F_BEFORE` + Unconditional `TCX_NEXT (-1)`**:
   - Every Zora TCX program uses `SEC("classifier/tcx_*")`, compiles with `-mcpu=v3`, attaches with **`BPF_F_BEFORE`** (`LinkOrder::first()`, pure passive observer ahead of `honk`'s eBPF hooks, without creating a `clsact` qdisc), and returns **`TCX_NEXT` (`-1`)** on **every single return path**.
   - **NEVER return `TCX_PASS` (`0`)** — in Linux TCX dispatch, `TCX_PASS` terminates the TCX chain and skips downstream programs (`honk`!), silently breaking proxy interception.
   - **NEVER return `TCX_DROP` (`2`)** — packet dropping remains exclusively in standalone `nftables` tables (`inet zora_block` / `inet zora_limit`).
2. **Skip Bridge Slave Ports (`eth0`, `lan1..4`)**:
   - Any interface with `/sys/class/net/<iface>/master` present is skipped. Attaching to both `br-lan` and its bridge members would double-count every LAN frame and race with switch offload.
3. **Never Attach to `pppoe-wan`, `ifb-pppoe-wan`, or PPPoE Parent NICs**:
   - Hard-rejects `lo`, `pppoe-wan`, `pppoe-*`, `ifb-*`, `dae*`, `sit*`, `teql*`, and auto-skips PPPoE physical carrier NICs — keeping zero interaction with `qosmate`'s `hfsc + cake` qdiscs and `inet dscptag` (`postrouting -150`).
4. **Automatic Graceful Fallback**:
   - If `--no-ebpf` is specified, kernel `< 6.6` lacks `BPF_LINK_TYPE_TCX`, or BPF syscalls return `EPERM`/`ENOSYS`, `zorad` does **not** crash. It marks `ebpf.mode = "fallback"` in `capabilities` and `ebpfstats` and falls back automatically to `/proc/net/nf_conntrack` + `honk` API accounting.

### 3.5 4-Way Traffic Accounting Strategy (`direct / proxy × in / out`)

1. **5-Tuple `honk` Proxy Claim Priority**:
   - Because `honk` intercepts proxied TCP/UDP flows via eBPF TPROXY, `/proc/net/nf_conntrack` sees direct flows only, whereas Zora's `br-lan` TCX hook sees both direct and proxied client packets.
   - `zorad` polls `honk`'s native API (`/api/v1/connections` on `127.0.0.1:9527`) and Clash-compatible API (`/connections`), joining both feeds on the 4-tuple `srcIP:srcPort|dstIP:dstPort` (plus L4 protocol = 5-tuple) to maintain a live **proxy claim table**.
   - **Priority rule**: if a flow's 5-tuple is claimed by `honk`, its byte deltas are accounted exclusively to **`proxy_in` / `proxy_out`** (and suppressed from direct totals to prevent double-counting). Unclaimed WAN-bound flows are counted under **`direct_in` / `direct_out`**.
2. **Scheme A — Remote WireGuard (`wg0`) <-> LAN WAN-Exit Direction**:
   - Remote WireGuard peers arriving on `wg0` are treated symmetrically as first-class clients:
     - Packet entering router on `wg0` (`tcx_l3_ingress`) routed toward WAN -> client upload (**`out`**).
     - Packet leaving router on `wg0` (`tcx_l3_egress`) sourced from WAN -> client download (**`in`**).
   - Pure intranet traffic (`LAN <-> LAN` and `wg0 <-> LAN` private RFC1918/ULA subnets) is excluded from WAN 4-way totals so gateway totals reflect true external bandwidth.

---

## 4. Runtime Subsystems: Durability, Caching, Netlink, Parity & Memory Budgets

### 4.1 Crash-Safe Zero-Loss Durability — Append-Only Delta WAL & SIGTERM Flush

`zora-core::wal` persists incremental eBPF IP counters and passive DNS observations across restarts without writing on every packet or causing flash wear.

- **Directory Layout (`--wal-dir`, default `/tmp/zora-v4-wal`)**:
  - `snapshot.bin` — single compacted `Checkpoint` frame (atomic `snapshot.bin.tmp -> fsync -> rename`).
  - `delta.wal` — append-only sequence of framed `IpDelta` and `DnsEntry` records.
  - **M1/M2 Shadow Guardrail**: `--wal-dir` defaults to `/tmp/zora-v4-wal` (tmpfs) and **never** mutates v3 `/etc/zora/*.json`.
- **Binary Frame Format (24-byte little-endian header + compact UTF-8 JSON payload)**:

| Offset | Field | Type | Value / Semantics |
|---|---|---|---|
| `0..4` | `magic` | `u32` | `0x5A57414C` (`"ZWAL"`) |
| `4` | `version` | `u8` | `1` |
| `5` | `kind` | `u8` | `1 = IpDelta`, `2 = DnsEntry`, `3 = Checkpoint` |
| `6..8` | `flags` | `u16` | `0` (reserved) |
| `8..16` | `ts_sec` | `u64` | Unix timestamp in seconds |
| `16..20` | `payload_len` | `u32` | Payload byte length (capped at `1 MiB`) |
| `20..24` | `crc32` | `u32` | Pure-Rust IEEE 802.3 CRC-32 (`0xEDB88320`) over header bytes `4..20` \|\| `payload` |
| `24..` | `payload` | `[u8]` | Compact UTF-8 JSON (`IpDeltaRecord`, `DnsWalRecord`, or `CheckpointRecord`) |

- **Flush, Compaction & Recovery Semantics**:
  - **Dirty-Only Periodic Flush**: ticks every `--wal-flush-secs` (default **`120`s**). If `0` dirty deltas accumulated since the previous flush, **zero disk writes** occur.
  - **Atomic Compaction**: when `delta.wal` reaches **`>= 256 KiB`**, all accumulated IP totals and DNS entries are merged into a `Checkpoint` frame, written to `snapshot.bin.tmp`, `fsync`ed, atomically renamed over `snapshot.bin`, and `delta.wal` is truncated cleanly.
  - **Torn-Tail Recovery**: on startup replay (`WalStore::open`), `snapshot.bin` is loaded first, then `delta.wal` is replayed frame-by-frame. Any truncated header/payload or CRC-32 mismatch at the tail safely truncates `delta.wal` back to the last valid frame offset without losing prior committed records (exposed via `truncated_tail_bytes` and `recovered_records`).
  - **Graceful Shutdown Flush**: `SIGTERM` / `SIGINT` triggers a synchronous final WAL flush completing in **`< 20 ms`** before process exit.

### 4.2 Honk HTTP/1.1 Keep-Alive Pool & Strict-Freshness `arc-swap` Snapshot Hub

- **Zero-Dependency Honk HTTP/1.1 Keep-Alive Pool (`zora-core::honk`)**:
  - Reuses persistent loopback TCP connections to `honk` (`127.0.0.1:9527`) and optional Clash API (`127.0.0.1:9090`), eliminating per-poll TCP handshake and `TIME_WAIT` churn.
  - Supports both `Content-Length` and `Transfer-Encoding: chunked` framing, enforces a `1.5`s request timeout and **`4 MiB` body cap**, retains at most **`4` idle sockets per host** with a **`30`s idle TTL**, and performs an automatic **single reconnect** if a pooled socket returns a stale EOF.
- **Strict-Freshness `arc-swap` Hot Snapshot Hub**:
  - Caches the 4 heavy telemetry RPCs in lock-free `ArcSwap` slots: **`proxymap`**, **`liveflows`**, **`trafficlive`**, and **`modules_snapshot`**.
  - **Strict `<= 1s` TTL with Single-Flight Synchronous Refresh**: when a cached snapshot is older than `1s`, the first caller refreshes it synchronously (coalescing concurrent callers via single-flight) and atomically swaps the new `Arc` before replying — guaranteeing **zero stale first frames** and **no 10s idle backoff**.
- **Strong-Consistency Bypass**:
  - State, config, and diagnostic RPCs (`status`, `selfcheck`, `list`, `wgget`, `ipv6get`, `feedlist`, `feedpresets`, `geoipstatus`, `ebpfstats`, `capabilities`, `syshealth`, `tunnelsget`, `devicetimeline`, `dashboard`) **bypass** the snapshot hub and always query live state directly.

### 4.3 Pure-Rust Netlink (`rtnetlink` + Read-Only `nfnetlink_nftables`) w/ Accuracy Fallback

`zora-core::netlink` speaks raw `AF_NETLINK` directly via `std` + `libc` (zero C shared libraries, zero extra crates; parsers are decoupled from socket syscalls so unit tests run on every OS):

- **`rtnetlink` On-Demand Kernel Dumps**:
  - `RTM_GETNEIGH` (IPv4 + IPv6 neighbor tables, filtering NUD alive vs `NUD_FAILED`/`NUD_INCOMPLETE` states) and `RTM_GETADDR` (global IPv6 addresses, preferring `IFA_LOCAL` on point-to-point links).
  - Queries kernel tables on demand rather than maintaining a lossy multicast cache that can drift under `ENOBUFS`. Falls back transparently to `/proc/net/arp` and `/proc/net/if_inet6` on socket error or non-Linux hosts.
- **Read-Only `nfnetlink_nftables` for `inet zora_block`**:
  - Queries `NFT_MSG_GETTABLE`, `NFT_MSG_GETCHAIN`, `NFT_MSG_GETRULE`, `NFT_MSG_GETSET`, and `NFT_MSG_GETSETELEM` directly over `NETLINK_NETFILTER`, eliminating `Command::new("nft")` subprocess forks in `selfcheck`.
  - **Interval-Set Accuracy**: skips `NFT_SET_ELEM_INTERVAL_END` (`0x1`) closing-bound sentinel elements when counting entries in interval sets (`blocked_ip4`, `blocked_ip6`) so element counts match `nft list set` exactly.
  - **Strict Accuracy Fallback**: immediately falls back to `Command::new("nft")` on `NFT_SET_CONCAT` (`0x80`), `NLM_F_DUMP_INTR` / `NLMSG_OVERRUN`, `EPERM`, or any framing/parse ambiguity rather than misreporting firewall state.

### 4.4 v3/v4 Data Parity & M2 Strict Invariants

All **64 read-only RPCs** (`18` M1 + `46` M2) maintain field-level and behavioral parity with v3.10.x (`main`) while enforcing strict M2 engineering invariants:

1. **Strictly Read-Only Execution (Zero Disk/Kernel Mutations)**:
   - Zero writes to `/etc/zora/*`, `/tmp/zora-stun-cache.json`, `/tmp/zora-update-check.json`, `domains.meta.json`, `nftables`, `dnsmasq`, or UCI across all 64 M1+M2 RPCs.
   - `stuncheck` and `updatecheck` use bounded in-memory caches instead of tmpfs cache files; both caches are automatically cleared on the soft memory watermark.
2. **Zero Subprocess Forks on Hot/Probe Paths**:
   - **Pure-Rust async RFC 5389 UDP STUN probe** (`tokio::net::UdpSocket`) in `stuncheck`, eliminating the v3 `python3` fork.
   - **Pooled `HonkClient` `/api/v1/flows`** in `flows`, eliminating the v3 `curl` fork.
3. **Zero-DOM Streaming Parsers**:
   - Multi-MB state/log files (`apps.json`, `domains.json`, `blocked_ips.json`, `devapps.json`, `appstats.json`, `zora-events.log`) are scanned via `BufReader` + custom `serde::de::Visitor` streaming parsers without building full `serde_json::Value` DOM trees, keeping full 64-RPC runtime memory within **`VmRSS <= 12 MB` / `VmHWM <= 18 MB`**.
4. **Explicit Truncation Watermarks & `UBUS_MAX_MSGLEN` Protection**:
   - Capped list/export RPCs (`domainlist`, `iplist`, `exportconfig`, `evloglist`, `loglist`) emit explicit `truncated: true/false` and `total` watermarks alongside `UBUS_MAX_MSGLEN` (1 MiB) frame-size guards so `ubusd` never drops peer sockets on large blocklists or logs.
5. **1:1 v3/v4 Behavioral Parity**:
   - **`list`**: 1:1 device seeding parity with v3 — seeds from DHCP leases + UCI `dhcp.@host` static hosts + IPv4 neighbors (including `STALE`) + `blocked.json`, with `known_devices.json` strictly enriching `first_seen` / `is_new` (plus `aliases.json` display names).
   - **`liveflows`**: enriches destinations from passive DNS, attributes applications strictly via hostname/IP-only **`AppsMatcherSummary`** (preventing port-only AppID false positives), and sorts flows by active byte rate descending.
   - **`trafficlive.devices[i].days`**: preserves v3 compact daily counter keys (`du`, `dd`, `pu`, `pd`) for direct/proxy up/down bytes.
   - **`wgget.mtu`**: surfaces the configured `wg-home` interface MTU alongside server/peer state.

### 4.5 Memory Credibility Watermarks & 2 GB Router Budget

Designed for long-running 24/7 operation on 2 GB OpenWrt routers:

- **Steady-State & Peak Budget**:
  - **M1 Core (18 RPCs)**: `VmRSS <= 8 MB` / `VmHWM <= 15 MB`.
  - **M2 Full Read-Only (64 RPCs)**: **`VmRSS <= 12 MB`** and **`VmHWM <= 18 MB`** (achieved via `aya 0.16` lazy BTF, zero-DOM `BufReader` + `serde::de::Visitor` streaming parsers for multi-MB files, 128 KiB / 16-entry `JsonFileCache` cap, and a 2-thread Tokio runtime).
- **Two-Tier Watermark Enforcement**:
  - **`soft_limit_kb: 24576` (24 MiB)**: automatically triggers a WAL flush and clears non-essential read caches (`JsonFileCache`, `SummaryCache`, `stuncheck` / `updatecheck` bounded in-memory caches, idle Honk keep-alive connections) **without dropping telemetry**.
  - **`hard_limit_kb: 49152` (48 MiB)**: marks elevated memory pressure in health diagnostics and forces aggressive non-essential cache eviction.
- **Observability**: both `ebpfstats` and `syshealth` expose structured **`credibility`** and **`memory`** blocks reporting live `VmRSS` / `VmHWM`, watermark thresholds, WAL status, and eBPF/netlink accuracy state.

---

## 5. Complete 161-RPC M1 / M2 / M3 Migration Map (+ `ebpfstats`)

Baseline: **`main` commit `625c765`** (`root/usr/libexec/rpcd/zora.core`, `IDX.RPC_SCHEMA` = **161** RPCs; `root/usr/share/rpcd/acl.d/zora-core.json` = 63 `read` + 88 `write` = 151 external + 10 internal).
Zora v4 adds **1** new read-only RPC (**`ebpfstats`**), bringing the complete v4 catalog to **162** RPCs. **Current status: M3 CODE-COMPLETE (`162/162` RPCs + 10 Tokio background schedulers; ready for `--read-only` shadow soak before `zora.core` live cutover).**

| Phase | Count | Status | ubus Object | External `:9530` Scope | Summary |
|---|---:|---|---|---|---|
| **M1 (Read-Only Core)** | **18** *(17 existing + `ebpfstats`)* | **Implemented (M1, Read-Only)** | `zora.v4` / `zora.core` | `readonly` | Core status, capabilities, health, IPv6, clients, live 4-way traffic, flows, proxy topology, batched `modules_snapshot`, timeline, dashboard, selfcheck, feeds/presets (`urlpack`), GeoIP status, WireGuard/tunnels, eBPF stats |
| **M2 (Read / Telemetry)** | **46** | **Implemented (M2, Read-Only)** | `zora.v4` / `zora.core` | `readonly` | Remaining read/inspection RPCs (`rpc_telemetry.rs`, `rpc_appid.rs`, `rpc_security.rs`, `rpc_policy.rs`, `rpc_system.rs`): AppID stats/endpoints, DNS/ingress radar, `trafficseries` RRD, `wanpulse`, `iplist`, `evloglist`, `storagestatus`, `prefsget`/`featuresget`, icons, logs, config views |
| **M3 (Write / Kernel)** | **88** | **Implemented (M3)** *(rejected `403` under `--read-only`)* | `zora.core` *(cutover)* | `admin` | All mutations & kernel reconciliation across 6 domain write modules + `write_util.rs`: standalone `inet zora_block`/`zora_limit`/`zora_tag`, dnsmasq `0644` + `SIGHUP`, feeds (`urlpack`), GeoIP, WG, curfews, notifications, updates |
| **Internal-Only** | **10** | **Implemented (M3, Tokio Schedulers)** *(permanently blocked `403` on `:9530`)* | Local ubus / in-process Tokio tasks | **NEVER EXPOSED** | `scheduler.rs`: `2s`/`10s`/`15s`/`55s` Tokio background loops & internal workers (100% passive under `--read-only`) |
| **Total** | **162** *(161 baseline + 1 new)* | **`162/162` Code-Complete (`--read-only` shadow soak ready)** | — | **152 external (`64` `readonly` + `88` `admin`) / 10 internal** | 100% coverage of `main@625c765` |

### 5.1 M1 — Read-Only Core (18 RPCs: 17 from `main` + `ebpfstats`)

**Status: Implemented (M1, Read-Only)** — live in `rpc.rs` on `zora.v4` and `POST /api/v1/rpc/{method}` (`readonly` scope):

| # | RPC Method | Parameters (`IDX.RPC_SCHEMA`) | Origin | Notes |
|---:|---|---|---|---|
| 1 | `status` | `{}` | `main` | Blocked client summary, active daemon version, `ebpf_active` flag |
| 2 | `capabilities` | `{}` | `main` | Runtime feature flags, proxy/qosmate/wg/tunnel detection, `ebpf` telemetry summary |
| 3 | `syshealth` | `{}` | `main` | CPU, memory, loadavg, conntrack, gateway interfaces, services, uptime & `credibility`/`memory` watermarks |
| 4 | `ipv6get` | `{}` | `main` | IPv6 guard/forwarding state & global addresses (`rtnetlink` `RTM_GETADDR` w/ `/proc/net/if_inet6` fallback + UCI) |
| 5 | `trafficlive` | `{ range, day, start_at, end_at, start_ts, end_ts }` | `main` | 4-way (`direct/proxy × in/out`) real-time ring, period series & per-device `days` (`du`/`dd`/`pu`/`pd`); `arc-swap` `<= 1s` cached |
| 6 | `liveflows` | `{ limit, mode, ip }` | `main` | Merged live 5-tuple direct + proxy flows w/ GeoIP, DNS, hostname/IP-only `AppsMatcherSummary` & active-rate sort; `arc-swap` `<= 1s` cached |
| 7 | `proxymap` | `{}` | `main` | Proxy topology, nodes, outbound groups, and geo coordinates; `arc-swap` `<= 1s` cached |
| 8 | `modules_snapshot` | `{ wants }` | `main` | Batched multi-card dashboard snapshot RPC; `arc-swap` `<= 1s` cached |
| 9 | `devicetimeline` | `{}` | `main` | 15s transition-only 24h presence timeline (`/tmp/zora-presence.json`) |
| 10 | `dashboard` | `{}` | `main` | Combined dashboard overview counters, login digest & selfcheck summary |
| 11 | `selfcheck` | `{}` | `main` | Strictly read-only system, `nfnetlink_nftables` (w/ `nft` fallback), DNS, GeoIP & state self-check |
| 12 | `feedlist` | `{}` | `main` | Configured external feeds (`ip`, `domain`, `app`, `geosite`, `urlpack`) using `domains.meta.json` |
| 13 | `feedpresets` | `{}` | `main` | Built-in threat/AppID feed presets including `urlpack` (`zora-urlpack-cn`) |
| 14 | `geoipstatus` | `{}` | `main` | Optional IPv4/IPv6 `.xdb` GeoIP DB status, local discovery, presets & config |
| 15 | `wgget` | `{}` | `main` | `wg-home` (`wireguard-go` / `sing-box`) server config (incl. `mtu`), UAPI status & peer list |
| 16 | `tunnelsget` | `{}` | `main` | Unified tunnel inventory (`wg-home`, Tailscale, ZeroTier, SOCKS/HTTP, Lucky/HTTPS) |
| 17 | `list` | `{ probe }` | `main` | 1:1 v3 seeding parity: DHCP leases + UCI `dhcp.@host` static hosts + IPv4 neighbors (incl. `STALE`) + `blocked.json`, enriched by `known_devices.json` (`first_seen`/`is_new`) & `aliases.json` (`probe` no-op in M1/M2) |
| 18 | `ebpfstats` | `{}` | **NEW (v4)** | PERCPU TCX attachments (`L2`/`L3`), dual-stack v4/v6 & IP counters, DNS ringbuf, WAL status, `credibility`/`memory` watermarks & fallback reason |

### 5.2 M2 — Read / Telemetry & Config Inspection (46 RPCs)

**Status: Implemented (M2, Read-Only)** — all 46 M2 RPCs are live on both `zora-ubus` (`zora.v4`) and `POST /api/v1/rpc/{method}` (`readonly` scope), completing **`64/162` = 100% of all read-only RPCs**:

| # | RPC Method | Parameters | Module | Status | Domain / Purpose |
|---:|---|---|---|---|---|
| 19 | `adguardstatus` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | AdGuard Home / local DNS filter coexistence status |
| 20 | `alertcfgget` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | System alert thresholds & daily report configuration |
| 21 | `appendpoints` | `{ app, ip, mac }` | `rpc_appid.rs` | Implemented (M2, Read-Only) | Passive AppID observed domains & learned IPs per app/client |
| 22 | `applist` | `{}` | `rpc_appid.rs` | Implemented (M2, Read-Only) | Registered application list (presets + custom + feed-merged; streaming `apps.json`) |
| 23 | `appstats` | `{ range }` | `rpc_appid.rs` | Implemented (M2, Read-Only) | Per-application traffic ranking (`today` / `7d`; streaming `appstats.json`) |
| 24 | `autodirectview` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Nightly `honk` auto-direct audit candidates & log view |
| 25 | `autoget` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | SSH/Web brute-force auto-ban settings |
| 26 | `blockaudit` | `{ limit }` | `rpc_security.rs` | Implemented (M2, Read-Only) | Security block/unblock audit history |
| 27 | `customiconsget` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | User-defined custom SVG icons (`/etc/zora/custom_icons.json`) |
| 28 | `dailyreportpreview` | `{ report_opts }` | `rpc_system.rs` | Implemented (M2, Read-Only) | Dry-run preview of daily traffic/security digest |
| 29 | `devapps` | `{ ip, mac, range }` | `rpc_appid.rs` | Implemented (M2, Read-Only) | Per-device application usage & active duration breakdown (streaming `devapps.json`) |
| 30 | `devicetraffic` | `{ ip, day }` | `rpc_telemetry.rs` | Implemented (M2, Read-Only) | Single-device 24h / daily traffic drill-down |
| 31 | `dnsradar` | `{ range }` | `rpc_security.rs` | Implemented (M2, Read-Only) | Blocked DNS hit ranking, DNSSEC status & learned CDN mappings |
| 32 | `domainhits` | `{ limit, range }` | `rpc_security.rs` | Implemented (M2, Read-Only) | Dnsmasq blocked domain hit counters |
| 33 | `domainlist` | `{ q, limit }` | `rpc_security.rs` | Implemented (M2, Read-Only) | Manual blocked domains & allowlist (streaming `domains.json`, `truncated`/`total` + 1 MiB cap) |
| 34 | `evloglist` | `{ level, source, q, limit }` | `rpc_system.rs` | Implemented (M2, Read-Only) | Filterable tmpfs runtime event log (streaming `zora-events.log`, `truncated`/`total` + 1 MiB cap) |
| 35 | `exportconfig` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | JSON configuration bundle export (`truncated`/`total` + 1 MiB cap) |
| 36 | `featuresget` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | Pluggable feature toggles from `/etc/zora/features.json` |
| 37 | `flows` | `{}` | `rpc_telemetry.rs` | Implemented (M2, Read-Only) | Raw conntrack + QoS flow view via pooled `HonkClient` `/api/v1/flows` (zero `curl` fork) |
| 38 | `gameqosget` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Game UDP low-latency QoS configuration |
| 39 | `grouplist` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Client device groups & curfew policies |
| 40 | `iconsearch` | `{ q, limit }` | `rpc_system.rs` | Implemented (M2, Read-Only) | Offline brand/device icon search catalog |
| 41 | `ingressradar` | `{}` | `rpc_security.rs` | Implemented (M2, Read-Only) | 24h inbound attack sources with GeoIP enrichment |
| 42 | `iplist` | `{ limit, cat }` | `rpc_security.rs` | Implemented (M2, Read-Only) | Blocked IP/CIDR entries (streaming `blocked_ips.json`, `truncated`/`total` + 1 MiB cap) |
| 43 | `knownlist` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Approved known LAN MAC inventory |
| 44 | `loglist` | `{ limit }` | `rpc_security.rs` | Implemented (M2, Read-Only) | Login & auth failure audit log (`/etc/zora/login.log`, `truncated`/`total` + 1 MiB cap) |
| 45 | `notifyget` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | Bark / Telegram / Webhook notification channels & routing |
| 46 | `portlist` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Per-device L4 port block rules |
| 47 | `portpresets` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Common service port-block templates |
| 48 | `prefsget` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | Dashboard layout & UI preferences from `/etc/zora/ui_prefs.json` |
| 49 | `proxyledger` | `{ range, show_stale }` | `rpc_telemetry.rs` | Implemented (M2, Read-Only) | Per-node / per-group daily proxy traffic ledger & quota tracking |
| 50 | `proxylist` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Trusted reverse-proxy IP list (`/etc/zora/trusted_proxies.json`) |
| 51 | `qoslist` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Per-app / per-device DSCP tagging & schedule rules |
| 52 | `schedlist` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Per-device timed curfew schedules |
| 53 | `siglist` | `{ name }` | `rpc_appid.rs` | Implemented (M2, Read-Only) | Passive AppID signatures for an application |
| 54 | `storagestatus` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | Flash (`/etc/zora`) and tmpfs (`/tmp/zora-*`) byte usage breakdown |
| 55 | `stuncheck` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | Pure-Rust async RFC 5389 UDP STUN probe (`tokio::net::UdpSocket`, in-memory cache, zero `python3` fork) |
| 56 | `tagview` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Live conntrack flows marked by `inet zora_tag` |
| 57 | `trafficseries` | `{ span, start_ts, end_ts, max_points }` | `rpc_telemetry.rs` | Implemented (M2, Read-Only) | 4-tier multi-resolution RRD series (`1s` / `1m` / `1h` / `1d`) |
| 58 | `trend` | `{}` | `rpc_telemetry.rs` | Implemented (M2, Read-Only) | Hourly (30d) & daily (90d) 4-way traffic history buckets |
| 59 | `updatecheck` | `{ force }` | `rpc_system.rs` | Implemented (M2, Read-Only) | GitHub Release / redirect version & SHA-256 manifest check (bounded in-memory cache, zero disk write) |
| 60 | `updatestatus` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | In-progress / last hot-update status |
| 61 | `wallpaperget` | `{}` | `rpc_system.rs` | Implemented (M2, Read-Only) | Login page Bing/custom wallpaper metadata |
| 62 | `wanpulse` | `{}` | `rpc_telemetry.rs` | Implemented (M2, Read-Only) | WAN RTT, DNS, and proxy probe summary |
| 63 | `wanpulseseries` | `{ span, start_ts, end_ts, max_points }` | `rpc_telemetry.rs` | Implemented (M2, Read-Only) | Time-series WAN latency & DNS probe history |
| 64 | `wllist` | `{}` | `rpc_policy.rs` | Implemented (M2, Read-Only) | Permanent MAC bypass whitelist |

### 5.3 M3 — Write / Policy / Kernel Reconciliation (88 RPCs)

**Status: Implemented (M3)** — all 88 mutating RPCs are implemented across `rpc_write_config.rs`, `rpc_write_notify.rs`, `rpc_write_proxy_wg.rs`, `rpc_write_apps_feeds.rs`, `rpc_write_firewall.rs`, and `rpc_write_qos_domains.rs` (`admin` scope on `:9530`; rejected with `403` / `UBUS_STATUS_PERMISSION_DENIED` under `--read-only` shadow mode; ready for live cutover to `zora.core`):

| # | RPC Method | Parameters | Status | Category / Kernel Effect |
|---:|---|---|---|---|
| 65 | `alertcfgset` | `{ report_hour, report_top, ct_pct, mem_avail_mb, oom_enabled, sys_cooldown_min, qos_check_down, qos_rt_drop_min, qos_cooldown_min, report_opts }` | Implemented (M3) | Alerts & daily digest config |
| 66 | `appdel` | `{ id, confirm }` | Implemented (M3) | Delete custom/learned AppID definition |
| 67 | `appseed` | `{}` | Implemented (M3) | Re-seed built-in 101 AppID presets |
| 68 | `autodirectact` | `{ action, target }` | Implemented (M3) | Promote/ignore `honk` auto-direct candidate & reconcile include |
| 69 | `autoset` | `{ enabled, threshold, window, ttl, ssh_password, ssh_user, web_auth }` | Implemented (M3) | Configure brute-force auto-ban thresholds |
| 70 | `block` | `{ mac, host, ip, source, minutes }` | Implemented (M3) | Block MAC in `inet zora_block` (permanent or timed) |
| 71 | `curfew` | `{ id, minutes }` | Implemented (M3) | Trigger timed curfew on a device group |
| 72 | `customiconset` | `{ key, label, bg, stroke, body, vb }` | Implemented (M3) | Create/update/delete custom SVG icon in `custom_icons.json` |
| 73 | `dailyreporttest` | `{}` | Implemented (M3) | Dispatch immediate test daily digest |
| 74 | `deviceiconset` | `{ mac, icon }` | Implemented (M3) | Assign brand/custom icon to a client MAC |
| 75 | `domainadd` | `{ name, note }` | Implemented (M3) | Add blocked domain & `SIGHUP` dnsmasq |
| 76 | `domainallow` | `{ name, note }` | Implemented (M3) | Add persistent domain allowlist override |
| 77 | `domainallowdel` | `{ name }` | Implemented (M3) | Remove domain allowlist override |
| 78 | `domaindel` | `{ name }` | Implemented (M3) | Remove blocked domain & `SIGHUP` dnsmasq |
| 79 | `domainpause` | `{ seconds }` | Implemented (M3) | Temporarily pause domain blocking |
| 80 | `domaintoggle` | `{ on_ }` | Implemented (M3) | Enable/disable domain blocking engine |
| 81 | `domaintogglelog` | `{ on_ }` | Implemented (M3) | Toggle dnsmasq query logging |
| 82 | `evlogclear` | `{}` | Implemented (M3) | Clear tmpfs runtime event log |
| 83 | `evlogdebug` | `{ enabled }` | Implemented (M3) | Toggle verbose debug logging |
| 84 | `expire` | `{}` | Implemented (M3) | Reconcile & lift expired timed bans/curfews |
| 85 | `featuresset` | `{ payload }` | Implemented (M3) | Save feature toggle matrix |
| 86 | `feedadd` | `{ name, url, interval, kind, cls }` | Implemented (M3) | Add external feed (`kind`: `ip`, `domain`, `app`, `geosite`, **`urlpack`**) |
| 87 | `feeddel` | `{ id }` | Implemented (M3) | Delete feed & reconcile derived sets/AppID rules |
| 88 | `feedrefresh` | `{ id }` | Implemented (M3) | Fetch & incrementally reconcile feed (no `fw4 reload`) |
| 89 | `feedset` | `{ id, interval }` | Implemented (M3) | Update feed refresh cadence |
| 90 | `fix` | `{ id }` | Implemented (M3) | Execute one-click remediation for a `selfcheck` finding |
| 91 | `gameqosset` | `{ enabled, devices, extra_ports, interval, dry_run }` | Implemented (M3) | Update game UDP low-latency DSCP rules |
| 92 | `geoipdel` | `{ target }` | Implemented (M3) | Delete downloaded IPv4/IPv6 `.xdb` GeoIP database |
| 93 | `geoipdownload` | `{ id, url }` | Implemented (M3) | Download & verify `.xdb` GeoIP database to configured dir |
| 94 | `geoipset` | `{ payload }` | Implemented (M3) | Update GeoIP enabled flags, custom URLs & lookup options |
| 95 | `groupadd` | `{ name, macs, schedules, policy }` | Implemented (M3) | Create device group & apply policy |
| 96 | `groupdel` | `{ id }` | Implemented (M3) | Delete device group & reconcile `inet zora_block` |
| 97 | `groupset` | `{ id, name, macs, schedules, policy }` | Implemented (M3) | Edit device group members/schedules |
| 98 | `importconfig` | `{ payload }` | Implemented (M3) | Restore JSON configuration bundle |
| 99 | `importfile` | `{ name }` | Implemented (M3) | Import uploaded rules/config file from staging dir |
| 100 | `ipadd` | `{ ip, note, source, fast, evidence, minutes }` | Implemented (M3) | Add IP/CIDR to `inet zora_block` (exempting trusted proxies) |
| 101 | `ipdel` | `{ ip }` | Implemented (M3) | Remove IP/CIDR from `inet zora_block` |
| 102 | `ipflush` | `{ confirm }` | Implemented (M3) | Flush manual blocked IP set |
| 103 | `ipv6set` | `{ on_ }` | Implemented (M3) | Toggle IPv6 enforcement |
| 104 | `knownadd` | `{ mac }` | Implemented (M3) | Approve unknown LAN device into `known_devices.json` |
| 105 | `limitdel` | `{ ip }` | Implemented (M3) | Remove per-device bandwidth/CT limit from `inet zora_limit` |
| 106 | `limitset` | `{ ip, mac, up_mbps, down_mbps, ct_limit, days, start, stop, enabled, note }` | Implemented (M3) | Apply per-device rate limit + hysteresis soft CT cap |
| 107 | `notifyadd` | `{ type_, name, url, token, chat }` | Implemented (M3) | Add Bark / Telegram / Webhook notification target |
| 108 | `notifychannelset` | `{ id, events }` | Implemented (M3) | Set per-channel event subscription mask |
| 109 | `notifydel` | `{ id }` | Implemented (M3) | Delete notification channel |
| 110 | `notifyevents` | `{ events }` | Implemented (M3) | Update global notification event filters |
| 111 | `notifytest` | `{ id }` | Implemented (M3) | Send test alert to channel |
| 112 | `notifytoggle` | `{ id, enabled }` | Implemented (M3) | Enable/disable notification channel |
| 113 | `panic` | `{ on_ }` | Implemented (M3) | Toggle emergency LAN panic isolation |
| 114 | `portadd` | `{ mac, proto, port, note }` | Implemented (M3) | Add per-device L4 port block rule |
| 115 | `portdel` | `{ id }` | Implemented (M3) | Delete port block rule |
| 116 | `porttemplate` | `{ macs, preset }` | Implemented (M3) | Bulk-apply port block preset to MAC list |
| 117 | `porttoggle` | `{ id, enabled }` | Implemented (M3) | Toggle port block rule |
| 118 | `prefsset` | `{ payload }` | Implemented (M3) | Persist UI layout/theme/language preferences |
| 119 | `proxyadd` | `{ ip }` | Implemented (M3) | Add trusted reverse proxy IP to `trusted_proxies.json` |
| 120 | `proxybudgetset` | `{ payload }` | Implemented (M3) | Set proxy node multiplier & monthly data quota |
| 121 | `proxydel` | `{ ip }` | Implemented (M3) | Remove trusted reverse proxy IP |
| 122 | `proxyledgerprune` | `{ mode }` | Implemented (M3) | Prune stale/orphaned entries from proxy traffic ledger |
| 123 | `proxyselect` | `{ group, node }` | Implemented (M3) | Switch active outbound node in `honk` / Clash selector group |
| 124 | `qosadd` | `{ ip, app, dscp, schedule }` | Implemented (M3) | Add per-app/per-device DSCP rule (`inet zora_tag`) or timed app block |
| 125 | `qosdel` | `{ id }` | Implemented (M3) | Delete QoS/DSCP rule & recompute `inet zora_tag` |
| 126 | `rename` | `{ mac, name }` | Implemented (M3) | Set human-readable alias for a client MAC |
| 127 | `scan` | `{}` | Implemented (M3) | Trigger active ARP/neighbor LAN discovery sweep |
| 128 | `schedadd` | `{ mac, days, start, stop, name }` | Implemented (M3) | Add timed curfew schedule |
| 129 | `scheddel` | `{ id }` | Implemented (M3) | Delete timed curfew schedule |
| 130 | `schedeval` | `{}` | Implemented (M3) | Evaluate active schedules & reconcile `inet zora_block` |
| 131 | `schedset` | `{ id, days, start, stop, name }` | Implemented (M3) | Update timed curfew schedule |
| 132 | `schedtoggle` | `{ id, enabled }` | Implemented (M3) | Enable/disable timed curfew schedule |
| 133 | `sigadd` | `{ name, proto, dport, host, ip }` | Implemented (M3) | Add AppID domain/IP/port signature |
| 134 | `sigdel` | `{ name, idx }` | Implemented (M3) | Remove AppID signature by index |
| 135 | `sigrestore` | `{ name }` | Implemented (M3) | Restore default preset signatures for an app |
| 136 | `storageclean` | `{ target, confirm }` | Implemented (M3) | Selectively prune flash/tmpfs telemetry caches |
| 137 | `storagepolicyset` | `{ payload }` | Implemented (M3) | Configure retention policy for RRD/log/history files |
| 138 | `sync` | `{}` | Implemented (M3) | Full declarative reconciliation of `inet zora_block`, `zora_limit`, `zora_tag` |
| 139 | `trafficreset` | `{}` | Implemented (M3) | Reset accumulated traffic counters |
| 140 | `unblock` | `{ mac }` | Implemented (M3) | Unblock client MAC in `inet zora_block` |
| 141 | `unblock_all` | `{ confirm }` | Implemented (M3) | Clear all manual MAC blocks |
| 142 | `updateapply` | `{ version }` | Implemented (M3) | Trigger detached SHA-256 verified hot update |
| 143 | `wallpaperrefresh` | `{ force }` | Implemented (M3) | Fetch fresh Bing daily login wallpaper |
| 144 | `wallpaperupload` | `{ action, data, seq }` | Implemented (M3) | Chunked upload/clear of custom login wallpaper |
| 145 | `wgadd` | `{ name }` | Implemented (M3) | Provision new `wg-home` WireGuard peer + keypair |
| 146 | `wgdel` | `{ pubkey }` | Implemented (M3) | Revoke WireGuard peer |
| 147 | `wgpeerips` | `{ pubkey, allowed_ips }` | Implemented (M3) | Update peer `AllowedIPs` |
| 148 | `wgrename` | `{ pubkey, name }` | Implemented (M3) | Rename WireGuard peer |
| 149 | `wgservice` | `{ action }` | Implemented (M3) | Start/stop/restart `wg-home` service safely |
| 150 | `wgset` | `{ listen_port, address, mtu }` | Implemented (M3) | Update `wg-home` endpoint listen port/subnet/MTU |
| 151 | `wladd` | `{ mac }` | Implemented (M3) | Add MAC to permanent bypass whitelist |
| 152 | `wldel` | `{ mac }` | Implemented (M3) | Remove MAC from bypass whitelist |

### 5.4 Internal-Only RPCs (10 RPCs — NEVER Exposed on `:9530`)

**Status: Implemented (M3)** — implemented in `scheduler.rs` alongside the `2s`/`10s`/`15s`/`55s` in-process Tokio background loops (100% passive under `--read-only`). These 10 methods are omitted from `zora-core.json` ACLs in v3 and are **permanently blocked with `403` on `:9530`** (even for `admin` tokens):

| # | RPC Method | Parameters | Status | Role & v4 Disposition |
|---:|---|---|---|---|
| 153 | `ensure_dnsmasq` | `{}` | Implemented (M3) | Local boot/init hook verifying dnsmasq blocklist include & `0644` permissions |
| 154 | `exportfile` | `{}` | Implemented (M3) | Local staging file writer for authenticated LuCI download path |
| 155 | `feedrefreshdue` | `{}` | Implemented (M3) | Background timer checking due external feeds (`ip`/`domain`/`app`/`geosite`/`urlpack`) |
| 156 | `honkpoll` | `{}` | Implemented (M3) | High-frequency (2s) `honk` native + Clash 4-tuple poller -> in-process Tokio task |
| 157 | `logevent` | `{ epoch, kind, result, ip, user, detail }` | Implemented (M3) | Local `logread` brute-force ingestion hook -> in-process log watcher |
| 158 | `ouienrich` | `{}` | Implemented (M3) | Background MAC OUI vendor lookup enrichment worker |
| 159 | `probe` | `{}` | Implemented (M3) | Internal service/interface readiness probe |
| 160 | `qosrefresh` | `{}` | Implemented (M3) | 10s QoS/AppID IP-set flush & `inet zora_tag` reconciliation -> in-process Tokio task |
| 161 | `tick` | `{}` | Implemented (M3) | 55s periodic maintenance (expiry, RRD checkpoint, presence flush, alerts) -> in-process Tokio task |
| 162 | `wanpulsesample` | `{}` | Implemented (M3) | 15s WAN RTT/DNS/proxy active probe sampler -> in-process Tokio task |

---

## 6. External Panel Integration Quickstart

### 6.1 Provision an API Token (on Router SSH)

```sh
# Create an admin token for your external dashboard (plaintext shown once)
zorad token create --name web-panel --scope admin

# Create a read-only token for a wallboard / monitoring widget
zorad token create --name wallboard --scope readonly

# Inspect & revoke (M1 loads /etc/zora/api_tokens.json read-only at startup;
# atomic 0600 create/revoke takes effect on zorad reload/restart until M2/M3 hot-reload)
zorad token list
zorad token revoke <token-id>
```

### 6.2 HTTP API Examples (`curl`)

```sh
export ZORA_URL="http://127.0.0.1:9530"   # or https://zora.example.com:1443 via Lucky
export ZORA_TOKEN="zora_tok_replace_with_token"

# 1. Unauthenticated health check
curl -sS "${ZORA_URL}/api/v1/health"

# 2. Discover externally exposed RPC schema (supports gzip + weak ETag / 304)
curl -sS --compressed -i -H "Authorization: Bearer ${ZORA_TOKEN}" \
  "${ZORA_URL}/api/v1/schema"

# 3. Call read-only RPCs (POST /api/v1/rpc/{method}; pass If-None-Match for 304)
curl -sS --compressed -X POST "${ZORA_URL}/api/v1/rpc/syshealth" \
  -H "Authorization: Bearer ${ZORA_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{}'

curl -sS --compressed -X POST "${ZORA_URL}/api/v1/rpc/ebpfstats" \
  -H "Authorization: Bearer ${ZORA_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{}'

curl -sS --compressed -X POST "${ZORA_URL}/api/v1/rpc/trafficlive" \
  -H "Authorization: Bearer ${ZORA_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"range":"today"}'

# 4. Optional: mint a 30s single-use WebSocket ticket
curl -sS -X POST "${ZORA_URL}/api/v1/ws-ticket" \
  -H "Authorization: Bearer ${ZORA_TOKEN}"
```

### 6.3 Browser WebSocket First-Frame Auth & Delta Sync (No `?token=` in URL)

```javascript
// NEVER pass ?token=... in the WebSocket URL (rejected by zorad).
// Authenticate via the first JSON frame within 3 seconds (else closed with 4001).
const ws = new WebSocket("wss://zora.example.com:1443/api/v1/ws");
let state = {};
let lastSeq = 0;

function applyMergePatch(target, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = (target && typeof target === "object" && !Array.isArray(target)) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = applyMergePatch(out[k], v);
  }
  return out;
}

ws.addEventListener("open", () => {
  // Option A: bearer token in first frame (Option B: ticket via ?ticket= from POST /api/v1/ws-ticket)
  ws.send(JSON.stringify({ type: "auth", token: window.ZORA_TOKEN }));
});

ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.type === "auth_ok") {
    // Delta mode is enabled by default; pass { type: "subscribe", delta: false } to opt out.
    return;
  }
  if (msg.type === "telemetry") {
    if (msg.mode === "full") {
      state = msg.data;
      lastSeq = msg.seq;
    } else if (msg.mode === "delta") {
      if (msg.base_seq !== lastSeq) {
        ws.send(JSON.stringify({ type: "resync" }));
        return;
      }
      state = applyMergePatch(state, msg.patch);
      lastSeq = msg.seq;
    }
    console.debug(lastSeq, state);
  }
});

ws.addEventListener("close", (ev) => {
  if (ev.code === 4001) {
    console.error("Zora WS auth failed or timed out (4001)");
  }
});
```

### 6.4 Lucky Reverse Proxy Configuration (`:1443` -> `127.0.0.1:9530`)

1. **Upstream**: `http://127.0.0.1:9530` (keep `zorad` bound strictly to `127.0.0.1:9530`; never expose `:9530` directly on WAN).
2. **TLS & WebSocket**: enable TLS termination on `:1443` and allow WebSocket `Upgrade` / `Connection: upgrade` header pass-through for `/api/v1/ws`.
3. **Client IP Forwarding**: pass `X-Forwarded-For` and `X-Real-IP` headers, and verify Lucky's local IP (`127.0.0.1` or router LAN IP) is present in `/etc/zora/trusted_proxies.json` so the 10/min auth-failure rate limiter attributes attempts to real remote clients without ever blocking Lucky.
4. **Origin / CORS Alignment**: launch `zorad` with `--cors-origin https://zora.example.com:1443` (matching the exact scheme, host, and port of the panel origin) so both CORS preflights and WS `Origin` CSWSH checks pass cleanly.

---

## 7. `zorad serve` CLI Reference

Usage: `zorad [serve] [OPTIONS]` (and `zorad token <create|list|revoke>` for API token management) — **16 flags**:

| Flag | Value | Default | Description |
|---|---|---|---|
| `--ubus-sock` | `PATH` | `/var/run/ubus/ubus.sock` | `ubusd` Unix domain socket path |
| `--ubus-object` | `NAME` | `zora.v4` | Registered `ubus` object name (`zora.v4` for `--read-only` shadow soak; `zora.core` at M3 live cutover) |
| `--http-bind` | `IP:PORT` | `127.0.0.1:9530` | HTTP/1.1 + WebSocket API listen address (keep loopback behind Lucky) |
| `--web-dir` | `DIR` | *(disabled)* | Optional static SPA directory served at `/` with path-traversal protection |
| `--state-dir` | `DIR` | `/etc/zora` | Persistent v3-compatible JSON config directory (never mutated under `--read-only`) |
| `--tmp-dir` | `DIR` | `/tmp` | Runtime tmpfs directory for high-frequency telemetry inputs |
| `--wal-dir` | `DIR` | `/tmp/zora-v4-wal` | Append-only Delta WAL directory (`snapshot.bin` + `delta.wal`; isolated from `/etc/zora`) |
| `--wal-flush-secs` | `SECONDS` | `120` | Dirty-only WAL periodic flush interval in seconds (zero writes when `0` dirty deltas) |
| `--token-file` | `PATH` | `/etc/zora/api_tokens.json` | SHA-256 bearer token digest store (`0600`) |
| `--api-config` | `PATH` | `/etc/zora/api_config.json` | Optional API config file (`allowed_origins`, `bind_addr`, `max_ws_clients`) |
| `--cors-origin` | `ORIGIN` | *(none)* | Allowed CORS & WebSocket `Origin` (repeatable; wildcard `*` rejected) |
| `--no-ebpf` | *(flag)* | `false` | Disable CO-RE eBPF TCX loader and run in fallback accounting mode |
| `--ebpf-ifaces` | `CSV` | *(auto-discover)* | Explicit comma-separated interfaces for TCX attachment (still enforces safety filters) |
| `--no-ubus` | *(flag)* | `false` | Disable `zora-ubus` transport |
| `--no-http` | *(flag)* | `false` | Disable `axum 0.8` HTTP/WS `:9530` transport |
| `--read-only` | *(flag)* | `false` | Shadow-soak mode: rejects all `88` write RPCs and `10` internal RPCs with HTTP `403` / `UBUS_STATUS_PERMISSION_DENIED` before handler entry, and keeps Tokio background schedulers 100% passive with zero disk/kernel mutations |

---

## 8. Build & Test Instructions

> **Rule**: Never commit compiled binaries (`zorad`, `*.bpf.o`) to git. `.gitignore` excludes `zorad/target/`, `zorad/out/`, `*.bpf.o`, and `zorad/ebpf/*.o`.

### 8.1 Fast Inner Loop on PVE CT 102 (Docker Builder)

`zorad/Dockerfile.builder` packages Ubuntu 24.04 + `clang`/`llvm`/`libbpf-dev`/`musl-tools` + Rust `stable` (`x86_64-unknown-linux-musl`). `scripts/build-v4-ct102.sh` syncs `zorad/` to CT 102 (`/var/lib/zora-v4-builder/src/`), reuses cached Docker volumes (`zora-cargo-cache` and `zora-target-cache`), compiles `ebpf/zora_tcx.bpf.o`, runs `cargo test --workspace`, builds and strips the static musl ELF binary, verifies static linking (`file` + `ldd`), and writes `/var/lib/zora-v4-builder/out/zorad-x86_64-musl` + `.sha256`.

```sh
# From your workstation (syncs to CT 102 and builds in cached Docker container)
./scripts/build-v4-ct102.sh

# Optional overrides
CT102_SSH=root@192.168.1.80 SKIP_TESTS=0 REBUILD_IMAGE=0 ./scripts/build-v4-ct102.sh

# Run directly on CT 102 without SSH hop
LOCAL_MODE=1 ./scripts/build-v4-ct102.sh

# Copy artifact directly from CT 102 to the OpenWrt router (port 8622) for M1/M2 shadow testing
ssh root@192.168.1.80 "scp -P 8622 /var/lib/zora-v4-builder/out/zorad-x86_64-musl root@192.168.1.5:/tmp/zorad"
```

### 8.2 GitHub Actions CI (`.github/workflows/v4-build.yml`)

Triggered automatically on every `push` or `pull_request` targeting `v4/**` (and manually via `workflow_dispatch`):

1. **`test` job (`ubuntu-24.04`)**:
   - Checks LF line endings on `zorad/`, `scripts/build-v4-ct102.sh`, `docs/v4-architecture.md`, and the workflow file, plus `sh -n scripts/build-v4-ct102.sh`.
   - Compiles `zorad/ebpf/zora_tcx.bpf.o` via `clang -O2 -g -target bpf -mcpu=v3`.
   - Runs `cargo test --workspace` and `cargo clippy --workspace --all-targets -- -D warnings`.
2. **`build` job (`x86_64-unknown-linux-musl` & `aarch64-unknown-linux-musl`)**:
   - Compiles target-matching CO-RE `zora_tcx.bpf.o` (`__TARGET_ARCH_x86` / `__TARGET_ARCH_arm64` with `-mcpu=v3`).
   - Builds static musl release binaries (`RUSTFLAGS="-C target-feature=+crt-static"`), strips userspace ELF, asserts static linkage via `file`, generates `.sha256`, and uploads `zorad-<arch>-musl` + `.sha256` artifacts.

Release tags (`v*`) built by `.github/workflows/build.yml` reuse this exact `build-zorad` recipe to bundle both `bin/zorad-x86_64-musl` and `bin/zorad-aarch64-musl` inside the hybrid shell tarball (`zora-<ver>.tar.gz`) and attach standalone `zorad-<arch>-musl` (+ `.sha256`) assets directly to the GitHub Release alongside the `.apk` packages.

---

## 9. M4 Shadow Validation, Cutover & Rollback Runbook

### 9.1 M4 Milestone Status

- **Code-complete & live-validated** on **OpenWrt 25.12.7 / Linux kernel `6.12.122`** (`x86_64`, 2 GB RAM) with passive CO-RE TCX eBPF coexisting cleanly alongside `honk` (eBPF TPROXY) and `qosmate` (`hfsc + cake`).
- **Dual-arch hybrid distribution**: `zora-<ver>.tar.gz` bundles both `bin/zorad-x86_64-musl` and `bin/zorad-aarch64-musl` alongside the complete v3 Lua runtime. `install.sh` (`auto` / `--v4` / `--v3`) and `zora-update` detect `uname -m`, pre-flight verify `zorad --version`, install `/usr/sbin/zorad` atomically (avoiding `ETXTBSY`), and keep v3 Lua intact on disk for instant offline rollback.
- **OpenWrt `.apk` compatibility**: `zora-core` keeps `LUCI_PKGARCH:=all` and installs `/etc/init.d/zorad` (`0755`); `postinst` starts `zorad` automatically when `/usr/sbin/zorad` is present in `primary` mode and otherwise falls back cleanly to `zora-daemon` + `zora-watch`.

### 9.2 Procd Service (`/etc/init.d/zorad`) & `/etc/zora/zorad.conf`

`/etc/init.d/zorad` runs with `START=11` (ahead of `rpcd` at `START=12` so `primary` mode claims `zora.core` on boot), `STOP=85`, `USE_PROCD=1`, `respawn 3600 5 5`, `term_timeout 10` (allowing the `< 20 ms` SIGTERM WAL flush), and `nofile="4096 4096"`.

Create or edit `/etc/zora/zorad.conf` (POSIX shell assignments; sourced by `/etc/init.d/zorad`):

| Variable | Default | Purpose |
|---|---|---|
| `ZORAD_MODE` | `primary` | `shadow`: registers `zora.v4` with `--read-only`, leaving v3 `zora.core` untouched. `primary`: stops `zora-daemon`/`zora-watch`, chmods `644 /usr/libexec/rpcd/zora.core`, reloads `rpcd`, and registers `zora.core` with all `162` RPCs and active Tokio schedulers. |
| `ZORAD_BIN` | `/usr/sbin/zorad` | Path to the static `zorad` ELF binary. |
| `ZORAD_HTTP` | `1` | `1` enables `axum 0.8` `:9530` API; `0` passes `--no-http`. |
| `ZORAD_HTTP_BIND` | `127.0.0.1:9530` | Loopback HTTP/WS bind address (keep behind Lucky `:1443`). |
| `ZORAD_EXTRA_ARGS` | *(empty)* | Extra CLI flags passed to `zorad serve` (e.g., `--cors-origin https://zora.example.com:1443`). |

Operational helpers exposed by `/etc/init.d/zorad`:

- `/etc/init.d/zorad status_detail` — prints running state, PID, effective mode (`shadow` / `primary`), ubus registration (`zora.v4` / `zora.core`), `VmRSS`, `VmHWM`, and thread count.
- `/etc/init.d/zorad rollback` — stops/disables `zorad` and restores the v3 Lua stack (`zora-daemon` or `rpcd` exec fallback + `zora-watch`).

### 9.3 Automated Shadow Verification (`scripts/v4-shadow-diff.sh`)

Run `scripts/v4-shadow-diff.sh` while `zorad` is in `shadow` mode (`zora.v4`) alongside live v3 `zora.core`:

```sh
# From workstation via SSH stdin (no files copied to flash)
ssh -p 8622 root@192.168.1.5 'sh -s' < scripts/v4-shadow-diff.sh

# Or directly on the router
sh /tmp/v4-shadow-diff.sh
```

The script executes 5 verification gates and exits `0` only when `FAIL=0`:

1. **Process & Memory Budget**: confirms `zorad` is running with `--read-only`, `VmRSS <= 12288 kB` (`12 MiB`), and `VmHWM <= 18432 kB` (`18 MiB`) (overridable via `RSS_BUDGET_KB` / `HWM_BUDGET_KB`).
2. **eBPF Telemetry & `honk` Coexistence**: calls `ubus call zora.v4 ebpfstats '{}'`, reports attached L2/L3 interfaces, packet/DNS/IP-map counters, and memory pressure, and verifies `honk-core` / `honk` remains alive when installed.
3. **14-RPC Schema & Parity Diff (`zora.core` vs `zora.v4`)**: compares `capabilities`, `syshealth`, `dashboard`, `ingressradar`, `trafficlive`, `liveflows`, `proxymap`, `devicetimeline`, `dnsradar`, `prefsget`, `iplist`, `feedlist`, `applist`, and `qoslist` using built-in `luci.jsonc` (fallback `jq`).
4. **HTTP Health Probe**: verifies `GET http://127.0.0.1:9530/api/v1/health` returns `{"ok":true,"service":"zorad",...}` (skipped automatically under `--no-http`).
5. **Write-Guard Enforcement**: invokes `ipadd`, `prefsset`, and `rename` against `zora.v4` and asserts every call is rejected with `Permission denied`.

### 9.4 Step-by-Step Live Cutover Procedure (Shadow -> Primary)

All steps preserve zero LAN interruption (no `fw4 reload`, no `dnsmasq restart`, no `honk` restart):

```sh
# 1. Verify binary pre-flight and run shadow soak
/usr/sbin/zorad --version
cat > /etc/zora/zorad.conf <<'EOF'
ZORAD_MODE="shadow"
ZORAD_HTTP="1"
ZORAD_HTTP_BIND="127.0.0.1:9530"
EOF
/etc/init.d/zorad restart
/etc/init.d/zorad status_detail

# 2. Run parity diff (from workstation) and require FAIL=0 before proceeding
ssh -p 8622 root@192.168.1.5 'sh -s' < scripts/v4-shadow-diff.sh

# 3. Cut over to primary mode (atomically hands off zora.core from v3 to zorad)
sed -i 's/^ZORAD_MODE=.*/ZORAD_MODE="primary"/' /etc/zora/zorad.conf
/etc/init.d/zorad enable
/etc/init.d/zorad restart

# 4. Disable legacy v3 init scripts so reboot stays on zorad primary
/etc/init.d/zora-daemon disable 2>/dev/null || true
/etc/init.d/zora-watch disable 2>/dev/null || true

# 5. Post-cutover verification
/etc/init.d/zorad status_detail
ubus call zora.core status
ubus call zora.core ebpfstats
ubus call zora.core selfcheck
curl -fsS http://127.0.0.1:9530/api/v1/health
ps w | grep -E 'zorad|honk' | grep -v grep
```

Confirm LuCI (`/cgi-bin/luci/admin/zora/overview`) renders all dashboard cards cleanly and `honk` proxy traffic continues uninterrupted.

### 9.5 1-Command Rollback (`/etc/init.d/zorad rollback`)

If any issue appears after cutover, revert to the v3 Lua runtime in a single command (zero network access, zero `fw4 reload`, zero `dnsmasq` restart):

```sh
/etc/init.d/zorad rollback
```

What `rollback` performs automatically:

1. Stops `zorad` (waiting up to 10s for its clean SIGTERM WAL flush and process exit) and disables `/etc/init.d/zorad`.
2. Restores v3 `zora.core`: if the `ucode` daemon runtime is available, keeps `/usr/libexec/rpcd/zora.core` at `0644`, reloads `rpcd`, and enables/starts `/etc/init.d/zora-daemon`; otherwise restores `chmod 755 /usr/libexec/rpcd/zora.core` and reloads/restarts `rpcd`.
3. Re-enables and starts `/etc/init.d/zora-watch`.
4. Polls `ubus -S call zora.core status` for up to 5 seconds and exits `0` once v3 `zora.core` is answering.

To confirm rollback state:

```sh
/etc/init.d/zorad status_detail
ubus call zora.core status
ps w | grep -E 'zora-daemon|zora-watch|rpcd' | grep -v grep
```
