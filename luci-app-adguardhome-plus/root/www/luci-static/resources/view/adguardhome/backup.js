'use strict';
'require view';
'require fs';
'require poll';
'require rpc';
'require ui';
'require view/adguardhome/status as status';

var UPDATE_SCRIPT = '/usr/libexec/adguardhome-update';
var UPDATE_STATUS_SCRIPT = '/usr/libexec/adguardhome-update-status';

var callHistory = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getBackupHistory',
	expect: { '': {} },
	reject: true
});

var callBackupAction = rpc.declare({
	object: 'luci.adguardhome',
	method: 'coreBackupAction',
	params: [ 'action', 'backup_id' ],
	expect: { '': {} },
	reject: true
});

function parseUpdateVersion(version) {
	var match = String(version || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-r?(\d+))?$/);
	if (!match)
		return null;
	return [ parseInt(match[1], 10), parseInt(match[2], 10), parseInt(match[3], 10), match[4] ? parseInt(match[4], 10) : 0 ];
}

function compareUpdateVersion(a, b) {
	var pa = parseUpdateVersion(a);
	var pb = parseUpdateVersion(b);
	if (!pa || !pb)
		return 0;
	for (var i = 0; i < 4; i++) {
		if (pa[i] !== pb[i])
			return pa[i] > pb[i] ? 1 : -1;
	}
	return 0;
}

function normalizeInstalledVersion(version) {
	var match = String(version || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-r?(\d+))?$/);
	if (!match)
		return null;
	return match[1] + '.' + match[2] + '.' + match[3] + '-r' + (match[4] || '1');
}

function installedReleaseVersion() {
	var raw = String(status.pluginVersion || '').trim();
	return normalizeInstalledVersion(raw) || raw;
}

function parseUpdateResponse(stdout, code) {
	var info = {};
	var okFlag = false;
	(stdout || '').split('\n').forEach(function(line) {
		line = line.trim();
		if (!line)
			return;
		if (line === 'OK') {
			okFlag = true;
			return;
		}
		var eq = line.indexOf('=');
		if (eq > 0)
			info[line.substring(0, eq)] = line.substring(eq + 1);
	});
	if (code === 0 && okFlag && info.STATE === 'started') {
		return { ok: true, started: true };
	}
	if (code === 0 && okFlag) {
		return {
			ok: true,
			data: {
				pm: info.PM || null,
				latest: info.LATEST || null,
				version: info.VERSION || null,
				i18nInstalled: info.I18N === '1'
			}
		};
	}
	if (code === 0 && info.STATE === 'running') {
		return { ok: false, pending: true, error: 'pending', detail: '', latest: null };
	}
	return {
		ok: false,
		error: info.ERROR || 'exec_failed',
		detail: info.DETAIL || '',
		latest: info.LATEST || null
	};
}

function runLuciUpdateCommand(script, extraArgs) {
	return fs.exec('/bin/sh', [ script ].concat(extraArgs || [])).then(function(res) {
		return parseUpdateResponse(res.stdout, res.code);
	}).catch(function() {
		return { ok: false, error: 'exec_failed', detail: '', latest: null };
	});
}

function runLuciUpdate(action, extraArgs) {
	return runLuciUpdateCommand(UPDATE_SCRIPT, [ action ].concat(extraArgs || []));
}

function waitForLuciUpdateResult() {
	return new Promise(function(resolve) {
		var attempts = 0;
		function finish(result) {
			resolve(result || { ok: false, error: 'exec_failed', detail: '', latest: null });
		}
		function poll() {
			attempts++;
			if (attempts > 900) {
				finish({ ok: false, error: 'timeout', detail: '', latest: null });
				return;
			}
			runLuciUpdateCommand(UPDATE_STATUS_SCRIPT, []).then(function(res) {
				if (res && res.pending) {
					window.setTimeout(poll, 1000);
					return;
				}
				// exec_failed here is a transient RPC failure while polling, not a
				// final worker result; keep polling until the worker reports back.
				if (res && !res.ok && res.error === 'exec_failed') {
					window.setTimeout(poll, 1000);
					return;
				}
				finish(res);
			}).catch(function() {
				window.setTimeout(poll, 1000);
			});
		}
		window.setTimeout(poll, 500);
	});
}

