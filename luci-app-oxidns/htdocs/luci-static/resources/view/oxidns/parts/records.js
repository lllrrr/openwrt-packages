'use strict';
'require baseclass';
'require rpc';
'require view.oxidns.modal as modal';

/*
 * Structured query records tab.
 *
 * Records come from the recorder plugin through the rpcd proxy; no core
 * credentials reach the browser. The list is cursor paged and every filter is
 * applied server side before pagination. The detail drawer is opened through
 * a callback supplied by the metrics view so this panel never needs to know
 * how the execution path is rendered.
 */

var callRecords = rpc.declare({
	object: 'luci.oxidns', method: 'recorder_records',
	params: [ 'limit', 'cursor', 'qname', 'qtype', 'rcode', 'status', 'qname_exact', 'client_ip' ],
	expect: {}
});

/* Single active filter listener across panel re-renders. */
var recordsFilterHandler = null;

var QTYPES = [ '', 'A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'SRV', 'TXT', 'HTTPS', 'SVCB', 'CAA' ];
var STATUSES = [
	[ '', _('All statuses') ], [ 'all', 'all' ], [ 'error', 'error' ],
	[ 'has_response', 'has_response' ], [ 'no_response', 'no_response' ]
];

function parseBody(res) {
	if (res == null || res === '') return null;
	if (typeof res === 'object') res = res.body;
	if (!res) return null;
	try { return JSON.parse(res); } catch (e) { return null; }
}

function fmt(n) { return (n || 0).toLocaleString('en-US'); }

function fmtTime(ms) {
	if (!ms) return '-';
	var d = new Date(ms);
	return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' +
		('0' + d.getDate()).slice(-2) + ' ' + ('0' + d.getHours()).slice(-2) + ':' +
		('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
}

function firstQuestion(rec) {
	return (rec && rec.questions_json && rec.questions_json[0]) || {};
}

function firstAnswer(rec) {
	var a = (rec && rec.answers_json && rec.answers_json[0]) || null;
	return a ? (a.payload_text || a.data || '') : '';
}

function csvCell(v) {
	var s = String(v == null ? '' : v).replace(/"/g, '""');
	return '"' + s + '"';
}

function downloadCsv(records) {
	var head = [ 'id', 'created_at_ms', 'client_ip', 'qname', 'qtype', 'rcode', 'status', 'elapsed_ms', 'answer_count', 'error' ];
	var lines = [ head.join(',') ];
	(records || []).forEach(function(r) {
		var q = firstQuestion(r);
		lines.push([
			r.id, r.created_at_ms, r.client_ip, q.name, q.qtype, r.rcode,
			r.has_response ? 'has_response' : 'no_response', r.elapsed_ms,
			r.answer_count, r.error
		].map(csvCell).join(','));
	});
	var blob = new Blob([ lines.join('\n') + '\n' ], { type: 'text/csv;charset=utf-8' });
	var url = URL.createObjectURL(blob);
	var a = document.createElement('a');
	a.href = url;
	a.download = 'oxidns-query-records.csv';
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	URL.revokeObjectURL(url);
}

function selectNode(options, value) {
	var sel = E('select', { 'class': 'cbi-input-select' });
	options.forEach(function(o) {
		var id = Array.isArray(o) ? o[0] : o;
		var label = Array.isArray(o) ? o[1] : (o || _('All types'));
		sel.appendChild(E('option', { 'value': id, 'selected': value === id ? 'selected' : null }, label));
	});
	return sel;
}

function build(opts) {
	opts = opts || {};
	var initial = opts.filter || {};
	var state = {
		records: [], cursor: undefined, total: 0, busy: false,
		qname: initial.qname || '', client: initial.client || ''
	};
	var wrap = E('div', { 'class': 'domain-panel' });

	var qInput = E('input', { 'type': 'text', 'class': 'cbi-input-text',
		'placeholder': _('Domain contains'), 'value': state.qname });
	var ipInput = E('input', { 'type': 'text', 'class': 'cbi-input-text',
		'placeholder': _('Client IP fragment'), 'value': state.client });
	var rcodeInput = E('input', { 'type': 'text', 'class': 'cbi-input-text',
		'placeholder': _('RCODE, e.g. NoError'), 'style': 'width:130px' });
	var typeSel = selectNode(QTYPES, initial.qtype || '');
	var statusSel = selectNode(STATUSES, '');
	var refreshBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral' }, _('Refresh'));
	var exportBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral' }, _('Export CSV'));
	var filterBar = E('div', { 'class': 'domain-filters' }, [
		E('label', { 'class': 'domain-filter' }, [ E('span', {}, _('Domain ')), qInput ]),
		E('label', { 'class': 'domain-filter' }, [ E('span', {}, _('Type ')), typeSel ]),
		E('label', { 'class': 'domain-filter' }, [ E('span', {}, _('Client ')), ipInput ]),
		E('label', { 'class': 'domain-filter' }, [ E('span', {}, 'RCODE '), rcodeInput ]),
		E('label', { 'class': 'domain-filter' }, [ E('span', {}, _('Status ')), statusSel ]),
		refreshBtn, exportBtn
	]);

	var summary = E('div', { 'class': 'metric-note' }, _('Loading...'));
	var tableWrap = E('div', { 'class': 'domain-table-wrap' });
	var foot = E('div', { 'class': 'domain-foot' });

	function render() {
		var table = E('table', { 'class': 'table domain-table' });
		table.appendChild(E('tr', {}, [
			E('th', {}, _('Time')), E('th', {}, _('Domain')), E('th', {}, _('Type')),
			E('th', {}, _('Client')), E('th', {}, _('Result')), E('th', {}, _('Answer')),
			E('th', {}, _('Latency')), E('th', {}, '')
		]));
		state.records.forEach(function(r) {
			var q = firstQuestion(r);
			var bad = !!r.error || (r.rcode && !/^(NoError|NOERROR)$/i.test(r.rcode));
			table.appendChild(E('tr', { 'class': 'oxidns-clickable',
				'click': function() { if (opts.openDetail) opts.openDetail(r.id); } }, [
				E('td', {}, fmtTime(r.created_at_ms)),
				E('td', { 'class': 'domain-name' }, (q.name || '').replace(/\.$/, '')),
				E('td', {}, q.qtype || '-'),
				E('td', {}, r.client_ip || '-'),
				E('td', {}, E('span', { 'class': bad ? 'badge-warn' : 'badge-good' },
					r.error ? _('Query error') : (r.rcode || (r.has_response ? _('Has response') : _('No response'))))),
				E('td', {}, firstAnswer(r) || '-'),
				E('td', {}, ((r.elapsed_ms || 0) + ' ms')),
				E('td', {}, E('div', { 'class': 'oxidns-cluster' }, [
					E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral oxidns-xs',
						'click': function(ev) {
							ev.stopPropagation();
							if (opts.openDetail) opts.openDetail(r.id);
						} }, _('Details')),
					E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral oxidns-xs',
						'click': function(ev) {
							ev.stopPropagation();
							var n = (q.name || '').replace(/\.$/, '');
							if (n && opts.addRule) opts.addRule(n);
						} }, _('Add rule'))
				]))
			]));
		});
		if (!state.records.length)
			table.appendChild(E('tr', {}, [ E('td', { 'class': 'metric-note' }, _('No matching query records')) ]));
		DOM.content(tableWrap, table);
		summary.textContent = _('Loaded ') + fmt(state.records.length) + _(' entries') +
			(state.total ? _(' / total ') + fmt(state.total) + _(' entries') : '') +
			_(' (click any row to view its execution path)');
		var kids = [];
		if (state.cursor)
			kids.push(E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { load(true); } }, _('Load more')));
		DOM.content(foot, kids);
	}

	function filters() {
		return {
			qname: qInput.value || '', qtype: typeSel.value || '',
			client: ipInput.value || '', rcode: rcodeInput.value || '',
			status: statusSel.value || ''
		};
	}

	function load(append) {
		if (state.busy) {
			summary.textContent = _('Loading, please wait...');
			return;
		}
		state.busy = true;
		if (!append) summary.textContent = _('Loading...');
		var f = filters();
		callRecords(100, append ? state.cursor : undefined,
			f.qname, f.qtype, f.rcode, f.status, undefined, f.client).then(function(res) {
			if (res && res.ok === false) throw new Error(res.code || res.message);
			var d = parseBody(res);
			if (!d || d.ok === false || !d.records) throw new Error((d && (d.code || d.message)) || 'no records');
			state.records = append ? state.records.concat(d.records) : d.records;
			state.cursor = d.next_cursor;
			state.total = d.total || state.records.length;
			state.busy = false;
			render();
		}).catch(function(err) {
			state.busy = false;
			summary.textContent = _('Records load failed: ') + (err && err.message ? err.message : _('unknown error'));
		});
	}

	refreshBtn.addEventListener('click', function() { load(false); });
	exportBtn.addEventListener('click', function() {
		downloadCsv(state.records);
		summary.textContent = _('Exported the loaded ') + fmt(state.records.length) + _(' records');
	});
	[ qInput, ipInput, rcodeInput ].forEach(function(input) {
		input.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') load(false);
		});
	});
	/* Only the most recently rendered Records panel should react to a filter
	 * event. Drop the previous listener before attaching this one so repeated
	 * renders cannot accumulate closures or double-load. */
	if (recordsFilterHandler)
		window.removeEventListener('oxidns-record-filter', recordsFilterHandler);
	recordsFilterHandler = function(ev) {
		var f = (ev && ev.detail) || {};
		if (f.qname != null) qInput.value = f.qname;
		if (f.client != null) ipInput.value = f.client;
		load(false);
	};
	window.addEventListener('oxidns-record-filter', recordsFilterHandler);

	wrap.appendChild(filterBar);
	wrap.appendChild(summary);
	wrap.appendChild(tableWrap);
	wrap.appendChild(foot);
	load(false);
	return wrap;
}

return baseclass.extend({
	render: function(opts) { return build(opts); }
});
