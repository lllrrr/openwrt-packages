/* luci-theme-flux — bootstrap / shell */
(function (F) {
  'use strict';

  const MENU = [
    { group: 'STATUS', ico: 'activity', items: [
      ['grid', 'Dashboard'], ['activity', 'Status'], ['network', 'Interfaces'],
      ['shield', 'Firewall'], ['file', 'Log'], ['chart', 'Realtime Graphs']
    ]},
    { group: 'SYSTEM', ico: 'sliders', items: [['cog', 'System']] },
    { group: 'SERVICES', ico: 'rocket', items: [
      ['rocket', 'OpenClash'], ['lock', 'Passwall'], ['globe', 'HomeProxy'], ['activity', 'MosDNS']
    ]}
  ];

  function sidebar() {
    const s = F.el('aside', 'fl-sidebar');
    const brand = F.el('div', 'fl-brand');
    const logo = F.el('span', 'fl-brand-logo');
    if (F.brandEl) logo.appendChild(F.brandEl('fl-brand-mark'));
    else logo.appendChild(F.icon('logo'));
    const name = F.el('strong', 'fl-brand-name', 'OpenWrt');
    const ver = F.el('span', 'fl-brand-ver'); ver.appendChild(F.icon('activity', 'fl-ico-sm'));
    const verText = F.el('span', '', 'OpenWrt');
    ver.appendChild(verText);
    F.add(brand, [logo, name]);
    const verWrap = F.el('div', 'fl-brand-ver-wrap'); verWrap.appendChild(ver);
    s.appendChild(brand); s.appendChild(verWrap);

    /* Brand identity comes from the live board snapshot, not hard-coded mock
     * values.  boot() awaits F.initData() before rendering the shell, so
     * F.snapshot() already holds the real snapshot here; keep it in sync on
     * every live tick as well (mirrors 08-hardware.js update pattern). */
    function updateBrand() {
      const b = (F.snapshot() && F.snapshot().board) || {};
      name.textContent = b.hostname || 'OpenWrt';
      verText.textContent = [b.model, b.version].filter(Boolean).join(' · ') || 'OpenWrt';
    }
    updateBrand();
    document.addEventListener('flux:tick', updateBrand);

    const S = F.Sidebar;
    const nav = F.el('nav', 'fl-nav');
    const groups = [], links = [];
    let openName = null;
    let currentPath = 'preview/status/dashboard';

    function registerLink(a, path) {
      links.push({ el: a, path });
      a.setAttribute('data-route', info.path);
      a.onclick = e => {
        e.preventDefault();
        currentPath = info.path;
        applyActive();
      };
    }
    function applyActive() {
      if (S && S.applyUniqueActive) S.applyUniqueActive(links, currentPath);
    }
    function setGroupOpen(name) {
      openName = name || null;
      groups.forEach(g => {
        const c = g.name !== openName;
        g.head.classList.toggle('is-collapsed', c);
        g.head.setAttribute('aria-expanded', c ? 'false' : 'true');
        g.wrap.classList.toggle('is-collapsed', c);
      });
      if (S && S.setOpen) S.setOpen(openName || '');
    }

    MENU.forEach(g => {
      const head = F.el('button', 'fl-nav-group', '');
      head.type = 'button';
      head.setAttribute('data-group', g.group.toLowerCase());
      const gico = F.icon(g.ico || 'grid', 'fl-nav-group-ico'); gico.setAttribute('stroke-width', '1.5');
      head.appendChild(gico);
      head.appendChild(F.el('span', 'fl-nav-group-label', g.group));
      const caret = F.icon('chevron-down', 'fl-nav-caret'); caret.setAttribute('stroke-width', '1.5');
      head.appendChild(caret);

      const wrap = F.el('div', 'fl-nav-group-wrap');
      const items = F.el('div', 'fl-nav-group-items');
      g.items.forEach(([ico, label]) => {
        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const a = F.el('a', 'fl-nav-item', '');
        a.href = '#';
        const svg = F.icon(ico); svg.setAttribute('stroke-width', '1.5');
        a.appendChild(svg); a.appendChild(F.el('span', '', label));
        registerLink(a, 'preview/' + g.group.toLowerCase() + '/' + slug);
        items.appendChild(a);
      });
      wrap.appendChild(items);
      nav.appendChild(head);
      nav.appendChild(wrap);
      groups.push({ name: g.group.toLowerCase(), head, wrap });
      head.addEventListener('click', () => setGroupOpen(openName === g.group.toLowerCase() ? null : g.group.toLowerCase()));
    });
    const saved = S ? S.getOpen() : null;
    setGroupOpen(saved != null ? saved : (groups[0] ? groups[0].name : null));
    applyActive();
    s.appendChild(nav);
    return s;
  }

  function header() {
    const h = F.el('header', 'fl-header');

    /* v3.9.143 — mobile brand: oscilloscope mark + device hostname.  Hidden
       on desktop (crumbs own that space) and shown in the <=768px topbar so
       the standalone path matches the LuCI header.ut brand row. */
    const brand = F.el('div', 'fl-topbar-brand');
    const brandLogo = F.el('span', 'fl-brand-logo');
    if (F.brandEl) brandLogo.appendChild(F.brandEl('fl-brand-mark'));
    else brandLogo.appendChild(F.icon('logo'));
    const brandName = F.el('strong', 'fl-brand-name', 'OpenWrt');
    F.add(brand, [brandLogo, brandName]);
    h.appendChild(brand);
    function updateTopName() {
      const b = (F.snapshot() && F.snapshot().board) || {};
      brandName.textContent = b.hostname || 'OpenWrt';
    }
    updateTopName();
    document.addEventListener('flux:tick', updateTopName);

    const crumbs = F.add(F.el('div', 'fl-crumbs'), [
      F.el('span', '', F._('状态')), F.el('span', 'fl-crumb-sep', '›'), F.el('strong', '', F._('仪表盘'))
    ]);
    h.appendChild(crumbs);

    const tools = F.el('div', 'fl-header-tools');

    // v3.9.155 — privacy mode: one-tap redaction of IP / MAC on screen share.
    const priv = F.el('button', 'fl-icon-btn fl-privacy-btn', '');
    priv.type = 'button';
    priv.appendChild(F.icon(F.Privacy.get() ? 'eye' : 'eye-off', null, '1.75', 18));
    priv.onclick = e => { e.stopPropagation(); F.Privacy.toggle(); };
    tools.appendChild(priv);
    /* <=640px: CSS hides the 3-way seg and shows this single cycle button.
       Inserted right after the privacy eye, before the theme-settings gear. */
    F.mountModeCycle(tools);
    /* Sync title / aria / icon to the persisted state now that the button
       exists (boot's init() runs before the header is built). */
    F.Privacy.apply();

    // theme settings (precision sliders — never the native System gear)
    const pal = F.el('button', 'fl-icon-btn fl-palette-btn', '');
    pal.type = 'button'; pal.title = F._('主题设置'); pal.setAttribute('aria-label', F._('主题设置'));
    pal.appendChild(F.icon('precision-sliders', null, '1.75', 18)); pal.onclick = e => { e.stopPropagation(); F.toggleThemePanel(pal); };
    tools.appendChild(pal);

    // 3-segment mode switch
    const seg = F.el('div', 'fl-mode-seg');
    seg.title = F._('外观模式');
    const modes = [['auto', 'auto', F._('自动跟随系统')], ['light', 'sun', F._('日间')], ['dark', 'moon', F._('夜间')]];
    modes.forEach(([v, ico, title]) => {
      const b = F.el('button', 'fl-mode-btn' + (F.themeState.mode === v ? ' is-active' : ''), '');
      b.type = 'button'; b.dataset.mode = v; b.title = F._('外观模式'); b.setAttribute('aria-label', title);
      b.appendChild(F.icon(ico));
      b.onclick = () => {
        F.setMode(v);
        F.$$('.fl-mode-btn', seg).forEach(x => x.classList.toggle('is-active', x.dataset.mode === v));
      };
      seg.appendChild(b);
    });
    tools.appendChild(seg);

    const logout = F.el('button', 'fl-icon-btn', ''); logout.type = 'button'; logout.title = F._('退出');
    logout.appendChild(F.icon('logout')); logout.onclick = () => F.toast(F._('演示模式：退出已忽略'));
    tools.appendChild(logout);
    h.appendChild(tools);
    return h;
  }

  /* ---- Visibility-aware poll scheduler (v3.9.167) ----------------------
   * ONE interval handle, ONE in-flight pull.  Re-arming always clears the
   * previous timer first, so rapid tab switches can never stack duplicate
   * request queues.  Background tabs suspend all polling entirely (no
   * high-frequency ubus/rpcd work on an idle router); the instant a tab is
   * foregrounded we do one full pull, then restore the normal cadence.  When
   * F.Health reports the upstream down, the cadence drops to a 3s reconnect
   * probe until a reply arrives. */
  const Scheduler = (function () {
    let timer = null;       // the single interval handle
    let inFlight = false;   // guard against overlapping data pulls
    let suspended = false;  // background / hidden pause
    let online = true;      // mirrors F.Health.online
    let getTick = null;     // () => adapter.tick()
    let blurTimer = null;   // debounce transient focus loss
    let bound = false;

    function clearTimer() {
      if (timer !== null) { clearInterval(timer); timer = null; }
    }
    function interval() {
      if (!online) return 3000;                     // reconnect probe cadence
      return (F.Settings && F.Settings.refreshMs) ? F.Settings.refreshMs() : 1000;
    }
    function pull() {
      if (suspended || inFlight || !getTick) return;
      inFlight = true;
      let p;
      try { p = getTick(); } catch (e) { inFlight = false; return; }
      if (p && typeof p.then === 'function') {
        p.then(function () { inFlight = false; }, function () { inFlight = false; });
      } else inFlight = false;
    }
    function arm() {
      clearTimer();
      if (suspended || !getTick) return;
      timer = setInterval(pull, interval());
    }
    function resume() {
      suspended = false;
      clearTimer();
      pull();   // instant full refresh on the very first foreground frame
      arm();    // then restore the configured cadence
    }
    function suspend() {
      suspended = true;
      clearTimer();       // stop ALL high-frequency timers immediately
    }
    function reconfigure() {
      if (!suspended) arm();
    }
    function bind() {
      if (bound) return;
      bound = true;
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) suspend(); else resume();
      });
      /* Focus/blur are auxiliary signals (some mobile webviews don't fire
         visibilitychange on lock).  A short debounce avoids thrashing the
         timer on a transient focus loss such as the address bar. */
      window.addEventListener('focus', function () {
        if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
        if (!document.hidden && suspended) resume();
      });
      window.addEventListener('blur', function () {
        if (blurTimer) clearTimeout(blurTimer);
        blurTimer = setTimeout(function () {
          blurTimer = null;
          if (document.hidden || (document.hasFocus && !document.hasFocus())) suspend();
        }, 200);
      });
      document.addEventListener('flux:health', function (e) {
        const was = online;
        online = !!e.detail.online;
        if (was !== online) {
          clearTimer();
          if (online) pull();     // reconnected -> one immediate full refresh
          if (!suspended) arm();
        }
      });
      document.addEventListener('flux:refreshchange', reconfigure);
    }
    return {
      start: function (tickFn) {
        bind();
        getTick = tickFn;
        suspended = (document.hidden === true);
        resume();
      },
      resume: resume,
      suspend: suspend,
      reconfigure: reconfigure,
      get suspended() { return suspended; }
    };
  })();
  F.Poller = Scheduler;

  F.toast = function (msg) {
    let t = F.$('.fl-toast');
    if (!t) { t = F.el('div', 'fl-toast'); document.body.appendChild(t); }
    t.textContent = msg; t.classList.add('is-show');
    clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('is-show'), 2200);
  };

  F.copy = function (text, msg, sourceEl) {
    if (F.Privacy && F.Privacy.isLocked(sourceEl)) {
      F.toast(F._('隐私模式下已禁用复制 · 请先显示明文'));
      return false;
    }
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
    else {
      const ta = F.el('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) {} ta.remove();
    }
    F.toast(msg || F._('已复制到剪贴板'));
  };

  /* Mount the telemetry cards into an arbitrary container.  Used both by the
     standalone SPA boot() and by the LuCI theme's dashboard page, so the
     exact same cards render in both contexts. */
  F.mountDashboard = async function (mount) {
    await F.initData();

    /* Router-side client identity (/etc/config/flux) is authoritative.  Before
       the first render: push any legacy localStorage profiles up once, then
       pull the router map back into localStorage (UCI wins) so a fresh browser
       recovers every custom alias/icon.  Both are best-effort and degrade to
       the local cache on mock / offline boxes. */
    if (F.Profiles) {
      if (typeof F.Profiles.migrateLocalToServer === 'function') {
        try { await F.Profiles.migrateLocalToServer(); } catch (e) {}
      }
      if (typeof F.Profiles.syncFromServer === 'function') {
        try { await F.Profiles.syncFromServer(); } catch (e) {}
      }
    }

    mount.innerHTML = '';
    /* The dashboard root is the single scope where 10-settings.js writes the
       custom font tokens; tag it here for standalone / preview boots too. */
    mount.id = 'flux-dashboard';

    F.initTopbar(mount);
    /* Topbar notification bell reads the same snapshot and refreshes on
       flux:tick / flux:health; no element is added to the dashboard flow. */
    if (F.HealthAlerts) F.HealthAlerts.mount(mount);

    /* v3.9.115 — the five work modules live inside ONE continuous instrument
       panel.  The wrapper owns the 12px outer radius, the 1px hairline frame
       and overflow:hidden; the two inner grid blocks only supply the rows. */
    const core = F.el('div', 'fl-dashboard-core');

    const mid = F.el('div', 'fl-grid-block');
    F.initTelemetry(mid);
    core.appendChild(mid);

    const bottom = F.el('div', 'fl-grid-block fl-grid-bottom');
    /* Physical ports + system load first, clients full-width below. */
    F.initHardware(bottom);
    F.initClients(bottom);
    core.appendChild(bottom);

    mount.appendChild(core);

    F.renderTop();
    F.renderClients();
    /* Scope the font tokens now that #flux-dashboard exists (standalone boot). */
    if (F.Settings && typeof F.Settings.apply === 'function') F.Settings.apply();

    /* Live refresh via the visibility-aware scheduler.  The interval comes
       from Theme Settings (1s / 2s / 5s) and drops to a 3s reconnect probe
       while F.Health is down.  F.restartTicker stays as a compatibility alias
       for external callers (settings drawer). */
    F.restartTicker = () => Scheduler.reconfigure();
    Scheduler.start(() => {
      const ad = F.data();
      return ad && ad.tick ? ad.tick() : null;
    });
  };

  F.mountStandalone = async function (root) {
    await F.initData();
    root.innerHTML = '';

    const shell = F.el('div', 'fl-shell');
    shell.appendChild(sidebar());
    const main = F.el('div', 'fl-main');
    main.appendChild(header());
    const content = F.el('main', 'fl-content main-content');
    main.appendChild(content);
    shell.appendChild(main);
    root.appendChild(shell);

    await F.mountDashboard(content);
  };

  async function boot() {
    F.initTheme();
    F.Privacy.init();

    /* LuCI theme mode: header.ut already renders the .fl-shell skeleton and
       flux-menu.js fills the sidebar / header from the LuCI menu tree.  Only
       the theme engine runs here; the dashboard cards are mounted on demand
       by flux-menu.js on the dashboard page. */
    if (document.documentElement.getAttribute('data-flux-luci') === '1')
      return;

    const root = F.$('#flux-app');
    if (root) await F.mountStandalone(root);
    /* Header is now in the document tree — sync privacy button state. */
    F.Privacy.apply();
  }

  document.addEventListener('DOMContentLoaded', boot);
})(window.Flux);

