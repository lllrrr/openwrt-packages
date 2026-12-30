'require view';
'require view.oxidns.shell as shell';
'require view.oxidns.parts.core as panel';

// Direct view route for the core panel; the implementation lives in
// parts/core.js so the same panel can be embedded in the consolidated view.
return view.extend({
	load: function() {
		return panel.load();
	},
	render: function(data) {
		return shell.wrap('core', panel.render(data));
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
