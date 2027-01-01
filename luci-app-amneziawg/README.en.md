# AmneziaWG Manager (luci-app-amneziawg)

[简体中文](README.md) | English

A LuCI plugin for OpenWrt that merges AmneziaWG server device management with client config and tunnel management in one interface. Run an AmneziaWG server on the router and generate configs / QR codes for phones and laptops, or store plain AmneziaWG config files, apply them to network interfaces and watch handshakes and traffic. The frontend is written in LuCI JavaScript; the backend is a Shell script (`awg-manage`) plus LuCI's UCI / network interfaces. No Python and no external services are required.

The entry lives under **Services → AmneziaWG** (`admin/services/amneziawg`) with five pages: **Basic info**, **Server management**, **Client management**, **Install & Deploy** and **Runtime log**.

> The plugin package only depends on standard OpenWrt LuCI components (`luci-base` and `luci-lib-uqr`). It no longer requires `amneziawg-tools`, `luci-proto-amneziawg` or `kmod-amneziawg`, so it can be installed directly with opkg / apk.
>
> The runtime components — `awg`, `amneziawg_watchdog`, the netifd protocol helper `amneziawg.sh` and the userspace core `amneziawg-go` — are installed and updated by the plugin from the releases of [Arthur97172/amneziawg-tools-build](https://github.com/Arthur97172/amneziawg-tools-build) and [Arthur97172/amneziawg-go-build](https://github.com/Arthur97172/amneziawg-go-build), using the build matching the device architecture. After installing the plugin, open **Install & Deploy** and click **Update tools** and **Update core**; no kernel module is needed.

![AmneziaWG Manager interface screenshot](screenshot.png)

## Installation

### From Releases

1. Open the [Releases](https://github.com/Arthur97172/luci-app-amneziawg/releases) page and download the package for your release.
2. Upload it to the router (for example to `/tmp`) and install:

   **OpenWrt 24.10 and earlier (opkg)**

   ```sh
   opkg install /tmp/luci-app-amneziawg_*.ipk

   # Optional Simplified Chinese language pack:
   opkg install /tmp/luci-i18n-amneziawg-zh-cn_*.ipk
   ```

   **OpenWrt 25.12+ (apk)**

   ```sh
   apk add --allow-untrusted /tmp/luci-app-amneziawg-*.apk

   # Optional Simplified Chinese language pack:
   apk add --allow-untrusted /tmp/luci-i18n-amneziawg-zh-cn-*.apk
   ```

3. Reload LuCI; the entry appears under **Services → AmneziaWG**.
4. On first use, open **Install & Deploy** and click **Update tools** and **Update core** to install the architecture-matched `awg`, `amneziawg_watchdog`, `amneziawg.sh` and `amneziawg-go` from this project's GitHub releases. Local core files can also be uploaded on the same page.

> Without the language pack the interface is in English. The language follows LuCI: English when LuCI is in English, Simplified Chinese when LuCI is in Simplified Chinese. The package is architecture `all`, so the same build works on ARM, x86 and MIPS.

### From source

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-amneziawg.git package/luci-app-amneziawg
make menuconfig     # LuCI → Applications → luci-app-amneziawg
make package/luci-app-amneziawg/compile V=s
```

The package is written to `bin/packages/<arch>/base/`.

### Uninstall

```sh
opkg remove luci-app-amneziawg    # OpenWrt 24.10 and earlier
apk del luci-app-amneziawg        # OpenWrt 25.12+
```

Uninstalling stops the service and deletes `/etc/config/amneziawg`, then signs out every LuCI session (the browser returns to the login page). Upgrades and reinstalls keep the configuration. Stored plain configs and server keys under `/etc/amneziawg/` are not removed; delete them manually if needed.

## Features

### Basic info

- Top bar: AmneziaWG running state and uptime, with an installation hint and jump button when core components are missing.
- Service control: Tailscale-style power and restart buttons; after starting / stopping / restarting the real service state is verified again and failures are reported. The running / not running indicator sits below the buttons.
- Four cards in one row: service control, AmneziaWG version (Tools version, Core version amneziawg-go, LuCI plugin; click to open Install & Deploy), AmneziaWG CPU and AmneziaWG memory (ring charts; CPU is live usage of the amneziawg-go process, memory is its resident set size).
- AmneziaWG traffic: current download / upload rates and totals since this run are shown directly after the **Download** / **Upload** labels, with a 90-second dual line chart supporting mouse or touch hover for any point.
- Server details: interface address, DNS, LAN subnet, server devices (devices with a handshake in the last 3 minutes / total devices), endpoint, MTU, client configs and client tunnels (tunnels with a handshake in the last 3 minutes / total tunnels); click a label to hide or show its value (shown as `********`), and it folds automatically on narrow phone screens.
- Status refreshes every 3 seconds; tunnel and config counts refresh every 10 seconds.

### Install & Deploy

- Tools version: install or update `amneziawg-tools` (the `awg` command). **Update tools** / **Force update** download the static binary for the device architecture from [amneziawg-tools-build](https://github.com/Arthur97172/amneziawg-tools-build) releases, verify `SHA256SUMS`, architecture and version, then atomically replace `/usr/bin/awg`, `/usr/bin/amneziawg_watchdog` and `/lib/netifd/proto/amneziawg.sh` while keeping a backup of the previous version. **Upload tools** installs a local `awg` ELF binary or `.tar.gz` archive with an optional SHA-256 check.
- Core version: install or update `amneziawg-go`. Downloads the archive for the device architecture from [Arthur97172/amneziawg-go-build](https://github.com/Arthur97172/amneziawg-go-build) releases, verifies `SHA256SUMS`, replaces `/usr/bin/amneziawg-go` and keeps a backup of the previous version; if the service was running it restarts the service and waits for the interface to recover. Local `amneziawg-go` binaries or `.tar.gz` archives can also be uploaded.
- LuCI update: shows installed version, latest version and project URL, and provides **Check update** / **Install update** to download and install the plugin and Chinese language pack for the current package manager from GitHub releases. It will not downgrade automatically when the installed version is newer than the latest release.
- Update tasks run in the background with one task at a time; the log can be reversed.

### Server management

- Basic settings: configure the server tunnel address, listen port, MTU, endpoint (supports public domain, IPv4 or IPv6 address; IPv6 is automatically bracketed in client configs), DNS, LAN subnet and obfuscation parameters (Jc, Jmin, Jmax, S1, S2, H1–H4, each with a description), view the read-only server public key and generate a new random key with one click; key regeneration asks for confirmation and all clients must re-import a new config afterwards.
- Server device list: name, automatically assigned IP address, routing mode (Full / Split), last handshake, RX and TX traffic.
- Add device: enter a name and purpose; the next free IP, keys and preshared key are generated automatically.
- Default sample device: on a fresh installation, the first visit to the page with tools installed automatically creates `sample` (Full routing, unique random keys) and adapts the LAN DNS / subnet, a detectable public IPv4 / IPv6 endpoint, and the WAN UDP firewall rule; scan its QR code directly to connect (if WAN is private or behind CGNAT, enter a public domain / IPv4 / IPv6 address and forward the port on the upstream router first).
- **Config / QR** dialog: view and copy the complete client config, show a QR code that AmneziaVPN imports with "Import from QR code", and switch between Full and Split mode.
- Enable / disable and delete devices (with confirmation), plus manual refresh.

### Client management

- The page shows the config list first and the tunnel list second; the config list shows endpoint, address and which tunnels currently use each config, and any config can be applied to an existing tunnel with one click, optionally routing Allowed IPs.
- Manage network interfaces with proto `amneziawg`: state, current config, endpoint, last handshake, RX / TX traffic.
- Add tunnel: interface name, config, firewall zone and whether to route Allowed IPs.
- Start / stop and delete tunnels (removing peers and firewall zone membership) and refresh status.
- Applying a config writes the plain config into the UCI `network` interface and `amneziawg_<iface>` peers, then reloads the network.
- Plain AmneziaWG `.conf` files are stored in `/etc/amneziawg/configs` with mode `600`.
- Paste text or load a local `.conf` / `.txt` file; before saving the `[Interface] PrivateKey`, `[Peer]` section and `PublicKey` are validated.
- Editing a config in use can re-apply it to its tunnels; deleting a config leaves running tunnels untouched.

### Runtime log

- Tailscale-style log center layout with three segmented views: **Runtime log**, **Update logs** and **Service status**.
- Runtime log shows AmneziaWG-related entries from the system log; update logs collect the output of `amneziawg-tools`, `amneziawg-go` and LuCI plugin updates; service status shows `awg-manage status`, `awg show` and interface addresses.
- Supports manual refresh, clearing plugin update logs and exporting a diagnostic file.

## Usage

### Server side (Server management)

1. On first use, open **Install & Deploy** and click **Update tools** and **Update core** to install `amneziawg-tools` and `amneziawg-go`, then start the service from **Basic info**.
2. Open **Server management** → **Basic settings** and fill in the tunnel address, listen port, MTU, endpoint (public domain, IPv4 or IPv6 address), DNS, LAN subnet and obfuscation parameters as needed, then save; if you regenerate the server key, all clients must re-import a new config.
3. A fresh installation creates a `sample` device automatically, so you can skip to the next step; to add more devices, enter a device name in the device list, pick **Full** or **Split** and click **Add and generate config**.
4. Click **Config / QR** on the device row (for example `sample`) and scan the QR code with AmneziaVPN on the phone, or copy the config text manually.
5. Use **Disable** to pause a device and **Delete** when it is no longer needed.

### Client side (Client management)

1. Open **Client management**, click **Add config** in the **Config list** section, paste a plain AmneziaWG config or load it from a file, then save.
2. In the tunnels section on the same page, click **Add tunnel**, enter an interface name (for example `awg2`), choose a config and firewall zone, and tick **Route Allowed IPs** if needed.
3. Use **Apply** on a tunnel row to switch configs, and **Start / Stop** to control the interface.
4. You can also apply a config directly from the **Apply to tunnel** column in the configs list.

## Interface

- Automatically follows the LuCI light / dark theme; no manual switch.
- Supports `luci-theme-bootstrap` (OpenWrt 24.10 / 25.12 default), `luci-theme-material` and `luci-theme-argon` 3.x.
- Mobile-first layout: the status header collapses on narrow screens, tables turn into cards, dialogs become bottom sheets, and buttons and forms stack in one column with safe-area (notch) support; desktop dialogs use compact widths and scroll internally when content exceeds the viewport.
- Language follows LuCI: English in an English environment, Simplified Chinese in a Simplified Chinese environment.

## Theme & compatibility

- Colours come from theme CSS variables (Bootstrap `--background-color-*`, `--text-color-*`; Argon `--surface-*`, `--text-*`), with a built-in light / dark palette when those variables are missing.
- Dark mode is detected from theme markers such as `data-darkmode` and `data-argon-mode`; themes without a marker fall back to the page background luminance.
- Theme switches (including following the system dark mode) take effect while the page is open without a reload.
- All pages share `compact.css`, keeping a consistent layout on Bootstrap, Material and Argon 3.x in light and dark modes; other themes inheriting these variables work as well.

## Security

- Administrators granted this plugin can change server settings, generate device keys and rewrite network interfaces, which is equivalent to root. Use LuCI only on a trusted LAN and never expose it to the public Internet.
- Every operation requires a LuCI session and CSRF token; the ACL only opens the command paths, `/etc/amneziawg/configs/` file access and the temporary upload directory this plugin needs.
- Core updates only accept release assets from the amneziawg-tools-build repository and verify `SHA256SUMS`; uploaded cores are checked for ELF architecture, version and executability, and the previous `awg` is restored if installation fails.
- Config files are written with mode `600` and the directory with mode `700`; all page output is escaped.
- The server private key is stored in `/etc/amneziawg/srv.key` (mode `600`) and is never shown on the page directly.

## How it works

- The frontend consists of LuCI JavaScript views under `root/www/luci-static/resources/view/amneziawg/`: `theme.js` normalises theme detection, `compact.css` holds the theme-variable-driven responsive styles, and `base.js` provides shared process calls, formatting, dialogs, translated result codes and config parsing.
- The server backend is `root/usr/sbin/awg-manage` (Shell), which reads and writes `/etc/config/amneziawg`, generates `awg0.setconf`, manages devices and produces configs and QR codes; `awg-run` and `/etc/init.d/amneziawg` supervise the userspace daemon.
- Core updates are implemented by `root/usr/share/amneziawg/tools-update.sh` (Shell, `flock` locking with state and log files) and `root/usr/share/rpcd/ucode/luci.amneziawg_tools` (rpcd/ucode RPC for upload sessions and status queries); the frontend uploads local core files through `cgi-upload`.
- Client tunnels use LuCI's `uci`, `network.interface` and `/usr/bin/awg show all` to read status and write interface settings.
- Server firewall rules are provided as `awg.nft` snippets under `root/usr/share/nftables.d/`; plain configs live in `/etc/amneziawg/configs/`.
- Only BusyBox tools (`awk`, `sed`, `base64`, etc.), the frontend QR library `luci-lib-uqr` and the plugin-installed `awg` are required; no Python. The legacy `awg-manage qr` CLI subcommand can optionally use `qrencode`.

## File structure

```
luci-app-amneziawg/
├── Makefile
├── root/
│   ├── etc/config/amneziawg                      # default server UCI config
│   ├── etc/init.d/amneziawg                      # server start/stop script
│   ├── etc/uci-defaults/90-amneziawg             # create directories, register ucitrack
│   ├── lib/upgrade/keep.d/luci-app-amneziawg     # keep config across upgrades
│   ├── usr/sbin/awg-manage                       # server management backend
│   ├── usr/sbin/awg-run                          # userspace daemon wrapper
│   ├── usr/share/amneziawg/tools-update.sh       # amneziawg-tools update/upload installer
│   ├── usr/share/amneziawg/go-update.sh          # amneziawg-go update/upload installer
│   ├── usr/libexec/amneziawg-luci-update         # LuCI plugin self-update script
│   ├── usr/libexec/amneziawg-luci-update-status  # LuCI plugin self-update status
│   ├── usr/share/luci/menu.d/luci-app-amneziawg.json
│   ├── usr/share/rpcd/acl.d/luci-app-amneziawg.json
│   ├── usr/share/rpcd/ucode/luci.amneziawg_tools # tools/core/LuCI update rpcd/ucode backend
│   ├── usr/share/nftables.d/chain-*/.../awg.nft  # server firewall rule snippets
│   └── www/luci-static/resources/view/amneziawg/
│       ├── overview.js                           # overview: top bar, service control, versions, CPU/memory, traffic, details
│       ├── install.js                            # install & deploy: tools, core, LuCI update
│       ├── devices.js                            # server management: basic settings, device add/toggle/delete, config + QR
│       ├── tunnel-config.js                      # client management: tunnel management and plain config editor/apply
│       ├── logs.js                               # runtime log: runtime log, update logs, service status
│       ├── base.js                               # shared helpers and config parsing
│       ├── theme.js                              # theme detection
│       └── compact.css                           # responsive theme-variable styles
├── po/
│   ├── templates/amneziawg.pot                   # translation template
│   └── zh_Hans/amneziawg.po                      # Simplified Chinese translation
├── scripts/stamp-release.sh
├── .github/workflows/build.yml
├── README.md / README.en.md
├── screenshot.png                                # interface screenshot
└── LICENSE
```

## Dependencies

- Runtime: `luci-base`, `luci-lib-uqr`.
- Core components are installed by the plugin from GitHub releases: `amneziawg-tools-build` provides `/usr/bin/awg`, `/usr/bin/amneziawg_watchdog` and `/lib/netifd/proto/amneziawg.sh`; `amneziawg-go-build` provides the userspace core `/usr/bin/amneziawg-go`. System packages `kmod-amneziawg`, `amneziawg-tools` and `luci-proto-amneziawg` are not required.
- Online updates (tools, core, LuCI plugin) need `flock`, `tar`, `sha256sum`, `jsonfilter` and either `uclient-fetch` or `curl`.
- System tools: BusyBox `awk`, `sed`, `ip`, `base64`, etc.
- Optional: `qrencode` is only needed when calling the legacy `awg-manage qr` command directly; LuCI QR codes are rendered by `luci-lib-uqr`.
- Optional: themes such as `luci-theme-bootstrap`, `luci-theme-material`, `luci-theme-argon`.

## Build

On every push to `main`, GitHub Actions builds with the OpenWrt 24.10.8 SDK (`.ipk`) and the 25.12.6 SDK (`.apk`), also builds `luci-i18n-amneziawg-zh-cn`, and creates a release with the same version tag. See `.github/workflows/build.yml`.

## Version history

- **v1.6.6**: Renamed Device count in Server details to Server devices and Saved configs to Client configs; both Server devices and Client tunnels now display `running / total running`, counting entries with a handshake in the last 3 minutes as running; in Client management, the Config list now appears before the Tunnel list; in AmneziaWG traffic, upload / download rates and totals are now shown directly after the Upload / Download labels.
- **v1.6.5**: Renamed the **Node settings** tab to **Server management** and the **Tunnel config** tab to **Client management**.
- **v1.6.4**: In Basic info → Server details, clicking a label now hides or shows its value (shown as `********`).
- **v1.6.3**: Added IPv6 support for the server endpoint (raw or bracketed IPv6 input, normalized on save); client configs use `[IPv6]:port`, server details brackets IPv6 addresses, and public IPv6 auto-detection is supported.
- **v1.6.2**: Added device count, DNS, MTU and saved config count to Basic info → Server details, placed before client tunnels.
- **v1.6.1**: Restore defaults now asks for confirmation and automatically saves and applies the default server and obfuscation settings; fixed the save error when the default endpoint is empty.
- **v1.6.0**: Fresh installations automatically create a default `sample` device with unique random keys, adapt the LAN DNS / subnet and a detectable public endpoint, and allow the WAN UDP port so users can connect by scanning its QR code; existing setups with devices are not modified.
- **v1.5.5**: Added a Restore defaults button under Server management → Basic settings that resets the server and obfuscation parameters to their defaults.
- **v1.5.4**: Fixed squeezed columns and hidden headers in Client management → Tunnel list on narrower screens, moved the Apply button into the Actions column, and removed the duplicate config name in the Config column.
- **v1.5.3**: Enlarged the device config QR code, added a 4-module quiet zone and crisp edges, fixing recognition by AmneziaWG / AmneziaVPN scanners on phones.
- **v1.5.2**: Narrowed the upload tool and manual core upload dialogs under Install & Deploy.
- **v1.5.1**: Refined dialog widths for device config, add tunnel, and add / edit config; added mobile bottom-sheet support; added descriptions for all 9 obfuscation parameters; added an interface screenshot to the README.
- **v1.5.0**: Added the server settings form under Server management → Basic settings, random server public key generation, and a more compact service details view.
- **v1.4.2**: Removed system package dependencies on `amneziawg-tools`, `luci-proto-amneziawg` and `kmod-amneziawg`; runtime components are now installed and updated by the plugin itself.
- **v1.4.1**: Left-aligned the tab bar and refined service control interactions.
- **v1.4.0**: Added AmneziaWG CPU / memory ring charts and service details.
- **v1.3.4**: Aligned page width with the Tailscale-style layout.
- **v1.3.3**: Preserved configuration and sessions during self-update.
- **v1.3.2**: Fixed QR code, dialog alignment and tab switching flicker issues.
- **v1.3.1**: Renamed section labels.
- **v1.3.0**: Added domestic DNS options and key generation.
- **v1.2.2**: Added a structured config editor.
- **v1.2.1**: Unified page layout and fixed tab bar rendering.
- **v1.2.0**: Merged Client management and added a Tailscale-style Runtime log page.
- **v1.1.0**: Added a Tailscale-style overview page and the Install & Deploy page.

## License

[GPL-3.0-only](LICENSE)
