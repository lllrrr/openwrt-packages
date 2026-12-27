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
 *
 * NOTE: wording must describe what the ACTION actually does to the runtime,
 * not the plugin category. In particular the download action replaces the
 * target file only on success, and the cron action runs a job once without
 * touching its schedule — neither is a "prewarm".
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
	params: [ 'action', 'tag', 'sub', 'mode', 'index', 'rules_text', 'qname', 'answer_ip', 'ids' ], expect: {}
});

var MODE_LABELS = {
	normal: _('Normal'),
	always_true: _('Always true'),
	always_false: _('Always false')
};
var PROVIDER_TYPES = {
	geosite: 1, geoip: 1, domain_set: 1, dynamic_domain_set: 1,
	adguard_rule: 1, hosts: 1
};

/* Human-readable Chinese names for each runtime action. Kept in one place so
 * the button, the progress line and the result line always agree. */
var ACTION_LABELS = {
	download: _('Download and replace'),
	cron_run: _('Run once'),
	reload: _('Hot reload'),
	mode: _('Set mode'),
	rules_set: _('Add rule'),
	rules_del: _('Delete rule'),
	rules_clear: _('Clear rules')
};

function actionLabel(action) { return ACTION_LABELS[action] || action; }

var pluginListPromise = null;

/* Config may be saved/reloaded during the session. Drop the memoised list so
 * "Add rule" and the control cards target the new plugin set, not a stale one. */
function invalidatePluginList() {
	pluginListPromise = null;
}
/* A config save/reload anywhere in the console invalidates the memoised list.
 * Registered once at module load; the config panel dispatches this event after
 * a successful save so no cross-module require is needed. */
if (typeof window !== 'undefined')
	window.addEventListener('oxidns-config-changed', invalidatePluginList);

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
	/* modal.confirm renders the message as a plain text node via E(), so no
	 * HTML-entity pre-escaping is needed (doing so showed literal &amp;). */
	return loadPluginList().then(function(plugins) {
		var targets = plugins.filter(function(p) { return p.type === 'dynamic_domain_set'; });
		if (!targets.length) {
			modal.show(_('Cannot add rule'), [
				E('div', {}, _('No dynamic_domain_set plugin in the current config; cannot add a domain rule here.'))
			], { dismissible: true });
			return false;
		}
		var tag = targets[0].tag;
		return modal.confirm(_('Add domain rule?'),
			_('Add "') + domain + " " + _('to runtime domain set "') + tag +
			_('". Runtime only; restored after a config reload.')).then(function(ok) {
			if (!ok) return false;
			return callPluginMutate('rules_set', tag, undefined, undefined, undefined, domain).then(function(res) {
				unwrap(res, 'rules_set');
				if (onDone) onDone();
				return true;
			}).catch(function(err) {
				modal.show(_('Failed to add rules'), [
					E('div', {}, err && err.message ? err.message : _('unknown error'))
				], { dismissible: true });
				return false;
			});
		});
	}).catch(function(err) {
		modal.show(_('Failed to read plugin config'), [
			E('div', {}, err && err.message ? err.message : _('unknown error'))
		], { dismissible: true });
		return false;
	});
}

