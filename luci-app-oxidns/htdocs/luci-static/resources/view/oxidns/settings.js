'require view';
'require view.oxidns.shell as shell';
'require view.oxidns.parts.settings as panel';

// Direct view route for the settings panel; the implementation lives in
// parts/settings.js so the same panel can be embedded in the consolidated view.
return view.extend({
	load: function() {
		return panel.load();
	},
	render: function(data) {
		return shell.wrap('settings', panel.render(data));
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
