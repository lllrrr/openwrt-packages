/* luci-theme-flux — mobile navigation drawer
   ------------------------------------------------------------
   Injects a hamburger toggle + tap-to-dismiss backdrop for both render
   paths (LuCI header.ut shell and standalone flux-app shell), and drives
   the <body class="fl-nav-open"> state consumed by 07-mobile.css.

   Idempotent + MutationObserver based: the LuCI header is server-rendered
   while the standalone header is built asynchronously by 09-app.js, so we
   wait for .fl-header / .fl-sidebar to appear rather than assuming timing. */
(function (F) {
  'use strict';

  /* v3.9.143 — align the JS drawer gate with the CSS breakpoint (768px). */
  var MOBILE_MAX = 768;
  var initialized = false;
  var headerEl = null;
  var sidebarEl = null;
  var backdrop = null;
  var toggleBtn = null;

  function isMobile() {
    return window.innerWidth <= MOBILE_MAX;
  }

  function setOpen(open) {
    if (!open) {
      document.body.classList.remove('fl-nav-open');
      if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    /* Never open on desktop: the rail is permanently visible there. */
    if (!isMobile()) return;
    document.body.classList.add('fl-nav-open');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
  }

  function close() { setOpen(false); }

  function build() {
    headerEl = document.querySelector('.fl-header, .fl-topbar');
    sidebarEl = document.querySelector('.fl-sidebar');
    if (!headerEl || !sidebarEl) return false;
    if (initialized) return true;

    /* Hamburger button, prepended so it always sits at the far left. */
    toggleBtn = F.el('button', 'fl-icon-btn fl-nav-toggle', '');
    toggleBtn.type = 'button';
    toggleBtn.title = F._('打开菜单 / Menu');
    toggleBtn.setAttribute('aria-label', F._('打开菜单'));
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.setAttribute('aria-controls', sidebarEl.id || 'fl-sidebar');
    if (sidebarEl.id) toggleBtn.setAttribute('aria-controls', sidebarEl.id);
    if (F.icon) toggleBtn.appendChild(F.icon('menu', null, '1.9', 20));
    else toggleBtn.textContent = '\u2261';
    toggleBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = document.body.classList.contains('fl-nav-open');
      setOpen(!open);
    });
    headerEl.insertBefore(toggleBtn, headerEl.firstChild);

    /* Backdrop lives in the shell so it covers the whole viewport. */
    backdrop = F.el('div', 'fl-nav-backdrop');
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.addEventListener('click', close);
    var shell = document.querySelector('.fl-shell') || document.body;
    shell.appendChild(backdrop);

    /* Tapping any nav link dismisses the drawer, enabling a clean
       navigate-then-hide flow on touch devices. */
    sidebarEl.addEventListener('click', function (e) {
      var link = e.target && e.target.closest && e.target.closest('a, .fl-nav-item, .fl-nav-group');
      if (link) close();
    });

    /* Escape and viewport growth back to desktop both dismiss. */
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') close();
    });
    var wasMobile = isMobile();
    window.addEventListener('resize', function () {
      var now = isMobile();
      if (!now) close();
      /* Crossing the 768px breakpoint changes the KPI strip (compact 4-card
         on phones vs full saved layout on desktop).  render() short-circuits
         via layoutKey, so this is cheap even on a drag-resize. */
      if (now !== wasMobile) {
        wasMobile = now;
        if (F.renderTop) F.renderTop();
      }
    }, { passive: true });

    /* Public hooks, handy for other modules / debugging. */
    F.openMobileNav = function () { setOpen(true); };
    F.closeMobileNav = close;

    initialized = true;
    return true;
  }

  function start() {
    if (build()) return;
    var tries = 0;
    var observer = new MutationObserver(function () {
      if (build() || ++tries > 200) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    /* Belt and suspenders: a short polling fallback for slow shells. */
    var timer = setInterval(function () {
      if (build() || ++tries > 200) clearInterval(timer);
    }, 100);
  }

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', start);
  else
    start();
})(window.Flux);
