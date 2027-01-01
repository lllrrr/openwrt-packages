<div align="center">

<img src="docs/screenshots/promo.png" alt="Flux — Precision Telemetry Theme for OpenWrt" width="100%">

# luci-theme-flux

**Precision Telemetry Theme for OpenWrt LuCI**

[简体中文](README_zh.md) · [English](README.md)

<p align="center">
  <a href="https://github.com/waynesg/luci-theme-flux/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/waynesg/luci-theme-flux/build.yml?branch=main&label=build&logo=github&cacheSeconds=60" alt="Build"></a>
  <a href="https://github.com/waynesg/luci-theme-flux/releases/latest"><img src="https://img.shields.io/github/v/release/waynesg/luci-theme-flux?label=release&color=blue&cacheSeconds=60" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/waynesg/luci-theme-flux?color=brightgreen&cacheSeconds=60" alt="License"></a>
  <a href="https://github.com/waynesg/luci-theme-flux/releases"><img src="https://img.shields.io/github/downloads/waynesg/luci-theme-flux/total?color=brightgreen&cacheSeconds=60" alt="Downloads"></a>
  <a href="https://github.com/waynesg/luci-theme-flux/stargazers"><img src="https://img.shields.io/github/stars/waynesg/luci-theme-flux?style=social&cacheSeconds=60" alt="Stars"></a>
</p>

</div>

---

**Version:** `1.3.1` · **License:** [MIT](LICENSE) · **Compatibility:** Verified on OpenWrt / ImmortalWrt **24.10** and OpenWrt **25.12**; compatible with **23.05** / **snapshot**.

## ✨ Key Features

- **Full-Screen Telemetry Dashboard**: Keeps native *Status › Overview* intact and brings WAN/LAN, wireless, clients, connections, CPU/memory/temperature, NAT type and adaptive 2–12+ port topology into one live view.
- **Three Distinct Card Layouts**: Choose *Aggregate* (fixed KPIs, telemetry bands and a 20–90°C temperature curve), *Compact* or *Detailed* — each mode arranges cards to fit its own rhythm.
- **Light/Dark Themes & Scoped Typography**: Pair light or dark mode with customizable dual-color accents; system fonts keep text readable everywhere, display fonts accent the dashboard and brand, and `tabular-nums` aligns dense tables.
- **Smart Client List**: A 7-column desktop view (cards on mobile) with one-click MAC copy, Docker (`02:42:`) and major brand icon recognition, detail drawers and compact status pills.
- **Expressive Charts & Privacy Control**: Hover over the 7-day bar chart for per-day traffic breakdowns; a single header button blurs public IPs and MACs, with hover-to-peek and click-to-reveal.
- **Persistent Settings & In-App Updates**: Preferences are saved through `/cgi-bin/flux-settings` into `/etc/config/flux`, alongside an accordion sidebar, background-tab sleep and `.ipk`/`.apk` update checks.
- **Dual Templates & Bilingual UI**: Ships `ucode` (24.10+) and Lua (23.05) templates with complete English and Simplified Chinese language packs.

## 📸 Screenshots

![Flux](docs/screenshots/promo.png)

### Dashboard — Dark (Aggregate)
![Dashboard Dark](docs/screenshots/dashboard-dark.png)

### Dashboard — Light
![Dashboard Light](docs/screenshots/dashboard-light.png)

### Physical Ports & Clients
![Ports and Clients](docs/screenshots/ports-clients-dark.png)

### Physical Ports & Clients — Light
![Ports and Clients Light](docs/screenshots/ports-clients-light.png)

### Clients — Light
![Clients Light](docs/screenshots/clients-light.png)

### Theme Settings
![Theme Settings](docs/screenshots/theme-settings.png)

### Client Details
![Client Details](docs/screenshots/client-details.png)

### Mobile
| Light | Dark |
|---|---|
| ![Mobile Light](docs/screenshots/mobile-light.png) | ![Mobile Dark](docs/screenshots/mobile-dark.png) |

### Mobile Ports — Light
![Mobile Ports Light](docs/screenshots/mobile-ports-light.png)

## 🛠️ Building & Layout

The repository root is a self-contained OpenWrt package with pre-bundled assets and compiled `.lmo` catalogs, so compiling firmware needs **no Node.js**:

```sh
git clone https://github.com/waynesg/luci-theme-flux.git package/luci-theme-flux
make menuconfig        # LuCI  > Themes  > luci-theme-flux
make package/luci-theme-flux/compile V=s
```

| Path | Purpose |
| :--- | :--- |
| `src/js/`, `src/css/` | Frontend sources, bundled by `node build.js` for development. |
| `theme/` | Install tree (templates, CGI bridges, UCI config, `uci-defaults`). |
| `po/`, `tools/po2lmo.js` | Translation sources and dependency-free PO→LMO compiler. |
| `docs/screenshots/` | Promo banner and showcase screenshots. |

## 📦 Installation

Upload the package to `/tmp/` on the router. Both language catalogs are built in; uninstalling restores `mediaurlbase` to `/luci-static/bootstrap`.

**OpenWrt 25.12+ (`apk`)**

```sh
apk add --allow-untrusted /tmp/luci-theme-flux-1.3.1-r1.apk
```

**OpenWrt / ImmortalWrt 23.05 / 24.10 (`opkg`)**

```sh
opkg install /tmp/luci-theme-flux_1.3.1-r1_all.ipk
```

## ⚙️ Configuration

Settings are stored in `/etc/config/flux` and preserved across package upgrades and `sysupgrade`.

## 📄 License

[MIT](LICENSE)
