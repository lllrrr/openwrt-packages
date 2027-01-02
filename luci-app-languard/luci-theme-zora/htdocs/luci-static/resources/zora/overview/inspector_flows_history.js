'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.overview.format as F';

var esc = dom.esc, asArr = dom.asArr, pad2 = dom.pad2, hRow = dom.row;
var setAttrIf = dom.setAttrIf, setTextIf = dom.setTextIf, setTitleIf = dom.setTitleIf;
var fmtBytes = zrpc.fmtBytes, fmtRate = zrpc.fmtRate;
var T = F.T, isEn = F.isEn, Ltxt = F.Ltxt, fmtGeoFlag = F.fmtGeoFlag, fmtGeoHtml = F.fmtGeoHtml;
var hBtn = F.hBtn, hEmpty = F.hEmpty, hSkel = F.hSkel;
var formatAppName = F.formatAppName, fmtBytesCompact = F.fmtBytesCompact, buildLiveRatePillHtml = F.buildLiveRatePillHtml;
var SVG_LIVE_PLAY = F.SVG_LIVE_PLAY, SVG_LIVE_PAUSE = F.SVG_LIVE_PAUSE, SVG_CHEVRON_RIGHT = F.SVG_CHEVRON_RIGHT;
var SVG_SEARCH = F.SVG_SEARCH, SVG_CLOSE_X = F.SVG_CLOSE_X;
var copyText = F.copyText;

