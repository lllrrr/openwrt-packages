'use strict';
'require baseclass';
'require uci';

var CONFIG = 'AdGuardHome';
var SECTION = 'AdGuardHome';
var configMissing = null;

function prepare() {
	if (configMissing != null)
		return Promise.resolve({ missing: configMissing });

	return uci.load(CONFIG).then(function() {
		if (!uci.sections(CONFIG, SECTION).length) {
			configMissing = true;
			uci.add(CONFIG, SECTION, SECTION);
			return { missing: true };
		}
		configMissing = false;
		return { missing: false };
	}, function() {
		// A missing UCI file makes uci/get fail and aborts form.Map.render().
		// Keep the page usable with a read-only synthetic section instead.
		configMissing = true;
		uci.unload(CONFIG);
		uci.state.values[CONFIG] = {};
		uci.add(CONFIG, SECTION, SECTION);
		return { missing: true };
	});
}

function warning() {
	return E('div', { 'class': 'alert-message warning' },
		_('AdGuardHome configuration is missing; restore /etc/config/AdGuardHome.'));
}

return baseclass.extend({
	prepare: prepare,
	warning: warning
});
