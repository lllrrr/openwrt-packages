'use strict';
'require view';
'require form';
'require rpc';
'require view/adguardhome/config as configForm';

var callInterfaces = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getInterfaces',
	expect: { '': {} },
	reject: true
});

var callRedirectStatus = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getRedirectStatus',
	expect: { '': {} },
	reject: true
});

var callSetWebPort = rpc.declare({
	object: 'luci.adguardhome',
	method: 'setWebPort',
	params: [ 'port' ],
	expect: { '': {} },
	reject: true
});

return view.extend({
	load: function() {
		return Promise.all([
			callInterfaces().catch(function() { return { interfaces: [] }; }),
			callRedirectStatus().catch(function() { return {}; }),
			configForm.prepare()
		]).then(function(results) {
			return {
				interfaces: results[0].interfaces || [],
				httpport: results[1].httpport || '',
				configMissing: results[2].missing
			};
		});
	},

	render: function(data) {
		let m, s, o;
		var interfaces = data.interfaces || [];
		var effectivePort = data.httpport || '';

		m = new form.Map('AdGuardHome');
		if (data.configMissing)
			m.readonly = true;

		s = m.section(
			form.TypedSection,
			'AdGuardHome',
			_('Basic Settings')
		);

		s.anonymous = true;
		s.addremove = false;
		s.renderContents = function(cfgsections, nodes) {
			var card = form.TypedSection.prototype.renderContents.call(this, cfgsections, nodes);
			card.classList.add('agh-compact-card', 'agh-base-card');
			return card;
		};

		o = s.option(
			form.Value,
			'httpport',
			_('Browser management port')
		);
		o.datatype = 'port';
		o.placeholder = '3000';
		o.default = '3000';
		o.rmempty = false;
		if (effectivePort) {
			// Show the port AdGuard Home actually uses; its setup wizard and web
			// UI store the listening port in the YAML configuration.
			o.cfgvalue = function() { return effectivePort; };
		}
		var writePort = o.write;
		o.write = function(section_id, value) {
			writePort.call(this, section_id, value);
			effectivePort = value;
			// Keep the YAML listener in sync so AdGuard Home and LuCI agree
			// after the form is applied.
			return callSetWebPort(value).catch(function() {});
		};

		o = s.option(
			form.ListValue,
			'redirect',
			_('DNS handling mode')
		);

		o.value('none', _('Do not handle DNS'));
		o.value('redirect', _('Forward port 53 requests through the firewall (recommended)'));
		o.value('dnsmasq-upstream', _('Run as dnsmasq upstream server'));
		o.value('exchange', _('Use port 53 instead of dnsmasq'));

		o.default = 'none';
		o.rmempty = false;

		o = s.option(
			form.DynamicList,
			'wan_ifname',
			_('Network devices excluded from forwarding'),
			_('DNS requests arriving on these network devices are not forwarded to AdGuardHome')
		);
		o.depends('redirect', 'redirect');
		o.retain = true;
		o.datatype = 'string';
		o.rmempty = true;
		interfaces.filter(function(name) { return name !== 'lo'; }).forEach(function(name) {
			o.value(name, name);
		});

		o = s.option(
			form.Value,
			'binpath',
			_('Bin Path')
		);
		o.default = '/opt/adguardhome/adguardhome';
		o.rmempty = false;

		o = s.option(
			form.Value,
			'configpath',
			_('Config Path')
		);
		o.default = '/etc/adguardhome/adguardhome.yaml';
		o.rmempty = false;

		o = s.option(
			form.Value,
			'workdir',
			_('Work dir')
		);
		o.default = '/tmp/adguardhome';
		o.rmempty = false;

		return m.render().then(function(node) {
			node.classList.add('agh-page');
			var children = [
				E('link', {
					'rel': 'stylesheet', 'href': L.resource('view/adguardhome/compact.css')
				})
			];
			if (data.configMissing)
				children.push(configForm.warning());
			children.push(node);
			return E(children);
		});
	}
});
