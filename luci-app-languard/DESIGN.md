# Zora Design System (`DESIGN.md`)

Single source of truth for Zora's visual language, dual-material surface adaptation, component contracts, typography, copy hygiene, and motion micro-interactions across `luci-theme-zora/`. Read alongside [docs/traps/ui.md](docs/traps/ui.md) before editing UI, CSS, components, copy, or animations.

---

## 1. Design Philosophy — Material-First, Minimal Color Pollution

Hierarchy comes from **surface depth, specular top/bottom rim light, and material luster** — never from large colored fills or noisy borders.

### Color Discipline

| Channel | Tokens | Strict Role | Forbidden |
|---|---|---|---|
| **Brand Accent** | `--accent`, `--accent-bright`, `--accent-rgb`, `--accent-soft`, `--accent-glow` | **Active interactive controls only**: enabled switches, selected toggle/filter pills, primary CTA buttons, active tabs/segments, focus rings. | Turning enabled controls or active toggles green (`--ok`); tinting static containers. |
| **Semantic Status** | `--ok`, `--warn`, `--danger` (`*-soft` only for subtle hover/dot halos) | **Passive telemetry, health, route, or destructive warnings only** — rendered via luminous pinpoint dots (`5px` in `.z-status`, `7px` in `.z-banner`), icons, or compact text. | Full-box colored background floods (e.g. warning/info/error banners stay neutral frosted material). |
| **Traffic Series** | `--direct-down`, `--proxy-down`, `--direct-up`, `--proxy-up`, `--wg-color` | 4-way throughput charts, timelines, and tunnel legends (calibrated per `data-zora-palette`). | Reusing chart hues for generic UI badges or controls. |
| **DSCP Priority Tiers** | `.badge-pill.is-dscp-*` (`--ok`, `--accent`, `--ink-muted`, `--warn`, `rgba(148, 163, 184, 0.10)`) | **5-tier QoS DSCP priority pills** (`EF/CS5`, `CS4/AF41`, `CS0`, `AF11/CS2`, `CS1`) in QoS & Apps views so priority tiers stay scannable at a glance alongside the HFSC/CAKE tier bar. | Flattening DSCP priority tags into neutral `.z-tag` pills or reusing tier tints for generic metadata. |

---

## 2. Dual-Material & Theme Matrix (`2 × 2 × 2`)

Every component must render natively across the full matrix of **Surface × Mode × Wallpaper** plus OS accessibility preferences.

### Surface Modes (`data-zora-surface`)

| Axis | `data-zora-surface="flat"` (Warm Paper / 纸感哑光, default) | `data-zora-surface="liquid"` (Liquid Glass / 液态玻璃) |
|---|---|---|
| **Canvas (`--canvas-bg`)** | Light `#F5F2EB` · Dark `#181614` | Light `#ECEFF5` · Dark `#0C0E11` (achromatic, zero hue tint) |
| **Material Character** | Matte daylight/charcoal paper sheen (`paper-light.png` / `paper-dark.png` woven grain), warm-tinted hairlines. | Optical crystal glass, Fresnel top/bottom specular rims (`--rim-top`, `--rim-bottom`), `--pill-sheen` vertical luster, dual bevel `--btn-ghost-shadow`. |
| **Top-Level Card Radius** | `16px` (`solid`) · `24px` (`bing`/`custom`) | `20px` (`solid`) · `24px` (`bing`/`custom`) |

### Orthogonal Axes

- **Color Mode**: `html[data-zora-mode="light"]` | `html[data-zora-mode="dark"]` (honor legacy `html[data-darkmode="true"]` selector parity).
- **Wallpaper**: `data-zora-wallpaper="solid"` | `"bing"` | `"custom"`. On fine-pointer desktops over photo wallpapers, `data-zora-frosted="1"` paints pre-blurred `--zora-frosted-bg` with `backdrop-filter: none !important` on persistent static cards and tab rails to eliminate Chromium DirectComposition tile seams.
- **Accessibility Media Queries** (mandatory overrides in `cascade.css`):
  - `@media (prefers-reduced-transparency: reduce)` — opaque solid surfaces, `--card-backdrop: none`, `--rail-backdrop: none`, `backdrop-filter: none !important`, crisp `1px solid var(--hairline-strong)` edges.
  - `@media (prefers-contrast: more)` — higher-contrast ink (`--ink-secondary`, `--ink-muted`) and strengthened borders (`--card-border`, `--rail-border`, `--overlay-border`); disable `0.5px` Retina border thinning.
  - `@media (prefers-reduced-motion: reduce)` — collapses CSS transitions/animations and short-circuits JS motion (`dom.prefersReducedMotion()`).

