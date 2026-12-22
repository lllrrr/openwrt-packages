'use strict';
'require view';
'require ui';
'require rpc';
'require uci';
'require form';
'require upnp-nat-relay/utils as utils';

var callStatus = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'status',
	expect: { '': {} }
});

var callSyncNow = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'sync-now',
	expect: { '': {} }
});

var callRefreshEnv = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'refresh-env',
	expect: { '': {} }
});

var callClear = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'clear',
	expect: { '': {} }
});

var callServiceStart = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'start',
	expect: { '': {} }
});

var callServiceStop = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'stop',
	expect: { '': {} }
});

var callServiceRestart = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'restart',
	expect: { '': {} }
});

var callProxyCompat = rpc.declare({
	object: 'upnp_nat_relay',
	method: 'proxy-compat',
	expect: { '': {} }
});

function waitReadyAndReload() {
	return utils.waitForServiceReady(callStatus).then(function(status) {
		if (status && !status.running && status.last_result === 'stopped') {
			var errMsg = status.last_error ? _('Service stopped unexpectedly:') + ' ' + status.last_error : _('Service stopped unexpectedly. Check logs for details.');
			ui.addNotification(null, E('p', errMsg), 'error');
			utils.reloadSoon(500);
		} else if (status && status.last_result === 'starting') {
			ui.addNotification(null, E('p', _('Service action completed, but the first sync is still starting. Refreshing current status.')), 'warning');
			utils.reloadSoon(300);
		} else {
			utils.reloadSoon(300);
		}
		return status;
	});
}

function syncNow(button) {
	utils.setBusy(button, _('Loading...'));
	return callSyncNow().then(function(result) {
		var msg;
		var msgType = 'info';
		if (result && result.success === true) {
			var rc = result.read_count || 0;
			var ac = result.accepted_count || 0;
			var rj = result.rejected_count || 0;
			if (ac > 0) {
				msg = _('Sync completed: %d read, %d accepted, %d rejected.').format(rc, ac, rj);
			} else if (rj > 0) {
				msg = _('Sync completed: %d read, 0 accepted, %d rejected. Check Mappings page for details.').format(rc, rj);
				msgType = 'warning';
			} else {
				msg = _('Sync completed: 0 mappings read from downstream router. Ensure the downstream router has UPnP mappings.');
				msgType = 'warning';
			}
		} else {
			msg = _('Sync failed: %s').format((result && result.error) || _('unknown'));
			msgType = 'error';
		}
		ui.addNotification(null, E('p', msg), msgType);
		utils.reloadSoon(2500);
	}).catch(function(e) {
		ui.addNotification(null, E('p', _('Sync failed: %s').format(e.message)), 'error');
		utils.resetBusy(button);
	});
}

function makeNftBadge(status) {
	if (status === 'present') {
		return E('span', { 'class': 'label success' }, '\u2714 ' + _('Present'));
	} else if (status === '-' || status === 'not_present') {
		return E('span', { 'class': 'label warning' }, '\u26A0 ' + _('Missing'));
	} else {
		return E('span', { 'class': 'label warning' }, '\u26A0 ' + status);
	}
}

function proxyBadgeInfo(current) {
	if (!current || typeof current !== 'object')
		return { text: '\u26A0 ' + _('Not checked'), className: 'warning', color: 'orange' };
	var running = Array.isArray(current.running) ? current.running.filter(Boolean) : [];
	var installed = Array.isArray(current.installed) ? current.installed.filter(Boolean) : [];
	if (running.length)
		return { text: '\u2714 ' + running.join(' / '), className: 'success', color: 'green' };
	if (installed.length)
		return { text: '\u26A0 ' + _('Installed (Stopped)') + ': ' + installed.join(' / '), className: 'warning', color: 'orange' };
	return { text: '\u2713 ' + _('None detected'), className: '', color: 'gray' };
}

