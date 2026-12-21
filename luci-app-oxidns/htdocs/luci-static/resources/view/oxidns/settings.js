'require view';
'require view.oxidns.shell as shell';
'require view.oxidns.parts.settings as panel';

// Compatibility shim: the panel logic lives in parts/settings.js so it can
// be embedded in a consolidated tab container. Keeping this path lets old
// bookmarks and direct URLs continue to work.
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
