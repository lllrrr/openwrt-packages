'use strict';
'require view';
'require rpc';
'require ui';

var callStatus = rpc.declare({
	object: 'luci.ptb',
	method: 'status',
	expect: {}
});

var callGetDevices = rpc.declare({
	object: 'luci.ptb',
	method: 'get_devices',
	expect: { devices: [] }
});

var callHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints',
	expect: {}
});

var callSave = rpc.declare({
	object: 'luci.ptb',
	method: 'save',
	params: ['mode', 'macs', 'chains', 'comment'],
	expect: {}
});

var callEnable = rpc.declare({
	object: 'luci.ptb',
	method: 'enable',
	params: ['mode', 'macs', 'chains', 'comment'],
	expect: {}
});

var callDisable = rpc.declare({
	object: 'luci.ptb',
	method: 'disable',
	expect: {}
});

var callUpdate = rpc.declare({
	object: 'luci.ptb',
	method: 'update',
	params: ['mode', 'macs', 'chains', 'comment'],
	expect: {}
});

var callGetLogs = rpc.declare({
	object: 'luci.ptb',
	method: 'get_logs',
	expect: { logs: [] }
});

var callClearLogs = rpc.declare({
	object: 'luci.ptb',
	method: 'clear_logs',
	expect: {}
});

var MAC_REGEX = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/;
var IDENT_REGEX = /^[a-zA-Z0-9_.-]+$/;
var COMMENT_REGEX = /^[a-zA-Z0-9_.-]*$/;
var VALID_FAMILIES = {
	inet: true,
	ip: true,
	ip6: true,
	arp: true,
	bridge: true,
	netdev: true
};

function parseChainTarget(raw) {
	if (typeof raw !== 'string')
		return null;
	var s = raw.trim();
	if (!s)
		return null;
	var parts = s.split(/\s+/);
	var family, table, chain;
	if (parts.length === 1) {
		family = 'inet';
		table = 'fw4';
		chain = parts[0];
	} else if (parts.length === 2) {
		family = 'inet';
		table = parts[0];
		chain = parts[1];
	} else if (parts.length === 3) {
		family = parts[0].toLowerCase();
		table = parts[1];
		chain = parts[2];
	} else {
		return null;
	}
	if (!VALID_FAMILIES[family] || !IDENT_REGEX.test(table) || !IDENT_REGEX.test(chain))
		return null;
	return {
		family: family,
		table: table,
		chain: chain,
		key: family + ' ' + table + ' ' + chain
	};
}

function normalizeChainTarget(raw) {
	var parsed = parseChainTarget(raw);
	return parsed ? parsed.key : '';
}

function resolveTableInput(rawTable, existingTables) {
	var s = (rawTable || '').trim();
	if (!s) {
		return { ok: true, family: 'inet', table: 'fw4', key: 'inet fw4', defaulted: true };
	}
	var parts = s.split(/\s+/);
	if (parts.length === 2) {
		var fam = parts[0].toLowerCase();
		var tbl = parts[1];
		if (!VALID_FAMILIES[fam] || !IDENT_REGEX.test(tbl))
			return { ok: false, error: 'invalid' };
		return { ok: true, family: fam, table: tbl, key: fam + ' ' + tbl, defaulted: false };
	}
	if (parts.length === 1) {
		var name = parts[0];
		if (!IDENT_REGEX.test(name))
			return { ok: false, error: 'invalid' };
		var tables = Array.isArray(existingTables) ? existingTables : [];
		var matches = tables.filter(function(t) {
			var tp = String(t).split(/\s+/);
			return tp.length === 2 && tp[1] === name;
		});
		if (matches.indexOf('inet ' + name) !== -1)
			return { ok: true, family: 'inet', table: name, key: 'inet ' + name, defaulted: false };
		if (matches.length === 1) {
			var mp = matches[0].split(/\s+/);
			return { ok: true, family: mp[0], table: mp[1], key: matches[0], defaulted: false };
		}
		if (matches.length > 1)
			return { ok: false, error: 'ambiguous', raw: name, matches: matches };
		return { ok: true, family: 'inet', table: name, key: 'inet ' + name, defaulted: false };
	}
	return { ok: false, error: 'invalid' };
}

