'use strict';
'require view';
'require ui';
'require rpc';
'require dom';
'require form';
'require uci';
'require upnp-nat-relay/utils as utils';
'require upnp-nat-relay.onboarding as onboarding';

var callStatus = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'status',
	expect: { '': {} }
});

var callServiceStart = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'start',
	expect: { '': {} }
});

var callProxyCompat = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'proxy-compat',
	expect: { '': {} }
});

var callRemoveLegacyOpenclash = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'remove-openclash-rule',
	expect: { '': {} }
});

function buildProxyCompatibilityStatus(initialResult) {
	var node = E('div', { 'class': 'ubr-proxy-compat-status', 'role': 'status' });
	var current = initialResult && initialResult.proxyCompatibilityCurrent
		? initialResult.proxyCompatibilityCurrent : null;
	var error = initialResult && initialResult._error ? initialResult._error : null;
	var checking = false;
	var cleanupBusy = false;
	var diagnosticsOpen = false;
	var restoreRecheckFocus = false;

	function errorText(err) {
		if (!err)
			return _('Unable to read proxy compatibility status');
		if (err.message)
			return String(err.message);
		return String(err);
	}

	function reasonText(reason) {
		switch (reason) {
			case 'no_proxy_detected':
				return _('No proxy software was detected. Inbound mappings are handled directly by the relay DNAT table.');
			case 'proxy_installed_not_running':
				return _('Proxy software is installed, but its service is not running.');
			case 'openclash_localnetwork_confirmed':
				return _('The configured WAN IPv4 is matched by OpenClash runtime localnetwork, and the OpenClash mangle return guard is present.');
			case 'openclash_localnetwork_missing':
				return _('OpenClash is running, but the configured WAN IPv4 is not in its runtime localnetwork set; inbound mappings may still be intercepted.');
			case 'openclash_return_guard_missing':
				return _('OpenClash is running, but its mangle return guard for localnetwork was not found in the live ruleset.');
			case 'openclash_runtime_unreadable':
				return _('OpenClash is running, but the runtime nftables ruleset or localnetwork set could not be read.');
			case 'wan_ipv4_unavailable':
				return _('OpenClash is running, but the upstream WAN IPv4 could not be determined for the configured interface.');
			case 'proxy_running_unverified':
				return _('A proxy service is running. Its transparent-proxy rules cannot be proven safe from this read-only probe.');
			case 'multiple_proxies_running':
				return _('Multiple proxy services are running; only OpenClash has a dedicated runtime exemption check.');
			default:
				return reason ? String(reason) : _('Unknown');
		}
	}

	function environmentList(value) {
		return Array.isArray(value) ? value.filter(function(item) { return !!item; }) : [];
	}

	function environmentText(cur) {
		if (!cur)
			return '-';
		var running = environmentList(cur.running);
		var installed = environmentList(cur.installed);
		if (running.length)
			return running.join(' / ');
		if (installed.length)
			return _('Installed (stopped): %s').format(installed.join(' / '));
		return _('None detected');
	}

	function mechanismText(cur) {
		if (!cur)
			return '-';
		switch (cur.mode) {
			case 'native':
				return _('Native relay DNAT (no proxy interception)');
			case 'openclash_localnetwork':
				return _('Relay DNAT with verified OpenClash exemption');
			case 'conditional':
				return _('Conditional — proxy runtime rules decide');
			case 'unverified':
				return _('Unverified — runtime firewall unreadable');
			default:
				return cur.mode ? String(cur.mode) : '-';
		}
	}

	function ipv4Text(cur) {
		var ipv4 = cur && cur.families && cur.families.ipv4 ? cur.families.ipv4 : {};
		switch (ipv4.state) {
			case 'ready':
				return ipv4.detail === 'openclash_localnetwork_matched'
					? _('Matched by OpenClash localnetwork')
					: _('Handled by relay DNAT table');
			case 'conditional':
				return _('Proxy interception may apply to some ports');
			case 'unverified':
				return _('Unable to verify runtime firewall path');
			case 'inactive':
				return _('Relay DNAT table not installed');
			default:
				return ipv4.detail ? String(ipv4.detail) : _('Unknown');
		}
	}

	function boolText(value) {
		if (value === true)
			return _('Yes');
		if (value === false)
			return _('No');
		return _('Not available');
	}

	function interceptorText(cur) {
		var list = cur && Array.isArray(cur.preroutingInterceptors) ? cur.preroutingInterceptors : [];
		if (!list.length)
			return _('None detected before relay');
		return list.map(function(item) {
			return (item.table || '-') + ' ' + (item.chain || '-') +
				' (' + (item.priority !== undefined ? item.priority : '-') + ', ' + (item.kind || '-') + ')';
		}).join('; ');
	}

	function listText(value) {
		var list = environmentList(value);
		return list.length ? list.join(' / ') : _('None detected');
	}

	function headline() {
		if (checking)
			return {
				title: _('Checking proxy compatibility'),
				desc: _('Reading installed proxy software and the live prerouting ruleset'),
				tone: 'is-checking',
				icon: '\u2026'
			};
		if (cleanupBusy)
			return {
				title: _('Removing legacy OpenClash rules'),
				desc: _('Only plugin-owned lan_ac_traffic sections are removed'),
				tone: 'is-checking',
				icon: '\u2026'
			};
		if (error)
			return {
				title: _('Unable to read proxy compatibility status'),
				desc: _('Check again'),
				tone: 'is-error',
				icon: '?'
			};
		if (!current)
			return {
				title: _('Not checked yet'),
				desc: _('Run a read-only check to inspect proxy software and runtime prerouting rules.'),
				tone: 'is-idle',
				icon: '?'
			};
		if (current.state === 'ready') {
			var title = _('Proxy compatibility ready');
			if (current.reason === 'no_proxy_detected')
				title = _('No proxy software detected');
			else if (current.reason === 'proxy_installed_not_running')
				title = _('Proxy software installed but not running');
			else if (current.reason === 'openclash_localnetwork_confirmed')
				title = _('OpenClash inbound exemption confirmed');
			if (!current.relayTablePresent)
				return {
					title: title + '; ' + _('relay DNAT table not installed'),
					desc: reasonText(current.reason),
					tone: 'is-pending',
					icon: '!'
				};
			return {
				title: title,
				desc: reasonText(current.reason),
				tone: 'is-ready',
				icon: '\u2713'
			};
		}
		if (current.state === 'conditional')
			return {
				title: _('Proxy detected — inbound interception possible'),
				desc: reasonText(current.reason),
				tone: 'is-warning',
				icon: '!'
			};
		return {
			title: _('Proxy compatibility unverified'),
			desc: reasonText(current.reason),
			tone: 'is-warning',
			icon: '!'
		};
	}

	function keyValue(rows, className) {
		var list = E('div', { 'class': className });
		rows.forEach(function(row) {
			list.appendChild(E('div', { 'class': className + '-key' }, row[0]));
			list.appendChild(E('div', { 'class': className + '-value' }, row[1]));
		});
		return list;
	}

	function factRows(cur) {
		return [
			[ _('Proxy environment'), environmentText(cur) ],
			[ _('Compatibility mechanism'), mechanismText(cur) ],
			[ 'IPv4', ipv4Text(cur) ],
			[ 'IPv6', _('Not supported (IPv4 DNAT only)') ]
		];
	}

	function detailRows(cur) {
		var rows = [];
		rows.push([ _('Reason'), reasonText(cur.reason) ]);
		rows.push([ _('Checked at'), cur.checkedAt || '-' ]);
		rows.push([ _('Relay nftables table'), cur.relayTablePresent ? _('Present') : _('Not installed') ]);
		rows.push([ _('Upstream WAN interface'), cur.wanInterface || '-' ]);
		rows.push([ _('Upstream WAN IPv4'), cur.wanIpv4 || _('Not detected') ]);
		if (environmentList(cur.running).indexOf('OpenClash') !== -1) {
			rows.push([ _('OpenClash localnetwork match'), boolText(cur.openclashLocalnetworkMatch) ]);
			rows.push([ _('OpenClash mangle return guard'), boolText(cur.openclashMangleReturnGuard) ]);
		}
		rows.push([ _('Prerouting interceptors before relay'), interceptorText(cur) ]);
		rows.push([ _('Installed proxy software'), listText(cur.installed) ]);
		rows.push([ _('Running proxy software'), listText(cur.running) ]);
		rows.push([ _('Legacy OpenClash rules'), String(cur.legacyOpenclashRules || 0) ]);
		return rows;
	}

	function runCleanup() {
		if (checking || cleanupBusy)
			return Promise.resolve();
		cleanupBusy = true;
		error = null;
		render();
		return utils.rpcWithRetry(function() { return callRemoveLegacyOpenclash(); }).then(function(result) {
			if (!result || result.success !== true)
				throw new Error(result && (result.error || result.message) || _('cleanup failed'));
			ui.addNotification(null, E('p', _('Removed %d legacy OpenClash rule section(s).').format(result.removed || 0)), 'info');
			cleanupBusy = false;
			checking = true;
			return utils.rpcWithRetry(function() { return callProxyCompat(); });
		}).then(function(result) {
			if (current && result && result.proxyCompatibilityCurrent)
				current = result.proxyCompatibilityCurrent;
			checking = false;
			render();
		}).catch(function(e) {
			cleanupBusy = false;
			checking = false;
			error = e;
			render();
			ui.addNotification(null, E('p', _('Failed to remove legacy OpenClash rules:') + ' ' + errorText(e)), 'error');
		});
	}

	function runCheck() {
		if (checking || cleanupBusy)
			return Promise.resolve();
		checking = true;
		error = null;
		restoreRecheckFocus = true;
		render();
		return utils.rpcWithRetry(function() { return callProxyCompat(); }).then(function(result) {
			if (!result || result.success === false || !result.proxyCompatibilityCurrent)
				throw new Error(result && result.error || _('proxy compatibility probe failed'));
			current = result.proxyCompatibilityCurrent;
			checking = false;
			render();
		}).catch(function(e) {
			checking = false;
			error = e;
			render();
		});
	}

	function build() {
		var children = [];
		var state = headline();

		children.push(E('div', { 'class': 'ubr-proxy-compat-state ' + state.tone }, [
			E('span', { 'class': 'ubr-proxy-compat-icon', 'aria-hidden': 'true' }, state.icon),
			E('div', { 'class': 'ubr-proxy-compat-heading' }, [
				E('div', { 'class': 'ubr-proxy-compat-title' }, state.title),
				E('div', { 'class': 'ubr-proxy-compat-desc' }, state.desc)
			])
		]));

		if (current && !checking && !cleanupBusy) {
			children.push(keyValue(factRows(current), 'ubr-proxy-compat-fact'));
			var details = detailRows(current);
			var detailsBody = [
				keyValue(details, 'ubr-proxy-compat-fact'),
				E('p', { 'class': 'ubr-proxy-compat-note' },
					_('This probe is read-only and covers local firewall and interface state. It does not modify proxy configuration or prove end-to-end proxy behavior.'))
			];
			if ((current.legacyOpenclashRules || 0) > 0) {
				detailsBody.push(E('div', { 'class': 'ubr-proxy-compat-legacy' }, [
					E('p', { 'class': 'ubr-proxy-compat-note' },
						_('Legacy OpenClash lan_ac_traffic sections written by earlier plugin versions were found. Cleanup removes only sections carrying this plugin\'s comment; it does not restart OpenClash or restore old backups.')),
					E('button', {
						'type': 'button',
						'class': 'cbi-button cbi-button-reset ubr-proxy-compat-cleanup',
						'click': runCleanup
					}, _('Remove legacy OpenClash rules'))
				]));
			}
			var detailsNode = E('details', { 'class': 'ubr-proxy-compat-details' }, [
				E('summary', {}, _('Proxy diagnostics')),
				E('div', { 'class': 'ubr-proxy-compat-details-body' }, detailsBody)
			]);
			detailsNode.open = diagnosticsOpen;
			detailsNode.addEventListener('toggle', function() { diagnosticsOpen = !!detailsNode.open; });
			children.push(detailsNode);
		}

		if (!checking && !cleanupBusy) {
			var recheckButton = E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-action ubr-proxy-compat-recheck',
				'click': runCheck
			}, current ? _('Check again') : _('Start check'));
			children.push(E('div', { 'class': 'ubr-proxy-compat-actions' }, [ recheckButton ]));
		}

		if (error) {
			children.push(E('details', { 'class': 'ubr-proxy-compat-error-details' }, [
				E('summary', {}, _('Technical details')),
				E('pre', {}, errorText(error))
			]));
		}

		return children;
	}

	function render() {
		if (!node)
			return;
		var hadFocus = typeof document !== 'undefined' && document.activeElement &&
			node.contains && node.contains(document.activeElement);
		while (node.firstChild)
			node.removeChild(node.firstChild);
		build().forEach(function(child) { node.appendChild(child); });
		if ((hadFocus || restoreRecheckFocus) && typeof node.querySelector === 'function') {
			var button = node.querySelector('.ubr-proxy-compat-recheck');
			if (button && !button.disabled && typeof button.focus === 'function')
				button.focus();
		}
		restoreRecheckFocus = false;
	}

	render();
	return { node: node, refresh: runCheck };
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('upnp_nat_relay').catch(utils.loadFailed('settings')),
			utils.rpcWithRetry(function() { return callProxyCompat(); }).catch(function(error) {
				return { _error: error };
			}),
			onboarding.readState()
		]).then(function(results) {
			if (results[0] && results[0]._loadError)
				return results[0];
			return {
				proxy: results[1],
				guide: results[2] || { seen: [], setupDone: false, replay: false }
			};
		});
	},

	render: function(data) {
		utils.loadSharedCSS();
		if (data && data._loadError)
			return E('div', { 'class': 'cbi-map' }, [
				E('h2', { 'name': 'content' }, _('Settings')),
				utils.errorPanel(_('Unable to load configuration'), _('Retry the page; if it keeps failing, check the service log.'), data._loadError)
			]);
		var proxyResult = data && data.proxy ? data.proxy : null;
		var guideState = data && data.guide ? data.guide : { seen: [], setupDone: false, replay: false };
		var canPersistGuide = !(typeof L !== 'undefined' && L.hasViewPermission && L.hasViewPermission() === false);
		var seenGuides = onboarding.parseSeen(guideState.seen);
		var replayGuide = !!guideState.replay;
		var basicGuideSeen = onboarding.isSeen(seenGuides, onboarding.BASIC_GUIDE_ID);
		var settingsGuideSeen = onboarding.isSeen(seenGuides, onboarding.SETTINGS_GUIDE_ID);
		var settingsGuideVisible = !settingsGuideSeen && (replayGuide || !basicGuideSeen);
		var setupDone = !!guideState.setupDone ||
			!!(uci.get('upnp_nat_relay', 'main', 'bind_ifname') || uci.get('upnp_nat_relay', 'main', 'upstream_wan_if'));
		var m, s, o;

		m = new form.Map('upnp_nat_relay', _('Settings'));

		s = m.section(form.TypedSection, 'service', _('Service & Sync'));
		s.anonymous = true;

		o = s.option(form.Flag, 'enabled', _('Enable Automatic Sync'),
			_('Run the background service and periodically synchronize accepted UPnP mappings.'));
		o.default = '0';
		o.rmempty = false;

		o = s.option(form.Value, 'interval', _('Sync Interval (seconds)'),
			_('How often the background service checks the downstream router.'));
		o.datatype = 'range(10,86400)';
		o.placeholder = '60';
		o.rmempty = false;

		o = s.option(form.Flag, 'dry_run', _('Dry Run Mode'),
			_('Read and filter mappings without creating DNAT rules.'));
		o.default = '0';

		o = s.option(form.Flag, 'clear_on_stop', _('Clear Rules on Stop'),
			_('Remove dynamic DNAT rules when the service stops.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'failure_grace_count', _('Failure Grace Count'),
			_('Clear rules after this many consecutive sync failures. Set to 0 to never clear because of failures.'));
		o.datatype = 'range(0,100)';
		o.placeholder = '3';
		o.rmempty = false;

		if (onboarding.hasDismissedGuide(seenGuides) && canPersistGuide) {
			o = s.option(form.DummyValue, '_guide_reset', _('Beginner guide'),
				_('Show the setup guide again on Overview and Settings.'));
			o.cfgvalue = function() { return ''; };
		}

		s = m.section(form.TypedSection, 'service', _('Automation'));
		s.anonymous = true;

		o = s.option(form.Flag, 'show_advanced_config', _('Show Advanced Configuration'),
			_('Allow setup flows to change network, firewall, and service configuration.'));
		o.default = '0';
		o.rmempty = false;

		s = m.section(form.TypedSection, 'service', _('Proxy compatibility'));
		s.anonymous = true;

		o = s.option(form.DummyValue, '_proxy_compat', _('Compatibility status'),
			_('Read-only check of installed proxy software and whether it may intercept inbound mappings (supports 7 common packages; only OpenClash can confirm an exemption). The relay never modifies proxy configuration.'));
		o.cfgvalue = function() { return ''; };

		s = m.section(form.TypedSection, 'service', _('Logging'));
		s.anonymous = true;

		o = s.option(form.ListValue, 'log_level', _('Log Level'),
			_('Controls the verbosity of system log output.'));
		o.value('debug', _('Debug'));
		o.value('info', _('Info'));
		o.value('warn', _('Warning'));
		o.value('error', _('Error'));
		o.default = 'info';
		o.rmempty = false;

		var guideDismissButton = !settingsGuideVisible ? null : E('button', {
			'type': 'button',
			'class': 'btn cbi-button',
			'data-ubr-guide-dismiss': '1'
		}, [ _('Hide guide') ]);
		if (guideDismissButton) {
			if (!canPersistGuide)
				guideDismissButton.disabled = true;
			guideDismissButton.addEventListener('click', function() {
				if (!canPersistGuide || guideDismissButton.disabled)
					return;
				utils.setBusy(guideDismissButton, _('Saving...'));
				onboarding.markSeen(onboarding.SETTINGS_GUIDE_ID, seenGuides, { preserveReplay: true, replay: replayGuide }).then(function() {
					window.location.reload();
				}).catch(function(error) {
					utils.resetBusy(guideDismissButton);
					ui.addNotification(null, E('p', _('Unable to save guide state: %s').format(error && error.message ? error.message : error)), 'error');
				});
			});
		}
		var guideCard = !settingsGuideVisible ? null : E('div', { 'class': 'cbi-section ubr-guide', 'data-ubr-guide': 'settings' }, [
			E('div', { 'class': 'ubr-guide-head' }, [
				E('h3', {}, [ _('Beginner guide') ]),
				guideDismissButton
			]),
			E('p', { 'class': 'ubr-guide-intro' }, [ setupDone
				? _('Setup is saved. This page is for later adjustments; return to Overview to check service status and mappings.')
				: _('New to UPnP NAT Relay? Run the setup wizard first to match your downstream router and upstream WAN. This page is for later adjustments.') ]),
			E('div', { 'class': 'ubr-guide-next-actions' }, setupDone ? [
				E('a', { 'class': 'btn cbi-button cbi-button-action', 'href': utils.pageUrl('overview') }, [ _('Back to overview') ]),
				E('a', { 'class': 'btn cbi-button', 'href': utils.pageUrl('wizard') }, [ _('Open Setup Wizard') ])
			] : [
				E('a', { 'class': 'btn cbi-button cbi-button-action', 'href': utils.pageUrl('wizard') }, [ _('Open Setup Wizard') ])
			])
		]);
		var resetGuideButton = onboarding.hasDismissedGuide(seenGuides) && canPersistGuide ? E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'data-ubr-guide-reset': '1'
		}, [ _('Show beginner guide again') ]) : null;
		if (resetGuideButton) {
			resetGuideButton.addEventListener('click', function() {
				if (resetGuideButton.disabled)
					return;
				utils.setBusy(resetGuideButton, _('Saving...'));
				onboarding.resetSeen(onboarding.BASIC_GUIDE_ID, seenGuides).then(function() {
					window.location.href = utils.pageUrl('overview');
				}).catch(function(error) {
					utils.resetBusy(resetGuideButton);
					ui.addNotification(null, E('p', _('Unable to save guide state: %s').format(error && error.message ? error.message : error)), 'error');
				});
			});
		}

		return m.render().then(function(rendered) {
			var widget = buildProxyCompatibilityStatus(proxyResult);
			var row = rendered && rendered.querySelector
				? (rendered.querySelector('.cbi-value[data-name="_proxy_compat"]') ||
					rendered.querySelector('[id*="cbi-upnp_nat_relay-main-_proxy_compat"]'))
				: null;
			var field = row && row.querySelector ? row.querySelector('.cbi-value-field') : null;
			if (field)
				field.insertBefore(widget.node, field.firstChild);
			if (guideCard) {
				var firstSection = rendered && rendered.querySelector ? rendered.querySelector('.cbi-section') : null;
				if (firstSection && firstSection.parentNode)
					firstSection.parentNode.insertBefore(guideCard, firstSection);
				else if (rendered)
					rendered.appendChild(guideCard);
			}
			if (resetGuideButton) {
				var resetRow = rendered && rendered.querySelector
					? (rendered.querySelector('.cbi-value[data-name="_guide_reset"]') ||
						rendered.querySelector('[id*="cbi-upnp_nat_relay-main-_guide_reset"]'))
					: null;
				var resetField = resetRow && resetRow.querySelector ? resetRow.querySelector('.cbi-value-field') : null;
				if (resetField)
					resetField.insertBefore(resetGuideButton, resetField.firstChild);
			}
			return utils.renderWithFooter(rendered, utils.FOOTER_OPTIONS);
		});
	},

	handleSave: function(ev) {
		var tasks = [];

		document.getElementById('maincontent')
			.querySelectorAll('.cbi-map').forEach(function(map) {
				tasks.push(dom.callClassMethod(map, 'save'));
			});

		return Promise.all(tasks);
	},

	handleSaveApply: function(ev, mode) {
		var oldEnabled = uci.get('upnp_nat_relay', 'main', 'enabled') || '0';

		return this.handleSave(ev).then(function() {
			return utils.safeApply();
		}).then(function() {
			return uci.load('upnp_nat_relay');
		}).then(function() {
			var newEnabled = uci.get('upnp_nat_relay', 'main', 'enabled') || '0';

			if (newEnabled !== '1') {
				if (oldEnabled === '1') {
					ui.addNotification(null, E('p', _('Configuration saved. Service has been stopped.')), 'info');
				} else {
					ui.addNotification(null, E('p', _('Configuration saved and applied.')), 'info');
				}
				utils.reloadSoon(600);
				return;
			}

			if (oldEnabled !== '1') {
				ui.addNotification(null, E('p', _('Configuration saved. Starting service and waiting for first sync...')), 'info');
				return callServiceStart().then(utils.requireSuccess).then(function() {
					return utils.waitForServiceReady(callStatus);
				}).then(function(status) {
					if (status && status.last_result === 'starting')
						ui.addNotification(null, E('p', _('Service started, but the first sync is still in progress. Refreshing current status.')), 'warning');
					else
						ui.addNotification(null, E('p', _('Configuration applied and service is ready.')), 'info');
					utils.reloadSoon(300);
				});
			}

			ui.addNotification(null, E('p', _('Configuration saved. The running service will pick up changes on the next sync cycle.')), 'info');
			utils.reloadSoon(600);
		}).catch(function(e) {
			ui.addNotification(null, E('p', _('Failed to apply configuration:') + ' ' + e.message), 'error');
		});
	}
});
