'use strict';
'require view';
'require fs';
'require uci';
'require poll';
'require rpc';
'require ui';
'require view/amneziawg/base as base';

/*
 * Basic info: AmneziaWG service status and control, version information,
 * resource charts, service details and traffic.
 */

var TRAFFIC_POINTS = 31;

function countConfigs() {
	return L.resolveDefault(fs.list(base.CONF_DIR), null).then(function(list) {
		if (!list)
			return 0;
		return list.filter(function(f) {
			return f.type == 'file' && /\.conf$/.test(f.name);
		}).length;
	});
}

return view.extend({
	load: function() {
		uci.unload([ 'network', 'firewall' ]);
		return Promise.all([
			base.manage([ 'status' ]),
			L.resolveDefault(uci.load('network'), null),
			base.readStatus(),
			countConfigs()
		]);
	},

	render: function(data) {
		/* ---------------- top bar ---------------- */

		var topBadgeDot = E('span', { 'class': 'awg-dot awg-dot--off' });
		var topBadgeText = E('span', {}, _('Collecting data...'));
		var topBadge = E('span', { 'class': 'awg-badge awg-topbar-badge awg-badge--neutral' }, [ topBadgeDot, topBadgeText ]);

		var topbar = E('div', { 'class': 'awg-topbar awg-glass' }, [
			E('div', { 'class': 'awg-logo' }, base.icon('logo')),
			E('div', { 'class': 'awg-topbar-title-wrap' }, [
				E('div', { 'class': 'awg-topbar-title' }, 'AmneziaWG'),
				E('div', { 'class': 'awg-topbar-sub' }, _('WireGuard VPN server and tunnels'))
			]),
			E('span', { 'class': 'awg-spacer' }),
			topBadge
		]);

		/* ---------------- missing core banner ---------------- */

		var bannerDetail = E('span', { 'class': 'awg-banner-text' }, '');
		var installPageURL = L.url('admin/services/amneziawg/install');
		function goInstall() { window.location.href = installPageURL; }

		var coreBanner = E('div', { 'class': 'awg-card awg-glass awg-core-banner', 'style': 'display:none' }, [
			E('b', {}, [ base.icon('warn'), ' ', _('Core missing') ]),
			bannerDetail,
			E('button', {
				'class': 'btn cbi-button cbi-button-apply', 'type': 'button',
				'click': goInstall
			}, _('Click to install core'))
		]);

		/* ---------------- service control card ---------------- */

		var runState = E('div', { 'class': 'awg-stat-v awg-run-state' }, '● ' + _('Collecting data...'));
		var transitionText = E('span', {}, '');
		var runTransition = E('div', { 'class': 'awg-run-transition' }, [
			E('span', { 'class': 'awg-spinner' }),
			transitionText
		]);

		var powerBtn = E('button', {
			'class': 'awg-power-btn awg-breathing', 'type': 'button',
			'aria-pressed': 'false', 'title': _('Start service'), 'aria-label': _('Start service')
		}, base.icon('power'));
		var restartBtn = E('button', {
			'class': 'awg-iconbtn awg-restart-btn', 'type': 'button',
			'title': _('Restart service'), 'aria-label': _('Restart service')
		}, base.icon('refresh'));

		var runSub = E('div', { 'class': 'awg-stat-s awg-run-sub' }, '');

		var serviceCard = E('section', { 'class': 'awg-card awg-glass awg-service-card' }, [
			E('div', { 'class': 'awg-service-head' }, [
				E('h3', {}, [ base.icon('power'), ' ', _('Service control') ]),
				runState
			]),
			E('div', { 'class': 'awg-service-controls-tail' }, [ powerBtn, restartBtn ]),
			runSub,
			runTransition
		]);

		/* ---------------- version card ---------------- */

		var toolsVer = E('b', {}, '—');
		var coreVer = E('b', {}, '—');
		var luciVer = E('b', {}, base.pluginVersion);

		function verRow(label, valueEl) {
			return E('div', { 'class': 'awg-ver-row' }, [
				E('span', {}, label),
				valueEl
			]);
		}

		var verCard = E('section', {
			'class': 'awg-card awg-glass awg-ver-card',
			'role': 'button', 'tabindex': '0',
			'title': _('Manage installations'),
			'click': goInstall,
			'keydown': function(ev) {
				if (ev.key === 'Enter' || ev.key === ' ') {
					ev.preventDefault();
					goInstall();
				}
			}
		}, [
			E('h3', {}, [ base.icon('download'), ' ', _('AmneziaWG version') ]),
			E('div', { 'class': 'awg-ver-list' }, [
				verRow(_('Tools version'), toolsVer),
				verRow(_('Core version'), coreVer),
				verRow(_('LuCI plugin'), luciVer)
			])
		]);

		/* ---------------- resource usage card ---------------- */

		var RES_LOG_POINTS = 31;

		function resourcePanel(title, iconName, tone) {
			var valueEl = E('b', { 'class': 'awg-res-value' }, '—');
			var subEl = E('span', { 'class': 'awg-res-sub' }, '—');
			var plot = E('div', { 'class': 'awg-res-chart' });
			plot.innerHTML =
				'<svg class="awg-res-svg" viewBox="0 0 240 60" preserveAspectRatio="none" aria-hidden="true">' +
					'<g class="awg-res-grid">' +
						'<line x1="0" y1="6" x2="240" y2="6"/>' +
						'<line x1="0" y1="30" x2="240" y2="30"/>' +
						'<line x1="0" y1="54" x2="240" y2="54"/>' +
					'</g>' +
					'<path class="awg-res-area awg-res-' + tone + '-area"/>' +
					'<path class="awg-res-line awg-res-' + tone + '-line"/>' +
					'<circle class="awg-res-dot awg-res-' + tone + '-dot" r="3"/>' +
				'</svg>';
			var panel = E('div', { 'class': 'awg-res-panel' }, [
				E('div', { 'class': 'awg-res-head' }, [
					E('span', { 'class': 'awg-res-name' }, [ base.icon(iconName), ' ', title ]),
					valueEl
				]),
				plot,
				subEl
			]);
			var samples = [];
			for (var i = 0; i < RES_LOG_POINTS; i++)
				samples.push(0);
			return {
				panel: panel,
				valueEl: valueEl,
				subEl: subEl,
				plot: plot,
				area: plot.querySelector('.awg-res-area'),
				line: plot.querySelector('.awg-res-line'),
				dot: plot.querySelector('.awg-res-dot'),
				samples: samples
			};
		}

		var cpuRes = resourcePanel(_('AmneziaWG CPU'), 'cpu', 'cpu');
		var memRes = resourcePanel(_('AmneziaWG memory'), 'memory', 'mem');

		var resourceCard = E('section', { 'class': 'awg-card awg-glass awg-res-card' }, [
			E('h3', {}, [ base.icon('activity'), ' ', _('Resource usage') ]),
			E('div', { 'class': 'awg-res-list' }, [ cpuRes.panel, memRes.panel ])
		]);

		/* ---------------- traffic card ---------------- */

		var rateDownNum = E('b', {}, '0');
		var rateDownUnit = E('span', {}, 'B/s');
		var rateUpNum = E('b', {}, '0');
		var rateUpUnit = E('span', {}, 'B/s');
		var totalDown = E('b', {}, '—');
		var totalUp = E('b', {}, '—');

		function trafficMetric(label, dir, numEl, unitEl) {
			return E('div', { 'class': 'awg-traffic-metric' }, [
				E('span', { 'class': 'awg-traffic-metric-label' }, [
					E('i', { 'class': 'awg-swd awg-traffic-' + dir + '-bg' }), label
				]),
				E('span', { 'class': 'awg-traffic-metric-value' }, unitEl ? [ numEl, unitEl ] : [ numEl ])
			]);
		}

		var trafficMetrics = E('div', { 'class': 'awg-traffic-metrics' }, [
			E('div', { 'class': 'awg-traffic-group' }, [
				E('div', { 'class': 'awg-traffic-group-title' }, _('Current rates')),
				E('div', { 'class': 'awg-traffic-group-grid' }, [
					trafficMetric(_('Download'), 'down', rateDownNum, rateDownUnit),
					trafficMetric(_('Upload'), 'up', rateUpNum, rateUpUnit)
				])
			]),
			E('div', { 'class': 'awg-traffic-group' }, [
				E('div', { 'class': 'awg-traffic-group-title' }, _('Total since this run')),
				E('div', { 'class': 'awg-traffic-group-grid' }, [
					trafficMetric(_('Download'), 'down', totalDown),
					trafficMetric(_('Upload'), 'up', totalUp)
				])
			])
		]);

		var yAxis = E('div', { 'class': 'awg-traffic-y-axis', 'aria-hidden': 'true' }, [
			E('span', { 'style': 'top:6.25%' }, '—'),
			E('span', { 'style': 'top:28.90625%' }, '—'),
			E('span', { 'style': 'top:51.5625%' }, '—'),
			E('span', { 'style': 'top:74.21875%' }, '—'),
			E('span', { 'style': 'top:96.875%' }, '—')
		]);

		var plot = E('div', { 'class': 'awg-traffic-plot' });
		plot.innerHTML =
			'<svg id="awgTrafficChart" class="awg-traffic-mini-chart" viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">' +
				'<g class="awg-traffic-mini-grid">' +
					'<line x1="0" y1="10" x2="600" y2="10"/><line x1="0" y1="46.25" x2="600" y2="46.25"/>' +
					'<line x1="0" y1="82.5" x2="600" y2="82.5"/><line x1="0" y1="118.75" x2="600" y2="118.75"/>' +
					'<line x1="0" y1="155" x2="600" y2="155"/>' +
					'<line x1="0" y1="10" x2="0" y2="155"/><line x1="200" y1="10" x2="200" y2="155"/>' +
					'<line x1="400" y1="10" x2="400" y2="155"/><line x1="600" y1="10" x2="600" y2="155"/>' +
				'</g>' +
				'<path id="awgDownLine" class="awg-tline awg-traffic-down-line"/>' +
				'<path id="awgUpLine" class="awg-tline awg-traffic-up-line"/>' +
				'<circle id="awgDownHead" class="awg-traffic-mini-head awg-traffic-down-fill" r="4"/>' +
				'<circle id="awgUpHead" class="awg-traffic-mini-head awg-traffic-up-fill" r="4"/>' +
			'</svg>' +
			'<div class="awg-traffic-hover-guide" id="awgTrafficGuide" hidden aria-hidden="true"></div>' +
			'<div class="awg-traffic-hover-dot awg-traffic-hover-down" id="awgTrafficHoverDown" hidden aria-hidden="true"></div>' +
			'<div class="awg-traffic-hover-dot awg-traffic-hover-up" id="awgTrafficHoverUp" hidden aria-hidden="true"></div>' +
			'<div class="awg-traffic-tooltip" id="awgTrafficTip" hidden></div>';

		var xAxis = E('div', { 'class': 'awg-traffic-x-axis', 'aria-hidden': 'true' }, [
			E('span', { 'style': 'left:0' }, '-90s'),
			E('span', { 'style': 'left:33.333%' }, '-60s'),
			E('span', { 'style': 'left:66.667%' }, '-30s'),
			E('span', { 'style': 'left:100%' }, _('Now'))
		]);

		var trafficCard = E('section', { 'class': 'awg-card awg-glass awg-traffic-card' }, [
			E('h3', {}, [ base.icon('activity'), ' ', _('AmneziaWG traffic') ]),
			trafficMetrics,
			E('div', { 'class': 'awg-traffic-chart-wrap' }, [ yAxis, plot, xAxis ])
		]);

		var downLine = plot.querySelector('#awgDownLine');
		var upLine = plot.querySelector('#awgUpLine');
		var downHead = plot.querySelector('#awgDownHead');
		var upHead = plot.querySelector('#awgUpHead');
		var hoverGuide = plot.querySelector('#awgTrafficGuide');
		var hoverDown = plot.querySelector('#awgTrafficHoverDown');
		var hoverUp = plot.querySelector('#awgTrafficHoverUp');
		var hoverTip = plot.querySelector('#awgTrafficTip');

		/* ---------------- service details card ---------------- */

		var addrValue = E('code', { 'class': 'awg-code awg-break' }, '—');
		var tunnelsValue = E('span', {}, '—');
		var endpointValue = E('span', { 'class': 'awg-break' }, '—');
		var lanValue = E('code', { 'class': 'awg-code awg-break' }, '—');
		var devicesValue = E('span', {}, '—');
		var dnsValue = E('code', { 'class': 'awg-code awg-break' }, '—');
		var mtuValue = E('span', {}, '—');
		var savedConfigsValue = E('span', {}, '—');

		var detailItems = {};

		function renderDetail(item) {
			item.el.textContent = item.hidden ? '********' : item.raw;
			item.labelEl.classList.toggle('is-hidden', item.hidden);
			item.labelEl.setAttribute('aria-pressed', item.hidden ? 'true' : 'false');
			item.labelEl.title = item.hidden ? _('Click to show') : _('Click to hide');
			item.valueWrap.classList.toggle('is-masked', item.hidden);
		}

		function setDetail(key, value) {
			var item = detailItems[key];
			if (!item)
				return;
			item.raw = value == null || value === '' ? '—' : String(value);
			renderDetail(item);
		}

		function detailItem(key, label, valueEl) {
			var item = { key: key, el: valueEl, raw: '—', hidden: false };
			var labelEl = E('button', {
				'type': 'button',
				'class': 'awg-detail-label awg-detail-label-btn',
				'aria-pressed': 'false',
				'title': _('Click to hide')
			}, label);
			var valueWrap = E('div', { 'class': 'awg-detail-value' }, [ valueEl ]);
			labelEl.addEventListener('click', function() {
				item.hidden = !item.hidden;
				renderDetail(item);
			});
			item.labelEl = labelEl;
			item.valueWrap = valueWrap;
			detailItems[key] = item;
			return E('div', { 'class': 'awg-detail-item' }, [ labelEl, valueWrap ]);
		}

		var detailsCard = E('section', { 'class': 'awg-card awg-glass awg-details-card' }, [
			E('h3', {}, [ base.icon('server'), ' ', _('Service details') ]),
			E('div', { 'class': 'awg-detail-grid' }, [
				detailItem('addr', _('Address'), addrValue),
				detailItem('dns', _('DNS'), dnsValue),
				detailItem('lan', _('LAN subnet'), lanValue),
				detailItem('devices', _('Server devices'), devicesValue),
				detailItem('endpoint', _('Endpoint'), endpointValue),
				detailItem('mtu', _('MTU'), mtuValue),
				detailItem('saved', _('Client configs'), savedConfigsValue),
				detailItem('tunnels', _('Client tunnels'), tunnelsValue)
			])
		]);

		/* ---------------- state and painting ---------------- */

		var currentSt = {};
		var serviceBusy = false;

		function paintTopbar(st) {
			var up = st.state === 'up';
			topBadge.className = 'awg-badge awg-topbar-badge ' + (up ? 'awg-badge--ok' : 'awg-badge--bad');
			topBadgeDot.className = 'awg-dot ' + (up ? 'awg-dot--ok' : 'awg-dot--off');
			if (up) {
				var sec = parseInt(st.runtime_uptime, 10) || 0;
				topBadgeText.textContent = _('Running') + (sec > 0 ? ' ' + base.formatClock(sec) : '');
			} else {
				topBadgeText.textContent = _('Not running');
			}
		}

		function paintPowerButton(up, waiting) {
			powerBtn.setAttribute('aria-pressed', up ? 'true' : 'false');
			powerBtn.classList.remove('is-enabled', 'is-disabled', 'is-waiting');
			powerBtn.classList.add(waiting ? 'is-waiting' : (up ? 'is-enabled' : 'is-disabled'));
			var label = waiting ? (up ? _('Starting service') : _('Stopping service')) : (up ? _('Stop service') : _('Start service'));
			powerBtn.title = label;
			powerBtn.setAttribute('aria-label', label);
		}

		function paintService(st) {
			if (serviceBusy)
				return;
			var ready = st.tools === '1' && st.runtime === '1';
			var up = st.state === 'up';
			runState.textContent = '● ' + (up ? _('Running') : _('Not running'));
			runState.style.color = up ? 'var(--awg-ok)' : 'var(--awg-muted)';
			runSub.textContent = up ? _('Service running') : '';
			paintPowerButton(up, false);
			powerBtn.disabled = !up && !ready;
			restartBtn.disabled = !ready;
		}

		function paintVersion(st) {
			var tOk = st.tools === '1';
			var gOk = st.runtime === '1';
			toolsVer.textContent = tOk ? (st.tools_version || _('Installed')) : _('Not installed');
			toolsVer.className = tOk ? '' : 'awg-ver-missing';
			toolsVer.title = tOk && st.tools_version ? 'amneziawg-tools ' + st.tools_version : '';
			coreVer.textContent = gOk ? (st.runtime_version || _('Installed')) : _('Not installed');
			coreVer.className = gOk ? '' : 'awg-ver-missing';
			coreVer.title = gOk && st.runtime_version ? 'amneziawg-go ' + st.runtime_version : '';
			luciVer.textContent = base.pluginVersion;
			var missing = [];
			if (!tOk) missing.push('amneziawg-tools');
			if (!gOk) missing.push('amneziawg-go');
			coreBanner.style.display = missing.length ? '' : 'none';
			bannerDetail.textContent = missing.length
				? _('Missing: %s. Install them to start the service.').format(missing.join(', '))
				: '';
		}

		function paintDetails(st) {
			setDetail('addr', st.addr || '—');
			setDetail('endpoint', base.formatEndpoint(st.endpoint_host, st.port) || '—');
			setDetail('lan', st.lan_cidr || '—');
			var totalPeers = parseInt(st.peers, 10) || 0;
			var upPeers = st.state === 'up' ? (parseInt(st.peers_up, 10) || 0) : 0;
			setDetail('devices', '%d / %d %s'.format(upPeers, totalPeers, _('up')));
			setDetail('dns', st.dns || '—');
			setDetail('mtu', st.mtu ? String(st.mtu) : '—');
		}

		function paintSavedConfigs(n) {
			setDetail('saved', String(parseInt(n, 10) || 0));
		}

		/* ---------------- resources ---------------- */

		var lastCpu = 0;
		var prevCpuSample = null;

		function coreCount(st) {
			var n = parseInt(st.cpu_cores, 10);
			return Number.isFinite(n) && n > 0 ? n : 1;
		}

		function cpuSample(st) {
			var pid = st.runtime_pid == null ? '' : '' + st.runtime_pid;
			var proc = Number(st.runtime_proc_ticks);
			var total = Number(st.cpu_total_ticks);
			var cores = coreCount(st);
			if (!pid || st.runtime_proc_ticks === '' || st.runtime_proc_ticks == null)
				return null;
			return Number.isFinite(proc) && Number.isFinite(total) && total > 0 && proc >= 0
				? { pid: pid, proc: proc, total: total, cores: cores }
				: null;
		}

		function resLinePath(samples, max) {
			var d = '', n = samples.length;
			for (var j = 0; j < n; j++) {
				var x = n > 1 ? (j / (n - 1)) * 240 : 0;
				var y = 54 - Math.max(0, Math.min(1, samples[j] / max)) * 48;
				d += (j ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
			}
			return d;
		}

		function resScaleMax(samples, floor) {
			var peak = 0;
			for (var i = 0; i < samples.length; i++)
				peak = Math.max(peak, samples[i]);
			var max = floor;
			while (max < peak * 1.25 && max < 100)
				max *= 2;
			return Math.min(100, max);
		}

		function setResourceChart(res, value, pctText, subText, title, floor) {
			res.samples.push(value);
			res.samples.shift();
			var max = resScaleMax(res.samples, floor);
			var d = resLinePath(res.samples, max);
			res.line.setAttribute('d', d);
			res.area.setAttribute('d', d + 'L240 54L0 54Z');
			var last = res.samples[res.samples.length - 1];
			res.dot.setAttribute('cx', '240');
			res.dot.setAttribute('cy', (54 - Math.max(0, Math.min(1, last / max)) * 48).toFixed(1));
			res.valueEl.textContent = pctText;
			res.subEl.textContent = subText;
			res.plot.title = title || '';
		}

		function paintResources(st) {
			var cores = coreCount(st);
			var sample = cpuSample(st);
			if (sample) {
				if (prevCpuSample && sample.pid === prevCpuSample.pid) {
					if (sample.total > prevCpuSample.total && sample.proc >= prevCpuSample.proc) {
						var pct = Math.round((sample.proc - prevCpuSample.proc) * sample.cores * 1000 / (sample.total - prevCpuSample.total)) / 10;
						if (Number.isFinite(pct))
							lastCpu = Math.max(0, Math.min(100, pct));
					} else if (sample.total < prevCpuSample.total || sample.proc < prevCpuSample.proc) {
						lastCpu = 0;
					}
				} else {
					lastCpu = 0;
				}
				prevCpuSample = sample;
			} else {
				lastCpu = 0;
				prevCpuSample = null;
			}
			var cpuVal = lastCpu.toFixed(2);
			setResourceChart(cpuRes, lastCpu, sample ? lastCpu.toFixed(1) + '%' : '0%',
				(sample ? cpuVal : '0.00') + ' / ' + _('%d cores').format(cores),
				sample ? _('amneziawg-go process current CPU usage: %s of one core').format(cpuVal + '%') : _('Unavailable'),
				10);

			var mt = parseInt(st.mem_total_kb, 10) || 0;
			var rss = parseInt(st.runtime_mem_kb, 10) || 0;
			var memTitle = _('Resident memory (RSS) used by the amneziawg-go process');
			if (mt > 0 && rss > 0) {
				var memPct = Math.max(0, rss / mt) * 100;
				setResourceChart(memRes, memPct, memPct.toFixed(1) + '%',
					base.bytes(rss * 1024) + ' / ' + base.bytes(mt * 1024), memTitle, 2);
			} else if (rss > 0) {
				setResourceChart(memRes, 0, '—', base.bytes(rss * 1024), memTitle, 2);
			} else {
				setResourceChart(memRes, 0, '0%', '0 B', memTitle, 2);
			}
		}

		/* ---------------- traffic ---------------- */

		var down = [], up = [];
		for (var ti = 0; ti < TRAFFIC_POINTS; ti++) {
			down.push(0);
			up.push(0);
		}
		var prevRx = -1, prevTx = -1, prevSample = 0, prevUp = false;
		var trafficHoverRatio = null, trafficHoverMax = 4;

		function trafficPath(a, max) {
			var d = '', n = a.length;
			for (var j = 0; j < n; j++) {
				var x = n > 1 ? (j / (n - 1)) * 600 : 0;
				var y = 155 - (a[j] / max) * 145;
				d += (j ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
			}
			return d;
		}

		function trafficScaleMax(peak) {
			var max = 4;
			var target = Math.max(0, Number(peak) || 0) * 1.15;
			while (max < target)
				max *= 2;
			return max;
		}

		function updateTrafficRate(numEl, unitEl, rate) {
			var parts = base.formatRate(rate).split(' ');
			var value = parts[0];
			var unit = parts.slice(1).join(' ') || 'B/s';
			if (numEl.textContent !== value)
				numEl.textContent = value;
			if (unitEl.textContent !== unit)
				unitEl.textContent = unit;
		}

		function hideTrafficHover() {
			trafficHoverRatio = null;
			hoverGuide.hidden = true;
			hoverDown.hidden = true;
			hoverUp.hidden = true;
			hoverTip.hidden = true;
		}

		function renderTrafficHover() {
			if (trafficHoverRatio == null)
				return;
			var rect = plot.getBoundingClientRect();
			if (!rect.width || !rect.height)
				return;
			var n = down.length;
			var index = n > 1 ? Math.max(0, Math.min(n - 1, Math.round(trafficHoverRatio * (n - 1)))) : 0;
			var px = n > 1 ? (index / (n - 1)) * rect.width : 0;
			var max = trafficHoverMax || 4;
			var yDown = 155 - (down[index] / max) * 145;
			var yUp = 155 - (up[index] / max) * 145;
			var topPct = function(y) { return (Math.max(0, Math.min(160, y)) / 160 * 100).toFixed(2) + '%'; };
			hoverGuide.hidden = false;
			hoverGuide.style.left = px + 'px';
			hoverDown.hidden = false;
			hoverDown.style.left = px + 'px';
			hoverDown.style.top = topPct(yDown);
			hoverUp.hidden = false;
			hoverUp.style.left = px + 'px';
			hoverUp.style.top = topPct(yUp);
			var secondsAgo = n > 1 ? Math.round((n - 1 - index) / (n - 1) * 90) : 0;
			var head = index === n - 1 ? _('Now') : '-' + secondsAgo + 's';
			var html = '<div class="awg-traffic-tooltip-head">' + head + '</div>' +
				'<div class="awg-traffic-tooltip-row"><i class="awg-swd awg-traffic-down-bg"></i><span>' + _('Download') + '</span><b>' + base.formatRate(down[index]) + '</b></div>' +
				'<div class="awg-traffic-tooltip-row"><i class="awg-swd awg-traffic-up-bg"></i><span>' + _('Upload') + '</span><b>' + base.formatRate(up[index]) + '</b></div>';
			if (hoverTip._html !== html) {
				hoverTip.innerHTML = html;
				hoverTip._html = html;
			}
			hoverTip.hidden = false;
			var tipWidth = hoverTip.offsetWidth || 140;
			var left = px + 12;
			if (left + tipWidth > rect.width)
				left = px - tipWidth - 12;
			hoverTip.style.left = Math.max(0, Math.min(rect.width - tipWidth, left)) + 'px';
			hoverTip.style.top = '8px';
		}

		function paintTraffic(st) {
			var rx = parseInt(st.rx_bytes, 10) || 0;
			var tx = parseInt(st.tx_bytes, 10) || 0;
			var isUp = st.state === 'up';
			var now = Date.now();
			var elapsed = prevSample ? Math.max(1, (now - prevSample) / 1000) : 3;
			var vd = 0, vu = 0;
			if (prevUp && isUp && prevRx >= 0 && prevTx >= 0) {
				if (rx >= prevRx) vd = (rx - prevRx) / elapsed / 1024;
				if (tx >= prevTx) vu = (tx - prevTx) / elapsed / 1024;
			}
			prevRx = rx;
			prevTx = tx;
			prevSample = now;
			prevUp = isUp;
			down.push(vd);
			down.shift();
			up.push(vu);
			up.shift();

			updateTrafficRate(rateDownNum, rateDownUnit, vd);
			updateTrafficRate(rateUpNum, rateUpUnit, vu);
			totalDown.textContent = base.bytes(rx);
			totalUp.textContent = base.bytes(tx);

			var peak = 0;
			for (var i = 0; i < down.length; i++)
				peak = Math.max(peak, down[i], up[i]);
			var max = trafficScaleMax(peak);
			trafficHoverMax = max;
			var yTicks = [ max, max * 0.75, max * 0.5, max * 0.25, 0 ];
			var yLabels = yAxis.querySelectorAll('span');
			for (var yi = 0; yi < yLabels.length && yi < yTicks.length; yi++)
				yLabels[yi].textContent = base.formatRate(yTicks[yi]);

			downLine.setAttribute('d', trafficPath(down, max));
			upLine.setAttribute('d', trafficPath(up, max));
			var last = down.length - 1;
			downHead.setAttribute('cx', '600');
			downHead.setAttribute('cy', String(155 - (down[last] / max) * 145));
			upHead.setAttribute('cx', '600');
			upHead.setAttribute('cy', String(155 - (up[last] / max) * 145));
			renderTrafficHover();
		}

		/* ---------------- overall status ---------------- */

		function paintStatus(st) {
			currentSt = st || {};
			paintTopbar(currentSt);
			paintService(currentSt);
			paintVersion(currentSt);
			paintDetails(currentSt);
			paintResources(currentSt);
			paintTraffic(currentSt);
		}

		function refreshStatus() {
			return base.manage([ 'status' ]).then(function(out) {
				var st = base.kv(out);
				if (st.state == null)
					return null;
				paintStatus(st);
				return st;
			}).catch(function() { return null; });
		}

		function paintTunnels(status) {
			var tunnels = base.getTunnels();
			var now = Math.floor(Date.now() / 1000);
			var upCount = tunnels.filter(function(t) {
				var st = status[t['.name']];
				var hs = st ? parseInt(st.handshake, 10) || 0 : 0;
				return hs > 0 && now - hs <= 180;
			}).length;
			setDetail('tunnels', '%d / %d %s'.format(upCount, tunnels.length, _('up')));
		}

		function refreshSlow() {
			return Promise.all([
				L.resolveDefault(uci.load('network'), null).then(function() {
					return base.readStatus();
				}).then(function(status) {
					paintTunnels(status || {});
				}).catch(function() {}),
				countConfigs().then(function(n) {
					paintSavedConfigs(n);
				}).catch(function() {})
			]);
		}

		/* ---------------- service actions ---------------- */

		function serviceAction(cmd, label, wantUp) {
			if (serviceBusy)
				return Promise.resolve();
			serviceBusy = true;
			transitionText.textContent = cmd === 'restart'
				? _('Restarting service')
				: (wantUp ? _('Starting service') : _('Stopping service'));
			runTransition.classList.add('show', 'awg-breathing');
			paintPowerButton(wantUp, true);
			powerBtn.disabled = true;
			restartBtn.disabled = true;
			if (cmd === 'restart')
				restartBtn.classList.add('is-spinning');
			return base.manage([ cmd ]).then(function(out) {
				var res = base.parseResult(out);
				return refreshStatus().then(function(st) {
					if (!res.ok) {
						base.notify(res.message || base.messageForCode(res.code), 'danger');
						return;
					}
					if (!st) {
						base.notify(_('The service status could not be verified.'), 'danger');
						return;
					}
					var up = st.state === 'up';
					if (up === wantUp)
						base.notify(label, 'info');
					else if (wantUp)
						base.notify(_('The service failed to start. Check the system log.'), 'danger');
					else
						base.notify(_('The service still appears to be running.'), 'danger');
				});
			}).catch(function() {
				base.notify(_('The service status could not be verified.'), 'danger');
			}).then(function() {
				serviceBusy = false;
				runTransition.classList.remove('show', 'awg-breathing');
				restartBtn.classList.remove('is-spinning');
				if (currentSt && currentSt.state != null)
					paintService(currentSt);
				else
					refreshStatus();
			});
		}

		powerBtn.addEventListener('click', function() {
			if (serviceBusy)
				return;
			var up = currentSt.state === 'up';
			var ready = currentSt.tools === '1' && currentSt.runtime === '1';
			if (!up && !ready) {
				base.notify(_('Install amneziawg-go and amneziawg-tools first.'), 'warning');
				return;
			}
			serviceAction(up ? 'stop' : 'start', up ? _('Service stopped.') : _('Service started.'), !up);
		});

		restartBtn.addEventListener('click', function() {
			if (serviceBusy)
				return;
			if (currentSt.tools !== '1' || currentSt.runtime !== '1') {
				base.notify(_('Install amneziawg-go and amneziawg-tools first.'), 'warning');
				return;
			}
			serviceAction('restart', _('Service restarted.'), true);
		});

		/* ---------------- traffic hover ---------------- */

		function onTrafficPointer(ev) {
			var rect = plot.getBoundingClientRect();
			if (!rect.width)
				return;
			trafficHoverRatio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
			renderTrafficHover();
		}
		plot.addEventListener('pointermove', onTrafficPointer);
		plot.addEventListener('pointerdown', onTrafficPointer);
		plot.addEventListener('pointerleave', hideTrafficHover);
		plot.addEventListener('pointercancel', hideTrafficHover);

		/* ---------------- initial state and polling ---------------- */

		paintStatus(base.kv(data[0] || ''));
		paintSavedConfigs(data[3] || 0);
		paintTunnels(data[2] || {});

		poll.add(refreshStatus, 3);
		poll.add(refreshSlow, 10);

		return base.pageRoot([
			E('div', { 'class': 'awg-shell' }, [
				E('div', { 'class': 'awg-wrap' }, [
					topbar,
					E('main', { 'class': 'awg-main' }, [
						coreBanner,
						E('div', { 'class': 'awg-grid awg-g4' }, [ serviceCard, verCard, resourceCard ]),
						detailsCard,
						trafficCard
					]),
					base.versionFooter()
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
