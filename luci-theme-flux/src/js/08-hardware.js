/* luci-theme-flux — hardware topology busbar, system load */
(function (F) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  let portsEl, metaEl, msBadgeEl, sig = '', rowsMeta = [], tipEl = null, lastSnapshot = null;
  let sumUpEl, sumDownEl, sumCapEl;
  let ro = null;

  /* Icon + title as ONE flex group so space-between keeps them adjacent on
     the left and only the status tag floats right. */
  function hwTitle(icon, label) {
    const wrap = F.el('div', 'fl-hw-card-title');
    F.add(wrap, [F.icon(icon, 'fl-hw-title-ico', '1.5', 16), F.el('strong', '', label)]);
    return wrap;
  }

  /* Lightweight inline chip/RAM line icon + single-line header for the
     Memory & Storage cell, matching the physical-ports header baseline.
     Icon colour follows the live theme accent (see 06b-sysload.css). */
  function msHeader() {
    const wrap = F.el('div', 'fl-hw-card-head fl-ms-head');
    const line = F.el('div', 'fl-hw-card-title fl-ms-title-line');
    const ico = document.createElementNS(SVG_NS, 'svg');
    ico.setAttribute('class', 'fl-ms-head-ico');
    ico.setAttribute('viewBox', '0 0 16 16');
    ico.setAttribute('width', '16');
    ico.setAttribute('height', '16');
    ico.setAttribute('fill', 'none');
    ico.setAttribute('stroke', 'currentColor');
    ico.setAttribute('stroke-width', '1.3');
    ico.setAttribute('stroke-linecap', 'round');
    ico.setAttribute('stroke-linejoin', 'round');
    ico.setAttribute('aria-hidden', 'true');
    ico.innerHTML = '<rect x="3" y="3" width="10" height="10" rx="1.6"/>' +
      '<rect x="6" y="6" width="4" height="4" rx=".6"/>' +
      '<path d="M5.5 1.5V3 M8 1.5V3 M10.5 1.5V3 M5.5 13V14.5 M8 13V14.5 M10.5 13V14.5 ' +
      'M1.5 5.5H3 M1.5 8H3 M1.5 10.5H3 M13 5.5H14.5 M13 8H14.5 M13 10.5H14.5"/>';
    line.appendChild(ico);
    line.appendChild(F.el('strong', '', F._('内存与存储')));
    wrap.appendChild(line);
    /* Host slot: SysLoad paints a static pill (<=3) or a clickable 3/N
       button here on every snapshot, so the header never needs a reload. */
    msBadgeEl = F.el('span', 'fl-ms-badge-slot');
    wrap.appendChild(msBadgeEl);
    return wrap;
  }
  function hardwarePanel() {
    /* Two peer, standalone cards — no outer panel wrapper and no aggregate
       title row.  They sit at the exact same hierarchy as the telemetry cards
       above, with a single grid gap between them and no nested chrome. */
    const split = F.el('div', 'fl-hw-split');

    const portsCard = F.el('div', 'fl-hw-minimal-card fl-hw-ports-card');
    const portsHead = F.el('div', 'fl-hw-card-head');
    metaEl = F.el('span', 'fl-hw-card-meta mono', '', 'LINK');
    F.add(portsHead, [hwTitle('ethernet', F._('物理网口')), metaEl]);
    portsCard.appendChild(portsHead);
    portsEl = F.el('div', 'fl-ports-grid');
    portsCard.appendChild(portsEl);
    portsCard.appendChild(linkSummary());
    split.appendChild(portsCard);

    /* Memory & Storage area is self-contained (08b-sysload.js owns markup
       + live updates).  Both cards share the exact same top and bottom edge. */
    const loadCard = F.el('div', 'fl-hw-minimal-card fl-hw-load-card');
    loadCard.appendChild(msHeader());
    loadCard.appendChild(F.SysLoad.create());
    split.appendChild(loadCard);

    /* The quick-action strip was removed from the dashboard; the 1px
       client-row seam (on .fl-clients / .fl-hw-split) closes the pair. */
    return split;
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, ch =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  /* Physical-port card attribution: the snapshot publishes per-port MACs
     (ports[].macs) from the bridge FDB map; client objects themselves carry
     no ethX / port / link-speed fields. */
  function linkedClients(s, p) {
    const macs = Array.isArray(p.macs) ? p.macs : [];
    if (!macs.length) return [];
    const set = new Set(macs.map(m => String(m || '').toLowerCase()));
    return (s.clients || []).filter(c => c.online && set.has(String(c.mac || '').toLowerCase()));
  }

  /* Single-instantiation footer bar: live ticks only mutate text nodes. */
  function linkSummary() {
    const bar = F.el('div', 'fl-port-summary');
    const left = F.el('div', 'fl-port-summary-left fl-port-legend');
    /* Minimal link-state legend (not live data): dot colours echo the RJ45
       rate capsules — green 1000M, cyan 2.5G, hollow grey not connected. */
    [
      ['is-gig', '1000M'],
      ['is-multi', '2.5G'],
      ['is-off', F._('未连接')]
    ].forEach(item => {
      const el = F.el('span', 'fl-port-legend-item ' + item[0]);
      F.add(el, [F.el('i', 'fl-port-legend-dot'), F.el('span', '', item[1])]);
      left.appendChild(el);
    });
    const right = F.el('div', 'fl-port-summary-right');
    sumCapEl = F.el('span', 'fl-port-summary-cap', F._('总吞吐') + ':');
    const up = F.el('span', 'fl-port-summary-up');
    sumUpEl = F.el('span', 'fl-port-summary-num mono');
    F.add(up, [F.el('i', 'fl-port-summary-arr', '↑'), sumUpEl]);
    const down = F.el('span', 'fl-port-summary-down');
    sumDownEl = F.el('span', 'fl-port-summary-num mono');
    F.add(down, [F.el('i', 'fl-port-summary-arr-down', '↓'), sumDownEl]);
    F.add(right, [sumCapEl, up, down]);
    F.add(bar, [left, right]);
    return bar;
  }

  /* Near-square wireframe RJ45 (viewBox 0 0 48 44, shown 54x50):
     double rounded hairline frame, standard inverted-"凸" latch socket
     (wide top, narrow bottom tab), 8 thin gold fingers confined to the
     top third, and two small LED / mounting holes at the bottom corners.
     CSS uses non-scaling-stroke so the hairlines stay exactly as thin. */
  function rj45Svg() {
    return '<span class="fl-port-icon">' +
      '<svg class="fl-rj45-svg" viewBox="0 0 48 44" width="54" height="50" ' +
        'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">' +
        '<rect class="fl-rj-frame" x="3" y="3" width="42" height="38" rx="5"/>' +
        '<rect class="fl-rj-inner" x="6" y="6" width="36" height="32" rx="3" stroke-opacity="0.45" stroke-width="1"/>' +
        '<path class="fl-rj-slot" d="M12 10 H36 V26 H29 V30 H27 V33 H21 V30 H19 V26 H12 Z"/>' +
        '<path class="fl-rj-pin" d="M15.5 10 V17 M18 10 V17 M20.5 10 V17 M23 10 V17 ' +
          'M25.5 10 V17 M28 10 V17 M30.5 10 V17 M33 10 V17" stroke-width="1.2" stroke-linecap="round"/>' +
        '<circle class="fl-rj-led" cx="11" cy="34" r="2.2"/>' +
        '<circle class="fl-rj-led" cx="37" cy="34" r="2.2"/>' +
        '<circle class="fl-rj-led-hi" cx="10.3" cy="33.3" r="0.45"/>' +
        '<circle class="fl-rj-led-hi" cx="36.3" cy="33.3" r="0.45"/>' +
      '</svg>' +
    '</span>';
  }

  function rateInfo(p) {
    const up = !!p.up;
    const mb = parseInt(String(p.speed || '').replace(/[^0-9]/g, ''), 10) || 0;
    const tier = !up ? 'off' : (mb >= 2500 ? 'multi' : 'gig');
    let label = 'OFF';
    if (up) label = mb >= 10000 ? (mb / 1000) + 'G' : (mb ? mb + 'M' : 'LINK');
    return { up: up, mb: mb, tier: tier, label: label };
  }

  /* Compact bps micro-readout: single formatter shared by the rate row under
     each port card, the footer totals and the port tooltip (RX/TX), so all
     three readouts always agree. */
  function fmtMicro(bytesPerSec) {
    const b = Math.max(0, Number(bytesPerSec) || 0) * 8; // bits per second
    if (b >= 1073741824) return (b / 1073741824).toFixed(1) + 'Gbps';
    if (b >= 1048576) return (b / 1048576).toFixed(b >= 10485760 ? 0 : 1) + 'Mbps';
    if (b >= 1024) return Math.round(b / 1024) + 'Kbps';
    return Math.round(b) + 'bps';
  }

  /* Body-level singleton tooltip: position:absolute, never in document flow. */
  function ensureTip() {
    if (tipEl) return tipEl;
    tipEl = F.el('div', 'fl-port-tooltip');
    document.body.appendChild(tipEl);
    const hide = () => { tipEl.classList.remove('is-show'); tipEl._card = null; };
    const move = e => {
      const card = e.target && e.target.closest ? e.target.closest('.fl-port-node') : null;
      if (!card) { hide(); return; }
      const html = card.dataset.tip || '';
      if (tipEl.dataset.html !== html) { tipEl.innerHTML = html; tipEl.dataset.html = html; }
      tipEl._card = card;
      tipEl.classList.add('is-show');
      const r = card.getBoundingClientRect(), t = tipEl.getBoundingClientRect();
      let x = r.left + r.width / 2 - t.width / 2;
      let y = r.top - t.height - 10;
      if (y < 8) y = r.bottom + 10;
      x = Math.max(8, Math.min(window.innerWidth - t.width - 8, x));
      tipEl.style.left = Math.round(x + window.scrollX) + 'px';
      tipEl.style.top = Math.round(y + window.scrollY) + 'px';
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseleave', hide);
    window.addEventListener('scroll', hide, { passive: true });
    return tipEl;
  }

  /* RX/TX come from the exact same per-port values the card row shows
     (WAN falls back to the router-wide throughput) so the two never drift. */
  function tipHtml(p, info, rx, tx) {
    const duplex = !info.up ? F._('未连接')
      : (/half/i.test(String(p.duplex || '')) ? F._('半双工') : F._('全双工'));
    return '<div class="fl-ptt-name mono">' + esc((p.name || '').toUpperCase() + ' ' + (p.role || '')) + '</div>' +
      '<div class="fl-ptt-row"><span>' + F._('双工模式') + '</span><b>' + esc(duplex) + '</b></div>' +
      '<div class="fl-ptt-row"><span>RX</span><b class="mono">' + fmtMicro(rx) + '</b></div>' +
      '<div class="fl-ptt-row"><span>TX</span><b class="mono">' + fmtMicro(tx) + '</b></div>' +
      '<div class="fl-ptt-row"><span>' + F._('链路速率') + '</span><b class="mono">' + esc(info.label) + '</b></div>';
  }

  /* Port-count-driven scale ladder with 6 ports as the 1:1 baseline.
     CSS clamps the effective icon scale to [0.82, 1.22] as a second guard,
     so sparse 2-port boards never render clumsy oversized icons and dense
     9+ port boards never shrink to illegible hairlines.  --port-gap drives
     both the vertical rhythm between bus rows and the horizontal gutter
     between port columns; layoutBuses() reads real offsetLeft/offsetWidth
     so topology wires follow the gap automatically. */
  const PORT_SCALE_MIN = 0.82, PORT_SCALE_MAX = 1.22;
  function applyPortScale(n) {
    const count = Math.max(1, Number(n) || 1);
    let scale, gap;
    if (count <= 2) { scale = 1.22; gap = 14; }
    else if (count <= 4) { scale = 1.12; gap = 14; }
    else if (count <= 6) { scale = 1.00; gap = 14; }  /* 6-port baseline */
    else if (count <= 8) { scale = 0.86; gap = 10; }
    else { scale = 0.82; gap = 8; }
    scale = Math.min(PORT_SCALE_MAX, Math.max(PORT_SCALE_MIN, scale));
    if (portsEl.dataset.portCount !== String(count)) {
      portsEl.dataset.portCount = String(count);
      portsEl.style.setProperty('--port-scale', String(scale));
      portsEl.style.setProperty('--port-gap', gap + 'px');
    }
    return scale + '|' + gap;
  }

  /* Columns per bus row: <=6 ports sit on a single full busbar; 7-8 use 4+4,
     >8 wrap naturally onto 6-wide busbars (4-6 per row).  Narrow containers
     reduce to 3 or 2 so labels never collide. */
  function colsFor(n, w) {
    const width = w || portsEl.clientWidth || 1000;
    if (width < 420) return Math.min(2, Math.max(1, n));
    if (width < 620) return Math.min(3, Math.max(1, n));
    if (n <= 6) return Math.max(1, n);
    return n <= 8 ? 4 : 6;
  }

  /* Three-line rounded topology per row:
     1. Centre stem drops ~14px from the RJ45 bottom to a 3px glowing dot,
        leaving a strict 6px gap above the rate capsule (never touching it);
     2. Symmetric left/right elbows (rx=6) drop from the port bottom corners
        and turn outward into the shared horizontal 1px bus;
     3. r=2.5 junction dots sit at the midpoint BETWEEN neighbouring ports.
     Built once per structure/resize; ticks only flip data-* attributes. */
  function layoutBuses() {
    rowsMeta.forEach(meta => {
      const row = meta.row, svg = meta.svg;
      const zone = row.querySelector('.fl-port-bus-zone');
      const W = row.clientWidth || portsEl.clientWidth || 600;
      const H = zone ? (zone.offsetHeight || 22) : 22;
      const top = zone ? zone.offsetTop : 0;
      const yBus = 6;
      const yDot = Math.min(H - 7.5, 14);
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.style.top = top + 'px';
      svg.style.height = H + 'px';
      let html = '';
      const centers = meta.cells.map(c => c.el.offsetLeft + c.el.offsetWidth / 2);
      meta.cells.forEach((c, i) => {
        const left = c.el.offsetLeft;
        const w = c.el.offsetWidth;
        const cx = centers[i];
        const x2 = Math.min(W, left + w);
        const xl = Math.max(0, cx - 14);
        const xr = Math.min(W, cx + 14);
        const dir = i % 2 === 0 ? 1 : -1;
        const hEnd = cx + dir * Math.min(w * 0.44, 52);
        html += '<g class="fl-bus-group" data-idx="' + i + '">' +
          '<line class="fl-bus-seg" x1="' + left + '" y1="' + yBus + '" x2="' + x2 + '" y2="' + yBus + '"/>' +
          '<path class="fl-bus-elbow" d="M' + xl + ',-1 V0 Q' + xl + ',' + yBus + ' ' + (xl - 6) + ',' + yBus + '"/>' +
          '<path class="fl-bus-elbow" d="M' + xr + ',-1 V0 Q' + xr + ',' + yBus + ' ' + (xr + 6) + ',' + yBus + '"/>' +
          '<line class="fl-bus-stem" x1="' + cx + '" y1="-1" x2="' + cx + '" y2="' + yDot + '"/>' +
          '<circle class="fl-bus-dot" cx="' + cx + '" cy="' + yDot + '" r="1.5"/>' +
          '<path class="fl-bus-flow-v" d="M' + cx + ',-1 V' + yDot + '"/>' +
          '<path class="fl-bus-flow-h" d="M' + cx + ',' + yBus + ' L' + hEnd + ',' + yBus + '"/>' +
        '</g>';
      });
      for (let i = 0; i < centers.length - 1; i++) {
        const mx = (centers[i] + centers[i + 1]) / 2;
        html += '<circle class="fl-bus-jdot" data-gap="' + i + '" cx="' + mx + '" cy="' + yBus + '" r="2.5"/>';
      }
      svg.innerHTML = html;
      meta.groups = Array.prototype.slice.call(svg.querySelectorAll('.fl-bus-group'));
      meta.jdots = Array.prototype.slice.call(svg.querySelectorAll('.fl-bus-jdot'));
    });
    if (lastSnapshot) applyState(lastSnapshot);
  }

  function buildRows(ports, cols) {
    portsEl.innerHTML = '';
    rowsMeta = [];
    for (let i = 0; i < ports.length; i += cols) {
      const chunk = ports.slice(i, i + cols);
      const row = F.el('div', 'fl-ports-row');
      row.style.setProperty('--bus-cols', String(cols));
      const cells = [];
      chunk.forEach(p => {
        const name = String(p.name || '');
        const role = String(p.role || '').toUpperCase();
        const node = F.el('div', 'fl-port-node');
        node.dataset.key = name;
        node.innerHTML =
          '<div class="fl-port-top"><strong class="fl-port-name mono">' + esc(name) + '</strong>' +
            '<span class="fl-port-role">' + esc(role) + '</span></div>' +
          rj45Svg() +
          '<div class="fl-port-bus-zone" aria-hidden="true"></div>' +
          '<span class="fl-port-rate-pill mono"></span>' +
          '<span class="fl-port-flow mono"></span>';
        row.appendChild(node);
        cells.push({
          el: node,
          pill: node.querySelector('.fl-port-rate-pill'),
          flow: node.querySelector('.fl-port-flow')
        });
      });
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'fl-port-bus-svg');
      svg.setAttribute('aria-hidden', 'true');
      row.appendChild(svg);
      portsEl.appendChild(row);
      rowsMeta.push({ row: row, svg: svg, cells: cells, groups: [], ports: chunk });
    }
    layoutBuses();
  }

  function applyState(s) {
    const ports = s.ports || [];
    let k = 0;
    let totalRx = 0, totalTx = 0;
    rowsMeta.forEach(meta => {
      meta.ports.forEach((p, i) => {
        const ref = meta.cells[i];
        const g = meta.groups[i];
        if (!ref) return;
        const info = rateInfo(p);
        const linked = linkedClients(s, p);
        const linkedRx = linked.reduce((a, x) => a + (Number(x.rx) || 0), 0);
        const linkedTx = linked.reduce((a, x) => a + (Number(x.tx) || 0), 0);
        const isWan = /wan/i.test(String(p.role || '')) || /^eth0$/i.test(String(p.name || ''));
        /* WAN falls back to the router's global traffic when no client is
           bound to the physical WAN port; LAN ports sum their linked clients. */
        const rx = isWan ? Math.max(linkedRx, Number(s.rx) || 0) : linkedRx;
        const tx = isWan ? Math.max(linkedTx, Number(s.tx) || 0) : linkedTx;
        const live = info.up && (rx + tx) > 0;
        /* One pair of displayed values per port: the card row, its pulse and
           the tooltip all read these (down ports report 0). */
        const showRx = info.up ? rx : 0;
        const showTx = info.up ? tx : 0;
        if (info.up) {
          totalRx += rx;
          totalTx += tx;
        }
        const node = ref.el;
        if (node.dataset.tier !== info.tier) node.dataset.tier = info.tier;
        if (node.dataset.up !== String(info.up)) node.dataset.up = String(info.up);
        if (ref.pill.textContent !== info.label) ref.pill.textContent = info.label;
        const flowKey = info.up ? (fmtMicro(showTx) + '|' + fmtMicro(showRx)) : '';
        if (ref.flow.dataset.key !== flowKey) {
          ref.flow.dataset.key = flowKey;
          ref.flow.innerHTML = info.up
            ? '<span class="fl-flow-up">↑</span> ' + fmtMicro(showTx) +
              '  <span class="fl-flow-down">↓</span> ' + fmtMicro(showRx)
            : '';
        }
        node.classList.toggle('is-live', live);
        /* Higher traffic → brisker light pulse (0.85s fast … 2.6s gentle). */
        const dur = live
          ? Math.max(0.85, Math.min(2.6, 2.6 - Math.log10(1 + (rx + tx) / 4096) * 0.55))
          : 2.4;
        const durStr = dur.toFixed(2) + 's';
        if (node.style.getPropertyValue('--pulse-dur') !== durStr) node.style.setProperty('--pulse-dur', durStr);
        const html = tipHtml(p, info, showRx, showTx);
        if (node.dataset.tip !== html) {
          node.dataset.tip = html;
          /* Refresh the open tooltip in place while it hovers this port. */
          if (tipEl && tipEl.classList.contains('is-show') && tipEl._card === node) {
            tipEl.innerHTML = html;
            tipEl.dataset.html = html;
          }
        }
        if (g) {
          if (g.dataset.tier !== info.tier) g.dataset.tier = info.tier;
          if (g.dataset.live !== String(live)) g.dataset.live = String(live);
          if (g.style.getPropertyValue('--pulse-dur') !== durStr) g.style.setProperty('--pulse-dur', durStr);
        }
        k++;
      });
      /* Midpoint bus dots inherit the strongest adjacent link tier. */
      const tiers = meta.ports.map(p => rateInfo(p).tier);
      (meta.jdots || []).forEach((dot, i) => {
        const a = tiers[i], b = tiers[i + 1];
        const tier = (a === 'multi' || b === 'multi') ? 'multi'
          : ((a === 'gig' || b === 'gig') ? 'gig' : 'off');
        if (dot.dataset.tier !== tier) dot.dataset.tier = tier;
      });
    });
    /* Footer summary: static legend is built once; only the right-side
       total-throughput readout is updated per tick. */
    if (sumCapEl) {
      const cap = F._('总吞吐') + ':';
      if (sumCapEl.textContent !== cap) sumCapEl.textContent = cap;
    }
    if (sumUpEl) {
      const u = fmtMicro(totalTx);
      if (sumUpEl.textContent !== u) sumUpEl.textContent = u;
    }
    if (sumDownEl) {
      const d = fmtMicro(totalRx);
      if (sumDownEl.textContent !== d) sumDownEl.textContent = d;
    }
    return k;
  }

  function updatePorts(s) {
    const ports = s.ports || [];
    const n = ports.length;
    lastSnapshot = s;
    ensureTip();
    const scaleSig = applyPortScale(n);
    const cols = colsFor(n, portsEl.clientWidth);
    /* Structure signature intentionally EXCLUDES speed/up/rx/tx so a live
       tick never rebuilds nodes or restarts the SVG pulse animation. */
    const current = cols + '|' + scaleSig + '|' + ports.map(p =>
      String(p.name || '') + ':' + String(p.role || '')).join(';');
    if (sig !== current) {
      sig = current;
      buildRows(ports, cols);
    }
    const seen = applyState(s);
    if (metaEl) metaEl.textContent = seen ? F.fmt(F._('%d/%d 已连'), ports.filter(p => p.up).length, seen) : '';
  }

  function onResize() {
    if (!portsEl || !lastSnapshot) return;
    const n = (lastSnapshot.ports || []).length;
    const cols = colsFor(n, portsEl.clientWidth);
    const curCols = rowsMeta.length ? Number(rowsMeta[0].row.style.getPropertyValue('--bus-cols')) : 0;
    if (cols !== curCols) {
      sig = '';
      updatePorts(lastSnapshot);
    } else {
      layoutBuses();
    }
  }

  /* Short band label used by the KPI badge and the client badges. */
  function bandShort(band) {
    const b = String(band || '').toLowerCase();
    if (/6/.test(b)) return '6G';
    if (/5/.test(b)) return '5G';
    if (/2\.4/.test(b)) return '2.4G';
    return String(band || '').trim();
  }
  F.bandShort = bandShort;

  function update() {
    const s = F.snapshot(); if (!s) return;
    updatePorts(s);
    if (F.SysLoad) {
      F.SysLoad.update(s);
      F.SysLoad.syncBadge(msBadgeEl);
    }
  }

  F.initHardware = function (mount) {
    mount.appendChild(hardwarePanel());
    update();
    if (window.ResizeObserver) {
      ro = new ResizeObserver(() => onResize());
      ro.observe(portsEl);
    } else {
      window.addEventListener('resize', onResize, { passive: true });
    }
    document.addEventListener('flux:tick', update);
    document.addEventListener(F.Profiles ? F.Profiles.EVENT : 'flux:clientprofiles', update);
  };
})(window.Flux);

