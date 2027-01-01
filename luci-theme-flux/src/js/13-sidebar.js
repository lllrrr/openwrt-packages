/* luci-theme-flux — shared sidebar enhancements
 * Pure UX layer: persisted accordion open state and unique active highlight.
 * It NEVER changes menu items or their URLs — both the standalone preview
 * (09-app.js) and the real LuCI shell (flux-menu.js) feed their own menu
 * tree into these helpers.
 */
(function (F) {
  'use strict';

  /* ---- persisted state ------------------------------------------------- */
  var KEY_OPEN = 'flux.nav.openGroup';

  /* One-time cleanup of the removed quick-pin list from earlier builds. */
  try { localStorage.removeItem('flux.nav.pinned'); } catch (e) {}

  /* null = never chosen yet (first visit), '' = explicitly collapsed all */
  function getOpen() {
    try { return localStorage.getItem(KEY_OPEN); } catch (e) { return null; }
  }
  function setOpen(name) {
    try { localStorage.setItem(KEY_OPEN, String(name || '')); } catch (e) {}
  }

  /* ---- unique active highlight -----------------------------------------
     Exactly ONE link in the whole sidebar may carry .is-active: the current
     page, resolved by the longest matching route. */
  function resolveActive(paths, dp) {
    var best = null, bestScore = -1;
    paths.forEach(function (p) {
      if (!p || !p.path) return;
      var exact = dp === p.path;
      var prefix = !exact && dp.indexOf(p.path + '/') === 0;
      if (!exact && !prefix) return;
      var sc = p.path.length * 2 + (exact ? 1 : 0);
      if (sc > bestScore) { bestScore = sc; best = p; }
    });
    return best;
  }

  function applyUniqueActive(paths, dp) {
    paths = (paths || []).filter(function (p) {
      return p && p.el && p.el.isConnected !== false;
    });
    var active = resolveActive(paths, dp);
    var activePath = active ? active.path : null;
    paths.forEach(function (p) {
      if (!p || !p.el) return;
      var on = !!(active && p.el === active.el);
      p.el.classList.toggle('is-active', on);
      if (on) p.el.setAttribute('data-current', '1');
      else p.el.removeAttribute('data-current');
      p.el.removeAttribute('aria-current');
    });
    return activePath;
  }

  F.Sidebar = {
    getOpen: getOpen,
    setOpen: setOpen,
    resolveActive: resolveActive,
    applyUniqueActive: applyUniqueActive
  };
})(window.Flux);
