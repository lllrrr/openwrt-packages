'use strict';
'require baseclass';
'require rpc';
'require ui';
'require view.oxidns.modal as modal';
'require view.oxidns.cmeditor as cmeditor';
'require view.oxidns.styles as styles';

var callConfigRead = rpc.declare({
	object: 'luci.oxidns',
	method: 'config_read',
	expect: {}
});

var callStatus = rpc.declare({
	object: 'luci.oxidns',
	method: 'status',
	expect: {}
});

var callConfigValidate = rpc.declare({
	object: 'luci.oxidns',
	method: 'config_validate',
	params: [ 'content' ],
	expect: {}
});

var callConfigSave = rpc.declare({
	object: 'luci.oxidns',
	method: 'config_save',
	params: [ 'content', 'base_mtime', 'restart' ],
	expect: {}
});

var BACKEND_ERRORS = {
	config_not_found: _('The configuration file was not found or is a symlink.'),
	config_too_large: _('The configuration file is too large to read.'),
	config_conflict: _('The configuration file changed on the device since it was loaded.'),
	config_invalid: _('The configuration is not valid.'),
	config_missing: _('No configuration content or file is available.'),
	missing_content: _('The configuration content is empty.'),
	config_dir_failed: _('The configuration directory could not be created.'),
	config_backup_failed: _('The previous configuration could not be backed up.'),
	config_write_failed: _('The configuration could not be written.'),
	mktemp_unavailable: _('A temporary file could not be created.'),
	service_unavailable: _('The OxiDNS service is not available.'),
	service_restart_failed: _('Configuration saved, but the service restart failed.'),
	reload_failed: _('Configuration saved, but the core rejected the reload.'),
	invalid_json: _('The request could not be parsed. Please retry the save.'),
	rpc_unavailable: _('The LuCI backend is unavailable.')
};

var configState = {};
var viewRoot = null;
var viewObserver = null;
var cleanupTasks = [];
var cleanupGeneration = 0;

function isAttached(node) {
	return !!(node && document.body && typeof document.body.contains === 'function' && document.body.contains(node));
}

/* 清理任务按实例代次标记：旧实例的 observer 回调即使晚到，也只会执行
 * 自己那一代的任务，不会连同新实例刚注册的任务一起清掉。 */
function beginRender() {
	if (viewRoot && !isAttached(viewRoot))
		runCleanup(cleanupGeneration);
	cleanupGeneration++;
}

function addCleanup(fn) {
	if (typeof fn !== 'function')
		return;

	for (var i = 0; i < cleanupTasks.length; i++) {
		if (cleanupTasks[i].fn === fn && cleanupTasks[i].generation === cleanupGeneration)
			return;
	}
	cleanupTasks.push({ 'fn': fn, 'generation': cleanupGeneration });
}

function runCleanup(generation) {
	var matched = [];
	var kept = [];

	for (var i = 0; i < cleanupTasks.length; i++) {
		if (generation == null || cleanupTasks[i].generation === generation)
			matched.push(cleanupTasks[i]);
		else
			kept.push(cleanupTasks[i]);
	}
	cleanupTasks = kept;

	for (var i = 0; i < matched.length; i++) {
		try { matched[i].fn(); } catch (e) {}
	}
}

function watchView(root) {
	viewRoot = root || null;
	var observedRoot = viewRoot;
	var observedGeneration = cleanupGeneration;

	if (viewObserver) {
		try { viewObserver.disconnect(); } catch (e) {}
		viewObserver = null;
	}

	var vp = document.getElementById('view');
	if (!vp || typeof MutationObserver !== 'function')
		return;

	viewObserver = new MutationObserver(function() {
		if (!isAttached(observedRoot)) {
			try { viewObserver.disconnect(); } catch (e) {}
			viewObserver = null;
			runCleanup(observedGeneration);
		}
	});
	viewObserver.observe(vp, { childList: true, subtree: false });
}

function backendMessage(err, fallback) {
	var code = err && err.code;
	if (code && BACKEND_ERRORS[code])
		return BACKEND_ERRORS[code];
	return fallback || _('Operation failed');
}

/* Apply errors carry the concrete kernel/init message in `detail`; keep it
 * visible instead of collapsing every failure into "Operation failed". */
function resultMessage(err, fallback) {
	var message = backendMessage(err, fallback);
	var detail = err && err.detail;
	if (detail && message.indexOf(detail) < 0)
		return message + ' ' + detail;
	return message;
}

function loadErrorMessage(err) {
	return backendMessage(err, _('Unable to load configuration.'));
}

