'require view';
'require view.oxidns.shell as shell';
'require view.oxidns.tabs as tabs';
'require view.oxidns.parts.config as configPanel';
'require view.oxidns.parts.settings as settingsPanel';
'require view.oxidns.parts.hijack as hijackPanel';
'require view.oxidns.parts.prewarm as prewarmPanel';
'require view.oxidns.parts.core as corePanel';

/*
 * Configuration owns everything that changes how traffic is resolved:
 * the YAML rule chain, plugin/runtime settings, LAN DNS interception, the
 * cache warming policy and the core binary itself. Keeping these as sibling
 * tabs means the parent name covers every deployment/configuration action,
 * so no single-item top-level menu is needed.
 */
return view.extend({
	load: function() {
		return Promise.all([
			configPanel.load(),
			settingsPanel.load(),
			hijackPanel.load(),
			prewarmPanel.load(),
			corePanel.load()
		]);
	},
	render: function(results) {
		return shell.wrap('config', tabs.build([
			{
				id: 'config',
				title: _('Config File'),
				hashes: [ 'config', 'yaml' ],
				render: function() { return configPanel.render(results[0]); }
			},
			{
				id: 'settings',
				title: _('Settings'),
				hashes: [ 'settings', 'api-credentials' ],
				anchor: 'api-credentials',
				render: function() { return settingsPanel.render(results[1]); }
			},
			{
				id: 'hijack',
				title: _('DNS Hijack'),
				hashes: [ 'hijack' ],
				render: function() { return hijackPanel.render(results[2]); }
			},
			{
				id: 'prewarm',
				title: _('Prewarm'),
				hashes: [ 'prewarm' ],
				render: function() { return prewarmPanel.render(results[3]); }
			},
			{
				id: 'core',
				title: _('Core'),
				hashes: [ 'core' ],
				render: function() { return corePanel.render(results[4]); }
			}
		]));
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
