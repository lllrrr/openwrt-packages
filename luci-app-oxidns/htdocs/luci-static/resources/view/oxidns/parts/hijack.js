'use strict';
'require baseclass';
'require rpc';
'require view.oxidns.tabs as tabs';
'require ui';
'require view.oxidns.modal as modal';
'require view.oxidns.styles as styles';
'require poll';

/*
 * DNS 劫持独立页（2026-11 从 overview.js 拆出）。
 *
 * 把局域网发往 53 端口的 DNS 请求（TCP/UDP、IPv4/IPv6）重定向到本机
 * OxiDNS 监听端口。目标端口可自动读 config.yaml 或手工指定，实现为 fw4
 * firewall redirect，路由器自身的查询不受影响。
 */

var callHijackGet = rpc.declare({
	object: 'luci.oxidns',
	method: 'hijack_get',
	expect: {}
});

var callHijackSave = rpc.declare({
	object: 'luci.oxidns',
	method: 'hijack_save',
	params: [ 'enabled', 'port_mode', 'port' ],
	expect: {}
});

var callStatus = rpc.declare({
	object: 'luci.oxidns',
	method: 'status',
	expect: {}
});

var BACKEND_ERRORS = {
	invalid_port_mode: _('The port mode must be automatic or manual.'),
	invalid_hijack_port: _('The hijack port must be a number between 1 and 65535.'),
	no_dns_listen: _('No usable DNS listener port was found.'),
	hijack_save_failed: _('Failed to save the DNS hijack settings.'),
	hijack_write_failed: _('Failed to write the firewall redirect.'),
	firewall_reload_failed: _('The DNS hijack settings were saved, but the firewall reload failed. The redirect rules are not active yet.'),
	uci_unavailable: _('The UCI command is not available.')
};

var hijackState = {};
var statusState = {};
var dirty = false;
var viewRoot = null;
var pollFn = null;
var viewObserver = null;
var cleanupTasks = [];
var cleanupGeneration = 0;
var retryTimer = null;
var retryCount = 0;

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

function unregisterPoll() {
	if (pollFn && typeof poll.remove === 'function')
		poll.remove(pollFn);
	pollFn = null;
}

function cancelRetry() {
	if (retryTimer !== null) {
		window.clearTimeout(retryTimer);
		retryTimer = null;
	}
	retryCount = 0;
}

function startPolling() {
	if (pollFn)
		return;

	pollFn = refreshAll;
	poll.add(pollFn, 5);
	refreshAll();
}

function stopPolling() {
	unregisterPoll();
	cancelRetry();
}

function backendMessage(err, fallback) {
	var code = err && err.code;
	if (code && BACKEND_ERRORS[code])
		return BACKEND_ERRORS[code];
	return fallback || _('Operation failed');
}

function showRefreshError(message) {
	var node = document.getElementById('oxidns-hijack-error');
	if (!node)
		return;
	node.textContent = message || '';
	node.style.display = message ? 'block' : 'none';
}

function scheduleRetry() {
	cancelRetry();
	if (retryCount >= 4) {
		showRefreshError(_('Could not refresh DNS hijack status. Use Refresh to try again.'));
		return;
	}

	retryCount++;
	showRefreshError(_('Could not refresh DNS hijack status. Retrying...'));
	retryTimer = window.setTimeout(function() {
		retryTimer = null;
		if (tabs.isActive(viewRoot))
			refreshAll();
	}, Math.min(30000, 1000 * Math.pow(2, retryCount)));
}

function valueOrDash(value) {
	if (value === null || value === undefined || value === '')
		return '-';
	return value;
}

function setNodeContent(node, value) {
	while (node.firstChild)
		node.removeChild(node.firstChild);

	if (value && value.nodeType)
		node.appendChild(value);
	else
		node.textContent = valueOrDash(value);
}

function renderRow(label, value, id) {
	var attrs = { 'class': 'td left' };
	if (id)
		attrs.id = id;

	return E('div', { 'class': 'tr' }, [
		E('div', { 'class': 'td left oxidns-field-label' }, label),
		E('div', attrs, valueOrDash(value))
	]);
}

function statusBadge(text, good) {
	return E('span', {
		'class': good ? 'label label-success' : 'label label-warning',
		'aria-live': 'polite'
	}, text);
}

