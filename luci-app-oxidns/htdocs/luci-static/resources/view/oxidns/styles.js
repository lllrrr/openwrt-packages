'require baseclass';

/*
 * Single stylesheet entry point for the OxiDNS views.
 *
 * Previously the metrics dashboard and the diagnostics probe each injected
 * their own <style> block, while the settings panel sprinkled inline styles
 * over its rows. That made theme overrides and small-screen behaviour depend
 * on which tab happened to be opened first. All OxiDNS-specific CSS now lives
 * here; inject() is idempotent and can be called by any view.
 */

var STYLE_ID = 'oxidns-view-styles';

var STYLES_CSS = [
	/* Shared form and status primitives (settings panel). */
	'.oxidns-field-label{width:240px;flex:0 0 240px}',
	'.oxidns-field-hint{margin-top:.35em}',
	'.oxidns-inline-gap{margin-right:.5em}',
	'.oxidns-title-gap{margin-bottom:.35em}',
	'.oxidns-field-gap{margin-top:.5em}',
	'.oxidns-section-gap{margin:1em 0}',
	'.oxidns-section-gap-sm{margin:.75em 0}',
	'.oxidns-label-block{display:block;margin-bottom:.35em}',
	'.oxidns-mono-input{width:100%;box-sizing:border-box;font-family:monospace}',
	'.oxidns-status{margin-top:1em}',
	'.oxidns-readonly-row{display:inline-flex;align-items:center;gap:.6rem;max-width:100%}',
	'.oxidns-readonly-value{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
		'font-size:12px;word-break:break-all;user-select:all;color:inherit}',
	'.oxidns-copy-button{flex:0 0 auto;padding:.15rem .5rem;font-size:11px}',
	'.oxidns-button-row{display:flex;flex-wrap:wrap;gap:.5em}',
	'.oxidns-service-links{align-items:center;gap:.75em}',

	/* Metrics dashboard cards, badges and tables. */
	'.metric-section{margin:18px 0 8px;font-size:14px;font-weight:500}',
	'.metric-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:8px}',
	'.metric-card{background:var(--bg-secondary,rgba(0,0,0,.04));border-radius:10px;padding:14px 16px;min-height:112px}',
	'.metric-card-repeat{border:1px solid #8b5cf6;background:rgba(139,92,246,.07)}',
	'.badge-repeat{display:inline-block;font-size:11px;padding:2px 8px;border-radius:6px;margin-top:8px;background:rgba(139,92,246,.16);color:#6d28d9}',
	'.all-metrics-search{width:100%;max-width:420px;padding:8px 12px;margin-bottom:6px;border:1px solid var(--border-color,#ddd);border-radius:8px;background:var(--bg-secondary,rgba(0,0,0,.04));color:inherit;font-size:13px}',
	'.all-metrics-hint{font-size:12px;opacity:.7;margin-bottom:10px}',
	'.metric-fold{border:1px solid var(--border-color,#ddd);border-radius:10px;padding:10px 16px;margin-top:10px}',
	'.metric-fold summary{cursor:pointer;font-size:13px;font-weight:500}',
	'.metric-fold .metric-grid{margin-top:12px}',
	'.metric-series{font-size:11px;opacity:.65;margin-top:6px;line-height:1.5;word-break:break-all}',
	'.metric-label{font-size:12px;opacity:.65;margin-bottom:6px}',
	'.metric-value{font-size:26px;font-weight:500;line-height:1.2}',
	'.metric-sub{font-size:12px;opacity:.7;margin-top:6px;line-height:1.5}',
	'.metric-badge{display:inline-block;font-size:11px;padding:2px 8px;border-radius:6px;margin-top:8px}',
	'.badge-info{background:rgba(59,130,246,.12);color:#2563eb}',
	'.badge-good{background:rgba(16,185,129,.12);color:#059669}',
	'.badge-warn{background:rgba(245,158,11,.14);color:#b45309}',
	'.badge-neutral{background:rgba(100,116,139,.12);color:#475569}',
	'.metric-panels{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px;margin-top:12px}',
	'.metric-panel{border:1px solid var(--border-color,#ddd);border-radius:10px;padding:14px 16px}',
	'.metric-panel-title{font-size:13px;font-weight:500;margin-bottom:10px}',
	'.metric-note{font-size:12px;opacity:.7;margin-top:10px;line-height:1.6}',
	'.metric-chart{display:block}',
	'.chart-grid{stroke:var(--border-color,#ddd);stroke-width:1}',
	'.chart-axis{fill:currentColor;font-size:11px;opacity:.6}',
	'.chart-line{fill:none;stroke:#3b82f6;stroke-width:2}',
	'.chart-dot{fill:#3b82f6}',
	'.stack-bar{display:flex;height:22px;border-radius:4px;overflow:hidden;background:rgba(0,0,0,.05)}',
	'.stack-seg{min-width:1px}',
	'.stack-legend{display:flex;flex-wrap:wrap;gap:6px 16px;margin-top:10px;font-size:12px;opacity:.8}',
	'.legend-item{display:inline-flex;align-items:center;gap:4px}',
	'.legend-item i{width:8px;height:8px;border-radius:2px;display:inline-block}',
	'.series-1{background:#3b82f6}.series-2{background:#14b8a6}.series-3{background:#f97316}',
	'.series-4{background:#8b5cf6}.series-5{background:#ec4899}.series-6{background:#f59e0b}',
	'.series-7{background:#10b981}.series-8{background:#ef4444}.series-9{background:#64748b}',
	'.metric-table{width:100%;font-size:12px}',
	'.metric-table th,.metric-table td{padding:6px 8px;border-bottom:1px solid var(--border-color,#eee);text-align:left}',
	'.metric-k{opacity:.7}',
	'.rate-cell{display:flex;align-items:center;gap:8px}',
	'.rate-bar{width:90px;height:8px;background:rgba(0,0,0,.08);border-radius:4px;overflow:hidden}',
	'.rate-fill{height:100%;border-radius:4px}',
	'.domain-panel{margin-top:4px}',
	'.domain-filters{display:flex;flex-wrap:wrap;gap:10px;align-items:end;margin-bottom:12px}',
	'.domain-filter{display:flex;flex-direction:column;gap:4px;font-size:12px}',
	'.domain-filter span{opacity:.7}',
	'.domain-table-wrap{overflow-x:auto}',
	'.domain-table{width:100%;font-size:12px;border-collapse:collapse}',
	'.domain-table th,.domain-table td{padding:6px 8px;border-bottom:1px solid var(--border-color,#eee);text-align:left;white-space:nowrap}',
	'.domain-name{font-family:monospace;max-width:360px;overflow:hidden;text-overflow:ellipsis}',
	'.domain-cat{font-size:11px;padding:2px 6px;border-radius:4px;background:rgba(100,116,139,.12)}',
	'.cat-block,.cat-security{background:rgba(100,116,139,.12);color:#475569}',
	'.cat-no_wanted{background:rgba(245,158,11,.14);color:#b45309}',
	'.cat-cn_geo,.cat-cn_learned{background:rgba(16,185,129,.12);color:#059669}',

	/* Diagnostics upstream probe. */
	'.oxidns-cp{--cp-accent:#2f7f7a;--cp-line:rgba(127,127,127,.26);--cp-soft:rgba(127,127,127,.07);color:inherit}',
	'.oxidns-cp__grid{display:grid;grid-template-columns:minmax(0,1.9fr) minmax(14rem,.85fr);gap:1.1rem;align-items:start}',
	'.oxidns-cp__panel{border:1px solid var(--cp-line);border-left:3px solid var(--cp-accent);background:var(--cp-soft);padding:1rem 1.1rem}',
	'.oxidns-cp__panel--side{border-left-color:var(--cp-line)}',
	'.oxidns-cp__group+.oxidns-cp__group{margin-top:1rem;padding-top:1rem;border-top:1px solid var(--cp-line)}',
	'.oxidns-cp__group-title{font-size:.92rem;font-weight:600;margin:0 0 .75rem;line-height:1.3}',
	'.oxidns-cp__fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.85rem 1rem}',
	'.oxidns-cp__field{min-width:0}',
	'.oxidns-cp__field--full{grid-column:1/-1}',
	'.oxidns-cp__label{display:block;font-size:.83rem;font-weight:600;margin-bottom:.35rem;line-height:1.3}',
	'.oxidns-cp__input{width:100%;box-sizing:border-box;font-variant-numeric:tabular-nums}',
	'.oxidns-cp__input:focus{outline:2px solid var(--cp-accent);outline-offset:1px}',
	'.oxidns-cp__hint{display:block;margin-top:.35rem;font-size:.76rem;line-height:1.4;opacity:.78}',
	'.oxidns-cp__panel--side .btn{width:100%;margin-top:.25rem}',
	'.oxidns-cp__meta{margin:1rem 0 0;font-size:.78rem;line-height:1.5;opacity:.82}',
	'.oxidns-cp__status{min-height:1.4em;margin-top:1rem;font-size:.85rem}',
	'.oxidns-cp-modal-backdrop{position:fixed;inset:0;z-index:9999;background:rgba(12,18,20,.55);display:flex;align-items:center;justify-content:center;padding:2vh 2vw}',
	'.oxidns-cp-modal{width:min(76rem,100%);max-height:94vh;display:flex;flex-direction:column;background:#fbfcfc;color:#202425;border:1px solid #c9d2d2;border-radius:4px;box-shadow:0 18px 48px rgba(0,0,0,.28);overflow:hidden}',
	'.oxidns-cp-modal__head{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.85rem 1.2rem;border-bottom:1px solid #c9d2d2;background:#eef3f3}',
	'.oxidns-cp-modal__title{font-weight:600;font-size:1rem;line-height:1.3}',
	'.oxidns-cp-modal__sub{display:block;font-size:.78rem;opacity:.72;margin-top:.15rem;word-break:break-all}',
	'.oxidns-cp-modal__body{padding:1rem 1.2rem 1.4rem;overflow:auto;font-size:.875rem;line-height:1.45}',
	'.oxidns-cp-modal__section{margin:0 0 1.15rem}',
	'.oxidns-cp-modal__section-title{font-size:.9rem;font-weight:600;margin:0 0 .45rem;padding-bottom:.3rem;border-bottom:1px solid #c9d2d2}',
	'.oxidns-cp-modal__kv{display:grid;grid-template-columns:minmax(11rem,18rem) 1fr;gap:.35rem 1rem;padding:.28rem 0;border-bottom:1px dotted rgba(0,0,0,.12)}',
	'.oxidns-cp-modal__key{font-weight:600;color:#4b5a5a}',
	'.oxidns-cp-modal__mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.82rem;white-space:pre-wrap;word-break:break-word}',
	'.oxidns-cp-modal__result{margin-left:1rem;opacity:.9}',
	'.oxidns-cp-modal__raw{margin:0;padding:.8rem;background:#111820;color:#dce7e7;border-radius:2px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:.8rem}',

	/* Two-column probe grids collapse a little before the phone breakpoint. */
	'@media (max-width:760px){.oxidns-cp__grid{grid-template-columns:1fr}' +
		'.oxidns-cp__fields{grid-template-columns:1fr}}',

	/* Single phone breakpoint for every OxiDNS view. */
	'@media (max-width:600px){' +
		'.oxidns-field-label{width:auto;flex:0 0 auto}' +
		'.metric-grid,.metric-panels,.metric-fold .metric-grid{grid-template-columns:minmax(0,1fr)}' +
		'.all-metrics-search{max-width:100%}' +
		'.domain-filters{align-items:stretch}' +
		'.domain-filter{flex:1 1 100%}' +
		'.oxidns-cp-modal-backdrop{padding:0}' +
		'.oxidns-cp-modal{width:100%;height:100vh;max-height:100vh;border:0;border-radius:0}' +
		'.oxidns-cp-modal__kv{grid-template-columns:1fr;gap:.1rem}}'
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

return baseclass.extend({
	inject: inject
});
