'require view';
'require view.oxidns.tabs as tabs';
'require view.oxidns.parts.config as configPanel';
'require view.oxidns.parts.hijack as hijackPanel';
'require view.oxidns.parts.settings as settingsPanel';
'require view.oxidns.parts.prewarm as prewarmPanel';

/*
 * Configuration owns everything that changes how traffic is resolved:
 * the YAML rule chain, LAN DNS interception, plugin/runtime settings and the
 * cache warming policy. Keeping these as sibling tabs makes the parent name
 * mean one thing instead of mixing state, deployment and diagnostics.
 */
return view.extend({
	load: function() {
		return Promise.all([
			configPanel.load(),
			hijackPanel.load(),
			settingsPanel.load(),
			prewarmPanel.load()
		]);
	},
	render: function(results) {
		return tabs.build([
			{
				id: 'config',
				title: _('Config File'),
				hashes: [ 'config', 'yaml' ],
				render: function() { return configPanel.render(results[0]); }
			},
			{
				id: 'hijack',
				title: _('DNS Hijack'),
				hashes: [ 'hijack' ],
				render: function() { return hijackPanel.render(results[1]); }
			},
			{
				id: 'settings',
				title: _('Settings'),
				hashes: [ 'settings', 'api-credentials' ],
				anchor: 'api-credentials',
				render: function() { return settingsPanel.render(results[2]); }
			},
			{
				id: 'prewarm',
				title: _('Prewarm'),
				hashes: [ 'prewarm' ],
				render: function() { return prewarmPanel.render(results[3]); }
			}
		]);
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
