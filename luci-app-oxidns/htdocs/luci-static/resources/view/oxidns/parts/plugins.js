'use strict';
'require baseclass';
'require rpc';
'require view.oxidns.modal as modal';

/*
 * Runtime plugin control surface.
 *
 * All actions go through the whitelisted plugin_api_get / plugin_api_mutate
 * rpcd methods; the browser never talks to the core HTTP API directly. Button
 * availability is derived from the live configuration's plugin types and
 * confirmed by probing the corresponding runtime endpoint, so a core build
 * that lacks an endpoint simply hides the control instead of failing on click.
 */

var callConfigRead = rpc.declare({
	object: 'luci.oxidns', method: 'config_read', params: [], expect: {}
});
var callPluginGet = rpc.declare({
	object: 'luci.oxidns', method: 'plugin_api_get',
	params: [ 'action', 'tag', 'sub', 'cursor', 'limit', 'qname' ], expect: {}
});
var callPluginMutate = rpc.declare({
	object: 'luci.oxidns', method: 'plugin_api_mutate',
	params: [ 'action', 'tag', 'sub', 'mode', 'index', 'rules_text' ], expect: {}
});

var MODE_LABELS = {
	normal: '正常',
	always_true: '恒真',
	always_false: '恒假'
};
var PROVIDER_TYPES = {
	geosite: 1, geoip: 1, domain_set: 1, dynamic_domain_set: 1,
	adguard_rule: 1, hosts: 1
};

var pluginListPromise = null;

function loadPluginList() {
	if (!pluginListPromise)
		pluginListPromise = callConfigRead().then(function(res) {
			if (!res || res.ok === false || typeof res.content !== 'string')
				throw new Error((res && (res.code || res.message)) || 'config_read: invalid response');
			return parsePlugins(res.content);
		}).catch(function(err) {
			pluginListPromise = null;
			throw err;
		});
	return pluginListPromise;
}

/* Shared quick action: add a domain to the first dynamic_domain_set plugin.
 * Runtime-only, matching the rules editor in the Plugins tab. Returns a
 * promise resolving to true only when the rule was actually submitted. */
function addRuleDialog(domain, onDone) {
	domain = String(domain || '').trim().replace(/\.$/, '');
	if (!domain)
		return Promise.resolve(false);
	var safeDomain = domain.replace(/[&<>"']/g, function(c) {
		return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
	});
	return loadPluginList().then(function(plugins) {
		var targets = plugins.filter(function(p) { return p.type === 'dynamic_domain_set'; });
		if (!targets.length) {
			modal.show('无法添加规则', [
				E('div', {}, '当前配置中没有 dynamic_domain_set 插件，无法一键添加域名规则。')
			], { dismissible: true });
			return false;
		}
		var tag = targets[0].tag;
		return modal.confirm('添加域名规则？',
			'将把 <code>' + safeDomain + '</code> 加入运行时动态域名集 <code>' + tag +
			'</code>。<b>仅运行时生效，配置重载后复原。</b>').then(function(ok) {
			if (!ok) return false;
			return callPluginMutate('rules_set', tag, undefined, undefined, undefined, domain).then(function(res) {
				unwrap(res, 'rules_set');
				if (onDone) onDone();
				return true;
			}).catch(function(err) {
				modal.show('添加规则失败', [
					E('div', {}, err && err.message ? err.message : '未知错误')
				], { dismissible: true });
				return false;
			});
		});
	}).catch(function(err) {
		modal.show('读取插件配置失败', [
			E('div', {}, err && err.message ? err.message : '未知错误')
		], { dismissible: true });
		return false;
	});
}

function parsePlugins(content) {
	var out = [], inPlugins = false, cur = null;
	String(content || '').split('\n').forEach(function(line) {
		if (/^[A-Za-z_][A-Za-z0-9_]*:/.test(line)) {
			inPlugins = /^plugins:/.test(line);
			cur = null;
			return;
		}
		if (!inPlugins) return;
		var m = line.match(/^\s*-\s+tag:\s*"?([A-Za-z0-9_-]+)"?/);
		if (m) {
			cur = { tag: m[1], type: '' };
			out.push(cur);
			return;
		}
		if (cur) {
			var t = line.match(/^\s{2,}type:\s*"?([a-z0-9_]+)"?/);
			if (t) cur.type = t[1];
		}
	});
	return out;
}

