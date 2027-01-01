'use strict';

import { createSegmentedTabs, CLOSE_D, DOWNLOAD_D, SLIDERS_D, SORT_D, SEARCH_D, D, R, tr, byId, h, on, setA, makeSvgIcon } from './dom.js';

const PAGE_SIZE = 200;
const SEARCH_DEBOUNCE_MS = 120;

const SEV_GROUP = {
	emerg: 'err',
	alert: 'err',
	crit: 'err',
	err: 'err',
	warn: 'warn',
	warning: 'warn',
	notice: 'notice',
	info: 'info',
	debug: 'info'
};

const SEV_LABEL = {
	emerg: ['紧急', 'EMERG'],
	alert: ['警报', 'ALERT'],
	crit: ['严重', 'CRIT'],
	err: ['错误', 'ERR'],
	warn: ['警告', 'WARN'],
	warning: ['警告', 'WARN'],
	notice: ['通知', 'NOTICE'],
	info: ['信息', 'INFO'],
	debug: ['调试', 'DEBUG']
};

const RE_RPC = /^\[([^\]]+)\]\s+([a-z0-9_-]+)\.(emerg|alert|crit|err|warn|warning|notice|info|debug|unknown):\s*(.*)$/i;
const RE_CLASSIC = /^([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+(\d{2}:\d{2}:\d{2})\s+\d{4})\s+([a-z0-9_-]+)\.(emerg|alert|crit|err|warn|warning|notice|info|debug|unknown):?\s+(.*)$/i;
const RE_PROC = /^([A-Za-z0-9_./@-]{1,40}(?:\[\d+\])?):(?:\s+(.*)|$)/;
const RE_DMESG = /^\[\s*(\d+(?:\.\d+)?)\s*\]\s*(.*)$/;
const RE_TIME = /(?:(上午|下午|凌晨|中午|晚上)\s*)?(\d{1,2}):(\d{2}):(\d{2})(?:\s*(AM|PM))?/i;
const RE_LOG_ROUTE = /(?:^|\/)(syslog|dmesg|logs)\/?$/i;

const taValDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');

function compactTime(rawTs) {
	const m = String(rawTs || '').match(RE_TIME);
	if (!m) return String(rawTs || '').trim().slice(0, 12);
	let hh = parseInt(m[2], 10);
	const zhP = m[1] || '';
	const enP = (m[5] || '').toUpperCase();
	if ((enP === 'PM' || zhP === '下午' || zhP === '晚上') && hh < 12) hh += 12;
	else if ((enP === 'AM' || zhP === '凌晨') && hh === 12) hh = 0;
	return `${String(hh).padStart(2, '0')}:${m[3]}:${m[4]}`;
}

function splitProc(rest, fallback) {
	const m = rest.match(RE_PROC);
	if (m && !/^\d+$/.test(m[1])) {
		const proc = m[1];
		return {
			proc,
			procBase: proc.replace(/\[\d+\]$/, ''),
			msg: m[2] ?? ''
		};
	}
	const fb = fallback || '';
	return { proc: fb, procBase: fb, msg: rest };
}

function splitKernelSubsys(body) {
	const colonIdx = body.indexOf(': ');
	if (colonIdx > 0 && colonIdx <= 36) {
		const prefix = body.slice(0, colonIdx).trim();
		if (/^[A-Za-z0-9_./-]{1,28}$/.test(prefix) && !/^\d+$/.test(prefix)) {
			return { src: prefix, msg: body.slice(colonIdx + 2) };
		}
		const dm = prefix.match(/^([A-Za-z][A-Za-z0-9_.-]{1,20})\s+(.+)$/);
		if (dm && /[\d.:/-]/.test(dm[2]) && dm[2].split(/\s+/).length <= 3) {
			return { src: dm[1], msg: body.slice(dm[1].length).trim() };
		}
	}
	return { src: '', msg: body };
}

function logRow(raw, fullTime, time, facility, severity, body) {
	const fac = facility.toLowerCase(), sev = severity.toLowerCase();
	const { proc, procBase, msg } = splitProc(body, fac);
	return { raw, fullTime: fullTime.trim(), time, fac, sev, sevGroup: SEV_GROUP[sev] || 'info',
		proc, procBase, procLower: procBase.toLowerCase(), msg, searchKey: (fac + ' ' + sev + ' ' + proc + ' ' + msg).toLowerCase() };
}

function parseSyslogLine(line) {
	let m = line.match(RE_RPC);
	if (m) {
		return logRow(line, m[1], compactTime(m[1]), m[2], m[3], m[4]);
	}
	m = line.match(RE_CLASSIC);
	if (m) return logRow(line, m[1], m[2], m[3], m[4], m[5]);

	return {
		raw: line,
		time: '',
		fullTime: '',
		fac: '',
		sev: '',
		sevGroup: '',
		proc: '',
		procBase: '',
		procLower: '',
		msg: line,
		unparsed: true,
		searchKey: line.toLowerCase()
	};
}

function parseKernelLine(line) {
	const m = line.match(RE_DMESG);
	if (m) {
		const numStr = m[1];
		const [sec, frac = ''] = numStr.split('.');
		const time = `${sec}.${frac.slice(0, 3).padEnd(3, '0')}s`;
		const uptime = parseFloat(numStr);
		const { src, msg } = splitKernelSubsys(m[2]);
		return {
			raw: line,
			time,
			fullTime: `[${numStr}s]`,
			uptime: Number.isFinite(uptime) ? uptime : null,
			proc: src,
			procBase: src,
			procLower: src.toLowerCase(),
			msg,
			searchKey: `${time} ${src} ${msg}`.toLowerCase()
		};
	}

	return {
		raw: line,
		time: '',
		fullTime: '',
		uptime: null,
		proc: '',
		procBase: '',
		procLower: '',
		msg: line,
		isCont: true,
		searchKey: line.toLowerCase()
	};
}

function detectKind(box, rawText) {
	const dp = window.L?.env?.dispatchpath || [];
	if (dp.includes('dmesg') || /\/dmesg(?:\/|$)/i.test(window.location.pathname || '')) return 'kernel';
	if (dp.includes('syslog') || /\/syslog(?:\/|$)/i.test(window.location.pathname || '')) return 'syslog';
	if (box.querySelector('#logFromTime, #logToTime, #invertAscendingSort')) return 'kernel';
	if (box.querySelector('#logFacilitySelect, #logMaxRows')) return 'syslog';
	const lines = String(rawText || '').split('\n').filter((l) => l.trim()).slice(0, 6);
	if (lines.length && lines.every((l) => RE_DMESG.test(l))) return 'kernel';
	return 'syslog';
}

function renderHighlight(target, text, query) {
	const str = String(text || '');
	if (!query) {
		target.textContent = str;
		return;
	}
	const lower = str.toLowerCase();
	const qLen = query.length;
	let pos = 0;
	let idx = lower.indexOf(query, pos);
	if (idx < 0) {
		target.textContent = str;
		return;
	}
	target.textContent = '';
	while (idx >= 0) {
		if (idx > pos) target.appendChild(D.createTextNode(str.slice(pos, idx)));
		target.appendChild(h('mark', 'lx-log-hl', [str.slice(idx, idx + qLen)]));
		pos = idx + qLen;
		idx = lower.indexOf(query, pos);
	}
	if (pos < str.length) target.appendChild(D.createTextNode(str.slice(pos)));
}

function hasActiveNativeFilters(rows) {
	for (const r of rows) {
		for (const el of r.querySelectorAll('input, select')) {
			if (el.id === 'invertAscendingSort') continue;
			if (el.type === 'checkbox') {
				if (el.checked) return true;
			} else if (el.tagName === 'SELECT') {
				if (el.value && el.value !== 'any') return true;
			} else if (el.id === 'logFromTime') {
				if (el.value && el.value !== '0') return true;
			} else if (el.id === 'logMaxRows') {
				if (el.value && el.value !== '1000') return true;
			} else if (String(el.value || '').trim()) {
				return true;
			}
		}
	}
	return false;
}

function exportFilename(isKernel) {
	const rawHost = R.dataset.lxHost || 'openwrt';
	const host = String(rawHost).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'openwrt';
	const d = new Date();
	const p = (n) => String(n).padStart(2, '0');
	const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
	return `${host}-${isKernel ? 'dmesg' : 'syslog'}-${stamp}.log`;
}

function enhanceLogBox(box, ta) {
	if (box._lxLog || ta._lxLog) return;
	box._lxLog = 1;
	ta._lxLog = 1;

	const getTaVal = () => (taValDesc?.get ? taValDesc.get.call(ta) : ta.value);
	const initialVal = getTaVal();
	const kind = detectKind(box, initialVal);
	const isKernel = kind === 'kernel';

	const downBtn = byId('scrollDownButton');
	const upBtn = byId('scrollUpButton');
	const downWrap = downBtn?.closest('#content_syslog > div') || null;
	const upWrap = upBtn?.closest('#content_syslog > div') || null;
	const invSort = isKernel ? box.querySelector('#invertAscendingSort') : null;

	const listeners = new AbortController();
	const nativeFilterRows = [];
	for (const child of [...box.children]) {
		if (child === ta || child === downWrap || child === upWrap) continue;
		if (child.classList.contains('cbi-section-descr')) {
			if (!child.textContent.trim()) child.hidden = true;
			continue;
		}
		if (child.querySelector('input, select')) {
			child.classList.add('lx-log-adv-row');
			nativeFilterRows.push(child);
		}
	}

	let viewMode = 'list';
	let sevFilter = 'all';
	let procFilter = '';
	let query = '';
	let newestFirst = isKernel ? Boolean(invSort?.checked) : true;
	let advOpen = false;
	let displayLimit = PAGE_SIZE;
	let lastRaw = null;
	let parsedRows = [], parsedText = '';
	let parsedRawDesc = false;
	let filteredRows = [];
	let renderedCount = 0;
	let dirtyParse = false;
	let dirtyList = false;
	let searchTimer = 0;

	const modeOpts = [
		['list', tr('列表', 'List')],
		['raw', tr('原始文本', 'Raw')]
	];
	const tabs = createSegmentedTabs(modeOpts, key => setMode(key));
	const modeTabs = tabs.element;

	const sevChips = [];
	const syncSeverity = () => sevChips.forEach(([key, button]) => {
		button.classList.toggle('is-active', key === sevFilter);
		setA(button, 'aria-pressed', String(key === sevFilter));
	});
	const sevGroupEl = h('div', 'lx-log-chips');
	if (!isKernel) {
		const opts = [
			['all', tr('全部', 'All')],
			['err', tr('错误', 'Error')],
			['warn', tr('警告', 'Warn')],
			['notice', tr('通知', 'Notice')],
			['info', tr('信息', 'Info')]
		];
		opts.forEach(([k, lbl]) => {
			const b = E('button', {
				'type': 'button',
				'class': 'lx-log-chip' + (k === 'all' ? ' is-active' : ''),
				'aria-pressed': String(k === 'all')
			}, [lbl]);
			on(b, 'click', () => {
				if (sevFilter === k) return;
				sevFilter = k;
				displayLimit = PAGE_SIZE;
				syncSeverity();
				renderList();
			});
			sevChips.push([k, b]);
			sevGroupEl.appendChild(b);
		});
	}

	const searchInput = E('input', {
		'type': 'text',
		'class': 'lx-log-q',
		'placeholder': tr('筛选进程或关键词…', 'Filter process or keyword…'),
		'autocomplete': 'off',
		'spellcheck': 'false',
		'aria-label': tr('筛选日志', 'Filter logs')
	});
	const searchClear = E('button', {
		'type': 'button',
		'class': 'lx-log-q-clr',
		'hidden': '',
		'title': tr('清空', 'Clear'),
		'aria-label': tr('清空搜索', 'Clear search')
	}, [makeSvgIcon(CLOSE_D, 12, 2)]);
	const searchWrap = h('div', 'lx-log-search', [
		makeSvgIcon(SEARCH_D, 14, 1.7, { 'class': 'lx-log-q-ico' }),
		searchInput,
		searchClear
	]);

	const flushSearch = () => {
		clearTimeout(searchTimer);
		const next = searchInput.value.trim().toLowerCase();
		if (next === query) return false;
		query = next;
		displayLimit = PAGE_SIZE;
		return true;
	};
	on(searchInput, 'input', () => {
		searchClear.hidden = !searchInput.value;
		clearTimeout(searchTimer);
		searchTimer = setTimeout(() => { if (flushSearch()) renderList(); }, SEARCH_DEBOUNCE_MS);
	});
	on(searchClear, 'click', () => {
		clearTimeout(searchTimer);
		searchInput.value = '';
		searchClear.hidden = true;
		if (query) {
			query = '';
			displayLimit = PAGE_SIZE;
			renderList();
		}
		searchInput.focus();
	});

	const sortLbl = h('span', '');
	const sortBtn = E('button', { 'type': 'button', 'class': 'lx-log-btn' }, [
		makeSvgIcon(SORT_D, 13, 1.7),
		sortLbl
	]);
	const updateSortBtn = () => {
		sortLbl.textContent = newestFirst ? tr('最新在前', 'Newest first') : tr('最早在前', 'Oldest first');
		setA(sortBtn, 'aria-pressed', String(newestFirst));
	};
	on(sortBtn, 'click', () => {
		newestFirst = !newestFirst;
		displayLimit = PAGE_SIZE;
		updateSortBtn();
		if (invSort && invSort.checked !== newestFirst) {
			invSort.checked = newestFirst;
			invSort.dispatchEvent(new Event('change', { bubbles: true }));
		}
		renderList();
	});
	if (invSort) {
		on(invSort, 'change', () => {
			if (newestFirst !== invSort.checked) {
				newestFirst = invSort.checked;
				displayLimit = PAGE_SIZE;
				updateSortBtn();
				renderList();
			}
		}, { signal: listeners.signal });
	}
	updateSortBtn();

	let advBtn = null;
	let advDot = null;
	let advPanel = null;
	const syncAdvDot = () => {
		if (!advDot) return;
		advDot.hidden = !hasActiveNativeFilters(nativeFilterRows);
	};

	if (nativeFilterRows.length) {
		advDot = E('span', { 'class': 'lx-log-dot', 'hidden': '' });
		advBtn = E('button', {
			'type': 'button',
			'class': 'lx-log-btn',
			'aria-expanded': 'false'
		}, [
			makeSvgIcon(SLIDERS_D, 13, 1.7),
			h('span', '', [tr('高级筛选', 'Advanced')]),
			advDot
		]);
		advPanel = E('div', { 'class': 'lx-log-adv', 'hidden': '' });
		const advBody = h('div', 'lx-log-adv-body');
		nativeFilterRows.forEach((row) => advBody.appendChild(row));
		advPanel.appendChild(advBody);

		on(advBtn, 'click', () => {
			advOpen = !advOpen;
			advPanel.hidden = !advOpen;
			advBtn.classList.toggle('is-active', advOpen);
			setA(advBtn, 'aria-expanded', String(advOpen));
		});
		on(advBody, 'input', syncAdvDot);
		on(advBody, 'change', syncAdvDot);
		syncAdvDot();
	}

	const exportBtn = E('button', {
		'type': 'button',
		'class': 'lx-log-btn',
		'title': tr('导出当前日志 (.log)', 'Export current logs (.log)')
	}, [
		makeSvgIcon(DOWNLOAD_D, 14, 1.7),
		h('span', '', [tr('导出', 'Export')])
	]);
	on(exportBtn, 'click', () => {
		let text = '';
		if (viewMode === 'raw') {
			const raw = getTaVal() || '';
			text = raw.replace(/\r\n?/g, '\n');
			if (text && !text.endsWith('\n')) text += '\n';
		} else {
			if (flushSearch() || dirtyParse || dirtyList) renderList();
			if (filteredRows.length) text = filteredRows.map((r) => r.raw).join('\n') + '\n';
		}
		if (!text.trim()) return;
		const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const a = E('a', { 'href': url, 'download': exportFilename(isKernel), 'style': 'display:none' });
		D.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	});

	const listCtrl = h('div', 'lx-log-list-ctrl', [
		!isKernel ? sevGroupEl : null,
		searchWrap,
		sortBtn
	].filter(Boolean));
	const rightCtrl = h('div', 'lx-log-ctrl', [listCtrl, exportBtn, advBtn].filter(Boolean));
	const toolbar = h('div', 'lx-log-bar', [modeTabs, rightCtrl]);

	const summaryEl = h('span', 'lx-log-sum');
	const procBadgeTxt = h('span', 'lx-mono');
	const procBadgeClr = E('button', {
		'type': 'button',
		'class': 'lx-log-pf-clr',
		'title': tr('清除进程筛选', 'Clear process filter'),
		'aria-label': tr('清除进程筛选', 'Clear process filter')
	}, [makeSvgIcon(CLOSE_D, 11, 2)]);
	const procBadge = E('span', { 'class': 'lx-log-pf', 'hidden': '' }, [procBadgeTxt, procBadgeClr]);
	on(procBadgeClr, 'click', () => {
		procFilter = '';
		displayLimit = PAGE_SIZE;
		renderList();
	});

	const hintEl = h('span', 'lx-log-hint', [
		tr('点进程名筛选', 'Click process to filter')
	]);
	const cardHead = h('div', 'lx-log-head', [
		h('div', 'lx-log-head-l', [summaryEl, procBadge]),
		hintEl
	]);
	const listEl = h('div', 'lx-log-list');
	const listBody = h('div', '', [listEl]);
	const moreBar = E('div', { 'class': 'lx-log-more', 'hidden': '' });
	const card = h('div', 'lx-log-card', [cardHead, listBody, moreBar]);

	on(listEl, 'click', (ev) => {
		const pickBtn = ev.target.closest?.('.lx-log-src[data-proc]');
		if (!pickBtn) return;
		const proc = pickBtn.dataset.proc;
		if (!proc) return;
		flushSearch();
		procFilter = procFilter.toLowerCase() === proc.toLowerCase() ? '' : proc;
		displayLimit = PAGE_SIZE;
		renderList();
	});

	const ensureParsed = () => {
		if (!dirtyParse) return;
		dirtyParse = false;
		const append = parsedText && lastRaw.startsWith(parsedText) && (parsedText.endsWith('\n') || lastRaw[parsedText.length] === '\n');
		const lines = (append ? lastRaw.slice(parsedText.length) : String(lastRaw || '')).replace(/\r\n?/g, '\n').split('\n').filter((l) => l.length > 0);
		const rows = lines.map(isKernel ? parseKernelLine : parseSyslogLine);
		parsedRows = append ? parsedRows.concat(rows) : rows;
		parsedText = lastRaw;
		if (isKernel) {
			let firstT = null;
			let lastT = null;
			for (let i = 0; i < parsedRows.length; i++) {
				if (parsedRows[i].uptime != null) { firstT = parsedRows[i].uptime; break; }
			}
			for (let i = parsedRows.length - 1; i >= 0; i--) {
				if (parsedRows[i].uptime != null) { lastT = parsedRows[i].uptime; break; }
			}
			parsedRawDesc = firstT != null && lastT != null && firstT !== lastT
				? firstT > lastT
				: Boolean(invSort?.checked);
		}
	};

	const buildRow = (r, pfLower) => {
		const rowCls = 'lx-log-row'
			+ (isKernel ? ' is-kernel' : '')
			+ (r.unparsed || r.isCont ? ' is-plain' : '');
		const rowEl = h('div', rowCls);
		const metaChildren = [
			E('span', { 'class': 'lx-log-ts lx-mono', 'title': r.fullTime || '' }, [r.time || '—'])
		];

		if (!isKernel) {
			const lblPair = SEV_LABEL[r.sev];
			const badgeCls = r.sev
				? `lx-log-lvl is-${r.sev === 'debug' ? 'debug' : r.sevGroup}`
				: 'lx-log-lvl is-empty';
			metaChildren.push(E('span', {
				'class': badgeCls,
				'title': r.fac ? `${r.fac}.${r.sev}` : ''
			}, [lblPair ? tr(lblPair[0], lblPair[1]) : '—']));
		}

		if (r.proc) {
			const srcBtn = E('button', {
				'type': 'button',
				'class': 'lx-log-src lx-mono' + (pfLower && r.procLower === pfLower ? ' is-picked' : ''),
				'data-proc': r.procBase,
				'title': tr(`点击筛选 ${r.procBase}`, `Click to filter ${r.procBase}`)
			});
			renderHighlight(srcBtn, r.proc, query);
			metaChildren.push(srcBtn);
		} else {
			metaChildren.push(h('span', 'lx-log-src is-empty lx-mono', ['—']));
		}

		const msgEl = h('div', 'lx-log-msg lx-mono');
		renderHighlight(msgEl, r.msg, query);

		rowEl.appendChild(h('div', 'lx-log-meta', metaChildren));
		rowEl.appendChild(msgEl);
		return rowEl;
	};

	const updateSummaryAndMore = () => {
		const total = parsedRows.length;
		const matched = filteredRows.length;
		const shown = renderedCount;

		if (shown < matched) {
			summaryEl.textContent = tr(
				`已显示 ${shown} / ${matched} 条（共 ${total} 条）`,
				`Showing ${shown} of ${matched} (${total} total)`
			);
		} else if (matched !== total) {
			summaryEl.textContent = tr(
				`共显示 ${matched} / ${total} 条`,
				`Showing ${matched} / ${total}`
			);
		} else {
			summaryEl.textContent = tr(`共 ${total} 条`, `${total} entries`);
		}

		if (matched > shown) {
			const remain = matched - shown;
			const step = Math.min(PAGE_SIZE, remain);
			moreBar.textContent = '';
			const loadBtn = E('button', { 'type': 'button', 'class': 'lx-log-btn' }, [
				tr(`显示更多 (+${step})`, `Load more (+${step})`)
			]);
			on(loadBtn, 'click', () => {
				displayLimit += PAGE_SIZE;
				appendSlice();
			});
			moreBar.appendChild(loadBtn);
			if (remain > PAGE_SIZE) {
				const allBtn = E('button', { 'type': 'button', 'class': 'lx-log-btn is-subtle' }, [
					tr(`显示全部 (${matched})`, `Show all (${matched})`)
				]);
				on(allBtn, 'click', () => {
					displayLimit = matched;
					appendSlice();
				});
				moreBar.appendChild(allBtn);
			}
			moreBar.hidden = false;
		} else {
			moreBar.hidden = true;
		}
	};

	const appendSlice = () => {
		const target = Math.min(filteredRows.length, displayLimit);
		if (target <= renderedCount) {
			updateSummaryAndMore();
			return;
		}
		const pfLower = procFilter.toLowerCase();
		const frag = D.createDocumentFragment();
		for (let i = renderedCount; i < target; i++) {
			frag.appendChild(buildRow(filteredRows[i], pfLower));
		}
		listEl.appendChild(frag);
		renderedCount = target;
		updateSummaryAndMore();
	};

	const renderList = () => {
		if (viewMode !== 'list' || D.hidden) {
			dirtyList = true;
			return;
		}
		ensureParsed();
		dirtyList = false;

		const rev = isKernel ? newestFirst !== parsedRawDesc : newestFirst;
		const pfLower = procFilter.toLowerCase();
		const total = parsedRows.length;
		const filtered = [];
		for (let i = 0; i < total; i++) {
			const r = parsedRows[rev ? total - 1 - i : i];
			if (!isKernel && sevFilter !== 'all' && r.sevGroup !== sevFilter) continue;
			if (pfLower && r.procLower !== pfLower) continue;
			if (query && !r.searchKey.includes(query)) continue;
			filtered.push(r);
		}
		filteredRows = filtered;
		exportBtn.disabled = !filtered.length;

		procBadge.hidden = !procFilter;
		if (procFilter) procBadgeTxt.textContent = procFilter;

		renderedCount = 0;
		listEl.textContent = '';

		if (!filtered.length) {
			listEl.hidden = true;
			let emptyEl = listBody.querySelector('.lx-log-empty');
			if (emptyEl) emptyEl.remove();
			const hasClientFilter = (!isKernel && sevFilter !== 'all') || Boolean(procFilter) || Boolean(query);
			const emptyChildren = [
				h('span', '', [
					total
						? tr('没有匹配的日志记录', 'No matching log entries')
						: tr('暂无日志记录', 'No log entries')
				])
			];
			if (hasClientFilter) {
				const resetBtn = E('button', { 'type': 'button', 'class': 'lx-log-reset' }, [
					tr('重置筛选', 'Reset filters')
				]);
				on(resetBtn, 'click', () => {
					clearTimeout(searchTimer);
					sevFilter = 'all';
					procFilter = '';
					query = '';
					searchInput.value = '';
					searchClear.hidden = true;
					displayLimit = PAGE_SIZE;
					syncSeverity();
					renderList();
				});
				emptyChildren.push(resetBtn);
			}
			listBody.appendChild(h('div', 'lx-log-empty', emptyChildren));
			updateSummaryAndMore();
			return;
		}

		listBody.querySelector('.lx-log-empty')?.remove();
		listEl.hidden = false;
		appendSlice();
	};

	const setMode = (mode) => {
		viewMode = mode;
		const isList = mode === 'list';
		tabs.sync(mode);
		listCtrl.hidden = !isList;
		card.hidden = !isList;
		ta.hidden = isList;
		if (downWrap) downWrap.hidden = isList;
		if (upWrap) upWrap.hidden = isList;
		if (isList) {
			if (dirtyParse || dirtyList || renderedCount === 0) renderList();
			else exportBtn.disabled = !filteredRows.length;
		} else {
			exportBtn.disabled = !String(getTaVal() || '').trim();
		}
	};

	const syncRaw = (val) => {
		const raw = String(val ?? '');
		if (raw === lastRaw) return;
		lastRaw = raw;
		dirtyParse = true;
		dirtyList = true;
		if (viewMode === 'list' && !D.hidden) renderList();
		else if (viewMode === 'raw') exportBtn.disabled = !raw.trim();
	};

	const visible = () => {
		if (!D.hidden && viewMode === 'list' && (dirtyParse || dirtyList)) renderList();
	};
	on(D, 'visibilitychange', visible);

	if (taValDesc?.get && taValDesc?.set) {
		Object.defineProperty(ta, 'value', {
			configurable: true,
			enumerable: true,
			get() {
				return taValDesc.get.call(this);
			},
			set(v) {
				taValDesc.set.call(this, v);
				syncRaw(taValDesc.get.call(this));
			}
		});
	}
	const syncTextarea = () => syncRaw(getTaVal());
	on(ta, 'input', syncTextarea);
	on(ta, 'change', syncTextarea);

	const anchor = downWrap || ta;
	box.insertBefore(toolbar, anchor);
	if (advPanel) box.insertBefore(advPanel, anchor);
	box.insertBefore(card, anchor);
	ta.classList.add('lx-log-raw');

	syncRaw(initialVal);
	setMode('list');
	return () => {
		clearTimeout(searchTimer);
		listeners.abort();
		ta.removeEventListener('input', syncTextarea);
		ta.removeEventListener('change', syncTextarea);
		for (const row of nativeFilterRows) { box.insertBefore(row, toolbar); row.classList.remove('lx-log-adv-row'); }
		advPanel?.remove();
		toolbar.remove();
		card.remove();
		ta.hidden = false;
		ta.classList.remove('lx-log-raw');
		if (downWrap) downWrap.hidden = false;
		if (upWrap) upWrap.hidden = false;
		D.removeEventListener('visibilitychange', visible);
		if (taValDesc?.set) delete ta.value;
		delete box._lxLog;
		delete ta._lxLog;
	};
}

let releaseLogView;

export function initSyslogView() {
	releaseLogView?.();
	releaseLogView = null;
	const dp = window.L?.env?.dispatchpath || [];
	const onLogRoute = RE_LOG_ROUTE.test(dp.length ? dp[dp.length - 1] : window.location.pathname);
	const root = D.body;
	let current, release, deadline;
	const scan = () => {
		const ta = byId('syslog');
		if (ta === current) return;
		release?.();
		current = ta;
		clearTimeout(deadline);
		release = ta?.tagName === 'TEXTAREA' ? enhanceLogBox(byId('content_syslog') || ta.parentElement, ta) : null;
		if (!release) deadline = setTimeout(() => observer.disconnect(), 30000);
	};
	const observer = new MutationObserver(() => { if (!current?.isConnected) scan(); });
	if (!onLogRoute && !byId('syslog')) return;
	releaseLogView = () => {
		observer.disconnect();
		clearTimeout(deadline);
		release?.();
	};
	observer.observe(root, {childList: true, subtree: true});
	deadline = setTimeout(() => observer.disconnect(), 30000);
	scan();
}
