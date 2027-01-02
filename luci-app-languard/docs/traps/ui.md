# UI & Frontend Traps (`luci-theme-zora`)

Read this before editing `luci-theme-zora/` (`cascade.css`, `menu-zora.js`, `widgets.js`, `settings/*.js`, `overview/*.js`, `rpcd` ACLs).

## Traps that have already bitten

| Trap | Symptom | Rule |
|---|---|---|
| Custom select portal closes parent popovers | Clicking an option inside `<select class="zora-select">` inside a floating popover closes the whole popover | `menu-zora.js` mounts `.zora-cselect-menu` on `document.body`; every popover's capture-phase `onDocClick` must ignore `ev.target.closest('.zora-cselect-menu')`, and `onKeyDown` should ignore `Escape` while `.zora-cselect-menu.is-open` exists |
| List divider renders heavy `1px` or stays visible on hover | Row separators look thick/harsh compared to sibling lists | Register new row classes in the universal hairline & Retina `0.5px` blocks in `cascade.css` (`opacity: 0.45` inset gradient) instead of writing a standalone `1px` `::after`. Add `:hover::after` / `:has(+ ...:hover)::after` when hover-hiding is expected (currently `.zora-ep-row`, `.zora-dh-item`, `.zora-gc-card` hide top+bottom; `.zora-lf-row` hides bottom; others use calm static `0.5px`) |
| Icon / `+` button looks off-center or toggle row jitters | Glyph `+`/`-` shifts vertically; revealing inline inputs pushes rows below | Use `display: block` inline SVG inside a flex-centered fixed-size button (not text glyphs), and keep uniform control height across toggleable form rows |
| New RPC fails with `-32002 Access denied` in LuCI | `ubus call` works over SSH, UI fails | Add new RPCs to **both** `luci-theme-zora/root/usr/share/rpcd/acl.d/luci-theme-zora.json` and `root/usr/share/rpcd/acl.d/zora-core.json`, deploy with `chmod 644`, and run `/etc/init.d/rpcd reload` |
| Right-edge popover clips controls | Popover anchored to `rect.left` on a right-side row button clips against viewport edge | Right-align right-side row popovers to `rect.right - mw` (clamped inside `[pad, vw - mw - pad]`) with `--zora-pop-origin` set to `right` |
| Wide `>512px` `backdrop-filter` vertical seams | Chromium DirectComposition splits wide bars (`.zora-topbar::before`, `.bento-edit-toolbar`) into `512px` GPU tiles, showing sharp vertical seams during transitions | Disable live `backdrop-filter` on wide bars at `@media (min-width: 521px)` (use `--rail-bg` + specular sheen in Solid, pre-blurred `--zora-frosted-bg` with 2-layer `--rail-fill` and `transform: none` in photo wallpaper); keep live `--rail-backdrop` only on compact `<512px` bars (`.zora-bottom-dock`, `.zora-dirty-bar`) |

## Frontend architecture & invariants

- Zero-build theme shell in `ucode/template/themes/zora/{header,footer,sysauth}.ut` and flat Light/Dark token CSS in `htdocs/luci-static/zora/{cascade.css,logo.svg}`.
- Vanilla JS LuCI `baseclass` modules under `htdocs/luci-static/resources/`: `menu-zora.js`, split `view/zora/overview.js` + `zora/overview/{bento,format,time_slice,trend_drawer,icon_picker,inspector,inspector_apps,inspector_endpoints,inspector_flows_history}.js`, and `zora/settings.js` + **9 lazily loaded Settings tabs** `zora/settings/{appearance,guard,feeds,qos,wg,notify,modules,system,logs}.js` via `L.require('zora.settings.<tab>')`.
- All RPC reads/writes stay permanently on LuCI `/ubus` (`zora/rpc.js`). WebSocket is strictly the real `zora-api` telemetry stream, explicitly opted in (`window.__ZORA_WS_URL` or standalone token/ticket), requires `auth_ok`, handles full/delta RFC 7396 snapshots, and latches permanent `/ubus` fallback on 4001/auth failure. Stock LuCI pages never probe an implicit WS endpoint.
- Card titles use short 1-word English labels (`Clients`, `Gateway`, `Real-Time`, `Topology`, `Activity`, `History`, `Latency`, `Apps`, `Flows`, `Direct`, `Security`, `Domains`, `Curfew`, `QoS`) and concise Chinese labels switched live by `zora/i18n.js`, persisted in `localStorage` and `/etc/zora/ui_prefs.json`.
- `luci-theme-bootstrap` remains installed as the Theme Fallback. `docs/openapi-v4.yaml` is the canonical External Panel API contract (OpenAPI 3.1.0, 9 live routes, drift-checked by `test/check_openapi.mjs`).
