'use strict';
'require view';
'require fs';
'require uci';
'require ui';
'require rpc';

/*
 * luci-app-samba-gui —— 图形化 Samba 配置
 *
 * 功能（对照原版帖子截图校准）:
 *   - 可视化目录选择器（外置存储/内置存储分组展示、逐层进入、当前位置新建文件夹）
 *   - 添加共享: 共享目录→浏览选择（自动生成共享名称）、权限药丸点选（读写/只读/隐藏）、
 *     访问方式（登录访问/需要账号密码/仅游客可访问）、高级选项默认折叠
 *   - 权限智能联动（只读锁定写掩码；账号方式才可选用户；落盘值强制纠正）
 *   - 内置用户管理（共享用户: 添加/删除/修改密码，成功提示可直接选用"需要账号密码"）
 *   - 自动共享外置硬盘（默认开启；「关闭自动共享外置硬盘」勾选才关闭。保存时立即扫描；热插拔由 hotplug 自动生成；内置存储绝不自动共享；已分享路径绝不重复生成）
 *   - 共享目录列表为表格（序号/名称+U盘自动共享徽章/目录/权限/方式/掩码/允许用户/操作）
 *   - 通用设置保留原版全部选项（接口/调优/同步I/O/macOS/SMBv1/Netbios/AD DC/Winbind/模板编辑）
 *
 * 依赖的辅助脚本: /usr/libexec/samba-gui.sh（经 rpcd file.exec 调用，见 acl.json）
 */

var HELPER = '/usr/libexec/samba-gui.sh';
var TEMPLATE = '/etc/samba/smb.conf.template';

var USERS = [];        /* Samba 用户名列表 */
var MOUNTS = [];       /* [{path, fstype, dev}] 外置存储挂载点 */
var SHARES = [];       /* 本地共享编辑模型 */
var GEN = {};          /* 通用设置 */
var TEMPLATE_TEXT = '';
var TEMPLATE_ORIG = '';   /* 页面加载时的模板基准，未变化则跳过写入（减少 Flash 磨损） */
var DIRTY = false;
var AUTO_SHARE_WAS_ON = false;
var HELPER_OK = true;

var GEN_KEYS_TEXT = [ 'workgroup', 'description', 'interface' ];
var GEN_KEYS_FLAG = [ 'enable_extra_tuning', 'disable_async_io', 'macos',
	'allow_legacy_protocols', 'disable_netbios', 'disable_ad_dc',
	'disable_winbind', 'disable_auto_share' ];

/* ---------------- 辅助脚本调用 ---------------- */

/* rpcd 规则: 带会话的 file exec 不允许携带 env 参数（新版 rpcd 会直接拒绝），
   因此密码作为普通参数传递（fs.exec 走 fork+exec，不经 shell，特殊字符安全） */

function callGui(method, args) {
	args = args || [];
	return fs.exec(HELPER, [ method ].concat(args)).then(function(res) {
		var out = res.stdout || '';
		var lines = out.split('\n');
		var status = lines.shift() || '';
		if (status.indexOf('ERR ') === 0)
			throw new Error(status.substring(4));
		if (status !== 'OK')
			throw new Error('辅助脚本返回异常: ' + out.trim());
		return lines.filter(function(l) { return l !== ''; });
	}, function(fail) {
		HELPER_OK = false;
		throw new Error('无法调用辅助脚本 %s（%s）。请确认已安装 /usr/libexec/samba-gui.sh 并重启过 rpcd。'
			.format(HELPER, (fail && fail.message) ? fail.message : '访问被拒绝'));
	});
}

/* ---------------- 通用工具 ---------------- */

/* 用户名规则（与原版一致）: 字母开头，2-24 位，仅字母/数字/点/下划线 */
function validUsername(name) { return /^[a-zA-Z][a-zA-Z0-9._]{1,23}$/.test(name); }

function validShareName(name) {
	return /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/.test(name) && name.indexOf('..') < 0;
}

function validPath(p) {
	return /^\/[^\n\r"'`;&|><\\]*$/.test(p) && p.indexOf('/../') < 0 && !/\/\.\.?$/.test(p);
}

function validMask(m) { return /^0?[0-7]{3,4}$/.test(m); }

function joinPath(p, n) { return p === '/' ? '/' + n : p + '/' + n; }

function baseName(p) { return p.replace(/\/+$/, '').split('/').pop(); }

/* 由目录路径生成可用的默认共享名 */
function autoShareName(p) {
	var n = baseName(p) || '';
	n = n.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-]+$/g, '');
	return (n && /^[A-Za-z0-9]/.test(n)) ? n : '';
}

function isMount(path) {
	return MOUNTS.some(function(m) { return m.path === path; });
}

function markDirty() {
	DIRTY = true;
	updateDirtyBar();
}

/* 部分主题(如 Argon)未给 .alert-message 定义 CSS transition，LuCI 关闭按钮
   依赖 transitionend 事件才移除节点——结果点了没反应。这里给关闭按钮
   补绑一个「直接移除」兜底逻辑 */
function notifyBox(msg, cls) {
	var box = ui.addNotification(null, E('p', {}, msg), cls);
	/* 事件委托: 不依赖按钮 class（Argon/Kwrt 关闭按钮 class 不一定是 .btn），
	 * 任何按钮点击都直接移除节点，避开 LuCI 依赖 transitionend 的关闭逻辑 */
	box.addEventListener('click', function(ev) {
		var t = ev.target;
		while (t && t !== box && t.tagName !== 'BUTTON') t = t.parentNode;
		if (t && t.tagName === 'BUTTON' && box.parentNode)
			box.parentNode.removeChild(box);
	});
	return box;
}

function notifyError(msg) {
	notifyBox(msg, 'error');
}

function notifyInfo(msg) {
	notifyBox(msg, 'info');
}

function btn(label, cls, cb) {
	var b = E('button', { 'class': 'cbi-button ' + (cls || 'cbi-button-add') }, label);
	b.addEventListener('click', cb);
	return b;
}

/* 掩码友好显示 */
function maskLabel(m) {
	return ({ '0666': '读写', '0777': '读写', '0444': '只读', '0555': '只读' })[m] || m;
}

/* ---------------- 样式 ---------------- */

