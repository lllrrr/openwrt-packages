'use strict';
'require baseclass';
'require rpc';
'require ui';
'require view.oxidns.modal as modal';
'require view.oxidns.styles as styles';

var callSettingsRead = rpc.declare({
	object: 'luci.oxidns',
	method: 'settings_read',
	expect: {}
});

var callSettingsSave = rpc.declare({
	object: 'luci.oxidns',
	method: 'settings_save',
	params: [
		'core_repository',
		'core_bundle',
		'config_path',
		'working_dir',
		'download_proxy',
		'github_token',
		'clear_download_proxy',
		'clear_github_token',
		'log_syslog',
		'persist_core',
		'allow_core_upload'
	],
	expect: {}
});

var callServiceRestart = rpc.declare({
	object: 'luci.oxidns',
	method: 'service_restart',
	expect: {}
});

var callCredentialsStatus = rpc.declare({
	object: 'luci.oxidns',
	method: 'credentials_status',
	expect: {}
});

var callCredentialsGenerate = rpc.declare({
	object: 'luci.oxidns',
	method: 'credentials_generate',
	expect: {}
});

var callCredentialsSet = rpc.declare({
	object: 'luci.oxidns',
	method: 'credentials_set',
	params: ['username', 'password'],
	expect: {}
});

var callCredentialsReveal = rpc.declare({
	object: 'luci.oxidns',
	method: 'credentials_reveal',
	expect: {}
});

var callCredentialsRotate = rpc.declare({
	object: 'luci.oxidns',
	method: 'credentials_rotate',
	expect: {}
});

var BACKEND_ERRORS = {
	invalid_core_repository: _('The core repository must use the owner/repository format.'),
	invalid_core_bundle: _('The core bundle must be full, standard or minimal.'),
	invalid_config_path: _('The configuration path is invalid.'),
	invalid_working_dir: _('The working directory is invalid.'),
	invalid_log_syslog: _('The system log setting is invalid.'),
	invalid_persist_core: _('The persistent storage setting is invalid.'),
	invalid_allow_core_upload: _('The core upload setting is invalid.'),
	settings_save_failed: _('Failed to save settings.'),
	core_not_installed: _('Install the OxiDNS core before restarting the service.'),
	service_unavailable: _('The OxiDNS init script is not available.'),
	service_failed: _('Failed to restart the OxiDNS service.'),
	invalid_credentials: _('The username or password does not meet the requirements.'),
	credentials_write_failed: _('Failed to write the credential file.'),
	credentials_rotate_failed: _('Failed to rotate the WebUI credentials.'),
	credentials_missing: _('No credential file is configured.'),
	random_failed: _('Could not generate credentials.'),
	rpc_unavailable: _('The LuCI backend is unavailable.')
};

function field(id) {
	var node = document.getElementById(id);
	return node ? node.value : '';
}

function checked(id) {
	var node = document.getElementById(id);
	return !!(node && node.checked);
}

/* 查看类弹窗只展示值，不伪装成可编辑输入框。纯文本 + 复制按钮既保留了
 * 选中复制的能力，也不会让人误以为修改后会写回后端。 */
function readOnlyValue(value) {
	return E('span', {
		'class': 'oxidns-readonly-value',
		'title': value || ''
	}, value || '');
}

function copyText(value) {
	if (navigator.clipboard && navigator.clipboard.writeText)
		return navigator.clipboard.writeText(value || '');

	/* 路由器管理页通常是 HTTP，Clipboard API 不可用，退回 execCommand。 */
	var input = document.createElement('textarea');
	input.value = value || '';
	input.setAttribute('readonly', 'readonly');
	input.style.position = 'fixed';
	input.style.opacity = '0';
	document.body.appendChild(input);
	input.select();
	try {
		document.execCommand('copy');
	}
	catch (e) {
		/* 浏览器禁用复制时静默失败：值本身仍可选中手抄。 */
	}
	document.body.removeChild(input);
	return Promise.resolve();
}

function copyValueButton(value) {
	return E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral oxidns-copy-button',
		'title': _('Copy'),
		'aria-label': _('Copy'),
		'click': function(ev) {
			ev.preventDefault();
			copyText(value);
		}
	}, _('Copy'));
}

