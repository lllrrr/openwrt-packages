# Zero-React hybrid LuCI theme shell with zero-build JS and token CSS

> **Status update (v4.x)**: The zero-build LuCI theme shell remains implemented and zero-React. The backend has retired the v3 Lua runtime; `zora-core` is now an arch-specific OpenWrt APK bundling the pure-Rust `zorad` daemon with zero Lua dependencies. The frontend evolved with split `zora/overview/*` modules, lazily loaded `zora/settings/*` tab modules, and explicit-opt-in WebSocket telemetry while all RPCs stay permanently on `/ubus`. A standalone SPA/UI shell remains optional and planned. The historical text below records the original v3 decision context.

| Field | Value |
|---|---|
| Status | Accepted and implemented |
| Package | `luci-theme-zora` |
| Version | `3.1.0` |

Build `luci-theme-zora` as a hybrid OpenWrt 25.12 LuCI theme using native `ucode` templates (`header.ut`, `footer.ut`, `sysauth.ut`), a single token-driven flat stylesheet (`cascade.css` supporting Light and Dark Themes), Vanilla JS LuCI `baseclass` AMD modules (`menu-zora.js`, `view/zora/overview.js`, `zora/*.js`), live `zh` and `en` localization (`zora/i18n.js`), and offline inline SVG charts and maps.

## Considered options

- React 19, Vite, Tailwind CSS v4, and a TypeScript WebGL2 engine were rejected. Build pipelines, Node toolchains, and WebGL shader overhead add complexity, GPU cost, and DOM conflicts with LuCI's `cbi.js` and `L.ui` lifecycle.
- A standalone SPA such as OUI was rejected because it breaks stock LuCI pages, third-party `luci-app-*` plugins, and `zora-realip` reverse-proxy login tracking.
- Zero-build LuCI `ucode`, token CSS, and Vanilla JS `baseclass` AMD modules were chosen. This stack needs no build step, deploys directly via `scp` or `.apk`, uses native `L.rpc` and `L.poll`, and coexists with stock OpenWrt CBI views.

## Consequences

- Every CSS, JS, and `.ut` file runs directly on the router as authored, so CI and local deployments need no `npm`, `vite`, or bundler step.
- `header.ut` resolves `zora_theme_pref` (`auto`, `light`, `dark`) before first paint via `data-zora-mode` and drives CSS custom properties in `cascade.css` for Light and Dark Themes with no flash of unstyled content.
- `zora/i18n.js` switches all 14 card titles (`Clients`, `Gateway`, `Real-Time`, `Topology`, `Activity`, `History`, `Latency`, `Apps`, `Flows`, `Direct`, `Security`, `Domains`, `Curfew`, `QoS`) and controls between `zh` and `en` at runtime and persists the choice in `localStorage` and `/etc/zora/ui_prefs.json`.
- All charts (`live_chart.js`), world topology maps (`proxy_map.js`), timelines (`device_timeline.js`), and WireGuard QR codes (`qrcode.js`) render inline SVGs offline on LAN-only routers.
- Stock OpenWrt views and third-party plugins run unmodified inside the Zora topbar and command palette shell, while `luci-theme-bootstrap` stays installed as the Theme Fallback.
