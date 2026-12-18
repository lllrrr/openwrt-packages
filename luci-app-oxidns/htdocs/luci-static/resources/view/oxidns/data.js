'require view';
'require view.oxidns.shell as shell';
'require view.oxidns.tabs as tabs';
'require view.oxidns.parts.core as corePanel';

/*
 * Assets page. Only the core binary is still managed here. Geo data is now
 * downloaded by the core's `download` executor on a cron schedule, so there
 * is no LuCI page left for it (and no rpcd download endpoint either).
 */
return view.extend({
	load: function() {
		return corePanel.load();
	},
	render: function(coreState) {
		return shell.wrap('config', tabs.build([
			{ id: 'core', title: _('Core'), render: function() { return corePanel.render(coreState); } }
		]));
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
