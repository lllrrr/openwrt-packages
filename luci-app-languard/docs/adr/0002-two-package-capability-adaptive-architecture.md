# Two-Package Decoupling and Capability-Driven Adaptive Collection

- **Status**: Accepted & Implemented
- **Packages**: `zora-core` + `luci-theme-zora`

Separate `luci-theme-zora` (a standalone theme shell and Bento workspace with zero backend compile dependency) from `zora-core` (a single modular OpenWrt backend package with 16 Lua 5.1 modules, capability discovery, and adaptive telemetry collectors). Backend Adaptive Collectors and Dashboard Widgets dynamically expand or contract based on running services—for example, traffic accounting runs 2-Way Direct-only when no proxy engine is active and upgrades to 4-Way when `honk`, `openclash`, or `singbox` is running, while the `qos` Bento card unlocks automatically only when `qosmate` is present.

## Considered Options

- **Bundling backend into the theme package**: Rejected because theme lock-in means switching or reinstalling themes risks interrupting firewall rules (`inet zora_block`, `inet zora_limit`, `inet zora_tag`) or watchers (`zora-watch`, `zora-dnslearn`).
- **Splitting into 6+ tiny `.apk` packages per feature**: Rejected due to unnecessary installation, ABI, and dependency friction for a single operator and router.

## Consequences

- **Non-disruptive UI updates**: Updating or switching `luci-theme-zora` never triggers `fw4 reload`, `dnsmasq restart`, or `zora-watch` downtime.
- **Zero wasted polling**: Stopped services generate zero `rpcd` polling overhead and zero empty dashboard cards via `zora.core capabilities` and batched `modules_snapshot`.
- **Completed Zora boundary**: All runtime paths and identifiers live cleanly under the `zora` namespace (`/etc/zora/`, `ubus` `zora.core`, `/usr/lib/lua/zora/*.lua`, `inet zora_block` / `inet zora_limit` / `inet zora_tag`, `/usr/sbin/zora-watch`, `/usr/sbin/zora-dnslearn`, `/usr/sbin/zora-autodirect`, `/usr/libexec/zora-realip`, `/www/cgi-bin/zora-upload`, and `/etc/init.d/zora-watch`), with `luci-theme-bootstrap` preserved as the Escape Hatch.
