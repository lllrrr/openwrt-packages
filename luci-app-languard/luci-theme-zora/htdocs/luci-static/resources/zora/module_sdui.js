'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.icons as zicons';
'require zora.overview.format as F';
'require zora.rpc as zrpc';
'require zora.widgets as zwidgets';

var esc = dom.esc;
var toast = zrpc.toast;

function L(zh, en) { return zi18n.isEn() ? en : zh; }
function asArr(v) { return Array.isArray(v) ? v : []; }
function asObj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }

function pickText(val) {
	if (val == null) return '';
	if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val);
	if (typeof val === 'object') {
		var lang = (typeof zi18n.getLang === 'function') ? zi18n.getLang() : (zi18n.isEn() ? 'en' : 'zh');
		if (val[lang] != null && val[lang] !== '') return String(val[lang]);
		if (val.en != null && val.en !== '') return String(val.en);
		if (val.zh != null && val.zh !== '') return String(val.zh);
	}
	return '';
}

function toneClass(tone) {
	var t = String(tone || '').trim().toLowerCase();
	if (t === 'ok' || t === 'good') return 'is-ok';
	if (t === 'warn') return 'is-warn';
	if (t === 'danger' || t === 'err' || t === 'bad') return 'is-danger';
	if (t === 'accent' || t === 'info') return 'is-accent';
	return '';
}

function toneColorVar(tone) {
	var t = String(tone || '').trim().toLowerCase();
	if (t === 'ok' || t === 'good') return 'var(--ok)';
	if (t === 'warn') return 'var(--warn)';
	if (t === 'danger' || t === 'err' || t === 'bad') return 'var(--danger)';
	if (t === 'accent' || t === 'info') return 'var(--accent)';
	return '';
}

function isIpv4(s) {
	return /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(String(s || '').trim());
}

function isSafeInspectIp(s) {
	var v = String(s || '').trim();
	if (!v || v.length > 64) return false;
	return isIpv4(v) || /^[0-9a-fA-F:]{2,45}$/.test(v);
}

function isSafeAction(s) {
	return /^[a-z0-9][a-z0-9._:-]{0,63}$/.test(String(s || '').trim());
}

function unwrapSchema(res) {
	if (!res || typeof res !== 'object') return null;
	if (res.success === false || res.ok === false) return null;
	var data = (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) ? res.data : res;
	if (!data || typeof data !== 'object' || Number(data.schema_version) !== 1) return null;
	return data;
}

function sduiConfirm(message, opts) {
	var o = Object.assign({ message: message }, opts || {});
	if (typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.confirm === 'function')
		return window.ZoraShell.confirm(o);
	if (typeof window !== 'undefined' && typeof window.confirm === 'function')
		return Promise.resolve(window.confirm(message));
	return Promise.resolve(true);
}

function renderGeoBadgeInner(txt, geoCc) {
	var cc = String(geoCc || '').trim().toUpperCase();
	if (/^[A-Z]{2}$/.test(cc) && zwidgets && typeof zwidgets.formatCountryHtml === 'function') {
		var svg = (typeof zwidgets.flagSvgHtml === 'function') ? zwidgets.flagSvgHtml(cc) : '';
		if (svg) {
			return '<span class="zora-geo-wrap">' + svg + (txt ? ('<span class="zora-geo-txt">' + esc(txt) + '</span>') : '') + '</span>';
		}
		if (!txt) return zwidgets.formatCountryHtml(cc);
		return zwidgets.formatCountryHtml(cc) + ' ' + esc(txt);
	}
	return esc(txt);
}