### Hard Material Invariants

1. **Token-only surfaces**: Bind every fill, rim, shadow, and sheen strictly to CSS tokens (`--surface-pure`, `--surface-recessed`, `--surface-recessed-hover`, `--surface-well`, `--well-shadow`, `--btn-ghost-*`, `--pill-sheen`, `--rim-top`, `--rim-bottom`, `--hairline`, `--hairline-strong`). Never hardcode `rgba(255,255,255,…)` or hex fills in component rules.
2. **No nested live `backdrop-filter`**: Never apply live `backdrop-filter` inside cards, drawers, or modals (prevents Chromium DirectComposition compositing glitches and preserves `data-zora-frosted="1"` compatibility). Live blur is restricted to top-level floating chrome (`.zora-topbar`, `.zora-bottom-dock`, `.glass-overlay-panel`, `.zora-dirty-bar`, `.zora-tooltip`).
3. **Zero forbidden CSS compositing constructs** (enforced by `test/pbt_js.mjs` `P6.6b` / `P6.6c`):
   - **Never** use `mask-composite` or `-webkit-mask-composite`.
   - **Never** use permanent `animation-fill-mode: both` (leaves transform Backdrop Roots that break ancestor `backdrop-filter`).
4. **Zero undefined tokens**: Never reference non-existent tokens. Banned names include `--ink-tertiary`, `--border-subtle`, `--surface-raised`, `--surface-panel`, and `--glass-bg`.

---

## 3. Typography & Copy Hygiene

### 7-Tier Font-Size Scale

| Token | Size | Usage |
|---|---|---|
| `--fs-page` | `20px` | Page headings |
| `--fs-drawer` | `16px` | Drawer & modal titles |
| `--fs-title` | `14px` | Card titles, section headers |
| `--fs-base` | `13px` | Primary body text, inputs, standard buttons, list labels |
| `--fs-sm` | `12px` | Secondary labels, compact controls (`is-sm`/`is-xs`), descriptions |
| `--fs-xs` (alias `--fs-micro`) | `11px` | Removable chips (`.z-chip`), chart ticks, timestamps, micro-hints |
| `--fs-pill` | `10px` | Status capsules (`.z-status`), static metadata tags (`.z-tag`), DSCP/status badges (`.badge-pill`) inside `20px` containers (~4.5px top/bottom breathing room) |

- **Banned off-scale sizes**: `9.5px`, `10.5px`, `11.5px`, `12.5px`, `13.5px`, `14.5px`. Always bind to one of the 7 scale tokens.

### 3-Tier Font-Weight & 3-Tier Text Ink

- **Weights**: `400` Regular (`--fw-regular`) · `500` Medium (`--fw-medium`) · `600` Semibold (`--fw-semibold`). **Ban fractional weights** (`450`, `550`, `650`).
- **Ink**: `--ink-primary` (titles, values, active text) · `--ink-secondary` (descriptions, labels) · `--ink-muted` (placeholders, timestamps, disabled/secondary metadata).
- **Numeric & Code**: Apply `.tabular` (`font-variant-numeric: tabular-nums`) to all live counters, rates, latencies, percentages, and timestamps; apply `.mono` (`--font-mono` + `tabular-nums`) to IPs, MACs, CIDRs, domains, ports, hashes, and CLI snippets.

### Copy Rules

