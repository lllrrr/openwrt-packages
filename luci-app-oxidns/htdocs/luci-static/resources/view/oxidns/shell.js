'require baseclass';
'require rpc';
'require view.oxidns.styles as styles';

/*
 * OxiDNS Console - unified application shell.
 *
 * Every top-level view is rendered inside one consistent frame: a brand bar,
 * a global status strip, a workspace navigation and a compact footer. This is
 * what turns four independent LuCI pages into a single, coherent product.
 *
 * The shell pulls runtime status on its own so a view only has to call
 * shell.wrap(activeKey, content). Status refresh is best-effort and never
 * blocks or breaks the underlying page.
 */

var callStatus = rpc.declare({
	object: 'luci.oxidns',
	method: 'status',
	expect: {}
});

/* Stable workspace catalogue. href targets the real LuCI routes so browser
 * history, bookmarks and ACLs keep working. activeKey selects the highlight. */
var WORKSPACES = [
	{ key: 'overview', title: _('Dashboard'), desc: _('Health & control'), href: 'admin/services/oxidns/overview', glyph: '\u25C8' },
	{ key: 'metrics',  title: _('Insights'),  desc: _('Traffic & domains'), href: 'admin/services/oxidns/metrics',  glyph: '\u25CE' },
	{ key: 'logs',     title: _('Diagnostics'), desc: _('Probes & logs'), href: 'admin/services/oxidns/logs', glyph: '\u25C7' },
	{ key: 'config',   title: _('Setup'),     desc: _('Rules & core'), href: 'admin/services/oxidns/config',   glyph: '\u25A6' }
];

function workspaceByKey(key) {
	for (var i = 0; i < WORKSPACES.length; i++) {
		if (WORKSPACES[i].key === key)
			return WORKSPACES[i];
	}
	return null;
}

function dash(value) {
	return (value === 0 || value) ? String(value) : '\u2014';
}

function serviceRunning(status) {
	return !!(status && status.service_status && status.service_status.running);
}

function coreInstalled(status) {
	return !!(status && status.core && status.core.installed);
}

function coreVersion(status) {
	return (status && status.core && status.core.version) || '';
}

function statusTone(status) {
	if (!status || status.ok === false)
		return 'bad';
	if (!coreInstalled(status))
		return 'warn';
	if (!serviceRunning(status))
		return 'warn';
	return 'good';
}

function statusText(status) {
	if (!status || status.ok === false)
		return _('Backend unavailable');
	if (!coreInstalled(status))
		return _('Core not installed');
	if (!serviceRunning(status))
		return _('Service stopped');
	return _('Running');
}

/* ---- brand bar -------------------------------------------------------- */

function buildBrand(active) {
	var current = workspaceByKey(active);
	var title = current ? current.title : _('Console');

	return E('div', { 'class': 'ox-shell-brand' }, [
		E('a', {
			'class': 'ox-shell-logo',
			'href': L.url('admin/services/oxidns/overview'),
			'title': _('OxiDNS Console')
		}, [
			E('span', { 'class': 'ox-shell-logo-mark' }, 'O'),
			E('span', { 'class': 'ox-shell-logo-text' }, 'OxiDNS')
		]),
		E('div', { 'class': 'ox-shell-brand-sep' }),
		E('div', { 'class': 'ox-shell-brand-title' }, [
			E('span', { 'class': 'ox-shell-brand-eyebrow' }, _('Console')),
			E('span', { 'class': 'ox-shell-brand-current' }, title)
		]),
		E('div', { 'class': 'ox-shell-status' }, [
			E('span', { 'class': 'ox-shell-status-label' }, _('Fleet health')),
			E('span', {
				'id': 'ox-shell-status-pill',
				'class': 'ox-shell-status-pill tone-bad',
				'data-tone': 'bad'
			}, _('Checking...'))
		])
	]);
}

/* ---- workspace navigation -------------------------------------------- */

