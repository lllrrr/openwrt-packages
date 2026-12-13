'use strict';
'require view';
'require poll';
'require request';
'require rpc';
'require ui';
'require view/adguardhome/status as status';

var callCoreUpdate = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getCoreUpdate',
	expect: { '': {} },
	reject: true
});

var callStartCoreUpdate = rpc.declare({
	object: 'luci.adguardhome',
	method: 'startCoreUpdate',
	params: [ 'force' ],
	expect: { '': {} },
	reject: true
});

var callPrepareCoreUpload = rpc.declare({
	object: 'luci.adguardhome', method: 'prepareCoreUpload', expect: { '': {} }, reject: true
});
var callStartCoreUpload = rpc.declare({
	object: 'luci.adguardhome', method: 'startCoreUpload', params: [ 'token', 'sha256' ], expect: { '': {} }, reject: true
});
var callCancelCoreUpload = rpc.declare({
	object: 'luci.adguardhome', method: 'cancelCoreUpload', params: [ 'token' ], reject: true
});
var callServiceAction = rpc.declare({
	object: 'luci.adguardhome', method: 'serviceAction', params: [ 'action' ], expect: { '': {} },
	reject: true, timeout: 75000
});

function localizeUpdateLog(log) {
	return log.split('\n').map(function(line) {
		if (!line)
			return '';
		var translated = _(line, 'Core update log');
		var separator = line.indexOf(': ');
		if (translated !== line || separator === -1)
			return translated;

		var label = line.slice(0, separator);
		var value = line.slice(separator + 2);
		if (label === 'Current AdGuard Home version' && value === 'unknown')
			value = _('unknown', 'Core update log');
		return _(label, 'Core update log') + ': ' + value;
	}).join('\n');
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		return {};
	},

	render: function() {
		var readonly = !L.hasViewPermission();
		var statusView = null;
		var serviceState = { info: null, running: false, busy: false };
		var serviceMessage = E('p', { 'class': 'agh-service-status', 'role': 'status' });

		function createServiceButton(action, label, style) {
			var button = E('button', {
				'class': 'btn cbi-button ' + style, 'type': 'button', 'data-action': action
			}, label);
			button.addEventListener('click', function() { return runServiceAction(action); });
			return button;
		}

		var startButton = createServiceButton('start', _('Start service'), 'cbi-button-apply');
		var stopButton = createServiceButton('stop', _('Stop service'), 'cbi-button-remove');
		var restartButton = createServiceButton('restart', _('Restart service'), 'cbi-button-action');

		function updateServiceButtons() {
			var busy = serviceState.busy;
			startButton.disabled = busy || readonly || serviceState.running;
			stopButton.disabled = busy || readonly || !serviceState.running;
			restartButton.disabled = busy || readonly || !serviceState.running;
		}

		function runServiceAction(action) {
			if (serviceState.busy || readonly)
				return;
			serviceState.busy = true;
			serviceMessage.textContent = action === 'start' ? _('Starting service…') :
				action === 'stop' ? _('Stopping service…') : _('Restarting service…');
			updateServiceButtons();

			var info = serviceState.info;
			if (statusView)
				statusView.beginSwitch({
					mode: info ? info.mode : 'none',
					enabled: action !== 'stop'
				});

			return callServiceAction(action).then(function(result) {
				if (!result.ok)
					serviceMessage.textContent = result.reason === 'busy'
						? _('Another core task is running. This operation did not start. Try again when it finishes.')
						: _('Service action failed');
				else
					serviceMessage.textContent = '';
			}).catch(function() {
				serviceMessage.textContent = _('Service action failed');
			}).then(function() {
				serviceState.busy = false;
				updateServiceButtons();
				if (statusView)
					return statusView.refresh();
			});
		}

		updateServiceButtons();

		var refreshButton = E('button', {
			'class': 'btn cbi-button agh-refresh', 'type': 'button'
		}, _('Refresh'));
		refreshButton.addEventListener('click', function(ev) {
			// The button sits inside the collapsible status header; keep the
			// card open and just reload the page.
			ev.preventDefault();
			ev.stopPropagation();
			window.location.reload();
		});

		statusView = status.render({
			onState: function(info, running) {
				serviceState.info = info;
				serviceState.running = running;
				updateServiceButtons();
			},
			actions: [refreshButton]
		});

		var updateButton = E('button', {
			'class': 'btn cbi-button cbi-button-apply', 'type': 'button'
		}, _('Update core'));
		var forceButton = E('button', {
			'class': 'btn cbi-button', 'type': 'button'
		}, _('Force update'));
		var uploadButton = E('button', {
			'class': 'btn cbi-button', 'type': 'button'
		}, _('Upload core'));
		var updateMessage = E('span', {}, '');
		var fileInput = E('input', { 'class': 'cbi-input-file', 'type': 'file', 'aria-label': _('Core file') });
		var fileError = E('p', { 'role': 'alert' });
		var digestInput = E('input', {
			'class': 'cbi-input-text', 'id': 'agh-upload-sha256', 'type': 'text',
			'autocomplete': 'off', 'autocapitalize': 'none', 'spellcheck': 'false',
			'aria-describedby': 'agh-upload-sha256-error'
		});
		var digestError = E('p', { 'id': 'agh-upload-sha256-error', 'role': 'alert' });
		var installButton = E('button', {
			'class': 'btn cbi-button cbi-button-apply', 'type': 'button'
		}, _('Upload and install'));
		var reverseLog = E('input', { 'type': 'checkbox' });
		var updateLog = E('textarea', {
			'class': 'cbi-input-textarea agh-update-log', 'rows': 8, 'readonly': 'readonly',
			'style': 'display:none;'
		});
		var logOptions = E('label', { 'class': 'agh-update-options', 'style': 'display:none;' }, [
			reverseLog, E('span', {}, _('reverse'))
		]);
		var lastLog = '';
		var starting = false;
		var startError = '';
		var statusRequest = 0;
		var activeUpdate = false;
		var updateFinishedHere = false;
		var messages = {
			current: _('Already up to date'),
			finished: _('Updated'),
			start_failed: _('Core installed, service failed to start'),
			failure: _('Update failed'),
			restore_start_failed: _('Service failed to start during restore'),
			rollback_failed: _('Rollback incomplete. The previous files are kept for the next attempt.', 'Core update log'),
			rollback_start_failed: _('The previous files were restored, but the original service failed to start.', 'Core update log'),
			backup_failed: _('Backup failed'),
			restore_failed: _('Restore failed'),
			delete_failed: _('Delete failed')
		};

		function selectedDigest() {
			var value = digestInput.value.trim();
			if (!value)
				return '';
			var match = /^(?:sha256:)?([0-9a-f]{64})$/i.exec(value);
			return match ? match[1].toLowerCase() : null;
		}

		function updateSelection() {
			var file = fileInput.files[0];
			var invalid = file && (file.size === 0 || file.size > 128 * 1024 * 1024);
			var invalidDigest = selectedDigest() === null;
			fileError.hidden = !invalid;
			fileError.textContent = invalid ? _('Choose a non-empty file of up to 128 MiB.') : '';
			digestError.hidden = !invalidDigest;
			digestError.textContent = invalidDigest ? _('Enter 64 hexadecimal characters with or without the sha256: prefix.') : '';
			digestInput.setAttribute('aria-invalid', String(invalidDigest));
			installButton.disabled = uploadButton.disabled || !file || invalid || invalidDigest;
		}

		function setBusy(busy) {
			updateButton.disabled = forceButton.disabled = uploadButton.disabled = !!(busy || readonly);
			updateSelection();
		}
		setBusy(false);

		function showLog() {
			updateLog.value = reverseLog.checked ? lastLog.split('\n').reverse().join('\n') : lastLog;
		}
		reverseLog.addEventListener('change', showLog);

		function showUpdateStatus(result) {
			var state = result.state || 'idle';
			if (state === 'running') {
				startError = '';
				activeUpdate = true;
			} else if (activeUpdate && state !== 'idle') {
				activeUpdate = false;
				updateFinishedHere = true;
				if (statusView)
					statusView.refresh();
			}

			setBusy(state === 'running');
			if (state === 'running' || updateFinishedHere) {
				updateMessage.textContent = messages[state] || '';
				lastLog = localizeUpdateLog(result.log || '');
				logOptions.style.display = lastLog ? 'inline-flex' : 'none';
				updateLog.style.display = lastLog ? 'block' : 'none';
				showLog();
			} else {
				updateMessage.textContent = startError;
				lastLog = '';
				logOptions.style.display = updateLog.style.display = 'none';
			}
		}

		function refreshUpdate() {
			if (starting)
				return;
			var request = ++statusRequest;
			return callCoreUpdate().then(function(result) {
				if (request === statusRequest)
					showUpdateStatus(result);
			}).catch(function() {
				if (request === statusRequest)
					updateMessage.textContent = _('Update status unavailable');
			});
		}

		function runUpdate(start, message, failure) {
			if (updateButton.disabled)
				return;
			starting = true;
			startError = '';
			statusRequest++;
			activeUpdate = true;
			updateFinishedHere = false;
			setBusy(true);
			updateMessage.textContent = message;
			lastLog = '';
			showLog();
			updateLog.style.display = logOptions.style.display = 'none';
			return start().then(function(result) {
				starting = false;
				if (!result.started) {
					if (result.reason !== 'busy')
						throw new Error();
					ui.addNotification(null, E('p', {}, _('Another core task is running. This operation did not start. Try again when it finishes.')));
				}
				return refreshUpdate();
			}).catch(function() {
				starting = false;
				activeUpdate = false;
				setBusy(false);
				startError = failure;
				updateMessage.textContent = startError;
			});
		}

		function startUpdate(force) {
			return runUpdate(function() { return callStartCoreUpdate(force); }, _('Check...'), _('Unable to start update'));
		}

		async function uploadCore(file, digest) {
			var upload = await callPrepareCoreUpload();
			if (!upload.token || !upload.path)
				throw new Error();

			var started = false;
			try {
				var data = new FormData();
				data.append('sessionid', rpc.getSessionID());
				data.append('filename', upload.path);
				data.append('filedata', file);
				var response = await request.post(L.env.cgi_base + '/cgi-upload', data, {
					timeout: 0,
					progress: function(event) {
						if (event.lengthComputable && event.total > 0)
							updateMessage.textContent = _('Uploading core...') + ' ' + Math.floor(event.loaded * 100 / event.total) + '%';
					}
				});
				var receipt = response.json();
				if (!response.ok || !receipt || receipt.failure || Number(receipt.size) !== file.size)
					throw new Error();
				var result = await callStartCoreUpload(upload.token, digest);
				started = result.started;
				return result;
			} finally {
				if (!started)
					await callCancelCoreUpload(upload.token).catch(function() {});
			}
		}

		fileInput.addEventListener('change', updateSelection);
		digestInput.addEventListener('input', updateSelection);
		installButton.addEventListener('click', function() {
			var digest = selectedDigest();
			if (installButton.disabled || digest === null)
				return;
			var file = fileInput.files[0];
			ui.hideModal();
			fileInput.value = '';
			return runUpdate(function() { return uploadCore(file, digest); }, _('Uploading core...'), _('Unable to upload or install the core.'));
		});
		uploadButton.addEventListener('click', function() {
			if (uploadButton.disabled)
				return;
			fileInput.value = '';
			digestInput.value = '';
			updateSelection();
			ui.showModal(_('Upload core'), [
				E('p', {}, _('Choose the AdGuard Home Linux binary or its official .tar.gz archive for this device (up to 128 MiB). Use a trusted source.')),
				fileInput, fileError,
				E('div', { 'class': 'agh-upload-digest' }, [
					E('label', { 'for': digestInput.id }, _('File SHA-256 (optional)')),
					digestInput, digestError
				]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'type': 'button', 'click': ui.hideModal }, _('Cancel')), ' ', installButton
				])
			]);
		});
		updateButton.addEventListener('click', function() { return startUpdate(false); });
		forceButton.addEventListener('click', function() { return startUpdate(true); });
		poll.add(refreshUpdate, 3);

		var pluginLabel = 'AdGuard Home ' + status.pluginVersion;

		return E('div', { 'class': 'agh-page agh-overview' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('view/adguardhome/compact.css') }),
			statusView.node,
			E('div', { 'class': 'agh-overview-grid' }, [
				E('section', { 'class': 'cbi-section agh-compact-card agh-service-card' }, [
					E('h3', {}, _('Service Control')),
					E('div', { 'class': 'agh-card-content' }, [
						E('div', { 'class': 'agh-service-controls' }, [startButton, stopButton, restartButton]),
						serviceMessage
					])
				]),
				E('section', { 'class': 'cbi-section agh-compact-card agh-ops-card' }, [
					E('h3', {}, _('Core Operations')),
					E('div', { 'class': 'agh-card-content' }, [
						E('div', { 'class': 'agh-toolbar' }, [updateButton, forceButton, uploadButton, updateMessage]),
						logOptions, updateLog
					])
				])
			]),
			E('div', { 'class': 'agh-plugin-version agh-overview-version' }, E('a', {
				'href': status.repositoryURL,
				'target': '_blank',
				'rel': 'noopener noreferrer',
				'aria-label': 'GitHub · ' + pluginLabel
			}, E('span', { 'class': 'agh-plugin-label' }, pluginLabel)))
		]);
	}
});
