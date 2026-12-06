'use strict';
'require view';
'require poll';

/* 直接走 /ubus（与 LuCI 内部同一接口，但绕开 rpc.declare 的返回值包装，
   之前那个包装在失败时会静默返回 expect 默认值，导致页面以为“成功但空”） */
function ubusGet() {
	var env = (typeof L !== 'undefined' && L && L.env) ? L.env : {};
	var sid = env.sessionid;
	var path = env.ubuspath || '/ubus/';

	if (!sid || typeof fetch !== 'function')
		return Promise.resolve({});

	var body = JSON.stringify({
		jsonrpc: '2.0', id: 1, method: 'call',
		params: [ sid, 'luci.lanmon', 'getState', {} ]
	});

	return fetch(path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: body,
		cache: 'no-store'
	}).then(function (r) {
		return r.json();
	}).then(function (j) {
		var res = j && j.result;
		if (Array.isArray(res) && res[0] === 0 && res[1])
			return res[1];
		return {};
	}).catch(function () {
		return {};
	});
}

/* 备用通道：守护进程会把同一份数据发布到 /lanmon.json */
function fetchJson() {
	if (typeof fetch !== 'function')
		return Promise.resolve({ hosts: [] });
	return fetch('/lanmon.json', { cache: 'no-store' }).then(function (r) {
		return r.ok ? r.json() : { hosts: [] };
	}).catch(function () {
		return { hosts: [] };
	});
}

function getState() {
	return ubusGet().then(function (s) {
		if (s && s.hosts && s.hosts.length) {
			s.__src = 'ubus';
			return s;
		}
		return fetchJson().then(function (f) {
			if (f && f.hosts && f.hosts.length) {
				f.__src = 'file';
				return f;
			}
			s = s || {};
			s.__src = s.hosts ? 'ubus-empty' : 'ubus-fail';
			return s;
		});
	});
}

var MAXPTS = 60;        /* 2 秒一个点 → 约 2 分钟趋势 */
var HIST = {};          /* ip -> { d: [], u: [] } */

function fmtRate(v) {
	v = Number(v) || 0;
	var unit = ['B/s', 'KB/s', 'MB/s', 'GB/s'], i = 0;
	while (v >= 1024 && i < unit.length - 1) { v /= 1024; i++; }
	if (i === 0)
		return v.toFixed(0) + ' ' + unit[i];
	return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + unit[i];
}

function fmtBytes(v) {
	v = Number(v) || 0;
	var unit = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
	while (v >= 1024 && i < unit.length - 1) { v /= 1024; i++; }
	if (i === 0)
		return v.toFixed(0) + ' ' + unit[i];
	return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + unit[i];
}

function spark(vals, color) {
	var w = 118, h = 26, i, step;
	var max = 1;
	for (i = 0; i < vals.length; i++)
		if (vals[i] > max) max = vals[i];

	step = w / (MAXPTS - 1);
	var pts = [];
	for (i = 0; i < vals.length; i++) {
		var x = (MAXPTS - vals.length + i) * step;
		var y = h - 1 - (vals[i] / max) * (h - 3);
		pts.push(x.toFixed(1) + ',' + y.toFixed(1));
	}
	if (!pts.length)
		return '<span class="ifacebadge" style="opacity:.4">—</span>';

	return '<svg width="' + w + '" height="' + h + '" style="display:block;overflow:visible">' +
		'<polyline fill="none" stroke="' + color + '" stroke-width="1.4" ' +
		'stroke-linejoin="round" points="' + pts.join(' ') + '"/></svg>';
}

function esc(s) {
	return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
		return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
	});
}

function track(hosts) {
	var seen = {};
	for (var i = 0; i < hosts.length; i++) {
		var h = hosts[i], e = HIST[h.ip] || (HIST[h.ip] = { d: [], u: [] });
		e.d.push(Number(h.down) || 0);
		e.u.push(Number(h.up) || 0);
		if (e.d.length > MAXPTS) e.d.shift();
		if (e.u.length > MAXPTS) e.u.shift();
		seen[h.ip] = true;
	}
	/* 掉线主机：补零点，让曲线掉下去而不是停住 */
	for (var ip in HIST) {
		if (seen[ip]) continue;
		HIST[ip].d.push(0); HIST[ip].u.push(0);
		if (HIST[ip].d.length > MAXPTS) HIST[ip].d.shift();
		if (HIST[ip].u.length > MAXPTS) HIST[ip].u.shift();
	}
}