function reloadFailed(hijack) {
	return !!(hijack && (hijack.warn === 'firewall_reload_failed' || hijack.reloaded === 0));
}

function hijackStatusBadge(hijack) {
	if (reloadFailed(hijack))
		return statusBadge(_('Rules not applied - firewall reload failed'), false);
	if (hijack && hijack.enabled) {
		/* A green "Enabled" badge contradicts a stopped/partial listener row
		 * after a page refresh; reflect the live listener in the headline too. */
		var state = hijack.listening && hijack.listening.state;
		if (state === 'not_listening')
			return statusBadge(_('Enabled') + ' · ' + _('Not listening - LAN DNS may fail'), false);
		if (state === 'partial')
			return statusBadge(_('Enabled') + ' · ' + _('Partial (one protocol)'), false);
		return statusBadge(_('Enabled'), true);
	}
	return statusBadge(_('Disabled'), false);
}

/* Live listener status reads /proc/net on the backend, so a saved-but-not-
 * applied config, a stopped service or a bind failure shows here instead of
 * a reassuring "Enabled". Only meaningful while the hijack is enabled. */
function listenerBadge(hijack) {
	if (!hijack || !hijack.enabled)
		return valueOrDash(null);

	var info = hijack.listening || {};
	var state = info.state;
	if (state === 'listening')
		return statusBadge(_('Listening (UDP + TCP)'), true);
	if (state === 'partial')
		return statusBadge(_('Partial (one protocol)'), false);
	if (state === 'not_listening')
		return statusBadge(_('Not listening - LAN DNS may fail'), false);
	return statusBadge(_('Unknown'), false);
}

function coreInstalled(status) {
	return !!(status && status.core && status.core.installed);
}

function hijackPortText(hijack) {
	var source = (hijack && hijack.port_mode === 'manual')
		? _('manual')
		: _('from config.yaml');

	if (!hijack || (hijack.udp_port == null && hijack.tcp_port == null))
		return _('No target port available (source: %s).').format(source);

	var ports;
	if (hijack.udp_port != null && hijack.udp_port === hijack.tcp_port)
		ports = _('port %s (TCP/UDP)').format(hijack.udp_port);
	else
		ports = _('UDP port %s, TCP port %s')
			.format(hijack.udp_port == null ? '-' : hijack.udp_port,
				hijack.tcp_port == null ? '-' : hijack.tcp_port);

	return _('%s, %s').format(source, ports);
}

function hijackSelectedMode() {
	var box = document.querySelector('input[name="oxidns-hijack-port-mode"]:checked');
	return (box && box.value === 'manual') ? 'manual' : 'auto';
}

function hijackPortInput() {
	return document.getElementById('oxidns-hijack-port');
}

// auto 时手填框禁用并置灰；manual 时才允许输入
function syncHijackPortInput() {
	var input = hijackPortInput();
	var description = document.getElementById('oxidns-hijack-port-description');

	if (input)
		input.disabled = (hijackSelectedMode() !== 'manual');

	if (description)
		description.textContent = (hijackSelectedMode() === 'manual')
			? _('Enter a port number between 1 and 65535.')
			: _('The port is read from config.yaml automatically.');

	markDirty();
}

function markDirty() {
	if (dirty)
		return;

	dirty = true;
	var hint = document.getElementById('oxidns-hijack-dirty');
	if (hint)
		hint.style.display = 'block';
}

function clearDirty() {
	dirty = false;

	var hint = document.getElementById('oxidns-hijack-dirty');
	if (hint)
		hint.style.display = 'none';
}

function setHijackStatus(message, danger) {
	var node = document.getElementById('oxidns-hijack-status');
	if (!node)
		return;
	node.textContent = message || '';
	node.className = danger ? 'alert-message error' : 'alert-message info';
	if (danger)
		node.setAttribute('role', 'alert');
	else
		node.removeAttribute('role');
}

/* Prominent, persistent banner at the top of the Status section. Unlike the
 * bottom action status it is not overwritten by polling, and its Retry button
 * re-commits the saved UCI and retries the fw4 reload without re-entering
 * settings. */
function showReloadWarning(active) {
	var node = document.getElementById('oxidns-hijack-reload-warning');
	if (node)
		node.style.display = active ? 'block' : 'none';
}

