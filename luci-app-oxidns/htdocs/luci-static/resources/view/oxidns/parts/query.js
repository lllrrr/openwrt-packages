'use strict';
'require baseclass';
'require rpc';
'require view.oxidns.modal as modal';

/*
 * Active query tab.
 *
 * Queries go straight to the upstream through the core probe command, so the
 * OxiDNS local cache is bypassed by design. This tab never claims to read the
 * cache; use the Domains tab for that. Only A and AAAA are offered because
 * those are the record types the core probe supports.
 */

var callCoreProbe = rpc.declare({
	object: 'luci.oxidns', method: 'core_probe',
	params: [ 'qname', 'qtype', 'addr', 'dial_addr', 'bootstrap', 'outbound', 'timeout', 'limit' ],
	expect: {}
});

function backendMessage(res) {
	if (!res) return 'empty response';
	if (res.ok === false) return res.code || res.message || 'request failed';
	return '';
}

function probe(qname, qtype, addr) {
	return callCoreProbe(qname, qtype, addr, undefined, undefined, undefined, undefined, 12)
		.then(function(res) {
			var msg = backendMessage(res);
			if (msg) throw new Error(msg);
			var d = res;
			if (typeof res === 'object' && typeof res.body === 'string') d = JSON.parse(res.body);
			if (!d || !d.upstreams) throw new Error('no probe results');
			return (d.upstreams || []).map(function(row) {
				var out = {};
				Object.keys(row).forEach(function(k) { out[k] = row[k]; });
				out.qtype = qtype;
				return out;
			});
		});
}

function verdictText(v) {
	var map = {
		reachable: '可达', unreachable: '不可达', supported: '支持', unsupported: '不支持',
		unstable: '不稳定', inconclusive: '不确定', not_applicable: '不适用'
	};
	return map[v] || v || '-';
}

function build() {
	var root = E('div', { 'class': 'domain-panel' });
	var qInput = E('input', { 'type': 'text', 'class': 'cbi-input-text',
		'value': 'example.com', 'placeholder': 'example.com', 'style': 'width:220px' });
	var typeSel = E('select', { 'class': 'cbi-input-select' }, [
		E('option', { 'value': 'A' }, 'A'),
		E('option', { 'value': 'AAAA' }, 'AAAA'),
		E('option', { 'value': 'ALL' }, 'A + AAAA')
	]);
	var addrInput = E('input', { 'type': 'text', 'class': 'cbi-input-text',
		'placeholder': '留空则使用配置中的上游，例 1.1.1.1:53', 'style': 'width:280px' });
	var runBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-positive' }, '查询');
	var bar = E('div', { 'class': 'domain-filters' }, [
		E('label', { 'class': 'domain-filter' }, [ E('span', {}, '域名 '), qInput ]),
		E('label', { 'class': 'domain-filter' }, [ E('span', {}, '类型 '), typeSel ]),
		E('label', { 'class': 'domain-filter' }, [ E('span', {}, '指定上游 '), addrInput ]),
		runBtn
	]);
	var note = E('div', { 'class': 'metric-note' },
		'直接向下游上游发起查询，天然绕过 OxiDNS 本机缓存。核心探测仅支持 A / AAAA；不支持的类型不会伪装成成功。');
	var statusNode = E('div', { 'class': 'metric-note' }, '尚未查询');
	var tableWrap = E('div', { 'class': 'domain-table-wrap' });
	var rows = [];

	function render() {
		var table = E('table', { 'class': 'table domain-table' });
		table.appendChild(E('tr', {}, [
			E('th', {}, '类型'), E('th', {}, '上游'), E('th', {}, '协议'),
			E('th', {}, '状态'), E('th', {}, '应答 IP'), E('th', {}, 'RCODE'),
			E('th', {}, '延迟'), E('th', {}, '建议'), E('th', {}, '')
		]));
		rows.forEach(function(r) {
			var ok = r.status === 'ok';
			table.appendChild(E('tr', {}, [
				E('td', {}, r.qtype || '-'),
				E('td', { 'class': 'domain-name' }, r.tag || r.addr || '-'),
				E('td', {}, r.protocol || '-'),
				E('td', {}, E('span', { 'class': ok ? 'badge-good' : 'badge-warn' },
					verdictText(r.serial_verdict) || verdictText(r.status))),
				E('td', {}, (r.answer_ips || []).join(', ') || r.resolved_ip || '-'),
				E('td', {}, r.rcode || '-'),
				E('td', {}, (r.latency_ms ? r.latency_ms + ' ms' : '-')),
				E('td', {}, r.recommendation || r.detail || '-'),
				E('td', {}, E('button', { 'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral oxidns-xs',
					'click': function() {
						var text = JSON.stringify(r.report && r.report !== 'null' ? r.report : r, null, 2);
						modal.show('探测详情 · ' + (r.tag || r.addr || ''), [
							E('pre', { 'class': 'oxidns-query-raw' }, text)
						], { dismissible: true });
					} }, '详情'))
			]));
		});
		if (!rows.length)
			table.appendChild(E('tr', {}, [ E('td', { 'class': 'metric-note' }, '暂无探测结果') ]));
		DOM.content(tableWrap, table);
	}

	runBtn.addEventListener('click', function() {
		var name = String(qInput.value || '').trim();
		if (!name) { statusNode.textContent = '请输入域名'; return; }
		var types = typeSel.value === 'ALL' ? [ 'A', 'AAAA' ] : [ typeSel.value ];
		var addr = String(addrInput.value || '').trim();
		statusNode.textContent = '查询中…';
		runBtn.disabled = true;
		var failedTypes = [];
		Promise.all(types.map(function(t) {
			return probe(name, t, addr).catch(function(err) {
				failedTypes.push(t);
				return [ { qtype: t, status: 'error', addr: addr, tag: '查询失败',
					detail: err && err.message ? err.message : '未知错误', answer_ips: [] } ];
			});
		})).then(function(groups) {
			rows = [].concat.apply([], groups);
			statusNode.textContent = '已返回 ' + rows.length + ' 条上游结果' +
				(failedTypes.length ? '（' + failedTypes.join(' / ') + ' 查询失败）' : '') +
				(addr ? '（指定上游 ' + addr + '）' : '');
			render();
		}).then(function() { runBtn.disabled = false; });
	});

	root.appendChild(bar);
	root.appendChild(note);
	root.appendChild(statusNode);
	root.appendChild(tableWrap);
	render();
	return root;
}

return baseclass.extend({
	render: function() { return build(); }
});
