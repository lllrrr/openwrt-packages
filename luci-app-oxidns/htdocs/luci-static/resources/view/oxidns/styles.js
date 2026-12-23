'require baseclass';

/*
 * Single stylesheet entry point for the OxiDNS views.
 *
 * Layout + data-visualisation CSS only. OxiDNS deliberately uses the active
 * LuCI theme for all chrome (background, panels, controls, form fields) by
 * binding its design tokens to LuCI's native CSS custom properties. There is
 * no separate dark "signal console" skin and no opaque page canvas, so views
 * inherit the router theme (bootstrap / openwrt2020 / …) exactly like stock
 * LuCI pages and can never paint over the sticky navbar dropdown.
 *
 * inject() is idempotent; scope() marks a view root with `.oxidns-ui`. Every
 * rule is scoped under that class so the data-visualisation layer cannot leak
 * into the surrounding LuCI theme or other pages.
 *
 * Tokens map onto LuCI theme variables (fallbacks only for very old themes):
 *   --ox-canvas / surface / surface-2 / line → background/border colors
 *   --ox-ink / mute / faint                  → text colors
 *   --ox-oxy (teal) = domestic / cache-hit / live
 *   --ox-warm (amber) = abroad ; --ox-alert = blocked sentinel
 * Chart hues (oxy/warm/violet/…) carry semantic meaning and stay fixed.
 */

var STYLE_ID = 'oxidns-view-styles';