- **Zero literal `+ ` prefixes** on buttons or menu items: write `添加域名` / `Add Domain`, `新建应用组` / `New Group` — never `+ 添加域名` or `+ New Group`. Pair with a crisp `14px` inline SVG icon when an icon is warranted.
- **Ellipsis**: Always use Unicode `…` (`U+2026`), never ASCII `...`.
- **Metadata separator**: Always use spaced middot ` · ` (`U+00B7`) to concatenate inline metadata items.
- **Terminal punctuation**: Omit trailing periods (`.` / `。`) on short card subtitles, descriptions, and single-line hints.

---

## 4. 5 Core Atomic Primitives (Shape = Semantics)

Users should recognize whether an element is **status**, **static metadata**, **removable item**, **filter toggle**, or **action button** from silhouette and material alone.

| # | Primitive | Class(es) | Radius | Height | Font | Material & Interaction |
|---|---|---|---|---|---|---|
| **①** | **Status Indicator** | `.z-status` + `.z-status-dot` | `999px` | `20px` | `10px` (`--fs-pill`) / `600` | Neutral frosted capsule (`--surface-recessed` + uniform 360° `1px solid var(--hairline)` border, `box-shadow: none` so recessed 20px capsules stay optically centered with zero top-heavy illusion, `padding: 0 8.5px`) + crisp `5px` luminous semantic dot (`0 0 3.5px` glow; `.is-ok`, `.is-accent`, `.is-warn`, `.is-danger`, `.is-muted`). **Non-interactive.** |
| **②** | **Static Metadata Tag** | `.z-tag`, `.z-tag.is-app` | `6px` | `20px` | `10px` (`--fs-pill`) / `500` | Flat `--surface-recessed`, borderless, `padding: 0 7.5px`, `--ink-secondary`. Neutral gray only — never competes with status or buttons. **Non-interactive.** |
| **③** | **Removable Chip** | `.z-chip`, `.z-chip.is-grp` | `8px` | `24px` | `11px` (`--fs-xs`) / `500` | `padding: 0 9px`, includes `.zora-chip-x` close button. Single item: calm matte `--surface-recessed` + `--hairline`. App Group (`.is-grp`): elevated optical-sheen glass (`--btn-ghost-bg`, `--pill-sheen`, `--btn-ghost-border`, `--btn-ghost-shadow`) + `12px` neutral layers SVG icon + muted count — **zero color flood**. |
| **④** | **Filter / Toggle Pill** | `.z-pill-toggle` / `.micro-pill` (toggle) | `999px` | `28px` / `24px` | `12px` / `400`–`500` | Interactive filter or state toggle. Active state uses `--accent` tinted glass (never green for generic toggles). |
| **⑤** | **Action Button** | `.btn-tactile`, `.btn-ghost` | `999px` | `34px` / `28px` / `24px` | `13px` / `12px` | Strict 6 semantic roles & 3 heights (below). **Never use `.micro-pill` as a CTA button.** |

- **Static App Tag (`.z-tag.is-app`)**: `6px` flat neutral tag (`padding: 0 7.5px 0 4px; gap: 5px; max-width: 152px`) + `13px` micro app icon for static read-only app references, placed at the trailing end of flow metadata rows to preserve left-edge protocol/IP alignment (clickable app drill-downs use `btn-ghost is-xs`).

### Optical Vertical Centering (`text-box-trim`) Contract

- Apply `text-box: trim-both cap alphabetic` to `.z-status`, `.z-status > span:not(.z-status-dot)`, `.z-tag` (and `.z-tag > span`), `.badge-pill` / `.status-pill` (`10px`, `padding: 0 8px`), and `.z-chip` (and `.z-chip > span`) so asymmetric top leading in `Segoe UI`, `SF Pro`, and `PingFang SC` is trimmed away and glyphs optically center identically to geometric dots (`.z-status-dot`).
- **Zero descender clipping**: On `.z-status > span:not(.z-status-dot)` (which carries `overflow: hidden; text-overflow: ellipsis` for tight headers), pair `text-box: trim-both cap alphabetic` with symmetric `padding-block: 2.5px` so Latin descenders (`g, y, p, q, j`) never clip. On `20px` outer containers (`.z-status`, `.z-tag`, `.badge-pill`), ~5px of vertical clearance separates the trimmed `10px` cap-height from the container edges, so `overflow: hidden` on the outer box cannot clip descenders.

