'use strict';

import { createSegmentedTabs, CLOSE_D, CHEV_D, D, tr, byId, h, on, setA, makeSvgIcon } from './dom.js';

const STAGE_META = {
	ingress: { name: 'INGRESS', zh: '网卡入口', en: 'NIC Ingress', descZh: '网卡接收后最先触发', descEn: 'Triggered immediately after NIC receive' },
	prerouting: { name: 'PREROUTING', zh: '路由前', en: 'Pre-routing', descZh: '路由决策前处理与 DNAT', descEn: 'Before routing decision & DNAT' },
	input: { name: 'INPUT', zh: '进本机', en: 'Local In', descZh: '发往路由器本机的入站流量', descEn: 'Incoming traffic routed to this host' },
	forward: { name: 'FORWARD', zh: '转发', en: 'Forward', descZh: '经由路由器跨网段转发流量', descEn: 'Traffic forwarded between networks' },
	output: { name: 'OUTPUT', zh: '本机发出', en: 'Local Out', descZh: '由路由器本机发起的出站流量', descEn: 'Outgoing traffic from this host' },
	postrouting: { name: 'POSTROUTING', zh: '路由后', en: 'Post-routing', descZh: '离开网卡前的源地址转换与 SNAT', descEn: 'After routing decision & SNAT' }
};

const STAGE_ORDER = ['ingress', 'prerouting', 'input', 'forward', 'output', 'postrouting'];
const UNIT_MULT = {
	'': 1, b: 1,
	k: 1e3, kb: 1e3, ki: 1024, kib: 1024,
	m: 1e6, mb: 1e6, mi: 1024 ** 2, mib: 1024 ** 2,
	g: 1e9, gb: 1e9, gi: 1024 ** 3, gib: 1024 ** 3,
	t: 1e12, tb: 1e12, ti: 1024 ** 4, tib: 1024 ** 4,
	p: 1e15, pb: 1e15, pi: 1024 ** 5, pib: 1024 ** 5
};

function parseBytes(text) {
	const s = String(text || '').replace(/\u00a0/g, ' ').trim();
	const m = s.match(/([0-9][0-9.,]*)\s*([a-zA-Z]*)/);
	if (!m) return 0;
	let num = m[1];
	if (num.includes('.') && num.includes(',')) num = num.replace(/,/g, '');
	else if (/^[0-9]{1,3}(?:,[0-9]{3})+$/.test(num)) num = num.replace(/,/g, '');
	else num = num.replace(',', '.');
	const n = parseFloat(num);
	if (!Number.isFinite(n) || n <= 0) return 0;
	const u = m[2].toLowerCase();
	const mult = UNIT_MULT[u] ?? UNIT_MULT[u.replace(/bytes?$|b$/, '')] ?? 1;
	return Math.round(n * mult);
}

