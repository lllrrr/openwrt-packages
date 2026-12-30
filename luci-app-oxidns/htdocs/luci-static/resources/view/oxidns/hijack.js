'require view';
'require view.oxidns.shell as shell';
'require view.oxidns.parts.hijack as panel';

// Direct view route for the hijack panel; the implementation lives in
// parts/hijack.js so the same panel can be embedded in the consolidated view.
return view.extend({
	load: function() {
		return panel.load();
	},
	render: function(data) {
		return shell.wrap('hijack', panel.render(data));
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