var CSS = [
	'.sg-wrap { max-width: 1000px; overflow-x: auto; }',
	'.sg-card { background: rgba(63,81,181,0.04); border: 1px solid rgba(63,81,181,0.25);',
	'  border-left: 4px solid #3f51b5; border-radius: 10px; padding: 14px 16px; margin: 0 0 16px 0;',
	'  box-shadow: 0 1px 3px rgba(0,0,0,0.08); min-width: 640px; }',
	'.sg-card > h3, .sg-card > summary > h3 { margin: 0; color: #283593; display: inline; }',
	'.sg-card > summary { cursor: pointer; list-style: none; outline: none; }',
	'.sg-card > summary::-webkit-details-marker { display: none; }',
	'.sg-card > summary:before { content: "▼ "; color: #3f51b5; }',
	'.sg-card:not([open]) > summary:before { content: "▶ "; }',
	'.sg-hint { font-size: 90%; opacity: 0.65; }',
	'.sg-badge { display: inline-block; padding: 0 8px; border-radius: 10px; font-size: 12px;',
	'  margin-right: 6px; border: 1px solid rgba(0,0,0,0.25); vertical-align: middle; }',
	'.sg-badge.blue { background: rgba(63,81,181,0.18); color: #283593; border-color: rgba(63,81,181,0.5); }',
	'.sg-badge.grey { background: rgba(0,0,0,0.08); }',
	'.sg-row { display: flex; align-items: center; padding: 6px 0; border-bottom: 1px dashed rgba(0,0,0,0.1); gap: 10px; flex-wrap: wrap; }',
	'.sg-row:last-child { border-bottom: none; }',
	'.sg-row .grow { flex: 1 1 auto; }',
	'.sg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 8px 18px; }',
	'.sg-field label { display: block; font-weight: bold; margin-bottom: 2px; }',
	'.sg-field input[type="text"], .sg-field input[type="password"] { width: 100%; box-sizing: border-box; }',
	'.sg-flag { display: flex; align-items: flex-start; gap: 6px; }',
	'.sg-flag input[type="checkbox"] { width: 16px; height: 16px; margin: 4px 0 0;',
	'  flex: 0 0 auto; accent-color: #3f51b5; cursor: pointer; }',
	'.sg-pills { display: flex; flex-wrap: wrap; gap: 8px; }',
	'.sg-pill { border: 2px solid rgba(0,0,0,0.2); border-radius: 16px; padding: 5px 16px;',
	'  cursor: pointer; user-select: none; background: rgba(0,0,0,0.03); font-size: 95%; }',
	'.sg-pill:hover { border-color: #3f51b5; }',
	'.sg-pill.sel { border-color: #3f51b5; background: rgba(63,81,181,0.15); color: #283593; font-weight: bold; }',
	'.sg-pathrow { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }',
	'.sg-pathrow input { flex: 1 1 260px; box-sizing: border-box; }',
	'.sg-dirlist { max-height: 320px; overflow-y: auto; border: 1px solid rgba(0,0,0,0.15);',
	'  border-radius: 6px; margin: 8px 0; min-width: 480px; }',
	'.sg-group-h { padding: 5px 10px; background: rgba(63,81,181,0.12); color: #283593;',
	'  font-weight: bold; font-size: 92%; position: sticky; top: 0; }',
	'.sg-dir { padding: 6px 12px; cursor: pointer; display: flex; gap: 8px; align-items: center; }',
	'.sg-dir:hover { background: rgba(63,81,181,0.12); }',
	'.sg-dir .grow { flex: 1 1 auto; }',
	'.sg-file { padding: 6px 12px; opacity: 0.55; }',
	'.sg-crumb { font-weight: bold; padding: 6px 10px; background: rgba(0,0,0,0.05);',
	'  border-radius: 6px; word-break: break-all; }',
	'.sg-applybar { position: sticky; bottom: 0; background: inherit; padding: 10px 4px;',
	'  border-top: 2px solid rgba(63,81,181,0.4); display: flex; gap: 14px; align-items: center; min-width: 640px; }',
	'.sg-users-pick { border: 1px dashed rgba(0,0,0,0.2); border-radius: 6px; padding: 8px 10px; }',
	'.sg-users-pick label { display: inline-block; margin-right: 16px; }',
	'.sg-users-pick input[type="checkbox"] { width: 16px; height: 16px; margin: 0 4px 0 0;',
	'  vertical-align: -3px; accent-color: #3f51b5; cursor: pointer; }',
	'.sg-modal-body { min-width: 520px; max-width: 680px; }',
	'.sg-divider { border: none; border-top: 1px dashed rgba(0,0,0,0.15); margin: 12px 0; }',
	'.sg-table { width: 100%; border-collapse: collapse; min-width: 760px; }',
	'.sg-table th, .sg-table td { padding: 7px 9px; border: 1px solid rgba(0,0,0,0.12); text-align: left; font-size: 95%; }',
	'.sg-table th { background: rgba(63,81,181,0.10); color: #283593; white-space: nowrap; }',
	'.sg-empty { text-align: center; padding: 14px; border: 1px dashed rgba(0,0,0,0.2);',
	'  border-radius: 6px; opacity: 0.7; margin: 8px 0; }'
].join('\n');

/* ---------------- 药丸单选 ---------------- */

function pillSelect(opts, current, cb) {
	var wrap = E('div', { 'class': 'sg-pills' });
	var pills = {};
	function select(v) {
		Object.keys(pills).forEach(function(k) {
			pills[k].classList.toggle('sel', k === v);
		});
	}
	opts.forEach(function(o) {
		var c = E('span', { 'class': 'sg-pill' + (o.v === current ? ' sel' : ''), 'tabindex': '0' }, o.t);
		c.addEventListener('click', function() {
			select(o.v);
			cb(o.v);
		});
		pills[o.v] = c;
		wrap.appendChild(c);
	});
	wrap._select = select;
	return wrap;
}

/* ---------------- 目录选择器 ---------------- */

