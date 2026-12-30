# Zora domain glossary

Core domain terms for `zora`, a decoupled OpenWrt router console that separates the zero-build visual shell (`luci-theme-zora`) from the pure-Rust `zorad` backend (`zora-core` + workspace crates).

## Terms

### Theme shell

The standalone LuCI `ucode`, CSS, and Vanilla JS frame, navigation, and styling layer of the console. It installs and updates independently of any backend capability and has no build step.

Avoid calling it a plugin UI or monolithic frontend.

### Topbar and command palette

The top navigation bar that holds route links, Light and Dark Themes toggles (`auto`, `light`, `dark`), live `zh` and `en` language switching via `zora/i18n.js`, the full LuCI system menu launcher, and the `K` keyboard command palette across Zora tabs and OpenWrt routes.

Avoid floating docks, fixed sidebars, or stacked duplicate headers.

### Dashboard grid

The 12-column responsive dashboard canvas containing 14 cards (`Clients`, `Gateway`, `Real-Time`, `Topology`, `Activity`, `History`, `Latency`, `Apps`, `Flows`, `Direct`, `Security`, `Domains`, `Curfew`, and `QoS`), with 13 visible by default across 6 rows. Operators can reorder cards, resize spans (`4`, `6`, `8`, `12`) and heights (`1`, `2`, `3`), and toggle visibility in edit mode.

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

The in-process `zorad` scheduler (`scheduler/runner.rs`, `honk_poll.rs`, `appstats.rs`, `presence.rs`, `maintenance.rs`) plus batched `modules_snapshot` and `zora-core` proxy adapters. It expands or contracts based on running capabilities: 2-way direct accounting when no proxy engine is active, upgrading to 4-way accounting when `honk`, `openclash`, or `singbox` is running.

Avoid unconditional polling or fixed data sources.

### 4-way traffic

Traffic accounting split by path (`direct` or `proxy`) and direction (`down` or `up`). It reconciles direct conntrack flows with proxy engine APIs (`honk`, `openclash`, `singbox`) without double-counting, joining honk native and Clash feeds on the four-tuple `srcIP:srcPort|dstIP:dstPort`.

Avoid direct-only totals or single-axis counters.

### Presence transition

A transition-only online or offline event recorded by the `zorad` scheduler (`scheduler/presence.rs`) during 15-second neighbor/traffic sampling. Hot state lives in `/tmp/zora-presence.json` with periodic flash checkpoints. The `Activity` card renders these events across `1s`, `1m`, `5m`, `15m`, and `1h` buckets without polling jitter or flash wear.

Avoid raw polling logs.

### StorageTier

Adaptive storage policy chosen from total RAM and free flash: `tiny` (`<384 MB RAM` or `<32 MB free`), `balanced` (`<1 GB RAM` or `<256 MB free`), and `archive` (`>=1 GB RAM` and `>=256 MB free`). `tiny` keeps high-churn logs on tmpfs and reduces retention/ring caps; `archive` enables longer history and optional timeslice archive retention. The active tier is reported by `capabilities` / `storagestatus` and can be calibrated from Settings → System.

Avoid fixed storage assumptions on low-RAM or small-flash routers.

### history.db

SQLite WAL long-term telemetry database (`<state_dir>/history.db`, optional validated external `history_db_path`) storing 1m/1h/1d traffic, app hourly/daily aggregates, ledger and presence history. `sqlite_only` gates SQLite-only history while config and rules stay JSON. Writes are batched on 900s checkpoints and graceful shutdown; `--read-only` never creates or modifies it.

Avoid treating config/rules as database rows or writing history on the live hot path.

### logs.db

Dedicated high-churn SQLite WAL database crate (`zora-logs-db`) isolating `dns_log`, `flow_log`, `evlog` bounded rings and gzip-compressed `timeslice_blobs` from the long-term `history.db`. Tier-aware path: `tiny` keeps `/tmp/zora-logs.db` on tmpfs; `balanced`/`archive` place it beside `history.db`. Crate is implemented and tested; host wiring into `zorad` is in progress.

Avoid mixing high-churn logs into `history.db` or silently claiming wiring that is not present.

### ZoraModule (L1 / L2 + fixed broker)

The v4 module SDK (`zora-module`, example `zora-module-example`): L1 modules run in-process via the Rust `ZoraModule` trait; L2 modules run as low-privilege processes over Unix domain sockets with `SO_PEERCRED`, `openat2` path confinement, strict manifest validation, optional Ed25519 verification, atomic install/rollback and supervisor restart backoff. Modules never register host RPCs; the fixed broker methods are `module_list`, `module_status`, `module_read`, `module_write`, `module_manage`, with CSP-sandboxed UI bridged via `postMessage`. Host broker route wiring is planned/in progress; see `docs/module-sdk.md` and `docs/openapi-v4.yaml` (`x-status: planned`).

Avoid module-specific host RPCs or exposing host secrets to module UIs.

### DeviceId and IdentityMode

Opaque stable device identity (`dev_<32 lowercase hex>`) and effective keying mode (`mac` or `ip`) from `zora-device-id`. Docker bridge `02:42:*` addresses and detected shared MACs (AP/repeater) default to `IdentityMode::Ip`; normal private Wi-Fi locally-administered addresses stay MAC-keyed unless detected shared or explicitly pinned. IPv6 privacy addresses correlate into one device; merges are reversible with exact undo and nftables emission returns one match expression per L3 family. Crate is implemented; host RPC/UI wiring is in progress.

Avoid raw MAC/IP foreign keys, irreversible merges, or emitting conflicting nftables match expressions.

### ctnetlink and flow offloading

Pure-Rust Netlink conntrack collector (`zora-ctnetlink`) parsing `nfnetlink`/`ctnetlink` messages into delta-accounted flows with monotonic timestamps, `NLM_F_DUMP_INTR` handling and flow-offload detection. Both software `nft flowtable` and hardware offload can bypass TC/TCX after the first packet, so offloaded traffic must be detected and reconciled with conntrack counters rather than trusting TCX alone. Crate is implemented; host integration is in progress.

Avoid assuming TCX sees every byte when flow offloading is active.

### Opportunistic WS vs permanent `/ubus`

LuCI frontend transport rule: all RPC reads and writes stay permanently on `/ubus`; WebSocket is strictly the real `zora-api` telemetry stream, enabled only by explicit opt-in. It authenticates with a single-use ticket or first-frame `auth` and must receive `auth_ok` before being considered active; telemetry frames are `full` or RFC 7396 `delta` (with `resync`/`subscribe` control), and auth failure/close `4001` latches permanent `/ubus` fallback. Stock LuCI pages never probe an implicit WS endpoint.

Avoid inventing WS RPC transport, retrying writes over WS, or probing WS on stock LuCI pages.

### Hot update

The in-place upgrade mechanism driven by `/usr/sbin/zora-update` and exposed via `ubus` methods `updatecheck`, `updateapply`, and `updatestatus`. It reads the installed release from `/etc/zora/version` (currently `4.5.1`), verifies every downloaded archive/payload against its SHA-256 digest, validates the target-arch `zorad --version` before atomic replacement, preserves `/etc/zora/*.json`, and never restarts `fw4` or `dnsmasq`.

Avoid unverified overwrites or version drift across files.

### Theme fallback

The preserved stock `luci-theme-bootstrap` shell kept installed and selectable from the UI or UCI (`luci.main.mediaurlbase`). An operator can always recover from a broken visual change without SSH access.

Avoid single-theme lock-in.
