'use strict';
'require view';
'require rpc';
'require request';
'require ui';
'require poll';
'require view/amneziawg/base as base';

/*
 * Install & Deploy: install or update amneziawg-tools, amneziawg-go and the
 * LuCI plugin itself.
 */

var callGetCoreUpdate = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'getCoreUpdate',
	expect: { '': {} },
	reject: true
});

var callStartCoreUpdate = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'startCoreUpdate',
	params: [ 'force' ],
	expect: { '': {} },
	reject: true
});

var callPrepareCoreUpload = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'prepareCoreUpload',
	expect: { '': {} },
	reject: true
});

var callStartCoreUpload = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'startCoreUpload',
	params: [ 'token', 'sha256' ],
	expect: { '': {} },
	reject: true
});

var callCancelCoreUpload = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'cancelCoreUpload',
	params: [ 'token' ],
	reject: true
});

var callGetGoUpdate = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'getGoUpdate',
	expect: { '': {} },
	reject: true
});

var callStartGoUpdate = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'startGoUpdate',
	params: [ 'force' ],
	expect: { '': {} },
	reject: true
});

var callPrepareGoUpload = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'prepareGoUpload',
	expect: { '': {} },
	reject: true
});

var callStartGoUpload = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'startGoUpload',
	params: [ 'token', 'sha256' ],
	expect: { '': {} },
	reject: true
});

var callCancelGoUpload = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'cancelGoUpload',
	params: [ 'token' ],
	reject: true
});

var callGetLuciVersion = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'getLuciVersion',
	expect: { '': {} },
	reject: true
});

var callCheckLuciUpdate = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'checkLuciUpdate',
	expect: { '': {} },
	reject: true
});

var callStartLuciUpdate = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'startLuciUpdate',
	params: [ 'action', 'current', 'allow_downgrade' ],
	expect: { '': {} },
	reject: true
});

var callGetLuciUpdateStatus = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'getLuciUpdateStatus',
	expect: { '': {} },
	reject: true
});

function parseVersion(v) {
	var s = String(v || '').trim().replace(/^v/i, '');
	var m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-r?(\d+))?$/);
	if (!m)
		return null;
	return [ parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10), m[4] ? parseInt(m[4], 10) : 0 ];
}

function compareVersion(a, b) {
	var pa = parseVersion(a), pb = parseVersion(b);
	if (!pa || !pb)
		return 0;
	for (var i = 0; i < 4; i++) {
		if (pa[i] !== pb[i])
			return pa[i] > pb[i] ? 1 : -1;
	}
	return 0;
}

