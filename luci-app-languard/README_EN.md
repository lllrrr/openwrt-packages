<div align="center">

<img src="luci-theme-zora/htdocs/luci-static/zora/logo.svg" width="64" height="64" alt="Zora Logo" />

<h1>Zora</h1>

<p>Modern, lightweight OpenWrt console powered by Rust + CO-RE eBPF</p>

<p>
  <a href="https://zora-demo.rheatin.workers.dev/"><img src="https://img.shields.io/badge/Live%20Demo-Cloudflare-F38020?style=flat-square" alt="Live Demo" /></a>
  <a href="https://github.com/rheatin/Zora/releases/latest"><img src="https://img.shields.io/github/v/release/rheatin/Zora?style=flat-square&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/rheatin/Zora/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/rheatin/Zora/build.yml?style=flat-square&label=Build" alt="Build CI" /></a>
  <a href="https://github.com/rheatin/Zora/actions/workflows/v4-build.yml"><img src="https://img.shields.io/github/actions/workflow/status/rheatin/Zora/v4-build.yml?style=flat-square&label=v4%20Rust%2FeBPF" alt="v4 Rust/eBPF CI" /></a>
  <img src="https://img.shields.io/badge/OpenWrt-23.05%20%7C%2024.10%20%7C%2025.12%2B-0D9488?style=flat-square" alt="OpenWrt Versions" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-059669?style=flat-square" alt="Apache-2.0 License" /></a>
</p>

<p>
  <a href="README.md">简体中文</a> · <strong>English</strong>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://zora-demo.rheatin.workers.dev/">Live Demo</a> ·
  <a href="#preview">Screenshots</a> ·
  <a href="#install">Quick Install</a> ·
  <a href="#details">Architecture &amp; Details</a> ·
  <a href="docs/api.md">API Docs</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dashboard-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dashboard-light.webp" />
  <img src="docs/assets/dashboard-dark.webp" alt="Zora Dashboard" width="100%" />
</picture>

</div>

<br />

Zora (`zora-core` / `zorad` + `luci-theme-zora`) is a decoupled router console for OpenWrt 23.05–25.12+. Across a calm, high-density Liquid Glass dashboard, it continuously answers three questions: **who is on the network, where traffic goes, and who is allowed in**.

