# Switch Manager (luci-app-switch-manager)

[简体中文](README.md) | English

A Linux DSA switch management interface for OpenWrt, with a LuCI JavaScript frontend and a ucode backend. It builds directly on OpenWrt's native DSA, Linux bridge, netifd, UCI and ubus/rpcd mechanisms and does not introduce a separate network configuration system.

The five pages live under **Network → Switch Manager** as tabs: Overview (`admin/network/switch-manager/overview`), Bridge Management (`admin/network/switch-manager/bridges`), VLAN Management (`admin/network/switch-manager/vlans`), Traffic Statistics (`admin/network/switch-manager/statistics`) and Port Isolation (`admin/network/switch-manager/isolation`). The parent entry `admin/network/switch-manager` opens the overview. The overview includes the full physical-port information and per-port details.

> **Current status:** 1.1.0 builds on 1.0.0 by connecting capability detection to the interface: the overview, ports and bridges pages no longer hardcode a DSA notice, but render a generic empty or unavailable state from the switching-provider status reported by the backend. Device, port and statistics responses gain a `provider` field and normalised IDs, while the existing fields stay unchanged. 1.0.0 provides device discovery, an overview, port management, bridge management, VLAN management, traffic statistics and port isolation, with all six pages presented as tabs under **Network → Switch Manager**. The VLAN page edits port membership in a matrix with tagged, untagged (PVID) and excluded states. The statistics page reads 64-bit kernel counters every 2 seconds, derives RX/TX rates and draws a trend. The isolation page toggles Linux bridge port isolation, clearly stating that it does not claim a hardware offload. Bridge forms include STP and IGMP snooping. Every configuration change is validated and backed up, then confirmed through a server-side timer that rolls it back automatically if confirmation does not arrive. Installed and verified on OpenWrt 25.12 through RPC, page routes and a mobile browser flow (using a `dummy0` test bridge). Every page was checked in Bootstrap and Argon 3.2.0 in light and dark appearance, in English and Simplified Chinese, at widths from 320 to 1440 pixels; dialogs become bottom drawers on narrow screens, centred dialogs on wide ones, with safe-area handling. The release artifacts were installed and upgraded from 0.7.0 to 0.8.0-r2 on 25.12, and uninstalling an earlier release was verified there too. The same code was also run against an OpenWrt 24.10.8 x86_64 rootfs: the page, RPC calls, English and Simplified Chinese text and both appearances worked, and that run exposed a 24.10 ucode syntax difference in exported functions which is now fixed. The six pages appear as tabs under one menu item (0.8.1 fixed their earlier separate Network menu entries), verified on a 25.12 device and in the 24.10.8 runtime environment. The release ipk was also installed on a real OpenWrt 24.10-SNAPSHOT (ipq95xx) device together with the Chinese language pack: all RPC methods answered, and the six pages rendered correctly in Argon 3.2.0 and Bootstrap in light and dark appearance, in English and Simplified Chinese, at 320 and 390 pixels wide. Traffic statistics read live kernel rates for LAN ports eth2/eth3, and `/etc/config/network` and the firewall ruleset were unchanged across the installation. That board has no DSA switch, so ports, VLANs and isolation on real DSA hardware still need device testing; non-DSA switch backends such as Qualcomm SSDK were not implemented in that release. 1.1.0 was also deployed directly to an OpenWrt SNAPSHOT (qualcommbe/ipq95xx) device running Argon 3.2.0: `getStatus` and `getCapabilities` answered, invalid RPC inputs were rejected, the overview and bridge pages rendered in English and Simplified Chinese in light and dark appearance at 390 pixels wide, and the ports page rendered in English at the same width. That device has no DSA switch, so the pages showed the provider notice instead of switch ports. The same 1.1.0 deployment was repeated on a real OpenWrt 24.10-SNAPSHOT (ipq95xx/generic, QCA SSDK 3.1.0) device: `getStatus` and `getCapabilities` answered, invalid inputs were rejected, the overview, ports and bridges pages rendered in English, and the overview and bridges pages rendered in Simplified Chinese in light and dark appearance, at 390 pixels wide. 1.2.0 moves the read operations for devices, ports, port details and statistics behind a switching-provider interface (`providers.uc` and `providers/dsa.uc`): the RPC layer and capability detection read through that interface instead of calling the DSA modules directly, which leaves a seam for non-DSA backends such as SSDK. Bridges, VLANs, port isolation and configuration changes still use the shared Linux bridge and UCI paths, and behaviour matches 1.1.0. 1.3.0 adds a read-only Qualcomm SSDK provider: on QSDK boards the physical ports are mapped from the device-tree `qcom,id` property, so devices and ports are detected without hardcoding board names or port numbers, and static port details (switch port number, interface mode) come from `ssdk_sh` read commands. Link state, speed, counters and bridge/VLAN membership still come from sysfs, ubus and `ip`. The provider is marked read-only and the interface states explicitly that the switch ASIC is not configured: VLAN, PVID and isolation remain Linux bridge and UCI operations, and no SSDK write command is implemented. It was verified on an OpenWrt SNAPSHOT (qualcommbe/ipq95xx) and an OpenWrt 24.10-SNAPSHOT (ipq95xx/generic) QSDK board: `getStatus` reported one switch and 4 ports with no no-switch warning, port details reported the SSDK port number and interface mode, invalid RPC input was rejected, statistics used the Linux counters, and all five pages rendered without horizontal overflow at 390 pixels in English and Simplified Chinese in light and dark appearance (plus 320 pixels in dark appearance for the bridge page). `/etc/config/network` and the firewall ruleset were not modified. 1.3.1 moves the switching-provider notice on the overview page to directly below the title bar, so it matches the layout of the ports, bridges, VLAN and isolation pages. It was verified by deploying directly to an OpenWrt 24.10-SNAPSHOT (ipq95xx/generic) board and an OpenWrt SNAPSHOT (qualcommbe/ipq95xx, kernel 6.18) QSDK board: the backend reported 1.3.1, and the read-only notice on the overview, ports and bridges pages sat in the same position below the title bar, rendering correctly without horizontal overflow in English and Simplified Chinese, in light and dark appearance, at 320 and 390 pixels wide. 1.3.2 fixes wireless interface detection: in addition to the standard `/sys/class/net/<if>/wireless`, interfaces that expose a `phy80211` link are now classified as wireless, so AP interfaces driven by ath12k and similar drivers are no longer treated as ordinary bridge ports. It was verified on an OpenWrt SNAPSHOT (qualcommbe/ipq95xx) board that `getDevices` reports wl0.0/1/2-ap0 as `wireless`; the plugin still neither displays nor manages wireless, and SSID, band and channel remain in LuCI's native wireless page. 1.3.3 adds a read-only wireless section to the Traffic Statistics page: wireless interfaces reported by the backend appear below the switch ports with their own cards, showing the interface name, kernel 64-bit RX/TX counters and rates and a Wireless badge, under a notice stating that they are bridge members rather than switch ports and are not counted in the switch port totals. The counters are read-only and no wireless configuration is offered. It was verified on an OpenWrt SNAPSHOT (qualcommbe/ipq95xx, kernel 6.18) board: the statistics page showed four switch port cards plus three wireless cards (wl0.0/1/2-ap0) with live counters, in English and Simplified Chinese, in light and dark appearance, at 320, 390 and 1024 pixels wide without horizontal overflow, and the wireless cards stayed out of the switch port grid. 1.3.4 shows the wireless interfaces on the Port Management page as read-only cards with link status, driver, bridge, MTU and kernel counters, and limits the read-only switch provider notice to the overview page so the other pages stay uncluttered. It was verified on an OpenWrt SNAPSHOT (qualcommbe/ipq95xx, kernel 6.18) board: the ports page listed wl0.0/1/2-ap0 with link state, driver, bridge and live counters, the notice appeared only on the overview page, and all five pages rendered in English and Simplified Chinese, in light and dark appearance, at 320 and 390 pixels wide without horizontal overflow. 1.3.5 removes the wireless interface cards from the Port Management page; wireless interfaces and their kernel counters remain only in the read-only section of the Traffic Statistics page, so the port page shows physical switch ports alone. Verified on the same OpenWrt SNAPSHOT board: the ports page no longer shows a wireless section, the statistics page still lists wl0.0/1/2-ap0, and all five pages rendered in English and Simplified Chinese, in light and dark appearance, at 320 and 390 pixels wide without horizontal overflow. 1.3.6 moves the full port information to the overview page: the physical port cards there now show auto-negotiation, MTU and VLAN membership and expand to the port details panel, and the separate Port Management tab is removed, so the application has five tabs. Verified on the same OpenWrt SNAPSHOT board: the overview listed all four switch ports with the expanded details, the Port Management tab was gone, and the remaining pages rendered in English and Simplified Chinese, in light and dark appearance, at 320 and 390 pixels wide without horizontal overflow.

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

