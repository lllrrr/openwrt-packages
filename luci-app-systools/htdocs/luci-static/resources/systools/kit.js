'use strict';
'require baseclass';
'require fs';
'require ui';

/*
 * systools 的界面组件。
 * 目的只有一个：13 个页面长得一样、按钮有统一的忙碌态和确认流程，
 * 不用每个页面自己拼 E('div', {...}) 和 addNotification('/danger')。
 */

var TONE = {
	ok:    { fg: '#1b5e20', bg: '#e8f5e9', bd: '#a5d6a7' },
	warn:  { fg: '#e65100', bg: '#fff3e0', bd: '#ffcc80' },
	err:   { fg: '#b71c1c', bg: '#ffebee', bd: '#ef9a9a' },
	info:  { fg: '#0d47a1', bg: '#e3f2fd', bd: '#90caf9' },
	muted: { fg: '#546e7a', bg: '#eceff1', bd: '#cfd8dc' }
};

function toneOf(t) { return TONE[t] || TONE.muted; }

/* 状态徽章：一句话说明现在是什么状态 */
function badge(text, tone) {
	var c = toneOf(tone);
	if (!text) return E('span', {}, [ '—' ]);
	return E('span', {
		'style': 'display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;' +
		         'line-height:18px;white-space:nowrap;color:' + c.fg + ';background:' + c.bg +
		         ';border:1px solid ' + c.bd
	}, [ text ]);
}

/* 卡片：页面上每一块内容都用它，保证间距和标题统一 */
function card(opts, children) {
	opts = opts || {};
	var head = null;

	if (opts.title) {
		head = E('div', {
			'style': 'display:flex;align-items:baseline;justify-content:space-between;' +
			         'gap:12px;margin-bottom:10px;flex-wrap:wrap'
		}, [
			E('div', {}, [
				E('h3', { 'style': 'margin:0;font-size:15px' }, [ opts.title ]),
				opts.desc ? E('div', { 'style': 'margin-top:4px;font-size:12px;opacity:.68;line-height:1.6' },
					[ opts.desc ]) : ''
			]),
			opts.actions ? E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, opts.actions) : ''
		]);
	}

	return E('div', {
		'class': 'cbi-section',
		'style': 'border:1px solid rgba(0,0,0,.08);border-radius:8px;padding:14px 16px;margin-bottom:14px'
	}, [ head, E('div', {}, children || []) ]);
}

/* 两列信息表：左边标签右边值 */
function kv(rows) {
	return E('table', { 'class': 'table', 'style': 'margin:0' }, (rows || []).map(function (r) {
		if (!r) return '';
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td', 'style': 'width:34%;opacity:.7;font-size:13px' }, [ r[0] ]),
			E('td', { 'class': 'td', 'style': 'font-size:13px' }, [ r[1] === undefined || r[1] === '' ? '—' : r[1] ])
		]);
	}));
}

/* 进度条 */
function bar(pct, tone) {
	var p = Math.max(0, Math.min(100, parseInt(pct, 10) || 0));
	var c = tone ? toneOf(tone) : (p >= 90 ? TONE.err : (p >= 75 ? TONE.warn : TONE.ok));
	return E('div', {
		'style': 'height:8px;border-radius:4px;background:rgba(0,0,0,.08);overflow:hidden'
	}, [
		E('div', { 'style': 'height:100%;width:' + p + '%;background:' + c.fg + ';transition:width .3s' }, [])
	]);
}

/* 空状态 */
function empty(text) {
	return E('p', { 'style': 'margin:8px 0;padding:18px;text-align:center;opacity:.6;font-size:13px' }, [ text ]);
}

/* 提示条 */
function note(text, tone) {
	var c = toneOf(tone || 'info');
	return E('div', {
		'style': 'padding:8px 12px;border-radius:6px;font-size:13px;line-height:1.6;' +
		         'color:' + c.fg + ';background:' + c.bg + ';border:1px solid ' + c.bd + ';margin-bottom:10px'
	}, [ text ]);
}

/* 表单行：标签 + 控件 */
function field(label, input, desc) {
	return E('div', { 'style': 'display:flex;gap:12px;align-items:flex-start;margin-bottom:10px;flex-wrap:wrap' }, [
		E('label', { 'style': 'flex:0 0 130px;font-size:13px;padding-top:6px;opacity:.8' }, [ label ]),
		E('div', { 'style': 'flex:1;min-width:200px' }, [
			input,
			desc ? E('div', { 'style': 'font-size:12px;opacity:.6;margin-top:4px' }, [ desc ]) : ''
		])
	]);
}

function textInput(opts) {
	opts = opts || {};
	var el = E('input', {
		'type': opts.password ? 'password' : 'text',
		'class': 'cbi-input-text',
		'placeholder': opts.placeholder || '',
		'style': 'width:100%;max-width:' + (opts.width || 360) + 'px'
	});
	if (opts.value != null) el.value = opts.value;
	if (opts.id) el.id = opts.id;
	return el;
}

function selectInput(opts, items) {
	var el = E('select', { 'class': 'cbi-input-select', 'style': 'min-width:200px' },
		(items || []).map(function (it) {
			return E('option', { 'value': it[0], 'selected': opts && opts.value === it[0] ? '' : null }, [ it[1] ]);
		}));
	return el;
}

/*
 * 按钮：点下去先确认 -> 禁用并显示「处理中」 -> 跑完恢复。
 * 所有会改配置的按钮都该走这里，避免连点两次跑两遍。
 */
