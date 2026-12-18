'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

var MAX_UI_LOG_CHARS = 524288; // 512 KiB in-browser tail buffer
var MAX_LOG_ROUNDS_PER_TICK = 4;
var MAX_SCRIPT_ARGS = 64;
var MAX_ARG_LEN = 1024;
var MAX_TOTAL_ARGS_LEN = 8192;

var callGetSystemInfo = rpc.declare({
	object: 'luci.runner',
	method: 'get_system_info',
	expect: {}
});

var callCreateUploadSession = rpc.declare({
	object: 'luci.runner',
	method: 'create_upload_session',
	params: ['filename', 'total_size', 'total_chunks', 'expected_sha256'],
	expect: {}
});

var callFinalizeUpload = rpc.declare({
	object: 'luci.runner',
	method: 'finalize_upload',
	params: ['upload_id'],
	expect: {}
});

var callListUploads = rpc.declare({
	object: 'luci.runner',
	method: 'list_uploads',
	expect: {}
});

var callDeleteUpload = rpc.declare({
	object: 'luci.runner',
	method: 'delete_upload',
	params: ['upload_id'],
	expect: {}
});

var callFetchUrl = rpc.declare({
	object: 'luci.runner',
	method: 'fetch_url',
	params: ['url', 'expected_sha256'],
	expect: {}
});

var callStartTask = rpc.declare({
	object: 'luci.runner',
	method: 'start_task',
	params: ['upload_id', 'action', 'script_args', 'confirmed', 'allow_untrusted'],
	expect: {}
});

var callListTasks = rpc.declare({
	object: 'luci.runner',
	method: 'list_tasks',
	expect: {}
});

var callReadLog = rpc.declare({
	object: 'luci.runner',
	method: 'read_log',
	params: ['task_id', 'offset'],
	expect: {}
});

var callCancelTask = rpc.declare({
	object: 'luci.runner',
	method: 'cancel_task',
	params: ['task_id'],
	expect: {}
});

var callDeleteTask = rpc.declare({
	object: 'luci.runner',
	method: 'delete_task',
	params: ['task_id'],
	expect: {}
});

var callCleanup = rpc.declare({
	object: 'luci.runner',
	method: 'cleanup',
	expect: {}
});

function showToast(msg) {
	var container = document.getElementById('runner-toast-container');
	if (!container) {
		container = E('div', { id: 'runner-toast-container', class: 'runner-toast-container' });
		document.body.appendChild(container);
	}
	while (container.children.length >= 3) {
		container.removeChild(container.firstChild);
	}
	var closed = false;
	var toast = E('div', { class: 'runner-toast', role: 'status' });
	function dismiss() {
		if (closed) return;
		closed = true;
		toast.classList.add('runner-toast-closing');
		setTimeout(function() {
			if (toast.parentNode) toast.parentNode.removeChild(toast);
		}, 250);
	}
	toast.appendChild(E('span', {}, msg));
	toast.appendChild(E('button', {
		class: 'runner-toast-close',
		title: '关闭',
		click: dismiss
	}, '×'));
	container.appendChild(toast);
	setTimeout(dismiss, 3000);
}

function showNotice(msg, type) {
	if (type === 'info') {
		showToast(msg);
		return;
	}
	var title = type === 'error' ? '错误提示' : '警告提示';
	var btnClass = type === 'error' ? 'cbi-button cbi-button-negative' : 'cbi-button cbi-button-action';
	ui.showModal(title, [
		E('p', {}, msg),
		E('div', { class: 'right' }, [
			E('button', {
				class: btnClass,
				click: ui.hideModal
			}, '确定')
		])
	]);
}

function formatBytes(bytes) {
	if (!bytes || bytes <= 0) return '0 B';
	var units = ['B', 'KB', 'MB', 'GB'];
	var i = Math.floor(Math.log(bytes) / Math.log(1024));
	if (i >= units.length) i = units.length - 1;
	return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 2) + ' ' + units[i];
}

function formatTime(ts) {
	if (!ts || ts <= 0) return '-';
	var d = new Date(ts * 1000);
	return d.toLocaleString('zh-CN', { hour12: false });
}

function isValidSha256(s) {
	return !s || /^[a-f0-9]{64}$/i.test(s);
}