function runLuciUpdateBackground(action, extraArgs) {
	return runLuciUpdate(action, extraArgs).then(function(res) {
		if (res && res.started)
			return waitForLuciUpdateResult();
		return res;
	});
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		return callHistory().catch(function() { return null; });
	},

	render: function(initial) {
		var readonly = !L.hasViewPermission();
		var history = null;
		var previousRows = '';
		var requestNumber = 0;
		var starting = false;
		var actionError = '';
		var busyMessage = _('Another core task is running. This operation did not start. Try again when it finishes.');
		var formatter = new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
			year: 'numeric', month: '2-digit', day: '2-digit',
			hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
		});
		var sourceLabels = {
			update: _('Before core update'),
			manual: _('Manual backup'),
			legacy: _('Legacy backup')
		};
		var errorLabels = {
			restore_start_failed: _('Service failed to start during restore'),
			rollback_start_failed: _('The previous files were restored, but the original service failed to start.', 'Core update log'),
			rollback_failed: _('Rollback incomplete. The previous files are kept for the next attempt.', 'Core update log'),
			backup_failed: _('Backup failed'),
			restore_failed: _('Restore failed'),
			delete_failed: _('Delete failed'),
			clear_failed: _('Clear failed')
		};
		var components = {
			core: {
				create: _('Create core backup'),
				restore: _('Restore core backup'),
				missing: _('No core is installed.'),
				question: _('Restore the core from this backup?')
			},
			config: {
				create: _('Create configuration backup'),
				restore: _('Restore configuration backup'),
				missing: _('The YAML configuration file is missing.'),
				question: _('Restore the YAML configuration from this backup?')
			}
		};
		var selectorSpecs = {
			'restore-core': {
				title: components.core.restore,
				style: 'cbi-button-action',
				instruction: _('Choose a backup to restore.') + ' ' + components.core.question + ' ' +
					_('The service will restart if enabled.'),
				available: function(entry) { return entry.has_core; }
			},
			'restore-config': {
				title: components.config.restore,
				style: 'cbi-button-action',
				instruction: _('Choose a backup to restore.') + ' ' + components.config.question + ' ' +
					_('The service will restart if enabled and the core is installed.'),
				available: function(entry) { return entry.has_config; }
			},
			'delete': {
				title: _('Delete backup'),
				style: 'cbi-button-remove',
				instruction: _('Choose a backup to delete.') + ' ' +
					_('Permanently delete this backup from the router? This cannot be undone.'),
				available: function() { return true; }
			}
		};
		function entryTime(entry) {
			var date = new Date(entry.created * 1000);
			var hasDate = entry.created > 0 && Number.isFinite(date.getTime());
			return {
				date: date, hasDate: hasDate,
				label: hasDate ? formatter.format(date) : _('Time unavailable')
			};
		}

		function entryContents(entry) {
			var contents = [];
			if (entry.has_core)
				contents.push(_('Core', 'AdGuard Home status') + (entry.version ? ' ' + entry.version : ''));
			else if (entry.damaged_core)
				contents.push(_('Damaged core'));
			if (entry.has_config)
				contents.push('YAML');
			return contents;
		}

		function createButton(component) {
			var action = 'backup-' + component;
			return E('button', {
				'class': 'btn cbi-button cbi-button-apply', 'type': 'button', 'data-action': action,
				'click': function() { run(action, ''); }
			}, components[component].create);
		}

		function selectorButton(action) {
			var spec = selectorSpecs[action];
			return E('button', {
				'class': 'btn cbi-button ' + spec.style, 'type': 'button', 'data-action': action,
				'click': function() { openBackupSelector(action); }
			}, spec.title);
		}

		var createCore = createButton('core');
		var createConfig = createButton('config');
		var restoreCoreButton = selectorButton('restore-core');
		var restoreConfigButton = selectorButton('restore-config');
		var deleteBackupButton = selectorButton('delete');
		var message = E('span', { 'class': 'agh-backup-status', 'role': 'status' });
		var list = E('ol', { 'class': 'agh-backup-timeline' });
		var empty = E('p', { 'class': 'agh-backup-empty' }, _('No backups yet.'));
		var backupPath = E('p', { 'class': 'agh-backup-path', 'hidden': 'hidden' });

		var installedVersion = installedReleaseVersion();
		var luciUpdate = {
			checked: false, latest: null, busy: false, status: '',
			versionLoaded: false, versionLoading: false
		};
		var updateErrorLabels = {
			network: _('Unable to reach GitHub'),
			invalid_release: _('Invalid release information'),
			asset_missing: _('No matching package found in latest release'),
			unsupported_pm: _('Unsupported package manager'),
			busy: _('Update already in progress'),
			no_update: _('Already up to date'),
			invalid_version: _('Invalid version'),
			invalid_action: _('Invalid update action'),
			tmp_failed: _('Unable to create temporary directory'),
			download_failed: _('Download failed'),
			checksum_failed: _('Checksum verification failed'),
			install_failed: _('Package installation failed'),
			worker_lost: _('Update process ended unexpectedly'),
			timeout: _('Update timed out'),
			exec_failed: _('Update command failed')
		};
		function luciUpdateErrorText(err, detail) {
			var msg = updateErrorLabels[err] || err || _('Update command failed');
			return detail ? msg + ' — ' + detail : msg;
		}
		function updateMetaRow(label, value) {
			return E('div', { 'class': 'agh-luci-update-row' }, [
				E('span', { 'class': 'agh-luci-update-label' }, label),
				value
			]);
		}
		var installedEl = E('span', { 'class': 'agh-luci-update-value agh-update-installed' }, installedVersion);
		var latestEl = E('span', { 'class': 'agh-luci-update-value agh-update-latest' });

		function applyBackendInstalledVersion(version) {
			var normalized = normalizeInstalledVersion(version);
			if (!normalized)
				return false;
			installedVersion = normalized;
			installedEl.textContent = normalized;
			return true;
		}
		// Ask the backend for the actual installed WebUI version. Once per page load,
		// falling back to the compile-time constant when the backend call fails.
		function loadInstalledVersion(force) {
			if (luciUpdate.versionLoading || (!force && luciUpdate.versionLoaded))
				return;
			luciUpdate.versionLoaded = true;
			luciUpdate.versionLoading = true;
			runLuciUpdate('version', []).then(function(res) {
				luciUpdate.versionLoading = false;
				if (res && res.ok && res.data && res.data.version)
					applyBackendInstalledVersion(res.data.version);
			}).catch(function() {
				luciUpdate.versionLoading = false;
			});
		}
		var updateStatusEl = E('span', { 'class': 'agh-luci-update-status', 'role': 'status' });
		var projectLinkEl = E('a', {
			'class': 'agh-luci-update-link', 'href': status.repositoryURL,
			'target': '_blank', 'rel': 'noopener noreferrer'
		}, status.repositoryURL);
		var checkUpdateBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral agh-update-btn-check', 'type': 'button'
		}, _('Check update'));
		var installUpdateBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply agh-update-btn-install', 'type': 'button'
		}, _('Install update'));

		function setUpdateStatus(text) {
			luciUpdate.status = text || '';
			updateStatusEl.textContent = luciUpdate.status;
		}
		function syncUpdateButtons() {
			var busy = !!luciUpdate.busy;
			checkUpdateBtn.disabled = readonly || busy;
			installUpdateBtn.disabled = readonly || busy || !luciUpdate.checked || !luciUpdate.latest;
		}
		function startLuciUpdate(allowDowngrade) {
			if (readonly || luciUpdate.busy)
				return;
			var hasNewer = luciUpdate.checked && luciUpdate.latest &&
				(compareUpdateVersion(luciUpdate.latest, installedVersion) > 0);
			luciUpdate.busy = true;
			setUpdateStatus(_('Updating…'));
			syncUpdateButtons();
			var task = hasNewer
				? runLuciUpdateBackground('install-bg', [ installedVersion ])
				: runLuciUpdateBackground('reinstall-bg', [ installedVersion, allowDowngrade ? '1' : '0' ]);
			task.then(function(res) {
				if (!hasNewer && res && !res.ok && res.error === 'downgrade_required') {
					luciUpdate.busy = false;
					if (res.latest) {
						luciUpdate.checked = true;
						luciUpdate.latest = res.latest;
						latestEl.textContent = res.latest;
					}
					syncUpdateButtons();
					if (window.confirm(_('Current version is newer than latest release. Downgrade and reinstall?'))) {
						startLuciUpdate(true);
					} else {
						setUpdateStatus('');
					}
					return;
				}
				if (!res || !res.ok) {
					luciUpdate.busy = false;
					setUpdateStatus(_('Error: %s').replace('%s', luciUpdateErrorText(res && res.error, res && res.detail)));
					syncUpdateButtons();
					return;
				}
				if (!(res.data && applyBackendInstalledVersion(res.data.version)))
					loadInstalledVersion(true);
				setUpdateStatus(_('Update installed — reloading…'));
				window.setTimeout(function() {
					try { window.location.reload(); } catch (e) {}
				}, 1200);
			}).catch(function() {
				luciUpdate.busy = false;
				setUpdateStatus(_('Error: %s').replace('%s', luciUpdateErrorText('exec_failed')));
				syncUpdateButtons();
			});
		}
		checkUpdateBtn.onclick = function() {
			if (readonly || luciUpdate.busy)
				return;
			luciUpdate.checked = false;
			luciUpdate.latest = null;
			luciUpdate.busy = true;
			latestEl.textContent = '';
			setUpdateStatus(_('Checking for update…'));
			syncUpdateButtons();
			runLuciUpdate('check', []).then(function(res) {
				luciUpdate.busy = false;
				if (!res || !res.ok) {
					luciUpdate.checked = false;
					luciUpdate.latest = null;
					latestEl.textContent = '';
					setUpdateStatus(_('Error: %s').replace('%s', luciUpdateErrorText(res && res.error, res && res.detail)));
					syncUpdateButtons();
					return;
				}
				luciUpdate.checked = true;
				luciUpdate.latest = (res.data && res.data.latest) || null;
				latestEl.textContent = luciUpdate.latest || '';
				if (res.data && res.data.version)
					applyBackendInstalledVersion(res.data.version);
				if (luciUpdate.latest && compareUpdateVersion(luciUpdate.latest, installedVersion) > 0)
					setUpdateStatus(_('Update available'));
				else
					setUpdateStatus(_('Already up to date'));
				syncUpdateButtons();
			}).catch(function() {
				luciUpdate.busy = false;
				luciUpdate.checked = false;
				luciUpdate.latest = null;
				latestEl.textContent = '';
				setUpdateStatus(_('Error: %s').replace('%s', luciUpdateErrorText('exec_failed')));
				syncUpdateButtons();
			});
		};
		installUpdateBtn.onclick = function() {
			if (readonly || luciUpdate.busy || installUpdateBtn.disabled)
				return;
			startLuciUpdate(false);
		};
		syncUpdateButtons();
		loadInstalledVersion();

		function updateControls() {
			var writable = !readonly && history != null;
			var busy = starting || (history && history.state === 'running');
			var entries = history && history.entries || [];
			function setControl(button, available) {
				button.disabled = !(writable && available) || busy;
			}
			setControl(createCore, history && history.core_exists);
			setControl(createConfig, history && history.config_exists);
			setControl(restoreCoreButton, entries.some(function(entry) { return entry.has_core; }));
			setControl(restoreConfigButton, entries.some(function(entry) { return entry.has_config; }));
			setControl(deleteBackupButton, entries.length > 0);
			createCore.title = history && !history.core_exists ? components.core.missing : '';
			createConfig.title = history && !history.config_exists ? components.config.missing : '';
		}

		function confirmAction(action, id, label, description, question) {
			var buttonClass = action === 'delete' ? 'cbi-button-remove' : 'cbi-button-apply';
			ui.showModal(label, [
				E('p', {}, [description]),
				E('p', {}, [question]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'type': 'button', 'click': ui.hideModal }, _('Cancel')), ' ',
					E('button', { 'class': 'btn cbi-button ' + buttonClass, 'type': 'button', 'click': function() {
						ui.hideModal();
						run(action, id);
					} }, label)
				])
			]);
		}

		function openBackupSelector(action) {
			if (!history || readonly)
				return;
			var spec = selectorSpecs[action];
			var entries = (history.entries || []).filter(function(entry) {
				return spec.available(entry);
			});
			if (!entries.length)
				return;

			var selectedId = entries[0].id;
			var options = entries.map(function(entry) {
				var time = entryTime(entry);
				var meta = [sourceLabels[entry.source]].concat(entryContents(entry)).join(' · ');
				var radio = E('input', {
					'type': 'radio', 'name': 'agh-backup-choice', 'value': entry.id
				});
				radio.checked = entry.id === selectedId;
				radio.addEventListener('change', function() {
					if (radio.checked)
						selectedId = entry.id;
				});
				return E('label', { 'class': 'agh-backup-choice' }, [
					radio,
					E('span', { 'class': 'agh-backup-choice-text' }, [
						E('span', { 'class': 'agh-backup-choice-time' }, time.label),
						E('span', { 'class': 'agh-backup-choice-meta' }, meta)
					])
				]);
			});

			ui.showModal(spec.title, [
				E('p', {}, spec.instruction),
				E('div', { 'class': 'agh-backup-choices' }, options),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'type': 'button', 'click': ui.hideModal }, _('Cancel')), ' ',
					E('button', {
						'class': 'btn cbi-button ' + spec.style, 'type': 'button',
						'click': function() {
							if (!selectedId)
								return;
							ui.hideModal();
							run(action, selectedId);
						}
					}, spec.title)
				])
			]);
		}

		function renderEntry(entry) {
			var time = entryTime(entry);
			var contents = entryContents(entry);
			return E('li', { 'class': 'agh-backup-entry' }, [
				E('div', { 'class': 'agh-backup-info' }, [
					E('div', { 'class': 'agh-backup-entry-header' }, [
						E('time', time.hasDate ? { 'datetime': time.date.toISOString() } : {}, [time.label]),
						E('span', { 'class': 'agh-backup-source' }, [sourceLabels[entry.source]])
					]),
					E('div', { 'class': 'agh-backup-files' }, contents.map(function(file) {
						return E('span', { 'class': 'agh-backup-file' }, [file]);
					}))
				])
			]);
		}

		function show(result) {
			history = result && Array.isArray(result.entries) ? result : null;
			if (history) {
				var entries = result.entries;
				var key = JSON.stringify(entries);
				// 保留轮询间隔内的键盘焦点, 仅在记录改变时重建时间线.
				if (previousRows !== key) {
					previousRows = key;
					list.replaceChildren(...entries.map(renderEntry));
				}
				empty.hidden = entries.length > 0;
				if (entries.length && result.backup_dir) {
					backupPath.textContent = _('Backup location') + ': ' + result.backup_dir;
					backupPath.hidden = false;
				} else {
					backupPath.textContent = '';
					backupPath.hidden = true;
				}
				var text = errorLabels[result.state] || '';
				if (result.detail)
					text += (text ? ': ' : '') + _(result.detail, 'Core update log');
				if (actionError)
					text = actionError + (text ? ' ' + text : '');
				for (var warning of result.warnings || [])
					text += (text ? ' ' : '') + _(warning, 'Core update log');
				if (result.state !== 'running') {
					if (!result.core_exists && result.detail !== 'YAML validation skipped: no core is installed.')
						text += (text ? ' ' : '') + _('No core is installed. YAML backups and restores will skip validation.');
					if (!result.config_exists)
						text += (text ? ' ' : '') + components.config.missing;
				}
				message.textContent = text;
			} else {
				empty.hidden = true;
				backupPath.hidden = true;
				backupPath.textContent = '';
				message.textContent = _('Unable to read backup history');
			}
			updateControls();
		}

		function refresh() {
			if (starting)
				return;
			var request = ++requestNumber;
			return callHistory().then(function(result) {
				if (request === requestNumber)
					show(result);
			}).catch(function() {
				if (request === requestNumber)
					show(null);
			});
		}

		function run(action, id) {
			if (readonly || !history)
				return;
			if (starting || history.state === 'running') {
				actionError = busyMessage;
				message.textContent = actionError;
				return;
			}
			starting = true;
			requestNumber++;
			actionError = '';
			message.textContent = '';
			updateControls();
			return callBackupAction(action, id).then(function(result) {
				if (!result.started) {
					if (result.reason === 'busy')
						actionError = busyMessage;
					else
						throw new Error();
				}
			}).catch(function() {
				actionError = _('Unable to start backup operation');
			}).then(function() {
				starting = false;
				return refresh();
			});
		}

		show(initial);
		poll.add(refresh, 3);
		return E('div', { 'class': 'agh-page' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('view/adguardhome/compact.css') }),
			E('section', { 'class': 'cbi-section agh-compact-card agh-backup-card' }, [
				E('h3', {}, _('Backup history')),
				E('div', { 'class': 'agh-backup-content' }, [
					E('div', { 'class': 'agh-backup-summary' }, [
						E('p', { 'class': 'agh-backup-description' },
							_('Before a core update, the core and YAML configuration are backed up together. The latest 3 automatic backups, 3 manual core backups, and 3 manual YAML backups are kept.')),
						message
					]),
					E('div', { 'class': 'agh-backup-layout' }, [list]),
					empty,
					backupPath,
					E('div', { 'class': 'agh-backup-toolbar' }, [
						createConfig, createCore, restoreCoreButton, restoreConfigButton,
						deleteBackupButton
					])
				])
			]),
			E('section', { 'class': 'cbi-section agh-compact-card agh-luci-update-card' }, [
				E('h3', {}, _('LUCI UPDATE')),
				E('div', { 'class': 'agh-luci-update-content' }, [
					E('div', { 'class': 'agh-luci-update-meta' }, [
						updateMetaRow(_('Installed version'), installedEl),
						updateMetaRow(_('Latest version'), latestEl),
						updateMetaRow(_('Project URL'), projectLinkEl)
					]),
					E('div', { 'class': 'agh-luci-update-actions' }, [
						checkUpdateBtn, installUpdateBtn
					]),
					updateStatusEl
				])
			])
		]);
	}
});
