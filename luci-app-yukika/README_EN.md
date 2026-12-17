# Yukika (`luci-app-yukika`)

[简体中文](./README.md) | **English**

[![Version](https://img.shields.io/badge/version-v1.9.10-5e72e4.svg)](https://github.com/sukibayashi/luci-app-yukika/releases)
[![OpenWrt](https://img.shields.io/badge/ImmortalWrt%20%2F%20OpenWrt-24.10%2B-00b5e2.svg)](https://immortalwrt.org/)
[![Sing-Box](https://img.shields.io/badge/sing--box-1.12%2B-6f42c1.svg)](https://sing-box.sagernet.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-28a745.svg)](./LICENSE)

**Yukika** is an ultra-minimal, low-memory, single-process **`sing-box 1.12` TUN transparent proxy LuCI app** designed for **ImmortalWrt / OpenWrt 24.10+** (`firewall4 / nftables`) and lightweight ARM64/x86 routers (e.g., NanoPi R2S).

> No `luci-compat`, zero background polling daemons, no bloated `.dat` files — clean, fast, and ready out of the box.

---

## Key Features

- **Single-Process `sing-box 1.12` TUN + Kernel-Level GeoIP Direct Bypass**
  - Uses native binary `.srs` rule sets with `route_exclude_address_set`, keeping direct-routed subnets on native WAN with 0ms forwarding overhead and FullCone NAT compatibility for low-latency gaming.
- **Multi-Protocol Hot-Switching & Real-Connection Delay Testing**
  - Supports `hysteria2://`, `hy2://`, `vless://` (including EdgeTunnel WS `?ed=2048` and Reality), `trojan://`, batch link paste, Base64 auto-decode, and EdgeTunnel adaptive subscriptions.
  - On-demand real-connection latency probing spawns an isolated temporary `sing-box` bound directly to WAN, caches results in `/tmp`, supports one-click sorting by delay and batch deletion, and exits immediately with zero resident overhead.
- **Custom Per-Domain Shunt Rules**
  - Force specific domains or IP/CIDR targets through any individual node (regardless of protocol), Main Proxy, Direct WAN, or Reject.
  - On-demand outbound loading: only the active main node and nodes referenced by enabled shunt rules are injected into `sing-box`. Node dropdowns automatically sort by measured latency with `IP:port` labels, and subscription refreshes auto-rebind referenced nodes cleanly.
- **Stability & Anti-Lag Tuning (`v1.9.10`)**
  - **Bilibili Live Streaming & CDN Direct Bypass**: Adds `bilivideo.com`, `bilivideo.cn`, `bilivideo.net`, `biliapi.net`, `biliapi.com`, `acgvideo.com`, and `b23.tv` to the default direct domain list so live push/pull CDNs and streaming APIs always resolve via local direct DNS with zero routing drift.
  - **Battle.net / Blizzard Login & Windows Update Direct Bypass**: Adds Battle.net / Blizzard core, CDN & login verification domains (`battle.net`, `blizzard.com`, `blz-contentstack.com`, `blzddist1/2-a.akamaihd.net`, `bnetcmsus-a.akamaihd.net`, `blizzard-api/client-api.arkoselabs.com`), NetEase OAuth static domains (`126.net`, `127.net`, `163yun.com`, `netstatic.net`), `windowsupdate.com`, plus direct CIDRs `223.252.234.0/24` and `137.221.64.0/24` — fixing `geoip-cn` subnet gaps and dual-IP login failures on Battle.net.
  - **2-Second Instant Node Hot-Switch (procd `service_stopped()` Fix)**: Moves process cleanup to the standard post-kill `service_stopped()` hook and skips redundant double `dnsmasq` restarts during node switches — eliminating the 20s LuCI RPC timeout and delivering instant in-place UI status updates with live loading feedback.
  - **Universal Remote DNS (`8.8.8.8:53`) + EdgeTunnel Auto-Safeguard**: Defaults remote DNS to `TCP DNS over Proxy` (`8.8.8.8:53`) to avoid HTTP/2 DoH-over-tunnel stalls while remaining 100% compatible with Cloudflare EdgeTunnel nodes (which forbid outbound connections to `1.1.1.1`; automatically falls back to `8.8.8.8` even if `1.1.1.1` is manually configured on a VLESS-WS node).
  - **Hysteria2 Balanced Sweet-Spot Default (`15 / 50 Mbps`)**: Both URI-imported and manually created Hysteria2 nodes default to gentle `15 / 50 Mbps` pacing (with `0 / 0` pure BBR supported), delivering snappy short-video/streaming startup while avoiding aggressive UDP QoS throttling.
  - **Full-Speed Game Downloads & Accelerator / Anti-Cheat Compatibility**: Pre-populated with verified Steam / Epic download CDN domains plus Leigod Accelerator (`leigod.com` / `nn.com`), EA / Respawn (Apex Legends), and Easy Anti-Cheat (`epicgames.dev` / `easyanticheat.net` / `eac-cdn.com`) direct bypass rules — preventing proxy/accelerator IP split conflicts without pausing Yukika.
  - Sniff-verified `protocol: dns` + `port: 53` (UDP/TCP) hijacking with clean `dnsmasq restart` drop-in reload — eliminates `sing-box ↔ dnsmasq` TCP/53 feedback loops while protecting non-53 binary TCP protocols; paired with `udp_timeout=60s`, `tun_mtu=1500`, and `GOMEMLIMIT=64MiB / GOGC=50`.
  - Configurable remote UDP policy (defaults to Direct WAN + remote QUIC UDP/443 reject for seamless voice/STUN and instant browser TCP fallback) plus a shared LAN mixed SOCKS5/HTTP port (`1070`).
- **Built-In Bilingual UI (`中文 | EN`)**
  - Instant Chinese / English toggle right in the top header bar — no separate `luci-i18n` package required.
- **Run-Once Rule Update Engine**
  - Standalone `/usr/bin/yukika-update.sh` with concurrency lock, smart jsDelivr CDN / GitHub raw ordering, and weekly Cron sync (default: Tuesday `07:00`).

---

## Requirements

- Firmware: **ImmortalWrt 24.10+** or **OpenWrt 24.10+** (`firewall4` / `nftables`)
- Packages: `luci-base`, `sing-box` (`>= 1.12.0`), `kmod-tun`, `curl`, `ca-bundle`, `ucode`, `ucode-mod-uci`

---

## Installation

### Option 1: Install Pre-Built `.ipk` from Releases (Recommended)

1. Download the latest `luci-app-yukika_<version>_all.ipk` from [**Releases**](https://github.com/sukibayashi/luci-app-yukika/releases).
2. Upload it to `/tmp` on your router and run via SSH:

```sh
opkg update
opkg install sing-box kmod-tun curl ca-bundle ucode ucode-mod-uci
opkg install /tmp/luci-app-yukika_*_all.ipk
```

3. Refresh LuCI and open **Services → Yukika**.

### Option 2: Zero-SDK Local `.ipk` Packaging

Package a standard OpenWrt `.ipk` in 1 second on Windows, Linux, or macOS without needing the full OpenWrt SDK:

```bash
# Cross-platform (Windows / Linux / macOS, requires Python 3)
python3 build-ipk.py

# Linux / WSL
bash build-ipk.sh
```

The package will be written to `dist/luci-app-yukika_<version>_all.ipk`.

---

## Uninstall

```sh
opkg remove luci-app-yukika
```

Stopping or uninstalling cleanly tears down the TUN interface, `nftables` / `ip rule` entries, and the temporary `dnsmasq` drop-in file without modifying `/etc/config/dhcp`.

---

## Disclaimer & License

- Intended for educational, research, and lawful network administration purposes only.
- Released under the [MIT License](./LICENSE).
