# Two-package decoupling and capability-driven adaptive collection

> **Status update (v4.x)**: The two-package split (`zora-core` + `luci-theme-zora`) remains. The backend is no longer a Lua stack: `zora-core` is an arch-specific OpenWrt APK (`LUCI_PKGARCH:=$(ARCH_PACKAGES)`) bundling the pure-Rust `zorad` binary and `/etc/init.d/zorad` with zero Lua dependencies; legacy v3 daemons and Lua modules were retired and are cleaned up on install/upgrade. Long-term telemetry uses SQLite WAL (`history.db`; the dedicated `logs.db` crate is implemented with host wiring in progress), while config/rules stay JSON. Frontend `settings`/`overview` modules are split and lazily loaded; an optional standalone UI shell remains planned. The historical text below records the original v3 decision context.

| Field | Value |
|---|---|
| Status | Accepted and implemented |
| Packages | `zora-core`, `luci-theme-zora` |
| Version | `3.1.0` |

Separate `luci-theme-zora`, a standalone theme shell and 14-card dashboard with zero backend compile dependency, from `zora-core`, a single modular OpenWrt backend package with 17 Lua 5.1 modules, capability discovery, SHA-256 verified hot updates, and adaptive telemetry collectors. Backend collectors and dashboard cards expand or contract based on running services. Traffic accounting runs 2-way direct-only when no proxy engine is active and upgrades to 4-way when `honk`, `openclash`, or `singbox` runs, while the `QoS` card activates automatically only when `qosmate` is present.

## Considered options

- Bundling the backend into the theme package was rejected. Coupling them means switching or reinstalling themes risks interrupting firewall tables (`inet zora_block`, `inet zora_limit`, `inet zora_tag`) or watchers (`zora-watch`, `zora-dnslearn`).
- Splitting the backend into six or more small `.apk` packages per feature was rejected because it adds installation, ABI, and dependency overhead for a single operator and router.

## Consequences

- Updating or switching `luci-theme-zora` never triggers `fw4 reload`, `dnsmasq restart`, or `zora-watch` downtime.
- Stopped services generate zero `rpcd` polling overhead and zero empty dashboard cards through `zora.core capabilities` and batched `modules_snapshot`.
- `/etc/zora/version` (`3.1.0`) and `version.lua` coordinate with `/usr/sbin/zora-update` (`updatecheck`, `updateapply`, `updatestatus`) to apply SHA-256 verified hot updates without leaving inconsistent versions across packages.
- All runtime paths and identifiers stay under the `zora` namespace (`/etc/zora/`, `ubus` `zora.core`, `/usr/lib/lua/zora/*.lua`, `inet zora_block`, `inet zora_limit`, `inet zora_tag`, `/usr/sbin/zora-watch`, `/usr/sbin/zora-dnslearn`, `/usr/sbin/zora-autodirect`, `/usr/sbin/zora-update`, `/usr/libexec/zora-realip`, `/www/cgi-bin/zora-upload`, and `/etc/init.d/zora-watch`), with `luci-theme-bootstrap` kept as the Theme Fallback.