function showDirPicker(onPick) {
	var st = { path: '/' };
	var crumb = E('div', { 'class': 'sg-crumb' }, '当前路径: /');
	var listEl = E('div', { 'class': 'sg-dirlist' });
	var mkRowWrap = E('div', {});
	var mkInp = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': '输入文件夹名称' });

	function groupHeader(t) { return E('div', { 'class': 'sg-group-h' }, t); }

	function dirRow(label, full, badgeText) {
		var row = E('div', { 'class': 'sg-dir' }, [
			E('span', {}, '📁 ' + label),
			E('span', { 'class': 'grow' }),
			badgeText ? E('span', { 'class': 'sg-badge blue' }, badgeText) : E([])
		]);
		row.addEventListener('click', function() { nav(full); });
		return row;
	}

	/* 本次弹窗会话内的目录列表缓存: 来回导航不再重复 rpcd 调用；
	 * 新建文件夹/打开弹窗时清空，保证不出现陈旧列表 */
	var dirCache = {};

	function renderList(p) {
		if (dirCache[p]) { paint(p, dirCache[p]); return; }
		callGui('listdir', [ p ]).then(function(lines) {
			dirCache[p] = lines;
			paint(p, lines);
		}).catch(function(e) { notifyError(e.message); });
	}

	function paint(p, lines) {
		st.path = p;
		crumb.textContent = '当前路径: ' + p;
		listEl.innerHTML = '';
		var dirs = [], files = [];
		lines.forEach(function(l) {
			var tab = l.indexOf('\t');
			if (tab < 1) return;
			var t = l.substring(0, tab), n = l.substring(tab + 1);
			(t === 'D' ? dirs : files).push(n);
		});
		dirs.sort(function(a, b) { return a.localeCompare(b); });
		files.sort(function(a, b) { return a.localeCompare(b); });

		/* 顶层: 外置存储 / 内置存储 两组展示，与原版一致 */
		if (p === '/') {
			listEl.appendChild(groupHeader('外置存储（U盘/移动硬盘）'));
			if (!MOUNTS.length)
				listEl.appendChild(E('div', { 'class': 'sg-file' }, '（未检测到已挂载的U盘/移动硬盘）'));
			MOUNTS.forEach(function(m) {
				listEl.appendChild(dirRow(baseName(m.path) || m.path, m.path, '外置硬盘/USB'));
			});
			listEl.appendChild(groupHeader('内置存储（路由器内存/系统）'));
		} else if (isMount(p)) {
			listEl.appendChild(groupHeader('外置存储（U盘/移动硬盘）'));
		}

		dirs.forEach(function(n) {
			listEl.appendChild(dirRow(n, joinPath(p, n), isMount(joinPath(p, n)) ? '外置硬盘' : null));
		});
		files.forEach(function(n) {
			listEl.appendChild(E('div', { 'class': 'sg-file' }, '📄 ' + n));
		});
		if (!dirs.length && !files.length && p !== '/')
			listEl.appendChild(E('div', { 'class': 'sg-file' }, '（空目录）'));
	}

	function nav(p) { renderList(p); }

	/* 新建文件夹行（点「＋ 新建文件夹」展开，与原版一致） */
	var mkBtn = btn('创建', 'cbi-button cbi-button-add', function() {
		var n = mkInp.value.trim();
		if (!n) { notifyError('请输入文件夹名称'); return; }
		if (/[\\/'";&|<>`$]/.test(n)) { notifyError('文件夹名称不能包含特殊字符'); return; }
		callGui('mkdir', [ joinPath(st.path, n) ]).then(function() {
			mkInp.value = '';
			dirCache = {};   /* 新建后清缓存，立即能看到新目录 */
			renderList(st.path);
		}).catch(function(e) { notifyError(e.message); });
	});
	mkRowWrap.appendChild(E('div', { 'class': 'sg-pathrow', 'style': 'margin:8px 0' },
		[ mkInp, mkBtn ]));

	var mkToggle = btn('＋ 新建文件夹', 'cbi-button', function() {
		mkRowWrap.style.display = (mkRowWrap.style.display === 'none') ? '' : 'none';
		if (mkRowWrap.style.display !== 'none') mkInp.focus();
	});
	mkRowWrap.style.display = 'none';

	/* 自制独立 overlay：不用 ui.showModal（LuCI 单模态机制会顶掉
	 * 正在编辑的共享对话框，且 hideModal 误删第一个 .modal） */
	var pickContent = E('div', { 'class': 'sg-modal-body', 'style': 'margin:0;padding:0' }, [
		E('div', { 'class': 'sg-hint', 'style': 'padding:8px 12px 0' },
			'点击文件夹名称逐层进入；没有合适的目标时，可点下方「＋ 新建文件夹」在当前位置新创建。'),
		E('div', { 'style': 'padding:8px 12px 0' }, [ crumb ]),
		E('div', { 'style': 'padding:0 12px' }, [ mkRowWrap ]),
		E('div', { 'style': 'padding:0 12px 6px' }, [ listEl ]),
		E('div', { 'class': 'sg-pathrow', 'style': 'margin-top:4px;padding:0 12px 14px' }, [
			mkToggle,
			E('span', { 'class': 'grow' }),
			btn('取消', 'cbi-button', function() { closePicker(); }),
			btn('✓ 选择此目录', 'cbi-button cbi-button-apply important', function() {
				closePicker();
				onPick(st.path);
			})
		])
	]);

	function closePicker() {
		if (pickOverlay.parentNode) pickOverlay.parentNode.removeChild(pickOverlay);
	}

	var pickBox = E('div', { 'style': 'background:#fff;color:#333;border-radius:8px;max-width:560px;width:92%;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 4px 24px rgba(0,0,0,.35)' },
		[ E('div', { 'style': 'font-weight:bold;font-size:15px;padding:14px 12px 4px 12px' }, '选择共享目录'), pickContent ]);
	var pickOverlay = E('div', {
		'style': 'position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,.45);z-index:10010;display:flex;align-items:center;justify-content:center'
	}, [ pickBox ]);
	document.body.appendChild(pickOverlay);

	nav('/');
}

/* ---------------- 共享编辑弹窗 ---------------- */

function showShareDialog(idx) {
	var isNew = (idx < 0);
	var model = isNew
		? { name: '', path: '', perm: 'rw', auth: 'anon', users: [], mask_c: '', mask_d: '',
			recycle: false, vfs_others: [], tm: false, tm_max: '',
			write_users: [], force_root: false, inherit_owner: false }
		: {
			sid: SHARES[idx].sid,
			name: SHARES[idx].name, path: SHARES[idx].path,
			perm: SHARES[idx].perm, auth: SHARES[idx].auth,
			users: SHARES[idx].users.slice(),
			mask_c: SHARES[idx].mask_c || '', mask_d: SHARES[idx].mask_d || '',
			recycle: !!SHARES[idx].recycle,
			vfs_others: (SHARES[idx].vfs_others || []).slice(),
			tm: !!SHARES[idx].tm, tm_max: SHARES[idx].tm_max || '',
			write_users: (SHARES[idx].write_users || []).slice(),
			force_root: !!SHARES[idx].force_root,
			inherit_owner: !!SHARES[idx].inherit_owner
		};

	var dPath = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': model.path,
		'placeholder': '点击右侧「浏览」选择文件夹，无需手动填入' });
	var dName = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': model.name,
		'placeholder': '选择目录后自动生成，可修改' });

	var permBox = pillSelect([
		{ v: 'rw',        t: '读写' },
		{ v: 'ro',        t: '只读' },
		{ v: 'ro_hidden', t: '隐藏（不出现在共享列表）' }
	], model.perm, function(v) { model.perm = v; refreshWriteBox(); });

	function authHintText(v) {
		if (v === 'users')
			return '「需要账号密码」使用页面上方「共享用户」中创建的账号登录（与路由器管理密码无关）';
		if (v === 'guest_ro')
			return '任何人都可以只读访问此共享，无需任何账号';
		return '局域网内任何设备都可访问（按上方权限），仅建议家用网络使用';
	}

	var authBox = pillSelect([
		{ v: 'anon',     t: '登录访问（无需密码）' },
		{ v: 'users',    t: '需要账号密码' },
		{ v: 'guest_ro', t: '仅游客可访问' }
	], model.auth, function(v) {
		model.auth = v;
		authHint.textContent = authHintText(v);
		refreshUsersBox();
	});

	var authHint = E('div', { 'class': 'sg-hint', 'style': 'margin-top:4px' },
		authHintText(model.auth));

	var usersBox = E('div', { 'class': 'sg-users-pick', 'style': 'margin-top:6px' });

	function refreshUsersBox() {
		usersBox.innerHTML = '';
		usersBox.style.display = (model.auth === 'users') ? '' : 'none';
		if (model.auth !== 'users') return;
		if (!USERS.length) {
			usersBox.appendChild(E('div', { 'class': 'sg-hint' },
				'还没有共享用户，请先在上方「共享用户」里添加账号'));
			return;
		}
		USERS.forEach(function(u) {
			var cbx = E('input', { 'type': 'checkbox' });
			cbx.checked = model.users.indexOf(u) >= 0;
			cbx.addEventListener('change', function() {
				if (this.checked) {
					if (model.users.indexOf(u) < 0) model.users.push(u);
				} else {
					model.users = model.users.filter(function(x) { return x !== u; });
				}
			});
			usersBox.appendChild(E('label', {}, [ cbx, u ]));
		});
	}
	refreshUsersBox();

	/* 高级选项（默认不用动） */
	var advC = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': model.mask_c,
		'placeholder': '留空=按访问权限自动（读写0666/只读0444）' });
	var advD = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': model.mask_d,
		'placeholder': '留空=按访问权限自动（读写0777/只读0555）' });
	advC.addEventListener('input', function() { model.mask_c = this.value.trim(); });
	advD.addEventListener('input', function() { model.mask_d = this.value.trim(); });

	/* 实用功能区 */
	var cbxRecycle = E('input', { 'type': 'checkbox' });
	cbxRecycle.checked = model.recycle;
	cbxRecycle.addEventListener('change', function() { model.recycle = this.checked; });

	var cbxTM = E('input', { 'type': 'checkbox' });
	cbxTM.checked = model.tm;
	var tmSizeInput = E('input', { 'type': 'text', 'class': 'cbi-input-text',
		'style': 'width:120px; margin-left:8px', 'value': model.tm_max,
		'placeholder': '留空=不限' });
	tmSizeInput.addEventListener('input', function() { model.tm_max = this.value.trim(); });
	function refreshTMSize() { tmSizeInput.style.display = model.tm ? '' : 'none'; }
	cbxTM.addEventListener('change', function() { model.tm = this.checked; refreshTMSize(); });
	refreshTMSize();

	/* 只读共享的可写账号 (write_list) */
	var writeBox = E('div', { 'class': 'sg-users-pick', 'style': 'margin-top:6px' });
	function refreshWriteBox() {
		writeBox.innerHTML = '';
		writeBox.style.display = (model.perm !== 'rw') ? '' : 'none';
		if (model.perm === 'rw') return;
		if (!USERS.length) {
			writeBox.appendChild(E('div', { 'class': 'sg-hint' },
				'还没有共享用户，请先在上方「共享用户」里添加账号'));
			return;
		}
		USERS.forEach(function(u) {
			var cbx = E('input', { 'type': 'checkbox' });
			cbx.checked = model.write_users.indexOf(u) >= 0;
			cbx.addEventListener('change', function() {
				if (this.checked) {
					if (model.write_users.indexOf(u) < 0) model.write_users.push(u);
				} else {
					model.write_users = model.write_users.filter(function(x) { return x !== u; });
				}
			});
			writeBox.appendChild(E('label', {}, [ cbx, u ]));
		});
	}
	refreshWriteBox();

	/* 高级开关: force_root / inherit_owner */
	var cbxForceRoot = E('input', { 'type': 'checkbox' });
	cbxForceRoot.checked = model.force_root;
	cbxForceRoot.addEventListener('change', function() { model.force_root = this.checked; });
	var cbxInheritOwner = E('input', { 'type': 'checkbox' });
	cbxInheritOwner.checked = model.inherit_owner;
	cbxInheritOwner.addEventListener('change', function() { model.inherit_owner = this.checked; });

	var saveBtn = btn('保存并生效', 'cbi-button cbi-button-apply important', function() {
		var name = dName.value.trim();
		var path = dPath.value.trim();
		if (!validPath(path)) { notifyError('目录路径不合法'); return; }
		if (!name) {
			name = autoShareName(path);
			if (!name) { notifyError('共享名称不合法，请手动填写（建议用英文字母开头）'); return; }
		}
		if (!validShareName(name)) {
			notifyError('共享名称不合法: 字母或数字开头，可含字母/数字/空格/._-，不超过 32 字符（请勿用中文）');
			return;
		}
		var clash = SHARES.some(function(s, i) {
			return s.name === name && (isNew || i !== idx);
		});
		if (clash) { notifyError('共享名称 "%s" 已存在'.format(name)); return; }
		if (model.mask_c && !validMask(model.mask_c)) { notifyError('创建掩码不合法（应为 0666 这样的八进制）'); return; }
		if (model.mask_d && !validMask(model.mask_d)) { notifyError('目录掩码不合法（应为 0777 这样的八进制）'); return; }
		if (model.auth === 'users' && !model.users.length) {
			notifyError('访问方式为「需要账号密码」时，至少要勾选一个用户（可在上方"共享用户"里添加）');
			return;
		}
		if (model.tm && model.tm_max && !/^\d+$/.test(model.tm_max)) {
			notifyError('备份容量上限应为纯数字（单位 GB）');
			return;
		}
		model.name = name;
		model.path = path;
		if (isNew) SHARES.push(model); else SHARES[idx] = model;
		markDirty();
		renderSharesArea();
		ui.hideModal();
	});

	ui.showModal(isNew ? '＋ 添加共享' : '编辑共享: ' + model.name,
		E('div', { 'class': 'sg-modal-body' }, [
			E('div', { 'class': 'sg-field' }, [
				E('label', {}, '共享目录 *'),
				E('div', { 'class': 'sg-pathrow' }, [
					dPath,
					btn('📁 浏览…', 'cbi-button cbi-button-apply', function() {
						showDirPicker(function(p) {
							dPath.value = p;
							if (!dName.value.trim()) {
								var n = autoShareName(p);
								if (n) dName.value = n;
							}
						});
					})
				])
			]),
			E('div', { 'class': 'sg-field', 'style': 'margin-top:10px' }, [
				E('label', {}, '共享名称'),
				dName,
				E('div', { 'class': 'sg-hint' }, '共享名称将会显示在局域网设置上，请勿用中文')
			]),
		E('hr', { 'class': 'sg-divider' }),
		E('div', { 'class': 'sg-field' }, [
			E('label', {}, '访问权限'),
			permBox
		]),
		E('div', { 'class': 'sg-field', 'style': 'margin-top:10px' }, [
			E('label', {}, '访问方式'),
			authBox,
			authHint
		]),
		usersBox,
		E('hr', { 'class': 'sg-divider' }),
		E('div', { 'class': 'sg-field' }, [
			E('label', {}, '实用功能'),
			E('div', { 'class': 'sg-flag' }, [ cbxRecycle,
				E('span', {}, '♻️ 回收站（删除的文件进入共享目录下的 .recycle 文件夹，保留目录层级，同名自动存副本）') ]),
			E('div', { 'class': 'sg-flag', 'style': 'margin-top:6px' }, [ cbxTM,
				E('span', {}, '🕐 用作 macOS 时间机器备份（Time Machine）') ]),
			E('div', { 'style': 'margin-left:24px; margin-top:2px' }, [
				tmSizeInput,
				E('div', { 'class': 'sg-hint' }, '备份容量上限（GB）。开启后将自动启用全局「macOS 兼容」选项（catia/fruit）')
			])
		]),
		E('div', { 'class': 'sg-field', 'style': 'margin-top:10px' }, [
			E('label', {}, '只读共享的可写账号'),
			writeBox,
			E('div', { 'class': 'sg-hint', 'style': 'margin-top:4px' },
				'共享为「只读/隐藏」时可指定仍能写入的账号；读写共享无需设置')
		]),
		E('details', { 'style': 'margin-top:12px' }, [
			E('summary', { 'style': 'cursor:pointer; font-weight:bold' }, '高级选项（默认不用动）'),
			E('div', { 'class': 'sg-field', 'style': 'margin-top:8px' }, [
				E('div', { 'class': 'sg-flag' }, [ cbxForceRoot,
					E('span', {}, '以 root 身份访问共享文件（force_root）') ]),
				E('div', { 'class': 'sg-hint' }, '解决 NAS 盘权限与账号对不上导致的无法读写问题；⚠ 有安全风险，建议只在家用网络开启')
			]),
			E('div', { 'class': 'sg-field', 'style': 'margin-top:6px' }, [
				E('div', { 'class': 'sg-flag' }, [ cbxInheritOwner,
					E('span', {}, '新建文件继承共享所有者（inherit_owner）') ])
			]),
			E('div', { 'class': 'sg-field', 'style': 'margin-top:6px' }, [
				E('label', {}, '创建文件权限掩码'), advC,
				E('div', { 'class': 'sg-hint' }, '选「只读」时写权限掩码会自动锁定；此处仅在有特殊需求时手动覆盖')
			]),
			E('div', { 'class': 'sg-field', 'style': 'margin-top:6px' }, [
				E('label', {}, '目录权限掩码'), advD
			])
		]),
			E('div', { 'class': 'sg-pathrow', 'style': 'margin-top:14px' }, [
				E('span', { 'class': 'grow' }),
				btn('取消', 'cbi-button', function() { ui.hideModal(); }),
				saveBtn
			])
		]));
}

