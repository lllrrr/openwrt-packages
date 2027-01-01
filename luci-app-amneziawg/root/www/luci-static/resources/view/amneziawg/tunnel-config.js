'use strict';
'require view';
'require ui';
'require uci';
'require fs';
'require view/amneziawg/base as base';

/*
 * Client management: network interfaces with proto "amneziawg" and the stored
 * plain AmneziaWG .conf files that can be applied to them.
 */

var CUSTOM_OPT = '__custom__';

var CONF_LABELS = {
	privatekey: 'PrivateKey',
	address: 'Address',
	dns: 'DNS',
	listenport: 'ListenPort',
	mtu: 'MTU',
	jc: 'Jc', jmin: 'Jmin', jmax: 'Jmax',
	s1: 'S1', s2: 'S2', s3: 'S3', s4: 'S4',
	h1: 'H1', h2: 'H2', h3: 'H3', h4: 'H4',
	i1: 'I1', i2: 'I2', i3: 'I3', i4: 'I4', i5: 'I5',
	headerprotectionkey: 'HeaderProtectionKey',
	contentpaddingaddition: 'ContentPaddingAddition',
	rekeyaftertime: 'RekeyAfterTime',
	rekeytimeout: 'RekeyTimeout',
	rejectaftertime: 'RejectAfterTime',
	keepalivetimeout: 'KeepaliveTimeout',
	maxhandshakeattempts: 'MaxHandshakeAttempts',
	randomtrailers: 'RandomTrailers',
	disablecookies: 'DisableCookies',
	publickey: 'PublicKey',
	presharedkey: 'PresharedKey',
	allowedips: 'AllowedIPs',
	endpoint: 'Endpoint',
	persistentkeepalive: 'PersistentKeepalive'
};

var IFACE_ORDER = [
	'privatekey', 'address', 'dns', 'listenport', 'mtu',
	'jc', 'jmin', 'jmax',
	's1', 's2', 's3', 's4',
	'h1', 'h2', 'h3', 'h4',
	'i1', 'i2', 'i3', 'i4', 'i5',
	'headerprotectionkey', 'contentpaddingaddition',
	'rekeyaftertime', 'rekeytimeout', 'rejectaftertime',
	'keepalivetimeout', 'maxhandshakeattempts',
	'randomtrailers', 'disablecookies'
];

var PEER_ORDER = [ 'publickey', 'presharedkey', 'allowedips', 'endpoint', 'persistentkeepalive' ];

var ADV_DEFS = [
	[ 'jc', 'Jc', '4' ], [ 'jmin', 'Jmin', '40' ], [ 'jmax', 'Jmax', '70' ],
	[ 's1', 'S1', '0' ], [ 's2', 'S2', '0' ], [ 's3', 'S3', '0' ], [ 's4', 'S4', '0' ],
	[ 'h1', 'H1', '' ], [ 'h2', 'H2', '' ], [ 'h3', 'H3', '' ], [ 'h4', 'H4', '' ],
	[ 'i1', 'I1', '' ], [ 'i2', 'I2', '' ], [ 'i3', 'I3', '' ], [ 'i4', 'I4', '' ], [ 'i5', 'I5', '' ],
	[ 'headerprotectionkey', 'HeaderProtectionKey', '' ],
	[ 'contentpaddingaddition', 'ContentPaddingAddition', '' ],
	[ 'rekeyaftertime', 'RekeyAfterTime', '' ],
	[ 'rekeytimeout', 'RekeyTimeout', '' ],
	[ 'rejectaftertime', 'RejectAfterTime', '' ],
	[ 'keepalivetimeout', 'KeepaliveTimeout', '' ],
	[ 'maxhandshakeattempts', 'MaxHandshakeAttempts', '' ]
];

function cloneObj(o) {
	var r = {};
	Object.keys(o || {}).forEach(function(k) { r[k] = o[k]; });
	return r;
}

function formField(label, control, hint, wide) {
	return E('div', { 'class': 'awg-form-field' + (wide ? ' awg-form-field--wide' : '') }, [
		E('label', { 'class': 'awg-form-label' }, label),
		control,
		hint ? E('div', { 'class': 'awg-form-hint' }, hint) : ''
	]);
}

function formInput(value, placeholder, type) {
	return E('input', {
		'class': 'cbi-input-text awg-form-input',
		'type': type || 'text',
		'value': value == null ? '' : value,
		'placeholder': placeholder || '',
		'autocomplete': 'off',
		'spellcheck': 'false'
	});
}

function bytesToBase64(bytes) {
	var s = '';
	for (var i = 0; i < bytes.length; i++)
		s += String.fromCharCode(bytes[i]);
	return btoa(s);
}