function renderBadgesHtml(badges) {
	var arr = asArr(badges);
	if (!arr.length) return '';
	var out = [];
	for (var i = 0; i < arr.length; i++) {
		var item = arr[i];
		if (item == null) continue;
		var isObj = (typeof item === 'object' && !Array.isArray(item));
		var txt = (isObj && item.text !== undefined) ? pickText(item.text) : pickText(item);
		var geoCc = (isObj && item.geo_cc != null) ? String(item.geo_cc).trim() : '';
		if (!txt && !/^[A-Za-z]{2}$/.test(geoCc)) continue;
		var isApp = isObj && (String(item.kind || '').trim().toLowerCase() === 'app' || item.app === true);
		if (isApp && txt) {
			var icoHtml = (zicons && typeof zicons.appBadgeHTML === 'function')
				? zicons.appBadgeHTML(txt, String(item.app_class || ''), 13, 'is-micro')
				: '';
			out.push('<span class="z-tag is-app" title="' + dom.esc(txt) + '">' + icoHtml + '<span class="z-tag-lbl">' + dom.esc(txt) + '</span></span>');
			continue;
		}
		var dscpCls = !geoCc ? F.dscpPillCls(txt, true) : '';
		if (dscpCls) {
			out.push('<span class="badge-pill ' + dscpCls + ' mono">' + dom.esc(txt) + '</span>');
			continue;
		}
		var tc = (isObj && item.tone) ? toneClass(item.tone) : '';
		var inner = renderGeoBadgeInner(txt, geoCc);
		if (tc) {
			out.push('<span class="z-status ' + tc + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + inner + '</span></span>');
		} else {
			out.push('<span class="z-tag">' + inner + '</span>');
		}
	}
	return out.join('');
}

function renderBlocksHtml(blocks, opts) {
	var arr = asArr(blocks);
	if (!arr.length) return '<div class="zora-empty">' + esc(L('暂无数据', 'No data')) + '</div>';
	var canInspect = !!(opts && typeof opts.openInspector === 'function');
	var parts = [];
	for (var i = 0; i < arr.length; i++) {
		var b = asObj(arr[i]);
		var type = String(b.type || '').trim().toLowerCase();
		if (type === 'kpi') {
			var items = asArr(b.items);
			if (!items.length) continue;
			var kpiCols = items.map(function(it) {
				var o = asObj(it);
				var val = pickText(o.value);
				var lbl = pickText(o.label);
				var sub = pickText(o.sub);
				var col = toneColorVar(o.tone);
				return '<div style="padding:8px 10px;border-radius:12px;background:var(--surface-recessed);border:1px solid var(--hairline);min-width:0;display:flex;flex-direction:column;gap:2px;">' +
					'<div class="zora-kpi-val mono tabular" style="font-size:16px;' + (col ? ('color:' + col + ';') : '') + '">' + esc(val || '—') + '</div>' +
					(lbl ? '<div class="zora-kpi-lbl" style="overflow:hidden;text-overflow:ellipsis;">' + esc(lbl) + '</div>' : '') +
					(sub ? '<div class="zora-kpi-sub mono tabular">' + esc(sub) + '</div>' : '') +
				'</div>';
			}).join('');
			parts.push('<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:8px;min-width:0;max-width:100%;">' + kpiCols + '</div>');
		} else if (type === 'kv') {
			var rows = asArr(b.rows);
			if (!rows.length) continue;
			var kvTitle = pickText(b.title);
			var kvRows = rows.map(function(r) {
				var ro = asObj(r);
				var k = pickText(ro.key);
				var v = pickText(ro.value);
				var col = toneColorVar(ro.tone);
				var monoCls = ro.mono !== false ? ' mono tabular' : '';
				return '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:10px;font-size:12px;line-height:1.4;min-width:0;">' +
					'<span style="color:var(--ink-muted);flex-shrink:0;max-width:48%;overflow-wrap:anywhere;">' + esc(k) + '</span>' +
					'<span class="' + monoCls.trim() + '" style="color:' + (col || 'var(--ink-primary)') + ';text-align:right;min-width:0;overflow-wrap:anywhere;">' + esc(v || '—') + '</span>' +
				'</div>';
			}).join('');
			parts.push(
				'<div style="display:flex;flex-direction:column;gap:5px;min-width:0;max-width:100%;">' +
					(kvTitle ? '<div class="zora-mod-ver-sec-lbl">' + esc(kvTitle) + '</div>' : '') +
					'<div style="display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-radius:12px;background:var(--surface-recessed);border:1px solid var(--hairline);min-width:0;">' + kvRows + '</div>' +
				'</div>'
			);
		} else if (type === 'list') {
			var lTitle = pickText(b.title);
			var lItems = asArr(b.items);
			var lBody = '';
			if (!lItems.length) {
				lBody = '<div class="z-empty is-inline">' + esc(pickText(b.empty) || L('暂无记录', 'No items')) + '</div>';
			} else {
				lBody = '<div class="zora-mod-ver-list">' + lItems.map(function(it) {
					var io = asObj(it);
					var title = pickText(io.title);
					var meta = pickText(io.meta);
					var itemBadges = asArr(io.badges);
					var itemGeoCc = (io.geo_cc != null && /^[A-Za-z]{2}$/.test(String(io.geo_cc).trim())) ? String(io.geo_cc).trim().toUpperCase() : '';
					if (itemGeoCc && !itemBadges.some(function(bg) { return bg && typeof bg === 'object' && bg.geo_cc; })) {
						itemBadges = [{ text: pickText(io.geo_label || io.geo_text || ''), geo_cc: itemGeoCc }].concat(itemBadges);
					}
					var badgesHtml = renderBadgesHtml(itemBadges);
					var ip = (canInspect && isSafeInspectIp(io.inspect_ip)) ? String(io.inspect_ip).trim() : '';
					var attrs = ip ? (' data-sdui-inspect-ip="' + esc(ip) + '" role="button" tabindex="0" style="cursor:pointer;padding:8px 10px;"') : ' style="padding:8px 10px;"';
					return '<div class="zora-mod-ver-row"' + attrs + '>' +
						'<div class="zora-mod-ver-info">' +
							'<div class="zora-mod-ver-top">' +
								'<strong style="min-width:0;overflow-wrap:anywhere;">' + esc(title || '—') + '</strong>' +
								badgesHtml +
							'</div>' +
							(meta ? '<div class="zora-mod-ver-sub mono">' + esc(meta) + '</div>' : '') +
						'</div>' +
					'</div>';
				}).join('') + '</div>';
			}
			parts.push(
				'<div class="zora-mod-ver-sec">' +
					(lTitle ? '<div class="zora-mod-ver-sec-lbl">' + esc(lTitle) + '</div>' : '') +
					lBody +
				'</div>'
			);
		} else if (type === 'badge') {
			var bHtml = renderBadgesHtml(b.items);
			if (bHtml) parts.push('<div class="zora-mod-meta-tags">' + bHtml + '</div>');
		} else if (type === 'empty') {
			parts.push('<div class="z-empty is-inline">' + esc(pickText(b.text) || L('暂无数据', 'No data')) + '</div>');
		}
	}
	if (!parts.length) return '<div class="zora-empty">' + esc(L('暂无数据', 'No data')) + '</div>';
	return '<div class="zora-set-stack" style="gap:10px;min-width:0;max-width:100%;">' + parts.join('') + '</div>';
}

