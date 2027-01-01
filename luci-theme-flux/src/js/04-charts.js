/* luci-theme-flux — SVG charts: dual-area lines + grouped bars + sparklines */
(function (F) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  function node(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }

  /* Catmull-Rom -> cubic bezier smoothing.  `tension` defaults to the classic
     1/6; a smaller value softens sharp reversals, and clamping the control
     points to the segment's own [min,max] band guarantees the curve never
     overshoots a local peak or dips below the 0 bps baseline. */
  function smoothPath(pts, tension) {
    if (!pts.length) return '';
    if (pts.length < 3) return 'M' + pts.map(p => p.join(' ')).join('L');
    const k = tension == null ? (1 / 6) : tension;
    let d = 'M' + pts[0][0] + ' ' + pts[0][1];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const lo = Math.min(p1[1], p2[1]), hi = Math.max(p1[1], p2[1]);
      const c1x = p1[0] + (p2[0] - p0[0]) * k;
      const c2x = p2[0] - (p3[0] - p1[0]) * k;
      const c1y = F.clamp(p1[1] + (p2[1] - p0[1]) * k, lo, hi);
      const c2y = F.clamp(p2[1] - (p3[1] - p1[1]) * k, lo, hi);
      d += 'C' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ',' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ',' + p2[0].toFixed(1) + ' ' + p2[1].toFixed(1);
    }
    return d;
  }
  /* Ultra-light 3-point weighted moving average applied at RENDER time only.
     Endpoints stay exact so the latest-sample dot sits on the true value;
     displayed numbers and raw tooltip data are never touched. */
  function renderSmooth(arr) {
    if (!arr || arr.length < 3) return arr;
    const out = arr.slice();
    for (let i = 1; i < arr.length - 1; i++) {
      out[i] = arr[i - 1] * .2 + arr[i] * .6 + arr[i + 1] * .2;
    }
    return out;
  }

  function buildSeries(series, max, W, H, pad) {
    return series.map((v, i) => [
      pad.l + i * (W - pad.l - pad.r) / Math.max(1, series.length - 1),
      pad.t + (1 - F.clamp(v / max, 0, 1)) * (H - pad.t - pad.b)
    ]);
  }

  /* Every chart SVG keeps its viewBox 1:1 with its real CSS pixel box,
     refreshed by ResizeObserver whenever the stage changes size.  A 10.5px
     tick therefore paints as a crisp 10.5px glyph on desktop and phone alike,
     with no non-uniform squash, no counter-scaling and no distorted text.
     Colour follows --chart-tick (#64748B day / #94A3B8 night), set inline so
     the drawn value is the single source of truth on preview and router. */
  function isMobileChart() { return window.innerWidth <= 768; }
  function tickFont() { return 10.5; }
  function styleTick(t) {
    t.style.setProperty('font-size', tickFont() + 'px', 'important');
    t.style.setProperty('fill', 'var(--chart-tick)', 'important');
    t.style.setProperty('font-family', 'var(--font-mono)', 'important');
    t.style.setProperty('font-variant-numeric', 'tabular-nums', 'important');
    return t;
  }
  /* Pixel-space chart padding for the 1:1 viewBox.  The left gutter fits
     "1.7 Mbps" / "21 GB" at 10.5px mono on both wide cards and 390px phones. */
  function chartPad(top) {
    return isMobileChart()
      ? { l: 64, r: 6, t: top, b: 20 }
      : { l: 66, r: 8, t: top, b: 20 };
  }
  /* Keep viewBox === CSS box so no axis label, stroke or capsule is stretched. */
  function applyViewBox(svg, w, h) {
    svg.setAttribute('viewBox', '0 0 ' + Math.round(w) + ' ' + Math.round(h));
    svg.removeAttribute('preserveAspectRatio');
  }
  function removeGridGroups(svg) {
    const grid = svg.querySelector('.fl-chart-grid');
    if (grid) grid.parentNode.removeChild(grid);
    const labels = svg.querySelector('.fl-chart-labels');
    if (labels) labels.parentNode.removeChild(labels);
  }
  function placeTick(t, x, y, anchor) {
    t.setAttribute('x', x);
    t.setAttribute('y', y);
    t.setAttribute('text-anchor', anchor);
    t.removeAttribute('transform');
    return t;
  }

  /* Y axis: five evenly spaced ticks.  The zero line reads "0 bps" as in
     the design; small ranges keep one decimal so low-rate routers still
     show a full, readable curve instead of a flat line on a 128 Mbps axis. */
  function axisLabel(v, max) {
    if (v <= 0) return '0 bps';
    if (max < 8) return (Math.round(v * 10) / 10) + ' Mbps';
    return Math.round(v) + ' Mbps';
  }

  /* Evenly spaced ticks, always including the last point.  Desktop keeps 8;
     phones thin to 5 so HH:MM labels never crowd each other. */
  function axisIndices(n) {
    if (n <= 1) return [0];
    const count = isMobileChart() ? 5 : 8;
    const out = [];
    for (let k = 0; k < count; k++) out.push(Math.round(k * (n - 1) / (count - 1)));
    return out.filter((v, i, a) => a.indexOf(v) === i);
  }

  function gridAndLabels(svg, W, H, pad, max, ticks, allGridLines, fmt, before) {
    const segments = ticks || 4;
    const format = fmt || axisLabel;
    const grid = node('g', { class: 'fl-chart-grid' });
    const labels = node('g', { class: 'fl-chart-labels' });
    for (let i = 0; i <= segments; i++) {
      const y = pad.t + i * (H - pad.t - pad.b) / segments;
      /* v3.9.124 — every labelled tick gets its own dashed guide, including
         the peak tick.  `allGridLines` is kept for API compatibility; the
         design no longer allows a label-only top row. */
      grid.appendChild(node('line', { x1: pad.l, y1: y, x2: W - pad.r, y2: y, class: 'fl-grid-line' }));
      const t = styleTick(node('text', { class: 'fl-grid-label' }));
      /* Right-anchored Y tick inside the card: 8px inset + 64px+ gutter. */
      placeTick(t, pad.l - 8, y + 3.5, 'end');
      t.textContent = format(max - i * max / segments, max);
      labels.appendChild(t);
    }
    if (before && before.parentNode === svg) {
      svg.insertBefore(grid, before);
      svg.insertBefore(labels, before);
    } else {
      svg.appendChild(grid);
      svg.appendChild(labels);
    }
    return labels;
  }

  function axisVolume(v) {
    if (v <= 0) return '0';
    const tb = 1099511627776, gb = 1073741824;
    if (v >= tb) return (v / tb).toFixed(v / tb < 10 ? 1 : 0) + ' TB';
    if (v >= gb) return (v / gb).toFixed(v / gb < 10 ? 1 : 0) + ' GB';
    return F.bytes(v);
  }

  /* Screen-space scale of the 1:1 viewBox (normally 1,1).  Keeps capsule
     corners circular and the live endpoint dot round on every card width. */
  function chartScale(svg) {
    const vb = svg && svg.viewBox && svg.viewBox.baseVal;
    const r = svg ? svg.getBoundingClientRect() : null;
    const sx = r && r.width && vb && vb.width ? r.width / vb.width : 1;
    const sy = r && r.height && vb && vb.height ? r.height / vb.height : 1;
    return { sx: sx || 1, sy: sy || 1 };
  }
  /* Place a text label centred on x with true 1:1 glyph aspect. */
  function placeCenteredTick(t, x, y) {
    t.setAttribute('x', x.toFixed(1));
    t.setAttribute('y', y);
    t.setAttribute('text-anchor', 'middle');
    t.removeAttribute('transform');
    return t;
  }
  /* ViewBox rx/ry that render as a circular radius on screen, even though the
     SVG viewBox is stretched non-uniformly into the card. */
  function capsuleRadius(w, h, sx, sy) {
    const r = Math.max(0.5, Math.min(w * sx, h * sy) / 2);
    return { rx: Math.min(w / 2, r / sx), ry: Math.min(h / 2, r / sy) };
  }
  /* Compact HTML tooltip anchored inside .fl-chart-wrap (outside the squashed
     SVG, so every glyph renders at natural size in both light and dark mode).
     `opts` supports side-safe placement: for column charts the tip sits beside
     the hovered bar instead of over its peak total ("5.2 GB"), flipping away
     from the container edges on the first/last day. */
  function chartTip(wrap) {
    const tip = F.el('div', 'fl-chart-tip');
    tip.style.display = 'none';
    wrap.appendChild(tip);
    return {
      show(title, rows, xPx, opts) {
        tip.innerHTML = '';
        tip.appendChild(F.el('div', 'fl-chart-tip-title', title));
        rows.forEach(row => {
          const line = F.el('div', 'fl-chart-tip-row' + (row.em ? ' is-em' : ''));
          const lab = F.el('span', 'fl-chart-tip-lab', '');
          if (row.color) {
            const dot = F.el('i', 'fl-chart-tip-dot');
            dot.style.background = row.color;
            lab.appendChild(dot);
          }
          lab.appendChild(document.createTextNode(row.label));
          line.appendChild(lab);
          line.appendChild(F.el('span', 'fl-chart-tip-val mono', row.value));
          tip.appendChild(line);
        });
        tip.style.display = 'block';
        const o = opts || {};
        const w = tip.offsetWidth || 150;
        const h = tip.offsetHeight || 72;
        const cw = wrap.clientWidth || 320;
        const ch = wrap.clientHeight || 176;
        const M = 4, GAP = 18;
        const cx = o.cxPx != null ? o.cxPx : xPx;
        const halfB = Math.max(0, (o.bwPx || 0) / 2);
        const rightX = cx + halfB + GAP;
        const leftX = cx - halfB - GAP - w;
        const fitsRight = rightX + w <= cw - M;
        const fitsLeft = leftX >= M;
        let side = o.side || 'auto';
        let left;
        if (side === 'right' && fitsRight) left = rightX;
        else if (side === 'left' && fitsLeft) left = leftX;
        else if (side === 'right' && fitsLeft) { side = 'left'; left = leftX; }
        else if (side === 'left' && fitsRight) { side = 'right'; left = rightX; }
        else if (fitsRight) { side = 'right'; left = rightX; }
        else if (fitsLeft) { side = 'left'; left = leftX; }
        else { side = 'top'; left = cx - w / 2; }
        tip.style.left = Math.round(F.clamp(left, M, Math.max(M, cw - w - M))) + 'px';
        tip.style.top = Math.round(o.top != null ? o.top
          : (side === 'top' ? M : F.clamp((ch - h) / 2, M, Math.max(M, ch - h - M)))) + 'px';
      },
      hide() { tip.style.display = 'none'; }
    };
  }

  /* ---------- 15-minute view: dual smoothed area curves ----------------- */
  F.AreaChart = function (opts) {
    let W = opts.width || 716, H = opts.height || 178;
    let pad = opts.pad || chartPad(12);
    const ticks = opts.ticks || 4;
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fl-area-svg' });
    const defs = node('defs', {});
    /* Translucent instrument fill: bright 0.26 at the curve, fading to a
       near-clear 0.02 at the baseline. --rate-rx/--rate-tx follow the live
       accent pair in both modes, so the wash always matches its own line. */
    const g1 = node('linearGradient', { id: 'flux-rx-grad', x1: 0, y1: 0, x2: 0, y2: 1 });
    g1.appendChild(node('stop', { offset: '0%', 'stop-color': 'var(--rate-rx)', 'stop-opacity': .26 }));
    g1.appendChild(node('stop', { offset: '100%', 'stop-color': 'var(--rate-rx)', 'stop-opacity': .02 }));
    const g2 = node('linearGradient', { id: 'flux-tx-grad', x1: 0, y1: 0, x2: 0, y2: 1 });
    g2.appendChild(node('stop', { offset: '0%', 'stop-color': 'var(--rate-tx)', 'stop-opacity': .26 }));
    g2.appendChild(node('stop', { offset: '100%', 'stop-color': 'var(--rate-tx)', 'stop-opacity': .02 }));
    defs.appendChild(g1); defs.appendChild(g2); svg.appendChild(defs);

    const initMax = opts.max || 128;
    let shownMax = initMax, easedInit = false, lastArgs = null;
    const areaGroup = node('g', {});
    const lineGroup = node('g', {});
    const dotGroup = node('g', { class: 'fl-live-dots' });
    svg.appendChild(areaGroup); svg.appendChild(lineGroup); svg.appendChild(dotGroup);
    const xAxis = node('g', { class: 'fl-chart-xaxis' });
    svg.appendChild(xAxis);
    let yLabels = gridAndLabels(svg, W, H, pad, initMax, ticks, opts.allGridLines, null, areaGroup);

    const api = {
      el: svg,
      update(rx, tx, maxV, times) {
        lastArgs = [rx, tx, maxV, times];
        const target = maxV || initMax;
        let m = target;
        if (opts.easeMax) {
          /* Target already carries 18% headroom above the live peak.  First
             frame snaps straight to the real scale (never start from the
             placeholder max), then rising bursts ease up quickly without
             clipping the crest and relax back slowly. */
          if (!easedInit) { shownMax = target; easedInit = true; }
          else {
            const diff = target - shownMax;
            shownMax = diff > 0
              ? Math.max(target / 1.18, shownMax + diff * .45)
              : shownMax + diff * .14;
            if (Math.abs(target - shownMax) < Math.max(.02, target * .015)) shownMax = target;
          }
          m = shownMax;
        }
        /* keep the axis in sync with the eased max */
        [...yLabels.children].forEach((t, i) => { t.textContent = axisLabel(m - i * m / ticks, m); });
        areaGroup.innerHTML = ''; lineGroup.innerHTML = ''; dotGroup.innerHTML = ''; xAxis.innerHTML = '';
        const draw = (series, color, fill, cls) => {
          if (!series || !series.length) return;
          const src = opts.soften ? renderSmooth(series) : series;
          const pts = buildSeries(src, m, W, H, pad);
          const line = smoothPath(pts, opts.soften ? .12 : undefined);
          const area = line + `L${pts[pts.length - 1][0]} ${H - pad.b}L${pts[0][0]} ${H - pad.b}Z`;
          areaGroup.appendChild(node('path', { d: area, fill: fill, class: 'fl-area' }));
          lineGroup.appendChild(node('path', { d: line, stroke: color, 'stroke-width': 1.6, fill: 'none', class: 'fl-line ' + cls }));
          if (opts.liveDot) {
            const last = pts[pts.length - 1];
            const sc = chartScale(svg);
            dotGroup.appendChild(node('ellipse', {
              cx: last[0], cy: last[1],
              rx: Math.min(6 / sc.sx, 16), ry: Math.min(6 / sc.sy, 16),
              fill: color, class: 'fl-live-halo'
            }));
            dotGroup.appendChild(node('ellipse', {
              cx: last[0], cy: last[1],
              rx: Math.min(3 / sc.sx, 8), ry: Math.min(3 / sc.sy, 8),
              fill: color, stroke: 'var(--bg-card)', 'stroke-width': 1,
              'vector-effect': 'non-scaling-stroke', class: 'fl-live-dot'
            }));
          }
        };
        draw(tx, 'var(--rate-tx)', 'url(#flux-tx-grad)', 'tx');
        draw(rx, 'var(--rate-rx)', 'url(#flux-rx-grad)', 'rx');

        if (times && times.length) {
          const n = times.length;
          axisIndices(n).forEach(i => {
            const x = pad.l + i * (W - pad.l - pad.r) / Math.max(1, n - 1);
            const t = styleTick(node('text', { class: 'fl-grid-label' }));
            placeCenteredTick(t, x, H - 6);
            t.textContent = times[i]; xAxis.appendChild(t);
          });
        }
      },
      resize(w, h) {
        if (w < 40 || h < 40) return;
        W = Math.round(w); H = Math.round(h); pad = opts.pad || chartPad(12);
        applyViewBox(svg, W, H);
        removeGridGroups(svg);
        yLabels = gridAndLabels(svg, W, H, pad, initMax, ticks, opts.allGridLines, null, areaGroup);
        if (lastArgs) api.update.apply(api, lastArgs);
      }
    };
    return api;
  };

  /* ---------- 今天 view: smooth area curves + hourly peak envelope -------
     Same visual language as the 15-minute live chart (Catmull-Rom smoothing,
     translucent gradient wash, dashed Y grid), extended with a hairline peak
     envelope and a compact hover tooltip showing both average and peak. */
  F.TodayChart = function (opts) {
    let W = opts.width || 716, H = opts.height || 220;
    let pad = chartPad(18);
    let plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fl-today-svg' });
    const defs = node('defs', {});
    const grad = (id, v) => {
      const g = node('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
      g.appendChild(node('stop', { offset: '0%', 'stop-color': 'var(' + v + ')', 'stop-opacity': .26 }));
      g.appendChild(node('stop', { offset: '100%', 'stop-color': 'var(' + v + ')', 'stop-opacity': .02 }));
      defs.appendChild(g);
    };
    grad('flux-today-rx-grad', '--rate-rx');
    grad('flux-today-tx-grad', '--rate-tx');
    svg.appendChild(defs);

    const initMax = opts.max || 128;
    const areaGroup = node('g', {}), lineGroup = node('g', {}),
          peakGroup = node('g', {}), hoverGroup = node('g', { class: 'fl-chart-hover' });
    const xAxis = node('g', { class: 'fl-chart-xaxis' });
    const hit = node('rect', {
      x: pad.l, y: pad.t, width: plotW, height: plotH,
      fill: 'transparent', class: 'fl-chart-hit'
    });
    F.add(svg, [areaGroup, lineGroup, peakGroup, xAxis, hoverGroup, hit]);
    let yLabels = gridAndLabels(svg, W, H, pad, initMax, 4, false, null, areaGroup);

    const tip = chartTip(opts.wrap || svg.parentElement);
    let last = null, lastPayload = null, hoveredIndex = -1;

    function renderHover() {
      if (!last || hoveredIndex < 0) return;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const i = hoveredIndex;
      const x = pad.l + i * plotW / Math.max(1, Math.max(1, last.rx.length || last.tx.length) - 1);
      const scale = chartScale(svg);
      hoverGroup.innerHTML = '';
      hoverGroup.appendChild(node('line', {
        x1: x, y1: pad.t, x2: x, y2: H - pad.b, class: 'fl-chart-hover-line'
      }));
      const dot = (v, color) => {
        if (v == null) return;
        const y = pad.t + (1 - F.clamp(v / last.max, 0, 1)) * plotH;
        hoverGroup.appendChild(node('ellipse', {
          cx: x, cy: y, rx: Math.min(4 / scale.sx, 9), ry: Math.min(4 / scale.sy, 9),
          fill: 'var(--chart-tip-bg, #ffffff)', stroke: color, 'stroke-width': 2,
          'vector-effect': 'non-scaling-stroke'
        }));
      };
      dot(last.tx && last.tx[i], 'var(--rate-tx)');
      dot(last.rx && last.rx[i], 'var(--rate-rx)');
      dot(last.rxPeak && last.rxPeak[i], 'var(--rate-rx)');

      const rows = [];
      const rate = v => F.rate((v || 0) * 1048576);
      if (last.rx && last.rx.length) rows.push({ label: F._('平均下载'), value: rate(last.rx[i]), color: 'var(--rate-rx)' });
      if (last.tx && last.tx.length) rows.push({ label: F._('平均上传'), value: rate(last.tx[i]), color: 'var(--rate-tx)' });
      if (last.rxPeak && last.rxPeak.length) rows.push({ label: F._('峰值下载'), value: rate(last.rxPeak[i]) });
      if (last.txPeak && last.txPeak.length) rows.push({ label: F._('峰值上传'), value: rate(last.txPeak[i]) });
      tip.show((last.labels && last.labels[i]) || '', rows, (x / W) * r.width, { top: 6 });
    }
    function hoverAt(e) {
      if (!last) return;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const xView = (e.clientX - r.left) / r.width * W;
      const n = Math.max(1, last.rx.length || last.tx.length);
      hoveredIndex = Math.round(F.clamp((xView - pad.l) / plotW, 0, 1) * (n - 1));
      renderHover();
    }
    function clearHover() { hoveredIndex = -1; hoverGroup.innerHTML = ''; tip.hide(); }
    svg.addEventListener('mousemove', hoverAt);
    svg.addEventListener('mouseleave', clearHover);

    const api = {
      el: svg,
      hideTip: clearHover,
      update(payload) {
        lastPayload = payload;
        const m = payload.max || initMax;
        const rx = payload.rx || [], tx = payload.tx || [];
        last = Object.assign({}, payload, { max: m });
        [...yLabels.children].forEach((t, i) => { t.textContent = axisLabel(m - i * m / 4, m); });
        areaGroup.innerHTML = ''; lineGroup.innerHTML = ''; peakGroup.innerHTML = '';
        xAxis.innerHTML = ''; hoverGroup.innerHTML = '';

        const draw = (series, color, fill, cls) => {
          if (!series || !series.length) return;
          const pts = buildSeries(series, m, W, H, pad);
          const line = smoothPath(pts);
          const area = line + `L${pts[pts.length - 1][0]} ${H - pad.b}L${pts[0][0]} ${H - pad.b}Z`;
          areaGroup.appendChild(node('path', { d: area, fill: fill, class: 'fl-area' }));
          lineGroup.appendChild(node('path', { d: line, stroke: color, 'stroke-width': 1.6, fill: 'none', class: 'fl-line ' + cls }));
        };
        draw(tx, 'var(--rate-tx)', 'url(#flux-today-tx-grad)', 'tx');
        draw(rx, 'var(--rate-rx)', 'url(#flux-today-rx-grad)', 'rx');

        /* Hairline peak envelope: a fine dashed line hugging the average
           curve, making hourly bursts visible without a second filled wash. */
        const envelope = (series, color) => {
          if (!series || !series.length) return;
          const pts = buildSeries(series, m, W, H, pad);
          peakGroup.appendChild(node('path', {
            d: smoothPath(pts), stroke: color, 'stroke-width': 1,
            'stroke-dasharray': '3 4', 'stroke-opacity': .55, fill: 'none',
            class: 'fl-peak-env', 'vector-effect': 'non-scaling-stroke'
          }));
        };
        envelope(payload.txPeak, 'var(--rate-tx)');
        envelope(payload.rxPeak, 'var(--rate-rx)');

        const n = Math.max(1, rx.length || tx.length);
        (payload.ticks || []).forEach(i => {
          if (i < 0 || i >= n) return;
          const x = pad.l + i * plotW / Math.max(1, n - 1);
          const t = styleTick(node('text', { class: 'fl-grid-label' }));
          placeCenteredTick(t, x, H - 6);
          t.textContent = (payload.labels && payload.labels[i]) || '';
          xAxis.appendChild(t);
        });
        if (hoveredIndex >= 0) renderHover();
      },
      resize(w, h) {
        if (w < 40 || h < 40) return;
        W = Math.round(w); H = Math.round(h); pad = chartPad(18);
        plotW = W - pad.l - pad.r; plotH = H - pad.t - pad.b;
        applyViewBox(svg, W, H);
        hit.setAttribute('x', pad.l); hit.setAttribute('y', pad.t);
        hit.setAttribute('width', plotW); hit.setAttribute('height', plotH);
        removeGridGroups(svg);
        yLabels = gridAndLabels(svg, W, H, pad, initMax, 4, false, null, areaGroup);
        if (lastPayload) api.update(lastPayload);
      }
    };
    return api;
  };

  /* ---------- 7-day view: single stacked capsule column per day ----------
     Download forms the lower half (--rate-rx), upload the upper half
     (--rate-tx), separated by a true 2px screen-space gap.  The total volume
     sits directly above each column; the busiest day gets a soft capsule. */
  F.WeekChart = function (opts) {
    let W = opts.width || 716, H = opts.height || 220;
    let pad = chartPad(22);
    let plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fl-week-svg' });
    const defs = node('defs', {});
    const grad = (id, v) => {
      const g = node('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
      g.appendChild(node('stop', { offset: '0%', 'stop-color': 'var(' + v + ')', 'stop-opacity': .95 }));
      g.appendChild(node('stop', { offset: '100%', 'stop-color': 'var(' + v + ')', 'stop-opacity': .72 }));
      defs.appendChild(g);
    };
    grad('flux-week-rx', '--rate-rx');
    grad('flux-week-tx', '--rate-tx');
    svg.appendChild(defs);

    const initMax = opts.max || 1;
    const barGroup = node('g', {}), labelGroup = node('g', {}),
          hoverGroup = node('g', { class: 'fl-chart-hover' });
    const xAxis = node('g', { class: 'fl-chart-xaxis' });
    const hit = node('rect', {
      x: pad.l, y: pad.t, width: plotW, height: plotH,
      fill: 'transparent', class: 'fl-chart-hit'
    });
    F.add(svg, [barGroup, labelGroup, xAxis, hoverGroup, hit]);
    let yLabels = gridAndLabels(svg, W, H, pad, initMax, 4, true, axisVolume, barGroup);

    const tip = chartTip(opts.wrap || svg.parentElement);
    let last = null, lastPayload = null;
    /* Hover state lives outside update() so the 1s telemetry tick can never
       clear it.  The hit rect is created once and never rebuilt; refresh only
       patches bar geometry / total text in place and re-renders the hover
       overlay from this index with the newest values. */
    let hoveredIndex = -1, shapeSig = '', dataSig = '', cols = [];

    function setRect(el, x, y, w, h, scale) {
      const rad = h > 0 ? capsuleRadius(w, h, scale.sx, scale.sy) : { rx: 0, ry: 0 };
      el.setAttribute('x', x.toFixed(1));
      el.setAttribute('y', y.toFixed(1));
      el.setAttribute('width', w.toFixed(1));
      el.setAttribute('height', Math.max(0, h).toFixed(1));
      el.setAttribute('rx', rad.rx.toFixed(2));
      el.setAttribute('ry', rad.ry.toFixed(2));
    }
    function buildColumns(n, groupW, bw, labels) {
      barGroup.innerHTML = ''; labelGroup.innerHTML = ''; xAxis.innerHTML = '';
      cols = [];
      for (let i = 0; i < n; i++) {
        const cx = pad.l + groupW * (i + .5);
        const col = node('g', { class: 'fl-week-col' });
        const rxRect = node('rect', { fill: 'url(#flux-week-rx)' });
        const txRect = node('rect', { fill: 'url(#flux-week-tx)' });
        F.add(col, [rxRect, txRect]);
        barGroup.appendChild(col);
        const pill = node('rect', {
          width: 48, height: 14, class: 'fl-week-peak-pill'
        });
        labelGroup.appendChild(pill);
        const total = styleTick(node('text', { class: 'fl-week-total' }));
        total.style.setProperty('font-size', '11px', 'important');
        labelGroup.appendChild(total);
        const xl = styleTick(node('text', { class: 'fl-grid-label' }));
        placeCenteredTick(xl, cx, H - 6);
        xl.textContent = labels[i] || '';
        xAxis.appendChild(xl);
        cols.push({ col, rxRect, txRect, pill, total, xl });
      }
    }
    function clearHover() {
      hoveredIndex = -1;
      hoverGroup.innerHTML = '';
      cols.forEach(c => c.col.classList.remove('is-dim'));
      tip.hide();
    }
    function renderHover() {
      if (!last || hoveredIndex < 0 || !cols[hoveredIndex]) {
        hoverGroup.innerHTML = '';
        tip.hide();
        return;
      }
      const i = hoveredIndex, n = cols.length;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const groupW = plotW / n;
      const cx = pad.l + groupW * (i + .5);
      const bw = Math.max(8, Math.min(34, groupW * .36));
      hoverGroup.innerHTML = '';
      hoverGroup.appendChild(node('rect', {
        x: pad.l + i * groupW + 2, y: pad.t, width: Math.max(4, groupW - 4), height: plotH,
        rx: 6, class: 'fl-chart-hover-band'
      }));
      cols.forEach((c, k) => c.col.classList.toggle('is-dim', k !== i));
      const rx = last.rx[i] || 0, tx = last.tx[i] || 0;
      const cxPx = (cx / W) * r.width, bwPx = (bw / W) * r.width;
      /* Left-edge days anchor the tip to the right, right-edge days to the
         left; mid-week prefers the side with room.  The tip sits vertically
         centred beside the column, clear of the bar and its peak "5.2 GB". */
      const side = i <= 1 ? 'right' : (i >= n - 2 ? 'left' : 'auto');
      tip.show((last.dates && last.dates[i]) ? last.dates[i] + ' ' + last.labels[i] : last.labels[i], [
        { label: F._('下载流量'), value: F.bytes(rx), color: 'var(--rate-rx)', em: false },
        { label: F._('上传流量'), value: F.bytes(tx), color: 'var(--rate-tx)', em: false },
        { label: F._('总流量'), value: F.bytes(rx + tx), em: true }
      ], cxPx, { cxPx, bwPx, side });
    }
    function hoverAt(e) {
      if (!last) return;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const xView = (e.clientX - r.left) / r.width * W;
      const n = Math.max(1, last.labels.length);
      hoveredIndex = Math.round(F.clamp((xView - pad.l) / (plotW / n) - .5, 0, n - 1));
      renderHover();
    }
    hit.addEventListener('mouseenter', hoverAt);
    hit.addEventListener('mousemove', hoverAt);
    hit.addEventListener('mouseleave', clearHover);
    svg.addEventListener('mouseleave', clearHover);

    const api = {
      el: svg,
      hideTip: clearHover,
      update(payload) {
        lastPayload = payload;
        const m = payload.max || initMax;
        const rx = payload.rx || [], tx = payload.tx || [], labels = payload.labels || [];
        const sig = JSON.stringify([rx, tx, labels, payload.dates, payload.peakIndex, m, W, H]);
        if (sig === dataSig) return;
        dataSig = sig;
        last = { rx, tx, labels, dates: payload.dates, max: m };
        [...yLabels.children].forEach((t, i) => { t.textContent = axisVolume(m - i * m / 4); });

        const n = Math.max(1, labels.length);
        const groupW = plotW / n;
        const bw = Math.max(8, Math.min(34, groupW * .36));
        const base = H - pad.b;
        const scale = chartScale(svg);
        /* True 2px visual gap regardless of card width. */
        const gap = Math.min(plotH * .08, 2 / scale.sy);
        const nextShape = n + '|' + labels.join('|');
        if (nextShape !== shapeSig || cols.length !== n) {
          shapeSig = nextShape;
          buildColumns(n, groupW, bw, labels);
          if (hoveredIndex >= n) hoveredIndex = n - 1;
        }
        for (let i = 0; i < n; i++) {
          const c = cols[i];
          const cx = pad.l + groupW * (i + .5);
          const x = cx - bw / 2;
          const total = (rx[i] || 0) + (tx[i] || 0);
          const usable = plotH - gap;
          const hRx = Math.max(total ? 2 / scale.sy : 0, (rx[i] || 0) / m * usable);
          const hTx = Math.max(total ? 2 / scale.sy : 0, (tx[i] || 0) / m * usable);
          setRect(c.rxRect, x, base - hRx, bw, hRx, scale);
          setRect(c.txRect, x, base - hRx - gap - hTx, bw, hTx, scale);

          const top = base - hRx - (hTx > 0 ? gap + hTx : 0);
          const yTotal = Math.max(pad.t - 4, top - 5 / scale.sy);
          const isPeak = i === payload.peakIndex;
          if (isPeak) {
            /* Soft capsule behind the busiest day's total. */
            const pw = 48, ph = 14;
            const rad = capsuleRadius(pw, ph, scale.sx, scale.sy);
            c.pill.style.display = '';
            c.pill.setAttribute('x', (cx - pw / 2).toFixed(1));
            c.pill.setAttribute('y', (yTotal - ph * .78).toFixed(1));
            c.pill.setAttribute('rx', rad.rx.toFixed(2));
            c.pill.setAttribute('ry', rad.ry.toFixed(2));
            c.total.classList.add('is-peak');
          } else {
            c.pill.style.display = 'none';
            c.total.classList.remove('is-peak');
          }
          placeCenteredTick(c.total, cx, yTotal);
          c.total.textContent = F.bytes(total);
        }
        if (hoveredIndex >= 0) renderHover();
      },
      resize(w, h) {
        if (w < 40 || h < 40) return;
        W = Math.round(w); H = Math.round(h); pad = chartPad(22);
        plotW = W - pad.l - pad.r; plotH = H - pad.t - pad.b;
        applyViewBox(svg, W, H);
        hit.setAttribute('x', pad.l); hit.setAttribute('y', pad.t);
        hit.setAttribute('width', plotW); hit.setAttribute('height', plotH);
        removeGridGroups(svg);
        yLabels = gridAndLabels(svg, W, H, pad, initMax, 4, true, axisVolume, barGroup);
        shapeSig = ''; dataSig = '';
        if (lastPayload) api.update(lastPayload);
      }
    };
    return api;
  };
  /* Legacy alias for any external caller still referencing F.BarChart. */
  F.BarChart = F.WeekChart;

  /* Tiny inline sparkline for table rows / KPI cards.
     A zero-rate device ("0 bps") must read as a quiet flat line hugging the
     bottom of the strip — never a random-looking wave.  The caller may also
     pass { flat: true } when the device's current rate is zero even though
     its history still holds older non-zero samples. */
  F.sparkline = function (series, color, opts) {
    const o = opts || {};
    const W = o.width || 84, H = o.height || 22;
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'fl-spark' });
    const allZero = !series.length || series.every(v => !(v > 0));
    const flat = o.flat === true || allZero;
    const values = flat ? series.map(() => 0) : series;
    /* Shared table scale (opts.max, same unit as series) keeps every device's
       mini-chart on one axis: low rates hug the bottom and only a real large
       transfer lifts a wave.  Without it each chart auto-fits its own peak,
       so a 1.9 Kbps device fills the whole strip as a giant colour block.
       Callers that omit max (KPI cards) keep the old per-chart auto-fit. */
    const max = (o.max > 0) ? o.max : (flat ? 1 : Math.max(1, ...series) * 1.15);
    /* v3.9.139 — 2px left/right insets keep the round stroke cap and the
       gradient fill clear of the SVG viewport edge, killing the right-hand
       "hair" that poked past the fade mask. CSS also clips via overflow. */
    const PAD_L = 2, PAD_R = 2;
    const pts = buildSeries(values, max, W, H, { l: PAD_L, r: PAD_R, t: 2, b: 2 });
    const d = flat
      ? `M${PAD_L} ${H - 2.5}L${W - PAD_R} ${H - 2.5}`
      : smoothPath(pts);
    if (flat) {
      /* No gradient / area fill for an idle line — a crisp 1px baseline. */
      svg.classList.add('is-flat');
      svg.appendChild(node('path', {
        d, stroke: color, 'stroke-width': 1.4, fill: 'none',
        'stroke-linecap': 'round', 'stroke-opacity': .55
      }));
      svg._fluxPatch = function (series2) {
        if (series2.length && series2.some(v => v > 0)) return false;
        const p = svg.querySelector('path');
        if (p) p.setAttribute('d', `M${PAD_L} ${H - 2.5}L${W - PAD_R} ${H - 2.5}`);
        return true;
      };
      return svg;
    }
    const fill = d + `L${pts[pts.length - 1][0]} ${H}L${PAD_L} ${H}Z`;
    const gid = 'fl-spark-' + Math.random().toString(36).slice(2, 8);
    const defs = node('defs', {});
    const g = node('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 });
    g.appendChild(node('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': .3 }));
    g.appendChild(node('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': 0 }));
    defs.appendChild(g); svg.appendChild(defs);
    svg.appendChild(node('path', { d: fill, fill: `url(#${gid})` }));
    svg.appendChild(node('path', { d: d, stroke: color, 'stroke-width': 1.6, fill: 'none', 'stroke-linecap': 'round' }));
    /* In-place patch hook for the 1s client-list refresh: updating the
       existing <path> d attributes avoids rebuilding every row's SVG.
       Returns false when the flat/idle state changed (caller replaces). */
    svg._fluxPatch = function (series2, max2) {
      const allZero2 = !series2.length || series2.every(v => !(v > 0));
      if ((o.flat === true || allZero2) !== flat) return false;
      const values2 = flat ? series2.map(() => 0) : series2;
      const maxV = (o.max > 0) ? o.max : (flat ? 1 : Math.max(1, ...series2) * 1.15);
      const pts2 = buildSeries(values2, maxV, W, H, { l: PAD_L, r: PAD_R, t: 2, b: 2 });
      const d2 = flat ? `M${PAD_L} ${H - 2.5}L${W - PAD_R} ${H - 2.5}` : smoothPath(pts2);
      const paths = svg.querySelectorAll('path');
      if (flat) {
        if (paths[0]) paths[0].setAttribute('d', d2);
      } else {
        if (paths[0]) paths[0].setAttribute('d', d2 + `L${pts2[pts2.length - 1][0]} ${H}L${PAD_L} ${H}Z`);
        if (paths[1]) paths[1].setAttribute('d', d2);
      }
      return true;
    };
    return svg;
  };

  /* Shared geometry for subordinate strips: the upload-only scale chart uses
     the same 1000-unit viewBox and [92, 990] plot window as the 15m area
     chart, so its timestamps line up vertically with the main axis. */
  F.ChartGeom = { node, smoothPath, renderSmooth, buildSeries };
})(window.Flux);