/* ---------------- 共享目录列表（表格，与原版一致） ---------------- */

var sharesArea = null;

function renderSharesArea() {
	if (!sharesArea) return;
	sharesArea.innerHTML = '';

	if (!SHARES.length) {
		sharesArea.appendChild(E('div', { 'class': 'sg-empty' },
			'还没有共享目录。点击下方「＋添加共享」；自动共享外置硬盘默认开启，保存后已挂载的U盘/移动硬盘会自动出现在列表中。'));
	} else {
		var thead = E('tr', {}, [
			E('th', {}, '序号'), E('th', {}, '共享名称'), E('th', {}, '共享目录'),
			E('th', {}, '访问权限'), E('th', {}, '访问方式'),
			E('th', {}, '创建文件权限'), E('th', {}, '目录权限'),
			E('th', {}, '允许用户'), E('th', {}, '功能'), E('th', {}, '操作')
		]);
		var tbody = E('tbody', {});
		SHARES.forEach(function(s, i) {
			var nameCell = E('td', {}, [
				E('b', {}, s.name), ' ',
				isMount(s.path) ? E('span', { 'class': 'sg-badge blue' }, 'U盘自动共享') : E([])
			]);
			var permText = { rw: '读写', ro: '只读', ro_hidden: '隐藏' }[s.perm] || s.perm;
			var authText = { anon: '匿名', users: '账号密码', guest_ro: '仅游客' }[s.auth] || s.auth;
			var usersText = (s.auth === 'users') ? (s.users.join(', ') || '（未选择）') : '所有';
			/* 功能徽章 */
			var badges = [];
			if (s.recycle) badges.push(E('span', { 'class': 'sg-badge blue' }, '♻️ 回收站'));
			if (s.tm) badges.push(' ', E('span', { 'class': 'sg-badge blue' }, '🕐 TM'));
			if ((s.write_users || []).length)
				badges.push(' ', E('span', { 'class': 'sg-badge grey' }, '✍️ ' + s.write_users.join(',')));
			if (s.force_root) badges.push(' ', E('span', { 'class': 'sg-badge grey' }, '🔧root'));
			tbody.appendChild(E('tr', {}, [
				E('td', {}, String(i + 1)),
				nameCell,
				E('td', {}, s.path),
				E('td', {}, permText),
				E('td', {}, authText),
				E('td', {}, maskLabel(s.mask_c || (s.perm === 'rw' ? '0666' : '0444'))),
				E('td', {}, maskLabel(s.mask_d || (s.perm === 'rw' ? '0777' : '0555'))),
				E('td', {}, usersText),
				E('td', {}, badges),
				E('td', {}, [
					btn('编辑', 'cbi-button cbi-button-edit', function() { showShareDialog(i); }), ' ',
					btn('删除', 'cbi-button cbi-button-remove', function() {
						ui.showModal('删除共享',
							E('div', { 'class': 'sg-modal-body' }, [
								E('p', {}, '确定删除共享 "%s"（%s）吗？'.format(s.name, s.path)),
								E('div', { 'class': 'sg-pathrow' }, [
									btn('删除', 'cbi-button cbi-button-negative important', function() {
										SHARES.splice(i, 1);
										markDirty();
										renderSharesArea();
										ui.hideModal();
									}),
									btn('取消', 'cbi-button', function() { ui.hideModal(); })
								])
							]));
					})
				])
			]));
		});
		sharesArea.appendChild(E('table', { 'class': 'sg-table' }, [ E('thead', {}, thead), tbody ]));
	}

	sharesArea.appendChild(E('div', { 'style': 'margin-top:10px' },
		btn('＋ 添加共享', 'cbi-button cbi-button-add important', function() { showShareDialog(-1); })));
}

