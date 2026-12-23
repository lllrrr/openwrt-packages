# Zero-React Hybrid LuCI Theme Shell with Zero-Build Vanilla JS & Token CSS

- **Status**: Accepted & Implemented
- **Package**: `luci-theme-zora`

Build `luci-theme-zora` as a hybrid OpenWrt 25.12 LuCI theme using native `ucode` templates (`header.ut`, `footer.ut`, `sysauth.ut`), a single token-driven stylesheet (`cascade.css` supporting **Soft-Frost Light** and **Obsidian Glass Dark** modes), pure Vanilla JS LuCI `baseclass` AMD modules (`menu-zora.js`, `view/zora/overview.js`, `zora/*.js`), and zero-CDN inline SVG visualizations (real-time waveform, world proxy map, device timeline, and QR codes).

## Considered Options

- **React 19 + Vite + Tailwind CSS v4 + TypeScript WebGL2 glass engine**: Rejected because build pipelines, Node/Vite toolchains, and WebGL shader overhead add unnecessary complexity, GPU/battery cost, and awkward DOM coexistence with LuCI's `cbi.js` and `L.ui` lifecycle.
- **Standalone SPA (such as OUI)**: Rejected because it breaks stock LuCI pages, third-party `luci-app-*` plugins, and `zora-realip` reverse-proxy login tracking.
- **Zero-build LuCI `ucode` + Token CSS + Vanilla JS `baseclass` AMD**: Chosen for zero build step, instant deployment via `scp` or `.apk`, native `L.rpc` / `L.poll` integration, and seamless coexistence with every stock OpenWrt CBI view.

## Consequences

- **Zero build dependencies**: Every CSS, JS, and `.ut` file runs directly on the router as authored; CI and local deployments require no `npm`, `vite`, or bundler step.
- **Dual-mode Tactile Glass**: `header.ut` resolves `zora_theme_pref` (`auto` / `light` / `dark`) before first paint (`data-zora-mode`), driving CSS custom properties in `cascade.css` for both Soft-Frost Light and Obsidian Glass Dark without FOUC.
- **Zero-CDN self-contained visualizations**: All charts (`live_chart.js`), geo-topology maps (`proxy_map.js`), timelines (`device_timeline.js`), and WireGuard QR codes (`qrcode.js`) render crisp inline SVGs offline on LAN-only routers.
- **Native Escape Hatch**: Stock OpenWrt views and third-party plugins run unmodified inside the Zora Topbar & Command Palette shell, while `luci-theme-bootstrap` remains available at any time.
