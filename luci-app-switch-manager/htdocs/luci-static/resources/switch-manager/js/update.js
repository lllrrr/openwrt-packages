'use strict';

// LuCI self-update support for the Backup & Upgrade page. The shell helper
// checks the latest GitHub release and installs the matching package via apk
// or opkg; this module parses its line protocol and renders the update card.

'require baseclass';
'require fs';
'require switch-manager.js.dialog as dialog';

var UPDATE_SCRIPT = '/usr/libexec/switch-manager-update';
var UPDATE_STATUS_SCRIPT = '/usr/libexec/switch-manager-update-status';
var VERSION = '@@PKG_VERSION@@';
var PROJECT_URL = 'https://github.com/Arthur97172/luci-app-switch-manager';
var VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-r[0-9]+)?$/;

var state = {
	installed: null,
	checked: false,
	latest: null,
	busy: false,
	status: ''
};

function validVersion(value) {
	return VERSION_RE.test(String(value || ''));
}

function currentVersion() {
	if (validVersion(state.installed))
		return state.installed;

	return validVersion(VERSION) ? VERSION : '';
}

function versionLabel() {
	return currentVersion() || _('Unknown', 'switch-manager');
}

function parseVersion(value) {
	var text = String(value || '').trim().replace(/^v/i, '');
	var match = text.match(/^(\d+)\.(\d+)\.(\d+)(?:-r(\d+))?$/);

	if (!match)
		return null;

	return [
		parseInt(match[1], 10),
		parseInt(match[2], 10),
		parseInt(match[3], 10),
		match[4] ? parseInt(match[4], 10) : 0
	];
}

// Returns > 0 when a is newer than b, < 0 when older, 0 when equal/invalid.
function compareVersion(a, b) {
	var left = parseVersion(a);
	var right = parseVersion(b);

	if (!left || !right)
		return 0;

	for (var i = 0; i < 4; i++) {
		if (left[i] !== right[i])
			return left[i] > right[i] ? 1 : -1;
	}

	return 0;
}

