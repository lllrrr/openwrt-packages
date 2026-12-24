	function toList(value) {
		if (!value) return [];
		if (Array.isArray(value)) return value;
		var out = [];
		if (typeof value === 'object') {
			for (var k in value) {
				if (Object.prototype.hasOwnProperty.call(value, k)) out.push(value[k]);
			}
		}
		return out;
	}

	// 总开关关闭时，其余功能开关置灰且不可点，避免误以为单项仍在生效
	function applyFilterMasterLock() {
		var master = $('agh-filter-enabled');
		var on = !master || master.checked;
		['agh-filter-adult', 'agh-filter-parental', 'agh-filter-safesearch', 'agh-filter-safebrowsing']
			.forEach(function (id) {
				var el = $(id);
				if (!el) return;
				el.disabled = !on;
				// 开关容器可能是普通字段，也可能是独立磁贴，两种都要能取到
				var box = el.closest ? el.closest('.agh-field, .agh-switch-tile') : null;
				if (box) box.classList.toggle('is-locked', !on);
			});
	}

	function setFilterFlags(d) {
		var map = {
			filtering_enabled: 'agh-filter-enabled',
			parental: 'agh-filter-parental',
			safesearch: 'agh-filter-safesearch',
			safebrowsing: 'agh-filter-safebrowsing'
		};
		for (var k in map) {
			if (!Object.prototype.hasOwnProperty.call(map, k)) continue;
			var el = $(map[k]);
			if (el) el.checked = !!d[k];
		}
		var rules = $('agh-filter-rules');
		// 用户正在编辑自定义规则时，刷新订阅列表不要覆盖文本域
		if (rules && !state.rulesDirty) rules.value = toList(d.user_rules).join('\n');

		// 成人内容拦截开关以 NSFW 订阅（含旧地址）是否存在且启用为准
		var adultEl = $('agh-filter-adult');
		if (adultEl) {
			var nsfw = findAdultFilter(d.filters);
			adultEl.checked = !!(nsfw && nsfw.enabled);
			// 已启用的旧地址在本页首次检测到时迁移一次到 CDN，其余情况交给用户开关
			if (nsfw && nsfw.enabled && nsfw.url !== ADULT_FILTER_URL && !state.adultMigrated) {
				state.adultMigrated = true;
				toggleAdultFilter(true);
			}
		}

		// DoH 开关以 user_rules 里是否已含全部 9 条规则为准
		var dohEl = $('agh-filter-doh');
		if (dohEl) {
			var userRules = toList(d.user_rules).map(function (x) { return String(x).trim(); });
			var hit = 0;
			for (var j = 0; j < DOH_RULES.length; j++) {
				if (userRules.indexOf(DOH_RULES[j]) >= 0) hit++;
			}
			dohEl.checked = hit === DOH_RULES.length;
		}
		applyFilterMasterLock();
		updateSwitchStates();
	}

	// 成人内容拦截：启用时写入 CDN 订阅，旧地址（raw / 上游 HaGeZi）自动迁移，避免重复列表
	async function toggleAdultFilter(on) {
		var found = findAdultFilter(state.filters);
		if (!on) {
			if (!found) return true;
			return filtersAction({ action: 'remove', url: found.url, whitelist: '0' });
		}
		if (found && found.url === ADULT_FILTER_URL) {
			if (found.enabled) return;
			return filtersAction({
				action: 'toggle',
				url: ADULT_FILTER_URL,
				name: found.name || ADULT_FILTER_NAME,
				whitelist: '0',
				enabled: '1'
			});
		}
		// 旧地址先移除，再按 CDN 地址重新添加；分两步是因为 AGH 的 set_url 不支持改地址
		if (found) {
			var ok = await filtersAction({ action: 'remove', url: found.url, whitelist: '0' });
			if (!ok) return;
		}
		return filtersAction({
			action: 'add',
			name: ADULT_FILTER_NAME,
			url: ADULT_FILTER_URL,
			whitelist: '0'
		});
	}

	// 开关 DoH 拦截：在自定义规则里增删 9 条，复用现有的规则保存接口
	function toggleDohBlock(on) {
		var ta = $('agh-filter-rules');
		var lines = ta ? ta.value.split('\n') : [];
		var out = [];
		var seen = {};
		for (var i = 0; i < lines.length; i++) {
			var s = lines[i].trim();
			if (!s) continue;
			// 裸域名与 ||domain^ 等价，统一清理后按开关状态重建
			if (DOH_RULES.indexOf(s) >= 0 || DOH_DOMAINS.indexOf(s) >= 0) continue;
			if (!seen[s]) {
				seen[s] = 1;
				out.push(s);
			}
		}
		if (on) {
			for (var k = 0; k < DOH_RULES.length; k++) out.push(DOH_RULES[k]);
		}
		if (ta) ta.value = out.join('\n');
		state.rulesDirty = false;
		return filtersAction({ action: 'rules', rules: out.join('\n') });
	}

	// 按已启用的预置列表（地址里的档位目录）标记当前档位，选中档位高亮、其余保持浅色
	function markMemoryTier(filters, data) {
		var used = {};
		toList(filters).forEach(function (f) {
			if (!f || !f.enabled) return;
			var m = String(f.url || '').match(/\/(512|1024|2048)\/[^/]+\.txt(?:\?|$)/);
			if (m) used[m[1]] = (used[m[1]] || 0) + 1;
		});
		var best = '';
		var total = 0;
		for (var t in used) {
			total += used[t];
			if (used[t] > (used[best] || 0)) best = t;
		}
		var wrap = $('agh-memory-trim');
		if (wrap) {
			Array.prototype.slice.call(wrap.querySelectorAll('button')).forEach(function (b) {
				b.classList.toggle('is-active', b.getAttribute('data-tier') === best);
			});
			renderMemoryDrift(best, data);
		}
		renderMemoryLow(total, data);
	}

	// 内存档位漂移提示：设备内存变了（换机、扩容、恢复备份到别的设备）之后
	// 当前订阅档位可能不再合适，这里只提示，切换动作仍由用户确认。
	function renderMemoryDrift(best, data) {
		var box = $('agh-memory-drift');
		if (!box) return;
		var tier = data && data.mem_tier;
		// 自定义规则模式下没有预置档位，档位漂移提示无意义
		if (state.rulesMode === 'custom' || !best || !tier || best === tier) {
			box.hidden = true;
			box.innerHTML = '';
			return;
		}
		var label = function (v) {
			return v === '512' ? '512MB' : (v === '1024' ? '1GB' : '2GB 及以上');
		};
		var mem = data.mem_total_mb ? ('约 ' + Math.round(data.mem_total_mb / 1024 * 10) / 10 + 'GB') : '';
		box.hidden = false;
		box.innerHTML = '';
		var text = document.createElement('span');
		text.textContent = '当前订阅为 ' + label(best) + ' 档，设备内存' + (mem ? ' ' + mem + ' ' : '') +
			'建议用 ' + label(tier) + ' 档。';
		var btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'agh-btn agh-btn-secondary agh-small-btn';
		btn.textContent = '切换到 ' + label(tier);
		btn.onclick = function () {
			var target = $('agh-memory-trim');
			var hit = null;
			if (target) {
				Array.prototype.slice.call(target.querySelectorAll('button')).forEach(function (b) {
					if (b.getAttribute('data-tier') === tier) hit = b;
				});
			}
			if (hit) hit.click();
		};
		box.appendChild(text);
		box.appendChild(btn);
	}

	// 内存偏小：首次只写入精简档，提示用户可手动切换档位补充列表；
	// 用户已经手动补到 3 个以上列表时不再提示，避免反复打扰
	function renderMemoryLow(presetCount, data) {
		var box = $('agh-memory-low');
		if (!box) return;
		if (!(data && data.mem_low) || presetCount > 2 || state.rulesMode === 'custom') {
			box.hidden = true;
			box.textContent = '';
			return;
		}
		box.hidden = false;
		box.textContent = '设备内存偏小，预置列表只写入安全防护与跟踪统计 2 个；' +
			'需要更强拦截可手动切换到 512MB 档，但会明显占用可用内存。';
	}

	async function loadFilters(silent) {
		var msg = $('agh-filters-msg');
		var list = $('agh-filter-list');
		if (!silent && list && !list.querySelector('.agh-rule')) list.innerHTML = '<div class="agh-empty">读取中...</div>';
		try {
			var d = await apiGet(U.filters);
			if (!d.ok) throw new Error(d.error || '读取失败');
			state.filters = toList(d.filters);
			state.rulesMode = d.rules_mode === 'custom' ? 'custom' : 'preset';
			setFilterFlags(d);
			markMemoryTier(d.filters, d);
			renderFilters(d);
			state.presetSource = d.preset_source || 'auto';
			// 已下线的下载源回落到默认值，避免下拉框显示空白
			if (state.presetSource !== 'auto' && state.presetSource !== 'jsdelivr' && state.presetSource !== 'github') state.presetSource = 'auto';
			state.presetSourceActive = d.preset_source_active || '';
			renderRulesMode(state.rulesMode);
			var trimBox = document.querySelector('.agh-memory-trim');
			// 数据与模式都渲染完再显示档位行，避免自定义模式下预置档位条闪现
			if (trimBox) trimBox.classList.remove('is-loading');
			var srcSel = $('agh-preset-source');
			if (srcSel) {
				srcSel.value = state.presetSource;
				// 自动选源时把实际命中的地址放进悬浮提示，方便排查走的是哪个源
				if (state.presetSource === 'auto' && state.presetSourceActive) {
					srcSel.title = '自动选择，当前走 ' + state.presetSourceActive.replace(/^https?:\/\//, '');
				} else {
					srcSel.title = '预置订阅从哪个源下载；自动会先测速再挑可用源，切换后已有列表会自动改到新源';
				}
			}
			var intervalSel = $('agh-filter-interval');
			if (intervalSel && d.interval) intervalSel.value = String(d.interval);
			// 静默刷新（失败后回读状态）不能清掉刚显示的错误提示
			if (!silent) setMsg(msg, '', '');
		} catch (err) {
			var trimBoxErr = document.querySelector('.agh-memory-trim');
			if (trimBoxErr) trimBoxErr.classList.remove('is-loading');
			if (silent) return;
			handleApiError(err, msg);
			if (list) list.innerHTML = '<div class="agh-empty">读取失败</div>';
		}
	}

	// 开关与订阅已拆成两张卡片，提示信息跟随操作类型落到各自的卡片头
	function filterMsgEl(action) {
		return $(action === 'feature' ? 'agh-switch-msg' : 'agh-filters-msg');
	}

	async function filtersAction(data) {
		var msg = filterMsgEl(data && data.action);
		try {
			await apiPost(U.filtersSave, data);
			showToast('已生效', 'ok');
			await loadFilters();
			return true;
		} catch (err) {
			handleApiError(err, msg);
			// 操作失败时按服务端真实状态复位开关与列表，避免滑块显示与实际不一致
			await loadFilters(true);
			return false;
		}
	}

	function bindFilterSwitch(id, feature) {
		var el = $(id);
		if (!el) return;
		el.onchange = function () {
			if (id === 'agh-filter-enabled') applyFilterMasterLock();
			filtersAction({ action: 'feature', feature: feature, value: el.checked ? '1' : '0' });
		};
	}

	// 成人内容拦截与家长控制功能重叠，开启其中一个时自动关闭另一个
	function bindParentalSwitch() {
		var el = $('agh-filter-parental');
		if (!el) return;
		el.onchange = async function () {
			var adult = $('agh-filter-adult');
			var adultWasOn = !!(adult && adult.checked);
			if (el.checked && adultWasOn) {
				if (adult) adult.checked = false;
				var ok = await toggleAdultFilter(false);
				if (!ok) {
					el.checked = false;
					return;
				}
			}
			filtersAction({ action: 'feature', feature: 'parental', value: el.checked ? '1' : '0' });
		};
	}

	// 档位切换与订阅更新都会改动 AGH 的过滤列表，必须互斥，
	// 否则 AGH 可能返回「filters are being updated」之类的冲突错误。
	function setFilterBusy(value) {
		state.filterBusy = value;
		var trim = $('agh-memory-trim');
		if (trim) {
			Array.prototype.slice.call(trim.querySelectorAll('button')).forEach(function (b) {
				b.disabled = value;
			});
		}
		var srcSel = $('agh-preset-source');
		if (srcSel) srcSel.disabled = value;
		var refreshBtn = $('agh-filter-refresh');
		if (refreshBtn) refreshBtn.disabled = value;
		var intervalSel = $('agh-filter-interval');
		if (intervalSel) intervalSel.disabled = value;
		var modeBtn = $('agh-rules-mode-btn');
		if (modeBtn) modeBtn.disabled = value;
	}

	// 按设备内存切换预置规则档位
	function bindMemoryTrim() {
		var wrap = $('agh-memory-trim');
		if (!wrap) return;
		var msg = $('agh-memory-trim-msg');
		Array.prototype.slice.call(wrap.querySelectorAll('button')).forEach(function (btn) {
			btn.onclick = async function () {
				if (state.filterBusy) return;
				var tier = btn.getAttribute('data-tier');
				var label = tier === '512' ? '512MB' : (tier === '1024' ? '1GB' : '2GB 及以上');
				if (!(await aghConfirm('切换到 ' + label + ' 规则档位？会移除其它档位的预置列表。'))) return;
				Array.prototype.slice.call(wrap.querySelectorAll('button')).forEach(function (b) {
					b.classList.toggle('is-active', b === btn);
				});
				setFilterBusy(true);
				if (msg) msg.textContent = '正在切换...';
				try {
					var d = await apiPost(U.filtersSave, { action: 'trim', tier: tier });
					var text = label + '：已订阅 ' + (d.kept || 0) + ' 个列表，变更 ' + (d.changed || 0) + ' 项';
					var skipped = toList(d.skipped).length;
					if (skipped) text += '，跳过 ' + skipped + ' 个不可用列表';
					if (msg) msg.textContent = text;
					showToast('已切换档位', 'ok');
					await loadFilters();
				} catch (err) {
					if (msg) msg.textContent = '';
					handleApiError(err, msg);
					await loadFilters(true);
				} finally {
					setFilterBusy(false);
				}
			};
		});
	}

	// 自定义规则模式：隐藏预置档位条与下载源，提示当前由用户自行维护订阅，
	// 并提供切回预置档位的入口（只改模式标记，不自动补列表）
	function renderRulesMode(mode) {
		var custom = mode === 'custom';
		var presetBox = $('agh-preset-only');
		if (presetBox) presetBox.hidden = custom;
		var btn = $('agh-rules-mode-btn');
		if (btn) btn.textContent = custom ? '切回预置档位' : '使用自定义规则';
		var note = $('agh-rules-mode-note');
		if (!note) return;
		note.hidden = !custom;
		note.textContent = custom ? '自定义规则模式（自动更新仍生效）' : '';
	}

	// 切换规则模式：切到自定义会删除全部预置档位列表，删除前二次确认
	function bindRulesMode() {
		var btn = $('agh-rules-mode-btn');
		if (!btn) return;
		btn.onclick = async function () {
			if (state.filterBusy) return;
			var toCustom = state.rulesMode !== 'custom';
			var msg = $('agh-filters-msg');
			if (toCustom) {
				var ok = await aghConfirm('切换到自定义规则会立即删除全部预置档位列表（含预置白名单），' +
					'删除后不会自动恢复；你自己添加的订阅不受影响。确定切换？');
				if (!ok) return;
			}
			setFilterBusy(true);
			if (msg) msg.textContent = toCustom ? '正在删除预置规则...' : '正在切换...';
			try {
				var d = await apiPost(U.filtersSave, { action: toCustom ? 'custom_mode' : 'preset_mode' });
				var text = toCustom
					? ('已切换为自定义规则，移除 ' + (d.removed || 0) + ' 个预置列表')
					: '已切回预置档位，请选择需要的档位';
				if (msg) msg.textContent = text;
				showToast(text, 'ok');
				await loadFilters();
			} catch (err) {
				if (msg) msg.textContent = '';
				handleApiError(err, msg);
				await loadFilters(true);
			} finally {
				setFilterBusy(false);
			}
		};
	}

	// 切换预置订阅下载源：保存后把已有内置列表改到新源
	function bindPresetSource() {
		var sel = $('agh-preset-source');
		if (!sel) return;
		sel.onchange = async function () {
			if (state.filterBusy) {
				sel.value = state.presetSource || 'auto';
				return;
			}
			var msg = $('agh-filters-msg');
			var prev = state.presetSource || 'auto';
			var val = sel.value;
			setFilterBusy(true);
			if (msg) msg.textContent = val === 'auto' ? '正在测速并切换下载源...' : '正在切换下载源...';
			try {
				var d = await apiPost(U.filtersSave, { action: 'preset_source', source: val });
				state.presetSource = val;
				var failedCount = Array.isArray(d.failed)
					? d.failed.length
					: (d.failed ? Object.keys(d.failed).length : 0);
				var text = '下载源已切换，迁移 ' + (d.migrated || 0) + ' 个列表';
				if (failedCount) text += '，失败 ' + failedCount + ' 个';
				if (msg) msg.textContent = text;
				showToast(text, 'ok');
				await loadFilters(true);
			} catch (err) {
				sel.value = prev;
				if (msg) msg.textContent = '';
				handleApiError(err, msg);
				await loadFilters(true);
			} finally {
				setFilterBusy(false);
			}
		};
	}

	// 订阅自动更新间隔：改完立即写回 AGH 的 filtering/config
	function bindFilterInterval() {
		var sel = $('agh-filter-interval');
		if (!sel) return;
		sel.onchange = async function () {
			var msg = $('agh-filter-interval-msg');
			var val = sel.value;
			try {
				await apiPost(U.filtersSave, { action: 'interval', interval: val });
				if (msg) msg.textContent = '已改为每 ' + val + ' 小时更新';
				showToast('自动更新间隔已生效', 'ok');
			} catch (err) {
				// 失败时回读服务端真实值，避免下拉框与实际不一致
				handleApiError(err, msg);
				await loadFilters(true);
			}
		};
	}

	// 手动更新订阅规则：让 AGH 立即重新下载所有已启用的列表
	function bindFilterRefresh() {
		var btn = $('agh-filter-refresh');
		if (!btn) return;
		btn.onclick = async function () {
			if (state.filterBusy) return;
			var msg = $('agh-filters-msg');
			setFilterBusy(true);
			btn.textContent = '更新中...';
			if (msg) msg.textContent = '正在更新订阅规则...';
			try {
				var d = await apiPost(U.filtersSave, { action: 'refresh' });
				var text = (typeof d.updated === 'number')
					? ('规则已更新，刷新 ' + d.updated + ' 个列表')
					: '规则已更新';
				if (msg) msg.textContent = text;
				showToast(text, 'ok');
				await loadFilters(true);
			} catch (err) {
				if (msg) msg.textContent = '';
				handleApiError(err, msg);
				await loadFilters(true);
			} finally {
				btn.textContent = '更新规则';
				setFilterBusy(false);
			}
		};
	}

	// 相对时间要随时间推进，页面停留时每分钟按现有数据重算一次
	setInterval(function () {
		if (document.hidden) return;
		if (!state.filters || !state.filters.length) return;
		var list = $('agh-filter-list');
		if (list && list.querySelector('.agh-rule')) renderFilters({ filters: state.filters });
	}, 60000);

