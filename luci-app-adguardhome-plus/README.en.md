# AdGuard Home Controller (luci-app-adguardhome-plus)

[简体中文](README.md) | English

A LuCI plugin for OpenWrt that manages AdGuard Home: basic settings, core updates, YAML configuration editing, runtime logs, and backup / restore of the core and configuration, plus LuCI package updates for the plugin itself. The frontend is written in LuCI JavaScript; the backend is an rpcd module running on LuCI's ucode runtime, with BusyBox tools for downloads, verification and rollback. No Python and no external services are required.

The page lives under **Services → AdGuard Home** (`admin/services/AdGuardHome`) and has five pages: **Overview**, **Basic Settings**, **Manual Config**, **Backup & Upgrade** and **Runtime Log**.

> The plugin does not bundle the AdGuard Home core binary. Download the official core from **Overview → Core Operations**, or place / upload a core file manually. Official core project: <https://github.com/AdguardTeam/AdGuardHome>.

![Overview page](screenshot.png)

## Installation

### From Releases

1. Open the [Releases](https://github.com/Arthur97172/luci-app-adguardhome-plus/releases) page and download the package for your release.
2. Upload it to the router (for example to `/tmp`) and install:

   **OpenWrt 24.10 and earlier (opkg)**

   ```sh
   opkg install /tmp/luci-app-adguardhome-plus_*.ipk

   # Optional Simplified Chinese language pack:
   opkg install /tmp/luci-i18n-adguardhome-plus-zh-cn_*.ipk
   ```

   **OpenWrt 25.12+ (apk)**

   ```sh
   apk add --allow-untrusted /tmp/luci-app-adguardhome-plus-*.apk

   # Optional Simplified Chinese language pack:
   apk add --allow-untrusted /tmp/luci-i18n-adguardhome-plus-zh-cn-*.apk
   ```

> **Upgrading from the old package**: both this plugin's previous package and the official OpenWrt plugin are named `luci-app-adguardhome`, which conflicts with this one. Removing the old package deletes `/etc/config/AdGuardHome`, so back it up first and restore it after installing this package:
>
> ```sh
> cp /etc/config/AdGuardHome /tmp/AdGuardHome.backup
> opkg remove luci-app-adguardhome luci-i18n-adguardhome-zh-cn   # or apk del ...
> # after installing luci-app-adguardhome-plus:
> cp /tmp/AdGuardHome.backup /etc/config/AdGuardHome
> /etc/init.d/AdGuardHome enable
> ```
>
> The AdGuard Home core, YAML configuration and backups are unaffected.

3. Reload LuCI; the entry appears under **Services → AdGuard Home**.

> Without the language pack the interface is in English. The language follows LuCI: English when LuCI is in English, Simplified Chinese when LuCI is in Simplified Chinese. The package is architecture `all`, so the same build works on ARM, x86 and MIPS.

### From source

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-adguardhome-plus.git package/luci-app-adguardhome-plus
make menuconfig     # LuCI → Applications → luci-app-adguardhome-plus
make package/luci-app-adguardhome-plus/compile V=s
```

The package is written to `bin/packages/<arch>/base/`.

### Uninstall

```sh
opkg remove luci-app-adguardhome-plus    # OpenWrt 24.10 and earlier
apk del luci-app-adguardhome-plus        # OpenWrt 25.12+
```

Uninstalling stops the service and deletes `/etc/config/AdGuardHome`, then signs out every LuCI session (the browser returns to the login page). Upgrades and reinstalls keep the configuration. The installed AdGuard Home core, YAML configuration and backups are not removed; delete them manually if needed.

## Features

### Overview

- Runtime status: core version, service state, DNS handling state and the control-panel button, each on its own titled line and refreshed live.
- Service control: **Start service**, **Stop service** and **Restart service** buttons control the service directly and follow its running state.
- Core operations: update, force update, upload and the update log all live here.

### Basic settings

- Set the AdGuard Home web management port.
- Four DNS handling modes: do not handle DNS, forward port 53 through the firewall (recommended), run as a dnsmasq upstream server, or use port 53 instead of dnsmasq.
- Choose network devices that are excluded from forwarding.
- Customise the core path, YAML configuration path and working directory.

### Core updates

- Checks the latest official AdGuard Home release, verifies the device architecture and downloads the matching `.tar.gz`.
- Backs up the current core and YAML configuration before updating; rolls back automatically if installation or service startup fails.
- **Force update** reinstalls the core when it is damaged or reports an unexpected version.
- **Upload core** accepts the official Linux binary or `.tar.gz` archive (up to 128 MiB), with an optional SHA-256 digest. When downloading a core manually, pick the file matching the device architecture from [AdGuardHome Releases](https://github.com/AdguardTeam/AdGuardHome/releases). OpenWrt architecture names differ from the ones AdGuard Home uses in its release assets; the mapping is:

  | OpenWrt architecture | AdGuard architecture | Core file to download |
  | --- | --- | --- |
  | `x86_64` | `amd64` | `AdGuardHome_linux_amd64.tar.gz` |
  | `aarch64_generic` | `arm64` | `AdGuardHome_linux_arm64.tar.gz` |
  | `aarch64_cortex-a53` | `arm64` | `AdGuardHome_linux_arm64.tar.gz` |
  | `aarch64_cortex-a72` | `arm64` | `AdGuardHome_linux_arm64.tar.gz` |
  | `arm_cortex-a7_neon-vfpv4` | `armv7` | `AdGuardHome_linux_armv7.tar.gz` |
  | `mipsel_24kc` | `mipsle_softfloat` | `AdGuardHome_linux_mipsle_softfloat.tar.gz` |
  | `mips_24kc` | `mips_softfloat` | `AdGuardHome_linux_mips_softfloat.tar.gz` |

  Different OpenWrt architectures can share one core file: `aarch64_generic` and `aarch64_cortex-a53` both use the arm64 build, so identical file names are correct. Check the device architecture with `opkg print-architecture` (opkg systems) or `apk --print-arch` (apk systems).
- Downloads and uploads verify the architecture, file type and SHA-256; the update log streams in the page.

### Manual configuration

- Edit the AdGuard Home YAML configuration in a built-in CodeMirror editor.
- Validates with `AdGuardHome --check-config` before writing; an invalid configuration is never saved.
- Reloads the service after writing and restores the previous file if the reload fails.
- Load the template configuration or re-read the configuration from disk.
- Change the AdGuard Home web password (bcrypt hash) from the page.
- Toggle verbose logging without editing the configuration by hand.

### Backup & upgrade

- Before every core update, the core and YAML configuration are backed up together; the latest 3 automatic backups are kept.
- The latest 3 manual core backups and 3 manual YAML backups are kept.
- Restore the core alone, the configuration alone, or both together.
- Backup files and core versions are verified before restoring; a failed service start rolls back to the previous files.
- Legacy core backups created by older plugin versions are supported.
- When backups exist, their storage path is shown above the buttons.
- The **LuCI Update** section shows the installed version, latest release version and project URL, and can check, download and install the matching `.apk` / `.ipk` (including the Chinese language pack) with SHA-256 verification.

### Runtime log

- Reads the runtime log incrementally by offset with a fixed memory bound.
- Convert timestamps to local time, reverse the output, toggle verbose logging, clear or download the log.
- A log path of `syslog` reads the system log; an empty path disables file logging.

## Usage

### Overview / core operations

1. On first use, set the port and DNS handling mode under **Basic settings**, then save and apply.
2. If no core is installed, press **Update core** under **Overview → Core Operations** to download the official core, or **Upload core** to select a local file.
3. The update log appears below the buttons and the runtime status refreshes when the task finishes.
4. **AdGuardHome Web** under **Overview → Runtime status** opens AdGuard Home's own management page.
5. The **Service Control** buttons start, stop or restart the service at any time without saving settings.

### Manual configuration

1. The editor loads the current YAML configuration; the template is shown when no configuration exists.
2. Press **Save & Apply**. The configuration is validated, written and the service is reloaded.
3. If the page reports that the configuration changed on disk, press **Reload Config** before saving so another administrator's changes are not overwritten.

### Backup & upgrade

1. The top of the page shows whether the core and configuration exist and whether a task is running.
2. Use **Create core backup** / **Create configuration backup** to make manual backups.
3. Restore the core, configuration or both from the timeline. Deleting a backup cannot be undone.
4. In the **LuCI Update** section below, press **Check update**, then **Install update** when a newer release is found; the page reloads after installation.

## Interface

- Follows the LuCI light / dark theme automatically; there is no manual switch.
- Supports `luci-theme-bootstrap` (the OpenWrt 24.10 / 25.12 default) and `luci-theme-argon` 2.x / 3.x.
- Mobile-first layout: the status header folds on narrow screens, dialogs become bottom sheets, and buttons and form fields switch to a single column with safe-area insets respected.

## Themes and compatibility

- Colours come from theme variables (Bootstrap's `--background-color-*` and `--text-color-*`, Argon's `--surface-*` and `--text-*`), with a built-in light and dark palette as fallback.
- Dark mode is detected from markers such as `data-darkmode` and `data-argon-mode`; Argon 2 has no marker, so the plugin falls back to background luminance.
- Theme changes, including the system dark-mode preference, apply while the page is open without a reload.
- Layouts were checked against Bootstrap (24.10 / 25.12) and Argon 2.x / 3.x in both light and dark modes. Other themes that expose the same variables work as well.

## Security notes

- An administrator using this plugin can install and replace the AdGuard Home core, modify the YAML configuration and restart the service — the same power as root. Keep LuCI on a trusted LAN and never expose it to the internet.
- Every API call requires a LuCI session and the CSRF token. Core uploads use a random session token created by the authenticated backend and stay in a private directory, so a request without an authenticated session is rejected.
- Core downloads and uploads verify SHA-256 (an optional manual digest plus the official checksum file), file size, ELF architecture and the executable version. The previous files are backed up first and restored automatically on failure.
- YAML configurations are validated with the core's own `--check-config` before writing. All page output is HTML-escaped.

## How it works

- The frontend is the LuCI JavaScript views under `root/www/luci-static/resources/view/adguardhome/`. `theme.js` normalises theme detection and `compact.css` provides theme-variable driven styles.
- The backend is `root/usr/share/rpcd/ucode/luci.adguardhome`, a ucode module registering the `luci.adguardhome` rpcd object for status, configuration, log, backup and upload calls.
- Core updates and backups run in `root/usr/share/AdGuardHome/update_core.sh` and `core_backup.sh`. Both take the same `flock`, so they never write concurrently.
- The service is managed by `root/etc/init.d/AdGuardHome`; DNS redirect rules are generated from the nftables template `adguardhome.nft.tpl`.
- Only BusyBox tools (`tar`, `gzip`, `flock`, `sha256sum`, …) and `uclient-fetch` are needed; Python is not used.

## Files

```
luci-app-adguardhome-plus/
├── Makefile
├── root/
│   ├── www/luci-static/resources/view/adguardhome/
│   │   ├── overview.js           # overview: runtime status, service control, core operations
│   │   ├── base.js               # basic settings
│   │   ├── manual.js             # YAML editor
│   │   ├── backup.js             # backup & upgrade (history and LuCI update)
│   │   ├── log.js                # runtime log
│   │   ├── status.js             # shared status bar and release notice
│   │   ├── theme.js              # theme detection
│   │   └── compact.css           # theme-variable driven styles
│   ├── usr/share/rpcd/ucode/luci.adguardhome     # rpcd / ucode backend
│   ├── usr/share/AdGuardHome/                    # update, backup and nftables scripts
│   ├── usr/share/luci/menu.d/luci-app-adguardhome-plus.json
│   ├── usr/share/rpcd/acl.d/luci-app-adguardhome-plus.json
│   └── etc/init.d/AdGuardHome                    # procd service script
├── po/
│   ├── templates/adguardhome.pot     # translation template
│   └── zh_Hans/adguardhome.po        # Simplified Chinese translation
├── scripts/stamp-release.sh
├── .github/workflows/build.yml
├── README.md / README.en.md
└── LICENSE
```

## Requirements

- Runtime: `luci-base`, `rpcd-mod-ucode`, `ucode-mod-uloop`, `uclient-fetch`, `jsonfilter`, `flock`, `ca-bundle`, `curl`, `tar` and a TLS backend (`libustream-mbedtls` by default).
- Bundled by OpenWrt: BusyBox `tar`, `gzip`, `sha256sum`, `nft` and friends.
- Optional: the AdGuard Home core itself (not bundled with this plugin).

## Building

GitHub Actions builds the plugin on every push to `main` with the OpenWrt 24.10.8 SDK (`.ipk`) and the 25.12.6 SDK (`.apk`), also produces `luci-i18n-adguardhome-plus-zh-cn`, and creates a release tagged with the package version. See `.github/workflows/build.yml`.

## License

[GPL-3.0-only](LICENSE)
