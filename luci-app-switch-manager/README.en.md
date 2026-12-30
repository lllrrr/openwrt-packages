# Switch Manager (luci-app-switch-manager)

[简体中文](README.md) | English

A Linux DSA switch management interface for OpenWrt, with a LuCI JavaScript frontend and a ucode backend. It builds directly on OpenWrt's native DSA, Linux bridge, netifd, UCI and ubus/rpcd mechanisms and does not introduce a separate network configuration system.

The seven pages live under **Network → Switch Manager** as tabs: Overview (`admin/network/switch-manager/overview`), Port Management (`admin/network/switch-manager/ports`), VLAN Management (`admin/network/switch-manager/vlans`), Bridge Management (`admin/network/switch-manager/bridges`), Port Isolation (`admin/network/switch-manager/isolation`), Traffic Statistics (`admin/network/switch-manager/statistics`) and Backup & Upgrade (`admin/network/switch-manager/backups`). The parent entry `admin/network/switch-manager` opens the overview.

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
- **Capability detection**: reports global features (DSA, VLAN filtering, STP, RSTP, IGMP snooping, port isolation) and lists runtime dependencies (`ip`, `ethtool`, `bridge`, rtnl, ubus, plus the `ustp` daemon required for RSTP) together with the detection state of each switch provider. Only features observed on the device are marked supported. RSTP is reported as supported only when both the `/sbin/bridge-stp` helper and the running `ustpd` daemon are detected; otherwise it is reported explicitly as unavailable. The overview shows the expandable capability panel only when an anomaly is detected (a required runtime dependency `ip`/rtnl/ubus is missing, a read-only switch provider detected hardware, or bridges exist while VLAN filtering, STP, IGMP snooping or port isolation is unconfirmed); expanding it shows per-bridge features and detection evidence. It stays hidden on a healthy device so the overview remains clean. Missing optional `ustp`/`ethtool` or a board without a DSA switch are normal configurations and do not reveal the panel by themselves; the affected form or the no-switch notice explains them. Missing tools never crash the page.
- **Provider interface**: device, port, port-detail and statistics reads are aggregated through a single switching-provider interface, currently Linux DSA and a read-only Qualcomm SSDK provider. The RPC layer and capability detection do not depend on a concrete switch implementation, leaving an entry point for future backends.
- **Overview**: switch count, connected/total switch ports, bridges, VLANs, driver and model, per-port link/speed/duplex/bridge state, and bridge VLAN filtering, STP state and members. Switch ports are first shown as wrapping front-panel tiles with link, speed, bridge and VLAN membership, then as cards for a quick status read; detailed port information and controls live on the Port Management page. The switch model comes from the device tree (`model`, then `compatible`) and falls back to the driver name. Physical interfaces provided by the SoC Ethernet MAC rather than the DSA switch are listed separately in an “Other Ethernet interfaces” section with the same fields as the switch-port cards (link, speed, duplex and bridge); enable/disable and MTU changes are made on Port Management. Link state and RX/TX traffic refresh every 2 seconds and pause while the page is hidden.
- **Port management**: lists administrative state, link, speed, duplex, auto-negotiation, MTU, bridge and VLAN membership; expanding a card reveals the provider-reported switch port number and interface mode, PHY address/driver/ID, supported and advertised link modes, EEE status, and 64-bit RX/TX byte, packet, error and drop counters. EEE can be switched only when `ethtool` actually reports support; the change is persisted natively by netifd through the `eee` option of `config device`, while an unsupported driver is shown as unsupported with no working control. When `ethtool --module-info` reports a transceiver, the details also show identifier, connector, vendor, part number, serial number, date code, bit rate, distance, temperature, voltage, current and TX/RX power; this is read-only and no transceiver write is offered. Link, speed and duplex refresh every 2 seconds. Ports can be administratively enabled or disabled through the `enabled` option of `config device`, persisted natively by netifd; disabling a port that carries the management interface or another configured network interface is warned about, and every change goes through validation, backup and server-side rollback protection. Non-switch physical interfaces such as SoC-MAC-driven `lan2` and `wan` appear in the “Other Ethernet interfaces” section, where their administrative state and MTU can be changed through the `enabled` and `mtu` options of `config device`; the MTU range comes from the kernel's per-interface `min_mtu`/`max_mtu`. These changes use the same validation, preview, backup, management-interface and SQM warnings and server-side rollback protection, and no EEE or VLAN control is offered for them.
- **VLAN management**: edits port membership in a matrix, distinguishing tagged, untagged (PVID) and excluded ports; creates, updates and deletes VLANs, and validates the VLAN ID range, port membership and PVID uniqueness. The management bridge is shown with a disconnection warning, and changes stay under server-side rollback protection. The mobile matrix scrolls horizontally with a sticky header and VLAN column.
- **Bridge management**: lists runtime bridges and their members, and creates, updates and deletes bridges with port members, VLAN filtering, spanning tree (Off / STP / RSTP) and IGMP snooping, plus advanced parameters: bridge priority, forward delay, hello time, max age, MAC ageing time, IGMP robustness and query interval. The advanced values are written as native netifd `config device` options; editing leaves unchanged values untouched, while creation writes every value from the form explicitly. Enabling RSTP writes `stp '1'` and `stp_proto 'rstp'` and runs it in the ustp daemon; plain STP writes `stp_proto 'stp'` explicitly; the backend never writes `stp_kernel`. ustp ignores the bridge priority, so that input is disabled while RSTP is selected. Without ustp the RSTP option is disabled and an explanation is shown. The bridge carrying the management address is protected and cannot be changed or removed here. Mobile uses a bottom-drawer form.
- **Port isolation**: toggles `brport/isolated` on bridge ports through a companion `config device` section with `option isolate`, so netifd persists it natively. The page states that this is Linux bridge isolation and does not claim a hardware offload. The kernel bridge itself implements only STP; RSTP is provided by the optional ustp daemon (see “Bridge management”). The management bridge is shown with a disconnection warning.
- **Traffic statistics**: reads 64-bit RX/TX byte, packet, error and drop counters from every Ethernet interface (switch ports plus the SoC Ethernet MACs that are not switch ports) every 2 seconds, derives rates from counter differences and elapsed time, and charts the last two minutes. Polling pauses while the page is hidden; counter resets and removed interfaces never produce bogus rates. Boards without physical ports show bridge member interfaces instead, clearly labelled as such. Wireless interfaces are listed in a separate read-only section below the switch ports, marked as bridge members that are not counted in the switch port totals; no wireless settings are changed.
- **Change preview**: every configuration change is validated first and the dialog lists the UCI sections and options it will modify (old value → new value). Nothing is written until the same button is pressed again; an empty diff is reported without applying anything.
- **Configuration safety**: full validation before anything is written; `/etc/config/network` is backed up first; changes are committed through UCI and applied by netifd; an independent server-side timer waits for confirmation and restores the previous configuration if the browser disconnects or the deadline passes; a second apply is refused while a change is pending. An unconfirmed change also writes a persistent marker and a copy of the applied file under `/etc/switch-manager/`; at boot the `switch-manager` init script restores the backup before netifd starts, and if `/etc/config/network` was changed by other means while the device was off it only removes the marker and leaves the current configuration alone. The Backup & Upgrade page offers a configuration-backup list with manual snapshots and restore; every manual snapshot and rollback snapshot has a Delete button after Restore, and deletion requires confirmation and cannot be undone. Only files with a valid backup name in the fixed backup directory can be deleted, and the automatic rollback snapshot is protected while a change is pending or a boot-guard marker exists. A restore replaces the whole network configuration (including WAN and LAN), goes through the same validation, explicit confirmation and server-side rollback protection, and keeps at most 10 manual snapshots. When a change touches an interface managed by an enabled SQM instance, the interface warns first and requires a second confirmation; SQM configuration and traffic control are read-only and never modified.
- **Backup & Upgrade**: the “LuCI Update” card at the top of the page checks the latest GitHub release and installs it. It uses the package for the current package manager (apk or opkg) and updates the Simplified Chinese language pack when that pack is installed; the package is downloaded through the GitHub API release asset ID and its SHA-256 digest is verified, then installed (with `--no-network` for apk) and LuCI caches are cleared. Installation runs as a background task while the frontend polls a standalone status helper, so it is no longer bound by the LuCI RPC timeout. The “Installed version” row is read live from the package manager by the update helper and refreshed when the page opens and after installation. If the installed version is newer than the latest release, a downgrade reinstall requires confirmation. Remote operations run through the restricted `/usr/libexec/switch-manager-update` and `/usr/libexec/switch-manager-update-status` helpers; the rpcd ACL grants exec only for those helpers and the rpcd file exec method, never an arbitrary shell, and requires `curl` and `jsonfilter`.
- **Non-DSA devices**: clearly reports that no switch management provider was detected and still shows Ethernet interfaces and bridges, without presenting ordinary Ethernet ports as switch ports.
- **RPC**: read-only `getStatus`, `getDevices`, `getPorts`, `getLive`, `getPortDetails`, `getCapabilities`, `getBridges`, `getVlans`, `getIsolation`, `getStatistics`, `getBackups`; configuration `validateConfig`, `backupConfig`, `restoreBackup`, `deleteBackup`, `applyConfig`, `confirmConfig`, `rollbackConfig`, with read and write permissions separated in the rpcd ACL.
- **Interface**: follows the LuCI light/dark appearance and language automatically; mobile-first layout with single-column cards on narrow screens, bottom drawers on mobile and centred dialogs on wide screens, with safe-area handling. The read-only vendor-provider notice appears on the overview page only.