function bindInspectDelegation(el, opts) {
	if (!el || typeof el.addEventListener !== 'function') return;
	el._sduiOpts = opts || null;
	if (el._sduiInspectBound) return;
	el._sduiInspectBound = true;
	var trigger = function(target) {
		var row = target && target.closest ? target.closest('[data-sdui-inspect-ip]') : null;
		if (!row || !el.contains(row)) return;
		var ip = String(row.getAttribute('data-sdui-inspect-ip') || '').trim();
		var curOpts = el._sduiOpts;
		if (ip && isSafeInspectIp(ip) && curOpts && typeof curOpts.openInspector === 'function') {
			curOpts.openInspector(ip, '', false);
		}
	};
	el.addEventListener('click', function(ev) { trigger(ev.target); });
	el.addEventListener('keydown', function(ev) {
		if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
			var row = ev.target && ev.target.closest ? ev.target.closest('[data-sdui-inspect-ip]') : null;
			if (row) { ev.preventDefault(); trigger(row); }
		}
	});
}

function applyStatusPill(pillEl, statusPill) {
	if (!pillEl) return;
	var tc = 'is-muted', txt = '—';
	if (statusPill && typeof statusPill === 'object') {
		tc = toneClass(statusPill.tone) || 'is-muted';
		txt = pickText(statusPill.text) || '—';
	} else if (statusPill != null && String(statusPill) !== '') {
		txt = String(statusPill);
	}
	pillEl.className = 'z-status ' + tc;
	pillEl.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span>' + esc(txt) + '</span>';
}

function renderCard(schema, bodyEl, pillEl, opts) {
	var s = asObj(schema);
	var card = asObj(s.card);
	if (pillEl) applyStatusPill(pillEl, card.status_pill);
	if (!bodyEl) return;
	bodyEl.innerHTML = renderBlocksHtml(card.blocks, opts);
	bindInspectDelegation(bodyEl, opts);
}

function actionBtnClass(tone) {
	var t = String(tone || '').trim().toLowerCase();
	if (t === 'danger') return 'btn-ghost is-xs is-danger-txt';
	if (t === 'accent' || t === 'ok') return 'btn-tactile is-xs is-primary';
	return 'btn-tactile is-xs';
}