function unwrap(res, name) {
	if (res == null) throw new Error((name || 'request') + ': empty response');
	if (res.ok === false) throw new Error(res.code || res.message || 'request failed');
	if (typeof res.body !== 'string') throw new Error((name || 'request') + ': invalid response');
	var d;
	try { d = JSON.parse(res.body); } catch (e) {
		throw new Error((name || 'request') + ': unparseable response');
	}
	if (d.ok === false) throw new Error(d.code || d.message || 'request failed');
	return d;
}

function panel(title, note, kids) {
	return E('div', { 'class': 'metric-panel' }, [
		E('div', { 'class': 'metric-panel-title' }, title),
		E('div', { 'class': 'oxidns-cp-body' }, kids),
		note ? E('div', { 'class': 'metric-note' }, note) : null
	]);
}

function btn(label, cls, fn) {
	return E('button', { 'type': 'button', 'class': 'btn cbi-button ' + (cls || 'cbi-button-neutral'), 'click': fn }, label);
}

function statusLine(text, kind) {
	return E('div', { 'class': 'alert-message ' + (kind || 'info'), 'style': 'margin:6px 0' }, text);
}

function fmtTime(ms) {
	if (!ms) return '-';
	var d = new Date(ms);
	return ('0' + d.getMonth()).slice(-2) + '/' + ('0' + d.getDate()).slice(-2) + ' ' +
		('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
}

function build() {
	var root = E('div', { 'class': 'oxidns-plugins' });
	var status = E('div', { 'class': 'oxidns-cp-status' }, '加载插件清单…');
	root.appendChild(status);

	function notice(text, kind) {
		DOM.content(status, statusLine(text, kind));
	}

	function runMutate(action, tag, extra, message, onDone) {
		extra = extra || {};
		var params = [ action, tag, extra.sub, extra.mode, extra.index, extra.rules_text ];
		notice('执行中：' + action + ' (' + tag + ')…', 'info');
		return callPluginMutate.apply(null, params).then(function(res) {
			var d = unwrap(res, action);
			notice(message || (action + ' 完成') + ' · ' + JSON.stringify(d).slice(0, 160), 'info');
			if (onDone) onDone(d);
			return d;
		}).catch(function(err) {
			notice((action + ' 失败：') + (err && err.message ? err.message : '未知错误'), 'error');
			return null;
		});
	}

	function confirmMutate(title, body, action, tag, extra, message, onDone) {
		return modal.confirm(title, body, { destructive: true }).then(function(ok) {
			if (ok) return runMutate(action, tag, extra, message, onDone);
			return null;
		});
	}

	function cronBlock(p) {
		var box = E('div', { 'class': 'oxidns-cp-block' }, '读取任务状态…');
		callPluginGet('cron_status', p.tag).then(function(res) {
			var d = unwrap(res, 'cron_status');
			var jobs = d.jobs || {};
			var keys = Object.keys(jobs);
			if (!keys.length) {
				DOM.content(box, E('div', { 'class': 'metric-note' }, '该插件未注册可手动运行的任务'));
				return;
			}
			var rows = keys.map(function(name) {
				var j = jobs[name] || {};
				var last = j.last_status || j.last_run_status || j.status || '';
				var ts = j.last_run_ms || j.last_finished_ms || j.last_run_at_ms;
				return E('div', { 'class': 'oxidns-cp-row' }, [
					E('span', { 'class': 'oxidns-cp-name' }, name),
					E('span', { 'class': 'oxidns-cp-meta' }, (last ? String(last) : '未运行') + (ts ? ' · ' + fmtTime(ts) : '')),
					btn('立即运行', 'cbi-button-neutral', function() {
						confirmMutate('立即运行任务？', '将手动触发 <code>' + p.tag + ' / ' + name +
							'</code> 的一次执行；不影响定时任务计划。', 'cron_run', p.tag,
							{ 'sub': name }, '已触发 ' + name);
					})
				]);
			});
			DOM.content(box, rows);
		}).catch(function(err) {
			DOM.content(box, E('div', { 'class': 'metric-note' }, '任务状态不可用：' + (err.message || '不支持')));
		});
		return panel('定时任务 · ' + p.tag, '手动触发一次，不改变 cron 计划。', [ box ]);
	}

	function downloadBlock(p) {
		var box = E('div', { 'class': 'oxidns-cp-block' }, '读取下载项…');
		callPluginGet('downloads', p.tag).then(function(res) {
			var d = unwrap(res, 'downloads');
			var items = d.downloads || [];
			var rows = items.map(function(it) {
				return E('div', { 'class': 'oxidns-cp-row' }, [
					E('span', { 'class': 'oxidns-cp-name' }, it.url || ('#' + it.index)),
					E('span', { 'class': 'oxidns-cp-meta' }, it.path || ''),
					btn('下载', 'cbi-button-neutral', function() {
						runMutate('download', p.tag, { 'index': it.index }, '已触发下载 ' + (it.url || '#' + it.index));
					})
				]);
			});
			if (!rows.length) rows.push(E('div', { 'class': 'metric-note' }, '该插件没有配置下载项'));
			DOM.content(box, [ E('div', { 'class': 'oxidns-cp-row' }, [
				E('span', { 'class': 'oxidns-cp-name' }, '全部下载'),
				E('span', { 'class': 'oxidns-cp-meta' }, items.length + ' 项' + (d.running ? ' · 运行中' : '')),
				btn('全部下载', 'cbi-button-neutral', function() {
					runMutate('download', p.tag, {}, '已触发全部下载');
				})
			]) ].concat(rows));
		}).catch(function(err) {
			DOM.content(box, E('div', { 'class': 'metric-note' }, '下载状态不可用：' + (err.message || '不支持')));
		});
		return panel('下载 · ' + p.tag, '立即拉取 Geo 等数据文件，成功后再替换目标文件。', [ box ]);
	}

	function cacheBlock(p) {
		var box = E('div', { 'class': 'oxidns-cp-row' }, [
			E('span', { 'class': 'oxidns-cp-name' }, p.tag),
			E('span', { 'class': 'oxidns-cp-meta' }, '按域名清条目请到「域名 → 缓存条目」'),
			btn('清空缓存', 'cbi-button-negative', function() {
				confirmMutate('清空全部缓存？', '将清空 <code>' + p.tag +
					'</code> 的所有缓存条目，后续查询会重新访问上游。', 'cache_flush', p.tag, {},
					'缓存已清空', function(d) {
						notice('缓存已清空，释放 ' + (d.cleared_entries || 0) + ' 条', 'info');
					});
			})
		]);
		return panel('缓存 · ' + p.tag, '清空后短时间命中率会下降，属预期行为。', [ box ]);
	}

	function matcherBlock(p) {
		var box = E('div', { 'class': 'oxidns-cp-block' }, '读取匹配模式…');
		callPluginGet('status', p.tag).then(function(res) {
			var d = unwrap(res, 'status');
			var cur = d.mode || 'normal';
			var row = E('div', { 'class': 'oxidns-cp-row' }, [
				E('span', { 'class': 'oxidns-cp-name' }, p.tag),
				E('span', { 'class': 'oxidns-cp-meta' }, '当前：' + (MODE_LABELS[cur] || cur))
			]);
			Object.keys(MODE_LABELS).forEach(function(mode) {
				row.appendChild(btn(MODE_LABELS[mode], mode === 'normal' ? 'cbi-button-neutral' : 'cbi-button-negative', function() {
					if (mode === 'normal') {
						runMutate('mode', p.tag, { 'mode': mode }, p.tag + ' 已恢复 ' + MODE_LABELS[mode]);
						return;
					}
					confirmMutate('临时固定匹配结果？', '将 <code>' + p.tag + '</code> 强制为「' + MODE_LABELS[mode] +
						'」，正向引用恒为 ' + (mode === 'always_true' ? 'true' : 'false') +
						'。<b>仅运行时生效，服务重启或配置重载后自动恢复。</b>',
						'mode', p.tag, { 'mode': mode }, p.tag + ' → ' + MODE_LABELS[mode]);
				}));
			});
			DOM.content(box, row);
		}).catch(function(err) {
			DOM.content(box, E('div', { 'class': 'metric-note' }, '匹配模式不可用：' + (err.message || '不支持')));
		});
		return panel('匹配器 · ' + p.tag, '恒真 / 恒假仅供排障，仅运行时生效，重载后复原。', [ box ]);
	}

	function rulesBlock(p) {
		var list = E('div', { 'class': 'oxidns-cp-block' }, '读取规则…');
		var text = E('textarea', {
			'class': 'cbi-input-textarea', 'rows': '4',
			'style': 'width:100%;font-family:var(--ox-mono);font-size:11px;',
			'placeholder': '每行一条规则，例如 example.com 或 full:foo.bar'
		});
		var addBtn = btn('添加规则', 'cbi-button-positive', function() {
			var lines = String(text.value || '').trim();
			if (!lines) { notice('请先输入至少一条规则', 'error'); return; }
			runMutate('rules_set', p.tag, { 'rules_text': lines }, '规则已添加到 ' + p.tag, function() { load(); });
		});
		var delBtn = btn('删除所列规则', 'cbi-button-negative', function() {
			var lines = String(text.value || '').trim();
			if (!lines) { notice('请先输入要删除的规则', 'error'); return; }
			confirmMutate('删除规则？', '从 <code>' + p.tag + '</code> 运行时集合中移除所列规则。',
				'rules_del', p.tag, { 'rules_text': lines }, '规则已删除', function() { load(); });
		});
		var clearBtn = btn('清空规则', 'cbi-button-negative', function() {
			confirmMutate('清空全部规则？', '将清空 <code>' + p.tag + '</code> 的全部动态规则。',
				'rules_clear', p.tag, {}, '规则已清空', function() { load(); });
		});

		function load(cursor) {
			callPluginGet('rules_get', p.tag, '', cursor, 200).then(function(res) {
				var d = unwrap(res, 'rules_get');
				var rules = (d.rules || []).map(function(r) {
					return E('div', { 'class': 'oxidns-cp-rule' }, [
						E('span', { 'class': 'oxidns-cp-name' }, String(r)),
						btn('移除', 'cbi-button-neutral', function() {
							runMutate('rules_del', p.tag, { 'rules_text': String(r) }, '已移除 ' + r, function() { load(); });
						})
					]);
				});
				if (!rules.length) rules.push(E('div', { 'class': 'metric-note' }, '暂无规则'));
				if (d.next_cursor !== undefined && d.next_cursor !== null)
					rules.push(btn('加载更多', 'cbi-button-neutral', function() { load(String(d.next_cursor)); }));
				DOM.content(list, rules);
			}).catch(function(err) {
				DOM.content(list, E('div', { 'class': 'metric-note' }, '规则不可用：' + (err.message || '不支持')));
			});
		}
		load();
		return panel('动态规则 · ' + p.tag, '规则修改仅作用于运行时集合；清空的规则不写回配置文件。', [
			list, text, E('div', { 'class': 'oxidns-cp-actions' }, [ addBtn, ' ', delBtn, ' ', clearBtn ])
		]);
	}

	function providerBlock(p) {
		var row = E('div', { 'class': 'oxidns-cp-row' }, [
			E('span', { 'class': 'oxidns-cp-name' }, p.tag),
			E('span', { 'class': 'oxidns-cp-meta' }, p.type),
			btn('热重载', 'cbi-button-neutral', function() {
				runMutate('reload', p.tag, {}, p.tag + ' 已重载');
			})
		]);
		return row;
	}

	callConfigRead().then(function(res) {
		if (!res || res.ok === false || typeof res.content !== 'string')
			throw new Error((res && (res.code || res.message)) || 'config_read: invalid response');
		var plugins = parsePlugins(res.content);
		var crons = plugins.filter(function(p) { return p.type === 'cron'; });
		var downloads = plugins.filter(function(p) { return p.type === 'download'; });
		var caches = plugins.filter(function(p) { return p.type === 'cache'; });
		var matchers = plugins.filter(function(p) { return p.type === 'has_wanted_ans' || p.type === 'matcher'; });
		var providers = plugins.filter(function(p) { return !!PROVIDER_TYPES[p.type]; });

		var sections = [];
		if (crons.length) sections.push.apply(sections, crons.map(cronBlock));
		if (downloads.length) sections.push.apply(sections, downloads.map(downloadBlock));
		if (caches.length) sections.push.apply(sections, caches.map(cacheBlock));
		if (matchers.length) sections.push.apply(sections, matchers.map(matcherBlock));

		var dynamic = providers.filter(function(p) { return p.type === 'dynamic_domain_set'; });
		if (dynamic.length) sections.push.apply(sections, dynamic.map(rulesBlock));

		var reloadable = providers.map(providerBlock);
		if (reloadable.length)
			sections.push(panel('Provider 热重载', '只重载选中 provider 的内存快照，不影响其他数据源。', reloadable));

		if (!sections.length)
			sections.push(panel('插件控制', '', [ E('div', { 'class': 'metric-note' }, '未在配置中发现可控制的插件') ]));

		DOM.content(status, statusLine('已加载 ' + plugins.length + ' 个插件，运行态操作仅影响当前进程。', 'info'));
		sections.forEach(function(s) { root.appendChild(s); });
	}).catch(function(err) {
		notice('配置读取失败：' + (err && err.message ? err.message : '未知错误'), 'error');
	});

	return root;
}

return baseclass.extend({
	render: function() { return build(); },
	addRuleDialog: addRuleDialog
});