/* ---------------- 共享用户（账号密码） ---------------- */

var usersArea = null;

function renderUsersArea() {
	if (!usersArea) return;
	usersArea.innerHTML = '';

	if (!USERS.length) {
		usersArea.appendChild(E('div', { 'class': 'sg-empty' },
			'还没有共享用户，添加后，共享就可以选择「需要账号密码」了。'));
	} else {
		USERS.forEach(function(u) {
			usersArea.appendChild(E('div', { 'class': 'sg-row' }, [
				E('span', { 'class': 'grow' }, '👤 ' + u),
				btn('修改密码', 'cbi-button cbi-button-edit', function() { showPasswdDialog(u); }),
				btn('删除', 'cbi-button cbi-button-remove', function() {
					ui.showModal('删除用户',
						E('div', { 'class': 'sg-modal-body' }, [
							E('p', {}, '确定删除共享用户 "%s" 吗？该账号将立即无法登录共享。'.format(u)),
							E('div', { 'class': 'sg-pathrow' }, [
								btn('删除', 'cbi-button cbi-button-negative important', function() {
									callGui('deluser', [ u ]).then(function() {
										return refreshUsers();
									}).then(renderUsersArea).catch(function(e) { notifyError(e.message); });
									ui.hideModal();
								}),
								btn('取消', 'cbi-button', function() { ui.hideModal(); })
							])
						]));
				})
			]));
		});
	}
}

function refreshUsers() {
	return callGui('users').then(function(lines) {
		USERS = lines;
		HELPER_OK = true;
	}, function(e) {
		HELPER_OK = false;
		throw e;
	});
}

function showPasswdDialog(u) {
	var p1 = E('input', { 'type': 'password', 'class': 'cbi-input-text', 'placeholder': '新密码（至少5位）' });
	var p2 = E('input', { 'type': 'password', 'class': 'cbi-input-text', 'placeholder': '确认新密码' });
	ui.showModal('修改用户密码: ' + u,
		E('div', { 'class': 'sg-modal-body' }, [
			E('div', { 'class': 'sg-field' }, [ E('label', {}, '新密码'), p1 ]),
			E('div', { 'class': 'sg-field', 'style': 'margin-top:6px' }, [ E('label', {}, '确认密码'), p2 ]),
			E('div', { 'class': 'sg-pathrow', 'style': 'margin-top:12px' }, [
				btn('保存', 'cbi-button cbi-button-apply important', function() {
					if (p1.value.length < 5) { notifyError('密码太短（至少 5 位）'); return; }
					if (p1.value !== p2.value) { notifyError('两次输入的密码不一致'); return; }
					callGui('passwd', [ u, p1.value ]).then(function() {
						ui.hideModal();
						notifyInfo('用户 "%s" 的密码已修改'.format(u));
					}).catch(function(e) { notifyError(e.message); });
				}),
				btn('取消', 'cbi-button cbi-button-negative', function() { ui.hideModal(); })
			])
		]));
}


