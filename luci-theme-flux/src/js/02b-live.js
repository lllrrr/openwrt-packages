/* luci-theme-flux — live data adapter for the on-router CGI bridge.
 * Loaded after 02-mock.js and before 03-api.js.  Provides F.createLiveAdapter().
 * The CGI (/cgi-bin/flux-api) returns a snapshot built from real OpenWrt
 * ubus / procfs telemetry; here we fill the synthetic-only fields (history
 * charts, sparklines, conntrack) that the snapshot does not carry.
 */
(function (F) {
  'use strict';

  const API = '/cgi-bin/flux-api';
  const LOGIN_URL = '/cgi-bin/luci/';
  /* Any backend poll that hangs longer than this is treated as a failed
     sample (router rebooting / firewall reload / uhttpd restarting).  Uses
     AbortController so a stalled request never accumulates in the browser. */
  const FETCH_TIMEOUT = 4000;

  function fetchTimed(url, opts) {
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT) : null;
    const o = Object.assign({}, opts || {});
    if (ctrl) o.signal = ctrl.signal;
    return fetch(url, o).finally(() => { if (timer) clearTimeout(timer); });
  }
  function healthOk() { if (F.Health) F.Health.ok(); }
  function healthFail() { if (F.Health) F.Health.fail(); }

  // When the CGI bridge reports 401 the visitor has no valid LuCI session.
  // Bounce to LuCI's sysauth page (the Flux-styled login).  Handle the
  // iframe case by redirecting the top window so we don't render a login
  // form inside the dashboard frame.
  // Circuit-breaker: if the redirect itself comes back with another 401
  // (e.g. an auth-gate mismatch between LuCI and flux-api), navigating again
  // would spin the page in an endless reload loop.  Allow at most one
  // redirect per 8s per tab, then stop and ask the user to refresh manually.
  const LOGIN_REDIRECT_KEY = 'flux.login_redirect_ts';
  const LOGIN_REDIRECT_COOLDOWN = 8000;
  let lastRedirect = 0;
  try { lastRedirect = Number(sessionStorage.getItem(LOGIN_REDIRECT_KEY)) || 0; } catch (e) {}
  let loginWarned = false;
  F.requireLogin = function () {
    const now = Date.now();
    if (now - lastRedirect < LOGIN_REDIRECT_COOLDOWN) {
      if (!loginWarned) {
        loginWarned = true;
        if (F.toast) F.toast(F._('登录状态异常，请手动刷新或重新登录'));
      }
      return false;
    }
    lastRedirect = now;
    try { sessionStorage.setItem(LOGIN_REDIRECT_KEY, String(now)); } catch (e) {}
    try {
      if (window.top && window.top !== window.self)
        window.top.location.href = LOGIN_URL;
      else
        window.location.href = LOGIN_URL;
    } catch (e) {
      window.location.href = LOGIN_URL;
    }
    return true;
  };

  function wave(n, base, amp, phase) {
    return Array.from({ length: n }, (_, i) =>
      Math.max(0, base + Math.sin(i / 2.7 + phase) * amp * .5 +
        Math.sin(i / 6.1 + phase * 1.7) * amp * .5 + (Math.random() - .5) * amp * .3));
  }

  function fillHistory(s) {
    // v3.9.141 — wireless capability is optional; default to inert/off so
    // wired-only boxes keep the exact legacy UI even if an older CGI omits it.
    if (!s.wireless || typeof s.wireless !== 'object')
      s.wireless = { hasWireless: false, radios: [], assoc: {} };
    // Real ubus has no time-series history; seed plausible curves seeded by
    // the current rate so the chart/sparklines render and animate.
    if (!s.traffic) s.traffic = {};
    if (!s.traffic.rx || !s.traffic.rx.length) {
      const rx = Math.max(0.5, (s.rx || 0) / 1048576);
      const tx = Math.max(0.2, (s.tx || 0) / 1048576);
      s.traffic.rx = wave(72, rx, Math.max(1, rx), 0.4);
      s.traffic.tx = wave(72, tx, Math.max(0.6, tx), 1.9);
      s.traffic.peakRx = Math.max(s.rx || 0, Math.max.apply(null, s.traffic.rx) * 1048576);
      s.traffic.peakTx = Math.max(s.tx || 0, Math.max.apply(null, s.traffic.tx) * 1048576);
    }
    /* Client sparklines reflect the real per-client accounting rate — no
       synthetic wave.  Bind each device to its MAC-keyed 18-slot queue: empty
       slots start at 0 and the refresh loop pushes one genuine sample per
       poll.  Because the store lives outside the snapshot, a CGI refresh that
       replaces the whole clients array never loses accumulated history. */
    (s.clients || []).forEach((c) => F.RateHistory.bind(c));
    return s;
  }

  F.createLiveAdapter = async function () {
    // Probe once — if the CGI is missing or errors, fall back to mock.
    let first;
    try {
      const res = await fetchTimed(API + '?t=' + Date.now(), { cache: 'no-store' });
      if (res.status === 401) {
        // No valid LuCI session — bounce to the Flux-styled login page.
        console.warn('[flux] login required');
        F.requireLogin();
        return { ok: false, unauthorized: true };
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      first = await res.json();
      if (!first || first.error || !first.board) throw new Error((first && first.error) || 'bad payload');
      healthOk();
    } catch (e) {
      // CGI bridge absent (desktop preview) or router unreachable at boot:
      // degrade to mock.  Do NOT flag Health here — there is no live adapter
      // to be "disconnected" from yet, and mock mode has its own cadence.
      console.warn('[flux] CGI bridge unavailable:', e.message);
      return { ok: false };
    }

    const data = fillHistory(first);
    /* Seed the first genuine sample so the initial frame is not an all-zero
       baseline — one real point sits at the head, the rest stay 0. */
    (data.clients || []).forEach((c) => F.RateHistory.push(c, c.rx, c.tx));
    data.clientNames = F.store.get('clientNames', {});
    data.staticLeases = F.store.get('staticLeases', {});
    data.conntrack = [];

    // Apply locally saved custom names / static leases on top of live data.
    function decorate() {
      (data.clients || []).forEach(c => {
        if (data.clientNames[c.id]) c.name = data.clientNames[c.id];
        if (data.staticLeases[c.mac]) { c.lease = 'static'; c.ip = data.staticLeases[c.mac]; }
      });
    }
    decorate();

    let busy = false;
    async function refresh() {
      if (busy) return;
      busy = true;
      try {
        const res = await fetchTimed(API + '?t=' + Date.now(), { cache: 'no-store' });
        if (res.status === 401) { F.requireLogin(); return; }
        /* 502/503 (router rebooting, firewall/uhttpd restarting) and any
           connection refusal throw or land here.  Stay silent — never clear
           the last good snapshot, never surface a native browser dialog. */
        if (!res.ok) { healthFail(); return; }
        const fresh = await res.json();
        if (!fresh || fresh.error || !fresh.board) { healthFail(); return; }
        /* Transient snapshot races can publish a structurally valid payload
           whose client list is briefly empty (dnsmasq rewriting /tmp/dhcp.leases
           while the native snapshot reads it, or a CGI hiccup).  Never let that
           wipe a good list — keep the previous clients instead.  A genuine
           all-clients-gone state is not a normal router condition; a reload
           always gets the true current list. */
        const hadClients = (data.clients || []).length > 0;
        if (hadClients && (!Array.isArray(fresh.clients) || !fresh.clients.length)) {
          fresh.clients = data.clients;
        }
        // Keep local-only state across refresh — the CGI emits empty values
        // for these keys, so don't let them overwrite saved user data.
        const keepNames = data.clientNames, keepLeases = data.staticLeases, keepConn = data.conntrack;
        Object.assign(data, fresh);
        data.clientNames = keepNames; data.staticLeases = keepLeases; data.conntrack = keepConn;
        fillHistory(data);  // re-binds fresh client objects to their MAC-keyed queues
        /* One real sample per device per poll.  RateHistory.push() unshifts at
           the head and evicts the oldest tail slot; history survives the
           client-object replacement because it is keyed by MAC. */
        (data.clients || []).forEach((c) => F.RateHistory.push(c, c.rx, c.tx));
        decorate();
        // GPON/pppoe counters are totals; derive instantaneous rate in MB/s
        // series from the latest_rate for the top chart.
        const rx = Math.max(0.2, (data.rx || 0) / 1048576);
        const tx = Math.max(0.1, (data.tx || 0) / 1048576);
        (data.traffic.rx || []).push(rx); if (data.traffic.rx.length > 72) data.traffic.rx.shift();
        (data.traffic.tx || []).push(tx); if (data.traffic.tx.length > 72) data.traffic.tx.shift();
        data.traffic.peakRx = Math.max(data.traffic.peakRx || 0, data.rx || 0);
        data.traffic.peakTx = Math.max(data.traffic.peakTx || 0, data.tx || 0);
        healthOk();
        document.dispatchEvent(new CustomEvent('flux:tick', { detail: data }));
      } catch (e) {
        /* Timeout / connection refused / parse error — stay silent, keep the
           last good snapshot on screen, and let F.Health drive the card. */
        healthFail();
      }
      finally { busy = false; }
    }

    return {
      ok: true,
      isMock: false,
      data,
      tick: refresh,
      async renameClient(id, name) {
        const c = data.clients.find(x => x.id === id);
        if (c) { c.name = name; data.clientNames[id] = name; F.store.set('clientNames', data.clientNames); }
      },
      async assignStatic(id) {
        const c = data.clients.find(x => x.id === id);
        if (!c) return false;
        c.lease = 'static';
        data.staticLeases[c.mac] = c.ip;
        F.store.set('staticLeases', data.staticLeases);
        if (F.toast) F.toast(F.fmt(F._('已记录 %s → %s（静态租约需在 DHCP/DNS 中生效）'), c.mac, c.ip));
        return true;
      },
      async getConntrack(ip) {
        // Real per-IP session detail from /proc/net/nf_conntrack via CGI.
        if (!ip) return [];
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'conntrack', ip })
          });
          const j = res.ok ? await res.json() : null;
          const rows = (j && j.ok && Array.isArray(j.rows)) ? j.rows : [];
          data.conntrack = rows;
          return rows;
        } catch (e) { return []; }
      },
      async getDhcpLease(mac) {
        if (!mac) return { ok: false, enabled: false };
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'query', mac })
          });
          const j = res.ok ? await res.json() : null;
          return j && j.ok ? j : { ok: false, enabled: false };
        } catch (e) { return { ok: false, enabled: false }; }
      },
      async saveDhcpLease(payload) {
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ action: 'save' }, payload))
          });
          const j = res.ok ? await res.json() : null;
          // Reflect success into the live snapshot so the table badge updates.
          if (j && j.ok && payload.mac) {
            const c = data.clients.find(x => (x.mac || '').toLowerCase() === String(payload.mac).toLowerCase());
            if (c) {
              c.lease = 'static';
              if (payload.ip) c.ip = payload.ip;
              /* UCI option name is now the single source of the hostname. */
              if (payload.name) { c.name = payload.name; c.hostname = payload.name; }
            }
          }
          return j && j.ok ? j : { ok: false, localOnly: true, error: (j && j.error) || 'HTTP ' + res.status };
        } catch (e) { return { ok: false, localOnly: true, error: String(e && e.message || e) }; }
      },
      async deleteDhcpLease(mac) {
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'delete', mac })
          });
          const j = res.ok ? await res.json() : null;
          if (j && j.ok && mac) {
            const c = data.clients.find(x => (x.mac || '').toLowerCase() === String(mac).toLowerCase());
            if (c) c.lease = 'dhcp';
          }
          return j && j.ok ? j : { ok: false, localOnly: true, error: (j && j.error) || 'HTTP ' + res.status };
        } catch (e) { return { ok: false, localOnly: true, error: String(e && e.message || e) }; }
      },
      async setAlias(mac, name) {
        if (!mac || !name) return { ok: false };
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'alias', mac, name })
          });
          const j = res.ok ? await res.json() : null;
          return j && j.ok ? j : { ok: false, localOnly: true };
        } catch (e) { return { ok: false, localOnly: true }; }
      },
      async setIcon(mac, icon) {
        if (!mac || !icon) return { ok: false };
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'icon', mac, icon })
          });
          const j = res.ok ? await res.json() : null;
          return j && j.ok ? j : { ok: false, localOnly: true };
        } catch (e) { return { ok: false, localOnly: true }; }
      },
      /* Persist/clear a manual access-medium override ('wired'|'wifi'|'auto')
         in /etc/config/flux via the existing flux-client CGI bridge.  No extra
         polling: save patches the in-memory F.MediumOverride map directly. */
      async setMediumOverride(mac, medium) {
        if (!mac || !medium) return { ok: false };
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'medium', mac, medium })
          });
          const j = res.ok ? await res.json() : null;
          return j && j.ok ? j
            : { ok: false, localOnly: true, error: (j && j.error) || 'HTTP ' + res.status };
        } catch (e) { return { ok: false, localOnly: true, error: String(e && e.message || e) }; }
      },
      /* Full {mac:{name,icon,medium}} custom-identity map from /etc/config/flux.
         Called once at dashboard init so a fresh browser recovers the router-
         side aliases/icons; failure degrades to the localStorage cache. */
      async getClientProfiles() {
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'get' })
          });
          const j = res.ok ? await res.json() : null;
          return j && j.ok && j.clients ? { ok: true, clients: j.clients }
                                        : { ok: false, clients: {} };
        } catch (e) { return { ok: false, clients: {} }; }
      },
      /* Bulk upsert for the one-time localStorage -> UCI migration. */
      async saveClientProfiles(items) {
        if (!Array.isArray(items) || !items.length) return { ok: true, saved: 0 };
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'batch', items })
          });
          const j = res.ok ? await res.json() : null;
          return j && j.ok ? j : { ok: false, saved: 0 };
        } catch (e) { return { ok: false, saved: 0 }; }
      },
      /* Clear one client's alias / icon in UCI (reset path). */
      async deleteClientProfile(mac, field) {
        if (!mac) return { ok: false };
        try {
          const res = await fetch('/cgi-bin/flux-client?t=' + Date.now(), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'remove', mac, field: field || '' })
          });
          const j = res.ok ? await res.json() : null;
          return j && j.ok ? j : { ok: false, localOnly: true };
        } catch (e) { return { ok: false, localOnly: true }; }
      },
      async reboot() {
        if (F.toast) F.toast(F._('真机模式：为安全起见，请从「系统」页面重启路由器'));
      }
    };
  };
})(window.Flux);
