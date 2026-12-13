'use strict';
'require view';
'require poll';
'require rpc';
'require ui';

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
			])
		]);
	}
});
