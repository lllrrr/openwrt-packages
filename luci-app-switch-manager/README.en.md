# Switch Manager (luci-app-switch-manager)

[简体中文](README.md) | English

A Linux DSA switch management interface for OpenWrt, with a LuCI JavaScript frontend and a ucode backend. It builds directly on OpenWrt's native DSA, Linux bridge, netifd, UCI and ubus/rpcd mechanisms and does not introduce a separate network configuration system.

The seven pages live under **Network → Switch Manager** as tabs: Overview (`admin/network/switch-manager/overview`), Port Management (`admin/network/switch-manager/ports`), VLAN Management (`admin/network/switch-manager/vlans`), Bridge Management (`admin/network/switch-manager/bridges`), Port Isolation (`admin/network/switch-manager/isolation`), Traffic Statistics (`admin/network/switch-manager/statistics`) and Backup Management (`admin/network/switch-manager/backups`). The parent entry `admin/network/switch-manager` opens the overview.

## Installation

### From Releases

1. Open the [Releases](https://github.com/Arthur97172/luci-app-switch-manager/releases) page and download the package for your release.
2. Upload it to the router (for example to `/tmp`) and install:

   **OpenWrt 24.10 and earlier (opkg)**

   ```sh
   opkg install /tmp/luci-app-switch-manager_*.ipk

   # Optional Simplified Chinese language pack:
   opkg install /tmp/luci-i18n-switch-manager-zh-cn_*.ipk
   ```

   **OpenWrt 25.12+ (apk)**

   ```sh
   apk add --allow-untrusted /tmp/luci-app-switch-manager-*.apk

   # Optional Simplified Chinese language pack:
   apk add --allow-untrusted /tmp/luci-i18n-switch-manager-zh-cn-*.apk
   ```

3. Reload LuCI; the entry appears under **Network → Switch Manager**.

> Without the language pack the interface is in English. The package is architecture `all`, so the same build works on ARM, ARM64, x86 and MIPS.

### From source

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-switch-manager.git package/luci-app-switch-manager
make menuconfig     # LuCI → Applications → luci-app-switch-manager
make package/luci-app-switch-manager/compile V=s
```

The package is written to `bin/packages/<arch>/base/`.

## Features

- **Device discovery**: identifies physical ports from `/sys/class/net`, DSA sysfs attributes, device tree, bridges, driver and PHY information, distinguishing DSA user ports, CPU/conduit ports, bridges, VLANs, wireless and virtual interfaces.
- **Capability detection**: reports global features (DSA, VLAN filtering, STP, IGMP snooping, port isolation), states explicitly that RSTP is not supported by the kernel bridge, and lists runtime dependencies (`ip`, `ethtool`, `bridge`, rtnl, ubus) plus the detection state of each switch provider. Only features observed on the device are marked supported. The overview has an expandable capability panel showing VLAN filtering, STP, IGMP snooping and port isolation per bridge, the detection evidence, and whether each dependency is available. Missing tools never crash the page.
- **Provider interface**: device, port, port-detail and statistics reads are aggregated through a single switching-provider interface, currently Linux DSA and a read-only Qualcomm SSDK provider. The RPC layer and capability detection do not depend on a concrete switch implementation, leaving an entry point for future backends.
- **Overview**: switch count, connected/total switch ports, bridges, VLANs, driver and model, per-port link/speed/duplex/bridge state, and bridge VLAN filtering, STP state and members. Switch ports are shown as cards for a quick status read; detailed port information and controls live on the Port Management page. Physical interfaces provided by the SoC Ethernet MAC rather than the DSA switch are listed separately in an “Other Ethernet interfaces” section with the same fields as the switch-port cards (link, speed, duplex and bridge); enable/disable and MTU changes are made on Port Management. Link state and RX/TX traffic refresh every 2 seconds and pause while the page is hidden.
- **Port management**: lists administrative state, link, speed, duplex, auto-negotiation, MTU, bridge and VLAN membership; expanding a card reveals the provider-reported switch port number and interface mode, PHY address/driver/ID, supported and advertised link modes, EEE status, and 64-bit RX/TX byte, packet, error and drop counters. EEE can be switched only when `ethtool` actually reports support; the change is persisted natively by netifd through the `eee` option of `config device`, while an unsupported driver is shown as unsupported with no working control. Link, speed and duplex refresh every 2 seconds. Ports can be administratively enabled or disabled through the `enabled` option of `config device`, persisted natively by netifd; disabling a port that carries the management interface or another configured network interface is warned about, and every change goes through validation, backup and server-side rollback protection. Non-switch physical interfaces such as SoC-MAC-driven `lan2` and `wan` appear in the “Other Ethernet interfaces” section, where their administrative state and MTU can be changed through the `enabled` and `mtu` options of `config device`; the MTU range comes from the kernel's per-interface `min_mtu`/`max_mtu`. These changes use the same validation, preview, backup, management-interface and SQM warnings and server-side rollback protection, and no EEE or VLAN control is offered for them.
- **VLAN management**: edits port membership in a matrix, distinguishing tagged, untagged (PVID) and excluded ports; creates, updates and deletes VLANs, and validates the VLAN ID range, port membership and PVID uniqueness. The management bridge is shown with a disconnection warning, and changes stay under server-side rollback protection. The mobile matrix scrolls horizontally with a sticky header and VLAN column.
- **Bridge management**: lists runtime bridges and their members, and creates, updates and deletes bridges with port members, VLAN filtering, STP and IGMP snooping, plus advanced parameters: bridge priority, forward delay, hello time, max age, MAC ageing time, IGMP robustness and query interval. The advanced values are written as native netifd `config device` options; editing leaves unchanged values untouched, while creation writes every value from the form explicitly. The bridge carrying the management address is protected and cannot be changed or removed here. Mobile uses a bottom-drawer form.
- **Port isolation**: toggles `brport/isolated` on bridge ports through a companion `config device` section with `option isolate`, so netifd persists it natively. The page states that this is Linux bridge isolation and does not claim a hardware offload; RSTP is reported as unavailable because the kernel bridge only implements STP. The management bridge is shown with a disconnection warning.
- **Traffic statistics**: reads 64-bit RX/TX byte, packet, error and drop counters from every Ethernet interface (switch ports plus the SoC Ethernet MACs that are not switch ports) every 2 seconds, derives rates from counter differences and elapsed time, and charts the last two minutes. Polling pauses while the page is hidden; counter resets and removed interfaces never produce bogus rates. Boards without physical ports show bridge member interfaces instead, clearly labelled as such. Wireless interfaces are listed in a separate read-only section below the switch ports, marked as bridge members that are not counted in the switch port totals; no wireless settings are changed.
- **Change preview**: every configuration change is validated first and the dialog lists the UCI sections and options it will modify (old value → new value). Nothing is written until the same button is pressed again; an empty diff is reported without applying anything.
- **Configuration safety**: full validation before anything is written; `/etc/config/network` is backed up first; changes are committed through UCI and applied by netifd; an independent server-side timer waits for confirmation and restores the previous configuration if the browser disconnects or the deadline passes; a second apply is refused while a change is pending. The Backup Management page offers a configuration-backup list with manual snapshots and restore; a restore replaces the whole network configuration (including WAN and LAN), goes through the same validation, explicit confirmation and server-side rollback protection, and keeps at most 10 manual snapshots. When a change touches an interface managed by an enabled SQM instance, the interface warns first and requires a second confirmation; SQM configuration and traffic control are read-only and never modified.
- **Non-DSA devices**: clearly reports that no switch management provider was detected and still shows Ethernet interfaces and bridges, without presenting ordinary Ethernet ports as switch ports.
- **RPC**: read-only `getStatus`, `getDevices`, `getPorts`, `getLive`, `getPortDetails`, `getCapabilities`, `getBridges`, `getVlans`, `getIsolation`, `getStatistics`, `getBackups`; configuration `validateConfig`, `backupConfig`, `restoreBackup`, `applyConfig`, `confirmConfig`, `rollbackConfig`, with read and write permissions separated in the rpcd ACL.
- **Interface**: follows the LuCI light/dark appearance and language automatically; mobile-first layout with single-column cards on narrow screens, bottom drawers on mobile and centred dialogs on wide screens, with safe-area handling. The read-only vendor-provider notice appears on the overview page only.

Planned: optional EEE control (currently read-only detection), RSTP (needs an external daemon), and driver-specific extensions.

## Compatibility

- OpenWrt 24.10.x (opkg / ipk). The 24.10 ucode runtime requires exported functions to end with `};`; the backend uses that form, which also compiles on 25.12. The 1.4.x ipk and Chinese language pack installed together with dependencies in a 24.10.8 x86_64 rootfs and the pages and RPC worked there. An earlier release was also installed on a real OpenWrt 24.10-SNAPSHOT (ipq95xx) device with the Chinese pack; all RPC methods, all pages, both languages and both themes were verified. That board has no DSA switch, so switch-specific features still need DSA hardware testing.
- OpenWrt 25.12.x (apk). The 1.4.x apk and Chinese language pack installed with dependencies in a 25.12.6 x86_64 rootfs, and install, upgrade, removal, all pages, both languages, Bootstrap and Argon 3.x in light and dark appearance, widths from 320 to 1440 pixels, port disable/enable with confirmation, and configuration backup/restore were verified on a real OpenWrt 25.12-SNAPSHOT (sbe1v1k, ipq95xx) device. Unconfirmed changes rolled back automatically after the server-side timer and `/etc/config/network` was restored byte for byte. The 1.4.1 change preview was verified there through the full bridge create, update and delete flows in the browser, including the Chinese interface and the 390-pixel mobile drawer. The 1.4.2 advanced bridge parameters were verified on the same device through RPC and the browser: creation writes every value to UCI and the running bridge, an untouched edit produces no diff, a single-value edit previews only that option, an unconfirmed change restores the previous values when the timer expires, and a UCI-only bridge falls back to its configured values. The port EEE control was verified there as well: enable, disable, no diff when the state already matches, and automatic rollback on timeout; a port whose driver does not support EEE is refused by the backend. That board also has no DSA switch.
- Themes: `luci-theme-bootstrap` and `luci-theme-argon` 3.x were verified page by page in light and dark appearance; `luci-theme-argon` 2.x is not available in the OpenWrt 25.12 feeds and could not be tested on device here. It relies on the same `sm-`-prefixed theme variables and fallbacks, without a compatibility guarantee. There is no in-app theme switch; the appearance follows LuCI.
- Languages: English / Simplified Chinese, following the LuCI language setting; missing translations fall back to English.
- Coexists with `luci-app-sqm`, `firewall4`, netifd and native LuCI network configuration. It does not modify the firewall, does not touch SQM, and does not write switch ASIC registers directly.

## Security notes

- Every RPC call goes through the LuCI session and rpcd ACL checks; read-only and configuration methods have separate permissions.
- The backend offers no arbitrary command execution and never concatenates user input into shell commands; bridge names, interface names and tokens are strictly validated.
- Configuration methods only touch managed bridges and their companion interfaces in `/etc/config/network`; WAN, LAN and firewall configuration are left alone, and the management bridge is protected.

## How it works

- Frontend: `htdocs/luci-static/resources/view/switch-manager/*.js`, with the API and helper modules under `switch-manager/js/` and `sm-`-prefixed styles under `switch-manager/css/`.
- Backend: the ucode modules in `root/usr/share/ucode/switch-manager/*.uc`, registered as the ubus object `switch-manager` by `root/usr/share/rpcd/ucode/switch-manager.uc`, running on LuCI's own ucode runtime.
- Network information comes from `/sys/class/net`, `ip`, `bridge`, `ethtool` (when present), UCI and ubus. Switch ASIC registers are not touched directly.

## Files

```
luci-app-switch-manager/
├── Makefile
├── htdocs/luci-static/resources/
│   ├── view/switch-manager/
│   │   ├── overview.js  ports.js  vlans.js
│   │   ├── bridges.js  isolation.js  statistics.js
│   │   ├── backups.js
│   └── switch-manager/
│       ├── js/
│       │   ├── api.js  helpers.js  capabilities.js
│       │   ├── capability-panel.js  backups.js  notices.js
│       │   ├── pending.js  live.js  dialog.js  flow.js  ethernet.js
│       └── css/{common,responsive}.css
├── root/usr/share/
│   ├── ucode/switch-manager/
│   │   ├── rpc.uc  config.uc  discovery.uc  capabilities.uc
│   │   ├── ports.uc  bridges.uc  vlans.uc  isolation.uc
│   │   ├── statistics.uc  links.uc  sqm.uc  util.uc  rollback.uc
│   │   └── providers.uc  providers/{dsa,ssdk}.uc
│   ├── rpcd/ucode/switch-manager.uc
│   ├── rpcd/acl.d/luci-app-switch-manager.json
│   └── luci/menu.d/luci-app-switch-manager.json
├── po/
│   ├── templates/switch-manager.pot
│   ├── en/switch-manager.po
│   └── zh_Hans/switch-manager.po
├── tests/i18n/check.py
├── .github/workflows/build.yml
├── README.md / README.en.md
└── LICENSE
```

## Requirements

- `luci-base`
- `rpcd-mod-ucode`
- `ucode-mod-fs`, `ucode-mod-uci`, `ucode-mod-rtnl`
- `ip-full`

`ethtool` is optional: when it is missing the related fields show as not detected and everything else keeps working.

## Building

GitHub Actions checks JavaScript syntax and translation consistency on every push, builds the plugin on every push to `main` with the OpenWrt 24.10.8 SDK (`.ipk`) and the 25.12.6 SDK (`.apk`), also produces `luci-i18n-switch-manager-zh-cn`, and creates a release tagged with the package version. See `.github/workflows/build.yml`.

## License

[GPL-3.0-only](LICENSE)