function renderFieldsHtml(fields, actRegistry) {
	var arr = asArr(fields);
	if (!arr.length) return '';
	var rows = [];
	for (var i = 0; i < arr.length; i++) {
		var f = asObj(arr[i]);
		var type = String(f.type || '').trim().toLowerCase();
		var key = String(f.key || '').trim();
		var lbl = pickText(f.label) || key;
		var desc = pickText(f.desc || f.hint);
		if (type === 'action') {
			var actName = String(f.action || '').trim();
			if (!isSafeAction(actName)) continue;
			var actIdx = actRegistry.length;
			actRegistry.push({ label: lbl, action: actName, params: asObj(f.params), tone: f.tone, confirm: f.confirm });
			rows.push(
				'<div class="zora-compact-row" style="justify-content:space-between;gap:10px;padding:8px 10px;border-radius:12px;background:var(--surface-recessed);border:1px solid var(--hairline);">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="font-size:var(--fs-sm);font-weight:500;color:var(--ink-primary);">' + esc(lbl) + '</div>' +
						(desc ? '<div class="zora-field-hint">' + esc(desc) + '</div>' : '') +
					'</div>' +
					'<button type="button" class="' + actionBtnClass(f.tone) + '" data-sdui-act-idx="' + actIdx + '">' + esc(pickText(f.button_label) || lbl) + '</button>' +
				'</div>'
			);
			continue;
		}
		if (!key) continue;
		if (type === 'bool') {
			var checked = !!f.value;
			rows.push(
				'<div class="zora-compact-row" style="justify-content:space-between;gap:10px;padding:8px 10px;border-radius:12px;background:var(--surface-recessed);border:1px solid var(--hairline);">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="font-size:var(--fs-sm);font-weight:500;color:var(--ink-primary);">' + esc(lbl) + '</div>' +
						(desc ? '<div class="zora-field-hint">' + esc(desc) + '</div>' : '') +
					'</div>' +
					'<button type="button" class="zora-switch" role="switch" aria-checked="' + (checked ? 'true' : 'false') + '" aria-label="' + esc(lbl) + '" data-sdui-field="' + esc(key) + '" data-sdui-type="bool"></button>' +
				'</div>'
			);
		} else if (type === 'select') {
			var curVal = f.value == null ? '' : String(f.value);
			var optsHtml = asArr(f.options).map(function(o) {
				var ov = (o && typeof o === 'object') ? String(o.value != null ? o.value : '') : String(o == null ? '' : o);
				var ol = (o && typeof o === 'object') ? (pickText(o.label) || ov) : ov;
				return '<option value="' + esc(ov) + '"' + (ov === curVal ? ' selected' : '') + '>' + esc(ol) + '</option>';
			}).join('');
			rows.push(
				'<label class="zora-field">' +
					'<span>' + esc(lbl) + '</span>' +
					'<select class="zora-select" data-sdui-field="' + esc(key) + '" data-sdui-type="select">' + optsHtml + '</select>' +
					(desc ? '<span class="zora-field-hint">' + esc(desc) + '</span>' : '') +
				'</label>'
			);
		} else if (type === 'number') {
			var nVal = (f.value != null && isFinite(Number(f.value))) ? String(f.value) : '';
			var minAttr = (f.min != null && isFinite(Number(f.min))) ? (' min="' + esc(String(f.min)) + '"') : '';
			var maxAttr = (f.max != null && isFinite(Number(f.max))) ? (' max="' + esc(String(f.max)) + '"') : '';
			var stepAttr = (f.step != null && isFinite(Number(f.step))) ? (' step="' + esc(String(f.step)) + '"') : '';
			var phNum = pickText(f.placeholder);
			rows.push(
				'<label class="zora-field">' +
					'<span>' + esc(lbl) + '</span>' +
					'<input type="number" class="zora-input tabular" data-sdui-field="' + esc(key) + '" data-sdui-type="number" value="' + esc(nVal) + '"' + minAttr + maxAttr + stepAttr + (phNum ? (' placeholder="' + esc(phNum) + '"') : '') + '>' +
					(desc ? '<span class="zora-field-hint">' + esc(desc) + '</span>' : '') +
				'</label>'
			);
		} else if (type === 'list_ip') {
			var listVal = Array.isArray(f.value) ? f.value.map(function(x) { return String(x || '').trim(); }).filter(Boolean).join(', ') : String(f.value || '');
			var phIp = pickText(f.placeholder) || '192.168.1.10, 192.168.1.20';
			rows.push(
				'<label class="zora-field">' +
					'<span>' + esc(lbl) + '</span>' +
					'<input type="text" class="zora-input mono" data-sdui-field="' + esc(key) + '" data-sdui-type="list_ip" value="' + esc(listVal) + '" placeholder="' + esc(phIp) + '">' +
					(desc ? '<span class="zora-field-hint">' + esc(desc) + '</span>' : '') +
				'</label>'
			);
		} else {
			var tVal = f.value == null ? '' : String(f.value);
			var phTxt = pickText(f.placeholder);
			rows.push(
				'<label class="zora-field">' +
					'<span>' + esc(lbl) + '</span>' +
					'<input type="text" class="zora-input" data-sdui-field="' + esc(key) + '" data-sdui-type="text" value="' + esc(tVal) + '"' + (phTxt ? (' placeholder="' + esc(phTxt) + '"') : '') + '>' +
					(desc ? '<span class="zora-field-hint">' + esc(desc) + '</span>' : '') +
				'</label>'
			);
		}
	}
	return rows.join('');
}