### Action Button Roles (`.btn-tactile` / `.btn-ghost`)

1. **Primary CTA**: `.btn-tactile.is-primary` — highest-priority commit/save/create action (`--gem-primary-*`, white ink, `600` weight).
2. **Secondary Action**: `.btn-tactile` — raised tactile pill for prominent non-primary actions.
3. **Ghost / Cancel / Utility**: `.btn-ghost` — default neutral pill for cancel, secondary toolbar actions, and dismiss.
4. **Danger (Row / Inline)**: `.btn-ghost.is-danger-txt` or `.btn-tactile.is-danger-soft` — destructive row trigger without screaming solid red.
5. **Danger (Confirm Modal)**: `.btn-tactile.is-danger` — solid crimson confirmation inside destructive confirm dialogs only.
6. **Navigation / Jump**: `.btn-ghost.is-xs` or quiet accent link (`.btn-ghost.is-bare.is-accent-txt`) with a consistent directional chevron/arrow SVG cue.

### Action Button Sizing

- **Text buttons (strict 3 heights)**:
  - **Form / Standard (`34px`, `--ctrl-h-md`)**: default `.btn-tactile` / `.btn-ghost`; expands to **`40px`** on `<= 760px` mobile — exact 1:1 height parity with `.zora-input`, `.zora-cselect-trigger.is-form`, `.zora-app-combo-trigger`, and `.zora-stepper`.
  - **Toolbar / Card Header (`28px`, `--ctrl-h-sm`)**: `.is-sm`.
  - **Compact Row (`24px`, `--ctrl-h-xs`)**: `.is-xs`.
- **Icon-only buttons (strict 2 sizes)**:
  - **Header / Toolbar (`28×28px`)**: `.zora-icon-pill` (`14px` centered inline SVG).
  - **Table / List Row (`24×24px`)**: `.btn-ghost.is-xs.is-bare.is-ico` (`13–14px` centered inline SVG).

### Same-Row Control Height Parity

- Every horizontal control row must use a single height tier across all siblings on both desktop and mobile/coarse breakpoints (`<= 760px` / `pointer: coarse`):
  - **Form & filter rows (`--ctrl-h-md`: `34px` desktop / `40px` mobile & coarse)**: `.zora-input`, `.zora-select`, `.zora-cselect-trigger.is-form`, `.zora-stepper`, `.seg-control:not(.zora-mini-seg)`, default `.btn-tactile` / `.btn-ghost`, and `.zora-file-chip`.
  - **Card toolbars & drawer headers (`--ctrl-h-sm`: `28px` desktop / `32px` mobile drawer headers)**: `.is-sm` buttons, `.zora-mini-seg`, `.zora-icon-pill`, and header back/close/utility triggers.
  - **Compact inline row actions (`--ctrl-h-xs`: `24px`)**: `.is-xs` buttons, `.zora-cselect-trigger.is-pill.is-xs`, and row icon triggers.

---

## 5. Form Controls, Containers, Banners, Empty States & Overlays

### Concentric Radii Hierarchy

```text
Top-level card: 24px (bing/custom) · 20px (liquid + solid) · 16px (flat + solid)
  └─ Form inputs, selects, steppers, nested sub-panels, list rows: 14px
       └─ Removable chips (.z-chip): 8px
            └─ Static metadata tags (.z-tag): 6px
```

### Form Controls

- **Unified Inline Form Controls** (`.zora-input`, `.zora-cselect-trigger.is-form`, `.zora-app-combo-trigger`, `.zora-stepper`):
  - Geometry: `border-radius: 14px`, height `34px` desktop / `40px` mobile (`<= 760px`).
  - Material: recessed `--surface-well`, `1px solid var(--hairline-strong)`, `--well-shadow`; focus ring `border-color: var(--accent)` + `box-shadow: 0 0 0 3px var(--accent-soft)`.
  - `.zora-stepper`: use `display: block` inline SVG `−` / `+` icons (never text glyphs that shift baseline).