/* 核心 check 命令把校验结果写到 stdout，rpcd 原样回传。这里把已知的英文
 * 输出映射成中文，避免配置编辑页出现 “Configuration is valid: /tmp/...”。
 * 未识别的核心诊断文本保持原文透传，不能吞掉真实错误。 */
function localizeCoreMessage(message) {
	var text = String(message == null ? '' : message);
	/* "Configuration is valid: /tmp/oxidns-config.XXXXXX (plugins: 59)" */
	var match = text.match(/^Configuration is valid:\s*\S+\s*\(plugins:\s*(\d+)\)\s*$/i);
	if (match)
		return _('Configuration validated (%s plugins)').format(match[1]);
	if (/^configuration is valid$/i.test(text.trim()))
		return _('Configuration validated');
	return text;
}

function localizeCoreWarnings(list) {
	if (!list || !list.length)
		return list;
	return list.map(function(text) {
		var value = String(text == null ? '' : text);
		/* "Encrypted upstream host <host> has no Dial address or Bootstrap
		 * server. When dnsmasq forwards queries to OxiDNS, resolving this
		 * host can loop back to OxiDNS." */
		var m = value.match(/^Encrypted upstream host (.+) has no Dial address or Bootstrap server\..*$/);
		if (m)
			return _('Encrypted upstream host %s has no dial address or Bootstrap server; resolving it may loop back to OxiDNS.').format(m[1]);
		return value;
	});
}

/* The file was replaced even when applying it failed. Refresh the local
 * baseline so the next click is not reported as a false device conflict. */
function markSaved(result) {
	configState.mtime = (result && result.mtime != null) ? result.mtime : configState.mtime;
	configState.path = (result && result.path) || configState.path;
	configState.content = textareaValue();
	configState.contentHash = contentHash(configState.content);
}

function saveMessage(result) {
	switch (result && result.restart) {
	case 'reloaded':
		return _('Configuration saved and the core reloaded in place.');
	case 'restarted':
		return _('Configuration saved and the service restarted.');
	default:
		return _('Configuration saved.');
	}
}

function valueOrDash(value) {
	if (value === null || value === undefined || value === '')
		return '-';
	return value;
}

function coreInstalled(status) {
	return !!(status && status.core && status.core.installed);
}

function textareaValue() {
	var textarea = document.getElementById('oxidns-config-content');
	return textarea ? cmeditor.getValue(textarea) : '';
}

/* 简单 FNV-1a：后端只给 mtime，这里用内容指纹识别「本地是否改动」以及重载后内容是否变化 */
function contentHash(text) {
	var hash = 2166136261;
	var value = String(text === null || text === undefined ? '' : text);

	for (var i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = (hash * 16777619) >>> 0;
	}

	return hash.toString(16);
}

function setStatus(message, danger) {
	var node = document.getElementById('oxidns-config-status');
	if (!node)
		return;
	node.textContent = message || '';
	node.className = danger ? 'alert-message error' : 'alert-message info';
}

/* Non-blocking advisory warnings (e.g. an encrypted upstream host with no
 * dial_addr/bootstrap that can loop back through OxiDNS). Shown separately
 * from the operation status so a warning never looks like a failed save. */
function setWarnings(list) {
	var node = document.getElementById('oxidns-config-warnings');
	if (!node)
		return;
	while (node.firstChild)
		node.removeChild(node.firstChild);
	if (!list || !list.length) {
		node.style.display = 'none';
		return;
	}
	list.forEach(function(text) {
		node.appendChild(E('div', {}, text));
	});
	node.style.display = 'block';
}

function configTextarea(content) {
	var value = content || '';
	var textarea = E('textarea', {
		'id': 'oxidns-config-content',
		'class': 'cbi-input-textarea',
		'style': 'width: 100%; min-height: 420px; font-family: monospace;',
		'spellcheck': 'false'
	});

	textarea.defaultValue = value;
	textarea.value = value;

	addCleanup(function() {
		cmeditor.detach(textarea);
	});

	/* CodeMirror 挂载失败时保留普通 textarea；卸载视图时由上面的 cleanup 断开观察器 */
	cmeditor.load().then(function(ok) {
		if (ok && isAttached(textarea))
			cmeditor.defer(textarea, { mode: 'text/x-yaml' });
	}).catch(function(err) {
		console.warn('oxidns cmeditor load:', err);
	});

	return textarea;
}

function showBusy(label) {
	modal.busy(_('OxiDNS'), label);
}

