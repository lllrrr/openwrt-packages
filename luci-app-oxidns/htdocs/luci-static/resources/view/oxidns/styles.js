'require baseclass';

/*
 * Single stylesheet entry point for the OxiDNS views.
 *
 * All OxiDNS-specific CSS lives here; inject() is idempotent and can be
 * called by any view. Every rule is scoped under `.oxidns-ui`, which is
 * applied to each view root, so the dark "signal console" skin never leaks
 * into the surrounding LuCI theme or other pages.
 *
 * Design tokens (see design note in project memory):
 *   canvas #0b1220 · surface #131f30 · surface-2 #182639 · line #24344a
 *   ink #e9f0f8 · mute #91a6c0 · faint #6c819d
 *   oxy #3dd9c4 (domestic / cache-hit / live) · its -dim = upstream request
 *   warm #f6a45b (abroad) · its -dim = upstream request
 *   quiet #7c90aa (other) · alert #ff7a90 (blocked sentinel)
 * Numbers use a monospace stack with tabular figures; semantic colour pairs
 * are light=dark = cache hit/request so the hue itself carries meaning.
 */

var STYLE_ID = 'oxidns-view-styles';

var STYLES_CSS = [
	/* ===== token scope ===== */
	'.oxidns-ui{--ox-canvas:#0b1220;--ox-surface:#131f30;--ox-surface-2:#182639;--ox-line:#24344a;' +
		'--ox-ink:#e9f0f8;--ox-mute:#91a6c0;--ox-faint:#6c819d;' +
		'--ox-oxy:#3dd9c4;--ox-oxy-dim:#1c6f6a;--ox-warm:#f6a45b;--ox-warm-dim:#985f32;' +
		'--ox-quiet:#7c90aa;--ox-alert:#ff7a90;' +
		'--ox-mono:"SF Mono",ui-monospace,"JetBrains Mono","Cascadia Code",Consolas,monospace;' +
		'color:var(--ox-ink);font-family:inherit;line-height:1.5}',
	'.oxidns-ui *{box-sizing:border-box}',

	/* ===== page canvas ===== */
	'.oxidns-ui{background:var(--ox-canvas);border:1px solid var(--ox-line);border-radius:10px;padding:20px 22px 26px;margin:6px 0 18px}',
	'.oxidns-ui .cbi-map,.oxidns-ui .oxidns-tab-group,.oxidns-ui>[data-tab]{background:transparent;border:0;margin:0;padding:0}',

	/* ===== app shell: brand bar + workspace nav + status strip ===== */
	'.oxidns-ui .ox-shell{margin:-6px -8px 0}',
	'.oxidns-ui .ox-shell-top{display:flex;align-items:center;justify-content:space-between;gap:16px;' +
		'flex-wrap:wrap;padding:2px 2px 14px;border-bottom:1px solid var(--ox-line)}',
	'.oxidns-ui .ox-shell-brand{display:flex;align-items:center;gap:12px;flex-wrap:wrap}',
	'.oxidns-ui .ox-shell-logo{display:inline-flex;align-items:center;gap:9px;text-decoration:none}',
	'.oxidns-ui .ox-shell-logo-mark{display:inline-flex;align-items:center;justify-content:center;' +
		'width:30px;height:30px;border-radius:8px;font-size:16px;font-weight:700;' +
		'color:var(--ox-canvas);background:linear-gradient(135deg,var(--ox-oxy),#2aa8b8)}',
	'.oxidns-ui .ox-shell-logo-text{font-size:16px;font-weight:700;letter-spacing:.02em;color:var(--ox-ink)}',
	'.oxidns-ui .ox-shell-brand-sep{width:1px;height:22px;background:var(--ox-line)}',
	'.oxidns-ui .ox-shell-brand-title{display:flex;flex-direction:column;line-height:1.25}',
	'.oxidns-ui .ox-shell-brand-eyebrow{font-size:9.5px;letter-spacing:.18em;text-transform:uppercase;color:var(--ox-faint)}',
	'.oxidns-ui .ox-shell-brand-current{font-size:13.5px;font-weight:600;color:var(--ox-ink)}',
	'.oxidns-ui .ox-shell-status{display:flex;align-items:center;gap:9px;margin-left:6px}',
	'.oxidns-ui .ox-shell-status-label{font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--ox-faint)}',
	'.oxidns-ui .ox-shell-status-pill{font-family:var(--ox-mono);font-size:11px;padding:4px 10px;border-radius:999px;' +
		'border:1px solid var(--ox-line);color:var(--ox-mute);background:var(--ox-surface-2);white-space:nowrap}',
	'.oxidns-ui .ox-shell-status-pill.tone-good{color:var(--ox-oxy);border-color:rgba(61,217,196,.35);background:rgba(61,217,196,.08)}',
	'.oxidns-ui .ox-shell-status-pill.tone-warn{color:var(--ox-warm);border-color:rgba(246,164,91,.35);background:rgba(246,164,91,.08)}',
	'.oxidns-ui .ox-shell-status-pill.tone-bad{color:var(--ox-alert);border-color:rgba(255,122,144,.35);background:rgba(255,122,144,.08)}',
	'.oxidns-ui .ox-shell-strip{display:flex;gap:10px;flex-wrap:wrap}',
	'.oxidns-ui .ox-shell-metric{display:flex;flex-direction:column;gap:2px;min-width:80px;' +
		'padding:6px 12px;border:1px solid var(--ox-line);border-radius:7px;background:var(--ox-surface)}',
	'.oxidns-ui .ox-shell-metric-label{font-size:9.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--ox-faint)}',
	'.oxidns-ui .ox-shell-metric-value{font-family:var(--ox-mono);font-size:12px;color:var(--ox-ink);white-space:nowrap}',
	/* workspace nav: task-oriented primary navigation */
	'.oxidns-ui .ox-shell-nav{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:14px 0 18px}',
	'.oxidns-ui .ox-shell-nav-item{display:flex;align-items:center;gap:10px;text-decoration:none;' +
		'padding:11px 13px;border:1px solid var(--ox-line);border-radius:9px;background:var(--ox-surface);' +
		'transition:border-color .15s,background .15s,transform .15s}',
	'.oxidns-ui .ox-shell-nav-item:hover{border-color:var(--ox-oxy-dim);background:var(--ox-surface-2);transform:translateY(-1px)}',
	'.oxidns-ui .ox-shell-nav-item.active{border-color:var(--ox-oxy);background:rgba(61,217,196,.07)}',
	'.oxidns-ui .ox-shell-nav-glyph{display:inline-flex;align-items:center;justify-content:center;' +
		'width:30px;height:30px;flex:0 0 auto;border-radius:7px;font-size:15px;' +
		'color:var(--ox-mute);background:var(--ox-surface-2);border:1px solid var(--ox-line)}',
	'.oxidns-ui .ox-shell-nav-item.active .ox-shell-nav-glyph{color:var(--ox-oxy);border-color:rgba(61,217,196,.35);background:rgba(61,217,196,.1)}',
	'.oxidns-ui .ox-shell-nav-copy{display:flex;flex-direction:column;min-width:0;line-height:1.3}',
	'.oxidns-ui .ox-shell-nav-copy b{font-size:12.5px;font-weight:600;color:var(--ox-ink)}',
	'.oxidns-ui .ox-shell-nav-copy small{font-size:10px;color:var(--ox-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.oxidns-ui .ox-shell-nav-item.active .ox-shell-nav-copy small{color:var(--ox-mute)}',
	'.oxidns-ui .ox-shell-main{min-width:0}',
	'.oxidns-ui .ox-shell-footer{display:flex;align-items:center;gap:8px;flex-wrap:wrap;' +
		'margin-top:22px;padding-top:12px;border-top:1px solid var(--ox-line);' +
		'font-size:10.5px;color:var(--ox-faint)}',
	'.oxidns-ui .ox-shell-footer-sep{opacity:.6}',

	/* ===== tab bar (LuCI cbi-tabmenu) ===== */
	'.oxidns-ui .cbi-tabmenu{display:flex;flex-wrap:wrap;gap:2px;border:0;border-bottom:1px solid var(--ox-line);' +
		'background:transparent;padding:0;margin:0 0 18px;list-style:none}',
	'.oxidns-ui .cbi-tabmenu>li{margin:0;padding:0;border:0;background:transparent}',
	'.oxidns-ui .cbi-tabmenu>li>a{display:block;font-size:12px;letter-spacing:.04em;' +
		'color:var(--ox-mute);background:transparent;border:0;border-bottom:2px solid transparent;' +
		'padding:6px 12px 8px;margin:0 -1px 0 0;text-decoration:none;transition:color .15s,border-color .15s}',
	'.oxidns-ui .cbi-tabmenu>li>a:hover{color:var(--ox-ink);background:transparent}',
	'.oxidns-ui .cbi-tabmenu>li.cbi-tab>a{color:var(--ox-ink);border-bottom-color:var(--ox-oxy);background:transparent}',
	'.oxidns-ui .cbi-tabmenu>li.cbi-tab-disabled>a{color:var(--ox-faint);background:transparent}',

	/* ===== headings ===== */
	'.oxidns-ui h1,.oxidns-ui h2{font-size:19px;font-weight:600;letter-spacing:-.01em;margin:0 0 6px;color:var(--ox-ink)}',
	'.oxidns-ui h3{font-size:15px;font-weight:600;margin:0 0 10px;color:var(--ox-ink)}',
	'.oxidns-ui .cbi-map-descr,.oxidns-ui .cbi-section-descr{color:var(--ox-mute);font-size:12px;line-height:1.6;margin:0 0 16px}',

	/* ===== section label / blocks ===== */
	'.oxidns-ui .cbi-section{border:1px solid var(--ox-line);border-radius:9px;background:var(--ox-surface);' +
		'padding:16px 18px;margin:0 0 14px}',
	'.oxidns-ui .cbi-section>h3:first-child{margin-top:0}',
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
	'.oxidns-ui .badge-repeat{background:rgba(139,92,246,.1);color:#b79bff;border-color:rgba(139,92,246,.26)}',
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
	'.oxidns-ui .ox-details>summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:9px;padding:12px 16px;' +
		'font-size:12.5px;font-weight:600;color:var(--ox-ink);user-select:none}',
	'.oxidns-ui .ox-details>summary::-webkit-details-marker{display:none}',
	'.oxidns-ui .ox-details>summary:hover{background:rgba(61,217,196,.04)}',
	'.oxidns-ui .ox-details>summary .ox-chev{transition:transform .2s;color:var(--ox-faint)}',
	'.oxidns-ui .ox-details[open]>summary .ox-chev{transform:rotate(90deg)}',
	'.oxidns-ui .ox-details>summary .metric-note{margin:0 0 0 auto;font-weight:400}',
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
	'.oxidns-ui .metric-stack{display:flex;flex-direction:column;gap:12px;min-width:0}',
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

	/* ===== forms (settings / config / hijack / prewarm) ===== */
	'.oxidns-ui .cbi-value{border:0;border-bottom:1px solid var(--ox-line);padding:12px 0;align-items:flex-start}',
	'.oxidns-ui .cbi-value:last-child{border-bottom:0}',
	'.oxidns-ui .cbi-value-title,.oxidns-ui .oxidns-field-label{color:var(--ox-ink);font-size:12.5px;font-weight:500}',
	'.oxidns-ui .cbi-value-description,.oxidns-ui .oxidns-field-hint{color:var(--ox-faint);font-size:11px;line-height:1.55;margin-top:4px}',
	'.oxidns-ui input[type=text],.oxidns-ui input[type=password],.oxidns-ui input[type=number],' +
		'.oxidns-ui select,.oxidns-ui textarea,.oxidns-ui .cbi-input-text,.oxidns-ui .cbi-input-select,' +
		'.oxidns-ui .cbi-input-textarea,.oxidns-ui .oxidns-mono-input{' +
		'background:var(--ox-surface-2)!important;color:var(--ox-ink)!important;' +
		'border:1px solid var(--ox-line)!important;border-radius:6px;padding:7px 10px;font-size:12.5px}',
	'.oxidns-ui input:focus,.oxidns-ui select:focus,.oxidns-ui textarea:focus{' +
		'outline:2px solid var(--ox-oxy)!important;outline-offset:1px;border-color:var(--ox-oxy)!important}',
	'.oxidns-ui input[type=checkbox],.oxidns-ui input[type=radio]{accent-color:var(--ox-oxy)}',
	'.oxidns-ui label{color:var(--ox-ink)}',

	/* ===== buttons ===== */
	'.oxidns-ui .btn,.oxidns-ui .cbi-button{font-size:12px;border-radius:6px;padding:6px 12px;' +
		'border:1px solid var(--ox-line);background:var(--ox-surface-2);color:var(--ox-mute);' +
		'text-decoration:none;display:inline-block;transition:color .15s,border-color .15s,background .15s}',
	'.oxidns-ui .btn:hover,.oxidns-ui .cbi-button:hover{color:var(--ox-ink);border-color:var(--ox-oxy);background:rgba(61,217,196,.06)}',
	'.oxidns-ui .cbi-button-action,.oxidns-ui .cbi-button-positive{color:var(--ox-oxy);border-color:rgba(61,217,196,.34)}',
	'.oxidns-ui .cbi-button-negative{color:var(--ox-alert);border-color:rgba(255,122,144,.34)}',
	'.oxidns-ui .cbi-button-neutral{color:var(--ox-mute)}',
	'.oxidns-ui .cbi-button-row,.oxidns-ui .oxidns-button-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
	'.oxidns-ui .oxidns-service-links{align-items:center;gap:12px}',

	/* ===== alerts / status ===== */
	'.oxidns-ui .alert-message{border-radius:7px;padding:10px 14px;font-size:12px;margin:10px 0;border:1px solid var(--ox-line);background:var(--ox-surface-2)}',
	'.oxidns-ui .alert-message.error{color:var(--ox-alert);border-color:rgba(255,122,144,.3);background:rgba(255,122,144,.07)}',
	'.oxidns-ui .alert-message.info{color:var(--ox-oxy);border-color:rgba(61,217,196,.3);background:rgba(61,217,196,.07)}',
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

	/* ===== diagnostics upstream probe ===== */
	'.oxidns-ui .oxidns-cp{--cp-accent:var(--ox-oxy);--cp-line:var(--ox-line);--cp-soft:var(--ox-surface);color:var(--ox-ink)}',
	'.oxidns-ui .oxidns-cp__grid{display:grid;grid-template-columns:minmax(0,1.9fr) minmax(14rem,.85fr);gap:14px;align-items:start}',
	'.oxidns-ui .oxidns-cp__panel{border:1px solid var(--ox-line);border-left:3px solid var(--ox-oxy);' +
		'background:var(--ox-surface);padding:16px 18px;border-radius:0 8px 8px 0}',
	'.oxidns-ui .oxidns-cp__panel--side{border-left-color:var(--ox-line)}',
	'.oxidns-ui .oxidns-cp__group+.oxidns-cp__group{margin-top:16px;padding-top:16px;border-top:1px solid var(--ox-line)}',
	'.oxidns-ui .oxidns-cp__group-title{font-size:13px;font-weight:600;margin:0 0 12px;line-height:1.3;color:var(--ox-ink)}',
	'.oxidns-ui .oxidns-cp__fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 16px}',
	'.oxidns-ui .oxidns-cp__field{min-width:0}',
	'.oxidns-ui .oxidns-cp__field--full{grid-column:1/-1}',
	'.oxidns-ui .oxidns-cp__label{display:block;font-size:11.5px;font-weight:500;margin-bottom:5px;color:var(--ox-mute)}',
	'.oxidns-ui .oxidns-cp__input{width:100%;box-sizing:border-box;font-variant-numeric:tabular-nums}',
	'.oxidns-ui .oxidns-cp__input:focus{outline:2px solid var(--ox-oxy);outline-offset:1px}',
	'.oxidns-ui .oxidns-cp__hint{display:block;margin-top:5px;font-size:10.5px;line-height:1.45;color:var(--ox-faint)}',
	'.oxidns-ui .oxidns-cp__panel--side .btn{width:100%;margin-top:4px}',
	'.oxidns-ui .oxidns-cp__meta{margin:16px 0 0;font-size:10.5px;line-height:1.55;color:var(--ox-faint)}',
	'.oxidns-ui .oxidns-cp__status{min-height:1.4em;margin-top:16px;font-size:12px}',
	'.oxidns-ui .oxidns-cp-modal-backdrop{position:fixed;inset:0;z-index:9999;background:rgba(4,8,16,.72);' +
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
	'.oxidns-ui .oxidns-plugins>.metric-panel{margin-bottom:12px}',
	'.oxidns-ui .oxidns-cp-status{margin-bottom:12px}',
	'.oxidns-ui .oxidns-cp-body{display:flex;flex-direction:column;gap:6px}',
	'.oxidns-ui .oxidns-cp-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 0;border-bottom:1px solid var(--ox-line)}',
	'.oxidns-ui .oxidns-cp-row:last-child{border-bottom:0}',
	'.oxidns-ui .oxidns-cp-name{font-family:var(--ox-mono);font-size:12px;flex:1 1 240px;word-break:break-all}',
	'.oxidns-ui .oxidns-cp-meta{font-size:11px;color:var(--ox-faint);font-family:var(--ox-mono)}',
	'.oxidns-ui .oxidns-cp-actions{margin-top:8px;display:flex;gap:6px;flex-wrap:wrap}',
	'.oxidns-ui .oxidns-cp-rule{display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid var(--ox-line);font-size:11.5px}',
	/* ===== responsive ===== */
	'@media (max-width:900px){' +
		'.oxidns-ui{padding:16px 14px 20px}' +
		'.oxidns-ui .ox-shell-nav{grid-template-columns:repeat(2,minmax(0,1fr))}' +
		'.oxidns-ui .ox-shell-top{align-items:flex-start}' +
		'.oxidns-ui .metric-panels,.oxidns-ui .oxidns-cp__grid,.oxidns-ui .oxidns-link-grid{grid-template-columns:1fr}' +
		'.oxidns-ui .region-splits{grid-template-columns:1fr}' +
		'.oxidns-ui .oxidns-cp__fields{grid-template-columns:1fr}}',
	'@media (max-width:600px){' +
		'.oxidns-ui{padding:14px 10px 18px}' +
		'.oxidns-ui .metric-grid,.oxidns-ui .metric-fold .metric-grid{grid-template-columns:minmax(0,1fr)}' +
		'.oxidns-ui .all-metrics-search{max-width:100%}' +
		'.oxidns-ui .domain-filters{align-items:stretch}' +
		'.oxidns-ui .domain-filter{flex:1 1 100%}' +
		'.oxidns-ui .oxidns-cp-modal-backdrop{padding:0}' +
		'.oxidns-ui .oxidns-cp-modal{width:100%;height:100vh;max-height:100vh;border:0;border-radius:0}' +
		'.oxidns-ui .oxidns-cp-modal__kv,.oxidns-ui .oxidns-kv{grid-template-columns:1fr;gap:.1rem}}',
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