function readOnlyRow(value) {
	return E('div', { 'class': 'oxidns-readonly-row' }, [
		readOnlyValue(value),
		copyValueButton(value)
	]);
}

function row(label, input) {
	return E('div', { 'class': 'tr' }, [
		E('div', { 'class': 'td left oxidns-field-label' }, label),
		E('div', { 'class': 'td left' }, input)
	]);
}

function textInput(id, value, password, placeholder) {
	/* 原生控件是二选一：密码框只挂 cbi-input-password，普通输入框只挂
	 * cbi-input-text。两个类同时存在时主题按先后顺序取值，看着没事，但已经
	 * 不是"和 LuCI 一样"的 DOM 了。 */
	return E('input', {
		'id': id,
		'class': password ? 'cbi-input-password' : 'cbi-input-text',
		'type': password ? 'password' : 'text',
		'value': value || '',
		'placeholder': placeholder || null
	});
}

/* 与 LuCI 自带密码控件（ui.Textfield 传 password:true）一致的 DOM：
 * 输入框是 cbi-input-password（星号显示），显示/隐藏按钮作为 .control-group
 * 的第二个子节点紧随其后，主题的 `.control-group > input + :not(input)`
 * 规则会把它贴到输入框右边缘。自己另造一套按钮会脱离主题的尺寸和边框规则，
 * 出现在框外或换行。 */
function revealPasswordButton(input) {
	return E('button', {
		'type': 'button',
		'class': 'cbi-button cbi-button-neutral',
		'title': _('Reveal/hide password'),
		'aria-label': _('Reveal/hide password'),
		'aria-pressed': 'false',
		'click': function(ev) {
			ev.preventDefault();
			var masked = (input.type === 'password');
			input.type = masked ? 'text' : 'password';
			this.setAttribute('aria-pressed', masked ? 'true' : 'false');
			input.focus();
		}
	}, '∗');
}

function passwordField(input) {
	input.type = 'password';

	/* 调用方常常先按普通输入框建好节点（class 是 cbi-input-text），这里做一次
	 * 归一化：换掉而不是叠加，保持和 ui.Textfield(password:true) 一致的单一类名。 */
	if (input.classList) {
		input.classList.remove('cbi-input-text');
		input.classList.add('cbi-input-password');
	}

	return E('div', { 'class': 'control-group' }, [ input, revealPasswordButton(input) ]);
}

function option(value, label, selected) {
	return E('option', {
		'value': value,
		'selected': selected ? 'selected' : null
	}, label || value);
}

function bundleSelect(id, value) {
	var selected = value || 'full';
	return E('select', { 'id': id, 'class': 'cbi-input-select' }, [
		/* 选项文案必须可翻译 */
		option('full', _('full'), selected === 'full'),
		option('standard', _('standard'), selected === 'standard'),
		option('minimal', _('minimal'), selected === 'minimal')
	]);
}

function setStatus(message, danger) {
	var node = document.getElementById('oxidns-settings-status');
	if (!node)
		return;
	node.textContent = message || '';
	node.className = danger ? 'alert-message error' : 'alert-message info';
}

function setDescription(id, message) {
	var node = document.getElementById(id);
	if (node)
		node.textContent = message || '';
}

function setClearOptionVisible(id, visible) {
	var row = document.getElementById('%s-row'.format(id));
	var input = document.getElementById(id);

	if (row)
		row.style.display = visible ? 'block' : 'none';
	if (input)
		input.checked = false;
}

function clearOption(id, label, enabled) {
	return E('label', {
		'id': '%s-row'.format(id),
		'class': 'oxidns-field-hint',
		'style': 'display: %s;'.format(enabled ? 'block' : 'none')
	}, [
		E('input', {
			'id': id,
			'type': 'checkbox',
			'class': 'oxidns-inline-gap'
		}),
		label
	]);
}

function secretSettingInput(input, descriptionId, description, clearId, clearLabel, clearEnabled) {
	return E('div', {}, [
		passwordField(input),
		E('div', {
			'id': descriptionId,
			'class': 'cbi-value-description'
		}, description),
		clearOption(clearId, clearLabel, clearEnabled)
	]);
}

function proxyDescription() {
	return _('Format: http://host:port, https://host:port, socks5://host:port, or socks5h://host:port. Use http://user:pass@host:port when authentication is required.');
}