function addUserForm() {
	var inName = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': '用户名，如 bob' });
	var inPass = E('input', { 'type': 'password', 'class': 'cbi-input-text', 'placeholder': '密码（至少5位）' });

	var addBtn = btn('＋ 添加用户', 'cbi-button cbi-button-add important', function() {
		var name = inName.value.trim();
		if (!validUsername(name)) {
			notifyError('用户名不合法: 以字母开头，2-24 位，只能包含字母、数字、点、下划线（Linux 限制: 不能以数字开头、不能用中文）');
			return;
		}
		if (name === 'root') { notifyError('系统默认禁止 root 访问共享，请创建普通用户名'); return; }
		if (inPass.value.length < 5) { notifyError('密码太短（至少 5 位）'); return; }
		addBtn.disabled = true;
		callGui('adduser', [ name, inPass.value ]).then(function() {
			inName.value = inPass.value = '';
			return refreshUsers();
		}).then(function() {
			renderUsersArea();
			notifyInfo('✓ 用户 %s 已创建，现在可以在共享中选择「需要账号密码」了'.format(name));
		}).catch(function(e) {
			notifyError(e.message);
		}).finally(function() { addBtn.disabled = false; });
	});

	return E('div', {}, [
		E('div', { 'class': 'sg-grid', 'style': 'margin-top:6px' }, [
			E('div', { 'class': 'sg-field' }, [ E('label', {}, '用户名'), inName ]),
			E('div', { 'class': 'sg-field' }, [ E('label', {}, '密码'), inPass ]),
			E('div', { 'class': 'sg-field' }, [ E('label', {}, '\u00a0'), addBtn ])
		]),
		E('div', { 'class': 'sg-hint', 'style': 'margin-top:6px' },
			'用户名规则: 以字母开头，2-24位，只能包含字母、数字、点、下划线（不能纯数字，不能用中文）；密码至少 5 位。添加失败会提示具体原因。')
	]);
}

/* ---------------- 通用设置（不常用） ---------------- */

function fieldText(key, label, hint, placeholder) {
	var inp = E('input', { 'type': 'text', 'class': 'cbi-input-text',
		'value': GEN[key] || '', 'placeholder': placeholder || '' });
	inp.addEventListener('input', function() { GEN[key] = this.value; markDirty(); });
	return E('div', { 'class': 'sg-field' }, [
		E('label', {}, label), inp,
		hint ? E('div', { 'class': 'sg-hint' }, hint) : E([])
	]);
}

function fieldFlag(key, label, hint) {
	var cb = E('input', { 'type': 'checkbox' });
	cb.checked = (GEN[key] === '1');
	cb.addEventListener('change', function() {
		GEN[key] = this.checked ? '1' : '0';
		markDirty();
		if (key === 'disable_auto_share' && !this.checked && !AUTO_SHARE_WAS_ON)
			notifyInfo('已开启自动共享: 点击「保存并应用」后会立即扫描已挂载的U盘并生成共享；以后插入U盘也会自动生成（在共享目录列表中带蓝色「U盘自动共享」标记）。内置存储绝不自动共享。');
	});
	return E('div', { 'class': 'sg-flag' }, [
		cb,
		E('div', {}, [
			E('div', {}, label),
			hint ? E('div', { 'class': 'sg-hint' }, hint) : E([])
		])
	]);
}

/* ---------------- 应用 / 保存 ---------------- */

/* 幂等补齐模板中的实用功能全局参数（已有则跳过，不覆盖用户修改）。
 * 回收站参数写在 [global]，对加载了 recycle 模块的共享生效（share 未定义时回退全局）。 */
function ensureTemplateFeatures(text) {
	var t = text.replace(/\r\n/g, '\n');
	var add = [];
	function has(rx) { return rx.test(t); }
	if (!has(/^\trecycle:repository\b/m)) add.push('\trecycle:repository = .recycle');
	if (!has(/^\trecycle:keeptree\b/m))   add.push('\trecycle:keeptree = yes');
	if (!has(/^\trecycle:versions\b/m))   add.push('\trecycle:versions = yes');
	if (!has(/^\trecycle:maxsize\b/m))    add.push('\trecycle:maxsize = 0');
	if (!has(/^\tdeadtime\b/m))           add.push('\tdeadtime = 15');
	if (!has(/^\thide unreadable\b/m))    add.push('\thide unreadable = yes');
	if (!add.length) return t;
	return t.replace(/\s*$/, '\n\n' + add.join('\n') + '\n');
}

/* TEMP DIAG */
function sgDiag(t) {
	var d = document.getElementById('sg-diagbox');
	if (!d) {
		d = document.createElement('div');
		d.id = 'sg-diagbox';
		d.style.cssText = 'position:fixed;bottom:0;left:0;background:#000;color:#0f0;font-size:11px;z-index:99999;padding:2px;max-width:100%;overflow:hidden';
		document.body.appendChild(d);
	}
	d.textContent = t;
}

