'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';

const callStatus = rpc.declare({
	object: 'luci.yukika',
	method: 'status',
	expect: {}
});

const callStart = rpc.declare({
	object: 'luci.yukika',
	method: 'start',
	expect: {}
});

const callStop = rpc.declare({
	object: 'luci.yukika',
	method: 'stop',
	expect: {}
});

const callRestart = rpc.declare({
	object: 'luci.yukika',
	method: 'restart',
	expect: {}
});

const callSwitchNode = rpc.declare({
	object: 'luci.yukika',
	method: 'switch_node',
	params: [ 'node_id' ],
	expect: {}
});

const callImportLinks = rpc.declare({
	object: 'luci.yukika',
	method: 'import_links',
	params: [ 'links' ],
	expect: {}
});

const callImportSub = rpc.declare({
	object: 'luci.yukika',
	method: 'import_sub',
	params: [ 'sub_id' ],
	expect: {}
});

const callTest = rpc.declare({
	object: 'luci.yukika',
	method: 'test',
	params: [ 'site' ],
	expect: {}
});

const callNodePing = rpc.declare({
	object: 'luci.yukika',
	method: 'node_ping',
	params: [ 'node_id' ],
	expect: {}
});

const callDeleteNodes = rpc.declare({
	object: 'luci.yukika',
	method: 'delete_nodes',
	params: [ 'node_ids' ],
	expect: {}
});

const callUpdateRules = rpc.declare({
	object: 'luci.yukika',
	method: 'update_rules',
	expect: {}
});

const callGetLog = rpc.declare({
	object: 'luci.yukika',
	method: 'get_log',
	expect: {}
});

const LANG_STORAGE_KEY = 'yukika_ui_lang';

function getUiLang() {
	try {
		const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
		if (saved === 'en' || saved === 'zh')
			return saved;
	} catch (e) {}
	return 'zh';
}

function setUiLang(lang) {
	try {
		window.localStorage.setItem(LANG_STORAGE_KEY, lang);
	} catch (e) {}
}

let UI_LANG = getUiLang();

function T(zh, en) {
	return (UI_LANG === 'en') ? en : zh;
}

const YUKIKA_CSS = `
.yukika-root {
	font-size: 14px;
	line-height: 1.55;
}
.yukika-header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	padding: 14px 18px;
	border-radius: 8px;
	margin-bottom: 14px;
}
.yukika-header-left {
	display: flex;
	flex-direction: column;
	gap: 4px;
}
.yukika-title {
	margin: 0 !important;
	padding: 0 !important;
	font-size: 20px !important;
	font-weight: 700 !important;
	line-height: 1.3 !important;
	border: 0 !important;
}
.yukika-subtitle {
	font-size: 13.5px;
	opacity: 0.78;
}
.yukika-lang-switch {
	display: inline-flex;
	align-items: center;
	border: 1px solid rgba(94, 114, 228, 0.45);
	border-radius: 999px;
	overflow: hidden;
	flex-shrink: 0;
}
.yukika-lang-btn {
	border: 0 !important;
	margin: 0 !important;
	padding: 5px 14px !important;
	font-size: 13px !important;
	font-weight: 600 !important;
	line-height: 1.4 !important;
	cursor: pointer;
	background: transparent !important;
	color: inherit !important;
	box-shadow: none !important;
	border-radius: 0 !important;
	transition: background-color 0.15s ease, color 0.15s ease;
}
.yukika-lang-btn.active {
	background: #5e72e4 !important;
	color: #fff !important;
}
.yukika-card {
	padding: 16px 18px;
	border-radius: 8px;
	margin-bottom: 16px;
}
.yukika-row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
}
.yukika-badges {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 8px;
}
.yukika-badge {
	display: inline-flex;
	align-items: center;
	padding: 4px 11px;
	border-radius: 999px;
	font-size: 13px;
	font-weight: 600;
	line-height: 1.3;
	white-space: nowrap;
}
.yukika-controls {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 8px;
}
.yukika-node-select {
	min-width: 220px;
	max-width: 380px;
	height: 36px;
	padding: 4px 10px;
	font-size: 14px !important;
	border-radius: 6px;
}
.yukika-divider {
	border: 0;
	border-top: 1px solid rgba(128, 128, 128, 0.22);
	margin: 14px 0;
}
.yukika-probe-grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
	gap: 10px;
	margin-top: 12px;
}
.yukika-probe-chip {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	padding: 10px 14px;
	border: 1px solid rgba(128, 128, 128, 0.24);
	border-radius: 8px;
	background: rgba(128, 128, 128, 0.04);
	font-size: 14px;
	cursor: pointer;
	user-select: none;
	transition: border-color 0.15s ease, background-color 0.15s ease, transform 0.1s ease;
}
.yukika-probe-chip:hover {
	border-color: #5e72e4;
	background: rgba(94, 114, 228, 0.08);
}
.yukika-probe-chip:active {
	transform: scale(0.99);
}
.yukika-probe-name {
	font-weight: 600;
	font-size: 14px;
}
.yukika-toolbar {
	display: flex !important;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between !important;
	gap: 10px;
	margin: 10px 0 14px 0 !important;
	padding: 0 1.25rem !important;
	box-sizing: border-box;
	width: 100% !important;
	float: none !important;
	clear: both !important;
}
.yukika-toolbar-left {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 10px;
}
.yukika-toolbar .btn,
.yukika-toolbar button {
	margin: 0 !important;
	font-size: 14px !important;
	padding: 6px 14px !important;
	line-height: 1.4 !important;
	white-space: nowrap;
}
.yukika-btn-purple {
	background: #6f42c1 !important;
	border-color: #6f42c1 !important;
	color: #fff !important;
}
.yukika-btn-purple:hover {
	background: #5a32a3 !important;
	border-color: #5a32a3 !important;
}
.yukika-sort-th {
	cursor: pointer;
	user-select: none;
	white-space: nowrap;
}
.yukika-sort-th:hover {
	color: #6f42c1;
}
.yukika-chk {
	width: 16px;
	height: 16px;
	cursor: pointer;
	vertical-align: middle;
}
.yukika-root .cbi-section-descr {
	font-size: 14px !important;
	line-height: 1.6 !important;
	white-space: normal !important;
	word-break: break-word;
	padding-left: 1.25rem;
	padding-right: 1.25rem;
	margin-bottom: 10px;
}
.yukika-root .cbi-map-descr {
	font-size: 14px !important;
	line-height: 1.6 !important;
}
.yukika-root .cbi-section-table .td,
.yukika-root .cbi-section-table .th {
	font-size: 14px;
	vertical-align: middle;
}
.yukika-root textarea.cbi-input-textarea {
	font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	font-size: 14px !important;
	line-height: 1.55 !important;
}
.yukika-row-btn {
	font-size: 13px !important;
	padding: 4px 12px !important;
	line-height: 1.4 !important;
	white-space: nowrap;
}
.yukika-status-cell,
.yukika-shunt-node-cell {
	display: inline-flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 6px;
}
.yukika-shunt-domains {
	font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	font-size: 13px;
	opacity: 0.92;
}
.yukika-modal-desc {
	font-size: 14px;
	line-height: 1.6;
	margin: 0 0 12px 0;
}
.yukika-modal-ta {
	width: 100%;
	min-height: 190px;
	padding: 12px;
	font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	font-size: 14px !important;
	line-height: 1.6 !important;
	border: 1px solid rgba(128, 128, 128, 0.35);
	border-radius: 6px;
	box-sizing: border-box;
	resize: vertical;
	color: inherit;
	background: transparent;
}
.yukika-modal-ta::placeholder {
	color: #6c757d;
	opacity: 0.9;
}
.yukika-modal-pre {
	max-height: 380px;
	overflow: auto;
	padding: 12px;
	font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	font-size: 13.5px !important;
	line-height: 1.6 !important;
	white-space: pre-wrap;
	word-break: break-word;
	border: 1px solid rgba(128, 128, 128, 0.25);
	border-radius: 6px;
	background: rgba(128, 128, 128, 0.06);
}
.yukika-modal-actions {
	display: flex;
	flex-wrap: wrap;
	justify-content: flex-end;
	gap: 10px;
	margin-top: 14px;
}
.yukika-modal-actions .btn {
	font-size: 14px !important;
	padding: 6px 16px !important;
}
@media (max-width: 768px) {
	.yukika-header,
	.yukika-card {
		padding: 12px 14px;
	}
	.yukika-controls {
		width: 100%;
	}
	.yukika-node-select {
		flex: 1 1 100%;
		max-width: 100%;
	}
	.yukika-probe-grid {
		grid-template-columns: 1fr;
	}
	.yukika-toolbar {
		padding: 0 0.85rem !important;
	}
	.yukika-toolbar-left {
		width: 100%;
	}
	.yukika-root .cbi-section-descr {
		padding-left: 0.85rem;
		padding-right: 0.85rem;
	}
	.yukika-toolbar .btn,
	.yukika-toolbar button {
		flex: 1 1 auto;
		text-align: center;
	}
}
`;

function injectStyles() {
	if (document.getElementById('yukika-rwd-style'))
		return;
	const style = document.createElement('style');
	style.id = 'yukika-rwd-style';
	style.textContent = YUKIKA_CSS;
	document.head.appendChild(style);
}

function formatBytes(b) {
	if (!b || b <= 0)
		return T('未下载', 'Not downloaded');
	if (b < 1024)
		return b + ' B';
	return (b / 1024).toFixed(1) + ' KB';
}

function makeBadge(text, bg, color, title) {
	const attrs = {
		'class': 'yukika-badge',
		'style': 'background:' + bg + ';color:' + (color || '#fff') + ';'
	};
	if (title)
		attrs.title = title;
	return E('span', attrs, text);
}

