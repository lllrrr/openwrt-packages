	// 订阅来源标签：先解析出域名再比较，避免用 substring 判断时被伪造地址绕过
	function filterSource(url) {
		var u = String(url || '');
		var m = u.match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#]*)/i);
		var host = (m ? m[1] : '').toLowerCase();
		host = host.replace(/^[^@]*@/, '').replace(/:\d+$/, '');
		if (!host) return '';
		var isHost = function (name) {
			return host === name || host.slice(-(name.length + 1)) === '.' + name;
		};
		if (isHost('cdn.jsdelivr.net')) return 'jsDelivr';
		if (/(^|\.)gh-?proxy(\.|$)/.test(host) || /(^|\.)ghfast(\.|$)/.test(host)) return 'GitHub 反代';
		if (isHost('github.com') || isHost('githubusercontent.com')) return 'GitHub 直连';
		return host;
	}

	// 订阅上次更新时间：AGH 返回 UTC 的 ISO 时间，换算成本地时间后再算相对时长
	function filterUpdatedAgo(value) {
		if (!value) return null;
		var t = Date.parse(value);
		if (isNaN(t)) return null;
		var hours = (Date.now() - t) / 3600000;
		if (hours < 0) hours = 0;
		var text;
		if (hours < 1) {
			text = '刚刚更新';
		} else if (hours < 24) {
			text = Math.floor(hours) + ' 小时前';
		} else {
			text = Math.floor(hours / 24) + ' 天前';
		}
		return { text: text, stale: hours >= 48 };
	}

	function renderFilters(d) {
		var list = $('agh-filter-list');
		if (!list) return;
		var filters = toList(d && d.filters);
		if (!filters.length) {
			list.innerHTML = '<div class="agh-empty">还没有订阅规则</div>';
			return;
		}

		var html = '';
		var rowHtml = '';
		for (var i = 0; i < filters.length; i++) {
			var f = filters[i];
			var wl = f.whitelist ? '1' : '0';
			var tag = f.whitelist ? ' <span class="agh-rule-tag">白名单</span>' : '';
			var src = filterSource(f.url);
			var ago = filterUpdatedAgo(f.last_updated);
			var updatedHtml = ago
				? '<span class="agh-rule-meta agh-rule-updated' + (ago.stale ? ' is-stale' : '') + '">' +
					esc(ago.text) + '</span>'
				: '';
			rowHtml += '<div class="agh-rule" data-url="' + esc(f.url) + '" data-name="' + esc(f.name || f.url) + '" data-whitelist="' + wl + '" title="' + esc(f.url) + '">' +
				'<input type="checkbox" class="agh-filter-toggle" ' + (f.enabled ? 'checked' : '') + '>' +
				'<span class="agh-rule-name">' + esc(f.name || f.url) + tag + '</span>' +
				(src ? '<span class="agh-rule-source">' + esc(src) + '</span>' : '') +
				updatedHtml +
				'<span class="agh-rule-meta agh-rule-count">' + (f.rules_count || 0) + ' 条</span>' +
				'<button type="button" class="agh-btn agh-btn-danger agh-small-btn agh-filter-remove">删除</button>' +
				'</div>';
			// 每两条规则包成一行，保证同一行左右两侧的分隔线始终一致
			if (i % 2 === 1 || i === filters.length - 1) {
				html += '<div class="agh-rule-row">' + rowHtml + '</div>';
				rowHtml = '';
			}
		}
		list.innerHTML = html;

		Array.prototype.slice.call(list.querySelectorAll('.agh-filter-toggle')).forEach(function (el) {
			el.onchange = function () {
				var row = el.closest('.agh-rule');
				filtersAction({
					action: 'toggle',
					url: row.getAttribute('data-url'),
					name: row.getAttribute('data-name'),
					whitelist: row.getAttribute('data-whitelist'),
					enabled: el.checked ? '1' : '0'
				});
			};
		});
		Array.prototype.slice.call(list.querySelectorAll('.agh-filter-remove')).forEach(function (el) {
			el.onclick = async function () {
				var row = el.closest('.agh-rule');
				if (!(await aghConfirm('删除规则列表「' + row.getAttribute('data-name') + '」？'))) return;
				filtersAction({
					action: 'remove',
					url: row.getAttribute('data-url'),
					whitelist: row.getAttribute('data-whitelist')
				});
			};
		});
	}

