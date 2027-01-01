'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.overview.format as F';

var esc = dom.esc, cancelAllTweens = dom.cancelAllTweens, hRow = dom.row;
var toast = zrpc.toast;
var T = F.T, Ltxt = F.Ltxt, Tf = F.Tf, getDepApi = F.getDepApi;
var hBtn = F.hBtn, makeIconBtn = F.makeIconBtn, SVG_BENTO_GRID = F.SVG_BENTO_GRID;

return baseclass.extend({
	buildEditToolbar: function() {
		var self = this;
		this.editToolbarEl.innerHTML =
			hRow('bento-edit-tb-left', ['<span class="bento-edit-spark">' + SVG_BENTO_GRID + '</span>', '<div><div class="bento-edit-tb-title">' + esc(T('studio.editing_title')) + '</div><div class="bento-edit-tb-sub">' + esc(T('studio.editing_sub')) + '</div></div>']) +
			hRow('bento-edit-tb-actions', [
				hBtn('btn-tactile is-primary', esc(Ltxt('添加模块', 'Add Widget')), { id: 'zora-bento-add-btn' }),
				hBtn('btn-ghost is-danger-txt', esc(T('studio.reset_layout')), { id: 'zora-bento-reset-btn' }),
				hBtn('btn-tactile is-primary', esc(T('studio.done_editing')), { id: 'zora-bento-done-btn' })
			]);
		this.editToolbarEl.querySelector('#zora-bento-add-btn').addEventListener('click', function() { self.openWidgetDrawer(); });
		this.editToolbarEl.querySelector('#zora-bento-reset-btn').addEventListener('click', function() {
			self.layout = zrpc.resetBentoLayout(); self.bentoLayout = self.layout;
			self.rebuildBentoGrid();
			self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); });
			toast(Ltxt('已恢复默认 12 列平衡布局', 'Default layout restored'), 'ok');
		});
		this.editToolbarEl.querySelector('#zora-bento-done-btn').addEventListener('click', function() {
			zrpc.saveBentoLayout(self.layout, false, true); self.setEditMode(false);
			toast(Ltxt('布局已保存', 'Layout saved'), 'ok');
		});
	},

	setEditMode: function(on, silent) {
		this.editMode = !!on && (this.surface === 'dashboard');
		if (this.editToolbarEl) this.editToolbarEl.hidden = !this.editMode;
		if (this.gridEl) {
			this.gridEl.classList.toggle('is-editing', this.editMode);
			var drag = this.editMode ? 'true' : 'false';
			this.gridEl.querySelectorAll('.bento-card[data-widget-id]').forEach(function(card) { card.setAttribute('draggable', drag); });
		}
		if (!silent) {
			this.syncUrlHash();
			window.dispatchEvent(new CustomEvent('zora:bento-edit-state', { detail: { editing: this.editMode, surface: this.surface } }));
		}
	},

	disconnectCardObserver: function() {
		if (this._cardObserver) { try { this._cardObserver.disconnect(); } catch (e) {} this._cardObserver = null; }
	},

	setupCardObserver: function() {
		this.disconnectCardObserver();
		if (typeof IntersectionObserver !== 'function') return;
		this._cardObserver = new IntersectionObserver(function(entries) {
			for (var i = 0; i < entries.length; i++) {
				var entry = entries[i], card = entry.target, wasInView = card._zoraInView, nowInView = !!entry.isIntersecting;
				card._zoraInView = nowInView;
				card.classList.toggle('is-in-view', nowInView);
				if (nowInView && wasInView !== true) { try { card.dispatchEvent(new CustomEvent('zora:in-view')); } catch (e) {} }
			}
		}, { rootMargin: '80px 0px', threshold: 0.01 });
	},

	rebuildBentoGrid: function() {
		var self = this, metaMap = {};
		cancelAllTweens(this._tweens);
		this.setupCardObserver();
		this.gridEl.innerHTML = ''; this.cardEls = {};
		zrpc.getWidgetCatalog().forEach(function(w) { metaMap[w.id] = w; });
		this.layout.forEach(function(cfg) {
			if (cfg.visible === false || !metaMap[cfg.id]) return;
			var meta = metaMap[cfg.id];
			var card = E('article', {
				'class': 'bento-card bento-w-' + cfg.w + ' bento-h-' + cfg.h + ' bento-widget-' + cfg.id,
				'data-widget-id': cfg.id, 'data-w': String(cfg.w), 'data-h': String(cfg.h), 'draggable': self.editMode ? 'true' : 'false'
			});
			card.appendChild(self.buildEditStrip(cfg, meta));
			card.appendChild(self.buildWidgetShell(cfg, meta));
			card.appendChild(self.buildResizeHandle(cfg, card));
			self.bindCardDragEvents(card, cfg.id);
			self.cardEls[cfg.id] = card;
			self.gridEl.appendChild(card);
			if (self._cardObserver) { card._zoraObserved = true; self._cardObserver.observe(card); }
			else { card._zoraInView = true; card.classList.add('is-in-view'); }
		});
	},

	syncDynamicWidgets: function() {
		var self = this;
		if (!Array.isArray(this.layout)) this.layout = zrpc.loadBentoLayout();
		var catalog = zrpc.getWidgetCatalog();
		var byId = Object.create(null);
		this.layout.forEach(function(item) { if (item && item.id) byId[item.id] = item; });
		var added = [];
		catalog.forEach(function(meta) {
			if (!meta || !meta.id || byId[meta.id]) return;
			var saved = (typeof zrpc.getSavedWidgetPref === 'function') ? zrpc.getSavedWidgetPref(meta.id) : null;
			var cfg = saved
				? { id: meta.id, w: saved.w, h: saved.h, visible: saved.visible }
				: { id: meta.id, w: meta.defW, h: meta.defH, visible: meta.defVisible !== false };
			self.layout.push(cfg);
			byId[meta.id] = cfg;
			added.push({ cfg: cfg, meta: meta });
		});
		this.bentoLayout = this.layout;
		if (!added.length) return false;
		if (this.gridEl) {
			if (!this.cardEls) this.cardEls = {};
			added.forEach(function(pair) {
				var cfg = pair.cfg, meta = pair.meta;
				if (cfg.visible === false || self.cardEls[cfg.id]) return;
				var card = E('article', {
					'class': 'bento-card bento-w-' + cfg.w + ' bento-h-' + cfg.h + ' bento-widget-' + cfg.id,
					'data-widget-id': cfg.id, 'data-w': String(cfg.w), 'data-h': String(cfg.h), 'draggable': self.editMode ? 'true' : 'false'
				});
				card.appendChild(self.buildEditStrip(cfg, meta));
				card.appendChild(self.buildWidgetShell(cfg, meta));
				card.appendChild(self.buildResizeHandle(cfg, card));
				self.bindCardDragEvents(card, cfg.id);
				self.cardEls[cfg.id] = card;
				self.gridEl.appendChild(card);
				if (self._cardObserver) { card._zoraObserved = true; self._cardObserver.observe(card); }
				else { card._zoraInView = true; card.classList.add('is-in-view'); }
			});
		}
		if (this.widgetDrawerEl) {
			var titleEl = this.widgetDrawerEl.querySelector('.zora-overlay-title');
			if (titleEl) titleEl.textContent = T('studio.widget_library', { count: catalog.length });
			if (this.widgetDrawerEl.classList.contains('is-open')) this.renderWidgetDrawerList();
		}
		return true;
	},

	buildEditStrip: function(cfg, meta) {
		var self = this;
		var gripEl = E('span', { 'class': 'bento-drag-grip', 'title': Ltxt('拖拽交换卡片顺序', 'Drag to reorder'), 'aria-hidden': 'true' });
		gripEl.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';
		var wGroup = E('div', { 'class': 'bento-pill-group' }, [{ w: 4, lbl: '1/3' }, { w: 6, lbl: '1/2' }, { w: 8, lbl: '2/3' }, { w: 12, lbl: Ltxt('通栏', 'Full') }].map(function(o) {
			return E('button', { 'type': 'button', 'class': 'bento-edit-pill' + (cfg.w === o.w ? ' is-active' : ''), 'data-set-w': String(o.w), 'click': function(ev) { ev.stopPropagation(); self.updateCardSize(cfg.id, o.w, cfg.h, true); } }, o.lbl);
		}));
		var hGroup = E('div', { 'class': 'bento-pill-group' }, [1, 2, 3].map(function(hv) {
			return E('button', { 'type': 'button', 'class': 'bento-edit-pill' + (cfg.h === hv ? ' is-active' : ''), 'data-set-h': String(hv), 'click': function(ev) { ev.stopPropagation(); self.updateCardSize(cfg.id, cfg.w, hv, true); } }, hv + 'x');
		}));
		var ops = E('div', { 'class': 'bento-pill-group' }, [
			makeIconBtn('<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>', 'bento-edit-pill', Ltxt('上移', 'Move up'), function(ev) { ev.stopPropagation(); self.moveWidget(cfg.id, -1); }),
			makeIconBtn('<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>', 'bento-edit-pill', Ltxt('下移', 'Move down'), function(ev) { ev.stopPropagation(); self.moveWidget(cfg.id, 1); }),
			makeIconBtn('<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>', 'bento-edit-pill is-remove', Ltxt('隐藏此模块', 'Hide widget'), function(ev) { ev.stopPropagation(); self.toggleWidgetVisibility(cfg.id, false); })
		]);
		return E('div', { 'class': 'bento-edit-strip' }, [E('div', { 'class': 'bento-edit-strip-left' }, [gripEl, E('span', { 'class': 'bento-edit-name' }, meta.title)]), wGroup, hGroup, ops]);
	},

	buildResizeHandle: function(cfg, card) {
		var self = this;
		var handle = E('button', { 'type': 'button', 'class': 'bento-resize-handle', 'title': Ltxt('拖拽调整卡片宽度与高度', 'Drag to resize'), 'aria-label': Ltxt('拖拽调整尺寸', 'Resize') });
		handle.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7l10 10M17 9v8H9"/></svg>';
		handle.addEventListener('pointerdown', function(ev) {
			if (!self.editMode) return;
			ev.preventDefault(); ev.stopPropagation();
			card.setAttribute('draggable', 'false');
			try { handle.setPointerCapture(ev.pointerId); } catch (e) {}
			var gridRect = self.gridEl.getBoundingClientRect(), cardRect = card.getBoundingClientRect();
			var startX = ev.clientX, startY = ev.clientY, startW = cardRect.width, startH = cardRect.height;
			var cols = window.innerWidth <= 760 ? 1 : (window.innerWidth <= 960 ? 8 : 12);
			var colUnit = Math.max(40, (gridRect.width - 14 * (cols - 1)) / cols), rowUnit = 184;
			var hud = document.createElement('div');
			hud.className = 'bento-resize-hud mono';
			hud.textContent = Ltxt(cfg.w + '列 × ' + cfg.h + '行', cfg.w + 'c × ' + cfg.h + 'r');
			card.appendChild(hud); card.classList.add('is-resizing');
			var curW = cfg.w, curH = cfg.h, changed = false;
			var snapWidth = function(pxW) {
				var est = Math.max(1, Math.round((pxW + 14) / (colUnit + 14)));
				if (cols === 8) est = Math.round(est * 12 / 8);
				var ch = zrpc.VALID_WIDTHS, best = ch[0], bestD = Math.abs(est - best);
				for (var i = 1; i < ch.length; i++) { var d = Math.abs(est - ch[i]); if (d < bestD) { best = ch[i]; bestD = d; } }
				return best;
			};
			var onMove = function(me) {
				var nw = window.innerWidth <= 760 ? cfg.w : snapWidth(startW + me.clientX - startX);
				var nh = Math.max(1, Math.min(3, Math.round((startH + me.clientY - startY + 14) / (rowUnit + 14))));
				if (nw !== curW || nh !== curH) {
					curW = nw; curH = nh; changed = true;
					self.updateCardSize(cfg.id, nw, nh, false, true);
					hud.textContent = Ltxt(nw + '列 × ' + nh + '行', nw + 'c × ' + nh + 'r');
				}
			};
			var onUp = function() {
				try { handle.releasePointerCapture(ev.pointerId); } catch (e) {}
				handle.removeEventListener('pointermove', onMove); handle.removeEventListener('pointerup', onUp); handle.removeEventListener('pointercancel', onUp);
				if (hud.parentNode) hud.parentNode.removeChild(hud);
				card.classList.remove('is-resizing'); card.setAttribute('draggable', self.editMode ? 'true' : 'false');
				if (changed) { zrpc.saveBentoLayout(self.layout); self.updateWidget(cfg.id); }
			};
			handle.addEventListener('pointermove', onMove); handle.addEventListener('pointerup', onUp); handle.addEventListener('pointercancel', onUp);
		});
		return handle;
	},

	bindCardDragEvents: function(card, id) {
		var self = this;
		card.addEventListener('dragstart', function(ev) {
			if (!self.editMode) { ev.preventDefault(); return; }
			self.draggingWidgetId = id; card.classList.add('is-dragging');
			if (ev.dataTransfer) { ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', id); }
		});
		card.addEventListener('dragover', function(ev) { if (!self.editMode || !self.draggingWidgetId || self.draggingWidgetId === id) return; ev.preventDefault(); card.classList.add('is-drag-over'); });
		card.addEventListener('dragleave', function() { card.classList.remove('is-drag-over'); });
		card.addEventListener('drop', function(ev) {
			if (!self.editMode) return;
			ev.preventDefault(); card.classList.remove('is-drag-over');
			var srcId = self.draggingWidgetId || (ev.dataTransfer && ev.dataTransfer.getData('text/plain'));
			if (srcId && srcId !== id) self.swapWidgets(srcId, id);
		});
		card.addEventListener('dragend', function() {
			self.draggingWidgetId = null;
			self.gridEl.querySelectorAll('.bento-card').forEach(function(c) { c.classList.remove('is-dragging', 'is-drag-over'); });
		});
	},

	updateCardSize: function(id, w, h, persist, skipRender) {
		var cfg = this.getWidgetCfg(id);
		if (!cfg) return;
		var flip = (!skipRender && this.gridEl) ? zui.captureFlip(this.gridEl.children) : [];
		cfg.w = w; cfg.h = h;
		var card = this.cardEls && this.cardEls[id];
		if (card) {
			zrpc.VALID_WIDTHS.forEach(function(x) { card.classList.remove('bento-w-' + x); });
			zrpc.VALID_HEIGHTS.forEach(function(x) { card.classList.remove('bento-h-' + x); });
			card.classList.add('bento-w-' + w, 'bento-h-' + h);
			card.setAttribute('data-w', String(w)); card.setAttribute('data-h', String(h));
			card.querySelectorAll('[data-set-w]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-w')) === w); });
			card.querySelectorAll('[data-set-h]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-h')) === h); });
		}
		if (flip.length) zui.playFlip(flip, 300);
		if (persist) zrpc.saveBentoLayout(this.layout);
		if (!skipRender) this.updateWidget(id);
		if (window.ZoraShell && window.ZoraShell.syncScrollFades) requestAnimationFrame(function() { window.ZoraShell.syncScrollFades(); });
	},

	_reorderBentoDomWithFlip: function() {
		if (!this.gridEl) { this.rebuildBentoGrid(); this.updateAllWidgets(); return; }
		var flip = zui.captureFlip(this.gridEl.children);
		var allPresent = true;
		for (var i = 0; i < this.layout.length; i++) {
			var cfg = this.layout[i];
			if (cfg.visible === false) continue;
			if (!this.cardEls || !this.cardEls[cfg.id] || !this.cardEls[cfg.id].isConnected) { allPresent = false; break; }
		}
		if (!allPresent) { this.rebuildBentoGrid(); this.updateAllWidgets(); return; }
		for (var j = 0; j < this.layout.length; j++) {
			var c = this.layout[j];
			if (c.visible !== false && this.cardEls[c.id]) this.gridEl.appendChild(this.cardEls[c.id]);
		}
		zui.playFlip(flip, 300);
	},

	swapWidgets: function(idA, idB) {
		var iA = -1, iB = -1;
		for (var i = 0; i < this.layout.length; i++) { if (this.layout[i].id === idA) iA = i; if (this.layout[i].id === idB) iB = i; }
		if (iA < 0 || iB < 0) return;
		var tmp = this.layout[iA]; this.layout[iA] = this.layout[iB]; this.layout[iB] = tmp;
		zrpc.saveBentoLayout(this.layout); this._reorderBentoDomWithFlip();
	},

	moveWidget: function(id, dir) {
		var vis = [], pos = -1;
		for (var i = 0; i < this.layout.length; i++) if (this.layout[i].visible !== false) { if (this.layout[i].id === id) pos = vis.length; vis.push(i); }
		var tp = pos + dir;
		if (pos < 0 || tp < 0 || tp >= vis.length) return;
		var a = vis[pos], b = vis[tp], tmp = this.layout[a]; this.layout[a] = this.layout[b]; this.layout[b] = tmp;
		zrpc.saveBentoLayout(this.layout); this._reorderBentoDomWithFlip();
	},

	toggleWidgetVisibility: function(id, visible, silentUndo) {
		var cfg = this.getWidgetCfg(id);
		if (!cfg) return;
		var nextOn = !!visible, self = this;
		cfg.visible = nextOn;
		zrpc.saveBentoLayout(this.layout); this.rebuildBentoGrid();
		if (nextOn) this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); });
		else {
			this.updateAllWidgets();
			if (!silentUndo) {
				var meta = zrpc.getWidgetMeta(id);
				toast(Ltxt('已隐藏「' + ((meta && meta.title) || id) + '」卡片', 'Hidden "' + ((meta && meta.title) || id) + '" card'), 'info', {
					actionLabel: Ltxt('撤销', 'Undo'),
					onAction: function() { self.toggleWidgetVisibility(id, true, true); }
				});
			}
		}
		var box = dom.byId('zora-wdg-list'), row = box && box.querySelector('[data-wdg-id="' + id + '"]'), sw = row && row.querySelector('.zora-switch');
		if (row && sw) {
			sw.setAttribute('aria-checked', String(nextOn));
			var dis = (row._wdgCapOk === false && !nextOn);
			sw.disabled = dis; sw.title = dis ? (row._wdgCapReason || '') : '';
			row.classList.toggle('is-active', nextOn);
		}
	},

	mountWidgetDrawer: function() {
		var old = dom.byId('zora-widget-drawer');
		if (old) old.remove();
		var self = this, catalog = zrpc.getWidgetCatalog(), host = dom.byId('zora-overlays-root') || document.body;
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', 'id': 'zora-widget-drawer', 'aria-label': Ltxt('管理首页卡片', 'Manage Home Cards') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;' }, [
				E('div', { 'style': 'min-width:0;' }, [
					E('div', { 'class': 'zora-overlay-title' }, T('studio.widget_library', { count: catalog.length })),
					E('div', { 'class': 'zora-overlay-sub' }, Ltxt('切换卡片显示或隐藏，所有卡片均支持 4/6/8/12 列与 1/2/3 行自适应', 'Toggle widget visibility; cards adapt across 4/6/8/12 cols and 1/2/3 rows'))
				]),
				E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-shrink:0;' }, [
					E('button', { 'type': 'button', 'class': 'btn-ghost is-xs', 'id': 'zora-wdg-reprobe', 'data-zora-reprobe': '1', 'title': Ltxt('重新检测 QoSmate / 代理内核等插件状态', 'Re-detect installed plugins (QoSmate / Proxy)') }, Ltxt('重新检测', 'Re-detect')),
					E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-wdg-close', 'click': function() { self.closeWidgetDrawer(true); } }, T('common.close'))
				])
			]),
			E('div', { 'id': 'zora-wdg-list', 'class': 'switch-list zora-wdg-list' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeWidgetDrawer(true); });
		this.widgetDrawerEl = drawer;
	},

	openWidgetDrawer: function() {
		if (!this.widgetDrawerEl) return;
		var self = this;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(this.widgetDrawerEl, function() { self.closeWidgetDrawer(true); });
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		else {
			this.closeInspector(false); this.closeTrendDrawer(false); this.closeTimeSliceDrawer(false); this.closeRangePopover(false);
			if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
			if (this.zproxymap) this.zproxymap.closeOverlays(false);
		}
		this.renderWidgetDrawerList();
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.widgetDrawerEl.classList.add('is-open');
	},

	closeWidgetDrawer: function(alsoScrim) {
		if (this.widgetDrawerEl) this.widgetDrawerEl.classList.remove('is-open');
		if (alsoScrim) {
			var scrim = dom.byId('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	renderWidgetDrawerList: function() {
		var box = dom.byId('zora-wdg-list');
		if (!box) return;
		var self = this, caps = this.capabilities || {};
		var depApi = getDepApi(this);
		var normDep = function(key, raw, fallbackOk) {
			if (typeof raw === 'string') {
				var stStr = raw === 'running' ? 'ok' : raw;
				return { key: key, state: stStr || (fallbackOk ? 'ok' : 'missing'), reason: '' };
			}
			if (raw && typeof raw === 'object') {
				var st = raw.state || raw.status || '';
				if (!st) {
					if (raw.running || raw.ok === true) st = 'ok';
					else if (raw.readonly) st = 'readonly';
					else if (raw.installed) st = 'stopped';
					else st = 'missing';
				}
				if (st === 'running' || st === 'active') st = 'ok';
				return { key: key, state: st, reason: raw.reason || '' };
			}
			var depObj = caps.deps && caps.deps[key];
			if (depObj && typeof depObj === 'object') {
				if (depObj.running) return { key: key, state: 'ok', reason: depObj.reason || '' };
				if (depObj.readonly) return { key: key, state: 'readonly', reason: depObj.reason || '' };
				if (depObj.installed) return { key: key, state: 'stopped', reason: depObj.reason || '' };
				return { key: key, state: 'missing', reason: depObj.reason || '' };
			}
			return { key: key, state: fallbackOk ? 'ok' : 'missing', reason: '' };
		};
		var queryDep = function(key, fallbackOk) {
			var raw = (depApi && typeof depApi.getDepStatus === 'function') ? depApi.getDepStatus(key, caps) : null;
			return normDep(key, raw, fallbackOk);
		};
		box.innerHTML = '';
		var catalog = zrpc.getWidgetCatalog();
		if (this.widgetDrawerEl) {
			var dTitle = this.widgetDrawerEl.querySelector('.zora-overlay-title');
			if (dTitle) dTitle.textContent = T('studio.widget_library', { count: catalog.length });
		}
		catalog.forEach(function(meta) {
			var cfg = self.getWidgetCfg(meta.id) || { w: meta.defW, h: meta.defH, visible: meta.defVisible };
			var on = cfg.visible !== false, capOk = true, capReason = '', depInfo = null;
			if (meta.id === 'qos' || meta.requiresCap === 'qosmate') {
				if (caps.qos_active === true || caps.sqm === true) {
					capOk = true;
				} else {
					var qFallback = (typeof caps.qosmate === 'boolean') ? caps.qosmate : true;
					depInfo = queryDep('qosmate', qFallback);
					capOk = (depInfo.state === 'ok');
					if (!capOk) {
						capReason = depInfo.reason || (depInfo.state === 'stopped'
							? Ltxt('已安装 QoSmate 但服务未运行', 'QoSmate is installed but stopped')
							: Ltxt('未检测到 QoSmate 或 SQM 队列插件', 'Neither QoSmate nor SQM queue plugin detected'));
					}
				}
			} else if (meta.id === 'autodirect' || meta.requiresCap === 'proxy') {
				var pFallback = (typeof caps.proxy_active === 'boolean') ? caps.proxy_active : self.isHonkRunning();
				var proxyDep = queryDep('proxy', pFallback);
				if (proxyDep.state === 'missing' || proxyDep.state === 'stopped') {
					depInfo = proxyDep;
					capOk = false;
					capReason = proxyDep.reason || (proxyDep.state === 'stopped'
						? Ltxt('已安装代理内核但未运行', 'Proxy kernel installed but stopped')
						: Ltxt('未检测到 Honk / Mihomo / OpenClash / sing-box', 'No active proxy (Honk / Mihomo / OpenClash / sing-box)'));
				} else if (meta.id === 'autodirect') {
					var adFallback = (typeof caps.autodirect === 'boolean') ? caps.autodirect : true;
					var adDep = queryDep('autodirect', adFallback);
					if (adDep.state === 'missing' || adDep.state === 'stopped') {
						depInfo = adDep;
						capOk = false;
						capReason = adDep.reason || caps.autodirect_reason || Ltxt('AutoDirect 服务未就绪', 'AutoDirect service unavailable');
					}
				}
			}
			var disableEnable = (!capOk && !on);
			var metaChildren = [E('span', { 'class': 'z-tag is-mono' }, Ltxt(cfg.w + '列×' + cfg.h + '行', cfg.w + 'c×' + cfg.h + 'r'))];
			if (!capOk) {
				var isStopped = !!(depInfo && depInfo.state === 'stopped');
				var badgeTxt = isStopped
					? Tf('dep.status_stopped', null, '已安装 · 未运行', 'Installed · Stopped')
					: Tf('dep.status_missing', null, '未安装插件', 'Plugin Not Installed');
				metaChildren.push(E('span', { 'class': 'z-status ' + (isStopped ? 'is-warn' : 'is-muted'), 'title': capReason }, [
					E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }),
					E('span', {}, badgeTxt)
				]));
			}
			var swAttrs = {
				'type': 'button', 'class': 'zora-switch', 'role': 'switch', 'aria-checked': String(on), 'title': disableEnable ? capReason : '',
				'click': function(ev) {
					if (ev.currentTarget.disabled) return;
					var curCfg = self.getWidgetCfg(meta.id) || { visible: meta.defVisible }, nextOn = !(curCfg.visible !== false);
					if (!capOk && nextOn) return;
					self.toggleWidgetVisibility(meta.id, nextOn);
				}
			};
			if (disableEnable) swAttrs.disabled = 'disabled';
			var infoChildren = [
				E('div', { 'class': 'widget-drawer-title-line' }, [E('span', { 'class': 'switch-title' }, meta.title), E('span', { 'class': 'z-tag' }, meta.badge)]),
				E('div', { 'class': 'widget-drawer-meta-line' }, metaChildren),
				E('span', { 'class': 'switch-desc' }, !capOk ? (meta.desc + '（' + capReason + '）') : meta.desc)
			];
			if (depInfo && (depInfo.state === 'missing' || depInfo.state === 'stopped')) {
				var guideHtml = (depApi && typeof depApi.renderDepGuideHtml === 'function')
					? depApi.renderDepGuideHtml(depInfo.key, caps, { compact: true })
					: ('<div class="zora-dep-guide is-compact is-' + esc(depInfo.state) + '"><div class="zora-dep-desc">' + esc(capReason) + '</div></div>');
				if (guideHtml) {
					var detEl = E('details', { 'class': 'zora-wdg-dep-det' });
					detEl.innerHTML = '<summary><span>' + esc(Tf('dep.guide_toggle', null, '安装与启用指引', 'Setup Guide')) + '</span><span class="zora-wdg-dep-chev" aria-hidden="true">▸</span></summary><div class="zora-wdg-dep-body">' + guideHtml + '</div>';
					infoChildren.push(detEl);
				}
			}
			var row = E('div', { 'class': 'widget-drawer-row' + (on ? ' is-active' : '') + (!capOk ? ' is-cap-missing' : ''), 'data-wdg-id': meta.id }, [
				E('div', { 'class': 'switch-info' }, infoChildren),
				E('button', swAttrs)
			]);
			row._wdgCapOk = capOk; row._wdgCapReason = capReason;
			box.appendChild(row);
		});
		if (depApi && typeof depApi.bindDepGuideActions === 'function') depApi.bindDepGuideActions(box);
	}
});