Not supported: vendor-specific switch extensions (the Qualcomm SSDK provider is currently read-only). RSTP is provided through the optional ustp daemon and appears in the bridge form's spanning-tree selector only when ustp is installed and running. EEE switching is implemented and offered only when the driver reports support.

## Compatibility

- OpenWrt 24.10.x (opkg / ipk). The 24.10 ucode runtime requires exported functions to end with `};`; the backend uses that form, which also compiles on 25.12. The 1.4.x ipk and Chinese language pack installed together with dependencies in a 24.10.8 x86_64 rootfs and the pages and RPC worked there. An earlier release was also installed on a real OpenWrt 24.10-SNAPSHOT (ipq95xx) device with the Chinese pack; all RPC methods, all pages, both languages and both themes were verified. That board has no DSA switch; DSA features were verified on other hardware (see the 25.12 entry above).
- OpenWrt 25.12.x (apk). The 1.4.x apk and Chinese language pack installed with dependencies in a 25.12.6 x86_64 rootfs, and install, upgrade, removal, all pages, both languages, Bootstrap and Argon 3.x in light and dark appearance, widths from 320 to 1440 pixels, port disable/enable with confirmation, and configuration backup/restore were verified on a real OpenWrt 25.12-SNAPSHOT (sbe1v1k, ipq95xx) device. Unconfirmed changes rolled back automatically after the server-side timer and `/etc/config/network` was restored byte for byte. The 1.4.1 change preview was verified there through the full bridge create, update and delete flows in the browser, including the Chinese interface and the 390-pixel mobile drawer. The 1.4.2 advanced bridge parameters were verified on the same device through RPC and the browser: creation writes every value to UCI and the running bridge, an untouched edit produces no diff, a single-value edit previews only that option, an unconfirmed change restores the previous values when the timer expires, and a UCI-only bridge falls back to its configured values. The port EEE control was verified there as well: enable, disable, no diff when the state already matches, and automatic rollback on timeout; a port whose driver does not support EEE is refused by the backend. The 1.5.0 switch identity, batched port listing, front panel and read-only transceiver diagnostics were verified on a Gemtek W1700K (`mt7530-mmio`, real DSA): the model comes from the device-tree `compatible`, the port list is read in one pass, the front panel has no horizontal overflow at 320, 390 and 1280 pixels, and the transceiver block is hidden when no module reports information. Disabling a DSA port and letting the server-side timer expire restored `/etc/config/network` byte for byte; a confirmed disable stayed in effect and the original state was then restored. That router's `br-lan` carries the management address and both DSA ports are members, so VLAN and bridge-VLAN writes were not performed there; those paths are covered by the `br-vlantest` and synthetic tests. The sbe1v1k board has no DSA switch; DSA verification used the Gemtek W1700K. 1.6.0 adds power-loss protection: an unconfirmed change keeps a marker and a copy of the applied file under `/etc/switch-manager/`, and at boot the `switch-manager` init script (START=19, before network at 20) validates them and restores the backup before netifd starts when the network file still matches the applied copy; if the configuration was changed by other means while the device was off, it only removes the marker. Restore, edited-after-apply, an invalid backup path, a clean boot and the init-script hook are covered in 24.10.8 and 25.12.6 rootfs chroots; an actual power cut was not performed. It also fixes transceiver field parsing (ucode's regex kept whitespace padding in the capture group, so even a real module was reported as having no information), adds parser unit tests, adds a 500 ms in-process discovery cache, and stops waking the poll timer in a hidden tab; the page refreshes once when it becomes visible again. 1.7.0 adds optional RSTP (802.1w) support: the backend detects the `/sbin/bridge-stp` helper and the `ustpd` daemon and reports RSTP as supported only when both are available, otherwise the option stays unavailable in the bridge form. Verified on a Gemtek W1700K: after creating a test bridge through the app RPC with RSTP selected, UCI held `stp '1'` and `stp_proto 'rstp'`, the kernel `stp_state` was 2 (user space), `getBridges` reported `mode: "user"` and `protocol: "rstp"`, and real 802.1w Rapid STP BPDUs (1-second hello) were captured on the veth peer. An unconfirmed change was restored by the server-side timer after 120 seconds and `/etc/config/network` matched the pre-test backup by SHA-256; an explicit confirm kept the RSTP configuration; switching to plain STP produced 802.1d Config BPDUs; an edit to the management bridge `br-lan` was refused with `bridge.management_protected`; after a reboot ustpd started before network, the test bridge still ran RSTP, and no pending marker remained. The test bridge, temporary veth and test-only packages were removed afterwards and `/etc/config/network` was byte-identical to the pre-test file. The RSTP strings were added to the English and Simplified Chinese catalogues and pass the translation check (284 msgids), but the Chinese interface was not inspected on device after building the `.lmo`. 1.8.0 renames the Backup Management tab to Backup & Upgrade and adds a LuCI Update card above Configuration backups: it checks the latest GitHub release through the restricted `/usr/libexec/switch-manager-update` helper, selects the apk or opkg asset and updates the Simplified Chinese language pack when installed, verifies the release asset URL and SHA-256 digest, requires confirmation before a downgrade reinstall, then installs and clears LuCI caches; the overview capability panel is now shown only when an anomaly is detected. Deployed on a Gemtek W1700K (OpenWrt 25.12-SNAPSHOT) with checksum-verified files: the helper `check` returned `OK`, `PM=apk`, `LATEST=1.7.0-r1`, `I18N=1`, and the backend reported version 1.8.0. An actual install from the card was not performed because the latest published release predates this feature; the update flow is covered by stubbed frontend and backend tests. 1.9.0 adds a Delete button after Restore for every manual backup and rollback snapshot in the Configuration backups list on the Backup & Upgrade page: deletion requires confirmation and cannot be undone, the backend only accepts regular files with a valid backup name in the fixed directory (rejecting path traversal, symlinks and non-regular entries) and serializes deletes with the configuration lock, and the automatic rollback snapshot is protected while a change is pending or a boot-guard marker exists. Deployed and verified on a Gemtek W1700K (OpenWrt 25.12-SNAPSHOT): `deleteBackup` is registered, invalid names and missing snapshots return the expected error codes, a temporary manual backup was created and deleted while the existing manual backups and automatic rollback snapshot stayed intact; both English and Simplified Chinese strings pass the translation check, and the backend version is now 1.9.0. 1.9.1 fixes the “Installed version” row still showing the old version after installing a LuCI update: `switch-manager-update` gains a local `installed` action that reads the version live from apk/opkg, `check` and install results also include `INSTALLED`, and the frontend refreshes the card from that value when rendered, after checking and after installing instead of relying only on the static version stamped into JS at install time. The change is covered by frontend and stubbed backend tests; a real-device upgrade has not been run yet. 1.9.2 reworks the LuCI self-update backend and frontend for slow networks and constrained routers: packages are downloaded through the GitHub API release asset ID and the SHA-256 digest is always verified; release metadata requests use tighter timeouts and prefer IPv4; `install-bg`/`reinstall-bg` run a background worker with an atomically written result file and lock handoff, and the standalone `/usr/libexec/switch-manager-update-status` helper reports progress; `apk add` uses `--no-network`; the frontend polls the status helper and gains `worker_lost`/`timeout` error strings; the synchronous `install`/`reinstall` actions remain for older frontends; the rpcd ACL grants exec for the new status helper. The change is covered by frontend and stubbed backend tests plus the i18n check; a real-device upgrade has not been run yet.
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
│   │   ├── ustp.uc
│   │   └── providers.uc  providers/{dsa,ssdk}.uc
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

`ustp` is an optional runtime dependency for RSTP: when it is missing RSTP is shown as unavailable and everything else keeps working. Installing ustp moves bridge STP to the user-space ustpd daemon, so consider its effect on existing bridges.

## Building

GitHub Actions checks JavaScript syntax under `htdocs` on every push, builds the plugin on every push to `main` with the OpenWrt 24.10.8 SDK (`.ipk`) and the 25.12.6 SDK (`.apk`), also produces `luci-i18n-switch-manager-zh-cn`, and creates a release tagged with the package version. See `.github/workflows/build.yml`.

## License

[GPL-3.0-only](LICENSE)
