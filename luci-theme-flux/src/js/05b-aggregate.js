/* luci-theme-flux — aggregate KPI template (third card style).
   ------------------------------------------------------------
   Reads the exact same F.snapshot() and F.Cards.get() state as compact and
   detailed; there is no separate data request.  Row 1 pairs one enlarged
   live-traffic hero card (download + upload, each on its own sparkline scale)
   with the four core cards; Row 2 is a single-line status band.  Visibility
   checkboxes map onto the aggregate slots.  Only the skeleton is rebuilt when
   visibility or layout changes; every 1s tick patches text nodes, ring arcs
   and sparkline paths in place so the status band never flickers.

   Each core card has an upper half (category / hero / caption) and a lower
   secondary zone separated by a hairline.  All four separators align because
   the upper rows are fixed-height CSS grid tracks.  Both mini trend charts
   patch only their SVG `d` and `stroke` attributes on each tick — no DOM
   rebuild and no card repaint. */
(function (F) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const VIS_IDS = ['rx', 'tx', 'conns', 'online', 'clients', 'temp', 'mem', 'nat', 'wan', 'load'];
  let layout = null, refs = null, layoutKey = '';
  /* Fallback queues for firmwares whose CGI omits the 15-minute histories. */
  const latHistory = [];
  const tempHistory = [];
  const TEMP_LO = 20, TEMP_HI = 90, TEMP_WARN = 70, TEMP_ALERT = 85;
  /* The 85 °C guide stays a quiet neutral grey until the live reading reaches
     a threshold; only then does the dashed line and its caption take colour. */
  const GUIDE_TONES = {
    idle: 'var(--offline-ink)',
    warn: 'var(--flux-warning)',
    alert: 'var(--flux-danger)'
  };
  /* Layered half-sync palette: charts/rings follow the live theme accents,
     while health dots and threshold escalations keep their fixed semantics. */
  const ACCENT_PRIMARY = 'var(--theme-primary)';
  const ACCENT_SECONDARY = 'var(--theme-secondary)';
  const WARN = 'var(--flux-warning)';
  const DANGER = 'var(--flux-danger)';
  function levelColor(pct, warnAt, alertAt) {
    return pct >= alertAt ? DANGER : pct >= warnAt ? WARN : ACCENT_PRIMARY;
  }

  function on(c, id) { return c && c.on[id] !== false; }
  function keyOf(c) { return VIS_IDS.map(id => on(c, id) ? '1' : '0').join(''); }
  function svg(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(k => n.setAttribute(k, String(attrs[k])));
    return n;
  }
  function setText(el, txt) {
    const s = txt == null ? '' : String(txt);
    if (el && el.textContent !== s) el.textContent = s;
  }
  function dot(color, label) {
    const sp = F.el('span', 'fl-agg-legend-item');
    sp.appendChild(F.el('i', 'fl-agg-legend-dot')).style.background = color;
    sp.appendChild(document.createTextNode(label));
    return sp;
  }
  /* Split F.rate() into a large numeric core and a small unit so the traffic
     hero never truncates "47.7 Mbps" inside its column. */
  function rateBox() {
    const box = F.el('div', 'fl-agg-metric-val');
    const num = F.el('span', 'fl-num');
    const unit = F.el('span', 'fl-unit');
    F.add(box, [num, unit]);
    return { box, num, unit };
  }
  function patchRate(ref, bps) {
    const t = F.rate(bps);
    const m = /^(.*?)\s+(bps|Kbps|Mbps|Gbps)$/.exec(t);
    setText(ref.num, m ? m[1] : t);
    setText(ref.unit, m ? ' ' + m[2] : '');
  }

  /* ---- in-place patchable sparklines ---------------------------------- */
  /* Traffic hero: filled area + line, self-scaled to its visible window. */
  function makeSpark(color, w, h, cls) {
    const root = svg('svg', {
      viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none',
      class: cls || 'fl-agg-spark', 'aria-hidden': 'true'
    });
    const area = svg('path', { fill: color, 'fill-opacity': '.12', stroke: 'none' });
    const line = svg('path', {
      fill: 'none', stroke: color, 'stroke-width': '1.8',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    });
    root.appendChild(area); root.appendChild(line);
    return { root, area, line, w, h, color };
  }
  function patchSpark(ref, values) {
    const N = 24, w = ref.w, h = ref.h, pad = 2;
    const arr = (values || []).slice(-N);
    /* Same Mbps samples as the main chart, but self-scaled to the visible
       window.  Dividing Mbps by a Kbps peak used to squash every point to
       <0.1% of the height, turning both sparklines into flat placeholder lines. */
    const lo = arr.length ? Math.min.apply(null, arr) : 0;
    const hi = Math.max.apply(null, arr.concat([lo]));
    const span = Math.max(0.05, (hi - lo) * 1.25);
    const pts = arr.map((v, i) => [
      arr.length === 1 ? w / 2 : (i / (N - 1)) * w,
      h - pad - Math.max(0, Math.min(1, (Number(v) - lo) / span)) * (h - pad * 2)
    ]);
    let d = '';
    if (pts.length === 1) {
      d = `M0 ${pts[0][1].toFixed(1)}L${w} ${pts[0][1].toFixed(1)}`;
    } else if (pts.length > 1) {
      d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i], mx = (p[0] + q[0]) / 2;
        d += ` C${mx.toFixed(1)} ${p[1].toFixed(1)},${mx.toFixed(1)} ${q[1].toFixed(1)},${q[0].toFixed(1)} ${q[1].toFixed(1)}`;
      }
    }
    ref.line.setAttribute('d', d);
    ref.area.setAttribute('d', d ? `${d}L${w} ${h}L0 ${h}Z` : '');
  }
  /* Secondary trend line: full-width spreading for short histories, optional
     area fill, data-driven y domain (or explicit 0..90 scale), status-colour
     stroke.  Ticks only patch d + stroke/fill — never rebuild the SVG. */
  function makeTrend(color, w, h, opts) {
    const o = opts || {};
    const root = svg('svg', {
      viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none',
      class: 'fl-agg-spark fl-agg-extra-spark', 'aria-hidden': 'true'
    });
    const area = o.area ? svg('path', { fill: color, 'fill-opacity': '.16', stroke: 'none' }) : null;
    const line = svg('path', {
      fill: 'none', stroke: color, 'stroke-width': o.width || '2',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    });
    if (area) root.appendChild(area);
    root.appendChild(line);
    return { root, area, line, w, h };
  }
  function patchTrend(ref, values, lo, hi, color) {
    const arr = (values || []).slice(-30).map(Number).filter(v => isFinite(v));
    const w = ref.w, h = ref.h, pad = 3, xMax = w - (ref.padX || 0);
    /* When lo/hi are omitted the domain auto-fits the visible 15-min window:
       a small ±18% margin keeps real ripple visible without flat-lining on
       the card bottom, and a completely constant series sits mid-height. */
    let minV = lo, maxV = hi;
    if (minV == null || maxV == null) {
      if (!arr.length) { ref.line.setAttribute('d', ''); if (ref.area) ref.area.setAttribute('d', ''); return; }
      const dataLo = Math.min.apply(null, arr), dataHi = Math.max.apply(null, arr);
      if (dataHi - dataLo < 0.001) {
        const half = Math.max(0.2, Math.abs(dataLo) * 0.12);
        minV = dataLo - half; maxV = dataHi + half;
      } else {
        const margin = (dataHi - dataLo) * 0.18;
        minV = dataLo - margin; maxV = dataHi + margin;
      }
    }
    const span = Math.max(0.0001, maxV - minV);
    const yOf = v => h - pad - Math.max(0, Math.min(1, (v - minV) / span)) * (h - pad * 2);
    let d = '';
    if (arr.length === 1) {
      const y = yOf(arr[0]).toFixed(1);
      d = `M0 ${y}L${xMax} ${y}`;
    } else if (arr.length > 1) {
      d = `M0 ${yOf(arr[0]).toFixed(1)}`;
      for (let i = 1; i < arr.length; i++) {
        const px = (i - 1) / (arr.length - 1) * xMax, x = i / (arr.length - 1) * xMax;
        const mx = (px + x) / 2, py = yOf(arr[i - 1]), y = yOf(arr[i]);
        d += ` C${mx.toFixed(1)} ${py.toFixed(1)},${mx.toFixed(1)} ${y.toFixed(1)},${x.toFixed(1)} ${y.toFixed(1)}`;
      }
    }
    ref.line.setAttribute('d', d);
    if (color) ref.line.setAttribute('stroke', color);
    if (ref.area) {
      ref.area.setAttribute('d', d ? `${d}L${w} ${h}L0 ${h}Z` : '');
      if (color) ref.area.setAttribute('fill', color);
    }
  }
  /* Temperature trend uses a fixed 20–90 °C domain (so the 85 °C dashed guide
     stays aligned and small thermal drift is visible), a thicker line + area
     fill, a single alert guide, and an HTML current-point dot overlaid on the
     curve end so it stays a true circle despite preserveAspectRatio="none".
     The 70 °C threshold is expressed by the curve / dot colour instead. */
  function makeTempTrend(w, h) {
    const ref = makeTrend(ACCENT_PRIMARY, w, h, { area: true, width: '2.6' });
    ref.root.classList.add('fl-agg-temp-spark');
    ref.padX = 5; /* leave room for the live dot without clipping */
    const yOf = v => h - 2 - Math.max(0, Math.min(1, (v - TEMP_LO) / (TEMP_HI - TEMP_LO))) * (h - 4);
    const guide = (v, color, label) => {
      const y = yOf(v).toFixed(1);
      const ln = svg('line', {
        x1: 0, x2: w, y1: y, y2: y,
        stroke: color, 'stroke-width': '1.2',
        'stroke-dasharray': '3 2.5', 'stroke-opacity': '.85'
      });
      const t = svg('title', {}); t.textContent = label; ln.appendChild(t);
      ref.root.insertBefore(ln, ref.line);
      return ln;
    };
    ref.alertLine = guide(TEMP_ALERT, GUIDE_TONES.idle, F.fmt(F._('%d° 告警'), TEMP_ALERT));
    ref.lo = TEMP_LO; ref.hi = TEMP_HI; ref.yOf = yOf;
    const plot = F.el('div', 'fl-agg-temp-plot');
    const dot = F.el('i', 'fl-agg-temp-dot');
    dot.style.left = ((w - ref.padX) / w * 100).toFixed(2) + '%';
    dot.hidden = true;
    F.add(plot, [ref.root, dot]);
    ref.plot = plot; ref.dot = dot;
    return ref;
  }
  /* Same naming chain as the client list: alias > DHCP/reported hostname >
     Docker label > MAC.  Used only for the busiest-device caption. */
  function clientDisplayName(c) {
    const P = F.Profiles;
    if (P && P.primaryName) {
      const n = P.primaryName(c);
      if (n && !(P.isMacLike ? P.isMacLike(n) : /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(String(n).trim()))) return n;
    }
    const alias = String(c.name || '').trim();
    if (alias && alias !== '*' && !(P && P.isMacLike && P.isMacLike(alias))) return alias;
    const host = P && P.reportedHostname ? P.reportedHostname(c) : String(c.hostname || '').trim();
    if (host && host !== '*' && !(P && P.isMacLike && P.isMacLike(host))) return host;
    return String(c.mac || alias || '');
  }
  /* patch an existing miniRing's arc + centre label without recreating SVG */
  function patchRing(svgEl, pct, color, label) {
    if (!svgEl) return;
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    const C = 2 * Math.PI * 14;
    const arc = svgEl.querySelector('.kpi-ring-arc');
    const txt = svgEl.querySelector('.kpi-ring-txt');
    if (arc) {
      arc.setAttribute('stroke-dasharray', (C * p / 100).toFixed(2) + ' ' + C.toFixed(2));
      if (color) arc.setAttribute('stroke', color);
    }
    if (txt) setText(txt, label);
  }

  /* ---- skeleton (only on visibility / layout change) ----------------- */
  function build(stripEl, c) {
    const U = F.KpiUtil;
    const layoutEl = F.el('div', 'fl-agg-layout');
    const row1 = F.el('div', 'fl-agg-main-row');
    const band = F.el('div', 'fl-agg-status-band');
    const r = { slots: {}, band: {} };

    /* Row 1 left: enlarged live-traffic hero — download + upload only.
       Connection count lives in the status band so neither rate column is
       squeezed and every number stays complete. */
    if (on(c, 'rx') || on(c, 'tx')) {
      const hero = F.el('div', 'fl-agg-card fl-agg-traffic');
      const head = F.el('div', 'fl-agg-card-head');
      const title = F.el('span', 'fl-agg-card-title');
      title.appendChild(U.kpiIco('rx'));
      title.appendChild(document.createTextNode(F._('实时流量')));
      const headRight = F.el('span', 'fl-agg-traffic-head-right');
      const legend = F.el('span', 'fl-agg-legend');
      if (on(c, 'rx')) legend.appendChild(dot('var(--rate-rx)', F._('下载')));
      if (on(c, 'tx')) legend.appendChild(dot('var(--rate-tx)', F._('上传')));
      const live = F.el('span', 'fl-agg-live-pill');
      live.appendChild(F.el('i', 'fl-dot'));
      live.appendChild(document.createTextNode(F._('实时刷新 · 1 秒')));
      F.add(headRight, [legend, live]);
      F.add(head, [title, headRight]);
      hero.appendChild(head);

      const grid = F.el('div', 'fl-agg-traffic-grid');
      grid.style.setProperty('--agg-cols', String((on(c, 'rx') ? 1 : 0) + (on(c, 'tx') ? 1 : 0)));
      if (on(c, 'rx')) {
        const b = F.el('div', 'fl-agg-metric');
        const l = F.el('div', 'fl-agg-metric-lab');
        l.appendChild(F.icon('down', 'fl-agg-metric-ico rx'));
        l.appendChild(document.createTextNode(F._('下载')));
        const v = rateBox();
        v.box.classList.add('rx');
        const sp = makeSpark('var(--rate-rx)', 160, 34);
        const foot = F.el('div', 'fl-agg-metric-foot');
        F.add(b, [l, v.box, sp.root, foot]);
        grid.appendChild(b);
        r.slots.rx = { val: v, foot, spark: sp };
      }
      if (on(c, 'tx')) {
        const b = F.el('div', 'fl-agg-metric');
        const l = F.el('div', 'fl-agg-metric-lab');
        l.appendChild(F.icon('up', 'fl-agg-metric-ico tx'));
        l.appendChild(document.createTextNode(F._('上传')));
        const v = rateBox();
        v.box.classList.add('tx');
        const sp = makeSpark('var(--rate-tx)', 160, 34);
        const foot = F.el('div', 'fl-agg-metric-foot');
        F.add(b, [l, v.box, sp.root, foot]);
        grid.appendChild(b);
        r.slots.tx = { val: v, foot, spark: sp };
      }
      hero.appendChild(grid);
      row1.appendChild(hero);
    }

    /* Row 1 right: 4 equal-height core cards.  Upper half = category / hero
       / caption; lower half = aligned secondary info separated by a hairline. */
    const coreIds = ['online', 'clients', 'temp', 'mem'];
    coreIds.forEach(id => {
      if (!on(c, id)) return;
      const card = F.el('div', 'fl-agg-card fl-agg-core kpi-card-detailed');
      card.dataset.id = id;
      const top = F.el('div', 'kpi-d-top');
      const catWrap = F.el('span', 'kpi-d-cat');
      F.add(catWrap, [U.kpiIco(id), F.el('span', 'kpi-d-cat-text', F._(U.KPI_CAT[id]))]);
      top.appendChild(catWrap);
      const mid = F.el('div', 'fl-agg-core-mid');
      const val = F.el('div', 'kpi-d-main');
      mid.appendChild(val);
      const bot = F.el('div', 'kpi-d-bottom fl-agg-core-upper');
      const extra = F.el('div', 'fl-agg-core-extra');
      const slot = { card, val, bot, extra };

      if (id === 'online') {
        /* Upper: run uptime.  Lower: 15-min real gateway-latency trend +
           current latency / WAN reconnect count. */
        slot.sub = F.el('div', 'fl-agg-core-sub fl-agg-online-sub');
        bot.appendChild(slot.sub);
        const head = F.el('div', 'fl-agg-extra-head');
        slot.latLab = F.el('span', 'fl-agg-extra-lab', F._('网关延迟'));
        slot.latTxt = F.el('span', 'fl-agg-extra-val mono');
        F.add(head, [slot.latLab, slot.latTxt]);
        slot.latSpark = makeTrend(ACCENT_SECONDARY, 100, 20);
        slot.latCaption = F.el('div', 'fl-agg-extra-cap');
        F.add(extra, [head, slot.latSpark.root, slot.latCaption]);
      } else if (id === 'clients') {
        /* Upper: wired/wireless counts.  Lower: proportion bar (primary =
           wired, secondary = wireless) + today's total + busiest device. */
        const counts = F.el('div', 'fl-agg-devtxt');
        slot.wiredTxt = F.el('span', 'mono');
        slot.wifiTxt = F.el('span', 'mono');
        F.add(counts, [
          F.el('span', '', F._('有线') + ' '), slot.wiredTxt,
          F.el('span', 'fl-agg-devtxt-dot', ' · '),
          F.el('span', '', F._('无线') + ' '), slot.wifiTxt
        ]);
        slot.counts = counts;
        bot.appendChild(counts);
        const bar = F.el('div', 'fl-agg-mix-bar');
        slot.wiredBar = F.el('i', 'fl-agg-mix-wired');
        slot.wifiBar = F.el('i', 'fl-agg-mix-wifi');
        F.add(bar, [slot.wiredBar, slot.wifiBar]);
        const todayLine = F.el('div', 'fl-agg-extra-head');
        slot.todayLab = F.el('span', 'fl-agg-extra-lab', F._('今日合计'));
        slot.today = F.el('span', 'fl-agg-extra-val mono');
        F.add(todayLine, [slot.todayLab, slot.today]);
        const topLine = F.el('div', 'fl-agg-top-dev');
        slot.topDevLab = F.el('span', 'fl-agg-top-lab', F._('最活跃') + '：');
        slot.topDevName = F.el('span', 'fl-agg-top-name');
        slot.topDevVal = F.el('span', 'fl-agg-top-val mono');
        F.add(topLine, [slot.topDevLab, slot.topDevName, slot.topDevVal]);
        F.add(extra, [bar, todayLine, topLine]);
      } else if (id === 'temp') {
        slot.ring = U.miniRing(0, ACCENT_PRIMARY, '—');
        mid.appendChild(slot.ring);
        slot.sub = F.el('div', 'fl-agg-core-sub');
        /* Compact "负载" caption sits in the existing 22px caption row right
           below the ring — zero extra height, unambiguous ring semantics. */
        slot.ringCap = F.el('span', 'fl-agg-ring-cap', F._('负载'));
        F.add(bot, [slot.sub, slot.ringCap]);
        /* Lower: 20–90 °C 15-min real thermal trend + live dot, single 85 °C
           alert guide and real min–max caption (no fabricated samples). */
        slot.tempSpark = makeTempTrend(100, 40);
        const foot = F.el('div', 'fl-agg-temp-foot');
        slot.tempRange = F.el('span', 'fl-agg-temp-range mono');
        slot.tempWin = F.el('i', 'fl-agg-temp-win', F._('近 15 分钟'));
        slot.tempMM = F.el('span', '', '');
        F.add(slot.tempRange, [slot.tempWin, document.createTextNode(' '), slot.tempMM]);
        slot.tempRange.hidden = true;
        const a = F.el('span', 'fl-agg-thr fl-agg-thr-alert', F.fmt(F._('%d° 告警'), TEMP_ALERT));
        F.add(foot, [slot.tempRange, a]);
        slot.tempCap = foot;
        slot.noSensor = F.el('div', 'fl-agg-extra-cap', F._('无温度传感器'));
        slot.noSensor.hidden = true;
        F.add(extra, [slot.tempSpark.plot, foot, slot.noSensor]);
      } else if (id === 'mem') {
        slot.ring = U.miniRing(0, ACCENT_PRIMARY, '0%');
        mid.appendChild(slot.ring);
        slot.sub = F.el('div', 'fl-agg-core-sub');
        bot.appendChild(slot.sub);
        /* Lower: stacked bar (used / cache / remaining available) + values.
           Cache segment only appears when ubus system info exposes it. */
        const stack = F.el('div', 'fl-agg-stack');
        slot.usedBar = F.el('i', 'fl-agg-stack-used');
        slot.cacheBar = F.el('i', 'fl-agg-stack-cache');
        F.add(stack, [slot.usedBar, slot.cacheBar]);
        const cap = F.el('div', 'fl-agg-stack-cap');
        slot.usedTxt = F.el('span', 'fl-agg-stack-kv mono');
        slot.cacheTxt = F.el('span', 'fl-agg-stack-kv mono');
        F.add(cap, [slot.usedTxt, slot.cacheTxt]);
        const note = F.el('div', 'fl-agg-extra-cap', F._('已用 + 缓存，其余可用'));
        F.add(extra, [stack, cap, note]);
      }
      F.add(card, [top, mid, bot, extra]);
      row1.appendChild(card);
      r.slots[id] = slot;
    });
    layoutEl.appendChild(row1);

    /* Row 2: single-line status band — six balanced, page-unique segments:
       NAT / connections / today / load / disk / firmware+kernel. */
    function seg(id, title, iconId) {
      const el = F.el('div', 'fl-agg-seg');
      el.dataset.id = id;
      const row = F.el('div', 'fl-agg-seg-row');
      const lab = F.el('span', 'fl-agg-seg-lab');
      lab.appendChild(U.kpiIco(iconId || id));
      lab.appendChild(F.el('span', 'fl-agg-seg-title', title));
      const val = F.el('span', 'fl-agg-seg-val');
      const txt = F.el('span', 'fl-agg-seg-txt');
      val.appendChild(txt);
      F.add(row, [lab, val]);
      el.appendChild(row);
      band.appendChild(el);
      r.band[id] = { el, row, val, txt };
      return r.band[id];
    }
    if (on(c, 'nat')) {
      const x = seg('nat', F._('NAT'), 'nat');
      x.badge = F.el('span', 'kpi-d-badge fl-agg-seg-badge');
      x.val.appendChild(x.badge);
    }
    /* Compact status-band labels have their own short i18n keys: English
       shows "Conn." / "Today" / "Load" so the single-line band has room
       for large values, while zh_Hans.po maps them back to full Chinese. */
    if (on(c, 'conns')) seg('conns', F._('Conn.'), 'network');
    if (on(c, 'clients')) {
      const x = seg('today', F._('今日流量合计'), 'today');
      x.txt.className = 'fl-agg-seg-txt mono fl-agg-today';
      x.rx = F.el('span', 'fl-agg-today-rx fl-agg-today-part');
      F.add(x.rx, [F.el('span', 'fl-agg-today-arrow', '↓'), x.rxVal = F.el('span', 'fl-agg-today-val')]);
      x.sep = F.el('span', 'fl-agg-today-sep', '·');
      x.tx = F.el('span', 'fl-agg-today-tx fl-agg-today-part');
      F.add(x.tx, [F.el('span', 'fl-agg-today-arrow', '↑'), x.txVal = F.el('span', 'fl-agg-today-val')]);
      F.add(x.txt, [x.rx, x.sep, x.tx]);
    }
    if (on(c, 'load')) seg('load', F._('Load'), 'load');
    /* Two unique system metrics replacing the duplicated WAN / IPv6 segments. */
    seg('disk', F._('磁盘'), 'disk');
    seg('fw', F._('固件'), 'fw');
    /* Standalone hairline items let space-between center each divider in
       the gap between adjacent content-sized segments. */
    const bandSegs = Array.prototype.slice.call(band.querySelectorAll('.fl-agg-seg'));
    for (let i = 1; i < bandSegs.length; i++) {
      band.insertBefore(F.el('i', 'fl-agg-sep'), bandSegs[i]);
    }
    layoutEl.appendChild(band);

    layout = layoutEl;
    refs = r;
    stripEl.appendChild(layoutEl);
    layoutKey = keyOf(c);
    return layoutEl;
  }

  /* ---- 60s sliding window for the "1 分钟均值" footer ------------------
   * Reuses the same real-time sample stream that feeds the traffic hero's
   * mini waveforms (s.traffic.rx / s.traffic.tx in Mbps, fed from s.rx / s.tx
   * once per poll by 02b-live.js).  Wall-clock stamps keep the window exact
   * at 1s / 2s / 5s refresh cadences; only samples from the last 60 seconds
   * are averaged, startup uses the samples already collected, and with no
   * samples at all the footer renders "--".  No backend API or new dependency. */
  const AVG_WINDOW_MS = 60000;
  let avgQueue = [];   // [{ t, rx, tx }] in bps, oldest -> newest

  function minuteAvg(s, rxArr, txArr, now) {
    if (!avgQueue.length) {
      const n = Math.min(rxArr.length, txArr.length);
      const gap = (F.Settings && F.Settings.refreshMs) ? F.Settings.refreshMs() : 1000;
      for (let i = 0; i < n; i++) {
        const rx = rxArr[i] == null ? NaN : Number(rxArr[i]) * 1048576;
        const tx = txArr[i] == null ? NaN : Number(txArr[i]) * 1048576;
        if (isFinite(rx) && isFinite(tx))
          avgQueue.push({ t: now - (n - 1 - i) * gap, rx: rx, tx: tx });
      }
    }
    const last = avgQueue[avgQueue.length - 1];
    const rx = s.rx == null ? NaN : Number(s.rx);
    const tx = s.tx == null ? NaN : Number(s.tx);
    if (isFinite(rx) && isFinite(tx)) {
      if (last && now === last.t) { last.rx = rx; last.tx = tx; }
      else if (!last || now > last.t || last.rx !== rx || last.tx !== tx)
        avgQueue.push({ t: now, rx: rx, tx: tx });
    }
    const cut = now - AVG_WINDOW_MS;
    while (avgQueue.length && avgQueue[0].t < cut) avgQueue.shift();
    if (!avgQueue.length) return null;
    let sumRx = 0, sumTx = 0;
    for (let i = 0; i < avgQueue.length; i++) {
      sumRx += avgQueue[i].rx; sumTx += avgQueue[i].tx;
    }
    return { rx: sumRx / avgQueue.length, tx: sumTx / avgQueue.length };
  }

  /* ---- 1s incremental patch ----------------------------------------- */
  function update(s, c) {
    const U = F.KpiUtil;
    const wan = s.wan || {}, cl = U.clientCounts(s), hw = s.hw || {}, cores = F.cpuCores(s);
    const traffic = s.traffic || {};
    const down = !!(F.Health && !F.Health.online);
    const rxArr = traffic.rx || [], txArr = traffic.tx || [];
    const avg = minuteAvg(s, rxArr, txArr, Date.now());
    /* traffic hero — each sparkline reuses the exact main-chart Mbps series
       and self-scales to the visible 24-sample window.  Footers show the
       60-second mean so peaks remain unique to the trend panel below. */
    if (refs.slots.rx) {
      const x = refs.slots.rx;
      patchRate(x.val, s.rx);
      setText(x.foot, F.fmt(F._('1 分钟均值 %s'), avg ? F.rate(avg.rx) : '--'));
      patchSpark(x.spark, rxArr);
    }
    if (refs.slots.tx) {
      const x = refs.slots.tx;
      patchRate(x.val, s.tx);
      setText(x.foot, F.fmt(F._('1 分钟均值 %s'), avg ? F.rate(avg.tx) : '--'));
      patchSpark(x.spark, txArr);
    }

    /* core cards */
    if (refs.slots.online) {
      const x = refs.slots.online;
      const cls = 'kpi-d-main sm ' + (down ? 'reconnecting' : 'ok');
      if (x.val.className !== cls) x.val.className = cls;
      const state = down ? 'down' : 'ok';
      if (x.val.dataset.state !== state) {
        x.val.dataset.state = state;
        x.val.textContent = '';
        x.val.appendChild(F.el('i', 'fl-dot' + (down ? ' fl-dot-warn' : '')));
        if (down) x.val.appendChild(document.createTextNode(F._('连接中断 · 正在重连...')));
        else {
          x.val.appendChild(F.el('span', 'kpi-ok-prefix fl-val-prefix', F._('在线 ·') + ' '));
          x.val.appendChild(U.okHealthNode());
        }
      }
      setText(x.sub, down ? F._('等待路由器响应') : F._('运行') + ' ' + uptimeStr(s.uptime));
      const ms = Number(wan.latency), hasLat = isFinite(ms) && ms > 0;
      setText(x.latTxt, F.fmtLatency(wan.latency));
      const rec = Math.max(0, Math.round(Number(wan.reconnects) || 0));
      setText(x.latCaption, F.fmt(F._('近 15 分钟 · WAN 重连 %d 次'), rec));
      x.latSpark.root.title = F._('近 15 分钟网关延迟');
      /* Reuse the router's real 15-minute ping samples; older CGI without the
         history array falls back to the local tick queue. */
      let hist = Array.isArray(wan.latencyHistory) ? wan.latencyHistory : null;
      if (!hist) {
        if (hasLat) { latHistory.push(ms); if (latHistory.length > 30) latHistory.shift(); }
        hist = latHistory;
      }
      const latColor = !hasLat ? DANGER
        : ms >= 150 ? DANGER : ms >= 50 ? WARN : ACCENT_SECONDARY;
      /* Auto-fit y domain to the 15-min min/max (null lo/hi) so 1–2 ms
         gateway jitter produces a visible wave instead of a bottom flatline. */
      patchTrend(x.latSpark, hist, null, null, latColor);
    }
    if (refs.slots.clients) {
      const x = refs.slots.clients;
      F.valueMarkup(x.val, F.fmt(F._('%d 台'), cl.total), 'display');
      setText(x.wiredTxt, String(cl.lan == null ? 0 : cl.lan));
      setText(x.wifiTxt, String(cl.wifi == null ? 0 : cl.wifi));
      x.counts.title = F.fmt(F._('%d 台有线 · %d 台无线'), cl.lan, cl.wifi);
      const lan = Math.max(0, Number(cl.lan) || 0), wifi = Math.max(0, Number(cl.wifi) || 0);
      const tot = lan + wifi;
      x.wiredBar.style.width = (tot ? lan / tot * 100 : 0).toFixed(2) + '%';
      x.wifiBar.style.width = (tot ? wifi / tot * 100 : 0).toFixed(2) + '%';
      const list = Array.isArray(s.clients) ? s.clients : [];
      const online = list.filter(z => z && z.online);
      /* Exact same source + formula as the status band's 今日流量合计:
         online clients' per-MAC conntrack todayRx + todayTx.  The tooltip
         names the split so a rounded total never looks like download-only. */
      let todayRx = 0, todayTx = 0, top = null;
      online.forEach(z => {
        const rx = Number(z.todayRx) || 0, tx = Number(z.todayTx) || 0;
        const v = Number(z.today) || (rx + tx);
        todayRx += rx; todayTx += tx;
        if (!top || v > top.today) top = { name: clientDisplayName(z), today: v };
      });
      const todaySum = todayRx + todayTx;
      setText(x.today, todaySum > 0 ? F.bytes(todaySum) : '—');
      const todayTip = todaySum > 0
        ? F.fmt(F._('在线终端今日合计：下行 %s + 上行 %s（与状态带同源）'),
          F.bytes(todayRx), F.bytes(todayTx))
        : F._('在线终端今日合计（与状态带同源）');
      x.today.title = todayTip;
      x.todayLab.title = todayTip;
      if (top && top.today > 0) {
        setText(x.topDevName, top.name);
        setText(x.topDevVal, F.bytes(top.today));
        x.topDevName.title = F.fmt(F._('最活跃：%s · %s'), top.name, F.bytes(top.today));
        /* A bare MAC display name carries the same privacy blur as the
           client list's MAC column; named devices stay legible. */
        const P = F.Profiles;
        const bareMac = P && P.isMacLike ? P.isMacLike(top.name)
          : /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(String(top.name || '').trim());
        x.topDevName.classList.toggle('fl-private-mac', !!bareMac);
      } else {
        setText(x.topDevName, '—');
        setText(x.topDevVal, '');
        x.topDevName.title = '';
        x.topDevName.classList.remove('fl-private-mac');
      }
    }
    if (refs.slots.temp) {
      const x = refs.slots.temp;
      const has = U.hasTemp(s), tv = Number(hw.temp);
      const level = has ? (tv < 45 ? 'opt' : tv <= 65 ? 'norm' : tv <= 75 ? 'warm' : 'hot') : 'off';
      const hot = level === 'hot';
      F.valueMarkup(x.val, has ? U.tempVal(s) : (hw.cpu != null ? hw.cpu + '%' : '—'), 'display');
      x.val.className = 'kpi-d-main' + (hot ? ' is-hot' : '');
      const bandTxt = has ? (level === 'opt' ? F._('散热良好') : level === 'norm' ? F._('温度正常')
        : level === 'warm' ? F._('温度偏高') : F._('注意散热')) : '';
      /* Keep the caption short enough to never clip "温..."; the thermal band
         stays available in the hover title together with the full load readout. */
      const shortSub = F.fmt(F._('CPU 负载: %s · %d 核'),
        hw.cpu != null ? hw.cpu + '%' : '—', cores);
      setText(x.sub, shortSub);
      x.sub.title = shortSub + (bandTxt ? ' · ' + bandTxt : '');
      /* The ring always measures CPU LOAD (not temperature), so the hero
         temperature and the ring percentage can never be conflated. */
      const cpuPct = Math.max(0, Math.min(100, Number(hw.cpu) || 0));
      const cpuRingTxt = hw.cpu != null ? Math.round(cpuPct) + '%' : '—';
      const ringTip = F.fmt(F._('CPU 负载 %s'), cpuRingTxt);
      patchRing(x.ring, cpuPct, levelColor(cpuPct, 80, 90), cpuRingTxt);
      x.ring.setAttribute('title', ringTip);
      x.ringCap.title = ringTip;
      /* Curve, gradient area and glowing end dot share the live primary accent
         in the normal band; 70–85 °C escalates to warning, >=85 °C to danger. */
      const tColor = !has ? 'var(--offline-track)'
        : tv >= TEMP_ALERT ? DANGER
        : tv >= TEMP_WARN ? WARN : ACCENT_PRIMARY;
      let hist = Array.isArray(hw.tempHistory) ? hw.tempHistory : null;
      if (!hist) {
        if (has) { tempHistory.push(tv); if (tempHistory.length > 30) tempHistory.shift(); }
        hist = tempHistory;
      }
      /* Append the live reading as the curve's end point so the dot always
         matches the hero number even between the CGI's 25s history samples.
         Only SVG attributes / dot style are patched on each 1s tick — no DOM
         rebuild, fixed 30-sample window, smooth scrolling as samples append. */
      const arr = (Array.isArray(hist) ? hist : []).slice(-30)
        .map(Number).filter(v => isFinite(v) && v > 0);
      if (has && (!arr.length || Math.abs(arr[arr.length - 1] - tv) > 0.01)) {
        arr.push(tv);
        if (arr.length > 30) arr.shift();
      }
      patchTrend(x.tempSpark, arr, x.tempSpark.lo, x.tempSpark.hi, tColor);
      /* Alert guide + caption: neutral grey below 70 °C, amber 70–85 °C,
         red at/above 85 °C; falls back to grey as soon as temp drops. */
      const guideTone = !has ? 'idle'
        : tv >= TEMP_ALERT ? 'alert' : tv >= TEMP_WARN ? 'warn' : 'idle';
      if (x.tempSpark.alertLine && x.tempSpark.alertLine.dataset.tone !== guideTone) {
        x.tempSpark.alertLine.dataset.tone = guideTone;
        x.tempSpark.alertLine.setAttribute('stroke', GUIDE_TONES[guideTone]);
        const thr = x.tempCap && x.tempCap.querySelector('.fl-agg-thr-alert');
        if (thr) thr.style.color = GUIDE_TONES[guideTone];
      }
      const dot = x.tempSpark.dot;
      dot.hidden = !arr.length;
      if (arr.length) {
        const top = (x.tempSpark.yOf(arr[arr.length - 1]) / x.tempSpark.h * 100).toFixed(2) + '%';
        if (dot.style.top !== top) dot.style.top = top;
        if (dot.style.color !== tColor) dot.style.color = tColor;
        const mn = Math.round(Math.min.apply(null, arr));
        const mx = Math.round(Math.max.apply(null, arr));
        setText(x.tempMM, F.fmt(F._('%s–%s°C'), mn, mx));
        x.tempRange.title = F.fmt(F._('近 15 分钟最低 %s°C · 最高 %s°C'), mn, mx);
        x.tempRange.hidden = false;
      } else {
        setText(x.tempMM, '');
        x.tempRange.title = '';
        x.tempRange.hidden = true;
      }
      x.noSensor.hidden = has;
    }
    if (refs.slots.mem) {
      const x = refs.slots.mem, m = U.memParts(s);
      F.valueMarkup(x.val, m.used, 'display');
      setText(x.sub, F.fmt(F._('可用: %s'), m.free) + ' / ' + m.total);
      /* Ring and "已用" bar share one exact colour at every tier, so the card
         never splits into a green ring above a theme-tinted bar. */
      const memColor = levelColor(m.pct, 80, 90);
      patchRing(x.ring, m.pct, memColor, m.pct.toFixed(1) + '%');
      const usedMB = Math.max(0, Number(hw.memUsed) || 0), totalMB = Math.max(0, Number(hw.memTotal) || 0);
      /* Cache is read ONLY from ubus system info; null => no cache segment
         and no cache number at all (never a fabricated value). */
      const rawCache = (typeof hw.memCached === 'number' && isFinite(hw.memCached)) ? hw.memCached : null;
      const cacheMB = rawCache == null ? null
        : Math.min(Math.max(0, rawCache), Math.max(0, totalMB - usedMB));
      x.usedBar.style.background = memColor;
      x.usedBar.style.width = (totalMB > 0 ? Math.min(100, usedMB / totalMB * 100) : 0).toFixed(2) + '%';
      x.cacheBar.style.width = (totalMB > 0 && cacheMB != null ? cacheMB / totalMB * 100 : 0).toFixed(2) + '%';
      setText(x.usedTxt, F.fmt(F._('已用 %s'), m.used));
      if (cacheMB != null) {
        x.cacheTxt.hidden = false;
        setText(x.cacheTxt, F.fmt(F._('缓存 %s'), U.fmtMB(cacheMB)));
      } else {
        x.cacheTxt.hidden = true;
        setText(x.cacheTxt, '');
      }
    }

    /* single-line status band */
    if (rBand('nat')) {
      const x = rBand('nat'), nv = U.natCard(wan, s);
      const token = String(nv.hero || '').replace(/^NAT\s*·\s*/i, '');
      const badgeWord = String(nv.badge || '').replace(/^●\s*/, '').trim();
      /* Avoid "未验证 ● 未验证" / "对称型 ● 对称型" duplication in one line. */
      setText(x.txt, badgeWord && (badgeWord === token || token.indexOf(badgeWord) >= 0) ? '' : token);
      x.txt.className = 'fl-agg-seg-txt ' + nv.grade;
      setText(x.badge, nv.badge);
      x.badge.className = 'kpi-d-badge badge-' + nv.tone + ' fl-agg-seg-badge';
      x.el.title = nv.foot || '';
    }
    if (rBand('conns')) {
      const x = rBand('conns');
      setText(x.txt, `${F.num(s.conns)} / ${F.num(s.connsMax)}`);
      x.txt.className = 'fl-agg-seg-txt mono';
    }
    if (rBand('today')) {
      /* Same accounting as the client list's "today" column and the device
         card's "今日合计": the two components of each online client's today
         bytes, already carried by the snapshot as todayRx / todayTx. */
      const x = rBand('today');
      const list = Array.isArray(s.clients) ? s.clients : [];
      let rx = 0, tx = 0;
      list.forEach(z => {
        if (z && z.online) {
          rx += Number(z.todayRx) || 0;
          tx += Number(z.todayTx) || 0;
        }
      });
      const sum = rx + tx;
      setText(x.rxVal, sum > 0 ? F.bytes(rx) : '—');
      setText(x.txVal, sum > 0 ? F.bytes(tx) : '—');
    }
    if (rBand('load')) {
      const x = rBand('load'), g = U.loadGrade(s);
      setText(x.txt, g.v.toFixed(2));
      x.txt.className = 'fl-agg-seg-txt mono load-' + g.cls;
    }
    if (rBand('disk')) {
      const x = rBand('disk'), used = Number(hw.diskUsed) || 0, total = Number(hw.diskTotal) || 0;
      const pct = total > 0 ? Math.round(used / total * 100) : 0;
      setText(x.txt, total > 0
        ? pct + '% · ' + used.toFixed(1) + '/' + total.toFixed(1) + ' GB' : '—');
      x.txt.className = 'fl-agg-seg-txt mono'
        + (pct >= 85 ? ' load-alert' : pct >= 70 ? ' load-warn' : '');
    }
    if (rBand('fw')) {
      const x = rBand('fw'), b = s.board || {};
      const parts = [b.version, b.kernel].filter(v => v && String(v).trim());
      setText(x.txt, parts.length ? parts.join(' · ') : '—');
      x.txt.className = 'fl-agg-seg-txt mono';
    }
    fitStatusBand();
  }
  /* Keep every segment's label+value inside its own cell: if the natural
     content is wider than the flexed cell, step the value (and label) down
     one size rather than wrapping, truncating or crossing a divider. */
  function fitStatusBand() {
    if (!layout) return;
    const band = layout.querySelector('.fl-agg-status-band');
    if (!band) return;
    band.querySelectorAll('.fl-agg-seg').forEach(function (seg) {
      const row = seg.querySelector('.fl-agg-seg-row');
      const lab = seg.querySelector('.fl-agg-seg-lab');
      const val = seg.querySelector('.fl-agg-seg-val');
      if (!row || !lab || !val) return;
      lab.classList.remove('is-fit-sm');
      val.classList.remove('is-fit-sm', 'is-fit-xs');
      const cs = getComputedStyle(seg);
      const avail = seg.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      const gap = parseFloat(getComputedStyle(row).columnGap || 6) || 6;
      const need = () => lab.scrollWidth + val.scrollWidth + gap;
      if (need() > avail + 1) {
        lab.classList.add('is-fit-sm');
        val.classList.add('is-fit-sm');
      }
      if (need() > avail + 1) val.classList.add('is-fit-xs');
    });
  }
  function rBand(id) { return refs && refs.band[id]; }
  function uptimeStr(sec) {
    if (sec == null) return '—';
    sec = Math.max(0, Math.floor(sec));
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
          m = Math.floor(sec % 3600 / 60);
    return d > 0 ? d + 'd ' + h + 'h ' + m + 'm'
         : h > 0 ? h + 'h ' + m + 'm' : m + 'm';
  }

  F.Aggregate = {
    hide() { if (layout) layout.hidden = true; },
    render(stripEl, s, c) {
      if (!layout || layoutKey !== keyOf(c) || layout.parentNode !== stripEl) {
        const old = F.$('.fl-agg-layout', stripEl);
        if (old) old.remove();
        build(stripEl, c);
      }
      layout.hidden = false;
      update(s, c);
    }
  };
})(window.Flux);
