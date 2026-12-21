# Lan Guard static preview

Open `index.html` in a browser — no LuCI, no RPC, no build step. It renders
every tab (Overview, Devices, Traffic, Policy, Feeds, Log, Tags, WireGuard,
Settings) with realistic sample data so the visual design can be reviewed and
screenshotted without a router. `?tab=wg` (or `#wg`) opens a specific tab.

- `style.css` is the app's real stylesheet, extracted verbatim from the
  `STYLE` template in `htdocs/luci-static/resources/languard/common.js`.
  After changing `STYLE`, regenerate it with `node preview/extract-css.mjs`.
- The markup mirrors the DOM the real view builds (same `cb-*` classes, pane
  ids and card structure), hand-written per tab rather than executed from
  `view/languard.js` — the view needs the LuCI runtime, so this is a faithful
  structural copy, not the live rendering path.
- The WireGuard QR code is real: it is rendered in-page by the app's vendored
  `qrcode.js` from the sample client config shown next to it. The sample
  private key is the well-known WireGuard documentation example key, not a
  real credential.
- The WireGuard pane mirrors the full management UI: service controls
  (Start/Stop/Restart + start-on-boot switch), the basic-configuration form
  (listen port, tunnel address, MTU, server public key, regenerate key) and
  the per-device Rename / Allowed IPs actions. Controls are inert here —
  the sample shows the running state (Start disabled, autostart on).

This directory is not part of the deployed package.
