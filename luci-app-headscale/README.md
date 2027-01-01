# luci-app-headscale

OpenWrt LuCI management application for the [Headscale](https://github.com/juanfont/headscale) control server, powered by the companion [`openwrt-headscale`](https://github.com/permails/openwrt-headscale) daemon package.

> **Required Backend Package:** This LuCI application manages UCI configuration, `ubus` RPC actions, and the Web UI for [`openwrt-headscale`](https://github.com/permails/openwrt-headscale) (`+headscale`), which provides the `headscale` binary, `procd` init lifecycle, `config.yaml` generator, and hardware storage detection / RAM flash-protection engine.

---

## Overview & Architecture

Designed for OpenWrt 24.10 / 25.x+ (`apk` and `opkg` compatible) using LuCI client-side JS views, static CSS preloaded in `<head>` via `menu.d` (zero unstyled flash / FOUC), and a native `ucode` RPCD backend.

```
+-----------------------------------------------------------------------+
|                    Client Browser (LuCI JS + CSS)                     |
|   Views: Overview, Settings, Nodes, Users, PreAuthKeys, ACL, Log      |
+----------------------------------+------------------------------------+
                                   | ubus JSON-RPC
                                   v
+-----------------------------------------------------------------------+
|               OpenWrt RPCD (`luci.headscale` via ucode)               |
|           (/usr/share/rpcd/ucode/headscale.uc & acl.d JSON)           |
+--------------------+-------------------------------+------------------+
                     |                               |
                     v                               v
+---------------------------------------+   +---------------------------+
|         openwrt-headscale             |   |      OpenWrt Procd        |
| /etc/init.d/headscale & headscale.sh  |   |   & Firewall4 (nftables)  |
| (Storage Probe, RAM/Direct Sync, CLI) |   |   (/etc/config/firewall)  |
+--------------------+------------------+   +---------------------------+
                     |
        +------------+------------+
        v                         v
+-------------------+   +-------------------------------+
| Persistent Vault  |   |     SQLite Database           |
| /etc/headscale/   |   |  RAM (/tmp) <-> Persist Disk  |
|     vault.db      |   |  (managed by openwrt-headscale)|
+-------------------+   +-------------------------------+
```

---

## Key Features

### 1. Native `ucode` RPCD Backend & Direct RPC Operations
- **`ucode` Service Object (`luci.headscale`)**: Replaces legacy shell RPCD scripts with `/usr/share/rpcd/ucode/headscale.uc` (`rpcd-mod-ucode`), enforcing strict `read` / `write` `acl.d` permission separation and non-blocking execution with timeouts.
- **Immediate Cluster Actions**: Node, User, Pre-Auth Key, and ACL edits execute immediately via `ubus` RPC against the live Headscale daemon, while **Settings** uses standard OpenWrt UCI `Save & Apply`.

### 2. Flash Protection & Smart Storage Integration (`openwrt-headscale`)
- Integrates with [`openwrt-headscale`](https://github.com/permails/openwrt-headscale)'s `/usr/share/headscale/headscale.sh probe` and `/etc/init.d/headscale sync_db` (with graceful fallback when paired with older daemon versions).
- **Automatic Hardware Media Awareness**: Displays detected underlying media in **Overview → Database Storage** and **Settings → Database & Storage**:
  - **Embedded Flash (`UBIFS` / `JFFS2` / `MTD`) & SD/TF Cards**: Automatically operated by `openwrt-headscale` in **Aggressive RAM Mode** (`/tmp/headscale/db.sqlite` in `tmpfs`), preventing heartbeat wear while keeping atomic `.tmp` + `.bak` snapshots.
  - **Built-in eMMC, USB Storage, & HDD / SSD / NVMe**: Automatically operated in **Direct Disk I/O Mode**.
- **One-Click & Auto Persistence**: Provides manual **Sync Database Now** controls in the UI, customizable `sqlite_path` (e.g., `/mnt/sda1/headscale/db.sqlite`), `storage_mode` override (`Auto Detect` / `Aggressive RAM Mode` / `Direct Disk I/O`), and automatic post-mutation persistence after creating/modifying users, keys, or nodes.

### 3. Unified Pearl-White Design System & Zero-FOUC Loading
- Static stylesheet [`headscale.css`](htdocs/luci-static/resources/headscale.css) injected directly in `<head>` via `menu.d` `"css"` entries with responsive breakpoints, light/dark CSS variables, inline semantic status banners, and full `zh_Hans` localization.

### 4. Full Headscale Control Plane Management
- **Overview**: Service controls (`Start` / `Stop` / `Restart`), cluster metrics, LAN/WAN URLs, live WAN firewall (`fw4` / `fw3`) rule probing & one-click toggle, and storage sync status.
- **Settings**: Tabbed UCI configuration for General, IP Allocation (`v4`/`v6`), MagicDNS, Embedded & Public DERP Relays, TLS Certificates (`uhttpd`/`nginx` auto-detection), and Database & Storage.
- **Nodes, Users & Pre-Auth Keys**: Live node telemetry, inline rename, subnet/exit-node route approval, expiry/deletion, user namespace CRUD, and an isolated `/etc/headscale/vault.db` (`0600`) retaining full plaintext pre-auth tokens and enrollment commands.
- **ACL Policy, Logs & Setup Guide**: HuJSON visual policy editor + raw syntax validation (`headscale policy check`), daemon log viewer (`/var/log/headscale/headscale.log` with `logread` fallback), and multi-platform client onboarding instructions.

---

## Directory Structure

```
luci-app-headscale/
├── Makefile                                       # OpenWrt LuCI package recipe
├── htdocs/luci-static/resources/
│   ├── headscale.css                              # Shared scoped stylesheet (preloaded in <head>)
│   ├── headscale_ui.js                            # Shared UI helpers, DOM formatters & CSS fallback
│   └── view/headscale/                            # LuCI JavaScript views
│       ├── overview.js                            # Telemetry, service control, firewall & storage status
│       ├── settings.js                            # UCI settings & Database/Storage tab
│       ├── nodes.js                               # Node management & route approval
│       ├── users.js                               # User namespace CRUD
│       ├── preauthkeys.js                         # Pre-auth key creation & plaintext vault
│       ├── acls.js                                # Visual & Raw HuJSON ACL editor
│       ├── log.js                                 # Real-time daemon log viewer
│       └── guide.js                               # Client onboarding guide
├── po/
│   ├── templates/headscale.pot                    # Translation template
│   └── zh_Hans/headscale.po                       # Simplified Chinese translations
└── root/
    ├── etc/uci-defaults/80_luci-app-headscale     # UCI option migration on upgrade/install
    └── usr/share/
        ├── luci/menu.d/luci-app-headscale.json    # LuCI routes & static CSS declarations
        └── rpcd/
            ├── acl.d/luci-app-headscale.json      # Split read/write ubus & file ACLs
            └── ucode/headscale.uc                 # ucode RPCD backend (`luci.headscale`)
```

---

## Dependencies & Requirements

- **Target System**: OpenWrt 24.10 / 25.x / SNAPSHOT (works with both `apk` and `opkg`).
- **Architecture Note**: Although `luci-app-headscale` itself is `all`-arch, its required `headscale` backend ([`openwrt-headscale`](https://github.com/permails/openwrt-headscale)) **does NOT support 32-bit `mips` / `mipsel` (`mipsel_24kc`, e.g., MT7621)** due to upstream `modernc.org/libc` SQLite constraints. Use `x86_64` or `aarch64` targets.
- **Package Dependencies (`LUCI_DEPENDS`)**:
  - `headscale` (from companion repo [`openwrt-headscale`](https://github.com/permails/openwrt-headscale))
  - `luci-base`
  - `rpcd-mod-ucode`

---

## Build & Installation

### Building from OpenWrt SDK / Buildroot

1. Clone both repositories into your OpenWrt source tree:
   ```bash
   cd /path/to/openwrt
   git clone https://github.com/permails/openwrt-headscale.git package/headscale
   git clone https://github.com/permails/luci-app-headscale.git package/luci-app-headscale
   ```

2. Update feeds and select both packages in `menuconfig`:
   ```bash
   ./scripts/feeds update -a
   ./scripts/feeds install -a
   make menuconfig
   ```
   Select:
   - `Network -> VPN -> headscale` (`<*>`)
   - `LuCI -> 3. Applications -> luci-app-headscale` (`<*>`)

3. Compile:
   ```bash
   make package/headscale/compile V=s
   make package/luci-app-headscale/compile V=s
   ```

### Manual Installation on Target Device

Install `headscale` first (or together) on OpenWrt via `apk` or `opkg`:

```bash
# OpenWrt 25.x+ (apk)
apk add --allow-untrusted headscale-*.apk luci-app-headscale-*.apk

# OpenWrt 24.10 and earlier (opkg)
opkg install headscale_*.ipk luci-app-headscale_*.ipk

/etc/init.d/rpcd restart
rm -rf /tmp/luci-indexcache.* /tmp/luci-modulecache/*
```

---

## Security & Persistence

- **Key Vault Isolation**: `/etc/headscale/vault.db` is created with `0600` permissions (readable only by `root`).
- **RPC Protection**: All `luci.headscale` methods are guarded by `/usr/share/rpcd/acl.d/luci-app-headscale.json`.
- **Flash Endurance**: When running with [`openwrt-headscale`](https://github.com/permails/openwrt-headscale), routers on embedded flash or SD/TF cards default to RAM execution (`/tmp/headscale/db.sqlite`) with atomic persistent snapshots, avoiding continuous flash wear.

---

## Author, Companion Repo & License

- **Author & Maintainer**: permails <logo@permails.com>
- **Companion Daemon Package**: [`openwrt-headscale`](https://github.com/permails/openwrt-headscale)
- **Repository**: [https://github.com/permails/luci-app-headscale](https://github.com/permails/luci-app-headscale)
- **License**: Apache License, Version 2.0 (`Apache-2.0`)