function renderSectionsHtml(sections, actRegistry) {
	var arr = asArr(sections);
	if (!arr.length) return '';
	var out = [];
	for (var i = 0; i < arr.length; i++) {
		var sec = asObj(arr[i]);
		var title = pickText(sec.title);
		var items = asArr(sec.items);
		var headActHtml = '';
		if (sec.header_action && typeof sec.header_action === 'object') {
			var ha = sec.header_action;
			var haName = String(ha.action || '').trim();
			if (isSafeAction(haName)) {
				var haLbl = pickText(ha.label) || haName;
				var haIdx = actRegistry.length;
				actRegistry.push({ label: haLbl, action: haName, params: asObj(ha.params), tone: ha.tone, confirm: ha.confirm });
				headActHtml = '<button type="button" class="' + actionBtnClass(ha.tone) + '" data-sdui-act-idx="' + haIdx + '">' + esc(haLbl) + '</button>';
			}
		}
		var bodyHtml = '';
		if (!items.length) {
			bodyHtml = '<div class="z-empty is-inline">' + esc(pickText(sec.empty) || L('暂无记录', 'No items')) + '</div>';
		} else {
			bodyHtml = '<div class="zora-mod-ver-list">' + items.map(function(it) {
				var io = asObj(it);
				var itTitle = pickText(io.title);
				var itMeta = pickText(io.meta);
				var badgesHtml = renderBadgesHtml(io.badges);
				var rowActs = asArr(io.actions).map(function(a) {
					var ao = asObj(a);
					var aName = String(ao.action || '').trim();
					if (!isSafeAction(aName)) return '';
					var aLbl = pickText(ao.label) || aName;
					var aIdx = actRegistry.length;
					actRegistry.push({ label: aLbl, action: aName, params: asObj(ao.params), tone: ao.tone, confirm: ao.confirm });
					return '<button type="button" class="' + actionBtnClass(ao.tone) + '" data-sdui-act-idx="' + aIdx + '">' + esc(aLbl) + '</button>';
				}).filter(Boolean).join('');
				return '<div class="zora-mod-ver-row">' +
					'<div class="zora-mod-ver-info">' +
						'<div class="zora-mod-ver-top">' +
							'<strong style="min-width:0;overflow-wrap:anywhere;">' + esc(itTitle || '—') + '</strong>' +
							badgesHtml +
						'</div>' +
						(itMeta ? '<div class="zora-mod-ver-sub mono">' + esc(itMeta) + '</div>' : '') +
					'</div>' +
					(rowActs ? '<div class="zora-btn-row" style="flex-shrink:0;">' + rowActs + '</div>' : '') +
				'</div>';
			}).join('') + '</div>';
		}
		out.push(
			'<div class="zora-mod-ver-sec">' +
				'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
					'<div class="zora-mod-ver-sec-lbl">' + esc(title) + '</div>' +
					headActHtml +
				'</div>' +
				bodyHtml +
			'</div>'
		);
	}
	return out.join('');
}

