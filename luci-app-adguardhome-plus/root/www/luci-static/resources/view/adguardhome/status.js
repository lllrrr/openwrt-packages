'use strict';
'require baseclass';
'require poll';
'require rpc';
'require ui';
'require view/adguardhome/theme as theme';

var pluginVersion = 'dev';
var releaseRepo = 'Arthur97172/luci-app-adguardhome-plus';
var repositoryURL = 'https://github.com/' + releaseRepo;

var callCoreInfo = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getCoreInfo',
	expect: { '': {} },
	reject: true
});

var callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name', 'verbose' ],
	expect: { '': {} },
	reject: true
});

var callRedirectStatus = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getRedirectStatus',
	expect: { '': {} },
	reject: true
});

function versionParts(tag) {
	// Release tags are "1.0.0-r1"; the path also accepts a "v" prefix and a
	// plain "-1" so an installed pluginVersion (v1.0.0-1) compares correctly.
	var parts = typeof tag === 'string' && /^v?(\d+)\.(\d+)\.(\d+)(?:-r?(\d+))?$/.exec(tag);
	return parts ? [ parts[1], parts[2], parts[3], parts[4] || 0 ].map(Number) : null;
}

function isNewer(tag, installed) {
	var latest = versionParts(tag), current = versionParts(installed);
	if (!latest || !current)
		return false;
	for (var i = 0; i < current.length; i++)
		if (latest[i] !== current[i])
			return latest[i] > current[i];
	return false;
}

function releaseSummary(body) {
	var summaries = Array.from(body.matchAll(/^> \[!IMPORTANT\]\s*\n((?:>[^\n]*(?:\n|$))+)/gm),
		function(match) { return match[1].replace(/^> ?/gm, '').replace(/\x60/g, '').trim(); });
	var chinese = /^zh(?:[-_]|$)/i.test(document.documentElement.lang || L.env.lang || '');
	return summaries.find(function(text) { return /[\u4e00-\u9fff]/.test(text) === chinese; }) || '';
}

var releaseCacheKey = 'adguardhome.latestRelease.' + releaseRepo;
var seenReleaseKey = 'adguardhome.seenRelease.' + releaseRepo;
var releaseCache = null;
var releaseBadge = null;

function cacheRelease(release, ttl) {
	releaseCache = { release: release, until: Date.now() + ttl };
	try { localStorage.setItem(releaseCacheKey, JSON.stringify(releaseCache)); } catch (e) {}
	return releaseCache;
}

async function checkPluginRelease() {
	var now = Date.now();
	try {
		var stored = JSON.parse(localStorage.getItem(releaseCacheKey));
		if (stored && stored.until > now && stored.until <= now + 3600000)
			return stored;
	} catch (e) {}
	// 浏览器禁用存储时, 同一页面仍按相同的间隔检查.
	if (releaseCache && releaseCache.until > now && releaseCache.until <= now + 3600000)
		return releaseCache;

	// 先让其他选项卡看到冷却时间, 即使切页中断请求也不会立即重发.
	var cooldown = cacheRelease(null, 300000);
	var controller = new AbortController();
	var timeout = setTimeout(function() { controller.abort(); }, 10000);
	try {
		var response = await fetch('https://api.github.com/repos/' + releaseRepo + '/releases/latest', {
			credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal
		});
		if (response.ok) {
			var data = await response.json();
			if (!data.draft && !data.prerelease && versionParts(data.tag_name))
				return cacheRelease({ tag: data.tag_name, body: String(data.body || '').slice(0, 24000) }, 3600000);
		}
	} catch (e) {} finally {
		clearTimeout(timeout);
	}
	return cooldown;
}

function showReleaseNotes(release) {
	ui.showModal(_('LuCI plugin update available'), [
		E('div', { 'class': 'agh-release-versions' }, [
			E('span', {}, pluginVersion), E('span', { 'aria-hidden': 'true' }, '→'), E('strong', {}, release.tag)
		]),
		E('p', { 'class': 'agh-release-summary' }, [releaseSummary(release.body || '')]),
		E('div', { 'class': 'right agh-release-actions' }, [
			E('a', { 'href': repositoryURL + '/releases/tag/' + release.tag,
				'target': '_blank', 'rel': 'noopener noreferrer' }, _('View release notes')),
			E('button', { 'type': 'button', 'class': 'btn', 'click': function() { ui.hideModal(); } }, _('Cancel'))
		])
	], 'agh-release-dialog');
}

