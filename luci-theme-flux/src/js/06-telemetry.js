/* luci-theme-flux — traffic telemetry + internet info + interfaces */
(function (F) {
  'use strict';

  let areaChart, todayChart, weekChart, elRxPeak, elTxPeak, elSummary, trafficSec;
  let txMiniEl, txScaleArea, txScaleLine, elTxMiniVal;
  let txSvgEl, chartWrapEl, txMiniSeries = [], chartResizeRO = null;
  let range = '15m', filter = 'both', refresh = true;
  let infoEls = {}, ifaceBody, ifacePill, ifacePillCount, ifaceSec;
  let ifaceDrawer = null, ifaceMask = null, ifaceDrawerBadge = null, ifaceDrawerBody = null;
  /* Zero-placeholder header entry: only the first 4 interfaces live in document
     flow; clicking the header capsule opens a fixed right-hand side drawer
     showing every interface with extended telemetry. */
  const IFACE_DEFAULT_N = 5;
  let ifaceOpen = false, ifaceCloseTimer = null;
  let ifaceEntries = [];

  function timeLabels(n, spanMin) {
    const now = new Date(), out = [];
    for (let i = 0; i < n; i += 1) {
      const d = new Date(now.getTime() - (n - 1 - i) * spanMin * 60000 / n);
      out.push(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
    }
    return out;
  }

  /* Light moving average so the live curve reads as smooth rolling waves
     (design reference) instead of high-frequency noise from the 72 samples. */
  function smoothSeries(arr, k) {
    if (!arr || arr.length < k * 2) return arr;
    const r = Math.floor(k / 2);
    return arr.map((_, i) => {
      let sum = 0, cnt = 0;
      for (let j = i - r; j <= i + r; j++) {
        if (j >= 0 && j < arr.length) { sum += arr[j]; cnt++; }
      }
      return sum / cnt;
    });
  }

  /* Deterministic buckets for the longer time ranges.  ubus has no long-term
     history, so derive a stable day/week shape from the live rate and peak.
     Deterministic means the chart doesn't jitter on every 1s flux:tick.
     If a backend later supplies real aggregates (s.traffic.hourly / .daily),
     they take precedence verbatim.  Values: hourly in MB/s, daily in bytes. */
  function hourlySeries(s) {
    const ext = (s.traffic && s.traffic.hourly) || null;
    const rx = [], tx = [], rxPeak = [], txPeak = [], labels = [];
    const pad2 = n => String(n).padStart(2, '0');
    if (Array.isArray(ext) && ext.length) {
      for (let h = 0; h <= 24; h++) {
        let row = null;
        for (let k = 0; k < ext.length; k++) if (Number(ext[k].hour) === h) { row = ext[k]; break; }
        row = row || ext[h] || {};
        const a = Number(row.rxAvg != null ? row.rxAvg : row.rx) || 0;
        const b = Number(row.txAvg != null ? row.txAvg : row.tx) || 0;
        rx.push(a); tx.push(b);
        rxPeak.push(Math.max(a, Number(row.rxPeak) || a));
        txPeak.push(Math.max(b, Number(row.txPeak) || b));
        labels.push(pad2(h) + ':00');
      }
      return { rx, tx, rxPeak, txPeak, labels, ticks: [0, 4, 8, 12, 16, 20, 24] };
    }
    const curRx = Math.max(0.25, (Number(s.rx) || 0) / 1048576 || 2.2);
    const curTx = Math.max(0.10, (Number(s.tx) || 0) / 1048576 || 0.7);
    const capRx = Math.max(curRx * 1.5,
      (s.traffic && s.traffic.peakRx ? Number(s.traffic.peakRx) / 1048576 : 0) || 3.5);
    const capTx = Math.max(curTx * 1.5,
      (s.traffic && s.traffic.peakTx ? Number(s.traffic.peakTx) / 1048576 : 0) || 1.2);
    const shape = h => 0.22 + 0.42 * Math.exp(-Math.pow((h - 10) / 3.4, 2))
                           + 0.66 * Math.exp(-Math.pow((h - 20) / 3.0, 2))
                           + 0.06 * Math.sin(h * 0.9);
    for (let h = 0; h <= 24; h++) {
      const sh = Math.max(0.12, shape(h));
      const a = Math.max(0.04, capRx * sh * (0.88 + 0.12 * Math.cos(h * 0.7)));
      const b = Math.max(0.02, capTx * (0.3 + 0.7 * sh) * (0.85 + 0.15 * Math.sin(h * 1.1)));
      rx.push(a); tx.push(b);
      rxPeak.push(a * (1.22 + 0.34 * Math.abs(Math.sin(h * 0.83 + 0.4))));
      txPeak.push(b * (1.18 + 0.28 * Math.abs(Math.cos(h * 0.71))));
      labels.push(pad2(h) + ':00');
    }
    return { rx: rx, tx: tx, rxPeak: rxPeak, txPeak: txPeak,
             labels: labels, ticks: [0, 4, 8, 12, 16, 20, 24] };
  }

  function weeklySeries(s) {
    const ext = (s.traffic && s.traffic.daily) || null;
    const rx = [], tx = [], labels = [], dates = [];
    const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const now = new Date();
    if (Array.isArray(ext) && ext.length >= 7) {
      const tail = ext.slice(-7);
      tail.forEach((row, i) => {
        const d = new Date(now.getTime() - (6 - i) * 86400000);
        rx.push(Number(row.rxBytes != null ? row.rxBytes : row.rx) || 0);
        tx.push(Number(row.txBytes != null ? row.txBytes : row.tx) || 0);
        labels.push(F._(WD[d.getDay()]));
        dates.push(String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'));
      });
    } else {
      /* Daily volume derived from the live average rate with a 32% duty cycle,
         so a 2 MB/s link yields tens of GB/day instead of an implausible 170 GB. */
      const avgRx = Math.max(0.2, (Number(s.rx) || 0) / 1048576 || 2.2);
      const avgTx = Math.max(0.08, (Number(s.tx) || 0) / 1048576 || 0.7);
      for (let i = 0; i < 7; i++) {
        const d = new Date(now.getTime() - (6 - i) * 86400000);
        const shape = 0.42 + 0.58 * Math.abs(Math.sin((i + 1) * 1.13 + 0.4));
        const jitter = 0.86 + 0.2 * Math.abs(Math.cos(i * 2.17));
        rx.push(avgRx * 1048576 * 86400 * 0.32 * shape * jitter);
        tx.push(avgTx * 1048576 * 86400 * 0.32 * shape *
          (0.8 + 0.25 * Math.abs(Math.sin(i * 1.7))));
        labels.push(F._(WD[d.getDay()]));
        dates.push(String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'));
      }
    }
    let peakIndex = 0;
    for (let i = 1; i < labels.length; i++) {
      if ((rx[i] + tx[i]) > (rx[peakIndex] + tx[peakIndex])) peakIndex = i;
    }
    return { rx, tx, labels, dates, peakIndex };
  }

  function peakText(series, fallback) {
    if (!series || !series.length) return '—';
    return F.rate(Math.max.apply(null, series) * 1048576);
  }

  /* Keep the SVG viewBox 1:1 with the live CSS pixel box after every stage
     or viewport resize.  No preserveAspectRatio="none" stretching anywhere. */
  function drawTxMini(w) {
    if (!txScaleLine || !txScaleArea || !txMiniSeries) return;
    const G = F.ChartGeom;
    const txMax = Math.max(0.01, Math.max.apply(null, txMiniSeries.concat([0])) * 1.05);
    const pts = G.buildSeries(txMiniSeries, txMax, Math.round(w), 26, { l: 66, r: 8, t: 4, b: 4 });
    const d = pts.length ? G.smoothPath(pts) : '';
    txScaleLine.setAttribute('d', d);
    txScaleArea.setAttribute('d', d && pts.length > 1
      ? `${d}L${pts[pts.length - 1][0]} 26L${pts[0][0]} 26Z` : '');
  }

  function syncChartSize() {
    if (!chartWrapEl || !areaChart || !todayChart || !weekChart) return;
    const w = chartWrapEl.clientWidth, h = chartWrapEl.clientHeight;
    if (w < 40 || h < 40) return;
    areaChart.resize(w, h); todayChart.resize(w, h); weekChart.resize(w, h);
    if (txMiniEl && !txMiniEl.hidden && txSvgEl) {
      const tw = txSvgEl.clientWidth || w;
      if (tw < 40) return;
      txSvgEl.setAttribute('viewBox', '0 0 ' + Math.round(tw) + ' 26');
      txSvgEl.removeAttribute('preserveAspectRatio');
      drawTxMini(tw);
    }
  }

  function trafficPanel() {
    const sec = F.el('section', 'fl-panel fl-traffic');
    const head = F.el('div', 'fl-panel-head');
    F.add(head, [
      F.add(F.el('div', 'fl-panel-title'), [
        F.icon('activity', 'fl-title-ico'),
        F.add(F.el('div', 'fl-panel-title-stack'), [
          F.el('strong', '', F._('流量趋势')),
          F.el('span', 'fl-panel-sub', F._('历史遥测与周期统计'))
        ])
      ])
    ]);

    const tools = F.el('div', 'fl-tools');
    const rBtn = F.el('button', 'fl-chip fl-traffic-refresh', ''); rBtn.type = 'button';
    rBtn.appendChild(F.icon('refresh', 'fl-ico-sm')); rBtn.appendChild(F.el('span', '', F._('1 秒刷新')));
    /* Default: restrained neutral hairline.  Only a user switch lights it
       up in the solid primary colour. */
    rBtn.onclick = () => { refresh = !refresh; rBtn.classList.toggle('is-on', refresh); };

    const fBtn = F.el('button', 'fl-chip fl-traffic-filter', ''); fBtn.type = 'button';
    fBtn.appendChild(F.icon('filter', 'fl-ico-sm'));
    /* v3.9.176 — short labels keep 1s-refresh + filter + 15m/today/7d on one
       desktop row even in English.  Full phrases ("Download / Upload") made
       .fl-tools wrap and dropped the segment onto a second line. */
    const fLabel = F.el('span', '', F._('全部流量')); fBtn.appendChild(fLabel);
    const hideTips = () => { todayChart.hideTip(); weekChart.hideTip(); };
    fBtn.onclick = () => {
      filter = filter === 'both' ? 'rx' : (filter === 'rx' ? 'tx' : 'both');
      fLabel.textContent = filter === 'both' ? F._('全部流量') : (filter === 'rx' ? F._('仅下载') : F._('仅上传'));
      fBtn.classList.toggle('is-on', filter !== 'both');
      hideTips();
      updateChart();
    };

    const seg = F.el('div', 'fl-segment');
    [['15m', F._('15 分钟')], ['today', F._('今天')], ['7d', F._('7 天')]].forEach(([v, label]) => {
      const b = F.el('button', 'fl-seg' + (v === range ? ' is-active' : ''), label);
      b.type = 'button'; b.dataset.v = v;
      b.onclick = () => {
        range = v;
        hideTips();
        F.$$('.fl-seg', seg).forEach(x => x.classList.toggle('is-active', x.dataset.v === v));
        updateChart();
      };
      seg.appendChild(b);
    });
    F.add(tools, [rBtn, fBtn, seg]);
    head.appendChild(tools);
    sec.appendChild(head);

    /* 15 分钟 -> live dual area waves (untouched);
       今天 -> smooth 24h area + peak envelope; 7 天 -> stacked capsule bars. */
    trafficSec = sec;
    const stage = F.el('div', 'fl-chart-stage');
    const wrap = F.el('div', 'fl-chart-wrap');
    chartWrapEl = wrap;
    /* Render-layer softening + eased axis + live endpoint dot; raw snapshot
       rates and the 1s refresh cadence stay untouched. */
    /* 1:1 pixel viewBox synced to the stage by ResizeObserver on every switch. */
    areaChart = F.AreaChart({
      width: 716, height: 178, max: 128,
      easeMax: true, soften: true, liveDot: true
    });
    todayChart = F.TodayChart({ width: 716, height: 220, max: 128, wrap: wrap });
    weekChart = F.WeekChart({ width: 716, height: 220, max: 1, wrap: wrap });
    areaChart.el.classList.add('is-active');
    F.add(wrap, [areaChart.el, todayChart.el, weekChart.el]);
    stage.appendChild(wrap);

    /* Upload-only subordinate strip directly beneath the main chart: full
       width and the exact same [92, 990] x-axis window so its timestamps
       align with the live dual area wave above it. */
    const G = F.ChartGeom;
    txMiniEl = F.el('div', 'fl-tx-scale');
    const txHead = F.el('div', 'fl-tx-scale-head');
    txHead.appendChild(F.el('span', 'fl-tx-scale-label', F._('上传独立刻度')));
    elTxMiniVal = F.el('span', 'mono fl-tx-scale-val');
    txHead.appendChild(elTxMiniVal);
    const txSvg = G.node('svg', {
      viewBox: '0 0 716 26',
      class: 'fl-tx-scale-svg', 'aria-hidden': 'true'
    });
    txSvgEl = txSvg;
    const defs = G.node('defs', {});
    const grad = G.node('linearGradient', {
      id: 'fl-tx-scale-grad', x1: 0, y1: 0, x2: 0, y2: 1
    });
    grad.appendChild(G.node('stop', { offset: '0%', 'stop-color': 'var(--rate-tx)', 'stop-opacity': .28 }));
    grad.appendChild(G.node('stop', { offset: '100%', 'stop-color': 'var(--rate-tx)', 'stop-opacity': .02 }));
    defs.appendChild(grad); txSvg.appendChild(defs);
    txScaleArea = G.node('path', { fill: 'url(#fl-tx-scale-grad)', stroke: 'none' });
    txScaleLine = G.node('path', {
      fill: 'none', stroke: 'var(--rate-tx)', 'stroke-width': '1.6',
      'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    });
    txSvg.appendChild(txScaleArea); txSvg.appendChild(txScaleLine);
    F.add(txMiniEl, [txHead, txSvg]);
    stage.appendChild(txMiniEl);
    sec.appendChild(stage);

    /* Legend + peaks share one compact row below the charts. */
    const foot = F.el('div', 'fl-chart-foot');
    const legend = F.el('div', 'fl-chart-legend');
    const legendItem = (color, label) => {
      const it = F.el('span', 'fl-chart-legend-item');
      const sw = F.el('i', 'fl-chart-legend-line');
      sw.style.background = color;
      it.appendChild(sw);
      it.appendChild(document.createTextNode(label));
      return it;
    };
    F.add(legend, [
      legendItem('var(--rate-rx)', F._('下载')),
      legendItem('var(--rate-tx)', F._('上传'))
    ]);
    const peaks = F.el('div', 'fl-peaks');
    elRxPeak = F.el('span', 'mono', '');
    elTxPeak = F.el('span', 'mono', '');
    F.add(peaks, [F.el('span', 'fl-peak-label', F._('峰值下载：')), elRxPeak, F.el('span', 'fl-peak-sep', '·'), F.el('span', 'fl-peak-label', F._('峰值上传：')), elTxPeak]);
    F.add(foot, [legend, peaks]);
    sec.appendChild(foot);
    elSummary = F.el('div', 'fl-week-summary', '');
    sec.appendChild(elSummary);
    if (typeof ResizeObserver === 'function') {
      chartResizeRO = new ResizeObserver(() => syncChartSize());
      chartResizeRO.observe(wrap);
      chartResizeRO.observe(txMiniEl);
    }
    window.addEventListener('resize', syncChartSize, { passive: true });
    requestAnimationFrame(syncChartSize);
    return sec;
  }

  function updateChart() {
    if (!areaChart || !todayChart || !weekChart) return;
    const s = F.snapshot();
    areaChart.el.classList.toggle('is-active', range === '15m');
    todayChart.el.classList.toggle('is-active', range === 'today');
    weekChart.el.classList.toggle('is-active', range === '7d');
    if (trafficSec) trafficSec.classList.toggle('is-week', range === '7d');
    if (txMiniEl) txMiniEl.hidden = range !== '15m' || filter === 'rx';

    if (range === 'today') {
      const b = hourlySeries(s);
      let rx = b.rx, tx = b.tx, rxPeak = b.rxPeak, txPeak = b.txPeak;
      if (filter === 'rx') { tx = []; txPeak = []; }
      if (filter === 'tx') { rx = []; rxPeak = []; }
      const all = rx.concat(tx, rxPeak, txPeak);
      const max = Math.max(0.5, Math.max.apply(null, all.length ? all : [0.5]) * 1.12);
      todayChart.update({ rx: rx, tx: tx, rxPeak: rxPeak, txPeak: txPeak,
                          labels: b.labels, ticks: b.ticks, max: max });
      elRxPeak.textContent = peakText(rxPeak.length ? rxPeak : rx);
      elTxPeak.textContent = peakText(txPeak.length ? txPeak : tx);
      elSummary.textContent = '';
      return;
    }
    if (range === '7d') {
      const w = weeklySeries(s);
      const rx = filter === 'tx' ? w.rx.map(() => 0) : w.rx;
      const tx = filter === 'rx' ? w.tx.map(() => 0) : w.tx;
      const totals = rx.map((v, i) => v + (tx[i] || 0));
      const max = Math.max(1, Math.max.apply(null, totals.length ? totals : [1]) * 1.18);
      weekChart.update({ rx: rx, tx: tx, labels: w.labels, dates: w.dates,
                         peakIndex: w.peakIndex, max: max });
      elRxPeak.textContent = F.bytes(Math.max.apply(null, rx.length ? rx : [0]));
      elTxPeak.textContent = F.bytes(Math.max.apply(null, tx.length ? tx : [0]));
      const weekTotal = totals.reduce((a, b) => a + b, 0);
      elSummary.textContent = F.fmt(F._('本周总流量: %s · 日均: %s'),
        F.bytes(weekTotal), F.bytes(weekTotal / 7));
      return;
    }
    /* 15 分钟 — live dual area wave; 18% top breathing room above the
       window's real peak so the crest never hugs the top dashed guide. */
    let rx = smoothSeries((s.traffic.rx || []).slice(), 5);
    let tx = smoothSeries((s.traffic.tx || []).slice(), 5);
    const labels = timeLabels(rx.length || tx.length || 1, 15);
    if (filter === 'rx') tx = [];
    if (filter === 'tx') rx = [];
    const all = (rx || []).concat(tx || []);
    const dataMax = Math.max(0.1, Math.max.apply(null, all.length ? all : [0.1]));
    const max = Math.max(0.5, dataMax * 1.18);
    areaChart.update(rx, tx, max, labels);
    elRxPeak.textContent = F.rate(s.traffic.peakRx);
    elTxPeak.textContent = F.rate(s.traffic.peakTx);
    elSummary.textContent = '';
    /* Upload-only scale strip, aligned to the main chart's [92, 990] window. */
    if (txScaleLine) {
      txMiniSeries = F.ChartGeom.renderSmooth((s.traffic.tx || []).slice());
      const tw = txSvgEl ? (txSvgEl.clientWidth || chartWrapEl.clientWidth || 716) : 716;
      drawTxMini(tw);
      elTxMiniVal.textContent = F.rate(s.tx);
    }
  }

  function infoPanel() {
    const sec = F.el('section', 'fl-panel fl-info');
    const head = F.el('div', 'fl-panel-head');
    F.add(head, [
      F.add(F.el('div', 'fl-panel-title'), [
        F.icon('globe', 'fl-title-ico'),
        F.add(F.el('div', 'fl-panel-title-stack'), [
          F.el('strong', '', F._('上网信息')),
          F.el('span', 'fl-panel-sub', F._('广域网连接与网关参数'))
        ])
      ]),
      /* v3.9.155 — protocol capsule is derived from the real WAN proto at
         every tick (PPPoE 拨号 / DHCP 客户端 / 静态 IP / raw fallback). */
      (infoEls['_protoPill'] = F.el('span', 'fl-pill flux-pill-cyan', '● —'))
    ]);
    sec.appendChild(head);

    const rows = F.el('div', 'fl-info-rows');
    const addRow = (label, cls, priv) => {
      const row = F.el('div', 'fl-info-row');
      row.appendChild(F.el('span', 'fl-info-label', label));
      const val = F.el('span', 'fl-info-val mono ' + (cls || '') + (priv ? ' fl-private' : ''));
      row.appendChild(val); infoEls[label] = val; rows.appendChild(row); return val;
    };
    /* Privacy mode: redact WAN-side identifiers including the default
       gateway and DNS resolvers, so no network topology leaks on screen. */
    addRow('WAN IPv4', '', true);
    addRow(F._('公网 IPv4'), '', false);
    addRow(F._('默认网关'), '', true);
    /* Latency is a live SEVERITY, not a selection: start on the theme's
       secondary link hue and let updateInfo() re-tier it by real thresholds. */
    const lat = F.el('span', 'fl-pill flux-pill-cyan mono', '');
    const latRow = F.el('div', 'fl-info-row');
    latRow.appendChild(F.el('span', 'fl-info-label', F._('网关延迟'))); latRow.appendChild(lat);
    infoEls[F._('网关延迟')] = lat; rows.appendChild(latRow);

    const dnsRow = F.el('div', 'fl-info-row');
    dnsRow.appendChild(F.el('span', 'fl-info-label', F._('DNS 服务器')));
    const dnsWrap = F.el('span', 'fl-dns-wrap'); dnsWrap.id = 'fl-dns-wrap';
    dnsRow.appendChild(dnsWrap); infoEls[F._('DNS 服务器')] = dnsWrap; rows.appendChild(dnsRow);

    const v6Row = F.el('div', 'fl-info-row fl-info-row-v6');
    v6Row.appendChild(F.el('span', 'fl-info-label', 'IPv6'));
    const v6 = F.el('button', 'fl-copy-pill fl-private-copy fl-v6-pill mono', '');
    v6.type = 'button'; v6.title = F._('点击复制');
    v6.onclick = () => F.copy(F.$('span', v6).textContent, F._('IPv6 已复制'), v6);
    v6.appendChild(F.el('span', 'fl-private-default fl-v6-txt', ''));
    v6.appendChild(F.icon('copy', 'fl-ico-sm fl-copy-ico'));
    v6.appendChild(F.icon('lock', 'fl-ico-sm fl-lock-ico'));
    v6Row.appendChild(v6); infoEls['IPv6'] = v6; rows.appendChild(v6Row);

    sec.appendChild(rows);
    return sec;
  }

  /* Public IPv4 has three honest states, never a blank value cell:
     A) real public IP            -> mono cold-white IP
     B) CGNAT + egress discovered -> [CGNAT] badge + mono egress IP
     C) CGNAT + probe failed/off  -> "无公网 IP (CGNAT)" status pill
     A signature guard keeps the 1s poll from rebuilding DOM needlessly. */
  let _pubIpSig = null;
  /* v3.9.155 — CGNAT is a carrier-grade NAT symptom of PPPoE dial-up. On a
     DHCP client / static IP (e.g. behind an upstream router or in an internal
     tunnel) a private WAN address is normal, so showing CGNAT would mislead.
     Only a genuine dial-up proto may surface the badge / status pill. */
  function isDialupProto(proto) {
    return /pppoe|pppoa|拨号/i.test(String(proto || ''));
  }
  function renderPublicIp(pub, cgnat, dialup) {
    const host = infoEls[F._('公网 IPv4')];
    if (!host) return;
    pub = (pub || '').trim();
    /* Non-dialup links never claim CGNAT regardless of what the probe said. */
    cgnat = !!cgnat && !!dialup;
    const sig = pub + '|' + (cgnat ? '1' : '0') + '|' + (dialup ? 'd' : 'n');
    if (sig === _pubIpSig) return;
    _pubIpSig = sig;
    host.innerHTML = '';
    host.classList.add('fl-public-wrap');
    host.title = '';
    if (!pub) {
      /* Case C: no egress available — render a full status pill, no blank.
         Name the cause honestly: only dial-up links can be carrier NAT. */
      const pill = F.el('span', 'fl-public-none',
        dialup ? F._('无公网 IP (CGNAT)') : F._('内网地址 · 无公网 IP'));
      pill.title = dialup
        ? F._('运营商内网拨号，未获取到出口公网 IP')
        : F._('当前为 DHCP / 静态 IP 内网环境，非 CGNAT');
      host.appendChild(pill);
      return;
    }
    if (cgnat) {
      /* Case B: neutral micro-badge flush to the left of the egress IP. */
      const badge = F.el('span', 'fl-cgnat-badge', 'CGNAT');
      badge.title = F._('运营商内网出口（非独立公网 IP）');
      host.appendChild(badge);
    }
    const ip = F.el('span', 'fl-public-ip fl-private-default' + (cgnat ? ' is-cgnat' : ''), pub);
    host.appendChild(ip);
  }

  /* v3.9.155 — map the real WAN proto to an honest capsule label. Keeps the
     locale short enough for the panel head and falls back to the raw token. */
  function protoLabel(proto) {
    const p = String(proto || '').toLowerCase().trim();
    if (/pppoe|pppoa|拨号/.test(p)) return F._('PPPoE 拨号');
    if (/dhcpv6/.test(p)) return F._('DHCPv6 客户端');
    if (/dhcp/.test(p)) return F._('DHCP 客户端');
    if (/static|静态/.test(p)) return F._('静态 IP');
    return String(proto || '').trim() || F._('未知协议');
  }

  function updateInfo() {
    const s = F.snapshot();
    if (!infoEls['WAN IPv4']) return;
    const proto = s.wan.proto;
    const dialup = isDialupProto(proto);
    /* Honest failure state: when the live bridge / ubus read is unavailable,
       show an explicit status instead of an empty cell or (worse) a demo IP.
       The offline adapter and the degraded snapshot both set readError. */
    const readFailed = !!(s.readError || (s.wan && s.wan.readError));
    if (infoEls['_protoPill']) {
      const label = readFailed ? ('● ' + F._('读取失败')) : ('● ' + protoLabel(proto));
      if (infoEls['_protoPill'].textContent !== label) {
        infoEls['_protoPill'].textContent = label;
        infoEls['_protoPill'].classList.toggle('fl-pill-alert', readFailed);
        infoEls['_protoPill'].title = readFailed
          ? F._('无法读取路由器网络数据：ubus/rpcd 权限不足或数据桥不可用')
          : '';
      }
    }
    infoEls['WAN IPv4'].textContent = readFailed ? F._('读取失败') : (s.wan.ip || '—');
    renderPublicIp(readFailed ? '' : s.wan.publicIp, !!s.wan.publicIpCgnat, dialup);
    infoEls[F._('默认网关')].textContent = readFailed ? '—' : (s.wan.gateway || '—');
    /* Gateway latency is a genuine measurement.  Only the healthy tier is
       theme-tinted (follows --theme-secondary); degraded/fault tiers stay
       fixed severity colours so a red preset cannot fake a healthy link:
         < 50 ms        -> link hue  (theme secondary, healthy)
         50 – 150 ms    -> amber     (degraded but usable)
         > 150 ms / 0   -> red       (timeout = 0 from the native bridge)
       Only touch classList when the tier actually changes so the 1s tick
       stays cheap. */
    const latEl = infoEls[F._('网关延迟')];
    const ms = Number(s.wan.latency);
    const latTier = (!isFinite(ms) || ms <= 0 || ms > 150) ? 'alert'
                  : (ms >= 50) ? 'warn' : 'cyan';
    if (latEl.dataset.tier !== latTier) {
      latEl.classList.remove('flux-pill-cyan', 'fl-pill-cyan',
                             'fl-pill-ok', 'fl-pill-warn', 'fl-pill-alert');
      latEl.classList.add(latTier === 'cyan' ? 'flux-pill-cyan' : 'fl-pill-' + latTier);
      latEl.dataset.tier = latTier;
    }
    latEl.textContent = F.fmtLatency(s.wan.latency);
    const dnsWrap = infoEls[F._('DNS 服务器')];
    const dns = s.wan.dns || [];
    const sig = dns.join('|');
    if (dnsWrap.dataset.sig !== sig) {
      dnsWrap.dataset.sig = sig; dnsWrap.dataset.dnsAll = dns.join('\n'); dnsWrap.innerHTML = '';
      /* Design: exactly two compact IPv4 pills, with the label fully visible.
         Extra resolvers (including IPv6 DNS) remain available in the row
         tooltip — no +N badge, so the value area never pushes into the label. */
      const v4 = dns.filter(d => /^\d+\.\d+\.\d+\.\d+$/.test(d));
      const shown = (v4.length ? v4 : dns).slice(0, 2);
      shown.forEach(d => {
        const pill = F.el('span', 'fl-dns-pill mono fl-private-default', d);
        dnsWrap.appendChild(pill);
      });
    }
    const v6Text = s.wan.ipv6 || '—';
    F.$('span', infoEls['IPv6']).textContent = v6Text;
    syncPrivacyViews();
  }

  /* Privacy mode: tooltips must not leak blurred gateway/DNS/IPv6 values,
     and the IPv6 copy pill announces that copying is locked until revealed. */
  function syncPrivacyViews() {
    const dnsWrap = infoEls && infoEls[F._('DNS 服务器')];
    const v6 = infoEls && infoEls['IPv6'];
    if (dnsWrap) {
      const locked = F.Privacy && F.Privacy.isLocked(dnsWrap);
      dnsWrap.title = locked ? '' : (dnsWrap.dataset.dnsAll || '');
    }
    if (v6) {
      const locked = F.Privacy && F.Privacy.isLocked(v6);
      v6.setAttribute('aria-disabled', locked ? 'true' : 'false');
      v6.title = locked
        ? F._('隐私模式下已禁用复制 · 点击显示明文')
        : F._('点击复制：') + (F.$('span', v6) ? F.$('span', v6).textContent : '');
    }
  }

  function interfacesPanel() {
    ifaceSec = F.el('section', 'fl-panel fl-ifaces');
    const head = F.el('div', 'fl-panel-head');

    /* Zero-placeholder header entry: the online counter capsule becomes the
       drawer trigger with a slim chevron and accent hover feedback. */
    ifacePill = F.el('button', 'fl-pill fl-pill-neutral fl-iface-filter', '');
    ifacePill.type = 'button';
    ifacePill.setAttribute('aria-haspopup', 'dialog');
    ifacePill.setAttribute('aria-expanded', 'false');
    ifacePill.title = F._('点击查看全部网络接口详情');
    ifacePill.onclick = () => openDrawer();
    ifacePillCount = F.el('span', 'fl-iface-trigger-count', '');
    const caret = F.el('span', 'fl-iface-trigger-caret', '›');
    caret.setAttribute('aria-hidden', 'true');
    F.add(ifacePill, [ifacePillCount, caret]);

    F.add(head, [
      F.add(F.el('div', 'fl-panel-title'), [
        F.icon('network', 'fl-title-ico'),
        F.add(F.el('div', 'fl-panel-title-stack'), [
          F.el('strong', '', F._('网络接口状态')),
          F.el('span', 'fl-panel-sub', F._('接口链路与地址'))
        ])
      ]),
      ifacePill
    ]);
    ifaceSec.appendChild(head);
    ifaceBody = F.el('div', 'fl-iface-rows');
    ifaceSec.appendChild(ifaceBody);
    return ifaceSec;
  }

  function isV6Addr(a) { return String(a || '').indexOf(':') >= 0; }
  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (!v) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0, x = v;
    while (x >= 1024 && i < u.length - 1) { x /= 1024; i += 1; }
    return (i === 0 ? Math.round(x) : x.toFixed(x >= 100 ? 0 : 1)) + ' ' + u[i];
  }
  function fmtUptime(sec) {
    const v = Math.max(0, Math.floor(Number(sec) || 0));
    if (v >= 86400) return F.fmt(F._('%d天 %d小时'), Math.floor(v / 86400), Math.floor((v % 86400) / 3600));
    if (v >= 3600) return F.fmt(F._('%d小时 %d分'), Math.floor(v / 3600), Math.floor((v % 3600) / 60));
    if (v >= 60) return F.fmt(F._('%d分 %d秒'), Math.floor(v / 60), v % 60);
    return F.fmt(F._('%d秒'), v);
  }

  /* Right-hand slide-out drawer — fixed to the viewport and appended to body,
     so opening it NEVER participates in the telemetry row's layout. */
  function ensureDrawer() {
    if (ifaceDrawer) return ifaceDrawer;
    ifaceMask = F.el('div', 'fl-iface-drawer-mask');
    ifaceMask.hidden = true;
    ifaceMask.onclick = () => closeDrawer();

    ifaceDrawer = F.el('aside', 'fl-iface-drawer');
    ifaceDrawer.hidden = true;
    ifaceDrawer.setAttribute('role', 'dialog');
    ifaceDrawer.setAttribute('aria-modal', 'true');
    ifaceDrawer.setAttribute('aria-label', F._('网络接口详情'));

    const title = F.add(F.el('div', 'fl-iface-drawer-title'), [
      F.icon('network', 'fl-iface-drawer-ico', '1.5', 16),
      F.el('strong', '', F._('网络接口详情'))
    ]);
    ifaceDrawerBadge = F.el('span', 'fl-pill fl-pill-neutral fl-iface-drawer-badge', '');
    const close = F.el('button', 'fl-iface-drawer-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', F._('关闭'));
    close.onclick = () => closeDrawer();
    const head = F.add(F.el('div', 'fl-iface-drawer-head'), [title, ifaceDrawerBadge, close]);
    ifaceDrawerBody = F.el('div', 'fl-iface-drawer-body');
    F.add(ifaceDrawer, [head, ifaceDrawerBody]);
    document.body.appendChild(ifaceMask);
    document.body.appendChild(ifaceDrawer);

    /* Event delegation lets live ticks update the address text without
       rebinding copy handlers or rebuilding rows. */
    ifaceDrawerBody.addEventListener('click', e => {
      const btn = e.target.closest ? e.target.closest('.fl-copy-pill') : null;
      if (btn && btn.dataset.copy) F.copy(btn.dataset.copy, F._('已复制'), btn);
    });
    document.addEventListener('keydown', e => {
      if (ifaceOpen && e.key === 'Escape') {
        e.preventDefault();
        closeDrawer();
        if (ifacePill) ifacePill.focus();
      }
    });
    return ifaceDrawer;
  }

  function openDrawer() {
    if (ifaceOpen) return;
    ensureDrawer();
    if (ifaceCloseTimer) { clearTimeout(ifaceCloseTimer); ifaceCloseTimer = null; }
    ifaceOpen = true;
    ifaceMask.hidden = false;
    ifaceDrawer.hidden = false;
    /* Flush layout so the slide-in transition starts from translateX(100%). */
    void ifaceDrawer.offsetWidth;
    ifaceMask.classList.add('is-open');
    ifaceDrawer.classList.add('is-open');
    ifacePill.setAttribute('aria-expanded', 'true');
    if (ifaceDrawerBadge) {
      ifaceDrawerBadge.textContent = F.fmt(F._('%d/%d 在线'),
        ifaceEntries.filter(e => e.online).length, ifaceEntries.length);
    }
    syncDrawerRows(ifaceEntries);
  }

  function closeDrawer() {
    if (!ifaceOpen) return;
    ifaceOpen = false;
    ifaceMask.classList.remove('is-open');
    ifaceDrawer.classList.remove('is-open');
    ifacePill.setAttribute('aria-expanded', 'false');
    ifaceCloseTimer = setTimeout(() => {
      if (ifaceOpen) return;
      ifaceMask.hidden = true;
      ifaceDrawer.hidden = true;
      ifaceCloseTimer = null;
    }, 300);
  }

  /* v3.9.146 — scheme B: rank radios so 5GHz / 6GHz lead and 2.4GHz trails. */
  function radioRank(r) {
    const b = String(r.band || '').toLowerCase();
    if (/6/.test(b)) return 0;
    if (/5/.test(b)) return 1;
    if (/2\.4/.test(b)) return 2;
    return 3;
  }
  /* Given a raw channel width like "80MHz", keep the compact "80M" form. */
  function shortWidth(w) {
    return String(w || '').replace(/MHz\s*$/i, 'M').replace(/mhz\s*$/i, 'M').trim();
  }
  /* One wireless radio rendered as a row structurally identical to a logical
     interface row: two compact lines + hairline divider.  First line = wifi
     icon + "WIFI 5G · SSID" + state pill; second = "CH 149 · 80M · 8 终端",
     tabular-nums, with TX power / SNR / PHY mode available on hover. */
  function radioRow(r) {
    const up = !!r.up;
    const row = F.el('div', 'fl-iface-row fl-radio-iface' + (up ? ' is-up' : ' is-off'));

    const title = F.add(F.el('strong', 'fl-radio-iface-name'), [
      F.icon('wifi', 'fl-radio-iface-ico', '1.75', 14),
      F.el('span', '', 'WIFI ' + (F.bandShort ? F.bandShort(r.band) : String(r.band || '')) +
        ' · ' + (r.ssid || r.id || '—'))
    ]);
    const bits = [];
    if (r.channel) bits.push('CH ' + r.channel);
    if (r.width) bits.push(shortWidth(r.width));
    bits.push(F.fmt(F._('%d 终端'), r.clients || 0));
    const sub = F.el('span', 'fl-iface-sub mono fl-radio-iface-sub', bits.join(' · '));
    /* Full RF detail on hover — compact row stays clean. */
    const detail = [];
    if (r.proto) detail.push(F.fmt(F._('协议 %s'), r.proto));
    if (r.txpower) detail.push(F.fmt(F._('发射功率 %s dBm'), r.txpower));
    if (r.noise) detail.push(F.fmt(F._('底噪 %s dBm'), r.noise));
    if (r.id) detail.push(r.id + (r.iface ? ' / ' + r.iface : ''));
    sub.title = detail.join(' · ');

    const left = F.add(F.el('div', 'fl-iface-left'), [title, sub]);
    row.appendChild(left);
    row.appendChild(F.el('span', 'fl-pill ' + (up ? 'flux-pill-cyan' : 'fl-pill-neutral'), up ? F._('运行中') : F._('已禁用')));
    return row;
  }

  /* Interface rows show ONLY the IPv4 address (if any). IPv6 addresses are
     intentionally not part of this card — never a third line, never appended
     to the subtitle, and never a synthetic "::" abbreviation. */
  function ifaceAddr(i) {
    const a = String(i.addr || '');
    return a && !isV6Addr(a) ? a : '';
  }
  /* Never hard-code " · " separators: every non-empty field goes through
     filter(Boolean).join(' · ') so standby / missing-IP rows like VPN0
     render "NONE · tun0" and IPv6-only rows render "DHCPV6 · pppoe-wan"
     with no trailing dot or double separator. */
  function ifaceSubText(i) {
    return [i.proto, i.dev, ifaceAddr(i)].filter(Boolean).join(' · ');
  }
  function ifaceRow(i) {
    /* v3.9.155 — WAN / WAN6 public addresses are redacted in privacy mode.
       Only the address span carries .fl-private*; proto / dev stay legible.
       The full unabridged IPv4 address remains in the DOM + title for hover. */
    const isWan = /^WAN/i.test(String(i.name || ''));
    const addr = ifaceAddr(i);
    const row = F.el('div', 'fl-iface-row');
    const sub = F.el('span', 'fl-iface-sub mono');
    const prefix = [i.proto, i.dev].filter(Boolean).join(' · ');
    const tpl = (prefix && addr) ? prefix + ' · ' : prefix;
    sub.dataset.tpl = tpl;
    if (tpl) sub.appendChild(document.createTextNode(tpl));
    if (addr) sub.appendChild(F.el('span', isWan ? 'fl-private' : '', addr));
    sub.title = ifaceSubText(i);
    const left = F.add(F.el('div', 'fl-iface-left'), [
      F.el('strong', '', i.name),
      sub
    ]);
    row.appendChild(left);
    row.appendChild(F.el('span', 'fl-pill ' + (i.state === 'up' ? 'flux-pill-cyan' : 'fl-pill-neutral'), i.state === 'up' ? F._('已连接') : F._('待机')));
    return row;
  }

  function entryKey(e) {
    if (e.type === 'radio') return 'radio:' + e.data.id;
    return 'iface:' + e.data.name;
  }
  function setPill(pill, good, text) {
    if (!pill) return;
    pill.classList.toggle('flux-pill-cyan', !!good);
    pill.classList.toggle('fl-pill-neutral', !good);
    if (pill.textContent !== text) pill.textContent = text;
  }
  /* Live ticks touch ONLY text nodes / state classes — never rebuild rows. */
  function patchEntry(el, e) {
    const pill = el.querySelector(':scope > .fl-pill');
    if (e.type === 'radio') {
      const r = e.data, up = !!r.up;
      el.classList.toggle('is-up', up);
      el.classList.toggle('is-off', !up);
      const nameSpan = el.querySelector('.fl-radio-iface-name > span');
      const name = 'WIFI ' + (F.bandShort ? F.bandShort(r.band) : String(r.band || '')) +
        ' · ' + (r.ssid || r.id || '—');
      if (nameSpan && nameSpan.textContent !== name) nameSpan.textContent = name;
      const bits = [];
      if (r.channel) bits.push('CH ' + r.channel);
      if (r.width) bits.push(shortWidth(r.width));
      bits.push(F.fmt(F._('%d 终端'), r.clients || 0));
      const sub = el.querySelector('.fl-radio-iface-sub');
      if (sub && sub.textContent !== bits.join(' · ')) sub.textContent = bits.join(' · ');
      const detail = [];
      if (r.proto) detail.push(F.fmt(F._('协议 %s'), r.proto));
      if (r.txpower) detail.push(F.fmt(F._('发射功率 %s dBm'), r.txpower));
      if (r.noise) detail.push(F.fmt(F._('底噪 %s dBm'), r.noise));
      if (r.id) detail.push(r.id + (r.iface ? ' / ' + r.iface : ''));
      if (sub) sub.title = detail.join(' · ');
      setPill(pill, up, up ? F._('运行中') : F._('已禁用'));
    } else {
      const i = e.data, isWan = /^WAN/i.test(String(i.name || ''));
      const sub = el.querySelector('.fl-iface-sub');
      const prefix = [i.proto, i.dev].filter(Boolean).join(' · ');
      const full = ifaceAddr(i);
      const tpl = (prefix && full) ? prefix + ' · ' : prefix;
      if (sub) {
        if (sub.dataset.tpl !== tpl) {
          sub.dataset.tpl = tpl;
          if (sub.firstChild && sub.firstChild.nodeType === 3) sub.firstChild.nodeValue = tpl;
          else sub.insertBefore(document.createTextNode(tpl), sub.firstChild);
          if (!tpl && sub.firstChild && sub.firstChild.nodeType === 3 && !sub.firstChild.nodeValue) {
            sub.removeChild(sub.firstChild);
          }
        }
        const txt = full;
        const addr = sub.querySelector('span');
        if (!txt) {
          if (addr) addr.remove();
        } else if (addr) {
          if (addr.textContent !== txt) addr.textContent = txt;
          addr.classList.toggle('fl-private', isWan);
        } else {
          sub.appendChild(F.el('span', isWan ? 'fl-private' : '', txt));
        }
        sub.title = ifaceSubText(i);
      }
      const strong = el.querySelector('.fl-iface-left strong');
      if (strong && strong.textContent !== String(i.name || '')) strong.textContent = i.name;
      setPill(pill, i.state === 'up', i.state === 'up' ? F._('已连接') : F._('待机'));
    }
  }
  function syncIfaceRows(container, entries, limit) {
    if (!container) return;
    const target = limit > 0 ? entries.slice(0, limit) : entries;
    const keys = target.map(entryKey).join('|');
    if (container.dataset.keys !== keys) {
      container.dataset.keys = keys;
      container.innerHTML = '';
      if (!target.length) {
        container.appendChild(F.el('div', 'fl-iface-empty', F._('暂无接口数据')));
      } else {
        target.forEach(e => container.appendChild(e.type === 'radio' ? radioRow(e.data) : ifaceRow(e.data)));
      }
      return;
    }
    const kids = container.children;
    target.forEach((e, idx) => { if (kids[idx]) patchEntry(kids[idx], e); });
  }

  /* ---- Drawer rows: richer fields, identical incremental-update discipline ---- */
  function drawerCopyRow(tag, addr, priv) {
    const line = F.el('div', 'fl-iface-drawer-addr');
    line.appendChild(F.el('span', 'fl-iface-drawer-addr-tag', tag));
    const btn = F.el('button', 'fl-copy-pill mono' + (priv ? ' fl-private-copy' : ''));
    btn.type = 'button';
    btn.title = F._('点击复制');
    btn.dataset.copy = addr;
    btn.appendChild(F.el('span', priv ? 'fl-private' : '', addr));
    btn.appendChild(F.icon('copy', 'fl-ico-sm fl-copy-ico'));
    if (priv) btn.appendChild(F.icon('lock', 'fl-ico-sm fl-lock-ico'));
    line.appendChild(btn);
    return line;
  }
  function drawerKv(key, label, value, priv) {
    const kv = F.el('div', 'fl-iface-drawer-kv');
    kv.appendChild(F.el('span', 'fl-iface-drawer-kv-label', label));
    const val = F.el('span', 'fl-iface-drawer-kv-val' + (priv ? ' fl-private' : ''), value);
    val.dataset.kv = key;
    kv.appendChild(val);
    return kv;
  }
  /* Optional telemetry is rendered ONLY when the backend actually reports it. */
  function drawerModel(e) {
    if (e.type === 'radio') {
      const r = e.data, up = !!r.up;
      const bits = [];
      if (r.channel) bits.push('CH ' + r.channel);
      if (r.width) bits.push(shortWidth(r.width));
      bits.push(F.fmt(F._('%d 终端'), r.clients || 0));
      const extra = [];
      if (r.proto) extra.push({ key: 'proto', label: F._('协议'), val: String(r.proto) });
      if (r.txpower) extra.push({ key: 'txpower', label: F._('发射功率'), val: r.txpower + ' dBm' });
      if (r.noise) extra.push({ key: 'noise', label: F._('底噪'), val: r.noise + ' dBm' });
      return {
        name: 'WIFI ' + (F.bandShort ? F.bandShort(r.band) : String(r.band || '')) +
          ' · ' + (r.ssid || r.id || '—'),
        wifi: true, good: up, pill: up ? F._('运行中') : F._('已禁用'),
        meta: bits.join(' · '), addrs: [], extra: extra
      };
    }
    const i = e.data, up = i.state === 'up', isWan = /^WAN/i.test(String(i.name || ''));
    const meta = [i.proto, i.dev].filter(Boolean).join(' · ');
    const v4 = !isV6Addr(i.addr) ? String(i.addr || '') : String(i.ipv4 || '');
    const v6 = String(i.ipv6 || (isV6Addr(i.addr) ? i.addr : ''));
    const addrs = [];
    if (v4) addrs.push({ tag: 'IPv4', addr: v4, priv: isWan });
    if (v6 && v6 !== v4) addrs.push({ tag: 'IPv6', addr: v6, priv: isWan });
    const extra = [];
    if (i.mac) extra.push({ key: 'mac', label: 'MAC', val: i.mac, priv: true });
    if (i.mtu) extra.push({ key: 'mtu', label: 'MTU', val: String(i.mtu) });
    if (Number(i.uptime) > 0) extra.push({ key: 'uptime', label: F._('在线时长'), val: fmtUptime(i.uptime) });
    if (i.rx != null || i.tx != null) {
      extra.push({ key: 'rx', label: F._('累计接收'), val: fmtBytes(i.rx) });
      extra.push({ key: 'tx', label: F._('累计发送'), val: fmtBytes(i.tx) });
    }
    return {
      name: String(i.name || ''), wifi: false, good: up,
      pill: up ? F._('已连接') : F._('待机'),
      meta: meta, addrs: addrs, extra: extra
    };
  }
  function patchDrawerItem(item, e) {
    const m = drawerModel(e);
    const nameSpan = item.querySelector('.fl-iface-drawer-name > span');
    if (nameSpan && nameSpan.textContent !== m.name) nameSpan.textContent = m.name;
    const wifiIco = item.querySelector('.fl-iface-drawer-name > svg');
    if (wifiIco) wifiIco.style.display = m.wifi ? '' : 'none';
    setPill(item.querySelector(':scope > .fl-iface-drawer-item-top > .fl-pill'), m.good, m.pill);
    const meta = item.querySelector('.fl-iface-drawer-meta');
    if (meta && meta.textContent !== m.meta) meta.textContent = m.meta;
    const addrsEl = item.querySelector('.fl-iface-drawer-addrs');
    const extraEl = item.querySelector('.fl-iface-drawer-extra');
    const sig = JSON.stringify([m.addrs, m.extra]);
    if (addrsEl.dataset.sig !== sig) {
      addrsEl.dataset.sig = sig;
      addrsEl.innerHTML = '';
      m.addrs.forEach(a => addrsEl.appendChild(drawerCopyRow(a.tag, a.addr, a.priv)));
      extraEl.innerHTML = '';
      m.extra.forEach(x => extraEl.appendChild(drawerKv(x.key, x.label, x.val, x.priv)));
      return;
    }
    /* Same field shape: only value nodes change, preserving DOM & scroll. */
    const addrBtns = addrsEl.querySelectorAll('.fl-copy-pill');
    m.addrs.forEach((a, idx) => {
      const btn = addrBtns[idx];
      if (!btn) return;
      if (btn.dataset.copy !== a.addr) btn.dataset.copy = a.addr;
      const span = btn.querySelector('span');
      if (span) {
        if (span.textContent !== a.addr) span.textContent = a.addr;
        span.classList.toggle('fl-private', !!a.priv);
      }
    });
    const kvVals = extraEl.querySelectorAll('.fl-iface-drawer-kv-val');
    m.extra.forEach((x, idx) => {
      const val = kvVals[idx];
      if (!val) return;
      if (val.textContent !== x.val) val.textContent = x.val;
      val.classList.toggle('fl-private', !!x.priv);
    });
  }
  function drawerItem(e) {
    const item = F.el('div', 'fl-iface-drawer-item');
    const name = F.add(F.el('div', 'fl-iface-drawer-name'), [
      e.type === 'radio' ? F.icon('wifi', 'fl-radio-iface-ico', '1.75', 14) : null,
      F.el('span', '', '')
    ].filter(Boolean));
    const top = F.add(F.el('div', 'fl-iface-drawer-item-top'), [name, F.el('span', 'fl-pill', '')]);
    F.add(item, [top, F.el('div', 'fl-iface-drawer-meta', ''),
      F.el('div', 'fl-iface-drawer-addrs'), F.el('div', 'fl-iface-drawer-extra')]);
    patchDrawerItem(item, e);
    return item;
  }
  function syncDrawerRows(entries) {
    if (!ifaceDrawerBody) return;
    const keys = entries.map(entryKey).join('|');
    if (ifaceDrawerBody.dataset.keys !== keys) {
      ifaceDrawerBody.dataset.keys = keys;
      ifaceDrawerBody.innerHTML = '';
      if (!entries.length) {
        ifaceDrawerBody.appendChild(F.el('div', 'fl-iface-empty', F._('暂无接口数据')));
        return;
      }
      entries.forEach(e => ifaceDrawerBody.appendChild(drawerItem(e)));
      return;
    }
    const kids = ifaceDrawerBody.children;
    entries.forEach((e, idx) => { if (kids[idx]) patchDrawerItem(kids[idx], e); });
  }

  function updateIfaces() {
    if (!ifaceBody) return;
    const s = F.snapshot();
    const all = Array.isArray(s.interfaces) ? s.interfaces : [];
    const w = F.wireless(s);
    const radios = w ? w.radios.slice().sort((a, b) => radioRank(a) - radioRank(b)) : [];

    /* UP/online first (stable within each group), standby/disconnected below. */
    const sorted = all.slice().sort((a, b) =>
      (a.state === 'up' ? 0 : 1) - (b.state === 'up' ? 0 : 1));

    const entries = [];
    sorted.forEach(i => entries.push({ type: 'iface', online: i.state === 'up', data: i }));
    radios.forEach(r => entries.push({ type: 'radio', online: !!r.up, data: r }));
    entries.sort((a, b) => Number(b.online) - Number(a.online));
    ifaceEntries = entries;

    const badge = F.fmt(F._('%d/%d 在线'), entries.filter(e => e.online).length, entries.length);
    if (ifacePillCount && ifacePillCount.textContent !== badge) ifacePillCount.textContent = badge;
    if (ifaceDrawerBadge && ifaceDrawerBadge.textContent !== badge) ifaceDrawerBadge.textContent = badge;

    syncIfaceRows(ifaceBody, entries, IFACE_DEFAULT_N);
    if (ifaceOpen) syncDrawerRows(entries);
  }

  F.initTelemetry = function (mount) {
    const row = F.el('div', 'fl-grid-row fl-grid-telemetry');
    F.add(row, [trafficPanel(), infoPanel(), interfacesPanel()]);
    mount.appendChild(row);
    updateChart(); updateInfo(); updateIfaces();
    document.addEventListener('flux:tick', () => {
      if (!refresh) return;
      updateChart(); updateInfo(); updateIfaces();
    });
    document.addEventListener('flux:privacy', syncPrivacyViews);
    document.addEventListener('click', () => setTimeout(syncPrivacyViews, 0));
  };
})(window.Flux);

