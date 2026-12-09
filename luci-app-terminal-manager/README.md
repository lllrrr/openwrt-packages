# LuCI Terminal Manager r12

Recovered from the r11 installed IPK payload and updated for device identity merging.

## r12 changes
- Adds the missing `callMergeProfiles` frontend RPC declaration used by the identity-candidate confirmation UI.
- Makes profile merge persistence transactional: in-memory profile state changes only after the merged JSON has been written successfully.
- Retains the target device ID and curated name/type; combines unique valid MAC addresses and fills empty optional notes, room and IPv4 fields from the source.
- Removes merged MACs from the ignored-MAC set.
- Package release 12. Browser JS and SVG assets are installed with `INSTALL_DATA` (0644); directories use standard 0755 installation permissions.
- Refines Huawei SVG center spacing while preserving a square viewBox.

## Data safety
Existing `/etc/terminal-manager/devices.json`, history, ignored MAC list and ID sequence are retained. Merge does not delete or rewrite per-MAC history records; they remain associated with their original MAC addresses.

## Install
`opkg install luci-app-terminal-manager_1.0.0-12_all.ipk`

## Device speed limits (r13)

Per-profile upload and download shaping is configured in Mbps and follows every MAC linked to the profile. Runtime requires `tc`, `ip`, IFB, HTB, ingress redirect (`mirred`) and flower classifier support. The LuCI page reports rule installation status. A value of 0 means unlimited in that direction.

## Release 1.0.0-14
- Huawei device mark now uses the Simple Icons Huawei eight-petal emblem rasterized to PNG to avoid SVG clipping/scaling artifacts.
- Added a prominent "设备限速设置" entry in the device-profile heading; opening it also expands the profile list.
- Per-profile limit controls are visible on each profile card without first opening the card details.
