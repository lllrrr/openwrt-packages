/* luci-theme-flux — manual access-medium override (UCI-backed)
 * ------------------------------------------------------------
 * The 1.2.5 automatic access-medium heuristic stays untouched as
 * `F.isWirelessClient(c)`.  This module layers an optional per-MAC override
 * on top of it, persisted in /etc/config/flux `config client_alias` sections
 * (option medium = wired|wifi) via the existing /cgi-bin/flux-client bridge.
 *
 *   autoMedium     = F.isWirelessClient(c) ? 'wifi' : 'wired'
 *   override       = map[normMac(c.mac)] || null      (only 'wired'|'wifi')
 *   effectiveMedium= override ?? autoMedium
 *
 * The map is loaded ONCE from the existing `flux-client` `get` response at
 * dashboard init (the same request that recovers aliases/icons), so there is
 * zero extra polling and no high-cost brctl / fdb / docker command.  After a
 * successful save the in-memory map is patched locally and a single
 * `flux:mediumchange` event re-renders the client list and top KPI cards. */
(function (F) {
  'use strict';

  const VALID = { wired: true, wifi: true };
  const EVENT = 'flux:mediumchange';
  let map = Object.create(null);

  /* Canonical key: lowercase, trimmed, colon-separated aa:bb:cc:dd:ee:ff.
     Accepts uppercase, dash-separated or bare 12-hex input; rejects anything
     else so Docker containers / MAC-less virtual entries can never be keyed. */
  function normMac(raw) {
    const hex = String(raw == null ? '' : raw)
      .trim().toLowerCase().replace(/[^0-9a-f]/g, '');
    if (hex.length !== 12) return '';
    return hex.match(/../g).join(':');
  }

  function override(c) {
    const m = normMac(c && (c.mac || c.id));
    return (m && VALID[map[m]]) ? map[m] : null;
  }

  function auto(c) {
    return (typeof F.isWirelessClient === 'function' && F.isWirelessClient(c))
      ? 'wifi' : 'wired';
  }

  function effective(c) {
    return override(c) || auto(c);
  }

  function label(medium) {
    return medium === 'wifi' ? 'Wi-Fi' : F._('有线');
  }

  /* Bulk-load from the `flux-client` `get` map ({mac:{name,icon,medium}}).
     Invalid values are ignored; 'auto' is never stored in UCI or in memory. */
  function applyMap(raw) {
    const next = Object.create(null);
    Object.keys(raw || {}).forEach(function (k) {
      const m = normMac(k);
      const rec = raw[k];
      const v = rec && typeof rec === 'object' ? rec.medium : null;
      if (m && VALID[v]) next[m] = v;
    });
    map = next;
    document.dispatchEvent(new CustomEvent(EVENT));
  }

  /* Persist 'wired' | 'wifi' or clear with 'auto'.  Always submits the real
     normalised MAC, never the privacy-redacted display string. */
  async function save(c, medium) {
    const m = normMac(c && c.mac);
    if (!m) return { ok: false, error: 'invalid mac' };
    const want = (medium === 'auto') ? 'auto' : medium;
    if (want !== 'auto' && !VALID[want]) return { ok: false, error: 'invalid medium' };
    const ad = F.data && F.data();
    if (!ad || typeof ad.setMediumOverride !== 'function') {
      return { ok: false, error: 'bridge unavailable' };
    }
    const res = await ad.setMediumOverride(m, want);
    if (res && res.ok) {
      if (want === 'auto') delete map[m];
      else map[m] = want;
      document.dispatchEvent(new CustomEvent(EVENT));
    }
    return res;
  }

  F.MediumOverride = {
    normMac: normMac,
    override: override,
    auto: auto,
    effective: effective,
    label: label,
    applyMap: applyMap,
    save: save
  };

  /* One central listener keeps the client table, the topbar "设备在线" card
     and the aggregate "clients" card in lockstep with the effective medium. */
  document.addEventListener(EVENT, function () {
    if (F.renderClients) F.renderClients();
    if (F.renderTop) F.renderTop();
  });
})(window.Flux);
