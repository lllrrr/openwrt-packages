'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.overview.format as F';

var esc = dom.esc, asArr = dom.asArr, prefersReducedMotion = dom.prefersReducedMotion, hRow = dom.row;
var toast = zrpc.toast;
var T = F.T, isEn = F.isEn, Ltxt = F.Ltxt, hBtn = F.hBtn;

return baseclass.extend({
	closeIconPicker: function() {
		var picker = dom.byId('zora-icon-picker'), btn = dom.byId('zora-insp-icon-btn'), self = this;
		if (this._iconPickerCloseTimer) { clearTimeout(this._iconPickerCloseTimer); this._iconPickerCloseTimer = null; }
		if (this._iconSearchTimer) { clearTimeout(this._iconSearchTimer); this._iconSearchTimer = null; }
		if (this._iconSearchAbort) { try { this._iconSearchAbort.abort(); } catch (_) {} this._iconSearchAbort = null; }
		this._iconSearchSeq = (this._iconSearchSeq || 0) + 1;
		this._onlineIconList = [];
		if (picker) {
			picker.classList.remove('is-open');
			if (prefersReducedMotion()) picker.hidden = true;
			else if (!picker.hidden) this._iconPickerCloseTimer = setTimeout(function() { self._iconPickerCloseTimer = null; if (picker && !picker.classList.contains('is-open')) picker.hidden = true; }, 150);
		}
		if (btn) btn.setAttribute('aria-expanded', 'false');
		if (this._iconPickerOutHandler) { document.removeEventListener('click', this._iconPickerOutHandler, true); this._iconPickerOutHandler = null; }
		if (this._iconPickerEscHandler) { document.removeEventListener('keydown', this._iconPickerEscHandler, true); this._iconPickerEscHandler = null; }
	},

	toggleIconPicker: function() {
		var picker = dom.byId('zora-icon-picker'), btn = dom.byId('zora-insp-icon-btn'), self = this;
		if (!picker || !btn || btn.disabled) return;
		if (!picker.hidden && picker.classList.contains('is-open')) { this.closeIconPicker(); return; }
		if (this._iconPickerCloseTimer) { clearTimeout(this._iconPickerCloseTimer); this._iconPickerCloseTimer = null; }
		var mac = this.activeDrawerMac || '';
		if (!mac) return;
		var info = this.devInfoFor(this.findDevice(this.activeDrawerIp, mac, this._activeInspDev) || { ip: this.activeDrawerIp, mac: mac });
		var currentOverride = String(info.icon || ''), autoInfo = Object.assign({}, info, { icon: '' }), autoMeta = zicons.getDeviceIcon(zicons.resolveDeviceKey(autoInfo));
		var swatches = ['#1D1D1F', '#2563EB', '#4F46E5', '#0D9488', '#D97706', '#E11D48'];
		if (!this._iconPickColor || swatches.indexOf(this._iconPickColor) === -1) this._iconPickColor = swatches[0];
		this._onlineIconList = [];
		this._iconSearchSeq = (this._iconSearchSeq || 0) + 1;

		var makeKey = function(prefix, name) {
			var p = String(prefix || 'ext').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'icon';
			var n = String(name || 'item').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
			return ('ext-' + p + '-' + n).slice(0, 64).replace(/-+$/, '');
		};
		var fmtLabel = function(name) {
			var s = String(name || '').replace(/[-_]+/g, ' ').trim();
			return s ? s.replace(/\b[a-z]/g, function(c) { return c.toUpperCase(); }).slice(0, 32) : 'Icon';
		};
		var renderLocalTile = function(it) {
			return hBtn('zora-ipick-tile' + (currentOverride === it.key ? ' is-active' : ''), zicons.deviceBadgeHTML({ icon: it.key, name: it.label }, 28) + '<span class="zora-ipick-lbl">' + esc(it.label) + '</span>', { 'data-ico-key': it.key, title: it.label, 'aria-label': it.label });
		};
		var buildDefaultBody = function() {
			var h = hBtn('zora-ipick-auto' + (!currentOverride ? ' is-active' : ''), zicons.deviceBadgeHTML(autoInfo, 24, 'is-sm') + '<span class="zora-ipick-auto-lbl">' + esc(T('icon.auto')) + '</span><span class="zora-ipick-auto-sub">' + esc(autoMeta.label) + '</span>', { 'data-ico-key': '' });
			var cached = (typeof zicons.listCustomIcons === 'function') ? zicons.listCustomIcons() : [];
			if (cached.length > 0) {
				h += hRow('zora-ipick-sec', [
					'<div class="zora-ipick-sec-title">' + esc(Ltxt('已缓存自定义图标', 'Cached / Custom')) + '</div>',
					hRow('zora-ipick-grid', cached.map(renderLocalTile))
				]);
			}
			zicons.listDeviceIcons().forEach(function(g) {
				var gTitle = T('icon.grp.' + g.group);
				if (gTitle === ('icon.grp.' + g.group)) gTitle = isEn() ? g.label : g.labelZh;
				h += hRow('zora-ipick-sec', [
					'<div class="zora-ipick-sec-title">' + esc(gTitle) + '</div>',
					hRow('zora-ipick-grid', g.items.map(renderLocalTile))
				]);
			});
			return h;
		};

		var quickTags = [
			{ q: 'nas', lbl: 'NAS' }, { q: 'car', lbl: Ltxt('汽车', 'Car') },
			{ q: 'tv', lbl: 'TV' }, { q: 'camera', lbl: Ltxt('监控', 'Camera') },
			{ q: 'speaker', lbl: Ltxt('音箱', 'Speaker') }, { q: 'router', lbl: Ltxt('路由', 'Router') },
			{ q: 'game', lbl: Ltxt('游戏', 'Game') }, { q: 'smart', lbl: Ltxt('智能', 'Smart') }
		];
		var headHtml = '<div class="zora-ipick-head">' +
			'<input id="zora-ipick-search" class="zora-ipick-search" type="search" autocomplete="off" spellcheck="false" placeholder="' + esc(Ltxt('搜索本地或在线 20万+ 图标 (中/英)...', 'Search local or online icons...')) + '" aria-label="' + esc(Ltxt('搜索设备图标', 'Search device icons')) + '">' +
			'<div class="zora-ipick-quick">' + quickTags.map(function(tg) {
				return '<button type="button" class="zora-ipick-chip" data-quick-q="' + esc(tg.q) + '">' + esc(tg.lbl) + '</button>';
			}).join('') + '</div>' +
			'<div class="zora-ipick-colors">' +
				'<span class="zora-ipick-colors-lbl">' + esc(Ltxt('在线图标底色', 'Badge tone')) + '</span>' +
				'<div class="zora-ipick-swatches">' + swatches.map(function(hex) {
					return '<button type="button" class="zora-ipick-swatch' + (self._iconPickColor === hex ? ' is-active' : '') + '" data-ico-color="' + hex + '" style="--swatch:' + hex + '" title="' + hex + '" aria-label="' + hex + '"></button>';
				}).join('') + '</div>' +
			'</div>' +
		'</div>';
		picker.innerHTML = headHtml + '<div id="zora-ipick-body" class="zora-ipick-body">' + buildDefaultBody() + '</div>';
		picker.hidden = false; void picker.offsetWidth; picker.classList.add('is-open'); btn.setAttribute('aria-expanded', 'true');

		var searchEl = dom.byId('zora-ipick-search'), bodyEl = dom.byId('zora-ipick-body');
		var onlineSecTitle = '<div class="zora-ipick-sec-title">' + esc(Ltxt('在线图标 (Iconify)', 'Online Icons (Iconify)')) + '</div>';
		var abortSearch = function() {
			if (self._iconSearchTimer) { clearTimeout(self._iconSearchTimer); self._iconSearchTimer = null; }
			if (self._iconSearchAbort) { try { self._iconSearchAbort.abort(); } catch (_) {} self._iconSearchAbort = null; }
		};
		var setOnlineStatus = function(msg) {
			var el = dom.byId('zora-ipick-online');
			if (el) el.innerHTML = onlineSecTitle + '<div class="zora-ipick-status">' + esc(msg) + '</div>';
		};
		var renderOnlineItems = function(items, seq) {
			if (seq !== self._iconSearchSeq) return;
			self._onlineIconList = items;
			var el = dom.byId('zora-ipick-online');
			if (!el) return;
			if (!items.length) {
				setOnlineStatus(Ltxt('未找到匹配的在线图标', 'No online icons found'));
				return;
			}
			el.innerHTML = onlineSecTitle +
				hRow('zora-ipick-grid', items.map(function(it, idx) {
					var badge = zicons.deviceBadgeHTML({ body: it.body, vb: it.vb, stroke: it.stroke, bg: self._iconPickColor, label: it.label }, 28);
					return hBtn('zora-ipick-tile', badge + '<span class="zora-ipick-lbl">' + esc(it.label) + '</span>', { 'data-online-idx': String(idx), title: it.prefix + ':' + it.name, 'aria-label': it.label });
				}));
		};
		var resolveOnlineQuery = function(rawQ) {
			if (typeof zicons.translateIconQueryStrict === 'function') return zicons.translateIconQueryStrict(rawQ);
			var q = (typeof zicons.translateIconQuery === 'function') ? zicons.translateIconQuery(rawQ) : String(rawQ || '').trim();
			if (/[\u4e00-\u9fff]/.test(q) && !/[a-z0-9]/i.test(q)) return '';
			return q;
		};
		var runBrowserFallback = function(apiQ, seq) {
			if (seq !== self._iconSearchSeq) return;
			var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
			self._iconSearchAbort = ctrl;
			var fOpts = ctrl ? { signal: ctrl.signal } : {};
			fetch('https://api.iconify.design/search?query=' + encodeURIComponent(apiQ) + '&prefixes=lucide,mdi,simple-icons&limit=24', fOpts)
				.then(function(res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
				.then(function(data) {
					if (seq !== self._iconSearchSeq) return null;
					var ids = Array.isArray(data && data.icons) ? data.icons : [];
					if (!ids.length) { renderOnlineItems([], seq); return null; }
					var byPrefix = {}, order = [];
					ids.forEach(function(id) {
						var idx = String(id).indexOf(':');
						if (idx <= 0) return;
						var pref = id.slice(0, idx), name = id.slice(idx + 1);
						if (!pref || !name) return;
						if (!byPrefix[pref]) byPrefix[pref] = [];
						if (byPrefix[pref].indexOf(name) === -1) byPrefix[pref].push(name);
						order.push({ prefix: pref, name: name });
					});
					var prefixes = Object.keys(byPrefix);
					return Promise.all(prefixes.map(function(pref) {
						return fetch('https://api.iconify.design/' + encodeURIComponent(pref) + '.json?icons=' + encodeURIComponent(byPrefix[pref].join(',')), fOpts)
							.then(function(r) { return r.ok ? r.json() : null; })
							.then(function(j) { return { prefix: pref, data: j }; })
							.catch(function() { return { prefix: pref, data: null }; });
					})).then(function(batches) {
						if (seq !== self._iconSearchSeq) return;
						var cols = {};
						batches.forEach(function(b) { if (b && b.data) cols[b.prefix] = b.data; });
						var items = [];
						order.forEach(function(o) {
							var col = cols[o.prefix];
							var raw = col && col.icons && col.icons[o.name];
							if (!raw && col && col.aliases && col.aliases[o.name] && col.icons) {
								var al = col.aliases[o.name], parent = al && col.icons[al.parent];
								if (parent && parent.body) raw = { body: parent.body, width: al.width || parent.width, height: al.height || parent.height };
							}
							if (!raw || !raw.body) return;
							var san = zicons.sanitizeIconifyBody(raw.body, raw.width || col.width || 24, raw.height || col.height || 24, o.prefix);
							if (!san) return;
							items.push({ prefix: o.prefix, name: o.name, key: makeKey(o.prefix, o.name), label: fmtLabel(o.name), body: san.body, vb: san.vb, stroke: san.stroke });
						});
						renderOnlineItems(items, seq);
					});
				})
				.catch(function(err) {
					if ((err && err.name === 'AbortError') || seq !== self._iconSearchSeq) return;
					setOnlineStatus(Ltxt('离线或无法访问 Iconify，仅显示本地图标', 'Offline — showing local icons only'));
				});
		};
		var runOnlineSearch = function(rawQ, seq) {
			var onlineEl = dom.byId('zora-ipick-online');
			if (!onlineEl || seq !== self._iconSearchSeq) return;
			var apiQ = resolveOnlineQuery(rawQ);
			if (!apiQ || (/[\u4e00-\u9fff]/.test(apiQ) && !/[a-z0-9]/i.test(apiQ))) {
				setOnlineStatus(Ltxt('暂未收录该中文词，试试英文关键词（如 car / nas / tv / speaker）或点击上方快捷词', 'Try an English keyword (e.g. car, nas, tv, speaker) or tap a quick tag above'));
				return;
			}
			// Primary: router-side proxy RPC (works reliably on mobile 5G / China / Safari)
			if (typeof zrpc.callIconSearch === 'function' && (!zrpc.hasZoraCore || zrpc.hasZoraCore())) {
				zrpc.callIconSearch(apiQ, '24').then(function(res) {
					if (seq !== self._iconSearchSeq) return;
					if (res && res.success === true && Array.isArray(res.icons)) {
						var items = [];
						res.icons.forEach(function(it) {
							if (!it || !it.prefix || !it.name || !it.body) return;
							var san = zicons.sanitizeIconifyBody(it.body, it.width || 24, it.height || 24, it.prefix);
							if (!san) return;
							items.push({ prefix: it.prefix, name: it.name, key: makeKey(it.prefix, it.name), label: fmtLabel(it.name), body: san.body, vb: san.vb, stroke: san.stroke });
						});
						renderOnlineItems(items, seq);
						return;
					}
					runBrowserFallback(apiQ, seq);
				}).catch(function() {
					if (seq !== self._iconSearchSeq) return;
					runBrowserFallback(apiQ, seq);
				});
				return;
			}
			runBrowserFallback(apiQ, seq);
		};
		var syncQuickActive = function(qStr) {
			var ql = String(qStr || '').trim().toLowerCase();
			picker.querySelectorAll('.zora-ipick-chip').forEach(function(ch) {
				ch.classList.toggle('is-active', !!ql && (ch.getAttribute('data-quick-q') || '').toLowerCase() === ql);
			});
		};
		var triggerSearch = function(rawVal, immediate) {
			var rawQ = String(rawVal || '').trim();
			abortSearch();
			syncQuickActive(rawQ);
			var seq = ++self._iconSearchSeq;
			self._onlineIconList = [];
			if (!rawQ) {
				if (bodyEl) bodyEl.innerHTML = buildDefaultBody();
				return;
			}
			var qLower = rawQ.toLowerCase();
			var enLower = (typeof zicons.translateIconQuery === 'function' ? zicons.translateIconQuery(rawQ) : rawQ).toLowerCase();
			var matches = [], seen = {};
			var pushIfMatch = function(it) {
				if (!it || seen[it.key]) return;
				var hay = (String(it.key || '') + ' ' + String(it.label || '')).toLowerCase();
				if (hay.indexOf(qLower) !== -1 || (enLower && hay.indexOf(enLower) !== -1)) { seen[it.key] = 1; matches.push(it); }
			};
			((typeof zicons.listCustomIcons === 'function') ? zicons.listCustomIcons() : []).forEach(pushIfMatch);
			zicons.listDeviceIcons().forEach(function(g) { g.items.forEach(pushIfMatch); });
			var h = '';
			if (matches.length > 0) {
				h += hRow('zora-ipick-sec', [
					'<div class="zora-ipick-sec-title">' + esc(Ltxt('本地匹配', 'Local Matches')) + '</div>',
					hRow('zora-ipick-grid', matches.map(renderLocalTile))
				]);
			}
			h += '<div id="zora-ipick-online" class="zora-ipick-sec">' +
				onlineSecTitle +
				'<div class="zora-ipick-status">' + esc(Ltxt('正在搜索在线图标...', 'Searching online icons...')) + '</div>' +
			'</div>';
			if (bodyEl) bodyEl.innerHTML = h;
			if (immediate || !resolveOnlineQuery(rawQ)) runOnlineSearch(rawQ, seq);
			else self._iconSearchTimer = setTimeout(function() { self._iconSearchTimer = null; runOnlineSearch(rawQ, seq); }, 350);
		};

		if (searchEl) {
			var isComposing = false;
			searchEl.addEventListener('click', function(ev) { ev.stopPropagation(); });
			searchEl.addEventListener('compositionstart', function() { isComposing = true; });
			searchEl.addEventListener('compositionend', function() { isComposing = false; triggerSearch(searchEl.value, false); });
			searchEl.addEventListener('input', function() { if (!isComposing) triggerSearch(searchEl.value, false); });
		}

		picker.querySelectorAll('.zora-ipick-chip').forEach(function(ch) {
			ch.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var q = ch.getAttribute('data-quick-q') || '';
				if (!q) return;
				if (searchEl) searchEl.value = q;
				triggerSearch(q, true);
			});
		});

		picker.querySelectorAll('.zora-ipick-swatch').forEach(function(sw) {
			sw.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var hex = sw.getAttribute('data-ico-color') || swatches[0];
				self._iconPickColor = hex;
				picker.querySelectorAll('.zora-ipick-swatch').forEach(function(el) { el.classList.toggle('is-active', el === sw); });
				if (bodyEl) bodyEl.querySelectorAll('[data-online-idx] .zora-ico-badge').forEach(function(b) { b.style.setProperty('--zico-bg', hex); });
			});
		});

		if (bodyEl) {
			bodyEl.addEventListener('click', function(ev) {
				var localTile = ev.target && ev.target.closest ? ev.target.closest('[data-ico-key]') : null;
				if (localTile && bodyEl.contains(localTile)) {
					ev.stopPropagation();
					self.applyDeviceIcon(mac, localTile.getAttribute('data-ico-key') || '');
					return;
				}
				var onlineTile = ev.target && ev.target.closest ? ev.target.closest('[data-online-idx]') : null;
				if (onlineTile && bodyEl.contains(onlineTile)) {
					ev.stopPropagation();
					var idx = Number(onlineTile.getAttribute('data-online-idx'));
					var item = self._onlineIconList && self._onlineIconList[idx];
					if (!item) return;
					var bg = self._iconPickColor || swatches[0];
					var entry = { label: item.label, bg: bg, stroke: item.stroke, body: item.body, vb: item.vb };
					zicons.registerCustomIcon(item.key, entry);
					var prevIcon = self._setLocalDeviceIcon(mac, item.key);
					self.closeIconPicker();
					self._rerenderDeviceIconSurfaces();
					zrpc.callCustomIconSet(item.key, item.label, bg, entry.stroke ? '1' : '0', entry.body, entry.vb).then(function() {
						self.applyDeviceIcon(mac, item.key, prevIcon);
					}).catch(function(err) {
						self._setLocalDeviceIcon(mac, prevIcon);
						self._rerenderDeviceIconSurfaces();
						toast(Ltxt('图标保存失败: ', 'Icon update failed: ') + (err && err.message ? err.message : ''), 'danger');
					});
				}
			});
		}

		this._iconPickerOutHandler = function(ev) { if (!picker.contains(ev.target) && !btn.contains(ev.target)) self.closeIconPicker(); };
		this._iconPickerEscHandler = function(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); self.closeIconPicker(); btn.focus(); } };
		document.addEventListener('click', this._iconPickerOutHandler, true);
		document.addEventListener('keydown', this._iconPickerEscHandler, true);
	},

	_setLocalDeviceIcon: function(mac, key) {
		var ml = String(mac || '').toLowerCase(), prev = '', found = false;
		if (!ml) return '';
		if (!Array.isArray(this.devInv)) this.devInv = [];
		for (var i = 0; i < this.devInv.length; i++) {
			var item = this.devInv[i];
			if (item && item.mac && String(item.mac).toLowerCase() === ml) { prev = item.icon || ''; item.icon = key; found = true; }
		}
		if (!found) {
			var base = this._activeInspDev || {};
			this.devInv.push({ mac: ml, ip: base.ip || this.activeDrawerIp || '', host: base.rawHost || base.host || base.name || '', vendor: base.vendor || '', device_type: base.device_type || '', icon: key });
		}
		asArr(this.trafficClients && this.trafficClients.devices).forEach(function(td) { if (td && td.mac && String(td.mac).toLowerCase() === ml) td.icon = key; });
		if (this._activeInspDev && String(this._activeInspDev.mac || '').toLowerCase() === ml) this._activeInspDev.icon = key;
		this.rebuildDevInvIndex();
		return prev;
	},

	_rerenderDeviceIconSurfaces: function() {
		var top = this._currentInspEntry();
		if (top && top.kind === 'device' && (this.activeDrawerIp || this.activeDrawerMac)) {
			var curDev = this.findDevice(this.activeDrawerIp, this.activeDrawerMac, this._activeInspDev);
			if (curDev) this.renderInspectorIconBtn(curDev);
		}
		if (this.isWidgetVisible('clients')) this.updateClientsWidget(false);
		if (this.isWidgetVisible('device_timeline') && this.zdevtimeline) this.zdevtimeline.render();
		if (this.isWidgetVisible('apps')) this.updateAppsCard();
		if (this.isWidgetVisible('live_flows') && this.zwidgets && typeof this.zwidgets.refreshLiveFlows === 'function') this.zwidgets.refreshLiveFlows(true);
	},

	applyDeviceIcon: function(mac, key, prevOverride) {
		var self = this, prevIcon = this._setLocalDeviceIcon(mac, key);
		if (arguments.length >= 3) prevIcon = prevOverride;
		this.closeIconPicker(); this._rerenderDeviceIconSurfaces();
		zrpc.callDeviceIconSet(mac, key).then(function(res) {
			var confirmed = (res && typeof res.icon === 'string') ? res.icon : key;
			if (confirmed !== key) { self._setLocalDeviceIcon(mac, confirmed); self._rerenderDeviceIconSurfaces(); }
			toast(T('icon.saved'), 'ok');
		}).catch(function(err) {
			self._setLocalDeviceIcon(mac, prevIcon); self._rerenderDeviceIconSurfaces();
			toast(Ltxt('图标保存失败: ', 'Icon update failed: ') + (err && err.message ? err.message : ''), 'danger');
		});
	}
});
