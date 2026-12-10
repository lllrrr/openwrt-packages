'use strict';
'require baseclass';

/*
 * luci-app-mosdns-ui - dependency-free SVG charts
 *   trend(opts)  : responsive dual-axis area/line chart with crosshair tooltip
 *   donut(opts)  : ring chart with legend
 * Colours are CSS strings, normally Vantage tokens such as
 * 'var(--v-chart-1, #6f9c00)', so both light and dark modes follow the theme.
 */

const NS = 'http://www.w3.org/2000/svg';

function S(tag, attrs, children) {
	const el = document.createElementNS(NS, tag);
	for (const k in attrs || {})
		if (attrs[k] != null)
			el.setAttribute(k, attrs[k]);
	(children || []).forEach(function(c) {
		el.appendChild(typeof(c) == 'string' ? document.createTextNode(c) : c);
	});
	return el;
}

/* 1-2-2.5-5 x 10^n ceiling, so axes read in round numbers */
function niceMax(v) {
	if (!(v > 0))
		return 1;
	const p = Math.pow(10, Math.floor(Math.log10(v)));
	const f = v / p;
	const n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
	return n * p;
}

function defFmt(v) {
	v = Number(v) || 0;
	if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
	if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
	return String(Math.round(v * 10) / 10);
}

function defTime(ts) {
	const d = new Date(ts * 1000);
	return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
}

/* Split a value list into runs of non-null points: [[i, v], ...][] */
function runs(values) {
	const out = [];
	let cur = null;
	values.forEach(function(v, i) {
		if (v == null || !isFinite(v)) { cur = null; return; }
		if (!cur) { cur = []; out.push(cur); }
		cur.push([ i, +v ]);
	});
	return out;
}

