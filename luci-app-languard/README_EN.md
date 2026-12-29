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

## Highlights

- **Zero-build Liquid Glass shell** — Native ucode + Vanilla JS with Dark / Light / Auto themes, optional Flat / Liquid Glass surface mode, solid or wallpaper backgrounds, live ZH/EN sync, and mobile bottom-sheets.
- **Pure-Rust + CO-RE eBPF daemon (`zorad`)** — Single `6.2 MB` static `musl` binary with 0-relocation TCX on Linux `6.6+`, coexisting cleanly with `honk`.
- **4-way telemetry & Time Slice** — Mirrored direct/proxy × up/down waveform, offline world topology, 24h presence timeline, and click-to-inspect device/app/flow/DNS slices.
- **Zero-disruption firewall reconciliation** — Standalone `nftables` tables (`inet zora_block` / `zora_limit` / `zora_tag`) and `dnsmasq SIGHUP` reloads — never calls `fw4 reload`.
- **Graceful degradation & instant rollback** — Runs cleanly without proxy engines, `qosmate`, or `tcpdump`; instant `luci-theme-bootstrap` fallback and `/etc/init.d/zorad rollback` to v3 Lua.
- **External Panel API** — Built-in `:9530` HTTP/WS API with 155 external RPCs, scoped tokens, and `1 Hz` RFC 7396 JSON Merge Patch deltas.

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

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)"
```

<sub>Swap `curl -fsSL` for `wget -qO-` if needed. Flags: `--theme-only -y` (zero backend deps), `--full --mirror https://ghfast.top/ -y` (mirror), `--uninstall -y` (remove and restore Bootstrap).</sub>

<details>
<summary><strong>Other install methods, upgrade, rollback &amp; uninstall</strong></summary>