function backendMessage(err, fallback) {
	var code = err && err.code;
	if (code && BACKEND_ERRORS[code])
		return BACKEND_ERRORS[code];
	return fallback || _('Operation failed');
}

/* 下载代理可以写成 http://user:pass@host:port，且保存后永不回显，所以输入框
 * 一律按密码处理（星号），显示按钮由 passwordField 紧随其后提供。 */
function proxyInput(configured) {
	return textInput('oxidns-setting-download-proxy', '', true,
		configured
			? _('A proxy is currently configured. Enter a new value to replace it.')
			: _('Example: http://127.0.0.1:7890'));
}

function updateProxyInput(configured) {
	var proxy = document.getElementById('oxidns-setting-download-proxy');
	if (!proxy)
		return;

	/* 只刷新占位与内容；掩码状态由 passwordField 决定，这里不要改回 text。 */
	proxy.value = '';
	proxy.placeholder = configured
		? _('A proxy is currently configured. Enter a new value to replace it.')
		: _('Example: http://127.0.0.1:7890');
}

function saveSettings() {
	var payload = {
		core_repository: field('oxidns-setting-core-repository') || 'svenshi/oxidns',
		core_bundle: field('oxidns-setting-core-bundle') || 'full',
		config_path: field('oxidns-setting-config-path') || '/etc/oxidns/config.yaml',
		working_dir: field('oxidns-setting-working-dir') || '/var/lib/oxidns',
		download_proxy: field('oxidns-setting-download-proxy'),
		github_token: field('oxidns-setting-github-token'),
		clear_download_proxy: checked('oxidns-setting-clear-download-proxy'),
		clear_github_token: checked('oxidns-setting-clear-github-token'),
		log_syslog: checked('oxidns-setting-log-syslog') ? '1' : '0',
		persist_core: checked('oxidns-setting-persist-core') ? '1' : '0',
		allow_core_upload: checked('oxidns-setting-allow-core-upload') ? '1' : '0'
	};

	modal.busy(_('OxiDNS'), _('Saving settings...'));

	return Promise.resolve(callSettingsSave(
		payload.core_repository,
		payload.core_bundle,
		payload.config_path,
		payload.working_dir,
		payload.download_proxy,
		payload.github_token,
		payload.clear_download_proxy,
		payload.clear_github_token,
		payload.log_syslog,
		payload.persist_core,
		payload.allow_core_upload
	)).then(function(result) {
		modal.hide();
		if (!result || result.ok === false) {
			setStatus(backendMessage(result, _('Failed to save settings')), true);
			return;
		}
		/* UCI-only writes do not change the running procd instance. Show a
		 * restart action whenever runtime-sensitive values changed. */
		var needsRestart = result.restart_required === true;
		var applyBtn = document.getElementById('oxidns-settings-restart');
		if (applyBtn)
			applyBtn.style.display = needsRestart ? 'inline-block' : 'none';
		setStatus(needsRestart
			? _('Settings saved. Restart OxiDNS to apply the changed config path, working directory or log setting.')
			: _('Settings saved.'), false);
		var logSyslog = document.getElementById('oxidns-setting-log-syslog');
		if (logSyslog)
			logSyslog.checked = result.log_syslog !== false;
		var persistCore = document.getElementById('oxidns-setting-persist-core');
		if (persistCore)
			persistCore.checked = result.persist_core !== false;
		var allowUpload = document.getElementById('oxidns-setting-allow-core-upload');
		if (allowUpload)
			allowUpload.checked = result.allow_core_upload === true;

		updateProxyInput(!!result.download_proxy_set);
		var token = document.getElementById('oxidns-setting-github-token');
		if (token)
			token.value = '';
		var clearProxy = document.getElementById('oxidns-setting-clear-download-proxy');
		if (clearProxy)
			clearProxy.checked = false;
		var clearToken = document.getElementById('oxidns-setting-clear-github-token');
		if (clearToken)
			clearToken.checked = false;
		setClearOptionVisible('oxidns-setting-clear-download-proxy', result.download_proxy_set);
		setClearOptionVisible('oxidns-setting-clear-github-token', result.github_token_set);
		setDescription('oxidns-setting-download-proxy-description',
			proxyDescription());
		setDescription('oxidns-setting-github-token-description',
			result.github_token_set ? _('A token is currently configured. Enter a new value to replace it.') : _('Optional. The token is never shown after saving.'));
	}).catch(function(err) {
		modal.hide();
		setStatus(backendMessage(err, _('Failed to save settings')), true);
	});
}

