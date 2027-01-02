/* luci-theme-flux — per-client identity profiles (MAC-bound)
   ------------------------------------------------------------
   Stores { icon, alias } in localStorage keyed by the normalised lowercase
   MAC — UI display layer only.  The hostname is NOT part of this profile:
   it is owned by the DHCP static lease in /etc/config/dhcp (option name)
   and reaches the views through c.hostname in the snapshot.  A small helper
   set keeps every Flux view in sync: client table, detail drawer and any
   future client topology labels should call F.Profiles.displayName() /
   .iconName() instead of raw c.name. */
(function (F) {
  'use strict';

  const KEY = 'flux_client_profiles';
  const EVENT = 'flux:clientprofiles';
  /* One-shot migration flag: once the browser's legacy localStorage profiles
     have been pushed to the router, don't re-send them on every load. */
  const MIGRATED_KEY = 'flux_client_profiles_migrated';
  /* 26 physical-form outlines grouped into five picker categories.  The
     picker is a two-layer control: an underline tab bar (categories) above a
     4-column tile grid (icons).  Every icon name here resolves in F.icon(). */
  const CATEGORIES = [
    { id: 'wear',    label: F._('随身穿戴'),   title: F._('随身穿戴设备') },
    { id: 'compute', label: F._('电脑与存储'), title: F._('电脑与存储设备') },
    { id: 'game',    label: F._('游戏主机'),   title: F._('游戏主机') },
    { id: 'media',   label: F._('影音与家居'), title: F._('影音与智能家居') },
    { id: 'brand',   label: F._('品牌'),       title: F._('Brands') }
  ];
  /* Curated one-layer grid for the compact icon slot picker — no category
     tabs, just the common physical device outlines a user swaps most often.
     Kept for back-compat; the slot picker now uses the FULL library below. */
  const QUICK_ICONS = [
    'router', 'server', 'phone', 'tablet',
    'laptop', 'pc', 'printer', 'iot',
    'tv', 'mediabox', 'switch', 'ps5',
    'xbox', 'camera'
  ];
  /* Full four-category device library for the icon-slot picker.  Every
     `name` resolves in F.icon(P[name]) and every label is <=4 Han characters
     (or a short English token) so a 4-column grid never truncates it. */
  const SLOT_ICONS = [
    /* 网络与核心 */
    { name: 'router',          label: F._('路由器'),   group: F._('网络与核心') },
    { name: 'ap',              label: F._('无线 AP'),  group: F._('网络与核心') },
    { name: 'network-switch',  label: F._('交换机'),   group: F._('网络与核心') },
    { name: 'modem',           label: F._('光猫'),     group: F._('网络与核心') },
    { name: 'macmini',         label: F._('软路由'),   group: F._('网络与核心') },
    { name: 'server',          label: F._('服务器'),   group: F._('网络与核心') },
    { name: 'hard-drive',      label: F._('NAS 存储'), group: F._('网络与核心') },
    /* 个人终端 */
    { name: 'phone',           label: F._('手机'),     group: F._('个人终端') },
    { name: 'tablet',          label: F._('平板'),     group: F._('个人终端') },
    { name: 'laptop',          label: F._('笔记本'),   group: F._('个人终端') },
    { name: 'pc',              label: F._('台式机'),   group: F._('个人终端') },
    { name: 'imac',            label: 'Mac',      group: F._('个人终端') },
    { name: 'watch',           label: F._('手表'),     group: F._('个人终端') },
    { name: 'headphone',       label: F._('耳机'),     group: F._('个人终端') },
    { name: 'ar-vr',           label: F._('智能头显'), group: F._('个人终端') },
    /* 影音与游戏 */
    { name: 'tv',              label: F._('智能电视'), group: F._('影音与游戏') },
    { name: 'mediabox',        label: F._('电视盒子'), group: F._('影音与游戏') },
    { name: 'projector',       label: F._('投影仪'),   group: F._('影音与游戏') },
    { name: 'speaker',         label: F._('智能音箱'), group: F._('影音与游戏') },
    { name: 'homepod-pro',     label: 'HomePod',   group: F._('影音与游戏') },
    /* Display labels use the brand name (Nintendo / PlayStation) to cover
       the whole console family; internal `name` stays `switch`/`ps5` so
       saved profiles and auto-detection remain compatible. */
    { name: 'switch',          label: F._('Nintendo'),    group: F._('影音与游戏') },
    { name: 'ps5',             label: F._('PlayStation'), group: F._('影音与游戏') },
    { name: 'xbox',            label: 'Xbox',     group: F._('影音与游戏') },
    /* 全屋智能与家电 */
    { name: 'iot',             label: F._('智能家居'), group: F._('全屋智能') },
    { name: 'gateway',         label: F._('网关'),     group: F._('全屋智能') },
    { name: 'camera',          label: F._('摄像头'),   group: F._('全屋智能') },
    { name: 'robot-vacuum',    label: F._('扫地机'),   group: F._('全屋智能') },
    { name: 'curtain',         label: F._('窗帘'),     group: F._('全屋智能') },
    { name: 'dishwasher',      label: F._('洗碗机'),   group: F._('全屋智能') },
    { name: 'rice_cooker',     label: F._('电饭煲'),   group: F._('全屋智能') },
    { name: 'aircon',          label: F._('空调'),     group: F._('全屋智能') },
    { name: 'light',           label: F._('灯具'),     group: F._('全屋智能') },
    { name: 'plug',            label: F._('智能插座'), group: F._('全屋智能') },
    { name: 'printer',         label: F._('打印机'),   group: F._('全屋智能') }
  ];

  const ICONS = [
    /* 随身穿戴 — 8 tiles, 4-column grid (matches the effect design) */
    { name: 'phone',          label: F._('手机'),       cat: 'wear' },
    { name: 'tablet',         label: F._('平板'),       cat: 'wear' },
    { name: 'watch',          label: F._('智能手表'),   cat: 'wear' },
    { name: 'airpods',        label: 'AirPods',    cat: 'wear' },
    { name: 'headphone',      label: F._('头戴耳机'),   cat: 'wear' },
    { name: 'band',           label: F._('智能手环'),   cat: 'wear' },
    { name: 'ar-vr',          label: F._('智能头显'),   cat: 'wear' },
    { name: 'wearable-other', label: F._('其他穿戴'),   cat: 'wear' },
    /* 电脑与存储 — 8 tiles, 4-column grid (2 full rows).
       v3.9.170: retired `storage` (磁盘阵列) and moved `router` (路由器 / AP)
       in from the last category to fill the 8th slot, keeping 2×4 alignment. */
    { name: 'laptop',    label: F._('笔记本'),     cat: 'compute' },
    { name: 'pc',        label: F._('台式机'),     cat: 'compute' },
    { name: 'macmini',   label: F._('迷你主机'),   cat: 'compute' },
    { name: 'nas',       label: F._('NAS 存储'),   cat: 'compute' },
    { name: 'printer',   label: F._('打印机'),     cat: 'compute' },
    { name: 'aio',       label: F._('一体机'),     cat: 'compute' },
    { name: 'server',    label: F._('服务器 / 虚拟机'), cat: 'compute' },
    { name: 'router',    label: F._('路由器 / AP'), cat: 'compute' },
    /* 游戏主机 — brand-level labels cover the entire console family:
       Nintendo (Switch / Switch 2 / 3DS / Wii ...), PlayStation (PS4 /
       PS5 / PS5 Pro / PS Portal ...) and Xbox.  Internal `name` values
       stay `switch`/`ps5` so saved profiles and auto-detection are stable. */
    { name: 'switch',    label: F._('Nintendo'),    cat: 'game' },
    { name: 'ps5',       label: F._('PlayStation'), cat: 'game' },
    { name: 'xbox',      label: 'Xbox',        cat: 'game' },
    { name: 'handheld',  label: F._('掌机'), cat: 'game' },
    /* 影音家居 — 12 tiles, 4-column grid (3 full rows).  Full-size HomePod
       sits immediately after the mini so the two cylinders/circles read as a
       pair; washer/fridge were retired and replaced by plug + HomePod. */
    { name: 'tv',        label: F._('智能电视'),   cat: 'media' },
    { name: 'mediabox',  label: F._('电视盒子'),   cat: 'media' },
    { name: 'homepod',      label: 'HomePod mini', cat: 'media' },
    { name: 'homepod-pro',  label: 'HomePod',      cat: 'media' },
    { name: 'speaker',   label: F._('智能音箱'),   cat: 'media' },
    { name: 'camera',    label: F._('摄像头'),     cat: 'media' },
    { name: 'curtain',      label: F._('窗帘'),     cat: 'media' },
    { name: 'dishwasher',   label: F._('洗碗机'),   cat: 'media' },
    { name: 'rice_cooker',  label: F._('电饭煲'),   cat: 'media' },
    { name: 'light',        label: F._('灯具'),     cat: 'media' },
    { name: 'plug',         label: F._('插座'),     cat: 'media' },
    { name: 'iot',       label: F._('智能家居'),   cat: 'media' },
    /* 品牌 — exactly 8 core brands, 4-column grid (2 full rows).
       Row 1: Apple / Xiaomi / Huawei / Samsung (square/round badges).
       Row 2: Sony / Google / UGREEN / Aqara.  Wide wordmarks (Samsung/Sony/
       UGREEN) use a cropped viewBox + 44x22 container; the rest are 20px
       marks.  UGREEN replaces IKEA in the original 7th slot. */
    { name: 'brand-apple', label: 'Apple',   cat: 'brand' },
    { name: 'brand-mi',    label: 'Xiaomi',  cat: 'brand' },
    { name: 'huawei',      label: 'Huawei',  cat: 'brand' },
    { name: 'samsung',     label: 'Samsung', cat: 'brand' },
    { name: 'sony',        label: 'Sony',    cat: 'brand' },
    { name: 'google',      label: 'Google',  cat: 'brand' },
    { name: 'ugreen',      label: F._('UGREEN'), cat: 'brand' },
    { name: 'aqara',       label: 'Aqara',   cat: 'brand' }
  ];

  function macKey(mac) {
    return String(mac || '').trim().toLowerCase().replace(/\s+/g, '');
  }
  function readAll() {
    try {
      const raw = localStorage.getItem(KEY);
      const obj = raw ? JSON.parse(raw) : null;
      return obj && typeof obj === 'object' ? obj : {};
    } catch (e) { return {}; }
  }
  function writeAll(obj) {
    try { localStorage.setItem(KEY, JSON.stringify(obj)); return true; }
    catch (e) { return false; }
  }
  function validHostname(v) {
    return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(String(v || ''));
  }
  /* Normalise a device-reported name into a legal UCI hostname before it is
     pre-filled: collapse each run of illegal chars (_ / spaces / dots ...) to
     a single '-', merge repeated '-', then trim non-alphanumerics at both
     ends.  e.g. viomi-dishwasher-m01_miapA518 -> viomi-dishwasher-m01-miapA518.
     An all-invalid value becomes '' so the field can stay empty (MAC+IP only). */
  function sanitizeHostname(v) {
    var s = String(v == null ? '' : v).trim()
      .replace(/[^A-Za-z0-9-]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[^A-Za-z0-9]+/, '')
      .replace(/[^A-Za-z0-9]+$/, '');
    if (s.length > 63) s = s.slice(0, 63).replace(/[^A-Za-z0-9]+$/, '');
    return s;
  }
  /* A "hostname" that is really just a MAC (the bridge reports many devices
     that way) must never be treated as a hostname — doing so produced the
     duplicated-MAC lines in the list and drawer header. */
  function isMacLike(v) {
    return /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(String(v || '').trim());
  }
  function reportedHostname(c) {
    const h = String((c && c.hostname) || '').trim();
    if (!h || h === '*' || isMacLike(h)) return '';
    return h;
  }
  function getSafe(c) {
    try {
      const p = readAll()[macKey(c && (c.mac || c.id))];
      return p && typeof p === 'object' ? p : {};
    } catch (e) { return {}; }
  }
  /* Effective hostname comes only from the client snapshot, which already
     prefers the DHCP static-lease `option name` (see flux-snapshot-native.sh).
     A legacy customHostname in localStorage is deliberately ignored so the
     DHCP card stays the single source for the binding hostname. */
  function effectiveHostname(c) {
    return reportedHostname(c);
  }
  /* ---- three-tier client naming (single source for list / drawer / topo) --
     Main title: alias (UI display name) > DHCP/reported hostname > MAC.
     Subtitle: only a *valid* hostname (never a MAC).  When the main title is
     already the hostname, fall back to IPv4 (or hide). */
  function isDockerClient(c) {
    return typeof F.isDockerMac === 'function' && F.isDockerMac(c && (c.mac || c.id));
  }
  function primaryName(c) {
    const p = getSafe(c);
    if (p.alias) return p.alias;
    const h = reportedHostname(c);
    if (h) return h;
    /* Docker containers usually report no hostname (or repeat their MAC).
       Show a calm semantic title instead of the raw 02:42:* address; the
       subtitle keeps the IPv4 and the dedicated MAC column keeps the full
       address.  A DHCP static lease or user alias still wins above. */
    if (isDockerClient(c)) return F._('Docker 容器');
    return (c && c.mac) || (c && c.ip) || F._('未知设备');
  }
  function subtitle(c) {
    const eff = effectiveHostname(c);
    const main = primaryName(c);
    if (eff && eff !== main) return eff;
    /* No valid hostname (or it is already the main title): IPv4 or hidden —
       absolutely never fall back to the MAC address again. */
    return (c && c.ip) || '';
  }
  /* Lowercase + strip separators before handing a hostname to the shared
     detector; MAC is passed too so Apple OUI can refine generic names. */
  function inferIcon(c) {
    const host = (c && (c.hostname || c.name)) || '';
    const mac = (c && (c.mac || c.id)) || '';
    if (typeof F.detectDeviceIcon === 'function') return F.detectDeviceIcon(host, mac);
    return 'iot';
  }

  F.Profiles = {
    KEY: KEY,
    EVENT: EVENT,
    ICONS: ICONS,
    QUICK_ICONS: QUICK_ICONS,
    SLOT_ICONS: SLOT_ICONS,
    CATEGORIES: CATEGORIES,
    detectDeviceIcon: inferIcon,
    all: readAll,
    key: macKey,
    validHostname: validHostname,
    sanitizeHostname: sanitizeHostname,

    get: function (c) {
      if (!c) return {};
      const p = readAll()[macKey(c.mac || c.id)];
      return p && typeof p === 'object' ? p : {};
    },

    iconName: function (c) {
      const p = this.get(c);
      /* UCI-persisted icon (from /etc/config/flux via the snapshot bridge) is
         the fallback after a browser cache clear; local override wins. */
      return p.icon || (c && c.icon) || inferIcon(c);
    },

    displayName: primaryName,
    primaryName: primaryName,
    subtitle: subtitle,
    isMacLike: isMacLike,
    isDockerClient: isDockerClient,
    reportedHostname: reportedHostname,
    effectiveHostname: effectiveHostname,

    /* Legacy original-name accessor kept for compatibility, but now respects
       the same "never a MAC / skip '*'" rule as the shared subtitle. */
    originalName: function (c) {
      return effectiveHostname(c);
    },

    save: function (c, patch) {
      const key = macKey((c && (c.mac || c.id)) || (patch && patch.mac));
      if (!key) return false;
      const all = readAll();
      const prev = all[key] && typeof all[key] === 'object' ? all[key] : {};
      all[key] = Object.assign({}, prev, patch || {});
      if (!writeAll(all)) return false;
      document.dispatchEvent(new CustomEvent(EVENT, { detail: { mac: key, profile: all[key] } }));
      return true;
    },

    /* ---- router-side persistence (/etc/config/flux via flux-client CGI) --
       UCI is authoritative; localStorage is only the first-paint cache.  These
       helpers bridge both directions so a custom alias/icon follows the MAC
       across browsers, devices, cache clears and firmware upgrades.  Every
       call degrades gracefully to "local only" on mock/offline boxes. */

    /* Pull the full {mac:{name,icon}} map from the router and merge it INTO
       localStorage with UCI winning on conflict.  Returns the merged map. */
    syncFromServer: async function () {
      const ad = F.data();
      if (!ad || typeof ad.getClientProfiles !== 'function') return readAll();
      let remote = {};
      try {
        const res = await ad.getClientProfiles();
        if (res && res.ok && res.clients) remote = res.clients;
      } catch (e) { /* offline / mock: keep the local cache */ }
      /* Same single request also carries the UCI access-medium overrides.
         UCI is authoritative; no localStorage copy of the override is kept. */
      if (F.MediumOverride && typeof F.MediumOverride.applyMap === 'function') {
        F.MediumOverride.applyMap(remote);
      }
      const local = readAll();
      let changed = false;
      Object.keys(remote).forEach(function (rawMac) {
        const key = macKey(rawMac);
        if (!key) return;
        const r = remote[rawMac] || {};
        const prev = local[key] && typeof local[key] === 'object' ? local[key] : {};
        const next = Object.assign({}, prev);
        if (typeof r.name === 'string' && r.name.length) { next.alias = r.name; }
        else if (Object.prototype.hasOwnProperty.call(r, 'name')) { delete next.alias; }
        if (typeof r.icon === 'string' && r.icon.length) { next.icon = r.icon; }
        else if (Object.prototype.hasOwnProperty.call(r, 'icon')) { delete next.icon; }
        if (JSON.stringify(prev) !== JSON.stringify(next)) { local[key] = next; changed = true; }
      });
      if (changed) {
        writeAll(local);
        document.dispatchEvent(new CustomEvent(EVENT, { detail: { bulk: true } }));
      }
      /* Make the live snapshot reflect server aliases/icons immediately, so
         even before a re-render F.Profiles.get() resolves the right values. */
      return local;
    },

    /* One-time migration: for every legacy localStorage profile whose MAC has
       no record on the router yet, push {name,icon} up via the batch endpoint.
       Guarded by a flag so it runs once per browser; safe to re-run manually. */
    migrateLocalToServer: async function (force) {
      try { if (!force && localStorage.getItem(MIGRATED_KEY) === '1') return { ok: true, migrated: 0 }; }
      catch (e) { return { ok: false, migrated: 0 }; }
      const ad = F.data();
      if (!ad || typeof ad.getClientProfiles !== 'function' || typeof ad.saveClientProfiles !== 'function')
        return { ok: false, migrated: 0 };
      let remote = {};
      try {
        const res = await ad.getClientProfiles();
        if (res && res.ok && res.clients) remote = res.clients;
        else if (res && !res.ok) return { ok: false, migrated: 0 }; // offline: retry next load
      } catch (e) { return { ok: false, migrated: 0 }; }
      const local = readAll();
      const items = [];
      Object.keys(local).forEach(function (key) {
        const p = local[key] || {};
        if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(key)) return; // only real MACs
        // "UCI has no record for this MAC" -> migrate the whole local entry.
        if (Object.prototype.hasOwnProperty.call(remote, key) ||
            Object.prototype.hasOwnProperty.call(remote, key.toUpperCase())) return;
        const item = { mac: key };
        if (typeof p.alias === 'string' && p.alias.length) item.name = p.alias;
        if (typeof p.icon === 'string' && p.icon.length) item.icon = p.icon;
        if (!item.name && !item.icon) return;
        items.push(item);
      });
      if (items.length) {
        try { await ad.saveClientProfiles(items); } catch (e) { return { ok: false, migrated: 0 }; }
      }
      try { localStorage.setItem(MIGRATED_KEY, '1'); } catch (e) {}
      return { ok: true, migrated: items.length };
    },

    /* Hostname writes no longer live here: the DHCP card is the single
       source and posts directly through F.data().saveDhcpLease(). */
  };

  function rerender() {
    if (typeof F.renderClients === 'function') F.renderClients();
  }
  document.addEventListener(EVENT, rerender);
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) rerender();
  });
})(window.Flux);