function retryFirewallReload() {
	/* Retry only the last saved UCI state: if the operator has unsaved edits,
	 * re-committing the live form here would silently apply them too. */
	if (dirty) {
		clearDirty();
		applyHijackState(hijackState, true);
	}
	return saveHijack();
}

/*
 * 轮询只更新只读的端口/规则段信息。用户一旦改动任何控件，enabled / 端口来源 /
 * radio / port 输入框都停止被远程结果覆盖，直到 Apply 或 Cancel。
 */
function applyHijackState(hijack, force) {
	hijack = hijack || {};

	/* Polling passes force=false so unsaved edits are never clobbered;
	 * Apply / Cancel / retry pass force=true to restore the saved state. */
	if (force || !dirty) {
		var box = document.getElementById('oxidns-hijack-enabled');
		if (box)
			box.checked = !!hijack.enabled;

		var mode = (hijack.port_mode === 'manual') ? 'manual' : 'auto';
		var autoBox = document.getElementById('oxidns-hijack-mode-auto');
		var manualBox = document.getElementById('oxidns-hijack-mode-manual');
		if (autoBox)
			autoBox.checked = (mode === 'auto');
		if (manualBox)
			manualBox.checked = (mode === 'manual');

		var input = hijackPortInput();
		if (input) {
			if (document.activeElement !== input) {
				var value = hijack.manual_port;
				if (value == null && hijack.udp_port != null)
					value = hijack.udp_port;
				input.value = (value == null) ? '' : String(value);
			}
			input.disabled = (mode !== 'manual');
		}

		var description = document.getElementById('oxidns-hijack-port-description');
		if (description)
			description.textContent = (mode === 'manual')
				? _('Enter a port number between 1 and 65535.')
				: _('The port is read from config.yaml automatically.');
	}

	setNodeContent(document.getElementById('oxidns-hijack-status-badge'), hijackStatusBadge(hijack));
	setNodeContent(document.getElementById('oxidns-hijack-ports'), hijackPortText(hijack));
	setNodeContent(document.getElementById('oxidns-hijack-sections'), (hijack.sections || []).join(', '));
	setNodeContent(document.getElementById('oxidns-hijack-listener'), listenerBadge(hijack));
	showReloadWarning(reloadFailed(hijack));
}

function refreshHijack() {
	return Promise.resolve(callHijackGet()).then(function(hijack) {
		if (!hijack || hijack.ok === false)
			throw hijack || { code: 'rpc_unavailable' };

		/* 保留最后一次成功状态，失败时不把表单清空 */
		hijackState = hijack;
		if (tabs.isActive(viewRoot))
			applyHijackState(hijackState, false);
	}).catch(function(err) {
		showRefreshError(backendMessage(err, _('Could not refresh DNS hijack status.')));
		throw err;
	});
}

function refreshStatus() {
	return Promise.resolve(callStatus()).then(function(status) {
		if (!status || status.ok === false)
			throw status || { code: 'rpc_unavailable' };

		statusState = status;
		if (tabs.isActive(viewRoot))
			updateHijackControls();
	}).catch(function(err) {
		showRefreshError(backendMessage(err, _('Could not refresh OxiDNS status.')));
		throw err;
	});
}

function refreshAll() {
	/* 不能在未挂载时自行 unregisterPoll：poll.add() 会立即 step 一次，
	 * 而那时 render 还没返回、map 不在 DOM 里，会把轮询自我删除。
	 * 卸载清理由 watchView → runCleanup → addCleanup 负责。 */
	if (!tabs.isActive(viewRoot))
		return Promise.resolve();

	return Promise.all([ refreshStatus(), refreshHijack() ]).then(function() {
		cancelRetry();
		showRefreshError('');
	}).catch(function(err) {
		scheduleRetry();
		console.warn('oxidns hijack refresh:', err);
	});
}

function updateHijackControls() {
	var node = document.getElementById('oxidns-hijack-core-hint');
	if (!node)
		return;

	if (coreInstalled(statusState)) {
		node.style.display = 'none';
		return;
	}

	node.style.display = 'block';
	node.textContent = _('Install the OxiDNS core before DNS hijack can redirect to a local listener.');
}

function cancelChanges() {
	clearDirty();
	applyHijackState(hijackState, true);
	setHijackStatus(_('Unsaved DNS hijack changes discarded.'), false);
}

