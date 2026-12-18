'require view';
'require view.oxidns.shell as shell';
'require view.oxidns.parts.overview as panel';

/*
 * Runtime landing page. Status and service control belong together; DNS
 * hijack moved to Configuration because it changes system behaviour rather
 * than describing runtime state. The standalone URL is kept as a shim.
 */
return view.extend({
	load: function() {
		return panel.load();
	},
	render: function(data) {
		return shell.wrap('overview', panel.render(data));
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