function collectFormPayload(formEl) {
	var payload = {};
	var inputs = formEl ? formEl.querySelectorAll('[data-sdui-field]') : [];
	for (var i = 0; i < inputs.length; i++) {
		var el = inputs[i];
		var key = String(el.getAttribute('data-sdui-field') || '').trim();
		var type = String(el.getAttribute('data-sdui-type') || 'text').trim().toLowerCase();
		if (!key) continue;
		if (type === 'bool') {
			payload[key] = el.getAttribute('aria-checked') === 'true';
		} else if (type === 'number') {
			var raw = String(el.value || '').trim();
			var n = raw === '' ? NaN : Number(raw);
			if (!isFinite(n)) return { error: L('字段「' + key + '」必须是有效数字', 'Field "' + key + '" must be a valid number') };
			var minStr = el.getAttribute('min'), maxStr = el.getAttribute('max');
			if (minStr != null && minStr !== '' && n < Number(minStr))
				return { error: L('字段「' + key + '」不能小于 ' + minStr, 'Field "' + key + '" must be ≥ ' + minStr) };
			if (maxStr != null && maxStr !== '' && n > Number(maxStr))
				return { error: L('字段「' + key + '」不能大于 ' + maxStr, 'Field "' + key + '" must be ≤ ' + maxStr) };
			payload[key] = n;
		} else if (type === 'list_ip') {
			var rawList = String(el.value || '').trim();
			var ips = [];
			if (rawList) {
				var tokens = rawList.split(/[\s,;，；]+/);
				var seen = Object.create(null);
				for (var j = 0; j < tokens.length; j++) {
					var ip = tokens[j].trim();
					if (!ip) continue;
					if (!isIpv4(ip)) return { error: L('无效的 IPv4 地址：' + ip, 'Invalid IPv4 address: ' + ip) };
					if (!seen[ip]) { seen[ip] = true; ips.push(ip); }
				}
			}
			payload[key] = ips;
		} else {
			payload[key] = String(el.value == null ? '' : el.value);
		}
	}
	return { payload: payload };
}

function stopStateTimer(st) {
	if (!st) return;
	if (st.timer) { clearTimeout(st.timer); st.timer = null; }
}

function closeConfig(ctrl, cardEl) {
	var target = cardEl || (ctrl && ctrl._sduiCard) || null;
	if (target && target._sduiState) {
		target._sduiState.closed = true;
		target._sduiState.token++;
		stopStateTimer(target._sduiState);
		target._sduiState = null;
	}
	if (ctrl && ctrl._sduiCard === target) ctrl._sduiCard = null;
}