function hideBusy() {
	modal.hide();
}

function applyLoadedConfig(result) {
	configState = result || {};
	var textarea = document.getElementById('oxidns-config-content');

	if (textarea) {
		var value = configState.content || '';
		cmeditor.setValue(textarea, value);
		textarea.defaultValue = value;
	}

	configState.contentHash = contentHash(configState.content);

	return value;
}

function hasLocalEdits() {
	return configState.contentHash != null &&
		contentHash(textareaValue()) !== configState.contentHash;
}

function reloadConfig() {
	return Promise.resolve(callConfigRead()).then(function(result) {
		if (!result || result.ok === false)
			throw result || { code: 'rpc_unavailable' };

		applyLoadedConfig(result);
		setStatus(_('Configuration reloaded from the device.'), false);
		return result;
	}).catch(function(err) {
		setStatus(resultMessage(err, _('Unable to load configuration.')), true);
		throw err;
	});
}

function requestReloadFromDevice() {
	if (!hasLocalEdits())
		return reloadConfig().catch(function() {});

	return modal.confirm(_('Discard local changes?'),
		_('You have local edits in the editor. Reloading from the device will discard them.'),
		{ 'destructive': true }).then(function(accepted) {
		return accepted ? reloadConfig().catch(function() {}) : false;
	});
}

/* 冲突后只刷新 base_mtime，保留编辑器里的本地修改 */
function refreshConfigMetadata() {
	return Promise.resolve(callConfigRead()).then(function(result) {
		if (!result || result.ok === false)
			throw result || { code: 'rpc_unavailable' };

		configState.mtime = result.mtime;
		configState.path = result.path;
		return result;
	}).catch(function(err) {
		setStatus(backendMessage(err, _('Unable to load configuration.')), true);
		throw err;
	});
}

function showConflict(restart) {
	var buttons = [
		E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function(ev) {
				ev.preventDefault();
				modal.hide();
				reloadConfig().catch(function() {});
			}
		}, _('Reload from device')),
		' ',
		E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-positive',
			'click': function(ev) {
				ev.preventDefault();
				modal.hide();
				refreshConfigMetadata().then(function() {
					return saveYaml(!!restart);
				}).catch(function() {});
			}
		}, _('Reload and retry')),
		' ',
		E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function(ev) {
				ev.preventDefault();
				modal.hide();
			}
		}, _('Close'))
	];

	var content = [
		E('p', {}, _('The configuration file changed on the device since it was loaded. Reloading discards local edits; reloading and retrying refreshes the base version and then saves the current editor content, overwriting the device changes.'))
	];

	if (hasLocalEdits())
		content.push(E('p', { 'class': 'alert-message warning' },
			_('You have local edits in the editor. Reloading from the device will discard them.')));

	content.push(E('div', { 'class': 'right', 'style': 'margin-top: 1em;' }, buttons));

	modal.show(_('Configuration changed'), content);
}

function runConfigCall(label, call, args, onSuccess, onConflict) {
	showBusy(label);

	return Promise.resolve(call.apply(null, args || [])).then(function(result) {
		hideBusy();
		if (!result || result.ok === false) {
			var saved = !!(result && result.saved);
			if (saved)
				markSaved(result);

			setWarnings([]);
			setStatus(resultMessage(result, _('Operation failed')), true);

			/* A saved file is never a stale-base conflict: the backend has
			 * already told us the new mtime in this very response. */
			if (result && result.code === 'config_conflict' && !saved && typeof onConflict === 'function')
				onConflict();

			return saved ? 'saved' : false;
		}
		var status = onSuccess ? onSuccess(result) : null;
		setStatus(status || localizeCoreMessage(result.message) || _('Operation completed.'), false);
		setWarnings(localizeCoreWarnings(result.warnings));
		return true;
	}).catch(function(err) {
		hideBusy();
		setWarnings([]);
		setStatus(resultMessage(err, _('Operation failed')), true);
		return false;
	});
}

function validateYaml() {
	return runConfigCall(_('Validating configuration...'), callConfigValidate, [
		textareaValue()
	]);
}

function saveYaml(restart) {
	return runConfigCall(restart ? _('Saving and restarting service...') : _('Saving configuration...'), callConfigSave, [
		textareaValue(),
		configState.mtime,
		restart
	], function(result) {
		markSaved(result);
		/* Runtime plugin list is memoised in the Plugins panel; the config just
		 * changed, so let it re-read on next use. */
		if (typeof window !== 'undefined')
			window.dispatchEvent(new CustomEvent('oxidns-config-changed'));
		return saveMessage(result);
	}, function() {
		showConflict(!!restart);
	});
}

