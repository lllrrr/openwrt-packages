'use strict';
'require view';
'require ui';
'require dom';
'require uqr';
'require view/amneziawg/base as base';

/*
 * Devices: server-side peer management (UCI /etc/config/amneziawg).
 */

function parsePeers(text) {
	var peers = [];
	(text || '').split(/\r?\n/).forEach(function(l) {
		var p = l.split('|');
		if (p.length < 7)
			return;
		peers.push({
			id: p[0], name: p[1], ip: p[2],
			hs: p[3], rx: p[4], tx: p[5],
			en: p[6] === '1',
			route: (p[7] || 'full')
		});
	});
	return peers;
}

function copyText(text) {
	if (navigator.clipboard && window.isSecureContext)
		return navigator.clipboard.writeText(text);
	return new Promise(function(resolve, reject) {
		try {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.select();
			var ok = document.execCommand('copy');
			document.body.removeChild(ta);
			ok ? resolve() : reject(new Error('copy failed'));
		} catch (e) {
			reject(e);
		}
	});
}

return view.extend({
	load: function() {
		return base.manage([ 'ensure_sample' ]).then(function() {
			return Promise.all([
				base.manage([ 'status' ]),
				base.manage([ 'peers' ])
			]);
		});
	},

	render: function(data) {
		this.status = base.kv(data[0]);
		this.peers = parsePeers(data[1]);
		this.root = E('div');
		this.draw();
		return this.root;
	},

	refresh: function() {
		var self = this;
		return base.manage([ 'ensure_sample' ]).then(function() {
			return Promise.all([
				base.manage([ 'status' ]),
				base.manage([ 'peers' ])
			]);
		}).then(function(r) {
			self.status = base.kv(r[0]);
			self.peers = parsePeers(r[1]);
			self.draw();
		});
	},

	draw: function() {
		var self = this;
		var up = this.status.state === 'up';
		var st = this.status || {};

		function settingValue(key, fallback) {
			var v = st[key];
			return (v === undefined || v === null || v === '') ? fallback : v;
		}

		function formField(label, control, hint) {
			return E('div', { 'class': 'awg-form-field' }, [
				E('label', { 'class': 'awg-form-label' }, label),
				control,
				hint ? E('div', { 'class': 'awg-form-hint' }, hint) : ''
			]);
		}

		var fAddress = E('input', {
			'type': 'text', 'class': 'cbi-input-text awg-form-input',
			'placeholder': '10.66.66.1', 'maxlength': '15',
			'value': settingValue('address', '10.66.66.1')
		});
		var fPort = E('input', {
			'type': 'number', 'class': 'cbi-input-text awg-form-input',
			'min': '1', 'max': '65535', 'step': '1',
			'value': settingValue('port', '51820')
		});
		var fMtu = E('input', {
			'type': 'number', 'class': 'cbi-input-text awg-form-input',
			'min': '576', 'max': '9000', 'step': '1',
			'value': settingValue('mtu', '1380')
		});
		var fEndpoint = E('input', {
			'type': 'text', 'class': 'cbi-input-text awg-form-input',
			'placeholder': 'vpn.example.com / 203.0.113.10 / 2001:db8::1', 'maxlength': '253',
			'value': settingValue('endpoint_host', '')
		});
		var fDns = E('input', {
			'type': 'text', 'class': 'cbi-input-text awg-form-input',
			'placeholder': '192.168.10.1, 223.5.5.5',
			'value': settingValue('dns', '192.168.50.1')
		});
		var fLan = E('input', {
			'type': 'text', 'class': 'cbi-input-text awg-form-input',
			'placeholder': '192.168.10.0/24',
			'value': settingValue('lan_cidr', '192.168.50.0/24')
		});
		var fPubkey = E('input', {
			'type': 'text', 'class': 'cbi-input-text awg-form-input',
			'readonly': 'readonly', 'autocomplete': 'off', 'spellcheck': 'false',
			'value': settingValue('pubkey', '')
		});
		var regenKeyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral awg-key-btn', 'type': 'button',
			'title': _('Generate a random key')
		}, _('Random key'));
		regenKeyBtn.addEventListener('click', function() {
			if (regenKeyBtn.disabled)
				return;
			base.confirmDialog(
				_('Regenerate server key?'),
				_('All clients must import a new configuration after the server key changes. Continue?'),
				_('Generate')
			).then(function(ok) {
				if (!ok)
					return;
				regenKeyBtn.disabled = true;
				return base.manage([ 'keygen' ]).then(function(out) {
					regenKeyBtn.disabled = false;
					var res = base.parseResult(out);
					if (!res.ok) {
						base.notifyResult(out);
						return;
					}
					base.notify(_('Server key regenerated.'), 'info');
					return self.refresh();
				}).catch(function() {
					regenKeyBtn.disabled = false;
					base.notify(_('Unable to generate key.'), 'danger');
				});
			});
		});
		var pubkeyControl = E('div', { 'class': 'awg-key-row' }, [ fPubkey, regenKeyBtn ]);
		var pubkeyField = formField(_('Server public key'), pubkeyControl, _('Generated from the server private key (read-only).'));
		pubkeyField.classList.add('awg-form-field--wide');

		var obfDefs = [
			[ 'jc', 'Jc', '4', _('Number of junk packets sent before each handshake (Jc).') ],
			[ 'jmin', 'Jmin', '50', _('Minimum size in bytes of junk packets (Jmin).') ],
			[ 'jmax', 'Jmax', '1000', _('Maximum size in bytes of junk packets (Jmax).') ],
			[ 's1', 'S1', '86', _('Extra bytes prepended to handshake initiation packets (S1).') ],
			[ 's2', 'S2', '574', _('Extra bytes prepended to handshake response packets (S2).') ],
			[ 'h1', 'H1', '1234567', _('Magic header for handshake initiation packets (H1).') ],
			[ 'h2', 'H2', '2345678', _('Magic header for handshake response packets (H2).') ],
			[ 'h3', 'H3', '3456789', _('Magic header for transport data packets (H3).') ],
			[ 'h4', 'H4', '4567890', _('Magic header for cookie reply packets (H4).') ]
		];
		var obfInputs = {};
		var obfFields = obfDefs.map(function(d) {
			obfInputs[d[0]] = E('input', {
				'type': 'number', 'class': 'cbi-input-text awg-form-input',
				'min': '0', 'max': '4294967295', 'step': '1',
				'value': settingValue(d[0], d[2])
			});
			return formField(d[1], obfInputs[d[0]], d[3]);
		});

		var restoreDefaultsBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral', 'type': 'button',
			'click': function() {
				if (restoreDefaultsBtn.disabled)
					return;
				base.confirmDialog(
					_('Restore default settings?'),
					_('Restore server and obfuscation settings to their default values? This will save and apply the changes immediately.'),
					_('Restore defaults')
				).then(function(ok) {
					if (!ok)
						return;
					restoreDefaultsBtn.disabled = true;
					saveSettingsBtn.disabled = true;
					var args = [ 'settings',
						'10.66.66.1', '51820', '1380', '', '192.168.50.1', '192.168.50.0/24' ];
					obfDefs.forEach(function(d) { args.push(d[2]); });
					return base.manage(args).then(function(out) {
						restoreDefaultsBtn.disabled = false;
						saveSettingsBtn.disabled = false;
						var res = base.parseResult(out);
						if (!res.ok) {
							base.notifyResult(out);
							return;
						}
						base.notify(_('Default settings restored and saved.'), 'info');
						return self.refresh();
					});
				});
			}
		}, _('Restore defaults'));

		var saveSettingsBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply', 'type': 'button',
			'click': function() {
				saveSettingsBtn.disabled = true;
				var args = [ 'settings',
					fAddress.value.trim(), fPort.value.trim(), fMtu.value.trim(),
					fEndpoint.value.trim(), fDns.value.trim(), fLan.value.trim() ];
				obfDefs.forEach(function(d) { args.push(obfInputs[d[0]].value.trim()); });
				return base.manage(args).then(function(out) {
					saveSettingsBtn.disabled = false;
					var res = base.parseResult(out);
					if (!res.ok) {
						base.notifyResult(out);
						return;
					}
					base.notify(_('Settings saved.'), 'info');
					return self.refresh();
				});
			}
		}, _('Save settings'));

		var settingsCard = E('section', { 'class': 'awg-card awg-glass awg-install-card awg-settings-card' }, [
			E('div', { 'class': 'awg-install-head' }, [
				E('h3', {}, [ base.icon('server'), ' ', _('Basic settings') ])
			]),
			E('div', { 'class': 'awg-card-block' }, [
				E('div', { 'class': 'awg-config-form' }, [
					E('div', { 'class': 'awg-form-section' }, [
						E('h4', { 'class': 'awg-form-section-title' }, _('Server')),
						E('div', { 'class': 'awg-form-grid awg-form-grid--3' }, [
							formField(_('Address'), fAddress, _('Server tunnel IPv4 address.')),
							formField(_('Listen port'), fPort, _('UDP port the server listens on (1-65535).')),
							formField(_('MTU'), fMtu, _('Tunnel MTU (576-9000).')),
							formField(_('Endpoint'), fEndpoint, _('Public domain, IPv4 or IPv6 address clients use to connect.')),
							formField(_('DNS'), fDns, _('Comma-separated DNS servers pushed to clients.')),
							formField(_('LAN subnet'), fLan, _('IPv4 CIDR reachable in split mode.')),
							pubkeyField
						])
					]),
					E('div', { 'class': 'awg-form-section' }, [
						E('h4', { 'class': 'awg-form-section-title' }, _('Obfuscation')),
						E('div', { 'class': 'awg-form-grid awg-form-grid--3' }, obfFields)
					]),
					E('div', { 'class': 'awg-form-actions' }, [ saveSettingsBtn, restoreDefaultsBtn ])
				])
			])
		]);

		var rows = this.peers.map(function(p) {
			var routeLabel = p.route === 'full' ? _('Full') : _('Split');
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-label': _('Name') }, [
					E('strong', {}, p.name),
					p.en ? '' : E('span', { 'class': 'awg-badge awg-badge--neutral awg-badge--inline' }, _('Disabled'))
				]),
				E('td', { 'class': 'td', 'data-label': _('IP address') }, E('code', { 'class': 'awg-code' }, p.ip + '/32')),
				E('td', { 'class': 'td', 'data-label': _('Mode') }, E('span', {
					'class': 'awg-badge ' + (p.route === 'full' ? 'awg-badge--info' : 'awg-badge--neutral')
				}, routeLabel)),
				E('td', { 'class': 'td', 'data-label': _('Last handshake') }, base.ago(p.hs)),
				E('td', { 'class': 'td', 'data-label': _('RX') }, base.bytes(p.rx)),
				E('td', { 'class': 'td', 'data-label': _('TX') }, base.bytes(p.tx)),
				E('td', { 'class': 'td awg-actions-cell', 'data-label': _('Actions') },
					E('div', { 'class': 'awg-row-actions' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-action', 'type': 'button',
							'click': function() { self.showConfig(p); }
						}, _('Config / QR')),
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral', 'type': 'button',
							'click': function() { self.togglePeer(p); }
						}, p.en ? _('Disable') : _('Enable')),
						E('button', {
							'class': 'btn cbi-button cbi-button-remove', 'type': 'button',
							'click': function() { self.deletePeer(p); }
						}, _('Delete'))
					])
				)
			]);
		});

		if (!rows.length)
			rows.push(E('tr', { 'class': 'tr awg-empty-row' }, E('td', {
				'class': 'td', 'colspan': 7
			}, E('em', {}, _('No devices yet. Add one below.')))));

		var table = E('table', { 'class': 'table cbi-section-table awg-table' }, [
			E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Name')),
				E('th', { 'class': 'th' }, _('IP address')),
				E('th', { 'class': 'th' }, _('Mode')),
				E('th', { 'class': 'th' }, _('Last handshake')),
				E('th', { 'class': 'th' }, _('RX')),
				E('th', { 'class': 'th' }, _('TX')),
				E('th', { 'class': 'th' }, _('Actions'))
			])),
			E('tbody', {}, rows)
		]);

		var nameInput = E('input', {
			'type': 'text', 'class': 'cbi-input-text',
			'placeholder': 'phone / laptop', 'maxlength': 24
		});
		var routeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'full' }, _('Full — all traffic goes through the router')),
			E('option', { 'value': 'split' }, _('Split — only the router LAN and VPN subnet'))
		]);
		var addBtn = E('button', {
			'class': 'btn cbi-button cbi-button-add', 'type': 'button',
			'click': function() {
				var n = (nameInput.value || '').trim();
				if (!n) {
					base.notify(_('Enter a device name first.'), 'warning');
					return;
				}
				addBtn.disabled = true;
				base.manage([ 'add', n, routeSel.value ]).then(function(out) {
					addBtn.disabled = false;
					if (!out || out.indexOf('err:exec') === 0) {
						base.notifyResult(out);
						return;
					}
					var res = base.parseResult(out);
					if (res.ok) {
						base.notify(_('Device added: %s').format(res.detail || n), 'info');
						nameInput.value = '';
						return self.refresh();
					}
					base.notifyResult(out);
				});
			}
		}, _('Add device'));

		var topbar = E('div', { 'class': 'awg-topbar awg-glass' }, [
			E('div', { 'class': 'awg-logo' }, base.icon('logo')),
			E('div', { 'class': 'awg-topbar-title-wrap' }, [
				E('div', { 'class': 'awg-topbar-title' }, _('Server management')),
				E('div', { 'class': 'awg-topbar-sub' }, _('Manage server devices and their client configurations'))
			]),
			E('span', { 'class': 'awg-spacer' }),
			E('span', { 'class': 'awg-badge awg-badge--info' }, base.pluginVersion)
		]);

		L.dom.content(this.root, base.pageRoot([
			E('div', { 'class': 'awg-shell' }, [
				E('div', { 'class': 'awg-wrap' }, [
					topbar,
					E('main', { 'class': 'awg-main' }, [
			settingsCard,
			E('section', { 'class': 'awg-card awg-glass awg-install-card' }, [
				E('div', { 'class': 'awg-install-head' }, [
					E('h3', {}, [ base.icon('server'), ' ', _('Add device') ])
				]),
				E('div', { 'class': 'awg-card-block' }, [
					E('div', { 'class': 'cbi-value' }, [
						E('label', { 'class': 'cbi-value-title' }, _('Device name')),
						E('div', { 'class': 'cbi-value-field' }, [
							nameInput,
							E('div', { 'class': 'cbi-value-description' },
								_('Letters, digits, underscore and dash only. The IP address and keys are generated automatically.'))
						])
					]),
					E('div', { 'class': 'cbi-value' }, [
						E('label', { 'class': 'cbi-value-title' }, _('Purpose')),
						E('div', { 'class': 'cbi-value-field' }, [
							routeSel,
							E('div', { 'class': 'cbi-value-description' },
								_('Full: all traffic from the device exits through this router. Split: only the router LAN and VPN subnet are reachable.'))
						])
					]),
					E('div', { 'class': 'awg-form-actions' }, [ addBtn ])
				])
			]),
			E('section', { 'class': 'awg-card awg-glass awg-install-card' }, [
				E('div', { 'class': 'awg-install-head' }, [
					E('h3', {}, [ base.icon('server'), ' ', _('Device list') ])
				]),
				E('div', { 'class': 'awg-card-block awg-table-wrap' }, [
					table,
					E('div', { 'class': 'awg-toolbar awg-table-toolbar' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral', 'type': 'button',
							'click': function() { self.refresh(); }
						}, _('Refresh')),
						E('span', { 'class': 'awg-muted' }, up ? _('The server is running.') : _('The server is stopped.'))
					])
				])
			])
					]),
					base.versionFooter()
				])
			])
		]));
	},

	togglePeer: function(p) {
		var self = this;
		return base.manage([ 'toggle', p.id ]).then(function(out) {
			var res = base.parseResult(out);
			if (res.ok) {
				base.notify(res.detail === 'enabled' ? _('Device enabled.') : _('Device disabled.'), 'info');
				return self.refresh();
			}
			base.notifyResult(out);
		});
	},

	deletePeer: function(p) {
		var self = this;
		return base.confirmDialog(
			_('Delete device'),
			_('Delete device “%s”? Its generated config will stop working.').format(p.name),
			_('Delete'), true
		).then(function(ok) {
			if (!ok)
				return;
			return base.manage([ 'del', p.id ]).then(function(out) {
				var res = base.parseResult(out);
				if (res.ok) {
					base.notify(_('Device deleted.'), 'info');
					return self.refresh();
				}
				base.notifyResult(out);
			});
		});
	},

	showConfig: function(p) {
		var mode = p.route === 'full' ? 'full' : 'split';

		var qrBox = E('div', { 'class': 'awg-qr' });
		var qrFallback = E('div', { 'class': 'awg-qr-fallback' }, _('QR code is unavailable.'));
		var ta = E('textarea', {
			'class': 'cbi-input-textarea awg-conf-textarea',
			'readonly': 'readonly', 'rows': 18, 'wrap': 'off', 'spellcheck': 'false'
		});
		var msg = E('div', { 'class': 'awg-muted awg-inline-note' });

		function renderQr(text) {
			qrBox.innerHTML = '';
			if (!text)
				return false;
			try {
				var QR_PIXEL = 4;
				var svg = uqr.renderSVG(text, {
					pixelSize: QR_PIXEL,
					border: 4,
					whiteColor: '#ffffff',
					blackColor: '#111111'
				});
				/* Use an integer number of CSS pixels per module so the QR
				   stays crisp and large enough for phone scanners. */
				var widthMatch = svg.match(/width="(\d+)"/);
				var modules = widthMatch ? Math.round(parseInt(widthMatch[1], 10) / QR_PIXEL) : 0;
				if (modules)
					qrBox.style.setProperty('--awg-qr-modules', String(modules));
				svg = svg.replace('<svg ', '<svg shape-rendering="crispEdges" ');
				dom.content(qrBox, Object.assign(E(svg), {
					style: 'display:block;width:100%;height:auto'
				}));
				return true;
			} catch (e) {
				return false;
			}
		}

		function loadConf() {
			return base.manage([ 'conf', p.id, mode ]).then(function(raw) {
				var conf = (raw || '').trim();
				if (conf.indexOf('err:') === 0) {
					var err = base.messageForCode(conf.substring(4).split(':')[0]);
					msg.textContent = err;
					ta.value = '';
					qrBox.style.display = 'none';
					qrFallback.style.display = '';
					qrFallback.textContent = err;
				}
				else {
					msg.textContent = '';
					ta.value = conf;
					var ok = renderQr(conf);
					qrBox.style.display = ok ? '' : 'none';
					qrFallback.style.display = ok ? 'none' : '';
				}
			});
		}

		var sel = E('select', {
			'class': 'cbi-input-select',
			'change': function(ev) {
				mode = ev.target.value;
				base.manage([ 'route', p.id, mode ]).then(loadConf);
			}
		}, [
			E('option', { 'value': 'full', 'selected': mode === 'full' ? 'selected' : null }, _('Full — all traffic goes through the router')),
			E('option', { 'value': 'split', 'selected': mode === 'split' ? 'selected' : null }, _('Split — only the router LAN and VPN subnet'))
		]);

		var copyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral', 'type': 'button',
			'click': function() {
				copyText(ta.value).then(function() {
					base.notify(_('Configuration copied.'), 'info');
				}).catch(function() {
					base.notify(_('Copy failed. Select the text and copy it manually.'), 'warning');
				});
			}
		}, _('Copy configuration'));

		loadConf().then(function() {
			ui.showModal(_('Device config — %s').format(p.name), [
				E('div', { 'class': 'cbi-value awg-device-mode-row' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Routing mode')),
					E('div', { 'class': 'cbi-value-field' }, [
						sel,
						E('div', { 'class': 'cbi-value-description' },
							_('Full: every packet from the device exits through this router. Split: only the router LAN and VPN subnet.'))
					])
				]),
				msg,
				E('div', { 'class': 'awg-qr-wrap' }, [ qrBox, qrFallback ]),
				E('p', { 'class': 'cbi-value-description awg-center' },
					_('Import this profile in the AmneziaVPN app by scanning the QR code.')),
				ta,
				E('div', { 'class': 'right awg-modal-actions' }, [
					copyBtn,
					E('button', {
						'class': 'btn cbi-button-neutral', 'type': 'button',
						'click': function() { ui.hideModal(); }
					}, _('Close'))
				])
			], 'cbi-modal', 'awg-modal', 'awg-modal--device');
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