function restartSettings() {
	modal.busy(_('OxiDNS'), _('Restarting OxiDNS...'));
	return Promise.resolve(callServiceRestart()).then(function(result) {
		modal.hide();
		if (!result || result.ok === false) {
			setStatus(backendMessage(result, _('Failed to restart the OxiDNS service.')), true);
			return;
		}
		var applyBtn = document.getElementById('oxidns-settings-restart');
		if (applyBtn)
			applyBtn.style.display = 'none';
		setStatus(_('OxiDNS restarted; the new settings are now active.'), false);
	}).catch(function(err) {
		modal.hide();
		setStatus(backendMessage(err, _('Failed to restart the OxiDNS service.')), true);
	});
}

function credentialNode(id) {
	return document.getElementById(id);
}

function applyCredentialStatus(result) {
	if (!result || result.ok === false)
		return;
	var configured = credentialNode('oxidns-cred-configured');
	if (configured)
		configured.textContent = result.configured
			? _('Credentials are configured') : _('No credentials configured');
	var user = credentialNode('oxidns-cred-user');
	if (user)
		user.textContent = result.user_masked || '';
	var source = credentialNode('oxidns-cred-source');
	if (source)
		source.textContent = result.source === 'file' ? _('Root-only file')
			: _('Not set');
	var path = credentialNode('oxidns-cred-path');
	if (path)
		path.textContent = result.auth_file || '';
	var warning = credentialNode('oxidns-cred-warning');
	if (warning) {
		var messages = [];
		if (result.file_present && !result.file_safe)
			messages.push(_('The credential file has unsafe permissions. It was ignored.'));
		if (result.file_incomplete)
			messages.push(_('The credential file is incomplete; save a new username and password.'));
		if (result.core_restart === 'failed')
			messages.push(_('The credential file was updated, but the OxiDNS service could not be restarted; restart it manually.'));
		else if (result.core_restart === 'restarted')
			messages.push(_('The OxiDNS core was restarted to apply the credentials.'));
		if (result.expose_warning)
			messages.push(_('The API listens outside loopback without TLS. Basic Auth sends credentials as Base64.'));
		warning.textContent = messages.join(' ');
		warning.style.display = messages.length ? 'block' : 'none';
	}
	var rotate = credentialNode('oxidns-cred-rotate');
	if (rotate)
		rotate.disabled = !result.configured;
}

function setCredentialStatus(message, danger) {
	var node = credentialNode('oxidns-credentials-status');
	if (!node)
		return;
	node.textContent = message || '';
	node.className = danger ? 'alert-message error' : 'alert-message info';
}

function showCredentialModal(title, content, options) {
	modal.show(title, content, options);
}

function generateCredentials() {
	return Promise.resolve(callCredentialsGenerate()).then(function(result) {
		if (!result || result.ok === false) {
			setCredentialStatus(backendMessage(result, _('Could not generate credentials.')), true);
			return;
		}
		var savedOk = false;
		showCredentialModal(_('Save these credentials now'), [
			E('p', {}, _('They are shown once. Copy them before closing this dialog.')),
			row(_('Username'), E('input', {
				'id': 'oxidns-generated-user',
				'class': 'cbi-input-text',
				'value': result.username || ''
			})),
			row(_('Password'), passwordField(E('input', {
				'id': 'oxidns-generated-password',
				'class': 'cbi-input-text',
				'value': result.password || ''
			}))),
			E('div', { 'id': 'oxidns-generated-copy-status', 'role': 'status', 'aria-live': 'polite', 'class': 'cbi-section-descr' }),
			E('div', { 'class': 'cbi-button-row' }, [
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'click': function(ev) { ev.preventDefault(); modal.hide(); }
				}, _('Cancel')),
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'click': function(ev) {
						ev.preventDefault();
						var note = document.getElementById('oxidns-generated-copy-status');
						function report(ok) {
							if (note)
								note.textContent = ok ? _('Copied to clipboard.') : _('Copy failed; select the values manually.');
						}
						var text = (result.username || '') + '\n' + (result.password || '');
						if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
							navigator.clipboard.writeText(text).then(function() { report(true); }, function() { report(false); });
						} else {
							report(false);
						}
					}
				}, _('Copy credentials')),
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-positive',
					'click': function(ev) {
						ev.preventDefault();
						return Promise.resolve(callCredentialsSet(
							field('oxidns-generated-user'),
							field('oxidns-generated-password')
						)).then(function(saved) {
							if (!saved || saved.ok === false) {
								modal.hide();
								setCredentialStatus(backendMessage(saved, _('Failed to write the credential file.')), true);
								return;
							}
							savedOk = true;
							modal.hide();
							setCredentialStatus(_('Credentials saved.'), false);
							applyCredentialStatus(saved);
						}).catch(function(err) {
							modal.hide();
							setCredentialStatus(backendMessage(err, _('Failed to write the credential file.')), true);
						});
					}
				}, _('Save credentials'))
			])
		], {
			'onDismiss': function() {
				if (!savedOk) {
					setCredentialStatus(_('Generated credentials were discarded without saving. Generate new credentials.'), true);
				}
			}
		});
	}).catch(function(err) {
		setCredentialStatus(backendMessage(err, _('Could not generate credentials.')), true);
	});
}