return baseclass.extend({
	load: function() {
		var configPromise = Promise.resolve(callConfigRead()).then(function(config) {
			if (!config || config.ok === false)
				throw config || { code: 'rpc_unavailable' };

			config.contentHash = contentHash(config.content);
			return config;
		}).catch(function(err) {
			return {
				ok: false,
				code: err && err.code,
				message: loadErrorMessage(err)
			};
		});

		return Promise.all([
			configPromise,
			Promise.resolve(callStatus()).catch(function(err) {
				console.warn('oxidns status load:', err);
				return { ok: false, code: 'rpc_unavailable' };
			})
		]).then(function(results) {
			return {
				config: results[0],
				status: results[1] || {}
			};
		});
	},

	render: function(data) {
		styles.inject();
		beginRender();
		configState = data && data.config ? data.config : {};
		var statusState = data && data.status ? data.status : {};
		var readFailed = configState.ok === false;
		var configContent = configState.content || '';
		var configMessage = readFailed
			? (configState.message || _('Unable to load configuration.'))
			: '';

		if (readFailed && !coreInstalled(statusState)) {
			return E('div', { 'class': 'cbi-map oxidns-ui' }, [
				E('h2', {}, _('OxiDNS Configuration')),
				E('div', { 'class': 'cbi-map-descr' },
					_('Edit, validate, and save the full OxiDNS YAML configuration file.')),
				E('div', { 'class': 'cbi-section' }, [
					E('div', { 'class': 'alert-message warning', 'style': 'margin: 1em 0;' },
						_('Install the OxiDNS core before editing the configuration.')),
					E('a', {
						'class': 'btn cbi-button cbi-button-action',
						'href': L.url('admin/services/oxidns/config') + '#core'
					}, _('Install Core'))
				])
			]);
		}

		var map = E('div', { 'class': 'cbi-map oxidns-ui' }, [
			E('h2', {}, _('OxiDNS Configuration')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Edit, validate, and save the full OxiDNS YAML configuration file.')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('YAML document')),
				E('div', { 'class': 'table cbi-section-table' }, [
					E('div', { 'class': 'tr' }, [
						E('div', { 'class': 'td left', 'style': 'width: 240px' }, _('Path')),
						E('div', { 'class': 'td left' }, valueOrDash(configState.path))
					])
				]),
				readFailed ? E('div', {
					'class': 'alert-message warning',
					'style': 'margin: 1em 0;'
				}, configMessage) : '',
			configTextarea(configContent),
			E('ul', {
				'class': 'cbi-section-descr',
				'style': 'margin: .75em 0 0; padding-left: 1.4em; line-height: 1.6;'
			}, [
				E('li', {}, _('Validate checks the editor content without writing to the device.')),
				E('li', {}, _('Save writes config.yaml only; the running core keeps its current configuration.')),
				E('li', {}, _('Save & Restart writes the file and applies it, reloading the core in place when possible.')),
				E('li', {}, _('Reload from device replaces the editor content with the file on the device.'))
			]),
			E('div', {
				'class': 'cbi-button-row',
				'style': 'display: flex; flex-wrap: wrap; gap: .5em; margin-top: 1em;'
			}, [
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'title': _('Validate checks the editor content without writing to the device.'),
					'click': function(ev) {
						ev.preventDefault();
						return validateYaml();
					}
				}, _('Validate')),
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-positive',
					'title': _('Save writes config.yaml only; the running core keeps its current configuration.'),
					'click': function(ev) {
						ev.preventDefault();
						return saveYaml(false);
					}
				}, _('Save')),
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-action',
					'title': _('Save & Restart writes the file and applies it, reloading the core in place when possible.'),
					'click': function(ev) {
						ev.preventDefault();
						return saveYaml(true);
					}
				}, _('Save & Restart')),
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'title': _('Reload from device replaces the editor content with the file on the device.'),
					'click': function(ev) {
						ev.preventDefault();
						return requestReloadFromDevice();
					}
				}, _('Reload from device'))
			]),
				E('div', {
					'id': 'oxidns-config-status',
					'aria-live': 'polite',
					'style': 'margin-top: 1em;'
				}),
				E('div', {
					'id': 'oxidns-config-warnings',
					'class': 'alert-message warning',
					'aria-live': 'polite',
					'style': 'display: none; margin-top: 1em; line-height: 1.6;'
				})
			])
		]);

		watchView(map);

		return map;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