function getReleaseBadge() {
	if (releaseBadge)
		return releaseBadge;
	var release, seenTag, timer, checking = false;
	try { seenTag = localStorage.getItem(seenReleaseKey); } catch (e) {}
	var button = E('button', { 'type': 'button', 'class': 'agh-badge agh-release-badge',
		'aria-haspopup': 'dialog', 'click': function() {
			if (!release)
				return;
			seenTag = release.tag;
			button.classList.remove('agh-unread');
			try { localStorage.setItem(seenReleaseKey, seenTag); } catch (e) {}
			showReleaseNotes(release);
		} }, _('New version'));
	button.style.display = 'none';
	releaseBadge = button;

	async function refresh() {
		if (checking)
			return;
		checking = true;
		try {
			var entry = await checkPluginRelease();
			release = entry.release && isNewer(entry.release.tag, pluginVersion) ? entry.release : null;
			button.style.display = release ? 'inline-flex' : 'none';
			button.classList.toggle('agh-unread', !!release && seenTag !== release.tag);
			clearTimeout(timer);
			timer = setTimeout(refresh, Math.max(1, entry.until - Date.now()));
		} finally {
			checking = false;
		}
	}

	window.addEventListener('storage', function(event) {
		if (event.key === releaseCacheKey)
			refresh();
		else if (event.key === seenReleaseKey) {
			seenTag = event.newValue;
			button.classList.toggle('agh-unread', !!release && seenTag !== release.tag);
		}
	});
	refresh();
	return button;
}

function modeLabel(mode) {
	return {
		none: _('Do not handle DNS'),
		'dnsmasq-upstream': _('Run as dnsmasq upstream server'),
		redirect: _('Forward port 53 requests through the firewall'),
		exchange: _('Use port 53 instead of dnsmasq')
	}[mode] || _('Status unavailable');
}

function coreIsRunning(services, binpath) {
	var instances = services.AdGuardHome && services.AdGuardHome.instances;
	if (!instances)
		return false;

	return Object.keys(instances).some(function(name) {
		var instance = instances[name];
		return instance.running === true && Array.isArray(instance.command) && instance.command[0] === binpath;
	});
}