var STYLES_CSS = [
	/* ===== token scope: bind to the active LuCI theme =====
	 * var() fallbacks cover themes that do not export the bootstrap tokens.
	 * No opaque background is set here: the router theme owns the canvas. */
	'.oxidns-ui{--ox-canvas:var(--background-color-high,#fff);' +
		'--ox-surface:var(--background-color-medium,#fff);--ox-surface-2:var(--background-color-low,#f5f5f5);' +
		'--ox-line:var(--border-color-medium,#ccc);' +
		'--ox-ink:var(--text-color-high,#222);--ox-mute:var(--text-color-medium,#555);' +
		'--ox-faint:var(--text-color-low,#888);' +
		'--ox-oxy:#0b8f80;--ox-oxy-dim:#1c6f6a;--ox-warm:#b5651d;--ox-warm-dim:#985f32;' +
		'--ox-quiet:#6c757d;--ox-alert:var(--error-color-high,#c62828);' +
		'--ox-info:#2563eb;--ox-accent:#8b5cf6;' +
		'--ox-radius:9px;--ox-radius-sm:6px;--ox-radius-lg:12px;' +
		'--ox-shadow:0 1px 2px rgba(16,24,40,.04),0 4px 14px rgba(16,24,40,.05);' +
		'--ox-mono:"SF Mono",ui-monospace,"JetBrains Mono","Cascadia Code",Consolas,monospace;' +
		'color:inherit;font-family:inherit;line-height:1.5}',
	'.oxidns-ui *{box-sizing:border-box}',

	/* ===== page canvas: fully inherited from LuCI ===== */
	'.oxidns-ui .cbi-map,.oxidns-ui .oxidns-tab-group,.oxidns-ui>[data-tab]{margin:0;padding:0}',

	/* ===== app shell: plain in-flow container, no brand bar / status strip =====
	 * The former brand bar and global status strip were removed. Views render
	 * their own native LuCI headings and (on Runtime) their own status panel.
	 * wrap() only scopes content, so there is no floating/sticky layer that
	 * could ever paint over the sticky navbar dropdown. */
	'.oxidns-ui .ox-shell{margin:0;position:static !important;z-index:auto !important}',
	'.oxidns-ui .ox-shell-main{min-width:0}',

	/* ===== tab bar, headings and cbi-section are LuCI-native =====
	 * No overrides here: tabs, titles and section panels render exactly as the
	 * active router theme defines them (see cascade.css). */

	/* ===== section label for metric groups ===== */
	'.oxidns-ui .metric-section{margin:22px 0 10px;font-size:11px;font-weight:500;letter-spacing:.16em;' +
		'color:var(--ox-faint);text-transform:none}',

	/* ===== tables ===== */
	'.oxidns-ui .table,.oxidns-ui .cbi-section-table,.oxidns-ui .metric-table,.oxidns-ui .domain-table{' +
		'width:100%;border-collapse:collapse;font-size:12px;background:transparent;color:var(--ox-ink)}',
	'.oxidns-ui .table th,.oxidns-ui .cbi-section-table-titles th,.oxidns-ui .metric-table th,.oxidns-ui .domain-table th{' +
		'color:var(--ox-faint);font-weight:500;font-size:11px;letter-spacing:.04em;text-align:left;' +
		'padding:8px 10px;border:0;border-bottom:1px solid var(--ox-line);background:transparent}',
	'.oxidns-ui .table td,.oxidns-ui .cbi-section-table td,.oxidns-ui .metric-table td,.oxidns-ui .domain-table td{' +
		'padding:9px 10px;border:0;border-bottom:1px solid var(--ox-line);color:var(--ox-ink);vertical-align:middle}',
	'.oxidns-ui .table tr:last-child td,.oxidns-ui .metric-table tr:last-child td,' +
		'.oxidns-ui .domain-table tr:last-child td{border-bottom:0}',
	'.oxidns-ui .table tbody tr:hover td,.oxidns-ui .domain-table tbody tr:hover td{background:rgba(61,217,196,.04)}',
	'.oxidns-ui .cbi-section-table-titles th,.oxidns-ui .table-titles th{background:transparent}',
	'.oxidns-ui .tr{border-bottom:1px solid var(--ox-line)}',
	'.oxidns-ui .td{padding:9px 10px}',
	'.oxidns-ui .metric-k{color:var(--ox-mute)}',

	/* ===== metric cards band ===== */
	'.oxidns-ui .metric-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(196px,1fr));gap:10px;margin:0 0 8px}',
	'.oxidns-ui .metric-card{background:var(--ox-surface);border:1px solid var(--ox-line);border-radius:9px;' +
		'padding:15px 17px;min-height:108px;position:relative;overflow:hidden}',
	'.oxidns-ui .metric-card:before{content:"";position:absolute;left:0;top:0;bottom:0;width:2px;' +
		'background:var(--ox-line)}',
	'.oxidns-ui .metric-label{font-size:11px;color:var(--ox-mute);letter-spacing:.05em;margin:0 0 7px}',
	'.oxidns-ui .metric-value{font-family:var(--ox-mono);font-size:28px;font-weight:500;line-height:1.15;' +
		'letter-spacing:-.03em;font-variant-numeric:tabular-nums;color:var(--ox-ink)}',
	'.oxidns-ui .metric-sub{font-size:10.5px;color:var(--ox-faint);margin-top:6px;line-height:1.5;' +
		'font-family:var(--ox-mono)}',
	'.oxidns-ui .metric-series{font-size:10px;color:var(--ox-faint);margin-top:6px;line-height:1.5;word-break:break-all}',

	/* ===== badges ===== */
	'.oxidns-ui .metric-badge{display:inline-block;font-family:var(--ox-mono);font-size:10px;letter-spacing:.03em;' +
		'padding:2px 7px;border-radius:3px;margin-top:9px;border:1px solid transparent}',
	'.oxidns-ui .badge-info{background:rgba(61,217,196,.09);color:var(--ox-oxy);border-color:rgba(61,217,196,.22)}',
	'.oxidns-ui .badge-good{background:rgba(61,217,196,.09);color:var(--ox-oxy);border-color:rgba(61,217,196,.22)}',
	'.oxidns-ui .badge-warn{background:rgba(246,164,91,.09);color:var(--ox-warm);border-color:rgba(246,164,91,.22)}',
	'.oxidns-ui .badge-neutral{background:rgba(124,144,170,.1);color:var(--ox-quiet);border-color:rgba(124,144,170,.24)}',
	'.oxidns-ui .badge-bad{background:rgba(255,122,144,.1);color:var(--ox-alert);border-color:rgba(255,122,144,.24)}',
	'.oxidns-ui .health-chip{display:inline-block;font-family:var(--ox-mono);font-size:10px;padding:1px 5px;border-radius:3px;border:1px solid transparent}',
	'.oxidns-ui .health-chip-ok{background:rgba(61,217,196,.09);color:var(--ox-oxy);border-color:rgba(61,217,196,.22)}',
	'.oxidns-ui .health-chip-fail{background:rgba(255,122,144,.1);color:var(--ox-alert);border-color:rgba(255,122,144,.24)}',
	'.oxidns-ui .health-reason{font-size:10.5px;color:var(--ox-mute);margin-left:8px}',
	'.oxidns-ui .badge-repeat{background:rgba(139,92,246,.1);color:#6d28d9;border-color:rgba(139,92,246,.26)}',
	'.oxidns-ui .route-badge{display:inline-flex;align-items:center;font-family:var(--ox-mono);' +
		'font-size:10px;letter-spacing:.03em;padding:2px 7px;border-radius:3px;border:1px solid transparent;white-space:nowrap}',
	'.oxidns-ui .metric-card-repeat{border-color:rgba(139,92,246,.34)}',
	'.oxidns-ui .metric-card-repeat:before{background:#8b5cf6}',
	/* ===== overview v2: status strip, curated cards, folded deep-dive ===== */
	'.oxidns-ui .ox-statusbar{display:flex;align-items:center;gap:8px 20px;flex-wrap:wrap;border:1px solid var(--ox-line);' +
		'border-radius:9px;background:var(--ox-surface);padding:11px 16px;margin:0 0 14px}',
	'.oxidns-ui .ox-status{display:flex;align-items:center;gap:9px;padding-right:18px;border-right:1px solid var(--ox-line)}',
	'.oxidns-ui .ox-status b{font-size:12.5px;font-weight:600;color:var(--ox-ink)}',
	'.oxidns-ui .ox-status-dot{position:relative;width:9px;height:9px;border-radius:50%;background:var(--ox-oxy);flex:0 0 auto}',
	'.oxidns-ui .ox-status-dot.off{background:var(--ox-alert)}',
	'.oxidns-ui .ox-status-meta{display:flex;gap:8px 20px;flex-wrap:wrap;font-family:var(--ox-mono);font-size:11px;color:var(--ox-mute)}',
	'.oxidns-ui .ox-rangebar{margin:0 0 12px}',
	'.oxidns-ui .ox-traffic{display:flex;align-items:center;gap:22px;flex-wrap:wrap;min-height:150px}',
	'.oxidns-ui .ox-traffic .stack-legend{flex-direction:column;gap:10px;margin-top:0}',
	'.oxidns-ui .ox-insights{margin-top:12px}',
	'.oxidns-ui .ox-details{border:1px solid var(--ox-line);border-radius:9px;background:var(--ox-surface);margin-top:14px;overflow:hidden}',
	'.oxidns-ui .ox-details-head{display:flex;align-items:center;gap:9px;padding:12px 16px;' +
		'font-size:12.5px;font-weight:600;color:var(--ox-ink)}',
	'.oxidns-ui .ox-details-head .metric-note{margin:0 0 0 auto;font-weight:400}',
	'.oxidns-ui .ox-details-body{border-top:1px solid var(--ox-line);padding:16px}',
	'.oxidns-ui .ox-observed{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:4px}',
	'.oxidns-ui .ox-observed .metric-card{flex:1 1 220px;min-height:0}',
	/* ===== all-metrics: category nav + quiet origin hint ===== */
	'.oxidns-ui .metric-catnav{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 12px}',
	'.oxidns-ui .metric-origin{position:absolute;right:12px;bottom:11px;font-family:var(--ox-mono);font-size:9.5px;' +
		'color:var(--ox-faint);cursor:pointer;border-bottom:1px dotted var(--ox-faint)}',
	'.oxidns-ui .metric-origin:hover{color:var(--ox-oxy);border-bottom-color:var(--ox-oxy)}',
	'.oxidns-ui .metric-card-repeat .metric-badge{display:none}',
	/* ===== domain advanced filters ===== */
	'.oxidns-ui .ox-adv{flex-basis:100%;margin-top:2px;border-top:1px dashed var(--ox-line);padding-top:10px}',
	'.oxidns-ui .ox-adv>summary{cursor:pointer;list-style:none;font-size:11.5px;color:var(--ox-mute);padding:2px 0}',
	'.oxidns-ui .ox-adv>summary::-webkit-details-marker{display:none}',
	'.oxidns-ui .ox-adv>summary:before{content:"\\25B8  ";color:var(--ox-faint)}',
	'.oxidns-ui .ox-adv[open]>summary:before{content:"\\25BE  "}',
	'.oxidns-ui .ox-adv .domain-filters{margin-top:10px}',
	/* ===== unified analysis + diagnostics ===== */
	'.oxidns-ui .ox-seg{display:inline-flex;gap:3px;padding:3px;border:1px solid var(--ox-line);' +
		'border-radius:8px;background:var(--ox-surface);margin-bottom:14px}',
	'.oxidns-ui .ox-seg .btn{border:0;background:transparent;color:var(--ox-mute);padding:6px 16px;border-radius:6px}',
	'.oxidns-ui .ox-seg .btn:hover{color:var(--ox-ink);background:rgba(61,217,196,.06)}',
	'.oxidns-ui .ox-seg .btn.on{color:var(--ox-oxy);background:rgba(61,217,196,.12)}',
	'.oxidns-ui .ox-analysis-body>.ox-analysis-records{display:none}',
	'.oxidns-ui .ox-diagnostics{display:flex;flex-direction:column;gap:14px}',
	'.oxidns-ui .ox-diagnostics>.metric-panel{margin:0}',

	/* ===== panels / charts ===== */
	'.oxidns-ui .metric-panels{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px;margin-top:12px}',
	/* Three L1/L2/L3 donuts and the paired deep-dive tables use fixed column
	 * counts: auto-fit otherwise produces orphan cards / empty grid tracks at
	 * common router-UI widths (e.g. 2+1 donuts or 3 columns for 2 blocks). */
	'.oxidns-ui .ox-ratio-panels{margin-top:12px;grid-template-columns:repeat(3,minmax(0,1fr))}',
	'.oxidns-ui .ox-deep-grid{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}',
	'.oxidns-ui .ox-cache-card{display:flex;align-items:center;gap:12px;flex-wrap:wrap}',
	'.oxidns-ui .ox-cache-card .metric-table{flex:1 1 190px}',
	/* Prewarm pool: same card layout, a subtle amber edge marks it as the
	 * long-stale daily-rebuilt slice rather than a normal cache instance. */
	'.oxidns-ui .ox-warm-card{border-left:3px solid var(--ox-warm);padding-left:8px}',
	'.oxidns-ui .ox-trend-pick>select{max-width:220px;margin-bottom:6px}',
	'.oxidns-ui .oxidns-custom-range{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:10px}',
	'.oxidns-ui .oxidns-custom-range .metric-note{color:#b94a48}',
	'.oxidns-ui .metric-panel{border:1px solid var(--ox-line);border-radius:9px;background:var(--ox-surface);padding:16px 18px}',
	'.oxidns-ui .metric-panel-title{font-size:13px;font-weight:600;margin:0 0 4px;color:var(--ox-ink)}',
	'.oxidns-ui .metric-note{font-size:11px;color:var(--ox-faint);margin-top:10px;line-height:1.6}',
	'.oxidns-ui .metric-chart{display:block}',
	'.oxidns-ui .chart-grid{stroke:var(--ox-line);stroke-width:1}',
	'.oxidns-ui .chart-axis{fill:var(--ox-faint);font-size:9px;font-family:var(--ox-mono)}',
	'.oxidns-ui .chart-line{fill:none;stroke:var(--ox-oxy);stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round}',
	'.oxidns-ui .chart-dot{fill:var(--ox-oxy);stroke:var(--ox-surface);stroke-width:1.5}',

	/* ===== stacked bar + legend ===== */
	'.oxidns-ui .stack-bar{display:flex;height:11px;border-radius:3px;overflow:hidden;background:var(--ox-line);margin-top:14px}',
	'.oxidns-ui .stack-seg{min-width:1px;border-right:1px solid rgba(11,18,32,.5)}',
	'.oxidns-ui .stack-seg:last-child{border-right:0}',
	'.oxidns-ui .stack-legend{display:flex;flex-wrap:wrap;gap:5px 14px;margin-top:10px;' +
		'font-family:var(--ox-mono);font-size:10.5px;color:var(--ox-mute)}',
	'.oxidns-ui .legend-item{display:inline-flex;align-items:center;gap:5px}',
	'.oxidns-ui .legend-item i{width:7px;height:7px;border-radius:2px;display:inline-block}',

	/* ===== series palette (semantic: abroad=warm, domestic=oxy, other=quiet) ===== */
	'.oxidns-ui .series-1{background:#3b82f6}.oxidns-ui .series-2{background:var(--ox-oxy-dim)}',
	'.oxidns-ui .series-3{background:var(--ox-warm)}.oxidns-ui .series-4{background:#8b5cf6}',
	'.oxidns-ui .series-5{background:#ec4899}.oxidns-ui .series-6{background:var(--ox-warm-dim)}',
	'.oxidns-ui .series-7{background:var(--ox-oxy)}.oxidns-ui .series-8{background:var(--ox-alert)}',
	'.oxidns-ui .series-9{background:var(--ox-quiet)}',

	/* ===== donut charts ===== */
	'.oxidns-ui .metric-donut{display:block;flex:0 0 auto}',
	'.oxidns-ui .donut-track{stroke:var(--ox-line)}',
	'.oxidns-ui .donut-seg-1{stroke:#3b82f6}.oxidns-ui .donut-seg-2{stroke:var(--ox-oxy)}',
	'.oxidns-ui .donut-seg-3{stroke:var(--ox-warm)}.oxidns-ui .donut-seg-4{stroke:#8b5cf6}',
	'.oxidns-ui .donut-seg-5{stroke:#ec4899}.oxidns-ui .donut-seg-6{stroke:var(--ox-warm-dim)}',
	'.oxidns-ui .donut-seg-7{stroke:var(--ox-oxy)}.oxidns-ui .donut-seg-8{stroke:var(--ox-alert)}',
	'.oxidns-ui .donut-seg-9{stroke:var(--ox-quiet)}',
	'.oxidns-ui .donut-seg{fill:none}',
	'.oxidns-ui .donut-center-value{font-family:var(--ox-mono);font-size:15px;font-weight:500;fill:var(--ox-ink);letter-spacing:-.03em}',
	'.oxidns-ui .donut-center-sub{font-family:var(--ox-mono);font-size:9px;fill:var(--ox-faint);letter-spacing:.06em}',

	/* ===== region aggregation ===== */
	'.oxidns-ui .region-box{margin-top:16px;padding-top:14px;border-top:1px solid var(--ox-line)}',
	'.oxidns-ui .region-total{display:flex;align-items:center;gap:20px;flex-wrap:wrap;margin-top:6px}',
	'.oxidns-ui .region-other-line{font-size:11px;color:var(--ox-mute);margin-top:8px;font-family:var(--ox-mono)}',
	'.oxidns-ui .region-splits{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-top:14px}',
	'.oxidns-ui .region-split{flex:1 1 240px;min-width:0;background:var(--ox-surface-2);' +
		'border:1px solid var(--ox-line);border-radius:8px;padding:12px 14px}',
	'.oxidns-ui .region-split-title{font-size:12px;font-weight:600;margin-bottom:8px;color:var(--ox-ink)}',
	'.oxidns-ui .region-split-body{display:flex;align-items:center;gap:14px;flex-wrap:wrap}',
	'.oxidns-ui .region-split-legend{font-family:var(--ox-mono);font-size:10.5px;line-height:1.9;color:var(--ox-mute)}',
	'.oxidns-ui .region-split-legend i{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:6px}',
	'.oxidns-ui .region-share-of-total{color:var(--ox-faint);margin-top:2px}',
	'.oxidns-ui .region-sup{font-family:var(--ox-mono);font-size:9px;color:var(--ox-faint)}',
	'.oxidns-ui .region-footnotes{font-family:var(--ox-mono);font-size:9.5px;color:var(--ox-faint);' +
		'line-height:1.75;margin-top:12px}',
	'.oxidns-ui .region-footnotes sup{color:var(--ox-mute);margin-right:5px}',

	/* ===== rate bars ===== */
	'.oxidns-ui .rate-cell{display:flex;align-items:center;gap:9px;font-family:var(--ox-mono);font-size:11px}',
	'.oxidns-ui .rate-bar{width:90px;height:8px;background:var(--ox-line);border-radius:4px;overflow:hidden}',
	'.oxidns-ui .rate-fill{height:100%;border-radius:4px}',

	/* ===== domain panel ===== */
	'.oxidns-ui .domain-panel{margin-top:4px}',
	'.oxidns-ui .domain-filters{display:flex;flex-wrap:wrap;gap:12px;align-items:end;margin-bottom:14px}',
	'.oxidns-ui .domain-filter{display:flex;flex-direction:column;gap:5px;font-size:11px}',
	'.oxidns-ui .domain-filter span{color:var(--ox-faint)}',
	'.oxidns-ui .domain-table-wrap{overflow-x:auto;border:1px solid var(--ox-line);border-radius:8px}',
	'.oxidns-ui .domain-name{font-family:var(--ox-mono);max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
	'.oxidns-ui .domain-cat{font-family:var(--ox-mono);font-size:9.5px;padding:2px 6px;border-radius:3px;' +
		'background:rgba(124,144,170,.12);color:var(--ox-mute);border:1px solid var(--ox-line)}',
	'.oxidns-ui .cat-block,.oxidns-ui .cat-security{background:rgba(255,122,144,.1);color:var(--ox-alert);border-color:rgba(255,122,144,.22)}',
	'.oxidns-ui .cat-no_wanted{background:rgba(246,164,91,.1);color:var(--ox-warm);border-color:rgba(246,164,91,.22)}',
	'.oxidns-ui .cat-cn_geo,.oxidns-ui .cat-cn_learned{background:rgba(61,217,196,.09);color:var(--ox-oxy);border-color:rgba(61,217,196,.22)}',
	'.oxidns-ui .cat-cache_abroad{background:rgba(246,164,91,.09);color:var(--ox-warm);border-color:rgba(246,164,91,.22)}',
	'.oxidns-ui .cat-cache_cn,.oxidns-ui .cat-cache_internal{background:rgba(61,217,196,.09);color:var(--ox-oxy);border-color:rgba(61,217,196,.22)}',

	/* ===== all-metrics search + fold ===== */
	'.oxidns-ui .all-metrics-search{width:100%;max-width:420px;padding:8px 12px;margin-bottom:6px;' +
		'border:1px solid var(--ox-line);border-radius:7px;background:var(--ox-surface-2);' +
		'color:var(--ox-ink);font-size:13px;font-family:var(--ox-mono)}',
	'.oxidns-ui .all-metrics-search:focus{outline:2px solid var(--ox-oxy);outline-offset:1px;border-color:var(--ox-oxy)}',
	'.oxidns-ui .all-metrics-hint{font-size:11px;color:var(--ox-faint);margin-bottom:12px}',
	'.oxidns-ui .metric-fold{border:1px solid var(--ox-line);border-radius:8px;padding:10px 16px;margin-top:10px;background:var(--ox-surface)}',
	'.oxidns-ui .metric-fold summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--ox-ink)}',
	'.oxidns-ui .metric-fold .metric-grid{margin-top:12px}',

	/* ===== forms (settings / config / hijack / prewarm) =====
	 * Inputs, selects, checkboxes and buttons are left to the active LuCI theme.
	 * We only size our own labels/hints; no background/colour overrides. */
	'.oxidns-ui .cbi-value{align-items:flex-start}',
	'.oxidns-ui .cbi-value-title,.oxidns-ui .oxidns-field-label{font-size:12.5px;font-weight:500}',
	'.oxidns-ui .cbi-value-description,.oxidns-ui .oxidns-field-hint{font-size:11px;line-height:1.55;margin-top:4px;opacity:.8}',
	'.oxidns-ui .oxidns-mono-input{font-family:var(--ox-mono)}',

	/* ===== buttons: layout only, native theme look ===== */
	'.oxidns-ui .cbi-button-row,.oxidns-ui .oxidns-button-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
	'.oxidns-ui .oxidns-service-links{align-items:center;gap:12px}',
	'.oxidns-ui .btn.is-busy,.oxidns-ui .cbi-button.is-busy{opacity:.6;cursor:progress}',

	/* ===== alerts / status ===== */
	'.oxidns-ui .oxidns-status{margin-top:12px}',

	/* ===== shared field primitives ===== */
	'.oxidns-ui .oxidns-field-hint{margin-top:.35em}',
	'.oxidns-ui .oxidns-inline-gap{margin-right:.5em}',
	'.oxidns-ui .oxidns-title-gap{margin-bottom:.35em}',
	'.oxidns-ui .oxidns-field-gap{margin-top:.5em}',
	'.oxidns-ui .oxidns-section-gap{margin:1em 0}',
	'.oxidns-ui .oxidns-section-gap-sm{margin:.75em 0}',
	'.oxidns-ui .oxidns-label-block{display:block;margin-bottom:.35em}',
	'.oxidns-ui .oxidns-readonly-row{display:inline-flex;align-items:center;gap:.6rem;max-width:100%}',
	'.oxidns-ui .oxidns-readonly-value{font-family:var(--ox-mono);font-size:12px;word-break:break-all;user-select:all;color:var(--ox-ink)}',
	'.oxidns-ui .oxidns-copy-button{flex:0 0 auto;padding:.15rem .5rem;font-size:11px}',

	/* ===== diagnostics probes: flat single-card form + action bar ===== */
	'.oxidns-ui .oxidns-cp__heading{margin:18px 0 4px;font-size:15px;font-weight:650;' +
		'letter-spacing:-.01em;color:var(--ox-ink)}',
	'.oxidns-ui .oxidns-cp__heading+.cbi-map-descr{margin:0 0 10px}',
	'.oxidns-ui .oxidns-cp{--cp-accent:var(--ox-oxy);--cp-line:var(--ox-line);color:var(--ox-ink)}',
	'.oxidns-ui .oxidns-cp__form{display:flex;flex-direction:column;gap:14px}',
	'.oxidns-ui .oxidns-cp__group-title{font-size:11.5px;font-weight:650;margin:0 0 9px;' +
		'line-height:1.3;color:var(--ox-mute)}',
	'.oxidns-ui .oxidns-cp__group+.oxidns-cp__group{padding-top:14px;border-top:1px solid var(--ox-line)}',
	'.oxidns-ui .oxidns-cp__fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 18px}',
	'.oxidns-ui .oxidns-cp__field{min-width:0}',
	'.oxidns-ui .oxidns-cp__field--full{grid-column:1/-1}',
	'.oxidns-ui .oxidns-cp__label{display:block;font-size:11.5px;font-weight:500;margin-bottom:5px;color:var(--ox-mute)}',
	'.oxidns-ui .oxidns-cp__input{width:100%;box-sizing:border-box;font-variant-numeric:tabular-nums}',
	'.oxidns-ui .oxidns-cp__input:focus{outline:2px solid var(--ox-oxy);outline-offset:1px}',
	'.oxidns-ui .oxidns-cp__hint{display:block;margin-top:5px;font-size:10.5px;line-height:1.45;color:var(--ox-faint)}',
	'.oxidns-ui .oxidns-cp__actions{display:flex;align-items:center;justify-content:space-between;' +
		'gap:14px;flex-wrap:wrap;margin-top:18px;padding-top:14px;border-top:1px solid var(--ox-line)}',
	'.oxidns-ui .oxidns-cp__meta{margin:0;font-size:10.5px;line-height:1.55;color:var(--ox-faint);flex:1 1 20rem}',
	'.oxidns-ui .oxidns-cp__actions .btn{flex:0 0 auto;min-width:9.5rem}',
	'.oxidns-ui .oxidns-cp__status{min-height:1.4em;margin-top:14px;font-size:12px;color:var(--ox-mute)}',
	'.oxidns-ui .oxidns-cp__results{overflow-x:auto;margin-top:10px;border:1px solid var(--ox-line);border-radius:8px}',
	'.oxidns-ui .oxidns-cp__results .table{width:100%;min-width:58rem;margin:0}',
	'.oxidns-ui .oxidns-cp__results .td{vertical-align:top;word-break:break-word}',
	/* The backdrop is appended to document.body and carries both classes on
	 * the same element, so it must match a compound selector, not a descendant
	 * one; otherwise fixed positioning / centering / backdrop never apply. */
	'.oxidns-ui.oxidns-cp-modal-backdrop{position:fixed;inset:0;z-index:9999;background:rgba(4,8,16,.72);' +
		'display:flex;align-items:center;justify-content:center;padding:2vh 2vw}',
	'.oxidns-ui .oxidns-cp-modal{width:min(76rem,100%);max-height:94vh;display:flex;flex-direction:column;' +
		'background:var(--ox-surface);color:var(--ox-ink);border:1px solid var(--ox-line);border-radius:10px;' +
		'box-shadow:0 18px 48px rgba(0,0,0,.45);overflow:hidden}',
	'.oxidns-ui .oxidns-cp-modal__head{display:flex;align-items:center;justify-content:space-between;gap:16px;' +
		'padding:14px 20px;border-bottom:1px solid var(--ox-line);background:var(--ox-surface-2)}',
	'.oxidns-ui .oxidns-cp-modal__title{font-weight:600;font-size:15px;line-height:1.3}',
	'.oxidns-ui .oxidns-cp-modal__sub{display:block;font-size:10.5px;opacity:.72;margin-top:3px;word-break:break-all;font-family:var(--ox-mono)}',
	'.oxidns-ui .oxidns-cp-modal__body{padding:16px 20px 22px;overflow:auto;font-size:12px;line-height:1.55}',
	'.oxidns-ui .oxidns-cp-modal__section{margin:0 0 18px}',
	'.oxidns-ui .oxidns-cp-modal__section-title{font-size:12px;font-weight:600;margin:0 0 8px;padding-bottom:6px;' +
		'border-bottom:1px solid var(--ox-line);color:var(--ox-ink)}',
	'.oxidns-ui .oxidns-cp-modal__kv{display:grid;grid-template-columns:minmax(11rem,18rem) 1fr;gap:5px 16px;' +
		'padding:4px 0;border-bottom:1px dotted var(--ox-line)}',
	'.oxidns-ui .oxidns-cp-modal__key{font-weight:500;color:var(--ox-mute)}',
	'.oxidns-ui .oxidns-cp-modal__mono{font-family:var(--ox-mono);font-size:11px;white-space:pre-wrap;word-break:break-word}',
	'.oxidns-ui .oxidns-cp-modal__result{margin-left:16px;opacity:.9}',
	'.oxidns-ui .oxidns-cp-modal__raw{margin:0;padding:12px;background:var(--ox-canvas);color:var(--ox-mute);' +
		'border:1px solid var(--ox-line);border-radius:6px;overflow:auto;white-space:pre-wrap;word-break:break-word;' +
		'font-size:11px;font-family:var(--ox-mono)}',

	/* ===== log console ===== */
	'.oxidns-ui .log-line{font-family:var(--ox-mono);font-size:11.5px;line-height:1.6;color:var(--ox-mute);' +
		'padding:2px 0;border-bottom:1px solid rgba(36,52,74,.4);white-space:pre-wrap;word-break:break-all}',
	'.oxidns-ui .log-line:hover{background:rgba(61,217,196,.04)}',
	'.oxidns-ui .log-ts{color:var(--ox-faint)}',

	/* ===== range selector, linked lists, cache entries & detail drawer ===== */
	'.oxidns-ui .oxidns-range-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:12px;font-size:12px;color:var(--ox-mute)}',
	'.oxidns-ui .oxidns-link-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px}',
	'.oxidns-ui .oxidns-link-box,.oxidns-ui .oxidns-detail-section{background:var(--ox-surface);border:1px solid var(--ox-line);' +
		'border-radius:8px;padding:10px 12px;margin-bottom:10px}',
	'.oxidns-ui .oxidns-link-table td{padding:6px 8px;font-size:11.5px}',
	'.oxidns-ui .oxidns-clickable{cursor:pointer}',
	'.oxidns-ui .oxidns-clickable:hover td{background:rgba(61,217,196,.06)}',
	'.oxidns-ui .ox-analysis-range{margin:0 0 12px}',
	'.oxidns-ui .oxidns-hint{color:var(--ox-faint);font-size:11px;white-space:nowrap}',
	'.oxidns-ui .oxidns-xs{padding:3px 8px;font-size:11px}',
	'.oxidns-ui .oxidns-cluster{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}',
	'.oxidns-ui .oxidns-query-raw{max-height:60vh;overflow:auto;margin:0;font-family:var(--ox-mono);font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-all}',
	'.oxidns-ui .domain-foot{margin-top:10px;display:flex;gap:8px}',
	'.oxidns-ui .oxidns-ttl{display:flex;align-items:center;gap:8px}',
	'.oxidns-ui .oxidns-ttl-meter{width:64px;height:5px;border-radius:3px;background:var(--ox-line);overflow:hidden}',
	'.oxidns-ui .oxidns-ttl-meter>i{display:block;height:100%;background:var(--ox-oxy)}',
	'.oxidns-ui .oxidns-ttl-meter.stale>i{background:var(--ox-warm)}',
	'.oxidns-ui .oxidns-ttl-val{font-family:var(--ox-mono);font-size:11px;color:var(--ox-mute)}',
	'.oxidns-ui .oxidns-detail-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px}',
	'.oxidns-ui .oxidns-detail-qname{font-family:var(--ox-mono);font-size:15px;font-weight:600;word-break:break-all}',
	'.oxidns-ui .oxidns-detail-tags{display:flex;align-items:center;gap:8px}',
	'.oxidns-ui .oxidns-kv{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:12px;font-size:12px}',
	'.oxidns-ui .oxidns-kv>div{display:flex;flex-direction:column;gap:2px}',
	'.oxidns-ui .oxidns-kv span{color:var(--ox-faint);font-size:11px}',
	'.oxidns-ui .oxidns-kv b{font-family:var(--ox-mono);font-weight:500}',
	'.oxidns-ui .oxidns-detail-err{color:var(--ox-alert)}',
	'.oxidns-ui .oxidns-rr td{padding:5px 8px;font-size:11px;font-family:var(--ox-mono);word-break:break-all}',
	'.oxidns-ui .oxidns-rr-name{color:var(--ox-ink);max-width:30%}',
	'.oxidns-ui .oxidns-rr-type{color:var(--ox-oxy);white-space:nowrap}',
	'.oxidns-ui .oxidns-rr-ttl{color:var(--ox-faint);white-space:nowrap}',
	'.oxidns-ui .oxidns-rr-val{color:var(--ox-mute)}',
	'.oxidns-ui .oxidns-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}',
	'.oxidns-ui .oxidns-steps li{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:5px 8px;border-radius:5px;' +
		'border-left:2px solid var(--ox-line);background:var(--ox-surface-2);font-size:11px;font-family:var(--ox-mono)}',
	'.oxidns-ui .oxidns-steps li.step-hit{border-left-color:var(--ox-oxy)}',
	'.oxidns-ui .oxidns-steps li.step-miss{border-left-color:var(--ox-warm);opacity:.75}',
	'.oxidns-ui .oxidns-step-seq{color:var(--ox-ink);min-width:110px}',
	'.oxidns-ui .oxidns-step-tag{color:var(--ox-oxy)}',
	'.oxidns-ui .oxidns-step-outcome{margin-left:auto;color:var(--ox-mute)}',
	/* ===== plugin runtime control ===== */
	'.oxidns-ui .oxidns-plugins{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:12px;align-items:start}',
	'.oxidns-ui .oxidns-cp-status{grid-column:1/-1;margin-bottom:0}',
	'.oxidns-ui .oxidns-cp-panel{margin:0;display:flex;flex-direction:column}',
	'.oxidns-ui .oxidns-cp-panel .metric-panel-title{padding-bottom:8px;border-bottom:1px solid var(--ox-line)}',
	'.oxidns-ui .oxidns-cp-body{display:flex;flex-direction:column;gap:6px;flex:1}',
	'.oxidns-ui .oxidns-cp-block{display:flex;flex-direction:column;gap:2px}',
	'.oxidns-ui .oxidns-cp-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:7px 0;border-bottom:1px solid var(--ox-line)}',
	'.oxidns-ui .oxidns-cp-row:last-child{border-bottom:0}',
	'.oxidns-ui .oxidns-cp-name{font-family:var(--ox-mono);font-size:12px;flex:1 1 200px;word-break:break-all;color:var(--ox-ink)}',
	'.oxidns-ui .oxidns-cp-meta{font-size:11px;color:var(--ox-faint);font-family:var(--ox-mono);margin-left:auto}',
	'.oxidns-ui .oxidns-cp-row .btn{flex:0 0 auto}',
	'.oxidns-ui .oxidns-cp-actions{margin-top:8px;display:flex;gap:6px;flex-wrap:wrap}',
	'.oxidns-ui .oxidns-cp-rule{display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid var(--ox-line);font-size:11.5px}',
	'.oxidns-ui .oxidns-cp-explain{background:var(--ox-surface-2);border:1px solid var(--ox-line);border-radius:7px;padding:10px 12px;margin-bottom:8px;font-size:11.5px;line-height:1.7;color:var(--ox-mute);display:flex;flex-direction:column;gap:5px}',
	'.oxidns-ui .oxidns-cp-explain-title{font-size:11px;font-weight:600;color:var(--ox-oxy);margin-top:2px}',

	/* ===== mockup alignment: refined console visuals =====
	 * These rules align the rendered views with docs/ui-mockup/ (the approved
	 * high-fidelity design). They are scoped under .oxidns-ui, bind to theme
	 * tokens, and only touch presentation: no layout chrome, no opaque canvas,
	 * no sticky/fixed layers. Semantic colours carry meaning (green/red/amber/
	 * blue/violet) and are always paired with text, never colour-only. */
	/* -- page heading: mockup .page-head (h1 + description) -- */
	'.oxidns-ui .ox-page-head{margin:0 0 18px}',
	'.oxidns-ui .ox-page-head h1{font-size:20px;font-weight:650;letter-spacing:-.02em;' +
		'line-height:1.25;margin:0 0 4px;color:var(--ox-ink)}',
	'.oxidns-ui .ox-page-head p{font-size:12px;color:var(--ox-mute);margin:0;max-width:840px;line-height:1.55}',

	/* -- KPI cards: semantic left edge per card, refined surface -- */
	'.oxidns-ui .metric-grid{gap:12px}',
	'.oxidns-ui .metric-grid>.metric-card{border-radius:var(--ox-radius);box-shadow:var(--ox-shadow);' +
		'padding:16px 18px;min-height:112px;transition:box-shadow .15s,transform .15s}',
	'.oxidns-ui .metric-grid>.metric-card:hover{box-shadow:0 2px 4px rgba(16,24,40,.06),0 8px 22px rgba(16,24,40,.10)}',
	'.oxidns-ui .metric-grid>.metric-card:before{width:3px;border-radius:3px 0 0 3px}',
	'.oxidns-ui .metric-grid>.metric-card:nth-child(1):before{background:var(--ox-oxy)}',
	'.oxidns-ui .metric-grid>.metric-card:nth-child(2):before{background:var(--ox-oxy)}',
	'.oxidns-ui .metric-grid>.metric-card:nth-child(3):before{background:var(--ox-info)}',
	'.oxidns-ui .metric-grid>.metric-card:nth-child(4):before{background:var(--ox-alert)}',
	'.oxidns-ui .metric-grid>.metric-card:nth-child(5):before{background:var(--ox-accent)}',
	'.oxidns-ui .metric-grid>.metric-card:nth-child(6):before{background:var(--ox-quiet)}',
	'.oxidns-ui .metric-value{font-size:29px;font-weight:600}',

	/* -- panels: refined cards with subtle shadow -- */
	'.oxidns-ui .metric-panel,.oxidns-ui .ox-details,.oxidns-ui .region-split{' +
		'border-radius:var(--ox-radius);box-shadow:var(--ox-shadow)}',

	/* -- status bar: pill-styled chips like the mockup -- */
	'.oxidns-ui .ox-statusbar{border-radius:var(--ox-radius);box-shadow:var(--ox-shadow)}',

	/* -- section labels: uppercase-ish spacing like mockup -- */
	'.oxidns-ui .metric-section{font-size:11px;letter-spacing:.12em;color:var(--ox-faint)}',

	/* -- form pages: card-ify the primary cbi-section blocks -- */
	'.oxidns-ui .cbi-section{border:1px solid var(--ox-line);border-radius:var(--ox-radius);' +
		'background:var(--ox-surface);box-shadow:var(--ox-shadow);padding:16px 18px;margin:0 0 14px}',
	'.oxidns-ui .cbi-section>h3,.oxidns-ui .cbi-section>.cbi-section-title{' +
		'font-size:13px;font-weight:600;color:var(--ox-ink);margin:0 0 12px;padding-bottom:9px;' +
		'border-bottom:1px solid var(--ox-line)}',
	'.oxidns-ui h2{font-size:17px;font-weight:650;letter-spacing:-.01em;color:var(--ox-ink);' +
		'margin:0 0 14px;padding:0 0 11px;border-bottom:1px solid var(--ox-line)}',

	/* -- prewarm: distinguish fixed vs dynamic mechanisms visually -- */
	'.oxidns-ui .oxidns-warm-status{border-left:3px solid var(--ox-accent)}',

	/* -- badges: slightly stronger presence -- */
	'.oxidns-ui .metric-badge{font-weight:600;letter-spacing:.02em}',

	/* -- responsive ===== */
	'@media (max-width:900px){' +
		'.oxidns-ui .metric-panels,.oxidns-ui .ox-ratio-panels,.oxidns-ui .ox-deep-grid,' +
		'.oxidns-ui .oxidns-link-grid{grid-template-columns:1fr}' +
		'.oxidns-ui .oxidns-plugins{grid-template-columns:1fr}' +
		'.oxidns-ui .region-splits{grid-template-columns:1fr}' +
		'.oxidns-ui .oxidns-cp__fields{grid-template-columns:1fr}}',
	'@media (max-width:600px){' +
		'.oxidns-ui .metric-grid,.oxidns-ui .metric-fold .metric-grid{grid-template-columns:minmax(0,1fr)}' +
		'.oxidns-ui .all-metrics-search{max-width:100%}' +
		'.oxidns-ui .domain-filters{align-items:stretch}' +
		'.oxidns-ui .domain-filter{flex:1 1 100%}' +
		'.oxidns-ui.oxidns-cp-modal-backdrop{padding:0}' +
		'.oxidns-ui .oxidns-cp-modal{width:100%;height:100vh;max-height:100vh;border:0;border-radius:0}' +
		'.oxidns-ui .oxidns-cp-modal__kv,.oxidns-ui .oxidns-kv{grid-template-columns:1fr;gap:.1rem}' +
		'.oxidns-ui .oxidns-cp__actions .btn{width:100%}}',
	'@media (prefers-reduced-motion:reduce){.oxidns-ui *{transition:none!important;animation:none!important}}'
].join('\n');

function inject() {
	if (document.getElementById(STYLE_ID))
		return;

	var style = document.createElement('style');
	style.id = STYLE_ID;
	style.type = 'text/css';
	if (style.styleSheet)
		style.styleSheet.cssText = STYLES_CSS;
	else
		style.appendChild(document.createTextNode(STYLES_CSS));

	var head = document.getElementsByTagName('head')[0];
	if (head)
		head.appendChild(style);
}

/* Apply the design-system scope class to a rendered view root. Views call
 * this from render(); it is safe to call repeatedly. */
function scope(node) {
	if (node && node.classList)
		node.classList.add('oxidns-ui');
	return node;
}

return baseclass.extend({
	inject: inject,
	scope: scope
});