function fmtBytes(bytes) {
	if (!bytes || bytes <= 0) return '0 B';
	const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
	let v = bytes, i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	if (i === 0) return `${Math.round(v)} B`;
	return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

function familyTag(title) {
	if (/IPv4.*IPv6/i.test(title)) return 'inet';
	if (/IPv4/i.test(title)) return 'ip';
	if (/IPv6/i.test(title)) return 'ip6';
	if (/\bARP\b/i.test(title)) return 'arp';
	if (/Bridge|网桥/i.test(title)) return 'bridge';
	if (/Network device|网络设备/i.test(title)) return 'netdev';
	return '';
}

function extractQuoted(text) {
	const ms = [...String(text || '').matchAll(/["“「]([^"”」]+)["”」]/g)];
	return ms.length ? ms[ms.length - 1][1] : '';
}

function chainTypeOf(title) {
	if (/NAT/i.test(title)) return 'nat';
	if (/Route|路由/i.test(title)) return 'route';
	if (/filter|过滤/i.test(title)) return 'filter';
	return 'container';
}

function setChainOpen(cEl, open) {
	cEl.classList.toggle('is-collapsed', !open);
	const hd = cEl.querySelector(':scope > h4');
	if (hd) setA(hd, 'aria-expanded', String(open));
}

function resolveMatchOp(mid, tail) {
	const m = mid.trim().toLowerCase();
	const t = tail.trim().toLowerCase();
	if (!m) return null;
	if ((m === '不在' && (!t || t === '集合中' || t === '中')) || m === 'not in set' || m === 'not in') return '∉';
	if ((m === '在集合' && (!t || t === '中')) || (m === '是' && t === '之一') || m === 'in set' || m === 'is one of' || m === 'in') return '∈';
	if (t) return null;
	if (m === '是' || m === '等于' || m === 'is' || m === '==') return '=';
	if (m === '非' || m === '不是' || m === '不等于' || m === 'not' || m === 'is not' || m === '!=') return '≠';
	if (m === '大于或等于' || m === '大于等于' || m === 'greater than or equal to' || m === '>=') return '≥';
	if (m === '小于或等于' || m === '小于等于' || m === 'lower than or equal to' || m === 'less than or equal to' || m === '<=') return '≤';
	if (m === '大于' || m === 'greater than' || m === '>') return '>';
	if (m === '小于' || m === 'lower than' || m === 'less than' || m === '<') return '<';
	return null;
}

function polishMatchPills(tbl) {
	tbl.querySelectorAll('.nft-rules tr:not(.table-titles) > td:first-child > .ifacebadge').forEach((badge) => {
		if (badge.dataset.lxKv || badge.classList.contains('nft-counter') || badge.classList.contains('nft-comment')) return;
		const nodes = [...badge.childNodes].filter((n) => n.nodeType !== 3 || n.data.trim() !== '');
		if (nodes.length < 3 || nodes.length > 4) return;
		const [keyEl, midNode, valEl, tailNode] = nodes;
		if (keyEl.nodeType !== 1 || keyEl.tagName !== 'VAR') return;
		if (midNode.nodeType !== 3) return;
		if (valEl.nodeType !== 1 || valEl.tagName !== 'STRONG') return;
		if (tailNode && tailNode.nodeType !== 3) return;
		const op = resolveMatchOp(midNode.data, tailNode ? tailNode.data : '');
		if (!op) return;
		const isNeg = op === '≠' || op === '∉';
		midNode.replaceWith(h('span', 'lx-nft-op' + (isNeg ? ' is-neg' : ''), [op]));
		if (tailNode) tailNode.remove();
		badge.classList.add('lx-nft-kv');
		badge.dataset.lxKv = '1';
	});
}

const tableHeader = table => table.querySelector(':scope > h3, :scope > .cbi-section > h3, :scope > .lx-nft-th h3');

function parseModel(tblEls) {
	const tables = [];
	const allChains = [];
	const globalById = new Map();
	const inIfaces = new Set();
	const outIfaces = new Set();

	tblEls.forEach((tblEl, ti) => {
		const h3 = tableHeader(tblEl);
		const h3Text = h3 ? h3.textContent.trim() : '';
		const famTag = familyTag(h3Text);
		const firstH4 = tblEl.querySelector(':scope > .nft-chains > .nft-chain > h4');
		const fallbackName = firstH4?.id ? firstH4.id.split('.')[0] : '';
		const name = extractQuoted(h3Text) || fallbackName || `table-${ti}`;

		const table = {
			idx: ti,
			el: tblEl,
			label: famTag ? `${famTag} ${name}` : name,
			chainMap: new Map()
		};

		const chainEls = [...tblEl.querySelectorAll(':scope > .nft-chains > .nft-chain')];
		chainEls.forEach((cEl, ci) => {
			const hd = cEl.querySelector(':scope > h4');
			if (!hd) return;
			const rawTitle = hd.dataset.lxTitle || hd.textContent.trim();
			const id = hd.id || `${name}.${ci}`;
			const prefix = `${name}.`;
			const cName = id.startsWith(prefix) ? id.slice(prefix.length) : (extractQuoted(rawTitle) || id);
			const type = chainTypeOf(rawTitle);

			const hookEl = cEl.querySelector(':scope > .nft-chain-hook');
			const hs = hookEl ? [...hookEl.querySelectorAll('strong')].map((s) => s.textContent.trim()) : [];
			const rawHook = (hs[0] || '').toLowerCase();
			const hook = STAGE_META[rawHook] ? rawHook : null;
			const prio = hs.length >= 2 && /^-?\d+$/.test(hs[1]) ? parseInt(hs[1], 10) : 0;
			const policy = hs[2] ? hs[2].toLowerCase() : null;

			const rules = [];
			let directBytes = 0;
			cEl.querySelectorAll(':scope > .nft-rules tr:not(.table-titles)').forEach((trEl) => {
				const tds = trEl.querySelectorAll(':scope > td');
				if (tds.length < 2 || tds[0].classList.contains('center')) return;

				let rBytes = 0;
				trEl.querySelectorAll('.nft-counter').forEach((cnt) => {
					const v = cnt.querySelector('var');
					rBytes += parseBytes(v ? v.textContent : cnt.textContent);
				});
				directBytes += rBytes;

				tds[0].querySelectorAll('.ifacebadge').forEach((badge) => {
					const bt = badge.textContent || '';
					const isIn = /iifname|Ingress device|入站设备|流入设备|输入设备/i.test(bt);
					const isOut = !isIn && /oifname|Egress device|出站设备|流出设备|输出设备/i.test(bt);
					if (!isIn && !isOut) return;
					const set = isIn ? inIfaces : outIfaces;
					badge.querySelectorAll('strong').forEach((st) => {
						const v = st.textContent.replace(/\*+$/, '').trim();
						if (v && v !== 'lo' && v.length <= 16 && !/\s/.test(v)) set.add(v);
					});
				});

				const rawJumps = [];
				tds[1].querySelectorAll('a[href^="#"]').forEach((a) => {
					const href = decodeURIComponent(a.getAttribute('href').slice(1));
					const targetName = a.textContent.trim();
					rawJumps.push({ href, targetName });
				});

				rules.push({ bytes: rBytes, rawJumps, targets: [] });
			});

			const chain = {
				uid: `${ti}:${ci}`,
				name: cName,
				table,
				el: cEl,
				type,
				hook,
				prio,
				policy,
				rules,
				directBytes,
				effectiveBytes: directBytes,
				jumps: []
			};

			table.chainMap.set(cName, chain);
			if (!table.chainMap.has(id)) table.chainMap.set(id, chain);
			if (!globalById.has(id)) globalById.set(id, chain);
			allChains.push(chain);
		});

		tables.push(table);
	});

	allChains.forEach((chain) => {
		const seen = new Set();
		chain.rules.forEach((r) => {
			r.rawJumps.forEach(({ href, targetName }) => {
				const target = chain.table.chainMap.get(targetName) || chain.table.chainMap.get(href) || globalById.get(href);
				if (target && target !== chain) {
					r.targets.push(target);
					if (!seen.has(target.uid)) {
						seen.add(target.uid);
						chain.jumps.push(target);
					}
				}
			});
		});
	});

	allChains.forEach((chain) => {
		chain.effectiveBytes = calcChainBytes(chain, new Set());
	});

	return {
		tables,
		allChains,
		globalById,
		inIfaces: [...inIfaces].slice(0, 3),
		outIfaces: [...outIfaces].slice(0, 3)
	};
}

function calcChainBytes(chain, visited) {
	if (!chain || visited.has(chain.uid)) return 0;
	visited.add(chain.uid);
	let total = 0;
	for (const r of chain.rules) {
		if (!r.targets.length) {
			total += r.bytes;
		} else {
			let sub = 0;
			for (const t of r.targets) sub += calcChainBytes(t, visited);
			total += Math.max(r.bytes, sub);
		}
	}
	return total;
}

function collectJumpPaths(chain, maxDepth = 3) {
	const paths = [];
	const walk = (node, trail, seen) => {
		if (!node.jumps.length || trail.length >= maxDepth) {
			if (trail.length) paths.push(trail);
			return;
		}
		let expanded = false;
		for (const next of node.jumps) {
			if (seen.has(next.uid)) continue;
			expanded = true;
			const nextSeen = new Set(seen);
			nextSeen.add(next.uid);
			walk(next, trail.concat(next), nextSeen);
		}
		if (!expanded && trail.length) paths.push(trail);
	};
	const rootSeen = new Set([chain.uid]);
	for (const next of chain.jumps) {
		if (rootSeen.has(next.uid)) continue;
		const s = new Set(rootSeen);
		s.add(next.uid);
		walk(next, [next], s);
	}
	return paths;
}

function stageBadge(stageKey, hooks) {
	if (!hooks.length) return { text: '—', cls: 'is-muted' };
	if (hooks.some((c) => c.policy === 'drop')) return { text: 'DROP', cls: 'is-drop' };
	if (hooks.some((c) => c.type === 'nat')) {
		return {
			text: stageKey === 'prerouting' ? 'DNAT' : stageKey === 'postrouting' ? 'SNAT' : 'NAT',
			cls: 'is-nat'
		};
	}
	return { text: 'ACCEPT', cls: 'is-accept' };
}

function chainBadge(c) {
	if (c.policy === 'drop') return { text: 'DROP', cls: 'is-drop' };
	if (c.type === 'nat') return { text: 'NAT', cls: 'is-nat' };
	if (c.type === 'route') return { text: 'ROUTE', cls: 'is-warn' };
	return { text: 'ACCEPT', cls: 'is-accept' };
}

function flashEl(el) {
	el._lxFlash?.cancel();
	el._lxFlash = el.animate([
		{ borderColor: 'var(--lx-border-focus)', offset: 0 },
		{ borderColor: 'var(--lx-border-focus)', offset: 0.7 },
		{ borderColor: 'var(--lx-border)' }
	], {duration: 1600, easing: 'ease-out'});
}

export function initNftChains() {

	let viewMode = 'visual';
	let hitOnly = false;
	let selectedStage = 'input';
	let inspectedChain = null;
	let model = null;
	let applyMode = null;
	let inspectChain = null;

	const openInRaw = (chain) => {
		if (!chain) return;
		if (applyMode) applyMode('raw');
		if (chain.table.el.hidden) chain.table.el.hidden = false;
		if (chain.el.classList.contains('is-collapsed')) setChainOpen(chain.el, true);
		chain.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
		flashEl(chain.el);
	};

	const enhance = () => {
		const tblEls = [...D.querySelectorAll('.nft-table')];
		if (!tblEls.length) return;
		const root = tblEls[0].parentElement;

		tblEls.forEach((tbl) => {
			if (tbl._lx) return;
			tbl._lx = 1;
			polishMatchPills(tbl);
			const h3 = tableHeader(tbl);
			const chains = [...tbl.querySelectorAll(':scope > .nft-chains > .nft-chain')];
			chains.forEach((c) => {
				const hd = c.querySelector(':scope > h4');
				if (!hd) return;
				const hookEl = c.querySelector(':scope > .nft-chain-hook');
				const hs = hookEl ? [...hookEl.querySelectorAll('strong')].map((s) => s.textContent.trim()) : [];
				const meta = hs.length >= 3 ? `${hs[0]} · ${hs[2]}` : (hs[0] || '');
				const txt = hd.textContent.trim();
				hd.dataset.lxTitle = txt;
				hd.textContent = '';
				hd.tabIndex = 0;
				setA(hd, 'role', 'button');
				const left = [h('span', '', [txt])];
				if (meta) left.push(h('span', 'lx-nft-meta', [meta]));
				hd.appendChild(h('span', 'lx-nft-hd', left));
				hd.appendChild(makeSvgIcon(CHEV_D, 14, 1.7, { 'class': 'lx-nft-chev' }));
				setChainOpen(c, true);
				const tog = () => setChainOpen(c, c.classList.contains('is-collapsed'));
				on(hd, 'click', tog);
				on(hd, 'keydown', (ev) => {
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						tog();
					}
				});
			});
			if (h3) {
				const family = familyTag(h3.textContent);
				const bar = h('div', 'lx-nft-th', [
					h('div', 'lx-nft-th-l', [h3.cloneNode(true), ...(family ? [h('span', 'lx-nft-cnt', [family])] : []), h('span', 'lx-nft-cnt', [tr(chains.length + ' 条链', chains.length + (chains.length === 1 ? ' chain' : ' chains'))])])
				]);
				(h3.parentElement === tbl ? h3 : h3.parentElement).replaceWith(bar);
			}
		});

		if (!root || root._lxBar) return Boolean(root?._lxBar);
		root._lxBar = 1;
		model = parseModel(tblEls);

		const visWrap = h('div', 'lx-nft-vis');
		const pipeCard = h('section', 'lx-nft-card');
		const topCard = h('section', 'lx-nft-card');
		const inspectCard = E('section', { 'class': 'lx-nft-card lx-nft-inspect', 'hidden': '' });
		visWrap.appendChild(pipeCard);
		visWrap.appendChild(topCard);
		visWrap.appendChild(inspectCard);

		const syncVisibility = () => {
			if (!model) return;
			const isVis = viewMode === 'visual';
			visWrap.hidden = !isVis;
			model.tables.forEach((t) => {
				t.el.hidden = isVis;
			});
		};

		const renderInspector = () => {
			inspectCard.textContent = '';
			if (!inspectedChain) {
				inspectCard.hidden = true;
				return;
			}
			const c = inspectedChain;
			inspectCard.hidden = false;

			const bdg = c.hook ? chainBadge(c) : { text: tr('子链', 'Chain'), cls: 'is-muted' };
			const metaParts = [];
			if (c.hook) {
				metaParts.push(`${c.hook} · p${c.prio}${c.policy ? ` · ${c.policy}` : ''}`);
			}
			metaParts.push(tr(`${c.rules.length} 条规则`, `${c.rules.length} ${c.rules.length === 1 ? 'rule' : 'rules'}`));
			if (c.directBytes > 0) {
				metaParts.push(fmtBytes(c.directBytes));
			} else if (c.hook && c.effectiveBytes > 0) {
				metaParts.push(`${tr('累计 ', 'Total ')}${fmtBytes(c.effectiveBytes)}`);
			}

			const rawBtn = E('button', { 'type': 'button', 'class': 'lx-nft-ins-btn' }, [
				tr('在原始规则中查看', 'View in Raw Rules')
			]);
			on(rawBtn, 'click', () => openInRaw(c));

			const closeLbl = tr('关闭', 'Close');
			const closeBtn = E('button', {
				'type': 'button',
				'class': 'lx-nft-ins-close',
				'title': closeLbl,
				'aria-label': closeLbl
			}, [makeSvgIcon(CLOSE_D, 14, 1.8)]);
			on(closeBtn, 'click', () => {
				inspectedChain = null;
				renderInspector();
				syncInspection();
			});

			inspectCard.appendChild(h('div', 'lx-nft-ins-head', [
				h('div', 'lx-nft-ins-info', [
					h('div', 'lx-nft-ins-title', [
						h('span', 'lx-nft-ins-tbl', [c.table.label]),
						h('span', 'lx-nft-ins-name lx-mono', [c.name]),
						h('span', `lx-nft-pill ${bdg.cls}`, [bdg.text])
					]),
					h('div', 'lx-nft-ins-meta lx-mono', [metaParts.join(' · ')])
				]),
				h('div', 'lx-nft-ins-acts', [rawBtn, closeBtn])
			]));

			const body = h('div', 'lx-nft-ins-body');
			const srcRules = c.el.querySelector(':scope > .nft-rules');
			if (srcRules) body.appendChild(srcRules.cloneNode(true));
			inspectCard.appendChild(body);
		};

		const visTables = model.tables;
		const visChains = model.allChains;
		const activeDirect = visChains.filter((c) => c.directBytes > 0).sort((a, b) => b.directBytes - a.directBytes);

		const stages = {};
		STAGE_ORDER.forEach((k) => {
			const hooks = visChains
				.filter((c) => c.hook === k)
				.sort((a, b) => a.prio - b.prio || a.table.idx - b.table.idx);
			const visited = new Set();
			let bytes = 0;
			hooks.forEach((hc) => { bytes += calcChainBytes(hc, visited); });
			stages[k] = { hooks, bytes, badge: stageBadge(k, hooks) };
		});

		const hasIngress = stages.ingress.hooks.length > 0;
		const activeStageKeys = hasIngress ? STAGE_ORDER : STAGE_ORDER.slice(1);
		const topList = activeDirect.slice(0, 8);
		const sumBytes = activeDirect.reduce((sum, chain) => sum + chain.directBytes, 0);
		const renderVis = () => {
			if (!activeStageKeys.includes(selectedStage) || !stages[selectedStage].hooks.length) {
				const best = activeStageKeys.find((k) => k === 'input' && stages[k].hooks.length)
					|| activeStageKeys.reduce((a, b) => (stages[b].bytes > stages[a].bytes ? b : a), activeStageKeys[0]);
				selectedStage = best || 'input';
			}

			pipeCard.textContent = '';
			const toggleBtn = E('button', {
				'type': 'button',
				'class': 'lx-nft-toggle' + (hitOnly ? ' is-on' : ''),
				'role': 'switch',
				'aria-checked': String(hitOnly)
			}, [
				h('span', 'lx-nft-tdot'),
				h('span', '', [tr('仅看有命中', 'Active hits only')]),
				h('span', 'lx-nft-tnum', [String(activeDirect.length)])
			]);
			on(toggleBtn, 'click', () => {
				hitOnly = !hitOnly;
				renderVis();
			});

			pipeCard.appendChild(h('div', 'lx-nft-card-head', [
				h('div', 'lx-nft-card-title', [
					h('span', '', [tr('数据包流向管线', 'Packet Flow Pipeline')]),
					h('span', 'lx-nft-pill is-muted', [tr(`${visTables.length} 表 · ${visChains.length} 链`, `${visTables.length} tables · ${visChains.length} chains`)])
				]),
				toggleBtn
			]));

			const makeStageBtn = (k) => {
				const st = stages[k], meta = STAGE_META[k];
				const idle = hitOnly && st.bytes === 0;
				const empty = !st.hooks.length;
				const cls = 'lx-nft-stage'
					+ (selectedStage === k ? ' is-selected' : '')
					+ (idle ? ' is-idle' : '')
					+ (empty ? ' is-empty' : '');
				const btn = E('button', {
					'type': 'button',
					'class': cls,
					'aria-pressed': String(selectedStage === k)
				}, [
					h('div', 'lx-nft-st-top', [
						h('span', 'lx-nft-st-name', [
							h('span', '', [meta.name]),
							h('span', 'lx-nft-st-sub', [tr(meta.zh, meta.en)])
						]),
						h('span', `lx-nft-pill ${st.badge.cls}`, [st.badge.text])
					]),
					h('div', 'lx-nft-st-meta', [
						h('span', '', [tr(`${st.hooks.length} 链`, `${st.hooks.length} chains`)]),
						h('span', 'lx-mono' + (st.bytes > 0 ? ' is-hit' : ''), [fmtBytes(st.bytes)])
					])
				]);
				on(btn, 'click', () => {
					selectedStage = k;
					renderVis();
				});
				return btn;
			};

			const arrow = () => E('span', { 'class': 'lx-nft-arrow', 'aria-hidden': 'true' }, ['→']);
			const inSub = model.inIfaces.length ? model.inIfaces.join(' · ') : 'NIC IN';
			const outSub = model.outIfaces.length ? model.outIfaces.join(' · ') : 'NIC OUT';

			const pipeGrid = h('div', 'lx-nft-pipe' + (hasIngress ? ' has-ingress' : ''));
			pipeGrid.appendChild(h('div', 'lx-nft-end', [
				h('span', '', [tr('网卡入站', 'Ingress')]),
				h('small', 'lx-mono', [inSub])
			]));
			pipeGrid.appendChild(arrow());
			if (hasIngress) {
				pipeGrid.appendChild(h('div', 'lx-nft-scol', [makeStageBtn('ingress')]));
				pipeGrid.appendChild(arrow());
			}
			pipeGrid.appendChild(h('div', 'lx-nft-scol', [makeStageBtn('prerouting')]));
			pipeGrid.appendChild(arrow());
			pipeGrid.appendChild(h('div', 'lx-nft-scol', [makeStageBtn('input'), makeStageBtn('forward'), makeStageBtn('output')]));
			pipeGrid.appendChild(arrow());
			pipeGrid.appendChild(h('div', 'lx-nft-scol', [makeStageBtn('postrouting')]));
			pipeGrid.appendChild(arrow());
			pipeGrid.appendChild(h('div', 'lx-nft-end', [
				h('span', '', [tr('网卡出站', 'Egress')]),
				h('small', 'lx-mono', [outSub])
			]));
			pipeCard.appendChild(h('div', 'lx-nft-pipe-wrap', [pipeGrid]));

			const curStage = stages[selectedStage];
			const curMeta = STAGE_META[selectedStage];
			const detailHooks = hitOnly ? curStage.hooks.filter((hc) => hc.effectiveBytes > 0) : curStage.hooks;

			const jbox = h('div', 'lx-nft-jbox');
			jbox.appendChild(h('div', 'lx-nft-jhead', [
				h('div', 'lx-nft-jtitle', [
					h('strong', '', [`${curMeta.name} · ${tr(curMeta.zh, curMeta.en)}`]),
					h('span', 'lx-nft-jdesc', [tr(curMeta.descZh, curMeta.descEn)])
				]),
				h('div', 'lx-nft-jsum', [
					h('span', 'lx-mono lx-nft-jtot', [fmtBytes(curStage.bytes)]),
					h('span', `lx-nft-pill ${curStage.badge.cls}`, [
						curStage.hooks.length ? tr('策略 ', 'Policy ') + curStage.badge.text : tr('无钩子', 'No hooks')
					])
				])
			]));

			const jlist = h('div', 'lx-nft-jlist');
			if (!detailHooks.length) {
				jlist.appendChild(h('div', 'lx-nft-empty', [
					curStage.hooks.length
						? tr('当前阶段暂无非零命中流量链', 'No chains with matched traffic in this stage')
						: tr('当前阶段无挂载链', 'No hook chains attached to this stage')
				]));
			} else {
				detailHooks.forEach((hc) => {
					const bdg = chainBadge(hc);
					const rootChip = E('button', {
						'type': 'button',
						'class': 'lx-nft-chip is-root'
							+ (hc.directBytes > 0 ? ' has-hit' : '')
							+ (inspectedChain === hc ? ' is-inspected' : ''),
						'title': `${hc.table.label} · ${hc.name} (prio ${hc.prio}, ${fmtBytes(hc.directBytes)})`
					}, [
						h('span', 'lx-nft-ctbl', [hc.table.label]),
						h('span', 'lx-mono', [hc.name]),
						h('span', 'lx-nft-cprio', [`p${hc.prio}`])
					]);
					rootChip._chain = hc;
					on(rootChip, 'click', () => inspectChain(hc, true));

					const pathNodes = [rootChip];
					const rawPaths = collectJumpPaths(hc, 3);
					const shownPaths = hitOnly
						? rawPaths.filter((p) => p.some((node) => node.directBytes > 0))
						: rawPaths;

					if (shownPaths.length) {
						pathNodes.push(E('span', { 'class': 'lx-nft-jsep', 'aria-hidden': 'true' }, ['→']));
						const branchWrap = h('div', 'lx-nft-jbranches');
						shownPaths.forEach((branch) => {
							const seg = h('span', 'lx-nft-jbranch');
							branch.forEach((node, ni) => {
								if (ni) seg.appendChild(E('span', { 'class': 'lx-nft-hop', 'aria-hidden': 'true' }, ['›']));
								const chip = E('button', {
									'type': 'button',
									'class': 'lx-nft-chip lx-mono'
										+ (node.directBytes > 0 ? ' has-hit' : '')
										+ (inspectedChain === node ? ' is-inspected' : ''),
									'title': `${node.table.label} · ${node.name} (${fmtBytes(node.directBytes)})`
								}, [node.name]);
								chip._chain = node;
								on(chip, 'click', () => inspectChain(node, true));
								seg.appendChild(chip);
							});
							branchWrap.appendChild(seg);
						});
						pathNodes.push(branchWrap);
					} else if (!hc.rules.length) {
						pathNodes.push(h('span', 'lx-nft-jhint', [tr('无规则', 'empty')]));
					}

					jlist.appendChild(h('div', 'lx-nft-jrow', [
						h('div', 'lx-nft-jpath', pathNodes),
						h('div', 'lx-nft-jmeta', [
							h('span', 'lx-mono lx-nft-jbytes' + (hc.effectiveBytes > 0 ? ' is-hit' : ''), [fmtBytes(hc.effectiveBytes)]),
							h('span', `lx-nft-pill ${bdg.cls}`, [bdg.text])
						])
					]));
				});
			}
			jbox.appendChild(jlist);
			pipeCard.appendChild(jbox);

			topCard.textContent = '';
			const maxBytes = topList[0]?.directBytes || 0;

			topCard.appendChild(h('div', 'lx-nft-card-head', [
				h('div', 'lx-nft-card-title', [
					h('span', '', [tr('命中流量 Top 链', 'Top Chains by Hit Traffic')]),
					h('span', 'lx-nft-pill is-muted', [
						tr(`${activeDirect.length} / ${visChains.length} 活跃`, `${activeDirect.length} / ${visChains.length} active`)
					])
				]),
				h('span', 'lx-nft-top-hint', [
					topList.length ? tr('点击查看该链规则', 'Click to inspect chain') : ''
				])
			]));

			if (!topList.length) {
				topCard.appendChild(h('div', 'lx-nft-empty', [tr('当前暂无非零流量命中记录', 'No non-zero traffic counters')]));
			} else {
				const bars = h('div', 'lx-nft-bars');
				const tones = ['is-c1', 'is-c2', 'is-c3', 'is-c4'];
				topList.forEach((c, idx) => {
					const pct = maxBytes ? Math.max(2, Math.round((c.directBytes / maxBytes) * 100)) : 0;
					const share = sumBytes ? Math.round((c.directBytes / sumBytes) * 100) : 0;
					const fill = h('div', `lx-nft-bar-fill ${tones[idx] || 'is-cn'}`);
					fill.style.width = `${pct}%`;
					const row = E('button', {
						'type': 'button',
						'class': 'lx-nft-bar-row' + (inspectedChain === c ? ' is-inspected' : ''),
						'title': `${c.table.label} · ${c.name} — ${fmtBytes(c.directBytes)}`
					}, [
						h('span', 'lx-nft-bar-lbl', [
							h('span', 'lx-nft-bar-tbl', [c.table.label]),
							h('span', 'lx-nft-bar-name lx-mono', [c.name])
						]),
						h('span', 'lx-nft-bar-track', [fill]),
						h('span', 'lx-nft-bar-val lx-mono', [
							h('span', '', [fmtBytes(c.directBytes)]),
							h('small', '', [share >= 1 ? `${share}%` : '<1%'])
						])
					]);
					row._chain = c;
					on(row, 'click', () => inspectChain(c, true));
					bars.appendChild(row);
				});
				topCard.appendChild(bars);
			}
		};

		const syncInspection = () => visWrap.querySelectorAll('.lx-nft-chip, .lx-nft-bar-row').forEach(node => {
			node.classList.toggle('is-inspected', node._chain === inspectedChain);
		});
		inspectChain = (chain, scroll) => {
			if (!chain) return;
			inspectedChain = chain;
			renderInspector();
			syncInspection();
			if (scroll) {
				inspectCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
				flashEl(inspectCard);
			}
		};

		const modeOpts = [
			['visual', tr('可视化', 'Visual')],
			['raw', tr('原始规则', 'Raw Rules')]
		];
		const tabs = createSegmentedTabs(modeOpts, key => applyMode(key));

		applyMode = (mode) => {
			viewMode = mode;
			tabs.sync(mode);
			syncVisibility();
			if (mode === 'visual') {
				renderVis();
				renderInspector();
			}
		};

		const modeWrap = tabs.element;

		root.insertBefore(h('div', 'lx-nft-bar', [modeWrap]), tblEls[0]);
		root.insertBefore(visWrap, tblEls[0]);
		applyMode('visual');
		return true;
	};

	on(D, 'click', (ev) => {
		const a = ev.target.closest?.('.nft-rules a[href^="#"]');
		if (!a) return;
		const id = decodeURIComponent(a.getAttribute('href').slice(1));

		if (a.closest('.lx-nft-inspect') && inspectedChain && inspectChain) {
			ev.preventDefault();
			const targetName = a.textContent.trim();
			const target = inspectedChain.table.chainMap.get(targetName)
				|| inspectedChain.table.chainMap.get(id)
				|| model?.globalById.get(id);
			if (target) inspectChain(target, true);
			return;
		}

		const srcTbl = a.closest('.nft-table');
		let hd = null;
		if (srcTbl) {
			hd = [...srcTbl.querySelectorAll(':scope > .nft-chains > .nft-chain > h4')].find((el) => el.id === id) || null;
		}
		if (!hd) hd = byId(id);
		const c = hd?.closest?.('.nft-chain'), tbl = c?.closest?.('.nft-table');
		if (c) {
			ev.preventDefault();
			if (tbl && tbl.hidden) tbl.hidden = false;
			if (c.classList.contains('is-collapsed')) setChainOpen(c, true);
			c.scrollIntoView({ behavior: 'smooth', block: 'start' });
			flashEl(c);
		}
	});

	if (!enhance()) {
		const mo = new MutationObserver(() => {
			if (enhance()) mo.disconnect();
		});
		setTimeout(() => mo.disconnect(), 30000);
		mo.observe(byId('view') || D.body, { childList: true, subtree: true });
	}
}
