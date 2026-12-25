'use strict';
'require view';
'require rpc';

const getStatus = rpc.declare({
	object: 'luci.monitor_passwall2',
	method: 'get_status',
	expect: {},
	nobatch: true
});

function fmtBytes(b) {
	if (typeof b !== 'number' || !isFinite(b))
		return '—';
	if (b < 1024)
		return b + ' B';
	if (b < 1048576)
		return (b / 1024).toFixed(1) + ' KB';
	if (b < 1073741824)
		return (b / 1048576).toFixed(1) + ' MB';
	return (b / 1073741824).toFixed(2) + ' GB';
}

function fmtRate(b) {
	if (typeof b !== 'number' || !isFinite(b))
		return '—';
	return fmtBytes(b) + '/s';
}

function fmtDelay(d) {
	if (typeof d !== 'number' || !isFinite(d))
		return '—';
	return d + ' ms';
}

function fmtTime(ts) {
	if (!ts || typeof ts !== 'number')
		return '—';
	var d = new Date(ts * 1000);
	var p = function(n) { return String(n).padStart(2, '0'); };
	return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function truncate(s, n) {
	if (!s)
		return '—';
	return s.length > n ? s.substr(0, n) + '…' : s;
}

function devLabel(ip, name, mac) {
	var label = name ? name + ' (' + ip + ')' : ip;
	if (mac)
		label += ' · ' + mac;
	return label;
}

function csvEsc(v) {
	v = (v === null || v === undefined) ? '' : String(v);
	if (/[",\n]/.test(v))
		v = '"' + v.replace(/"/g, '""') + '"';
	return v;
}

function cell(label, value) {
	return E('td', { 'class': 'td' }, value);
}

function overviewRow(label, slot) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left' }, label),
		E('td', { 'class': 'td' }, E('strong', { 'data-tm': slot }, '—'))
	]);
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,
	_root: null,
	_busy: false,
	_timer: null,
	_paused: false,
	_conns: null,
	_devmap: null,
	_lastDev: null,
	_lastTotal: null,

	load: function() {
		return L.resolveDefault(getStatus(), null);
	},

	setText: function(slot, value) {
		var node = this._root && this._root.querySelector('[data-tm="' + slot + '"]');
		if (node)
			node.textContent = value;
	},

	buildConnRows: function(conns) {
		var rows = [];
		if (!conns || !conns.length)
			return [E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': 8 }, '当前无活跃连接')
			])];
		var self = this;
		// 代理连接排在直连之前，便于排查分流
		var ordered = conns.slice().sort(function(a, b) {
			if (a.direct === b.direct)
				return 0;
			return a.direct ? 1 : -1;
		});
		for (var i in ordered) {
			var c = ordered[i];
			var dm = (self._devmap && self._devmap[c.src]) || {};
			var tag = c.direct
				? E('span', { 'style': 'color:#1e88e5' }, '直连')
				: E('span', { 'style': 'color:#ef6c00' }, c.node || '代理');
			rows.push(E('tr', { 'class': 'tr' }, [
				cell('', devLabel(c.src, dm.name, dm.mac)),
				cell('', c.host),
				cell('', c.dst + (c.port ? ':' + c.port : '')),
				cell('', truncate(c.rule, 40)),
				cell('', tag),
				cell('', fmtBytes(c.dl)),
				cell('', fmtBytes(c.ul)),
				cell('', c.net || '')
			]));
		}
		return rows;
	},

	buildDeviceRows: function(devices) {
		var rows = [];
		if (!devices || !devices.length)
			return [E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': 6 }, '暂无设备流量')
			])];
		var ordered = devices.slice().sort(function(a, b) {
			return (b.proxy_dl + b.direct_dl) - (a.proxy_dl + a.direct_dl);
		});
		for (var i in ordered) {
			var d = ordered[i];
			var proxyFlow = fmtBytes(d.proxy_dl) + ' ↓ / ' + fmtBytes(d.proxy_ul) + ' ↑';
			var directFlow = fmtBytes(d.direct_dl) + ' ↓ / ' + fmtBytes(d.direct_ul) + ' ↑';
			var devRate = fmtRate(d.rate_dl) + ' ↓ / ' + fmtRate(d.rate_ul) + ' ↑';
			rows.push(E('tr', { 'class': 'tr' }, [
				cell('', devLabel(d.ip, d.name, d.mac)),
				cell('', d.proxy_conn),
				cell('', d.direct_conn),
				cell('', proxyFlow),
				cell('', directFlow),
				cell('', devRate)
			]));
		}
		return rows;
	},

	buildNodeRows: function(groups, nodes) {
		var rows = [];
		for (var g in groups) {
			rows.push(E('tr', { 'class': 'tr' }, [
				cell('', groups[g].name),
				E('td', { 'class': 'td' }, '组当前节点'),
				cell('', groups[g].now)
			]));
		}
		for (var n in nodes) {
			var node = nodes[n];
			rows.push(E('tr', { 'class': 'tr' }, [
				cell('', node.name),
				cell('', node.type),
				cell('', fmtDelay(node.delay))
			]));
		}
		return rows;
	},

	apply: function(data) {
		if (!data || data.schema !== 1 || !data.api_ok) {
			[ 'api', 'total', 'proxy', 'direct', 'proxy-flow', 'direct-flow', 'overall-rate', 'last-update' ].forEach(L.bind(function(slot) {
				this.setText(slot, '—');
			}, this));
			this.setText('api', 'Clash API 不可用');
			this._conns = null;
			this._devmap = null;
			this._lastDev = null;
			this._lastTotal = null;
			return;
		}

		var s = data.summary || {};
		this._conns = data.connections || [];
		this._devmap = {};
		var nowTs = (typeof data.now === 'number') ? data.now : (Date.now() / 1000);
		var prevDev = this._lastDev || {};
		var nextDev = {};
		for (var d in (data.devices || [])) {
			var dev = data.devices[d];
			this._devmap[dev.ip] = { name: dev.name, mac: dev.mac };
			var tdl = dev.proxy_dl + dev.direct_dl;
			var tul = dev.proxy_ul + dev.direct_ul;
			var o = prevDev[dev.ip];
			if (o && nowTs > o.ts) {
				var dt = nowTs - o.ts;
				dev.rate_dl = (tdl >= o.dl && dt > 0) ? (tdl - o.dl) / dt : null;
				dev.rate_ul = (tul >= o.ul && dt > 0) ? (tul - o.ul) / dt : null;
			} else {
				dev.rate_dl = null;
				dev.rate_ul = null;
			}
			nextDev[dev.ip] = { dl: tdl, ul: tul, ts: nowTs };
		}
		this._lastDev = nextDev;

		var tdlTotal = (s.proxy_dl || 0) + (s.direct_dl || 0);
		var tulTotal = (s.proxy_ul || 0) + (s.direct_ul || 0);
		var prevTotal = this._lastTotal || null;
		var rateDown = null, rateUp = null;
		if (prevTotal && nowTs > prevTotal.ts) {
			var dtT = nowTs - prevTotal.ts;
			if (tdlTotal >= prevTotal.dl && dtT > 0)
				rateDown = (tdlTotal - prevTotal.dl) / dtT;
			if (tulTotal >= prevTotal.ul && dtT > 0)
				rateUp = (tulTotal - prevTotal.ul) / dtT;
		}
		this._lastTotal = { dl: tdlTotal, ul: tulTotal, ts: nowTs };

		this.setText('api', '已连接（' + data.controller + '）');
		this.setText('total', s.total || 0);
		this.setText('proxy', s.proxy || 0);
		this.setText('direct', s.direct || 0);
		this.setText('proxy-flow', fmtBytes(s.proxy_dl) + ' ↓ / ' + fmtBytes(s.proxy_ul) + ' ↑');
		this.setText('direct-flow', fmtBytes(s.direct_dl) + ' ↓ / ' + fmtBytes(s.direct_ul) + ' ↑');

		var overall = fmtRate(rateDown) + ' ↓ / ' + fmtRate(rateUp) + ' ↑';
		this.setText('overall-rate', overall);
		this.setText('last-update', fmtTime(data.now));

		var connBody = this._root.querySelector('[data-tm="conn-body"]');
		if (connBody)
			connBody.replaceChildren.apply(connBody, this.buildConnRows(this._conns));
		var devBody = this._root.querySelector('[data-tm="dev-body"]');
		if (devBody)
			devBody.replaceChildren.apply(devBody, this.buildDeviceRows(data.devices));
		var nodeBody = this._root.querySelector('[data-tm="node-body"]');
		if (nodeBody)
			nodeBody.replaceChildren.apply(nodeBody, this.buildNodeRows(data.groups, data.nodes));
	},

	refresh: function() {
		if (this._busy)
			return Promise.resolve();
		if (!this._root || !this._root.isConnected) {
			if (this._timer)
				clearInterval(this._timer);
			return Promise.resolve();
		}
		this._busy = true;
		return getStatus().then(L.bind(this.apply, this))
			.catch(L.bind(function() { this.apply(null); }, this))
			.finally(L.bind(function() { this._busy = false; }, this));
	},

	togglePause: function(btn) {
		if (this._paused) {
			this._timer = setInterval(L.bind(this.refresh, this), 4000);
			this._paused = false;
			btn.textContent = '暂停自动刷新';
		} else {
			if (this._timer)
				clearInterval(this._timer);
			this._paused = true;
			btn.textContent = '继续自动刷新';
		}
	},

	exportCSV: function() {
		var conns = this._conns || [];
		var head = ['源设备', '主机', '目标', '命中规则', '走向/节点', '下载(B)', '上传(B)', '协议'];
		var rows = [head];
		for (var i in conns) {
			var c = conns[i];
			var dm = (this._devmap && this._devmap[c.src]) || {};
			rows.push([
				devLabel(c.src, dm.name, dm.mac),
				c.host,
				c.dst + (c.port ? ':' + c.port : ''),
				c.rule || '',
				c.direct ? '直连' : (c.node || '代理'),
				c.dl || 0,
				c.ul || 0,
				c.net || ''
			]);
		}
		var csv = rows.map(function(r) { return r.map(csvEsc).join(','); }).join('\n');
		var blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });

		var url = URL.createObjectURL(blob);
		var a = document.createElement('a');
		a.href = url;
		a.download = 'monitor_passwall2.csv';
		document.body.appendChild(a);
		a.click();
		a.remove();
		URL.revokeObjectURL(url);
	},

	render: function(data) {
		this._busy = false;
		this._paused = false;
		this._conns = null;
		this._devmap = null;
		this._lastDev = null;
		this._lastTotal = null;

		var self = this;
		var pauseBtn = E('button', {
			'class': 'btn',
			'click': function() { self.togglePause(pauseBtn); }
		}, '暂停自动刷新');
		var refreshBtn = E('button', {
			'class': 'btn',
			'click': function() { self.refresh(); }
		}, '立即刷新');
		var exportBtn = E('button', {
			'class': 'btn',
			'click': function() { self.exportCSV(); }
		}, '导出明细 CSV');

		this._root = E('div', { 'class': 'cbi-map' }, [
			E('h2', '分流监控'),
			E('div', { 'class': 'cbi-map-descr' },
				'每 4 秒采样一次 sing-box Clash API。区分每条连接走直连还是代理、出口节点、按设备实时速率与流量；仅读取运行状态，不修改配置。'),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px' }, [
					E('h3', { 'style': 'margin:0' }, '概览'),
					E('div', { 'class': 'btn-group', 'style': 'display:flex;gap:8px' }, [pauseBtn, refreshBtn, exportBtn])
				]),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left' }, 'Clash API'),
						E('td', { 'class': 'td' }, E('strong', { 'data-tm': 'api' }, '—'))
					]),
					overviewRow('活跃连接总数', 'total'),
					overviewRow('代理连接', 'proxy'),
					overviewRow('直连连接', 'direct'),
					overviewRow('代理流量（↓下载 / ↑上传）', 'proxy-flow'),
					overviewRow('直连流量（↓下载 / ↑上传）', 'direct-flow'),
					overviewRow('内核整体速率（↓下载 / ↑上传）', 'overall-rate'),
					overviewRow('最后更新时间', 'last-update')
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', '按设备统计'),
				E('table', { 'class': 'table' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, '设备'),
						E('th', {}, '代理连接'),
						E('th', {}, '直连连接'),
						E('th', {}, '代理流量'),
						E('th', {}, '直连流量'),
						E('th', {}, '实时速率')
					])),
					E('tbody', { 'data-tm': 'dev-body' })
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', '出口节点 / 分组'),
				E('table', { 'class': 'table' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, '名称'),
						E('th', {}, '类型'),
						E('th', {}, '当前节点 / 延迟')
					])),
					E('tbody', { 'data-tm': 'node-body' })
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', '实时连接明细'),
				E('table', { 'class': 'table' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, '源设备'),
						E('th', {}, '主机'),
						E('th', {}, '目标'),
						E('th', {}, '命中规则'),
						E('th', {}, '走向 / 出口节点'),
						E('th', {}, '下载'),
						E('th', {}, '上传'),
						E('th', {}, '协议')
					])),
					E('tbody', { 'data-tm': 'conn-body' })
				])
			])
		]);

		this.apply(data);
		this._timer = setInterval(L.bind(this.refresh, this), 4000);
		return this._root;
	}
});