function buildDepSection(missingDeps, pkgManager) {
	var section = E('div', { 'class': 'cbi-section' });
	section.appendChild(E('h3', {}, _('Dependency Status')));
	if (missingDeps.length > 0) {
		var installCmd = pkgManager === 'apk' ?
			'apk add --allow-untrusted ' + missingDeps.join(' ') :
			'opkg install ' + missingDeps.join(' ');
		section.appendChild(E('p', { 'style': 'margin-bottom:0.5em' },
			'\u2718 ' + _('Missing dependencies:') + ' ' + missingDeps.join(', ')));
		section.appendChild(E('div', { 'class': 'ubr-cmd-box' }, installCmd));
	} else {
		section.appendChild(E('p', {},
			'\u2714 ' + _('All dependencies are installed.')));
	}
	return section;
}

return view.extend({
	load: function() {
		return Promise.all([
			callStatus(),
			uci.load('upnp_nat_relay'),
			utils.rpcWithRetry(function() { return callProxyCompat(); }).catch(function() { return null; })
		]).then(function(results) {
			var status = results[0] || {};
			status._proxyCompatCurrent = results[2] && results[2].proxyCompatibilityCurrent
				? results[2].proxyCompatibilityCurrent : null;
			return status;
		}).catch(utils.loadFailed('overview'));
	},

	render: function(status) {
		utils.loadSharedCSS();
		if (status && status._loadError)
			return E('div', { 'class': 'cbi-map' }, [
				E('h2', { 'name': 'content' }, _('Overview')),
				utils.errorPanel(_('Unable to load status'), _('Retry the page; if it keeps failing, check the service log.'), status._loadError)
			]);
		status = status || {};
		var running = status.running || false;
		var lastSync = status.last_sync || '-';
		var lastResult = status.last_result || '-';
		var readCount = status.read_count || 0;
		var acceptedCount = status.accepted_count || 0;
		var rejectedCount = status.rejected_count || 0;
		var failureCount = status.failure_count || 0;
		var backend = status.backend || uci.get('upnp_nat_relay', 'main', 'backend') || '-';
		var nftStatus = status.nft_table_status || '-';
		var version = status.version || '-';

		var container = E('div', { 'class': 'cbi-map' });

		container.appendChild(E('h2', { 'name': 'content' }, _('Overview')));

		var isStarting = running && lastResult === 'starting';
		var banner = E('div', {
			'class': 'cbi-section alert-message ' + (running ? 'success' : 'warning'),
			'role': 'status'
		}, [
			E('h3', {},
				isStarting ? _('Service Starting') : (running ? _('Service Running') : _('Service Stopped'))),
			E('p', {}, isStarting ?
				_('UPnP NAT Relay is starting up. Waiting for first sync...') :
				(running ?
					_('UPnP NAT Relay is active and syncing mappings.') :
					_('UPnP NAT Relay is not running. Click Start to begin.')))
		]);
		container.appendChild(banner);

		if (isStarting) {
			utils.waitForServiceReady(callStatus, {
				isActive: function() { return container.isConnected; }
			}).then(function() {
				if (container.isConnected)
					utils.reloadSoon(300);
			}).catch(function() {});
		}

		var statsGrid = E('div', { 'class': 'ubr-stats-grid' });

		statsGrid.appendChild(E('div', { 'class': 'cbi-section ubr-stat-card' }, [
			E('div', { 'class': 'ubr-stat-value' }, String(readCount)),
			E('div', { 'class': 'ubr-stat-label' }, _('Read Mappings'))
		]));

		var acceptedClass = acceptedCount > 0 ? 'ubr-stat-value green' : 'ubr-stat-value';
		statsGrid.appendChild(E('div', { 'class': 'cbi-section ubr-stat-card' }, [
			E('div', { 'class': acceptedClass }, String(acceptedCount)),
			E('div', { 'class': 'ubr-stat-label' }, _('Synced Mappings'))
		]));

		var rejectedClass = rejectedCount > 0 ? 'ubr-stat-value orange' : 'ubr-stat-value';
		statsGrid.appendChild(E('div', { 'class': 'cbi-section ubr-stat-card' }, [
			E('div', { 'class': rejectedClass }, String(rejectedCount)),
			E('div', { 'class': 'ubr-stat-label' }, _('Rejected Mappings'))
		]));

		var failureClass = failureCount > 0 ? 'ubr-stat-value red' : 'ubr-stat-value';
		statsGrid.appendChild(E('div', { 'class': 'cbi-section ubr-stat-card' }, [
			E('div', { 'class': failureClass }, String(failureCount)),
			E('div', { 'class': 'ubr-stat-label' }, _('Consecutive Failures'))
		]));

		container.appendChild(statsGrid);

		var controlSection = E('div', { 'class': 'cbi-section ubr-overview-control-section' });
		controlSection.appendChild(E('h3', {}, _('Service Control')));

		var btnGroup = E('div', { 'class': 'ys-actions' });

		if (!running) {
			btnGroup.appendChild(E('button', {
				'class': 'cbi-button cbi-button-apply',
				'click': function() {
					var btn = this;
					utils.setBusy(btn, _('Loading...'));
					return callServiceStart().then(utils.requireSuccess).then(function() {
						ui.addNotification(null, E('p', _('Service started. Waiting for first sync...')), 'info');
						return waitReadyAndReload();
					}).catch(function(e) {
						ui.addNotification(null, E('p', _('Failed to start service:') + ' ' + e.message), 'error');
						utils.resetBusy(btn);
					});
				}
			}, '\u25B6 ' + _('Start')));
		}

		if (running) {
			btnGroup.appendChild(E('button', {
				'class': 'cbi-button cbi-button-reset',
				'click': function() {
					var btn = this;
					utils.setBusy(btn, _('Loading...'));
					return callServiceStop().then(utils.requireSuccess).then(function() {
						ui.addNotification(null, E('p', _('Service stopped.')), 'info');
						utils.reloadSoon();
					}).catch(function(e) {
						ui.addNotification(null, E('p', _('Failed to stop service:') + ' ' + e.message), 'error');
						utils.resetBusy(btn);
					});
				}
			}, '\u25A0 ' + _('Stop')));
		}

		btnGroup.appendChild(E('button', {
			'class': 'cbi-button cbi-button-apply',
			'click': function() {
				var btn = this;
				utils.setBusy(btn, _('Loading...'));
				return callServiceRestart().then(utils.requireSuccess).then(function() {
					ui.addNotification(null, E('p', _('Service restarted. Waiting for first sync...')), 'info');
					return waitReadyAndReload();
				}).catch(function(e) {
					ui.addNotification(null, E('p', _('Failed to restart service:') + ' ' + e.message), 'error');
					utils.resetBusy(btn);
				});
			}
		}, '\u21BB ' + _('Restart')));

		btnGroup.appendChild(E('button', {
				'class': 'cbi-button cbi-button-apply',
				'click': function() {
					return syncNow(this);
				}
			}, '\u21C4 ' + (running ? _('Sync Now') : _('Run Once'))));

		if (running) {
			btnGroup.appendChild(E('button', {
				'class': 'cbi-button cbi-button-reset',
				'click': function() {
					var btn = this;
					utils.setBusy(btn, _('Loading...'));
					return callClear().then(function(result) {
						result = result || {};
						if (result.success !== true) {
							ui.addNotification(null, E('p', _('Operation failed:') + ' ' + (result.error || _('unknown'))), 'error');
							return;
						}
						ui.addNotification(null, E('p', _('Dynamic rules cleared.')), 'info');
						utils.reloadSoon();
					}).catch(function(e) {
						ui.addNotification(null, E('p', _('Failed to clear rules:') + ' ' + e.message), 'error');
						utils.resetBusy(btn);
					});
				}
			}, '\u2716 ' + _('Clear Rules')));
		}

		controlSection.appendChild(btnGroup);
		container.appendChild(controlSection);

			var infoSection = E('div', { 'class': 'cbi-section' });
		infoSection.appendChild(E('h3', {}, _('Service Information')));

		var infoTable = E('table', { 'class': 'table' });

		var versionTd = E('td', {} , version);
		infoTable.appendChild(E('tr', {}, [
			E('th', { 'class': 'th' }, _('Plugin Version')),
			versionTd
		]));

		infoTable.appendChild(E('tr', {}, [
			E('th', { 'class': 'th' }, _('GitHub')),
			E('td', {} , E('a', {
				'href': 'https://github.com/hello-yunshu/luci-app-upnp-nat-relay',
				'target': '_blank',
				'rel': 'noopener'
			}, 'hello-yunshu/luci-app-upnp-nat-relay'))
		]));

		infoTable.appendChild(E('tr', {}, [
			E('th', { 'class': 'th' }, _('Current Backend')),
			E('td', {} , backend)
		]));

		infoTable.appendChild(E('tr', {}, [
			E('th', { 'class': 'th' }, _('Last Sync Time')),
			E('td', {} , lastSync)
		]));

		var lastResultBadge;
		if (lastResult === 'starting') {
			lastResultBadge = E('span', { 'class': 'label warning' }, '\u23F3 ' + _('Starting'));
		} else if (lastResult === 'success' || (typeof lastResult === 'string' && lastResult.indexOf('success') === 0)) {
		lastResultBadge = E('span', { 'class': 'label success' }, '\u2714 ' + _('Success'));
	} else if (lastResult === '-') {
		lastResultBadge = E('span', { 'class': 'label warning' }, '\u26A0 ' + '-');
	} else if (lastResult === 'partial') {
		lastResultBadge = E('span', { 'class': 'label warning' }, '\u26A0 ' + _('Partial'));
	} else {
		lastResultBadge = E('span', { 'class': 'label important' }, '\u2718 ' + lastResult);
	}
		infoTable.appendChild(E('tr', {}, [
			E('th', { 'class': 'th' }, _('Last Sync Result')),
			E('td', {} , lastResultBadge)
		]));

		var nftBadge = makeNftBadge(nftStatus);
		var nftTd = E('td', {} , nftBadge);
		infoTable.appendChild(E('tr', {}, [
			E('th', { 'class': 'th' }, _('nftables Table')),
			nftTd
		]));

		var proxyCurrent = status._proxyCompatCurrent || null;
		var proxyInfo = proxyBadgeInfo(proxyCurrent);
		var ocTd = E('td', {}, E('span', { 'class': 'label ' + proxyInfo.className }, proxyInfo.text));
		infoTable.appendChild(E('tr', {}, [
			E('th', { 'class': 'th' }, _('Proxy environment')),
			ocTd
		]));

		var envUpdatedAt = status.updated_at || '';
		var envTimeTd = E('td', {} , envUpdatedAt || '-');
		infoTable.appendChild(E('tr', {}, [
			E('th', { 'class': 'th' }, _('Last Env Check')),
			envTimeTd
		]));

		var infoTableWrap = E('div', {});
		infoTableWrap.appendChild(infoTable);
		infoSection.appendChild(infoTableWrap);
		container.appendChild(infoSection);

		var envSection = E('div', { 'class': 'cbi-section' });
		envSection.appendChild(E('h3', {}, _('Environment Detection')));

		var envTable = E('table', { 'class': 'table ubr-env-table' });

		var envItems = [
			{ label: _('OpenWrt Version'), key: 'openwrt_version', statusKey: 'package_manager', statusFn: function(v) { return v === 'unknown' ? 'orange' : 'green'; } },
			{ label: _('Package Manager'), key: 'package_manager', statusKey: 'package_manager', statusFn: function(v) { return v === 'unknown' ? 'orange' : 'green'; } },
			{ label: _('Firewall'), key: 'firewall', statusKey: 'firewall', statusFn: function(v) { return v !== 'fw4' ? 'orange' : 'green'; } },
			{ label: _('nft'), key: 'nft', statusKey: 'nft', statusFn: function(v) { return v ? 'green' : 'orange'; }, bool: true },
			{ label: _('upnpc'), key: 'upnpc', statusKey: 'upnpc', statusFn: function(v) { return v ? 'green' : 'orange'; }, bool: true },
			{ label: _('LuCI'), key: 'luci', statusKey: 'luci', statusFn: function(v) { return v ? 'green' : 'orange'; }, bool: true },
			{ label: _('Proxy environment'), proxy: true }
		];

		var envTds = [];
		for (var i = 0; i < envItems.length; i++) {
			var item = envItems[i];
			var val, badgeVal, badgeStatus;
			if (item.proxy) {
				var initialProxy = proxyBadgeInfo(proxyCurrent);
				badgeVal = initialProxy.text;
				badgeStatus = initialProxy.color;
			} else if (item.bool) {
				var bval = status[item.key];
				badgeVal = bval ? '\u2714 ' + _('Installed') : '\u2718 ' + _('Missing');
				badgeStatus = item.statusFn(bval);
			} else {
				var sval = status[item.key] || '-';
				badgeVal = sval;
				badgeStatus = item.statusFn(status[item.statusKey]);
			}
			var td = E('td', {}, E('span', { 'class': 'label ' + ({ green: 'success', orange: 'warning', red: 'important', gray: '' }[badgeStatus] || '') }, badgeVal));
			envTds.push({ td: td, item: item });
			envTable.appendChild(E('tr', {}, [
				E('th', { 'class': 'th' }, item.label),
				td
			]));
		}

		var envTableWrap = E('div', {});
		envTableWrap.appendChild(envTable);
		envSection.appendChild(envTableWrap);

		var envBtnBar = E('div', { 'class': 'ys-actions' });
		envBtnBar.appendChild(E('button', {
			'class': 'cbi-button cbi-button-apply',
			'click': function() {
				var btn = this;
				utils.setBusy(btn, _('Checking...'));
				return Promise.all([
					callRefreshEnv(),
					utils.rpcWithRetry(function() { return callProxyCompat(); }).catch(function() { return null; })
				]).then(function(results) {
					var result = results[0] || {};
					var nextProxyCurrent = results[1] && results[1].proxyCompatibilityCurrent
						? results[1].proxyCompatibilityCurrent : proxyCurrent;
					proxyCurrent = nextProxyCurrent;
					status._proxyCompatCurrent = nextProxyCurrent;
					for (var j = 0; j < envTds.length; j++) {
						var entry = envTds[j];
						var it = entry.item;
						var newBadgeVal, newBadgeStatus;
						if (it.proxy) {
							var nextProxy = proxyBadgeInfo(nextProxyCurrent);
							newBadgeVal = nextProxy.text;
							newBadgeStatus = nextProxy.color;
						} else if (it.bool) {
							var nbv = result[it.key];
							newBadgeVal = nbv ? '\u2714 ' + _('Installed') : '\u2718 ' + _('Missing');
							newBadgeStatus = it.statusFn(nbv);
						} else {
							newBadgeVal = result[it.key] || '-';
							newBadgeStatus = it.statusFn(result[it.statusKey]);
						}
						while (entry.td.firstChild) entry.td.removeChild(entry.td.firstChild);
						entry.td.appendChild(E('span', { 'class': 'label ' + ({ green: 'success', orange: 'warning', red: 'important', gray: '' }[newBadgeStatus] || '') }, newBadgeVal));
					}

					while (nftTd.firstChild) nftTd.removeChild(nftTd.firstChild);
					nftTd.appendChild(makeNftBadge(result.nft_table_status || '-'));
					while (ocTd.firstChild) ocTd.removeChild(ocTd.firstChild);
					var refreshedProxy = proxyBadgeInfo(nextProxyCurrent);
					ocTd.appendChild(E('span', { 'class': 'label ' + refreshedProxy.className }, refreshedProxy.text));
					versionTd.textContent = result.version || '-';
					envTimeTd.textContent = result.updated_at || '-';

					var newMissing = [];
					if (!result.nft) newMissing.push('nftables');
					if (!result.upnpc) newMissing.push('miniupnpc');
					var depSectionParent = depSection.parentNode;
					if (depSectionParent) {
						var newDepSection = buildDepSection(newMissing, result.package_manager || 'opkg');
						depSectionParent.replaceChild(newDepSection, depSection);
						depSection = newDepSection;
					}

					utils.resetBusy(btn);
					ui.addNotification(null, E('p', _('Environment detection refreshed.')), 'info');
				}).catch(function(e) {
					ui.addNotification(null, E('p', _('Failed to refresh environment:') + ' ' + e.message), 'error');
					utils.resetBusy(btn);
				});
			}
		}, '\u21BB ' + _('Refresh Env')));
		envSection.appendChild(envBtnBar);
		container.appendChild(envSection);

		var missingDeps = [];
		if (!status.nft) missingDeps.push('nftables');
		if (!status.upnpc) missingDeps.push('miniupnpc');
		var depSection = buildDepSection(missingDeps, status.package_manager || 'opkg');
		container.appendChild(depSection);

		utils.appendFooter(container, utils.FOOTER_OPTIONS);

		return container;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