function clampWgPrivate(bytes) {
	bytes[0] &= 248;
	bytes[31] &= 127;
	bytes[31] |= 64;
	return bytes;
}

function randomWgKeyPair() {
	var priv = new Uint8Array(32), pub = new Uint8Array(32);
	crypto.getRandomValues(priv);
	crypto.getRandomValues(pub);
	pub[31] &= 127;
	return {
		privateKey: bytesToBase64(clampWgPrivate(priv)),
		publicKey: bytesToBase64(pub)
	};
}

function generateWgKeyPair() {
	if (window.crypto && crypto.subtle && typeof crypto.subtle.generateKey === 'function') {
		return crypto.subtle.generateKey({ name: 'X25519' }, true, [ 'deriveBits' ])
			.then(function(pair) {
				return Promise.all([
					crypto.subtle.exportKey('pkcs8', pair.privateKey),
					crypto.subtle.exportKey('raw', pair.publicKey)
				]);
			})
			.then(function(raw) {
				var privBytes = new Uint8Array(raw[0]).slice(-32);
				return {
					privateKey: bytesToBase64(clampWgPrivate(privBytes)),
					publicKey: bytesToBase64(new Uint8Array(raw[1]))
				};
			})
			.catch(randomWgKeyPair);
	}
	return Promise.resolve(randomWgKeyPair());
}

function formKeyInput(value, placeholder, kind) {
	var input = formInput(value, placeholder),
	    btn = E('button', {
		'class': 'btn cbi-button cbi-button-neutral awg-key-btn',
		'type': 'button',
		'title': _('Generate a random key')
	    }, _('Random key'));

	btn.addEventListener('click', function() {
		btn.disabled = true;
		generateWgKeyPair().then(function(pair) {
			input.value = kind == 'public' ? pair.publicKey : pair.privateKey;
			input.dispatchEvent(new Event('input', { bubbles: true }));
			btn.disabled = false;
		}).catch(function() {
			btn.disabled = false;
			base.notify(_('Unable to generate key.'), 'danger');
		});
	});
	return { el: E('div', { 'class': 'awg-key-row' }, [ input, btn ]), input: input };
}

function formSelect(options, value, placeholder) {
	var sel = E('select', { 'class': 'cbi-input-select awg-form-input' },
		options.map(function(o) {
			return E('option', { 'value': o.value }, o.label);
		}).concat([ E('option', { 'value': CUSTOM_OPT }, _('Custom…')) ]));
	var custom = E('input', {
		'class': 'cbi-input-text awg-form-input',
		'type': 'text',
		'placeholder': placeholder || '',
		'autocomplete': 'off',
		'spellcheck': 'false'
	});
	var wrap = E('div', { 'class': 'awg-select-custom' }, [ sel, custom ]);

	function sync() {
		custom.style.display = sel.value == CUSTOM_OPT ? '' : 'none';
	}
	function has(v) {
		return options.some(function(o) { return o.value == v; });
	}
	function set(v) {
		v = v == null ? '' : String(v);
		if (has(v)) {
			sel.value = v;
			custom.value = '';
		}
		else {
			sel.value = CUSTOM_OPT;
			custom.value = v;
		}
		sync();
	}
	function get() {
		return sel.value == CUSTOM_OPT ? custom.value.trim() : sel.value;
	}

	sel.addEventListener('change', function() {
		sync();
		if (sel.value == CUSTOM_OPT)
			custom.focus();
	});
	set(value);
	return { el: wrap, get: get, set: set, custom: custom, sel: sel };
}