function applyAll() {
	sgDiag('DIAG: applyAll entered');
	/* 校验 */
	var names = {};
	for (var i = 0; i < SHARES.length; i++) {
		if (!validShareName(SHARES[i].name)) { notifyError('共享 ' + (i + 1) + ' 名称不合法'); return; }
		if (names[SHARES[i].name]) { notifyError('共享名称 "%s" 重复'.format(SHARES[i].name)); return; }
		names[SHARES[i].name] = 1;
		if (!validPath(SHARES[i].path)) { notifyError('共享 "%s" 的路径不合法'.format(SHARES[i].name)); return; }
	}

	var applyBtn = document.getElementById('sg-apply');
	if (applyBtn) { applyBtn.disabled = true; applyBtn.textContent = '正在应用…'; }
	var gBtn = document.getElementById('sg-apply-general');
	if (gBtn) { gBtn.disabled = true; gBtn.textContent = '正在应用…'; }

	var chain = Promise.resolve();

	chain = chain.then(function() {
		/* 写通用设置 */
		var sec = uci.sections('samba4', 'samba')[0];
		if (!sec)
			sec = { '.name': uci.add('samba4', 'samba') };

		GEN_KEYS_TEXT.forEach(function(k) {
			var v = (GEN[k] || '').trim();
			if (v === '') uci.unset('samba4', sec['.name'], k);
			else uci.set('samba4', sec['.name'], k, v);
		});
		GEN_KEYS_FLAG.forEach(function(k) {
			uci.set('samba4', sec['.name'], k, GEN[k] === '1' ? '1' : '0');
		});

		/* 更新共享: 已存在的 section 就地更新（保留 force_root/unishare/write_list
		 * 等本界面不管的选项），只删除用户明确删除的共享 */
		var exist = {};
		uci.sections('samba4', 'sambashare').forEach(function(s) {
			exist[s['.name']] = s;
		});
		var keepSids = {};
		SHARES.forEach(function(s) {
			var sid = s.sid;
			if (!sid || !exist[sid]) {
				sid = uci.add('samba4', 'sambashare');
				s.sid = sid;
			}
			keepSids[sid] = 1;
			var ro = (s.perm !== 'rw') ? 'yes' : 'no';
			uci.set('samba4', sid, 'name', s.name);
			uci.set('samba4', sid, 'path', s.path);
			uci.set('samba4', sid, 'read_only', ro);
			uci.set('samba4', sid, 'browseable', s.perm === 'ro_hidden' ? 'no' : 'yes');
			/* 联动落盘: 只读 → 写掩码锁定（高级选项里手填的合法掩码优先） */
			uci.set('samba4', sid, 'create_mask',
				validMask(s.mask_c) ? s.mask_c : (ro === 'yes' ? '0444' : '0666'));
			uci.set('samba4', sid, 'dir_mask',
				validMask(s.mask_d) ? s.mask_d : (ro === 'yes' ? '0555' : '0777'));
			if (s.auth === 'users') {
				uci.set('samba4', sid, 'guest_ok', 'no');
				uci.set('samba4', sid, 'users', s.users.join(','));
			} else {
				uci.set('samba4', sid, 'guest_ok', 'yes');
				uci.set('samba4', sid, 'guest_only', s.auth === 'guest_ro' ? 'yes' : 'no');
			}
			/* 实用功能 */
			var vfsArr = (s.vfs_others || []).slice();
			if (s.recycle && vfsArr.indexOf('recycle') < 0) vfsArr.push('recycle');
			if (vfsArr.length) uci.set('samba4', sid, 'vfs_objects', vfsArr.join(' '));
			else uci.unset('samba4', sid, 'vfs_objects');
			if (s.tm) {
				uci.set('samba4', sid, 'timemachine', '1');
				if (/^\d+$/.test(s.tm_max || ''))
					uci.set('samba4', sid, 'timemachine_maxsize', s.tm_max);
				else
					uci.unset('samba4', sid, 'timemachine_maxsize');
				/* Time Machine 依赖全局 macOS 兼容(fruit) */
				uci.set('samba4', sec['.name'], 'macos', '1');
			} else {
				uci.unset('samba4', sid, 'timemachine');
				uci.unset('samba4', sid, 'timemachine_maxsize');
			}
			if ((s.write_users || []).length)
				uci.set('samba4', sid, 'write_list', s.write_users.join(','));
			else
				uci.unset('samba4', sid, 'write_list');
			if (s.force_root) uci.set('samba4', sid, 'force_root', '1');
			else uci.unset('samba4', sid, 'force_root');
			if (s.inherit_owner) uci.set('samba4', sid, 'inherit_owner', 'yes');
			else uci.unset('samba4', sid, 'inherit_owner');
		});
		Object.keys(exist).forEach(function(sid) {
			/* 删除整个共享 section 用 remove(2参数)；删除选项用 unset(3参数) */
			if (!keepSids[sid]) uci.remove('samba4', sid);
		});
		return uci.save().then(function() { sgDiag('DIAG: save done'); });
	});

	chain = chain.then(function() {
		/* 模板与基准一致（含幂等补齐后的结果）时跳过写入；必须在 reload 前落盘 */
		var tNew = ensureTemplateFeatures(TEMPLATE_TEXT);
		if (tNew === TEMPLATE_ORIG.replace(/\r\n/g, '\n')) return;
		TEMPLATE_ORIG = tNew;
		return fs.write(TEMPLATE, tNew);
	});

	chain = chain.then(function() {
		/* rpcd 端 commit + 服务 reload。
		 * ⚠ 不能用 CLI「uci commit」：Kwrt 24.10 的 rpcd 把会话级未提交变更
		 * 存在 /var/run/rpcd/uci-<session>/，CLI uci 只看 /tmp/.uci，提交是空操作。
		 * ⚠ 不用 LuCI 默认的 rollback 模式 uci.apply(15)：实测本机 rollback 模式
		 * 会因 confirm 校验失败而 15 秒后自动回滚（config 还原、delta 复活）。
		 * 改用 rollback:false 直接提交（uci apply 标准行为：commit + 触发服务 reload），
		 * 无待应用变更时 rpcd 返回 NOT_FOUND(5)，视为正常跳过。 */
		var callApplyPlain = rpc.declare({
			object: 'uci',
			method: 'apply',
			params: [ 'rollback', 'timeout' ],
			expect: { '': 0 }
		});
		/* TEMP DIAG */
		sgDiag('DIAG: before-apply');
		return callApplyPlain(false, 15).then(function(rv) {
			sgDiag('DIAG: apply-rv=' + JSON.stringify(rv));
			return uci.changes().then(function(ch) {
				sgDiag('DIAG: after-changes=' + JSON.stringify(ch).slice(0, 160));
			});
		}).catch(function(err) {
			sgDiag('DIAG: apply-err=' + String(err));
			/* 5=NOT_FOUND：会话无待应用变更（纯浏览后点保存等），不算错误 */
			if (String(err) === '5') return;
			throw err;
		});
	});

	chain = chain.then(function() {
		/* uci.apply 已触发 samba reload；再显式 reload 一次确保模板变更也被加载 */
		return fs.exec('/etc/init.d/samba4', [ 'reload' ]);
	});

	chain = chain.then(function() {
		if (GEN.disable_auto_share !== '1')
			return callGui('autoscan').then(function() {
				return loadSharesFromUci();
			});
	});

	chain = chain.then(function() {
		DIRTY = false;
		AUTO_SHARE_WAS_ON = (GEN.disable_auto_share !== '1');
		updateDirtyBar();
		renderSharesArea();
		notifyInfo('✓ 配置已保存并生效（samba 已重新加载）');
	}).catch(function(e) {
		notifyError('应用失败: ' + (e.message || e));
	}).finally(function() {
		if (applyBtn) { applyBtn.disabled = false; applyBtn.textContent = '💾 保存并应用'; }
		if (gBtn) { gBtn.disabled = false; gBtn.textContent = '保存通用设置'; }
	});
}

function updateDirtyBar() {
	var el = document.getElementById('sg-dirty');
	if (el) el.textContent = DIRTY ? '⚠ 有未保存的更改' : '✓ 配置已保存';
}

/* ---------------- 数据加载 ---------------- */

function loadSharesFromUci() {
	SHARES = uci.sections('samba4', 'sambashare').map(function(s) {
		var n = s['.name'];
		var ro = (uci.get('samba4', n, 'read_only') || 'no') === 'yes';
		var browse = (uci.get('samba4', n, 'browseable') || 'yes') !== 'no';
		var guest = (uci.get('samba4', n, 'guest_ok') || 'yes') === 'yes';
		var guestOnly = (uci.get('samba4', n, 'guest_only') || 'no') === 'yes';
		var mc = uci.get('samba4', n, 'create_mask') || '';
		var md = uci.get('samba4', n, 'dir_mask') || '';
		/* 实用功能: vfs_objects 拆分(回收站 vs 其他模块)、Time Machine、可写账号、高级开关 */
		var vfsArr = (uci.get('samba4', n, 'vfs_objects') || '').split(/\s+/)
			.map(function(x) { return x.trim(); }).filter(Boolean);
		var io = uci.get('samba4', n, 'inherit_owner') || '';
		return {
			sid: n,
			name: uci.get('samba4', n, 'name') || n,
			path: uci.get('samba4', n, 'path') || '',
			perm: ro ? (browse ? 'ro' : 'ro_hidden') : 'rw',
			auth: guest ? (guestOnly ? 'guest_ro' : 'anon') : 'users',
			users: (uci.get('samba4', n, 'users') || '')
				.split(',').map(function(x) { return x.trim(); }).filter(Boolean),
			/* 只有与自动值不一致时才视为手动覆盖 */
			mask_c: (mc && mc !== '0666' && mc !== '0444') ? mc : '',
			mask_d: (md && md !== '0777' && md !== '0555') ? md : '',
			recycle: vfsArr.indexOf('recycle') >= 0,
			vfs_others: vfsArr.filter(function(x) { return x !== 'recycle'; }),
			tm: (uci.get('samba4', n, 'timemachine') || '0') === '1',
			tm_max: uci.get('samba4', n, 'timemachine_maxsize') || '',
			write_users: (uci.get('samba4', n, 'write_list') || '')
				.split(/[,\s]+/).map(function(x) { return x.trim(); }).filter(Boolean),
			force_root: (uci.get('samba4', n, 'force_root') || '0') === '1',
			inherit_owner: (io === 'yes' || io === '1' || io === 'windows and unix')
		};
	});
}

