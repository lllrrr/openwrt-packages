/* luci-theme-flux — Topbar notification bell & actionable health alerts.
   ------------------------------------------------------------
   All presentation lives in a topbar bell icon + notification panel; nothing
   is inserted into the dashboard flow, so the aggregate strip, Internet Info
   and Interface Status keep their exact original geometry.  Evaluates the
   exact F.snapshot() already polled by the dashboard scheduler — no extra
   backend polling on the dashboard, no third-party library.

   Rules are split into critical (red), warning (amber) and one-time info
   (grey).  Transient spikes never alert: gateway latency must stay >50ms for
   60s, weak Wi-Fi signal <=-80dBm for 5 minutes, and port renegotiations are
   compared against a persisted per-port historical maximum baseline (first
   sight records the baseline only).  Every alert carries a STABLE semantic
   ID (no relative time or polling timestamp), decoupled from the "3m ago"
   display stamp.  "Got it" / "Mark all as read" write a primary localStorage
   map for instant, flicker-free rendering plus one explicit POST to UCI
   `/etc/config/flux` for cross-browser/device sync; telemetry polling never
   writes Flash, and a dismissal is released only after consecutive explicit
   recovery observations.
 */
(function (F) {
  'use strict';

  const CFG_KEY = 'health_alerts_v1';            // master switch (legacy)
  const DISMISS_KEY = 'dismissed_notices.v1';    // { "<stable:id>": { ts, kind, until } }
  const RELEASE_KEY = 'dismissed_notices_v1_released';
  const BASE_KEY = 'health_port_baseline_v1';
  const DAY_MS = 86400000;
  const RECOVERY_TICKS = 3;

  const TEMP_WARN = 70, TEMP_CRIT = 85;
  const LAT_MS = 50, LAT_HOLD_MS = 60000;
  const CONNS_RATIO = 0.85, DISK_RATIO = 0.90;
  /* Partition alert thresholds are PERCENT points (0-100) and share the exact
     usedPct the Memory & Storage card paints.  DISK_RATIO above stays a 0-1
     fraction for the legacy root-fs rule; never mix the two scales again. */
  const STORAGE_WARN = 80, STORAGE_CRIT = 90;
  const WEAK_DBM = -80, WEAK_HOLD_MS = 300000;

  function cfg() {
    const c = F.store.get(CFG_KEY, null) || {};
    return { enabled: c.enabled !== false };
  }
  function saveConfig(c) { F.store.set(CFG_KEY, c); }

  /* Primary local layer.  Migrates the legacy dismissal map (which mixed
     timestamped signatures into IDs) once into stable semantic IDs. */
  function dismissedOf() {
    const cur = F.store.get(DISMISS_KEY, null);
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) return cur;
    const legacy = (F.store.get(CFG_KEY, null) || {}).dismissed;
    const out = {};
    if (legacy && typeof legacy === 'object') {
      Object.keys(legacy).forEach(k => {
        const id = k === 'cgnat' ? 'wan:cgnat' : k.replace(/^weak-signal:/, 'weak:');
        const r = legacy[k] || {};
        out[id] = { ts: Math.floor(Date.now() / 1000), kind: r.kind || 'ack', until: r.until || 0 };
      });
    }
    F.store.set(DISMISS_KEY, out);
    return out;
  }
  function saveDismissed(d) { F.store.set(DISMISS_KEY, d); }
  function releasedOf() { return F.store.get(RELEASE_KEY, {}) || {}; }
  function setReleased(ids, on) {
    const r = releasedOf();
    ids.forEach(id => { if (on) r[id] = Date.now(); else delete r[id]; });
    F.store.set(RELEASE_KEY, r);
  }

  /* Shared backend layer: one explicit POST per user action, keepalive so
     fast LuCI menu navigation cannot abort the write.  Polling never calls
     this.  Failures degrade silently to the localStorage primary layer. */
  function syncDismissedToBackend(ids) {
    if (!/^https?:/.test(location.protocol)) return;
    try {
      fetch('/cgi-bin/flux-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dismissed_notices: ids }),
        keepalive: true,
        cache: 'no-store'
      }).catch(() => {});
    } catch (e) {}
  }
  let backendLoaded = false;
  function initBackendDismissals() {
    if (backendLoaded || !/^https?:/.test(location.protocol)) return;
    backendLoaded = true;
    fetch('/cgi-bin/flux-settings?t=' + Date.now(), { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then(j => {
        if (!j || !Array.isArray(j.dismissed_notices)) return;
        const d = dismissedOf(), rel = releasedOf();
        let changed = false;
        j.dismissed_notices.forEach(id => {
          if (typeof id !== 'string' || !id || rel[id] || (id in d)) return;
          d[id] = { ts: Math.floor(Date.now() / 1000), kind: 'ack' };
          changed = true;
        });
        if (changed) saveDismissed(d);
        refresh();
      }).catch(() => {});
  }

  function baseKey(s) {
    const b = (s && s.board) || {};
    return String(b.hostname || b.model || 'router');
  }
  function baselines() { return F.store.get(BASE_KEY, {}) || {}; }
  function saveBaselines(b) { F.store.set(BASE_KEY, b); }
  function portId(s, name) { return baseKey(s) + ':' + String(name || ''); }

  function speedMbps(v) {
    if (v == null) return 0;
    if (typeof v === 'number') return isFinite(v) ? Math.max(0, v) : 0;
    const m = /^(\d+(?:\.\d+)?)\s*M?$/i.exec(String(v).trim());
    return m ? Math.max(0, Math.round(Number(m[1]))) : 0;
  }
  function speedLabel(mb) { return String(mb) + 'M'; }
  function fmtTemp(v) { return String(Math.round(Number(v) || 0)); }
  function fmtLat(v) { return String(Math.round((Number(v) || 0) * 10) / 10); }
  function num(n) { return String(Math.round(Number(n) || 0)); }

  /* In-memory streak trackers (recomputed from live ticks only). */
  let latSince = 0;
  const weakSince = Object.create(null);   // mac -> first ms <= -80dBm

  function observe(s, now) {
    const wan = (s && s.wan) || {};
    if ((Number(wan.latency) || 0) > LAT_MS) {
      if (!latSince) latSince = now;
    } else latSince = 0;

    const seen = Object.create(null);
    ((s && s.clients) || []).forEach(c => {
      if (!c || !c.online) return;
      const sig = Number(c.signal) || 0;
      if (sig > -120 && sig <= WEAK_DBM) {
        const k = String(c.mac || c.id || '').toLowerCase();
        if (!k) return;
        seen[k] = true;
        if (!weakSince[k]) weakSince[k] = now;
      }
    });
    Object.keys(weakSince).forEach(k => { if (!seen[k]) delete weakSince[k]; });
  }

  function alert(id, sig, level, msgKey, args, target) {
    return { id: id, sig: sig, level: level, msgKey: msgKey, args: args || [], target: target || 'network' };
  }

  function evaluate(s, now) {
    now = now || Date.now();
    if (!s || !s.board) return [];
    observe(s, now);

    const wan = s.wan || {}, hw = s.hw || {};
    const out = [];
    const temp = Number(hw.temp) || 0;
    const conns = Number(s.conns) || 0, connsMax = Number(s.connsMax) || 0;
    const wanUp = !!(wan.ip || wan.publicIp) && !wan.readError && F.Health.online !== false;
    const dns = Array.isArray(wan.dns) ? wan.dns.filter(Boolean) : [];
    const diskUsed = Number(hw.diskUsed) || 0, diskTotal = Number(hw.diskTotal) || 0;

    /* ---- Critical (red) ---- */
    if (!wanUp)
      out.push(alert('wan-down', 'wan:down', 'critical', 'WAN 已断线，设备无法访问外网', [], 'network'));
    if (dns.length === 0 || wan.dnsOk === false)
      out.push(alert('dns-fail', 'dns:fail', 'critical', 'DNS 解析失败，网址无法打开', [], 'network'));
    if (temp >= TEMP_CRIT)
      out.push(alert('temp-critical', 'temp:critical', 'critical',
        'CPU 温度 %s°C 过高，可能触发降频或关机', [fmtTemp(temp)], 'hardware'));
    if (diskTotal > 0 && diskUsed / diskTotal >= DISK_RATIO)
      out.push(alert('disk-full', 'disk:full', 'critical',
        '存储已用 %s%，可能影响日志与配置保存', [num(diskUsed / diskTotal * 100)], 'hardware'));
    /* Real non-root partitions share the card's filtered / deduped list and
       its usedPct = used/total*100 (0-100).  < 80 stays silent, 80-89 is an
       amber warning, >= 90 is red critical; a partition only ever carries
       ONE of the two levels.  The value rides in the sig so a meaningful
       change re-arms a dismissed alert, while the semantic ID stays stable.
       Root is already covered by disk-full above. */
    if (F.SysLoad && typeof F.SysLoad.partitions === 'function') {
      F.SysLoad.partitions(hw).forEach(g => {
        if (!g || g.mount === '/' || !(g.total > 0)) return;
        const pct = g.used / g.total * 100;   /* 0-100, same as the card */
        if (pct < STORAGE_WARN) return;
        const key = g.mount || g.device;
        if (pct >= STORAGE_CRIT)
          out.push(alert('storage-critical:' + key,
            'storage:critical:' + key + ':' + num(pct), 'critical',
            '分区 %s 已用 %s%，空间即将耗尽', [key, num(pct)], 'hardware'));
        else
          out.push(alert('storage-warning:' + key,
            'storage:warning:' + key + ':' + num(pct), 'warning',
            '分区 %s 已用 %s%，空间偏紧', [key, num(pct)], 'hardware'));
      });
    }

    /* ---- Warning (amber) ---- */
    if (temp >= TEMP_WARN && temp < TEMP_CRIT)
      out.push(alert('temp-warn', 'temp:warn', 'warning',
        'CPU 温度 %s°C 偏高，注意散热', [fmtTemp(temp)], 'hardware'));
    if (latSince && now - latSince >= LAT_HOLD_MS && (Number(wan.latency) || 0) > LAT_MS)
      out.push(alert('latency-high', 'latency:high', 'warning',
        '网关延迟持续 %sms，游戏和视频通话可能卡顿', [fmtLat(wan.latency)], 'network'));
    if (connsMax > 0 && conns / connsMax >= CONNS_RATIO)
      out.push(alert('conns-high', 'conns:high', 'warning',
        '连接数已达上限的 %s%，新连接可能变慢', [num(conns / connsMax * 100)], 'network'));

    ((s.clients) || []).forEach(c => {
      if (!c || !c.online) return;
      const sig = Number(c.signal) || 0;
      if (sig > -120 && sig <= WEAK_DBM) {
        const k = String(c.mac || c.id || '').toLowerCase();
        if (weakSince[k] && now - weakSince[k] >= WEAK_HOLD_MS) {
          const name = (F.Profiles && F.Profiles.primaryName)
            ? F.Profiles.primaryName(c) : (c.name || c.mac || F._('无线设备'));
          /* Privacy mode never leaks a bare MAC in alert copy. */
          const safeName = (F.Privacy && !F.Privacy.get() && F.Profiles && F.Profiles.isMacLike
            && F.Profiles.isMacLike(name)) ? F._('一台无线设备') : name;
          out.push(alert('weak:' + k, 'weak:' + k, 'warning',
            '%s 信号 %sdBm 已持续偏弱，预计掉线', [safeName, num(sig)], 'clients'));
        }
      }
    });

    /* Physical port renegotiation vs. persisted historical maximum. */
    const b = baselines(), changed = {};
    ((s.ports) || []).forEach(p => {
      if (!p || !p.name) return;
      const id = portId(s, p.name);
      const cur = speedMbps(p.speed);
      const curDuplex = String(p.duplex || '').toLowerCase();
      const rec = b[id];
      if (!rec) {
        if (cur > 0) { b[id] = { speed: cur, duplex: curDuplex || 'full' }; changed[id] = b[id]; }
        return;   // first sight only records the baseline
      }
      let nextSpeed = rec.speed;
      if (cur > rec.speed) nextSpeed = cur;
      b[id] = { speed: nextSpeed, duplex: curDuplex || rec.duplex || 'full' };
      changed[id] = b[id];

      const from = Math.max(Number(rec.speed) || 0, nextSpeed);
      if (cur > 0 && from > cur) {
        out.push(alert('port-down:' + p.name,
          'port-down:' + p.name + ':' + from + '>' + cur, 'warning',
          '%s 协商从 %s 降为 %s，检查网线/对端设备',
          [p.name, speedLabel(from), speedLabel(cur)], 'hardware'));
      }
      if (cur > 0 && rec.duplex === 'full' && curDuplex === 'half') {
        out.push(alert('port-half:' + p.name, 'port-half:' + p.name, 'warning',
          '%s 由全双工降为半双工，检查网线/对端设备', [p.name], 'hardware'));
      }
    });
    if (Object.keys(changed).length) saveBaselines(b);

    /* ---- Info (grey, one-time until state flips) ---- */
    if (wan.publicIpCgnat === true || wan.natMethod === 'cgnat')
      out.push(alert('wan:cgnat', 'cgnat:on', 'info',
        '当前为 CGNAT 内网出口，端口映射与远程访问受限', [], 'network'));
    if (!wan.ipv6)
      out.push(alert('ipv6-missing', 'ipv6:off', 'info',
        'IPv6 未就绪，部分站点可能仅走 IPv4', [], 'network'));

    return out;
  }

  /* Count consecutive ticks with an EXPLICIT non-CGNAT public IPv4.  Loading,
     empty values, read errors and unknown states reset to zero, so a transient
     telemetry gap can never silently re-arm a dismissed notice. */
  let cgnatNormalStreak = 0;
  function observeRecovery(s, now, d) {
    const released = [];
    const wan = (s && s.wan) || {};
    const pub = String(wan.publicIp || '').trim();
    const v4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(pub);
    const cgnatRange = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(pub);
    const explicitPublic = v4 && !cgnatRange && wan.publicIpCgnat === false
      && wan.natMethod !== 'cgnat' && !wan.readError && !!wan.ip;
    cgnatNormalStreak = explicitPublic ? cgnatNormalStreak + 1 : 0;
    if (cgnatNormalStreak >= RECOVERY_TICKS && ('wan:cgnat' in d)) {
      delete d['wan:cgnat'];
      setReleased(['wan:cgnat'], true);
      released.push('wan:cgnat');
      cgnatNormalStreak = 0;
    }
    /* Other conditions: release only on unambiguous recovery truth. */
    if (('ipv6:missing' in d) && wan.ipv6) { delete d['ipv6:missing']; released.push('ipv6:missing'); }
    if (('wan:down' in d) && wan.ip && !wan.readError) { delete d['wan:down']; released.push('wan:down'); }
    if (('dns:fail' in d) && Array.isArray(wan.dns) && wan.dns.length && wan.dnsOk !== false) {
      delete d['dns:fail']; released.push('dns:fail');
    }
    const ports = (s && s.ports) || [];
    Object.keys(d).forEach(id => {
      if (id.indexOf('port-down:') === 0) {
        const m = /:(\d+)>\d+$/.exec(String((d[id] || {}).sig || ''));
        if (!m) return;
        const from = Number(m[1]);
        const p = ports.filter(x => x && x.name === id.slice(10))[0];
        if (p && speedMbps(p.speed) >= from) { delete d[id]; released.push(id); }
      } else if (id.indexOf('storage-critical:') === 0 || id.indexOf('storage-warning:') === 0) {
        /* Autoclear once the partition recovers below its OWN threshold:
           a 92% -> 85% drop retires a dismissed critical record so the
           fresh warning row stands alone, and anything below 80 clears
           both forms (full snapshot only; sub-pages pass null). */
        if (s && s.hw && F.SysLoad && typeof F.SysLoad.partitions === 'function') {
          const crit = id.indexOf('storage-critical:') === 0;
          const prefix = crit ? 'storage-critical:' : 'storage-warning:';
          const key = id.slice(prefix.length);
          const parts = F.SysLoad.partitions(s.hw);
          const g = parts.filter(x => x && (x.mount || x.device) === key)[0];
          const pct = g && g.total > 0 ? g.used / g.total * 100 : -1;
          if (pct < (crit ? STORAGE_CRIT : STORAGE_WARN)) {
            delete d[id]; released.push(id);
          }
        }
      } else if (id.indexOf('port-half:') === 0) {
        const p = ports.filter(x => x && x.name === id.slice(10))[0];
        if (p && String(p.duplex || '').toLowerCase() !== 'half') {
          delete d[id]; released.push(id);
        }
      }
    });
    /* Mark every sustained recovery so a backend-synced acknowledgement can
       never resurrect the retired alert on the next page load (same guard
       the CGNAT rule uses). */
    if (released.length) setReleased(released, true);
    return released;
  }

  /* Single active list drives badge, count, title and panel rows.  Dismissals
     are NEVER dropped merely because an alert is absent from the current raw
     list (LuCI sub-pages and transient telemetry gaps both produce empty or
     partial lists); only explicit sustained recovery retires a dismissal. */
  function activeOf(raw, s, now) {
    now = now || Date.now();
    const d = dismissedOf(), out = [], changed = [];
    raw.forEach(a => {
      const rec = d[a.id];
      if (rec && (!rec.sig || rec.sig === a.sig)) {
        if (rec.kind === 'ack' || (rec.until && now < rec.until)) return;
      }
      if (rec && rec.sig && rec.sig !== a.sig) { delete d[a.id]; changed.push(a.id); }
      out.push(a);
    });
    Object.keys(d).forEach(id => {
      const rec = d[id];
      if (rec.until && now >= rec.until) { delete d[id]; changed.push(id); }
    });
    observeRecovery(s, now, d).forEach(id => { if (changed.indexOf(id) < 0) changed.push(id); });
    if (changed.length) saveDismissed(d);
    return out;
  }

  function persistDismissals(alerts, ids, kind) {
    const d = dismissedOf(), now = Date.now();
    let any = false;
    ids.forEach(id => {
      const a = alerts.filter(x => x.id === id)[0];
      if (!a) return;
      const snooze = kind === 'snooze' && a.level === 'warning';
      d[id] = {
        ts: Math.floor(now / 1000), sig: a.sig,
        kind: snooze ? 'snooze' : 'ack',
        until: snooze ? now + DAY_MS : 0
      };
      any = true;
    });
    if (!any) return;
    saveDismissed(d);
    setReleased(ids, false);
    syncDismissedToBackend(Object.keys(d));
    refresh();
    if (typeof onDismissListChange === 'function') onDismissListChange();
  }
  function dismiss(alerts, id, kind) { persistDismissals(alerts, [id], kind); }

  function restore(id) {
    const d = dismissedOf();
    if (!(id in d)) return;
    delete d[id];
    saveDismissed(d);
    syncDismissedToBackend(Object.keys(d));
    refresh();
    if (typeof onDismissListChange === 'function') onDismissListChange();
  }

  let onDismissListChange = null;
  function setEnabled(on) {
    const c = cfg();
    c.enabled = !!on;
    saveConfig(c);
    refresh();
  }

  /* ---- Title badge: "(N) <page title>" --------------------------------
   * The prefix mirrors the bell badge count on every LuCI page; the base
   * title is captured once (without any old "(N)" prefix) so navigation to
   * sub-pages keeps their own title. */
  let baseTitle = null;
  function syncTitle(n) {
    if (baseTitle == null) baseTitle = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = (cfg().enabled && n > 0) ? '(' + n + ') ' + baseTitle : baseTitle;
  }

  /* ---- DOM: topbar bell + notification panel --------------------------
   * One singleton bell sits between the mode switch and the logout button
   * on every LuCI page and in the standalone preview.  The badge is
   * absolutely positioned inside the 34x34 icon button so appearing /
   * disappearing digits never nudge the topbar. */
  let bell = null, badge = null, pop = null, popHead = null, popBody = null, readAllBtn = null;
  let headerEl = null, listenersBound = false, dataPromise = null, liveSyncTimer = null;
  let currentAll = [], currentActive = [];
  const firstSeen = Object.create(null);   // id|sig -> first observation ms
  const LIVE_KEY = 'health_alerts_live_v1';
  const LIVE_TTL = 5 * 60 * 1000;

  function isLuCI() { return document.documentElement.getAttribute('data-flux-luci') === '1'; }
  function isDashboard() {
    return isLuCI()
      ? (document.body && document.body.getAttribute('data-page') === 'admin-dashboard')
      : !!F.$('#flux-dashboard');
  }

  /* Persist the dashboard's evaluated alert list for one browser tab so a
     freshly loaded LuCI sub-page (whose in-memory streak timers start at
     zero) shows the exact same badge number immediately.  The evaluation
     rules themselves are untouched. */
  function saveLive() {
    try { sessionStorage.setItem(LIVE_KEY, JSON.stringify({ ts: Date.now(), active: currentActive })); }
    catch (e) {}
  }
  function loadLive() {
    try {
      const raw = sessionStorage.getItem(LIVE_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (o && Date.now() - o.ts < LIVE_TTL && Array.isArray(o.active)) return o.active;
    } catch (e) {}
    return null;
  }

  function stampTimes() {
    const now = Date.now(), seen = Object.create(null);
    currentActive.forEach(a => {
      const key = a.id + '|' + a.sig;
      seen[key] = true;
      if (!firstSeen[key]) firstSeen[key] = a.ts || now;
      a.ts = firstSeen[key];
    });
    Object.keys(firstSeen).forEach(k => { if (!seen[k]) delete firstSeen[k]; });
  }
  function timeOf(a) {
    const ts = a.ts || Date.now();
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60000) return F._('刚刚');
    if (diff < 3600000) return F.fmt(F._('%d 分钟前'), Math.floor(diff / 60000));
    if (diff < 86400000) return F.fmt(F._('%d 小时前'), Math.floor(diff / 3600000));
    return F.fmt(F._('%d 天前'), Math.floor(diff / 86400000));
  }

  function messageOf(a) {
    return F.fmt.apply(null, [F._(a.msgKey)].concat(a.args || []));
  }
  function levelText(level) {
    return level === 'critical' ? F._('严重')
      : level === 'warning' ? F._('警告') : F._('提示');
  }

  function jump(target) {
    if (target === 'settings' && F.openSettings) { F.openSettings(); return; }
    if (!isDashboard()) {
      if (isLuCI()) { window.location.href = '/cgi-bin/luci/admin/dashboard#health-' + (target || 'network'); }
      return;
    }
    const sel = target === 'clients' ? '.fl-clients'
      : target === 'hardware' ? '.fl-hw-split, .fl-grid-bottom'
      : '.fl-grid-telemetry';
    const el = F.$(sel);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('fl-health-jump');
    setTimeout(() => el.classList.remove('fl-health-jump'), 1400);
  }

  function buildItem(a) {
    const item = F.el('div', 'fl-health-item is-' + a.level);
    const main = F.el('div', 'fl-health-item-main');
    main.appendChild(F.el('span', 'fl-health-dot'));
    main.title = levelText(a.level);
    const copy = F.el('div', 'fl-health-item-copy');
    copy.appendChild(F.el('div', 'fl-health-item-msg', messageOf(a)));
    const meta = F.el('div', 'fl-health-item-meta');
    const time = F.el('time', 'fl-health-item-time', timeOf(a));
    if (a.ts) time.dateTime = new Date(a.ts).toISOString();
    const go = F.el('a', 'fl-health-act fl-health-act-go', F._('查看'));
    go.href = '#';
    go.onclick = e => { e.preventDefault(); e.stopPropagation(); jump(a.target); };
    F.add(meta, [time, go]);
    copy.appendChild(meta);
    main.appendChild(copy);

    const acts = F.el('div', 'fl-health-item-acts');
    const ack = F.el('button', 'fl-health-act', F._('知道了'));
    ack.type = 'button'; ack.onclick = e => { e.stopPropagation(); dismiss(currentAll, a.id, 'ack'); };
    acts.appendChild(ack);
    if (a.level === 'warning') {
      const snooze = F.el('button', 'fl-health-act', F._('忽略24小时'));
      snooze.type = 'button';
      snooze.onclick = e => { e.stopPropagation(); dismiss(currentAll, a.id, 'snooze'); };
      acts.appendChild(snooze);
    }
    F.add(item, [main, acts]);
    return item;
  }

  function levelOf(list) {
    return list.reduce((acc, a) =>
      a.level === 'critical' ? 'critical' : (acc === 'critical' ? 'critical'
        : (a.level === 'warning' ? 'warning' : acc)), 'info');
  }
  function statusText() {
    const s = F.snapshot() || {}, wan = s.wan || {}, hw = s.hw || {};
    const lat = (wan.latency != null && isFinite(Number(wan.latency))) ? fmtLat(wan.latency) : '--';
    const temp = (hw.temp != null && isFinite(Number(hw.temp))) ? fmtTemp(hw.temp) : '--';
    return F.fmt(F._('全部正常 · 网关延迟 %sms · CPU %s°C'), lat, temp);
  }

  function closePop() {
    if (!pop) return;
    pop.hidden = true;
    if (bell) bell.setAttribute('aria-expanded', 'false');
  }
  function openPop() {
    if (!pop) return;
    pop.hidden = false;
    if (bell) bell.setAttribute('aria-expanded', 'true');
    renderPop();
  }
  function renderPop() {
    if (!pop || pop.hidden || !popBody) return;
    const n = currentActive.length;
    pop.className = 'fl-health-pop is-' + (n ? levelOf(currentActive) : 'ok');
    if (readAllBtn) readAllBtn.hidden = !n;
    popBody.textContent = '';
    if (!n) {
      const ok = F.el('div', 'fl-health-pop-ok', F._('暂无需要关注的事项'));
      ok.title = statusText();
      popBody.appendChild(ok);
      return;
    }
    popBody.appendChild(F.el('div', 'fl-health-pop-count', F.fmt(F._('%d 项需要关注'), n)));
    const list = F.el('div', 'fl-health-pop-list');
    currentActive.forEach(a => list.appendChild(buildItem(a)));
    popBody.appendChild(list);
  }

  function buildBell() {
    bell = F.el('button', 'fl-icon-btn fl-health-bell');
    bell.type = 'button';
    bell.setAttribute('aria-haspopup', 'true');
    bell.setAttribute('aria-expanded', 'false');
    bell.appendChild(F.icon('bell', null, '1.75', 18));
    badge = F.el('span', 'fl-health-badge');
    badge.hidden = true;
    bell.appendChild(badge);
    bell.onclick = e => {
      e.stopPropagation();
      if (pop.hidden) openPop(); else closePop();
    };
  }

  function buildPop() {
    pop = F.el('div', 'fl-health-pop');
    pop.hidden = true;
    popHead = F.el('div', 'fl-health-pop-head');
    popHead.appendChild(F.el('span', 'fl-health-pop-title', F._('通知')));
    readAllBtn = F.el('button', 'fl-health-pop-readall', F._('全部标为已读'));
    readAllBtn.type = 'button';
    readAllBtn.hidden = true;
    readAllBtn.onclick = e => {
      e.stopPropagation();
      closePop();
      /* One persistence transaction for all currently visible notices. */
      persistDismissals(currentAll, currentActive.map(a => a.id), 'ack');
    };
    popHead.appendChild(readAllBtn);
    popBody = F.el('div', 'fl-health-pop-body');
    F.add(pop, [popHead, popBody]);
    headerEl.appendChild(pop);
    headerEl.classList.add('has-health-pop');
  }

  function onDocClick(e) {
    if (!pop || pop.hidden) return;
    if ((bell && bell.contains(e.target)) || pop.contains(e.target)) return;
    closePop();
  }
  function onKey(e) { if (e.key === 'Escape') closePop(); }

  function ensureData() {
    if (dataPromise) return dataPromise;
    dataPromise = Promise.resolve(F.initData()).then(() => {
      refresh();
      if (!liveSyncTimer) {
        liveSyncTimer = setInterval(() => {
          if (document.hidden) return;
          const ad = F.data();
          if (ad && ad.tick) Promise.resolve(ad.tick()).catch(() => {});
        }, 15000);
      }
    }).catch(() => { dataPromise = null; });
    return dataPromise;
  }

  /* Idempotent: flux-menu.js rebuilds #fl-header-tools with innerHTML=''
     on every LuCI page render, while mount() is called once on dashboard
     boot.  Both paths converge here and reuse the singleton panel. */
  function attachToTools(tools) {
    if (!tools) return;
    const header = tools.closest('.fl-header, .fl-topbar') || F.$('.fl-header, .fl-topbar');
    if (!header) return;
    headerEl = header;
    if (!pop || pop.parentNode !== header) buildPop();
    if (!bell || !bell.parentNode || bell.parentNode !== tools) buildBell();
    const seg = F.$('.fl-mode-seg', tools) || F.$('.fl-mode-cycle', tools);
    if (seg && seg.parentNode === tools) tools.insertBefore(bell, seg.nextSibling);
    else tools.appendChild(bell);
    if (!listenersBound) {
      listenersBound = true;
      document.addEventListener('click', onDocClick);
      document.addEventListener('keydown', onKey);
    }
    paint();
    if (isLuCI() && !isDashboard()) ensureData();
  }

  function mount() {
    const tools = F.$('.fl-header-tools') || F.$('#fl-header-tools');
    if (tools) attachToTools(tools);
    if (location.hash && location.hash.indexOf('#health-') === 0) {
      const target = location.hash.slice(8);
      setTimeout(() => jump(target), 600);
    }
  }

  function paint() {
    if (!bell || !badge || !pop) return;
    const c = cfg();
    const n = currentActive.length;
    const level = n ? levelOf(currentActive) : 'ok';
    const show = c.enabled && n > 0;
    bell.classList.toggle('is-off', !c.enabled);
    bell.classList.toggle('has-alerts', show);
    bell.classList.toggle('is-critical', show && level === 'critical');
    badge.hidden = !show;
    badge.textContent = show ? (n > 99 ? '99+' : String(n)) : '';
    const title = F._('通知') + (show ? ' · ' + F.fmt(F._('%d 项需要关注'), n) : '');
    bell.title = title;
    bell.setAttribute('aria-label', title);
    bell.setAttribute('aria-expanded', pop.hidden ? 'false' : 'true');
    renderPop();
    syncTitle(n);
  }

  function refresh() {
    const s = F.snapshot();
    if (!isLuCI() || isDashboard()) {
      if (!s) return;
      currentAll = evaluate(s, Date.now());
      currentActive = cfg().enabled ? activeOf(currentAll, s, Date.now()) : [];
      stampTimes();
      saveLive();
    } else {
      /* LuCI sub-page: reuse the dashboard's last evaluated alerts so the
         badge matches across full-page navigation; fall back to evaluating
         the live snapshot when no tab cache exists yet. */
      const cached = loadLive();
      currentAll = cached || (s ? evaluate(s, Date.now()) : []);
      currentActive = cfg().enabled ? activeOf(currentAll, s, Date.now()) : [];
      stampTimes();
      if (!cached && !s) { ensureData(); return; }
    }
    paint();
  }

  function dismissedList() {
    const d = dismissedOf();
    return Object.keys(d).map(id => ({
      id: id, kind: d[id].kind || 'ack',
      until: d[id].until || 0
    }));
  }

  /* Public API used by 09-app.js (mount), flux-menu.js (attachToTools),
     10-settings.js (drawer) and QA. */
  F.HealthAlerts = {
    mount: mount,
    attachToTools: attachToTools,
    refresh: refresh,
    setEnabled: setEnabled,
    get enabled() { return cfg().enabled; },
    dismiss: dismiss,
    restore: restore,
    dismissedList: dismissedList,
    onDismissListChange(fn) { onDismissListChange = fn; },
    evaluate: evaluate,
    messageOf: messageOf,
    portBaseFor(s, name) {
      const rec = baselines()[portId(s, name)];
      return rec ? rec.speed : 0;
    },
    get active() { return currentActive; },
    get all() { return currentAll; }
  };

  document.addEventListener('flux:tick', refresh);
  document.addEventListener('flux:health', refresh);
  /* Merge router-side acknowledgements once on boot (read-only); polling
     never touches UCI/Flash. */
  initBackendDismissals();
})(window.Flux);