- **Toggle Switch (`.zora-switch`)**: `40×23px` desktop (`44×26px` mobile), knob stretches via `scaleX(1.22)` on `:active`, ON state strictly uses `--accent` (reserve `.is-danger` for destructive-mode switches only; never green).
- **Unified Search Bars**: standard `34px` height / `14px` radius; compact toolbar variant `28px` height / `10px` radius.
- **Segmented Control (`.seg-control`)**: `999px` recessed pill well (`--surface-recessed` + `--well-shadow`) with an animated sliding `.seg-thumb` (`--pill-raised-*`).

### Banners (`.z-banner`)

- Neutral frosted/elevated material (`--surface-pure` or `--surface-recessed` + top specular `--rim-top` + `--hairline` border) paired with a luminous `6px` semantic status dot (`.z-status-dot`) or `14px` semantic SVG icon.
- **Zero colored background flood** — never wash the entire banner box in `--warn-soft`, `--danger-soft`, or `--ok-soft`.

### Empty States (`.z-empty`)

- **Standard tier (`.z-empty`)**: recessed card-body empty box (`--surface-recessed`, subtle `--hairline`, centered calm copy + optional single action button).
- **Compact tier (`.z-empty.is-inline`)**: single-line muted placeholder inside dense lists, tables, or inline drawers.

### Bento Section Headers & Disclosures (`.zora-sec-head` / `.zora-fold`)

Two-tier Bento Section Grammar — identical left-title / right-tabular-count alignment across every Bento card, differentiated solely by whether a section stays live-visible or folds away:

- **Tier 1 — Always-expanded live/primary lists (`.zora-sec-head`, SDUI `collapsible: false`)**: e.g. QoS `标记流量`, Game Boost `活跃对局流`. Flat `.zora-sec-head` bar with `.zora-sec-title` left (`--fs-sm`, `--fw-semibold`, `--ink-primary`) and `.zora-sec-meta` right (`--fs-xs`, `--font-mono`, `tabular-nums`, `--ink-muted`) for count/ratio — no chevron, always open.
- **Tier 2 — Collapsible secondary/history/reference lists (`.zora-fold`, SDUI `collapsible: true`)**: e.g. QoS `直连规则`, APs `无线终端`, Game Boost `最近对局`. Universal flat `<details class="zora-fold">` with `<summary class="zora-fold-sum">` matching `.zora-sec-head` typography (`.zora-fold-left` with `.zora-fold-title` + optional inline status pills/tags; `.zora-fold-meta` with tabular count + `▸` `.zora-fold-chev` rotating `90deg` on `[open]`, `0deg` on `.is-closing`), followed by `<div class="zora-fold-body">`. Collapsed by default (`default_open: true` optional).
- **Zero-jitter contract**: keep `margin: 0` on `<summary>` (apply inter-section spacing on `<details>` and top breathing room on `.zora-fold-body`), wire smooth WAAPI height transitions via `bindSmoothDetails()` (`menu-zora.js`), and guard nested interactive buttons inside `<summary>` (`data-fold-ignore` / `preventDefault` + `stopPropagation`).

### Overlays

| Component | Class | Radius | Surface & Behavior |
|---|---|---|---|
| **Slide-over Drawer** | `.glass-drawer` | `26px` (desktop) · `24px 24px 0 0` (mobile) | `--overlay-fill` + `--glass-blur-3`; right edge inset `16px` on desktop; bottom sheet with top swipe grabber on `<= 760px` mobile. |
| **Dialog / Confirm Modal** | `.glass-modal` | `24px` | `--overlay-fill` + `--glass-blur-3`; consistent header title + close button and right-aligned footer (`Cancel` ghost left, primary/danger CTA right). |
| **Tooltip** | `.zora-tooltip` | `12px` | `--overlay-fill`, `1px solid var(--hairline-strong)`, top `--rim-top`, `--overlay-shadow`. |

### Dividers

- **Flat list rows**: register row classes in the universal `0.5px` Retina hairline block in `cascade.css` (inset gradient, fades cleanly on row hover). Do not write standalone `1px` `border-bottom` rules that clash with sibling lists.
- **Card subsections**: use `.zora-divider` (`height: 1px; background: var(--hairline)`).

---

## 6. Motion & Micro-Interactions

### Duration & Easing Tokens