function loadGenFromUci() {
	var sec = uci.sections('samba4', 'samba')[0];
	GEN = { workgroup: 'WORKGROUP', description: 'Samba on OpenWRT', interface: '' };
	GEN_KEYS_TEXT.forEach(function(k) {
		var v = sec ? uci.get('samba4', sec['.name'], k) : '';
		if (v) GEN[k] = v;
	});
	GEN_KEYS_FLAG.forEach(function(k) {
		GEN[k] = (sec && uci.get('samba4', sec['.name'], k) === '1') ? '1' : '0';
	});
}

/* ---------------- 视图 ---------------- */

	return view.extend({
	load: function() {
		return Promise.all([
			uci.load('samba4'),
			L.resolveDefault(callGui('users'), null),
			L.resolveDefault(callGui('mounts'), null),
			L.resolveDefault(fs.read(TEMPLATE), '')
		]).then(function(data) {
			if (data[1] !== null) USERS = data[1];
			if (data[2] !== null) {
				MOUNTS = data[2].map(function(l) {
					var f = l.split('\t');
					return { path: f[0], fstype: f[1], dev: f[2] };
				}).filter(function(m) { return m.path; });
			}
			TEMPLATE_TEXT = data[3] || '';
			TEMPLATE_ORIG = TEMPLATE_TEXT;
			loadGenFromUci();
			loadSharesFromUci();
			AUTO_SHARE_WAS_ON = (GEN.disable_auto_share !== '1');
		});
	},

	render: function() {
		/* --- 通用设置（不常用，默认折叠，与原版一致） --- */
		var generalBody = E('div', { 'style': 'margin-top:10px' }, [
			E('div', { 'class': 'sg-grid' }, [
				fieldText('workgroup', '工作组 Workgroup', null, 'WORKGROUP'),
				fieldText('description', '描述 Description', null, 'Samba on OpenWRT'),
				fieldText('interface', '监听接口', '留空则监听 lan；多个接口用逗号分隔，如 lan,wan'),
				fieldFlag('disable_auto_share', '关闭自动共享外置硬盘',
					'勾选 = 关闭自动共享外置硬盘：插入U盘/移动硬盘不会自动生成共享。取消勾选（默认）= 开启自动共享外置硬盘：插入的U盘/移动硬盘会自动生成共享并显示在下方「共享目录列表」中（带蓝色「U盘自动共享」标记）。只共享外置硬盘，内置存储绝不自动共享，防止误删路由器文件；已手动共享过的路径不会重复生成。'),
				fieldFlag('enable_extra_tuning', '启用额外调优', '社区经验调优参数，可提升写入速度（多客户端同时写同一文件时不建议）'),
				fieldFlag('disable_async_io', '强制同步 I/O', '低端设备上可能反而更快'),
				fieldFlag('macos', 'macOS 兼容', '启用 Apple AAPL 扩展与 macOS 兼容选项'),
				fieldFlag('allow_legacy_protocols', 'SMBv1 老协议兼容', '允许老的 smb(v1)/Lanman 连接，老电视/老设备救星（不安全，按需开启）'),
				fieldFlag('disable_netbios', '禁用 Netbios', null),
				fieldFlag('disable_ad_dc', '禁用 AD 域控制器', null),
				fieldFlag('disable_winbind', '禁用 Winbind', null)
			]),
			E('div', { 'style': 'margin-top:10px' }, (function() {
				var b = btn('保存通用设置', 'cbi-button cbi-button-apply important', function() { applyAll(); });
				b.id = 'sg-apply-general';
				return b;
			})())
		]);
		var generalCard = E('details', { 'class': 'sg-card' }, [
			E('summary', {}, E('h3', {}, '通用设置（不常用）')),
			generalBody
		]);

		/* --- 共享用户卡片 --- */
		usersArea = E('div', {});
		renderUsersArea();

		var userCard = E('div', { 'class': 'sg-card' }, [
			E('h3', {}, '共享用户（账号密码）'),
			E('div', { 'class': 'sg-hint' },
				'共享选择「需要账号密码」时，将使用此处创建的账号登录。该账号与路由器管理密码无关；系统默认禁止 root 访问共享，请创建普通用户名。'),
			usersArea,
			E('hr', { 'class': 'sg-divider' }),
			addUserForm(),
			E('div', { 'style': 'margin-top:8px' },
				btn('🔄 刷新用户列表', 'cbi-button', function() {
					refreshUsers().then(renderUsersArea)
						.catch(function(e) { notifyError(e.message); });
				}))
		]);

		/* --- 共享目录列表卡片 --- */
		sharesArea = E('div', {});
		renderSharesArea();

		var shareCard = E('div', { 'class': 'sg-card' }, [
			E('h3', {}, '共享目录列表'),
			E('div', { 'class': 'sg-hint' },
				'每个共享可点选「访问权限（读写/只读/隐藏）」与「访问方式（登录访问/需要账号密码/仅游客）」，权限会自动联动；带蓝色「U盘自动共享」标记的是外置存储共享。'),
			sharesArea
		]);

		/* --- 模板编辑卡片 --- */
		var tmplArea = E('textarea', {
			'class': 'cbi-input-textarea', 'rows': 18, 'spellcheck': 'false'
		});
		tmplArea.value = TEMPLATE_TEXT;
		tmplArea.addEventListener('input', function() {
			TEMPLATE_TEXT = this.value;
			markDirty();
		});
		var tmplCard = E('details', { 'class': 'sg-card' }, [
			E('summary', {}, E('h3', {}, '编辑模板（不常用）')),
			E('div', { 'style': 'margin-top:10px' }, [
				E('div', { 'class': 'sg-hint' },
					'这是生成 /etc/samba/smb.conf 所用的模板文件。竖线包裹的值（如 |workgroup|）不要修改，它们由「通用设置」自动填充。'),
				tmplArea
			])
		]);

		/* --- 底部保存条 --- */
		var applyBtn = btn('💾 保存并应用', 'cbi-button cbi-button-apply important', function() { applyAll(); });
		applyBtn.id = 'sg-apply';
		var applyBar = E('div', { 'class': 'sg-applybar' }, [
			E('span', { 'id': 'sg-dirty', 'class': 'sg-hint' }, '✓ 配置已保存'),
			applyBtn
		]);

		var banner = !HELPER_OK
			? E('div', { 'class': 'sg-card', 'style': 'border-left-color:#b71c1c' }, [
				E('h3', { 'style': 'color:#b71c1c' }, '⚠ 辅助脚本不可用'),
				E('div', {}, '未能调用 /usr/libexec/samba-gui.sh。请确认安装步骤已执行、并已重启 rpcd（/etc/init.d/rpcd restart）。用户管理与目录选择功能需要该脚本。')
			])
			: E([]);

		return E([], [
			E('style', {}, CSS),
			E('h2', {}, '网络共享 GUI'),
			E('div', { 'class': 'sg-wrap' }, [
				banner,
				generalCard,
				userCard,
				shareCard,
				tmplCard,
				applyBar
			])
		]);
	}
});
