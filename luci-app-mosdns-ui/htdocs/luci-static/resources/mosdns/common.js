'use strict';
'require baseclass';
'require rpc';
'require ui';

/*
 * luci-app-mosdns-ui - shared helpers
 * RPC bindings (ubus object luci.mosdns), formatters, validators,
 * lossless hosts.txt parser/serializer, apply/confirm modals.
 *
 * Usage in a view:  'require mosdns.common as mc';
 */

const CSS_VER = '1';

/* MosDNS v5 hosts accepts a trailing "# note" after the IP list, so notes
 * are kept on the same line. Set to false to write new notes as a separate
 * comment line above the rule. */
const INLINE_COMMENT_OK = true;

const DISABLED_TAG = '# [disabled] ';

const RULE_FILES = [
	{ name: 'custom-allow',  title: '白名单 Allow',   desc: '命中后跳过广告拦截（优先于 custom-block / ad-domains）' },
	{ name: 'custom-block',  title: '黑名单 Block',   desc: '并入广告拦截集合，命中即返回 REFUSED / 空应答' },
	{ name: 'custom-direct', title: '强制国内 Direct', desc: '强制走国内上游 forward_local' },
	{ name: 'custom-remote', title: '强制海外 Remote', desc: '强制走海外上游 forward_remote' }
];

const RE_IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const RE_LABEL = '[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?';
const RE_DOMAIN = new RegExp('^(?=.{1,253}$)' + RE_LABEL + '(?:\\.' + RE_LABEL + ')*$');
const RE_RULE_PREFIX = /^(full|domain|keyword|regexp):(.*)$/;

const callStatus = rpc.declare({ object: 'luci.mosdns', method: 'status', expect: { '': {} } });
const callTrend = rpc.declare({ object: 'luci.mosdns', method: 'trend', params: [ 'range', 'bucket' ], expect: { '': {} } });
const callGetFile = rpc.declare({ object: 'luci.mosdns', method: 'get_file', params: [ 'name' ], expect: { '': {} } });
const callGetUpstreams = rpc.declare({ object: 'luci.mosdns', method: 'get_upstreams', expect: { '': {} } });
const callGetLog = rpc.declare({ object: 'luci.mosdns', method: 'get_log', params: [ 'source', 'lines', 'level', 'query' ], expect: { '': {} } });
const callSaveFile = rpc.declare({ object: 'luci.mosdns', method: 'save_file', params: [ 'name', 'content', 'sha' ], expect: { '': {} } });
const callRestoreFile = rpc.declare({ object: 'luci.mosdns', method: 'restore_file', params: [ 'name' ], expect: { '': {} } });
const callSaveUpstreams = rpc.declare({ object: 'luci.mosdns', method: 'save_upstreams', params: [ 'groups', 'sha' ], expect: { '': {} } });
const callRestoreUpstreams = rpc.declare({ object: 'luci.mosdns', method: 'restore_upstreams', expect: { '': {} } });
const callProbeUpstream = rpc.declare({ object: 'luci.mosdns', method: 'probe_upstream', params: [ 'addr', 'dial_addr', 'idle_timeout', 'enable_pipeline', 'socks5', 'domain' ], expect: { '': {} } });
const callFlushCache = rpc.declare({ object: 'luci.mosdns', method: 'flush_cache', params: [ 'tag' ], expect: { '': {} } });
const callRestart = rpc.declare({ object: 'luci.mosdns', method: 'restart', expect: { '': {} } });
const callUpdateRules = rpc.declare({ object: 'luci.mosdns', method: 'update_rules', expect: { '': {} } });

/* Every RPC resolves to an object; transport / ACL errors become
 * { ok:false, error } so views never have to handle rejections. */
function safe(p) {
	return Promise.resolve(p).then(function(res) {
		return (res && typeof(res) == 'object') ? res : { ok: false, error: _('后端返回为空') };
	}).catch(function(err) {
		return { ok: false, error: (err && err.message) ? err.message : String(err) };
	});
}

function num(v) {
	v = Number(v);
	return isFinite(v) ? v : 0;
}