| Duration Token | Value | Use Case |
|---|---|---|
| `--dur-fast` | `120ms` | Press feedback, icon/color micro-swaps, tooltip snaps |
| `--dur-base` | `160ms` | Hover highlights, hairline fades, focus rings, pill state changes |
| `--dur-slow` | `240ms` | Segmented thumb slide, dropdown/popover settle, bar transitions |
| `--dur-overlay` | `300ms` | Modal, scrim, and slide-over drawer entry/exit |
| `--dur-collapse` | `320ms` | Smooth `0fr → 1fr` accordion and disclosure transitions |

| Easing Token | Curve | Use Case |
|---|---|---|
| `--ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | Hover highlights, color/opacity fades, progress bars |
| `--ease-apple` | `cubic-bezier(0.25, 1, 0.5, 1)` | Popovers, modals, tooltips, switch track |
| `--ease-spring` | `cubic-bezier(0.32, 1.32, 0.56, 1)` | Press rebound, switch knob, micro-pill tactile bounce |
| `--ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | Drawers and sheets entering/leaving viewport edge |
| `--ease-collapse` | `cubic-bezier(0.22, 1, 0.36, 1)` | `.zora-collapse` accordions, dropdown open/close |

- **No ad-hoc curves**: Always reference easing/duration tokens; never duplicate raw `cubic-bezier(…)` literals or bare `ease`.

### Interaction Choreography

- **List row hover**: `140ms var(--ease-out)` background highlight + adjacent hairline fade.
- **Dropdowns & menus**: `180ms var(--ease-collapse)` scale-fade open/close from anchor `transform-origin`.
- **Accordions & expandable panels**: `320ms var(--ease-collapse)` CSS Grid `grid-template-rows: 0fr → 1fr` via `.zora-collapse > .zora-collapse-inner` (with `aria-hidden` + `inert` when closed) or `bindSmoothDetails()` for `<details>` (`details.zora-fold`, `details.zora-qos-fold`, etc.). Never snap expandable panels open/closed with raw `[hidden]` toggles.
- **Cross-view choreographed drawer entry**: Navigating from Dashboard to Settings → Modules waits `210ms` (or `0ms` when reduced motion is active) + double `requestAnimationFrame` before triggering drawer open and `.is-mod-focus` highlight so layout settles before motion starts.

### Tactile Press & Focus Feedback

- **3-tier `:active` press scale**:
  - `scale(0.94)` — icon-only buttons (`.zora-icon-pill`, `.circle-pill-btn`, `.btn-ghost.is-ico`)
  - `scale(0.97)` — text buttons, pills, triggers (`.btn-tactile`, `.btn-ghost`, `.micro-pill`, `.zora-cselect-trigger`)
  - `scale(0.985)` — interactive rows and clickable cards
- **Keyboard focus**: uniform `:focus-visible` accent ring (`outline: 2px solid rgba(var(--accent-rgb), 0.72); outline-offset: 2px` on pills/buttons, `box-shadow: 0 0 0 3px var(--accent-soft)` on inputs/switches/circular controls).

### Reduced Motion Contract (CSS + JS)

- **CSS**: `@media (prefers-reduced-motion: reduce)` collapses transitions/animations and stops infinite spinners/shimmers.
- **JS**: Every `scrollIntoView({ behavior })`, choreographed `setTimeout`, and `requestAnimationFrame` animation **must** gate on `dom.prefersReducedMotion()` (fall back to instant state and `0ms` delay).

---

## 7. Verification Checklist

Before committing any `luci-theme-zora/` change:

1. Check all 8 visual combinations (`flat`/`liquid` × `light`/`dark` × `solid`/`photo`) plus `prefers-reduced-transparency: reduce` and `prefers-reduced-motion: reduce`.
2. Verify zero hardcoded surface hex/`rgba` fills, zero nested live `backdrop-filter`, zero banned tokens, zero off-scale font sizes/weights, and zero literal `+ ` button prefixes.
3. Run `node test/pbt_js.mjs` (enforces `P6.6b` zero `mask-composite`, `P6.6c` zero permanent `animation-fill-mode: both`, reduced-transparency overrides, and reduced-motion guards).