function renderConfSection(name, obj, order) {
	var lines = [ '[' + name + ']' ], seen = {};
	order.forEach(function(k) {
		var v = obj[k];
		if (v == null || String(v).trim() === '')
			return;
		lines.push((CONF_LABELS[k] || k) + ' = ' + String(v).trim());
		seen[k] = 1;
	});
	Object.keys(obj).forEach(function(k) {
		var v = obj[k];
		if (seen[k] || v == null || String(v).trim() === '')
			return;
		lines.push((CONF_LABELS[k] || k) + ' = ' + String(v).trim());
	});
	return lines.join('\n');
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		uci.unload([ 'network', 'firewall' ]);
		return Promise.all([
			uci.load('network'),
			L.resolveDefault(uci.load('firewall')),
			base.loadConfigs(),
			base.readStatus()
		]);
	},

	render: function(data) {
		this.data = data;
		this.root = E('div');
		this.draw();
		return this.root;
	},

	refresh: function() {
		var self = this;
		return this.load().then(function(d) {
			self.data = d;
			self.draw();
		});
	},

	draw: function() {
		var self = this,
		    configs = this.data[2],
		    status = this.data[3],
		    tunnels = base.getTunnels();

		/* ---------------- tunnels ---------------- */

		var tunnelRows = tunnels.map(function(t) {
			var name = t['.name'],
			    st = status[name] || {},
			    active = base.matchConfig(t, configs),
			    peers = base.getPeers(name),
			    sel = E('select', { 'class': 'cbi-input-select' },
				[ E('option', { 'value': '' }, _('— select config —')) ].concat(configs.map(function(c) {
					return E('option', {
						'value': c.name,
						'selected': active && active.name == c.name ? 'selected' : null
					}, c.name);
				})));

			var hs = st.handshake ? base.ago(st.handshake) : '—';

			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-label': _('Tunnel') }, E('strong', {}, name)),
				E('td', { 'class': 'td', 'data-label': _('Status') }, E('span', {
					'class': 'awg-badge ' + (st.up ? 'awg-badge--ok' : 'awg-badge--neutral')
				}, st.up ? _('Up') : _('Down'))),
				E('td', { 'class': 'td', 'data-label': _('Config') },
					E('div', { 'class': 'awg-cell-stack' }, [
						sel,
						active ? null : E('div', { 'class': 'cbi-value-description' },
							peers.length ? _('Custom / unmanaged settings') : _('Not configured'))
					])
				),
				E('td', { 'class': 'td', 'data-label': _('Endpoint') },
					st.endpoint || (peers[0] && peers[0].endpoint_host
						? base.formatEndpoint(peers[0].endpoint_host, peers[0].endpoint_port) || '—'
						: '—')),
				E('td', { 'class': 'td', 'data-label': _('Last handshake') }, hs),
				E('td', { 'class': 'td', 'data-label': _('RX / TX') },
					st.rx != null ? base.bytes(st.rx) + ' / ' + base.bytes(st.tx) : '—'),
				E('td', { 'class': 'td awg-actions-cell', 'data-label': _('Actions') },
					E('div', { 'class': 'awg-row-actions' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-apply', 'type': 'button',
							'click': function() {
								if (!sel.value) {
									base.notify(_('Select a config first.'), 'warning');
									return;
								}
								self.showApply(sel.value, name);
							}
						}, _('Apply')),
						st.up
							? E('button', {
								'class': 'btn cbi-button cbi-button-neutral', 'type': 'button',
								'click': function() { self.ifaceCmd('/sbin/ifdown', name); }
							}, _('Stop'))
							: E('button', {
								'class': 'btn cbi-button cbi-button-positive', 'type': 'button',
								'click': function() { self.ifaceCmd('/sbin/ifup', name); }
							}, _('Start')),
						E('button', {
							'class': 'btn cbi-button cbi-button-remove', 'type': 'button',
							'click': function() { self.deleteTunnel(name); }
						}, _('Delete'))
					]))
			]);
		});

		if (!tunnelRows.length)
			tunnelRows.push(E('tr', { 'class': 'tr awg-empty-row' }, E('td', {
				'class': 'td', 'colspan': 7
			}, E('em', {}, _('No AmneziaWG tunnels yet.')))));

		var tunnelTable = E('table', { 'class': 'table cbi-section-table awg-table' }, [
			E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Tunnel')),
				E('th', { 'class': 'th' }, _('Status')),
				E('th', { 'class': 'th' }, _('Config')),
				E('th', { 'class': 'th' }, _('Endpoint')),
				E('th', { 'class': 'th' }, _('Last handshake')),
				E('th', { 'class': 'th' }, _('RX / TX')),
				E('th', { 'class': 'th' }, _('Actions'))
			])),
			E('tbody', {}, tunnelRows)
		]);

		/* ---------------- stored configs ---------------- */

		var configRows = configs.map(function(c) {
			var users = tunnels.filter(function(t) {
				var m = base.matchConfig(t, configs);
				return m && m.name == c.name;
			}).map(function(t) { return t['.name']; });
			var p0 = c.parsed.peers[0] || {};
			var tsel = E('select', { 'class': 'cbi-input-select' }, tunnels.map(function(t) {
				return E('option', { 'value': t['.name'] }, t['.name']);
			}));

			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-label': _('Name') }, E('strong', {}, c.name)),
				E('td', { 'class': 'td', 'data-label': _('Endpoint') }, E('code', { 'class': 'awg-code' }, p0.endpoint || '—')),
				E('td', { 'class': 'td', 'data-label': _('Address') }, E('code', { 'class': 'awg-code' }, c.parsed.iface.address || '—')),
				E('td', { 'class': 'td', 'data-label': _('Active on') }, users.join(', ') || '—'),
				E('td', { 'class': 'td', 'data-label': _('Apply to tunnel') }, tunnels.length ? E('div', { 'class': 'awg-inline-control' }, [
					tsel,
					E('button', {
						'class': 'btn cbi-button cbi-button-apply', 'type': 'button',
						'click': function() { self.showApply(c.name, tsel.value); }
					}, _('Apply'))
				]) : '—'),
				E('td', { 'class': 'td awg-actions-cell', 'data-label': _('Actions') },
					E('div', { 'class': 'awg-row-actions' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-edit', 'type': 'button',
							'click': function() { self.showEditor(c); }
						}, _('Edit')),
						E('button', {
							'class': 'btn cbi-button cbi-button-remove', 'type': 'button',
							'click': function() { self.deleteConfig(c, users); }
						}, _('Delete'))
					])
				)
			]);
		});

		if (!configRows.length)
			configRows.push(E('tr', { 'class': 'tr awg-empty-row' }, E('td', {
				'class': 'td', 'colspan': 6
			}, E('em', {}, _('No configs yet. Click “Add config” to create one.')))));

		var configTable = E('table', { 'class': 'table cbi-section-table awg-table' }, [
			E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Name')),
				E('th', { 'class': 'th' }, _('Endpoint')),
				E('th', { 'class': 'th' }, _('Address')),
				E('th', { 'class': 'th' }, _('Active on')),
				E('th', { 'class': 'th' }, _('Apply to tunnel')),
				E('th', { 'class': 'th' }, _('Actions'))
			])),
			E('tbody', {}, configRows)
		]);

		var topbar = E('div', { 'class': 'awg-topbar awg-glass' }, [
			E('div', { 'class': 'awg-logo' }, base.icon('logo')),
			E('div', { 'class': 'awg-topbar-title-wrap' }, [
				E('div', { 'class': 'awg-topbar-title' }, _('Client management')),
				E('div', { 'class': 'awg-topbar-sub' }, _('Manage AmneziaWG tunnels and stored configs'))
			]),
			E('span', { 'class': 'awg-spacer' }),
			E('span', { 'class': 'awg-badge awg-badge--info' }, base.pluginVersion)
		]);

		L.dom.content(this.root, base.pageRoot([
			E('div', { 'class': 'awg-shell' }, [
				E('div', { 'class': 'awg-wrap' }, [
					topbar,
					E('main', { 'class': 'awg-main' }, [
			E('section', { 'class': 'awg-card awg-glass awg-install-card' }, [
				E('div', { 'class': 'awg-install-head' }, [
					E('h3', {}, [ base.icon('package'), ' ', _('Config list') ])
				]),
				E('div', { 'class': 'awg-card-block' }, [
					E('p', { 'class': 'awg-card-desc' },
						_('Plain AmneziaWG configs are kept in %s. Apply them to tunnels on this page.').format(base.CONF_DIR)),
					E('div', { 'class': 'awg-table-wrap' }, [ configTable ]),
					E('div', { 'class': 'awg-toolbar awg-table-toolbar' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-add', 'type': 'button',
							'click': function() { self.showEditor(null); }
						}, _('Add config')),
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral', 'type': 'button',
							'click': function() { self.refresh(); }
						}, _('Refresh'))
					])
				])
			]),
			E('section', { 'class': 'awg-card awg-glass awg-install-card' }, [
				E('div', { 'class': 'awg-install-head' }, [
					E('h3', {}, [ base.icon('link'), ' ', _('Tunnel list') ])
				]),
				E('div', { 'class': 'awg-card-block' }, [
					E('p', { 'class': 'awg-card-desc' },
						_('Each tunnel is a network interface using the amneziawg protocol. Stored configs can be applied to any tunnel.')),
					E('div', { 'class': 'awg-table-wrap' }, [ tunnelTable ]),
					E('div', { 'class': 'awg-toolbar awg-table-toolbar' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-add', 'type': 'button',
							'click': function() { self.showNewTunnel(); }
						}, _('Add tunnel')),
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral', 'type': 'button',
							'click': function() { self.refresh(); }
						}, _('Refresh'))
					])
				])
			])
					]),
					base.versionFooter()
				])
			])
		]));
	},

	ifaceCmd: function(cmd, name) {
		var self = this;
		return fs.exec(cmd, [ name ]).catch(function() { return null; }).then(function() {
			return base.sleep(1500);
		}).then(function() {
			return self.refresh();
		}).catch(function(err) {
			base.notify(base.fromError(err), 'danger');
		});
	},

	findConfig: function(name) {
		return ((this.data[2] || []).filter(function(c) { return c.name == name; }))[0];
	},

	showApply: function(cfgName, tunnelName) {
		var self = this,
		    cfg = this.findConfig(cfgName),
		    peers = base.getPeers(tunnelName),
		    route = E('input', { 'type': 'checkbox' });

		if (!cfg) {
			base.notify(_('Config not found.'), 'danger');
			return;
		}
		route.checked = peers.length ? peers[0].route_allowed_ips == '1' : false;

		ui.showModal(_('Apply config'), [
			E('p', { 'class': 'awg-dialog-text' },
				_('Apply config “%s” to tunnel “%s”? Existing key, address and peer settings of the tunnel are replaced.').format(cfgName, tunnelName)),
			E('label', { 'class': 'awg-check-label' }, [
				route, ' ',
				_('Route Allowed IPs (a 0.0.0.0/0 config becomes the default route)')
			]),
			E('div', { 'class': 'right awg-modal-actions' }, [
				E('button', {
					'class': 'btn cbi-button-neutral', 'type': 'button',
					'click': ui.hideModal
				}, _('Cancel')),
				E('button', {
					'class': 'btn cbi-button-positive important', 'type': 'button',
					'click': function() {
						base.showBusy(_('Applying…'));
						var opts = { route: route.checked, description: cfgName };
						base.mutateTunnel(tunnelName, cfg.parsed, opts);
						base.reloadNetwork(opts.fwChanged, [ tunnelName ])
							.then(function() { ui.hideModal(); return self.refresh(); })
							.catch(function(err) {
								ui.hideModal();
								base.notify(base.fromError(err), 'danger');
							});
					}
				}, _('Apply'))
			])
		], 'cbi-modal', 'awg-modal');
	},

	showNewTunnel: function() {
		var self = this,
		    configs = this.data[2];

		if (!configs.length) {
			base.notify(_('Add a config first, then create a tunnel for it.'), 'warning');
			return;
		}

		var name = E('input', { 'class': 'cbi-input-text', 'type': 'text', 'placeholder': 'awg2' }),
		    cfg = E('select', { 'class': 'cbi-input-select' }, configs.map(function(c) {
			return E('option', { 'value': c.name }, c.name);
		    })),
		    zone = E('select', { 'class': 'cbi-input-select' }, [ E('option', { 'value': '' }, _('— none —')) ].concat(
			uci.sections('firewall', 'zone').map(function(z) {
				return E('option', { 'value': z.name }, z.name);
			}))),
		    route = E('input', { 'type': 'checkbox' });

		ui.showModal(_('Add tunnel'), [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Interface name')),
				E('div', { 'class': 'cbi-value-field' }, name)
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Config')),
				E('div', { 'class': 'cbi-value-field' }, cfg)
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Firewall zone')),
				E('div', { 'class': 'cbi-value-field' }, zone)
			]),
			E('div', { 'class': 'cbi-value awg-route-row' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Route Allowed IPs')),
				E('div', { 'class': 'cbi-value-field' }, route)
			]),
			E('div', { 'class': 'right awg-modal-actions' }, [
				E('button', {
					'class': 'btn cbi-button-neutral', 'type': 'button',
					'click': ui.hideModal
				}, _('Cancel')),
				E('button', {
					'class': 'btn cbi-button-positive important', 'type': 'button',
					'click': function() {
						var n = name.value.trim();
						if (!base.validIfname(n)) {
							base.notify(_('Interface name: letters, digits, underscore; start with a letter; max 15 chars.'), 'warning');
							return;
						}
						if (uci.get('network', n) != null) {
							base.notify(_('An interface named “%s” already exists.').format(n), 'warning');
							return;
						}

						base.showBusy(_('Creating tunnel…'));
						var opts = { route: route.checked, zone: zone.value, description: cfg.value };
						base.mutateTunnel(n, self.findConfig(cfg.value).parsed, opts);
						base.reloadNetwork(opts.fwChanged, [ n ])
							.then(function() { ui.hideModal(); return self.refresh(); })
							.catch(function(err) {
								ui.hideModal();
								base.notify(base.fromError(err), 'danger');
							});
					}
				}, _('Create'))
			])
		], 'cbi-modal', 'awg-modal', 'awg-modal--sm');
	},

	deleteTunnel: function(name) {
		var self = this;
		return base.confirmDialog(
			_('Delete tunnel'),
			_('Delete tunnel “%s”, its peers and its firewall zone membership? Stored configs are kept. Other rules (e.g. policy routing) that reference it are not changed.').format(name),
			_('Delete'), true
		).then(function(ok) {
			if (!ok)
				return;
			base.showBusy(_('Deleting…'));
			var fw = false;
			base.getPeers(name).forEach(function(p) { uci.remove('network', p['.name']); });
			uci.remove('network', name);
			uci.sections('firewall', 'zone').forEach(function(z) {
				var nets = base.asArray(z.network);
				if (nets.indexOf(name) >= 0) {
					uci.set('firewall', z['.name'], 'network', nets.filter(function(n) { return n != name; }));
					fw = true;
				}
			});
			return L.resolveDefault(fs.exec('/sbin/ifdown', [ name ]))
				.then(function() { return base.reloadNetwork(fw, []); })
				.then(function() { ui.hideModal(); return self.refresh(); })
				.catch(function(err) {
					ui.hideModal();
					base.notify(base.fromError(err), 'danger');
				});
		});
	},

	showEditor: function(cfg) {
		var self = this,
		    src = cfg ? base.parseConf(cfg.text) : { iface: {}, peers: [] },
		    state = {
			iface: cloneObj(src.iface),
			peers: (src.peers && src.peers.length ? src.peers : [ {} ]).map(cloneObj)
		    },
		    users = cfg ? base.getTunnels().filter(function(t) {
			var m = base.matchConfig(t, self.data[2]);
			return m && m.name == cfg.name;
		    }) : [],
		    reapply = E('input', { 'type': 'checkbox', 'checked': '' }),
		    oldRoute = {};

		users.forEach(function(t) {
			var p = base.getPeers(t['.name']);
			oldRoute[t['.name']] = p.length && p[0].route_allowed_ips == '1';
		});

		/* ---------------- form controls ---------------- */

		var fName = formInput(cfg ? cfg.name : '', 'config1'),
		    file = E('input', { 'type': 'file', 'accept': '.conf,.txt,text/plain', 'class': 'awg-form-file' }),
		    fPrivField = formKeyInput(state.iface.privatekey || '', 'PrivateKey', 'private'),
		    fPriv = fPrivField.input,
		    fAddr = formInput(state.iface.address || '', '10.2.0.2/32, fd00::2/128'),
		    fDns = formSelect([
			{ value: '', label: _('Default (no DNS override)') },
			{ value: '1.1.1.1, 1.0.0.1', label: _('Cloudflare (1.1.1.1, 1.0.0.1)') },
			{ value: '8.8.8.8, 8.8.4.4', label: _('Google (8.8.8.8, 8.8.4.4)') },
			{ value: '9.9.9.9, 149.112.112.112', label: _('Quad9 (9.9.9.9, 149.112.112.112)') },
			{ value: '119.29.29.29, 119.28.28.28', label: _('Tencent DNSPod (119.29.29.29, 119.28.28.28)') },
			{ value: '223.5.5.5, 223.6.6.6', label: _('Alibaba DNS (223.5.5.5, 223.6.6.6)') }
		    ], state.iface.dns || '', '1.1.1.1, 1.0.0.1'),
		    fMtu = formSelect([
			{ value: '', label: _('Default') },
			{ value: '1280', label: '1280' },
			{ value: '1320', label: '1320' },
			{ value: '1380', label: '1380' },
			{ value: '1420', label: '1420' },
			{ value: '1500', label: '1500' }
		    ], state.iface.mtu || '', '1380'),
		    fIfPort = formSelect([
			{ value: '', label: _('Auto (random)') },
			{ value: '51820', label: '51820' },
			{ value: '51821', label: '51821' }
		    ], state.iface.listenport || '', '51820');

		var peer = state.peers[0] || {},
		    ep = peer.endpoint ? base.parseEndpoint(peer.endpoint) : null,
		    fPubField = formKeyInput(peer.publickey || '', 'PublicKey', 'public'),
		    fPub = fPubField.input,
		    fPsk = formInput(peer.presharedkey || '', _('Optional')),
		    fHost = formInput(ep ? ep.host : (peer.endpoint || ''), 'vpn.example.com'),
		    fPort = formInput(ep ? ep.port : '', '51820', 'text'),
		    fAllowed = formSelect([
			{ value: '0.0.0.0/0', label: _('All IPv4 traffic (0.0.0.0/0)') },
			{ value: '0.0.0.0/0, ::/0', label: _('All IPv4 and IPv6 traffic (0.0.0.0/0, ::/0)') },
			{ value: '10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16', label: _('Private networks only') }
		    ], peer.allowedips != null ? peer.allowedips : '0.0.0.0/0', '0.0.0.0/0'),
		    fKeep = formSelect([
			{ value: '', label: _('Off') },
			{ value: '15', label: _('15 seconds') },
			{ value: '25', label: _('25 seconds') },
			{ value: '30', label: _('30 seconds') },
			{ value: '60', label: _('60 seconds') }
		    ], (peer.persistentkeepalive && !/^(off|0)$/i.test(peer.persistentkeepalive)) ? peer.persistentkeepalive : '', '25');

		var advFields = {};
		ADV_DEFS.forEach(function(d) {
			advFields[d[0]] = formInput(state.iface[d[0]] || '', d[2]);
		});
		var fRandomTrailers = E('input', { 'type': 'checkbox' }),
		    fDisableCookies = E('input', { 'type': 'checkbox' });
		fRandomTrailers.checked = base.truthy(state.iface.randomtrailers || '');
		fDisableCookies.checked = base.truthy(state.iface.disablecookies || '');

		function applyState() {
			var p = state.peers[0] || {},
			    pep = p.endpoint ? base.parseEndpoint(p.endpoint) : null;
			fPriv.value = state.iface.privatekey || '';
			fAddr.value = state.iface.address || '';
			fDns.set(state.iface.dns || '');
			fMtu.set(state.iface.mtu || '');
			fIfPort.set(state.iface.listenport || '');
			ADV_DEFS.forEach(function(d) { advFields[d[0]].value = state.iface[d[0]] || ''; });
			fRandomTrailers.checked = base.truthy(state.iface.randomtrailers || '');
			fDisableCookies.checked = base.truthy(state.iface.disablecookies || '');
			fPub.value = p.publickey || '';
			fPsk.value = p.presharedkey || '';
			fHost.value = pep ? pep.host : (p.endpoint || '');
			fPort.value = pep ? pep.port : '';
			fAllowed.set(p.allowedips != null ? p.allowedips : '0.0.0.0/0');
			fKeep.set((p.persistentkeepalive && !/^(off|0)$/i.test(p.persistentkeepalive)) ? p.persistentkeepalive : '');
		}

		file.addEventListener('change', function() {
			var f = file.files[0];
			if (!f)
				return;
			var r = new FileReader();
			r.onload = function() {
				var parsed = base.parseConf(r.result);
				state.iface = cloneObj(parsed.iface);
				state.peers = (parsed.peers && parsed.peers.length ? parsed.peers : [ {} ]).map(cloneObj);
				applyState();
				if (!fName.value)
					fName.value = f.name.replace(/\.(conf|txt)$/i, '').replace(/[^A-Za-z0-9_.-]/g, '_');
				base.notify(_('Configuration loaded from file.'), 'info');
			};
			r.readAsText(f);
		});

		function collect() {
			var iface = cloneObj(state.iface), p = cloneObj(state.peers[0] || {});
			function setOpt(obj, key, val) {
				val = val == null ? '' : String(val).trim();
				if (val === '')
					delete obj[key];
				else
					obj[key] = val;
			}
			setOpt(iface, 'privatekey', fPriv.value);
			setOpt(iface, 'address', fAddr.value);
			setOpt(iface, 'dns', fDns.get());
			setOpt(iface, 'mtu', fMtu.get());
			setOpt(iface, 'listenport', fIfPort.get());
			ADV_DEFS.forEach(function(d) { setOpt(iface, d[0], advFields[d[0]].value); });
			if (fRandomTrailers.checked) iface.randomtrailers = 'on'; else delete iface.randomtrailers;
			if (fDisableCookies.checked) iface.disablecookies = 'on'; else delete iface.disablecookies;

			setOpt(p, 'publickey', fPub.value);
			setOpt(p, 'presharedkey', fPsk.value);
			var host = fHost.value.trim(), port = fPort.value.trim() || '51820';
			if (host) {
				var cleanHost = host.replace(/^\[|\]$/g, '');
				setOpt(p, 'endpoint', (cleanHost.indexOf(':') >= 0 ? '[' + cleanHost + ']' : cleanHost) + ':' + port);
			}
			else {
				delete p.endpoint;
			}
			setOpt(p, 'allowedips', fAllowed.get());
			setOpt(p, 'persistentkeepalive', fKeep.get());

			var peers = [ p ].concat(state.peers.slice(1).map(cloneObj));
			var body = renderConfSection('Interface', iface, IFACE_ORDER) + '\n\n' +
				peers.map(function(item) { return renderConfSection('Peer', item, PEER_ORDER); }).join('\n\n') + '\n';
			return body;
		}

		/* ---------------- dialog layout ---------------- */

		var advGrid = E('div', { 'class': 'awg-form-grid awg-form-grid--3' },
			ADV_DEFS.map(function(d) {
				return formField(d[1], advFields[d[0]]);
			}));

		var content = E('div', { 'class': 'awg-config-form' }, [
			E('div', { 'class': 'awg-form-section' }, [
				E('div', { 'class': 'awg-form-section-title' }, _('Interface')),
				E('div', { 'class': 'awg-form-grid' }, [
					formField(_('Name') + ' *', fName, _('Letters, digits, dot, dash, underscore; max 40.')),
					formField(_('Load from file'), file, _('Read all fields from a .conf file.')),
					formField(_('PrivateKey') + ' *', fPrivField.el, _('Click Random key to create a random key, or enter one manually.'), true),
					formField(_('Address'), fAddr, ''),
					formField(_('DNS'), fDns.el, _('Optional')),
					formField(_('MTU'), fMtu.el, _('Default is fine for most networks.')),
					formField(_('ListenPort'), fIfPort.el, _('Auto lets the OS pick a port.'))
				])
			]),
			E('div', { 'class': 'awg-form-section' }, [
				E('div', { 'class': 'awg-form-section-title' }, _('Peer')),
				E('div', { 'class': 'awg-form-grid' }, [
					formField(_('PublicKey') + ' *', fPubField.el, _('Click Random key to create a random key, or enter one manually.'), true),
					formField(_('PresharedKey'), fPsk, _('Optional extra shared secret.'), true),
					formField(_('Endpoint host'), fHost, ''),
					formField(_('Endpoint port'), fPort, ''),
					formField(_('AllowedIPs'), fAllowed.el, _('Which traffic is routed through the tunnel.')),
					formField(_('PersistentKeepalive'), fKeep.el, _('Helps keep NAT mappings open.'))
				])
			]),
			E('details', { 'class': 'awg-form-advanced' }, [
				E('summary', {}, _('Advanced AmneziaWG parameters')),
				E('div', { 'class': 'awg-form-advanced-hint' },
					_('Leave empty to use defaults. Values loaded from a file are preserved automatically.')),
				advGrid,
				E('div', { 'class': 'awg-form-checks' }, [
					E('label', { 'class': 'awg-form-check' }, [ fRandomTrailers, ' ', 'RandomTrailers' ]),
					E('label', { 'class': 'awg-form-check' }, [ fDisableCookies, ' ', 'DisableCookies' ])
				])
			]),
			users.length ? E('label', { 'class': 'awg-check-label' }, [
				reapply, ' ',
				_('Re-apply to tunnel(s): %s').format(users.map(function(t) { return t['.name']; }).join(', '))
			]) : ''
		]);

		ui.showModal(cfg ? _('Edit config “%s”').format(cfg.name) : _('Add config'), [
			content,
			E('div', { 'class': 'right awg-modal-actions' }, [
				E('button', {
					'class': 'btn cbi-button-neutral', 'type': 'button',
					'click': ui.hideModal
				}, _('Cancel')),
				E('button', {
					'class': 'btn cbi-button-positive important', 'type': 'button',
					'click': function() {
						var n = fName.value.trim(),
						    body = collect().replace(/\r\n/g, '\n');
						if (!base.validName(n)) {
							base.notify(_('Name: letters, digits, dot, dash, underscore (max 40).'), 'warning');
							return;
						}
						var err = base.validateConf(body);
						if (err) {
							base.notify(err, 'warning');
							return;
						}
						if ((!cfg || cfg.name != n) && self.findConfig(n)) {
							base.notify(_('A config named “%s” already exists.').format(n), 'warning');
							return;
						}
						if (body.slice(-1) != '\n')
							body += '\n';

						base.showBusy(_('Saving…'));
						base.callWriteFile(base.CONF_DIR + '/' + n + '.conf', body, 384)
							.then(function() {
								return (cfg && cfg.name != n)
									? L.resolveDefault(fs.remove(base.CONF_DIR + '/' + cfg.name + '.conf'))
									: null;
							})
							.then(function() {
								if (!users.length || !reapply.checked)
									return;
								var parsed = base.parseConf(body), fw = false;
								users.forEach(function(t) {
									base.mutateTunnel(t['.name'], parsed, {
										route: oldRoute[t['.name']],
										description: n
									});
								});
								return base.reloadNetwork(fw, users.map(function(t) { return t['.name']; }));
							})
							.then(function() { ui.hideModal(); return self.refresh(); })
							.catch(function(err) {
								ui.hideModal();
								base.notify(base.fromError(err), 'danger');
							});
					}
				}, _('Save'))
			])
		], 'cbi-modal', 'awg-modal', 'awg-modal--config');
	},

	deleteConfig: function(cfg, users) {
		var self = this;
		var message = _('Delete config “%s”?').format(cfg.name);
		if (users.length)
			message += ' ' + _('It is active on %s; that tunnel keeps running with its current settings.').format(users.join(', '));

		return base.confirmDialog(_('Delete config'), message, _('Delete'), true)
			.then(function(ok) {
				if (!ok)
					return;
				return fs.remove(base.CONF_DIR + '/' + cfg.name + '.conf')
					.then(function() { return self.refresh(); })
					.catch(function(err) { base.notify(base.fromError(err), 'danger'); });
			});
	}
});