return baseclass.extend({
	INLINE_COMMENT_OK: INLINE_COMMENT_OK,
	DISABLED_TAG: DISABLED_TAG,
	RULE_FILES: RULE_FILES,

	/* ------------------------------------------------------------ rpc */

	status: function() { return safe(callStatus()); },
	trend: function(range, bucket) { return safe(callTrend(range || '24h', bucket != null ? +bucket : undefined)); },
	getFile: function(name) { return safe(callGetFile(name)); },
	getUpstreams: function() { return safe(callGetUpstreams()); },
	getLog: function(source, lines, level, query) { return safe(callGetLog(source, lines || 200, level || 'ALL', query || '')); },
	saveFile: function(name, content, sha) { return safe(callSaveFile(name, content, sha || '')); },
	restoreFile: function(name) { return safe(callRestoreFile(name)); },
	saveUpstreams: function(groups, sha) { return safe(callSaveUpstreams(groups, sha || '')); },
	restoreUpstreams: function() { return safe(callRestoreUpstreams()); },
	/* ubus policy is typed from the backend defaults: strings are sent as ''
	 * and unset integers are omitted (undefined), never null. */
	probeUpstream: function(c, domain) {
		const idle = (c.idle_timeout != null && c.idle_timeout !== '') ? +c.idle_timeout : undefined;
		return safe(callProbeUpstream(String(c.addr || '').trim(), String(c.dial_addr || '').trim(), idle,
			!!c.enable_pipeline, String(c.socks5 || '').trim(), domain || ''));
	},
	flushCache: function(tag) { return safe(callFlushCache(tag || 'all')); },
	restart: function() { return safe(callRestart()); },
	updateRules: function() { return safe(callUpdateRules()); },

	/* ------------------------------------------------------------ page */

	/* Scoped stylesheet, loaded once per page. */
	loadCSS: function() {
		if (document.querySelector('link[data-mdns-css]'))
			return;
		document.head.appendChild(E('link', {
			'rel': 'stylesheet',
			'data-mdns-css': '1',
			'href': L.resource('mosdns/mosdns.css') + '?v=' + CSS_VER
		}));
	},

	page: function(title, desc, children) {
		this.loadCSS();
		return E('div', { 'class': 'mdns-root' }, [
			E('div', { 'class': 'mdns-head' }, [
				E('h2', {}, title),
				desc ? E('p', { 'class': 'mdns-desc' }, desc) : ''
			])
		].concat(children || []));
	},

	lowPower: function() {
		return document.documentElement.getAttribute('data-vt-power') === 'low';
	},

	hidden: function() {
		return document.hidden === true;
	},

	/* ------------------------------------------------------- formatting */

	num: num,

	fmtInt: function(v) {
		if (v == null || v === '')
			return '—';
		return Math.round(num(v)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	},

	fmtCompact: function(v) {
		if (v == null || v === '')
			return '—';
		v = num(v);
		const a = Math.abs(v);
		if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 1 : 2) + 'B';
		if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
		if (a >= 1e4) return (v / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'K';
		return this.fmtInt(v);
	},

	pct: function(part, total) {
		part = num(part); total = num(total);
		return total > 0 ? part * 100 / total : null;
	},

	fmtPct: function(p, digits) {
		if (p == null || !isFinite(p))
			return '—';
		return p.toFixed(digits != null ? digits : (p >= 10 ? 1 : 2)) + '%';
	},

	fmtMs: function(v) {
		if (v == null || v === '' || !isFinite(Number(v)))
			return '—';
		v = Number(v);
		return (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' ms';
	},

	fmtKB: function(kb) {
		if (kb == null)
			return '—';
		kb = num(kb);
		if (kb >= 1048576) return (kb / 1048576).toFixed(2) + ' GiB';
		if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MiB';
		return kb + ' KiB';
	},

	fmtBytes: function(b) {
		return b == null ? '—' : this.fmtKB(Math.round(num(b) / 1024 * 10) / 10);
	},

	fmtDuration: function(s) {
		if (s == null || s === '')
			return '—';
		s = Math.max(0, Math.floor(num(s)));
		const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600),
			m = Math.floor(s % 3600 / 60), sec = s % 60;
		if (d > 0) return d + '天 ' + h + '时 ' + m + '分';
		if (h > 0) return h + '时 ' + m + '分';
		if (m > 0) return m + '分 ' + sec + '秒';
		return sec + '秒';
	},

	pad2: function(n) {
		return (n < 10 ? '0' : '') + n;
	},

	fmtClock: function(ts, withDate) {
		if (!ts)
			return '—';
		const d = new Date(num(ts) * 1000);
		const t = this.pad2(d.getHours()) + ':' + this.pad2(d.getMinutes());
		return withDate ? (this.pad2(d.getMonth() + 1) + '-' + this.pad2(d.getDate()) + ' ' + t) : t;
	},

	fmtDateTime: function(ts) {
		if (!ts)
			return '—';
		const d = new Date(num(ts) * 1000);
		return d.getFullYear() + '-' + this.pad2(d.getMonth() + 1) + '-' + this.pad2(d.getDate()) + ' ' +
			this.pad2(d.getHours()) + ':' + this.pad2(d.getMinutes()) + ':' + this.pad2(d.getSeconds());
	},

	fmtAgo: function(ts) {
		if (!ts)
			return _('从未');
		const s = Math.floor(Date.now() / 1000) - num(ts);
		if (s < 60) return _('刚刚');
		if (s < 3600) return Math.floor(s / 60) + _(' 分钟前');
		if (s < 86400) return Math.floor(s / 3600) + _(' 小时前');
		return Math.floor(s / 86400) + _(' 天前');
	},

	/* ------------------------------------------------------- validation */

	isIPv4: function(s) {
		return RE_IPV4.test(String(s || ''));
	},

	isIPv6: function(s) {
		s = String(s || '');
		if (s.indexOf(':') < 0 || !/^[0-9A-Fa-f:.]+$/.test(s))
			return false;
		if (s.indexOf('.') >= 0 && !RE_IPV4.test(s.substring(s.lastIndexOf(':') + 1)))
			return false;
		try {
			new URL('http://[' + s + ']/');
			return true;
		}
		catch (e) {
			return false;
		}
	},

	isIP: function(s) {
		return this.isIPv4(s) || this.isIPv6(s);
	},

	isDomain: function(s) {
		return RE_DOMAIN.test(String(s || ''));
	},

	/* "host", "host:port", "v6", "[v6]:port" -> { host, port, bracket } */
	splitHostPort: function(s) {
		s = String(s || '').trim();
		let m;
		if ((m = /^\[([^\]]*)\](?::(.*))?$/.exec(s)) != null)
			return { host: m[1], port: m[2] != null ? m[2] : null, bracket: true };
		if (this.isIPv6(s))
			return { host: s, port: null, bracket: false };
		const i = s.lastIndexOf(':');
		return i >= 0 ? { host: s.substring(0, i), port: s.substring(i + 1), bracket: false }
		              : { host: s, port: null, bracket: false };
	},

	isPort: function(p) {
		return /^\d{1,5}$/.test(String(p)) && +p > 0 && +p < 65536;
	},

	/* host[:port] or [v6]:port; port optional unless needPort */
	isHostPort: function(s, needPort, ipOnly) {
		const hp = this.splitHostPort(s);
		if (!hp.host)
			return false;
		if (hp.bracket ? !this.isIPv6(hp.host) : !(this.isIP(hp.host) || (!ipOnly && this.isDomain(hp.host))))
			return false;
		if (hp.port == null || hp.port === '')
			return !needPort && hp.port !== '';
		return this.isPort(hp.port);
	},

	/* "full:example.com" -> { type:'full', value:'example.com' }; bare -> type '' */
	splitRule: function(tok) {
		const m = RE_RULE_PREFIX.exec(tok || '');
		return m ? { type: m[1], value: m[2] } : { type: '', value: tok || '' };
	},

	/* returns null when OK, else a message */
	checkRuleValue: function(type, value) {
		if (!value)
			return _('域名为空');
		if (/\s/.test(value))
			return _('规则中不能包含空白字符');
		if (type === 'keyword')
			return null;
		if (type === 'regexp') {
			try { new RegExp(value); }
			catch (e) { return _('正则表达式无效：') + e.message; }
			return null;
		}
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.indexOf('/') >= 0)
			return _('请填写域名，不要包含协议或路径');
		if (!this.isDomain(value.replace(/\.$/, '')))
			return _('域名格式不合法');
		return null;
	},

	/* one line of custom-*.txt; returns { level:'err'|'warn', msg } or null */
	checkRuleLine: function(line) {
		const t = String(line || '').trim();
		if (t === '' || t.charAt(0) === '#')
			return null;
		if (/\s/.test(t))
			return { level: 'err', msg: _('一行只能写一条规则（发现空白字符）') };
		const r = this.splitRule(t);
		if (/^[a-z]+:/i.test(t) && !r.type && !/^[a-z]+:\/\//i.test(t))
			return { level: 'err', msg: _('未知前缀，仅支持 full: / domain: / keyword: / regexp:') };
		const e = this.checkRuleValue(r.type, r.value);
		if (e)
			return { level: 'err', msg: e };
		if (r.type === 'regexp')
			return { level: 'warn', msg: _('MosDNS 使用 Go RE2 语法，与 JS 正则略有差异，请确认') };
		return null;
	},

	/* -------------------------------------------- hosts.txt (lossless) */

	/* Each line becomes one entry:
	 *   { kind:'blank'|'comment'|'rule'|'invalid', raw, dirty,
	 *     text (comment body),
	 *     enabled, type, domain, ips[], comment (inline), hasInline }
	 * Untouched entries serialize back to their exact raw text. */
	parseHosts: function(text) {
		text = String(text || '');
		const trailingNL = /\n$/.test(text);
		const lines = text.replace(/\r\n?/g, '\n').split('\n');
		if (trailingNL || (lines.length === 1 && lines[0] === ''))
			lines.pop();
		let uid = 0;
		return {
			trailingNL: trailingNL || lines.length === 0,
			entries: lines.map(L.bind(function(raw) {
				const e = this.parseHostsLine(raw);
				e.uid = ++uid;
				return e;
			}, this))
		};
	},

	parseHostsLine: function(raw) {
		const t = raw.trim();
		let m, r;
		if (t === '')
			return { kind: 'blank', raw: raw, dirty: false };
		if ((m = /^#\s*\[disabled\]\s*(.*)$/i.exec(t)) != null) {
			r = this.parseRuleBody(m[1]);
			if (r)
				return Object.assign(r, { kind: 'rule', enabled: false, raw: raw, dirty: false });
		}
		if (t.charAt(0) === '#')
			return { kind: 'comment', text: t.replace(/^#\s?/, ''), raw: raw, dirty: false };
		r = this.parseRuleBody(t);
		if (r)
			return Object.assign(r, { kind: 'rule', enabled: true, raw: raw, dirty: false });
		return { kind: 'invalid', text: t, raw: raw, dirty: false };
	},

	parseRuleBody: function(s) {
		let comment = '', hasInline = false;
		const hi = s.indexOf('#');
		if (hi >= 0) {
			comment = s.substring(hi + 1).trim();
			s = s.substring(0, hi);
			hasInline = true;
		}
		const f = s.trim().split(/\s+/).filter(function(x) { return x !== ''; });
		if (f.length < 1)
			return null;
		const tk = this.splitRule(f[0]);
		return { type: tk.type, domain: tk.value, ips: f.slice(1), comment: comment, hasInline: hasInline };
	},

	ruleText: function(e) {
		let s = (e.type ? e.type + ':' : '') + e.domain;
		if (e.ips && e.ips.length)
			s += ' ' + e.ips.join(' ');
		if (e.comment && (e.hasInline || INLINE_COMMENT_OK))
			s += ' # ' + e.comment;
		return e.enabled === false ? DISABLED_TAG + s : s;
	},

	serializeEntry: function(e) {
		if (!e.dirty && e.raw != null)
			return e.raw;
		switch (e.kind) {
		case 'blank':   return '';
		case 'comment': return '# ' + String(e.text || '').replace(/[\r\n]+/g, ' ');
		case 'rule':    return this.ruleText(e);
		default:        return e.raw != null ? e.raw : String(e.text || '');
		}
	},

	serializeHosts: function(doc) {
		const out = doc.entries.map(L.bind(this.serializeEntry, this)).join('\n');
		return out + ((doc.trailingNL && doc.entries.length) ? '\n' : '');
	},

	/* returns [] or list of { level, msg } */
	checkHostsEntry: function(e) {
		const errs = [];
		if (e.kind === 'invalid') {
			errs.push({ level: 'err', msg: _('无法解析的行') });
			return errs;
		}
		if (e.kind !== 'rule')
			return errs;
		if (e.type && e.type !== 'full' && e.type !== 'domain' && e.type !== 'keyword' && e.type !== 'regexp')
			errs.push({ level: 'err', msg: _('未知匹配类型') });
		const de = this.checkRuleValue(e.type, e.domain);
		if (de)
			errs.push({ level: 'err', msg: de });
		if (!e.ips || !e.ips.length)
			errs.push({ level: 'err', msg: _('至少需要一个 IP 地址') });
		const seen = {};
		(e.ips || []).forEach(L.bind(function(ip) {
			if (!this.isIP(ip))
				errs.push({ level: 'err', msg: _('IP 地址不合法：') + ip });
			else if (seen[ip.toLowerCase()])
				errs.push({ level: 'warn', msg: _('重复的 IP：') + ip });
			seen[ip.toLowerCase()] = true;
		}, this));
		return errs;
	},

	/* ------------------------------------------------------- upstreams */

	protoOf: function(addr) {
		const m = /^([a-z0-9]+):\/\//i.exec(String(addr || ''));
		const s = m ? m[1].toLowerCase() : 'udp';
		return ({ quic: 'DoQ', doq: 'DoQ', https: 'DoH', h3: 'DoH3', tls: 'DoT', tcp: 'TCP', udp: 'UDP' })[s] || s.toUpperCase();
	},

	/* returns list of messages (empty = valid) */
	checkUpstream: function(c) {
		const errs = [];
		const addr = String(c.addr || '').trim();
		if (!addr) {
			errs.push(_('地址 (addr) 不能为空'));
			return errs;
		}
		const m = /^([a-z0-9]+):\/\/(.*)$/i.exec(addr);
		const scheme = m ? m[1].toLowerCase() : 'udp';
		let rest = m ? m[2] : addr;
		if ([ 'udp', 'tcp', 'tls', 'https', 'h3', 'quic', 'doq' ].indexOf(scheme) < 0)
			errs.push(_('不支持的协议：') + scheme);
		if (scheme === 'https' || scheme === 'h3') {
			const si = rest.indexOf('/');
			if (si < 0)
				errs.push(_('DoH 地址需要包含路径，如 https://1.12.12.12/dns-query'));
			else
				rest = rest.substring(0, si);
		}
		if (!this.isHostPort(rest, false))
			errs.push(_('地址中的主机或端口不合法：') + rest);
		if (c.dial_addr && !this.isHostPort(c.dial_addr, false, true))
			errs.push(_('dial_addr 需为 IP、IP:端口 或 [IPv6]:端口'));
		if (c.socks5 && !this.isHostPort(String(c.socks5).trim(), true))
			errs.push(_('socks5 需为 主机:端口'));
		if (c.socks5 && (scheme === 'udp' || scheme === 'quic' || scheme === 'doq' || scheme === 'h3'))
			errs.push(_('socks5 仅支持 TCP 类协议（TCP / DoT / DoH）'));
		if (c.idle_timeout != null && c.idle_timeout !== '' &&
		    (!/^\d+$/.test(String(c.idle_timeout)) || +c.idle_timeout > 3600))
			errs.push(_('idle_timeout 需为 0–3600 的整数（秒）'));
		return errs;
	},

	/* ---------------------------------------------------------- widgets */

	badge: function(text, tone, title) {
		return E('span', { 'class': 'mdns-badge' + (tone ? ' is-' + tone : ''), 'title': title || null }, text);
	},

	dot: function(tone) {
		return E('span', { 'class': 'mdns-dot is-' + (tone || 'off') });
	},

	button: function(label, cls, fn, title) {
		return E('button', {
			'class': 'btn cbi-button ' + (cls || ''),
			'title': title || null,
			'click': fn ? ui.createHandlerFn(this, fn) : null
		}, label);
	},

	/* toggle switch bound to a checkbox */
	switcher: function(checked, onchange, title) {
		const input = E('input', { 'type': 'checkbox', 'checked': checked ? '' : null });
		input.addEventListener('change', function(ev) { onchange(ev.target.checked, ev); });
		return E('label', { 'class': 'mdns-switch', 'title': title || null }, [ input, E('span', { 'class': 'mdns-switch-track' }) ]);
	},

	segmented: function(options, current, onpick) {
		const box = E('div', { 'class': 'mdns-seg', 'role': 'tablist' });
		options.forEach(function(o) {
			const b = E('button', {
				'type': 'button',
				'class': 'mdns-seg-btn' + (o.value === current ? ' is-on' : ''),
				'data-value': o.value,
				'title': o.title || null,
				'click': function(ev) {
					box.querySelectorAll('.mdns-seg-btn').forEach(function(x) { x.classList.toggle('is-on', x === b); });
					onpick(o.value, ev);
				}
			}, o.label);
			box.appendChild(b);
		});
		return box;
	},

	notify: function(ok, msg) {
		if (ok)
			ui.addTimeLimitedNotification(null, E('p', {}, msg), 4000, 'info');
		else
			ui.addNotification(null, E('p', {}, msg), 'danger');
	},

	confirm: function(title, body, okLabel, okClass) {
		return new Promise(function(resolve) {
			ui.showModal(title, [
				E('div', { 'class': 'mdns-root mdns-modal-body' }, Array.isArray(body) ? body : [ E('p', {}, body) ]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': function() { ui.hideModal(); resolve(false); } }, _('取消')),
					' ',
					E('button', { 'class': 'btn ' + (okClass || 'cbi-button-action'), 'click': function() { ui.hideModal(); resolve(true); } }, okLabel || _('确定'))
				])
			]);
		});
	},

	/* Busy modal for a single RPC that validates, backs up, writes,
	 * restarts and probes. Renders the stage reached from the result. */
	runApply: function(title, promise, opts) {
		opts = opts || {};
		const steps = opts.steps || [
			[ 'validate', _('语法校验') ],
			[ 'backup', _('备份 .bak') ],
			[ 'write', _('原子写入') ],
			[ 'restart', _('重启 MosDNS') ],
			[ 'alive', _('存活探测 (:53 / API)') ]
		];
		const list = E('ol', { 'class': 'mdns-steps' }, steps.map(function(s) {
			return E('li', { 'class': 'is-run', 'data-stage': s[0] }, [ E('span', { 'class': 'mdns-step-ico' }), E('span', {}, s[1]) ]);
		}));
		const detail = E('div', { 'class': 'mdns-apply-detail' });
		const actions = E('div', { 'class': 'right' });
		ui.showModal(title, [
			E('div', { 'class': 'mdns-root mdns-apply' }, [
				E('p', { 'class': 'spinning' }, opts.busyText || _('正在应用，期间 DNS 可能短暂中断（约 1–3 秒）…')),
				list, detail
			]),
			actions
		]);

		return Promise.resolve(promise).then(L.bind(function(res) {
			res = res || { ok: false, error: _('后端无响应') };
			const box = list.parentNode;
			const spin = box.querySelector('.spinning');
			const failAt = res.ok ? -1 : steps.findIndex(function(s) { return s[0] === res.stage; });

			list.querySelectorAll('li').forEach(function(li, i) {
				li.classList.remove('is-run');
				if (res.ok || (failAt >= 0 && i < failAt))
					li.classList.add('is-ok');
				else if (i === failAt || (failAt < 0 && i === 0))
					li.classList.add('is-err');
				else
					li.classList.add('is-skip');
			});

			if (res.ok) {
				spin.className = 'mdns-apply-msg is-ok';
				spin.textContent = opts.okText || (_('已生效') + (res.pid ? '（PID ' + res.pid + '）' : ''));
			}
			else {
				spin.className = 'mdns-apply-msg is-err';
				spin.textContent = res.stage === 'conflict'
					? _('文件已被其他进程修改（例如规则更新脚本），已取消保存。请重新加载页面后再编辑。')
					: /timed? ?out|timeout/i.test(String(res.error || '')) && !res.stage
						? _('请求超时：后端可能仍在重启或回滚中，请约 10 秒后刷新页面确认结果。')
						: (res.error || _('应用失败'));
			}

			if (res.rolled_back)
				detail.appendChild(E('div', { 'class': 'mdns-callout is-warn' },
					_('已自动从 .bak 回滚并重新拉起 MosDNS，现网 DNS 保持原配置。')));

			if (Array.isArray(res.errors) && res.errors.length)
				detail.appendChild(E('ul', { 'class': 'mdns-errlist' }, res.errors.slice(0, 50).map(function(e) {
					return E('li', {}, [
						E('code', {}, _('第 ') + (e.line != null ? e.line : '?') + _(' 行')), ' ',
						e.text ? E('code', { 'class': 'mdns-mono' }, e.text) : '', ' ',
						E('span', {}, e.msg || e.reason || '')
					]);
				})));

			if (Array.isArray(res.log_tail) && res.log_tail.length)
				detail.appendChild(E('details', { 'class': 'mdns-logtail', 'open': res.ok ? null : '' }, [
					E('summary', {}, _('MosDNS 日志尾部')),
					E('pre', { 'class': 'mdns-mono' }, res.log_tail.join('\n'))
				]));

			actions.appendChild(E('button', { 'class': 'btn', 'click': ui.hideModal }, _('关闭')));

			if (res.ok && opts.autoClose !== false && !(res.log_tail && res.log_tail.length && opts.keepLog))
				window.setTimeout(function() {
					if (document.body.contains(list)) ui.hideModal();
				}, 1600);

			if (res.ok)
				this.notify(true, opts.okText || _('已保存并重启生效'));

			return res;
		}, this));
	}
});