function parseFlowQueryTokens(q) {
	return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchDevFlowQuery(f, tokens) {
	if (!tokens || !tokens.length) return true;
	if (!f || typeof f !== 'object') return false;
	var rawProto = String(f.proto || f.network || 'tcp').trim().toLowerCase() || 'tcp';
	var dport = (f.dst_port != null && f.dst_port !== '') ? f.dst_port : ((f.dport != null && f.dport !== '') ? f.dport : (f.port || ''));
	var isQuic = (rawProto === 'udp' && Number(dport) === 443);
	var dstIp = String(f.dst_ip || f.dst || '').trim();
	var rawApp = String(f.app || '').trim();
	var appFmt = (rawApp && rawApp !== '未识别' && rawApp !== 'Unclassified') ? formatAppName(rawApp) : '';
	var rawGeo = String(f.dst_geo || f.geo || '').trim();
	var rawCc = String(f.dst_cc || f.cc || f.country || '').trim();
	var geoFmt = (rawGeo || rawCc) ? fmtGeoFlag(rawGeo, rawCc) : '';
	var routeKind = f.is_final ? 'final' : (f.is_direct ? 'direct 直连' : 'proxy 代理');
	var hay = [
		f.host || '', f.domain || '',
		dstIp, dport, (dstIp && dport ? (dstIp + ':' + dport) : ''),
		f.src || '', f.src_ip || '', f.src_port || '',
		rawApp, appFmt,
		f.route || '', f.chain || '', f.outbound || '', f.node || '', routeKind,
		rawProto, isQuic ? 'quic' : '',
		rawGeo, rawCc, geoFmt
	].join(' ').toLowerCase();
	for (var i = 0; i < tokens.length; i++) {
		if (hay.indexOf(tokens[i]) === -1) return false;
	}
	return true;
}

return baseclass.extend({
	mountDeviceInspectorFlows: function(dev) {
		var self = this, token = ++this._inspDevFlowsToken, ip = (dev && dev.ip) ? String(dev.ip) : '';
		var box = dom.byId('zora-insp-liveflows');
		if (!box || !ip) return;
		this._inspDevFlowsExpanded = false;
		this._inspDevFlowsPaused = false;
		this._inspDevFlowsBusy = false;
		this._inspDevFlowsProto = 'all';
		this._inspDevFlowsQuery = '';
		var lastFlows = [], hasLoaded = false, isLoading = false, isErr = false;
		var protoOpts = [
			{ k: 'all', l: Ltxt('全部', 'All') },
			{ k: 'tcp', l: 'TCP' },
			{ k: 'udp', l: 'UDP' },
			{ k: 'quic', l: 'QUIC' },
			{ k: 'icmp', l: 'ICMP' },
			{ k: 'other', l: Ltxt('其他', 'Other') }
		];

		box.classList.remove('is-open');
		box.innerHTML =
			'<div class="zora-df-head" role="button" tabindex="0" aria-expanded="false">' +
				'<div class="zora-df-head-left">' +
					'<span class="zora-df-chev" aria-hidden="true">' + SVG_CHEVRON_RIGHT + '</span>' +
					'<span class="zora-df-title">' + esc(T('insp.flows_title')) + '</span>' +
					'<span class="z-tag is-mono is-hidden" data-df="cnt"></span>' +
				'</div>' +
				'<div class="zora-df-head-right">' +
					'<select class="micro-pill zora-sort-select zora-df-proto-sel is-hidden" data-df-proto="1" aria-label="' + esc(Ltxt('按协议筛选', 'Filter by protocol')) + '">' +
						protoOpts.map(function(o) {
							return '<option value="' + esc(o.k) + '"' + (o.k === 'all' ? ' selected' : '') + '>' + esc(o.l) + '</option>';
						}).join('') +
					'</select>' +
					hBtn('micro-pill is-xs is-live is-hidden', SVG_LIVE_PAUSE + '<span>' + esc(T('insp.flows_pause')) + '</span>', { 'data-df-pause': '1', 'aria-pressed': 'false', title: T('insp.flows_pause_tip') }) +
					'<span class="zora-df-hint" data-df="hint">' + esc(T('insp.flows_expand')) + '</span>' +
				'</div>' +
			'</div>' +
			'<div class="zora-collapse zora-df-collapse" data-df="body" aria-hidden="true" inert>' +
				'<div class="zora-collapse-inner">' +
					'<div class="zora-df-body">' +
						'<div class="zora-conn-search-bar zora-df-search-bar">' +
							'<span class="zora-conn-search-ico" aria-hidden="true">' + SVG_SEARCH + '</span>' +
							'<input type="text" class="zora-bare-input zora-conn-search-inp" data-df-search="1" placeholder="' + esc(Ltxt('搜索域名 / IP / 端口 / 应用 / 节点…', 'Search domain / IP / port / app / node…')) + '" aria-label="' + esc(Ltxt('搜索活跃连接', 'Search active connections')) + '" autocomplete="off" spellcheck="false" />' +
							'<button type="button" class="zora-conn-search-clear" data-df-search-clear="1" hidden aria-label="' + esc(Ltxt('清除搜索', 'Clear search')) + '" title="' + esc(Ltxt('清除搜索', 'Clear search')) + '">' + SVG_CLOSE_X + '</button>' +
						'</div>' +
						'<div class="zora-df-list" data-df="list"></div>' +
					'</div>' +
				'</div>' +
			'</div>';

		var headEl = box.querySelector('.zora-df-head');
		var bodyEl = box.querySelector('[data-df="body"]');
		var listEl = box.querySelector('[data-df="list"]');
		var cntEl = box.querySelector('[data-df="cnt"]');
		var protoSel = box.querySelector('[data-df-proto]');
		var pauseBtn = box.querySelector('[data-df-pause]');
		var hintEl = box.querySelector('[data-df="hint"]');
		var searchInp = box.querySelector('[data-df-search]');
		var searchClear = box.querySelector('[data-df-search-clear]');

		var getFilteredFlows = function(flows) {
			flows = asArr(flows);
			var tokens = parseFlowQueryTokens(self._inspDevFlowsQuery);
			if (!tokens.length) return { tokens: tokens, list: flows };
			return {
				tokens: tokens,
				list: flows.filter(function(f) { return matchDevFlowQuery(f, tokens); })
			};
		};

		var syncHeader = function(flows) {
			if (self._inspDevFlowsToken !== token || !document.body.contains(box)) return;
			flows = asArr(flows);
			var flt = getFilteredFlows(flows), hasQ = flt.tokens.length > 0;
			var expanded = !!self._inspDevFlowsExpanded, paused = !!self._inspDevFlowsPaused;
			box.classList.toggle('is-open', expanded);
			if (headEl) headEl.setAttribute('aria-expanded', String(expanded));
			if (bodyEl) {
				bodyEl.classList.toggle('is-open', expanded);
				bodyEl.setAttribute('aria-hidden', String(!expanded));
				if (expanded) {
					bodyEl.removeAttribute('inert');
					try { bodyEl.inert = false; } catch (e) {}
				} else {
					bodyEl.setAttribute('inert', '');
					try { bodyEl.inert = true; } catch (e) {}
				}
			}
			if (hintEl) hintEl.classList.toggle('is-hidden', expanded);
			if (searchInp) {
				var qVal = String(self._inspDevFlowsQuery || '');
				if (document.activeElement !== searchInp && searchInp.value !== qVal) searchInp.value = qVal;
				var sLang = isEn() ? 'en' : 'zh';
				if (searchInp._dfSearchLang !== sLang) {
					searchInp._dfSearchLang = sLang;
					setAttrIf(searchInp, 'placeholder', sLang === 'en' ? 'Search domain / IP / port / app / node…' : '搜索域名 / IP / 端口 / 应用 / 节点…');
					setAttrIf(searchInp, 'aria-label', sLang === 'en' ? 'Search active connections' : '搜索活跃连接');
					if (searchClear) {
						var clrLbl = sLang === 'en' ? 'Clear search' : '清除搜索';
						setAttrIf(searchClear, 'aria-label', clrLbl);
						setTitleIf(searchClear, clrLbl);
					}
				}
			}
			if (searchClear) searchClear.hidden = !String(self._inspDevFlowsQuery || '');
			if (protoSel) {
				protoSel.classList.toggle('is-hidden', !expanded);
				if (protoSel._zoraCSelect && protoSel._zoraCSelect.wrap) protoSel._zoraCSelect.wrap.classList.toggle('is-hidden', !expanded);
				var curProto = self._inspDevFlowsProto || 'all';
				if (protoSel.value !== curProto) protoSel.value = curProto;
				var pLang = isEn() ? 'en' : 'zh';
				if (protoSel._dfProtoLang !== pLang) {
					protoSel._dfProtoLang = pLang;
					var enP = (pLang === 'en');
					setAttrIf(protoSel, 'aria-label', enP ? 'Filter by protocol' : '按协议筛选');
					var pLabels = { all: enP ? 'All' : '全部', tcp: 'TCP', udp: 'UDP', quic: 'QUIC', icmp: 'ICMP', other: enP ? 'Other' : '其他' };
					for (var pi = 0; pi < protoSel.options.length; pi++) {
						var opt = protoSel.options[pi], lbl = pLabels[opt.value];
						if (lbl && opt.textContent !== lbl) opt.textContent = lbl;
					}
				}
			}
			if (pauseBtn) {
				pauseBtn.classList.toggle('is-hidden', !expanded);
				pauseBtn.classList.toggle('is-live', !paused);
				pauseBtn.classList.toggle('is-paused', paused);
				pauseBtn.setAttribute('aria-pressed', String(paused));
				setTitleIf(pauseBtn, paused ? T('insp.flows_resume_tip') : T('insp.flows_pause_tip'));
				var pSig = (isEn() ? 'en' : 'zh') + '|' + (paused ? '1' : '0');
				if (pauseBtn._dfPauseSig !== pSig) {
					pauseBtn._dfPauseSig = pSig;
					pauseBtn.innerHTML = (paused ? SVG_LIVE_PLAY : SVG_LIVE_PAUSE) + '<span>' + esc(paused ? T('insp.flows_resume') : T('insp.flows_pause')) + '</span>';
				}
			}
			if (cntEl) {
				var showCnt = expanded && hasLoaded;
				cntEl.classList.toggle('is-hidden', !showCnt);
				if (showCnt) setTextIf(cntEl, hasQ ? (flt.list.length + ' / ' + flows.length) : String(flows.length));
			}
		};

		var renderList = function(flows, errFlag) {
			if (self._inspDevFlowsToken !== token || !document.body.contains(box) || !listEl) return;
			flows = asArr(flows);
			var flt = getFilteredFlows(flows), hasQ = flt.tokens.length > 0, matched = flt.list;
			var en = isEn(), loadingFirst = isLoading && !hasLoaded;
			var sig = (en ? 'en' : 'zh') + '|' + (self._inspDevFlowsProto || 'all') + '|' + flt.tokens.join('\x1f') + '|' + (loadingFirst ? 'L' : (errFlag ? 'E' : 'O')) + '|' + flows.length + '|' + matched.map(function(f) {
				return [f.domain || '', f.dst_ip || '', f.dst_port || 0, f.dst_geo || f.geo || '', f.dst_cc || f.cc || '', f.network || '', f.is_direct ? 1 : 0, f.is_final ? 1 : 0, f.outbound || '', f.node || '', f.app || '', f.bytes || 0, Number(f.up_bps) || 0, Number(f.dn_bps) || 0].join('~');
			}).join('|');
			if (listEl._dfListSig === sig) return;
			listEl._dfListSig = sig;

			var prevScroll = listEl.scrollTop;
			if (loadingFirst) {
				listEl.innerHTML = '<div class="zora-df-state">' + esc(T('common.loading')) + '</div>';
				listEl.scrollTop = 0;
				return;
			}
			if (!flows.length) {
				listEl.innerHTML = '<div class="zora-df-state">' + esc(errFlag ? T('insp.flows_failed') : T('insp.flows_empty')) + '</div>';
				listEl.scrollTop = 0;
				return;
			}
			if (hasQ && !matched.length) {
				listEl.innerHTML = '<div class="zora-df-state"><div class="z-empty is-inline">' + esc(Ltxt('没有匹配的活跃连接', 'No matching active connections')) + '</div></div>';
				listEl.scrollTop = 0;
				return;
			}

			listEl.innerHTML = matched.map(function(f) {
				var upBps = Number(f.up_bps) || 0, dnBps = Number(f.dn_bps) || 0, liveBps = upBps + dnBps;
				var domName = String(f.domain || '').trim();
				var dstIp = String(f.dst_ip || '').trim();
				var dstAddr = dstIp ? (dstIp + (f.dst_port ? (':' + f.dst_port) : '')) : '';
				var rawGeo = String(f.dst_geo || f.geo || '').trim();
				var rawCc = String(f.dst_cc || f.cc || '').trim();
				var dstGeo = (rawGeo || rawCc) ? fmtGeoFlag(rawGeo, rawCc) : '';
				var dstGeoHtml = (rawGeo || rawCc) ? fmtGeoHtml(rawGeo, rawCc) : '';
				var target = domName || dstAddr || '—';
				var targetTip = ((domName && dstAddr) ? (domName + ' (' + dstAddr + ')') : target) + (dstGeo ? (' · ' + dstGeo) : '');
				var rawProto = String(f.network || 'tcp').trim().toLowerCase() || 'tcp';
				var isQuic = (rawProto === 'udp' && Number(f.dst_port) === 443);
				var proto = isQuic ? 'QUIC' : rawProto.toUpperCase();
				var protoCls = isQuic ? 'is-quic' : (rawProto === 'udp' ? 'is-udp' : (rawProto === 'tcp' ? 'is-tcp' : 'is-other'));
				var protoTitle = isQuic ? ' title="QUIC (UDP/443)"' : '';
				var routeCls = f.is_final ? 'is-warn' : (f.is_direct ? 'is-ok' : 'is-accent');
				var routeTxt = f.is_final ? 'Final' : (f.is_direct ? T('common.direct') : (zrpc.stripEmoji(f.outbound) || zrpc.stripEmoji(f.node) || T('common.proxy')));
				var rawApp = String(f.app || '').trim();
				var appTxt = (rawApp && rawApp !== '未识别' && rawApp !== 'Unclassified') ? formatAppName(rawApp) : '';

				var line2Meta = ['<span class="zora-df-proto zora-proto-tag ' + protoCls + ' mono"' + protoTitle + '>' + esc(proto) + '</span>'];
				if (dstAddr) {
					line2Meta.push(hBtn('zora-df-ip-copy mono tabular', esc(dstAddr), { 'data-df-copy': dstAddr, title: T('insp.flows_copy_tip', { addr: dstAddr }) }));
				} else {
					line2Meta.push('<span class="zora-df-dash mono">—</span>');
				}
				if (dstGeoHtml) {
					line2Meta.push('<span class="zora-df-geo" title="' + esc(dstGeo) + '">' + dstGeoHtml + '</span>');
				}
				var routePillHtml = '<span class="z-status ' + routeCls + '" style="max-width:112px;min-width:0;" title="' + esc(routeTxt) + '"><span class="z-status-dot" aria-hidden="true"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(routeTxt) + '</span></span>';
				var appPillHtml = appTxt
					? ('<span class="z-tag is-app" title="' + esc(appTxt) + '">' + zicons.appBadgeHTML(rawApp, String(f.class || ''), 13, 'is-micro') + '<span class="z-tag-lbl">' + esc(appTxt) + '</span></span>')
					: '';

				var rightHtml = liveBps > 0
					? buildLiveRatePillHtml(upBps, dnBps)
					: ('<span class="zora-df-idle mono tabular">' + esc(fmtBytesCompact(f.bytes || 0)) + '</span>');

				return '<div class="zora-df-row' + (liveBps > 0 ? ' is-active-rate' : '') + '">' +
					'<div class="zora-df-line1">' +
						'<div class="zora-df-target-wrap">' +
							(liveBps > 0 ? '<span class="zora-lf-live-dot" aria-hidden="true"></span>' : '') +
							'<span class="zora-df-target mono" title="' + esc(targetTip) + '">' + esc(target) + '</span>' +
							routePillHtml +
						'</div>' +
						'<div class="zora-df-right">' + rightHtml + '</div>' +
					'</div>' +
					'<div class="zora-df-line2 tabular">' +
						'<span class="zora-df-meta">' + line2Meta.join('<span class="zora-df-sep">&middot;</span>') + '</span>' +
						appPillHtml +
					'</div>' +
				'</div>';
			}).join('');
			listEl.scrollTop = prevScroll;
		};

		var reqSeq = 0;
		var applyDevFlows = function(res, silent) {
			if (self._inspDevFlowsToken !== token || !document.body.contains(box)) return;
			if (silent && self._inspDevFlowsPaused) return;
			hasLoaded = true;
			isErr = false;
			lastFlows = asArr(res && res.flows);
			if (!self._inspDevFlowsExpanded) return;
			syncHeader(lastFlows);
			renderList(lastFlows, false);
		};

		var loadDevFlows = function(silent, force) {
			if (self._inspDevFlowsToken !== token || !document.body.contains(box) || !self._inspDevFlowsExpanded) return;
			if (self._inspDevFlowsBusy && !force) return;
			self._inspDevFlowsBusy = true;
			var mySeq = ++reqSeq;
			var protoParam = (self._inspDevFlowsProto && self._inspDevFlowsProto !== 'all') ? self._inspDevFlowsProto : '';
			isLoading = true;
			if (!hasLoaded) {
				syncHeader(lastFlows);
				renderList(lastFlows, false);
			}
			zrpc.callLiveFlows('20', 'all', ip, protoParam).then(function(res) {
				if (self._inspDevFlowsToken !== token) return;
				if (mySeq !== reqSeq) return;
				self._inspDevFlowsBusy = false;
				isLoading = false;
				applyDevFlows(res, silent);
			}).catch(function() {
				if (self._inspDevFlowsToken !== token) return;
				if (mySeq !== reqSeq) return;
				self._inspDevFlowsBusy = false;
				isLoading = false;
				if (!document.body.contains(box) || !self._inspDevFlowsExpanded) return;
				if (!hasLoaded) {
					isErr = true;
					syncHeader([]);
					renderList([], true);
				}
			});
		};

		var toggleExpand = function() {
			self._inspDevFlowsExpanded = !self._inspDevFlowsExpanded;
			syncHeader(lastFlows);
			if (self._inspDevFlowsExpanded) {
				renderList(lastFlows, isErr);
				if (!hasLoaded || !self._inspDevFlowsPaused) loadDevFlows(hasLoaded);
			}
			if (box._zoraDfFadeTimer) { clearTimeout(box._zoraDfFadeTimer); box._zoraDfFadeTimer = null; }
			if (window.ZoraShell && window.ZoraShell.syncScrollFades) {
				box._zoraDfFadeTimer = setTimeout(function() {
					box._zoraDfFadeTimer = null;
					if (self._inspDevFlowsToken === token && document.body.contains(box) && window.ZoraShell && window.ZoraShell.syncScrollFades) {
						window.ZoraShell.syncScrollFades(box);
					}
				}, 340);
			}
		};

		if (headEl) {
			headEl.addEventListener('click', function(ev) {
				if (ev && ev.target && ev.target.closest('[data-df-pause], [data-df-proto], .zora-cselect-wrap')) return;
				toggleExpand();
			});
			headEl.addEventListener('keydown', function(ev) {
				if (ev && ev.target && ev.target.closest('[data-df-pause], [data-df-proto], .zora-cselect-wrap')) return;
				if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
					ev.preventDefault();
					toggleExpand();
				}
			});
		}
		if (protoSel) {
			protoSel.addEventListener('click', function(ev) { if (ev) ev.stopPropagation(); });
			protoSel.addEventListener('keydown', function(ev) { if (ev) ev.stopPropagation(); });
			protoSel.addEventListener('change', function(ev) {
				if (ev) ev.stopPropagation();
				self._inspDevFlowsProto = protoSel.value || 'all';
				if (self._inspDevFlowsExpanded) loadDevFlows(false, true);
			});
		}
		if (pauseBtn) {
			pauseBtn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				self._inspDevFlowsPaused = !self._inspDevFlowsPaused;
				syncHeader(lastFlows);
				if (!self._inspDevFlowsPaused && self._inspDevFlowsExpanded) loadDevFlows(true);
			});
		}
		if (searchInp) {
			searchInp.addEventListener('input', function() {
				self._inspDevFlowsQuery = searchInp.value || '';
				if (searchClear) searchClear.hidden = !self._inspDevFlowsQuery;
				syncHeader(lastFlows);
				renderList(lastFlows, isErr);
			});
			searchInp.addEventListener('keydown', function(ev) {
				if (ev && ev.key === 'Escape' && (searchInp.value || self._inspDevFlowsQuery)) {
					ev.stopPropagation();
					ev.preventDefault();
					self._inspDevFlowsQuery = '';
					searchInp.value = '';
					if (searchClear) searchClear.hidden = true;
					syncHeader(lastFlows);
					renderList(lastFlows, isErr);
				}
			});
		}
		if (searchClear) {
			searchClear.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				self._inspDevFlowsQuery = '';
				if (searchInp) {
					searchInp.value = '';
					searchInp.focus();
				}
				searchClear.hidden = true;
				syncHeader(lastFlows);
				renderList(lastFlows, isErr);
			});
		}
		if (listEl) {
			listEl.addEventListener('click', function(ev) {
				var btn = ev && ev.target && ev.target.closest('[data-df-copy]');
				if (!btn) return;
				ev.stopPropagation();
				var val = btn.getAttribute('data-df-copy') || '';
				if (val) copyText(val, val);
			});
		}

		this._inspDevFlowsApply = function(res, silent) {
			if (self._inspDevFlowsProto && self._inspDevFlowsProto !== 'all') {
				if (self._inspDevFlowsExpanded) loadDevFlows(true);
				return;
			}
			reqSeq++;
			applyDevFlows(res, silent);
		};
		this._inspDevFlowsRefresh = function() {
			if (self._inspDevFlowsExpanded) loadDevFlows(true);
		};
	},

	mountInspectorHistory: function(container, dev, token) {
		var self = this, titleTxt = Ltxt('流量时光轴', 'Traffic Timeline'), head = '<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>';
		if (!dev || !dev.ip) { container.innerHTML = head + hEmpty(Ltxt('该设备暂无历史流量记录', 'No historical traffic recorded yet'), 'zora-dh-empty'); return; }
		container.innerHTML = head + hSkel([76, 52, 88, 38]);
		zrpc.callDeviceTraffic(dev.ip, '').then(function(res) {
			if (self._inspHistToken !== token || !document.body.contains(container)) return;
			self.renderInspectorHistory(container, res || {});
		}).catch(function() {
			if (self._inspHistToken !== token || !document.body.contains(container)) return;
			container.innerHTML = head + hEmpty(Ltxt('历史流量加载失败，请稍后重试', 'Failed to load traffic history'), 'zora-dh-empty');
		});
	},

	renderInspectorHistory: function(container, res) {
		var p2 = function(n) { return pad2(Number(n) || 0); }, now = new Date();
		var fallbackToday = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate());
		var today = (res && typeof res.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(res.today)) ? res.today : fallbackToday;
		var nowHour = (res && res.now_hour != null && res.now_hour !== '') ? p2(res.now_hour) : p2(now.getHours());
		var yesterday = (function(ymd) {
			var p = String(ymd || '').split('-');
			if (p.length !== 3) return '';
			var dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - 1));
			return dt.getUTCFullYear() + '-' + p2(dt.getUTCMonth() + 1) + '-' + p2(dt.getUTCDate());
		})(today);
		var shortMd = function(ymd) { return (typeof ymd === 'string' && ymd.length >= 10) ? ymd.slice(5, 10) : String(ymd || ''); };
		var chipDayLabel = function(ymd) { return ymd === today ? Ltxt('今天', 'Today') : (ymd === yesterday ? Ltxt('昨天', 'Yest') : shortMd(ymd)); };
		var rowDayLabel = function(ymd) { var md = shortMd(ymd); return ymd === today ? (Ltxt('今天 ', 'Today ') + md) : (ymd === yesterday ? (Ltxt('昨天 ', 'Yest ') + md) : md); };
		var normBucket = function(b) {
			var du = Number(b && b.du) || 0, dd = Number(b && b.dd) || 0, pu = Number(b && b.pu) || 0, pd = Number(b && b.pd) || 0;
			var direct = (b && b.direct != null) ? (Number(b.direct) || 0) : (du + dd), proxy = (b && b.proxy != null) ? (Number(b.proxy) || 0) : (pu + pd);
			return { du: du, dd: dd, pu: pu, pd: pd, direct: direct, proxy: proxy, up: (b && b.up != null) ? (Number(b.up) || 0) : (du + pu), dn: (b && b.dn != null) ? (Number(b.dn) || 0) : (dd + pd), total: (b && b.total != null) ? (Number(b.total) || 0) : (direct + proxy) };
		};

		var rawDays = asArr(res.days), rawHours = asArr(res.hours), availSet = {}, hoursByDay = {}, dayMap = {};
		asArr(res.available_days).forEach(function(d) { if (d) availSet[String(d)] = true; });
		rawHours.forEach(function(h) {
			if (!h || !h.day) return;
			var d = String(h.day), hr = p2(h.hour);
			availSet[d] = true; if (!hoursByDay[d]) hoursByDay[d] = {};
			var nb = normBucket(h); nb.day = d; nb.hour = hr; hoursByDay[d][hr] = nb;
		});
		rawDays.forEach(function(d) { if (!d || !d.day) return; var k = String(d.day), nb = normBucket(d); nb.day = k; dayMap[k] = nb; });
		Object.keys(availSet).forEach(function(d) {
			if (dayMap[d]) return;
			var sum = { day: d, du: 0, dd: 0, pu: 0, pd: 0, direct: 0, proxy: 0, up: 0, dn: 0, total: 0 }, hm = hoursByDay[d] || {};
			Object.keys(hm).forEach(function(hr) { var b = hm[hr]; sum.du += b.du; sum.dd += b.dd; sum.pu += b.pu; sum.pd += b.pd; sum.direct += b.direct; sum.proxy += b.proxy; sum.up += b.up; sum.dn += b.dn; sum.total += b.total; });
			dayMap[d] = sum;
		});
		var daysList = Object.keys(dayMap).sort(function(a, b) { return a < b ? 1 : (a > b ? -1 : 0); }).slice(0, 30).map(function(k) { return dayMap[k]; });
		var hasAnyData = daysList.some(function(d) { return d.total > 0; }) || rawHours.some(function(h) { return (Number(h && h.total) || 0) > 0; });
		var titleTxt = Ltxt('流量时光轴', 'Traffic Timeline');
		if ((!daysList.length && !rawHours.length) || !hasAnyData) {
			container.innerHTML = '<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>' + hEmpty(Ltxt('该设备暂无历史流量记录', 'No historical traffic recorded yet'), 'zora-dh-empty');
			return;
		}

		var state = { view: 'hourly', mode: 'all', activeOnly: true, selectedDay: dayMap[today] ? today : (daysList.length ? daysList[0].day : today), expandedKey: null };
		var modeVal = function(b) { return !b ? 0 : (state.mode === 'direct' ? b.direct : (state.mode === 'proxy' ? b.proxy : b.total)); };
		var modeUD = function(b) {
			if (!b) return { dn: 0, up: 0 };
			if (state.mode === 'direct') return { dn: Number(b.dd) || 0, up: Number(b.du) || 0 };
			if (state.mode === 'proxy') return { dn: Number(b.pd) || 0, up: Number(b.pu) || 0 };
			var dn = (b.dn != null) ? (Number(b.dn) || 0) : ((Number(b.dd) || 0) + (Number(b.pd) || 0));
			var up = (b.up != null) ? (Number(b.up) || 0) : ((Number(b.du) || 0) + (Number(b.pu) || 0));
			return { dn: dn, up: up };
		};
		var renderUd = function(dn, up) {
			return '<span class="zora-tl-ud mono tabular"><span class="zora-dir-dn">' + zicons.ARROW_DN + esc(fmtBytesCompact(dn)) + '</span><span class="zora-df-sep">&middot;</span><span class="zora-dir-up">' + zicons.ARROW_UP + esc(fmtBytesCompact(up)) + '</span></span>';
		};
		var renderBar = function(b, maxVal) {
			if (!maxVal || maxVal <= 0) return '<span class="zora-dh-track"></span>';
			var dirPct = 0, prxPct = 0;
			if (state.mode === 'all') {
				dirPct = b.direct > 0 ? Math.max(1.2, (b.direct / maxVal) * 100) : 0;
				prxPct = b.proxy > 0 ? Math.max(1.2, (b.proxy / maxVal) * 100) : 0;
				if (dirPct + prxPct > 100) { var sc = 100 / (dirPct + prxPct); dirPct *= sc; prxPct *= sc; }
			} else if (state.mode === 'direct') dirPct = b.direct > 0 ? Math.max(1.2, (b.direct / maxVal) * 100) : 0;
			else prxPct = b.proxy > 0 ? Math.max(1.2, (b.proxy / maxVal) * 100) : 0;
			return '<span class="zora-dh-track">' + (dirPct > 0 ? '<span class="zora-dh-seg-dir" style="width:' + dirPct.toFixed(2) + '%"></span>' : '') + (prxPct > 0 ? '<span class="zora-dh-seg-prx" style="width:' + prxPct.toFixed(2) + '%"></span>' : '') + '</span>';
		};
		var renderDetailRow = function(b) {
			return '<div class="zora-dh-detail"><span class="zora-dh-det-grp"><i class="zora-dh-det-dot is-dir" aria-hidden="true"></i>' + esc(T('common.direct')) + ' ' + zicons.ARROW_DN + ' ' + esc(fmtBytes(b.dd)) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytes(b.du)) + '</span><span class="zora-dh-det-sep" aria-hidden="true">|</span><span class="zora-dh-det-grp"><i class="zora-dh-det-dot is-prx" aria-hidden="true"></i>' + esc(T('common.proxy')) + ' ' + zicons.ARROW_DN + ' ' + esc(fmtBytes(b.pd)) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytes(b.pu)) + '</span></div>';
		};

		var paint = function() {
			var prevAxis = container.querySelector('.zora-dh-axis'), prevDays = container.querySelector('.zora-dh-days');
			var savedAxisTop = prevAxis ? prevAxis.scrollTop : 0, savedDaysLeft = prevDays ? prevDays.scrollLeft : 0;
			var headEl = container.querySelector(':scope > .zora-dh-head'), bodyEl = container.querySelector(':scope > .zora-dh-body');
			if (!headEl || !bodyEl) {
				container.innerHTML = hRow('zora-dh-head', [
					'<span class="zora-dh-title">' + esc(titleTxt) + '</span>',
					hRow('zora-dh-controls', [
						hRow('zora-dh-seg', [['hourly', Ltxt('按小时', 'Hourly')], ['daily', Ltxt('按天', 'Daily 30d')]].map(function(o) { return hBtn('zora-dh-seg-btn' + (state.view === o[0] ? ' is-active' : ''), esc(o[1]), { 'data-dh-view': o[0], 'aria-pressed': String(state.view === o[0]) }); }), { role: 'group', 'aria-label': Ltxt('视图切换', 'View mode') }),
						hRow('zora-dh-seg', [['all', Ltxt('全部', 'All')], ['direct', T('common.direct')], ['proxy', T('common.proxy')]].map(function(o) { return hBtn('zora-dh-seg-btn' + (state.mode === o[0] ? ' is-active' : ''), esc(o[1]), { 'data-dh-mode': o[0], 'aria-pressed': String(state.mode === o[0]) }); }), { role: 'group', 'aria-label': Ltxt('分流筛选', 'Route filter') })
					])
				]) + '<div class="zora-dh-body" style="display:flex;flex-direction:column;gap:8px;min-width:0;"></div>';
				headEl = container.querySelector(':scope > .zora-dh-head'); bodyEl = container.querySelector(':scope > .zora-dh-body');
			} else {
				setTextIf(headEl.querySelector('.zora-dh-title'), titleTxt);
				headEl.querySelectorAll('[data-dh-view]').forEach(function(b) { var on = b.getAttribute('data-dh-view') === state.view; b.classList.toggle('is-active', on); setAttrIf(b, 'aria-pressed', String(on)); });
				headEl.querySelectorAll('[data-dh-mode]').forEach(function(b) { var on = b.getAttribute('data-dh-mode') === state.mode; b.classList.toggle('is-active', on); setAttrIf(b, 'aria-pressed', String(on)); });
			}

			var bodyHtml = '';
			if (state.view === 'hourly') {
				var chipsHtml = hRow('zora-dh-days', daysList.map(function(d) {
					var isAct = d.day === state.selectedDay;
					return hBtn('zora-dh-day-pill' + (isAct ? ' is-active' : ''), '<span class="zora-dh-day-lbl">' + esc(chipDayLabel(d.day)) + '</span><span class="zora-dh-day-sub mono tabular">' + esc(fmtBytesCompact(modeVal(d))) + '</span>', { role: 'tab', 'aria-selected': String(isAct), 'data-dh-day': d.day });
				}), { role: 'tablist' });
				if (!availSet[state.selectedDay]) {
					var daySum = dayMap[state.selectedDay] || normBucket({}), dsUd = modeUD(daySum);
					bodyHtml = chipsHtml + '<div class="zora-dh-older"><div class="zora-dh-older-top"><span class="mono tabular">' + esc(rowDayLabel(state.selectedDay)) + '</span><span class="zora-dh-meta-main mono tabular"><strong>' + esc(fmtBytes(modeVal(daySum))) + '</strong>' + renderUd(dsUd.dn, dsUd.up) + '</span></div>' + renderDetailRow(daySum) + '<div class="zora-dh-note">' + esc(Ltxt('逐时明细仅保留近 7 天（该日可查看按天汇总）', 'Hourly buckets cover the last 7 days; daily summary shown')) + '</div></div>';
				} else {
					var hm = hoursByDay[state.selectedDay] || {}, rows24 = [], maxVal = 0, dayModeTotal = 0, dayModeDn = 0, dayModeUp = 0, peakHour = '', peakVal = 0, activeCount = 0;
					for (var i = 0; i < 24; i++) {
						var hr = p2(i), b = hm[hr] || { day: state.selectedDay, hour: hr, du: 0, dd: 0, pu: 0, pd: 0, direct: 0, proxy: 0, up: 0, dn: 0, total: 0 }, mv = modeVal(b), ud = modeUD(b);
						dayModeTotal += mv; dayModeDn += ud.dn; dayModeUp += ud.up;
						if (mv > 0) activeCount++; if (mv > maxVal) maxVal = mv; if (mv > peakVal) { peakVal = mv; peakHour = hr; }
						rows24.push({ hr: hr, b: b, mv: mv, ud: ud });
					}
					var visibleRows = (state.activeOnly && activeCount > 0) ? rows24.filter(function(r) { return r.mv > 0; }) : rows24;
					var axisInner = (activeCount === 0 && state.activeOnly)
						? hEmpty(Ltxt('该日此筛选条件下无流量记录', 'No traffic recorded for this filter'), 'zora-dh-empty')
						: visibleRows.map(function(item) {
							var hr = item.hr, b = item.b, mv = item.mv, ud = item.ud, rowKey = 'h:' + state.selectedDay + ':' + hr, isExp = state.expandedKey === rowKey;
							var isNow = state.selectedDay === today && hr === nowHour, isPeak = peakVal > 0 && hr === peakHour;
							return '<div class="zora-dh-item' + (isExp ? ' is-open' : '') + '" data-dh-item-key="' + esc(rowKey) + '">' +
								hBtn('zora-dh-row' + (mv === 0 ? ' is-zero' : ''),
									'<span class="zora-dh-lbl mono tabular"><span>' + hr + ':00</span>' + (isNow ? '<i class="zora-dh-dot is-now" title="' + esc(Ltxt('当前时段', 'Current hour')) + '"></i>' : '') + (!isNow && isPeak ? '<i class="zora-dh-dot is-peak" title="' + esc(Ltxt('当日峰值', 'Peak hour')) + '"></i>' : '') + '</span>' +
									renderBar(b, maxVal) + '<span class="zora-dh-val mono tabular"><span class="zora-dh-val-tot">' + esc(mv > 0 ? fmtBytes(mv) : '0 B') + '</span>' + renderUd(ud.dn, ud.up) + '</span>',
									{ 'data-dh-hour': rowKey, 'aria-expanded': String(isExp) }) +
								'<div class="zora-dh-detail-shell" aria-hidden="' + String(!isExp) + '"><div class="zora-dh-detail-inner">' + renderDetailRow(b) + '</div></div>' +
							'</div>';
						}).join('');
					bodyHtml = chipsHtml + '<div class="zora-dh-meta"><span class="zora-dh-meta-main mono tabular"><span>' + esc(Ltxt('当日 ', 'Total ')) + '<strong>' + esc(fmtBytes(dayModeTotal)) + '</strong></span>' + renderUd(dayModeDn, dayModeUp) + (peakVal > 0 ? ('<span>· ' + esc(Ltxt('峰值 ', 'Peak ')) + peakHour + ':00 · ' + esc(fmtBytes(peakVal)) + '</span>') : '') + '</span>' + hBtn('zora-dh-filter-btn', esc(state.activeOnly ? Ltxt('仅看活跃', 'Active only') : Ltxt('全部 24h', 'All 24h')), { 'data-dh-active-toggle': '1' }) + '</div><div class="zora-dh-axis">' + axisInner + '</div>';
				}
			} else {
				var maxDayVal = 0, sumDaysVal = 0, sumDaysDn = 0, sumDaysUp = 0;
				daysList.forEach(function(d) { var mv = modeVal(d), ud = modeUD(d); sumDaysVal += mv; sumDaysDn += ud.dn; sumDaysUp += ud.up; if (mv > maxDayVal) maxDayVal = mv; });
				bodyHtml = '<div class="zora-dh-meta"><span class="zora-dh-meta-main mono tabular"><span>' + esc(Ltxt('近 30 天 · ', '30d · ')) + daysList.length + esc(Ltxt(' 天有记录 · 共 ', 'd recorded · Total ')) + '<strong>' + esc(fmtBytes(sumDaysVal)) + '</strong></span>' + renderUd(sumDaysDn, sumDaysUp) + '</span><span class="zora-dh-hint">' + esc(Ltxt('点击查看逐时', 'Click for hourly')) + '</span></div>' +
					'<div class="zora-dh-axis">' + daysList.map(function(d) {
						var mv = modeVal(d), ud = modeUD(d), hasHourly = !!availSet[d.day], rowKey = 'd:' + d.day, isExp = !hasHourly && state.expandedKey === rowKey;
						var shellHtml = hasHourly ? '' : ('<div class="zora-dh-detail-shell" aria-hidden="' + String(!isExp) + '"><div class="zora-dh-detail-inner">' + renderDetailRow(d) + '</div></div>');
						return '<div class="zora-dh-item' + (isExp ? ' is-open' : '') + '"' + (hasHourly ? '' : (' data-dh-item-key="' + esc(rowKey) + '"')) + '>' +
							hBtn('zora-dh-row is-daily' + (mv === 0 ? ' is-zero' : ''),
								'<span class="zora-dh-lbl mono tabular"><span>' + esc(rowDayLabel(d.day)) + '</span>' + (hasHourly ? '<i class="zora-dh-dot is-hourly" title="' + esc(Ltxt('含逐时明细', 'Hourly available')) + '"></i>' : '') + '</span>' +
								renderBar(d, maxDayVal) + '<span class="zora-dh-val mono tabular"><span class="zora-dh-val-tot">' + esc(mv > 0 ? fmtBytes(mv) : '0 B') + '</span>' + renderUd(ud.dn, ud.up) + '</span>',
								hasHourly ? { 'data-dh-daily-row': d.day } : { 'data-dh-daily-row': d.day, 'aria-expanded': String(isExp) }) +
							shellHtml +
						'</div>';
					}).join('') + '</div>';
			}
			bodyEl.innerHTML = bodyHtml;
			var nextAxis = bodyEl.querySelector('.zora-dh-axis'), nextDays = bodyEl.querySelector('.zora-dh-days');
			if (nextAxis && savedAxisTop) nextAxis.scrollTop = savedAxisTop;
			if (nextDays && savedDaysLeft) nextDays.scrollLeft = savedDaysLeft;
			if (nextAxis && window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(nextAxis);
		};

		var toggleExpanded = function(nextKey) {
			var st = container._zoraDhState;
			if (!st || !nextKey) return;
			st.expandedKey = (st.expandedKey === nextKey) ? null : nextKey;
			var axisEl = container.querySelector('.zora-dh-axis');
			if (!axisEl) return;
			axisEl.querySelectorAll('.zora-dh-item').forEach(function(item) {
				var k = item.getAttribute('data-dh-item-key');
				var on = !!(k && k === st.expandedKey);
				item.classList.toggle('is-open', on);
				var rowBtn = item.querySelector('.zora-dh-row');
				if (rowBtn && k) rowBtn.setAttribute('aria-expanded', String(on));
				var shell = item.querySelector('.zora-dh-detail-shell');
				if (shell) shell.setAttribute('aria-hidden', String(!on));
			});
			if (container._zoraDhFadeTimer) { clearTimeout(container._zoraDhFadeTimer); container._zoraDhFadeTimer = null; }
			if (window.ZoraShell && window.ZoraShell.syncScrollFades) {
				container._zoraDhFadeTimer = setTimeout(function() {
					container._zoraDhFadeTimer = null;
					var ax = container.querySelector('.zora-dh-axis');
					if (ax && window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(ax);
				}, 340);
			}
		};

		if (!container._zoraDhBound) {
			container._zoraDhBound = true;
			container.addEventListener('click', function(ev) {
				var t = ev.target, st = container._zoraDhState, rep = container._zoraDhPaint, tog = container._zoraDhToggle;
				if (!t || !t.closest || !st || !rep) return;
				var viewBtn = t.closest('[data-dh-view]');
				if (viewBtn) { var nv = viewBtn.getAttribute('data-dh-view'); if (nv && nv !== st.view) { st.view = nv; st.expandedKey = null; rep(); } return; }
				var modeBtn = t.closest('[data-dh-mode]');
				if (modeBtn) { var nm = modeBtn.getAttribute('data-dh-mode'); if (nm && nm !== st.mode) { st.mode = nm; rep(); } return; }
				var dayBtn = t.closest('[data-dh-day]');
				if (dayBtn) { var nd = dayBtn.getAttribute('data-dh-day'); if (nd && nd !== st.selectedDay) { st.selectedDay = nd; st.expandedKey = null; rep(); } return; }
				if (t.closest('[data-dh-active-toggle]')) { st.activeOnly = !st.activeOnly; rep(); return; }
				var hrBtn = t.closest('[data-dh-hour]');
				if (hrBtn) { var hk = hrBtn.getAttribute('data-dh-hour'); if (tog) tog(hk); return; }
				var dailyBtn = t.closest('[data-dh-daily-row]');
				if (dailyBtn) {
					var dk = dailyBtn.getAttribute('data-dh-daily-row');
					if (!dk) return;
					if (container._zoraDhAvail && container._zoraDhAvail[dk]) { st.view = 'hourly'; st.selectedDay = dk; st.expandedKey = null; rep(); }
					else if (tog) { tog('d:' + dk); }
				}
			});
		}
		container._zoraDhState = state; container._zoraDhAvail = availSet; container._zoraDhPaint = paint; container._zoraDhToggle = toggleExpanded;
		paint();
	}
});