function btn(opts) {
	opts = opts || {};
	var label = opts.label || '确定';
	var el;
	/* blocked 与「忙碌」是两回事：忙碌是临时的，blocked 由页面按状态决定，
	 * 忙碌结束后要还原成 blocked 的样式，不能一律解除禁用 */
	var blocked = !!opts.disabled;

	function paint() {
		el.disabled = !!el.__busy || blocked;
		el.style.opacity = (el.__busy || blocked) ? '.5' : '';
	}

	function setBusy(on, text) {
		el.__busy = !!on;
		paint();
		el.textContent = on ? (text || '处理中…') : label;
	}

	el = E('button', {
		'class': 'cbi-button cbi-button-' + (opts.tone || 'action'),
		'style': opts.block ? 'width:100%' : '',
		'click': function (ev) {
			ev.preventDefault();
			if (el.disabled) return;

			if (opts.confirm && !confirm(opts.confirm)) return;

			setBusy(true, opts.busyText);

			var p;
			try { p = opts.run(); }
			catch (e) { p = Promise.reject(e); }

			Promise.resolve(p).then(function (r) {
				setBusy(false);
				if (opts.done) opts.done(r);
			}).catch(function (e) {
				setBusy(false);
				/* 页面自己有结果区时（比如插件更新、存储迁移），
				 * 只弹顶部通知不够：结果区里那句「正在处理…」会一直留着，
				 * 看起来像还在跑。给 fail 的就把失败原文写回结果区。 */
				if (opts.fail) {
					try { opts.fail(e); }
					catch (x) { notify('err', (x && x.message) || String(x)); }
					return;
				}
				notify('err', (e && e.message) || String(e));
			});
		}
	}, [ label ]);

	el.setBlocked = function (v) { blocked = !!v; paint(); };

	paint();
	return el;
}

function notify(tone, msg) {
	var t = tone === 'err' ? 'danger' : (tone === 'ok' ? 'success' : (tone === 'warn' ? 'warning' : 'info'));
	ui.addNotification(null, E('p', { 'style': 'margin:0' }, [ msg ]), t);
}

/* 跑后端脚本，非 0 退出统一转成异常，方便 catch 到界面提示 */
function exec(script, args) {
	return fs.exec(script, args || []).then(function (res) {
		if (res.code !== 0) {
			var msg = ((res.stderr || '') + '\n' + (res.stdout || '')).trim();
			throw new Error(msg || ('命令执行失败，退出码 ' + res.code));
		}
		return (res.stdout || '').trim();
	});
}

/*
 * 只跑不判断（有些命令用退出码表达「没有」，比如 check_xxx）。
 * stdout / stderr 分开返回：后端日志一律走 stderr，不能再混进 key=value。
 */
function run(script, args) {
	return fs.exec(script, args || []).then(function (res) {
		return {
			code: res.code,
			out: (res.stdout || '').trim(),
			err: (res.stderr || '').trim()
		};
	});
}

/*
 * key=value 输出解析。
 * 只认「以标识符开头、紧跟等号」的行；日志行、带空格的中文说明、
 * 形如 "验证: x = y" 的输出都不再产生垃圾键。
 */
function parseKV(text) {
	var o = {};
	(text || '').split(/\r?\n/).forEach(function (l) {
		var m = /^([A-Za-z0-9_.\-]+)=(.*)$/.exec(l);
		if (m) o[m[1]] = m[2];
	});
	return o;
}

function fmtTime(ts) {
	var n = parseInt(ts || '0', 10);
	if (!n) return '—';
	var d = new Date(n * 1000);
	if (isNaN(d.getTime())) return String(ts);
	function p(x) { return (x < 10 ? '0' : '') + x; }
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
	       p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/* 弹一个只读文本窗口（日志、命令输出） */
function showText(title, text) {
	ui.showModal(title, [
		E('pre', {
			'style': 'max-height:60vh;overflow:auto;font-size:12px;white-space:pre-wrap;' +
			         'background:rgba(0,0,0,.04);padding:10px;border-radius:6px;margin:0'
		}, [ text || '（无输出）' ]),
		E('div', { 'class': 'right', 'style': 'margin-top:12px' }, [
			E('button', { 'class': 'btn', 'click': ui.hideModal }, [ '关闭' ])
		])
	]);
}

function reload(delay) {
	setTimeout(function () { location.reload(); }, delay || 900);
}

/*
 * 网络重启后不要盲等固定秒数。后端已经改成 detach，
 * 重启耗时不确定，固定 1.5s 刷新经常刷到 502/空页面。
 * 这里轮询 LuCI 首页，能通了再刷新。
 */
function waitAndReload(opts) {
	opts = opts || {};
	var deadline = Date.now() + (opts.max || 90000);

	function probe() {
		if (Date.now() > deadline) { location.reload(); return; }

		var xhr = new XMLHttpRequest();
		xhr.open('HEAD', '/cgi-bin/luci/', true);
		xhr.timeout = 6000;
		xhr.onload = function () { setTimeout(function () { location.reload(); }, 1200); };
		xhr.onerror = function () { setTimeout(probe, 2500); };
		xhr.ontimeout = function () { setTimeout(probe, 2500); };
		try { xhr.send(); } catch (e) { setTimeout(probe, 2500); }
	}

	setTimeout(probe, opts.first || 2500);
}

/*
 * LuCI 26.x 的模块加载器会检查工厂返回值必须是 baseclass 子类
 * （见 luci.js 的 "factory yields invalid constructor"），不能再返回普通对象。
 * 返回 baseclass.extend(...) 后，require 会实例化，页面里的 kit.xxx 仍是实例方法。
 */
return baseclass.extend({
	badge: badge,
	card: card,
	kv: kv,
	bar: bar,
	empty: empty,
	note: note,
	field: field,
	textInput: textInput,
	selectInput: selectInput,
	btn: btn,
	notify: notify,
	exec: exec,
	run: run,
	parseKV: parseKV,
	fmtTime: fmtTime,
	showText: showText,
	reload: reload,
	waitAndReload: waitAndReload
});
