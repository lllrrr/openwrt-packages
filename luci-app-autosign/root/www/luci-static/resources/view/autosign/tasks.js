'use strict';
'require view';
'require form';
'require fs';
'require ui';
'require uci';

// 拆分 cURL 命令行参数，兼容 bash / cmd / PowerShell 换行符
function tokenizeArgs(cmdStr) {
	var tokens = [];
	var current = '';
	var inSingle = false;
	var inDouble = false;
	var escaped = false;

	var cleaned = cmdStr.replace(/\\[\r\n]+/g, ' ')
	                    .replace(/\^[\r\n]+/g, ' ')
	                    .replace(/`[\r\n]+/g, ' ');

	for (var i = 0; i < cleaned.length; i++) {
		var ch = cleaned[i];

		if (escaped) {
			current += ch;
			escaped = false;
			continue;
		}

		if (ch === '\\' && !inSingle) {
			escaped = true;
			continue;
		}

		if (ch === "'" && !inDouble) {
			inSingle = !inSingle;
			continue;
		}

		if (ch === '"' && !inSingle) {
			inDouble = !inDouble;
			continue;
		}

		if ((ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') && !inSingle && !inDouble) {
			if (current.length > 0) {
				tokens.push(current);
				current = '';
			}
			continue;
		}

		current += ch;
	}

	if (current.length > 0) {
		tokens.push(current);
	}

	return tokens;
}

function parseRawHttp(rawText) {
	var trimmed = rawText.trim();
	var firstLineEnd = trimmed.indexOf('\n');
	if (firstLineEnd === -1) return null;

	var firstLine = trimmed.substring(0, firstLineEnd).trim();
	var reqLineMatch = firstLine.match(/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+([^\s]+)\s+HTTP\/[0-9.]+/i);
	if (!reqLineMatch) return null;

	var method = reqLineMatch[1].toUpperCase();
	var reqPath = reqLineMatch[2];

	var rest = trimmed.substring(firstLineEnd + 1);
	var parts = rest.split(/\r?\n\r?\n/);
	var headerBlock = parts[0] || '';
	var bodyBlock = parts.length > 1 ? parts.slice(1).join('\n\n').trim() : '';

	var headers = [];
	var cookie = '';
	var host = '';

	var headerLines = headerBlock.split(/\r?\n/);
	for (var i = 0; i < headerLines.length; i++) {
		var line = headerLines[i].trim();
		if (!line) continue;
		var colonIdx = line.indexOf(':');
		if (colonIdx <= 0) continue;

		var hName = line.substring(0, colonIdx).trim();
		var hVal = line.substring(colonIdx + 1).trim();
		var lowerH = hName.toLowerCase();

		if (lowerH === 'host') {
			host = hVal;
		} else if (lowerH === 'cookie') {
			cookie = hVal;
		} else if (lowerH === 'content-length' || lowerH === 'authority' || lowerH === ':authority') {
			continue;
		} else {
			headers.push(hName + ': ' + hVal);
		}
	}

	var fullUrl = reqPath;
	if (!reqPath.startsWith('http://') && !reqPath.startsWith('https://')) {
		fullUrl = 'https://' + (host ? host : 'example.com') + reqPath;
	}

	return {
		method: method,
		url: fullUrl,
		headers: headers,
		cookie: cookie,
		data: bodyBlock
	};
}

function parseCurl(rawText) {
	var raw = rawText.trim();

	var httpRes = parseRawHttp(raw);
	if (httpRes) {
		return httpRes;
	}

	var curlIdx = raw.indexOf('curl');
	if (curlIdx !== -1) {
		raw = raw.substring(curlIdx);
	}

	var tokens = tokenizeArgs(raw);
	var method = '';
	var url = '';
	var headers = [];
	var cookie = '';
	var data = '';

	function handleHeaderToken(hStr) {
		if (!hStr) return;
		var colonIdx = hStr.indexOf(':');
		if (colonIdx <= 0) return;
		var name = hStr.substring(0, colonIdx).trim();
		var val = hStr.substring(colonIdx + 1).trim();
		var lower = name.toLowerCase();

		if (lower.startsWith(':') || lower === 'content-length' || lower === 'authority' || lower === 'host') {
			return;
		}

		if (lower === 'cookie') {
			cookie = val;
		} else {
			headers.push(name + ': ' + val);
		}
	}

	for (var i = 0; i < tokens.length; i++) {
		var tok = tokens[i];
		if (tok === 'curl' || tok === 'curl.exe') continue;

		if (tok === '-X' || tok === '--request') {
			if (i + 1 < tokens.length) {
				method = tokens[++i].toUpperCase();
			}
			continue;
		}
		if (tok.startsWith('-X') && tok.length > 2) {
			method = tok.substring(2).toUpperCase();
			continue;
		}

		if (tok === '-H' || tok === '--header') {
			if (i + 1 < tokens.length) {
				handleHeaderToken(tokens[++i]);
			}
			continue;
		}
		if (tok.startsWith('-H') && tok.length > 2) {
			handleHeaderToken(tok.substring(2));
			continue;
		}

		if (tok === '-b' || tok === '--cookie') {
			if (i + 1 < tokens.length) {
				cookie = tokens[++i];
			}
			continue;
		}
		if (tok.startsWith('-b') && tok.length > 2) {
			cookie = tok.substring(2);
			continue;
		}

		if (tok === '-d' || tok === '--data' || tok === '--data-raw' || tok === '--data-binary' || tok === '--data-ascii' || tok === '--data-urlencode') {
			if (i + 1 < tokens.length) {
				var d = tokens[++i];
				data = data ? (data + '&' + d) : d;
			}
			continue;
		}
		if (tok.startsWith('-d') && tok.length > 2) {
			var d2 = tok.substring(2);
			data = data ? (data + '&' + d2) : d2;
			continue;
		}

		if (tok === '--url') {
			if (i + 1 < tokens.length) {
				url = tokens[++i];
			}
			continue;
		}

		if (tok === '--compressed' || tok === '-k' || tok === '--insecure' || tok === '-s' || tok === '--silent' || tok === '-L' || tok === '--location' || tok === '-i' || tok === '-v') {
			continue;
		}

		if (!tok.startsWith('-')) {
			if (!url && (tok.startsWith('http://') || tok.startsWith('https://') || tok.indexOf('.') !== -1)) {
				url = tok;
			}
		}
	}

	if (!method) {
		method = data ? 'POST' : 'GET';
	}

	if (url && !url.startsWith('http://') && !url.startsWith('https://')) {
		url = 'https://' + url;
	}

	return {
		method: method,
		url: url,
		headers: headers,
		cookie: cookie,
		data: data
	};
}

function suggestTaskName(urlStr) {
	if (!urlStr) return '导入任务';
	try {
		var u = new URL(urlStr);
		var host = u.hostname.toLowerCase();
		if (host.indexOf('baidu.com') !== -1 || host.indexOf('tieba') !== -1) return '百度贴吧签到';
		if (host.indexOf('bilibili.com') !== -1) return '哔哩哔哩签到';
		if (host.indexOf('jd.com') !== -1) return '京东签到';
		if (host.indexOf('aliyun.com') !== -1) return '阿里云盘签到';
		if (host.indexOf('v2ex.com') !== -1) return 'V2EX 签到';
		if (host.indexOf('smzdm.com') !== -1) return '什么值得买签到';
		if (host.indexOf('glados') !== -1) return 'GLaDOS 签到';
		if (host.indexOf('qq.com') !== -1 || host.indexOf('tencent.com') !== -1) return '腾讯签到';
		if (host.indexOf('163.com') !== -1) return '网易签到';
		if (host.indexOf('weibo.com') !== -1) return '微博签到';
		if (host.indexOf('zhihu.com') !== -1) return '知乎签到';
		if (host.indexOf('github.com') !== -1) return 'GitHub 任务';

		var parts = host.split('.');
		if (parts.length >= 2) {
			return parts[parts.length - 2] + ' 签到';
		}
		return host + ' 签到';
	} catch (e) {
		return '导入任务';
	}
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('autosign'),
			fs.read('/var/log/autosign.log').catch(function() { return ''; })
		]);
	},

	render: function(data) {
		var initial_log = data[1] || '暂无日志。';

		var m = new form.Map('autosign', _('定时签到'),
			_('按设定时间自动执行 HTTP 请求或本地脚本任务，支持独立定时与结果推送。'));

		// 基本设置
		var s_gen = m.section(form.NamedSection, 'global', 'autosign', _('基本设置'));
		s_gen.anonymous = true;
		s_gen.addremove = false;

		var o;

		o = s_gen.option(form.Flag, 'enabled', _('启用'), _('开启后将已启用的任务写入 cron 定时执行。'));
		o.rmempty = false;

		o = s_gen.option(form.Value, 'random_delay', _('随机延迟 (秒)'), _('到点后随机等待 0 ~ N 秒再执行，填 0 表示不延迟。'));
		o.datatype = 'range(0, 3600)';
		o.placeholder = '0';
		o.default = '0';

		o = s_gen.option(form.Value, 'retry_count', _('失败重试次数'), _('HTTP 请求失败时的最大尝试次数。'));
		o.datatype = 'range(1, 10)';
		o.placeholder = '3';
		o.default = '3';

		o = s_gen.option(form.Value, 'retry_interval', _('重试间隔 (秒)'), _('两次重试之间的等待时间。'));
		o.datatype = 'range(1, 600)';
		o.placeholder = '60';
		o.default = '60';

		// 任务列表
		var s_tasks = m.section(form.GridSection, 'task', _('任务列表'), _('每个任务可以单独设置每天的执行时间，点击编辑可配置请求参数或脚本。'));
		s_tasks.addremove = true;
		s_tasks.anonymous = true;
		s_tasks.sortable = true;

		var showImportModal = function() {
			var textarea = E('textarea', {
				'class': 'cbi-input-textarea',
				'style': 'width: 100%; min-height: 140px; font-family: monospace; font-size: 12px; line-height: 1.4; padding: 8px; box-sizing: border-box; resize: vertical;',
				'placeholder': "粘贴浏览器复制的 cURL 命令或原始 HTTP 报文，例如：\n\ncurl 'https://example.com/api/sign' \\\n  -H 'Cookie: session=xxxx' \\\n  --data-raw 'action=sign'"
			});

			var inputName = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width: 100%;',
				'placeholder': _('留空则按域名自动命名')
			});

			var selectHour = E('select', {
				'class': 'cbi-input-select',
				'style': 'width: 100px; margin-right: 8px;'
			});
			for (var h = 0; h < 24; h++) {
				var hStr = (h < 10 ? '0' : '') + h;
				var opt = E('option', { 'value': hStr }, [ hStr + ' 点' ]);
				if (hStr === '08') opt.selected = true;
				selectHour.appendChild(opt);
			}

			var selectMinute = E('select', {
				'class': 'cbi-input-select',
				'style': 'width: 100px;'
			});
			for (var mIdx = 0; mIdx < 60; mIdx++) {
				var mStr = (mIdx < 10 ? '0' : '') + mIdx;
				var optM = E('option', { 'value': mStr }, [ mStr + ' 分' ]);
				if (mStr === '30') optM.selected = true;
				selectMinute.appendChild(optM);
			}

			var previewCard = E('div', {
				'style': 'margin-top: 12px; padding: 10px 12px; background: rgba(125, 125, 125, 0.08); border: 1px solid rgba(125, 125, 125, 0.25); border-radius: 4px; font-size: 13px; line-height: 1.6;'
			}, [
				E('div', { 'style': 'color: #888;' }, [
					_('粘贴内容后将在此显示解析结果。')
				])
			]);

			var btnSubmit = E('button', {
				'class': 'cbi-button cbi-button-action',
				'disabled': true,
				'style': 'margin-left: 8px;'
			}, [ _('添加任务') ]);

			var btnCancel = E('button', {
				'class': 'cbi-button cbi-button-neutral',
				'click': function(ev) {
					ev.preventDefault();
					ui.hideModal();
				}
			}, [ _('取消') ]);

			var doParseAndUpdate = function() {
				var text = textarea.value.trim();
				if (!text) {
					previewCard.innerHTML = '';
					previewCard.appendChild(E('div', { 'style': 'color: #888;' }, [
						_('粘贴内容后将在此显示解析结果。')
					]));
					btnSubmit.disabled = true;
					return;
				}

				var parsed = parseCurl(text);
				if (!parsed || !parsed.url) {
					previewCard.innerHTML = '';
					previewCard.appendChild(E('div', { 'style': 'color: #c9302c;' }, [
						_('未识别到有效 URL，请检查粘贴的内容。')
					]));
					btnSubmit.disabled = true;
					return;
				}

				btnSubmit.disabled = false;
				if (!inputName.value || inputName.dataset.autoFilled === 'true') {
					inputName.value = suggestTaskName(parsed.url);
					inputName.dataset.autoFilled = 'true';
				}

				previewCard.innerHTML = '';
				var items = [
					E('div', {}, [
						E('strong', {}, [ _('请求方法: ') ]),
						E('code', {}, [ parsed.method ]),
						E('strong', { 'style': 'margin-left: 12px;' }, [ _('URL: ') ]),
						E('span', { 'style': 'word-break: break-all; font-family: monospace;' }, [ parsed.url ])
					])
				];

				if (parsed.cookie) {
					var cShow = parsed.cookie.length > 70 ? (parsed.cookie.substring(0, 70) + '...') : parsed.cookie;
					items.push(E('div', { 'style': 'margin-top: 4px;' }, [
						E('strong', {}, [ _('Cookie: ') ]),
						E('span', { 'style': 'font-family: monospace; word-break: break-all;' }, [ cShow + ' (' + parsed.cookie.length + ' 字符)' ])
					]));
				}

				if (parsed.headers && parsed.headers.length > 0) {
					items.push(E('div', { 'style': 'margin-top: 4px;' }, [
						E('strong', {}, [ _('Headers: ') ]),
						E('span', {}, [ _('%d 条').format(parsed.headers.length) ])
					]));
				}

				if (parsed.data) {
					var dShow = parsed.data.length > 80 ? (parsed.data.substring(0, 80) + '...') : parsed.data;
					items.push(E('div', { 'style': 'margin-top: 4px;' }, [
						E('strong', {}, [ _('Body: ') ]),
						E('span', { 'style': 'font-family: monospace; word-break: break-all;' }, [ dShow ])
					]));
				}

				items.forEach(function(el) { previewCard.appendChild(el); });
			};

			textarea.addEventListener('input', doParseAndUpdate);
			textarea.addEventListener('change', doParseAndUpdate);
			inputName.addEventListener('input', function() {
				inputName.dataset.autoFilled = 'false';
			});

			btnSubmit.addEventListener('click', function(ev) {
				ev.preventDefault();
				var text = textarea.value.trim();
				var parsed = parseCurl(text);
				if (!parsed || !parsed.url) {
					ui.addNotification(null, E('p', _('请先粘贴包含有效 URL 的 cURL 或 HTTP 报文。')), 'warning');
					return;
				}

				var taskName = inputName.value.trim() || suggestTaskName(parsed.url);
				var taskHour = selectHour.value;
				var taskMin = selectMinute.value;

				ui.showModal(_('正在导入'), [
					E('p', { 'class': 'spinning' }, _('正在写入配置...'))
				]);

				var savePromise = m.save ? Promise.resolve(m.save()).catch(function() { return true; }) : Promise.resolve();

				savePromise.then(function() {
					var sid = uci.add('autosign', 'task');
					uci.set('autosign', sid, 'enabled', '1');
					uci.set('autosign', sid, 'name', taskName);
					uci.set('autosign', sid, 'run_hour', taskHour);
					uci.set('autosign', sid, 'run_minute', taskMin);
					uci.set('autosign', sid, 'type', 'http');
					uci.set('autosign', sid, 'method', parsed.method || 'GET');
					uci.set('autosign', sid, 'url', parsed.url || '');
					if (parsed.headers && parsed.headers.length > 0) {
						uci.set('autosign', sid, 'headers', parsed.headers.join('\n'));
					}
					if (parsed.cookie) {
						uci.set('autosign', sid, 'cookie', parsed.cookie);
					}
					if (parsed.data) {
						uci.set('autosign', sid, 'data', parsed.data);
					}
					return uci.save();
				}).then(function() {
					ui.hideModal();
					ui.addNotification(null, E('p', _('已添加任务「%s」，请核对后点击保存并应用。').format(taskName)), 'info');
					window.location.reload();
				}).catch(function(err) {
					ui.hideModal();
					ui.addNotification(null, E('p', _('导入失败: ') + (err.message || err)), 'error');
				});
			});

			var modalContent = E('div', { 'style': 'font-size: 13px;' }, [
				E('p', { 'style': 'margin: 0 0 10px 0; line-height: 1.5;' }, [
					_('在浏览器开发者工具的网络面板中找到签到请求，右键选择「复制为 cURL」或复制原始 HTTP 请求报文，粘贴到下方即可解析填入。')
				]),

				E('div', { 'style': 'margin-bottom: 10px;' }, [
					E('label', { 'style': 'display: block; font-weight: bold; margin-bottom: 4px;' }, [ _('cURL 或 HTTP 报文') ]),
					textarea
				]),

				E('div', { 'style': 'display: flex; gap: 16px; margin-bottom: 10px; flex-wrap: wrap;' }, [
					E('div', { 'style': 'flex: 2; min-width: 200px;' }, [
						E('label', { 'style': 'display: block; font-weight: bold; margin-bottom: 4px;' }, [ _('任务名称') ]),
						inputName
					]),
					E('div', { 'style': 'flex: 1; min-width: 210px;' }, [
						E('label', { 'style': 'display: block; font-weight: bold; margin-bottom: 4px;' }, [ _('执行时间') ]),
						E('div', { 'style': 'display: flex; align-items: center;' }, [
							selectHour,
							selectMinute
						])
					])
				]),

				previewCard,

				E('div', { 'style': 'text-align: right; margin-top: 14px;' }, [
					btnCancel,
					btnSubmit
				])
			]);

			ui.showModal(_('从 cURL / HTTP 报文导入'), [ modalContent ]);
		};

		var orig_render_tasks = s_tasks.render;
		s_tasks.render = function() {
			var res = orig_render_tasks.apply(this, arguments);
			var makeContainer = function(node) {
				var importBtn = E('button', {
					'class': 'cbi-button cbi-button-action',
					'style': 'margin-bottom: 8px;',
					'click': function(ev) {
						ev.preventDefault();
						showImportModal();
					}
				}, [ _('从 cURL / 报文导入') ]);

				if (node && node.querySelector) {
					var targetNode = node.querySelector('.cbi-section-node') || node.querySelector('table') || node.firstChild;
					if (targetNode && targetNode.parentNode) {
						targetNode.parentNode.insertBefore(E('div', { 'style': 'margin: 8px 0;' }, [ importBtn ]), targetNode);
						return node;
					}
				}

				return E('div', {}, [
					E('div', { 'style': 'margin: 8px 0;' }, [ importBtn ]),
					node
				]);
			};

			if (res instanceof Promise) {
				return res.then(makeContainer);
			} else {
				return makeContainer(res);
			}
		};

		o = s_tasks.option(form.Flag, 'enabled', _('启用'));
		o.rmempty = false;
		o.default = '1';
		o.editable = true;

		o = s_tasks.option(form.Value, 'name', _('任务名称'));
		o.rmempty = false;
		o.placeholder = '每日签到';
		o.editable = true;

		o = s_tasks.option(form.ListValue, 'run_hour', _('小时'));
		for (var h = 0; h < 24; h++) {
			var val = (h < 10 ? '0' : '') + h;
			o.value(val, val + ' 点');
		}
		o.default = '08';
		o.rmempty = false;
		o.editable = true;

		o = s_tasks.option(form.ListValue, 'run_minute', _('分钟'));
		for (var min = 0; min < 60; min++) {
			var val_min = (min < 10 ? '0' : '') + min;
			o.value(val_min, val_min + ' 分');
		}
		o.default = '30';
		o.rmempty = false;
		o.editable = true;

		o = s_tasks.option(form.ListValue, 'type', _('类型'));
		o.value('http', _('HTTP 请求'));
		o.value('script', _('脚本 / 命令'));
		o.default = 'http';
		o.editable = true;

		o = s_tasks.option(form.ListValue, 'method', _('请求方法'));
		o.value('GET', 'GET');
		o.value('POST', 'POST');
		o.value('PUT', 'PUT');
		o.default = 'POST';
		o.depends('type', 'http');
		o.modalonly = true;

		o = s_tasks.option(form.Value, 'url', _('请求 URL'));
		o.placeholder = 'https://example.com/api/checkin';
		o.depends('type', 'http');
		o.modalonly = true;

		o = s_tasks.option(form.TextValue, 'headers', _('请求头 (Headers)'), _('每行一条，例如：<br><code>User-Agent: Mozilla/5.0</code><br><code>Content-Type: application/json</code>'));
		o.placeholder = 'User-Agent: Mozilla/5.0';
		o.rows = 3;
		o.depends('type', 'http');
		o.modalonly = true;

		o = s_tasks.option(form.TextValue, 'cookie', _('Cookie'), _('接口需要登录态时填写完整 Cookie 字符串。'));
		o.placeholder = 'session=xxxx; token=yyyy';
		o.rows = 2;
		o.depends('type', 'http');
		o.modalonly = true;

		o = s_tasks.option(form.TextValue, 'data', _('请求体 (Body)'), _('POST / PUT 请求发送的数据。'));
		o.placeholder = '{"action":"sign"}';
		o.rows = 3;
		o.depends('type', 'http');
		o.modalonly = true;

		o = s_tasks.option(form.Value, 'match_keyword', _('成功关键词'), _('响应包含此内容时视为成功，留空则仅检查 HTTP 2xx/3xx 状态码。'));
		o.placeholder = '如 success 或 "code":0';
		o.depends('type', 'http');
		o.modalonly = true;

		o = s_tasks.option(form.Value, 'script_cmd', _('脚本命令'), _('可执行命令或脚本路径，退出码为 0 视为成功。'));
		o.placeholder = '/bin/sh /root/checkin.sh';
		o.depends('type', 'script');
		o.modalonly = true;

		// 消息推送
		var s_notify = m.section(form.NamedSection, 'global', 'autosign', _('消息推送'));
		s_notify.anonymous = true;
		s_notify.addremove = false;

		o = s_notify.option(form.ListValue, 'notify_type', _('推送渠道'));
		o.value('none', _('关闭'));
		o.value('pushplus', _('PushPlus'));
		o.value('serverchan', _('Server酱'));
		o.value('telegram', _('Telegram'));
		o.value('bark', _('Bark'));
		o.value('webhook', _('自定义 Webhook'));
		o.default = 'none';

		o = s_notify.option(form.Value, 'notify_token', _('Token / Key / URL'), _('填写对应渠道的 Token、SendKey 或 Webhook 地址。'));
		o.depends('notify_type', 'pushplus');
		o.depends('notify_type', 'serverchan');
		o.depends('notify_type', 'telegram');
		o.depends('notify_type', 'bark');
		o.depends('notify_type', 'webhook');

		o = s_notify.option(form.Value, 'notify_secret', _('Chat ID'), _('Telegram 接收消息的用户 ID 或群组 ID。'));
		o.depends('notify_type', 'telegram');

		// 运行日志
		var s_log = m.section(form.NamedSection, 'global', 'autosign', _('运行日志'));
		s_log.anonymous = true;
		s_log.addremove = false;

		var log_box = E('pre', {
			'id': 'autosign_log_view',
			'style': 'background:#1e1e1e;color:#d4d4d4;padding:12px;border-radius:4px;font-family:monospace;font-size:12px;line-height:1.5;max-height:420px;overflow-y:auto;white-space:pre-wrap;word-break:break-all;'
		}, [ initial_log ]);

		var update_log_content = function() {
			return fs.read('/var/log/autosign.log').then(function(content) {
				log_box.textContent = content || '暂无日志。';
				log_box.scrollTop = log_box.scrollHeight;
			}).catch(function() {
				log_box.textContent = '暂无日志。';
			});
		};

		var btn_run_now = E('button', {
			'class': 'cbi-button cbi-button-action',
			'style': 'margin-right:8px;',
			'click': function(ev) {
				ev.preventDefault();
				ui.showModal(_('执行中'), [
					E('p', { 'class': 'spinning' }, _('正在执行全部已启用的任务...'))
				]);

				fs.exec('/usr/share/autosign/autosign.sh', ['run', 'force']).then(function() {
					ui.hideModal();
					update_log_content();
					ui.addNotification(null, E('p', _('测试执行完成，可在下方查看日志。')), 'info');
				}).catch(function(err) {
					ui.hideModal();
					ui.addNotification(null, E('p', _('执行失败: ') + (err.message || err)), 'error');
				});
			}
		}, [ _('立即测试') ]);

		var btn_refresh_log = E('button', {
			'class': 'cbi-button cbi-button-neutral',
			'style': 'margin-right:8px;',
			'click': function(ev) {
				ev.preventDefault();
				update_log_content();
			}
		}, [ _('刷新日志') ]);

		var btn_clear_log = E('button', {
			'class': 'cbi-button cbi-button-remove',
			'click': function(ev) {
				ev.preventDefault();
				fs.exec('/usr/share/autosign/autosign.sh', ['clearlog']).then(function() {
					update_log_content();
					ui.addNotification(null, E('p', _('日志已清空')), 'info');
				});
			}
		}, [ _('清空日志') ]);

		var toolbar = E('div', { 'style': 'margin: 10px 0;' }, [
			btn_run_now,
			btn_refresh_log,
			btn_clear_log
		]);

		var custom_log_field = s_log.option(form.DummyValue, '_logview');
		custom_log_field.render = function() {
			return E('div', {}, [
				toolbar,
				log_box
			]);
		};

		document.addEventListener('uci-applied', function() {
			fs.exec('/etc/init.d/autosign', ['reload']);
		});

		return m.render();
	}
});