#### Native `.apk` (OpenWrt 25.12+)
Download the matching package (`x86_64` or `aarch64_cortex-a53`) from [GitHub Releases](https://github.com/rheatin/Zora/releases/latest) to `/tmp`:

```sh
apk add --allow-untrusted /tmp/zora-core_*.apk /tmp/luci-theme-zora_*.apk
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci
/etc/init.d/rpcd restart
```

#### Universal `.tar.gz` (OpenWrt `23.05 / 24.10 / 25.12+`)

```sh
sha256sum -c zora-*.tar.gz.sha256
tar -xzf zora-*.tar.gz && cd zora-*
sh install.sh   # optional: --theme-only | --v4 | --v3
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci
```

#### Operations

```sh
# SHA-256 hot upgrade
ubus call zora.core updatecheck '{"force":true}'
ubus call zora.core updateapply

# Instant rollback to v3 Lua (100% config compatible)
/etc/init.d/zorad rollback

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
<summary><strong>Requirements &amp; optional packages (apk / opkg)</strong></summary>

| Area | Requirement | Fallback |
|---|---|---|
| **Arch** | `x86_64` / `aarch64` static `musl` binary | `install.sh --v3` or `--theme-only` |
| **OpenWrt** | `25.12+` (`apk`) primary, `23.05 / 24.10` (`opkg`) supported | Auto-detected by installer |
| **Kernel / eBPF** | Linux `6.6+` enables `zora_tcx.bpf.o` (0 CO-RE relocations) | `< 6.6` uses `conntrack` + `dnsmasq` / `tcpdump` |
| **Memory** | Auto-scales domain cap (`15k–150k`) &amp; RSS watermarks (`96–160 / 128–256 MiB`) | Tunable in Settings → System |
| **Base** | `nftables`, `dnsmasq`, `rpcd`, `uhttpd-mod-ubus`, `curl`, `ca-bundle` | Theme-only needs just `luci-base` |

```sh
# OpenWrt 25.12+ (apk) — optional extras
apk add jq tcpdump wireguard-tools

# OpenWrt 23.05 / 24.10 (opkg) — optional extras
opkg install jq tcpdump wireguard-tools
```

</details>

<details>
<summary><strong>Feature matrix (14 Bento cards · 7 drawers · 8 settings tabs)</strong></summary>

**Dashboard cards (13 visible by default; `QoS` is opt-in when `qosmate` is present)**

| Card | Summary | Prerequisites / Fallback |
|---|---|---|
| `Clients` | 4-way split, search, sort, synced range, Client Inspector | Direct-only without proxy |
| `Gateway` | CPU/RAM/conntrack/disk, GeoIP, STUN NAT, 4 quick actions | Skips GeoIP without `.xdb` |
| `Real-Time` | Mirrored SVG waveform, `3m–All` + calendar, zoom, Time Slice | Direct-only without proxy |
| `Topology` | Offline world map, Egress/Ingress/Ledger views, node switcher | Hides proxy arcs without proxy |
| `Activity` | 24h transition-only online/offline timeline (`Exact / 5m / 1h`) | Stops cleanly if disabled |
| `History` | 4-way stacked bars, click any bucket for client breakdown | Direct-only without proxy |
| `Latency` | Browser HTTP probes + Proxy/WAN/DNS RTT + Split-Routing check | Hides Proxy RTT without `honk` |
| `Apps` | Passive AppID (`Today / 7d / Custom`), By App / By Device | Hostname/IP only, never port-only |
| `Flows` | Live 4-tuple flows, freeze, inline classify, Block Host/IP | Conntrack-only without proxy |
| `Auto-Direct` | Fallback discovery, direct probing, group routing | Writes need `honk` + `jq`; read-only otherwise |
| `Security` | Login audit, unknown device inbox, 24h WAN attack GeoIP | Real IP behind proxy needs `zora-realip` |
| `Domains` | DNSSEC, passive DNS samples, blocked hits (`1h–All`) | Samples need eBPF / `logqueries` / `tcpdump` |
| `Curfew` | Groups, 3 isolation scopes, permanent/scheduled blocks | `inet zora_block` OOB |
| `QoS` *(opt-in)* | 5-tier HFSC/CAKE share, DSCP marked flows, direct rules | Needs `qosmate`; direct flows only |

**7 drawers &amp; global UX**: Client/App/Dev-App Inspector, Time-Slice (4-tier fallback), Bucket Breakdown, Topology Node Details, Split-Routing IP Check, Group &amp; Port Rules, Classify/Widget/WG-QR/Update modals, `⌘K` Command Palette, and 8-tab Settings Hub (`Appearance`, `Guard`, `Feeds`, `QoS`, `Tunnel`, `Alerts`, `System`, `Logs`).

</details>

<details>
<summary><strong>Pipeline &amp; DSCP-to-HFSC mapping</strong></summary>

```mermaid
flowchart LR
    UI["luci-theme-zora<br/>Zero-Build JS / CSS"] <-->|"ubus / :9530 WS"| D["zorad (Rust)<br/>165 RPCs · Tokio"]
    D <--> STORE["/etc/zora/*.json<br/>1h .jsonl.gz · tmpfs"]
    D <--> PROXY["honk / OpenClash / sing-box"]
    D -->|"SIGHUP"| DNS["dnsmasq (2.93+)"]
    D -->|"nft reconcile"| K["eBPF TCX → zora_block → zora_limit → zora_tag (-160) → qosmate (-150)"]
```

| DSCP | HFSC Class | Typical Traffic |
|---|---|---|
| `ef` / `cs5` | `1:11` Realtime | Competitive game UDP, VoIP |
| `cs4` / `af41` | `1:12` High | Conferencing, SSH / RDP |
| `cs0` | `1:13` Default | General web &amp; washed defaults |
| `af11` / `cs2` | `1:14` Low | Streaming buffers, cloud sync |
| `cs1` | `1:15` Bulk | Torrents, backups, mirror sync |

> **Kernel note**: eBPF TPROXY engines like `honk` terminate client TCP and open a fresh outbound socket, so per-app DSCP tagging applies only to direct/bypassed traffic, not proxied TCP.

</details>

<details>
<summary><strong>Live benchmarks (v4.4.0)</strong></summary>

Measured on `OpenWrt 25.12.7 · Linux 6.12.122 · x86_64 · 2 GB RAM` with `113,086` blocked domains and `2,361` blocked IPs:

| Metric | Measured |
|---|---|
| Binary size | `6.2 MB` (embedded `zora_tcx.bpf.o` `80 KB`) |
| Memory | `VmRSS ~55.3 MiB` · `VmHWM ~70.7 MiB` (watermarks `158 / 238 MiB`) |
| `modules_snapshot` (9 modules) | `7 ms` |
| `appstats` / `dnsradar` / `snapshotslice` | `11 ms` / `10 ms` / `2 ms` |
| Flash wear | ~95% write reduction via 1h `.jsonl.gz` ringlog + tmpfs |

</details>

<details>
<summary><strong>Diagnostics &amp; tests</strong></summary>

```sh
zorad status_detail
ubus call zora.core selfcheck
ubus call zora.core syshealth
nft list table inet zora_block
nft list table inet zora_tag

# Automated test suites
cargo test --workspace
node test/pbt_js.mjs
lua5.1 test/run_tests.lua
```

</details>

---

## Docs &amp; License

- [`docs/api.md`](docs/api.md) — Complete 165-RPC reference (`ubus` + `:9530` External Panel API)
- [`docs/v4-architecture.md`](docs/v4-architecture.md) — v4 Rust + CO-RE eBPF architecture &amp; security model
- [`demo/README.md`](demo/README.md) — Live demo &amp; local static build guide
- [`AGENTS.md`](AGENTS.md) — Live router constraints &amp; verification recipes
- [`GLOSSARY.md`](GLOSSARY.md) — Domain terminology
- [`LICENSE`](LICENSE) — Apache-2.0
