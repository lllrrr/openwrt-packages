/* luci-theme-flux — theme engine: mode, presets, custom colors, mono auto-pair */
(function (F) {
  'use strict';

  const PRESETS = [
    { id: 'cyan',    name: F._('青蓝 · 靛紫'), light: ['#0891b2', '#4f46e5'], dark: ['#06b6d4', '#818cf8'] },
    { id: 'emerald', name: F._('翡翠森绿'),   light: ['#059669', '#34d399'], dark: ['#10b981', '#6ee7b7'] },
    { id: 'cobalt',  name: F._('极客钴蓝'),   light: ['#2563eb', '#38bdf8'], dark: ['#3b82f6', '#7dd3fc'] },
    { id: 'violet',  name: F._('幻夜紫罗兰'), light: ['#7c3aed', '#a78bfa'], dark: ['#8b5cf6', '#c4b5fd'] },
    { id: 'amber',   name: F._('琥珀熔金'),   light: ['#d97706', '#fbbf24'], dark: ['#f59e0b', '#fcd34d'] },
    { id: 'slate',   name: F._('石墨银灰'),   light: ['#334155', '#94a3b8'], dark: ['#64748b', '#cbd5e1'] }
  ];
  F.PRESETS = PRESETS;

  const state = {
    mode: F.store.get('mode', 'auto'),          // auto | light | dark
    preset: F.store.get('preset', 'cyan'),
    mono: F.store.get('mono', false),
    custom: F.store.get('custom', null)          // {light:[p,s], dark:[p,s]} or null
  };
  F.themeState = state;

  function systemDark() { return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches; }
  function effectiveMode() { return state.mode === 'auto' ? (systemDark() ? 'dark' : 'light') : state.mode; }
  F.effectiveMode = effectiveMode;

  /* ---------- color math ---------- */
  function hex2rgb(h) {
    h = h.replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function rgb2hex(r, g, b) {
    return '#' + [r, g, b].map(v => F.clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  }
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0, s = 0, l = (max + min) / 2;
    if (d) {
      s = l > .5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return [h * 360, s, l];
  }
  function hsl2rgb(h, s, l) {
    h = (h % 360 + 360) % 360 / 360;
    if (s === 0) { const v = l * 255; return [v, v, v]; }
    const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const f = t => {
      t = (t + 1) % 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
  }
  F.hueOf = function (hex) { const [r, g, b] = hex2rgb(hex); return Math.round(rgb2hsl(r, g, b)[0]); };
  /* 同色系自动配色：保持 H，亮度 +18%，饱和度微调确保在亮/暗底都清晰 */
  F.autoPair = function (primary) {
    const [r, g, b] = hex2rgb(primary);
    let [h, s, l] = rgb2hsl(r, g, b);
    l = F.clamp(l + 0.18, 0, 0.95);
    s = F.clamp(s * 0.95, 0.25, 1);
    const [R, G, B] = hsl2rgb(h, s, l);
    return rgb2hex(R, G, B);
  };

  function currentPair() {
    const mode = effectiveMode();
    if (state.custom) return state.custom[mode] || state.custom.light;
    const p = PRESETS.find(x => x.id === state.preset) || PRESETS[0];
    return mode === 'dark' ? p.dark : p.light;
  }
  F.currentPair = currentPair;

  function apply() {
    /* v3.8: the unified Theme Settings engine (10-settings.js) owns mode,
       accents, type scale and density.  Any legacy call path that reaches
       this closure must delegate instead of overwriting those variables. */
    if (F.Settings && F.Settings.apply) { F.Settings.apply(); return; }
    const mode = effectiveMode();
    document.documentElement.setAttribute('data-mode', mode);
    document.documentElement.setAttribute('data-theme', state.preset);
    const [primary, secondary] = currentPair();
    const root = document.documentElement.style;
    root.setProperty('--theme-primary', primary);
    root.setProperty('--theme-secondary', secondary);
    var ink = F.accentContrast ? F.accentContrast(primary) : null;
    if (ink) {
      root.setProperty('--accent-fg', ink.fg);
      root.setProperty('--accent-shadow', ink.shadow);
    }
    document.dispatchEvent(new CustomEvent('flux:themechange', { detail: { mode, preset: state.preset, primary, secondary } }));
  }
  F.applyTheme = apply;

  function persist() {
    F.store.set('mode', state.mode);
    F.store.set('preset', state.preset);
    F.store.set('mono', state.mono);
    F.store.set('custom', state.custom);
  }

  /* ---- Mobile single-button mode cycle -------------------------------
     Desktop keeps the 3-way .fl-mode-seg; at <=640px CSS hides that segment
     and shows .fl-mode-cycle instead.  Tapping the cycle button walks
     auto -> light -> dark (跟随系统 → 日间 → 夜间), and its icon/title always
     mirror the authoritative mode from F.Settings (UCI-backed), so changes
     made in the settings drawer stay in sync.  Shared by the standalone
     header (09-app.js) and the LuCI shell (flux-menu.js). */
  var CYCLE_ORDER = ['auto', 'light', 'dark'];
  var CYCLE_ICON = { light: 'sun', dark: 'moon', auto: 'auto' };
  var CYCLE_TITLE = { light: '日间', dark: '夜间', auto: '自动跟随系统' };
  var cycleBtn = null;

  function cycleMode() {
    var v = (F.Settings && F.Settings.get) ? F.Settings.get().mode : state.mode;
    return CYCLE_ORDER.indexOf(v) >= 0 ? v : 'auto';
  }
  function paintCycle() {
    if (!cycleBtn || !cycleBtn.isConnected) return;
    var m = cycleMode();
    cycleBtn.dataset.mode = m;
    var title = F._('切换显示模式') + ' · ' + F._(CYCLE_TITLE[m]);
    cycleBtn.title = F._('外观模式');
    cycleBtn.setAttribute('aria-label', title);
    cycleBtn.textContent = '';
    cycleBtn.appendChild(F.icon(CYCLE_ICON[m]));
  }
  if (!F._modeCycleBound) {
    document.addEventListener('flux:themechange', paintCycle);
    document.addEventListener('flux:settingschange', paintCycle);
    F._modeCycleBound = true;
  }
  F.mountModeCycle = function (tools) {
    if (!tools || !F.el || !F.icon) return null;
    var b = F.el('button', 'fl-icon-btn fl-mode-cycle', '');
    b.type = 'button';
    b.onclick = function (e) {
      e.stopPropagation();
      var i = CYCLE_ORDER.indexOf(cycleMode());
      F.setMode(CYCLE_ORDER[(i + 1) % CYCLE_ORDER.length]);
      paintCycle();
    };
    tools.appendChild(b);
    cycleBtn = b;
    paintCycle();
    return b;
  };

  F.setMode = function (mode) { state.mode = mode; persist(); apply(); };
  F.setPreset = function (id) {
    state.preset = id;
    state.custom = null;
    const p = PRESETS.find(x => x.id === id);
    if (p && state.mono) {
      state.custom = {
        light: [p.light[0], F.autoPair(p.light[0])],
        dark: [p.dark[0], F.autoPair(p.dark[0])]
      };
    }
    persist(); apply(); renderPanel();
  };
  F.setMono = function (on) {
    state.mono = !!on;
    if (state.mono) {
      const [p] = currentPair();
      state.custom = { light: [p, F.autoPair(p)], dark: [p, F.autoPair(p)] };
    } else {
      state.custom = null;
    }
    persist(); apply(); renderPanel();
  };
  F.setPrimary = function (hex, applyNow) {
    const mode = effectiveMode();
    const secondary = state.mono ? F.autoPair(hex) : (state.custom ? state.custom[mode][1] : currentPair()[1]);
    if (!state.custom) state.custom = { light: currentPair().slice(), dark: currentPair().slice() };
    state.custom[mode] = [hex, secondary];
    if (applyNow) { persist(); apply(); }
  };
  F.setSecondary = function (hex, applyNow) {
    const mode = effectiveMode();
    if (!state.custom) state.custom = { light: currentPair().slice(), dark: currentPair().slice() };
    state.custom[mode][1] = hex;
    if (applyNow) { persist(); apply(); }
  };

  /* ---------- theme popover ---------- */
  let panel, applied;

  function swatch(pair) {
    return F.el('span', 'fl-sw-pair', '').appendChild; // placeholder avoided below
  }
  function presetButton(p) {
    const b = F.el('button', 'fl-preset' + (state.preset === p.id && !state.custom ? ' is-active' : ''), '');
    b.type = 'button';
    b.title = p.name;
    const dots = F.el('span', 'fl-preset-dots');
    dots.appendChild(F.el('i', '', '')).style.background = p.light[0];
    dots.appendChild(F.el('i', '', '')).style.background = p.light[1];
    b.appendChild(dots);
    b.appendChild(F.el('span', 'fl-preset-name', p.name));
    b.onclick = () => { F.setPreset(p.id); renderPanel(); };
    return b;
  }

  function renderPanel() {
    if (!panel) return;
    const body = F.$('.fl-panel-body', panel);
    body.innerHTML = '';

    body.appendChild(F.el('div', 'fl-panel-h', F._('主题与配色自定义')));

    const grid = F.el('div', 'fl-preset-grid');
    PRESETS.forEach(p => grid.appendChild(presetButton(p)));
    body.appendChild(grid);
    body.appendChild(F.el('div', 'fl-panel-sep'));

    const monoRow = F.el('label', 'fl-toggle-row');
    const monoInput = F.el('input', ''); monoInput.type = 'checkbox'; monoInput.checked = state.mono;
    monoInput.onchange = () => { F.setMono(monoInput.checked); };
    const sw = F.el('span', 'fl-switch'); sw.appendChild(monoInput); sw.appendChild(F.el('i'));
    const monoText = F.add(F.el('span', 'fl-toggle-text'), [
      F.el('strong', '', F._('同色系自动配色')),
      F.el('small', '', F._('固定色相 H，亮度 +18% 自动生成辅色'))
    ]);
    F.add(monoRow, [sw, monoText]);
    body.appendChild(monoRow);

    const [primary, secondary] = currentPair();
    const hueRow = F.el('div', 'fl-hue-row');
    const hueLabel = F.el('span', 'fl-field-label', F._('色相'));
    const hue = F.el('input', 'fl-hue'); hue.type = 'range'; hue.min = 0; hue.max = 360; hue.value = F.hueOf(primary);
    hue.style.setProperty('--hue-color', primary);
    hue.oninput = F.debounce(e => {
      const [r, g, b] = hsl2rgb(+e.target.value, 0.72, 0.5);
      F.setPrimary(rgb2hex(r, g, b), false);
      const pp = currentPair();
      F.$('.fl-color-primary', panel).value = pp[0];
      F.$('.fl-color-secondary', panel).value = pp[1];
      F.$('.fl-color-primary', panel).style.background = pp[0];
      F.$('.fl-color-secondary', panel).style.background = pp[1];
      if (F.$('.fl-hue', panel)) F.$('.fl-hue', panel).style.setProperty('--hue-color', pp[0]);
    }, 30);
    hue.onchange = () => { F.setPrimary(F.$('.fl-color-primary', panel).value, true); F.applyTheme(); };
    F.add(hueRow, [hueLabel, hue, F.el('span', 'fl-hue-val mono', hue.value + '°')]);
    body.appendChild(hueRow);

    const colors = F.el('div', 'fl-colors');
    const cp = F.el('input', 'fl-color fl-color-primary'); cp.type = 'color'; cp.value = primary;
    cp.oninput = () => { F.setPrimary(cp.value, false); const pp = currentPair(); cs.value = pp[1]; };
    cp.onchange = () => F.applyTheme();
    const cs = F.el('input', 'fl-color fl-color-secondary'); cs.type = 'color'; cs.value = secondary;
    cs.disabled = state.mono;
    cs.oninput = () => F.setSecondary(cs.value, false);
    cs.onchange = () => F.applyTheme();
    [[F._('主色'), cp], [F._('辅色'), cs]].forEach(([label, input]) => {
      const wrap = F.el('div', 'fl-color-field');
      wrap.appendChild(F.el('span', 'fl-field-label', label));
      const box = F.el('div', 'fl-color-box'); box.appendChild(input); box.appendChild(F.el('span', 'fl-color-hex mono', input.value.toUpperCase()));
      wrap.appendChild(box);
      colors.appendChild(wrap);
    });
    body.appendChild(colors);
    body.appendChild(F.el('div', 'fl-panel-sep'));

    const actions = F.el('div', 'fl-actions');
    const reset = F.el('button', 'fl-btn fl-btn-ghost', F._('恢复默认'));
    reset.type = 'button';
    reset.onclick = () => {
      state.custom = null; state.preset = 'cyan'; state.mono = false;
      persist(); apply(); renderPanel();
    };
    const ok = F.el('button', 'fl-btn fl-btn-primary', F._('应用配色'));
    ok.type = 'button';
    ok.onclick = () => { persist(); apply(); F.toast(F._('配色已应用')); closePanel(); };
    F.add(actions, [reset, ok]);
    body.appendChild(actions);
  }

  function closePanel() { if (panel) { panel.remove(); panel = null; document.removeEventListener('mousedown', outside); } }
  F.closeThemePanel = closePanel;

  F.toggleThemePanel = function (anchor) {
    if (panel) { closePanel(); return; }
    if (F.closeCardsPanel) F.closeCardsPanel();
    panel = F.el('div', 'fl-popover fl-theme-panel');
    const body = F.el('div', 'fl-panel-body');
    panel.appendChild(body);
    document.body.appendChild(panel);
    const r = anchor.getBoundingClientRect();
    panel.style.top = (r.bottom + 10) + 'px';
    panel.style.right = Math.max(12, window.innerWidth - r.right) + 'px';
    renderPanel();
    setTimeout(() => document.addEventListener('mousedown', outside), 0);
  };
  function outside(e) {
    if (!panel) return;
    if (panel.contains(e.target) || F.$('.fl-palette-btn')?.contains(e.target)) return;
    closePanel(); document.removeEventListener('mousedown', outside);
  }

  F.initTheme = function () {
    apply();
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener?.('change', () => { if (state.mode === 'auto') apply(); });
    }
  };
})(window.Flux);