function revealCredentials() {
	return Promise.resolve(callCredentialsReveal()).then(function(result) {
		if (!result || result.ok === false) {
			setCredentialStatus(backendMessage(result, _('Failed to read credentials')), true);
			return;
		}
		showCredentialModal(_('Current credentials'), [
			E('p', {}, _('Values below are read-only. Copy them before closing this dialog.')),
			row(_('Username'), readOnlyRow(result.username || '')),
			row(_('Password'), readOnlyRow(result.password || '')),
			E('div', { 'class': 'cbi-button-row' }, [
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'click': function(ev) { ev.preventDefault(); modal.hide(); }
				}, _('Close'))
			])
		]);
	}).catch(function(err) {
		setCredentialStatus(backendMessage(err, _('Failed to read credentials')), true);
	});
}

function rotateCredentials() {
	return modal.confirm(_('OxiDNS'),
		_('Generate a new username and password for the built-in WebUI? The current pair stops working immediately.'),
		{ 'destructive': true }).then(function(ok) {
		if (!ok)
			return;

		return Promise.resolve(callCredentialsRotate()).then(function(result) {
			if (!result || result.ok === false) {
				setCredentialStatus(backendMessage(result, _('Failed to rotate the WebUI credentials.')), true);
				return;
			}
			setCredentialStatus(_('WebUI credentials rotated.'), false);
			applyCredentialStatus(result);
			return revealCredentials();
		}).catch(function(err) {
			setCredentialStatus(backendMessage(err, _('Failed to rotate the WebUI credentials.')), true);
		});
	});
}

