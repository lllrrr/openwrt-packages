	// 更新说明是 Release 正文的纯文本：只保留「更新内容」要点，安装命令等段落不在这里展示，
	// 需要时点「查看完整更新日志」即可，避免弹窗里出现一大段杂乱的脚本
	function renderPluginNotes(el, text) {
		var lines = String(text || '').replace(/\r/g, '').split('\n');
		var list = null;
		var skipping = false;
		var stopped = false;
		el.innerHTML = '';
		for (var i = 0; i < lines.length; i += 1) {
			var line = lines[i].trim();
			if (!line) { list = null; continue; }
			var ver = line.match(/^【(v[^】]+)】$/);
			if (ver) {
				skipping = false;
				list = null;
				var head = document.createElement('div');
				head.className = 'agh-notes-ver';
				head.textContent = ver[1];
				el.appendChild(head);
				continue;
			}
			if (/^更新内容$/.test(line)) { skipping = false; list = null; continue; }
			// 安装说明段落整段跳过（旧缓存里可能还带着），下一个版本标题会自动恢复
			if (/^安装/.test(line)) { skipping = true; stopped = true; list = null; continue; }
			if (skipping) continue;
			var item = line.match(/^[•·]\s*(.*)$/);
			if (item) {
				if (!list) {
					list = document.createElement('ul');
					list.className = 'agh-notes-list';
					el.appendChild(list);
				}
				var li = document.createElement('li');
				li.textContent = item[1];
				list.appendChild(li);
				continue;
			}
			list = null;
			var p = document.createElement('p');
			p.textContent = line;
			el.appendChild(p);
		}
		if (!el.childNodes.length) {
			el.textContent = stopped ? '该版本未提供单独的更新要点，请查看完整更新日志。' : '该版本未在 Release 中提供更新说明。';
		}
	}

	// ===== 插件在线更新 =====
	// 更新说明：仅当目标版本就是最新版时展示；选择旧版本（回退）时隐藏，避免把最新版说明误当成目标版本
	function syncPluginNotes() {
		var p = (state.status && state.status.plugin) || {};
		var latest = p.latest || state.pluginLatest || '';
		var notes = String(p.notes || '').trim();
		var select = $('agh-plugin-version-input');
		var target = (select && select.value) || latest;
		var otherVersion = !!(target && latest && target !== latest);
		var start = $('agh-plugin-update-start');
		if (start) start.textContent = (target && p.current && target === p.current) ? '强制更新' : '开始更新';

		var link = $('agh-plugin-update-notes-link');
		if (link) {
			if (state.pluginUrl) link.href = state.pluginUrl;
			link.hidden = !state.pluginUrl;
			link.textContent = (latest && !otherVersion) ? ('查看 v' + latest + ' 完整更新日志') : '查看完整更新日志';
		}

		var notesBox = $('agh-plugin-update-notes');
		var notesBody = $('agh-plugin-update-notes-body');
		var notesTitle = $('agh-plugin-update-notes-title');
		if (!notesBox || !notesBody) return;

		if (otherVersion) {
			notesBox.hidden = true;
			return;
		}
		notesBox.hidden = false;
		notesBox.classList.toggle('is-empty', !notes);
		var multi = (notes.match(/【v/g) || []).length > 1;
		if (notesTitle) {
			notesTitle.textContent = multi
				? ('升级到 v' + latest + ' 的更新内容')
				: (latest ? ('v' + latest + ' 更新内容') : '新版更新内容');
		}
		renderPluginNotes(notesBody, notes);
	}

	// 用 GitHub Releases 里的全部版本填充目标版本下拉框，标注当前版本与最新版本
	function fillPluginVersions(p) {
		var select = $('agh-plugin-version-input');
		if (!select) return;
		var list = String(p.versions || '').split(/\s+/).filter(Boolean);
		if (!list.length && p.latest) list = [p.latest];
		if (p.current && list.indexOf(p.current) < 0) list.push(p.current);

		select.innerHTML = '';
		list.forEach(function (v) {
			var opt = document.createElement('option');
			opt.value = v;
			var tag = '';
			if (v === p.latest) tag = '（最新）';
			if (v === p.current) tag = (tag ? '（最新·当前）' : '（当前）');
			opt.textContent = 'v' + v + tag;
			select.appendChild(opt);
		});
		// 默认选中最新版；若当前版本比列表里任何版本都新（开发版），选当前版本
		var def = p.latest || p.current || '';
		if (def) select.value = def;
	}

	function openPluginUpdateModal() {
		var p = (state.status && state.status.plugin) || {};
		if (!p.current && !p.latest) return;
		state.pluginLatest = p.latest || '';
		if (p.url) state.pluginUrl = p.url;
		var summary = $('agh-plugin-update-summary');
		if (summary) {
			summary.textContent = (p.update && p.latest)
				? '当前 v' + (p.current || '未知') + ' → 最新 v' + p.latest + '；也可从下拉框选择其它版本回退'
				: '当前 v' + (p.current || '未知') + '，已是最新版本；可强制更新当前版本，或从下拉框选择其它版本重装/回退';
		}
		fillPluginVersions(p);
		syncPluginNotes();
		var modal = $('agh-plugin-update-modal');
		if (modal) modal.hidden = false;
	}

	function closePluginUpdateModal() {
		var modal = $('agh-plugin-update-modal');
		if (modal) modal.hidden = true;
	}

	function showPluginDismiss(on) {
		var dismiss = $('agh-plugin-update-dismiss');
		if (dismiss) dismiss.hidden = !on;
	}

	function showPluginProgress() {
		var card = $('agh-plugin-progress-modal');
		if (card) card.hidden = false;
		showPluginDismiss(false);
	}

	function hidePluginProgress() {
		var card = $('agh-plugin-progress-modal');
		if (card) card.hidden = true;
	}

	// 仅在轮询结束或已显示关闭按钮时允许关闭，避免隐藏仍在进行的进度
	function closePluginProgress() {
		if (state.pluginTimer) return;
		var dismiss = $('agh-plugin-update-dismiss');
		if (dismiss && dismiss.hidden) return;
		hidePluginProgress();
	}

	function setPluginProgress(log, running, done) {
		var bar = $('agh-plugin-update-bar');
		if (bar) {
			var fill = bar.querySelector('i');
			var matches = String(log || '').match(/下载进度：\d+%/g);
			var pct = -1;
			if (matches && matches.length) {
				pct = parseInt(matches[matches.length - 1].replace(/[^0-9]/g, ''), 10);
			}
			if (done) {
				bar.classList.remove('is-indeterminate');
				if (fill) fill.style.width = '100%';
			} else if (running && pct >= 0) {
				bar.classList.remove('is-indeterminate');
				if (fill) fill.style.width = Math.max(2, Math.min(100, pct)) + '%';
			} else {
				bar.classList.add('is-indeterminate');
				if (fill) fill.style.width = '';
			}
		}

		var logEl = $('agh-plugin-update-log');
		if (logEl) {
			logEl.textContent = log || '';
			logEl.scrollTop = logEl.scrollHeight;
		}

		var phase = $('agh-plugin-update-phase');
		if (phase) {
			var lines = String(log || '').trim().split('\n');
			phase.textContent = done ? '完成' : (lines[lines.length - 1] || '准备中...');
		}
	}

	function pollPluginProgress() {
		state.pluginTimer = null;
		apiGet(U.pluginProgress).then(function (d) {
			showPluginProgress();
			setPluginProgress(d.log || '', !!d.running, typeof d.code === 'number' && d.code === 0);
			if (d.running) {
				state.pluginUpdating = true;
				if (state.status) updatePluginVersion(state.status);
				state.pluginTimer = setTimeout(pollPluginProgress, 1500);
				return;
			}
			if (typeof d.code === 'number') {
				state.pluginUpdating = false;
				if (state.status) updatePluginVersion(state.status);
				if (d.code === 0) {
					showToast('插件更新完成，页面即将刷新', 'ok');
					setTimeout(function () { window.location.reload(); }, 2500);
				} else {
					showPluginDismiss(true);
					showToast('插件更新失败，请查看更新日志', 'bad');
				}
			} else if (state.pluginUpdating && state.pluginMiss < 4) {
				// 任务刚启动，等 running 标记出现
				state.pluginMiss += 1;
				state.pluginTimer = setTimeout(pollPluginProgress, 800);
			} else if (state.pluginUpdating) {
				state.pluginUpdating = false;
				if (state.status) updatePluginVersion(state.status);
				showPluginDismiss(true);
				showToast('未能启动更新任务，请查看运行日志', 'bad');
			}
		}).catch(function (err) {
			state.pluginUpdating = false;
			state.pluginMiss = 0;
			if (state.status) updatePluginVersion(state.status);
			// 轮询异常时同样把关闭入口放出来，否则进度弹窗会滞留且无法关闭
			showPluginDismiss(true);
			handleApiError(err);
		});
	}

	async function startPluginUpdate() {
		var p = (state.status && state.status.plugin) || {};
		var select = $('agh-plugin-version-input');
		var target = ((select && select.value) || '').replace(/\s+/g, '');
		if (!target) {
			showToast('请选择目标版本', 'bad');
			return;
		}
		if (!/^\d+\.\d+\.\d+[\w.-]*$/.test(target)) {
			showToast('版本号格式不正确，例如 1.3.5', 'bad');
			return;
		}
		// 目标不是最新版（回退），或就是当前版本（同版本强制重装）时，后端需要 force 才允许
		var current = p.current || '';
		var force = !state.pluginLatest || target !== state.pluginLatest || target === current;
		if (force) {
			var tip = target === current ? '将强制更新（重装）v' + target : '将回退到 v' + target + '（当前 v' + current + '）';
			if (!(await aghConfirm(tip + '。\n\n会先备份配置，可能遇到配置结构变化。'))) {
				return;
			}
		} else if (!(await aghConfirm('更新到 v' + target + '？\n\n更新过程中 AdGuard Home 会重启，DNS 可能短暂中断。'))) {
			return;
		}
		var channelEl = document.querySelector('input[name="agh-plugin-channel"]:checked');
		var methodEl = document.querySelector('input[name="agh-plugin-method"]:checked');
		closePluginUpdateModal();
		state.pluginUpdating = true;
		state.pluginMiss = 0;
		showPluginProgress();
		setPluginProgress('正在启动更新任务...\n', true, false);
		if (state.status) updatePluginVersion(state.status);
		apiPost(U.pluginUpdate, {
			version: target,
			channel: channelEl ? channelEl.value : 'cn',
			method: methodEl ? methodEl.value : 'source',
			force: force ? 1 : 0
		}).then(function () {
			state.pluginTimer = setTimeout(pollPluginProgress, 800);
		}).catch(function (err) {
			state.pluginUpdating = false;
			if (state.status) updatePluginVersion(state.status);
			hidePluginProgress();
			handleApiError(err);
		});
	}

	// 页面重新打开时恢复未完成的更新进度
	function resumePluginUpdate() {
		apiGet(U.pluginProgress).then(function (d) {
			if (d && d.running) {
				state.pluginUpdating = true;
				showPluginProgress();
				setPluginProgress(d.log || '', true, false);
				if (state.status) updatePluginVersion(state.status);
				pollPluginProgress();
			} else if (d && typeof d.code === 'number' && d.code !== 0) {
				// 上次更新失败：保留日志，方便排查，并提供关闭入口
				showPluginProgress();
				setPluginProgress(d.log || '', false, false);
				showPluginDismiss(true);
			}
		}).catch(function () { /* 忽略 */ });
	}

