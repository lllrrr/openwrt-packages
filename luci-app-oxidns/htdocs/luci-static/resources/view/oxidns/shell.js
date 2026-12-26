'require baseclass';
'require view.oxidns.styles as styles';

/*
 * OxiDNS Console - lightweight view shell.
 *
 * The old shell carried a brand bar + global status strip (service/core/boot/
 * WebUI) that polled luci.oxidns.status. That row was removed: status belongs
 * to the Runtime/Overview page, where it is rendered by the view itself with
 * richer information. wrap() injects the data-visualisation stylesheet, scopes
 * the content under .oxidns-ui so the CSS cannot leak into the surrounding
 * theme, and renders the mockup-aligned page heading.
 *
 * Navigation stays two-layer, matching LuCI's native habit:
 *   1. Framework layer - the LuCI theme's top menu + the side menu built from
 *      menu.d (Runtime / Metrics / Diagnostics / Configuration). Owned by the
 *      theme; views cannot and must not replace it.
 *   2. View layer - the in-page tabs built by tabs.js (Overview / Domains /
 *      Plugins / All Metrics, etc.).
 *
 * `active` selects the page heading (title + description) from PAGE_META so
 * every view presents the same .ox-page-head block defined in the approved
 * high-fidelity mockups. It is presentation-only: no RPC, UCI, ACL or logic
 * is touched.
 */

/* Page heading copy, aligned with docs/ui-mockup/ (title + one-line brief).
 * Titles reuse the menu.d msgids so the side menu and the page heading agree;
 * every string is an explicit _() literal so the translation catalog covers it. */
var PAGE_META = {
	overview: [ _('Runtime'), _('One screen of OxiDNS health: core and service status, key metrics, prewarm and cache overview, upstream health and recent errors.') ],
	metrics:  [ _('Statistics'), _('Routing share, upstream success rate, cache statistics and abroad-to-CN learning, derived from query records and core metrics.') ],
	logs:     [ _('Diagnostics'), _('Upstream probes, query execution path and live logs for resolving DNS issues.') ],
	config:   [ _('Configuration'), _('YAML configuration editing, DNS hijack, API credentials and core management.') ],
	core:     [ _('Core'), _('Install, update, repair and remove the OxiDNS core with SHA-256 verification.') ],
	data:     [ _('Geo data'), _('Geo data and runtime data files.') ],
	settings: [ _('Settings'), _('Core repository, runtime paths, proxy and API credentials.') ],
	hijack:   [ _('DNS Hijack'), _('Redirect DNS queries from selected networks to OxiDNS.') ],
	prewarm:  [ _('Prewarm'), _('Fixed domain list and dynamic warm keeper.') ]
};

function buildPageHead(active) {
	var meta = PAGE_META[active] || PAGE_META.overview;
	return E('div', { 'class': 'ox-page-head' }, [
		E('h1', {}, meta[0]),
		E('p', {}, meta[1])
	]);
}

function wrap(active, content) {
	styles.inject();
	var nodes = Array.isArray(content) ? content : [ content ];
	var shell = E('div', { 'class': 'ox-shell' },
		E('main', { 'class': 'ox-shell-main' },
			[ buildPageHead(active) ].concat(nodes)));
	return styles.scope(shell);
}

return baseclass.extend({
	wrap: wrap
});
