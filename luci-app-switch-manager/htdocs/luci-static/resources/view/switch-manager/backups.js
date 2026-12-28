'use strict';

'require view';
'require switch-manager.js.api as api';
'require switch-manager.js.backups as backups';
'require switch-manager.js.pending as pending';
'require switch-manager.js.update as update';

function loadStyles() {
	[ 'common.css', 'responsive.css' ].forEach(function(name) {
		var href = L.resource('switch-manager/css/' + name);

		if (!document.querySelector('link[href="' + href + '"]')) {
			document.head.appendChild(E('link', {
				rel: 'stylesheet',
				type: 'text/css',
				href: href
			}));
		}
	});
}

function errorView() {
	return E('div', { 'class': 'sm-app' }, [
		E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('Backup & Upgrade'))
			])
		]),
		E('div', { 'class': 'sm-error' }, [
			E('strong', {}, _('Backend unavailable')),
			E('p', {}, _('Unable to load configuration backups.')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function() { window.location.reload(); }
			}, _('Retry'))
		])
	]);
}

return view.extend({
	load: function() {
		loadStyles();

		return Promise.all([
			api.status().catch(function() { return null; }),
			api.backups().catch(function() { return null; })
		]).then(function(results) {
			return {
				status: results[0],
				backups: results[1]
			};
		});
	},

	render: function(data) {
		var status = data.status && data.status.status === 'ok' ? data.status.data : null;

		if (!status)
			return errorView();

		var backupData = data.backups && data.backups.status === 'ok' ? data.backups.data : null;
		var children = [
			E('div', { 'class': 'sm-header' }, [
				E('div', {}, [
					E('h2', { 'class': 'sm-title' }, _('Backup & Upgrade'))
				]),
				E('button', {
					'class': 'btn cbi-button',
					'type': 'button',
					'click': function() { window.location.reload(); }
				}, _('Refresh'))
			])
		];

		// A restore leaves a server-side change pending confirmation; the same
		// banner as on the bridge, VLAN and isolation pages belongs here too.
		if (status.pending)
			children.push(pending.banner(status.pending));

		children = children.concat(update.build());
		children = children.concat(backups.build(backupData, function() {
			window.location.reload();
		}));

		return E('div', { 'class': 'sm-app' }, children);
	}
});