var PTB_CSS_REV = '20261208-3';

function ensureStylesheet(version) {
	var id = 'ptb-stylesheet';
	var ver = (version ? String(version).trim() + '-' : '') + PTB_CSS_REV;
	var href = L.resource('ptb/ptb.css') + '?v=' + encodeURIComponent(ver);
	var link = document.getElementById(id);
	if (!link) {
		link = document.createElement('link');
		link.id = id;
		link.rel = 'stylesheet';
		link.href = href;
		document.head.appendChild(link);
	} else if (link.getAttribute('href') !== href) {
		link.href = href;
	}
}

function normalizeMac(mac) {
	return (mac || '').trim().toLowerCase();
}

function normalizeConfig(cfg) {
	var mode = (cfg && cfg.mode === 'whitelist') ? 'whitelist' : 'blacklist';
	var macs = Array.isArray(cfg && cfg.macs) ? cfg.macs.map(normalizeMac).filter(Boolean) : [];
	var chains = Array.isArray(cfg && cfg.chains) ? cfg.chains.map(normalizeChainTarget).filter(Boolean) : [];
	var comment = (cfg && typeof cfg.comment === 'string') ? cfg.comment.trim() : 'default';

	macs = Array.from(new Set(macs)).sort();
	chains = Array.from(new Set(chains)).sort();

	return {
		mode: mode,
		macs: macs,
		chains: chains,
		comment: comment
	};
}

function configsEqual(a, b) {
	if (!a || !b)
		return false;
	var na = normalizeConfig(a);
	var nb = normalizeConfig(b);
	if (na.mode !== nb.mode || na.comment !== nb.comment)
		return false;
	if (na.macs.length !== nb.macs.length || na.chains.length !== nb.chains.length)
		return false;
	for (var i = 0; i < na.macs.length; i++) {
		if (na.macs[i] !== nb.macs[i])
			return false;
	}
	for (var j = 0; j < na.chains.length; j++) {
		if (na.chains[j] !== nb.chains[j])
			return false;
	}
	return true;
}

