/* ============================================================
   luci-theme-flux — LuCI shell driver (v2)
   Plain script (loaded with defer).  Fills the flux .fl-* shell from the
   real LuCI menu tree and mounts the flux telemetry cards on 仪表盘.
   No external theme runtime and no iframe: the whole backend IS Flux.
   ============================================================ */
(function () {
  'use strict';

  var F = window.Flux;

  /* Category-level icons (kept as a fallback only). Menu items now resolve
     their own distinct icon via ITEM_ICON so no two siblings look alike. */
  var CAT_ICON = {
    dashboard: 'grid',      status: 'activity',   system: 'sliders',
    services: 'rocket',     network: 'network',   vpn: 'lock',
    storage: 'hard-drive',  nas: 'hard-drive',    firewall: 'shield',
    control: 'clock',       admin: 'key-round',   wireless: 'wifi'
  };

  /* Per-item semantic icons, keyed by the real LuCI route name (ch.name).
     Mapped from the live menu tree so every item in a group is unique. */
  var ITEM_ICON = {
    /* dashboard (leaf) */
    dashboard: 'grid',
    /* 状态 */
    overview: 'activity', routesj: 'route', nftables: 'shield',
    logs: 'file-text', processes: 'cpu', realtime: 'line-chart',
    /* 系统 */
    system: 'sliders', admin: 'key-round', 'package-manager': 'package',
    startup: 'play-circle', crontab: 'clock', mounts: 'hard-drive',
    diskman: 'server', flash: 'refresh', reboot: 'power',
    'quickfile-go': 'folder',
    autoupdate: 'cloud-upload', ttyd: 'terminal',
    /* 服务 */
    openclash: 'waypoints', passwall2: 'shield', homeproxy: 'home',
    mosdns: 'filter', subconverter: 'list',
    wechatpush: 'message', unblockneteasemusic: 'music', ddns: 'globe',
    boxadb: 'box', airconnect: 'cast',
    /* 存储 */
    usb_printer: 'printer', vsftpd: 'folder',
    /* VPN */
    zerotier: 'network', 'openvpn-server': 'shield', openvpn: 'key-round',
    /* 管控 */
    timecontrol: 'clock', wol: 'power', oaf: 'shield',
    /* 网络 */
    network: 'network', routes: 'route', dhcp: 'server', dns: 'globe',
    diagnostics: 'activity', firewall: 'shield', '3cat': 'shuffle', upnp: 'unplug'
  };

  /* Menu glyphs use a lighter 1.5px stroke (Lucide style); generic icons
     elsewhere keep F.icon's 1.8px default. */
  function menuIcon(name, cls) {
    try { return F.icon(name, cls || null, '1.5') || F.icon('grid', cls || null, '1.5'); }
    catch (e) { return document.createTextNode(''); }
  }

  function icon(name) {
    try { return F.icon(name) || F.icon('grid'); }
    catch (e) { return document.createTextNode(''); }
  }

  function itemIcon(cat, name) {
    return ITEM_ICON[name] || CAT_ICON[cat] || 'grid';
  }

  function el(tag, cls, text) { return F.el(tag, cls, text); }

  function add(parent, nodes) {
    nodes.forEach(function (n) { parent.appendChild(n); });
    return parent;
  }

  /* ---- sidebar scroll memory -------------------------------------------
     The sidebar is the only scrolling element (#fl-sidebar). Its scrollTop
     is persisted per tab so navigating to a bottom plugin page does not
     snap the menu back to the top. On a cold entry (no saved offset) the
     active item is centred as a fallback. */
  var SCROLL_KEY = 'flux_sidebar_scroll_top';
  var scrollRaf = 0;
  var restoringScroll = false;

  function sidebarEl() {
    return document.getElementById('fl-sidebar') || document.querySelector('.fl-sidebar');
  }
  function saveSidebarScroll(el) {
    try { sessionStorage.setItem(SCROLL_KEY, String(Math.round(el.scrollTop))); } catch (e) {}
  }
  function bindSidebarScroll(el) {
    if (!el || el.getAttribute('data-flux-scroll-bound') === '1') return;
    el.setAttribute('data-flux-scroll-bound', '1');
    el.addEventListener('scroll', function () {
      if (restoringScroll || scrollRaf) return;
      scrollRaf = requestAnimationFrame(function () {
        scrollRaf = 0;
        saveSidebarScroll(el);
      });
    }, { passive: true });
  }
  function activeNavItem() {
    return document.querySelector('#fl-nav .fl-nav-item.is-active, #fl-nav .fl-nav-item.active, #fl-nav .fl-nav-item.selected');
  }
  function ensureActiveVisible(el) {
    var active = activeNavItem();
    if (!active) return;
    var box = el.getBoundingClientRect();
    var a = active.getBoundingClientRect();
    var pad = 8;
    if (a.top < box.top + pad || a.bottom > box.bottom - pad) {
      active.scrollIntoView({ block: 'center', behavior: 'auto' });
      saveSidebarScroll(el);
    }
  }
  function restoreSidebarScroll() {
    var el = sidebarEl();
    if (!el) return;
    bindSidebarScroll(el);
    /* Never let a smooth scroll animation reveal the restore jump. */
    el.style.scrollBehavior = 'auto';
    restoringScroll = true;

    var saved = 0;
    try { saved = parseInt(sessionStorage.getItem(SCROLL_KEY), 10) || 0; } catch (e) {}
    var max = Math.max(0, el.scrollHeight - el.clientHeight);
    if (saved > 0) el.scrollTop = Math.min(saved, max);
    ensureActiveVisible(el);

    /* Two frames: let our own scroll event fire and be ignored first. */
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        restoringScroll = false;
        saveSidebarScroll(el);
      });
    });
  }

  /* Wait until LuCI's runtime (L) exists, then load the menu tree. */
  /* v3.9.161 — third-party plugin page isolation.  OpenClash / PassWall /
     SSR Plus+ / Docker / iStore render dense, self-styled panels.  Tag those
     pages so flux-luci.css can step back and let the plugin's own CSS win —
     no double sidebars, no doubled scrollbars, no theme table/button bleed.
     Detection is route-based (data-page + dispatchpath) and never throws. */
  function tagPluginPage() {
    try {
      var page = (document.body.getAttribute('data-page') || '').toLowerCase();
      var dp = '';
      if (window.L && L.env && L.env.dispatchpath)
        dp = L.env.dispatchpath.join('/').toLowerCase();
      var hay = page + ' ' + dp;
      var PLUGINS = [
        'openclash', 'passwall', 'ssrplus', 'shadowsocksr', 'docker',
        'dockerman', 'istore', 'alist', 'homeproxy', 'nikki', 'mihomo',
        'clash', 'lucky', 'tailscale', 'easytier'
      ];
      var hit = PLUGINS.some(function (k) { return hay.indexOf(k) >= 0; });
      document.body.classList.toggle('fl-plugin-page', hit);
      if (hit) document.body.setAttribute('data-flux-plugin', '1');
    } catch (e) {}
  }

  function whenReady() {
    if (!window.L || !L.require || !F || !F.icon) {
      setTimeout(whenReady, 40);
      return;
    }
    tagPluginPage();
    L.require('ui').then(function (ui) {
      ui.menu.load().then(function (tree) {
        try { render(ui, tree); }
        catch (e) { console.warn('[flux] shell render failed', e); }
      });
    }).catch(function (e) { console.warn('[flux] ui unavailable', e); });
  }

  function render(ui, tree) {
    var roots = ui.menu.getChildren(tree);
    var reqRoot = L.env.requestpath.length ? L.env.requestpath[0] : null;
    var root = roots.filter(function (c) { return c.name === reqRoot; })[0] || roots[0];
    if (!root) return;

    var dp = L.env.dispatchpath.join('/');
    var cats = ui.menu.getChildren(root).filter(function (cat) {
      /* Logout lives in the top bar only — never render it in the sidebar. */
      var t = _(cat.title);
      return cat.name !== 'logout' && !/^(退出|登出|logout|log\s*out)$/i.test(t);
    }).map(function (cat) {
      return {
        name: cat.name,
        title: _(cat.title),
        path: root.name + '/' + cat.name,
        url: L.url(root.name, cat.name),
        children: ui.menu.getChildren(cat).map(function (ch) {
          return {
            name: ch.name,
            title: _(ch.title),
            path: root.name + '/' + cat.name + '/' + ch.name,
            url: L.url(root.name, cat.name, ch.name)
          };
        })
      };
    });

    /* v3.9.75 — Backfill the standalone dashboard entry when LuCI's cached
       menu tree does not include the admin/dashboard node (e.g. a tab that
       was opened before menu.d was installed, or a stale session). The route
       is registered server-side; this only guarantees the sidebar shortcut
       is always present even on routers with a stale cached menu tree. */
    if (!cats.some(function (c) { return c.name === 'dashboard'; })) {
      cats.unshift({
        name: 'dashboard',
        title: F._('仪表盘'),
        path: root.name + '/dashboard',
        url: L.url(root.name, 'dashboard'),
        children: []
      });
    }

    renderBrand(root.name);
    renderNav(cats, dp);
    renderCrumbs(cats, dp);
    renderTools(root.name);
    renderTabs(ui, tree, root.name);
    setupDashboard(dp, root.name);
  }

  function renderBrand(rootName) {
    /* Whole brand row (logo + hostname + firmware pill) is a dashboard
       shortcut.  Templates already emit an <a>; this also repairs stale
       cached templates that still ship the old <div> markup. */
    var brand = document.querySelector('.fl-topbar-brand');
    if (brand) {
      var dashboardUrl = (window.L && L.url) ? L.url(rootName, 'dashboard') : null;
      if (brand.tagName.toLowerCase() !== 'a') {
        var link = document.createElement('a');
        link.className = brand.className;
        link.id = brand.id;
        link.title = 'Dashboard';
        link.setAttribute('aria-label', 'Dashboard');
        if (dashboardUrl) link.href = dashboardUrl;
        while (brand.firstChild) link.appendChild(brand.firstChild);
        brand.parentNode.replaceChild(link, brand);
        brand = link;
      } else if (dashboardUrl) {
        brand.href = dashboardUrl;
        if (!brand.getAttribute('title')) brand.title = 'Dashboard';
        if (!brand.getAttribute('aria-label')) brand.setAttribute('aria-label', 'Dashboard');
      }
    }

    var logo = document.getElementById('fl-brand-logo');
    /* v3.8.2 — unified dual-colour "F" brand mark.  Inline SVG binds
       var(--theme-*) so preset / picker changes recolour it with zero delay. */
    if (logo && F.brandEl) {
      logo.innerHTML = '';
      logo.appendChild(F.brandEl('fl-brand-mark'));
    } else if (logo && !logo.firstChild) logo.appendChild(icon('logo'));

    var pill = document.getElementById('fl-brand-ver');
    if (pill) {
      var modelText = pill.getAttribute('data-model') || pill.textContent.trim() || 'OpenWrt';
      /* Keep the badge compact: hardware model only — drop any duplicated
         firmware version suffix (status band already shows it) and build
         suffixes like -SNAPSHOT / -rc1. */
      modelText = modelText.replace(/\s*·\s*v[0-9A-Za-z._-]+\s*$/, '');
      modelText = modelText.replace(/-(?:SNAPSHOT|rc\d+)\b.*$/i, '');
      pill.textContent = '';
      pill.appendChild(icon('activity', 'fl-ico-sm'));
      pill.appendChild(el('span', '', modelText));
    }

    /* Sidebar footer theme entry removed.  The top-bar precision-sliders
       button is now the only Theme Settings trigger; hide the empty footer
       so it cannot leave a stray separator or reserved gap. */
    var foot = document.getElementById('fl-sidebar-foot');
    if (foot) { foot.innerHTML = ''; foot.style.display = 'none'; }
  }

  function isActive(dp, path) {
    return dp === path || dp.indexOf(path + '/') === 0;
  }

  /* ---- accordion --------------------------------------------------------
     Uses F.Sidebar (shared with the preview) for persisted open state and
     unique active highlighting.  Menu items and their urls come straight
     from ui.menu.load and are never rewritten. */
  function renderNav(cats, dp) {
    var nav = document.getElementById('fl-nav');
    if (!nav) return;
    nav.innerHTML = '';

    var S = F.Sidebar || null;
    var flat = [];    // [{ name, title, path, url, catName, groupTitle }]
    var groups = [];  // [{ name, head, wrap }]
    var links = [];   // [{ el, path }]

    function registerLink(a, path) {
      links.push({ el: a, path: path });
      a.setAttribute('data-route', path);
    }

    function applyActive() {
      if (S && S.applyUniqueActive) S.applyUniqueActive(links, dp);
      else links.forEach(function (l) { l.el.classList.toggle('is-active', l.path === dp); });
    }

    cats.forEach(function (cat) {
      /* A leaf category (e.g. 仪表盘 = admin/dashboard) has no children:
         render it as a directly clickable nav item instead of an empty group. */
      if (!cat.children.length) {
        var info = { name: cat.name, title: cat.title, path: cat.path, url: cat.url, catName: cat.name, groupTitle: '' };
        flat.push(info);
        var sole = el('a', 'fl-nav-item', '');
        sole.href = cat.url;
        sole.appendChild(menuIcon(itemIcon(cat.name, cat.name)));
        sole.appendChild(el('span', '', cat.title));
        registerLink(sole, info.path);
        nav.appendChild(sole);
        return;
      }

      var head = el('button', 'fl-nav-group', '');
      head.type = 'button';
      head.setAttribute('data-group', cat.name);
      head.appendChild(menuIcon(CAT_ICON[cat.name] || 'grid', 'fl-nav-group-ico'));
      head.appendChild(el('span', 'fl-nav-group-label', cat.title));
      head.appendChild(menuIcon('chevron-down', 'fl-nav-caret'));
      head.setAttribute('aria-expanded', 'false');

      var wrap = el('div', 'fl-nav-group-wrap');
      var items = el('div', 'fl-nav-group-items');
      cat.children.forEach(function (ch) {
        var cinfo = {
          name: ch.name, title: ch.title, path: ch.path, url: ch.url,
          catName: cat.name, groupTitle: cat.title
        };
        flat.push(cinfo);
        var a = el('a', 'fl-nav-item', '');
        a.href = ch.url;
        a.appendChild(menuIcon(itemIcon(cat.name, ch.name)));
        a.appendChild(el('span', '', ch.title));
        registerLink(a, cinfo.path);
        items.appendChild(a);
      });
      wrap.appendChild(items);
      nav.appendChild(head);
      nav.appendChild(wrap);
      groups.push({ name: cat.name, head: head, wrap: wrap });
    });

    /* Exactly one group open at a time.  Current page's group wins on entry;
       otherwise the persisted choice is restored ('' = all collapsed). */
    var activeCat = null;
    if (S && S.resolveActive) {
      var hit = S.resolveActive(flat.map(function (x) { return { path: x.path }; }), dp);
      if (hit) {
        var match = flat.filter(function (x) { return x.path === hit.path; })[0];
        /* Leaf categories (dashboard) have no group of their own. */
        if (match && groups.some(function (g) { return g.name === match.catName; }))
          activeCat = match.catName;
      }
    }
    var saved = S ? S.getOpen() : null;
    var openName = activeCat || (saved != null ? saved : (groups[0] ? groups[0].name : null));

    function setGroupOpen(name) {
      openName = name || null;
      groups.forEach(function (g) {
        var collapsed = g.name !== openName;
        g.head.classList.toggle('is-collapsed', collapsed);
        g.head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        g.wrap.classList.toggle('is-collapsed', collapsed);
      });
      if (S && S.setOpen) S.setOpen(openName || '');
    }
    groups.forEach(function (g) {
      g.head.addEventListener('click', function (e) {
        e.preventDefault();
        var rail = sidebarEl();
        var before = rail ? rail.scrollTop : 0;
        setGroupOpen(openName === g.name ? null : g.name);
        if (rail) { rail.scrollTop = before; saveSidebarScroll(rail); }
      });
    });
    setGroupOpen(openName);

    applyActive();

    /* Defensive: no placeholder anchor may scroll the document to top. */
    if (nav.getAttribute('data-flux-anchor-guard') !== '1') {
      nav.setAttribute('data-flux-anchor-guard', '1');
      nav.addEventListener('click', function (e) {
        var a = e.target && e.target.closest ? e.target.closest('a[href="#"], a[href=""]') : null;
        if (a) e.preventDefault();
      });
    }

    /* Restore immediately after the menu exists, before first paint. */
    restoreSidebarScroll();
  }

  function renderCrumbs(cats, dp) {
    var crumbs = document.getElementById('fl-crumbs');
    if (!crumbs) return;
    var parts = dp.split('/');
    var cat = cats.filter(function (c) { return c.name === parts[1]; })[0];
    var page = cat && cat.children.filter(function (c) { return c.name === parts[2]; })[0];
    /* The dashboard keeps its original compact crumb; every sub-page gets
       the telemetry header treatment (slash separator + route badge). */
    var isDash = document.body.getAttribute('data-page') === 'admin-dashboard';
    crumbs.innerHTML = '';
    add(crumbs, [
      el('span', '', cat ? cat.title : (parts[1] || '')),
      el('span', 'fl-crumb-sep', isDash ? '›' : '/'),
      el('strong', '', page ? page.title : (parts[2] || _('Overview')))
    ]);
    if (!isDash) {
      var route = parts.slice(1).filter(Boolean).map(function (s) {
        return s.toUpperCase();
      }).join(' / ');
      crumbs.appendChild(el('span', 'fl-page-badge', route));
    }
  }

  function renderTools(rootName) {
    var tools = document.getElementById('fl-header-tools');
    if (!tools || !(F.toggleSettings || F.toggleThemePanel)) return;
    tools.innerHTML = '';

    /* v3.9.155 — privacy mode: one-tap redaction of IP / MAC on screen share.
       Placed left of the theme settings button, same chrome as any icon btn.
       F.Privacy lives in flux.js and is always present on this page. */
    if (F.Privacy) {
      var priv = el('button', 'fl-icon-btn fl-privacy-btn', '');
      priv.type = 'button';
      priv.appendChild(F.icon(F.Privacy.get() ? 'eye' : 'eye-off', null, '1.75', 18));
      priv.onclick = function (e) { e.stopPropagation(); F.Privacy.toggle(); };
      tools.appendChild(priv);
      F.Privacy.init(); // sync title / aria-pressed / root class onto this button
    }

    /* <=640px: CSS hides the 3-way seg and shows this single cycle button.
       Sits between the privacy eye and the theme-settings gear. */
    if (F.mountModeCycle) F.mountModeCycle(tools);

    /* theme settings (precision sliders, not the native System gear) */
    var pal = el('button', 'fl-icon-btn fl-palette-btn', '');
    pal.type = 'button';
    pal.title = F._('主题设置');
    pal.setAttribute('aria-label', F._('主题设置'));
    pal.appendChild(F.icon('precision-sliders', null, '1.75', 18));
    pal.onclick = function (e) {
      e.stopPropagation();
      if (F.toggleSettings) F.toggleSettings(pal);
      else F.toggleThemePanel(pal);
    };
    tools.appendChild(pal);

    /* auto / light / dark */
    var seg = el('div', 'fl-mode-seg');
    seg.title = F._('外观模式');
    [['auto', 'auto', '自动跟随系统'], ['light', 'sun', '日间'], ['dark', 'moon', '夜间']].forEach(function (m) {
      var b = el('button', 'fl-mode-btn' + (F.themeState.mode === m[0] ? ' is-active' : ''), '');
      b.type = 'button';
      b.dataset.mode = m[0];
      b.title = F._('外观模式');
      b.setAttribute('aria-label', F._(m[2]));
      b.appendChild(icon(m[1]));
      b.onclick = function () {
        F.setMode(m[0]);
        F.$$('.fl-mode-btn', seg).forEach(function (x) {
          x.classList.toggle('is-active', x.dataset.mode === m[0]);
        });
      };
      seg.appendChild(b);
    });
    tools.appendChild(seg);

    /* logout */
    var lo = el('a', 'fl-icon-btn', '');
    lo.href = L.url(rootName, 'logout');
    lo.title = '退出';
    lo.setAttribute('aria-label', '退出');
    lo.appendChild(icon('logout'));
    tools.appendChild(lo);

    /* Notification bell: singleton inserted between the mode switch and
       logout on every LuCI page; badge count comes from F.HealthAlerts. */
    if (F.HealthAlerts && F.HealthAlerts.attachToTools)
      F.HealthAlerts.attachToTools(tools);
  }

  /* Third-level pages keep LuCI's segmented tab bar. */
  function renderTabs(ui, tree, rootName) {
    var container = document.getElementById('tabmenu');
    var dpa = L.env.dispatchpath;
    if (!container || dpa.length < 3) return;

    var node = tree, url = '';
    for (var i = 0; i < 3 && node; i++) {
      node = node.children[dpa[i]];
      url += (url ? '/' : '') + dpa[i];
    }
    if (!node) return;
    var children = ui.menu.getChildren(node);
    if (!children.length) return;

    var ul = el('ul', 'tabs');
    children.forEach(function (ch) {
      var li = el('li', 'tabmenu-item-' + ch.name + (dpa[3] === ch.name ? ' active' : ''));
      var a = el('a', '', _(ch.title));
      a.href = L.url(url, ch.name);
      li.appendChild(a);
      ul.appendChild(li);
    });
    container.appendChild(ul);
    container.style.display = '';
  }

  /* The dashboard renders the real flux telemetry cards instead of LuCI's
     view; every other page shows the normal LuCI view inside the flux shell. */
  function setupDashboard(dp, rootName) {
    var dash = document.getElementById('flux-dashboard');
    if (!dash) return;
    var view = document.getElementById('view');
    /* v3.9.74 — the dashboard is now a dedicated route (admin/dashboard,
       registered via /usr/share/luci/menu.d/luci-theme-flux.json).  The
       native LuCI overview (admin/status/overview) is left untouched so
       Status › Overview keeps showing its real content on every router,
       on every router. */
    var isDash = (dp === 'admin/dashboard' || dp === rootName + '/dashboard');

    if (!isDash) {
      dash.style.display = 'none';
      if (view) view.style.display = '';
      return;
    }

    if (view) view.style.display = 'none';
    dash.style.display = 'block';
    if (typeof F.mountDashboard === 'function') {
      F.mountDashboard(dash).catch(function (e) {
        console.warn('[flux] dashboard data failed', e);
      });
    }
  }

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', whenReady);
  else
    whenReady();
})();