function saveHijack() {
	var box = document.getElementById('oxidns-hijack-enabled');
	var enabled = !!(box && box.checked);
	var mode = hijackSelectedMode();
	var input = hijackPortInput();
	var port = input ? String(input.value || '').trim() : '';
	var portNumber = 0;

	// 设置本身要合法：manual 下端口必须是 1-65535。后端同样会校验，这里先挡一次。
	if (mode === 'manual') {
		portNumber = parseInt(port, 10);
		if (!/^[0-9]+$/.test(port) || portNumber < 1 || portNumber > 65535) {
			setHijackStatus(_('Enter a port number between 1 and 65535.'), true);
			return Promise.resolve();
		}
	}

	showRefreshError('');
	modal.busy(_('OxiDNS'), _('Applying DNS hijack...'));

	/* RPC list 声明 port 为 number；auto 模式传 0，后端只在 manual 时使用它 */
	return Promise.resolve(callHijackSave(enabled, mode, portNumber)).then(function(result) {
		modal.hide();
		/* A failed fw4 reload is an ok:false response, but UCI was committed:
		 * update the form to the saved state and keep an unmistakable alert
		 * instead of presenting the green "Enabled" success state. */
		if (!result || (result.ok === false && !(result.saved && reloadFailed(result)))) {
			setHijackStatus(backendMessage(result, _('Failed to apply DNS hijack')), true);
			return refreshHijack().catch(function() {});
		}

		hijackState = result;
		applyHijackState(result, true);
		clearDirty();

		if (reloadFailed(result)) {
			setHijackStatus(BACKEND_ERRORS.firewall_reload_failed, true);
			return;
		}
		var listenState = result.enabled && result.listening && result.listening.state;
		if (listenState === 'not_listening') {
			setHijackStatus(_('Hijack rules are active, but OxiDNS is not listening on the target port. LAN DNS resolution may fail until the service is started.'), true);
			return;
		}
		if (listenState === 'partial') {
			setHijackStatus(_('Hijack rules are active, but OxiDNS is listening on only one protocol on the target port. LAN DNS on the other protocol may fail.'), true);
			return;
		}
		setHijackStatus(result.enabled
			? _('DNS hijack enabled. LAN port 53 requests are redirected to OxiDNS.')
			: _('DNS hijack disabled.'), false);
	}).catch(function(err) {
		modal.hide();
		setHijackStatus(backendMessage(err, _('Failed to apply DNS hijack')), true);
		return refreshHijack().catch(function() {});
	});
}

