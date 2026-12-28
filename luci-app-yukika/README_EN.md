# Yukika (`luci-app-yukika`)

[简体中文](./README.md) | **English**

[![Version](https://img.shields.io/badge/version-v1.2.0-5e72e4.svg)](https://github.com/sukibayashi/luci-app-yukika/releases)
[![OpenWrt](https://img.shields.io/badge/ImmortalWrt%20%2F%20OpenWrt-24.10%2B-00b5e2.svg)](https://immortalwrt.org/)
[![Sing-Box](https://img.shields.io/badge/sing--box-1.12%2B-6f42c1.svg)](https://sing-box.sagernet.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-28a745.svg)](./LICENSE)

**Yukika** is a clean, lightweight **transparent proxy plugin for ImmortalWrt / OpenWrt 24.10+** (great for compact routers like NanoPi R2S), powered by a single `sing-box 1.12` process.

> **Design goal**: Low RAM, simple UI, rock-solid daily stability — zero background clutter and a clean network restore whenever stopped.

---

## Why Yukika?

- **Lightweight & Low Memory**
  - Runs as one single `sing-box` process (~**40–60 MB** RAM in daily use), easily fitting 1GB routers.
  - Direct traffic stays on your native broadband with no extra detour or slowdown.
- **Easy Multi-Node Management & Fast Switching**
  - Import `hysteria2://`, `hy2://`, `vless://` (EdgeTunnel & Reality), and `trojan://` via batch link paste or subscription URLs.
  - Built-in **one-click real-delay test**, click-to-sort latency column, batch delete, and smooth **2–4s node hot-switching**.
- **Per-Site Custom Routing**
  - Send specific websites through a dedicated node, direct broadband, or block them — only active/referenced nodes are loaded into memory.
- **Smooth Out of the Box**
  - **Gaming & Accelerator Friendly**: Pre-configured direct rules for Steam / Epic full-speed downloads, Battle.net login, EA / Apex, anti-cheat services, and popular game accelerators — no need to pause the proxy before gaming.
  - **Everyday Apps Ready**: Pre-tuned direct rules for Bilibili Live streaming, Windows Update, and PayPal (avoids datacenter IP login blocks while keeping biometric verification working).
  - **Stable Defaults**: Uses universal remote DNS (`8.8.8.8`), balanced Hysteria2 default pacing, and an optional shared LAN proxy port (`1070`).
- **Built-In Bilingual UI**
  - Switch between `中文 | EN` right from the top-right corner — no extra language pack needed.
- **Automatic Rule Updates**
  - Updates rule sets automatically every Tuesday at `07:00` and exits immediately with zero resident overhead.

---

## Requirements

- Firmware: **ImmortalWrt 24.10+** or **OpenWrt 24.10+** (`firewall4 / nftables`)
- Packages: `luci-base`, `sing-box` (`>= 1.12.0`), `kmod-tun`, `curl`, `ca-bundle`, `ucode`, `ucode-mod-uci`

---

## Quick Install

### Option 1: Install Pre-Built `.ipk` (Recommended)

1. Download the latest `luci-app-yukika_<version>_all.ipk` from [**Releases**](https://github.com/sukibayashi/luci-app-yukika/releases).
2. Upload it to `/tmp` on your router and run via SSH:

```sh
opkg update
opkg install sing-box kmod-tun curl ca-bundle ucode ucode-mod-uci
opkg install /tmp/luci-app-yukika_*_all.ipk
```

3. Refresh LuCI and open **Services → Yukika**.

### Option 2: Build `.ipk` Locally (No SDK Needed)

Package a standard `.ipk` in 1 second into `dist/`:

```bash
# Windows / Linux / macOS (Python 3)
python3 build-ipk.py

# Linux / WSL
bash build-ipk.sh
```

---

## Uninstall

```sh
opkg remove luci-app-yukika
```

Stopping or uninstalling automatically removes the TUN interface, firewall rules, and temporary DNS config, cleanly restoring native direct broadband without touching `/etc/config/dhcp`.

---

## Disclaimer & License

- For educational, research, and lawful network administration use only.
- Released under the [MIT License](./LICENSE).