return view.extend({
	load: function () {
		return getState().catch(function (e) {
			return { error: String((e && (e.message || e)) || 'RPC failed') };
		});
	},

	render: function (data) {
		var self = this;

		this.summary = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('局域网实时流量') ]),
			E('div', { 'class': 'cbi-section-node' }, [
				E('div', { id: 'lanmon-summary', 'class': 'cbi-value' }, [
					E('div', { 'class': 'cbi-value-field' }, [ _('正在采集…') ])
				])
			])
		]);

		this.table = E('table', { 'class': 'table cbi-section-table' }, [
			E('thead', {}, [ E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, [ _('主机') ]),
				E('th', { 'class': 'th' }, [ _('地址') ]),
				E('th', { 'class': 'th', style: 'text-align:right' }, [ _('下行') ]),
				E('th', { 'class': 'th', style: 'text-align:right' }, [ _('上行') ]),
				E('th', { 'class': 'th', style: 'text-align:right' }, [ _('连接') ]),
				E('th', { 'class': 'th' }, [ _('下行趋势 (2 分钟)') ]),
				E('th', { 'class': 'th' }, [ _('上行趋势 (2 分钟)') ])
			]) ]),
			E('tbody', { id: 'lanmon-body' }, [])
		]);

		var node = E('div', {}, [ this.summary, this.table ]);

		var self2 = this;
		poll.add(function () {
			return getState().then(function (s) {
				self2.update(s);
			}).catch(function (e) {
				self2.update({ error: String((e && (e.message || e)) || 'RPC failed') });
			});
		}, 2);
		if (typeof poll.start === 'function')
			poll.start();

		/* 首屏：等节点挂到 DOM 后再填一次，避免空表 */
		this.update(data);
		setTimeout(function () { self2.update(data); }, 50);
		return node;
	},

	update: function (s) {
		s = s || {};
		var hosts = s.hosts || [];
		var now = Date.now();

		/* 抗抖动：偶发读到空快照（原子替换瞬间/解析失败）时，短时间内保留上一帧，
		   避免页面每隔几秒闪回 0 */
		if (!hosts.length && this._lastGood && (now - this._lastGoodAt) < 10000) {
			s = this._lastGood;
			hosts = s.hosts || [];
		}
		else if (hosts.length) {
			this._lastGood = s;
			this._lastGoodAt = now;
		}

		track(hosts);

		var up = Number(s.total_up) || 0;
		var down = Number(s.total_down) || 0;
		var cumUp = Number(s.cum_up) || 0;
		var cumDown = Number(s.cum_down) || 0;
		/* 接口级总量（来自 /proc/net/dev，100% 准确，含路由器自身流量） */
		var ifUp = Number(s.if_up) || 0;
		var ifDown = Number(s.if_down) || 0;
		var useIf = (s.if_up !== undefined || s.if_down !== undefined);

		var sum = document.getElementById('lanmon-summary');
		if (sum) {
			if (s.error)
				sum.innerHTML = '<div style="color:#c62828">' +
					_('采集失败') + '：' + esc(s.error) + '</div>';
			else
				/* 一行：总下行 / 总上行（接口级，准确）/ 在线台数 / 累计 / 数据源 */
				sum.innerHTML = '<div style="display:flex;align-items:baseline;flex-wrap:wrap;gap:18px;' +
					'line-height:1.6">' +
					'<span>↓ <strong style="font-size:1.15em;color:#2e7d32">' +
						fmtRate(useIf ? ifDown : down) + '</strong></span>' +
					'<span>↑ <strong style="font-size:1.15em;color:#1565c0">' +
						fmtRate(useIf ? ifUp : up) + '</strong></span>' +
					'<span style="opacity:.85">' + hosts.length + ' ' + _('台在线') + '</span>' +
					'<span style="color:#2e7d32">' + _('累计') + ' ↓ ' + fmtBytes(cumDown) + '</span>' +
					'<span style="color:#1565c0">' + _('累计') + ' ↑ ' + fmtBytes(cumUp) + '</span>' +
					'<span style="opacity:.45;font-size:.85em">' +
					(useIf ? _('总量=WAN接口实测 · 每设备=netfilter统计') : _('每设备=netfilter统计')) +
					' · ' + _('2 秒') + ' · ' +
					(s.__src === 'file' ? _('静态文件') :
					 (s.__src === 'ubus-empty' ? _('ubus（空）') :
					  (s.__src === 'ubus-fail' ? _('ubus（失败）') : _('ubus')))) +
					'</span></div>';
		}

		var body = document.getElementById('lanmon-body');
		if (!body) return;

		if (!hosts.length) {
			body.innerHTML = '<tr class="tr placeholder"><td class="td" colspan="7">' +
				_('暂无流量') + '</td></tr>';
			return;
		}

		var html = '';
		for (var i = 0; i < hosts.length; i++) {
			var h = hosts[i], e = HIST[h.ip] || { d: [], u: [] };
			var name = h.host ? h.host : (h.ip === '192.168.199.1' ? _('本机（网关）') : '—');

			html += '<tr class="tr">' +
				'<td class="td">' + esc(name) + '</td>' +
				'<td class="td"><span title="' + esc(h.mac) + '">' + esc(h.ip) + '</span>' +
					'<br /><small style="opacity:.6">' + esc(h.mac || '') + '</small></td>' +
				'<td class="td" style="text-align:right;white-space:nowrap">' +
					'<strong style="color:#2e7d32">' + fmtRate(h.down) + '</strong></td>' +
				'<td class="td" style="text-align:right;white-space:nowrap">' +
					'<strong style="color:#1565c0">' + fmtRate(h.up) + '</strong></td>' +
				'<td class="td" style="text-align:right">' + (h.conns || 0) + '</td>' +
				'<td class="td">' + spark(e.d, '#2e7d32') + '</td>' +
				'<td class="td">' + spark(e.u, '#1565c0') + '</td>' +
			'</tr>';
		}
		body.innerHTML = html;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