function parseResponse(stdout, code) {
	var info = {};
	var okFlag = false;

	String(stdout || '').split('\n').forEach(function(line) {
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
		return {
			ok: true,
			started: true,
			status: 'OK',
			verified: true,
			error: null,
			data: null
		};
	}

	if (code === 0 && okFlag) {
		return {
			ok: true,
			status: 'OK',
			verified: true,
			error: null,
			data: {
				pm: info.PM || null,
				installed: validVersion(info.INSTALLED) ? info.INSTALLED : null,
				latest: info.LATEST || null,
				i18nInstalled: info.I18N === '1'
			}
		};
	}

	if (code === 0 && info.STATE === 'running') {
		return {
			ok: false,
			pending: true,
			status: 'PENDING',
			verified: true,
			error: 'pending',
			detail: '',
			latest: null,
			data: null
		};
	}

	return {
		ok: false,
		status: 'ERROR',
		verified: true,
		data: null,
		error: info.ERROR || 'exec_failed',
		detail: info.DETAIL || '',
		latest: info.LATEST || null
	};
}

function failure(code, detail, latest) {
	return {
		ok: false,
		status: 'ERROR',
		verified: true,
		data: null,
		error: code,
		detail: detail || '',
		latest: latest || null
	};
}

function sleep(ms) {
	return new Promise(function(resolve) {
		window.setTimeout(resolve, ms);
	});
}

function runScript(script, args) {
	return fs.exec(script, args || []).then(function(res) {
		return parseResponse(res && res.stdout, res && res.code);
	}).catch(function() {
		return failure('exec_failed');
	});
}

function run(action, extraArgs) {
	return runScript(UPDATE_SCRIPT, [ action ].concat(extraArgs || []));
}

function runStatus() {
	return runScript(UPDATE_STATUS_SCRIPT, []);
}

function waitUpdateResult() {
	// Poll the standalone status helper so installation can take longer than
	// the LuCI RPC timeout and keeps working while the package is replaced.
	var attempts = 0;

	function next() {
		if (attempts >= 900)
			return Promise.resolve(failure('timeout'));

		var delay = attempts === 0 ? 500 : 1000;
		attempts++;

		return sleep(delay).then(function() {
			return runStatus().then(function(res) {
				if (res && res.pending)
					return next();

				// exec_failed here is a transient RPC failure while polling,
				// not a final worker result; keep polling until it reports back.
				if (res && !res.ok && res.error === 'exec_failed')
					return next();

				return res || failure('exec_failed');
			});
		});
	}

	return next();
}

function runBackground(action, extraArgs) {
	return run(action, extraArgs).then(function(res) {
		if (res && res.started)
			return waitUpdateResult();

		return res;
	});
}

function installedVersion() {
	return run('installed', []).then(function(res) {
		if (!res || !res.ok || !res.data || !validVersion(res.data.installed))
			return null;

		state.installed = res.data.installed;
		return state.installed;
	}).catch(function() {
		return null;
	});
}

function check() {
	return run('check', []);
}

function install(version) {
	var current = String(version || '');

	if (!validVersion(current))
		return Promise.resolve(failure('invalid_version'));

	return runBackground('install-bg', [ current ]);
}

function reinstall(version, allowDowngrade) {
	var current = String(version || '');

	if (!validVersion(current))
		return Promise.resolve(failure('invalid_version'));

	return runBackground('reinstall-bg', [ current, allowDowngrade ? '1' : '0' ]);
}

function errorText(err, detail) {
	var messages = {
		network: _('Unable to reach GitHub', 'switch-manager'),
		invalid_release: _('Invalid release information', 'switch-manager'),
		asset_missing: _('No matching package found in latest release', 'switch-manager'),
		unsupported_pm: _('Unsupported package manager', 'switch-manager'),
		busy: _('Update already in progress', 'switch-manager'),
		no_update: _('Already up to date', 'switch-manager'),
		invalid_version: _('Invalid version', 'switch-manager'),
		invalid_action: _('Invalid update action', 'switch-manager'),
		tmp_failed: _('Unable to create temporary directory', 'switch-manager'),
		download_failed: _('Download failed', 'switch-manager'),
		checksum_failed: _('Checksum verification failed', 'switch-manager'),
		install_failed: _('Package installation failed', 'switch-manager'),
		worker_lost: _('Update process ended unexpectedly', 'switch-manager'),
		timeout: _('Update timed out', 'switch-manager'),
		exec_failed: _('Update command failed', 'switch-manager'),
		downgrade_required: _('Current version is newer than latest release. Downgrade and reinstall?', 'switch-manager')
	};
	var message = messages[err] || _('Update command failed', 'switch-manager');

	return detail ? message + ' — ' + detail : message;
}

function updateRow(label, value) {
	return E('div', { 'class': 'sm-update-row' }, [
		E('span', { 'class': 'sm-update-label' }, label),
		value
	]);
}

function build() {
	var installed = versionLabel();
	var installedNode = E('span', { 'class': 'sm-update-value sm-update-installed' }, installed);
	var latestNode = E('span', { 'class': 'sm-update-value sm-update-latest' }, state.latest || '');
	var statusNode = E('div', { 'class': 'sm-update-status', 'role': 'status' }, state.status || '');
	var linkNode = E('a', {
		'class': 'sm-update-value sm-update-link',
		'href': PROJECT_URL,
		'target': '_blank',
		'rel': 'noopener noreferrer'
	}, PROJECT_URL);
	var checkButton = E('button', {
		'class': 'btn cbi-button sm-update-btn-check',
		'type': 'button'
	}, _('Check update', 'switch-manager'));
	var installButton = E('button', {
		'class': 'btn cbi-button cbi-button-action sm-update-btn-install',
		'type': 'button'
	}, _('Install update', 'switch-manager'));

	function syncButtons() {
		checkButton.disabled = !!state.busy;
		installButton.disabled = !!state.busy || !state.checked || !state.latest;
	}

	function setStatus(text) {
		state.status = text == null ? '' : String(text);
		statusNode.textContent = state.status;
	}

	function errorStatus(err, detail) {
		setStatus(_('Error: %s', 'switch-manager').format(errorText(err, detail)));
	}

	function applyInstalled(version) {
		if (!validVersion(version))
			return false;

		state.installed = version;

		if (installedNode.textContent !== version)
			installedNode.textContent = version;

		if (state.checked && state.latest && !state.busy) {
			if (compareVersion(state.latest, version) > 0)
				setStatus(_('Update available', 'switch-manager'));
			else
				setStatus(_('Already up to date', 'switch-manager'));
		}

		return true;
	}

	checkButton.addEventListener('click', function() {
		if (state.busy)
			return;

		state.checked = false;
		state.latest = null;
		state.busy = true;
		latestNode.textContent = '';
		setStatus(_('Checking for update…', 'switch-manager'));
		syncButtons();

		check().then(function(res) {
			state.busy = false;

			if (!res || !res.ok) {
				state.checked = false;
				state.latest = null;
				latestNode.textContent = '';
				errorStatus(res && res.error, res && res.detail);
				syncButtons();
				return;
			}

			state.checked = true;
			state.latest = res.data && res.data.latest ? res.data.latest : null;
			if (res.data)
				applyInstalled(res.data.installed);
			latestNode.textContent = state.latest || '';

			if (state.latest && compareVersion(state.latest, currentVersion()) > 0)
				setStatus(_('Update available', 'switch-manager'));
			else
				setStatus(_('Already up to date', 'switch-manager'));

			syncButtons();
		}).catch(function() {
			state.busy = false;
			state.checked = false;
			state.latest = null;
			latestNode.textContent = '';
			errorStatus('exec_failed');
			syncButtons();
		});
	});

	function startInstall(allowDowngrade) {
		if (state.busy)
			return;

		var hasNewer = state.checked && state.latest &&
			compareVersion(state.latest, currentVersion()) > 0;

		state.busy = true;
		setStatus(_('Updating…', 'switch-manager'));
		syncButtons();

		var task = hasNewer
			? install(currentVersion())
			: reinstall(currentVersion(), !!allowDowngrade);

		task.then(function(res) {
			if (!hasNewer && res && !res.ok && res.error === 'downgrade_required') {
				state.busy = false;

				if (res.latest) {
					state.checked = true;
					state.latest = res.latest;
					latestNode.textContent = res.latest;
				}

				syncButtons();

				var confirmed = false;
				var cancelButton = E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'type': 'button',
					'click': function() { handle.close(); }
				}, _('Cancel'));
				var confirmButton = E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'type': 'button',
					'click': function() {
						confirmed = true;
						handle.close();
					}
				}, _('Continue'));

				var handle = dialog.open({
					title: _('Current version is newer than latest release. Downgrade and reinstall?', 'switch-manager'),
					body: [
						E('p', { 'class': 'sm-muted' },
							_('The latest release is older than the installed version. Continuing will downgrade and reinstall the package.'))
					],
					actions: [ cancelButton, confirmButton ],
					onClose: function() {
						if (confirmed) {
							startInstall(true);
						}
						else {
							setStatus('');
						}
					}
				});

				return;
			}

			if (!res || !res.ok) {
				state.busy = false;
				errorStatus(res && res.error, res && res.detail);
				syncButtons();
				return;
			}

			installedVersion().then(function(version) {
				if (version)
					applyInstalled(version);

				setStatus(_('Update installed — reloading…', 'switch-manager'));
				window.setTimeout(function() {
					try {
						window.location.reload();
					}
					catch (e) {
						// Reload is best-effort; the package is already installed.
					}
				}, 1200);
			});
		}).catch(function() {
			state.busy = false;
			errorStatus('exec_failed');
			syncButtons();
		});
	}

	installButton.addEventListener('click', function() {
		if (state.busy || installButton.disabled)
			return;

		startInstall(false);
	});

	syncButtons();

	installedVersion().then(function(version) {
		if (version)
			applyInstalled(version);
	});

	return [
		E('h3', { 'class': 'sm-section-title' }, _('LuCI Update', 'switch-manager')),
		E('div', { 'class': 'sm-card sm-update-card' }, [
			E('div', { 'class': 'sm-update-meta' }, [
				updateRow(_('Installed version', 'switch-manager'), installedNode),
				updateRow(_('Latest version', 'switch-manager'), latestNode),
				updateRow(_('Project URL', 'switch-manager'), linkNode)
			]),
			E('div', { 'class': 'sm-update-actions' }, [
				checkButton,
				installButton
			]),
			statusNode
		])
	];
}

return baseclass.extend({
	build: build,
	installedVersion: installedVersion,
	check: check,
	install: install,
	reinstall: reinstall,
	parseResponse: parseResponse,
	parseVersion: parseVersion,
	compareVersion: compareVersion,
	errorText: errorText,
	version: currentVersion
});