function getProtoTag(sec) {
	const proto = (sec.protocol || 'hysteria2').toLowerCase();
	if (proto === 'hysteria2' || proto === 'hy2')
		return { text: 'Hysteria2', bg: '#6f42c1' };
	if (proto === 'vless') {
		const net = (sec.network || 'tcp').toLowerCase();
		const s = (sec.security || 'tls').toLowerCase();
		if (s === 'reality')
			return { text: 'VLESS-Reality', bg: '#0d6efd' };
		if (net === 'ws')
			return { text: 'VLESS-WS', bg: '#0aa2c0', color: '#fff' };
		return { text: 'VLESS-' + net.toUpperCase(), bg: '#17a2b8' };
	}
	if (proto === 'trojan')
		return { text: 'Trojan', bg: '#fd7e14' };
	return { text: proto.toUpperCase(), bg: '#6c757d' };
}

function moveToolbarAboveTable(sectionEl) {
	if (!sectionEl || !sectionEl.querySelector)
		return sectionEl;
	const tbl = sectionEl.querySelector('.cbi-section-table');
	const bar = sectionEl.querySelector('.cbi-section-create');
	if (tbl && bar && bar.parentNode === tbl.parentNode) {
		bar.classList.add('yukika-toolbar');
		tbl.parentNode.insertBefore(bar, tbl);
	}
	return sectionEl;
}

