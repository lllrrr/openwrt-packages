# Zora domain glossary

Core domain terms for `zora`, a decoupled OpenWrt router console that separates the zero-build visual shell (`luci-theme-zora`) from the capability-adaptive backend (`zora-core`).

## Terms

### Theme shell

The standalone LuCI `ucode`, CSS, and Vanilla JS frame, navigation, and styling layer of the console. It installs and updates independently of any backend capability.

Avoid calling it a plugin UI or monolithic frontend.

### Topbar and command palette

The top navigation bar that holds route links, Light and Dark Themes toggles (`auto`, `light`, `dark`), live `zh` and `en` language switching via `zora/i18n.js`, the full LuCI system menu launcher, and the `K` keyboard command palette across Zora tabs and OpenWrt routes.

Avoid floating docks, fixed sidebars, or stacked duplicate headers.

### Dashboard grid

The 12-column responsive dashboard canvas containing 14 cards (`Clients`, `Gateway`, `Real-Time`, `Topology`, `Activity`, `History`, `Latency`, `Apps`, `Flows`, `Direct`, `Security`, `Domains`, `Groups`, and `QoS`), with 13 visible by default across 6 rows. Operators can reorder cards, resize spans (`4`, `6`, `8`, `12`) and heights (`1`, `2`, `3`), and toggle visibility in edit mode.

Avoid hardcoded tables or fixed page layouts.

### Capability

An optional router service (`proxy`, `qosmate`, `wg`, `dnsmasq`, `geodb`) discovered at runtime. Its active state controls both backend metric collection and whether dependent cards appear in the grid.

Avoid hardcoded feature assumptions or mandatory plugin dependencies.

### Card

A self-contained, resizable dashboard unit backed by one or more active capabilities and individually toggleable by the operator.

Avoid static blocks or non-configurable panels.

### Dashboard layout

The router-persisted order, width, height, and visibility of all 14 cards, synchronized across operator devices via `zora.core` (`prefsset` and `prefsget`) in `/etc/zora/ui_prefs.json`.

Avoid browser-only layout storage.

### Theme and language profile

The live visual and locale settings of the theme shell, covering Light and Dark Themes (`auto`, `light`, `dark`), polling cadence, and `zh` or `en` language selection (`zora/i18n.js`). Changes apply without page reload and persist in `localStorage` and `/etc/zora/ui_prefs.json`.

Avoid static skins or hard-coded single-locale strings.

### Adaptive collector

A backend telemetry pipeline (`zora-watch`, `modules_snapshot`, and `proxy.lua`) that expands or contracts based on running capabilities. It runs 2-way direct accounting when no proxy engine is active and upgrades to 4-way accounting when `honk`, `openclash`, or `singbox` is running.

Avoid unconditional polling or fixed data sources.

### 4-way traffic

Traffic accounting split by path (`direct` or `proxy`) and direction (`down` or `up`). It reconciles `/proc/net/nf_conntrack` direct flows with proxy engine APIs (`honk`, `openclash`, `singbox`) without double-counting.

Avoid direct-only totals or single-axis counters.

### Presence transition

A transition-only online or offline event recorded by `presence.lua` during 15-second ARP/NUD and traffic sampling. The `Activity` card renders these events across `1s`, `1m`, `5m`, `15m`, and `1h` buckets without polling jitter or flash wear.

Avoid raw polling logs.

### Hot update

The in-place upgrade mechanism driven by `/usr/sbin/zora-update` and exposed via `ubus` methods `updatecheck`, `updateapply`, and `updatestatus`. It reads the installed release from `/etc/zora/version` (`3.1.0`) and verifies every downloaded payload against its SHA-256 digest before replacing files.

Avoid unverified overwrites or version drift across files.

### Theme fallback

The preserved stock `luci-theme-bootstrap` shell kept installed and selectable from the UI or UCI (`luci.main.mediaurlbase`). An operator can always recover from a broken visual change without SSH access.

Avoid single-theme lock-in.