function parseShellArgs(raw) {
	var args = [];
	var cur = '';
	var hasToken = false;
	var quote = null;
	var esc = false;
	var s = (raw || '').trim();
	var totalLen = 0;

	for (var i = 0; i < s.length; i++) {
		var ch = s[i];
		if (esc) {
			if (quote === '"' && ch !== '"' && ch !== '\\' && ch !== '$' && ch !== '`')
				cur += '\\' + ch;
			else
				cur += ch;
			hasToken = true;
			esc = false;
			continue;
		}
		if (ch === '\\' && quote !== "'") {
			esc = true;
			hasToken = true;
			continue;
		}
		if (quote) {
			if (ch === quote) {
				quote = null;
			} else {
				cur += ch;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			hasToken = true;
			continue;
		}
		if (/\s/.test(ch)) {
			if (hasToken) {
				if (cur.length > MAX_ARG_LEN)
					throw new Error('单个脚本参数长度超过限制（最大 ' + MAX_ARG_LEN + ' 字符）。');
				totalLen += cur.length;
				args.push(cur);
				cur = '';
				hasToken = false;
			}
		} else {
			cur += ch;
			hasToken = true;
		}
	}
	if (esc)
		throw new Error('脚本参数末尾存在无效的孤立反斜杠转义符。');
	if (quote)
		throw new Error('脚本参数中存在未闭合的引号。');
	if (hasToken) {
		if (cur.length > MAX_ARG_LEN)
			throw new Error('单个脚本参数长度超过限制（最大 ' + MAX_ARG_LEN + ' 字符）。');
		totalLen += cur.length;
		args.push(cur);
	}
	if (args.length > MAX_SCRIPT_ARGS)
		throw new Error('脚本参数数量超过限制（最多 ' + MAX_SCRIPT_ARGS + ' 个）。');
	if (totalLen > MAX_TOTAL_ARGS_LEN)
		throw new Error('脚本参数总长度超过限制（最大 ' + MAX_TOTAL_ARGS_LEN + ' 字符）。');
	return args;
}

function statusBadge(status) {
	var map = {
		starting: ['启动中', 'runner-badge runner-badge-queued'],
		queued: ['等待中', 'runner-badge runner-badge-queued'],
		running: ['运行中', 'runner-badge runner-badge-running'],
		success: ['成功', 'runner-badge runner-badge-success'],
		failed: ['失败', 'runner-badge runner-badge-failed'],
		cancelling: ['取消中', 'runner-badge runner-badge-cancelling'],
		terminated: ['已终止', 'runner-badge runner-badge-terminated']
	};
	var info = map[status] || [status || '未知', 'runner-badge'];
	return E('span', { class: info[1] }, info[0]);
}

function actionLabel(action) {
	var map = {
		install_apk: '安装 APK',
		install_ipk: '安装 IPK',
		run_sh: '执行 SH 脚本',
		run_run: '执行 RUN 安装包',
		download_url: 'URL 下载'
	};
	return map[action] || action;
}

function isActiveStatus(st) {
	return st === 'starting' || st === 'queued' || st === 'running' || st === 'cancelling';
}

return view.extend({
	selectedFile: null,
	activeTaskId: null,
	logOffset: 0,
	rawLogText: '',
	uiLogTruncated: false,
	logReqSeq: 0,
	logErrCount: 0,
	logErrShown: false,
	autoScroll: true,
	sysInfo: {},
	lastUploads: [],
	lastTasks: [],
	isUploading: false,
	isFetchingUrl: false,
	isStartingTask: false,
	isCleaning: false,
	inFlightOps: {},
	idlePollTicks: 0,

	load: function() {
		return Promise.all([
			callGetSystemInfo().then(function(r) { return { ok: true, data: r }; })
				.catch(function(e) { return { ok: false, err: e }; }),
			callListUploads().then(function(r) { return { ok: true, data: r }; })
				.catch(function(e) { return { ok: false, err: e }; }),
			callListTasks().then(function(r) { return { ok: true, data: r }; })
				.catch(function(e) { return { ok: false, err: e }; })
		]);
	},

	render: function(results) {
		var self = this;
		this.sysInfo = (results[0].ok && results[0].data) || {};
		this.lastUploads = (results[1].ok && results[1].data && results[1].data.items) || [];
		this.lastTasks = (results[2].ok && results[2].data && results[2].data.items) || [];

		var savedTaskId = null;
		this.savedScrollTop = null;
		try {
			savedTaskId = window.sessionStorage.getItem('luci_runner_active_task');
			var savedAuto = window.sessionStorage.getItem('luci_runner_autoscroll');
			if (savedAuto === '0') this.autoScroll = false;
			else if (savedAuto === '1') this.autoScroll = true;
			var st = window.sessionStorage.getItem('luci_runner_log_scroll_top');
			if (st !== null && !isNaN(parseInt(st, 10)))
				this.savedScrollTop = parseInt(st, 10);
		} catch (e) {}
		if (savedTaskId && this.lastTasks.some(function(t) { return t.task_id === savedTaskId; })) {
			this.activeTaskId = savedTaskId;
		} else if (this.lastTasks.length > 0 && !this.activeTaskId) {
			var active = this.lastTasks.find(function(t) { return isActiveStatus(t.status); });
			this.activeTaskId = active ? active.task_id : this.lastTasks[0].task_id;
		}

		var envCards = E('div', { class: 'runner-env-grid', id: 'runner-env-grid' }, [
			this.makeStatCard('插件版本', this.sysInfo.version || '-'),
			this.makeStatCard('包管理器', (this.sysInfo.pkg_manager || '未知').toUpperCase()),
			this.makeStatCard('系统架构', this.sysInfo.arch || '未知'),
			this.makeStatCard('/overlay 可用空间', formatBytes((this.sysInfo.overlay_avail_kb || 0) * 1024)),
			this.makeStatCard('/tmp 可用空间', formatBytes((this.sysInfo.tmp_avail_kb || 0) * 1024))
		]);

		var refreshBanner = E('div', {
			id: 'runner-refresh-err',
			class: 'alert-message warning',
			style: 'display:none;margin-bottom:0.5rem;'
		}, '');

		var fileInput = E('input', {
			type: 'file',
			id: 'runner-file-input',
			accept: '.apk,.ipk,.run,.sh',
			style: 'display:none',
			change: function(ev) {
				if (ev.target.files && ev.target.files[0])
					self.onSelectFile(ev.target.files[0]);
			}
		});

		var dropzone = E('div', {
			class: 'runner-dropzone',
			id: 'runner-dropzone',
			click: function() { fileInput.click(); },
			dragover: function(ev) {
				ev.preventDefault();
				ev.currentTarget.classList.add('dragover');
			},
			dragleave: function(ev) {
				ev.currentTarget.classList.remove('dragover');
			},
			drop: function(ev) {
				ev.preventDefault();
				ev.currentTarget.classList.remove('dragover');
				if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0])
					self.onSelectFile(ev.dataTransfer.files[0]);
			}
		}, [
			E('div', { id: 'runner-drop-label' }, '点击或拖拽 .apk / .ipk / .run / .sh 文件到此处上传（最大 256 MB）'),
			fileInput
		]);

		var uploadShaInput = E('input', {
			type: 'text',
			id: 'runner-upload-sha',
			class: 'cbi-input-text',
			placeholder: '可选：预期 SHA-256 校验值（64 位十六进制）'
		});

		var uploadBtn = E('button', {
			class: 'cbi-button cbi-button-action',
			id: 'runner-upload-btn',
			click: function() { self.startUpload(); }
		}, '开始上传');

		var uploadStatus = E('div', { id: 'runner-upload-status', style: 'display:none;' }, [
			E('div', { id: 'runner-upload-text' }, ''),
			E('div', { class: 'runner-progress-wrap' }, [
				E('div', { class: 'runner-progress-bar', id: 'runner-upload-bar' })
			])
		]);

		var urlInput = E('input', {
			type: 'text',
			id: 'runner-url-input',
			class: 'cbi-input-text',
			placeholder: '输入 HTTP/HTTPS 下载地址（例如 https://example.com/pkg.apk）'
		});

		var urlShaInput = E('input', {
			type: 'text',
			id: 'runner-url-sha',
			class: 'cbi-input-text',
			placeholder: '可选：预期 SHA-256 校验值'
		});

		var urlBtn = E('button', {
			class: 'cbi-button cbi-button-action',
			id: 'runner-url-btn',
			click: function() { self.startUrlFetch(); }
		}, '下载远程文件');

		var argsInput = E('input', {
			type: 'text',
			id: 'runner-script-args',
			class: 'cbi-input-text',
			placeholder: '脚本执行参数（仅对 .sh / .run 生效，例如 --port 8080 --verbose）'
		});

		var uploadsBody = E('tbody', { id: 'runner-uploads-tbody' });
		var tasksBody = E('tbody', { id: 'runner-tasks-tbody' });

		var logSearch = E('input', {
			type: 'text',
			id: 'runner-log-search',
			class: 'cbi-input-text',
			placeholder: '搜索日志关键词...',
			input: function() { self.renderLogContent(); }
		});

		var root = E('div', { class: 'runner-wrap' }, [
			E('link', { rel: 'stylesheet', href: L.resource('runner/runner.css') + '?v=' + encodeURIComponent(this.sysInfo.version || '') }),
			E('h2', {}, 'OpenWrt Runner - 安装与脚本执行'),
			refreshBanner,
			E('div', { class: 'cbi-section' }, [
				E('h3', {}, '运行环境状态'),
				envCards
			]),
			E('div', { class: 'cbi-section' }, [
				E('h3', {}, '文件上传'),
				dropzone,
				E('div', { class: 'runner-form-row' }, [uploadShaInput, uploadBtn]),
				uploadStatus
			]),
			E('div', { class: 'cbi-section' }, [
				E('h3', {}, 'URL 远程下载（含 SSRF 防护与安全确认）'),
				E('div', { class: 'runner-form-row' }, [urlInput, urlShaInput, urlBtn]),
				E('div', { id: 'runner-url-progress-wrap', style: 'display:none;' }, [
					E('div', { class: 'runner-progress-wrap' }, [
						E('div', { class: 'runner-progress-bar', id: 'runner-url-progress-bar' })
					]),
					E('div', { id: 'runner-url-progress-text', style: 'font-size:0.85rem;opacity:0.85;' }, '')
				])
			]),
			E('div', { class: 'cbi-section' }, [
				E('h3', {}, '已就绪文件列表'),
				E('div', { class: 'runner-form-row' }, [
					E('label', {}, '脚本参数：'),
					argsInput
				]),
				E('div', { class: 'runner-form-row' }, [
					E('label', { for: 'runner-allow-untrusted', style: 'display:inline-flex;align-items:center;gap:0.4rem;cursor:pointer;' }, [
						E('input', { type: 'checkbox', id: 'runner-allow-untrusted' }),
						'允许未信任签名（--allow-untrusted，仅对 .apk 生效，默认关闭）'
					])
				]),
				E('div', { class: 'runner-table-scroll' }, [
					E('table', { class: 'table' }, [
						E('thead', {}, E('tr', { class: 'tr table-titles' }, [
							E('th', { class: 'th' }, '文件名'),
							E('th', { class: 'th' }, '大小'),
							E('th', { class: 'th' }, '来源'),
							E('th', { class: 'th' }, 'SHA-256'),
							E('th', { class: 'th' }, '操作')
						])),
						uploadsBody
					])
				])
			]),
			E('div', { class: 'cbi-section' }, [
				E('div', { class: 'runner-form-row', style: 'justify-content: space-between;' }, [
					E('h3', { style: 'margin:0;' }, '任务队列与历史记录'),
					E('button', {
						class: 'cbi-button cbi-button-reset',
						id: 'runner-cleanup-btn',
						click: function() { self.runCleanup(); }
					}, '手动清理过期任务与临时文件')
				]),
				E('div', { class: 'runner-table-scroll' }, [
					E('table', { class: 'table' }, [
						E('thead', {}, E('tr', { class: 'tr table-titles' }, [
							E('th', { class: 'th' }, '任务目标'),
							E('th', { class: 'th' }, '类型'),
							E('th', { class: 'th' }, '状态'),
							E('th', { class: 'th' }, '退出码'),
							E('th', { class: 'th' }, '创建时间'),
							E('th', { class: 'th' }, '说明'),
							E('th', { class: 'th' }, '操作')
						])),
						tasksBody
					])
				])
			]),
			E('div', { class: 'cbi-section' }, [
				E('h3', {}, '实时执行日志'),
				E('div', { class: 'runner-log-toolbar' }, [
					E('span', { id: 'runner-log-title', class: 'runner-mono' }, '未选择任务'),
					logSearch,
					E('button', {
						class: 'cbi-button',
						id: 'runner-autoscroll-btn',
						click: function(ev) {
							self.autoScroll = !self.autoScroll;
							ev.target.textContent = self.autoScroll ? '自动滚动: 开' : '自动滚动: 关';
							try { window.sessionStorage.setItem('luci_runner_autoscroll', self.autoScroll ? '1' : '0'); } catch (e) {}
							if (self.autoScroll) self.renderLogContent();
						}
					}, self.autoScroll ? '自动滚动: 开' : '自动滚动: 关'),
					E('button', {
						class: 'cbi-button',
						click: function() { self.copyLog(); }
					}, '复制日志'),
					E('button', {
						class: 'cbi-button',
						id: 'runner-download-log-btn',
						click: function() { self.downloadLog(); }
					}, '下载日志')
				]),
				E('div', {
					id: 'runner-log-err',
					class: 'alert-message warning',
					style: 'display:none;margin-bottom:0.5rem;'
				}, ''),
				E('div', {
					class: 'runner-log-box',
					id: 'runner-log-box',
					scroll: function(ev) {
						try { window.sessionStorage.setItem('luci_runner_log_scroll_top', String(ev.target.scrollTop)); } catch (e) {}
					}
				}, '请选择一个任务查看日志...')
			])
		]);

		if (!results[0].ok || !results[1].ok || !results[2].ok)
			this.showRefreshError('部分初始化数据加载失败，请检查网络连接或 rpcd 服务状态。');

		this.renderUploads(this.lastUploads, uploadsBody);
		this.renderTasks(this.lastTasks, tasksBody);
		if (this.activeTaskId)
			this.selectTask(this.activeTaskId);

		poll.add(L.bind(this.pollLoop, this), 2);
		return root;
	},

	showLogError: function(msg) {
		var el = document.getElementById('runner-log-err');
		if (!el) return;
		if (msg) {
			el.textContent = msg;
			el.style.display = 'block';
		} else {
			el.style.display = 'none';
		}
	},

	showRefreshError: function(msg) {
		var el = document.getElementById('runner-refresh-err');
		if (!el) return;
		if (msg) {
			el.textContent = msg;
			el.style.display = 'block';
		} else {
			el.style.display = 'none';
		}
	},

	makeStatCard: function(label, value) {
		return E('div', { class: 'runner-stat-card' }, [
			E('div', { class: 'runner-stat-label' }, label),
			E('div', { class: 'runner-stat-value' }, value)
		]);
	},

	onSelectFile: function(file) {
		var ext = (file.name.split('.').pop() || '').toLowerCase();
		if (['apk', 'ipk', 'run', 'sh'].indexOf(ext) === -1) {
			showNotice('不支持的文件类型，仅允许上传 .apk、.ipk、.run 或 .sh 文件。', 'error');
			this.selectedFile = null;
			return;
		}
		if (file.size <= 0) {
			showNotice('不能上传空文件（0 字节）。', 'error');
			this.selectedFile = null;
			return;
		}
		this.selectedFile = file;
		var lbl = document.getElementById('runner-drop-label');
		if (lbl)
			lbl.textContent = '已选择：' + file.name + '（' + formatBytes(file.size) + '）';
	},

	startUpload: function() {
		var self = this;
		if (this.isUploading) return;
		var file = this.selectedFile;
		if (!file) {
			showNotice('请先选择需要上传的文件。', 'warning');
			return;
		}

		var shaInput = document.getElementById('runner-upload-sha');
		var expectedSha = shaInput ? shaInput.value.trim() : '';
		if (!isValidSha256(expectedSha)) {
			showNotice('SHA-256 格式无效，请输入 64 位十六进制字符或留空。', 'error');
			return;
		}

		this.isUploading = true;
		var chunkSize = 1048576; // 1 MiB
		var totalChunks = Math.ceil(file.size / chunkSize);

		var statusBox = document.getElementById('runner-upload-status');
		var statusTxt = document.getElementById('runner-upload-text');
		var bar = document.getElementById('runner-upload-bar');
		var btn = document.getElementById('runner-upload-btn');

		if (statusBox) statusBox.style.display = 'block';
		if (bar) bar.style.width = '0%';
		if (btn) btn.disabled = true;

		var createdUploadId = null;

		callCreateUploadSession(file.name, file.size, totalChunks, expectedSha).then(function(res) {
			if (!res || !res.ok)
				throw new Error((res && res.error) || '创建上传会话失败');

			createdUploadId = res.upload_id;
			var token = res.token;
			var sessionFromRpc = (res.session_id && /^[a-f0-9]{32}$/.test(res.session_id) && !/^0{32}$/.test(res.session_id)) ? res.session_id : '';
			var idx = 0;

			function sendNextChunk() {
				if (idx >= totalChunks) {
					if (statusTxt) statusTxt.textContent = '正在校验文件完整性...';
					return callFinalizeUpload(createdUploadId).then(function(fin) {
						if (!fin || !fin.ok)
							throw new Error((fin && fin.error) || '文件完整性校验失败');
						createdUploadId = null;
						if (statusTxt) statusTxt.textContent = '上传完成：' + fin.filename + '（SHA-256: ' + fin.sha256.slice(0, 12) + '...）';
						if (bar) bar.style.width = '100%';
						self.selectedFile = null;
						var lbl = document.getElementById('runner-drop-label');
						if (lbl) lbl.textContent = '点击或拖拽 .apk / .ipk / .run / .sh 文件到此处上传（最大 256 MB）';
						return self.refreshLists();
					});
				}

				var start = idx * chunkSize;
				var end = Math.min(start + chunkSize, file.size);
				var blob = file.slice(start, end);
				var pct = Math.round(((idx + 1) / totalChunks) * 100);
				if (statusTxt)
					statusTxt.textContent = '正在上传分块 ' + (idx + 1) + '/' + totalChunks + ' (' + pct + '%)';

				var rawSid = (typeof rpc.getSessionID === 'function' ? rpc.getSessionID() : '');
				var envSid = (typeof L !== 'undefined' && L.env && L.env.sessionid) ? L.env.sessionid : '';
				var sid = (/^[a-f0-9]{32}$/.test(rawSid) && !/^0{32}$/.test(rawSid)) ? rawSid :
					((/^[a-f0-9]{32}$/.test(envSid) && !/^0{32}$/.test(envSid)) ? envSid : sessionFromRpc);

				var url = '/cgi-bin/luci-runner-upload?upload_id=' + encodeURIComponent(createdUploadId) +
					'&chunk_index=' + idx +
					'&token=' + encodeURIComponent(token);
				var headers = {};
				if (/^[a-f0-9]{32}$/.test(sid) && !/^0{32}$/.test(sid)) {
					url += '&sessionid=' + encodeURIComponent(sid);
					headers['X-Ubus-Session'] = sid;
				}

				return fetch(url, {
					method: 'POST',
					credentials: 'same-origin',
					headers: headers,
					body: blob
				}).then(function(resp) {
					return resp.json().catch(function() { return {}; }).then(function(j) {
						if (!resp.ok || !j.ok)
							throw new Error((j && j.error) || ('分块上传失败 HTTP ' + resp.status));
						if (bar) bar.style.width = pct + '%';
						idx++;
						return sendNextChunk();
					});
				});
			}

			return sendNextChunk();
		}).catch(function(err) {
			if (statusTxt) statusTxt.textContent = '上传失败：' + err.message;
			showNotice('上传失败：' + err.message, 'error');
			if (createdUploadId) {
				callDeleteUpload(createdUploadId).catch(function(delErr) {
					console.error('cleanup failed upload error:', delErr);
					showNotice('上传失败后的临时文件清理失败（' + ((delErr && delErr.message) || '未知错误') + '），可稍后点击“清理过期文件与日志”手动清理。', 'warning');
				});
			}
		}).finally(function() {
			self.isUploading = false;
			if (btn) btn.disabled = false;
		});
	},

	startUrlFetch: function() {
		var self = this;
		if (this.isFetchingUrl) return;
		var urlEl = document.getElementById('runner-url-input');
		var shaEl = document.getElementById('runner-url-sha');
		var btn = document.getElementById('runner-url-btn');
		var url = urlEl ? urlEl.value.trim() : '';
		var sha = shaEl ? shaEl.value.trim() : '';

		if (!/^https?:\/\//i.test(url)) {
			showNotice('请输入有效的 HTTP 或 HTTPS 下载地址。', 'warning');
			return;
		}
		if (!isValidSha256(sha)) {
			showNotice('SHA-256 格式无效，请输入 64 位十六进制字符或留空。', 'error');
			return;
		}

		this.isFetchingUrl = true;
		if (btn) btn.disabled = true;

		callFetchUrl(url, sha).then(function(res) {
			if (!res || !res.ok)
				throw new Error((res && res.error) || '创建下载任务失败');
			showNotice('已启动下载任务：' + res.filename, 'info');
			self.selectTask(res.task_id);
			return self.refreshLists();
		}).catch(function(err) {
			showNotice('下载请求失败：' + err.message, 'error');
		}).finally(function() {
			self.isFetchingUrl = false;
			if (btn) btn.disabled = false;
		});
	},

	triggerAction: function(item) {
		var self = this;
		if (this.isStartingTask) return;
		var ext = (item.ext || item.filename.split('.').pop() || '').toLowerCase();
		var action = null;
		if (ext === 'apk') action = 'install_apk';
		else if (ext === 'ipk') action = 'install_ipk';
		else if (ext === 'sh') action = 'run_sh';
		else if (ext === 'run') action = 'run_run';

		if (!action) {
			showNotice('无法识别文件操作类型。', 'error');
			return;
		}

		var scriptArgs = [];
		if (action === 'run_sh' || action === 'run_run') {
			var argsEl = document.getElementById('runner-script-args');
			try {
				scriptArgs = parseShellArgs(argsEl ? argsEl.value : '');
			} catch (e) {
				showNotice(e.message, 'error');
				return;
			}

			ui.showModal('确认执行脚本', [
				E('p', {}, '即将以系统权限执行以下脚本，请确认来源可信且参数无误：'),
				E('ul', {}, [
					E('li', {}, ['文件名：', E('strong', {}, item.filename)]),
					E('li', {}, ['SHA-256：', E('span', { class: 'runner-mono' }, item.sha256 || '-')]),
					E('li', {}, ['传入参数：', E('span', { class: 'runner-mono' }, scriptArgs.length ? scriptArgs.map(function(a) { return JSON.stringify(a); }).join(' ') : '（无）')])
				]),
				E('div', { class: 'right' }, [
					E('button', {
						class: 'cbi-button',
						click: ui.hideModal
					}, '取消'),
					' ',
					E('button', {
						class: 'cbi-button cbi-button-action',
						click: function() {
							ui.hideModal();
							self.launchTask(item.upload_id, action, scriptArgs, true, false);
						}
					}, '确认执行')
				])
			]);
		} else if (action === 'install_apk') {
			var allowEl = document.getElementById('runner-allow-untrusted');
			var allowUntrusted = !!(allowEl && allowEl.checked);
			if (allowUntrusted) {
				var confirmChk = E('input', { type: 'checkbox', id: 'runner-untrusted-confirm-chk' });
				var confirmBtn = E('button', {
					class: 'cbi-button cbi-button-negative',
					disabled: true,
					click: function() {
						if (!confirmChk.checked) return;
						ui.hideModal();
						self.launchTask(item.upload_id, action, [], true, true, item.filename);
					}
				}, '确认跳过签名安装');
				confirmChk.addEventListener('change', function() {
					confirmBtn.disabled = !confirmChk.checked;
				});
				ui.showModal('确认安装未信任签名包（--allow-untrusted）', [
					E('p', {}, '即将使用 --allow-untrusted 跳过 APK 签名校验安装以下软件包，请确认来源可信：'),
					E('ul', {}, [
						E('li', {}, ['文件名：', E('strong', {}, item.filename)]),
						E('li', {}, ['SHA-256：', E('span', { class: 'runner-mono' }, item.sha256 || '-')])
					]),
					E('p', {}, E('label', { style: 'display:inline-flex;align-items:center;gap:0.4rem;cursor:pointer;' }, [
						confirmChk,
						'我已确认该软件包来源可信，并承担跳过签名校验的风险'
					])),
					E('div', { class: 'right' }, [
						E('button', { class: 'cbi-button', click: ui.hideModal }, '取消'),
						' ',
						confirmBtn
					])
				]);
			} else {
				this.launchTask(item.upload_id, action, [], true, false, item.filename);
			}
		} else {
			this.launchTask(item.upload_id, action, [], true, false, item.filename);
		}
	},

	launchTask: function(uploadId, action, scriptArgs, confirmed, allowUntrusted, targetFilename) {
		var self = this;
		if (this.isStartingTask) return;
		this.isStartingTask = true;
		var isSelfUpgrade = (action === 'install_apk' || action === 'install_ipk') &&
			typeof targetFilename === 'string' &&
			/^luci-app-runner[-_].*\.(apk|ipk)$/i.test(targetFilename);
		callStartTask(uploadId, action, scriptArgs, confirmed, !!allowUntrusted).then(function(res) {
			if (!res || !res.ok)
				throw new Error((res && res.error) || '启动任务失败');
			self.selectTask(res.task_id);
			if (isSelfUpgrade) {
				showNotice('已启动后台独立自升级任务，升级期间接口可能会短暂断开。请等待约 20～30 秒后手动刷新页面（升级日志位于 /tmp/luci-runner-selfupgrade.log）。', 'warning');
			}
			return self.refreshLists();
		}).catch(function(err) {
			showNotice('启动任务失败：' + err.message, 'error');
		}).finally(function() {
			self.isStartingTask = false;
		});
	},

	renderUploads: function(items, tbody) {
		var self = this;
		var container = tbody || document.getElementById('runner-uploads-tbody');
		if (!container) return;

		if (!items || items.length === 0) {
			container.innerHTML = '<tr class="tr"><td class="td" colspan="5">暂无已就绪文件，请先上传或通过 URL 下载。</td></tr>';
			return;
		}

		var rows = items.map(function(item) {
			var ext = (item.ext || '').toLowerCase();
			var actText = (ext === 'apk' || ext === 'ipk') ? '安装' : '执行';
			var delKey = 'del_up_' + item.upload_id;
			return E('tr', { class: 'tr' }, [
				E('td', { class: 'td' }, item.filename),
				E('td', { class: 'td' }, formatBytes(item.size)),
				E('td', { class: 'td' }, item.source === 'url' ? 'URL 下载' : '本地上传'),
				E('td', { class: 'td runner-mono' }, (item.sha256 || '').slice(0, 16) + '...'),
				E('td', { class: 'td runner-actions' }, [
					E('button', {
						class: 'cbi-button cbi-button-apply',
						disabled: item.in_use ? true : null,
						click: function() { self.triggerAction(item); }
					}, actText),
					E('button', {
						class: 'cbi-button cbi-button-remove',
						disabled: (item.in_use || self.inFlightOps[delKey]) ? true : null,
						click: function() {
							if (self.inFlightOps[delKey]) return;
							self.inFlightOps[delKey] = true;
							callDeleteUpload(item.upload_id).then(function(r) {
								if (!r || !r.ok)
									throw new Error((r && r.error) || '删除文件失败');
								showNotice('已删除文件：' + item.filename, 'info');
								return self.refreshLists();
							}).catch(function(err) {
								showNotice('删除文件失败：' + err.message, 'error');
							}).finally(function() {
								delete self.inFlightOps[delKey];
							});
						}
					}, '删除')
				])
			]);
		});

		while (container.firstChild) container.removeChild(container.firstChild);
		rows.forEach(function(r) { container.appendChild(r); });
	},

	renderTasks: function(items, tbody) {
		var self = this;
		var container = tbody || document.getElementById('runner-tasks-tbody');
		if (!container) return;

		if (this.activeTaskId && items && !items.some(function(t) { return t.task_id === self.activeTaskId; })) {
			this.activeTaskId = null;
			this.rawLogText = '';
			this.uiLogTruncated = false;
			this.logOffset = 0;
			var titleEl = document.getElementById('runner-log-title');
			if (titleEl) titleEl.textContent = '未选择任务';
			this.renderLogContent();
		}

		if (!items || items.length === 0) {
			container.innerHTML = '<tr class="tr"><td class="td" colspan="7">暂无任务记录。</td></tr>';
			return;
		}

		var rows = items.map(function(t) {
			var isActive = isActiveStatus(t.status);
			var opKey = (isActive ? 'cancel_' : 'del_') + t.task_id;
			return E('tr', { class: 'tr' }, [
				E('td', { class: 'td' }, t.target_name || '-'),
				E('td', { class: 'td' }, actionLabel(t.action)),
				E('td', { class: 'td' }, statusBadge(t.status)),
				E('td', { class: 'td runner-mono' }, t.exit_code >= 0 ? String(t.exit_code) : '-'),
				E('td', { class: 'td' }, formatTime(t.created_ts)),
				E('td', { class: 'td' }, t.message || '-'),
				E('td', { class: 'td runner-actions' }, [
					E('button', {
						class: 'cbi-button',
						click: function() { self.selectTask(t.task_id); }
					}, '查看日志'),
					isActive ? E('button', {
						class: 'cbi-button cbi-button-reset',
						disabled: self.inFlightOps[opKey] ? true : null,
						click: function() {
							if (self.inFlightOps[opKey]) return;
							self.inFlightOps[opKey] = true;
							callCancelTask(t.task_id).then(function(r) {
								if (!r || !r.ok)
									throw new Error((r && r.error) || '终止任务失败');
								if (r.status === 'cancelling')
									showNotice(r.message || ('正在终止任务：' + (t.target_name || t.task_id)), 'warning');
								else
									showNotice('已终止任务：' + (t.target_name || t.task_id), 'info');
								return self.refreshLists();
							}).catch(function(err) {
								showNotice('终止任务失败：' + err.message, 'error');
							}).finally(function() {
								delete self.inFlightOps[opKey];
							});
						}
					}, t.status === 'cancelling' ? '重试终止' : '终止') : E('button', {
						class: 'cbi-button cbi-button-remove',
						disabled: self.inFlightOps[opKey] ? true : null,
						click: function() {
							if (self.inFlightOps[opKey]) return;
							self.inFlightOps[opKey] = true;
							callDeleteTask(t.task_id).then(function(r) {
								if (!r || !r.ok)
									throw new Error((r && r.error) || '删除任务失败');
								if (self.activeTaskId === t.task_id) {
									self.activeTaskId = null;
									self.rawLogText = '';
									self.uiLogTruncated = false;
									self.logOffset = 0;
									var titleEl = document.getElementById('runner-log-title');
									if (titleEl) titleEl.textContent = '未选择任务';
									self.renderLogContent();
								}
								return self.refreshLists();
							}).catch(function(err) {
								showNotice('删除任务失败：' + err.message, 'error');
							}).finally(function() {
								delete self.inFlightOps[opKey];
							});
						}
					}, '删除')
				])
			]);
		});

		while (container.firstChild) container.removeChild(container.firstChild);
		rows.forEach(function(r) { container.appendChild(r); });
	},

	selectTask: function(taskId) {
		if (this.activeTaskId !== taskId) {
			this.activeTaskId = taskId;
			this.logOffset = 0;
			this.rawLogText = '';
			this.uiLogTruncated = false;
			this.logReqSeq++;
		}
		try { window.sessionStorage.setItem('luci_runner_active_task', taskId || ''); } catch (e) {}
		var titleEl = document.getElementById('runner-log-title');
		if (titleEl) titleEl.textContent = '当前任务: ' + taskId;
		this.fetchLogIncremental(0);
	},

	appendUiLog: function(chunk) {
		this.rawLogText += chunk;
		if (this.rawLogText.length > MAX_UI_LOG_CHARS) {
			this.rawLogText = this.rawLogText.slice(this.rawLogText.length - MAX_UI_LOG_CHARS);
			this.uiLogTruncated = true;
		}
	},

	fetchLogIncremental: function(round) {
		var self = this;
		var targetId = this.activeTaskId;
		if (!targetId) return Promise.resolve();
		var curRound = round || 0;
		var reqSeq = ++this.logReqSeq;

		return callReadLog(targetId, this.logOffset).then(function(res) {
			if (reqSeq !== self.logReqSeq || self.activeTaskId !== targetId)
				return;
			if (!res || !res.ok) {
				throw new Error((res && res.error) || '日志接口返回异常');
			}
			self.logErrCount = 0;
			if (self.logErrShown) {
				self.logErrShown = false;
				self.showLogError('');
			}
			var urlWrap = document.getElementById('runner-url-progress-wrap');
			var urlBar = document.getElementById('runner-url-progress-bar');
			var urlTxt = document.getElementById('runner-url-progress-text');
			if (urlWrap && urlBar && urlTxt) {
				if (res.download_progress && isActiveStatus(res.status)) {
					var dp = res.download_progress;
					urlWrap.style.display = 'block';
					if (dp.indeterminate) {
						urlBar.className = 'runner-progress-bar runner-progress-indeterminate';
						urlBar.style.width = '100%';
						urlTxt.textContent = '正在下载：已接收 ' + formatBytes(dp.downloaded_bytes || 0) + '（总大小未知）';
					} else {
						urlBar.className = 'runner-progress-bar';
						var pct = Math.max(0, Math.min(100, dp.percent || 0));
						urlBar.style.width = pct + '%';
						urlTxt.textContent = '正在下载：' + formatBytes(dp.downloaded_bytes || 0) + ' / ' + formatBytes(dp.total_bytes || 0) + '（' + pct + '%）';
					}
				} else {
					urlWrap.style.display = 'none';
				}
			}
			if (res.reset) {
				self.rawLogText = '';
				self.uiLogTruncated = false;
				self.logOffset = 0;
			}
			if (res.content && res.content.length > 0) {
				self.appendUiLog(res.content);
				self.logOffset = res.next_offset;
				self.renderLogContent();
			} else if (self.rawLogText === '' && res.total_size === 0) {
				self.renderLogContent();
			}
			if (res.has_more && curRound + 1 < MAX_LOG_ROUNDS_PER_TICK)
				return self.fetchLogIncremental(curRound + 1);
		}).catch(function(err) {
			self.logErrCount++;
			if (self.logErrCount >= 2 && !self.logErrShown) {
				self.logErrShown = true;
				self.showLogError('实时日志读取暂时失败（' + ((err && err.message) || '网络或 rpcd 异常') + '），正在自动重试...');
			}
		});
	},

	renderLogContent: function() {
		var box = document.getElementById('runner-log-box');
		if (!box) return;
		var searchEl = document.getElementById('runner-log-search');
		var kw = searchEl ? searchEl.value.trim().toLowerCase() : '';
		var text = this.activeTaskId ? (this.rawLogText || '（暂无日志输出）') : '请选择一个任务查看日志...';
		if (this.uiLogTruncated && this.activeTaskId)
			text = '[前端提示：页面仅保留最新 512 KB 日志尾部，可点击“下载日志”导出服务端保留的日志（单任务服务端上限 5 MB，浏览器下载上限 8 MB）]\n' + text;
		if (kw && this.activeTaskId) {
			var lines = text.split('\n').filter(function(l) {
				return l.toLowerCase().indexOf(kw) !== -1;
			});
			box.textContent = lines.length ? lines.join('\n') : '（没有匹配的日志行）';
		} else {
			box.textContent = text;
		}
		if (this.autoScroll) {
			box.scrollTop = box.scrollHeight;
		} else if (this.savedScrollTop !== null) {
			box.scrollTop = this.savedScrollTop;
			this.savedScrollTop = null;
		}
	},

	copyLog: function() {
		var self = this;
		if (!this.rawLogText) {
			showNotice('当前没有可复制的日志内容。', 'warning');
			return;
		}
		function fallbackCopy(txt) {
			try {
				var ta = document.createElement('textarea');
				ta.value = txt;
				ta.style.position = 'fixed';
				ta.style.opacity = '0';
				document.body.appendChild(ta);
				ta.focus();
				ta.select();
				var ok = document.execCommand('copy');
				document.body.removeChild(ta);
				if (ok)
					showNotice(self.uiLogTruncated ? '已复制当前页面显示的最新 512 KB 日志（更多内容请点击“下载日志”）。' : '日志已复制到剪贴板。', 'info');
				else
					showNotice('浏览器拒绝了剪贴板复制，请手动选择日志文本复制。', 'warning');
			} catch (e) {
				showNotice('复制日志失败：' + e.message, 'error');
			}
		}
		if (navigator.clipboard && navigator.clipboard.writeText) {
			navigator.clipboard.writeText(this.rawLogText).then(function() {
				showNotice(self.uiLogTruncated ? '已复制当前页面显示的最新 512 KB 日志（更多内容请点击“下载日志”）。' : '日志已复制到剪贴板。', 'info');
			}).catch(function() {
				fallbackCopy(this.rawLogText);
			}.bind(this));
		} else {
			fallbackCopy(this.rawLogText);
		}
	},

	downloadLog: function() {
		var self = this;
		var taskId = this.activeTaskId;
		if (!taskId) {
			showNotice('请先选择一个任务。', 'warning');
			return;
		}
		var btn = document.getElementById('runner-download-log-btn');
		if (btn) btn.disabled = true;

		var parts = [];
		var off = 0;
		var maxRounds = 128; // up to 8 MiB
		var hitTruncated = false;

		function pullNext(round) {
			return callReadLog(taskId, off).then(function(res) {
				if (!res || !res.ok)
					throw new Error((res && res.error) || '读取日志失败');
				if (res.content && res.content.length > 0)
					parts.push(res.content);
				off = res.next_offset;
				if (res.has_more) {
					if (round + 1 < maxRounds)
						return pullNext(round + 1);
					hitTruncated = true;
				}
			});
		}

		pullNext(0).then(function() {
			if (parts.length === 0) {
				showNotice('该任务暂无日志内容。', 'warning');
				return;
			}
			var fullText = parts.join('');
			if (hitTruncated) {
				showNotice('日志超过 8 MB 浏览器下载上限，仅下载了前 8 MB 内容。', 'warning');
			} else if (fullText.indexOf('[Runner] 日志超过实时上限') !== -1) {
				showNotice('该任务日志曾触发服务端 5 MB 实时截断上限，下载内容仅包含保留的尾部日志。', 'info');
			}
			var blob = new Blob(parts, { type: 'text/plain;charset=utf-8' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = 'runner-' + taskId + '.log';
			a.style.display = 'none';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		}).catch(function(err) {
			showNotice('下载日志失败：' + err.message, 'error');
		}).finally(function() {
			if (btn) btn.disabled = false;
		});
	},

	runCleanup: function() {
		var self = this;
		if (this.isCleaning) return;
		this.isCleaning = true;
		var btn = document.getElementById('runner-cleanup-btn');
		if (btn) btn.disabled = true;

		callCleanup().then(function(res) {
			if (!res || res.ok === false)
				throw new Error((res && res.error) || '清理失败');
			showNotice('清理完成：已清理 ' + (res.removed_tasks || 0) + ' 个过期任务，' + (res.removed_uploads || 0) + ' 个过期上传文件。', 'info');
			return self.refreshLists();
		}).catch(function(err) {
			showNotice('清理失败：' + err.message, 'error');
		}).finally(function() {
			self.isCleaning = false;
			if (btn) btn.disabled = false;
		});
	},

	refreshLists: function() {
		var self = this;
		return Promise.all([
			callListUploads().then(function(r) { return { ok: true, data: r }; })
				.catch(function(e) { return { ok: false, err: e }; }),
			callListTasks().then(function(r) { return { ok: true, data: r }; })
				.catch(function(e) { return { ok: false, err: e }; })
		]).then(function(results) {
			var errMsgs = [];
			if (results[0].ok && results[0].data && results[0].data.ok !== false) {
				self.lastUploads = results[0].data.items || [];
				self.renderUploads(self.lastUploads);
			} else {
				errMsgs.push('文件列表刷新失败');
			}
			if (results[1].ok && results[1].data && results[1].data.ok !== false) {
				self.lastTasks = results[1].data.items || [];
				self.renderTasks(self.lastTasks);
			} else {
				errMsgs.push('任务列表刷新失败');
			}
			self.showRefreshError(errMsgs.length ? (errMsgs.join('、') + '，已保留上次成功数据。') : '');
			return self.lastTasks;
		});
	},

	pollLoop: function() {
		var self = this;
		if (this.idlePollTicks > 0) {
			this.idlePollTicks--;
			return Promise.resolve();
		}
		return this.refreshLists().then(function(tasks) {
			var hasActive = tasks && tasks.some(function(t) { return isActiveStatus(t.status); });
			self.idlePollTicks = hasActive ? 0 : 4;
			if (self.activeTaskId)
				return self.fetchLogIncremental(0);
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