function openConfig(ctrl, cardEl, modMeta) {
	if (!cardEl) return Promise.resolve();
	closeConfig(ctrl, cardEl);
	var meta = asObj(modMeta);
	var modId = String(meta.id || (ctrl && ctrl._activeModuleConfig) || '').trim();
	if (!modId || typeof zrpc.callModuleRead !== 'function') {
		cardEl.innerHTML = '<div class="zora-empty">' + esc(L('模块配置接口不可用', 'Module config RPC unavailable')) + '</div>';
		return Promise.resolve();
	}
	var state = {
		modId: modId,
		meta: meta,
		token: 1,
		closed: false,
		timer: null,
		pollMs: 5000,
		schema: null,
		actions: []
	};
	cardEl._sduiState = state;
	if (ctrl) ctrl._sduiCard = cardEl;

	var isAlive = function() {
		if (state.closed || cardEl._sduiState !== state) return false;
		if (ctrl && (ctrl._destroyed || ctrl.section !== 'modules' || ctrl._activeModuleConfig !== modId)) return false;
		if (cardEl.hidden) return false;
		if (cardEl.isConnected === false) return false;
		return true;
	};

	var inspectOpts = {
		openInspector: function(ip, mac, focusLim) {
			if (ctrl && ctrl.ov && typeof ctrl.ov.openInspector === 'function')
				ctrl.ov.openInspector(ip, mac, focusLim);
		}
	};

	var fetchSchema = function() {
		return Promise.resolve(zrpc.callModuleRead(modId, 'ui_schema', '{}')).then(function(res) {
			var sc = unwrapSchema(res);
			if (!sc) throw new Error((res && (res.error || res.message)) || L('模块未返回有效的 ui_schema v1', 'Module did not return a valid ui_schema v1'));
			return sc;
		});
	};

	var refreshOverviewWidget = function() {
		if (ctrl && ctrl.ov && ctrl.ov.zwidgets && typeof ctrl.ov.zwidgets.refreshSduiByModId === 'function') {
			try { ctrl.ov.zwidgets.refreshSduiByModId(modId); } catch (e) {}
		}
	};

	var schedulePoll = function() {
		stopStateTimer(state);
		if (!isAlive()) return;
		var tok = state.token;
		state.timer = setTimeout(function() {
			state.timer = null;
			if (!isAlive() || state.token !== tok) return;
			fetchSchema().then(function(nextSchema) {
				if (!isAlive() || state.token !== tok) return;
				state.schema = nextSchema;
				state.pollMs = Math.max(2, Number(nextSchema.poll_sec) || 5) * 1000;
				// Patch ONLY live preview + header status pill so user form edits are NEVER clobbered.
				var liveBox = cardEl.querySelector ? cardEl.querySelector('[data-sdui-live-preview]') : null;
				var pillEl = cardEl.querySelector ? cardEl.querySelector('#zora-sdui-cfg-pill') : null;
				renderCard(nextSchema, liveBox, pillEl, inspectOpts);
			}).catch(function() {}).finally(function() {
				if (isAlive() && state.token === tok) schedulePoll();
			});
		}, state.pollMs);
	};

	var paintFull = function(schema) {
		state.schema = schema;
		state.pollMs = Math.max(2, Number(schema.poll_sec) || 5) * 1000;
		var card = asObj(schema.card);
		var cfg = asObj(schema.config);
		var title = pickText(card.title) || String(meta.name || meta.display_name || modId);
		var badge = pickText(card.badge) || (meta.version ? ('v' + String(meta.version)) : 'SDUI');
		var desc = pickText(card.desc) || String(meta.description || '');
		var fields = asArr(cfg.fields);
		var sections = asArr(cfg.sections);
		var writeAction = String(cfg.write_action || '').trim();
		var hasSaveFields = fields.some(function(f) { return f && String(f.type || '').toLowerCase() !== 'action' && f.key; });
		var actions = [];
		var fieldsHtml = renderFieldsHtml(fields, actions);
		var sectionsHtml = renderSectionsHtml(sections, actions);
		state.actions = actions;

		var formBlock = '';
		if (fieldsHtml) {
			formBlock =
				'<div class="zora-set-stack" data-sdui-form="1" style="gap:10px;">' +
					fieldsHtml +
					(hasSaveFields && isSafeAction(writeAction)
						? '<div class="zora-btn-row"><button type="button" class="btn-tactile is-primary" data-sdui-submit="1">' + esc(pickText(cfg.submit_label) || L('保存配置', 'Save Config')) + '</button></div>'
						: '') +
				'</div>';
		}

		var liveBlock = (Array.isArray(card.blocks) && card.blocks.length)
			? '<div class="zora-mod-ver-sec">' +
				'<div class="zora-mod-ver-sec-lbl">' + esc(L('实时状态', 'Live Status')) + '</div>' +
				'<div data-sdui-live-preview="1"></div>' +
			'</div>'
			: '';

		var sectionsBlock = sectionsHtml
			? '<div class="zora-set-stack" data-sdui-sections="1" style="gap:12px;">' + sectionsHtml + '</div>'
			: '';

		cardEl.innerHTML =
			'<div class="card-head">' +
				'<div style="min-width:0;flex:1;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<h2 class="card-title">' + esc(title) + '</h2>' +
						'<span class="z-status is-muted" id="zora-sdui-cfg-pill"><span class="z-status-dot" aria-hidden="true"></span><span>—</span></span>' +
						(badge ? '<span class="z-tag">' + esc(badge) + '</span>' : '') +
					'</div>' +
					(desc ? '<p class="zora-card-desc">' + esc(desc) + '</p>' : '') +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="btn-ghost is-sm" id="zora-ext-mod-set-close">' + esc(L('收起', 'Close')) + '</button>' +
				'</div>' +
			'</div>' +
			'<div class="zora-set-stack">' +
				liveBlock +
				formBlock +
				sectionsBlock +
			'</div>';

		var liveBox = cardEl.querySelector ? cardEl.querySelector('[data-sdui-live-preview]') : null;
		var pillEl = cardEl.querySelector ? cardEl.querySelector('#zora-sdui-cfg-pill') : null;
		if (liveBox || pillEl) renderCard(schema, liveBox, pillEl, inspectOpts);
	};

	if (!cardEl._sduiClickBound && typeof cardEl.addEventListener === 'function') {
		cardEl._sduiClickBound = true;
		cardEl.addEventListener('click', function(ev) {
			var cur = cardEl._sduiState;
			if (!cur || cur.closed) return;
			var t = ev.target;
			if (!t || !t.closest) return;

			var sw = t.closest('button.zora-switch[data-sdui-field]');
			if (sw && cardEl.contains(sw)) {
				ev.preventDefault();
				var nextOn = sw.getAttribute('aria-checked') !== 'true';
				sw.setAttribute('aria-checked', nextOn ? 'true' : 'false');
				return;
			}

			var subBtn = t.closest('[data-sdui-submit]');
			if (subBtn && cardEl.contains(subBtn)) {
				ev.preventDefault();
				if (subBtn.disabled) return;
				var cfg = asObj(cur.schema && cur.schema.config);
				var wAct = String(cfg.write_action || '').trim();
				if (!isSafeAction(wAct) || typeof zrpc.callModuleWrite !== 'function') return;
				var formEl = cardEl.querySelector ? cardEl.querySelector('[data-sdui-form]') : null;
				var collected = collectFormPayload(formEl);
				if (collected.error) { toast(collected.error, 'warn'); return; }
				subBtn.disabled = true;
				var tok = cur.token;
				Promise.resolve(zrpc.callModuleWrite(cur.modId, wAct, JSON.stringify(collected.payload))).then(function(res) {
					if (res && (res.success === false || res.ok === false))
						throw new Error(res.error || res.message || L('保存失败', 'Save failed'));
					toast(L('配置已保存', 'Configuration saved'), 'ok');
					refreshOverviewWidget();
					return fetchSchema().then(function(fresh) {
						if (!isAlive() || cur.token !== tok) return;
						paintFull(fresh);
						schedulePoll();
					});
				}).catch(function(err) {
					toast(L('保存失败: ', 'Save failed: ') + ((err && err.message) || ''), 'danger');
				}).finally(function() {
					if (subBtn) subBtn.disabled = false;
				});
				return;
			}

			var actBtn = t.closest('[data-sdui-act-idx]');
			if (actBtn && cardEl.contains(actBtn)) {
				ev.preventDefault();
				if (actBtn.disabled) return;
				var idx = Number(actBtn.getAttribute('data-sdui-act-idx'));
				var act = (isFinite(idx) && idx >= 0 && idx < cur.actions.length) ? cur.actions[idx] : null;
				if (!act || !isSafeAction(act.action) || typeof zrpc.callModuleWrite !== 'function') return;
				var execAct = function() {
					actBtn.disabled = true;
					var tok2 = cur.token;
					return Promise.resolve(zrpc.callModuleWrite(cur.modId, act.action, JSON.stringify(act.params || {}))).then(function(res) {
						if (res && (res.success === false || res.ok === false))
							throw new Error(res.error || res.message || L('操作失败', 'Action failed'));
						toast(L('已执行：' + act.label, 'Completed: ' + act.label), 'ok');
						refreshOverviewWidget();
						return fetchSchema().then(function(fresh) {
							if (!isAlive() || cur.token !== tok2) return;
							paintFull(fresh);
							schedulePoll();
						});
					}).catch(function(err) {
						toast(L('操作失败: ', 'Action failed: ') + ((err && err.message) || ''), 'danger');
					}).finally(function() {
						if (actBtn) actBtn.disabled = false;
					});
				};
				if (act.confirm) {
					var cMsg = (typeof act.confirm === 'boolean')
						? L('确认执行「' + act.label + '」？', 'Confirm "' + act.label + '"?')
						: pickText(act.confirm);
					sduiConfirm(cMsg, {
						title: act.label,
						confirmText: act.label,
						danger: String(act.tone || '').toLowerCase() === 'danger'
					}).then(function(ok) { if (ok && !cur.closed) execAct(); });
				} else {
					execAct();
				}
			}
		});
	}

	var initTok = state.token;
	return fetchSchema().then(function(schema) {
		if (!isAlive() || state.token !== initTok) return;
		paintFull(schema);
		schedulePoll();
	}).catch(function(err) {
		if (!isAlive() || state.token !== initTok) return;
		cardEl.innerHTML = '<div class="zora-empty">' + esc(L('加载模块配置失败: ', 'Failed to load module config: ') + ((err && err.message) || '')) + '</div>';
	});
}

return baseclass.extend({
	pickText: pickText,
	toneClass: toneClass,
	unwrapSchema: unwrapSchema,
	renderCard: renderCard,
	openConfig: openConfig,
	closeConfig: closeConfig
});
