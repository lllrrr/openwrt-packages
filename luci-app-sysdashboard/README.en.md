# System Dashboard (luci-app-sysdashboard)

[简体中文](README.md) | English

A lightweight system status dashboard for OpenWrt / LuCI: live system information, system resources (CPU / memory), disk information, temperatures, a network overview, network status, traffic graphs, Ethernet ports, wireless networks and Docker containers, plus control and maintenance actions (reboot, power off, check update, install update) and one-click shortcuts to installed LuCI pages. The frontend is written in LuCI JavaScript; the backend is a small ucode sampler that only reads data already exposed by the kernel through `/proc`, `/sys` and ubus. Regular monitoring installs no extra dependencies and makes no system configuration changes.

The page lives under **Status → System Dashboard** (`admin/sysdashboard`).

![System Dashboard screenshot](screenshot.png)

## Installation

### From Releases

1. Open the [Releases](https://github.com/Arthur97172/luci-app-sysdashboard/releases) page and download the package for your release.
2. Upload it to the router (for example to `/tmp`) and install:

   **OpenWrt 24.10 and earlier (opkg)**

   ```sh
   opkg install /tmp/luci-app-sysdashboard_*.ipk

   # Optional Simplified Chinese language pack:
   opkg install /tmp/luci-i18n-sysdashboard-zh-cn_*.ipk
   ```

   **OpenWrt 25.12+ (apk)**

   ```sh
   apk add --allow-untrusted /tmp/luci-app-sysdashboard-*.apk

   # Optional Simplified Chinese language pack:
   apk add --allow-untrusted /tmp/luci-i18n-sysdashboard-zh-cn-*.apk
   ```

3. Reload LuCI; the entry appears under **Status → System Dashboard**.

> Without the language pack the interface is in English. The language follows LuCI: English when LuCI is in English, Simplified Chinese when LuCI is in Simplified Chinese. The package is architecture `all`, so the same build works on ARM, x86 and MIPS.

> After installation you can also check for and install later updates from **Control** on the dashboard (the router needs access to GitHub Releases).

### From source

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-sysdashboard.git package/luci-app-sysdashboard
make menuconfig     # LuCI → Applications → luci-app-sysdashboard
make package/luci-app-sysdashboard/compile V=s
```

The package is written to `bin/packages/<arch>/base/`.

### Uninstall

```sh
opkg remove luci-app-sysdashboard    # OpenWrt 24.10 and earlier
apk del luci-app-sysdashboard        # OpenWrt 25.12+
```

Uninstalling stops and disables the sampler, deletes every configuration file and runtime cache the plugin may have created, then signs out all LuCI sessions (the browser returns to the login page). Upgrades and reinstalls keep the configuration and stay signed in.

> The shortcut list lives in `/etc/sysdashboard/sysdashboard-shortcuts.json` and is not removed on uninstall; delete that file manually if you want a clean slate.

> The selected device and the shortcut area's collapsed state live in the current browser's `localStorage`; the shortcut list is stored in `/etc/sysdashboard/sysdashboard-shortcuts.json` on the router. To clear the browser data after uninstalling, clear the site data before removing the package, or simply ignore it — it has no effect on the system.

## Features

### System information

- Shows hostname, device model, platform information (for example `qualcommbe/ipq95xx`), kernel version and system uptime.
- Device model and platform information come from `system.board`; hover over long values to see the full text.

### System resources

- CPU usage and memory usage each appear as a circular gauge with a percentage and a progress ring whose colour changes with utilisation.
- Hovering the CPU ring (or reading its accessible label) shows the user (including nice), system (including interrupts) and steal breakdown.
- The memory ring shows used / total capacity, and hovering shows the used, buffers, cache and free breakdown.

### Disk information

- The system disk and temporary space (`/tmp`) each show a capacity ring, percentage and used / total capacity; hover to see the free space.
- When an extra mounted disk is detected, click the **System disk** or **Mounted disk** title to switch between them. If several extra mounts are detected, the first recognised disk is shown.
- Without an extra mounted disk, only the system disk and temporary space are shown.

### Temperature

- Three rows for CPU, board and antenna (Wi-Fi chip) temperatures.
- Each row has a temperature reading and a 20-segment bar whose colour changes with the temperature range.
- The temperature card hides itself when no sensor can be read; a row without a matching sensor shows a placeholder instead of a made-up value.

### Network overview

- Connections: current conntrack connection count, plus the connection limit and its utilisation percentage.
- Online users: total online clients, split into Wi-Fi and wired counts.
- Today's traffic: the selected device's daily upload, download and total traffic (local time 00:00–23:59).

### Network status

- Device picker: picks the WAN automatically, or choose any network device. The choice is remembered in the browser. The selected device's link state and transferred upload / download totals are shown too.
- Displays IPv4, IPv6, gateway, DNS and public IPv4 in that order. Click a label or icon to hide / show its address (hidden addresses show `********`); click an address to copy it.
- On wide screens (≥1500px), when a protocol has several addresses, the first is shown directly and the rest fold into a **+N** button that opens a menu for copying; other widths list all addresses.
- The gateway comes from the default route next hop of the selected device's related interfaces. DNS prefers the DNS servers of those interfaces and falls back to the system resolver in `/etc/resolv.conf`.
- Public IPv4 shows the internet egress address: the browser queries `ipv4.icanhazip.com` (falling back to `api.ipify.org`), caches the result for 5 minutes, and shows **Unavailable** when it cannot be obtained.

### Network traffic

- Time range selector: 1 minute, 5 minutes, 10 minutes, 30 minutes or 1 hour; the choice is remembered in the browser.
- Live upload / download rate chart; hover for exact values and timestamps.
- Peaks are detected and labelled. When the upload and download peaks land at the same moment, the two labels stack above and below the point instead of overlapping. Long ranges are coalesced by the sampler into at most 600 points, keeping each bucket's peak.
- The vertical axis picks B/s, KB/s, MB/s, GB/s or TB/s automatically and rounds to readable ticks.

### Physical interfaces and wireless

- Physical interfaces: every Ethernet physical port with link state, speed and firewall zone. For an online port with a known speed, click the speed badge to see connected devices on that port (name, IP, MAC and connection time); use the back button to return to the port list.
- Wireless networks: each WiFi interface's SSID, mode, band, channel, protocol, encryption and connected client count; disabled radios are shown as disabled. Click the client count badge to see associated clients (name, IP, MAC and connection time) and go back; the card hides itself when there are no wireless interfaces.

### Docker containers

- When Docker is present, a Docker card lists container names and states (running, stopped, paused, restarting, unhealthy, and so on); the card hides itself when Docker is not installed.
- For a running container that publishes or exposes a common web port, the state badge is clickable and opens the container WebUI in a new tab.

### Control

- The control area offers four icon buttons: **Reboot router**, **Power off router**, **Check update** and **Install update**; hover or accessible labels explain each button.
- Reboot router and power off router each require confirmation; the action dialog auto-dismisses after 15 seconds if the page stays connected.
- Check update queries the latest GitHub Release and shows the result (up to date, update available or an error). After checking, **Install update** is enabled when the Release version is not older than the installed version; when the installed version is newer than the latest Release, a message is shown and install stays disabled.
- Install update downloads in the background the package matching the current package manager (`apk` / `opkg`), verifies the SHA-256 digest provided by the GitHub Release and installs it; an installed Simplified Chinese language pack is updated as well. The page reloads automatically after installation, and progress or errors are shown in the control area.
- On wide desktops (≥1280px), **Control** is a separate card at the far right of the top vitals row; on narrower desktops (1101–1279px) it sits in the status strip at the bottom of the panel; on tablets and phones it is at the top of the page, and on phones it folds into a **Control** dropdown that reveals the four icon buttons when expanded.

### Plugin shortcuts

- Keep up to 16 one-click shortcuts to installed LuCI pages on the dashboard.
- **Add shortcut** lists installed pages and supports search; existing shortcuts can be replaced or deleted.
- The shortcut area collapses, and left / right scroll buttons appear when the tiles overflow the available width.
- The lock button freezes the shortcuts so they cannot be added, replaced or deleted; the lock state is saved with them.
- Shortcuts and the lock state live in `/etc/sysdashboard/sysdashboard-shortcuts.json`, shared by every browser and LuCI session; the collapsed state is kept in the current browser.

### Refresh

- The page refreshes every 2 seconds while the sampler reads kernel counters once per second and produces a vitals sample every 2 seconds, so graphs keep their history even when the browser tab is in the background.
- The sampler keeps running after you leave the page, so history is available immediately when you return.

## Interface

- Follows the LuCI light / dark theme automatically; there is no manual switch.
- Supports `luci-theme-bootstrap` (the OpenWrt 24.10 / 25.12 default) and `luci-theme-argon` 3.x.
- Responsive layout: the top vitals row holds system information, system resources, disk information, temperature, network overview and Control (wide screens). System resources and disk information adapt to the available width, while temperature and network overview always keep the same width; narrower screens switch to two columns or a single column.
- Mobile-first layout: on narrow screens the control area folds into a **Control** dropdown, dialogs become bottom sheets, and buttons and form fields switch to a single column with safe-area insets respected.
- Language follows LuCI: English in an English environment, Simplified Chinese in a Simplified Chinese environment.

## Themes and compatibility

- Colours come from theme variables (Bootstrap's `--background-color-*`, `--text-color-*` and `--primary-color-*`, Argon's `--surface-*`, `--text-*` and `--primary`), with a built-in light and dark palette as fallback.
- Dark mode is detected from markers such as `data-darkmode` and `data-argon-mode`; when there is no marker, the plugin falls back to background luminance and `prefers-color-scheme`.
- Theme changes, including the system dark-mode preference, apply while the page is open without a reload.
- Icons are inline SVG, so they need no icon font or library and stay sharp in every theme.

## Security notes

- Regular monitoring is read-only: telemetry calls read `/proc`, `/sys`, `/etc/resolv.conf` and ubus data. The sampler also writes runtime caches for clients and daily traffic to `/tmp` (`/tmp/sysdashboard-traffic-*.json`); it does not write system configuration, load kernel modules or execute user-supplied commands.
- The only actions that change system state are rebooting the router (`system.reboot`), powering it off (`/sbin/poweroff`), editing shortcuts, and updating this plugin when the user explicitly clicks the update button. Reboot and power off both require confirmation.
- Adding, replacing, deleting and locking shortcuts writes `/etc/sysdashboard/sysdashboard-shortcuts.json` through rpcd, and the ACL grants only that file. Shortcut requests carry only page labels and URLs, never other device or user data.
- Self-update only talks to this repository's GitHub API and release assets: check update reads the latest release metadata, and install update downloads the package matching the current package manager (`apk` / `opkg`) plus an installed Simplified Chinese language pack, verifies the downloaded files against the SHA-256 digest in the release metadata, and only then hands them to the package manager. Installation runs in the background and coordinates through `/tmp/sysdashboard-luci-update.lock` and `/tmp/sysdashboard-luci-update.result`; it never accepts arbitrary URLs, file paths or commands from the client.
- The Docker helper accepts no arguments and only lists containers through the local socket.
- All page output is built with LuCI DOM helpers or text nodes, so device and container names are never executed as HTML.
- The browser only queries `ipv4.icanhazip.com` (falling back to `api.ipify.org`) for the public IPv4 address shown in the network card and sends no device or user data; it makes no other outbound requests. Self-update requests are made by the router backend and only target the GitHub API and release asset URLs.
- The sampler runs as an unprivileged user and publishes an ubus object exposing only `history` and `clients`.

## How it works

- The frontend is the LuCI JavaScript view at `htdocs/luci-static/resources/view/sysdashboard/index.js`. `sysdashboard/theme.js` normalises theme detection, `sysdashboard/storage.js` discovers disks and `sysdashboard/sysdashboard.css` provides theme-variable driven styles.
- The backend is `root/usr/libexec/sysdashboard-traffic` (ucode), started by `root/etc/init.d/sysdashboard-traffic` through procd. It publishes the `sysdashboard` ubus object with `history` and `clients` methods.
- The sampler reads `/proc/net/dev`, `/proc/stat`, `/proc/meminfo`, conntrack counters and thermal / hwmon temperatures every second, produces vitals every 2 seconds, keeps 5 minutes of vitals history and 2 hours of traffic history, and coalesces long ranges into at most 600 points while keeping each bucket's peak. It also tracks per-device daily traffic and counts online clients from the bridge forwarding table, ARP table and wireless association lists, caching both states in `/tmp`.
- Ports, addresses, gateways and firewall zones come from LuCI's `luci-rpc`, `network.interface` and `firewall` APIs; system information comes from `system.info` and `system.board`; disks come from `/proc/self/mountinfo` and `luci.getMountPoints`.
- Docker containers are listed read-only by `root/usr/libexec/sysdashboard-docker`; temperatures can also be read by `root/usr/libexec/sysdashboard-temperature`.
- Self-update is handled by `root/usr/libexec/sysdashboard-luci-update` (version lookup, GitHub release check, download verification and background installation) and `root/usr/libexec/sysdashboard-luci-update-status` (status polling). `root/usr/share/rpcd/ucode/luci.sysdashboard_tools` exposes `getLuciVersion`, `checkLuciUpdate`, `startLuciUpdate` and `getLuciUpdateStatus` through rpcd.
- Shortcuts and the lock state live in `/etc/sysdashboard/sysdashboard-shortcuts.json`, read and written through rpcd's `file` interface; the available pages come from the links LuCI has registered in its menu.

## Files

```
luci-app-sysdashboard/
├── Makefile
├── generate-version.sh                 # stamps the version shown in the UI
├── htdocs/luci-static/resources/
│   ├── sysdashboard/
│   │   ├── sysdashboard.css                   # theme-variable driven styles
│   │   ├── storage.js                    # disk discovery
│   │   ├── temperature.js                # optional temperature reader
│   │   └── theme.js                      # light / dark theme detection
│   └── view/sysdashboard/index.js           # System Dashboard view
├── root/
│   ├── etc/init.d/sysdashboard-traffic    # procd sampler service
│   ├── etc/uci-defaults/90-sysdashboard-setup  # create the shortcut directory
│   ├── usr/libexec/sysdashboard-docker    # read-only Docker query
│   ├── usr/libexec/sysdashboard-luci-update        # self-update check and install
│   ├── usr/libexec/sysdashboard-luci-update-status # self-update background status
│   ├── usr/libexec/sysdashboard-temperature       # read-only temperature query
│   ├── usr/libexec/sysdashboard-traffic   # ucode sampler and ubus publisher
│   ├── usr/share/luci/menu.d/luci-app-sysdashboard.json
│   ├── usr/share/rpcd/acl.d/luci-app-sysdashboard.json  # sampler, control, self-update and shortcut access
│   ├── usr/share/rpcd/ucode/luci.sysdashboard_tools     # self-update rpcd RPC
│   └── www/luci-static/argon/icon/sysdashboard.svg      # Argon menu icon
├── po/
│   ├── templates/sysdashboard.pot         # translation template
│   └── zh_Hans/sysdashboard.po            # Simplified Chinese translation
├── .github/workflows/build.yml
├── README.md / README.en.md
└── LICENSE
```

## Requirements

- Runtime: `luci-base`, `rpcd-mod-luci`, `rpcd-mod-file`, `ucode`, `ucode-mod-fs`, `ucode-mod-ubus`, `ucode-mod-uloop`.
- Provided by OpenWrt: BusyBox and the `/proc` / `/sys` filesystems.
- Optional: Docker (the container card hides itself when it is absent).
- Self-update (optional): the system package manager (`apk` or `opkg`), `curl`, `jsonfilter`, `sha256sum`, and network access to GitHub Releases.

## Building

GitHub Actions builds the plugin on every push to `main` with the OpenWrt 24.10.8 SDK (`.ipk`) and the 25.12.6 SDK (`.apk`), also produces `luci-i18n-sysdashboard-zh-cn`, and creates a release tagged with the package version. See `.github/workflows/build.yml`.

## License

[GPL-3.0-only](LICENSE)
