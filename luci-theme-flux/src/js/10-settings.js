/* ============================================================
   luci-theme-flux — Theme Settings (v3.8)
   ------------------------------------------------------------
   One config object is the single source of truth for the whole backend:
   mode / dual-color palette / custom colors / login pulse / font scale /
   global English font / live refresh rate / top status cards.  It is applied
   instantly (no reload) by writing CSS variables + data-* attributes on
   <html>, mirrored into the legacy "flux.*" keys the login page reads,
   persisted to localStorage, and (on the router) to /etc/config/flux
   through the /cgi-bin/flux-settings bridge.

   Loaded LAST in flux.js, so it can safely wrap the v2 theme engine's
   public API (setMode / applyTheme / initTheme / toggleThemePanel) and
   keep every call site across the LuCI shell working unchanged.
   ============================================================ */
(function (F) {
  'use strict';

  var KEY = 'settings.v1';              // localStorage: flux.settings.v1
  var CGI = '/cgi-bin/flux-settings';

  /* ---------- option tables -------------------------------------------- */
  /* Dual-color presets — the swatch shown in the capsule IS the exact pair
     applied to --theme-primary / --theme-secondary.  Only the default
     "极客青紫" varies between day and night; the other six use one shared
     pair in both modes, per the compact capsule spec.  A virtual eighth
     entry (CUSTOM_ID) is rendered as the picker gateway and is never part
     of this table.  The user's custom colours live in their own persistent
     slot (cfg.customPrimary / cfg.customSecondary); cfg.primary / secondary
     always mirror whichever pair is currently applied.  Thus picking a
     preset never destroys a saved custom pair. */
  var CUSTOM_ID = 'custom';
  /* v3.9.175 — labels stay as raw msgids until render time.  flux.js loads
     before LuCI's translator in header.ut, so a module-scope F._() silently
     froze every option label to Chinese in the English UI. */
  var PALETTES = [
    { id: 'aurora',  name: '极客青紫 · 遥测青靛', en: 'AURORA',
      light: ['#0891b2', '#4f46e5'], dark: ['#06b6d4', '#818cf8'] },
    { id: 'cyber',   name: '靛蓝 + 冰蓝', en: 'INDIGO + ICE',
      light: ['#1e40af', '#38bdf8'], dark: ['#1e40af', '#38bdf8'] },
    { id: 'volt-lime', name: '荧光青柠', en: 'VOLT LIME',
      light: ['#65a30d', '#0d9488'], dark: ['#65a30d', '#0d9488'] },
    { id: 'slate',   name: '灰紫 + 玫紫', en: 'MUTED VIOLET + PLUM ROSE',
      light: ['#665191', '#a05195'], dark: ['#665191', '#a05195'] },
    { id: 'magenta', name: '亮蓝 + 薰衣草紫', en: 'BRIGHT BLUE + LAVENDER',
      light: ['#2463eb', '#7c6bd9'], dark: ['#2463eb', '#7c6bd9'] },
    { id: 'cobalt',  name: '覆盆子 + 深青', en: 'RASPBERRY + DEEP TEAL',
      light: ['#be4b73', '#0e7490'], dark: ['#be4b73', '#0e7490'] },
    { id: 'thermal', name: '玫粉 + 珊瑚红', en: 'ROSE + CORAL',
      light: ['#d45087', '#f95d6a'], dark: ['#d45087', '#f95d6a'] }
  ];
  var PALETTE_IDS = PALETTES.map(function (p) { return p.id; });
  var ALL_PALETTE_IDS = PALETTE_IDS.concat([CUSTOM_ID]);
  /* Presets whose colour pair was replaced in place: keep the stable id but
     migrate saved devices off any retired pair so they do not flip to custom.
     [retired pair(s)..., current pair] — both modes share the same pair. */
  var LEGACY_PALETTE_PAIRS = {
    cyber: [['#10b981', '#06b6d4'], ['#1e40af', '#38bdf8']],
    slate: [['#64748b', '#94a3b8'], ['#0f766e', '#6d28d9'], ['#665191', '#a05195']],
    thermal: [['#dc2626', '#d97706'], ['#c2410c', '#0f766e'], ['#d45087', '#f95d6a']],
    cobalt: [['#2563eb', '#0284c7'], ['#a9828e', '#1e3a5f'], ['#be4b73', '#0e7490']],
    magenta: [['#db2777', '#7c3aed'], ['#bc5a7d', '#5a5fc0'], ['#d63d74', '#5a5fc0'], ['#b4552d', '#5a5fc0'], ['#2f4b7c', '#665191'], ['#2463eb', '#7c6bd9']]
  };
  /* Set when a legacy pair is migrated on load; syncFromUci then writes the
     fresh pair back to /etc/config/flux so every browser converges. */
  var migrateUciOnSync = false;
  function findPalette(id) {
    for (var i = 0; i < PALETTES.length; i++)
      if (PALETTES[i].id === id) return PALETTES[i];
    return null;
  }

  var MODES = [['auto', '自动'], ['light', '日间'], ['dark', '夜间']];
  var SCALES = [['0.9', '紧凑'], ['1', '标准'], ['1.1', '舒适'], ['1.2', '大号']];
  /* Global English font — one face is applied to EVERY English glyph and
     digit across the whole theme (top bar, KPI telemetry, chart ticks,
     interface/IP/client tables, nav menu, LuCI forms and the drawer), while
     Han glyphs fall back to the system black-body face.  The config key
     `hostFont` / UCI `hostname_font` is intentionally retained for backward
     compatibility — only the scope and the UI labels were upgraded.
     The default is Orbitron · 航天 ('orbitron', matching /etc/config/flux
     option hostname_font), with Chakra Petch as the offline fallback — all
     faces are bundled locally, so no CDN is involved. "系统原生" keeps native
     fonts. */
  /* Uniform bilingual labels: "English original · Chinese style tag".
     Titles are plain UI text (not rendered in the previewed face) so every
     card shares the same metrics — a Silkscreen title would otherwise turn
     into wide all-caps and overflow while the others stay narrow. */
  var HOST_FONTS = [
    ['default',  'Oxanium · 几何'],
    ['chakra',   'Chakra Petch · 机甲'],
    ['orbitron', 'Orbitron · 航天'],
    ['silkscreen', 'Silkscreen · 点阵'],
    ['native',   'System UI · 系统原生'],
    ['jetbrains', 'JetBrains Mono · 等宽代码']
  ];
  /* id -> SELECTED font family only.  --flux-font-global (in 00-tokens.css)
     appends the clean CJK fallback stack after this, so English/digits render
     in the picked face while Han glyphs fall through to PingFang/YaHei black.
     Deliberately NO generic `monospace` here: on CJK systems that token can
     resolve to a fixed-width Chinese face and ruin the crisp black-body look.
     Kept as a table so the login bootstrap (which cannot load flux.js)
     mirrors the exact same families in sysauth.ut.  All faces are local woff2
     so the whole stack renders fully offline with zero CDN dependency. */
  var HOST_FONT_STACKS = {
    default:  '"Oxanium", "Chakra Petch"',
    chakra:   '"Chakra Petch", "Oxanium"',
    orbitron: '"Orbitron", "Chakra Petch"',
    silkscreen: '"Silkscreen", "Chakra Petch"',
    native:   'system-ui, -apple-system, "Segoe UI", Roboto',
    jetbrains: '"JetBrains Mono", ui-monospace, "SF Mono", Consolas'
  };
  var REFRESH = [['1000', '1s'], ['2000', '2s'], ['5000', '5s']];
  /* Login background effects — ids are the canonical /etc/config/flux values.
     Labels stay short so all four fit one compact segmented control. */
  var LOGIN_EFFECTS = [
    ['contour',   '精密等高线'],
    ['fiber',     '光纤数据流'],
    ['aurora',    '极光光谱网格'],
    ['topology',  '拓扑节点连线']
  ];
  /* Legacy UCI value from before the contour renderer replaced 星芒脉冲.
     Fold it in before validation so an old /etc/config/flux silently gets
     the new first effect instead of falling back to the default. */
  var LEGACY_LOGIN_EFFECTS = { starlight: 'contour' };

  /* /etc/config/flux uses stable, human-readable card ids.  The dashboard's
     internal ids are older and shorter; this table is the only place that
     translates between the two (both directions). */
  var UCI_CARD_IDS = {
    network: 'online', devices: 'clients', rx: 'rx', tx: 'tx',
    conns: 'conns', cpu_temp: 'temp', wan: 'wan', nat: 'nat',
    memory: 'mem', system_load: 'load'
  };
  var CARD_UCI_IDS = {};
  Object.keys(UCI_CARD_IDS).forEach(function (k) { CARD_UCI_IDS[UCI_CARD_IDS[k]] = k; });
  function toUciCard(id) { return CARD_UCI_IDS[id] || id; }
  function fromUciCard(id) { return UCI_CARD_IDS[id] || id; }

  /* Defaults mirror theme/root/etc/config/flux exactly.  localStorage is only
     a first-paint cache; UCI is authoritative and overwrites these on sync. */
  var DEFAULTS = {
    mode: 'auto',
    palette: 'aurora',
    custom: false,
    primary: '#0891B2',
    secondary: '#4F46E5',
    /* Remembered custom pair.  Independent of the active preset so switching
       presets cannot overwrite it.  customSaved marks whether the user has
       actually edited a HEX box (vs. merely opened the custom swatch). */
    customPrimary: '#0891B2',
    customSecondary: '#4F46E5',
    customSaved: false,
    loginPulse: true,
    fontScale: 1,
    hostFont: 'orbitron',
    cardStyle: 'aggregate',
    loginEffect: 'fiber',
    density: 'normal',
    refreshMs: 1000
  };

  /* ---------- tiny helpers --------------------------------------------- */
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function merge(a, b) {
    if (b && typeof b === 'object')
      Object.keys(b).forEach(function (k) { a[k] = b[k]; });
    return a;
  }
  function oneOf(v, list, d) { return list.indexOf(v) >= 0 ? v : d; }
  function number(v, d, lo, hi) {
    v = parseFloat(v);
    return isFinite(v) ? F.clamp(v, lo, hi) : d;
  }
  function hex(v, d) { return /^#[0-9a-fA-F]{6}$/.test(v || '') ? v : d; }
  function el(tag, cls, text) { return F.el(tag, cls, text); }

  function sanitize(c) {
    var o = clone(DEFAULTS);
    if (c && typeof c === 'object') merge(o, c);
    /* 3.9.63 — the third swatch was replaced twice: 示波琥珀红 (lava) →
       熔金黄铜 (solar-amber) → 荧光青柠 (volt-lime).  Fold either retired id
       into the current one and replace its old pair with the new volt-lime
       pair; otherwise the stale warm colors would fail the preset-pair check
       below and fall through to custom. */
    if (o.palette === 'lava' || o.palette === 'solar-amber') {
      o.palette = 'volt-lime';
      var lcLava = function (c) { return String(c == null ? '' : c).toLowerCase(); };
      if ((lcLava(o.primary) === '#f59e0b' && lcLava(o.secondary) === '#ef4444') ||
          (lcLava(o.primary) === '#ea580c' && lcLava(o.secondary) === '#ca8a04')) {
        o.primary = '#65a30d'; o.secondary = '#0d9488';
      }
    }
    o.mode = oneOf(o.mode, ['auto', 'light', 'dark'], DEFAULTS.mode);
    o.palette = oneOf(o.palette, ALL_PALETTE_IDS, DEFAULTS.palette);
    o.primary = hex(o.primary, DEFAULTS.primary);
    o.secondary = hex(o.secondary, DEFAULTS.secondary);
    /* The remembered custom pair is validated with the same rules, but never
       inferred from the active pair below: a preset click must be able to
       replace primary/secondary without destroying the saved custom colours. */
    o.customPrimary = hex(o.customPrimary, DEFAULTS.customPrimary);
    o.customSecondary = hex(o.customSecondary, DEFAULTS.customSecondary);
    o.customSaved = o.customSaved === true || o.customSaved === '1' || o.customSaved === 'true';
    /* Upgrade path: devices saved before the custom slot existed kept their
       custom colours in primary/secondary while palette === 'custom'.  Seed
       the dedicated slot once from that pair so the first preset click after
       upgrading does not wipe them. */
    if (o.palette === CUSTOM_ID && !o.customSaved) {
      o.customPrimary = o.primary;
      o.customSecondary = o.secondary;
      o.customSaved = true;
    }
    /* A preset whose pair was replaced keeps its stable id: migrate the old
       saved pair in memory before the custom-scheme check below, otherwise
       an upgraded device would silently jump to the eighth custom swatch. */
    var legacyPair = LEGACY_PALETTE_PAIRS[o.palette];
    if (legacyPair && o.palette !== CUSTOM_ID && legacyPair.length > 1) {
      var lcLegacy = function (c) { return String(c == null ? '' : c).toLowerCase(); };
      var fresh = legacyPair[legacyPair.length - 1];
      for (var li = 0; li < legacyPair.length - 1; li++) {
        if (lcLegacy(o.primary) === legacyPair[li][0] &&
            lcLegacy(o.secondary) === legacyPair[li][1]) {
          o.primary = fresh[0];
          o.secondary = fresh[1];
          o.custom = false;
          migrateUciOnSync = true;
          break;
        }
      }
    }
    /* Single source of truth: palette === CUSTOM_ID means the pickers are
       active.  Legacy saves stored custom=true next to a preset id — fold
       those into the new eighth swatch so it lights up instead of a stale
       capsule. */
    if (o.custom === true && o.palette !== CUSTOM_ID) o.palette = CUSTOM_ID;
    /* A preset-id config whose concrete colors are not that preset's pair
       (e.g. a hand-edited /etc/config/flux, or a colour saved before this
       upgrade) is treated as a custom scheme: auto-activate the picker. */
    if (o.palette !== CUSTOM_ID && o.custom !== true) {
      var pm = findPalette(o.palette);
      if (!pm) {
        o.palette = CUSTOM_ID;
      } else {
        /* Older UCI writes stored whichever pair was on screen — in dark
           mode that is the preset's DARK pair.  Accept either half so an
           upgrade never silently flips a saved preset into custom mode. */
        var lc = function (c) { return String(c).toLowerCase(); };
        var isLight = lc(o.primary) === lc(pm.light[0]) && lc(o.secondary) === lc(pm.light[1]);
        var isDark = lc(o.primary) === lc(pm.dark[0]) && lc(o.secondary) === lc(pm.dark[1]);
        if (!isLight && !isDark) o.palette = CUSTOM_ID;
      }
    }
    o.custom = (o.palette === CUSTOM_ID);
    o.loginPulse = o.loginPulse !== false && o.loginPulse !== '0' && o.loginPulse !== 'false';
    o.fontScale = number(o.fontScale, 1, 0.9, 1.2);
    o.hostFont = oneOf(o.hostFont, Object.keys(HOST_FONT_STACKS), 'default');
    o.cardStyle = oneOf(o.cardStyle, ['compact', 'detailed', 'aggregate'], DEFAULTS.cardStyle);
    if (LEGACY_LOGIN_EFFECTS[o.loginEffect]) o.loginEffect = LEGACY_LOGIN_EFFECTS[o.loginEffect];
    o.loginEffect = oneOf(o.loginEffect,
      LOGIN_EFFECTS.map(function (e) { return e[0]; }), DEFAULTS.loginEffect);
    /* Row density is fixed to standard; ignore any legacy 'compact' value
       left in localStorage/uci so the control cannot linger after removal. */
    o.density = 'normal';
    o.refreshMs = oneOf(number(o.refreshMs, 1000, 1000, 5000), [1000, 2000, 5000], 1000);
    return o;
  }

  /* First-paint precedence:
     DEFAULTS < localStorage cache < window.FLUX_UCI_SETTINGS (server-injected).
     UCI is the single source of truth; localStorage only paints the first
     frame when the server has not injected settings.  syncFromUci() rebuilds
     cfg from UCI + DEFAULTS alone and overwrites the cache, so stale browser
     state can never survive an upgrade.  Empty strings never win. */
  function readSaved() {
    var base = {};
    var raw = F.store.get(KEY, null);
    if (raw && typeof raw === 'object') merge(base, raw);
    if (window.FLUX_UCI_SETTINGS && typeof window.FLUX_UCI_SETTINGS === 'object')
      merge(base, window.FLUX_UCI_SETTINGS);
    Object.keys(base).forEach(function (k) {
      if (base[k] === '' || base[k] == null) delete base[k];
    });
    return sanitize(base);
  }

  var cfg = readSaved();
  var lastRefreshMs = null;

  /* ---------- apply engine --------------------------------------------- */
  function effectiveMode() {
    if (cfg.mode === 'auto')
      return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
        ? 'dark' : 'light';
    return cfg.mode === 'light' ? 'light' : 'dark';
  }

  function pairOf(mode) {
    if (cfg.custom) return [cfg.primary, cfg.secondary];
    var p = null;
    for (var i = 0; i < PALETTES.length; i++)
      if (PALETTES[i].id === cfg.palette) p = PALETTES[i];
    p = p || PALETTES[0];
    return mode === 'dark' ? p.dark : p.light;
  }

  function applyAll() {
    var mode = effectiveMode();
    var root = document.documentElement;
    var L = pairOf('light'), D = pairOf('dark'), cur = pairOf(mode);

    /* Mode + dual accents + master type scale + row density. */
    root.setAttribute('data-mode', mode);
    root.setAttribute('data-theme', cfg.palette);
    root.setAttribute('data-flux-density', cfg.density);
    root.setAttribute('data-flux-scale', String(cfg.fontScale));
    root.style.setProperty('--font-scale', String(cfg.fontScale));
    /* Display-face scope: --font-display on :root drives ONLY the header
       brand / device-model pill and the settings drawer headings (whitelisted
       in flux-luci.css).  All other OpenWrt / LuCI pages stay pinned to
       --font-system by the native lock.  The full font role set is written
       onto #flux-dashboard alone, where the three dense zones opt out to
       --font-readable-* via 06c-readable-locks.css; --font-cjk keeps Han
       glyphs native. */
    var hfStack = HOST_FONT_STACKS[cfg.hostFont] || HOST_FONT_STACKS.default;
    root.style.setProperty('--font-display', hfStack + ', sans-serif');
    root.style.setProperty('--hostname-font', 'var(--font-display)');
    var dash = document.getElementById('flux-dashboard');
    if (dash) {
      var siteStack = hfStack + ', var(--font-cjk)';
      dash.style.setProperty('--flux-selected-font', hfStack);
      dash.style.setProperty('--flux-font-global', siteStack);
      dash.style.setProperty('--flux-mono-font', siteStack);
      dash.style.setProperty('--font-display', hfStack + ', sans-serif');
      /* No generic in --font-sans / --font-mono: most Flux rules append
         var(--font-cjk) after them so Han glyphs land on PingFang / YaHei. */
      dash.style.setProperty('--font-sans', hfStack + ', system-ui');
      dash.style.setProperty('--font-mono', hfStack + ', ui-monospace');
      dash.style.setProperty('--hostname-font', 'var(--font-display)');
      dash.setAttribute('data-font', cfg.hostFont);
    }
    /* Card density lives in UCI too; keep the KPI engine in lockstep. */
    if (F.KPI && F.KPI.style() !== cfg.cardStyle) F.KPI.set(cfg.cardStyle);
    root.style.setProperty('--theme-primary', cur[0]);
    root.style.setProperty('--theme-secondary', cur[1]);
    /* Dynamic contrast ink for every solid accent fill.  Recompute from the
       ACTIVE primary so a deep-red/blue/violet preset gets white text/icons
       instead of the old fixed dark ink. */
    var ink = F.accentContrast ? F.accentContrast(cur[0]) : null;
    if (ink) {
      root.style.setProperty('--accent-fg', ink.fg);
      root.style.setProperty('--accent-shadow', ink.shadow);
    }
    root.style.setProperty('--theme-primary-light', L[0]);
    root.style.setProperty('--theme-secondary-light', L[1]);
    root.style.setProperty('--theme-primary-dark', D[0]);
    root.style.setProperty('--theme-secondary-dark', D[1]);

    /* Legacy keys: the sysauth login bootstrap and the v2 theme engine
       both read these.  Keeping them in sync makes the login page match
       the backend without duplicating the palette table there. */
    F.store.set('mode', cfg.mode);
    F.store.set('preset', cfg.palette);
    F.store.set('custom', { light: L, dark: D });
    F.store.set('mono', false);
    F.store.set('loginPulse', cfg.loginPulse);
    F.store.set('loginEffect', cfg.loginEffect);
    F.store.set('hostFont', cfg.hostFont);

    if (F.themeState) {
      F.themeState.mode = cfg.mode;
      F.themeState.preset = cfg.palette;
      F.themeState.custom = { light: L, dark: D };
    }

    document.dispatchEvent(new CustomEvent('flux:themechange', {
      detail: { mode: mode, preset: cfg.palette, primary: cur[0], secondary: cur[1] }
    }));
    if (lastRefreshMs !== cfg.refreshMs) {
      lastRefreshMs = cfg.refreshMs;
      document.dispatchEvent(new CustomEvent('flux:refreshchange', { detail: { ms: cfg.refreshMs } }));
    }
    document.dispatchEvent(new CustomEvent('flux:settingschange', { detail: F.Settings.get() }));
  }

  /* A user edit marks the session dirty so a late UCI fetch cannot roll it
     back.  Initial/hydration commits pass persist=false. */
  var dirty = false;
  var uciTimer = null;

  function cacheAll() {
    F.store.set(KEY, cfg);
    if (F.Cards) F.Cards.persist();
    if (F.KPI) {
      try { localStorage.setItem(F.KPI.KEY, cfg.cardStyle); } catch (e) {}
    }
  }

  function scheduleUciSave() {
    if (!/^https?:/.test(location.protocol)) return;
    clearTimeout(uciTimer);
    uciTimer = setTimeout(function () { saveToUci(); }, 250);
  }

  /* Immediate in-page mirror of the login-effect option.  The debounced
     /cgi-bin/flux-settings POST below remains the authoritative UCI write;
     this only makes LuCI's own UCI cursor aware of the new value at once. */
  function mirrorLoginEffectUci(v) {
    try {
      var U = window.L && window.L.uci;
      if (typeof U === 'function' && typeof U.set !== 'function') U = U();
      if (!U || typeof U.set !== 'function') return;
      U.set('flux', 'global', 'login_effect', v);
      if (typeof U.save === 'function') U.save();
      if (typeof U.commit === 'function') U.commit();
    } catch (e) {}
  }

  /* Card visibility/order and KPI density mutate through F.Cards/F.KPI
     rather than the main cfg object, so their handlers call this directly. */
  function markChanged() {
    dirty = true;
    cacheAll();
    scheduleUciSave();
  }

  function commit(persist) {
    applyAll();
    cacheAll();
    if (persist !== false) { dirty = true; scheduleUciSave(); }
    broadcast();
  }

  /* Two-way binding with the top bar: any change (from the drawer OR from
     the top-bar mode buttons) repaints every .fl-mode-btn in the document. */
  function broadcast() {
    F.$$('.fl-mode-btn').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-mode') === cfg.mode);
    });
    refreshControls();
  }

  /* ---------- public API ------------------------------------------------ */
  F.Settings = {
    PALETTES: PALETTES,
    DEFAULTS: DEFAULTS,
    get: function () { return clone(cfg); },
    effectiveMode: effectiveMode,
    apply: applyAll,
    set: function (patch) { cfg = sanitize(merge(clone(cfg), patch || {})); commit(true); },
    reset: resetDefaults,
    save: saveAll,
    refreshMs: function () { return cfg.refreshMs; }
  };

  /* ---------- top status cards (single source: F.Cards in 05-topbar.js) */
  function cardsCfg() { return F.Cards ? F.Cards.get() : { order: [], on: {}, src: {} }; }

  /* ---------- router UCI: authoritative store --------------------------- */
  function uciPayload() {
    var c = cardsCfg();
    var order = c.order || [];
    var on = order.filter(function (id) { return c.on[id] !== false; });
    return {
      /* canonical /etc/config/flux options */
      mode: cfg.mode,
      preset: cfg.palette,
      primary_color: cfg.primary,
      secondary_color: cfg.secondary,
      /* Remembered custom pair — independent of the active preset. */
      custom_primary: cfg.customPrimary,
      custom_secondary: cfg.customSecondary,
      custom_saved: cfg.customSaved ? '1' : '0',
      hostname_font: cfg.hostFont,
      card_style: cfg.cardStyle,
      login_effect: cfg.loginEffect,
      kpi_cards: order.map(toUciCard).join(','),
      kpi_cards_on: on.map(toUciCard).join(','),
      /* mirrors so older clients and the login bootstrap keep working */
      palette: cfg.palette,
      custom: cfg.custom ? '1' : '0',
      primary: cfg.primary,
      secondary: cfg.secondary,
      customprimary: cfg.customPrimary,
      customsecondary: cfg.customSecondary,
      customsaved: cfg.customSaved ? '1' : '0',
      hostfont: cfg.hostFont,
      cardstyle: cfg.cardStyle,
      logineffect: cfg.loginEffect,
      cardsorder: order.join(','),
      cardson: on.join(','),
      loginpulse: cfg.loginPulse ? '1' : '0',
      fontscale: String(cfg.fontScale),
      refreshms: String(cfg.refreshMs),
      density: cfg.density
    };
  }

  function saveToUci() {
    if (!/^https?:/.test(location.protocol)) return Promise.resolve(false);
    return fetch(CGI, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(uciPayload()),
      cache: 'no-store'
    }).then(function (r) {
      if (!r.ok) return false;
      return r.json().then(function (j) { return !!(j && j.ok); }).catch(function () { return false; });
    }).catch(function () { return false; });
  }

  /* Translate the router's canonical option names (and the legacy mirrors)
     into the browser config object.  Cards are translated both ways so a
     fresh /etc/config/flux with ids like "cpu_temp" drives the real strip. */
  function normalizeUci(s) {
    var p = {};
    ['mode', 'palette', 'density'].forEach(function (k) {
      if (s[k]) p[k] = s[k];
    });
    /* Canonical `preset` (which may be "custom") wins over the legacy
       `palette` mirror emitted by older versions of this theme. */
    if (s.preset) p.palette = s.preset;
    var pc = s.primary_color || s.primary;
    var sc = s.secondary_color || s.secondary;
    if (pc) p.primary = pc;
    if (sc) p.secondary = sc;
    /* Remembered custom pair; never derive it from the active preset pair. */
    var cpr = s.custom_primary || s.customprimary;
    var cse = s.custom_secondary || s.customsecondary;
    if (cpr) p.customPrimary = cpr;
    if (cse) p.customSecondary = cse;
    var csv = s.custom_saved || s.customsaved;
    if (csv != null) p.customSaved = (csv === '1' || csv === 'true' || csv === true);
    /* A device still saved on a retired third preset is migrated here so
       the next refresh also rewrites /etc/config/flux with the new pair. */
    if (p.palette === 'lava' || p.palette === 'solar-amber') {
      p.palette = 'volt-lime';
      var lcOld = function (v) { return String(v == null ? '' : v).toLowerCase(); };
      if ((lcOld(pc) === '#f59e0b' && lcOld(sc) === '#ef4444') ||
          (lcOld(pc) === '#ea580c' && lcOld(sc) === '#ca8a04')) {
        p.primary = '#65a30d'; p.secondary = '#0d9488';
      }
      migrateUciOnSync = true;
    }
    if (s.custom != null) p.custom = (s.custom === '1' || s.custom === 'true' || s.custom === true);
    else if (pc || sc) p.custom = true;

    var lp = (s.login_pulse != null) ? s.login_pulse : (s.loginpulse != null ? s.loginpulse : s.loginPulse);
    if (lp != null) p.loginPulse = !(lp === '0' || lp === 'false' || lp === false);
    var fs = s.font_scale || s.fontscale || s.fontScale;
    if (fs) p.fontScale = parseFloat(fs);
    var hf = s.hostname_font || s.hostfont || s.hostFont;
    if (hf) p.hostFont = hf;
    var rm = s.refresh_ms || s.refreshms || s.refreshMs;
    if (rm) p.refreshMs = parseInt(rm, 10);
    var cs = s.card_style || s.cardstyle || s.cardStyle;
    if (cs === 'compact' || cs === 'detailed' || cs === 'aggregate') p.cardStyle = cs;
    var le = s.login_effect || s.logineffect || s.loginEffect;
    if (le) p.loginEffect = le;

    var defs = F.CARD_DEFS || [];
    function parseIds(v) {
      var seen = {};
      return String(v == null ? '' : v).split(',').filter(Boolean).map(fromUciCard)
        .filter(function (id) {
          if (seen[id] || !defs.some(function (d) { return d.id === id; })) return false;
          seen[id] = 1; return true;
        });
    }
    var co = s.kpi_cards || s.cardsorder || s.cardsOrder;
    if (co) {
      var order = parseIds(co);
      defs.forEach(function (d) { if (order.indexOf(d.id) < 0) order.push(d.id); });
      var onRaw = (s.kpi_cards_on != null) ? s.kpi_cards_on
        : (s.cardson != null ? s.cardson : s.cardsOn);
      var onIds = onRaw != null ? parseIds(onRaw) : order;
      var cards = { order: order, on: {}, src: {}, v: 2 };
      order.forEach(function (id) { cards.on[id] = onIds.indexOf(id) >= 0; });
      if (F.Cards) F.Cards.set(cards);
      else { F.store.set('cards', cards); if (F.renderTop) F.renderTop(); }
    }
    return p;
  }

  /* Every page load re-reads UCI.  localStorage only paints the first frame;
     once the router answers, its values win and the cache is refreshed. */
  function syncFromUci() {
    if (dirty || !/^https?:/.test(location.protocol)) return Promise.resolve(false);
    return fetch(CGI + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.ok || !j.settings || dirty) return false;
        var p = normalizeUci(j.settings);
        /* UCI is authoritative: rebuild from DEFAULTS + UCI only so no stale
           localStorage key can linger after a theme/firmware upgrade. */
        cfg = sanitize(merge(clone(DEFAULTS), p));
        cacheAll();
        applyAll();
        broadcast();
        /* Retired-preset migration: flush the new pair back to UCI once so
           a later refresh (or another browser) sees the same values. */
        if (migrateUciOnSync) {
          migrateUciOnSync = false;
          saveToUci();
        }
        return true;
      })
      .catch(function () { return false; });
  }

  function saveAll() {
    /* Explicit Apply + Save: flush immediately instead of waiting on the
       debounce used by live edits. */
    cacheAll();
    applyAll();
    broadcast();
    clearTimeout(uciTimer);
    return saveToUci().then(function (ok) {
      if (F.toast) F.toast(ok
        ? F._('设置已保存，并同步到路由器 uci 配置')
        : F._('已保存到本机（未检测到路由器配置接口）'));
      return ok;
    });
  }

  function resetDefaults() {
    /* No explicit Apply button exists any more: a reset is a complete
       write-through to the router, just like any other live edit. */
    cfg = clone(DEFAULTS);
    if (F.KPI) F.KPI.set(F.KPI.DEFAULT);
    if (F.Cards) F.Cards.reset();
    else if (F.renderTop) F.renderTop();
    dirty = true;
    cacheAll();
    applyAll();
    broadcast();
    renderBody();
    refreshControls();
    clearTimeout(uciTimer);
    saveToUci().then(function (ok) {
      if (F.toast) F.toast(ok
        ? F._('已恢复默认设置，并同步到路由器 uci 配置')
        : F._('已恢复默认设置并保存到本机'));
    });
  }

  /* ==========================================================
     DRAWER UI
     ========================================================== */
  var wrap = null, scrollEl = null, cardsHost = null;

  function section(no, title, en) {
    var s = el('div', 'fl-set-sec');
    var h = el('div', 'fl-set-sec-head');
    h.appendChild(el('span', 'fl-set-sec-no', no));
    h.appendChild(el('strong', '', title));
    h.appendChild(el('small', '', en));
    s.appendChild(h);
    return s;
  }

  function segment(kind, items, cur, onPick) {
    /* Login effects use a 2x2 grid of independent cards — the same visual
       language as the hostname font picker — so unselected options no
       longer read as one fused segmented strip.  Buttons keep the
       fl-set-loginfx-btn class so refreshControls() still marks them. */
    var isFx = kind === 'loginfx';
    var seg = el('div', isFx ? 'fl-set-fx-grid' : 'fl-set-seg is-block');
    items.forEach(function (it) {
      var label = F._(it[1]);
      /* Optional third entry adds a one-line sub-caption (used by the
         three-way overview card style picker); other segments keep their
         exact single-line markup. */
      var b = el('button',
        'fl-set-' + kind + '-btn' + (String(it[0]) === String(cur) ? ' is-active' : ''),
        it[2] ? '' : label);
      b.type = 'button';
      b.setAttribute('data-v', String(it[0]));
      if (it[2]) {
        b.appendChild(el('span', 'fl-set-seg-main', label));
        b.appendChild(el('span', 'fl-set-seg-sub', F._(it[2])));
      }
      b.onclick = function () { onPick(it[0]); };
      seg.appendChild(b);
    });
    return seg;
  }

  function fieldRow(label, hint, control) {
    var row = el('div', 'fl-set-row');
    var l = el('div', 'fl-set-row-label');
    l.appendChild(el('strong', '', label));
    if (hint) l.appendChild(el('small', '', hint));
    row.appendChild(l);
    var ctl = el('div', 'fl-set-row-ctl');
    ctl.appendChild(control);
    row.appendChild(ctl);
    return row;
  }

  function stacked(title, meta, control) {
    var f = el('div', 'fl-set-field');
    var h = el('div', 'fl-set-field-head');
    h.appendChild(el('strong', '', title));
    if (meta) h.appendChild(el('small', '', meta));
    f.appendChild(h);
    f.appendChild(control);
    return f;
  }

  /* Login effects master switch gates the selector visibility.  Called on
     toggle and on every refresh so reset / first paint stay consistent. */
  function syncLoginFx() {
    var f = F.$('.fl-set-loginfx-field', wrap);
    if (!f) return;
    f.style.display = cfg.loginPulse ? '' : 'none';
    /* Hidden selector is still the DOM last-child, so drop the switch
       row's bottom hairline explicitly to avoid a dangling divider. */
    if (f.parentNode) f.parentNode.classList.toggle('is-fx-off', !cfg.loginPulse);
  }

  /* The custom divider + HEX pickers fold away behind the 8th swatch.  The
     height/opacity animation is CSS-driven so every preset click, UCI sync
     and reset ends in exactly the same state without rebuilding the DOM. */
  function syncCustomColors() {
    var w = F.$('.fl-set-custom-colors', wrap);
    if (!w) return;
    var open = !!cfg.custom;
    w.classList.toggle('is-collapsed', !open);
    w.setAttribute('aria-hidden', open ? 'false' : 'true');
  }

  /* Font picker: a 2-column grid showing only the font names in the neutral
     UI face so all six cards share identical metrics. */
  function fontPicker(cur, onPick) {
    var grid = el('div', 'fl-set-font-grid');
    HOST_FONTS.forEach(function (f) {
      var id = f[0], label = f[1];
      var b = el('button', 'fl-set-font-btn' + (id === cur ? ' is-active' : ''));
      b.type = 'button';
      b.setAttribute('data-v', id);
      b.appendChild(el('span', 'fl-set-font-name', F._(label)));
      b.onclick = function () { onPick(id); };
      grid.appendChild(b);
    });
    return grid;
  }

  function switchCtl(kind, checked, onChange) {
    var sw = el('label', 'fl-set-switch fl-set-' + kind + '-switch');
    var inp = el('input', '');
    inp.type = 'checkbox';
    inp.checked = checked;
    inp.onchange = function () { onChange(inp.checked); };
    sw.appendChild(inp);
    sw.appendChild(el('i'));
    return sw;
  }

  /* Picking one of the seven presets: apply its pair immediately, collapse
     the custom pickers and persist both the preset id and concrete colors.
     The day pair is stored canonically so a device has one stable value for
     primary_color / secondary_color in /etc/config/flux; the night pair is
     still applied live from PALETTES by pairOf(). */
  function applyPalette(id) {
    var p = findPalette(id);
    if (!p) return;
    cfg = sanitize(merge(clone(cfg), {
      palette: p.id, custom: false,
      primary: p.light[0], secondary: p.light[1]
    }));
    commit(true);
  }

  /* The eighth swatch restores the colours the user last saved, so switching
     to a preset and back never loses them.  On a device that has never edited
     a HEX box, adopt the pair currently on screen so the first activation
     does not flash a different colour, then persist it as the custom pair. */
  function activateCustom() {
    var cur = cfg.customSaved
      ? [cfg.customPrimary, cfg.customSecondary]
      : pairOf(effectiveMode());
    cfg = sanitize(merge(clone(cfg), {
      palette: CUSTOM_ID, custom: true,
      primary: cur[0], secondary: cur[1],
      customPrimary: cur[0], customSecondary: cur[1], customSaved: true
    }));
    commit(true);
  }

  /* Editing either HEX box (typing or the round picker) stays in custom mode
     with real-time preview; UCI writes are debounced by scheduleUciSave().
     The companion color comes from the remembered custom pair (not from the
     active preset), so editing one never snaps the other to a stale colour,
     and the new pair survives an arbitrary number of preset switches. */
  function setCustomColor(kind, v) {
    var cur = [cfg.customPrimary, cfg.customSecondary];
    var nextPrimary = kind === 'primary' ? v : cur[0];
    var nextSecondary = kind === 'secondary' ? v : cur[1];
    cfg = sanitize(merge(clone(cfg), {
      palette: CUSTOM_ID, custom: true,
      primary: nextPrimary, secondary: nextSecondary,
      customPrimary: nextPrimary, customSecondary: nextSecondary, customSaved: true
    }));
    commit(true);
  }

  function hexField(kind, label, value) {
    var f = el('div', 'fl-set-hex-field');
    f.appendChild(el('span', 'fl-set-hex-label', label));

    var box = el('div', 'fl-set-hex-box');
    var idx = kind === 'primary' ? 0 : 1;

    /* Left: monospace uppercase HEX, editable. */
    var txt = el('input', 'fl-set-hex-input');
    txt.type = 'text';
    txt.value = value.toUpperCase();
    txt.maxLength = 7;
    txt.spellcheck = false;
    txt.setAttribute('data-kind', kind);
    txt.setAttribute('autocomplete', 'off');
    txt.setAttribute('aria-label', label + ' ' + F._('HEX 色值'));
    txt.addEventListener('input', function () {
      var v = txt.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) setCustomColor(kind, v.toLowerCase());
    });
    txt.addEventListener('change', function () {
      var v = txt.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) setCustomColor(kind, v.toLowerCase());
      else txt.value = pairOf(effectiveMode())[idx].toUpperCase();
    });
    txt.addEventListener('blur', function () {
      txt.value = pairOf(effectiveMode())[idx].toUpperCase();
    });
    box.appendChild(txt);

    /* Right: 14px solid round dot.  The native color input is layered on
       top of it at 0 opacity, so clicking the dot opens the OS picker. */
    var dot = el('label', 'fl-set-hex-dot fl-set-hex-dot-' + kind);
    dot.style.setProperty('--dot', value);
    dot.setAttribute('title', F._('点击取色'));
    var picker = el('input', 'fl-set-hex-dot-input');
    picker.type = 'color';
    picker.value = value;
    picker.setAttribute('data-kind', kind);
    picker.addEventListener('input', function () { setCustomColor(kind, picker.value); });
    dot.appendChild(picker);
    box.appendChild(dot);

    f.appendChild(box);
    return f;
  }

  function closeResetConfirm() {
    var box = F.$('.fl-set-confirm', wrap || document.body);
    if (box && box.parentNode) box.parentNode.removeChild(box);
  }

  /* Minimal in-drawer confirmation — reset is destructive, so it never
     fires on the first click.  Escape / backdrop / 取消 all dismiss it. */
  function confirmReset() {
    if (!wrap || F.$('.fl-set-confirm', wrap)) return;
    var box = el('div', 'fl-set-confirm');
    var card = el('div', 'fl-set-confirm-card');
    card.appendChild(el('strong', '', F._('恢复默认设置？')));
    card.appendChild(el('p', '',
      F._('将清除本机与路由器上的全部主题设置，恢复为出厂默认值。此操作不可撤销。')));
    var acts = el('div', 'fl-set-confirm-acts');
    var cancel = el('button', 'fl-set-confirm-btn', F._('取消'));
    cancel.type = 'button';
    cancel.onclick = closeResetConfirm;
    var ok = el('button', 'fl-set-confirm-btn is-warn', F._('恢复默认'));
    ok.type = 'button';
    ok.onclick = function () { closeResetConfirm(); resetDefaults(); };
    acts.appendChild(cancel);
    acts.appendChild(ok);
    card.appendChild(acts);
    box.appendChild(card);
    box.onclick = function (e) { if (e.target === box) closeResetConfirm(); };
    wrap.appendChild(box);
    /* Add the visible state in the same task: a background/throttled tab
       must never leave the confirmation stuck at opacity 0. */
    box.classList.add('is-open');
    if (cancel.focus) cancel.focus();
  }

  function buildHead() {
    var h = el('div', 'fl-set-head');
    var ico = el('span', 'fl-set-head-ico');
    ico.appendChild(F.icon('precision-sliders', null, '1.75', 18));
    h.appendChild(ico);
    var txt = el('div', 'fl-set-head-txt');
    txt.appendChild(el('strong', '', F._('主题设置')));
    txt.appendChild(el('small', '', 'THEME SETTINGS'));
    h.appendChild(txt);

    /* Right-aligned tool cluster: reset sits immediately left of ×. */
    var acts = el('div', 'fl-set-head-acts');
    var reset = el('button', 'fl-set-reset', '');
    reset.type = 'button';
    reset.title = F._('恢复默认设置');
    reset.setAttribute('aria-label', F._('恢复默认设置'));
    reset.appendChild(F.icon('reset', null, '1.75', 15));
    reset.onclick = confirmReset;
    acts.appendChild(reset);

    var x = el('button', 'fl-set-close', '');
    x.type = 'button';
    x.title = F._('关闭');
    x.appendChild(F.icon('close'));
    x.onclick = closeSettings;
    acts.appendChild(x);

    h.appendChild(acts);
    return h;
  }

  /* Inline 16x16 SVG arrows — explicit geometry, no rotated chevrons. */
  function moveIcon(dir) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', dir === 'up'
      ? 'M8 2.6 14 9.4h-3.7V14H5.7V9.4H2z'
      : 'M8 13.4 2 6.6h3.7V2h4.6v4.6H14z');
    p.setAttribute('fill', '#334155');
    svg.appendChild(p);
    return svg;
  }

  function moveCard(id, dir) {
    if (F.KPI && F.KPI.style() === 'aggregate') return;
    if (!F.Cards || !F.Cards.move(id, dir)) return;
    renderCards();                 // background dashboard already re-rendered
    markChanged();
  }

  var cardCapEl = null;
  var cardsSubEl = null;

  function isAggregateCards() {
    return !!(F.KPI && F.KPI.style() === 'aggregate');
  }

  function updateCardCap() {
    if (!cardCapEl || !F.Cards) return;
    /* Aggregate mode has no 10-slot visibility grid: hide the count / "at
       limit" line entirely instead of showing a notice that contradicts the
       disabled checkboxes. */
    if (isAggregateCards()) {
      cardCapEl.hidden = true;
      cardCapEl.textContent = '';
      cardCapEl.classList.remove('is-max');
      return;
    }
    cardCapEl.hidden = false;
    var cc = cardsCfg();
    var n = cc.order.filter(function (id) { return cc.on[id] !== false; }).length;
    var cap = F.CARD_LIMIT || 10;
    cardCapEl.textContent = n >= cap
      ? F.fmt(F._('已达上限 %d 个'), cap)
      : F.fmt(F._('已启用 %d / %d 个'), n, cap);
    cardCapEl.classList.toggle('is-max', n >= cap);
  }

  function renderCards() {
    if (!cardsHost) return;
    cardsHost.innerHTML = '';
    var c = cardsCfg();
    var defs = F.CARD_DEFS || [];
    var agg = isAggregateCards();
    var lockMsg = F._('聚合模式结构固定，卡片显隐与排序不可调整');

    /* A single quiet line that reports the enabled count and, when the strip
       is full, the soft "at limit" notice — hidden while aggregate is active. */
    cardCapEl = el('div', 'fl-set-card-cap');
    cardsHost.appendChild(cardCapEl);
    updateCardCap();

    /* Aggregate mode fixes both visibility and order: disable every control
       (native disabled keeps them out of the tab order), show one lock note,
       and preserve the compact/detailed on/order state untouched. */
    cardsHost.classList.toggle('is-aggregate', agg);
    if (cardsSubEl) cardsSubEl.hidden = agg;
    if (agg) {
      var note = el('div', 'fl-set-card-agg-note');
      note.appendChild(F.icon('lock', 'fl-set-card-agg-ico'));
      note.appendChild(document.createTextNode(lockMsg));
      cardsHost.appendChild(note);
    }

    /* Two-column grid: rows are appended in the canonical order and CSS
       places them left-to-right, top-to-bottom, so ↑↓ / drag ordering stays
       exactly the same as before. */
    var list = el('div', 'fl-set-card-grid' + (agg ? ' is-aggregate' : ''));
    cardsHost.appendChild(list);

    c.order.forEach(function (id, i) {
      var d = defs.filter(function (x) { return x.id === id; })[0];
      if (!d) return;
      var off = c.on[id] === false;
      var row = el('div', 'fl-set-card-row' + (off ? ' is-off' : '') + (agg ? ' is-fixed-order' : ''));
      row.setAttribute('data-id', id);
      row.setAttribute('draggable', agg ? 'false' : 'true');
      if (agg) row.title = lockMsg;

      var cardName = F.cardName(id);
      var cb = el('input', 'fl-set-card-cb');
      cb.type = 'checkbox';
      cb.checked = !off;
      if (agg) {
        cb.disabled = true;
        cb.tabIndex = -1;
        cb.title = lockMsg;
        cb.setAttribute('aria-label', cardName + ' · ' + lockMsg);
      } else {
        cb.title = F.fmt(F._('显示 / 隐藏 %s'), cardName);
        cb.setAttribute('aria-label', F.fmt(F._('显示 %s'), cardName));
        cb.onchange = function () {
          F.Cards.toggle(id, cb.checked);   // live preview on background strip
          row.classList.toggle('is-off', !cb.checked);
          updateCardCap();
          markChanged();
        };
      }
      row.appendChild(cb);
      row.appendChild(el('span', 'fl-set-card-name', cardName));

      var up = el('button', 'fl-set-card-move' + (i === 0 ? ' is-edge' : ''), '');
      up.type = 'button';
      if (agg || i === 0) up.disabled = true;
      if (agg) {
        up.title = lockMsg;
        up.setAttribute('aria-label', cardName + ' · ' + lockMsg);
      } else {
        up.title = F.fmt(F._('上移 %s'), cardName);
        up.setAttribute('aria-label', F.fmt(F._('上移 %s'), cardName));
        up.onclick = function () { moveCard(id, -1); };
      }
      up.appendChild(moveIcon('up'));

      var dn = el('button', 'fl-set-card-move' + (i === c.order.length - 1 ? ' is-edge' : ''), '');
      dn.type = 'button';
      if (agg || i === c.order.length - 1) dn.disabled = true;
      if (agg) {
        dn.title = lockMsg;
        dn.setAttribute('aria-label', cardName + ' · ' + lockMsg);
      } else {
        dn.title = F.fmt(F._('下移 %s'), cardName);
        dn.setAttribute('aria-label', F.fmt(F._('下移 %s'), cardName));
        dn.onclick = function () { moveCard(id, 1); };
      }
      dn.appendChild(moveIcon('down'));

      row.appendChild(up);
      row.appendChild(dn);

      /* Whole-row drag sorting — disabled and greyed out in aggregate mode. */
      if (!agg) {
        row.ondragstart = function (e) {
          e.dataTransfer.setData('text/plain', id);
          e.dataTransfer.effectAllowed = 'move';
          row.classList.add('dragging');
        };
        row.ondragend = function () { row.classList.remove('dragging'); clearDropHints(); };
        row.ondragover = function (e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; row.classList.add('dragover'); };
        row.ondragleave = function () { row.classList.remove('dragover'); };
        row.ondrop = function (e) {
          e.preventDefault();
          row.classList.remove('dragover');
          var from = e.dataTransfer.getData('text/plain');
          if (from && from !== id && F.Cards.reorder(from, id)) {
            renderCards();
            markChanged();
          }
        };
      }

      list.appendChild(row);
    });
  }

  function clearDropHints() {
    if (!cardsHost) return;
    F.$$('.fl-set-card-row', cardsHost).forEach(function (r) { r.classList.remove('dragging', 'dragover'); });
  }

  function renderBody() {
    if (!scrollEl) return;
    scrollEl.innerHTML = '';
    cardsHost = null;
    cardsSubEl = null;

    /* ---- 01 仪表盘与卡片布局 (highest frequency, always on top) ------ */
    var s1 = section('01', F._('仪表盘与卡片布局'), 'DASHBOARD & CARDS');
    s1.classList.add('fl-set-sec-dashboard');

    var kpiStyle = cfg.cardStyle;
    /* v3.9.176 — pass RAW msgids only.  segment() calls F._(it[1]) itself;
       pre-translating here produced F._(F._(msgid)), which appended the source
       Chinese to the English ("Detailed (3-section) 详细（三部分）").  Short
       one-word labels also stay on a single line inside the segmented button. */
    var kpiField = stacked(F._('概览卡片样式'), '',
      segment('kpi',
        [['compact', '紧凑', '经典双行十卡'],
         ['detailed', '详细', '三段信息卡片'],
         ['aggregate', '聚合', '流量主卡 + 状态带']],
        kpiStyle,
        function (v) {
          if (F.KPI) F.KPI.set(v);       // live preview on background strip
          cfg.cardStyle = v;
          markChanged();
          refreshControls();
          renderCards();                 // sync drag-disabled state + note
        }));
    kpiField.classList.add('fl-set-kpi-field');
    s1.appendChild(kpiField);

    cardsHost = el('div', 'fl-set-cards');
    var cardsField = stacked(F._('顶部状态卡片'),
      F._('勾选显隐 · ↑↓ 调整顺序 · 整行拖拽排序'), cardsHost);
    cardsSubEl = cardsField.querySelector('.fl-set-field-head small');
    renderCards();
    s1.appendChild(cardsField);
    scrollEl.appendChild(s1);

    /* ---- 02 外观与双色主题 -------------------------------------------- */
    var s2 = section('02', F._('外观与双色主题'), 'APPEARANCE');
    s2.classList.add('fl-set-sec-appearance');

    /* 1) Full-width 3-way mode segmented control, no extra title above it. */
    var modeField = el('div', 'fl-set-field fl-set-field-mode');
    modeField.appendChild(segment('mode', MODES, cfg.mode, function (v) {
      cfg = sanitize(merge(clone(cfg), { mode: v })); commit(true);
    }));
    s2.appendChild(modeField);

    /* 2) 4x2 grid: seven dual-color capsules + the eighth custom gateway. */
    var palField = el('div', 'fl-set-field fl-set-field-palettes');
    var palHead = el('div', 'fl-set-field-head fl-set-title-13');
    palHead.appendChild(el('strong', '', F._('预设配色')));
    palHead.appendChild(el('small', '', 'PRESETS'));
    palField.appendChild(palHead);

    var pmode = effectiveMode();
    var pal = el('div', 'fl-set-palettes');
    PALETTES.forEach(function (p) {
      var pair = p[pmode] || p.light;
      var b = el('button', 'fl-set-palette' + (!cfg.custom && cfg.palette === p.id ? ' is-active' : ''), '');
      b.type = 'button';
      b.setAttribute('data-id', p.id);
      b.setAttribute('aria-label', F._(p.name));
      b.setAttribute('title', F._(p.name) + ' · ' + pair[0].toUpperCase() + ' / ' + pair[1].toUpperCase());

      var sw = el('span', 'fl-set-pal-swatch');
      var left = el('i', 'fl-set-pal-half');
      left.style.background = pair[0];
      var right = el('i', 'fl-set-pal-half');
      right.style.background = pair[1];
      /* Centred 16px white dot with a primary-coloured check, sitting in the
         exact middle of the LEFT (primary) half. */
      var ck = el('span', 'fl-set-pal-check');
      ck.appendChild(F.icon('check', '', '2.6'));
      left.appendChild(ck);
      sw.appendChild(left);
      sw.appendChild(right);
      b.appendChild(sw);

      b.onclick = function () { applyPalette(p.id); };
      pal.appendChild(b);
    });

    /* Eighth swatch: same 40px capsule / 8px radius / active outline as the
       presets, but a dotted inner frame + palette glyph marks it as the
       gateway to the manual pickers below. */
    var cb = el('button', 'fl-set-palette fl-set-palette-custom' + (cfg.custom ? ' is-active' : ''), '');
    cb.type = 'button';
    cb.setAttribute('data-id', CUSTOM_ID);
    cb.setAttribute('aria-label', F._('自定义'));
    cb.setAttribute('title', F._('自定义主色与辅色'));
    var ci = el('span', 'fl-set-pal-custom-inner');
    ci.appendChild(F.icon('palette', 'fl-set-pal-custom-ico', '1.7', 16));
    cb.appendChild(ci);
    cb.onclick = activateCustom;
    pal.appendChild(cb);

    palField.appendChild(pal);
    s2.appendChild(palField);

    /* 3) The divider + HEX pickers live in one collapsible wrapper; it stays
       collapsed for every preset and only opens for the custom swatch. */
    var customWrap = el('div', 'fl-set-custom-colors');
    customWrap.appendChild(el('div', 'fl-set-custom-divider'));
    var hexWrap = el('div', 'fl-set-field fl-set-field-hex');
    var cur = pairOf(effectiveMode());
    var hexGrid = el('div', 'fl-set-hex-grid');
    hexGrid.appendChild(hexField('primary', F._('主色'), cur[0]));
    hexGrid.appendChild(hexField('secondary', F._('辅色'), cur[1]));
    hexWrap.appendChild(hexGrid);
    customWrap.appendChild(hexWrap);
    s2.appendChild(customWrap);

    /* 4) Login effects master switch — the selector below is only shown
       while the switch is ON; turning it OFF also stops every animation on
       the login page (see login.js / login.css data-flux-login-pulse). */
    var pulseRow = fieldRow(F._('登录页特效开关'), null,
      switchCtl('pulse', cfg.loginPulse, function (on) {
        cfg.loginPulse = on;
        syncLoginFx();
        commit(true);
      }));
    pulseRow.classList.add('fl-set-pulse-row');
    s2.appendChild(pulseRow);

    var fxField = stacked(F._('登录页背景动效'), null,
      segment('loginfx', LOGIN_EFFECTS, cfg.loginEffect, function (v) {
        cfg.loginEffect = v;
        mirrorLoginEffectUci(v);
        commit(true);
      }));
    fxField.classList.add('fl-set-loginfx-field');
    s2.appendChild(fxField);

    /* Health alerts master switch + acknowledged / snoozed list (restore one
       by one).  Persisted via F.HealthAlerts -> localStorage, never reset by
       re-login or theme changes. */
    if (F.HealthAlerts) {
      var healthRow = fieldRow(F._('健康提醒'), F._('异常时在顶栏铃铛显示角标与浏览器标题提示'),
        switchCtl('health', F.HealthAlerts.enabled, function (on) {
          F.HealthAlerts.setEnabled(on);
          renderHealthAck();
        }));
      s2.appendChild(healthRow);

      var ackList = el('div', 'fl-set-health-list');
      var ackField = stacked(F._('已忽略的提醒'), null, ackList);
      s2.appendChild(ackField);

      var renderHealthAck = function () {
        ackList.textContent = '';
        var items = F.HealthAlerts.dismissedList();
        if (!items.length) {
          ackList.appendChild(el('div', 'fl-set-health-empty', F._('暂无已忽略的提醒')));
          return;
        }
        var active = F.HealthAlerts.all || [];
        items.forEach(function (it) {
          var found = active.filter(function (a) { return a.id === it.id; })[0];
          var desc = found ? F.HealthAlerts.messageOf(found)
            : (it.id.indexOf('port-') === 0 ? F._('网口协商异动提醒')
              : (it.id.indexOf('weak:') === 0 ? F._('弱信号提醒')
                : (it.id === 'wan:cgnat' ? F._('CGNAT 状态提示')
                  : (it.id === 'ipv6-missing' ? F._('IPv6 未就绪提示') : it.id))));
          var rowEl = el('div', 'fl-set-health-row');
          var label = el('span', '', desc + (it.kind === 'snooze' ? ' · ' + F._('忽略24小时') : ''));
          label.title = desc;
          var btn = el('button', 'fl-set-health-restore', F._('恢复'));
          btn.type = 'button';
          btn.onclick = function () { F.HealthAlerts.restore(it.id); };
          F.add(rowEl, [label, btn]);
          ackList.appendChild(rowEl);
        });
      };
      F.HealthAlerts.onDismissListChange(renderHealthAck);
      renderHealthAck();
    }
    scrollEl.appendChild(s2);

    /* ---- 03 字体与全局密度 -------------------------------------------- */
    var s3 = section('03', F._('字体与全局密度'), 'TYPOGRAPHY & DENSITY');
    s3.appendChild(stacked(F._('全站字体'), F._('全站跟随所选字体 · 上网信息/接口/客户端列表锁定易读字体'),
      fontPicker(cfg.hostFont, function (v) {
        cfg = sanitize(merge(clone(cfg), { hostFont: v })); commit(true);
      })));

    /* Font scale sits directly above the live preview so picking a size and
       reading its effect happen in one uninterrupted glance. */
    s3.appendChild(stacked(F._('字号档位'), '--font-scale',
      segment('scale', SCALES, cfg.fontScale, function (v) {
        cfg = sanitize(merge(clone(cfg), { fontScale: parseFloat(v) })); commit(true);
      })));

    var pv = el('div', 'fl-set-preview');
    /* Selected-face row: shows the font picked in 全站字体, rendered in that
       exact face, with the picked font name on the right. */
    var l0 = el('div', 'fl-set-preview-font');
    l0.appendChild(el('span', 'fl-set-preview-face', F._('OpenWrt · 主机 01')));
    l0.appendChild(el('span', 'fl-set-preview-fontname', ''));
    var l1 = el('div', 'fl-set-preview-line1');
    l1.appendChild(el('span', 'fl-set-preview-num mono', '12.34'));
    l1.appendChild(el('span', 'fl-set-preview-tag fl-set-preview-val', cfg.fontScale.toFixed(1) + '×'));
    var l2 = el('div', 'fl-set-preview-line2');
    l2.appendChild(el('span', 'fl-set-preview-body', F._('正文 / 数值')));
    l2.appendChild(el('span', 'fl-set-preview-menu', F._('菜单 Tab')));
    l2.appendChild(el('span', 'fl-set-preview-badge', 'MAC · 10PX'));
    pv.appendChild(l0);
    pv.appendChild(l1);
    pv.appendChild(l2);
    s3.appendChild(stacked(F._('实时预览'), F._('所选字体 + 三层联动'), pv));

    var rule = el('div', 'fl-set-row-label');
    rule.appendChild(el('small', '',
      F._('① 核心数值 / 正文 / CBI 表单：1:1 联动　② 侧栏菜单与二级 Tab：阻尼微调，防折行　③ 徽章 / MAC / 坐标轴：固定 10~11px')));
    var ruleWrap = el('div', 'fl-set-field');
    ruleWrap.appendChild(rule);
    s3.appendChild(ruleWrap);

    /* Row-density control removed: the standard row height is fixed and no
       longer user-adjustable. Telemetry refresh stays here. */
    s3.appendChild(fieldRow(F._('实时流量刷新频率'), F._('仪表盘遥测轮询间隔'),
      segment('refresh', REFRESH, cfg.refreshMs, function (v) {
        cfg = sanitize(merge(clone(cfg), { refreshMs: parseInt(v, 10) })); commit(true);
      })));
    scrollEl.appendChild(s3);
  }

  /* Incremental sync — never rebuilds the body, so a color picker being
     dragged keeps its focus and the drawer never jumps while interacting. */
  function refreshControls() {
    if (!wrap) return;
    function mark(kind, val) {
      F.$$('.fl-set-' + kind + '-btn', wrap).forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-v') === String(val));
      });
    }
    mark('mode', cfg.mode);
    mark('scale', cfg.fontScale);
    mark('refresh', cfg.refreshMs);
    mark('loginfx', cfg.loginEffect);
    F.$$('.fl-set-font-btn', wrap).forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-v') === cfg.hostFont);
    });
    /* Keep the live-preview selected-face row in sync with the font picker. */
    var face = F.$('.fl-set-preview-face', wrap);
    var fname = F.$('.fl-set-preview-fontname', wrap);
    if (face && fname) {
      var stack = HOST_FONT_STACKS[cfg.hostFont] || HOST_FONT_STACKS.default;
      var meta = HOST_FONTS.filter(function (f) { return f[0] === cfg.hostFont; })[0] || HOST_FONTS[0];
      face.style.setProperty('font-family', stack + ', var(--font-cjk), sans-serif', 'important');
      fname.textContent = F._(meta[1]);
    }
    /* KPI density lives outside the settings bundle but shares the same
       segmented-control markup, so mark() works unchanged. */
    if (F.KPI) mark('kpi', F.KPI.style());

    /* Capsules: repaint the 50/50 swatch for the ACTIVE mode (aurora has a
       distinct night pair) and re-mark the selected preset. */
    var pmode = effectiveMode();
    F.$$('.fl-set-palette', wrap).forEach(function (b) {
      var id = b.getAttribute('data-id');
      b.classList.toggle('is-active', id === cfg.palette);
      var p = findPalette(id);
      if (!p) return;                       /* the custom gateway has no halves */
      var pair = p[pmode] || p.light;
      var halves = b.querySelectorAll('.fl-set-pal-half');
      if (halves[0]) halves[0].style.background = pair[0];
      if (halves[1]) halves[1].style.background = pair[1];
    });

    var ps = F.$('.fl-set-pulse-switch input', wrap);
    if (ps) ps.checked = cfg.loginPulse;
    syncLoginFx();

    /* HEX boxes mirror the pair actually in effect, so a day/night flip
       updates them too.  Never overwrite a field being typed into. */
    var cur = pairOf(pmode);
    ['primary', 'secondary'].forEach(function (kind, i) {
      var t = F.$('.fl-set-hex-input[data-kind="' + kind + '"]', wrap);
      if (t && document.activeElement !== t) t.value = cur[i].toUpperCase();
      var d = F.$('.fl-set-hex-dot-' + kind, wrap);
      if (d) d.style.setProperty('--dot', cur[i]);
      var p = F.$('.fl-set-hex-dot-' + kind + ' input', wrap);
      if (p && p.value !== cur[i]) p.value = cur[i];
    });

    syncCustomColors();

    var val = F.$('.fl-set-preview-val', wrap);
    if (val) val.textContent = cfg.fontScale.toFixed(1) + '×';
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    if (F.$('.fl-set-confirm', wrap || document.body)) { closeResetConfirm(); return; }
    closeSettings();
  }

  function openSettings() {
    if (wrap) return;
    if (F.closeCardsPanel) F.closeCardsPanel();

    wrap = el('div', 'fl-set-wrap');
    var bd = el('div', 'fl-set-backdrop');
    bd.onclick = closeSettings;
    var dr = el('div', 'fl-set-drawer');
    dr.appendChild(buildHead());
    scrollEl = el('div', 'fl-set-scroll');
    renderBody();
    dr.appendChild(scrollEl);
    wrap.appendChild(bd);
    wrap.appendChild(dr);
    document.body.appendChild(wrap);

    requestAnimationFrame(function () { if (wrap) wrap.classList.add('is-open'); });
    document.addEventListener('keydown', onKey);
    refreshControls();
  }

  function closeSettings() {
    if (!wrap) return;
    var w = wrap;
    wrap = null; scrollEl = null; cardsHost = null;
    if (F.HealthAlerts) F.HealthAlerts.onDismissListChange(null);
    w.classList.remove('is-open');
    document.removeEventListener('keydown', onKey);
    setTimeout(function () { if (w.parentNode) w.remove(); }, 320);
  }

  function toggleSettings() { if (wrap) closeSettings(); else openSettings(); }

  F.openSettings = openSettings;
  F.closeSettings = closeSettings;
  F.toggleSettings = toggleSettings;

  /* ==========================================================
     BOOT + LEGACY API WRAPPING
     ----------------------------------------------------------
     flux.js is loaded synchronously in <head>, so applying here (before
     first paint) prevents any light/dark or accent flash.  The v2 engine
     is wrapped afterwards so every existing call site — top-bar mode
     buttons, palette button, F.initTheme() in boot() — routes into the
     single settings engine instead of overwriting it.
     ========================================================== */
  function initSettings() {
    applyAll();
    /* Normalise the first-paint cache on every load so a retired preset id
       or a stale colour pair cannot survive a refresh even when the router
       bridge is unreachable (e.g. offline preview or a failed UCI GET). */
    cacheAll();
    broadcast();

    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () { if (cfg.mode === 'auto') commit(false); };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }

    /* UCI is authoritative on every load, not just the first visit.  The
       localStorage cache has already painted the first frame above; this
       re-read makes another browser/device pick up the router-wide choice. */
    syncFromUci();
  }

  /* Immediate first apply (no DOMContentLoaded wait). */
  applyAll();

  F.applyTheme = applyAll;
  F.effectiveMode = effectiveMode;
  F.initTheme = initSettings;
  F.setMode = function (m) {
    cfg = sanitize(merge(clone(cfg), { mode: m }));
    commit(true);
  };
  /* The old floating preset popover is replaced by the full drawer. */
  F.toggleThemePanel = function () { toggleSettings(); };
  F.closeThemePanel = function () { closeSettings(); };
  /* Neutralise the v2 preset/color setters so no stray call can fight us. */
  F.setPreset = function (id) { applyPalette(id); };
  F.setMono = function () { /* superseded by the custom-color switch */ };
  F.setPrimary = function (h) { setCustomColor('primary', h); };
  F.setSecondary = function (h) { setCustomColor('secondary', h); };
})(window.Flux);