- **Device discovery**: identifies physical ports from `/sys/class/net`, DSA sysfs attributes, bridges, driver and PHY information, distinguishing DSA user ports, CPU/conduit ports, bridges, VLANs, wireless and virtual interfaces.
- **Capability detection**: generic Linux DSA, Linux bridge, PHY and ethtool capability providers report what is supported. The interface renders empty and unavailable states from the switching-provider status reported by the backend. A missing tool never crashes the page.
- **Provider interface**: read operations for devices, ports, port details and statistics are aggregated through a single switching-provider interface, currently the Linux DSA provider. The RPC layer and capability detection do not depend on a concrete switch implementation, leaving an entry point for future backends.
- **Overview**: switch count, connected/total ports, bridges, VLANs, driver and model, per-port link/speed/duplex/auto-negotiation/MTU/bridge/VLAN state, and bridge VLAN filtering, STP state and members. Expanding a physical port reveals its switch port number and interface mode when a provider reports them, PHY address/driver/ID, supported and advertised link modes, EEE status (read-only, reported as unsupported when the driver has no EEE), and 64-bit RX/TX byte, packet, error and drop counters.
- **Bridge management**: lists runtime bridges and their members, and creates, updates and deletes bridges with port members, VLAN filtering, STP and IGMP snooping. The bridge carrying the management address is protected and cannot be changed or removed here. Mobile uses a bottom-drawer form.
- **VLAN management**: edits port membership in a matrix, distinguishing tagged, untagged (PVID) and excluded ports; creates, updates and deletes VLANs, and validates the VLAN ID range, port membership and PVID uniqueness. The management bridge is shown with a disconnection warning, and changes stay under server-side rollback protection. The mobile matrix scrolls horizontally with a sticky header and VLAN column.
- **Port isolation**: toggles `brport/isolated` on bridge ports through a companion `config device` section with `option isolate`, so netifd persists it natively. The page states that this is Linux bridge isolation and does not claim a hardware offload; RSTP is reported as unavailable because the kernel bridge only implements STP. The management bridge is shown with a disconnection warning.
- **Traffic statistics**: reads 64-bit RX/TX byte, packet, error and drop counters every 2 seconds, derives rates from counter differences and elapsed time, and charts the last two minutes. Polling pauses while the page is hidden; counter resets and removed interfaces never produce bogus rates. Boards without physical ports show bridge member interfaces instead, clearly labelled as such. Wireless interfaces are listed in a separate read-only section below the switch ports, marked as bridge members that are not counted in the switch port totals; no wireless settings are changed.
- **Configuration safety**: full validation before anything is written; `/etc/config/network` is backed up first; changes are committed through UCI and applied by netifd; an independent server-side timer waits for confirmation and restores the previous configuration if the browser disconnects or the deadline passes; a second apply is refused while a change is pending.
- **Non-DSA devices**: clearly reports that no switch management provider was detected and still shows Ethernet interfaces and bridges, without presenting ordinary Ethernet ports as switch ports. The notice no longer describes a missing switch as merely a missing DSA switch.
- **RPC**: read-only `getStatus`, `getDevices`, `getPorts`, `getPortDetails`, `getCapabilities`, `getBridges`, `getVlans`, `getIsolation`, `getStatistics`, `getLive`; configuration `validateConfig`, `backupConfig`, `applyConfig`, `confirmConfig`, `rollbackConfig`, with read and write permissions separated in the rpcd ACL.
- **Interface**: follows the LuCI light/dark appearance and language automatically; mobile-first layout with single-column cards on narrow screens. The read-only vendor-provider notice appears on the overview page only.