return baseclass.extend({
	load: function() {
		return Promise.all([
			Promise.resolve(callHijackGet()).catch(function(err) {
				console.warn('oxidns hijack load:', err);
				return { ok: false, code: 'rpc_unavailable' };
			}),
			Promise.resolve(callStatus()).catch(function(err) {
				console.warn('oxidns status load:', err);
				return { ok: false, code: 'rpc_unavailable' };
			})
		]).then(function(results) {
			return {
				hijack: results[0] || {},
				status: results[1] || {}
			};
		});
	},

	render: function(data) {
		styles.inject();
		beginRender();
		var hijack = (data && data.hijack) || {};
		var status = (data && data.status) || {};

		hijackState = hijack;
		statusState = status;
		dirty = false;

		addCleanup(stopPolling);

		var map = E('div', { 'class': 'cbi-map' }, [
			E('div', { 'class': 'cbi-section', 'id': 'oxidns-hijack-section' }, [
				E('h3', {}, _('Status')),
				E('div', {
					'id': 'oxidns-hijack-core-hint',
					'class': 'alert-message warning oxidns-section-gap',
					'style': 'display: none;'
				}),
				E('div', {
					'id': 'oxidns-hijack-error',
					'class': 'alert-message error oxidns-section-gap',
					'aria-live': 'polite',
					'style': 'display: none;'
				}),
				E('div', {
					'id': 'oxidns-hijack-dirty',
					'class': 'alert-message warning oxidns-section-gap',
					'aria-live': 'polite',
					'style': 'display: none;'
				}, _('You have unsaved changes. Remote updates are paused until you Apply or Cancel.')),
				E('div', {
					'id': 'oxidns-hijack-reload-warning',
					'class': 'alert-message error oxidns-section-gap',
					'role': 'alert',
					'style': reloadFailed(hijack) ? 'display: block;' : 'display: none;'
				}, [
					E('div', {}, _('Rules were written, but the firewall reload failed. The DNS hijack rules are NOT active yet.')),
					E('button', {
						'id': 'oxidns-hijack-reload-retry',
						'type': 'button',
						'class': 'btn cbi-button cbi-button-positive oxidns-section-gap-sm',
						'click': function(ev) {
							ev.preventDefault();
							return retryFirewallReload();
						}
					}, _('Retry firewall reload'))
				]),
				E('div', { 'class': 'table cbi-section-table' }, [
					renderRow(_('Status'), hijackStatusBadge(hijack), 'oxidns-hijack-status-badge'),
					renderRow(_('DNS listener'), '-', 'oxidns-hijack-listener'),
					renderRow(_('Target ports'), '-', 'oxidns-hijack-ports'),
					renderRow(_('Active firewall sections'), '-', 'oxidns-hijack-sections')
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Configuration')),
				E('div', { 'class': 'oxidns-section-gap-sm' }, [
					E('label', { 'class': 'oxidns-label-block' }, [
						E('input', {
							'id': 'oxidns-hijack-mode-auto',
							'type': 'radio',
							'name': 'oxidns-hijack-port-mode',
							'value': 'auto',
							'checked': (hijack.port_mode === 'manual') ? null : 'checked',
							'style': 'margin-right: .5em;',
							'change': syncHijackPortInput
						}),
						_('Read the port from config.yaml automatically')
					]),
					E('label', { 'style': 'display: block;' }, [
						E('input', {
							'id': 'oxidns-hijack-mode-manual',
							'type': 'radio',
							'name': 'oxidns-hijack-port-mode',
							'value': 'manual',
							'checked': (hijack.port_mode === 'manual') ? 'checked' : null,
							'style': 'margin-right: .5em;',
							'change': syncHijackPortInput
						}),
						_('Use a manual port'),
						' ',
						E('input', {
							'id': 'oxidns-hijack-port',
							'type': 'text',
							'inputmode': 'numeric',
							'placeholder': _('5353'),
							'aria-describedby': 'oxidns-hijack-port-description',
							'value': (hijack.manual_port != null) ? String(hijack.manual_port) : '',
							'disabled': (hijack.port_mode === 'manual') ? null : 'disabled',
							'style': 'width: 6em; margin-left: .4em;',
							'input': markDirty
						})
					]),
					E('div', {
						'id': 'oxidns-hijack-port-description',
						'class': 'cbi-value-description',
						'style': 'margin-top: .35em;'
					}, (hijack.port_mode === 'manual')
						? _('Enter a port number between 1 and 65535.')
						: _('The port is read from config.yaml automatically.'))
				]),
				E('label', { 'style': 'display: block; margin: .5em 0;' }, [
					E('input', {
						'id': 'oxidns-hijack-enabled',
						'type': 'checkbox',
						'checked': hijack.enabled ? 'checked' : null,
						'style': 'margin-right: .5em;',
						'change': markDirty
					}),
					_('Enable DNS hijack')
				]),
				E('div', { 'class': 'cbi-button-row' }, [
					E('button', {
						'id': 'oxidns-hijack-apply',
						'type': 'button',
						'class': 'btn cbi-button cbi-button-positive',
						'click': function(ev) {
							ev.preventDefault();
							return saveHijack();
						}
					}, _('Apply')),
					' ',
					E('button', {
						'id': 'oxidns-hijack-cancel',
						'type': 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							ev.preventDefault();
							return cancelChanges();
						}
					}, _('Cancel'))
				]),
				E('div', {
					'id': 'oxidns-hijack-status',
					'aria-live': 'polite',
					'style': 'margin-top: 1em;'
				})
			])
		]);

		watchView(map);

		/* LuCI 在 render 返回后才插入 DOM，而 poll.add() 会立即 step 一次；
		 * 注册轮询和首帧回填都推迟到挂载之后。切到别的子标签时停掉，
		 * 再切回来时由 cbi-tab-active 恢复。 */
		window.setTimeout(function() {
			if (!tabs.isActive(viewRoot))
				return;

			var unwatch = tabs.watchActivation(viewRoot, startPolling, stopPolling);
			addCleanup(unwatch);
			updateHijackControls();
			applyHijackState(hijackState, false);
			startPolling();
		}, 0);

		return styles.scope(map);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