function mergeDeviceCatalog(backendDevices, hostHints) {
	var map = {};
	var upsert = function(mac, label, ip) {
		var nm = normalizeMac(mac);
		if (!MAC_REGEX.test(nm))
			return;
		var cleanLabel = (label || '').trim();
		if (cleanLabel === '*')
			cleanLabel = '';
		var cleanIp = (ip || '').trim();
		if (!map[nm]) {
			map[nm] = {
				mac: nm,
				label: cleanLabel || cleanIp || '',
				ip: cleanIp
			};
		} else {
			if (!map[nm].label && (cleanLabel || cleanIp))
				map[nm].label = cleanLabel || cleanIp;
			if (!map[nm].ip && cleanIp)
				map[nm].ip = cleanIp;
		}
	};

	if (Array.isArray(backendDevices)) {
		backendDevices.forEach(function(d) {
			if (d && d.mac)
				upsert(d.mac, d.label, d.ip);
		});
	}

	if (hostHints && typeof hostHints === 'object') {
		Object.keys(hostHints).forEach(function(mac) {
			var h = hostHints[mac] || {};
			var ip = h.ipaddrs && h.ipaddrs.length ? h.ipaddrs[0] : (h.ipaddr || '');
			upsert(mac, h.name || '', ip);
		});
	}

	return Object.keys(map).map(function(k) {
		return map[k];
	}).sort(function(a, b) {
		var aHas = a.label ? 0 : 1;
		var bHas = b.label ? 0 : 1;
		if (aHas !== bHas)
			return aHas - bHas;
		var la = (a.label || a.mac).toLowerCase();
		var lb = (b.label || b.mac).toLowerCase();
		return la < lb ? -1 : (la > lb ? 1 : 0);
	});
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return Promise.all([
			callStatus(),
			callGetDevices().catch(function() { return []; }),
			callHostHints().catch(function() { return {}; })
		]);
	},

	render: function(data) {
		var status = data[0] || {};
		ensureStylesheet(status.version);
		var devices = mergeDeviceCatalog(data[1], data[2]);
		var deviceLabelMap = {};
		devices.forEach(function(d) {
			deviceLabelMap[d.mac] = d.label;
		});

		var saved = status.saved_config || {};
		var state = {
			version: (typeof status.version === 'string') ? status.version.trim() : '',
			active: Boolean(status.enabled !== undefined ? status.enabled : (status.uci_enabled !== undefined ? status.uci_enabled : status.active)),
			appliedConfig: status.applied_config || null,
			busy: false,
			mode: (saved.mode === 'whitelist') ? 'whitelist' : 'blacklist',
			macs: Array.isArray(saved.macs) ? saved.macs.map(normalizeMac).filter(Boolean) : [],
			chains: Array.isArray(saved.chains) ? Array.from(new Set(saved.chains.map(normalizeChainTarget).filter(Boolean))) : [],
			comment: (typeof saved.comment === 'string') ? saved.comment : 'default',
			logs: Array.isArray(status.logs) ? status.logs : [],
			existingTables: Array.isArray(status.existing_tables) ? status.existing_tables : [],
			tableChains: (status.table_chains && typeof status.table_chains === 'object') ? status.table_chains : {},
			existingChains: Array.isArray(status.existing_chains) ? status.existing_chains : [],
			activeRulesCount: status.active_rules_count || 0,
			fw4Available: status.fw4_available !== false,
			nftAvailable: status.nft_available !== false,
			rulesetOk: status.ruleset_ok !== false,
			nftVersion: status.nft_version || '',
			lastAction: status.last_action || '',
			skippedChains: Array.isArray(status.skipped_chains) ? status.skipped_chains : []
		};

		var formatDeviceText = function(mac) {
			var label = deviceLabelMap[mac];
			return label ? (mac + ' (' + label + ')') : mac;
		};

		var getCurrentDraft = function() {
			return {
				mode: state.mode,
				macs: state.macs.slice(),
				chains: state.chains.slice(),
				comment: state.comment.trim()
			};
		};

		var isDirtyFromApplied = function() {
			if (!state.active || !state.appliedConfig)
				return false;
			return !configsEqual(getCurrentDraft(), state.appliedConfig);
		};

		// UI Element references
		var statusBadgeEl, ruleCountBadgeEl, noticeBoxEl;
		var btnEnable, btnDisable, btnUpdate, btnSave;
		var btnRefreshLogs, btnClearLogs;
		var macSelectEl, macManualInput, macChipsEl;
		var tableInputEl, tableDatalistEl;
		var chainInputEl, chainDatalistEl, chainChipsEl;
		var commentInputEl, commentPreviewEl, logTextareaEl;

		var renderBadgesAndNotices = function() {
			statusBadgeEl.className = 'ptb-badge ' + (state.active ? 'ptb-badge-active' : 'ptb-badge-inactive');
			statusBadgeEl.textContent = state.active
				? _('Status: Enabled')
				: _('Status: Disabled');

			ruleCountBadgeEl.textContent = _('Active Rules: %d').format(state.activeRulesCount);

			noticeBoxEl.innerHTML = '';
			if (!state.nftAvailable || !state.rulesetOk) {
				noticeBoxEl.appendChild(E('div', { 'class': 'ptb-alert ptb-alert-error' },
					_('Warning: nftables was not detected or failed to list the ruleset. Ensure nftables is installed and running before enabling rules.')));
			} else if (state.lastAction === 'recover_no_match' && state.skippedChains.length > 0) {
				noticeBoxEl.appendChild(E('div', { 'class': 'ptb-alert ptb-alert-warn' },
					_('Auto-recovery skipped: none of the configured table/chains (%s) currently exist in nftables, so no rules were inserted.').format(state.skippedChains.join(', '))));
			} else if (state.lastAction === 'recover' && state.skippedChains.length > 0) {
				noticeBoxEl.appendChild(E('div', { 'class': 'ptb-alert ptb-alert-warn' },
					_('Auto-recovery notice: some configured table/chains were not found and skipped (%s).').format(state.skippedChains.join(', '))));
			}
		};

		var refreshButtons = function() {
			btnEnable.disabled = state.busy || state.active;
			btnDisable.disabled = state.busy || !state.active;
			btnUpdate.disabled = state.busy || !state.active || !isDirtyFromApplied();
			btnSave.disabled = state.busy;
			if (btnRefreshLogs)
				btnRefreshLogs.disabled = state.busy;
			if (btnClearLogs)
				btnClearLogs.disabled = state.busy;
		};

		var renderMacSelectOptions = function() {
			var selectedSet = {};
			state.macs.forEach(function(m) { selectedSet[m] = true; });

			macSelectEl.innerHTML = '';
			macSelectEl.appendChild(E('option', { 'value': '' }, _('-- Select a registered device --')));

			devices.forEach(function(d) {
				if (!selectedSet[d.mac]) {
					macSelectEl.appendChild(E('option', { 'value': d.mac }, formatDeviceText(d.mac)));
				}
			});
			macSelectEl.value = '';
		};

		var renderMacChips = function() {
			macChipsEl.innerHTML = '';
			if (state.macs.length === 0) {
				macChipsEl.appendChild(E('span', { 'class': 'ptb-chips-empty' }, _('No MAC addresses selected')));
				return;
			}
			state.macs.forEach(function(mac) {
				var removeBtn = E('button', {
					'type': 'button',
					'class': 'ptb-chip-remove',
					'title': _('Remove', 'ptb'),
					'aria-label': _('Remove', 'ptb'),
					'click': function() {
						state.macs = state.macs.filter(function(m) { return m !== mac; });
						renderMacChips();
						renderMacSelectOptions();
						refreshButtons();
					}
				}, '❌');

				macChipsEl.appendChild(E('span', { 'class': 'ptb-chip' }, [
					E('span', {}, formatDeviceText(mac)),
					removeBtn
				]));
			});
		};

		var renderTableDatalist = function() {
			tableDatalistEl.innerHTML = '';
			state.existingTables.forEach(function(t) {
				tableDatalistEl.appendChild(E('option', { 'value': t }));
			});
		};

		var renderChainDatalist = function() {
			chainDatalistEl.innerHTML = '';
			var rawTable = tableInputEl.value.trim();
			var chains = [];
			if (!rawTable) {
				if (Array.isArray(state.tableChains['inet fw4'])) {
					chains = state.tableChains['inet fw4'];
				} else if (state.existingTables.length === 1) {
					chains = state.tableChains[state.existingTables[0]] || [];
				}
			} else {
				var res = resolveTableInput(rawTable, state.existingTables);
				if (res.ok) {
					chains = state.tableChains[res.key] || [];
				} else if (res.error === 'ambiguous') {
					var seen = {};
					res.matches.forEach(function(m) {
						(state.tableChains[m] || []).forEach(function(c) {
							if (!seen[c]) {
								seen[c] = true;
								chains.push(c);
							}
						});
					});
				}
			}
			chains.forEach(function(c) {
				chainDatalistEl.appendChild(E('option', { 'value': c }));
			});
		};

		var renderChainChips = function() {
			chainChipsEl.innerHTML = '';
			if (state.chains.length === 0) {
				chainChipsEl.appendChild(E('span', { 'class': 'ptb-chips-empty' }, _('No nftables table/chains added')));
				return;
			}
			state.chains.forEach(function(entry) {
				var removeBtn = E('button', {
					'type': 'button',
					'class': 'ptb-chip-remove',
					'title': _('Remove', 'ptb'),
					'aria-label': _('Remove', 'ptb'),
					'click': function() {
						state.chains = state.chains.filter(function(c) { return c !== entry; });
						renderChainChips();
						refreshButtons();
					}
				}, '❌');

				var parsed = parseChainTarget(entry);
				var children = parsed ? [
					E('span', { 'class': 'ptb-chip-table' }, parsed.family + ' ' + parsed.table),
					E('span', { 'class': 'ptb-chip-sep' }, '/'),
					E('span', {}, parsed.chain),
					removeBtn
				] : [
					E('span', {}, entry),
					removeBtn
				];

				chainChipsEl.appendChild(E('span', { 'class': 'ptb-chip ptb-chip-chain' }, children));
			});
		};

		var renderCommentPreview = function() {
			var c = state.comment.trim() || 'default';
			commentPreviewEl.textContent = 'ptb-bypass-mac-' + c;
		};

		var renderLogBox = function() {
			logTextareaEl.value = state.logs.length > 0 ? state.logs.join('\n') : '';
			logTextareaEl.scrollTop = logTextareaEl.scrollHeight;
		};

		var addMacValue = function(rawMac) {
			var nm = normalizeMac(rawMac);
			if (!nm)
				return false;
			if (!MAC_REGEX.test(nm)) {
				ui.addNotification(null, E('p', _('Invalid MAC address format. Expected aa:bb:cc:dd:ee:ff.')), 'warning');
				return false;
			}
			if (state.macs.indexOf(nm) === -1) {
				state.macs.push(nm);
				renderMacChips();
				renderMacSelectOptions();
				refreshButtons();
			}
			return true;
		};

		var addChainValue = function(rawTable, rawChain) {
			var nc = (rawChain || '').trim();
			if (!nc)
				return false;
			if (!IDENT_REGEX.test(nc)) {
				ui.addNotification(null, E('p', _('Invalid chain name. Only letters, digits, "_", ".", and "-" are allowed.')), 'warning');
				return false;
			}
			var tableRes = resolveTableInput(rawTable, state.existingTables);
			if (!tableRes.ok) {
				if (tableRes.error === 'ambiguous') {
					ui.addNotification(null, E('p', _('Multiple tables named "%s" exist (%s). Please specify the address family.').format(tableRes.raw, tableRes.matches.join(', '))), 'warning');
				} else {
					ui.addNotification(null, E('p', _('Invalid table name. Use "table" or "<family> <table>" (e.g. inet fw4, ip openclash).')), 'warning');
				}
				return false;
			}
			if (rawTable.trim() && tableInputEl.value.trim() !== tableRes.key) {
				tableInputEl.value = tableRes.key;
				renderChainDatalist();
			}
			var target = tableRes.key + ' ' + nc;
			if (state.chains.indexOf(target) === -1) {
				state.chains.push(target);
				renderChainChips();
				refreshButtons();
			}
			return true;
		};

		var syncFromStatus = function() {
			return callStatus().then(function(st) {
				if (!st)
					return;
				state.version = (typeof st.version === 'string') ? st.version.trim() : state.version;
				state.active = Boolean(st.enabled !== undefined ? st.enabled : (st.uci_enabled !== undefined ? st.uci_enabled : st.active));
				state.appliedConfig = st.applied_config || null;
				state.logs = Array.isArray(st.logs) ? st.logs : [];
				state.existingTables = Array.isArray(st.existing_tables) ? st.existing_tables : [];
				state.tableChains = (st.table_chains && typeof st.table_chains === 'object') ? st.table_chains : {};
				state.existingChains = Array.isArray(st.existing_chains) ? st.existing_chains : [];
				state.activeRulesCount = st.active_rules_count || 0;
				state.fw4Available = st.fw4_available !== false;
				state.nftAvailable = st.nft_available !== false;
				state.rulesetOk = st.ruleset_ok !== false;
				state.nftVersion = st.nft_version || '';
				state.lastAction = st.last_action || '';
				state.skippedChains = Array.isArray(st.skipped_chains) ? st.skipped_chains : [];

				renderBadgesAndNotices();
				renderTableDatalist();
				renderChainDatalist();
				renderLogBox();
				refreshButtons();
			});
		};

		var validateBeforeApply = function() {
			if (state.macs.length === 0) {
				ui.addNotification(null, E('p', _('Please select or enter at least one MAC address.')), 'warning');
				return false;
			}
			if (state.chains.length === 0) {
				ui.addNotification(null, E('p', _('Please add at least one nftables table and chain.')), 'warning');
				return false;
			}
			if (!COMMENT_REGEX.test(state.comment.trim())) {
				ui.addNotification(null, E('p', _('Invalid tag comment. Only letters, digits, "_", ".", and "-" are allowed.')), 'warning');
				return false;
			}
			return true;
		};

		var runAction = function(actionFn, payload, successMsg) {
			state.busy = true;
			refreshButtons();

			var callPromise = payload
				? actionFn(payload.mode, payload.macs, payload.chains, payload.comment)
				: actionFn();

			return callPromise.then(function(res) {
				if (!res || res.ok === false) {
					ui.addNotification(null, E('p', (res && res.error) ? res.error : _('Operation failed.', 'ptb')), 'danger');
				} else {
					if (res.saved_config && typeof res.saved_config.comment === 'string') {
						state.comment = res.saved_config.comment;
						commentInputEl.value = state.comment;
						renderCommentPreview();
					}
					ui.addNotification(null, E('p', successMsg), 'info');
				}
				return syncFromStatus();
			}).catch(function(err) {
				ui.addNotification(null, E('p', err && err.message ? err.message : String(err)), 'danger');
			}).finally(function() {
				state.busy = false;
				refreshButtons();
			});
		};

		// Build 2.1 Info Panel
		statusBadgeEl = E('span', { 'class': 'ptb-badge' });
		ruleCountBadgeEl = E('span', { 'class': 'ptb-badge ptb-badge-meta' });
		noticeBoxEl = E('div', {});

		var infoSection = E('div', { 'class': 'ptb-info-card' }, [
			E('div', { 'class': 'ptb-info-header' }, [
				E('strong', {}, _('Environment & Firewall Support')),
				E('div', { 'class': 'ptb-badges' }, [
					statusBadgeEl,
					ruleCountBadgeEl,
					E('span', { 'class': 'ptb-badge ptb-badge-meta' },
						state.nftVersion ? state.nftVersion : 'nftables')
				])
			]),
			E('ul', { 'class': 'ptb-info-list' }, [
				E('li', {}, _('Supported Platform: OpenWrt 25.12+ with firewall4 (fw4 / nftables) and apk package manager.')),
				E('li', {}, _('Function: Inserts MAC-based return rules into specified nftables table/chains (such as inet fw4 or custom proxy tables) so selected LAN devices bypass or use the proxy.')),
				E('li', {}, _('Boot & Reload Behavior: Automatically monitors nftables chain changes and checks targets on startup or firewall reload, re-inserting rules for matching table/chains.'))
			]),
			noticeBoxEl
		]);

		// Build 2.2 Control Buttons
		btnEnable = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() {
				if (!validateBeforeApply())
					return;
				var draft = getCurrentDraft();
				if (!draft.comment) {
					draft.comment = 'default';
					state.comment = 'default';
					commentInputEl.value = 'default';
					renderCommentPreview();
				}
				runAction(callEnable, draft, _('Rules enabled and applied to nftables.'));
			}
		}, _('Enable', 'ptb'));

		btnDisable = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-reset',
			'click': function() {
				runAction(callDisable, null, _('All PTB nftables rules have been removed.'));
			}
		}, _('Disable', 'ptb'));

		btnUpdate = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() {
				if (!validateBeforeApply())
					return;
				var draft = getCurrentDraft();
				if (!draft.comment) {
					draft.comment = 'default';
					state.comment = 'default';
					commentInputEl.value = 'default';
					renderCommentPreview();
				}
				runAction(callUpdate, draft, _('Rules updated in nftables.'));
			}
		}, _('Update', 'ptb'));

		btnSave = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-save',
			'click': function() {
				if (!COMMENT_REGEX.test(state.comment.trim())) {
					ui.addNotification(null, E('p', _('Invalid tag comment. Only letters, digits, "_", ".", and "-" are allowed.')), 'warning');
					return;
				}
				runAction(callSave, getCurrentDraft(), _('Configuration saved without modifying nftables rules.'));
			}
		}, _('Save', 'ptb'));

		var toolbar = E('div', { 'class': 'cbi-section ptb-toolbar' }, [
			E('div', { 'class': 'cbi-section-node' }, [
				E('div', { 'class': 'cbi-value ptb-toolbar-value' }, [
					E('label', { 'class': 'cbi-value-title', 'aria-hidden': 'true' }),
					E('div', { 'class': 'cbi-value-field' }, [
						E('div', { 'class': 'ptb-toolbar-controls' }, [
							E('div', { 'class': 'ptb-btn-group' }, [
								btnEnable,
								btnDisable,
								btnUpdate
							]),
							E('span', { 'class': 'ptb-toolbar-spacer', 'aria-hidden': 'true' }),
							btnSave
						])
					])
				])
			])
		]);

		// Build 2.3 & 2.4 Mode Radio
		var radioBlacklist = E('input', {
			'type': 'radio',
			'name': 'ptb_mode',
			'value': 'blacklist',
			'checked': state.mode === 'blacklist' ? 'checked' : null,
			'change': function() {
				if (this.checked) {
					state.mode = 'blacklist';
					refreshButtons();
				}
			}
		});

		var radioWhitelist = E('input', {
			'type': 'radio',
			'name': 'ptb_mode',
			'value': 'whitelist',
			'checked': state.mode === 'whitelist' ? 'checked' : null,
			'change': function() {
				if (this.checked) {
					state.mode = 'whitelist';
					refreshButtons();
				}
			}
		});

		var modeField = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Mode (Blacklist / Whitelist)')),
			E('div', { 'class': 'cbi-value-field' }, [
				E('div', { 'class': 'ptb-radio-group' }, [
					E('label', { 'class': 'ptb-radio-label' }, [
						radioBlacklist,
						E('span', {}, _('Blacklist Mode', 'ptb'))
					]),
					E('label', { 'class': 'ptb-radio-label' }, [
						radioWhitelist,
						E('span', {}, _('Whitelist Mode', 'ptb'))
					])
				]),
				E('div', { 'class': 'ptb-mode-desc' }, [
					E('div', {}, _('Blacklist Mode: Devices/hosts in the list do not use the proxy (direct connection).')),
					E('div', {}, _('Whitelist Mode: Only devices/hosts in the list use the proxy.'))
				])
			])
		]);

		// Build 2.5 & 2.6 MAC Address Selection + Manual Input + Horizontal Chips
		macSelectEl = E('select', {
			'class': 'cbi-input-select',
			'change': function() {
				if (this.value) {
					addMacValue(this.value);
				}
			}
		});

		macManualInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': _('Manual MAC input, e.g. aa:bb:cc:dd:ee:ff'),
			'keydown': function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					if (addMacValue(macManualInput.value))
						macManualInput.value = '';
				}
			}
		});

		var macManualAddBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-add',
			'click': function() {
				if (addMacValue(macManualInput.value))
					macManualInput.value = '';
			}
		}, '+');

		macChipsEl = E('div', { 'class': 'ptb-chips-wrap' });

		var macField = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('MAC Addresses', 'ptb')),
			E('div', { 'class': 'cbi-value-field' }, [
				E('div', { 'class': 'ptb-input-row' }, [
					macSelectEl
				]),
				E('div', { 'class': 'ptb-input-row ptb-subrow' }, [
					macManualInput,
					macManualAddBtn
				]),
				macChipsEl
			])
		]);

		// Build 2.7 & 2.8 nftables Table + Chain Input + Horizontal Chips
		tableDatalistEl = E('datalist', { 'id': 'ptb-nft-tables' });
		tableInputEl = E('input', {
			'type': 'text',
			'class': 'cbi-input-text ptb-table-input',
			'list': 'ptb-nft-tables',
			'placeholder': _('Table name, e.g. inet fw4'),
			'input': function() {
				renderChainDatalist();
			},
			'change': function() {
				renderChainDatalist();
			},
			'keydown': function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					if (chainInputEl.value.trim()) {
						if (addChainValue(tableInputEl.value, chainInputEl.value))
							chainInputEl.value = '';
					} else {
						chainInputEl.focus();
					}
				}
			}
		});

		chainDatalistEl = E('datalist', { 'id': 'ptb-nft-chains' });
		chainInputEl = E('input', {
			'type': 'text',
			'class': 'cbi-input-text ptb-chain-input',
			'list': 'ptb-nft-chains',
			'placeholder': _('Chain name, e.g. test_redir'),
			'keydown': function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					if (addChainValue(tableInputEl.value, chainInputEl.value))
						chainInputEl.value = '';
				}
			}
		});

		var chainAddBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-add',
			'click': function() {
				if (addChainValue(tableInputEl.value, chainInputEl.value))
					chainInputEl.value = '';
			}
		}, '+');

		chainChipsEl = E('div', { 'class': 'ptb-chips-wrap' });

		var chainField = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('nftables Tables & Chains')),
			E('div', { 'class': 'cbi-value-field' }, [
				E('div', { 'class': 'ptb-input-row' }, [
					tableInputEl,
					tableDatalistEl,
					chainInputEl,
					chainDatalistEl,
					chainAddBtn
				]),
				chainChipsEl
			])
		]);

		// Build 2.9 Comment / Tag Input
		commentPreviewEl = E('span', { 'class': 'ptb-comment-preview' });
		commentInputEl = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'value': state.comment,
			'placeholder': 'default',
			'input': function() {
				state.comment = this.value;
				renderCommentPreview();
				refreshButtons();
			}
		});

		var commentField = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Comment Tag')),
			E('div', { 'class': 'cbi-value-field' }, [
				E('div', { 'class': 'ptb-input-row' }, [
					commentInputEl,
					commentPreviewEl
				])
			])
		]);

		// Build 2.10 Runtime Log Textarea
		btnRefreshLogs = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() {
				state.busy = true;
				refreshButtons();
				syncFromStatus().catch(function(err) {
					ui.addNotification(null, E('p', err && err.message ? err.message : String(err)), 'danger');
				}).finally(function() {
					state.busy = false;
					refreshButtons();
				});
			}
		}, _('Refresh', 'ptb'));

		btnClearLogs = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-reset',
			'click': function() {
				state.busy = true;
				refreshButtons();
				callClearLogs().then(function(res) {
					if (!res || res.ok === false) {
						ui.addNotification(null, E('p', (res && res.error) ? res.error : _('Operation failed.', 'ptb')), 'danger');
					} else {
						state.logs = [];
						renderLogBox();
						ui.addNotification(null, E('p', _('Runtime logs cleared.')), 'info');
					}
				}).catch(function(err) {
					ui.addNotification(null, E('p', err && err.message ? err.message : String(err)), 'danger');
				}).finally(function() {
					state.busy = false;
					refreshButtons();
				});
			}
		}, _('Clear', 'ptb'));

		logTextareaEl = E('textarea', {
			'class': 'ptb-log-textarea',
			'rows': '20',
			'readonly': 'readonly',
			'placeholder': _('Runtime logs will appear here...')
		});

		var logField = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Runtime Log')),
			E('div', { 'class': 'cbi-value-field' }, [
				E('div', { 'class': 'ptb-log-actions' }, [
					btnRefreshLogs,
					btnClearLogs
				]),
				logTextareaEl
			])
		]);

		// Initial render of dynamic sections
		renderBadgesAndNotices();
		renderMacSelectOptions();
		renderMacChips();
		renderTableDatalist();
		renderChainDatalist();
		renderChainChips();
		renderCommentPreview();
		renderLogBox();
		refreshButtons();

		var versionText = state.version
			? '(' + (state.version.charAt(0) === 'v' ? state.version : ('v' + state.version)) + ')'
			: '';

		return E('div', { 'class': 'cbi-map ptb-container' }, [
			E('h2', { 'class': 'ptb-title' }, versionText ? [
				_('PTB Proxy Bypass') + ' ',
				E('span', { 'class': 'ptb-version-badge' }, versionText)
			] : _('PTB Proxy Bypass')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Manage nftables rules (firewall4 / custom proxy tables) to bypass proxy for specific LAN MAC addresses.')),
			infoSection,
			toolbar,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cbi-section-node' }, [
					modeField,
					macField,
					chainField,
					commentField,
					logField
				])
			])
		]);
	}
});