function buildCoreCard(cfg) {
	var versionSpan = E('b', {}, '—');
	var updateButton = E('button', {
		'class': 'btn cbi-button cbi-button-apply', 'type': 'button'
	}, cfg.labels.update);
	var forceButton = E('button', {
		'class': 'btn cbi-button', 'type': 'button'
	}, _('Force update'));
	var uploadButton = E('button', {
		'class': 'btn cbi-button', 'type': 'button'
	}, cfg.labels.upload);
	var updateMessage = E('span', { 'class': 'awg-update-message' }, '');
	var fileInput = E('input', { 'class': 'cbi-input-file', 'type': 'file', 'aria-label': cfg.labels.fileAria });
	var fileError = E('p', { 'class': 'awg-field-error', 'role': 'alert' });
	var digestId = 'awg-' + cfg.key + '-upload-sha256';
	var digestInput = E('input', {
		'class': 'cbi-input-text', 'id': digestId, 'type': 'text',
		'autocomplete': 'off', 'autocapitalize': 'none', 'spellcheck': 'false',
		'aria-describedby': digestId + '-error'
	});
	var digestError = E('p', { 'id': digestId + '-error', 'class': 'awg-field-error', 'role': 'alert' });
	var installButton = E('button', {
		'class': 'btn cbi-button cbi-button-apply', 'type': 'button'
	}, _('Upload and install'));
	var reverseLog = E('input', { 'type': 'checkbox' });
	var updateLog = E('textarea', {
		'class': 'cbi-input-textarea awg-update-log', 'rows': 8, 'readonly': 'readonly',
		'aria-label': cfg.labels.logAria, 'style': 'display:none;'
	});
	var logOptions = E('label', { 'class': 'awg-update-options', 'style': 'display:none;' }, [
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
		failure: _('Update failed')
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
		var invalid = file && (file.size === 0 || file.size > 32 * 1024 * 1024);
		var invalidDigest = selectedDigest() === null;
		fileError.hidden = !invalid;
		fileError.textContent = invalid ? _('Choose a non-empty file of up to 32 MiB.') : '';
		digestError.hidden = !invalidDigest;
		digestError.textContent = invalidDigest ? _('Enter 64 hexadecimal characters with or without the sha256: prefix.') : '';
		digestInput.setAttribute('aria-invalid', String(invalidDigest));
		installButton.disabled = uploadButton.disabled || !file || invalid || invalidDigest;
	}

	function setBusy(busy) {
		updateButton.disabled = forceButton.disabled = uploadButton.disabled = !!busy;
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
			if (cfg.onFinished)
				cfg.onFinished();
		}

		setBusy(state === 'running');
		if (state === 'running' || updateFinishedHere) {
			updateMessage.textContent = messages[state] || '';
			lastLog = result.log || '';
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
			return Promise.resolve();
		var request = ++statusRequest;
		return cfg.getUpdate().then(function(result) {
			if (request === statusRequest)
				showUpdateStatus(result || {});
		}).catch(function() {
			if (request === statusRequest)
				updateMessage.textContent = _('Update status unavailable');
		});
	}

	function runUpdate(startFn, message, failure) {
		if (updateButton.disabled || starting)
			return Promise.resolve();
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
		return startFn().then(function(result) {
			starting = false;
			if (!result || !result.started) {
				activeUpdate = false;
				setBusy(false);
				if (result && result.reason === 'busy') {
					var busyMsg = _('Another core task is running. This operation did not start. Try again when it finishes.');
					base.notify(busyMsg, 'warning');
					updateMessage.textContent = busyMsg;
				} else {
					startError = failure;
					updateMessage.textContent = startError;
				}
				return;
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
		return runUpdate(function() { return cfg.startUpdate(force); }, _('Check...'), _('Unable to start update'));
	}

	function uploadCore(file, digest) {
		return cfg.prepareUpload().then(function(upload) {
			if (!upload || !upload.token || !upload.path)
				throw new Error();
			var started = false;
			var data = new FormData();
			data.append('sessionid', rpc.getSessionID());
			data.append('filename', upload.path);
			data.append('filedata', file);
			return request.post(L.env.cgi_base + '/cgi-upload', data, {
				timeout: 0,
				progress: function(event) {
					if (event.lengthComputable && event.total > 0)
						updateMessage.textContent = cfg.labels.uploading + ' ' + Math.floor(event.loaded * 100 / event.total) + '%';
				}
			}).then(function(response) {
				var receipt = response.json();
				if (!response.ok || !receipt || receipt.failure || Number(receipt.size) !== file.size)
					throw new Error();
				return cfg.startUpload(upload.token, digest);
			}).then(function(result) {
				started = !!(result && result.started);
				return result;
			}).then(function(result) {
				if (!started)
					return cfg.cancelUpload(upload.token).catch(function() {}).then(function() { return result; });
				return result;
			}, function(err) {
				return cfg.cancelUpload(upload.token).catch(function() {}).then(function() { throw err; });
			});
		});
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
		return runUpdate(function() { return uploadCore(file, digest); }, cfg.labels.uploading, cfg.labels.uploadFail);
	});
	uploadButton.addEventListener('click', function() {
		if (uploadButton.disabled)
			return;
		fileInput.value = '';
		digestInput.value = '';
		updateSelection();
		ui.showModal(cfg.labels.modalTitle, [
			E('p', {}, cfg.labels.modalDesc),
			fileInput, fileError,
			E('div', { 'class': 'awg-upload-digest' }, [
				E('label', { 'for': digestId }, _('File SHA-256 (optional)')),
				digestInput, digestError
			]),
			E('div', { 'class': 'right awg-modal-actions' }, [
				E('button', { 'class': 'btn cbi-button-neutral', 'type': 'button', 'click': ui.hideModal }, _('Cancel')), installButton
			])
		], 'cbi-modal', 'awg-modal', 'awg-modal--upload');
	});
	updateButton.addEventListener('click', function() { return startUpdate(false); });
	forceButton.addEventListener('click', function() { return startUpdate(true); });
	poll.add(refreshUpdate, 3);

	var card = E('section', { 'class': 'awg-card awg-glass awg-install-card', 'id': 'awg-install-' + cfg.key }, [
		E('div', { 'class': 'awg-install-head' }, [
			E('h3', {}, [ base.icon(cfg.icon), ' ', cfg.title ]),
			E('span', { 'class': 'awg-version-chip' }, [ _('Installed version'), versionSpan ])
		]),
		E('p', { 'class': 'awg-card-desc' }, cfg.desc),
		E('div', { 'class': 'awg-toolbar awg-install-actions' }, [ updateButton, forceButton, uploadButton ]),
		updateMessage,
		logOptions,
		updateLog
	]);

	return {
		el: card,
		setVersion: function(text) {
			versionSpan.textContent = text || '—';
		}
	};
}

function buildLuciCard() {
	var installedEl = E('span', { 'class': 'awg-luci-value' }, base.pluginVersion);
	var latestEl = E('span', { 'class': 'awg-luci-value' }, '—');
	var linkEl = E('a', {
		'class': 'awg-luci-value awg-luci-link',
		'href': base.repositoryURL, 'target': '_blank', 'rel': 'noopener noreferrer'
	}, base.repositoryURL);
	var statusEl = E('span', { 'class': 'awg-update-message awg-luci-status' }, '');

	var checkBtn = E('button', {
		'class': 'btn cbi-button cbi-button-neutral', 'type': 'button'
	}, _('Check update'));
	var installBtn = E('button', {
		'class': 'btn cbi-button cbi-button-apply', 'type': 'button'
	}, _('Install update'));

	var st = {
		busy: false,
		checked: false,
		latest: '',
		installed: null
	};
	var pollTimer = null;

	function currentVersion() {
		return st.installed || base.pluginVersion;
	}

	function setStatus(text) {
		statusEl.textContent = text || '';
	}

	function luciErrorText(err, detail) {
		var msg = base.messageForCode(err || 'exec_failed');
		return detail ? msg + ' — ' + detail : msg;
	}

	function syncButtons() {
		var busy = !!st.busy;
		var installedNewer = st.checked && st.latest && compareVersion(currentVersion(), st.latest) > 0;
		checkBtn.disabled = busy;
		installBtn.disabled = busy || !st.checked || !st.latest || installedNewer;
	}

	function applyInstalled(v) {
		if (!v)
			return;
		st.installed = v;
		installedEl.textContent = v;
	}

	function check() {
		if (st.busy)
			return Promise.resolve();
		st.checked = false;
		st.latest = '';
		st.busy = true;
		latestEl.textContent = '—';
		setStatus(_('Checking for update…'));
		syncButtons();
		return callCheckLuciUpdate().then(function(res) {
			st.busy = false;
			if (!res || !res.ok) {
				st.checked = false;
				st.latest = '';
				latestEl.textContent = '—';
				setStatus(_('Error: %s').format(luciErrorText(res && res.error, res && res.detail)));
				syncButtons();
				return;
			}
			st.checked = true;
			st.latest = res.latest || '';
			latestEl.textContent = st.latest || '—';
			applyInstalled(res.version);
			var cmp = st.latest ? compareVersion(st.latest, currentVersion()) : 0;
			if (cmp > 0)
				setStatus(_('Update available'));
			else if (cmp < 0)
				setStatus(_('Installed version is newer than the latest release.'));
			else
				setStatus(_('Already up to date'));
			syncButtons();
		}).catch(function() {
			st.busy = false;
			st.checked = false;
			st.latest = '';
			latestEl.textContent = '—';
			setStatus(_('Error: %s').format(luciErrorText('exec_failed')));
			syncButtons();
		});
	}

	function pollLuciStatus() {
		st.busy = true;
		setStatus(_('Updating…'));
		syncButtons();
		var stopped = false;
		function stop() {
			stopped = true;
			if (pollTimer) {
				clearTimeout(pollTimer);
				pollTimer = null;
			}
		}
		function tick() {
			if (stopped || !card.isConnected) {
				stop();
				return;
			}
			callGetLuciUpdateStatus().then(function(res) {
				if (stopped)
					return;
				res = res || {};
				if (res.state === 'running') {
					pollTimer = setTimeout(tick, 2000);
					return;
				}
				if (res.state === 'finished' && res.ok) {
					st.busy = false;
					applyInstalled(res.version);
					setStatus(_('Update installed — reloading…'));
					stop();
					setTimeout(function() {
						try { window.location.reload(); } catch (e) {}
					}, 1200);
					return;
				}
				st.busy = false;
				stop();
				if (res.state === 'idle')
					setStatus(_('Error: %s').format(luciErrorText('worker_lost')));
				else if (res.state === 'error')
					setStatus(_('Error: %s').format(luciErrorText(res.error, res.detail)));
				else
					setStatus(_('Error: %s').format(luciErrorText(res.error || 'install_failed', res.detail)));
				syncButtons();
			}).catch(function() {
				if (stopped)
					return;
				st.busy = false;
				stop();
				setStatus(_('Error: %s').format(luciErrorText('exec_failed')));
				syncButtons();
			});
		}
		tick();
	}

	function startInstall(allowDowngrade) {
		if (st.busy)
			return Promise.resolve();
		var installed = currentVersion();
		var hasNewer = st.checked && st.latest && compareVersion(st.latest, installed) > 0;
		var action = hasNewer ? 'install' : 'reinstall';
		st.busy = true;
		setStatus(_('Updating…'));
		syncButtons();
		return callStartLuciUpdate(action, installed, !!allowDowngrade).then(function(res) {
			if (res && !res.ok && res.error === 'downgrade_required') {
				st.busy = false;
				if (res.latest) {
					st.checked = true;
					st.latest = res.latest;
					latestEl.textContent = st.latest;
				}
				syncButtons();
				return base.confirmDialog(
					_('Downgrade and reinstall?'),
					_('The installed version is newer than the latest release. Downgrade and reinstall?'),
					_('Downgrade and reinstall'), true
				).then(function(ok) {
					if (ok)
						return startInstall(true);
					setStatus('');
				});
			}
			if (!res || !res.ok || !res.started) {
				st.busy = false;
				setStatus(_('Error: %s').format(luciErrorText(res && res.error, res && res.detail)));
				syncButtons();
				return;
			}
			return pollLuciStatus();
		}).catch(function() {
			st.busy = false;
			setStatus(_('Error: %s').format(luciErrorText('exec_failed')));
			syncButtons();
		});
	}

	function loadInstalled() {
		return callGetLuciVersion().then(function(res) {
			if (res && res.ok && res.version)
				applyInstalled(res.version);
		}).catch(function() {});
	}

	checkBtn.addEventListener('click', function() { return check(); });
	installBtn.addEventListener('click', function() {
		if (installBtn.disabled || st.busy)
			return;
		return startInstall(false);
	});

	syncButtons();
	loadInstalled();

	function row(label, value) {
		return E('div', { 'class': 'awg-luci-row' }, [
			E('span', { 'class': 'awg-luci-label' }, label),
			value
		]);
	}

	var card = E('section', { 'class': 'awg-card awg-glass awg-install-card', 'id': 'awg-install-luci' }, [
		E('div', { 'class': 'awg-install-head' }, [
			E('h3', {}, [ base.icon('refresh'), ' ', _('LuCI update') ])
		]),
		E('p', { 'class': 'awg-card-desc' }, _('Update the LuCI plugin package from the latest GitHub release.')),
		E('div', { 'class': 'awg-luci-meta' }, [
			row(_('Installed version'), installedEl),
			row(_('Latest version'), latestEl),
			row(_('Project URL'), linkEl)
		]),
		E('div', { 'class': 'awg-luci-actions' }, [ checkBtn, installBtn ]),
		statusEl
	]);

	return { el: card };
}

return view.extend({
	load: function() {
		return base.manage([ 'status' ]);
	},

	render: function(data) {
		var st = base.kv(data || '');

		var topbar = E('div', { 'class': 'awg-topbar awg-glass' }, [
			E('div', { 'class': 'awg-logo' }, base.icon('logo')),
			E('div', { 'class': 'awg-topbar-title-wrap' }, [
				E('div', { 'class': 'awg-topbar-title' }, _('Install & Deploy')),
				E('div', { 'class': 'awg-topbar-sub' }, _('Install and update amneziawg-tools, amneziawg-go and the LuCI plugin'))
			]),
			E('span', { 'class': 'awg-spacer' }),
			E('span', { 'class': 'awg-badge awg-badge--info' }, base.pluginVersion)
		]);

		function refreshVersions() {
			return base.manage([ 'status' ]).then(function(out) {
				var s = base.kv(out);
				toolsCard.setVersion(s.tools === '1' ? (s.tools_version || _('Installed')) : _('Not installed'));
				goCard.setVersion(s.runtime === '1' ? (s.runtime_version || _('Installed')) : _('Not installed'));
			}).catch(function() {});
		}

		var toolsCard = buildCoreCard({
			key: 'tools',
			title: _('Tools version'),
			icon: 'package',
			desc: _('Install or update amneziawg-tools (the awg command) on this device.'),
			labels: {
				update: _('Update tools'),
				upload: _('Upload tools'),
				fileAria: _('Tools file'),
				logAria: _('Tools update log'),
				modalTitle: _('Upload tools'),
				modalDesc: _('Choose an awg binary or the amneziawg-tools .tar.gz package for this device (up to 32 MiB). Use a trusted source.'),
				uploading: _('Uploading tools...'),
				uploadFail: _('Unable to upload or install the tools.')
			},
			getUpdate: callGetCoreUpdate,
			startUpdate: callStartCoreUpdate,
			prepareUpload: callPrepareCoreUpload,
			startUpload: callStartCoreUpload,
			cancelUpload: callCancelCoreUpload,
			onFinished: refreshVersions
		});

		var goCard = buildCoreCard({
			key: 'go',
			title: _('Core version'),
			icon: 'server',
			desc: _('Install or update amneziawg-go, the userspace runtime used by the AmneziaWG server.'),
			labels: {
				update: _('Update core'),
				upload: _('Upload core'),
				fileAria: _('Core file'),
				logAria: _('Core update log'),
				modalTitle: _('Upload core'),
				modalDesc: _('Choose an amneziawg-go binary or the amneziawg-go .tar.gz package for this device (up to 32 MiB). Use a trusted source.'),
				uploading: _('Uploading core...'),
				uploadFail: _('Unable to upload or install the core.')
			},
			getUpdate: callGetGoUpdate,
			startUpdate: callStartGoUpdate,
			prepareUpload: callPrepareGoUpload,
			startUpload: callStartGoUpload,
			cancelUpload: callCancelGoUpload,
			onFinished: refreshVersions
		});

		toolsCard.setVersion(st.tools === '1' ? (st.tools_version || _('Installed')) : _('Not installed'));
		goCard.setVersion(st.runtime === '1' ? (st.runtime_version || _('Installed')) : _('Not installed'));
		var luciCard = buildLuciCard();

		return base.pageRoot([
			E('div', { 'class': 'awg-shell' }, [
				E('div', { 'class': 'awg-wrap' }, [
					topbar,
					E('main', { 'class': 'awg-main' }, [
						toolsCard.el,
						goCard.el,
						luciCard.el
					]),
					base.versionFooter()
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