Planned: optional EEE control (currently read-only detection), RSTP (needs an external daemon), and driver-specific extensions.

## Compatibility

- OpenWrt 24.10.x (opkg / ipk). The 24.10 ucode runtime requires exported functions to end with `};`; the backend now uses that form, which also compiles on 25.12, and the page and RPC calls were verified in a 24.10.8 x86_64 rootfs. The release ipk, Chinese language pack, all RPC methods, all six pages, both languages and both themes were also verified on a real OpenWrt 24.10-SNAPSHOT (ipq95xx) device. That board has no DSA switch, so switch-specific features still need DSA hardware testing.
- OpenWrt 25.12.x (apk).
- Themes: `luci-theme-bootstrap` and `luci-theme-argon` 3.x were verified page by page in light and dark appearance; `luci-theme-argon` 2.x is not available in the OpenWrt 25.12 feeds and could not be tested on device here. It relies on the same `sm-`-prefixed theme variables and fallbacks, without a compatibility guarantee. There is no in-app theme switch; the appearance follows LuCI.
- Languages: English / Simplified Chinese, following the LuCI language setting; missing translations fall back to English.
- Coexists with `luci-app-sqm`, `firewall4`, netifd and native LuCI network configuration. It does not modify the firewall, does not touch SQM, and does not write switch ASIC registers directly.

