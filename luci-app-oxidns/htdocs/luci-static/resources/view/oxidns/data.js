'require view';
'require view.oxidns.tabs as tabs';
'require view.oxidns.parts.core as corePanel';
'require view.oxidns.parts.geo as geoPanel';

/*
 * Assets page. The core binary and the Geo data are replaceable files that
 * follow the same download -> verify -> replace flow. Grouping them here
 * keeps deployment out of Runtime and Configuration.
 *
 * The rule subscriptions used to have their own tab. They are part of the
 * Geo data now (the category-ads-all and cn tags), so there is nothing
 * left to update separately.
 */
return view.extend({
	load: function() {
		return Promise.all([
			corePanel.load(),
			geoPanel.load()
		]);
	},
	render: function(results) {
		return tabs.build([
			{ id: 'core', title: _('Core'), render: function() { return corePanel.render(results[0]); } },
			{ id: 'geo', title: _('Geo Data'), render: function() { return geoPanel.render(results[1]); } }
		]);
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
