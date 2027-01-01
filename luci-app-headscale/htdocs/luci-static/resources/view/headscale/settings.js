/*
 * Copyright (C) 2026 permails <logo@permails.com>
 *
 * This is free software, licensed under the Apache License, Version 2.0.
 */

'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require rpc';
'require headscale_ui';

var callSetFirewall = rpc.declare({
	object: 'luci.headscale',
	method: 'set_firewall',
	params: [ 'enabled', 'port', 'stun_port', 'skip_headscale_commit' ],
	expect: { code: 0 }
});

var callDetectCerts = rpc.declare({
	object: 'luci.headscale',
	method: 'detect_certs',
	expect: { found: false, type: 'none', cert: '', key: '' }
});

var callGetStorageStatus = rpc.declare({
	object: 'luci.headscale',
	method: 'get_storage_status',
	params: [ 'path' ],
	expect: { }
});

var callSyncDb = rpc.declare({
	object: 'luci.headscale',
	method: 'sync_db',
	expect: { }
});

return view.extend({
	initialOpenFw: false,

	load: function() {
		return Promise.all([
			callDetectCerts(),
			callGetStorageStatus(''),
			uci.load('headscale')
		]);
	},

	render: function(data) {
		var certInfo = data[0] || {};
		var storageInfo = data[1] || {};
		var m, s, o;

		this.initialOpenFw = (uci.get('headscale', 'server', 'open_firewall') === '1');

		m = new form.Map('headscale', _('Headscale - Settings'),
			_('Configure Headscale coordination server options, IP allocation, MagicDNS, and DERP relays.'));

		// Tabbed Section (omit redundant section title so segmented tabs sit cleanly under description)
		s = m.section(form.NamedSection, 'server', 'headscale');
		s.tab('general', _('General'));
		s.tab('ip_prefixes', _('IP Allocation'));
		s.tab('dns', _('MagicDNS'));
		s.tab('derp', _('DERP Relay'));
		s.tab('tls', _('TLS / Security'));
		s.tab('storage', _('Database & Storage'));

		// ------------------- General Tab -------------------
		o = s.taboption('general', form.Flag, 'enabled', _('Enable Headscale Service'),
			_('Enable or disable the Headscale background daemon.'));
		o.rmempty = false;

		o = s.taboption('general', form.Flag, 'open_firewall', _('Open Firewall Port'),
			_('Automatically open WAN firewall ports for Headscale and embedded STUN/DERP when applied.'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('general', form.Value, 'server_url', _('Server URL'),
			_('The URL clients will connect to. Example: http://192.168.1.1:8188 or https://headscale.example.com') + (certInfo.domain ? (' (' + _('Detected SSL Domain: ') + certInfo.domain + ')') : ''));
		o.placeholder = certInfo.domain ? ('https://' + certInfo.domain + ':8188') : 'http://192.168.1.1:8188';
		o.rmempty = false;

		o = s.taboption('general', form.Value, 'listen_addr', _('Listen Address'),
			_('Address and port to bind the Headscale HTTP server.'));
		o.placeholder = '0.0.0.0:8188';
		o.rmempty = false;

		o = s.taboption('general', form.Value, 'metrics_listen_addr', _('Metrics Listen Address'),
			_('Address for Prometheus metrics endpoint (/metrics). Leave empty to disable.'));
		o.placeholder = '127.0.0.1:9090';

		o = s.taboption('general', form.Value, 'grpc_listen_addr', _('gRPC Listen Address'),
			_('Address for internal CLI and gRPC communications.'));
		o.placeholder = '127.0.0.1:50443';

		o = s.taboption('general', form.ListValue, 'log_level', _('Log Level'),
			_('Verbosity level of the system logs.'));
		o.value('trace', _('Trace (Detailed)'));
		o.value('debug', _('Debug'));
		o.value('info', _('Info (Standard)'));
		o.value('warn', _('Warn'));
		o.value('error', _('Error'));
		o.default = 'info';

		o = s.taboption('general', form.ListValue, 'log_format', _('Log Format'),
			_('Output format for log entries.'));
		o.value('text', _('Plain Text'));
		o.value('json', _('JSON'));
		o.default = 'text';

		o = s.taboption('general', form.Value, 'ephemeral_node_inactivity_timeout', _('Ephemeral Node Inactivity Timeout'),
			_('Timeout after which inactive ephemeral nodes are automatically deleted (e.g. 30m, 1h).'));
		o.placeholder = '30m';
		o.default = '30m';

		// ------------------- IP Allocation Tab -------------------
		o = s.taboption('ip_prefixes', form.Value, 'v4', _('IPv4 Overlay Prefix'),
			_('Virtual IPv4 subnet pool allocated to Tailscale nodes. Default 100.64.0.0/10.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'ip_prefixes';
		o.placeholder = '100.64.0.0/10';
		o.default = '100.64.0.0/10';
		o.datatype = 'cidr4';

		o = s.taboption('ip_prefixes', form.Value, 'v6', _('IPv6 Overlay Prefix'),
			_('Virtual IPv6 subnet pool allocated to Tailscale nodes. Default fd7a:115c:a1e0::/48.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'ip_prefixes';
		o.placeholder = 'fd7a:115c:a1e0::/48';
		o.default = 'fd7a:115c:a1e0::/48';
		o.datatype = 'cidr6';

		o = s.taboption('ip_prefixes', form.ListValue, 'allocation', _('IP Allocation Strategy'),
			_('Strategy for assigning virtual IP addresses to new nodes.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'ip_prefixes';
		o.value('sequential', _('Sequential'));
		o.value('random', _('Random (Recommended)'));
		o.default = 'sequential';

		// ------------------- MagicDNS Tab -------------------
		o = s.taboption('dns', form.Flag, 'magic_dns', _('Enable MagicDNS'),
			_('Automatically register node hostnames as reachable DNS records.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'dns';
		o.default = '1';

		o = s.taboption('dns', form.Value, 'base_domain', _('Base Domain'),
			_('Domain suffix used for MagicDNS (e.g. example.com or home.internal).'));
		o.uciconfig = 'headscale';
		o.ucisection = 'dns';
		o.placeholder = 'example.com';
		o.default = 'example.com';
		o.depends('magic_dns', '1');

		o = s.taboption('dns', form.DynamicList, 'nameservers', _('Upstream Nameservers'),
			_('DNS resolvers pushed to connected Tailscale clients (e.g. 223.5.5.5, 119.29.29.29, 1.1.1.1).'));
		o.uciconfig = 'headscale';
		o.ucisection = 'dns';
		o.placeholder = '223.5.5.5';

		o = s.taboption('dns', form.DynamicList, 'search_domains', _('Search Domains'),
			_('Custom search domains pushed to Tailscale clients.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'dns';

		// ------------------- DERP Relay Tab -------------------
		o = s.taboption('derp', form.Flag, 'embedded_enabled', _('Enable Embedded DERP Server'),
			_('Run an embedded DERP relay on this router for NAT traversal.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'derp';
		o.default = '0';

		o = s.taboption('derp', form.Value, 'stun_listen_addr', _('STUN Listen Address'),
			_('UDP address for STUN NAT discovery.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'derp';
		o.placeholder = '0.0.0.0:3478';
		o.default = '0.0.0.0:3478';
		o.depends('embedded_enabled', '1');

		o = s.taboption('derp', form.Value, 'region_id', _('DERP Region ID'),
			_('Numeric ID for embedded DERP region (default 999).'));
		o.uciconfig = 'headscale';
		o.ucisection = 'derp';
		o.placeholder = '999';
		o.default = '999';
		o.depends('embedded_enabled', '1');

		o = s.taboption('derp', form.Value, 'region_name', _('DERP Region Name'),
			_('Human-readable name for embedded DERP region.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'derp';
		o.placeholder = 'Headscale Embedded DERP';
		o.depends('embedded_enabled', '1');

		o = s.taboption('derp', form.Flag, 'verify_clients', _('Verify Clients'),
			_('Only allow nodes registered on this Headscale server to use the relay.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'derp';
		o.default = '1';
		o.depends('embedded_enabled', '1');

		o = s.taboption('derp', form.Flag, 'auto_update_enabled', _('Auto Update Public DERP List'),
			_('Periodically fetch updated public DERP server maps from official Tailscale servers.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'derp';
		o.default = '1';

		o = s.taboption('derp', form.Value, 'update_frequency', _('Update Frequency'),
			_('Frequency for updating public DERP map list (default 24h).'));
		o.uciconfig = 'headscale';
		o.ucisection = 'derp';
		o.placeholder = '24h';
		o.default = '24h';

		o = s.taboption('derp', form.DynamicList, 'urls', _('External DERP Map URLs'),
			_('URLs to fetch external DERP map definitions.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'derp';

		// ------------------- TLS / Security Tab -------------------
		var certStatusDesc = certInfo.found ?
			(_('Detected system SSL certificate: ') + certInfo.cert + ' (' + certInfo.key + ')') :
			_('No system SSL certificate detected at default paths (/etc/uhttpd.crt).');

		o = s.taboption('tls', form.Flag, 'use_system_cert', _('Use System Web SSL Certificate (uhttpd / Nginx)'),
			certStatusDesc + ' ' + _('Only enable this when Server URL uses https://; otherwise clients connecting over HTTP will fail.'));
		o.default = '0';
		o.rmempty = false;

		o = s.taboption('tls', form.Value, 'tls_cert_path', _('Custom TLS Certificate Path'),
			_('Absolute path to TLS certificate file (.crt / .pem). Leave empty to disable or use system cert.'));
		o.placeholder = certInfo.found ? certInfo.cert : '/etc/headscale/tls.crt';
		o.depends('use_system_cert', '0');

		o = s.taboption('tls', form.Value, 'tls_key_path', _('Custom TLS Key Path'),
			_('Absolute path to TLS private key file (.key). Leave empty to disable or use system key.'));
		o.placeholder = certInfo.found ? certInfo.key : '/etc/headscale/tls.key';
		o.depends('use_system_cert', '0');

		// ------------------- Database & Storage Tab -------------------
		var storageSummaryEl = E('div', { 'style': 'display:flex;flex-direction:column;gap:8px;' });
		var storageNote = headscale_ui.createNote();

		function renderStorageSummary(st) {
			var fmt = headscale_ui.formatStorageSummary(st);
			var syncBtn = null;
			if (fmt.isRam && st.runtime_exists) {
				syncBtn = E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-apply',
					'click': function(ev) {
						var btn = ev.currentTarget;
						btn.disabled = true;
						btn.textContent = _('Syncing...');
						callSyncDb().then(function(res) {
							if (res && res.code != null && res.code !== 0)
								throw new Error(res.message || _('Failed to sync database.'));
							if (res && res.storage)
								storageInfo = res.storage;
							renderStorageSummary(storageInfo);
							storageNote.show(_('RAM database synced safely to persistent storage.'), 'ok', 4500);
						}).catch(function(err) {
							btn.disabled = false;
							btn.textContent = _('Sync Database Now');
							storageNote.error(headscale_ui.cleanError(err), true);
						});
					}
				}, [ _('Sync Database Now') ]);
			}

			var badgesRow = E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
				E('span', { 'class': headscale_ui.tagClass(fmt.modeTone) }, [ fmt.modeLabel ]),
				E('span', { 'class': headscale_ui.tagClass('muted') }, [ fmt.mediaLabel ]),
				st.device ? E('code', { 'class': 'hs-code' }, [ st.device ]) : '',
				(fmt.isRam && st.runtime_exists) ?
					E('span', { 'class': headscale_ui.tagClass(st.dirty ? 'warn' : 'ok') }, [
						st.dirty ? _('Pending RAM Changes') : _('In Sync')
					]) : '',
				syncBtn ? syncBtn : ''
			]);

			var pathsRow = E('div', { 'class': 'hs-muted', 'style': 'font-size:12.5px;line-height:1.5;' }, [
				fmt.isRam
					? (_('Runtime DB: ') + fmt.runtimePath + '  →  ' + _('Persistent DB: ') + fmt.persistPath + (st.bak_exists ? (' (' + _('backup ready') + ')') : ''))
					: (_('Active SQLite DB: ') + fmt.persistPath)
			]);

			storageSummaryEl.innerHTML = '';
			storageSummaryEl.appendChild(badgesRow);
			storageSummaryEl.appendChild(pathsRow);
			storageSummaryEl.appendChild(storageNote.el);
		}
		renderStorageSummary(storageInfo);

		o = s.taboption('storage', form.DummyValue, '_storage_status', _('Detected Storage Status'),
			_('Live hardware detection for the target database path. Changes to mode or path take effect after Save & Apply.'));
		o.renderWidget = function() {
			return storageSummaryEl;
		};
		o.write = function() {};

		o = s.taboption('storage', form.ListValue, 'storage_mode', _('Flash Protection Mode'),
			_('In Auto Detect mode: embedded flash (UBIFS/JFFS2/MTD) and SD/TF cards run in Aggressive RAM mode (/tmp/headscale/db.sqlite) with atomic sync on stop, reboot, or admin actions; built-in eMMC, USB drives, and HDD/SSD/NVMe run in Direct Disk I/O mode.'));
		o.uciconfig = 'headscale';
		o.ucisection = 'database';
		o.value('auto', _('Auto Detect (Recommended)'));
		o.value('ram', _('Aggressive RAM Mode (Protect Flash / SD)'));
		o.value('direct', _('Direct Disk I/O (eMMC / USB / HDD / SSD)'));
		o.default = 'auto';

		o = s.taboption('storage', form.Value, 'sqlite_path', _('Persistent Database Path'),
			_('SQLite path for persistent storage (default /etc/headscale/db.sqlite, or an external mount such as /mnt/sda1/headscale/db.sqlite).'));
		o.uciconfig = 'headscale';
		o.ucisection = 'database';
		o.placeholder = '/etc/headscale/db.sqlite';
		o.default = '/etc/headscale/db.sqlite';
		o.rmempty = false;
		o.validate = function(section_id, value) {
			var v = String(value || '').trim();
			if (!v || v.charAt(0) !== '/' || v.charAt(v.length - 1) === '/')
				return _('Please enter a valid absolute file path (e.g. /etc/headscale/db.sqlite).');
			return true;
		};

		return m.render().then(function(node) {
			node.classList.add('hs-view-settings');
			node.insertBefore(headscale_ui.styleEl(), node.firstChild);
			return node;
		});
	},

	handleSaveApply: function(ev, mode) {
		var self = this;
		return this.handleSave(ev).then(function() {
			var openFw = (uci.get('headscale', 'server', 'open_firewall') === '1');
			var listenAddr = uci.get('headscale', 'server', 'listen_addr') || '0.0.0.0:8188';
			var stunAddr = uci.get('headscale', 'derp', 'stun_listen_addr') || '0.0.0.0:3478';
			var listenPort = headscale_ui.parsePort(listenAddr, '8188');
			var stunPort = headscale_ui.parsePort(stunAddr, '3478');

			var syncFw = (openFw || openFw !== self.initialOpenFw)
				? callSetFirewall(openFw, listenPort, stunPort, true)
				: Promise.resolve();

			return syncFw.then(function() {
				self.initialOpenFw = openFw;
				return ui.changes.apply(mode == '0');
			});
		});
	}
});