return baseclass.extend({
	pluginVersion: pluginVersion,
	repositoryURL: repositoryURL,
	render: function(options) {
		theme.start();
		var onState = options && options.onState;
		var actions = options && options.actions;
		var coreLabel = _('Core version');
		var coreBadge = E('span', { 'class': 'agh-badge agh-badge--neutral' }, _('Collecting data...'));
		var pluginBadge = E('span', { 'class': 'agh-badge agh-badge--neutral' }, pluginVersion);
		var serviceBadge = E('span', { 'class': 'agh-badge agh-badge--neutral' }, _('Collecting data...'));
		var redirectBadge = E('span', { 'class': 'agh-badge agh-badge--neutral' }, _('Collecting data...'));
		var webButton = E('button', {
			'class': 'btn cbi-button agh-weblink', 'type': 'button', 'disabled': 'disabled'
		}, _('AdGuardHome Web'));
		var portBadge = E('span', { 'class': 'agh-badge agh-badge--neutral' }, '3000');
		var configBadge = E('span', { 'class': 'agh-badge agh-badge--neutral' }, _('Collecting data...'));

		// Every item gets its own titled line so the overview reads top to bottom.
		function statusRow(label, value) {
			return E('div', { 'class': 'agh-status-row' }, [
				E('span', { 'class': 'agh-status-label' }, label),
				E('div', { 'class': 'agh-status-value' }, [value])
			]);
		}
		var rows = E('div', { 'class': 'agh-status-rows' }, [
			statusRow(coreLabel, coreBadge),
			statusRow(_('Plugin version'), pluginBadge),
			statusRow(_('Service status'), serviceBadge),
			statusRow(_('Config File'), configBadge),
			statusRow(_('DNS handling mode'), redirectBadge),
			statusRow(_('Control Panel port'), portBadge),
			statusRow(_('Control Panel'), webButton)
		]);

		var summary = E('summary', { 'class': 'agh-status-summary' }, [
			E('span', { 'class': 'agh-status-caption' }, _('Status', 'AdGuard Home status')),
			versionParts(pluginVersion) ? getReleaseBadge() : '',
			actions && actions.length ? E('span', { 'class': 'agh-status-actions' }, actions) : '',
			E('span', { 'class': 'agh-status-chevron', 'aria-hidden': 'true' }, '')
		]);
		var details = E('details', { 'class': 'agh-status-details', 'open': 'open' }, [summary, rows]);
		var node = E('div', { 'class': 'cbi-section agh-status-card' }, [details]);

		var webPort = '3000';

		function syncWebButton(running) {
			var valid = /^[0-9]+$/.test(webPort) && +webPort >= 1 && +webPort <= 65535;
			var enabled = valid && running === true;
			portBadge.textContent = valid ? String(+webPort) : _('Status unavailable');
			webButton.disabled = !enabled;
			webButton.onclick = enabled ? function() {
				var host = window.location.hostname;
				if (host.indexOf(':') >= 0 && host.charAt(0) !== '[')
					host = '[' + host + ']';
				window.open('http://' + host + ':' + webPort + '/');
			} : null;
		}

		function setWebPort(port, running) {
			webPort = port;
			syncWebButton(running);
		}
		setWebPort('3000', false);

		// On phones the status header folds into one line; it stays expanded
		// on wider screens.
		var narrow = window.matchMedia ? window.matchMedia('(max-width: 600px)') : null;
		function syncCollapsed() {
			if (!narrow)
				return;
			if (narrow.matches)
				details.removeAttribute('open');
			else
				details.setAttribute('open', 'open');
		}
		syncCollapsed();
		if (narrow && narrow.addEventListener)
			narrow.addEventListener('change', syncCollapsed);

		// On wider screens the caption is a plain title, not a collapse control;
		// the badges stay visible through the CSS regardless of the open state.
		summary.addEventListener('click', function(event) {
			if (!narrow || !narrow.matches)
				event.preventDefault();
		});

		function setBadge(badge, label, state) {
			badge.textContent = label;
			badge.className = 'agh-badge ' + (
				state === 'pending' ? 'agh-badge--pending' :
				state === true ? 'agh-badge--ok' :
				state === false ? 'agh-badge--bad' : 'agh-badge--neutral');
		}

		var coreRequest = 0;

		function readCoreInfo(retrying) {
			var request = ++coreRequest;
			return callCoreInfo().then(function(info) {
				if (request !== coreRequest)
					return;

				if (info.config_exists)
					setBadge(configBadge, _('config file exists'), true);
				else
					setBadge(configBadge, _('no config'), false);

				if (!info.core_exists) {
					setBadge(coreBadge, _('no core'), false);
					return;
				}

				if (info.version) {
					setBadge(coreBadge, info.version, true);
					return;
				}

				// 一次探测失败可能只是因为核心正忙 (更新、恢复或刚启动). 先显示中性状态
				// 并重试一次, 避免把临时失败当成核心损坏.
				if (!retrying) {
					setBadge(coreBadge, _('Reading core version...'), 'pending');
					return new Promise(function(resolve) { window.setTimeout(resolve, 1200); }).then(function() {
						if (request !== coreRequest)
							return;
						return readCoreInfo(true);
					});
				}

				setBadge(coreBadge, _('core error'), false);
			}).catch(function() {
				if (request !== coreRequest)
					return;
				setBadge(coreBadge, _('Status unavailable'), null);
				setBadge(configBadge, _('Status unavailable'), null);
			});
		}

		function refreshCore() {
			return readCoreInfo(false);
		}

		var storageKey = 'adguardhome.pendingSwitch';
		var pending = null;
		var generation = 0;
		var stable = 0;
		var nextRefresh = 0;
		var inFlight = null;
		try {
			var saved = JSON.parse(sessionStorage.getItem(storageKey));
			if (saved && typeof saved.mode === 'string' && typeof saved.enabled === 'boolean' &&
				typeof saved.started === 'number')
				pending = saved;
		} catch (e) {}

		function remember() {
			try {
				if (pending)
					sessionStorage.setItem(storageKey, JSON.stringify(pending));
				else
					sessionStorage.removeItem(storageKey);
			} catch (e) {}
		}

		function showPending(running) {
			var label = Date.now() - pending.started >= 30000
				? _('Switch not completed; check the log') : _('Switching');
			if (typeof running === 'boolean')
				setBadge(serviceBadge, running ? _('RUNNING') : _('NOT RUNNING'), running);
			else
				setBadge(serviceBadge, _('Checking service…'), 'pending');
			syncWebButton(running === true);
			setBadge(redirectBadge, label, 'pending');
		}

		function beginSwitch(target) {
			generation++;
			stable = 0;
			nextRefresh = 0;
			pending = { mode: target.mode, enabled: target.enabled, started: Date.now() };
			remember();
			showPending();
		}

		function cancelSwitch() {
			generation++;
			pending = null;
			stable = 0;
			nextRefresh = 0;
			remember();
			return refreshStatus();
		}

		function matches(info, running, target) {
			if (info.busy || info.mode !== target.mode || info.enabled !== target.enabled ||
			    running !== target.enabled)
				return false;
			// "不接管 DNS" needs no rules. On the first start there is no YAML yet,
			// so the init script records old_enabled as 0 and the redirect layer
			// never catches up until a mode is applied again. The actual redirect
			// flag is what matters here, not that bookkeeping.
			if (target.enabled ? target.mode !== 'none' && (!info.applied_enabled || info.applied_mode !== target.mode)
			                   : info.applied_enabled)
				return false;
			return info.redirected === (target.enabled && target.mode !== 'none');
		}

		function refreshStatus() {
			if (inFlight)
				return inFlight;
			var currentGeneration = generation;
			var requestedAt = Date.now();
			inFlight = Promise.all([callRedirectStatus(), callServiceList('AdGuardHome', true)]).then(function(results) {
				if (currentGeneration !== generation)
					return;
				var info = results[0];
				var running = coreIsRunning(results[1], info.binpath);
				setWebPort(info.httpport || '3000', running);
				if (onState)
					onState(info, running);
				// Recover switching feedback after navigation or an apply from another page.
				// An enabled/applied_enabled mismatch alone is not a pending switch: the
				// init script records old_enabled as 0 when it first starts without a config.
				if (!pending && (info.busy || info.mode !== info.applied_mode))
					beginSwitch(info);
				if (pending) {
					stable = matches(info, running, pending) ? stable + 1 : 0;
					// Two consecutive samples avoid declaring a short-lived process healthy.
					if (stable < 2) {
						showPending(running);
						return;
					}
					pending = null;
					remember();
				}
				setBadge(serviceBadge, running ? _('RUNNING') : _('NOT RUNNING'), running);
				var active = info.redirected && running && info.mode === info.applied_mode;
				var label = modeLabel(info.mode);
				if (!info.enabled)
					label += ' (' + _('Disabled') + ')';
				else if (info.mode !== 'none' && !active)
					label += ' (' + _('Not redirect') + ')';
				setBadge(redirectBadge, label,
					!info.enabled || info.mode === 'none' ? null : active);
			}).catch(function() {
				if (currentGeneration !== generation)
					return;
				stable = 0;
				syncWebButton(false);
				if (onState)
					onState(null);
				if (pending) {
					showPending();
					setBadge(serviceBadge, _('Status unavailable'), null);
					setBadge(redirectBadge, _('Unable to read switch status') + ' (' + modeLabel(pending.mode) + ')', null);
				} else {
					setBadge(serviceBadge, _('Status unavailable'), null);
					setBadge(redirectBadge, _('Status unavailable'), null);
				}
			}).then(function() {
				nextRefresh = requestedAt + (pending ? 1000 : 3000);
				inFlight = null;
			});
			return inFlight;
		}

		if (pending)
			showPending();
		refreshCore();
		refreshStatus();
		poll.add(function() {
			if (Date.now() >= nextRefresh)
				return refreshStatus();
		}, 1);

		return { node: node, refresh: function() {
			return Promise.all([refreshCore(), refreshStatus()]);
		}, beginSwitch: beginSwitch, cancelSwitch: cancelSwitch };
	}
});
