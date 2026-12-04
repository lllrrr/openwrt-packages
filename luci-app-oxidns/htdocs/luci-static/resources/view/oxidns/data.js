'require view';
'require view.oxidns.tabs as tabs';
'require view.oxidns.parts.core as corePanel';
'require view.oxidns.parts.rules as rulesPanel';
'require view.oxidns.parts.geo as geoPanel';

/*
 * Assets page. The core binary, rule baseline and Geo data are replaceable
 * files that follow the same download -> verify -> replace flow. Grouping
 * them here keeps deployment out of Runtime and Configuration.
 */
return view.extend({
	load: function() {
		return Promise.all([
			corePanel.load(),
			rulesPanel.load(),
			geoPanel.load()
		]);
	},
	render: function(results) {
		return tabs.build([
			{ id: 'core', title: _('Core'), render: function() { return corePanel.render(results[0]); } },
			{ id: 'rules', title: _('Rules'), render: function() { return rulesPanel.render(results[1]); } },
			{ id: 'geo', title: _('Geo Data'), render: function() { return geoPanel.render(results[2]); } }
		]);
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
