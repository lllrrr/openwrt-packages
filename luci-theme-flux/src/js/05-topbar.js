/* luci-theme-flux — dashboard KPI strip (single entry point)
   ------------------------------------------------------------
   The old standalone "自定义" popover has been removed.  Visibility, order
   and card density are now owned exclusively by the theme drawer, which
   calls F.Cards.set*() below.  Every card renders live snapshot data. */
(function (F) {
  'use strict';

  /* Ten core telemetry cards.  The drawer lists all ten; the strip renders the
     enabled subset in saved order.  All default on so a fresh setup shows the
     full dual-row grid immediately.  (uptime is intentionally not a card.) */
  /* v3.9.175 — names stay as raw msgids here.  flux.js is loaded BEFORE
     LuCI's admin/translations script in header.ut, so calling F._() at
     module scope froze every label to Chinese.  cardName() resolves at
     render time, after the real translator is installed. */
  const CARD_DEFS = [
    { id: 'online',  name: '网络状态', source: 'uptime',  defaultOn: true },
    { id: 'clients', name: '设备在线', source: 'clients', defaultOn: true },
    { id: 'rx',      name: '实时下载', source: 'rx',      defaultOn: true },
    { id: 'tx',      name: '实时上传', source: 'tx',      defaultOn: true },
    { id: 'conns',   name: '连接数',   source: 'conns',   defaultOn: true },
    { id: 'temp',    name: 'CPU 温度', source: 'temp',    defaultOn: true },
    { id: 'nat',     name: 'NAT 类型', source: 'nat',     defaultOn: true },
    { id: 'wan',     name: 'WAN 信息', source: 'wan',     defaultOn: true },
    { id: 'load',    name: '系统负载', source: 'load',    defaultOn: true },
    { id: 'mem',     name: '内存占用', source: 'mem',     defaultOn: true }
  ];
  F.CARD_DEFS = CARD_DEFS;
  F.cardName = function (id) {
    const d = CARD_DEFS.filter(x => x.id === id)[0];
    return d ? F._(d.name) : id;
  };
  F.CARD_LIMIT = 10;

  function defaultCards() {
    const c = { order: CARD_DEFS.map(d => d.id), on: {}, src: {}, v: 2 };
    CARD_DEFS.forEach(d => { c.on[d.id] = d.defaultOn; });
    return c;
  }
  F.defaultCards = defaultCards;

  function cfg() {
    let c = F.store.get('cards', null);
    if (!c || !Array.isArray(c.order)) return defaultCards();
    if (!c.on) c.on = {};
    if (!c.src) c.src = {};
    /* Drop ids that are no longer shipped (e.g. a removed uptime card) so
       stale localStorage/UCI data cannot resurrect hidden cards. */
    const valid = CARD_DEFS.map(d => d.id);
    c.order = c.order.filter(id => valid.indexOf(id) >= 0);
    CARD_DEFS.forEach(d => {
      if (c.order.indexOf(d.id) < 0) { c.order.push(d.id); c.on[d.id] = d.defaultOn; }
    });
    /* v1 -> v2 migration: the strip expanded from 8 to 10 cards.  A saved v1
       layout had temp/load/mem off or absent; open all ten so the dual-row
       grid shows up immediately after an upgrade, while keeping the user's
       saved card order.  Persist the migration once. */
    if (c.v !== 2) {
      CARD_DEFS.forEach(d => { c.on[d.id] = d.defaultOn; });
      c.v = 2;
      F.store.set('cards', c);
    }
    return c;
  }

  /* Public mutation API used by the drawer.  Every mutation is immediately
     visible on the background dashboard (real-time preview). */
  F.Cards = {
    get: cfg,
    set: function (c) { F.store.set('cards', c); if (F.renderTop) F.renderTop(); },
    persist: function () { F.store.set('cards', cfg()); },
    toggle: function (id, on) {
      const c = cfg();
      if (c.on[id] === !!on) return;
      c.on[id] = !!on;
      F.Cards.set(c);
    },
    move: function (id, dir) {
      const c = cfg(), i = c.order.indexOf(id), j = i + dir;
      if (i < 0 || j < 0 || j >= c.order.length) return false;
      c.order.splice(j, 0, c.order.splice(i, 1)[0]);
      F.Cards.set(c);
      return true;
    },
    reorder: function (fromId, toId) {
      const c = cfg(), i = c.order.indexOf(fromId), j = c.order.indexOf(toId);
      if (i < 0 || j < 0 || i === j) return false;
      c.order.splice(j, 0, c.order.splice(i, 1)[0]);
      F.Cards.set(c);
      return true;
    },
    reset: function () { F.Cards.set(defaultCards()); }
  };

  let stripEl, rowTop, rowBottom;
  /* Keep one DOM node per logical card.  flux:tick fires every second; if we
     rebuild the cards with innerHTML the hovered node is destroyed and the
     :hover transform/shadow transition restarts on every refresh, which shows
     up as a visible jitter.  Cards are now created once and only their inner
     content is refreshed. */
  const cardNodes = Object.create(null);
  let cardLayoutKey = '';

  /* ---------- KPI card density: compact / detailed / aggregate ---------- */
  const KPI_KEY = 'flux_kpi_card_style';
  /* Default mirrors /etc/config/flux option card_style 'aggregate'.  UCI is
     authoritative; this only paints the first frame on a fresh browser. */
  const KPI_DEFAULT = 'aggregate';
  const KPI_MODES = ['compact', 'detailed', 'aggregate'];

  function readStyle() {
    let v = null;
    try { v = localStorage.getItem(KPI_KEY); } catch (e) {}
    return KPI_MODES.indexOf(v) >= 0 ? v : KPI_DEFAULT;
  }

  F.KPI = {
    KEY: KPI_KEY,
    DEFAULT: KPI_DEFAULT,
    MODES: KPI_MODES,
    style: readStyle,
    set: function (mode) {
      mode = KPI_MODES.indexOf(mode) >= 0 ? mode : KPI_DEFAULT;
      try { localStorage.setItem(KPI_KEY, mode); } catch (e) {}
      if (stripEl) { stripEl.dataset.cardStyle = mode; stripEl.dataset.kpiMode = mode; }
      if (F.renderTop) F.renderTop();
      document.dispatchEvent(new CustomEvent('flux:kpistylechange', { detail: { style: mode } }));
      return mode;
    }
  };

  /* ---------- text helpers --------------------------------------------- */
  /* Precision-telemetry uptime.  Group from the largest unit actually
     present so the readout never wastes width on leading zeros:
       >= 1d -> 9d 19h 42m | < 1d -> 19h 42m | < 1h -> 42m 15s
     Digits glue to their unit letter; groups use one half-width space.
     upGroups() is the single source of truth for both the plain string and
     the styled DOM variant (tabular digits + de-emphasised unit letters). */
  function upGroups(sec) {
    if (sec == null) return null;
    sec = Math.max(0, Math.floor(sec));
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
          m = Math.floor(sec % 3600 / 60), s = sec % 60;
    if (d > 0) return [[d, 'd'], [h, 'h'], [m, 'm']];
    if (h > 0) return [[h, 'h'], [m, 'm']];
    return [[m, 'm'], [s, 's']];
  }
  function upShort(sec) {
    const g = upGroups(sec);
    return g ? g.map(p => p[0] + p[1]).join(' ') : '—';
  }
  function upLong(sec) { return upShort(sec); }
  function upWords(sec) { return upShort(sec); }
  /* Build the styled uptime inside a container already carrying .fl-uptime. */
  function appendUptime(box, sec) {
    const g = upGroups(sec);
    if (!g) { box.appendChild(document.createTextNode('—')); return; }
    g.forEach(function (p, i) {
      if (i) box.appendChild(document.createTextNode(' '));
      box.appendChild(F.el('span', 'fl-up-num', String(p[0])));
      box.appendChild(F.el('span', 'fl-up-unit', p[1]));
    });
  }
  /* Styled one-line uptime: "运行 9d 19h 42m". */
  function uptimeLine(prefix, sec, baseClass) {
    const box = F.el('div', baseClass + ' fl-uptime');
    box.appendChild(document.createTextNode(prefix));
    appendUptime(box, sec);
    return box;
  }
  /* v1.0.1 — NAT verdict is honesty-first.  The backend never claims NAT1
     from a local fullcone/UPnP switch; only a real STUN observation may.  A
     CGNAT uplink without STUN verification is reported as "受限于 CGNAT"
     with type NAT?, never as a specific cone.  natVerified/natMethod come
     from the new snapshot; natDetail is kept only as a fallback hint for old
     snapshots and is never trusted to assert Full Cone on its own. */
  function natIsCgnatUnverified(wan) {
    if (!wan) return false;
    if ((wan.natMethod || '') === 'cgnat') return true;
    return /受限于\s*CGNAT|cgnat-unverified/i.test(String(wan.natDetail || ''));
  }
  function natIsVerified(wan) {
    return !!(wan && (wan.natVerified === true || (wan.natMethod || '') === 'stun'));
  }
  function natType(wan) {
    const raw = String((wan && wan.nat) || '');
    const m = raw.match(/NAT\s*\d+/i);
    if (m) return m[0].replace(/\s+/g, '').toUpperCase();
    if (/NAT\s*\?/i.test(raw) || /^NAT$/i.test(raw)) return 'NAT?';
    return raw || '—';
  }
  /* NAT status grading. Only a STUN-verified Full Cone (NAT1) is healthy;
     Symmetric (NAT4) warns; CGNAT-unverified and unknown stay neutral and are
     explicitly labelled, never mistaken for a healthy NAT1. */
  function natGrade(wan) {
    const d = String((wan && wan.natDetail) || '');
    const t = natType(wan);
    if (/symmetric|对称/i.test(d) || /NAT\s*4/i.test(t)) return 'nat-sym';
    if (natIsVerified(wan) && (/NAT\s*1/i.test(t) || /full[\s-]?cone|完全/i.test(d))) return 'nat-full';
    return 'nat-plain';
  }
  function clientCounts(s) {
    const list = (s.clients || []).filter(x => x.online);
    /* Manual override wins over the 1.2.5 heuristic everywhere, so the
       "设备在线" counts + two-tone bar always match the client list. */
    if (F.MediumOverride && typeof F.MediumOverride.effective === 'function') {
      const eff = F.MediumOverride.effective;
      const wifi = list.filter(c => eff(c) === 'wifi').length;
      return { total: list.length, lan: list.length - wifi, wifi: wifi };
    }
    const w = F.wireless(s);
    if (w) {
      /* Wireless truth = assoclist. A client is wireless iff its MAC appears
         in the assoc map; everyone else online is counted as wired. */
      const wifi = list.filter(c => !!F.wirelessAssoc(w, c.mac)).length;
      return { total: list.length, lan: list.length - wifi, wifi: wifi };
    }
    /* Wired-only: byte-identical legacy logic — no assoc, no band labels. */
    const lan = list.filter(x => !x.wireless).length;
    return { total: list.length, lan: lan, wifi: list.length - lan };
  }

  /* v3.9.141 — micro band activity badges for the 'clients' card, shown only
     when wireless hardware exists. Each enabled band gets a soft accent chip;
     bands with no radio / disabled are dimmed. */
  function bandBadges(s) {
    const w = F.wireless(s);
    if (!w) return null;
    const wrap = F.el('span', 'kpi-band-badges');
    const order = ['2.4G', '5G', '6G'];
    const active = {};
    w.radios.forEach(r => {
      if (!r.up) return;
      const b = F.bandShort ? F.bandShort(r.band) : '';
      if (b) active[b] = true;
    });
    /* Fallback: derive activity from assoc bands when radio band labels vary. */
    Object.keys(w.assoc || {}).forEach(mac => {
      const b = F.bandShort ? F.bandShort(w.assoc[mac].band) : '';
      if (b) active[b] = true;
    });
    order.forEach(label => {
      const has = !!active[label];
      wrap.appendChild(F.el('span', 'kpi-band-chip' + (has ? ' is-on' : ''), label));
    });
    return wrap;
  }
  function hasTemp(s) {
    const v = Number(s && s.hw && s.hw.temp);
    return isFinite(v) && v > 0;
  }
  function tempVal(s) {
    const v = Number(s && s.hw && s.hw.temp);
    return isFinite(v) && v > 0 ? v.toFixed(1) + ' °C' : '—';
  }
  /* v3.9.139 — `minPx` gives low-occupancy bars a visible floor: at
     1,096 / 262,144 (0.4%) the fill would collapse to a 1px sliver. Only
     applied when pct > 0 so a genuinely empty bar stays empty. Used by the
     connections bar; memory keeps its true proportional width. */
  function progress(pct, minPx) {
    const bar = F.el('div', 'fl-bar');
    const fill = F.el('i', 'fl-bar-fill');
    const w = Math.max(0, Math.min(100, pct));
    fill.style.width = w + '%';
    if (w > 0 && minPx) {
      fill.style.minWidth = minPx + 'px';
      fill.style.borderRadius = '999px';
    }
    bar.appendChild(fill);
    return bar;
  }
  /* Memory: memUsed/memTotal arrive in MB.  Show a friendly MB/GB pair and a
     percentage; "available" is the gap. */
  function memParts(s) {
    const hw = s.hw || {};
    const used = Number(hw.memUsed) || 0;
    const total = Number(hw.memTotal) || 0;
    const pct = total > 0 ? used / total * 100 : 0;
    return { used: fmtMB(used), total: fmtMB(total), free: fmtMB(Math.max(0, total - used)), pct: pct };
  }
  function fmtMB(mb) {
    if (!isFinite(mb) || mb <= 0) return '0 MB';
    return mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB';
  }
  /* System load grading drives BOTH the hero value colour and the top-right
     capsule.  load1 is compared against the CPU core count so the thresholds
     stay meaningful on 1-core and 8-core boxes alike:
       ratio < 0.7  -> good   (emerald hero + theme SECONDARY capsule)
       0.7 .. 1.0   -> warn   (amber, elevated)
       > 1.0        -> alert  (red, overloaded)
     Data is the native OpenWrt load average (ubus system info / procfs), so
     the card works on any clean firmware with no proxy app installed. */
  function loadParts(s) {
    const l = (s && s.load) || {};
    const n = v => { const x = Number(v); return isFinite(x) && x >= 0 ? x : 0; };
    const cores = F.cpuCores(s);
    return { l1: n(l.load1), l5: n(l.load5), l15: n(l.load15), cores: cores };
  }
  function loadGrade(s) {
    const p = loadParts(s);
    const ratio = p.l1 / (p.cores || 2);
    if (ratio > 1) return { cls: 'alert', v: p.l1 };
    if (ratio >= 0.7) return { cls: 'warn', v: p.l1 };
    return { cls: 'good', v: p.l1 };
  }
  function loadStateLabel(s) {
    const c = loadGrade(s).cls;
    return c === 'alert' ? F._('高负载')
         : c === 'warn' ? F._('负载偏高')
         : F._('运行流畅');
  }
  function loadSubLine(s) {
    const p = loadParts(s);
    return F.fmt(F._('5m: %s · 15m: %s · %d 核'), p.l5.toFixed(2), p.l15.toFixed(2), p.cores);
  }
  /* Unified NAT card view (compact + detailed).  The hero holds ONLY the short
     type token ("NAT · CGNAT" / "NAT · NAT1"), a capsule on the right carries
     the status verdict ("● 受限于连接" / "● 公网直连"), and the foot gives one
     non-repeating explanation.  Honesty-first: only STUN-verified data may
     claim a cone type or a direct public mapping. */
  function natCard(wan, s) {
    const d = String((wan && wan.natDetail) || '');
    const t = natType(wan);
    const verified = natIsVerified(wan);
    const mappings = (s && s.conntrack || []).length || 0;
    const verifiedFoot = () => F.fmt(F._('STUN 已验证 · 映射 %d 条'), mappings);
    const hero = token => F.fmt(F._('NAT · %s'), token);

    if (natIsCgnatUnverified(wan)) {
      return {
        hero: hero(F._('CGNAT')), badge: F._('● 受限于连接'),
        tone: 'warn', foot: F._('无法验证外部映射'), grade: 'nat-plain'
      };
    }
    if (verified && (/NAT\s*1/i.test(t) || /full[\s-]?cone|完全/i.test(d))) {
      return {
        hero: hero('NAT1'), badge: F._('● 公网直连'),
        tone: 'ok', foot: verifiedFoot(), grade: 'nat-full'
      };
    }
    if (verified && (/symmetric|对称/i.test(d) || /NAT\s*4/i.test(t))) {
      return {
        hero: hero(/NAT\s*4/i.test(t) ? 'NAT4' : F._('对称型')),
        badge: F._('● 对称型'), tone: 'alert',
        foot: verifiedFoot(), grade: 'nat-sym'
      };
    }
    if (verified) {
      const cone = /restricted|受限/i.test(d) ? F._('端口受限')
                 : /cone|锥形/i.test(d) ? F._('锥形')
                 : F._('受限型');
      return {
        hero: hero(cone), badge: F._('● 受限连接'),
        tone: 'warn', foot: verifiedFoot(), grade: 'nat-plain'
      };
    }
    return {
      hero: hero(F._('未验证')), badge: F._('● 未验证'),
      tone: 'live', foot: F._('等待 STUN 验证'), grade: 'nat-plain'
    };
  }

  /* Inline prefix icon shared by both card densities: 14x14, 1.75 stroke.
     CSS (.kpi-ico) pins flex-shrink:0 / vertical-align:middle and the muted
     slate ink so the glyph never grows the line box or steals value colour. */
  function kpiIco(id) {
    return F.icon('kpi-' + id, 'kpi-ico', '1.75', 14);
  }

  /* Shared category labels — used by compact's 10x1 three-tier stack and
     detailed's top row so both densities speak the exact same vocabulary. */
  const KPI_CAT = {
    online: '网络状态', clients: '设备在线', rx: '实时下载', tx: '实时上传',
    conns: '连接数', temp: 'CPU 温度', mem: '内存占用',
    netinfo: 'WAN 信息', wan: 'WAN 信息', nat: 'NAT 类型', load: '系统负载'
  };
  function kpiCatText(id, s) {
    if (id === 'temp' && !hasTemp(s)) return F._('CPU 负载');
    return F._(KPI_CAT[id] || id.toUpperCase());
  }

  /* Lightweight 34px SVG mini ring for the detailed card's mid row.  Arc ink
     follows one shared status palette (emerald / amber / red) across all rings
     so colour always carries the same meaning in both light and dark modes. */
  function ringLabel(pct) {
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    if (p === 0) return '0%';
    if (p < 10) return p.toFixed(1) + '%';
    return Math.round(p) + '%';
  }
  function miniRing(pct, color, label, tip) {
    const NS = 'http://www.w3.org/2000/svg';
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    const R = 14, C = 2 * Math.PI * R;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('class', 'kpi-d-ring');
    svg.setAttribute('aria-hidden', 'true');
    /* Standard SVG <title> + global title attribute: native hover tooltip
       explaining what the arc's percentage actually measures. */
    if (tip) {
      svg.setAttribute('title', tip);
      const t = document.createElementNS(NS, 'title');
      t.textContent = tip;
      svg.appendChild(t);
    }
    const track = document.createElementNS(NS, 'circle');
    track.setAttribute('cx', 18); track.setAttribute('cy', 18); track.setAttribute('r', R);
    track.setAttribute('class', 'kpi-ring-track');
    track.setAttribute('transform', 'rotate(-90 18 18)');
    const arc = document.createElementNS(NS, 'circle');
    arc.setAttribute('cx', 18); arc.setAttribute('cy', 18); arc.setAttribute('r', R);
    arc.setAttribute('class', 'kpi-ring-arc');
    arc.setAttribute('transform', 'rotate(-90 18 18)');
    arc.setAttribute('stroke', color || 'var(--accent)');
    arc.setAttribute('stroke-dasharray', (C * p / 100).toFixed(2) + ' ' + C.toFixed(2));
    svg.appendChild(track);
    svg.appendChild(arc);
    /* Center readout stays upright: only the circles are rotated above, so
       the SVG itself is never rotated and the digits remain horizontal. */
    const txt = document.createElementNS(NS, 'text');
    txt.setAttribute('x', 18); txt.setAttribute('y', 18);
    txt.setAttribute('dy', '.34em'); txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('class', 'kpi-ring-txt');
    txt.textContent = label || ringLabel(p);
    svg.appendChild(txt);
    return svg;
  }
  /* Minimal ECG-style pulse line for the network status card, matching the
     size, stroke and translucent area wash of the download/upload sparklines. */
  function miniHeartbeat(down) {
    const NS = 'http://www.w3.org/2000/svg';
    const W = 96, H = 32, color = down ? 'var(--flux-warning)' : 'var(--flux-success)';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'fl-spark kpi-d-pulse');
    svg.setAttribute('aria-hidden', 'true');
    const defs = document.createElementNS(NS, 'defs');
    const g = document.createElementNS(NS, 'linearGradient');
    g.setAttribute('id', 'fl-pulse-' + Math.random().toString(36).slice(2, 8));
    g.setAttribute('x1', 0); g.setAttribute('y1', 0); g.setAttribute('x2', 0); g.setAttribute('y2', 1);
    const st1 = document.createElementNS(NS, 'stop');
    st1.setAttribute('offset', '0%'); st1.setAttribute('stop-color', color); st1.setAttribute('stop-opacity', '.26');
    const st2 = document.createElementNS(NS, 'stop');
    st2.setAttribute('offset', '100%'); st2.setAttribute('stop-color', color); st2.setAttribute('stop-opacity', '.02');
    g.appendChild(st1); g.appendChild(st2); defs.appendChild(g); svg.appendChild(defs);
    const d = down
      ? 'M2 25L94 25'
      : 'M2 25H24L29 19L34 28L40 6L45 30L50 17L55 25H72L77 19L82 28L88 6L93 30L94 25';
    const area = document.createElementNS(NS, 'path');
    area.setAttribute('d', down ? '' : d + `L94 ${H}L2 ${H}Z`);
    area.setAttribute('fill', 'url(#fl-pulse-grad)');
    const line = document.createElementNS(NS, 'path');
    line.setAttribute('d', d);
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', down ? 1.4 : 2);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('stroke-opacity', down ? .55 : 1);
    svg.appendChild(area); svg.appendChild(line);
    return svg;
  }
  /* Compact wired/wireless device counts for the right side of the detailed
     "设备在线" card, balancing the left-aligned hero metric. */
  function deviceCounts(cl) {
    const wrap = F.el('span', 'kpi-d-devcounts');
    [['network', cl.lan], ['wifi', cl.wifi]].forEach(([ico, n]) => {
      const item = F.el('span', 'kpi-d-devcount');
      item.appendChild(F.icon(ico, 'kpi-d-dev-ico', '1.75', 13));
      item.appendChild(F.el('span', 'mono', String(n == null ? 0 : n)));
      wrap.appendChild(item);
    });
    return wrap;
  }
  /* Unified status palette for every dashboard mini ring: normal load follows
     the live theme primary accent, escalations to fixed warning/danger tokens. */
  const RING_OK = 'var(--theme-primary)', RING_WARN = 'var(--flux-warning)', RING_ALERT = 'var(--flux-danger)';
  function ringColor(value, warnAt, alertAt) {
    return value >= alertAt ? RING_ALERT
         : value >= warnAt ? RING_WARN
         : RING_OK;
  }

  /* Privacy-aware formatter: fills a %s/%d template like F.fmt, but wraps the
     args at positions in privIdx (0-based) in .fl-private spans so the privacy
     layer blurs only sensitive fields. Non-sensitive text stays legible and
     the full unredacted value remains in each span's title for hover/copy. */
  function fmtPrivate(tpl, args, privIdx) {
    const frag = document.createDocumentFragment();
    let ai = 0;
    String(tpl).split(/(%[sd])/).forEach(seg => {
      if (seg === '%s' || seg === '%d') {
        const val = args[ai] == null ? '' : String(args[ai]);
        if (privIdx && privIdx.indexOf(ai) !== -1) {
          const sp = F.el('span', 'fl-private', val);
          sp.title = val;
          frag.appendChild(sp);
        } else {
          frag.appendChild(document.createTextNode(val));
        }
        ai++;
      } else if (seg) {
        frag.appendChild(document.createTextNode(seg));
      }
    });
    return frag;
  }

  /* Split the localized "100% 健康" / "100% OK" into a numeric core and a
     qualifier so CSS container queries can drop the qualifier (and then the
     "在线 ·" prefix) on narrow KPI cards without losing bilingual wording. */
  function okHealthNode() {
    const word = F.el('span', 'kpi-ok-word');
    const parts = String(F._('100% 健康') || '100%').trim().split(/\s+/);
    word.appendChild(F.el('span', 'kpi-ok-pct fl-num', parts[0] || '100%'));
    if (parts.length > 1)
      word.appendChild(F.el('span', 'kpi-ok-tail fl-unit', ' ' + parts.slice(1).join(' ')));
    return word;
  }

  /* ---------- Style A: compact — merged title/value + one info row ------ */
  function buildCompact(card, id, s) {
    const wan = s.wan || {}, cl = clientCounts(s), hw = s.hw || {};
    let first, second;
    const mk = (text, mods) => {
      const r = F.el('div', 'kpi-c-row kpi-c-primary' + (mods ? ' ' + mods : ''));
      const strong = F.el('span', 'kpi-c-strong');
      /* Compact cards are 14px, so numeric cores use mono, never display. */
      if (text && /\d/.test(text)) F.valueMarkup(strong, text, 'mono');
      else if (text) strong.textContent = text;
      r.appendChild(strong);
      return r;
    };
    const foot = text => F.el('div', 'kpi-c-secondary', text);

    switch (id) {
      case 'online': {
        /* v3.9.167 — health-aware: amber breathing dot + reconnect copy on a
           dropped upstream, while the rest of the snapshot stays untouched. */
        const down = F.Health && !F.Health.online;
        first = mk(down ? F._('连接中断 · 正在重连...') : '', 'is-ok' + (down ? ' is-reconnecting' : ''));
        if (!down) {
          first.lastChild.appendChild(F.el('span', 'kpi-ok-prefix fl-val-prefix', F._('在线 ·') + ' '));
          first.lastChild.appendChild(okHealthNode());
        }
        first.insertBefore(F.el('i', 'fl-dot' + (down ? ' fl-dot-warn' : '')), first.firstChild);
        second = down
          ? foot(F._('等待路由器响应'))
          : uptimeLine(F._('运行') + ' ', s.uptime, 'kpi-c-secondary');
        break;
      }
      case 'clients':
        first = mk(F.fmt(F._('%d 台设备在线'), cl.total));
        second = foot(F.fmt(F._('%d 台有线 · %d 台无线'), cl.lan, cl.wifi));
        /* Wireless present → micro band badges pinned to the card's top-right. */
        if (F.wireless(s)) {
          const bb = bandBadges(s);
          if (bb) { bb.classList.add('is-compact'); first.appendChild(bb); }
        }
        break;
      case 'rx':
        first = mk(F.fmt(F._('下载: %s'), F.rate(s.rx)), 'mono is-rx');
        second = F.el('div', 'kpi-c-secondary kpi-c-spark');
        second.appendChild(F.sparkline((s.traffic && s.traffic.rx || []).slice(-28), 'var(--theme-primary)', { width: 96, height: 14, area: true }));
        break;
      case 'tx':
        first = mk(F.fmt(F._('上传: %s'), F.rate(s.tx)), 'mono is-tx');
        second = F.el('div', 'kpi-c-secondary kpi-c-spark');
        second.appendChild(F.sparkline((s.traffic && s.traffic.tx || []).slice(-28), 'var(--theme-secondary)', { width: 96, height: 14, area: true }));
        break;
      case 'conns': {
        const pct = s.conns / (s.connsMax || 1) * 100;
        first = mk(`${F.num(s.conns)} / ${F.num(s.connsMax)}`, 'mono conns-value');
        second = F.el('div', 'kpi-c-secondary kpi-c-conns-row');
        second.appendChild(F.el('span', 'kpi-c-conns-label', F._('连接数')));
        second.appendChild(progress(pct, 6));
        break;
      }
      case 'temp':
        /* v3.9.155 — many embedded boards expose no thermal sensor (temp 0
           or missing). Fall back to the always-available CPU load so the 6th
           card never shows a dead placeholder. */
        if (hasTemp(s)) {
          first = mk(`CPU: ${tempVal(s)}`, 'mono');
          second = foot(F.fmt(F._('负载: %s · %d 核'), (hw.cpu != null ? hw.cpu + '%' : '—'), F.cpuCores(s)));
        } else {
          first = mk(F.fmt(F._('CPU 负载: %s'), (hw.cpu != null ? hw.cpu + '%' : '—')), 'mono');
          second = foot(F.fmt(F._('无温度传感器 · %d 核'), F.cpuCores(s)));
        }
        break;
      case 'mem': {
        const m = memParts(s);
        first = mk(`${m.used} / ${m.total}`, 'mono mem-value');
        second = F.el('div', 'kpi-c-secondary kpi-c-conns-row');
        second.appendChild(F.el('span', 'kpi-c-conns-label', F.fmt(F._('可用 %s'), m.free)));
        second.appendChild(progress(m.pct));
        break;
      }
      case 'netinfo':
      case 'wan':
        /* Privacy mode: redact the WAN IP and gateway inline, keep "WAN:"/proto
           legible. Full values stay in title for hover/copy. */
        first = mk('WAN: ', 'mono');
        first.lastChild.appendChild(F.el('span', 'fl-private fl-num-mono', wan.ip || '—'));
        first.title = wan.ip || '';
        second = foot('');
        second.appendChild(fmtPrivate(F._('%s · 网关 %s'), [wan.proto, wan.gateway], [1]));
        break;
      case 'nat': {
        const nv = natCard(wan, s);
        first = mk(nv.hero, nv.grade);
        second = foot(nv.foot);
        break;
      }
      case 'load': {
        const g = loadGrade(s);
        first = mk('', 'mono load-' + g.cls);
        /* Caption "系统负载:" stays neutral ink; only the numeric average
           carries the severity tier (emerald / amber / red). */
        first.lastChild.appendChild(F.el('span', 'kpi-load-label fl-val-prefix', F._('系统负载') + ': '));
        first.lastChild.appendChild(F.el('span', 'fl-num fl-num-mono', g.v.toFixed(2)));
        second = foot(loadSubLine(s));
        break;
      }
      default:
        first = mk(id.toUpperCase()); second = foot('—');
    }
    /* Inline prefix icon at the very front of the primary value row.  The
       row is already flex + gap:6px + align-items:center, so the 14px SVG
       sits flush before the value with zero added height. */
    first.insertBefore(kpiIco(id), first.firstChild);
    /* Third (top) tier of the >=1920px 10x1 compact stack: hidden below that
       breakpoint so the classic two-tier 60px card is unchanged there. */
    const catRow = F.el('div', 'kpi-c-cat');
    F.add(catRow, [kpiIco(id), F.el('span', 'kpi-c-cat-text', kpiCatText(id, s))]);
    F.add(card, [catRow, first, second]);
  }

  /* ---------- Style B: detailed — category / hero metric / detail ------ */
  function buildDetailed(card, id, s) {
    const wan = s.wan || {}, cl = clientCounts(s), hw = s.hw || {};
    const top = F.el('div', 'kpi-d-top');
    const mid = F.el('div', 'kpi-d-mid');
    const bot = F.el('div', 'kpi-d-bottom');
    /* badgeTone drives the top-right capsule skin. Healthy/online states use
       'live' (theme secondary, same capsule as 在线/已连接); degraded uses
       'warn' (amber), overload 'alert' (red). Live telemetry badges (实时 CPU
       temp / memory usage %), the WAN protocol badge (PPPOE) and a low system
       load also use 'live' so the strip speaks one secondary-tinted language. */
    let cat = '', badge = null, badgeTone = '', main, extra = null, tail = null, detailBandBadges = null;

    switch (id) {
      case 'online': {
        const down = F.Health && !F.Health.online;
        cat = F._('网络状态');
        main = F.el('span', 'kpi-d-main sm ' + (down ? 'reconnecting' : 'ok'));
        main.appendChild(F.el('i', 'fl-dot' + (down ? ' fl-dot-warn' : '')));
        if (down) {
          main.appendChild(document.createTextNode(F._('连接中断 · 正在重连...')));
        } else {
          main.appendChild(F.el('span', 'kpi-ok-prefix fl-val-prefix', F._('在线 ·') + ' '));
          main.appendChild(okHealthNode());
        }
        extra = miniHeartbeat(!!down);
        if (down) {
          bot.textContent = F._('等待路由器响应');
        } else {
          bot.classList.add('fl-uptime');
          bot.appendChild(document.createTextNode(F._('运行') + ' '));
          appendUptime(bot, s.uptime);
        }
        break;
      }
      case 'clients':
        /* Online device count is a healthy live state -> secondary capsule. */
        cat = F._('设备在线'); badge = F._('● 在线'); badgeTone = 'live';
        main = F.valueMarkup(F.el('span', 'kpi-d-main'), F.fmt(F._('%d 台设备在线'), cl.total), 'display');
        bot.textContent = F.fmt(F._('%d 台有线 · %d 台无线'), cl.lan, cl.wifi);
        extra = deviceCounts(cl);
        /* Detailed card keeps its own top row; band badges appended there. */
        if (F.wireless(s)) detailBandBadges = bandBadges(s);
        break;
      case 'rx':
        cat = F._('实时下载');
        main = F.valueMarkup(F.el('span', 'kpi-d-main rx'), F.rate(s.rx), 'display');
        extra = F.sparkline((s.traffic && s.traffic.rx || []).slice(-28), 'var(--theme-primary)', { width: 96, height: 32, area: true });
        bot.textContent = F.fmt(F._('峰值: %s'), F.rate(s.traffic && s.traffic.peakRx));
        break;
      case 'tx':
        cat = F._('实时上传');
        main = F.valueMarkup(F.el('span', 'kpi-d-main tx'), F.rate(s.tx), 'display');
        extra = F.sparkline((s.traffic && s.traffic.tx || []).slice(-28), 'var(--theme-secondary)', { width: 96, height: 32, area: true });
        bot.textContent = F.fmt(F._('峰值: %s'), F.rate(s.traffic && s.traffic.peakTx));
        break;
      case 'conns': {
        const pct = s.conns / (s.connsMax || 1) * 100;
        cat = F._('连接数');
        main = F.valueMarkup(F.el('span', 'kpi-d-main mono conns-value'), `${F.num(s.conns)} / ${F.num(s.connsMax)}`, 'mono');
        bot.textContent = F.fmt(F._('负载: %s%'), pct.toFixed(1));
        /* Mini Ring is the single progress indicator — no duplicate bar below. */
        extra = miniRing(pct, ringColor(pct, 60, 80));
        break;
      }
      case 'temp': {
        /* v3.9.155 — no thermal sensor => promote CPU load to the hero metric. */
        const cpuText = hw.cpu != null ? hw.cpu + '%' : '—';
        if (hasTemp(s)) {
          /* Live thermal reading -> secondary-tinted capsule, same as online. */
          cat = F._('CPU 温度'); badge = F._('实时'); badgeTone = 'live';
          main = F.valueMarkup(F.el('span', 'kpi-d-main'), tempVal(s), 'display');
        } else {
          cat = F._('CPU 负载'); badge = F._('无传感器');
          main = F.valueMarkup(F.el('span', 'kpi-d-main'), cpuText, 'display');
        }
        bot.textContent = F.fmt(F._('CPU 负载: %s · %d 核'), cpuText, F.cpuCores(s));
        if (hasTemp(s)) {
          /* Fixed 0–100 °C linear scale: 52 °C is 52% of the ring, matching the
             system-load temperature bar (tempPct = min(100, temp)).  Centre
             shows rounded degrees; the tooltip names the full scale so the arc
             is never mistaken for a share of the warning threshold.  Colour
             uses the unified ring thresholds: <60 green, 60–75 amber, >75 red. */
          const tv = Number(hw.temp);
          const ratio = Math.min(Math.max(tv, 0), 100);
          extra = miniRing(ratio, ringColor(tv, 60, 75), Math.round(tv) + '°',
            F.fmt(F._('CPU 温度量程 0-100°C（当前 %d°C）'), Math.round(tv)));
        } else {
          const cpuPct = Number(hw.cpu) || 0;
          extra = miniRing(cpuPct, ringColor(cpuPct, 60, 80));
        }
        break;
      }
      case 'mem': {
        const m = memParts(s);
        /* Live memory usage -> secondary-tinted capsule, same as online. */
        cat = F._('内存占用'); badge = `${m.pct.toFixed(1)}%`; badgeTone = 'live';
        main = F.valueMarkup(F.el('span', 'kpi-d-main mono mem-value'), `${m.used} / ${m.total}`, 'mono');
        bot.textContent = F.fmt(F._('可用: %s'), m.free);
        extra = miniRing(m.pct, ringColor(m.pct, 60, 80));
        break;
      }
      case 'netinfo':
      case 'wan':
        cat = F._('WAN 信息'); badge = `${wan.proto}`; badgeTone = 'live';
        /* Privacy mode: redact the WAN IP and gateway, keep the label/proto
           legible. Full values stay in title for hover/copy. */
        main = F.el('span', 'kpi-d-main mono sm fl-private', wan.ip || '—');
        main.title = wan.ip || '';
        bot.appendChild(fmtPrivate(F._('网关: %s · IPv6 已就绪'), [wan.gateway], [0]));
        bot.title = wan.gateway || '';
        break;
      case 'nat': {
        const nv = natCard(wan, s);
        cat = F._('NAT 类型');
        main = F.el('span', 'kpi-d-main sm ' + nv.grade, nv.hero);
        /* Right-hand status capsule balances the hero and carries the verdict
           without repeating the type word shown in the headline. */
        extra = F.el('span', 'kpi-d-badge kpi-d-nat-badge badge-' + nv.tone, nv.badge);
        bot.textContent = nv.foot;
        break;
      }
      case 'load': {
        const g = loadGrade(s);
        /* Capsule text + tone and the hero ink share one severity tier. */
        cat = F._('系统负载');
        badge = loadStateLabel(s);
        badgeTone = g.cls === 'good' ? 'live' : g.cls;
        main = F.valueMarkup(F.el('span', 'kpi-d-main load-' + g.cls), g.v.toFixed(2), 'display');
        bot.textContent = loadSubLine(s);
        /* No mini ring: load1 / cores is a 0..1+ saturation ratio, not a
           percentage of a fixed capacity, so an arc would read as a false
           "13% used" beside 0.26.  The subtitle carries the core count. */
        break;
      }
      default:
        cat = id.toUpperCase(); main = F.el('span', 'kpi-d-main mono', '—'); bot.textContent = '—';
    }

    /* Category label carries the inline prefix icon.  The row itself stays
       the same height because the 14px glyph is smaller than the label's
       line box; flex-shrink:0 keeps the text ellipsis intact. */
    const catWrap = F.el('span', 'kpi-d-cat');
    F.add(catWrap, [kpiIco(id), F.el('span', 'kpi-d-cat-text', cat)]);
    top.appendChild(catWrap);
    if (badge) top.appendChild(F.el('span', 'kpi-d-badge' + (badgeTone ? ' badge-' + badgeTone : ''), badge));
    if (detailBandBadges) top.appendChild(detailBandBadges);
    mid.appendChild(main);
    if (extra) mid.appendChild(extra);
    F.add(card, [top, mid, bot]);
    if (tail) card.appendChild(tail);
  }

  function updateCard(card, id, s, style) {
    /* The card element itself survives every tick; only its children change.
       That keeps :hover, the transform transition and the pointer target
       stable while the numbers refresh. */
    card.textContent = '';
    const cls = 'fl-status-card kpi-card-' + style;
    if (card.className !== cls) card.className = cls;
    if (card.dataset.id !== id) card.dataset.id = id;
    if (style === 'compact') buildCompact(card, id, s);
    else buildDetailed(card, id, s);
    return card;
  }

  /* Split visible cards in saved order into independent rows of at most five.
     Ten -> 5+5; cancelling cards from the back yields 5+4, 5+3, 5+2, 5+1,
     so the bottom row always has a real count that its own Flex row expands
     to fill edge-to-edge.  Five or fewer cards stay on a single full-width
     row.  --cols is published per row as a layout hint for diagnostics. */
  function splitRows(n) {
    if (n <= 0) return { top: 0, bottom: 0, single: true };
    if (n <= 5) return { top: n, bottom: 0, single: true };
    const top = Math.min(5, n);
    return { top: top, bottom: n - top, single: false };
  }

  function render() {
    if (!stripEl) return;
    const mobile = window.innerWidth <= 768;
    /* Phones always use the compact two-line cards and show only the first
       four enabled cards in a tidy 2×2 grid.  The user's saved style/visibility
       order stays intact in storage — we only cap it for the small viewport,
       so rotating / resizing back to desktop restores the full strip. */
    const s = F.snapshot(), c = cfg();
    const style = mobile ? 'compact' : readStyle();
    const enabled = c.order.filter(id => c.on[id] !== false);
    const visible = mobile ? enabled.slice(0, 4) : enabled.slice(0, 10);
    const plan = splitRows(visible.length);
    const topIds = visible.slice(0, plan.top);
    const bottomIds = plan.bottom ? visible.slice(plan.top) : [];
    const layoutKey = mobile + '|' + style + '|' + visible.join(',');

    stripEl.dataset.cardStyle = style;
    stripEl.dataset.kpiMode = style;
    stripEl.dataset.rows = plan.single ? '1' : '2';
    /* Mirror the mode onto the content canvas so the >=1640px detailed-mode
       max-width rule can stay CSS-only without :has().  Some LuCI views wrap
       the strip in an extra div, so walk up to the actual canvas as well. */
    if (stripEl.parentElement) stripEl.parentElement.dataset.kpiMode = style;
    const canvas = stripEl.closest('.fl-content.main-content');
    if (canvas) canvas.dataset.kpiMode = style;

    if (style === 'aggregate' && F.Aggregate) {
      rowTop.textContent = '';
      rowBottom.textContent = '';
      rowTop.style.display = 'none';
      rowBottom.style.display = 'none';
      /* Force the classic row lists to be re-attached when switching back. */
      cardLayoutKey = '';
      F.Aggregate.render(stripEl, s, c);
      return;
    }
    if (F.Aggregate) F.Aggregate.hide();
    /* Clear any inline display left by the aggregate branch so CSS owns row
       visibility: [data-rows="2"] shows the second Flex row, otherwise hides. */
    rowTop.style.display = '';
    rowBottom.style.display = '';

    visible.forEach(id => {
      if (!cardNodes[id]) cardNodes[id] = F.el('div');
      updateCard(cardNodes[id], id, s, style);
    });

    /* Only touch the row child lists when the user actually changes card
       density, visibility or order.  A plain data refresh leaves the exact
       same DOM in place, so a hovered card never restarts its animation. */
    if (layoutKey !== cardLayoutKey) {
      rowTop.textContent = '';
      rowTop.style.setProperty('--cols', String(Math.max(1, topIds.length)));
      topIds.forEach(id => rowTop.appendChild(cardNodes[id]));

      rowBottom.textContent = '';
      rowBottom.style.setProperty('--cols', String(Math.max(1, bottomIds.length)));
      bottomIds.forEach(id => rowBottom.appendChild(cardNodes[id]));
      cardLayoutKey = layoutKey;
    }
  }
  F.renderTop = render;

  /* Kept as a no-op so external callers (drawer open) remain safe. */
  F.closeCardsPanel = function () {};

  F.initTopbar = function (mount) {
    stripEl = F.el('div', 'fl-status-strip kpi-strip');
    stripEl.dataset.cardStyle = readStyle();
    stripEl.dataset.kpiMode = readStyle();
    rowTop = F.el('div', 'kpi-row kpi-row-top');
    rowBottom = F.el('div', 'kpi-row kpi-row-bottom');
    F.add(stripEl, [rowTop, rowBottom]);
    mount.appendChild(stripEl);
    render();
    document.addEventListener('flux:tick', render);
    /* Health flips (online <-> reconnecting) repaint the first card without
       waiting for the next data tick, so the amber state appears on the very
       second consecutive failure and clears the instant a probe succeeds. */
    document.addEventListener('flux:health', render);
  };

  /* Shared render primitives for the aggregate template (05b-aggregate.js).
     Both templates read the exact same F.snapshot() / F.Cards.get() data —
     no second data request or separate telemetry pipeline. */
  F.KpiUtil = {
    clientCounts, bandBadges, hasTemp, tempVal, memParts, fmtMB,
    loadParts, loadGrade, loadStateLabel, loadSubLine, natCard,
    natType, natGrade, kpiIco, KPI_CAT, miniRing, ringLabel,
    ringColor, miniHeartbeat, deviceCounts, fmtPrivate, okHealthNode,
    uptimeLine, progress
  };
})(window.Flux);