function renderDelayBadge(info, loading) {
	if (loading)
		return makeBadge(T('测速中...', 'Testing...'), '#5e72e4', '#fff');
	if (!info)
		return makeBadge(T('未测速', 'Untested'), '#6c757d', '#fff');
	if (info.ok && info.ms >= 0) {
		let bg = '#28a745';
		if (info.ms > 450) bg = '#fd7e14';
		else if (info.ms > 220) bg = '#20c997';
		return makeBadge(info.ms + ' ms', bg, '#fff', info.ts ? (T('上次测速：', 'Last tested: ') + info.ts) : '');
	}
	return makeBadge(T('超时 / 失败', 'Timeout'), '#dc3545', '#fff', info.ts ? (T('上次测速：', 'Last tested: ') + info.ts) : '');
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('yukika'),
			callStatus()
		]);
	},

	render: function(data) {
		UI_LANG = getUiLang();
		injectStyles();

		const self = this;
		let statusData = data[1] || {};
		let nodeDelays = {};
		try {
			nodeDelays = JSON.parse(statusData.node_delays_json || '{}') || {};
		} catch (e) {
			nodeDelays = {};
		}
		const nodePingLoading = {};
		const delayCells = {};
		const activeCells = {};
		const shuntNodeCells = {};
		let shuntNodeOpt = null;

		const getNodeDelayRank = function(sid) {
			const info = nodeDelays[sid];
			if (!info)
				return 1000000;
			if (!info.ok || info.ms < 0)
				return 2000000;
			return info.ms;
		};

		const formatNodeOptionLabel = function(nd) {
			const sid = nd['.name'];
			const info = nodeDelays[sid];
			let delayTag = T('[未测速]', '[Untested]');
			if (info) {
				delayTag = (info.ok && info.ms >= 0) ? ('[' + info.ms + 'ms]') : T('[超时]', '[Timeout]');
			}
			const tag = getProtoTag(nd).text;
			const rem = nd.remarks || nd.server || sid;
			const ep = (nd.server || '') + ':' + (nd.port || '443');
			return delayTag + ' ' + rem + ' (' + ep + ') [' + tag + ']';
		};

		const getSortedNodesByDelay = function() {
			return uci.sections('yukika', 'node').slice().sort(function(a, b) {
				return getNodeDelayRank(a['.name']) - getNodeDelayRank(b['.name']);
			});
		};

		const rebuildShuntNodeChoices = function() {
			if (!shuntNodeOpt)
				return;
			shuntNodeOpt.keylist = [];
			shuntNodeOpt.vallist = [];
			shuntNodeOpt.value('_proxy', T('默认主代理（跟随当前节点）', 'Main Proxy (follow active node)'));
			shuntNodeOpt.value('_direct', T('本地宽带直连', 'Direct (Local WAN)'));
			shuntNodeOpt.value('_reject', T('拦截 / 拒绝连接', 'Reject / Block'));
			getSortedNodesByDelay().forEach(function(nd) {
				shuntNodeOpt.value(nd['.name'], formatNodeOptionLabel(nd));
			});
		};

		const switchLang = function(lang) {
			if (lang === UI_LANG)
				return;
			setUiLang(lang);
			window.location.reload();
		};

		const headerBox = E('div', { 'class': 'cbi-section yukika-header' }, [
			E('div', { 'class': 'yukika-header-left' }, [
				E('h2', { 'class': 'yukika-title' }, 'Yukika v1.2.0'),
				E('div', { 'class': 'yukika-subtitle' },
					T('单进程 Sing-Box 1.12 TUN + 内核级 GeoIP 零拷贝直连（支持自定义域名分流、真连接测速与局域网 1070 代理端口）',
					  'Single-process Sing-Box 1.12 TUN + kernel-level GeoIP direct bypass (per-domain shunt routing, real-delay probe & LAN 1070 proxy)'))
			]),
			E('div', { 'class': 'yukika-lang-switch', 'title': T('切换界面语言', 'Switch UI Language') }, [
				E('button', {
					'type': 'button',
					'class': 'yukika-lang-btn' + (UI_LANG === 'zh' ? ' active' : ''),
					'click': function() { switchLang('zh'); }
				}, '中文'),
				E('button', {
					'type': 'button',
					'class': 'yukika-lang-btn' + (UI_LANG === 'en' ? ' active' : ''),
					'click': function() { switchLang('en'); }
				}, 'EN')
			])
		]);

		const statusBox = E('div', { 'id': 'yukika-status-box' });
		const probeBox = E('div', { 'id': 'yukika-probe-box', 'class': 'yukika-probe-grid' });
		const probeResult = {};
		const probeLoading = {};

		const PROBE_SITES = [
			{ key: 'google', label: T('Google（代理）', 'Google (Proxy)'), isDirect: false },
			{ key: 'github', label: T('GitHub（代理）', 'GitHub (Proxy)'), isDirect: false },
			{ key: 'instagram', label: T('Instagram（代理）', 'Instagram (Proxy)'), isDirect: false },
			{ key: 'baidu', label: T('百度（宽带直连）', 'Baidu (Direct)'), isDirect: true }
		];

		let m = new form.Map('yukika');

		const getShuntRefsByNode = function() {
			const map = {};
			uci.sections('yukika', 'shunt_rule').forEach(function(sr) {
				if (sr.enabled === '0')
					return;
				const target = (sr.node || '').trim();
				if (!target || target === '_proxy' || target === '_direct' || target === '_reject')
					return;
				if (!map[target])
					map[target] = [];
				map[target].push(sr.name || sr['.name']);
			});
			return map;
		};

		const countEnabledShunts = function() {
			let n = 0;
			uci.sections('yukika', 'shunt_rule').forEach(function(sr) {
				if (sr.enabled === '0')
					return;
				const hasDom = ((sr.domains || '').trim().length > 0);
				const hasIp = ((sr.ips || '').trim().length > 0);
				if (hasDom || hasIp)
					n++;
			});
			return n;
		};

		const selectedNodes = {};
		let batchDelBtn = null;
		let selectAllChk = null;
		let delaySortDir = 0;

		const updateSelectionUI = function() {
			const count = Object.keys(selectedNodes).length;
			if (batchDelBtn) {
				batchDelBtn.disabled = (count === 0);
				batchDelBtn.textContent = count > 0
					? (T('批量删除 (', 'Delete Selected (') + count + ')')
					: T('批量删除', 'Delete Selected');
			}
			if (selectAllChk) {
				const allChks = document.querySelectorAll('#cbi-yukika-node .yukika-node-chk');
				selectAllChk.checked = (allChks.length > 0 && count === allChks.length);
				selectAllChk.indeterminate = (count > 0 && count < allChks.length);
			}
		};

		const runBatchDelete = function() {
			const ids = Object.keys(selectedNodes);
			if (ids.length === 0)
				return;
			const shuntRefs = getShuntRefsByNode();
			const affectedRules = [];
			ids.forEach(function(id) {
				if (shuntRefs[id]) {
					shuntRefs[id].forEach(function(rname) {
						if (affectedRules.indexOf(rname) < 0)
							affectedRules.push(rname);
					});
				}
			});
			const modalChildren = [
				E('p', { 'class': 'yukika-modal-desc' },
					T('确定要删除选中的 ' + ids.length + ' 个节点吗？此操作不可撤销。',
					  'Delete ' + ids.length + ' selected node(s)? This action cannot be undone.'))
			];
			if (affectedRules.length > 0) {
				modalChildren.push(E('p', {
					'class': 'yukika-modal-desc',
					'style': 'color:#fd7e14;font-weight:600;'
				}, T('提示：选中节点正被分流规则「' + affectedRules.join('、') + '」引用，删除后对应规则将自动回退为默认主代理。',
				     'Note: Selected node(s) are referenced by shunt rule(s) "' + affectedRules.join(', ') + '". They will safely fall back to Main Proxy.')));
			}
			modalChildren.push(E('div', { 'class': 'yukika-modal-actions' }, [
				E('button', { 'class': 'btn cbi-button-neutral', 'click': ui.hideModal }, T('取消', 'Cancel')),
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(self, function() {
						ui.hideModal();
						return callDeleteNodes(ids.join(',')).then(function(res) {
							if (res && res.ok) {
								window.location.reload();
							} else {
								ui.addNotification(null, E('p', (res && res.error) || T('批量删除失败。', 'Batch delete failed.')), 'error');
							}
						});
					})
				}, T('确认删除 (', 'Confirm Delete (') + ids.length + ')')
			]));
			ui.showModal(T('确认批量删除节点', 'Confirm Batch Delete'), modalChildren);
		};

		const getRowSid = function(row) {
			if (!row)
				return '';
			const ds = row.getAttribute('data-sid');
			if (ds)
				return ds;
			const chk = row.querySelector('.yukika-node-chk');
			if (chk && chk.getAttribute('data-sid'))
				return chk.getAttribute('data-sid');
			return (row.id || '').replace(/^cbi-yukika-/, '');
		};

		const DELAY_COL_LABEL = T('延迟(ms)', 'Delay(ms)');
		const SEL_COL_LABEL = T('选择', 'Select');

		const sortNodeTableByDelay = function(sectionEl, thEl) {
			if (!sectionEl)
				return;
			const tbl = sectionEl.querySelector('.cbi-section-table');
			if (!tbl)
				return;
			const rows = Array.prototype.slice.call(tbl.querySelectorAll('.cbi-section-table-row'));
			if (rows.length <= 1)
				return;

			delaySortDir = (delaySortDir === 1) ? -1 : 1;
			if (thEl)
				thEl.textContent = DELAY_COL_LABEL + ' ' + (delaySortDir === 1 ? '↑' : '↓');

			const score = function(sid) {
				const info = nodeDelays[sid];
				if (!info)
					return 2000000000;
				if (!info.ok || info.ms < 0)
					return 1000000000;
				return delaySortDir === 1 ? info.ms : (100000000 - info.ms);
			};

			rows.sort(function(a, b) {
				return score(getRowSid(a)) - score(getRowSid(b));
			});

			const parent = rows[0].parentNode;
			rows.forEach(function(r) { parent.appendChild(r); });

			let prevSid = null;
			rows.forEach(function(r) {
				const sid = getRowSid(r);
				if (sid) {
					if (prevSid)
						uci.move('yukika', sid, prevSid, true);
					prevSid = sid;
				}
			});
		};

		const enhanceNodeSection = function(sectionEl) {
			moveToolbarAboveTable(sectionEl);
			if (!sectionEl || !sectionEl.querySelectorAll)
				return sectionEl;

			const ths = sectionEl.querySelectorAll('.cbi-section-table .th');
			ths.forEach(function(th) {
				const txt = (th.textContent || '').trim();
				if (txt === SEL_COL_LABEL && !th.querySelector('input')) {
					const allChk = E('input', {
						'type': 'checkbox',
						'class': 'yukika-chk',
						'title': T('全选 / 取消全选', 'Select / Deselect All'),
						'change': function(ev) {
							const checked = !!ev.target.checked;
							sectionEl.querySelectorAll('.yukika-node-chk').forEach(function(c) {
								c.checked = checked;
								const sid = c.getAttribute('data-sid');
								if (sid) {
									if (checked) selectedNodes[sid] = true;
									else delete selectedNodes[sid];
								}
							});
							updateSelectionUI();
						}
					});
					selectAllChk = allChk;
					th.innerHTML = '';
					th.appendChild(allChk);
				} else if (txt.indexOf(DELAY_COL_LABEL) === 0 && !th.classList.contains('yukika-sort-th')) {
					th.classList.add('yukika-sort-th');
					th.title = T('点击按延迟升序 / 降序排列', 'Click to sort by delay (asc / desc)');
					th.textContent = DELAY_COL_LABEL + ' ' + (delaySortDir === 1 ? '↑' : (delaySortDir === -1 ? '↓' : '⇅'));
					th.addEventListener('click', function() {
						sortNodeTableByDelay(sectionEl, th);
					});
				}
			});
			updateSelectionUI();
			return sectionEl;
		};

		const saveAndCommit = function() {
			return m.save().then(function() {
				return uci.changes().then(function(changes) {
					if (changes && Object.keys(changes).length > 0)
						return ui.changes.apply(true);
				});
			});
		};

		const updateDelayCell = function(sid) {
			const cell = delayCells[sid];
			if (!cell)
				return;
			cell.innerHTML = '';
			cell.appendChild(renderDelayBadge(nodeDelays[sid], !!nodePingLoading[sid]));
		};

		let pingAllBtn = null;
		let pingAllRunning = false;

		const runNodePing = function(nodeId) {
			if (!nodeId && pingAllRunning)
				return;

			const targets = nodeId
				? [nodeId]
				: uci.sections('yukika', 'node').map(function(s) { return s['.name']; });

			if (targets.length === 0)
				return;

			if (nodeId) {
				nodePingLoading[nodeId] = true;
				updateDelayCell(nodeId);
				return saveAndCommit().then(function() {
					return callNodePing(nodeId);
				}).then(function(res) {
					if (res && res.delays)
						nodeDelays = res.delays;
					nodePingLoading[nodeId] = false;
					updateDelayCell(nodeId);
					rebuildShuntNodeChoices();
					if (typeof refreshShuntNodeCells === 'function')
						refreshShuntNodeCells();
					refreshStatus(statusData);
				}).catch(function(err) {
					nodePingLoading[nodeId] = false;
					updateDelayCell(nodeId);
					ui.addNotification(null, E('p', T('真连接测速异常：', 'Real-delay test error: ') + err.message), 'error');
				});
			}

			pingAllRunning = true;
			const CHUNK_SIZE = 10;
			const total = targets.length;
			let done = 0;

			if (pingAllBtn) {
				pingAllBtn.disabled = true;
				pingAllBtn.textContent = T('测速中 (0/', 'Testing (0/') + total + ')';
			}

			return saveAndCommit().then(function() {
				let chain = Promise.resolve();
				for (let start = 0; start < total; start += CHUNK_SIZE) {
					const chunk = targets.slice(start, start + CHUNK_SIZE);
					chain = chain.then(function() {
						chunk.forEach(function(sid) {
							nodePingLoading[sid] = true;
							updateDelayCell(sid);
						});
						return callNodePing(chunk.join(',')).then(function(res) {
							if (res && res.delays)
								nodeDelays = res.delays;
							done += chunk.length;
							chunk.forEach(function(sid) {
								nodePingLoading[sid] = false;
								updateDelayCell(sid);
							});
							if (pingAllBtn)
								pingAllBtn.textContent = T('测速中 (', 'Testing (') + done + '/' + total + ')';
						}).catch(function() {
							done += chunk.length;
							chunk.forEach(function(sid) {
								nodePingLoading[sid] = false;
								updateDelayCell(sid);
							});
						});
					});
				}
				return chain;
			}).then(function() {
				pingAllRunning = false;
				if (pingAllBtn) {
					pingAllBtn.disabled = false;
					pingAllBtn.textContent = T('一键真连接延迟', 'Test All Delays');
				}
				rebuildShuntNodeChoices();
				if (typeof refreshShuntNodeCells === 'function')
					refreshShuntNodeCells();
				refreshStatus(statusData);
			}).catch(function(err) {
				pingAllRunning = false;
				targets.forEach(function(sid) {
					nodePingLoading[sid] = false;
					updateDelayCell(sid);
				});
				if (pingAllBtn) {
					pingAllBtn.disabled = false;
					pingAllBtn.textContent = T('一键真连接延迟', 'Test All Delays');
				}
				ui.addNotification(null, E('p', T('真连接测速异常：', 'Real-delay test error: ') + err.message), 'error');
			});
		};

		const runSingleProbe = function(siteKey) {
			if (probeLoading[siteKey])
				return;
			probeLoading[siteKey] = true;
			renderProbes();
			callTest(siteKey).then(function(res) {
				probeLoading[siteKey] = false;
				if (res && res[siteKey])
					probeResult[siteKey] = res[siteKey];
				renderProbes();
			}).catch(function(err) {
				probeLoading[siteKey] = false;
				renderProbes();
				ui.addNotification(null, E('p', T('检测调用失败：', 'Probe failed: ') + err.message), 'error');
			});
		};

		const runAllProbes = function() {
			PROBE_SITES.forEach(function(s) { probeLoading[s.key] = true; });
			renderProbes();
			return callTest('').then(function(res) {
				PROBE_SITES.forEach(function(s) {
					probeLoading[s.key] = false;
					if (res && res[s.key])
						probeResult[s.key] = res[s.key];
				});
				renderProbes();
			}).catch(function(err) {
				PROBE_SITES.forEach(function(s) { probeLoading[s.key] = false; });
				renderProbes();
				ui.addNotification(null, E('p', T('检测调用失败：', 'Probe failed: ') + err.message), 'error');
			});
		};

		const renderProbes = function() {
			probeBox.innerHTML = '';
			PROBE_SITES.forEach(function(site) {
				const loading = !!probeLoading[site.key];
				const info = probeResult[site.key];
				let badge;
				if (loading) {
					badge = makeBadge(T('检测中...', 'Testing...'), '#5e72e4', '#fff');
				} else if (!info) {
					badge = makeBadge(T('点击检测', 'Click to Test'), '#6c757d', '#fff');
				} else if (info.ok) {
					const ms = info.latency_ms;
					let bg = '#28a745';
					if (ms > 350) bg = '#fd7e14';
					else if (ms > 180 && !site.isDirect) bg = '#20c997';
					badge = makeBadge(ms + ' ms', bg, '#fff');
				} else {
					badge = makeBadge(T('超时 / 重测', 'Timeout / Retry'), '#dc3545', '#fff');
				}

				const chip = E('div', {
					'class': 'yukika-probe-chip',
					'role': 'button',
					'title': T('点击单独测试 ', 'Click to test ') + site.label,
					'click': function() { runSingleProbe(site.key); }
				}, [
					E('span', { 'class': 'yukika-probe-name' }, site.label),
					badge
				]);
				probeBox.appendChild(chip);
			});
		};

		const openLinkImportModal = function() {
			const ta = E('textarea', {
				'class': 'yukika-modal-ta',
				'placeholder': T(
					'粘贴一条或多条节点链接（每行一条），或直接粘贴 Base64 订阅内容：\n\nhysteria2://password@host:443/?sni=example.com&insecure=1#JP-Hy2\nvless://uuid@cf-ip:443?security=tls&sni=worker.dev&fp=randomized&type=ws&host=worker.dev&path=%2F%3Fed%3D2048#EdgeTunnel\ntrojan://password@host:443?sni=example.com#Backup-Trojan',
					'Paste one or more node URIs (one per line) or raw Base64 subscription text:\n\nhysteria2://password@host:443/?sni=example.com&insecure=1#JP-Hy2\nvless://uuid@cf-ip:443?security=tls&sni=worker.dev&fp=randomized&type=ws&host=worker.dev&path=%2F%3Fed%3D2048#EdgeTunnel\ntrojan://password@host:443?sni=example.com#Backup-Trojan'
				)
			});
			ui.showModal(T('通过分享链接导入节点', 'Import Nodes from Links'), [
				E('p', { 'class': 'yukika-modal-desc' },
					T('支持 hysteria2://、hy2://、vless://（含 EdgeTunnel WS ?ed=2048 与 Reality）、trojan://，支持多行混合批量粘贴或 Base64 内容自动解码。',
					  'Supports hysteria2://, hy2://, vless:// (EdgeTunnel WS ?ed=2048 & Reality), trojan://, multi-line batch paste, and Base64 auto-decode.')),
				ta,
				E('div', { 'class': 'yukika-modal-actions' }, [
					E('button', {
						'class': 'btn cbi-button-neutral',
						'click': ui.hideModal
					}, T('取消', 'Cancel')),
					E('button', {
						'class': 'btn cbi-button-apply',
						'click': ui.createHandlerFn(self, function() {
							const text = (ta.value || '').trim();
							if (!text) {
								ui.addNotification(null, E('p', T('请先粘贴节点链接。', 'Please paste node links first.')), 'warning');
								return;
							}
							return callImportLinks(text).then(function(res) {
								ui.hideModal();
								if (res && res.ok) {
									window.location.reload();
								} else {
									ui.addNotification(null, E('p', (res && res.error) || T('导入失败，请检查链接格式。', 'Import failed. Please check URI format.')), 'error');
								}
							});
						})
					}, T('解析并导入', 'Parse & Import'))
				])
			]);
		};

		const runSubImport = function(subId) {
			ui.showModal(T('正在拉取订阅...', 'Updating Subscriptions...'), [
				E('p', { 'class': 'spinning yukika-modal-desc' },
					T('正在拉取并解析订阅节点（仅更新对应分组，绝不覆盖手动节点），请稍候...',
					  'Fetching and parsing subscription nodes (only replaces nodes in that group; manual nodes are never touched)...'))
			]);
			return saveAndCommit().then(function() {
				return callImportSub(subId || '');
			}).then(function(res) {
				ui.hideModal();
				ui.showModal(res && res.ok ? T('订阅更新完成', 'Subscription Updated') : T('订阅更新失败', 'Subscription Failed'), [
					E('pre', { 'class': 'yukika-modal-pre' },
						(res && (res.output || res.error)) || T('无输出', 'No output')),
					E('div', { 'class': 'yukika-modal-actions' }, [
						E('button', {
							'class': 'btn cbi-button-action',
							'click': function() {
								ui.hideModal();
								if (res && res.ok)
									window.location.reload();
							}
						}, T('确定', 'OK'))
					])
				]);
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', T('订阅拉取异常：', 'Subscription error: ') + err.message), 'error');
			});
		};

		const refreshStatus = function(st) {
			statusData = st || {};
			const running = !!statusData.running;
			const rss = parseFloat(statusData.rss_mb || '0') || 0;
			const rssBg = !running ? '#6c757d' : (rss <= 70 ? '#28a745' : '#fd7e14');
			const mport = parseInt(statusData.mixed_port || '1070', 10) || 0;

			const nodes = getSortedNodesByDelay();
			const curActive = statusData.active_node || uci.get('yukika', 'main', 'active_node') || '';
			const nodeSelect = E('select', {
				'class': 'cbi-input-select yukika-node-select',
				'change': ui.createHandlerFn(self, function(ev) {
					const selEl = ev.target;
					const targetId = selEl.value;
					if (!targetId)
						return;
					selEl.disabled = true;
					return callSwitchNode(targetId).then(function(res) {
						if (res && res.ok) {
							return callStatus().then(refreshStatus);
						} else {
							selEl.disabled = false;
							selEl.value = curActive;
							ui.addNotification(null, E('p', (res && res.error) || T('切换节点失败。', 'Failed to switch node.')), 'error');
						}
					}).catch(function(err) {
						selEl.disabled = false;
						selEl.value = curActive;
						ui.addNotification(null, E('p', T('切换节点异常：', 'Switch error: ') + err.message), 'error');
					});
				})
			});

			if (nodes.length === 0) {
				nodeSelect.appendChild(E('option', { 'value': '' }, T('（尚未添加节点）', '(No nodes configured)')));
			} else {
				nodes.forEach(function(nd) {
					const opt = E('option', { 'value': nd['.name'] }, formatNodeOptionLabel(nd));
					if (nd['.name'] === curActive)
						opt.selected = true;
					nodeSelect.appendChild(opt);
				});
			}

			const btnToggle = E('button', {
				'class': running ? 'btn cbi-button cbi-button-negative' : 'btn cbi-button cbi-button-apply',
				'click': ui.createHandlerFn(self, function(ev) {
					const btn = ev.currentTarget || ev.target;
					if (btn) {
						btn.disabled = true;
						btn.textContent = running ? T('正在暂停...', 'Stopping...') : T('正在开启...', 'Starting...');
					}
					if (running) {
						return callStop().then(function() {
							return callStatus().then(refreshStatus);
						}).catch(function(err) {
							ui.addNotification(null, E('p', T('暂停异常：', 'Stop error: ') + err.message), 'error');
							return callStatus().then(refreshStatus);
						});
					} else {
						return saveAndCommit().then(function() {
							return callStart();
						}).then(function(res) {
							if (!res || !res.ok) {
								ui.addNotification(null, E('p', (res && res.error) ? res.error : T('启动失败，请检查配置与日志。', 'Failed to start. Check config and logs.')), 'error');
							}
							return callStatus().then(refreshStatus);
						}).catch(function(err) {
							ui.addNotification(null, E('p', T('启动异常：', 'Start error: ') + err.message), 'error');
							return callStatus().then(refreshStatus);
						});
					}
				})
			}, running ? T('暂停代理（切回直连）', 'Stop (Direct Mode)') : T('开启代理', 'Start Proxy'));

			const btnRestart = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'disabled': !running ? 'disabled' : null,
				'click': ui.createHandlerFn(self, function(ev) {
					const btn = ev.currentTarget || ev.target;
					if (btn) {
						btn.disabled = true;
						btn.textContent = T('正在重启...', 'Restarting...');
					}
					return saveAndCommit().then(function() {
						return callRestart();
					}).then(function(res) {
						if (!res || !res.ok) {
							ui.addNotification(null, E('p', (res && res.error) ? res.error : T('重启失败。', 'Restart failed.')), 'error');
						}
						return callStatus().then(refreshStatus);
					}).catch(function(err) {
						ui.addNotification(null, E('p', T('重启异常：', 'Restart error: ') + err.message), 'error');
						return callStatus().then(refreshStatus);
					});
				})
			}, T('重启应用', 'Restart'));

			const btnRefresh = E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'click': ui.createHandlerFn(self, function() {
					return callStatus().then(refreshStatus);
				})
			}, T('刷新状态', 'Refresh'));

			const btnProbeAll = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(self, runAllProbes)
			}, T('一键全部检测', 'Test All Sites'));

			const warnBanner = statusData.proxy_conflict
				? E('div', { 'class': 'alert-message warning', 'style': 'margin-bottom:12px;font-size:14px;' },
					T('检测到其他透明代理服务正在运行！请先关闭冲突服务，再开启 Yukika 以避免 DNS 与路由冲突。',
					  'Another transparent proxy service is currently running! Please stop it before starting Yukika to avoid DNS/routing conflicts.'))
				: E('span');

			const badgeItems = [
				E('strong', { 'style': 'font-size:15px;' }, T('运行状态', 'Status')),
				running
					? makeBadge(T('运行中 · PID ', 'Running · PID ') + statusData.pid, '#28a745')
					: makeBadge(T('已暂停（原生直连）', 'Stopped (Direct)'), '#6c757d'),
				makeBadge(T('内存 RSS ', 'RAM RSS ') + (running ? statusData.rss_mb + ' MB' : '0.0 MB'), rssBg),
				makeBadge('TUN ' + (statusData.tun_up ? (statusData.tun_name + ' UP') : T('已销毁', 'DOWN')), statusData.tun_up ? '#17a2b8' : '#6c757d')
			];
			if (mport > 0) {
				badgeItems.push(makeBadge('LAN :' + mport, running ? '#6f42c1' : '#6c757d'));
			}
			const shuntCnt = countEnabledShunts();
			if (shuntCnt > 0) {
				badgeItems.push(makeBadge(T('分流规则 ', 'Shunt Rules: ') + shuntCnt + T(' 条', ''), running ? '#0aa2c0' : '#6c757d'));
			}
			badgeItems.push(makeBadge('sing-box ' + (statusData.singbox_version || '?'), '#343a40'));

			statusBox.innerHTML = '';
			statusBox.appendChild(warnBanner);
			statusBox.appendChild(E('div', { 'class': 'cbi-section yukika-card' }, [
				E('div', { 'class': 'yukika-row' }, [
					E('div', { 'class': 'yukika-badges' }, badgeItems),
					E('div', { 'class': 'yukika-controls' }, [
						E('span', { 'style': 'font-size:14px;font-weight:600;' }, T('当前节点：', 'Active Node:')),
						nodeSelect,
						btnToggle,
						btnRestart,
						btnRefresh
					])
				]),
				E('hr', { 'class': 'yukika-divider' }),
				E('div', { 'class': 'yukika-row' }, [
					E('div', {}, [
						E('strong', { 'style': 'font-size:15px;' }, T('实时连通性测试面板', 'Connectivity Probe')),
						E('span', { 'style': 'margin-left:10px;font-size:13px;opacity:0.75;' },
							T('点击单个站点可单独测速，或点右侧一键并行检测（后台零轮询）',
							  'Click any card to test individually, or click right to probe all in parallel (zero background polling)'))
					]),
					btnProbeAll
				]),
				probeBox
			]));

			renderProbes();
			if (typeof refreshActiveCells === 'function')
				refreshActiveCells();
		};

		// ================================================================
		// Section 1: Multi-Node Management
		// ================================================================
		let sNodes = m.section(form.GridSection, 'node',
			T('代理节点列表（支持多节点热切换）', 'Proxy Nodes (Hot-Switchable)'),
			T('仅当前主节点及已启用分流规则引用的节点会写入 Sing-Box 配置（按需加载，极低内存）。支持 hysteria2://、hy2://、vless://（EdgeTunnel / Reality）、trojan://；拖动 ≡ 排序后请点击底部「保存并应用」。',
			  'Only the active main node and nodes referenced by enabled shunt rules are loaded into Sing-Box (on-demand, minimal RAM). Supports hysteria2://, hy2://, vless:// (EdgeTunnel / Reality), trojan://. Click "Save & Apply" after reordering.'));
		sNodes.anonymous = true;
		sNodes.addremove = true;
		sNodes.sortable = true;
		sNodes.addbtntitle = T('+ 手动新建节点', '+ Add Node');
		sNodes.nodescriptions = true;

		const origNodeAdd = sNodes.renderSectionAdd;
		sNodes.renderSectionAdd = function() {
			const el = origNodeAdd.apply(this, arguments);
			el.classList.add('yukika-toolbar');

			const origAddBtn = el.firstChild;
			const btnImport = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': ui.createHandlerFn(self, openLinkImportModal)
			}, T('+ 通过链接导入', '+ Import Links'));
			const btnSubAll = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(self, function() { return runSubImport(''); })
			}, T('拉取全部订阅', 'Update All Subs'));
			const btnBatchDel = E('button', {
				'class': 'btn cbi-button cbi-button-negative',
				'disabled': 'disabled',
				'click': ui.createHandlerFn(self, runBatchDelete)
			}, T('批量删除', 'Delete Selected'));
			batchDelBtn = btnBatchDel;

			const btnPingAll = E('button', {
				'class': 'btn cbi-button yukika-btn-purple',
				'click': ui.createHandlerFn(self, function() { return runNodePing(''); })
			}, T('一键真连接延迟', 'Test All Delays'));
			pingAllBtn = btnPingAll;

			const leftGroup = E('div', { 'class': 'yukika-toolbar-left' }, [btnImport]);
			if (origAddBtn)
				leftGroup.appendChild(origAddBtn);
			leftGroup.appendChild(btnSubAll);
			leftGroup.appendChild(btnBatchDel);

			el.innerHTML = '';
			el.appendChild(leftGroup);
			el.appendChild(btnPingAll);
			return el;
		};

		const origNodeContents = sNodes.renderContents;
		sNodes.renderContents = function() {
			return Promise.resolve(origNodeContents.apply(this, arguments)).then(enhanceNodeSection);
		};

		let o;

		o = sNodes.option(form.DummyValue, '_sel', SEL_COL_LABEL);
		o.modalonly = false;
		o.rawhtml = true;
		o.textvalue = function(section_id) {
			const chk = E('input', {
				'type': 'checkbox',
				'class': 'yukika-chk yukika-node-chk',
				'data-sid': section_id,
				'change': function(ev) {
					if (ev.target.checked)
						selectedNodes[section_id] = true;
					else
						delete selectedNodes[section_id];
					updateSelectionUI();
				}
			});
			if (selectedNodes[section_id])
				chk.checked = true;
			return chk;
		};

		const renderActiveCellContent = function(section_id) {
			const cur = statusData.active_node || uci.get('yukika', 'main', 'active_node') || '';
			const refs = getShuntRefsByNode()[section_id] || [];
			const mainEl = (cur === section_id)
				? makeBadge(T('使用中', 'Active'), '#28a745')
				: E('button', {
					'class': 'btn cbi-button cbi-button-action yukika-row-btn',
					'click': ui.createHandlerFn(self, function(ev) {
						const btn = ev.currentTarget || ev.target;
						const origTxt = btn ? btn.textContent : '';
						if (btn) {
							btn.disabled = true;
							btn.textContent = T('切换中...', 'Switching...');
						}
						return uci.changes().then(function(changes) {
							if (changes && Object.keys(changes).length > 0)
								return saveAndCommit();
						}).then(function() {
							return callSwitchNode(section_id);
						}).then(function(res) {
							if (res && res.ok) {
								return callStatus().then(refreshStatus);
							} else {
								if (btn) {
									btn.disabled = false;
									btn.textContent = origTxt;
								}
								ui.addNotification(null, E('p', (res && res.error) || T('切换失败。', 'Switch failed.')), 'error');
							}
						}).catch(function(err) {
							if (btn) {
								btn.disabled = false;
								btn.textContent = origTxt;
							}
							ui.addNotification(null, E('p', T('切换异常：', 'Switch error: ') + err.message), 'error');
						});
					})
				}, T('切换启用', 'Use'));
			if (refs.length === 0)
				return [ mainEl ];
			const refText = T('分流: ', 'Shunt: ') + refs[0] + (refs.length > 1 ? (' +' + (refs.length - 1)) : '');
			return [
				mainEl,
				makeBadge(refText, '#0aa2c0', '#fff', T('被自定义分流规则引用：', 'Referenced by shunt rules: ') + refs.join(', '))
			];
		};

		const refreshActiveCells = function() {
			Object.keys(activeCells).forEach(function(sid) {
				const wrap = activeCells[sid];
				if (!wrap)
					return;
				wrap.innerHTML = '';
				renderActiveCellContent(sid).forEach(function(el) {
					wrap.appendChild(el);
				});
			});
		};

		o = sNodes.option(form.DummyValue, '_active', T('当前状态', 'State'));
		o.modalonly = false;
		o.rawhtml = true;
		o.textvalue = function(section_id) {
			const wrap = E('span', { 'class': 'yukika-status-cell' }, renderActiveCellContent(section_id));
			activeCells[section_id] = wrap;
			return wrap;
		};

		o = sNodes.option(form.Value, 'remarks', T('节点备注', 'Remarks'));
		o.rmempty = false;
		o.placeholder = T('例如 JP-Hy2 / EdgeTunnel', 'e.g. JP-Hy2 / EdgeTunnel');

		o = sNodes.option(form.Value, 'server', T('服务器端口', 'Server:Port'));
		o.rmempty = false;
		o.placeholder = T('域名或优选 IP', 'Domain or IP');
		o.textvalue = function(section_id) {
			const srv = uci.get('yukika', section_id, 'server') || '';
			const port = uci.get('yukika', section_id, 'port') || '443';
			return srv + ':' + port;
		};

		o = sNodes.option(form.DummyValue, '_delay', DELAY_COL_LABEL);
		o.modalonly = false;
		o.rawhtml = true;
		o.textvalue = function(section_id) {
			const wrap = E('span', {}, [
				renderDelayBadge(nodeDelays[section_id], !!nodePingLoading[section_id])
			]);
			delayCells[section_id] = wrap;
			return wrap;
		};

		o = sNodes.option(form.ListValue, 'protocol', T('协议', 'Protocol'));
		o.value('hysteria2', T('Hysteria2（推荐主力）', 'Hysteria2 (Recommended)'));
		o.value('vless', T('VLESS（EdgeTunnel WS / Reality）', 'VLESS (EdgeTunnel WS / Reality)'));
		o.value('trojan', 'Trojan');
		o.default = 'hysteria2';
		o.textvalue = function(section_id) {
			const sec = uci.get('yukika', section_id) || {};
			const tag = getProtoTag(sec);
			return makeBadge(tag.text, tag.bg, tag.color);
		};

		o = sNodes.option(form.DummyValue, 'group', T('来源分组', 'Group'));
		o.modalonly = false;
		o.cfgvalue = function(section_id) {
			return uci.get('yukika', section_id, 'group') || T('手动添加', 'Manual');
		};

		o = sNodes.option(form.Flag, 'insecure', T('跳过证书验证', 'Skip Cert Verify'),
			T('自签证书节点（如 Hysteria2 伪装 SNI）请勾选开启。', 'Enable for self-signed TLS certificates (e.g. Hysteria2 custom SNI).'));
		o.modalonly = false;
		o.default = '0';

		o = sNodes.option(form.DummyValue, '_ping', T('测速', 'Test'));
		o.modalonly = false;
		o.rawhtml = true;
		o.textvalue = function(section_id) {
			return E('button', {
				'class': 'btn cbi-button cbi-button-neutral yukika-row-btn',
				'click': ui.createHandlerFn(self, function() {
					return runNodePing(section_id);
				})
			}, T('测速', 'Ping'));
		};

		// Modal-only fields for Node Editor
		o = sNodes.option(form.Value, 'port', T('端口', 'Port'));
		o.modalonly = true;
		o.datatype = 'port';
		o.default = '443';
		o.rmempty = false;

		o = sNodes.option(form.Value, 'password', T('认证密码', 'Password'));
		o.modalonly = true;
		o.password = true;
		o.depends('protocol', 'hysteria2');
		o.depends('protocol', 'trojan');

		o = sNodes.option(form.Value, 'uuid', 'VLESS UUID');
		o.modalonly = true;
		o.depends('protocol', 'vless');

		o = sNodes.option(form.Value, 'flow', T('流控 (flow)', 'Flow'),
			T('Reality 节点常用 xtls-rprx-vision，EdgeTunnel WS 留空。', 'Typically xtls-rprx-vision for Reality; leave empty for EdgeTunnel WS.'));
		o.modalonly = true;
		o.placeholder = T('xtls-rprx-vision（留空表示不启用）', 'xtls-rprx-vision (leave empty to disable)');
		o.depends('protocol', 'vless');

		o = sNodes.option(form.ListValue, 'security', T('传输层加密', 'TLS Security'));
		o.modalonly = true;
		o.value('tls', T('TLS（EdgeTunnel / 常规节点）', 'TLS (EdgeTunnel / Standard)'));
		o.value('reality', 'Reality');
		o.value('none', T('无加密 (none，如 80 端口)', 'None (e.g. port 80)'));
		o.default = 'tls';
		o.depends('protocol', 'vless');

		o = sNodes.option(form.ListValue, 'network', T('传输协议 (type)', 'Transport'));
		o.modalonly = true;
		o.value('tcp', 'TCP');
		o.value('ws', 'WebSocket (ws / EdgeTunnel)');
		o.value('grpc', 'gRPC');
		o.value('httpupgrade', 'HTTPUpgrade');
		o.default = 'tcp';
		o.depends('protocol', 'vless');
		o.depends('protocol', 'trojan');

		o = sNodes.option(form.Value, 'ws_host', T('WS Host / 伪装域名', 'WS Host'),
			T('EdgeTunnel 填你的 Workers / Pages 域名。', 'Workers / Pages hostname for EdgeTunnel.'));
		o.modalonly = true;
		o.depends('network', 'ws');
		o.depends('network', 'httpupgrade');

		o = sNodes.option(form.Value, 'ws_path', T('WS 路径 (path)', 'WS Path'),
			T('默认 /（支持自动提取 ?ed=2048）。', 'Default / (auto-extracts ?ed=2048).'));
		o.modalonly = true;
		o.default = '/';
		o.depends('network', 'ws');
		o.depends('network', 'httpupgrade');

		o = sNodes.option(form.Value, 'ws_ed', 'WS Early Data (ed)',
			T('EdgeTunnel 常用 2048（0 表示不启用）。', 'Commonly 2048 for EdgeTunnel (0 to disable).'));
		o.modalonly = true;
		o.datatype = 'uinteger';
		o.default = '0';
		o.depends('network', 'ws');

		o = sNodes.option(form.Value, 'grpc_service', 'gRPC Service Name');
		o.modalonly = true;
		o.depends('network', 'grpc');

		o = sNodes.option(form.Value, 'sni', T('TLS SNI（伪装域名）', 'TLS SNI'),
			T('留空则默认使用 WS Host 或服务器地址。', 'Defaults to WS Host or Server if empty.'));
		o.modalonly = true;

		o = sNodes.option(form.ListValue, 'fingerprint', T('uTLS 指纹 (fp)', 'uTLS Fingerprint'),
			T('Reality 必选（默认 chrome）；EdgeTunnel 可选 randomized。', 'Required for Reality (default chrome); optional for EdgeTunnel.'));
		o.modalonly = true;
		o.value('', T('默认（不启用）', 'Default (disabled)'));
		o.value('chrome', 'chrome');
		o.value('firefox', 'firefox');
		o.value('safari', 'safari');
		o.value('randomized', 'randomized');
		o.depends('protocol', 'vless');
		o.depends('protocol', 'trojan');

		o = sNodes.option(form.Value, 'pbk', 'Reality Public Key (pbk)');
		o.modalonly = true;
		o.depends({ protocol: 'vless', security: 'reality' });

		o = sNodes.option(form.Value, 'sid', 'Reality Short ID (sid)');
		o.modalonly = true;
		o.depends({ protocol: 'vless', security: 'reality' });

		o = sNodes.option(form.Value, 'up_mbps', T('上行带宽 (Mbps)', 'Upload (Mbps)'),
			T('推荐温和值 15（兼顾短视频/流媒体首包与防 UDP 限速；填 0 使用纯 BBR）。', 'Recommended gentle value 15 (fast streaming start without UDP QoS; set 0 for pure BBR).'));
		o.modalonly = true;
		o.datatype = 'uinteger';
		o.default = '15';
		o.depends('protocol', 'hysteria2');

		o = sNodes.option(form.Value, 'down_mbps', T('下行带宽 (Mbps)', 'Download (Mbps)'),
			T('推荐温和值 50（避免填过高如 200 触发 UDP QoS 限速；填 0 使用纯 BBR）。', 'Recommended gentle value 50 (avoids aggressive UDP QoS throttling; set 0 for pure BBR).'));
		o.modalonly = true;
		o.datatype = 'uinteger';
		o.default = '50';
		o.depends('protocol', 'hysteria2');

		o = sNodes.option(form.Value, 'obfs_password', T('Salamander 混淆密码（可选）', 'Salamander Obfs Password (Optional)'));
		o.modalonly = true;
		o.password = true;
		o.depends('protocol', 'hysteria2');

		// ================================================================
		// Section 2: Custom Per-Site Shunt Rules
		// ================================================================
		let sShunt = m.section(form.GridSection, 'shunt_rule',
			T('自定义分流规则（按域名指定独立节点，可选）', 'Custom Shunt Rules (Per-Domain Node Routing)'),
			T('仅填写在已启用规则中的网站域名/IP 会强制走指定节点（支持 EdgeTunnel / Hysteria2 / Trojan 任意协议；订阅刷新自动按节点备注与地址续接）。其余网站完全维持默认策略（GeoIP 直连、其余走主代理）。修改后请点击底部「保存并应用」生效。',
			  'Only domains/IPs listed in enabled rules are routed to their assigned node (supports any EdgeTunnel / Hysteria2 / Trojan node; auto-rebinds on subscription refresh). All other traffic follows default GeoIP-direct / main proxy routing. Click "Save & Apply" after editing.'));
		sShunt.anonymous = true;
		sShunt.addremove = true;
		sShunt.sortable = true;
		sShunt.addbtntitle = T('+ 添加分流规则', '+ Add Shunt Rule');
		sShunt.nodescriptions = true;

		const origShuntContents = sShunt.renderContents;
		sShunt.renderContents = function() {
			return Promise.resolve(origShuntContents.apply(this, arguments)).then(moveToolbarAboveTable);
		};

		o = sShunt.option(form.Flag, 'enabled', T('启用', 'Enabled'));
		o.default = '1';
		o.editable = true;
		o.rmempty = false;

		o = sShunt.option(form.Value, 'name', T('规则名称', 'Rule Name'));
		o.rmempty = false;
		o.placeholder = T('例如 流媒体 或 AI 专用', 'e.g. Streaming or AI');

		const renderShuntNodeCell = function(section_id) {
			const val = uci.get('yukika', section_id, 'node') || '_proxy';
			if (val === '_proxy')
				return [ makeBadge(T('默认主代理', 'Main Proxy'), '#5e72e4') ];
			if (val === '_direct')
				return [ makeBadge(T('本地宽带直连', 'Direct WAN'), '#28a745') ];
			if (val === '_reject')
				return [ makeBadge(T('拦截 / 拒绝', 'Reject'), '#dc3545') ];
			const nd = uci.get('yukika', val);
			if (nd && nd['.type'] === 'node') {
				const tag = getProtoTag(nd);
				const label = (nd.remarks || nd.server || val) + ' (' + (nd.server || '') + ':' + (nd.port || '443') + ')';
				return [
					makeBadge(tag.text, tag.bg, tag.color),
					E('span', { 'style': 'font-weight:500;' }, label),
					renderDelayBadge(nodeDelays[val], !!nodePingLoading[val])
				];
			}
			const rk = uci.get('yukika', section_id, 'node_remarks') || val;
			return [ makeBadge(T('节点已缺失（回退主代理）: ', 'Node missing (fallback Main): ') + rk, '#fd7e14') ];
		};

		const refreshShuntNodeCells = function() {
			Object.keys(shuntNodeCells).forEach(function(sid) {
				const wrap = shuntNodeCells[sid];
				if (!wrap)
					return;
				wrap.innerHTML = '';
				renderShuntNodeCell(sid).forEach(function(el) {
					wrap.appendChild(el);
				});
			});
		};

		o = sShunt.option(form.ListValue, 'node', T('指定节点', 'Target Node'),
			T('已按真连接延迟从低到高排序并附带服务器地址（支持 EdgeTunnel / Hysteria2 / Trojan），或选择默认主代理 / 宽带直连 / 拦截。',
			  'Sorted by real-connection delay (low to high) with server:port. Choose any node, Main Proxy, Direct, or Reject.'));
		o.default = '_proxy';
		o.rmempty = false;
		shuntNodeOpt = o;
		rebuildShuntNodeChoices();
		o.write = function(section_id, formvalue) {
			uci.set('yukika', section_id, 'node', formvalue);
			if (formvalue && formvalue !== '_proxy' && formvalue !== '_direct' && formvalue !== '_reject') {
				const nd = uci.get('yukika', formvalue);
				if (nd && nd.remarks)
					uci.set('yukika', section_id, 'node_remarks', nd.remarks);
				else
					uci.unset('yukika', section_id, 'node_remarks');
				if (nd && nd.server)
					uci.set('yukika', section_id, 'node_endpoint', nd.server + ':' + (nd.port || '443'));
				else
					uci.unset('yukika', section_id, 'node_endpoint');
			} else {
				uci.unset('yukika', section_id, 'node_remarks');
				uci.unset('yukika', section_id, 'node_endpoint');
			}
		};
		o.textvalue = function(section_id) {
			const wrap = E('span', { 'class': 'yukika-shunt-node-cell' }, renderShuntNodeCell(section_id));
			shuntNodeCells[section_id] = wrap;
			return wrap;
		};

		o = sShunt.option(form.TextValue, 'domains', T('匹配域名', 'Domains'),
			T('每行一个域名后缀（自动匹配主域名及全部子域名，例如 example.com 会自动覆盖 *.example.com）。',
			  'One domain suffix per line (matches apex and all subdomains, e.g. example.com matches *.example.com).'));
		o.rows = 8;
		o.placeholder = 'example.com\nopenai.com\ngithub.com';
		o.textvalue = function(section_id) {
			const raw = uci.get('yukika', section_id, 'domains') || '';
			const items = raw.split(/[\s,]+/).map(function(s) { return s.trim(); })
				.filter(function(s) { return s.length > 0 && s.charAt(0) !== '#'; });
			const rawIps = uci.get('yukika', section_id, 'ips') || '';
			const ips = rawIps.split(/[\s,]+/).map(function(s) { return s.trim(); })
				.filter(function(s) { return s.length > 0 && s.charAt(0) !== '#'; });
			if (items.length === 0 && ips.length === 0)
				return E('span', { 'style': 'opacity:0.6;' }, T('（未填写域名）', '(No domains)'));
			let summary = '';
			if (items.length > 0) {
				summary = items.slice(0, 2).join(', ');
				if (items.length > 2)
					summary += T(' 等共 ' + items.length + ' 个域名', ' (+' + (items.length - 2) + ' more)');
			}
			if (ips.length > 0) {
				summary += (summary ? ' + ' : '') + ips.length + T(' 个 IP', ' IP(s)');
			}
			return E('span', { 'class': 'yukika-shunt-domains', 'title': items.concat(ips).join('\n') }, summary);
		};

		o = sShunt.option(form.TextValue, 'ips', T('匹配 IP / CIDR（可选）', 'IP / CIDR (Optional)'),
			T('每行一个 IP 或 CIDR 网段（平时不需要可直接留空）。', 'One IP or CIDR per line (leave empty if unused).'));
		o.modalonly = true;
		o.rows = 4;
		o.placeholder = T('可选，例如 1.2.3.4 或 104.16.0.0/12', 'Optional, e.g. 1.2.3.4 or 104.16.0.0/12');

		// ================================================================
		// Section 3: Adaptive Subscription Management
		// ================================================================
		let sSubs = m.section(form.GridSection, 'subscription',
			T('自适应订阅管理（EdgeTunnel / Base64 订阅）', 'Subscriptions (EdgeTunnel / Base64)'),
			T('支持添加 EdgeTunnel 自适应订阅或通用 Base64 订阅地址。拉取更新仅替换对应订阅分组节点，绝不影响手动节点。',
			  'Supports EdgeTunnel adaptive and standard Base64 subscription URLs (http/https only). Updating only refreshes nodes in that subscription group.'));
		sSubs.anonymous = true;
		sSubs.addremove = true;
		sSubs.addbtntitle = T('+ 添加订阅链接', '+ Add Subscription');
		sSubs.nodescriptions = true;

		const origSubContents = sSubs.renderContents;
		sSubs.renderContents = function() {
			return Promise.resolve(origSubContents.apply(this, arguments)).then(moveToolbarAboveTable);
		};

		o = sSubs.option(form.Value, 'name', T('订阅名称', 'Name'));
		o.rmempty = false;
		o.placeholder = T('例如 EdgeTunnel 订阅', 'e.g. EdgeTunnel Sub');

		o = sSubs.option(form.Value, 'url', T('订阅地址 (URL)', 'Subscription URL'));
		o.rmempty = false;
		o.placeholder = 'https://your-edgetunnel-domain/sub';

		o = sSubs.option(form.Flag, 'insecure', T('跳过证书验证', 'Skip Cert Verify'));
		o.default = '0';

		o = sSubs.option(form.DummyValue, '_sub_act', T('操作', 'Action'));
		o.modalonly = false;
		o.rawhtml = true;
		o.textvalue = function(section_id) {
			return E('button', {
				'class': 'btn cbi-button cbi-button-action yukika-row-btn',
				'click': ui.createHandlerFn(self, function() {
					return runSubImport(section_id);
				})
			}, T('立即拉取', 'Update Now'));
		};

		// ================================================================
		// Section 4: Core & DNS & Stability Tuning
		// ================================================================
		let sMain = m.section(form.NamedSection, 'main', 'yukika', T('核心分流与 DNS 配置', 'Core Routing & DNS Settings'));
		sMain.anonymous = true;
		sMain.addremove = false;

		sMain.tab('basic', T('分流与性能参数', 'Routing & Performance'));
		sMain.tab('dns', T('DNS 与直连保护', 'DNS & Direct Bypass'));

		o = sMain.taboption('basic', form.ListValue, 'mode', T('分流模式', 'Routing Mode'),
			T('推荐「GeoIP 白名单」：直连网段 IP 在内核层直接放行走原生宽带，其余流量走当前代理节点。',
			  'Recommended: GeoIP Whitelist bypasses direct subnets at kernel level via native WAN and proxies remaining traffic.'));
		o.value('cn_whitelist', T('GeoIP 白名单（推荐：本地直连 + 远端代理）', 'GeoIP Whitelist (Recommended: Local Direct + Remote Proxy)'));
		o.value('gfwlist', T('规则名单模式（仅匹配名单走代理，其余直连）', 'Rule-List Mode (Proxy listed domains only)'));
		o.default = 'cn_whitelist';

		o = sMain.taboption('basic', form.ListValue, 'udp_mode', T('远端 UDP 流量策略', 'Remote UDP Policy'),
			T('推荐「宽带直连」：远端 TCP 与 DNS 走代理，实时语音等非 53/443 UDP 走宽带直连；如节点支持全 UDP 转发可切为「走代理节点」。',
			  'Recommended: Direct WAN sends remote TCP & DNS through proxy while keeping voice/STUN UDP direct (rejects remote QUIC UDP/443 for instant TCP fallback).'));
		o.value('direct', T('宽带直连（推荐：语音直连 + 兼容无 UDP 节点）', 'Direct WAN (Recommended: Voice UDP direct + QUIC fallback)'));
		o.value('proxy', T('走代理节点（需节点服务端开放出站 UDP）', 'Via Proxy (Requires server outbound UDP)'));
		o.default = 'direct';

		o = sMain.taboption('basic', form.Value, 'mixed_port', T('局域网 SOCKS5/HTTP 代理端口', 'LAN SOCKS5/HTTP Mixed Port'),
			T('局域网共享代理端口（供局域网设备或 OpenVPN 等客户端指定代理使用，流量直走当前主代理；填 0 关闭）。',
			  'Shared LAN mixed SOCKS5/HTTP proxy port routed straight through the active main proxy (set 0 to disable).'));
		o.datatype = 'range(0,65535)';
		o.default = '1070';

		o = sMain.taboption('basic', form.ListValue, 'tun_stack', T('TUN 协议栈', 'TUN Stack'),
			T('推荐 system（内存最低、性能最高）。', 'Recommended: system (lowest RAM, highest throughput).'));
		o.value('system', T('system（推荐，低内存高性能）', 'system (Recommended)'));
		o.value('mixed', 'mixed');
		o.value('gvisor', 'gvisor');
		o.default = 'system';

		o = sMain.taboption('basic', form.Value, 'tun_mtu', 'TUN MTU',
			T('默认 1500（与物理网卡对齐，避免巨型帧缓存积压与卡顿）。', 'Default 1500 (matches physical NIC MTU to avoid buffer bloat).'));
		o.datatype = 'range(1280,9000)';
		o.default = '1500';

		o = sMain.taboption('basic', form.Flag, 'auto_redirect', T('启用 nftables 自动重定向 (auto_redirect)', 'Enable nftables auto_redirect'),
			T('默认开启，TCP 吞吐最高且最低内存。', 'Enabled by default for maximum TCP throughput and lowest CPU/RAM.'));
		o.default = '1';

		o = sMain.taboption('basic', form.Value, 'mem_limit', T('Go 内存软上限 (GOMEMLIMIT)', 'Go Soft Memory Limit (GOMEMLIMIT)'),
			T('默认 64MiB（在 1GB 内存设备上彻底消除 GC 抖动卡顿，同时保持极低内存占用）。',
			  'Default 64MiB (prevents Go GC thrashing under load while staying lightweight).'));
		o.default = '64MiB';

		o = sMain.taboption('basic', form.Value, 'gogc', T('GC 回收阈值 (GOGC)', 'GC Target Percentage (GOGC)'),
			T('默认 50，兼顾流畅响应与低内存占用。', 'Default 50, balancing low latency with compact heap usage.'));
		o.datatype = 'range(10,200)';
		o.default = '50';

		o = sMain.taboption('basic', form.ListValue, 'log_level', T('日志级别', 'Log Level'));
		o.value('error', 'error');
		o.value('warn', T('warn（推荐）', 'warn (Recommended)'));
		o.value('info', 'info');
		o.value('debug', T('debug（仅排障）', 'debug (Troubleshooting)'));
		o.default = 'warn';

		o = sMain.taboption('dns', form.Flag, 'game_direct_boost', T('启用自定义直连域名 / IP 规则', 'Enable Custom Direct Domain / IP Lists'),
			T('开启后自动应用下方「自定义直连 / 代理名单」中的全部直连域名（含低延迟在线游戏、Steam/Epic、常见直连站点等）与常用公共 DNS IP。',
			  'Applies the custom direct domain & IP bypass lists configured below (low-latency gaming, Steam/Epic CDNs, public local DNS).'));
		o.default = '1';

		o = sMain.taboption('dns', form.Flag, 'take_over_dnsmasq', T('自动接管 dnsmasq 上游 DNS', 'Auto-Redirect dnsmasq Upstream DNS'),
			T('启动时自动向 dnsmasq 动态 conf-dir 写入临时转发配置，暂停/停止时自动删除还原（不改动 /etc/config/dhcp）。',
			  'Writes a temporary conf-dir drop-in on start and removes it cleanly on stop without touching /etc/config/dhcp.'));
		o.default = '1';

		o = sMain.taboption('dns', form.Value, 'local_dns', T('本地直连 DNS', 'Direct Local DNS'),
			T('严禁填 127.0.0.1 避免回环，推荐 223.5.5.5 或 119.29.29.29。', 'Never use 127.0.0.1 (avoids loop). Recommended: 223.5.5.5 or 119.29.29.29.'));
		o.default = '223.5.5.5';

		o = sMain.taboption('dns', form.ListValue, 'remote_dns_type', T('远端 DNS 协议类型', 'Remote DNS Protocol'),
			T('推荐「TCP DNS 经代理」：流量已走在加密代理隧道中，改用 TCP/53 可彻底避免 DoH HTTP/2 长连接假死导致的网络卡顿。',
			  'Recommended: TCP DNS via Proxy. Already encrypted inside the proxy tunnel, avoiding HTTP/2 DoH long-connection stalls.'));
		o.value('tcp', T('TCP DNS 经代理（推荐：防 DoH 假死，最快最稳）', 'TCP DNS via Proxy (Recommended: fast & stall-free)'));
		o.value('https', T('DoH HTTPS 经代理（兼容传统配置）', 'DoH HTTPS via Proxy (Legacy)'));
		o.default = 'tcp';

		o = sMain.taboption('dns', form.Value, 'remote_dns_server', T('远端 DNS 服务器', 'Remote DNS Server'),
			T('默认 8.8.8.8（全协议通用，完美兼容 Hysteria2 / Reality / EdgeTunnel；注意 Cloudflare EdgeTunnel 节点不支持反连 1.1.1.1）。',
			  'Default 8.8.8.8 (universally compatible with Hysteria2 / Reality / EdgeTunnel; Cloudflare EdgeTunnel blocks dialing 1.1.1.1).'));
		o.default = '8.8.8.8';

		o = sMain.taboption('dns', form.Value, 'remote_dns_path', T('远端 DoH 路径', 'Remote DoH Path'));
		o.default = '/dns-query';
		o.depends('remote_dns_type', 'https');

		o = sMain.taboption('dns', form.Flag, 'filter_aaaa', T('过滤无代理 IPv6 (AAAA)', 'Filter IPv6 (AAAA) Records'),
			T('强制使用 ipv4_only 解析策略，防止无 IPv6 代理环境下出现路由报错。', 'Forces ipv4_only DNS strategy to prevent IPv6 blackholes on IPv4-only proxies.'));
		o.default = '1';

		o = sMain.taboption('dns', form.Value, 'dns_port', T('本地 DNS 监听端口', 'Local DNS Listen Port'),
			T('默认 5353。', 'Default 5353.'));
		o.datatype = 'port';
		o.default = '5353';

		// ================================================================
		// Section 5: Rule Engine & Weekly Schedule & Global Lists
		// ================================================================
		let sRules = m.section(form.NamedSection, 'rules', 'rules', T('规则更新引擎与全局黑白名单', 'Rule Engine & Global Lists'));
		sRules.anonymous = true;
		sRules.addremove = false;

		sRules.tab('rule_engine', T('规则集与每周定时更新', 'Rule Sets & Schedule'));
		sRules.tab('custom', T('自定义直连 / 代理名单', 'Custom Direct / Proxy Lists'));

		o = sRules.taboption('rule_engine', form.DummyValue, '_rule_info', T('当前规则集状态', 'Rule Set Status'));
		o.cfgvalue = function() {
			return E('div', { 'style': 'font-size:14px;line-height:1.7;' }, [
				E('span', {}, T('上次更新：', 'Last Updated: ')),
				E('strong', {}, statusData.rules_updated || T('未更新', 'Never')),
				E('br'),
				E('span', {}, 'geoip-cn.srs: '),
				E('code', {}, formatBytes(statusData.geoip_cn_bytes)),
				E('span', {}, '  |  geosite-cn.srs: '),
				E('code', {}, formatBytes(statusData.geosite_cn_bytes)),
				E('span', {}, '  |  geosite-gfw.srs: '),
				E('code', {}, formatBytes(statusData.geosite_gfw_bytes))
			]);
		};

		o = sRules.taboption('rule_engine', form.ListValue, 'source_mode', T('规则源类型', 'Rule Source Format'));
		o.value('srs', T('Sing-Box 原生 .srs 二进制（推荐，极低内存）', 'Native Sing-Box .srs binary (Recommended)'));
		o.value('text', T('文本规则编译（chnroute + chnroute6 + chnlist + gfwlist）', 'Text lists compiled on-the-fly'));
		o.default = 'srs';

		o = sRules.taboption('rule_engine', form.Value, 'gh_proxy', T('GitHub 镜像加速前缀（可选）', 'GitHub Mirror Prefix (Optional)'),
			T('留空默认智能测序（未开代理优先 jsDelivr CDN，开代理优先 GitHub 原站）。', 'Leave empty for smart ordering (jsDelivr CDN when direct, GitHub raw when proxied).'));
		o.placeholder = T('可选，例如 https://ghfast.top/', 'Optional, e.g. https://ghfast.top/');

		o = sRules.taboption('rule_engine', form.Flag, 'auto_update', T('开启定时自动更新规则（Cron）', 'Scheduled Auto-Update (Cron)'),
			T('独立脚本 /usr/bin/yukika-update.sh 跑完即退出，默认每周二 07:00 更新，不驻留后台进程。',
			  'Runs /usr/bin/yukika-update.sh via cron and exits immediately (default: Tuesday 07:00).'));
		o.default = '1';

		o = sRules.taboption('rule_engine', form.ListValue, 'update_weekday', T('更新周期（星期）', 'Update Day'));
		o.value('2', T('每周二（默认）', 'Tuesday (Default)'));
		o.value('1', T('每周一', 'Monday'));
		o.value('3', T('每周三', 'Wednesday'));
		o.value('4', T('每周四', 'Thursday'));
		o.value('5', T('每周五', 'Friday'));
		o.value('6', T('每周六', 'Saturday'));
		o.value('0', T('每周日', 'Sunday'));
		o.value('*', T('每天', 'Daily'));
		o.default = '2';
		o.depends('auto_update', '1');

		o = sRules.taboption('rule_engine', form.Value, 'update_time', T('更新时间 (HH:MM)', 'Update Time (HH:MM)'));
		o.default = '07:00';
		o.placeholder = '07:00';
		o.depends('auto_update', '1');

		o = sRules.taboption('rule_engine', form.Button, '_btn_update', T('手动更新规则', 'Manual Rule Update'));
		o.inputtitle = T('立即拉取并更新规则', 'Update Rules Now');
		o.inputstyle = 'action';
		o.onclick = ui.createHandlerFn(self, function() {
			ui.showModal(T('正在更新规则集...', 'Updating Rule Sets...'), [
				E('p', { 'class': 'spinning yukika-modal-desc' },
					T('正在运行 /usr/bin/yukika-update.sh，请稍候（通常约 3 秒）...', 'Running /usr/bin/yukika-update.sh, please wait (~3s)...'))
			]);
			return saveAndCommit().then(function() {
				return callUpdateRules();
			}).then(function(res) {
				ui.hideModal();
				ui.showModal(res && res.ok ? T('规则更新成功', 'Rules Updated') : T('规则更新失败', 'Rule Update Failed'), [
					E('pre', { 'class': 'yukika-modal-pre' }, (res && res.output) ? res.output : T('无输出', 'No output')),
					E('div', { 'class': 'yukika-modal-actions' }, [
						E('button', {
							'class': 'btn cbi-button-action',
							'click': function() {
								ui.hideModal();
								callStatus().then(refreshStatus);
							}
						}, T('确定', 'OK'))
					])
				]);
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', T('更新调用异常：', 'Update error: ') + err.message), 'error');
			});
		});

		o = sRules.taboption('rule_engine', form.Button, '_btn_log', T('运行日志', 'Service Logs'));
		o.inputtitle = T('查看最近运行日志', 'View Recent Logs');
		o.inputstyle = 'neutral';
		o.onclick = ui.createHandlerFn(self, function() {
			return callGetLog().then(function(res) {
				ui.showModal(T('Yukika 运行日志（最近 80 条）', 'Yukika Logs (Last 80 Lines)'), [
					E('pre', { 'class': 'yukika-modal-pre' }, (res && res.log) || T('(无日志)', '(No logs)')),
					E('div', { 'class': 'yukika-modal-actions' }, [
						E('button', { 'class': 'btn cbi-button-neutral', 'click': ui.hideModal }, T('关闭', 'Close'))
					])
				]);
			});
		});

		o = sRules.taboption('custom', form.TextValue, 'custom_direct_domains', T('自定义强制直连域名', 'Custom Direct Domains'),
			T('每行一个域名后缀（已预置在线游戏、Steam/Epic/Battle.net 战网、Bilibili 直播、PayPal、Apple/Microsoft/Windows Update、常用本地 DoH/DoT 等，可直接增删修改）。',
			  'One domain suffix per line (pre-populated with online gaming, Steam/Epic/Battle.net, Bilibili Live, PayPal, Apple/Microsoft/Windows Update & local DoH/DoT).'));
		o.rows = 10;
		o.placeholder = 'cn\nqq.com\nbilibili.com';

		o = sRules.taboption('custom', form.TextValue, 'custom_direct_ips', T('自定义强制直连 IP / CIDR', 'Custom Direct IPs / CIDRs'),
			T('每行一个 IP 或网段（已预置常用公共 DNS IP 及暴雪战网核心直连网段，可直接增删修改）。',
			  'One IP or CIDR per line (pre-populated with public local DNS IPs and Battle.net core direct subnets).'));
		o.rows = 7;
		o.placeholder = '114.114.114.114\n223.5.5.5';

		o = sRules.taboption('custom', form.TextValue, 'custom_proxy_domains', T('自定义强制代理域名', 'Custom Proxy Domains'),
			T('每行一个域名后缀，优先级高于直连名单（已预置 googleapis.cn 防止被 .cn 误直连）。',
			  'One domain suffix per line; takes precedence over direct lists (pre-populated with googleapis.cn).'));
		o.rows = 5;
		o.placeholder = 'googleapis.cn\nopenai.com';

		this.handleSaveApply = function() {
			return saveAndCommit().then(function() {
				if (statusData && statusData.running) {
					return callRestart().then(function(res) {
						if (!res || !res.ok)
							ui.addNotification(null, E('p', (res && res.error) || T('配置已保存，但重载失败。', 'Saved, but reload failed.')), 'error');
						return callStatus().then(refreshStatus);
					});
				} else {
					return callRestart().catch(function() {}).then(function() {
						return callStatus().then(refreshStatus);
					});
				}
			});
		};

		return m.render().then(function(formEl) {
			refreshStatus(statusData);
			enhanceNodeSection(formEl.querySelector('#cbi-yukika-node'));
			moveToolbarAboveTable(formEl.querySelector('#cbi-yukika-shunt_rule'));
			moveToolbarAboveTable(formEl.querySelector('#cbi-yukika-subscription'));
			return E('div', { 'class': 'yukika-root' }, [headerBox, statusBox, formEl]);
		});
	}
});