return baseclass.extend({
	load: function() {
		return Promise.all([
			Promise.resolve(callSettingsRead()).catch(function(err) {
				console.warn('oxidns settings load:', err);
				return { ok: false, code: 'rpc_unavailable' };
			}),
			Promise.resolve(callCredentialsStatus()).catch(function(err) {
				console.warn('oxidns credentials load:', err);
				return { ok: false, code: 'rpc_unavailable' };
			})
		]).then(function(results) {
			return { settings: results[0], credentials: results[1] };
		});
	},

	render: function(data) {
		styles.inject();
		data = data || {};
		var settings = data.settings || data;
		var credentials = data.credentials || {};

		return styles.scope(E('div', { 'class': 'cbi-map' }, [
			E('h3', { 'id': 'api-credentials' }, _('WebUI credentials')),
			E('div', { 'class': 'cbi-map-descr' },
				_('These Basic Auth credentials protect the built-in OxiDNS WebUI and its management API. They are kept in a root-only file, never in UCI. The LuCI login password is managed by OpenWrt.')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'table cbi-section-table' }, [
					row(_('Status'), E('div', {
						'id': 'oxidns-cred-configured',
						'aria-live': 'polite'
					}, credentials.configured ? _('Credentials are configured') : _('No credentials configured'))),
					row(_('Storage'), E('div', {}, [
						E('div', { 'id': 'oxidns-cred-source' },
							credentials.source === 'file' ? _('Root-only file') : _('Not set')),
						E('div', { 'id': 'oxidns-cred-path', 'class': 'cbi-value-description' }, credentials.auth_file || '')
					])),
					row(_('Username'), E('div', {
						'id': 'oxidns-cred-user',
						'class': 'cbi-value-description'
					}, credentials.user_masked || '')),
				]),
				E('div', {
					'id': 'oxidns-cred-warning',
					'class': 'alert-message warning oxidns-status',
					'aria-live': 'polite',
					'style': 'display: none;'
				}),
				E('div', { 'class': 'cbi-button-row' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-positive',
						'click': function(ev) { ev.preventDefault(); return generateCredentials(); }
					}, _('Generate credentials')),
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) { ev.preventDefault(); return revealCredentials(); }
					}, _('View credentials')),
					E('button', {
						'id': 'oxidns-cred-rotate',
						'type': 'button',
						'class': 'btn cbi-button cbi-button-negative',
						'disabled': credentials.configured ? null : 'disabled',
						'click': function(ev) { ev.preventDefault(); return rotateCredentials(); }
					}, _('Rotate credentials'))
				]),
				E('div', {
					'id': 'oxidns-credentials-status',
					'aria-live': 'polite',
					'class': 'oxidns-status'
				})
			]),
			E('h3', {}, _('Settings')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'table cbi-section-table' }, [
					row(_('Core repository'), textInput('oxidns-setting-core-repository', settings.core_repository || 'svenshi/oxidns')),
					row(_('Core bundle'), bundleSelect('oxidns-setting-core-bundle', settings.core_bundle || 'full')),
					row(_('Config path'), textInput('oxidns-setting-config-path', settings.config_path || '/etc/oxidns/config.yaml')),
					row(_('Working directory'), textInput('oxidns-setting-working-dir', settings.working_dir || '/var/lib/oxidns')),
					row(_('Persist core across upgrades'), E('div', {}, [
						E('input', {
							'id': 'oxidns-setting-persist-core',
							'type': 'checkbox',
							'checked': settings.persist_core !== false ? 'checked' : null
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('Store the core binary and webui under /etc/oxidns/core, which is kept during firmware upgrades. Requires enough free space on the overlay partition.'))
					])),
					row(_('Allow manually uploaded cores'), E('div', {}, [
						E('input', {
							'id': 'oxidns-setting-allow-core-upload',
							'type': 'checkbox',
							'checked': settings.allow_core_upload === true ? 'checked' : null
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('Disabled by default. Enabling it permits installing an uploaded core archive; the upload permission is also controlled by the separate luci-app-oxidns-core-upload ACL group. Only enable it for trusted administrators.'))
					])),
					row(_('Write to system log'), E('div', {}, [
						E('input', {
							'id': 'oxidns-setting-log-syslog',
							'type': 'checkbox',
							'checked': settings.log_syslog !== false ? 'checked' : null
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('When disabled, the LuCI log page no longer shows new runtime logs. Restart OxiDNS after changing this setting.'))
					])),
					row(_('Download proxy'), secretSettingInput(
						proxyInput(!!settings.download_proxy_set),
						'oxidns-setting-download-proxy-description',
						proxyDescription(),
						'oxidns-setting-clear-download-proxy',
						_('Clear configured download proxy'),
						settings.download_proxy_set)),
					row(_('GitHub token'), secretSettingInput(
						textInput('oxidns-setting-github-token', '', true,
							settings.github_token_set ? _('A token is currently configured. Enter a new value to replace it.') : null),
						'oxidns-setting-github-token-description',
						settings.github_token_set ? _('A token is currently configured. Enter a new value to replace it.') : _('Optional. The token is never shown after saving.'),
						'oxidns-setting-clear-github-token',
						_('Clear configured GitHub token'),
						settings.github_token_set))
				]),
				E('div', { 'class': 'cbi-button-row' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-positive',
						'click': function(ev) {
							ev.preventDefault();
							return saveSettings();
						}
					}, _('Save Settings')),
					E('button', {
						'id': 'oxidns-settings-restart',
						'type': 'button',
						'class': 'btn cbi-button cbi-button-positive',
						'style': 'display: none;',
						'click': function(ev) {
							ev.preventDefault();
							return restartSettings();
						}
					}, _('Restart to apply'))
				]),
				E('div', {
					'id': 'oxidns-settings-status',
					'aria-live': 'polite',
					'class': 'oxidns-status'
				})
			])
		]));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