function parsePlugins(content) {
	var out = [], inPlugins = false, cur = null, sawItems = 0;
	String(content || '').split('\n').forEach(function(line) {
		/* Strip only whole-line or whitespace-preceded comments so a '#' inside
		 * a quoted value is preserved. */
		var clean = line.replace(/(^|\s)#.*$/, '$1');
		if (/^[A-Za-z_][A-Za-z0-9_]*:/.test(clean)) {
			inPlugins = /^plugins:/.test(clean);
			cur = null;
			return;
		}
		if (!inPlugins) return;
		/* A plugin item starts at '-'. tag may not be the first key, and
		 * values may be single- or double-quoted. */
		if (/^\s*-\s/.test(clean)) {
			sawItems++;
			cur = { tag: '', type: '' };
			out.push(cur);
		}
		if (!cur) return;
		var m = clean.match(/(?:^|[\s-])tag:\s*(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)'|([A-Za-z0-9_-]+))/)
			|| clean.match(/^\s*-\s+([A-Za-z0-9_-]+)\s*$/);
		if (m && !cur.tag) cur.tag = m[1] || m[2] || m[3] || '';
		var t = clean.match(/\btype:\s*(?:"([a-z0-9_]+)"|'([a-z0-9_]+)'|([a-z0-9_]+))/)
			|| clean.match(/^\s*-?\s*type:\s*([a-z0-9_]+)/);
		if (t && !cur.type) cur.type = t[1] || t[2] || t[3] || '';
	});
	/* An unparseable plugins block would silently render empty cards and make
	 * every runtime action target the wrong plugin. Fail loudly instead. */
	if (sawItems > 0 && !out.some(function(p) { return !!p.tag; }))
		throw new Error(_('Cannot parse plugin tags from the plugins configuration'));
	return out.filter(function(p) { return !!p.tag; });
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
	return E('div', { 'class': 'metric-panel oxidns-cp-panel' }, [
		E('div', { 'class': 'metric-panel-title' }, title),
		E('div', { 'class': 'oxidns-cp-body' }, kids),
		note ? E('div', { 'class': 'metric-note' }, note) : null
	]);
}

function btn(label, cls, fn) {
	return E('button', { 'type': 'button', 'class': 'btn cbi-button ' + (cls || 'cbi-button-neutral'), 'title': label, 'click': fn }, label);
}

function statusLine(text, kind) {
	return E('div', { 'class': 'alert-message ' + (kind || 'info'), 'style': 'margin:6px 0' }, text);
}

function fmtTime(ms) {
	if (!ms) return '-';
	var d = new Date(ms);
	return ('0' + (d.getMonth() + 1)).slice(-2) + '/' + ('0' + d.getDate()).slice(-2) + ' ' +
		('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
}

function build() {
	var root = E('div', { 'class': 'oxidns-plugins' });
	var status = E('div', { 'class': 'oxidns-cp-status' }, _('Loading plugin list...'));
	root.appendChild(status);

	function notice(text, kind) {
		DOM.content(status, statusLine(text, kind));
	}

	function runMutate(action, tag, extra, message, onDone) {
		extra = extra || {};
		var params = [ action, tag, extra.sub, extra.mode, extra.index, extra.rules_text ];
		notice(_('Running:') + " " + actionLabel(action) + ' (' + tag + ')…', 'info');
		return callPluginMutate.apply(null, params).then(function(res) {
			var d = unwrap(res, action);
			notice(message || actionLabel(action) + " " + _('Done'), 'info');
			if (onDone) onDone(d);
			return d;
		}).catch(function(err) {
			notice(actionLabel(action) + " " + _('failed:') + " " + (err && err.message ? err.message : _('unknown error')), 'error');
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
		var box = E('div', { 'class': 'oxidns-cp-block' }, _('Loading job status...'));
		callPluginGet('cron_status', p.tag).then(function(res) {
			var d = unwrap(res, 'cron_status');
			var jobs = d.jobs || {};
			var keys = Object.keys(jobs);
			if (!keys.length) {
				DOM.content(box, E('div', { 'class': 'metric-note' }, _('This plugin has no manually runnable jobs')));
				return;
			}
			var rows = keys.map(function(name) {
				var j = jobs[name] || {};
				var last = j.last_status || j.last_run_status || j.status || '';
				var ts = j.last_run_ms || j.last_finished_ms || j.last_run_at_ms;
				return E('div', { 'class': 'oxidns-cp-row' }, [
					E('span', { 'class': 'oxidns-cp-name' }, name),
					E('span', { 'class': 'oxidns-cp-meta' }, (last ? String(last) : _('Not running')) + (ts ? ' · ' + fmtTime(ts) : '')),
					btn(_('Run once'), 'cbi-button-neutral', function() {
						confirmMutate(_('Run job now?'), _('Manually trigger "') + p.tag + ' / ' + name +
							" " + _('once; the schedule is unchanged.'), 'cron_run', p.tag,
							{ 'sub': name }, _('Triggered job') + "  " + name);
					})
				]);
			});
			DOM.content(box, rows);
		}).catch(function(err) {
			DOM.content(box, E('div', { 'class': 'metric-note' }, _('Job status unavailable:') + " " + (err.message || _('unsupported'))));
		});
		return panel(_('Scheduled jobs') + ' · ' + p.tag, _('Trigger once manually; the cron schedule is unchanged.'), [ box ]);
	}

	function downloadBlock(p) {
		var box = E('div', { 'class': 'oxidns-cp-block' }, _('Loading downloads...'));
		callPluginGet('downloads', p.tag).then(function(res) {
			var d = unwrap(res, 'downloads');
			var items = d.downloads || [];
			var rows = items.map(function(it) {
				return E('div', { 'class': 'oxidns-cp-row' }, [
					E('span', { 'class': 'oxidns-cp-name' }, it.url || ('#' + it.index)),
					E('span', { 'class': 'oxidns-cp-meta' }, it.path || ''),
					btn(_('Download and replace'), 'cbi-button-neutral', function() {
						runMutate('download', p.tag, { 'index': it.index }, _('Triggered download') + " " + (it.url || '#' + it.index));
					})
				]);
			});
			if (!rows.length) rows.push(E('div', { 'class': 'metric-note' }, _('This plugin has no configured downloads')));
			DOM.content(box, [ E('div', { 'class': 'oxidns-cp-row' }, [
				E('span', { 'class': 'oxidns-cp-name' }, _('Download all')),
				E('span', { 'class': 'oxidns-cp-meta' }, items.length + " " + _('items') + (d.running ? "  " + _('- running') : '')),
				btn(_('Download and replace all'), 'cbi-button-neutral', function() {
					runMutate('download', p.tag, {}, _('Triggered download all'));
				})
			]) ].concat(rows));
		}).catch(function(err) {
			DOM.content(box, E('div', { 'class': 'metric-note' }, _('Download status unavailable:') + " " + (err.message || _('unsupported'))));
		});
		return panel(_('Download') + ' · ' + p.tag, _('Fetches the file now and replaces the target only on success; a failed download keeps the existing file.'), [ box ]);
	}

	function cacheBlock(p) {
		/* 统计页只展示缓存汇总，不提供条目浏览或清空；这里如实说明当前入口，
		 * 避免把用户指向已删除的「指标 → 域名」页面。 */
		var box = E('div', { 'class': 'oxidns-cp-row' }, [
			E('span', { 'class': 'oxidns-cp-name' }, p.tag),
			E('span', { 'class': 'oxidns-cp-meta' },
				_('Cache instances are managed by the OxiDNS core; hit rates and entry counts are shown on the Statistics page.'))
		]);
		return panel(_('Cache') + ' · ' + p.tag, _('This page shows plugin status only; see Statistics for cache hit rates and entry counts.'), [ box ]);
	}

	function matcherBlock(p) {
		var box = E('div', { 'class': 'oxidns-cp-block' }, _('Loading matcher mode...'));
		callPluginGet('status', p.tag).then(function(res) {
			var d = unwrap(res, 'status');
			var cur = d.mode || 'normal';
			var row = E('div', { 'class': 'oxidns-cp-row' }, [
				E('span', { 'class': 'oxidns-cp-name' }, p.tag),
				E('span', { 'class': 'oxidns-cp-meta' }, _('Current:') + " " + (MODE_LABELS[cur] || cur))
			]);
			Object.keys(MODE_LABELS).forEach(function(mode) {
				row.appendChild(btn(MODE_LABELS[mode], mode === 'normal' ? 'cbi-button-neutral' : 'cbi-button-negative', function() {
					if (mode === 'normal') {
						runMutate('mode', p.tag, { 'mode': mode }, p.tag + " " + _('Restored to') + "  " + MODE_LABELS[mode]);
						return;
					}
					confirmMutate(_('Pin matcher result?'), _('Pin "') + p.tag + " " + _('to "') + MODE_LABELS[mode] +
						_('"; positive references are always') + " " + (mode === 'always_true' ? 'true' : 'false') +
						_('. Runtime only; restored on service restart or config reload.'),
						'mode', p.tag, { 'mode': mode }, p.tag + ' → ' + MODE_LABELS[mode]);
				}));
			});
			DOM.content(box, row);
		}).catch(function(err) {
			DOM.content(box, E('div', { 'class': 'metric-note' }, _('Matcher mode unavailable:') + " " + (err.message || _('unsupported'))));
		});

		/* has_wanted_answer 的说明与三种模式的具体后果。用一次性说明块常驻展示，
		 * 避免用户点「恒真/恒假」时不知道会让分流怎样变化。 */
		var explain = E('div', { 'class': 'oxidns-cp-explain' }, [
			E('div', { 'class': 'oxidns-cp-explain-title' }, _('What this matcher does')),
			E('div', {}, _('Checks whether the reply actually contains a record of the requested type (A / AAAA). A CNAME-only reply, NODATA or SERVFAIL counts as "no wanted answer". It is observation-only: it never changes the reply; when it misses, the config logs "Missing wanted answer".')),
			E('div', { 'class': 'oxidns-cp-explain-title' }, _('Mode meanings')),
			E('div', {}, _('Normal: judge by the real reply. Use this in production.')),
			E('div', {}, _('Always true: every reference is forced to true, so no reply is ever logged as missing. Use it to confirm a surge of "Missing wanted answer" entries was caused by this matcher itself.')),
			E('div', {}, _('Always false: every reference is forced to false, so every replied query is logged as missing. Use it to verify that the downstream "Missing wanted answer" log branch is actually connected.'))
		]);
		return panel(_('Answer completeness matcher') + ' · ' + p.tag,
			_('Pinning is for troubleshooting only and takes effect at runtime; a service restart or config reload restores normal mode.'),
			[ explain, box ]);
	}

	function rulesBlock(p) {
		var list = E('div', { 'class': 'oxidns-cp-block' }, _('Loading rules...'));
		var text = E('textarea', {
			'class': 'cbi-input-textarea', 'rows': '4',
			'style': 'width:100%;font-family:var(--ox-mono);font-size:11px;',
			'placeholder': _('One rule per line, e.g. example.com or full:foo.bar')
		});
		/* Pagination appends into this array instead of replacing the list, so
		 * "Load more" no longer hides the first page. */
		var state = { rules: [], nextCursor: null, busy: false };

		function renderRules() {
			var nodes = state.rules.map(function(r) {
				return E('div', { 'class': 'oxidns-cp-rule' }, [
					E('span', { 'class': 'oxidns-cp-name' }, String(r)),
					btn(_('Remove'), 'cbi-button-neutral', function() {
						runMutate('rules_del', p.tag, { 'rules_text': String(r) }, _('Removed') + "  " + r, function() {
							state.rules = state.rules.filter(function(x) { return x !== r; });
							renderRules();
						});
					})
				]);
			});
			if (!nodes.length) nodes.push(E('div', { 'class': 'metric-note' }, _('No rules')));
			/* "" is the core's end-of-list cursor; "" != null in JS would
			 * otherwise re-request page one forever. */
			if (state.nextCursor)
				nodes.push(btn(_('Load more'), 'cbi-button-neutral', function() {
					load(String(state.nextCursor), true);
				}));
			DOM.content(list, nodes);
		}

		function load(cursor, append) {
			if (state.busy) return;
			state.busy = true;
			callPluginGet('rules_get', p.tag, '', cursor, 200).then(function(res) {
				var d = unwrap(res, 'rules_get');
				var incoming = (d.rules || []).map(String);
				state.rules = append ? state.rules.concat(incoming) : incoming;
				/* Treat null, undefined and "" alike as end of pagination. */
				state.nextCursor = d.next_cursor ? d.next_cursor : null;
				state.busy = false;
				renderRules();
			}).catch(function(err) {
				state.busy = false;
				DOM.content(list, E('div', { 'class': 'metric-note' }, _('Rules unavailable:') + " " + (err.message || _('unsupported'))));
			});
		}

		/* Explicit refresh after a mutation resets to the first page. */
		function reload() { state.nextCursor = null; load(undefined, false); }

		var addBtn = btn(_('Add rule'), 'cbi-button-positive', function() {
			var lines = String(text.value || '').trim();
			if (!lines) { notice(_('Enter at least one rule'), 'error'); return; }
			runMutate('rules_set', p.tag, { 'rules_text': lines }, _('Rules added to') + " " + p.tag, reload);
		});
		var delBtn = btn(_('Delete listed rules'), 'cbi-button-negative', function() {
			var lines = String(text.value || '').trim();
			if (!lines) { notice(_('Enter the rules to delete'), 'error'); return; }
			confirmMutate(_('Delete rules?'), _('Remove from "') + p.tag + " " + _('runtime set.'),
				'rules_del', p.tag, { 'rules_text': lines }, _('Rules deleted'), reload);
		});
		var clearBtn = btn(_('Clear rules'), 'cbi-button-negative', function() {
			confirmMutate(_('Clear all rules?'), _('Clear all dynamic rules in "') + p.tag + _('.'),
				'rules_clear', p.tag, {}, _('Rules cleared'), reload);
		});

		load(undefined, false);
		return panel(_('Dynamic rules') + ' · ' + p.tag, _('Rule changes affect only the runtime set; clearing does not write back to the config file.'), [
			list, text, E('div', { 'class': 'oxidns-cp-actions' }, [ addBtn, ' ', delBtn, ' ', clearBtn ])
		]);
	}

	function providerBlock(p) {
		var row = E('div', { 'class': 'oxidns-cp-row' }, [
			E('span', { 'class': 'oxidns-cp-name' }, p.tag),
			E('span', { 'class': 'oxidns-cp-meta' }, p.type),
			btn(_('Hot reload'), 'cbi-button-neutral', function() {
				runMutate('reload', p.tag, {}, p.tag + " " + _('reloaded'));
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
			sections.push(panel(_('Provider hot reload'), _('Reload only the selected provider memory snapshot; other data sources are unaffected.'), reloadable));

		if (!sections.length)
			sections.push(panel(_('Plugin control'), '', [ E('div', { 'class': 'metric-note' }, _('No controllable plugins found in the configuration')) ]));

		notice(_('Loaded') + " " + plugins.length + " " + _('plugins; all actions affect the running process only, not the config file.'), 'info');
		sections.forEach(function(s) { root.appendChild(s); });
	}).catch(function(err) {
		notice(_('Config read failed:') + " " + (err && err.message ? err.message : _('unknown error')), 'error');
	});

	return root;
}

return baseclass.extend({
	render: function() { return build(); },
	addRuleDialog: addRuleDialog,
	invalidateCache: invalidatePluginList
});