> Try it live: [**zora-demo.rheatin.workers.dev**](https://zora-demo.rheatin.workers.dev/) (synthetic browser-side demo, no router required, auto-updated from `main`)

---

## Three Decoupled Components

Zora is split into three clean, independently deployable layers:

| Component | Role | Standalone? | Key Properties |
|---|---|---|---|
| **`luci-theme-zora`** (Theme &amp; UI shell) | Zero-build OpenWrt LuCI theme (ucode + Vanilla JS + CSS) | **Yes** (`--theme-only`, **zero backend deps**) | Dark / Light / Auto, Flat / Liquid Glass optical rails, mobile bottom-sheets; gracefully renders stock LuCI pages without `zorad` |
| **`zorad`** (Core backend daemon) | 11-package pure-Rust + CO-RE eBPF static `musl` binary | Runs headless (`ubus` + `:9530` API) | Zero Lua, zero `jq`; atomic standalone `nftables` tables, dual SQLite WAL (`history.db` + `logs.db`), 177 RPCs, 3-lane non-blocking scheduler |
| [**`zora-modules`**](https://github.com/rheatin/zora-modules) (Signed plugin ecosystem) | Standalone L2 hot-loadable module catalog &amp; CI | Installed on demand, decoupled from core upgrades | Separate process + UDS isolation, Ed25519 signature verification, multi-source `index.json` catalog, same-package `luci/*.js` native card hot-delivery |

> **How modules work (L1 / L2)**:
> - **L1 built-in modules**: e.g. `zora.autodirect`, compiled into `zorad` for zero-copy scheduling.
> - **L2 external modules**: e.g. `zora.ap.ssh` (QCA/RD08 &amp; `iw` AP SSH telemetry), running as isolated processes communicating over UDS (`SO_PEERCRED`), **signed-only by default** (Ed25519 fail-closed), keeping user `data/` on uninstall.
> - **Plugin-agnostic host**: `rheatin/Zora` contains **zero hardcoded plugin code**; modules declare `ui_module` in `manifest.json`, and `zorad` verifies and hot-delivers signed `luci/*.js` assets to `/www/luci-static/resources/zora/modules/` for lazy loading.

---

## Highlights

- **Decoupled, standalone OpenWrt theme** — `luci-theme-zora` is completely separated from `zorad` with **zero backend dependencies**; users who only want a modern OpenWrt LuCI UI can install the theme package standalone (`--theme-only` or `luci-theme-zora-*.apk`) without touching router services.
- **Zero-build L1 optical glass shell** — Native ucode + Vanilla JS with Dark / Light / Auto themes, optional Flat / Liquid Glass (L1 optical glass rails) surface mode, solid or wallpaper backgrounds, live ZH/EN sync, tuned mobile input proportions, and mobile bottom-sheets.
- **Pure-Rust + CO-RE eBPF daemon (`zorad`)** — 11-package pure-Rust workspace compiled into a static `musl` binary with zero Lua runtime, zero `jq`, and zero shell `zora-update`/`zora-autodirect` scripts; 0-relocation TCX on Linux `6.6+` coexisting cleanly with `honk`, plus pure-Rust `AF_PACKET` cBPF / `ctnetlink` (with Software Flow Offloading detection & procfs fallback).
- **4-way telemetry & 3-lane non-blocking scheduler** — Mirrored direct/proxy × up/down waveform, offline world topology, 24h presence timeline, and click-to-inspect device/app/flow/DNS slices; **Lane A/B/C scheduling** defers external plugin polls outside the tick to bypass LuCI `rpc.batch()` head-of-line blocking and keep `1s` sampling rock-solid.
- **Zero-disruption firewall reconciliation** — Standalone `nftables` tables (`inet zora_block` / `zora_limit` / `zora_tag`), atomic `nft -c -f -` validated batches, and `dnsmasq SIGHUP` reloads — never calls `fw4 reload`.
- **Two-repo decoupled signed module ecosystem** — Host core **`rheatin/Zora`** and plugin center [**`rheatin/zora-modules`**](https://github.com/rheatin/zora-modules) are 100% physically separated (**zero hardcoded plugin code** in the host UI); supports **multi-source `index.json` catalogs**, targeted version-history install/rollback (`prev_version`), uninstall preserving `data/` by default, and **official-signature-only `luci/*.js` same-package hot-delivery**.
- **External Panel API & standalone `:9530` shell** — Built-in `:9530` HTTP/WS API (OpenAPI 3.1.0, **11 live `/api/v1/*` routes** plus optional `/` zero-duplication standalone panel shell with native upload/backup download, **177 RPCs**: `72` read-only + `95` admin write = `167` external RPCs, `10` internal-only blocked), scoped tokens, `auth_ok` / single-use ticket auth, and `1 Hz` RFC 7396 deltas; runs cleanly without proxy engines or `qosmate` with instant `luci-theme-bootstrap` fallback and `zorad doctor`.

---

<a id="preview"></a>
## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-dark.webp" alt="Dark Mode" width="100%" />
      <br /><sub>Dark Liquid Glass (default)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-light.webp" alt="Light Mode" width="100%" />
      <br /><sub>Light Frost</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/telemetry-dark.webp" alt="Telemetry" width="100%" />
      <br /><sub>4-way telemetry · AppID · Flows · DNS Radar</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/topology-switcher-dark.webp" alt="Topology" width="100%" />
      <br /><sub>Offline world topology · Node switcher · Ledger</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/cmdk-dark.webp" alt="Command Palette" width="100%" />
      <br /><sub>Command Palette (⌘K)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/mobile-dark.webp" alt="Mobile" width="100%" />
      <br /><sub>Mobile bottom-sheets &amp; floating dock</sub>
    </td>
  </tr>
</table>

---

<a id="install"></a>
## Quick Install

One-line installer (auto-detects `apk` / `opkg` and verifies SHA-256):

#### Full install (`zorad` backend + `luci-theme-zora` theme)

> **Required dependencies (`zora-core` / `zorad`)**: `luci-base`, `rpcd`, `nftables`, `firewall4`, `curl` (plus recommended `ca-bundle` for HTTPS TLS verification and `uhttpd-mod-ubus` for LuCI `/ubus` calls). `.apk` installs resolve these automatically; for `.tar.gz` / `install.sh`, make sure they are present first:
>
> ```sh
> # OpenWrt 25.12+ (apk)
> apk add luci-base rpcd nftables firewall4 curl ca-bundle
> # OpenWrt 23.05 / 24.10 (opkg)
> opkg update && opkg install luci-base rpcd nftables firewall4 curl ca-bundle
> ```

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)"
```

#### Theme only (standalone package, zero backend deps)

If you only want the modern OpenWrt LuCI theme without the `zorad` telemetry/control backend:

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)" -- --theme-only -y
```

<sub>Or download just `luci-theme-zora-*.apk` from Releases and run `apk add --allow-untrusted luci-theme-zora-*.apk`. Swap `curl -fsSL` for `wget -qO-` if needed; supports `--mirror https://ghfast.top/` and `--uninstall -y` (restores Bootstrap).</sub>

<details>
<summary><strong>Other install methods, upgrade, diagnostics &amp; uninstall</strong></summary>

#### Native `.apk` (OpenWrt 25.12+)
`zora-core` is an arch-specific package (`LUCI_PKGARCH:=$(ARCH_PACKAGES)`) bundling `/usr/sbin/zorad` with zero Lua dependency. Download the matching package (`x86_64` or `aarch64_cortex-a53`) from [GitHub Releases](https://github.com/rheatin/Zora/releases/latest) to `/tmp`:

```sh
apk add --allow-untrusted /tmp/zora-core-*.apk /tmp/luci-theme-zora-*.apk
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci
/etc/init.d/rpcd restart
```

#### Universal `.tar.gz` (OpenWrt `23.05 / 24.10 / 25.12+`)

```sh
sha256sum -c zora-*.tar.gz.sha256
tar -xzf zora-*.tar.gz && cd zora-*
sh install.sh   # optional: --theme-only | --no-start
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci
```

#### Operations

```sh
# SHA-256 hot upgrade
ubus call zora.core updatecheck '{"force":true}'
ubus call zora.core updateapply

# Service status & diagnostics
/etc/init.d/zorad status_detail
ubus call zora.core selfcheck

# Fall back to luci-theme-bootstrap
uci set luci.main.mediaurlbase='/luci-static/bootstrap' && uci commit luci

# Uninstall
apk del luci-theme-zora zora-core   # or run sh uninstall.sh in the tarball directory
```

</details>

---

<a id="details"></a>
## Architecture &amp; Details

<details>
<summary><strong>Requirements &amp; dependencies (apk / opkg)</strong></summary>

| Area | Requirement | Fallback |
|---|---|---|
| **Arch** | `x86_64` / `aarch64` static `musl` binary (zero Lua) | Use `--theme-only` on other arches |
| **OpenWrt** | `25.12+` (`apk`) primary, `23.05 / 24.10` (`opkg`) supported | Auto-detected by installer |
| **Kernel / eBPF** | Linux `6.6+` enables `zora_tcx.bpf.o` (0 CO-RE relocations) | `< 6.6` / `--no-ebpf` falls back to pure-Rust `AF_PACKET` cBPF + `conntrack` / dnsmasq |
| **Memory / storage** | Adaptive `tiny / balanced / archive` tiers, domain cap &amp; RSS watermarks | Tunable in Settings → System |
| **Required (`zora-core`)** | `luci-base`, `rpcd`, `nftables`, `firewall4`, `curl` (recommended: `ca-bundle`, `uhttpd-mod-ubus`, `dnsmasq`) | Matches `Makefile` `LUCI_DEPENDS`; `install.sh` enforces `nft` |
| **Theme-only (`luci-theme-zora`)** | `luci-base` only | Zero backend, `nftables`, or `curl` dependencies |
| **Optional** | `wireguard-tools` (WG keypair generation in UI), `arping` (active ARP probing) | Gracefully degraded when absent; passive DNS uses pure-Rust `AF_PACKET` cBPF (**no `tcpdump` needed**) |

```sh
# OpenWrt 25.12+ (apk) — optional extras
apk add wireguard-tools

# OpenWrt 23.05 / 24.10 (opkg) — optional extras
opkg install wireguard-tools
```

</details>

<details>
<summary><strong>Proxy engines &amp; optional plugin capability matrix</strong></summary>

`zorad` auto-detects the active proxy core and degrades cleanly when proxy engines or optional plugins are absent:

| Proxy Engine | Detection | Live Flows / Groups / Node Switch | Auto-Direct (`Auto-Direct`) | Custom Domain → Arbitrary Group | Notes &amp; Limits |
|---|---|---|---|---|---|
| **`honk`** (full parity) | Native `:9527` + optional Clash `:9090` 4-tuple join | Full support (incl. latency &amp; leaf node names) | Native API splice (`# [autodirect]`) | Supported (`# [zora-manual-routes]`) | eBPF TPROXY terminates client TCP and opens a new outbound socket; per-app DSCP applies only to direct/bypassed traffic |
| **`OpenClash` / `Nikki` / `Mihomo`** | Clash-compatible API (`external-controller`) | Supported (`/connections`, `/proxies`, delay history, `PUT /proxies/{group}`) | Writes `rule-providers` YAML (requires mounted `zora-autodirect` provider; allow `SAFE_PATHS` on OpenClash) | Not supported yet (`AutoDirect` / `DIRECT` only) | Accurately supports `Redir-Host / Fake-IP / TUN+Fake-IP` (with Fake-IP filtering &amp; eBPF TUN exclusion); per-app DSCP does not apply to proxied TCP, and bypassed bare-IP direct flows under Fake-IP cannot reverse-lookup via passive DNS |
| **`sing-box` / `HomeProxy`** | Clash-compatible API (requires `clash_api`) | Supported (within Clash API surface) | Writes `version: 2` JSON rule-set (requires mounted rule-set) | Not supported yet (`AutoDirect` / `DIRECT` only) | Falls back to direct `ctnetlink` telemetry when `clash_api` is disabled |
| **No proxy (`none`)** | Default | Hides proxy curves, arcs &amp; groups | Unavailable | Unavailable | Keeps direct 4-way telemetry, passive DNS, client control &amp; `nftables` blocking |

| Optional Plugin / Module | Feature Enabled | Fallback When Absent |
|---|---|---|
| **`qosmate`** / **`SQM (CAKE)`** | `QoS` card (queue share &amp; DSCP flows) | **`inet zora_tag` tagging still works standalone**; queue telemetry natively supports both `qosmate` (5-tier HFSC) and `SQM` (root `CAKE diffserv*` tins; warns when `besteffort` ignores DSCP). Without either, no local queue stats; direct/bypassed traffic only |
| **`lucky`** | Reverse-proxy detection &amp; status | Status hidden; run `zorad realip-patch` to restore real client IPs behind a proxy |
| **`wireguard-tools`** | In-UI WG keypair generation | Existing WG state remains readable; keygen disabled |
| **`zora.ap.ssh`** (L2 module) | `APs` card (health/radios/Flow) &amp; wireless badges on `Clients` | Module omitted; no wireless badges on `Clients` |

> **Verification scope**: `honk` + `qosmate`, `SQM (CAKE diffserv4 / diffserv3 / besteffort)`, and `OpenClash / Mihomo` across all three modes (`Redir-Host / Fake-IP / TUN+Fake-IP`, including Fake-IP filtering and eBPF TUN exclusion) are verified on live VM 200 and live on `main` (`trafficlive`, `liveflows`, `tagview`, `capabilities`, `syshealth`, and per-rule hit counters aligned).

</details>

<details>
<summary><strong>Feature matrix (15 Bento cards · 7 drawers · 9 settings tabs)</strong></summary>

**Dashboard cards (13 visible by default; `QoS` and `APs` are opt-in)**

| Card | Summary | Prerequisites / Fallback |
|---|---|---|
| `Clients` | 4-way split, stable `device_id`, decoupled link-badge registry (`setClientMeta`, Wi-Fi `6G/5G/2.4G` & wired `LAN` pills), safe single-IP blocking & merge/undo | Direct-only without proxy; hides link pills without a provider module |
| `Gateway` | CPU/RAM/conntrack/disk, GeoIP, STUN NAT, 4 quick actions | Skips GeoIP without `.xdb` |
| `Real-Time` | Mirrored SVG waveform, `3m–All` + calendar, zoom, Time Slice | Direct-only without proxy |
| `Topology` | Offline world map, Egress/Ingress/Ledger views, node switcher | Hides proxy arcs without proxy |
| `Activity` | 24h transition-only online/offline timeline (`Exact / 5m / 1h`) | Stops cleanly if disabled |
| `History` | 4-way stacked bars with click-to-drill bucket view &amp; **4-dim Rankings Drawer** (`Clients / Apps / Proxy / Direct` × `Today / Week / Month / All / Custom`) | Direct-only without proxy |
| `Latency` | Browser HTTP probes + Proxy/WAN/DNS RTT + Split-Routing check | Hides Proxy RTT without `honk` |
| `Apps` | Passive AppID (`Today / 7d / Custom`), By App / By Device | Hostname/IP only, never port-only |
| `Flows` | Live 4-tuple flows, protocol filter (`TCP / UDP / QUIC / ICMP`) &amp; `QUIC` badge, freeze, inline classify, Block Host/IP | Conntrack-only without proxy |
| `Auto-Direct` | Built-in L1 module (`zora.autodirect`) fallback discovery, direct probing, group routing | Writes need `honk` or compatible rule sets; read-only otherwise |
| `Security` | Login audit, unknown device inbox, 24h WAN attack GeoIP | Real IP behind proxy needs `zorad realip-patch` |
| `Domains` | DNSSEC, passive DNS samples, blocked hits (`1h–All`) | Samples need eBPF TCX / `AF_PACKET` cBPF / dnsmasq `logqueries` |
| `Curfew` | Groups, 3 isolation scopes, permanent/scheduled blocks | `inet zora_block` OOB |
| `QoS` *(opt-in)* | 5-tier HFSC / `SQM CAKE` diffserv share, DSCP marked flows, direct rules | `inet zora_tag` tags standalone; queue stats natively support `qosmate` or `SQM (CAKE diffserv*)`; direct flows only |
| `APs` *(opt-in)* | UniFi-style AP health KPIs, per-radio load share bars, collapsed-by-default station details, `List \| Flow` topology, publishes wireless badges to `Clients` | Install `zora.ap.ssh` from `rheatin/zora-modules` (hot-delivers signed `luci/ap_ssh.js`) |

**7 drawers &amp; global UX**: Client/App/Dev-App Inspector (with device merge/undo & identity mode pinning), Time-Slice (4-tier fallback), Bucket Breakdown, Topology Node Details, Split-Routing IP Check, Group &amp; Port Rules, Classify/Widget/WG-QR/Update modals, `⌘K` Command Palette, and **9-tab Settings Hub** (`Appearance`, `Guard`, `Feeds`, `QoS`, `Tunnel (WG)`, `Notify`, `Modules`, `System`, `Logs`; tabs lazy-load via `L.require('zora.settings.<tab>')`, `Modules` provides a two-zone Installed/Catalog manager in signed-only default mode with dynamic `ui_module` config panels).

</details>

<details>
<summary><strong>Pipeline &amp; DSCP-to-HFSC mapping</strong></summary>

```mermaid
flowchart LR
    MOD["rheatin/zora-modules<br/>Ed25519 Signed Pkg (bin + luci/*.js)"] -->|"HTTPS index.json · hot-delivery"| D["zorad (Rust)<br/>177 RPCs · Tokio · Module Broker"]
    MOD -.->|"0644 luci/*.js lazy require"| UI["luci-theme-zora<br/>Plugin-Agnostic Zero-Build UI"]
    UI <-->|"ubus RPC (permanent) / optional :9530 WS telemetry"| D
    D <--> STORE["/etc/zora/*.json<br/>history.db + logs.db + timeslice-blobs.db + tmpfs"]
    D <--> PROXY["honk / OpenClash / sing-box"]
    D -->|"SIGHUP"| DNS["dnsmasq (2.93+)"]
    D -->|"atomic nft batch"| K["eBPF TCX → zora_block → zora_limit → zora_tag (-160) → qosmate (-150)"]
```

| DSCP | HFSC Class | Typical Traffic |
|---|---|---|
| `ef` / `cs5` | `1:11` Realtime | Competitive game UDP, VoIP |
| `cs4` / `af41` | `1:12` High | Conferencing, SSH / RDP |
| `cs0` | `1:13` Default | General web &amp; washed defaults |
| `af11` / `cs2` | `1:14` Low | Streaming buffers, cloud sync |
| `cs1` | `1:15` Bulk | Torrents, backups, mirror sync |

> **Proxy Engine Modes & Accounting Boundaries (Honest Scope)**:
> - **Accurately supported**: Honk, OpenClash (Mihomo), Nikki, and sing-box across **TPROXY, Redirect, TUN (gVisor / System / Mixed), Fake-IP, and Redir-Host (including TUN+Fake-IP)** modes attribute domains, apps, and egress nodes via `/connections`. On the kernel side, eBPF TCX automatically excludes proxy TUN virtual interfaces, while conntrack and passive DNS filter RFC 2544 Fake-IP (`198.18.0.0/15`) and local `REDIRECT` DNAT entries; shared proxy-vs-conntrack deduplication keeps `trafficlive`, `appstats`, `timeslice`, and `liveflows` on one consistent, non-double-counted basis (while preserving exact 4-tuple isolation for multiplexed UDP such as BitTorrent/QUIC).
> - **Explicit kernel & mode limits**:
>   1. **Per-app QoS / DSCP on proxied TCP**: transparent proxies (Honk / OpenClash / sing-box) terminate client connections and open fresh outbound sockets, so per-app DSCP applies only to direct/bypassed traffic (e.g. game UDP), never proxied TCP.
>   2. **Passive DNS reverse lookup under Fake-IP**: Zora ignores ephemeral `198.18.0.0/15` DNS answers so they never pollute the passive DNS cache; proxied/core-handled flows still attribute accurately via Clash API `host`/`sniffHost`, while raw-IP direct flows that completely bypass the proxy cannot reverse-lookup Fake-IPs.
>   3. **Direct-only IPv6**: IPv6 flows reported by the proxy core `/connections` API are counted; direct-only IPv6 flows bypassing the proxy are not yet accounted per-device via `ctnetlink` (`ctnetlink_bridge` currently converts IPv4 conntrack entries only).
>   4. **Flow Offloading**: when OpenWrt software/hardware flow offloading is enabled, offloaded long-lived direct flows may bypass `conntrack` / TCX counters; Zora surfaces this explicitly in `doctor` and `capabilities`.

</details>

<details>
<summary><strong>Live benchmarks (PVE CT 102 / VM 200 measured)</strong></summary>

Measured on `PVE CT 102 / VM 200` (stripped static `musl` builds with live dual SQLite WAL):

| Metric | PVE Measured |
|---|---|
| Stripped static `musl` binaries | `zorad-x86_64-musl` `~8.2 MiB` (`8.17 MiB`) · `zorad-aarch64-musl` `~6.4 MiB` |
| Live VM 200 idle `VmRSS` | `~8.1–8.9 MiB` |
| `history.db` steady `VmRSS` | `~3.65 MiB` (`Tiny`, `cache_size=-512`) / `~4.2–4.4 MiB` (`Balanced`/`Archive`, `cache_size=-2000`) |
| `logs.db` steady `VmRSS` | `~2.1–2.4 MiB` (capped `<3.8 MiB` at 50k rows) |
| SQLite-only `history.db` Flash (steady) | `Tiny (3d)` `1.91 MiB` · `Default (7d)` `3.57 MiB` · `Balanced (30d)` `10.08 MiB` · `Half-Year (180d)` `34.82 MiB` · `Year (365d)` `51.56 MiB` (90d hourly → daily fold) |
| Allocator &amp; procd guardrails (data-driven) | Retain `musl mallocng` (returns **92.3%** freed ring RSS vs `mimalloc` **0%** returned); tier-adaptive SQLite `cache_size` (`-512` Tiny / `-2000` Balanced·Archive); `ZORAD_NICE=5` via procd + `ZORAD_OOM_SCORE_ADJ=300` self-applied via `/proc/self/oom_score_adj` at startup |
| Flash wear protection | `history.db` 900s batched WAL + dedicated `logs.db` &amp; `timeslice-blobs.db` (`Tiny` places `/tmp/zora-logs.db` on tmpfs) |

</details>

<details>
<summary><strong>Diagnostics &amp; tests</strong></summary>

```sh
/etc/init.d/zorad status_detail
ubus call zora.core selfcheck
ubus call zora.core syshealth
nft list table inet zora_block
nft list table inet zora_tag

# Automated test suites (run from repo root; cargo lives under zorad/)
(cd zorad && cargo test --workspace)
node test/check_openapi.mjs
node test/pbt_js.mjs
```

</details>

---

## Docs &amp; License

- [`docs/api.md`](docs/api.md) — Complete 177-RPC reference (`ubus` + `:9530` External Panel API, 11 live `/api/v1/*` routes)
- [`docs/openapi-v4.yaml`](docs/openapi-v4.yaml) — Canonical OpenAPI 3.1.0 External Panel API contract (11 live `/api/v1/*` routes including module broker &amp; CSP static UI)
- [`docs/v4-architecture.md`](docs/v4-architecture.md) — v4 Rust + CO-RE eBPF architecture, dual-DB storage &amp; security model
- [`docs/module-sdk.md`](docs/module-sdk.md) — L1 / L2 module SDK, signed catalog (`index.json`), `luci/*.js` hot-delivery &amp; dynamic `ui_module` guide
- [`rheatin/zora-modules`](https://github.com/rheatin/zora-modules) — Official standalone L2 module catalog (Ed25519-signed releases including `zora.ap.ssh`)
- [`demo/README.md`](demo/README.md) — Live demo &amp; local static build guide
- [`AGENTS.md`](AGENTS.md) — Live router constraints &amp; verification recipes
- [`GLOSSARY.md`](GLOSSARY.md) — Domain terminology
- [`LICENSE`](LICENSE) — Apache-2.0