## Security notes

- Every RPC call goes through the LuCI session and rpcd ACL checks; read-only and configuration methods have separate permissions.
- The backend offers no arbitrary command execution and never concatenates user input into shell commands; bridge names, interface names and tokens are strictly validated.
- Configuration methods only touch managed bridges and their companion interfaces in `/etc/config/network`; WAN, LAN and firewall configuration are left alone, and the management bridge is protected.

## How it works

- Frontend: `htdocs/luci-static/resources/view/switch-manager/overview.js`, with the API and helper modules under `switch-manager/js/` and `sm-`-prefixed styles under `switch-manager/css/`.
- Backend: the ucode modules in `root/usr/share/ucode/switch-manager/*.uc`, registered as the ubus object `switch-manager` by `root/usr/share/rpcd/ucode/switch-manager.uc`, running on LuCI's own ucode runtime.
- Network information comes from `/sys/class/net`, `ip`, `bridge`, `ethtool` (when present), UCI and ubus. Switch ASIC registers are not touched directly.

## Files

```
luci-app-switch-manager/
├── Makefile
├── htdocs/luci-static/resources/
│   ├── view/switch-manager/overview.js
│   ├── view/switch-manager/bridges.js
│   ├── view/switch-manager/vlans.js
│   ├── view/switch-manager/statistics.js
│   ├── view/switch-manager/isolation.js
│   └── switch-manager/
│       ├── js/api.js
│       ├── js/capabilities.js
│       ├── js/helpers.js
│       ├── js/dialog.js
│       ├── js/flow.js
│       ├── js/pending.js
│       └── css/{common,responsive}.css
├── root/usr/share/
│   ├── ucode/switch-manager/*.uc
│   ├── rpcd/ucode/switch-manager.uc
│   ├── rpcd/acl.d/luci-app-switch-manager.json
│   └── luci/menu.d/luci-app-switch-manager.json
├── po/
│   ├── templates/switch-manager.pot
│   ├── en/switch-manager.po
│   └── zh_Hans/switch-manager.po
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

GitHub Actions builds the plugin on every push to `main` with the OpenWrt 24.10.8 SDK (`.ipk`) and the 25.12.6 SDK (`.apk`), also produces `luci-i18n-switch-manager-zh-cn`, and creates a release tagged with the package version. See `.github/workflows/build.yml`.

## License

[GPL-3.0-only](LICENSE)
