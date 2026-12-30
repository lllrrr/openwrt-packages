'require view';
'require view.oxidns.shell as shell';
'require view.oxidns.parts.prewarm as panel';

// Direct view route for the prewarm panel; the implementation lives in
// parts/prewarm.js so the same panel can be embedded in the consolidated view.
return view.extend({
	load: function() {
		return panel.load();
	},
	render: function(data) {
		return shell.wrap('prewarm', panel.render(data));
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