function buildNav(active) {
	var items = WORKSPACES.map(function(ws) {
		var on = ws.key === active;
		return E('a', {
			'class': 'ox-shell-nav-item' + (on ? ' active' : ''),
			'href': L.url(ws.href),
			'data-workspace': ws.key
		}, [
			E('span', { 'class': 'ox-shell-nav-glyph' }, ws.glyph),
			E('span', { 'class': 'ox-shell-nav-copy' }, [
				E('b', {}, ws.title),
				E('small', {}, ws.desc)
			])
		]);
	});

	return E('nav', { 'class': 'ox-shell-nav', 'aria-label': _('Workspace navigation') }, items);
}

/* ---- global status strip --------------------------------------------- */

function buildStatusStrip() {
	function cell(id, label) {
		return E('div', { 'class': 'ox-shell-metric' }, [
			E('span', { 'class': 'ox-shell-metric-label' }, label),
			E('span', { 'id': id, 'class': 'ox-shell-metric-value' }, '\u2014')
		]);
	}

	return E('div', { 'class': 'ox-shell-strip' }, [
		cell('ox-shell-metric-service', _('Service')),
		cell('ox-shell-metric-core', _('Core')),
		cell('ox-shell-metric-boot', _('Start on boot')),
		cell('ox-shell-metric-webui', _('WebUI'))
	]);
}

function paintStatus(status) {
	var tone = statusTone(status);
	var pill = document.getElementById('ox-shell-status-pill');
	if (pill) {
		pill.className = 'ox-shell-status-pill tone-' + tone;
		pill.setAttribute('data-tone', tone);
		pill.textContent = statusText(status);
	}

	var boot = status && status.service_status && status.service_status.enabled;
	var webui = status && status.webui && status.webui.installed;
	var fields = {
		'ox-shell-metric-service': serviceRunning(status) ? _('Running') : _('Stopped'),
		'ox-shell-metric-core': coreInstalled(status) ? (coreVersion(status) || _('Installed')) : _('Not installed'),
		'ox-shell-metric-boot': boot ? _('Yes') : _('No'),
		'ox-shell-metric-webui': webui ? _('Installed') : _('Not installed')
	};

	Object.keys(fields).forEach(function(id) {
		var node = document.getElementById(id);
		if (node)
			node.textContent = fields[id];
	});
}

function refreshStatus() {
	return Promise.resolve(callStatus()).then(function(status) {
		if (!status || status.ok === false)
			throw status || {};
		paintStatus(status);
	}).catch(function() {
		var pill = document.getElementById('ox-shell-status-pill');
		if (pill) {
			pill.className = 'ox-shell-status-pill tone-bad';
			pill.setAttribute('data-tone', 'bad');
			pill.textContent = statusText(null);
		}
	});
}

/* ---- footer ----------------------------------------------------------- */

function buildFooter() {
	return E('div', { 'class': 'ox-shell-footer' }, [
		E('span', {}, _('Local-first DNS control for OpenWrt')),
		E('span', { 'class': 'ox-shell-footer-sep' }, '\u00B7'),
		E('span', {}, _('Status updates automatically'))
	]);
}

/* ---- public API ------------------------------------------------------- */

function wrap(active, content) {
	styles.inject();

	var nodes = Array.isArray(content) ? content : [ content ];
	var shell = E('div', { 'class': 'ox-shell' }, [
		E('header', { 'class': 'ox-shell-top' }, [ buildBrand(active), buildStatusStrip() ]),
		buildNav(active),
		E('main', { 'class': 'ox-shell-main' }, nodes),
		buildFooter()
	]);

	/* Status is decorative context: fetch after mount, never block the view. */
	window.setTimeout(refreshStatus, 0);

	return styles.scope(shell);
}

return baseclass.extend({
	wrap: wrap,
	workspaces: function() { return WORKSPACES.slice(); },
	refreshStatus: refreshStatus
});
