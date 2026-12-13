# System Dashboard (luci-app-sysdashboard)

[简体中文](README.md) | English

A lightweight system status dashboard for OpenWrt / LuCI: live uptime, link state, IPv4 / IPv6 / DNS, CPU, memory, temperature, connection count, disk usage, Ethernet ports, Docker containers, upload / download traffic graphs and one-click shortcuts to installed LuCI pages. The frontend is written in LuCI JavaScript; the backend is a small ucode sampler that only reads data already exposed by the kernel through `/proc`, `/sys` and ubus. It installs no extra dependencies and makes no system configuration changes, apart from the shortcut list it stores in `/etc/sysdashboard/sysdashboard-shortcuts.json`.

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

### Status overview

- Uptime, plus the selected device's link state and transferred totals.
- The control area at the bottom offers **Reboot router** and **Power off router** buttons, each behind a confirmation dialog; the System Dashboard version is shown below the dashboard panel and right-aligned on desktop.
- Device picker: picks the WAN automatically, or choose any network device. The choice is remembered in the browser.
- IPv4 and IPv6 addresses and DNS servers; click an address to copy it. On wide screens, when a protocol has several addresses, the first is shown directly and the rest fold into a **+N** chip that opens a menu for copying.
- Public IPv4: the public IPv4 address seen on the internet; shows N/A when it cannot be obtained. Click the address to copy it.
- CPU usage (with user / system / steal breakdown), memory usage (used / buffers / cache), temperature and connection count.
- Disk usage: the root filesystem and extra mounts each get their own capacity ring.
- Every metric shows average, peak and a 5-minute trend chart.

### Network traffic

- Time range selector: 1 minute, 5 minutes, 10 minutes, 30 minutes or 1 hour; the choice is remembered in the browser.
- Live upload / download rate chart; hover for exact values and timestamps.
- Peaks are detected and labelled. When the upload and download peaks land at the same moment, the two labels stack above and below the point instead of overlapping.
- The vertical axis picks B/s, KB/s, MB/s, GB/s or TB/s automatically and rounds to readable ticks.

### Physical interfaces and wireless

- Every Ethernet physical port with link state, speed and firewall zone.
- Wireless status: each WiFi interface's SSID, band, channel, protocol, encryption and connected client count; disabled radios are shown as disabled.
- Docker containers with name and state when Docker is present; the card hides itself when it is not.

### Plugin shortcuts

- Keep up to 16 one-click shortcuts to installed LuCI pages on the dashboard.
- **Add shortcut** lists installed pages and supports search; existing shortcuts can be replaced or deleted.
- The shortcut area collapses, and left / right scroll buttons appear when the tiles overflow the available width.
- The lock button freezes the shortcuts so they cannot be added, replaced or deleted; the lock state is saved with them.
- Shortcuts and the lock state live in `/etc/sysdashboard/sysdashboard-shortcuts.json`, shared by every browser and LuCI session; the collapsed state is kept in the current browser.

### Refresh

- The page refreshes every 2 seconds while the sampler reads kernel counters once per second, so graphs keep their history even when the browser tab is in the background.
- The sampler keeps running after you leave the page, so history is available immediately when you return.

## Interface

- Follows the LuCI light / dark theme automatically; there is no manual switch.
- Supports `luci-theme-bootstrap` (the OpenWrt 24.10 / 25.12 default) and `luci-theme-argon` 3.x.
- Mobile-first layout: the status header folds on narrow screens, dialogs become bottom sheets, and buttons and form fields switch to a single column with safe-area insets respected.
- Language follows LuCI: English in an English environment, Simplified Chinese in a Simplified Chinese environment.

## Themes and compatibility

- Colours come from theme variables (Bootstrap's `--background-color-*`, `--text-color-*` and `--primary-color-*`, Argon's `--surface-*`, `--text-*` and `--primary`), with a built-in light and dark palette as fallback.
- Dark mode is detected from markers such as `data-darkmode` and `data-argon-mode`; when there is no marker, the plugin falls back to background luminance and `prefers-color-scheme`.
- Theme changes, including the system dark-mode preference, apply while the page is open without a reload.
- Icons are inline SVG, so they need no icon font or library and stay sharp in every theme.

## Security notes

- The plugin is otherwise read-only: apart from the two user-confirmed **Reboot router** and **Power off router** actions and shortcut editing, every backend call reads `/proc`, `/sys`, `/etc/resolv.conf` and ubus data. Adding, replacing, deleting and locking shortcuts writes `/etc/sysdashboard/sysdashboard-shortcuts.json` through rpcd, and the ACL grants only that file. Nothing else is written, no kernel module is loaded and no user-supplied command is executed.
- Shortcut requests carry only the page label and URL, never other device or user data.
- The Docker helper accepts no arguments and only lists containers through the local socket.
- All page output is built with LuCI DOM helpers or text nodes, so device and container names are never executed as HTML.
- The browser queries `ipv4.icanhazip.com` (falling back to `api.ipify.org`) for the public IPv4 address shown in the status strip. This is the only outbound request the plugin makes; it sends no device or user data.
- The sampler runs as an unprivileged user and publishes an ubus object with a single `history` method.

## How it works

- The frontend is the LuCI JavaScript view at `htdocs/luci-static/resources/view/sysdashboard/index.js`. `sysdashboard/theme.js` normalises theme detection, `sysdashboard/storage.js` discovers disks and `sysdashboard/sysdashboard.css` provides theme-variable driven styles.
- The backend is `root/usr/libexec/sysdashboard-traffic` (ucode), started by `root/etc/init.d/sysdashboard-traffic` through procd. It publishes the `sysdashboard` ubus object with a `history` method.
- The sampler reads `/proc/net/dev`, `/proc/stat`, `/proc/meminfo`, conntrack counters and thermal / hwmon temperatures every second, produces vitals every 2 seconds, keeps 5 minutes of metric history and 2 hours of traffic history. Long ranges are coalesced on the router into at most 600 points, keeping each bucket's peak.
- Ports, addresses and firewall zones come from LuCI's `luci-rpc`, `network.interface` and `firewall` APIs; disks come from `/proc/self/mountinfo` and `luci.getMountPoints`.
- Docker containers are listed read-only by `root/usr/libexec/sysdashboard-docker`; temperatures can also be read by `root/usr/libexec/sysdashboard-temperature`.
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
│   ├── usr/libexec/sysdashboard-temperature       # read-only temperature query
│   ├── usr/libexec/sysdashboard-traffic   # ucode sampler and ubus publisher
│   ├── usr/share/luci/menu.d/luci-app-sysdashboard.json
│   └── usr/share/rpcd/acl.d/luci-app-sysdashboard.json  # read-only sampler plus shortcut file access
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

## Building

GitHub Actions builds the plugin on every push to `main` with the OpenWrt 24.10.8 SDK (`.ipk`) and the 25.12.6 SDK (`.apk`), also produces `luci-i18n-sysdashboard-zh-cn`, and creates a release tagged with the package version. See `.github/workflows/build.yml`.

## License

[GPL-3.0-only](LICENSE)