return baseclass.extend({
	niceMax: niceMax,

	/*
	 * opts = {
	 *   height: 240,
	 *   times: [ts, ...],                       // unix seconds, x axis
	 *   series: [{ key, label, color, axis: 'left'|'right', values: [...], area: true }],
	 *   fmtY: fn(v), fmtTime: fn(ts), fmtTip: fn(ts), empty: 'text'
	 * }
	 * Returns a node; node.update(opts) redraws with new data.
	 */
	trend: function(opts) {
		const wrap = E('div', { 'class': 'mdns-chart' });
		const tip = E('div', { 'class': 'mdns-tip', 'hidden': '' });
		let state = opts, lastW = 0;

		function draw() {
			const o = state || {};
			const times = o.times || [];
			const series = (o.series || []).filter(function(s) { return !s.hidden; });
			const n = times.length;
			const W = Math.max(280, Math.floor(wrap.clientWidth || 640));
			const H = o.height || 240;
			const dual = series.some(function(s) { return s.axis === 'right'; });
			const fmtY = o.fmtY || defFmt, fmtT = o.fmtTime || defTime;
			const pad = { l: 46, r: dual ? 46 : 14, t: 14, b: 26 };
			const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;

			lastW = W;
			while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
			wrap.appendChild(tip);
			tip.hidden = true;

			const svg = S('svg', { 'class': 'mdns-svg', 'viewBox': '0 0 ' + W + ' ' + H, 'width': W, 'height': H, 'role': 'img' });
			wrap.insertBefore(svg, tip);

			if (n < 2) {
				svg.appendChild(S('text', { 'x': W / 2, 'y': H / 2, 'class': 'mdns-svg-empty', 'text-anchor': 'middle' },
					[ o.empty || '暂无数据' ]));
				return;
			}

			const max = { left: 0, right: 0 };
			series.forEach(function(s) {
				const ax = s.axis === 'right' ? 'right' : 'left';
				(s.values || []).forEach(function(v) { if (v != null && +v > max[ax]) max[ax] = +v; });
			});
			max.left = niceMax(max.left);
			max.right = niceMax(max.right);

			const X = function(i) { return pad.l + i * iw / (n - 1); };
			const Y = function(v, ax) { return pad.t + ih - (v / max[ax]) * ih; };

			/* grid + y labels */
			const grid = S('g', { 'class': 'mdns-svg-grid' });
			const TICKS = 4;
			for (let t = 0; t <= TICKS; t++) {
				const y = pad.t + ih - ih * t / TICKS;
				grid.appendChild(S('line', { 'x1': pad.l, 'x2': W - pad.r, 'y1': y, 'y2': y }));
				grid.appendChild(S('text', { 'x': pad.l - 6, 'y': y + 3.5, 'text-anchor': 'end', 'class': 'mdns-svg-axis' },
					[ fmtY(max.left * t / TICKS) ]));
				if (dual) {
					const rs = series.find(function(s) { return s.axis === 'right'; });
					grid.appendChild(S('text', { 'x': W - pad.r + 6, 'y': y + 3.5, 'text-anchor': 'start', 'class': 'mdns-svg-axis',
						'style': rs ? 'fill:' + rs.color : null }, [ fmtY(max.right * t / TICKS) ]));
				}
			}

			/* x labels: about one per 110px */
			const xl = Math.max(2, Math.min(n, Math.floor(iw / 110) + 1));
			for (let k = 0; k < xl; k++) {
				const i = Math.round(k * (n - 1) / (xl - 1));
				grid.appendChild(S('text', { 'x': X(i), 'y': H - 8, 'class': 'mdns-svg-axis',
					'text-anchor': k === 0 ? 'start' : (k === xl - 1 ? 'end' : 'middle') }, [ fmtT(times[i]) ]));
			}
			svg.appendChild(grid);

			/* series: area under, line over */
			const base = pad.t + ih;
			series.forEach(function(s) {
				const ax = s.axis === 'right' ? 'right' : 'left';
				const g = S('g', { 'class': 'mdns-svg-series', 'data-key': s.key });
				runs(s.values || []).forEach(function(run) {
					const pts = run.map(function(p) { return X(p[0]).toFixed(1) + ',' + Y(p[1], ax).toFixed(1); });
					if (s.area !== false && run.length > 1)
						g.appendChild(S('path', {
							'class': 'mdns-svg-area',
							'd': 'M' + X(run[0][0]).toFixed(1) + ',' + base + ' L' + pts.join(' L') + ' L' + X(run[run.length - 1][0]).toFixed(1) + ',' + base + ' Z',
							'style': 'fill:' + s.color
						}));
					g.appendChild(S(run.length > 1 ? 'path' : 'circle', run.length > 1
						? { 'class': 'mdns-svg-line', 'd': 'M' + pts.join(' L'), 'style': 'stroke:' + s.color }
						: { 'class': 'mdns-svg-pt', 'cx': X(run[0][0]), 'cy': Y(run[0][1], ax), 'r': 2.5, 'style': 'fill:' + s.color }));
				});
				svg.appendChild(g);
			});

			/* hover layer */
			const cross = S('line', { 'class': 'mdns-svg-cross', 'y1': pad.t, 'y2': base, 'visibility': 'hidden' });
			const dots = series.map(function(s) {
				return S('circle', { 'class': 'mdns-svg-dot', 'r': 3.5, 'visibility': 'hidden', 'style': 'stroke:' + s.color });
			});
			const hit = S('rect', { 'x': pad.l, 'y': pad.t, 'width': iw, 'height': ih, 'class': 'mdns-svg-hit' });
			svg.appendChild(cross);
			dots.forEach(function(d) { svg.appendChild(d); });
			svg.appendChild(hit);

			function hide() {
				cross.setAttribute('visibility', 'hidden');
				dots.forEach(function(d) { d.setAttribute('visibility', 'hidden'); });
				tip.hidden = true;
			}

			function move(ev) {
				const r = svg.getBoundingClientRect();
				const sx = (ev.clientX - r.left) * (W / r.width);
				const i = Math.max(0, Math.min(n - 1, Math.round((sx - pad.l) / (iw / (n - 1)))));
				const x = X(i);
				cross.setAttribute('x1', x);
				cross.setAttribute('x2', x);
				cross.setAttribute('visibility', 'visible');

				const rows = [];
				series.forEach(function(s, k) {
					const v = (s.values || [])[i];
					const ax = s.axis === 'right' ? 'right' : 'left';
					if (v == null) { dots[k].setAttribute('visibility', 'hidden'); }
					else {
						dots[k].setAttribute('cx', x);
						dots[k].setAttribute('cy', Y(+v, ax));
						dots[k].setAttribute('visibility', 'visible');
					}
					rows.push(E('div', { 'class': 'mdns-tip-row' }, [
						E('i', { 'style': 'background:' + s.color }),
						E('span', {}, s.label),
						E('b', {}, v == null ? '—' : (s.fmt || fmtY)(v))
					]));
				});
				if (o.extraTip) {
					const extra = o.extraTip(i);
					if (extra) rows.push(extra);
				}

				while (tip.firstChild) tip.removeChild(tip.firstChild);
				tip.appendChild(E('div', { 'class': 'mdns-tip-head' }, (o.fmtTip || fmtT)(times[i])));
				rows.forEach(function(row) { tip.appendChild(row); });
				tip.hidden = false;

				const px = x * (r.width / W);
				const tw = tip.offsetWidth || 160;
				let left = px + 14;
				if (left + tw > r.width - 4) left = px - tw - 14;
				tip.style.left = Math.max(4, left) + 'px';
				tip.style.top = (pad.t * (r.height / H) + 4) + 'px';
			}

			hit.addEventListener('pointermove', move);
			hit.addEventListener('pointerdown', move);
			hit.addEventListener('pointerleave', hide);
		}

		wrap.update = function(o) { state = o; draw(); };

		if (window.ResizeObserver) {
			const ro = new ResizeObserver(function() {
				if (Math.abs((wrap.clientWidth || 0) - lastW) > 8) draw();
			});
			ro.observe(wrap);
		}
		else {
			window.addEventListener('resize', function() { draw(); });
		}

		/* first draw after the node is attached, so clientWidth is real */
		window.requestAnimationFrame(draw);
		return wrap;
	},

	/*
	 * opts = { items: [{ key, label, value, color }], center: 'text', sub: 'text', fmt: fn(v) }
	 * Returns a node; node.update(opts) redraws.
	 */
	donut: function(opts) {
		const wrap = E('div', { 'class': 'mdns-donut' });
		let state = opts;

		function draw() {
			const o = state || {};
			const items = o.items || [];
			const fmt = o.fmt || defFmt;
			const total = items.reduce(function(a, it) { return a + Math.max(0, +it.value || 0); }, 0);
			const R = 62, SW = 16, C = 2 * Math.PI * R, SZ = 2 * R + SW + 4;

			while (wrap.firstChild) wrap.removeChild(wrap.firstChild);

			const svg = S('svg', { 'class': 'mdns-donut-svg', 'viewBox': '0 0 ' + SZ + ' ' + SZ, 'width': SZ, 'height': SZ });
			const cx = SZ / 2;
			svg.appendChild(S('circle', { 'cx': cx, 'cy': cx, 'r': R, 'class': 'mdns-donut-track', 'stroke-width': SW }));

			const legend = E('ul', { 'class': 'mdns-legend' });
			let off = 0;
			items.forEach(function(it) {
				const v = Math.max(0, +it.value || 0);
				const frac = total > 0 ? v / total : 0;
				const pctTxt = total > 0 ? (frac * 100).toFixed(frac >= 0.1 ? 1 : 2) + '%' : '—';
				let seg = null;
				if (frac > 0) {
					const gap = (frac < 1 && items.length > 1) ? Math.min(2, C * frac / 3) : 0;
					seg = S('circle', {
						'cx': cx, 'cy': cx, 'r': R,
						'class': 'mdns-donut-seg',
						'stroke-width': SW,
						'stroke-dasharray': Math.max(0.01, C * frac - gap).toFixed(2) + ' ' + C.toFixed(2),
						'stroke-dashoffset': (-off).toFixed(2),
						'transform': 'rotate(-90 ' + cx + ' ' + cx + ')',
						'style': 'stroke:' + it.color
					}, [ S('title', {}, [ it.label + '：' + fmt(v) + '（' + pctTxt + '）' ]) ]);
					svg.appendChild(seg);
				}
				off += C * frac;
				const li = E('li', { 'data-key': it.key || null }, [
					E('i', { 'style': 'background:' + it.color }),
					E('span', { 'class': 'mdns-legend-label' }, it.label),
					E('b', {}, fmt(v)),
					E('em', {}, pctTxt)
				]);
				if (seg) {
					li.addEventListener('pointerenter', function() { wrap.classList.add('is-focus'); seg.classList.add('is-on'); });
					li.addEventListener('pointerleave', function() { wrap.classList.remove('is-focus'); seg.classList.remove('is-on'); });
					seg.addEventListener('pointerenter', function() { wrap.classList.add('is-focus'); seg.classList.add('is-on'); li.classList.add('is-on'); });
					seg.addEventListener('pointerleave', function() { wrap.classList.remove('is-focus'); seg.classList.remove('is-on'); li.classList.remove('is-on'); });
				}
				legend.appendChild(li);
			});

			svg.appendChild(S('text', { 'x': cx, 'y': cx - 2, 'text-anchor': 'middle', 'class': 'mdns-donut-num' }, [ o.center != null ? String(o.center) : fmt(total) ]));
			svg.appendChild(S('text', { 'x': cx, 'y': cx + 16, 'text-anchor': 'middle', 'class': 'mdns-donut-sub' }, [ o.sub || '' ]));

			wrap.appendChild(E('div', { 'class': 'mdns-donut-ring' }, [ svg ]));
			wrap.appendChild(legend);
		}

		wrap.update = function(o) { state = o; draw(); };
		draw();
		return wrap;
	}
});
