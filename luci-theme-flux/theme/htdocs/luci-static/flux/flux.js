/* ---- 00-utils.js ---- */
/* luci-theme-flux — shared utilities */
window.Flux = window.Flux || {};

/* ---- i18n compatibility layer -------------------------------------------
 * On a real router LuCI injects the global _() via
 * /cgi-bin/luci/admin/translations/<lang> (loaded by header.ut after this
 * bundle's DOMContentLoaded boot, so it is ready when the UI renders).  In
 * the standalone preview / test harness that script is absent, so install a
 * no-op fallback that returns the msgid verbatim.  F._() always resolves the
 * CURRENT window._ at call time, so it picks up the real LuCI translator once
 * it is defined (and the zh/en .lmo catalogs compiled by luci.mk are loaded). */
if (typeof window._ !== 'function') {
  window._ = function (s) { return s; };
}
/* Built-in English strings for notification-panel msgids added after the
   compiled .lmo catalogs: LuCI's window._() returns the msgid verbatim when
   a key is absent from TR, so fill only those gaps without touching the
   router's translation files. */
const FLUX_I18N_EN = {
  '通知': 'Notifications',
  '全部标为已读': 'Mark all as read',
  '刚刚': 'Just now',
  '%d 分钟前': '%dm ago',
  '%d 小时前': '%dh ago',
  '%d 天前': '%dd ago',
  '异常时在顶栏铃铛显示角标与浏览器标题提示': 'Show a bell badge in the top bar and browser title on issues',
  '有线': 'Wired',
  '无线': 'Wireless',
  '%d 台有线 · %d 台无线': '%d wired · %d wireless',
  '有线接入 · %s': 'Wired · %s',
  '物理端口: %s': 'Physical port: %s',
  '经外部 AP 接入 · 信号不可测': 'Via external AP · signal unavailable',
  '信道 %s': 'channel %s',
  '协商 %s Mbps': 'negotiated %s Mbps',
  '暂无需要关注的事项': 'All caught up',
  '内存与存储': 'Memory & Storage',
  '运行内存与挂载分区': 'RAM and mounted partitions',
  '%d 个分区': '%d partitions',
  '总计 %s': 'Total %s',
  '已用': 'Used',
  '缓冲': 'Buffers',
  '缓存': 'Cache',
  '可用': 'Free',
  '存储': 'Storage',
  '已合并重复挂载 %s': 'Merged duplicate mounts for %s',
  '系统空间': 'System',
  '临时空间': 'Temporary',
  '启动分区': 'Boot',
  '覆盖分区': 'Overlay',
  '（根分区）': ' (root partition)',
  '系统': 'System',
  '临时': 'Temp',
  '启动': 'Boot',
  '覆盖': 'Overlay',
  '无挂载数据': 'No mount data',
  '净已用 %s · 缓冲 %s · 缓存 %s · 空闲 %s': 'Net used %s · Buffers %s · Cache %s · Free %s',
  '空闲': 'Free',
  '底层设备 %s，已合并重复挂载 %s': 'Underlying device %s, merged duplicate mount %s',
  '%d/%d 个分区': '%d/%d partitions',
  '全部存储分区': 'All storage partitions',
  '共 %d 个': '%d total',
  '另挂载于 %s': 'Also mounted at %s',
  '只读': 'Read-only',
  '关闭弹窗': 'Close dialog',
  '有 %d 个未展示分区空间不足，点击查看全部': '%d hidden partitions low on space · click to view all',
  '点击查看全部 %d 个分区': 'View all %d partitions',
  'Swap %s': 'Swap %s',
  '%s 剩余': '%s free',
  '占用 %s': 'Used %s',
  '剩余 %s': 'Free %s',
  'Docker 数据盘': 'Docker data root',
  '已过滤 %d 个系统/容器虚拟挂载': 'Filtered %d system/container virtual mounts',
  '分区 %s 已用 %s%，空间即将耗尽': 'Partition %s is %s% full — almost out of space',
  '分区 %s 已用 %s%，空间偏紧': 'Partition %s is %s% full — running low',
  '手动覆盖': 'Manual override',
  '手动标注覆盖': 'Manual override',
  '手动标注覆盖（自动识别：%s）': 'Manual override (auto-detected: %s)',
  '手动覆盖（自动识别：%s）': 'Manual override (auto-detected: %s)',
  '当前自动识别：%s': 'Auto-detected: %s',
  '自动（%s）': 'Auto (%s)',
  '外部 AP / Mesh 设备可手动覆盖': 'Manual override for external AP / Mesh clients',
  '保存中…': 'Saving…',
  '接入方式已保存并生效': 'Access medium saved and applied',
  '接入方式已恢复自动识别': 'Access medium reset to auto-detect',
  '未知错误': 'Unknown error',
  /* DHCP static-lease dropdown — compact labels, values stay UCI-native. */
  '永久': 'Infinite',
  '12 小时': '12h',
  '24 小时': '24h',
  '7 天': '7d'
};
window.Flux._ = function (s) {
  const t = (typeof window._ === 'function') ? window._(s) : s;
  if (t !== s) return t;
  const lang = (document.documentElement && document.documentElement.getAttribute('lang')) || '';
  if (/^en/i.test(lang) && Object.prototype.hasOwnProperty.call(FLUX_I18N_EN, s))
    return FLUX_I18N_EN[s];
  return s;
};
/* v3.9.175 — Fill %s / %d placeholders in a translated template.  Every
   dynamic sentence uses ONE complete msgid, so the English translation owns
   its own word order and spacing (no "4interfaces online" style fragments).
   Placeholders are consumed left-to-right by the argument list. */
window.Flux.fmt = function (tpl) {
  const args = Array.prototype.slice.call(arguments, 1);
  return String(tpl).replace(/%[sd]/g, function () {
    const v = args.shift();
    return v == null ? '' : String(v);
  });
};
/* Dynamic contrast ink for solid accent fills.  Perceived luminance uses the
   Rec. 601 luma Y = .299R + .587G + .114B (0-255).  Y >= 150 -> dark ink on a
   bright fill; below that -> white ink plus a faint shadow for crispness.
   Returns null for anything that is not a #rgb/#rrggbb literal so callers can
   skip (e.g. color-mix() or a CSS variable). */
window.Flux.accentContrast = function (hex) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex == null ? '' : hex).trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const r = parseInt(h.slice(0, 2), 16),
        g = parseInt(h.slice(2, 4), 16),
        b = parseInt(h.slice(4, 6), 16);
  const Y = 0.299 * r + 0.587 * g + 0.114 * b;
  const dark = Y >= 150;
  return {
    Y: Y,
    dark: dark,
    fg: dark ? '#0b0e14' : '#ffffff',
    shadow: dark ? 'none' : '0 1px 1px rgba(0, 0, 0, .2)'
  };
};

(function (F) {
  'use strict';

  F.$ = (sel, root) => (root || document).querySelector(sel);
  F.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  F.el = function (tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  F.add = function (parent, children) {
    children.forEach(c => { if (c) parent.appendChild(c); });
    return parent;
  };

  /* Split a KPI value into numeric core(s) + de-emphasised sans units,
     prefixes and slashes.  mode='display' puts >=16px core numbers in
     --font-display (Orbitron), mode='mono' keeps long digit runs and
     14-15px readouts in --font-mono (JetBrains Mono).  Cached via
     data-vkey so 1s ticks only rewrite the DOM when text actually changes. */
  F.valueMarkup = function (el, text, mode) {
    if (!el) return el;
    const s = text == null ? '' : String(text);
    const key = (mode === 'mono' ? 'm' : 'd') + s;
    if (el.dataset.vkey === key) return el;
    el.dataset.vkey = key;
    el.textContent = '';
    const parts = s.match(/[0-9][0-9,.]*%?|\s*\/\s*|[^0-9/]+/g) || [s];
    const core = mode === 'mono' ? 'fl-num fl-num-mono' : 'fl-num';
    let seenNum = false;
    parts.forEach(p => {
      if (/^[0-9]/.test(p)) {
        seenNum = true;
        el.appendChild(F.el('span', core, p));
      } else if (/^\s*\/\s*$/.test(p)) {
        el.appendChild(F.el('span', 'fl-slash', '/'));
      } else if (!seenNum) {
        el.appendChild(F.el('span', 'fl-val-prefix', p));
      } else {
        el.appendChild(F.el('span', 'fl-unit', p));
      }
    });
    return el;
  };

  /* v3.9.141 — the single render gate for every wireless UI element.  All
     wireless features stay completely dormant (identical wired-only DOM)
     unless a snapshot positively reports hasWireless === true AND at least
     one radio.  Returns the payload object, or null when wireless is absent. */
  F.wireless = function (s) {
    const w = s && s.wireless;
    if (!w || w.hasWireless !== true) return null;
    if (!Array.isArray(w.radios) || !w.radios.length) return null;
    return w;
  };
  /* assoc lookup keyed by lower-cased MAC. */
  F.wirelessAssoc = function (w, mac) {
    if (!w || !w.assoc || !mac) return null;
    return w.assoc[String(mac).toLowerCase()] || null;
  };

  /* IPv6 addresses are ALWAYS rendered in full from the interface payload.
     Never shorten an address with a synthetic "first2::last" form: "::" may
     only stand for real all-zero groups, so a fake "::" misrepresents the
     real address.  Long addresses ellipsize visually in CSS (with the full
     value in title and on the copy button) instead of rewriting the text. */

  /* inline SVG icon set (stroke based, 24x24 viewBox) */
  const P = {
    logo: '<circle cx="12" cy="12" r="9.2"/><path d="M3.4 9.5c2.6-1.3 5.6-1.9 8.6-1.9s6 .6 8.6 1.9M3.4 14.5c2.6 1.3 5.6 1.9 8.6 1.9s6-.6 8.6-1.9"/><ellipse cx="12" cy="12" rx="3.8" ry="9.2"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
    activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
    network: '<circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="12" cy="18" r="2.4"/><path d="M7.6 7.7l3.2 8.1M16.4 7.7l-3.2 8.1M8.4 6h7.2"/>',
    ethernet: '<rect x="3" y="4.5" width="18" height="15" rx="2.4"/><path d="M7 8.5h10v6.5h-3.2v2.5h-3.6V15H7z"/><path d="M9.2 8.5v3M12 8.5v3M14.8 8.5v3"/>',
    shield: '<path d="M12 3l7 3v5c0 4.6-3 8.2-7 10-4-1.8-7-5.4-7-10V6z"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h4M9 13h6M9 17h6"/>',
    chart: '<path d="M4 19V9M9 19V5M14 19v-7M19 19V7"/>',
    cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2 2-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21h-3v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1-2-2 .1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3v-3h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9L4.2 8l2-2 .1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.5V3h3v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1 2 2-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.5 1H21v3h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    rocket: '<path d="M14 4c3 0 6 3 6 6l-3 2-4-4z"/><path d="M9 9l6 6-4 2-4-4z"/><path d="M7 13l-2 4 4-2M5 19l-2 2"/>',
    lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18h1.5a2 2 0 0 0 1.5-3.3 2 2 0 0 1 1.5-3.3H19a2 2 0 0 0 2-2A9 9 0 0 0 12 3z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/><circle cx="17" cy="11" r="1"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
    auto: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    /* Linear bell — matches the 24x24 / 1.75px stroke topbar icon set. */
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
    devices: '<rect x="3" y="5" width="13" height="10" rx="2"/><path d="M7 19h6M16 9h2a3 3 0 0 1 3 3v7"/><rect x="17" y="14" width="5" height="7" rx="1"/>',
    desktop: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    laptop: '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/>',
    phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
    printer: '<path d="M6 9V3h12v6M6 18H4v-7h16v7h-2"/><rect x="8" y="14" width="8" height="7" rx="1"/>',
    down: '<path d="M12 4v12M7 12l5 5 5-5M5 20h14"/>',
    up: '<path d="M12 20V8M7 12l5-5 5 5M5 4h14"/>',
    /* chevron-down — stroked dropdown caret for the access-medium trigger
       (replaces the tiny text triangle ▾; 12px, vertically centred). */
    'chevron-down': '<path d="M6 9l6 6 6-6"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    memory: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 11v2M11 11v2M15 11v2M19 11v2"/>',
    disk: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3.4"/><circle cx="12" cy="12" r="0.6" fill="currentColor"/>',
    temp: '<path d="M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0z"/><path d="M12 10v6"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/>',
    wifi: '<path d="M3 9a14 14 0 0 1 18 0M6 12.5a9 9 0 0 1 12 0M9 16a4.5 4.5 0 0 1 6 0M12 19.5h.01"/>',
    service: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    restart: '<path d="M20 11a8 8 0 1 0-2.3 6M20 4v7h-7"/>',
    drag: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
    /* hamburger — mobile nav drawer trigger (three horizontal strokes). */
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    'close-x': '<path d="M5 5l14 14M19 5L5 19"/>',
    /* RotateCcw — counter-clockwise reset, used by the drawer header button. */
    reset: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.3"/><path d="M15.1 15.1L19.9 19.9"/>',

    /* ---- 31 fine-grained device outlines in 6 picker categories -------
       All share the 24x24 viewBox and 1.75px round stroke applied by
       F.icon(), razor sharp at 18px (list) and 48px (drawer / topology). */
    /* --- Apple ------------------------------------------------------- */
    iphone: '<rect x="6" y="2.2" width="12" height="19.6" rx="2.6"/><rect x="9.5" y="4" width="5" height="1.4" rx=".7"/><path d="M10 20.3h4"/>',
    ipad: '<rect x="4.5" y="2.5" width="15" height="19" rx="2"/><path d="M11 4.5h2"/><path d="M10.5 19.5h3"/>',
    macbook: '<rect x="4" y="4.5" width="16" height="10.5" rx="1.3"/><path d="M2.2 17.8h19.6l-1.4-2.8H3.6z"/><path d="M10.2 16.6h3.6"/>',
    watch: '<rect x="6.5" y="6.5" width="11" height="11" rx="3"/><path d="M9 6.5V3.5a1.2 1.2 0 0 1 1.2-1.2h3.6A1.2 1.2 0 0 1 15 3.5v3"/><path d="M9 17.5v3a1.2 1.2 0 0 0 1.2 1.2h3.6a1.2 1.2 0 0 0 1.2-1.2v-3"/><path d="M17.5 10v4"/><path d="M12 9.5V12l1.6 1.1"/>',
    airpods: '<rect x="6" y="2.8" width="3.8" height="6.6" rx="1.9"/><path d="M7.9 9.4l.7 7.4"/><rect x="14.2" y="2.8" width="3.8" height="6.6" rx="1.9"/><path d="M16.1 9.4l-.7 7.4"/><path d="M7 7h1.8M15.2 7h1.8"/>',
    homepod: '<circle cx="12" cy="12" r="8.4"/><ellipse cx="12" cy="8.8" rx="4" ry="1.5"/><path d="M5.5 15.2a8 8 0 0 0 13 0"/>',
    /* Full-size HomePod: tall fabric cylinder with the ring top touch surface,
       deliberately distinct from the round/pill homepod (mini) glyph above. */
    'homepod-pro': '<ellipse cx="12" cy="6.6" rx="4.6" ry="2.2"/><ellipse cx="12" cy="6.6" rx="2.6" ry="1.1"/><path d="M7.4 6.6v9.6a4.6 2.2 0 0 0 9.2 0V6.6"/>',
    appletv: '<rect x="2.6" y="8.6" width="11.6" height="7" rx="1.8"/><path d="M5.4 12h1.8"/><rect x="16.4" y="3.8" width="4.4" height="16.4" rx="2.2"/><circle cx="18.6" cy="7" r=".7" fill="currentColor" stroke="none"/><circle cx="18.6" cy="10.2" r=".7" fill="currentColor" stroke="none"/><path d="M18.6 13.4v3.4"/>',
    /* --- Xiaomi ------------------------------------------------------ */
    'mi-phone': '<rect x="6.5" y="2.2" width="11" height="19.6" rx="2.2"/><circle cx="12" cy="4.3" r=".9"/><path d="M10 20.3h4"/>',
    'mi-pad': '<rect x="3.2" y="4" width="17.6" height="16" rx="2"/><circle cx="12" cy="6" r=".7" fill="currentColor" stroke="none"/><path d="M10 18h4"/>',
    'mi-tv': '<rect x="2" y="5" width="20" height="12" rx="1.2"/><path d="M12 17v2.6"/><path d="M9.4 19.6h5.2"/>',
    xiaoai: '<path d="M7 6.5h10a1.6 1.6 0 0 1 1.6 1.8l-.9 10a2.6 2.6 0 0 1-2.6 2.3H9a2.6 2.6 0 0 1-2.6-2.3l-.9-10A1.6 1.6 0 0 1 7 6.5z"/><ellipse cx="12" cy="6.5" rx="5" ry="1.9"/><path d="M9.5 15.5h5"/>',
    'mi-camera': '<circle cx="12" cy="9.6" r="5"/><circle cx="12" cy="9.6" r="2.4"/><circle cx="12" cy="9.6" r=".9" fill="currentColor" stroke="none"/><path d="M12 14.6v2.2M8.6 16.8h6.8l1.4 2.2H7.2z"/>',
    'mi-iot': '<rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2.6"/><path d="M7.5 9v3.2M10.5 9v3.2M14 9v3.2M17 9v3.2"/><circle cx="12" cy="16.8" r=".9"/>',
    /* --- Computing --------------------------------------------------- */
    winlaptop: '<rect x="4.2" y="4.6" width="15.6" height="10.4" rx="1.2"/><path d="M2.4 17.6h19.2l-1.5-2.6H3.9z"/><path d="M10 16.4h4"/><path d="M10.6 7.4h1.6v1.6h-1.6zM12.9 7.4h1.6v1.6h-1.6zM10.6 9.7h1.6v1.6h-1.6zM12.9 9.7h1.6v1.6h-1.6z"/>',
    desktop: '<rect x="2.4" y="3.6" width="13.2" height="10" rx="1.4"/><path d="M7 13.6v2.8M4.8 16.4h8.4"/><rect x="17" y="6.4" width="4.6" height="12" rx="1.1"/><path d="M18.4 9h1.8M18.4 11.4h1.8"/>',
    macmini: '<rect x="2.8" y="8.4" width="18.4" height="7.2" rx="2.4"/><path d="M5.4 12h6.2"/><circle cx="18" cy="12" r=".9" fill="currentColor" stroke="none"/>',
    server: '<rect x="3" y="3.8" width="18" height="16.4" rx="2"/><path d="M3 9.3h18M3 14.7h18"/><circle cx="6.2" cy="6.6" r=".8" fill="currentColor" stroke="none"/><circle cx="6.2" cy="12" r=".8" fill="currentColor" stroke="none"/><circle cx="6.2" cy="17.4" r=".8" fill="currentColor" stroke="none"/><path d="M9.6 6.6h7.2M9.6 12h7.2M9.6 17.4h7.2"/>',
    /* --- Computing extensions (v3.9.162): all-in-one + disk array ------ */
    aio: '<rect x="2.6" y="3.4" width="18.8" height="12.6" rx="1.8"/><path d="M12 16v2.6"/><path d="M7.4 18.6h9.2l1.4 2H6z"/>',
    storage: '<rect x="5" y="2.8" width="14" height="18.4" rx="1.8"/><path d="M8 6.4h6M8 10h6M8 13.6h6"/><circle cx="16.4" cy="6.4" r=".7" fill="currentColor" stroke="none"/><circle cx="16.4" cy="10" r=".7" fill="currentColor" stroke="none"/><circle cx="16.4" cy="13.6" r=".7" fill="currentColor" stroke="none"/><path d="M9 19h6"/>',
    /* --- Gaming ------------------------------------------------------ */
    ps5: '<path d="M8 3.6C6 3.6 5 5.3 5 7.7v8.6c0 2.4 1 4.1 3 4.1"/><path d="M16 3.6c2 0 3 1.7 3 4.1v8.6c0 2.4-1 4.1-3 4.1"/><path d="M8 3.6v16.8M16 3.6v16.8"/><path d="M10.2 8h3.6M10.2 16h3.6"/>',
    switch: '<rect x="6.4" y="3.2" width="11.2" height="17.6" rx="1.2"/><path d="M6.4 3.2H4.6A1.6 1.6 0 0 0 3 4.8v14.4a1.6 1.6 0 0 0 1.6 1.6h1.8M17.6 3.2h1.8a1.6 1.6 0 0 1 1.6 1.6v14.4a1.6 1.6 0 0 1-1.6 1.6h-1.8"/><circle cx="4.8" cy="8.4" r="1.1"/><circle cx="19.2" cy="15.6" r="1.1"/>',
    xbox: '<rect x="6" y="7.4" width="12" height="12.6" rx="2.2"/><circle cx="12" cy="4.8" r="2.4"/><path d="M9.6 12.8l4.8-4.8M9.6 8l4.8 4.8"/>',
    gamepad: '<path d="M8.2 6.6h7.6a4.6 4.6 0 0 1 4.5 3.8l1.2 6.2a2.2 2.2 0 0 1-3.9 1.8l-2-2.6H8.4l-2 2.6a2.2 2.2 0 0 1-3.9-1.8l1.2-6.2a4.6 4.6 0 0 1 4.5-3.8z"/><path d="M8 10.4v3.2M6.4 12h3.2"/><circle cx="15.6" cy="11.2" r=".9" fill="currentColor" stroke="none"/><circle cx="17.6" cy="13.2" r=".9" fill="currentColor" stroke="none"/>',
    /* v3.9.166 handheld — horizontal portable console (Steam Deck / ROG Ally
       form factor): rounded body + centre screen, D-pad left, ABXY right,
       tiny L/R shoulder nubs on top.  Lucide/Tabler line spec (r 1.6). */
    handheld: '<rect x="2" y="6.8" width="20" height="11.4" rx="3.2"/><rect x="8.2" y="8.6" width="7.6" height="6.8" rx="1.1"/><path d="M5.1 10.3v3.4M3.4 12h3.4"/><circle cx="18" cy="10.6" r=".8" fill="currentColor" stroke="none"/><circle cx="19.7" cy="12" r=".8" fill="currentColor" stroke="none"/><circle cx="18" cy="13.4" r=".8" fill="currentColor" stroke="none"/><circle cx="16.3" cy="12" r=".8" fill="currentColor" stroke="none"/><path d="M6.8 6.8V5.4M17.2 6.8V5.4"/>',
    /* --- Media & Network --------------------------------------------- */
    tv: '<rect x="2.4" y="4.4" width="19.2" height="12" rx="1.6"/><path d="M8 16.4v2.6M16 16.4v2.6M6.2 19h11.6"/>',
    mediabox: '<rect x="3" y="8.2" width="18" height="7.6" rx="1.8"/><circle cx="6.4" cy="12" r="1"/><path d="M10 12h7.6"/>',
    router: '<rect x="2.8" y="12" width="18.4" height="6.6" rx="1.8"/><path d="M6.6 12V6.6M17.4 12V6.6"/><path d="M4.6 5.2a3 3 0 0 1 4 0M3.4 3.2a5.6 5.6 0 0 1 6.4 0"/><path d="M15.4 5.2a3 3 0 0 1 4 0M14.2 3.2a5.6 5.6 0 0 1 6.4 0"/><path d="M6.2 15.4h2.4M11 15.4h2.4"/>',
    iot: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
    /* --- Brands ------------------------------------------------------ */
    'brand-apple': '<path d="M16.4 12.6c0-2.1 1.7-3.1 1.8-3.2-1-1.4-2.5-1.6-3-1.6-1.3-.1-2.5.8-3.1.8s-1.7-.8-2.8-.7c-1.4 0-2.7.8-3.4 2.1-1.4 2.5-.4 6.3 1 8.4.7 1.1 1.6 2.3 2.7 2.2 1.1 0 1.5-.7 2.8-.7s1.6.7 2.8.7c1.2 0 1.9-1.1 2.6-2.2.5-.8.8-1.6 1-2-.1 0-2.1-.8-2.1-3.6z"/><path d="M14.4 6.4c.6-.8 1-1.9.9-3-.9 0-2.1.6-2.8 1.4-.6.7-1.1 1.8-.9 2.9 1 .1 2.1-.5 2.8-1.3z"/>',
    /* Core `mi` wordmark only — the outer rounded badge is supplied by the
       theme's icon container, so no frame-inside-frame. */
    'brand-mi': '<path d="M7 15.6V9.9l2.8 3.8 2.8-3.8v5.7"/><path d="M15.4 9.9v5.7"/>',
    'brand-sony': '<path d="M17 7.2c-1.2-1.5-3-2.2-4.9-2.2-3.1 0-5.1 1.8-5.1 4.2 0 5.5 10.2 2.8 10.2 8.3 0 2.4-2 4.2-5.1 4.2-2.1 0-4-.8-5.2-2.4"/>',
    'brand-nintendo': '<rect x="3" y="7" width="18" height="10" rx="5"/><path d="M9 16V8l6 8V8"/>',
    'brand-synology': '<rect x="3.6" y="5" width="16.8" height="5" rx="1.6"/><rect x="3.6" y="11.4" width="16.8" height="5" rx="1.6"/><circle cx="7" cy="7.5" r=".8" fill="currentColor" stroke="none"/><circle cx="7" cy="13.9" r=".8" fill="currentColor" stroke="none"/><path d="M10.4 7.5h7M10.4 13.9h7"/>',
    'brand-windows': '<path d="M3.2 5.6l7.8-1.1v7.4H3.2z"/><path d="M12.2 4.3l8.6-1.2v8.8h-8.6z"/><path d="M3.2 13.1h7.8v7.4l-7.8-1.1z"/><path d="M12.2 13.1h8.6v8.8l-8.6-1.2z"/>',
    /* --- Brand extensions (v3.9.162): minimal geometric outlines ------- */
    huawei: '<circle cx="12" cy="12" r="2.1"/><path d="M12 9.9V3.4M14.1 10.9l5.1-3M14.1 13.1l5.1 3M12 14.1v6.5M9.9 13.1l-5.1 3M9.9 10.9l-5.1-3"/>',
    samsung: '<ellipse cx="12" cy="12" rx="9.2" ry="5.4" transform="rotate(-18 12 12)"/><path d="M9.4 13.8c-1.5-.9-1.5-3.1 0-4 1.5-.9 4.6-.9 6.1 0 1.5.9 1.5 3.1 0 4-1.5.9-4.6.9-6.1 0z"/>',
    qnap: '<rect x="3" y="5" width="18" height="14" rx="2.6"/><circle cx="8.2" cy="12" r="2.4"/><path d="M10 13.8l1.8 1.8"/><path d="M14.2 9h4M14.2 12h4M14.2 15h2.6"/>',
    ugreen: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M8 8.4v4.8a4 4 0 0 0 8 0V8.4"/><path d="M8 8.4h2.2M13.8 8.4H16"/>',
    aqara: '<rect x="3" y="4" width="18" height="16" rx="3.4"/><path d="M8 15.5l4-7 4 7"/><path d="M9.5 13h5"/><circle cx="12" cy="9" r=".7" fill="currentColor" stroke="none"/>',
    /* --- legacy names kept so previously saved profiles still resolve - */
    headphone: '<path d="M4 14.5v-2.2a8 8 0 0 1 16 0v2.2"/><rect x="2.8" y="12.8" width="4.6" height="7.4" rx="2.3"/><rect x="16.6" y="12.8" width="4.6" height="7.4" rx="2.3"/>',
    imac: '<rect x="3.2" y="3.4" width="17.6" height="12.4" rx="1.6"/><path d="M10 15.8v3M14 15.8v3"/><path d="M7.8 18.8h8.4l1.2 1.6H6.6z"/>',
    steamdeck: '<rect x="7.4" y="4.4" width="9.2" height="15.2" rx="1.4"/><path d="M7.4 4.4H5a2 2 0 0 0-2 2v11.2a2 2 0 0 0 2 2h2.4M16.6 4.4H19a2 2 0 0 1 2 2v11.2a2 2 0 0 1-2 2h-2.4"/><circle cx="4.8" cy="8.4" r="1"/><circle cx="19.2" cy="15.6" r="1"/>',
    /* ---- extended device outlines: network core + home appliances ------
       All 24x24 / 1.75 round stroke, matching the rest of P.  Added so the
       icon-slot picker can expose the full four-category device library. */
    ap: '<rect x="2.6" y="13" width="18.8" height="6.2" rx="1.6"/><path d="M6.4 13V9.6M17.6 13V9.6"/><circle cx="12" cy="6.2" r="1.3" fill="currentColor" stroke="none"/><path d="M8.8 8.4a4.6 4.6 0 0 1 6.4 0M6.2 5.8a8.2 8.2 0 0 1 11.6 0"/><path d="M6 16.2h2.4M11 16.2h2.4"/>',
    'network-switch': '<rect x="2.4" y="7.6" width="19.2" height="8.8" rx="1.8"/><path d="M5.6 10.6v3M9.2 10.6v3M12.8 10.6v3M16.4 10.6v3"/><circle cx="5.6" cy="9" r=".7" fill="currentColor" stroke="none"/><circle cx="9.2" cy="9" r=".7" fill="currentColor" stroke="none"/><circle cx="12.8" cy="9" r=".7" fill="currentColor" stroke="none"/><circle cx="16.4" cy="9" r=".7" fill="currentColor" stroke="none"/>',
    modem: '<rect x="3" y="12.4" width="18" height="7" rx="1.8"/><path d="M7 12.4V8.6M17 12.4V8.6"/><path d="M6.2 6.6a4 4 0 0 1 5.8-.4M17.8 6.6a4 4 0 0 0-5.8-.4"/><circle cx="12" cy="4.6" r="1" fill="currentColor" stroke="none"/><path d="M6 15.8h2.4M11 15.8h2.4"/>',
    projector: '<rect x="2.8" y="5.6" width="18.4" height="9.4" rx="1.8"/><circle cx="8.4" cy="10.4" r="2.8"/><path d="M14.4 8.6h4M14.4 12.2h4"/><path d="M7 15v2.6M17 15v2.6"/><path d="M10 18.4h4"/>',
    gateway: '<rect x="2.8" y="8.4" width="18.4" height="7.2" rx="1.8"/><path d="M6.4 12h3.2M14.4 12h3.2"/><path d="M11 9.6l2.4 2.4-2.4 2.4"/><circle cx="5.4" cy="12" r=".8" fill="currentColor" stroke="none"/><circle cx="18.6" cy="12" r=".8" fill="currentColor" stroke="none"/>',
    'robot-vacuum': '<circle cx="12" cy="12" r="9"/><path d="M4.4 14.6a8 8 0 0 1 15.2 0"/><circle cx="12" cy="9.6" r="1.9"/><path d="M9.6 6h4.8M12 3v1.2"/>',
    dishwasher: '<rect x="4.2" y="2.8" width="15.6" height="18.4" rx="2"/><path d="M4.2 7.4h15.6"/><circle cx="7" cy="5.1" r=".85" fill="currentColor" stroke="none"/><rect x="9.4" y="4.3" width="8" height="1.8" rx=".6"/><path d="M7.2 11.4h9.6M6.8 11.4l.5 1.2M17.2 11.4l-.5 1.2"/><path d="M7.4 14.6c1.1-1 2.2 1 3.3 0s2.2 1 3.3 0 2.2 1 3.3 0M7.4 17.4c1.1-1 2.2 1 3.3 0s2.2 1 3.3 0 2.2 1 3.3 0"/>',
    aircon: '<rect x="2.8" y="4.6" width="18.4" height="7.4" rx="1.8"/><path d="M5.4 9.2h13.2"/><path d="M7 14.4c0 1.6-1.2 1.6-1.2 3.2M12 14.4c0 1.6-1.2 1.6-1.2 3.2M17 14.4c0 1.6-1.2 1.6-1.2 3.2"/>',
    lightbulb: '<path d="M9 17.4h6M10 20.4h4"/><path d="M8.4 14.6a5.2 5.2 0 1 1 7.2 0c-.9.9-1.6 1.8-1.6 3.2h-4c0-1.4-.7-2.3-1.6-3.2z"/><path d="M12 2v1.4M4.6 5l1 1M19.4 5l-1 1"/>',
    curtain: '<path d="M2.6 3.4h18.8"/><path d="M4.4 3.4v16.2M19.6 3.4v16.2"/><path d="M4.4 3.4c0 3 1.4 4.4 3.6 4.4s3.6-1.4 3.6-4.4"/><path d="M11.4 3.4c0 3 1.4 4.4 3.6 4.4s3.6-1.4 3.6-4.4"/><path d="M5.4 8.2c0 4.2.4 8.2 1 11.4M8.4 8.2c-.4 4.2-.4 8.2 0 11.4M11 8.2c.4 4.2.4 8.2 0 11.4M13.9 8.2c-.4 4.2-.4 8.2 0 11.4M16.9 8.2c.6-3.2 1-7.2 1-11.4"/><path d="M4.6 19.6h14.8"/>',
    washer: '<rect x="4" y="2.8" width="16" height="18.4" rx="2"/><path d="M4 7.4h16"/><circle cx="7" cy="5.1" r=".85" fill="currentColor" stroke="none"/><rect x="9.6" y="4.3" width="8" height="1.8" rx=".6"/><circle cx="12" cy="14.2" r="4.4"/><circle cx="12" cy="14.2" r="3.2"/><path d="M8.4 10.8a4.4 4.4 0 0 1 5.6-.6"/>',
    rice_cooker: '<path d="M4.6 10.6c0-1.5 1.2-2.7 2.7-2.7h9.4c1.5 0 2.7 1.2 2.7 2.7v6.4a3 3 0 0 1-3 3H7.6a3 3 0 0 1-3-3z"/><path d="M3.2 10.2c0-1 1-1.8 2.2-1.8h13.2c1.2 0 2.2.8 2.2 1.8v.6c0 .7-.9 1.2-2.2 1.2H5.4c-1.3 0-2.2-.5-2.2-1.2z"/><path d="M10.4 6.2h3.2"/><circle cx="12" cy="5.2" r=".55" fill="currentColor" stroke="none"/><rect x="9" y="13.4" width="6" height="2.6" rx=".7"/><path d="M10.4 14.7h3.2"/>',
    light: '<path d="M8.2 16.6a5.6 5.6 0 1 1 7.6 0c-.9.9-1.5 1.9-1.5 3.2h-4.6c0-1.3-.6-2.3-1.5-3.2z"/><path d="M9.6 19.8h4.8"/><path d="M10.4 22h3.2"/><path d="M12 2.4v1.6M4.4 5.2l1.1 1.1M19.6 5.2l-1.1 1.1M2.8 12.8h1.6M19.6 12.8h1.6"/>',
    fridge: '<rect x="5" y="2.6" width="14" height="18.8" rx="2"/><path d="M5 9.4h14"/><path d="M9 5.4v2.6M9 12v2.8"/><path d="M8.6 3.6v2.8M9.4 3.6v2.8"/><path d="M8.6 12.2v2.8M9.4 12.2v2.8"/><path d="M16.6 6.4v2M16.6 13.2v2.4"/>',
    /* ---- unified physical-form icon set (26 outlines / 5 categories) ---
       Canonical names returned by detectDeviceIcon and listed in
       F.Profiles.ICONS.  All share the 24x24 / 1.75 stroke.  The fine-grained
       icons above remain defined so previously saved profiles still render. */
    phone: '<rect x="6.2" y="2.2" width="11.6" height="19.6" rx="2.6"/><rect x="9.8" y="4" width="4.4" height="1.3" rx=".65" fill="currentColor" stroke="none"/><path d="M10 20.4h4"/>',
    tablet: '<rect x="2.6" y="5" width="18.8" height="14" rx="2.2"/><circle cx="12" cy="7" r=".6" fill="currentColor" stroke="none"/><path d="M10.8 17.6h2.4"/>',
    laptop: '<rect x="4.4" y="4.6" width="15.2" height="10.2" rx="1.2"/><path d="M2.4 17.6h19.2l-1.4-2.8H3.8z"/>',
    pc: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    speaker: '<path d="M7 6.5h10a1.6 1.6 0 0 1 1.6 1.8l-.9 10a2.6 2.6 0 0 1-2.6 2.3H9a2.6 2.6 0 0 1-2.6-2.3l-.9-10A1.6 1.6 0 0 1 7 6.5z"/><ellipse cx="12" cy="6.5" rx="5" ry="1.9"/><path d="M9.5 15.5h5"/>',
    camera: '<circle cx="12" cy="9.6" r="5"/><circle cx="12" cy="9.6" r="2.4"/><circle cx="12" cy="9.6" r=".9" fill="currentColor" stroke="none"/><path d="M12 14.6v2.2M8.6 16.8h6.8l1.4 2.2H7.2z"/>',
    mediabox: '<rect x="2.6" y="8.6" width="11.6" height="7" rx="1.8"/><path d="M5.4 12h1.8"/><rect x="16.4" y="3.8" width="4.4" height="16.4" rx="2.2"/><circle cx="18.6" cy="7" r=".7" fill="currentColor" stroke="none"/><circle cx="18.6" cy="10.2" r=".7" fill="currentColor" stroke="none"/><path d="M18.6 13.4v3.4"/>',
    'brand-ps': '<path d="M7 19V5h3.4a3.2 3.2 0 0 1 0 6.4H7"/><path d="M17 8.2c-.7-1-1.8-1.6-3-1.6-1.7 0-2.8.9-2.8 2.2 0 3 5.6 1.4 5.6 4.4 0 1.4-1.2 2.4-3 2.4-1.3 0-2.4-.6-3.1-1.6"/>',
    /* --- extra wearables (extend the 5-icon 随身穿戴 grid to 8) -------- */
    band: '<rect x="8" y="7.4" width="8" height="9.2" rx="2.4"/><path d="M9.2 7.4V4.3a1.2 1.2 0 0 1 1.2-1.2h3.2a1.2 1.2 0 0 1 1.2 1.2v3.1"/><path d="M9.2 16.6v3.1a1.2 1.2 0 0 0 1.2 1.2h3.2a1.2 1.2 0 0 0 1.2-1.2v-3.1"/><path d="M10.4 12h3.2"/>',
    'portable-audio': '<rect x="5" y="3.8" width="14" height="16.4" rx="3"/><circle cx="12" cy="10.4" r="3"/><circle cx="12" cy="10.4" r=".9" fill="currentColor" stroke="none"/><path d="M9 16.6h6"/>',
    /* AR/VR headset — twin-lens visor outline with a head strap, Lucide
       `glasses`/MR-glasses lineage.  Replaces the retired portable-audio tile. */
    'ar-vr': '<path d="M3.6 8.6h16.8a1.6 1.6 0 0 1 1.6 1.6v4.2a4 4 0 0 1-4 4h-2.6a2.4 2.4 0 0 1-2.2-1.4l-.6-1.3a1.4 1.4 0 0 0-2.4 0l-.6 1.3a2.4 2.4 0 0 1-2.2 1.4H6a4 4 0 0 1-4-4v-4.2a1.6 1.6 0 0 1 1.6-1.6z"/><path d="M9.2 12.6h5.6"/>',
    'wearable-other': '<ellipse cx="12" cy="12" rx="6.4" ry="8" transform="rotate(-35 12 12)"/><ellipse cx="12" cy="12" rx="2.5" ry="3.5" transform="rotate(-35 12 12)"/>',

    chevron: '<path d="M9 6l6 6-6 6"/>',
    'chevron-down': '<path d="M6 9l6 6 6-6"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    /* Precision-instrument vertical sliders: used by the top-right Theme
       Settings entry so it never reads as the native System gear. */
    'precision-sliders': '<line x1="5" y1="3" x2="5" y2="11"/><circle cx="5" cy="14" r="2.2"/><line x1="5" y1="17" x2="5" y2="21"/><line x1="12" y1="3" x2="12" y2="7"/><circle cx="12" cy="10" r="2.2"/><line x1="12" y1="13" x2="12" y2="21"/><line x1="19" y1="3" x2="19" y2="13"/><circle cx="19" cy="16" r="2.2"/><line x1="19" y1="19" x2="19" y2="21"/>',
    check: '<path d="M5 12l4 4L19 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 6M20 4v7h-7"/>',
    filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
    /* --- Lucide-style menu icons (24x24, 1.5 stroke) ------------------- */
    route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8 18h5a4 4 0 0 0 4-4V8"/><path d="M8 6h4a4 4 0 0 1 4 4v2"/>',
    'file-text': '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h6"/>',
    'line-chart': '<path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/>',
    'key-round': '<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L20 3M17 6l2.5 2.5M15 8l2.5 2.5"/>',
    package: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M3 7l9 5 9-5M12 12v10M7.5 4.5l9 5"/>',
    'play-circle': '<circle cx="12" cy="12" r="9"/><path d="M10 8l6 4-6 4z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    'hard-drive': '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>',
    power: '<path d="M12 3v9"/><path d="M6.3 6.3a9 9 0 1 0 11.4 0"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    waypoints: '<circle cx="12" cy="5" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="18" r="2"/><path d="M12 7v4M12 11L5.8 16.3M12 11l6.2 5.3"/>',
    home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10M9 20v-6h6v6"/>',
    eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/>',
    'eye-off': '<path d="M3 3l18 18"/><path d="M10.6 6.2A10.7 10.7 0 0 1 12 6c6 0 10 6 10 6a17.4 17.4 0 0 1-3.2 3.9"/><path d="M6.3 8.3A17.3 17.3 0 0 0 2 12s4 6 10 6a10.6 10.6 0 0 0 4-.8"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
    message: '<path d="M21 12a8 8 0 0 1-8 8H7l-4 2 1.4-4A8 8 0 1 1 21 12z"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    box: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M3 7l9 5 9-5M12 12v10"/>',
    cast: '<path d="M2 16a6 6 0 0 1 6 6M2 12a10 10 0 0 1 10 10"/><path d="M2 20h.01"/><path d="M6 5H20a2 2 0 0 1 2 2v12"/>',
    shuffle: '<path d="M17 3l4 4-4 4M17 21l4-4-4-4"/><path d="M3 7h4c5 0 5 10 10 10h4M3 17h4c1.5 0 2.5-.8 3.3-2M14 9c.8-1.2 1.8-2 3-2h4"/>',
    unplug: '<path d="M9 3v6M15 3v6"/><path d="M7 9h10v3a5 5 0 0 1-10 0z"/><path d="M12 17v4"/>',
    /* Smart plug / socket — clean GB three-hole outline: rounded faceplate,
       two angled power slots + a vertical earth slot (Lucide `plug` lineage). */
    plug: '<rect x="4.4" y="2.6" width="15.2" height="18.8" rx="2.6"/><path d="M9.2 8.6l-1.2 2.2M12.4 7.4v2.6M14.8 8.6l1.2 2.2"/><circle cx="12" cy="17.4" r=".8" fill="currentColor" stroke="none"/>',
    'cloud-upload': '<path d="M17 18a4 4 0 0 0 .5-8A6 6 0 0 0 6 11a3.5 3.5 0 0 0 .5 7"/><path d="M12 12v8M9 15l3-3 3 3"/>',
    /* --- KPI strip prefix icons (inline 14px, detail/compact shared) -----
       Each maps 1:1 to a dashboard status card id.  Consumed via
       F.icon('kpi-'+id, 'kpi-ico', '1.75', 14). */
    'kpi-online': '<circle cx="12" cy="12" r="9"/><path d="M3.6 12h4.2l1.8-3.5 3.6 7 1.8-3.5h5.4"/>',
    'kpi-clients': '<rect x="3" y="4" width="14" height="10" rx="2"/><path d="M7 18h6M10 14v4"/><rect x="16" y="10" width="5" height="9" rx="1"/>',
    'kpi-rx': '<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>',
    'kpi-tx': '<path d="M12 20V8M7 13l5-5 5 5M5 4h14"/>',
    'kpi-conns': '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.3 10.9l7.4-3.8M8.3 13.1l7.4 3.8"/>',
    'kpi-temp': '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.5"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    'kpi-wan': '<circle cx="12" cy="12" r="9"/><path d="M3.5 12h17M12 3a13.5 13.5 0 0 1 0 18 13.5 13.5 0 0 1 0-18"/>',
    /* Stacked protocol layers for the IPv6 status-band segment — distinct
       from WAN's globe at 14px while keeping the same 1.75 line weight. */
    'kpi-ipv6': '<path d="M12 3l9 4.5-9 4.5-9-4.5L12 3z"/><path d="M3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5"/>',
    'kpi-nat': '<path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z"/><path d="M9 10h6l-2-2M15 14H9l2 2"/>',
    'kpi-mem': '<rect x="3" y="7" width="18" height="10" rx="1.5"/><path d="M7 11v2M10.5 11v2M14 11v2M17.5 11v2M6 17v2M10 17v2M14 17v2M18 17v2"/>',
    'kpi-load': '<path d="M3 12h3l2-5 3 10 2.5-7 2 4h5.5"/>',
    /* Stopwatch for gateway latency (round-trip time), distinct from the
       load waveform used by the system-load segment. */
    'kpi-gwlat': '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.6 1.8M9.5 2.5h5M12 2.5v3.5M18.2 7.3l1.6-1.6"/>',
    /* Compact daily-volume bars for the status band's "Today" segment. */
    'kpi-today': '<path d="M4 19V9M9 19V5M14 19v-7M19 19V7"/>',
    /* Storage platter + activity dot for the status band's disk segment. */
    'kpi-disk': '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/><circle cx="16" cy="16.5" r="1" fill="currentColor" stroke="none"/>',
    /* Firmware / kernel terminal glyph for the status band's unique summary. */
    'kpi-fw': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12.5 15H17"/>',
    /* Docker container / whale — minimal 24x24 outline matching the 1.6
       stroke device set: stacked shipping containers over a whale hull with
       a small tail fin and eye dot.  Auto-selected for 02:42:* MACs. */
    docker: '<rect x="9.4" y="2.8" width="3.2" height="2.6" rx=".3"/><rect x="13" y="2.8" width="3.2" height="2.6" rx=".3"/><rect x="16.6" y="2.8" width="3.2" height="2.6" rx=".3"/><rect x="5.8" y="6" width="3.2" height="2.6" rx=".3"/><rect x="9.4" y="6" width="3.2" height="2.6" rx=".3"/><rect x="13" y="6" width="3.2" height="2.6" rx=".3"/><rect x="16.6" y="6" width="3.2" height="2.6" rx=".3"/><path d="M2.6 11.4h15.6c2.3 0 3.8 1.3 3.8 3 0 2.1-2.3 3.8-5.7 3.8H7.8C4.8 18.2 2.6 16.5 2.6 14.1z"/><path d="M21.6 12.4l1.5-2.1-2.5.6"/><circle cx="6.1" cy="14.2" r=".55" fill="currentColor" stroke="none"/>'
  };

  /* Back-compat aliases: earlier builds saved these names.  Do NOT alias the
     unified set (phone/laptop/tablet/pc/camera/mediabox/brand-ps …) — those
     are now first-class outlines and an alias would overwrite them. */
  P['windows-laptop'] = P.winlaptop;
  P['mini-pc'] = P.macmini;
  /* v3.9.162: `server` is now the rack-server/VM outline; the NAS-storage
     tile resolves to the dual-bay drive so the three compute-storage icons
     (NAS / server / disk-array) read distinctly.  Old saved `nas` profiles
     still resolve — just to a more accurate glyph. */
  P['nas'] = P['hard-drive'];
  P['smart-tv'] = P.tv;
  P['access-point'] = P.router;
  P['smart-home'] = P.iot;

  /* ---- v3.9.164 UNIFIED ICON SYSTEM -----------------------------------
     Two rendering standards sharing viewBox 0 0 24 24:
       generic devices / appliances / gamepads / ports -> Lucide/Tabler
         precision lines: fill:none stroke:currentColor stroke-width:1.6
         stroke-linecap:round stroke-linejoin:round, rendered 22px.
       brand trademarks -> Simple Icons official SOLID single-colour paths:
         fill:currentColor stroke:none, rendered 18px so their solid mass
         matches the lighter 22px line icons in the same 4-column grid. */
  const BRAND_SOLID = {
    'brand-apple': { p: 'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701' },
    /* Xiaomi: Simple Icons ships a solid rounded-square plate around the `mi`
       wordmark.  Drop the plate so the theme's rounded icon container is the
       only frame, then scale the core lettering to fill the 24 grid cleanly. */
    'brand-mi': { p: 'M4.906 7.405h5.624c1.47 0 3.007.068 3.764.827.746.746.827 2.233.83 3.676v4.54a.15.15 0 0 1-.152.147h-1.947a.15.15 0 0 1-.152-.148V11.83c-.002-.806-.048-1.634-.464-2.051-.358-.36-1.026-.441-1.72-.458H7.158a.15.15 0 0 0-.151.147v6.98a.15.15 0 0 1-.152.148H4.906a.15.15 0 0 1-.15-.148V7.554a.15.15 0 0 1 .15-.149zm12.131 0h1.949a.15.15 0 0 1 .15.15v8.892a.15.15 0 0 1-.15.148h-1.949a.15.15 0 0 1-.151-.148V7.554a.15.15 0 0 1 .151-.149zM8.92 10.948h2.046c.083 0 .15.066.15.147v5.352a.15.15 0 0 1-.15.148H8.92a.15.15 0 0 1-.152-.148v-5.352a.15.15 0 0 1 .152-.147Z', transform: 'translate(12 12) scale(1.35) translate(-11.946 -11.7825)' },
    'huawei': { p: 'M3.67 6.14S1.82 7.91 1.72 9.78v.35c.08 1.51 1.22 2.4 1.22 2.4 1.83 1.79 6.26 4.04 7.3 4.55 0 0 .06.03.1-.01l.02-.04v-.04C7.52 10.8 3.67 6.14 3.67 6.14zM9.65 18.6c-.02-.08-.1-.08-.1-.08l-7.38.26c.8 1.43 2.15 2.53 3.56 2.2.96-.25 3.16-1.78 3.88-2.3.06-.05.04-.09.04-.09zm.08-.78C6.49 15.63.21 12.28.21 12.28c-.15.46-.2.9-.21 1.3v.07c0 1.07.4 1.82.4 1.82.8 1.69 2.34 2.2 2.34 2.2.7.3 1.4.31 1.4.31.12.02 4.4 0 5.54 0 .05 0 .08-.05.08-.05v-.06c0-.03-.03-.05-.03-.05zM9.06 3.19a3.42 3.42 0 00-2.57 3.15v.41c.03.6.16 1.05.16 1.05.66 2.9 3.86 7.65 4.55 8.65.05.05.1.03.1.03a.1.1 0 00.06-.1c1.06-10.6-1.11-13.42-1.11-13.42-.32.02-1.19.23-1.19.23zm8.299 2.27s-.49-1.8-2.44-2.28c0 0-.57-.14-1.17-.22 0 0-2.18 2.81-1.12 13.43.01.07.06.08.06.08.07.03.1-.03.1-.03.72-1.03 3.9-5.76 4.55-8.64 0 0 .36-1.4.02-2.34zm-2.92 13.07s-.07 0-.09.05c0 0-.01.07.03.1.7.51 2.85 2 3.88 2.3 0 0 .16.05.43.06h.14c.69-.02 1.9-.37 3-2.26l-7.4-.25zm7.83-8.41c.14-2.06-1.94-3.97-1.94-3.98 0 0-3.85 4.66-6.67 10.8 0 0-.03.08.02.13l.04.01h.06c1.06-.53 5.46-2.77 7.28-4.54 0 0 1.15-.93 1.21-2.42zm1.52 2.14s-6.28 3.37-9.52 5.55c0 0-.05.04-.03.11 0 0 .03.06.07.06 1.16 0 5.56 0 5.67-.02 0 0 .57-.02 1.27-.29 0 0 1.56-.5 2.37-2.27 0 0 .73-1.45.17-3.14z' },
    'samsung': { p: 'M19.8166 10.2808l.0459 2.6934h-.023l-.7793-2.6934h-1.2837v3.3925h.8481l-.0458-2.785h.023l.8366 2.785h1.2264v-3.3925zm-16.149 0l-.6418 3.427h.9284l.4699-3.1175h.0229l.4585 3.1174h.9169l-.6304-3.4269zm5.1805 0l-.424 2.6132h-.023l-.424-2.6132H6.5788l-.0688 3.427h.8596l.023-3.0832h.0114l.573 3.0831h.8711l.5731-3.083h.023l.0228 3.083h.8596l-.0802-3.4269zm-7.2664 2.4527c.0343.0802.0229.1949.0114.2522-.0229.1146-.1031.2292-.3324.2292-.2177 0-.3438-.126-.3438-.3095v-.3323H0v.2636c0 .7679.6074.9971 1.2493.9971.6189 0 1.1346-.2178 1.2149-.7794.0458-.298.0114-.4928 0-.5616-.1605-.722-1.467-.9283-1.5588-1.3295-.0114-.0688-.0114-.1375 0-.1834.023-.1146.1032-.2292.3095-.2292.2063 0 .321.126.321.3095v.2063h.8595v-.2407c0-.745-.6762-.8596-1.1576-.8596-.6074 0-1.1117.2063-1.2034.7564-.023.149-.0344.2866.0114.4585.1376.7106 1.364.9169 1.5358 1.3524m11.152 0c.0343.0803.0228.1834.0114.2522-.023.1146-.1032.2292-.3324.2292-.2178 0-.3438-.126-.3438-.3095v-.3323h-.917v.2636c0 .7564.596.9857 1.2379.9857.6189 0 1.1232-.2063 1.2034-.7794.0459-.298.0115-.4814 0-.5616-.1375-.7106-1.4327-.9284-1.5243-1.318-.0115-.0688-.0115-.1376 0-.1835.0229-.1146.1031-.2292.3094-.2292.1948 0 .321.126.321.3095v.2063h.848v-.2407c0-.745-.6647-.8596-1.146-.8596-.6075 0-1.1004.1948-1.192.7564-.023.149-.023.2866.0114.4585.1376.7106 1.341.9054 1.513 1.3524m2.8882.4585c.2407 0 .3094-.1605.3323-.2522.0115-.0343.0115-.0917.0115-.126v-2.533h.871v2.4642c0 .0688 0 .1948-.0114.2292-.0573.6419-.5616.8482-1.192.8482-.6303 0-1.1346-.2063-1.192-.8482 0-.0344-.0114-.1604-.0114-.2292v-2.4642h.871v2.533c0 .0458 0 .0916.0115.126 0 .0917.0688.2522.3095.2522m7.1518-.0344c.2522 0 .3324-.1605.3553-.2522.0115-.0343.0115-.0917.0115-.126v-.4929h-.3553v-.5043H24v.917c0 .0687 0 .1145-.0115.2292-.0573.6303-.596.8481-1.2034.8481-.6075 0-1.1461-.2178-1.2034-.8481-.0115-.1147-.0115-.1605-.0115-.2293v-1.444c0-.0574.0115-.172.0115-.2293.0802-.6419.596-.8482 1.2034-.8482s1.1347.2063 1.2034.8482c.0115.1031.0115.2292.0115.2292v.1146h-.8596v-.1948s0-.0803-.0115-.1261c-.0114-.0802-.0802-.2521-.3438-.2521-.2521 0-.321.1604-.3438.2521-.0115.0458-.0115.1032-.0115.1605v1.5702c0 .0458 0 .0916.0115.126 0 .0917.0917.2522.3323.2522' },
    'brand-synology': { p: 'M13.44 8.927l-.889.37.056.117a.623.623 0 0 1 .212-.054c.05 0 .093.017.126.046.033.028.058.081.072.16.015.08.022.29.022.634v2.736c0 .189-.013.316-.042.381a.295.295 0 0 1-.118.142c-.053.031-.147.045-.286.045v.12h1.481v-.12c-.154 0-.261-.017-.32-.048a.29.29 0 0 1-.126-.142c-.026-.06-.04-.187-.04-.378V8.927zm-11.722.34c-.33 0-.608.05-.84.147-.233.1-.411.246-.534.436a1.083 1.083 0 0 0-.185.612c0 .338.131.627.393.864.184.167.507.309.968.422.358.091.587.153.688.191a.7.7 0 0 1 .31.183c.058.07.088.158.088.259 0 .155-.07.291-.21.41-.142.116-.35.176-.628.176-.262 0-.47-.066-.625-.197-.154-.132-.255-.339-.307-.619L0 12.23c.056.48.228.845.517 1.096.289.252.704.378 1.244.378.371 0 .68-.054.93-.156a1.263 1.263 0 0 0 .781-1.169 1.29 1.29 0 0 0-.171-.684 1.203 1.203 0 0 0-.472-.437c-.2-.107-.508-.21-.927-.31-.418-.098-.683-.193-.79-.286a.326.326 0 0 1 .009-.524c.14-.105.336-.156.586-.156.24 0 .422.049.542.145.122.097.199.256.237.471l.864-.028c-.013-.395-.154-.71-.425-.949-.271-.235-.674-.353-1.208-.353zm21.808.33a.475.475 0 1 0-.002.95.475.475 0 0 0 .002-.95zm0 .072a.4.4 0 0 1 .401.403c0 .116-.05.22-.128.294l-.086-.135a.396.396 0 0 0-.065-.078.212.212 0 0 0-.048-.03.2.2 0 0 0 .127-.057.144.144 0 0 0 .043-.109.178.178 0 0 0-.025-.091.125.125 0 0 0-.067-.055.309.309 0 0 0-.123-.02h-.266v.606h.08v-.268h.091c.02 0 .036.001.045.003.013.004.025.007.036.014.013.01.024.023.04.043.015.019.035.049.059.083l.08.125h.043a.396.396 0 0 1-.237.08.405.405 0 0 1-.404-.405c0-.224.18-.403.404-.403zm-.157.191h.191c.044 0 .077.01.097.027a.089.089 0 0 1 .03.07.09.09 0 0 1-.016.055.076.076 0 0 1-.047.035.196.196 0 0 1-.085.013h-.17zm-15.037.6c-.41 0-.752.17-1.023.514v-.455h-.754v3.105h.814v-1.401c0-.348.022-.583.063-.713a.583.583 0 0 1 .234-.306.666.666 0 0 1 .385-.118c.11 0 .208.028.287.082.08.054.135.13.17.229.037.099.054.314.054.646v1.581h.816V11.7a2.54 2.54 0 0 0-.046-.55.925.925 0 0 0-.16-.343.83.83 0 0 0-.341-.25 1.285 1.285 0 0 0-.499-.097zm2.65 0a1.7 1.7 0 0 0-.826.2 1.39 1.39 0 0 0-.571.586 1.684 1.684 0 0 0-.202.793c0 .356.068.657.202.904.134.25.33.438.588.566.259.129.53.194.814.194.46 0 .841-.156 1.144-.463.303-.31.455-.698.455-1.167 0-.465-.15-.85-.451-1.156-.3-.305-.683-.457-1.154-.457zm7.315.05c-.351 0-.64.108-.865.323a1.02 1.02 0 0 0-.336.77c0 .194.05.371.147.534.1.162.24.285.423.379-.223.187-.366.335-.429.44a.55.55 0 0 0-.092.271c0 .068.024.13.071.184.046.056.127.116.24.187a9.626 9.626 0 0 0-.329.355c-.113.145-.19.253-.226.336a.41.41 0 0 0-.034.157c0 .12.081.232.246.343.291.19.649.284 1.071.284.55 0 .996-.16 1.337-.477.232-.216.35-.45.35-.694a.613.613 0 0 0-.183-.45.838.838 0 0 0-.49-.227 8.478 8.478 0 0 0-.878-.053 4.257 4.257 0 0 1-.46-.027c-.105-.015-.177-.04-.212-.075-.038-.037-.056-.072-.056-.112a.37.37 0 0 1 .05-.159.868.868 0 0 1 .186-.221c.156.049.309.07.459.07.36 0 .648-.1.864-.301a.956.956 0 0 0 .323-.722c0-.247-.062-.45-.187-.61h.394c.097 0 .15-.002.167-.01a.056.056 0 0 0 .035-.025.289.289 0 0 0 .018-.12.214.214 0 0 0-.02-.105.083.083 0 0 0-.033-.028.83.83 0 0 0-.166-.008h-.639a1.307 1.307 0 0 0-.746-.21zm-2.752 0c-.252 0-.49.065-.714.194a1.437 1.437 0 0 0-.546.61 1.816 1.816 0 0 0-.205.825c0 .381.114.724.34 1.03a1.29 1.29 0 0 0 1.09.543c.28 0 .532-.07.76-.211.23-.14.409-.35.54-.627.13-.276.194-.55.194-.821 0-.385-.118-.725-.354-1.022a1.344 1.344 0 0 0-1.105-.522zm-12.182.009l1.174 3.113a1.193 1.193 0 0 1-.21.431c-.09.112-.23.167-.419.167-.102 0-.218-.013-.344-.04l.067.645c.152.033.307.052.464.052.155 0 .294-.019.418-.052a1.04 1.04 0 0 0 .31-.138.862.862 0 0 0 .224-.234 2.2 2.2 0 0 0 .205-.414l.199-.545 1.085-2.985h-.844l-.722 2.204-.74-2.204zm16.631.078v.122a.84.84 0 0 1 .245.091c.035.029.08.08.136.157.072.102.125.186.158.255l1.088 2.275-.213.526c-.079.194-.158.326-.236.393-.08.068-.15.104-.217.104a.878.878 0 0 1-.167-.05.924.924 0 0 0-.3-.07c-.105 0-.19.025-.25.084a.286.286 0 0 0-.092.22c0 .098.042.183.126.257a.457.457 0 0 0 .322.112c.18 0 .366-.072.56-.223.193-.15.35-.37.469-.664l1.226-3.014a1.6 1.6 0 0 1 .113-.254.55.55 0 0 1 .145-.146.473.473 0 0 1 .188-.053v-.122h-.978v.122c.093 0 .16.008.197.023a.172.172 0 0 1 .083.057.146.146 0 0 1 .023.087c0 .091-.019.18-.056.271l-.675 1.671-.737-1.53c-.074-.15-.11-.268-.11-.356a.21.21 0 0 1 .074-.16.346.346 0 0 1 .224-.063h.068v-.122zm-1.753.08c.175 0 .316.074.43.217.15.196.224.466.224.815 0 .265-.053.46-.16.584a.516.516 0 0 1-.41.188.528.528 0 0 1-.43-.216c-.149-.19-.223-.458-.223-.802 0-.268.054-.461.163-.59a.515.515 0 0 1 .406-.197zm-2.798.054c.242 0 .44.102.598.312.23.308.346.727.346 1.263 0 .429-.07.73-.209.905a.646.646 0 0 1-.528.264c-.286 0-.516-.161-.691-.477-.174-.32-.263-.695-.263-1.135 0-.272.037-.493.11-.669a.731.731 0 0 1 .285-.361.667.667 0 0 1 .352-.102zm-4.463.395c.216 0 .396.084.543.247.144.162.216.397.216.703 0 .311-.072.55-.216.712a.695.695 0 0 1-.543.248.695.695 0 0 1-.542-.248c-.147-.161-.22-.398-.22-.708 0-.308.073-.545.22-.707a.704.704 0 0 1 .542-.247zm6.66 2.498c.265.036.647.065 1.142.08.34.007.566.034.68.083.113.048.17.13.17.241 0 .157-.094.304-.282.442-.19.138-.48.208-.874.208-.414 0-.732-.07-.951-.204-.128-.078-.19-.168-.19-.277 0-.078.024-.169.076-.26a1.51 1.51 0 0 1 .228-.313z' },
    'qnap': { p: 'M1.3164 9.955C.438 9.955 0 10.3094 0 11.0177v1.9512c0 .704.438 1.0566 1.3164 1.0566h2.5703c0-.0061.1487.0049.377-.0293-.2145-.3087-.6112-.6434-.9825-.9121l-.0683-.0488H1.6133v-2.1133H3.744v1.793c.6399.1993 1.0793.4554 1.379.6992.0507-.1283.0761-.2763.0761-.4454v-1.9511c0-.6699-.3928-1.0238-1.1758-1.0606v-.002zm4.9649.0528c-.1551 0-.274.044-.3575.1309-.1468.1535-.1164.3461-.1308.3535v3.5176h1.4453s-.0081-1.8582-.0117-2.4063c.0062-.036.0323-.088.1425-.0742 0 0 .0426.0012.0606.0332.2786.445 2.1035 2.4473 2.1035 2.4473h1.5v-4.002H9.5703v2.3281c-.022.0535-.095.044-.1308.006-.258-.399-1.2508-1.7643-1.5684-2.1993-.0202-.0243-.1248-.1348-.3555-.1348Zm6.584 0c-.3665 0-.6468.0763-.8438.2305-.202.1592-.3027.371-.3027.6387v3.1328h1.5273v-1.0664h2.1406v1.0664h1.5293V10.877c0-.2711-.0993-.4848-.2969-.6387-.197-.1542-.4793-.2305-.8457-.2305zm5.9179 0c-.366 0-.6481.0778-.8457.2324-.197.1533-.2976.361-.3027.6192v3.1504h1.5293v-1.045h2.4707c.6714 0 1.0078-.268 1.0078-.8085V10.873c0-.3081-.0845-.529-.248-.664-.2801-.2223-.743-.1877-.7032-.2012zm4.7246.0723c-.248.0126-.4473.2195-.4473.4707 0 .259.2116.4687.4707.4687A.4684.4684 0 0 0 24 10.5508c0-.2593-.2096-.4707-.4688-.4707-.008 0-.0154-.0004-.0234 0zm.002.0683c.0068-.0003.0146 0 .0215 0 .2213.0007.3998.1813.4004.4024a.3996.3996 0 0 1-.4004.3984c-.221-.0005-.4001-.1777-.4004-.3984.0003-.2142.1675-.391.379-.4024zm-.1894.1407v.5332h.0722v-.2364c.0404-.0023.081.0013.1211.002.0326.0073.0642.0456.0684.0508.0452.0579.0807.1224.121.1836h.088l-.0918-.1445a.3512.3512 0 0 0-.0586-.0703.1786.1786 0 0 0-.043-.0274c.0514-.007.0887-.023.1133-.0488.0434-.0465.05-.1157.0137-.1758-.0217-.036-.0561-.0664-.166-.0664zm.0722.0586h.168c.1513 0 .134.1407.0586.168-.0737.0188-.1513.0064-.2266.0097zm-10.1465.7011h2.1407v1.1582H13.246zm5.8965 0h1.9434v1.0371h-1.9434zm-16.3574 1.539c.4791.3043 1.3518.9071 1.6406 1.4571h1.0879c-.1858-.3314-.814-1.1293-2.7285-1.457Z' },
    /* UGREEN official Simple Icons mark — four mirrored leaf petals forming
       the NAS-era brand glyph (NOT the UGREEN letter wordmark).  The source
       path is drawn on a ~160 grid and uses a matrix transform to scale into
       the standard 24x24 viewBox.  No `wide`: like Apple/Xiaomi/Huawei it is
       a regular 20x20 square badge, not a 44x22 cropped wordmark. */
    'ugreen': { p: 'M36.21,56.43c8.12,16.43,15.61,13.88,24.28,29.62V39.6c0-15.55-12.96-28.15-28.95-28.15v26.39c.26,5.25,.53,10.23,4.67,18.6Zm24.28,78.24v-24.2c.16-12.01-7.13-26.61-16.7-33.75-3.94-3.35-8-6.82-12.25-14.49v37.98c0,19.49,13.67,36.08,32.41,40.86-2.09-1.4-3.45-3.74-3.45-6.39ZM118.46,37.83V11.44c-15.99,0-28.95,12.6-28.95,28.15v46.45c4.25-7.68,8.31-11.15,12.26-14.5,9.57-7.12,16.86-21.77,16.7-33.72Zm-32.41,103.22c18.74-4.77,32.41-21.37,32.41-40.86,0,0,0-37.98,0-37.98-4.25,7.67-8.31,11.14-12.25,14.49-9.61,7.16-16.85,21.76-16.7,33.75v24.2c0,2.65-1.37,4.99-3.45,6.39Z', transform: 'matrix(0.1543 0 0 0.1543 0.4278 0.235)' },
    'brand-ps': { p: 'M8.984 2.596v17.547l3.915 1.261V6.688c0-.69.304-1.151.794-.991.636.18.76.814.76 1.505v5.875c2.441 1.193 4.362-.002 4.362-3.152 0-3.237-1.126-4.675-4.438-5.827-1.307-.448-3.728-1.186-5.39-1.502zm4.656 16.241l6.296-2.275c.715-.258.826-.625.246-.818-.586-.192-1.637-.139-2.357.123l-4.205 1.5V14.98l.24-.085s1.201-.42 2.913-.615c1.696-.18 3.785.03 5.437.661 1.848.601 2.04 1.472 1.576 2.072-.465.6-1.622 1.036-1.622 1.036l-8.544 3.107V18.86zM1.807 18.6c-1.9-.545-2.214-1.668-1.352-2.32.801-.586 2.16-1.052 2.16-1.052l5.615-2.013v2.313L4.205 17c-.705.271-.825.632-.239.826.586.195 1.637.15 2.343-.12L8.247 17v2.074c-.12.03-.256.044-.39.073-1.939.331-3.996.196-6.038-.479z' },
    'brand-nintendo': { p: 'M0 .6h7.1l9.85 15.9V.6H24v22.8h-7.04L7.06 7.5v15.9H0V.6' },
    'brand-windows': { p: 'M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801' },
    'aqara': { p: 'M2 20.803L7.47 6.274c.684-1.881 2.393-3.077 4.445-3.077c2.051 0 3.76 1.196 4.444 3.077L22 20.803h-2.735L14.137 7.128c-.342-1.025-1.197-1.538-2.222-1.538c-1.026 0-1.881.513-2.223 1.538l-1.196 3.248c-1.539 1.026-2.222 2.906-1.71 4.615l-2.222 5.812Zm10.684-7.008a2.393 2.393 0 1 1-4.786 0a2.393 2.393 0 0 1 4.786 0' },
    'brand-sony': { p: 'M8.5505 9.8881c.921 0 1.6574.2303 2.2209.7423.3848.3485.5999.8454.5939 1.3665a1.9081 1.9081 0 0 1-.5939 1.3726c-.5272.4848-1.3483.7423-2.221.7423-.8725 0-1.6785-.2575-2.2148-.7423-.3908-.3485-.609-.8484-.603-1.3726 0-.518.2182-1.015.603-1.3665.5-.4545 1.3847-.7423 2.2149-.7423zm.003 3.6692c.4606 0 .8878-.1606 1.1878-.4575.2999-.2999.4332-.6605.4332-1.1029 0-.4242-.1484-.821-.4333-1.1029-.2938-.2908-.7332-.4545-1.1877-.4545s-.8938.1637-1.1907.4545c-.2848.2818-.4333.6787-.4333 1.103-.006.409.1485.806.4333 1.1029.2969.2939.7332.4575 1.1907.4575zm-4.8418-1.9665c.1605.0424.315.094.4666.1636a1.352 1.352 0 0 1 .3787.2576c.197.206.309.4817.306.7665a.9643.9643 0 0 1-.3787.7788 2.0662 2.0662 0 0 1-.709.3485 3.7231 3.7231 0 0 1-1.1938.1697c-.352 0-.5467-.0406-.8138-.0962l-.077-.016c-.294-.0666-.5817-.1575-.8575-.2787a.0695.0695 0 0 0-.0424-.0121c-.0454 0-.0818.0394-.0818.0848v.203H.1212v-1.4786h.5242a.7559.7559 0 0 0 .1363.418c.2121.2607.4394.3607.6575.4395.3666.1212.7514.1848 1.1362.1969.5526 0 .8756-.134.9455-.163l.009-.0037.0062-.0023c.0616-.0226.3119-.1143.3119-.3916 0-.2743-.2338-.334-.387-.373l-.022-.0058c-.1708-.046-.562-.0872-.9897-.1323l-.1526-.016c-.4848-.0515-.9696-.1273-1.1968-.1758-.4977-.1097-.6942-.2917-.816-.4045l-.0082-.0076A1.0192 1.0192 0 0 1 0 11.1608c0-.497.3394-.797.7575-.9817.4454-.2.9756-.288 1.4392-.288.8211.0031 1.4877.2697 1.727.394.097.0515.1455-.0121.1455-.0606v-.1484h.5272v1.2876h-.4727a.9056.9056 0 0 0-.2939-.4909 1.289 1.289 0 0 0-.297-.1787c-.3968-.1667-.821-.2515-1.2513-.2455-.4423 0-.8665.085-1.0786.2153-.1333.0818-.2.1848-.2.306 0 .1727.1454.2424.2182.2636.1967.0597.6328.103.972.1369.0736.0073.1426.0142.2036.0206.3272.0334 1.012.1243 1.315.2zm18.1673-.9966v-.4787H24v.4696h-.4757c-.1727 0-.2424.0334-.3727.1788l-1.4271 1.63a.098.098 0 0 0-.0182.0698v.7423a1.106 1.106 0 0 0 .0121.103.1496.1496 0 0 0 .1.0909.9368.9368 0 0 0 .1303.009h.4848v.4698h-2.5724v-.4697h.4606a.9343.9343 0 0 0 .1302-.0091.1627.1627 0 0 0 .1031-.091.5626.5626 0 0 0 .009-.1v-.7422c0-.0242 0-.0242-.0333-.0636a606.7592 606.7592 0 0 0-1.4119-1.6028c-.0758-.0788-.2061-.2061-.406-.2061h-.4576v-.4696h2.5876v.4696h-.3121c-.0697 0-.1182.0697-.0576.1455 0 0 .8696 1.0392.8787 1.0513.0091.0122.0152.0122.0273.003.0121-.009.8938-1.0453.8999-1.0543a.0912.0912 0 0 0-.0182-.1273.1095.1095 0 0 0-.0606-.0182zm-6.284-.0031h.4848c.2212 0 .2606.0848.2636.2909l.0273 1.5664-2.5815-2.324H11.944v.4697h.412c.297 0 .3182.1636.3182.309v2.2138c.0004.1285.0009.295-.1818.295h-.506v.4667h2.1634v-.4697h-.5273c-.212 0-.2211-.097-.2242-.303v-1.8816l2.9724 2.6511h.7575l-.0394-2.9966c.003-.218.0182-.2908.2424-.2908h.4726v-.4697H15.595Z' },
  };


  /* ---- BRAND LIBRARY REFRESH -------------------------------------------
     Core brands for the 8-tile 品牌 (Brands) category.  All paths are
     official single-colour geometry (fill:currentColor, stroke:none).
     Wide wordmarks get a viewBox cropped to their measured content bounds
     (Samsung y9.7-14.3, Sony y9.89-14.11) plus wide:true so F.icon emits
     the flux-brand-wide class and CSS renders them in a 44x22 container
     instead of a smushed 18px square.  UGREEN uses its Simple Icons four-petal
     glyph at a regular 20x20 square.  The retired IKEA mark (0 6.9 24 10.2)
     stays defined below only so saved profiles referencing `ikea` render.
     Square/round badges (Apple / Xiaomi / Huawei / Google / Aqara) keep the
     default 0 0 24 24 viewBox and render at a uniform 20px. */
  BRAND_SOLID['google'] = { p: 'M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z' };
  /* Legacy IKEA profile fallback: keep only the lettering, drop the solid
     plate + oval backdrop so no dark block appears behind the glyph. */
  BRAND_SOLID['ikea']   = { p: 'M11.777 10.258h4.176v.964c-.103-.047-.203-.047-.306-.047h-1.758v.46h1.689v.732h-1.689v.457h1.758c.103 0 .203 0 .306-.05v.967h-4.176c.052-.101.052-.198.052-.299V10.56c0-.101 0-.198-.052-.302zm-7.076.302v2.881c0 .101 0 .198.052.299H2.4c.052-.101.052-.198.052-.299V10.56c0-.101 0-.198-.052-.299h2.353c-.052.101-.052.198-.052.299zm6.447 2.881c.076.107.158.208.255.299H8.805c0-.101-.1-.306-.21-.467-.11-.161-.705-1.044-.705-1.044v1.212c0 .101 0 .198.052.299H5.778c.052-.101.052-.198.052-.299V10.56c0-.101 0-.198-.052-.299h2.164c-.052.101-.052.198-.052.299v1.259s.691-.88.85-1.085c.12-.154.268-.373.268-.473h2.257c-.155.101-.327.282-.468.45l-.826.984s1.039 1.548 1.177 1.746zm10.546-3.005a.178.178 0 0 0-.175-.178h-.21v.551h.083v-.195h.12l.11.195h.093l-.12-.212a.184.184 0 0 0 .099-.161zm-.189.101h-.114v-.191h.124c.055 0 .093.047.093.101 0 .053-.048.093-.103.09zm-.021-.457h-.031a.444.444 0 0 0-.437.457c0 .007 0 .017-.003.023a.466.466 0 0 0 .482.447.464.464 0 0 0 .458-.47v-.017a.454.454 0 0 0-.469-.44zm0 .823a.372.372 0 0 1-.375-.366v-.027a.357.357 0 0 1 .375-.339c.206 0 .375.165.375.366s-.168.366-.375.366zm-.877-.339c-.038-.101-.093-.198-.065-.299h-3.017c.014.101-.024.198-.062.299l-1.07 2.881a.852.852 0 0 1-.162.299h1.785c-.014-.101.024-.198.058-.299.034-.101.072-.198.072-.198l.021-.054h1.304l.021.05c.048.118.083.198.083.198.041.101.079.198.069.299h2.263a.837.837 0 0 1-.169-.299 690.277 690.277 0 0 0-1.131-2.877zm-2.167 1.893c.155-.42.289-.772.299-.806.028-.074.048-.151.062-.228.017.077.041.154.069.228l.316.806h-.746z', transform: 'translate(12 12) scale(1.05) translate(-12 -13.29)' };
  BRAND_SOLID['sony']   = { p: 'M8.5505 9.8881c.921 0 1.6574.2303 2.2209.7423.3848.3485.5999.8454.5939 1.3665a1.9081 1.9081 0 0 1-.5939 1.3726c-.5272.4848-1.3483.7423-2.221.7423-.8725 0-1.6785-.2575-2.2148-.7423-.3908-.3485-.609-.8484-.603-1.3726 0-.518.2182-1.015.603-1.3665.5-.4545 1.3847-.7423 2.2149-.7423zm.003 3.6692c.4606 0 .8878-.1606 1.1878-.4575.2999-.2999.4332-.6605.4332-1.1029 0-.4242-.1484-.821-.4333-1.1029-.2938-.2908-.7332-.4545-1.1877-.4545s-.8938.1637-1.1907.4545c-.2848.2818-.4333.6787-.4333 1.103-.006.409.1485.806.4333 1.1029.2969.2939.7332.4575 1.1907.4575zm-4.8418-1.9665c.1605.0424.315.094.4666.1636a1.352 1.352 0 0 1 .3787.2576c.197.206.309.4817.306.7665a.9643.9643 0 0 1-.3787.7788 2.0662 2.0662 0 0 1-.709.3485 3.7231 3.7231 0 0 1-1.1938.1697c-.352 0-.5467-.0406-.8138-.0962l-.077-.016c-.294-.0666-.5817-.1575-.8575-.2787a.0695.0695 0 0 0-.0424-.0121c-.0454 0-.0818.0394-.0818.0848v.203H.1212v-1.4786h.5242a.7559.7559 0 0 0 .1363.418c.2121.2607.4394.3607.6575.4395.3666.1212.7514.1848 1.1362.1969.5526 0 .8756-.134.9455-.163l.009-.0037.0062-.0023c.0616-.0226.3119-.1143.3119-.3916 0-.2743-.2338-.334-.387-.373l-.022-.0058c-.1708-.046-.562-.0872-.9897-.1323l-.1526-.016c-.4848-.0515-.9696-.1273-1.1968-.1758-.4977-.1097-.6942-.2917-.816-.4045l-.0082-.0076A1.0192 1.0192 0 0 1 0 11.1608c0-.497.3394-.797.7575-.9817.4454-.2.9756-.288 1.4392-.288.8211.0031 1.4877.2697 1.727.394.097.0515.1455-.0121.1455-.0606v-.1484h.5272v1.2876h-.4727a.9056.9056 0 0 0-.2939-.4909 1.289 1.289 0 0 0-.297-.1787c-.3968-.1667-.821-.2515-1.2513-.2455-.4423 0-.8665.085-1.0786.2153-.1333.0818-.2.1848-.2.306 0 .1727.1454.2424.2182.2636.1967.0597.6328.103.972.1369.0736.0073.1426.0142.2036.0206.3272.0334 1.012.1243 1.315.2zm18.1673-.9966v-.4787H24v.4696h-.4757c-.1727 0-.2424.0334-.3727.1788l-1.4271 1.63a.098.098 0 0 0-.0182.0698v.7423a1.106 1.106 0 0 0 .0121.103.1496.1496 0 0 0 .1.0909.9368.9368 0 0 0 .1303.009h.4848v.4698h-2.5724v-.4697h.4606a.9343.9343 0 0 0 .1302-.0091.1627.1627 0 0 0 .1031-.091.5626.5626 0 0 0 .009-.1v-.7422c0-.0242 0-.0242-.0333-.0636a606.7592 606.7592 0 0 0-1.4119-1.6028c-.0758-.0788-.2061-.2061-.406-.2061h-.4576v-.4696h2.5876v.4696h-.3121c-.0697 0-.1182.0697-.0576.1455 0 0 .8696 1.0392.8787 1.0513.0091.0122.0152.0122.0273.003.0121-.009.8938-1.0453.8999-1.0543a.0912.0912 0 0 0-.0182-.1273.1095.1095 0 0 0-.0606-.0182zm-6.284-.0031h.4848c.2212 0 .2606.0848.2636.2909l.0273 1.5664-2.5815-2.324H11.944v.4697h.412c.297 0 .3182.1636.3182.309v2.2138c.0004.1285.0009.295-.1818.295h-.506v.4667h2.1634v-.4697h-.5273c-.212 0-.2211-.097-.2242-.303v-1.8816l2.9724 2.6511h.7575l-.0394-2.9966c.003-.218.0182-.2908.2424-.2908h.4726v-.4697H15.595Z', viewBox: '0 9.6 24 4.8', wide: true };
  /* Samsung official glyph is a flat SAMSUNG wordmark inside the 24 grid;
     crop + wide so the lettering is legible instead of a 4px smudge. */
  BRAND_SOLID['samsung'].viewBox = '0 9.7 24 4.6';
  BRAND_SOLID['samsung'].wide = true;
  /* Device-name auto-matching: a hostname resolving to any of these model /
     ecosystem names renders the matching official brand mark. */
  ['google','pixel','nest','chromecast','android'].forEach(function (n) { BRAND_SOLID[n] = BRAND_SOLID['google']; });
  ['sony','bravia','alpha','wh-1000xm','wf-1000xm','xperia'].forEach(function (n) { BRAND_SOLID[n] = BRAND_SOLID['sony']; });
  /* IKEA and its ecosystem aliases are kept as saved-profile fallbacks; the
     brand picker now offers UGREEN instead (see BRAND_SOLID['ugreen'] above). */
  ['ikea','tradfri','dirigera','symfonisk'].forEach(function (n) { BRAND_SOLID[n] = BRAND_SOLID['ikea']; });
  /* UGREEN / 绿联 NAS ecosystem — DXP and DH2/DH4 families are all matched
     to the official UGREEN four-petal glyph by DEVICE_RULES below. */
  /* v3.9.165: the game-console tiles "Switch" and "PS5" now render with the
     official Nintendo / PlayStation trademarks.  Reusing the exact same
     solid paths as the retired brand-ps / brand-nintendo tiles keeps one data
     source: DEVICE_RULES auto-detection, QUICK_ICONS and SLOT_ICONS all pick
     up the logo automatically with no other call-site changes.  The brand
     aliases themselves stay defined for backward compatibility with saved
     profiles even though they are no longer offered in the brand picker. */
  BRAND_SOLID['switch'] = BRAND_SOLID['brand-nintendo'];
  BRAND_SOLID['ps5']     = BRAND_SOLID['brand-ps'];

  /* v3.9.166: Xbox console tile uses the official Simple Icons sphere-X
     trademark (v7.14.0, removed from later releases).  A true negative-space
     solid glyph — the flat X cut-outs inside the round disc — so it matches
     PlayStation / Nintendo / Apple as a solid 18px brand mark. */
  BRAND_SOLID['xbox'] = { p: 'M4.102 21.033C6.211 22.881 8.977 24 12 24c3.026 0 5.789-1.119 7.902-2.967 1.877-1.912-4.316-8.709-7.902-11.417-3.582 2.708-9.779 9.505-7.898 11.417zm11.16-14.406c2.5 2.961 7.484 10.313 6.076 12.912C23.002 17.48 24 14.861 24 12.004c0-3.34-1.365-6.362-3.57-8.536 0 0-.027-.022-.082-.042-.063-.022-.152-.045-.281-.045-.592 0-1.985.434-4.805 3.246zM3.654 3.426c-.057.02-.082.041-.086.042C1.365 5.642 0 8.664 0 12.004c0 2.854.998 5.473 2.661 7.533-1.401-2.605 3.579-9.951 6.08-12.91-2.82-2.813-4.216-3.245-4.806-3.245-.131 0-.223.021-.281.046v-.002zM12 3.551S9.055 1.828 6.755 1.746c-.903-.033-1.454.295-1.521.339C7.379.646 9.659 0 11.984 0H12c2.334 0 4.605.646 6.766 2.085-.068-.046-.615-.372-1.52-.339C14.946 1.828 12 3.545 12 3.545v.006z' };

  /* Unified renderer.  Every glyph shares viewBox 0 0 24 24.  Brand names in
     BRAND_SOLID switch to Simple Icons solid mode (fill:currentColor,
     stroke:none) so the trademark is a flat official silhouette; optionally a
     <g transform> remaps sources drawn on a larger grid (e.g. UGREEN's 160-grid
     path scaled into the 24 viewBox).  All other
     names use Lucide/Tabler precision-line mode at stroke-width 1.6 with
     round caps/joins.  `strokeWidth` is kept in the signature for older call
     sites; device icons pass 1.6 explicitly and UI glyphs may override. */
  F.icon = function (name, cls, strokeWidth, size) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const brand = BRAND_SOLID[name];
    if (brand) {
      svg.setAttribute('fill', 'currentColor');
      svg.setAttribute('stroke', 'none');
      /* Wide wordmarks (Samsung / Sony) are extremely flat inside the 24x24
         grid: with a square viewBox the glyph only paints ~4px tall and reads
         as a tiny smudge.  Crop the viewBox to the measured content bounds
         and tag with `flux-brand-wide` so CSS can give them a 44x22 container
         (width="44" height="22") instead of the 18-20px square used for badge
         marks — the lettering stays crisp at banner ratio.  Square glyphs
         like UGREEN keep the 24x24 viewBox and render as normal 20px badges. */
      if (brand.viewBox) svg.setAttribute('viewBox', brand.viewBox);
      /* `flux-icon-brand` carries the optical weight balancing (smaller draw
         size + softer opacity) so solid marks sit calmly beside 1.6px Lucide
         outlines in both light and dark modes. */
      svg.setAttribute('class', 'flux-brand-solid flux-icon-brand' + (brand.wide ? ' flux-brand-wide' : '') + (cls ? ' ' + cls : ''));
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', brand.p);
      path.setAttribute('fill', 'currentColor');
      path.setAttribute('stroke', 'none');
      if (brand.transform) {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('transform', brand.transform);
        g.appendChild(path);
        svg.appendChild(g);
      } else {
        svg.appendChild(path);
      }
    } else {
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', strokeWidth || '1.6');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      if (cls) svg.setAttribute('class', cls);
      svg.innerHTML = P[name] || P.grid;
    }
    if (size) { svg.setAttribute('width', size); svg.setAttribute('height', size); }
    return svg;
  };

  /* ---- Client device icon detection ------------------------------------
     Pure, dependency-free: infer a physical-form outline from hostname (and
     optionally MAC).  Every returned name is one of the 26 canonical icons
     in F.Profiles.ICONS, so auto-detected devices always highlight a tile.
     Specific models are tested before generic words. */
  const DEVICE_RULES = [
    /*** smart-home appliances — specific brands/models before generic words.
         Order matters: `blind`/`shade` precede camera/tv, `light` precedes
         generic IoT, `dishwasher`/`washer` precede no competing generic. ***/
    [/窗帘|curtain|shade|blind|dooya|杜亚|aqara[-\s]?curtain/, 'curtain'],
    [/插座|智能插座|排插|smart[-\s]?plug|outlet|socket|(^|[^a-z])plug([^a-z]|$)/, 'plug'],
    [/洗碗机|dishwasher|viomi[-\s]?dw|midea[-\s]?dw|siemens[-\s]?dw/, 'dishwasher'],
    /* washer / fridge retired from the picker: their keywords now fall through
       to the generic IoT chip.  Legacy saved profiles still render (the SVG
       outlines are kept in P), so no existing client loses its icon. */
    [/电饭煲|电饭锅|rice[-\s]?cooker|ih[-\s]?cooker|(^|[^a-z])cooker([^a-z]|$)|(^|[^a-z])rice([^a-z]|$)/, 'rice_cooker'],
    /*** v3.9.162 brands — Aqara hub BEFORE generic light/iot (yeelight/lumi) ***/
    [/aqara|lumi|mijia|米家|yeelight|tuya|涂鸦|(^|[^a-z])aqara([^a-z]|$)/, 'aqara'],
    [/灯|台灯|吸顶灯|灯带|筒灯|射灯|philips[-\s]?hue|wled|(^|[^a-z])light([^a-z]|$)|(^|[^a-z])lamp([^a-z]|$)|(^|[^a-z])bulb([^a-z]|$)/, 'light'],
    /*** wearables & dedicated audio ***/
    [/airpods?|tws/, 'airpods'],
    /* Standard HomePod (cylinder) wins over the mini when a size/model token
       is present; bare "homepod" still resolves to the mini glyph. */
    [/homepod[-\s]?(pro|studio|tower|full|2|gen2)|home[-\s]?pod[-\s]?(pro|studio|tower)/, 'homepod-pro'],
    [/homepod|home[-\s]?pod/, 'homepod'],
    /* Smart headset (AR/VR) — specific models/vendors before generic vr/ar tokens. */
    [/vision[-\s]?pro|apple[-\s]?vision|quest|[0-9]?pico|xreal|rokid|nreal|magic[-\s]?leap|(^|[^a-z])vr([^a-z]|$)|(^|[^a-z])ar([^a-z]|$)|智能头显|头显|智能眼镜|ar[-\s]?眼镜/, 'ar-vr'],
    /* 手环 gets its own slim band outline; watch stays the round-face one. */
    [/手环|fitness[-\s]?band|(^|[^a-z])band([^a-z]|$)/, 'band'],
    [/watch|手表/, 'watch'],
    /* gamepad before `pad` so its trailing "pad" is not read as a tablet */
    [/steam[-\s]?deck|rog[-\s]?ally|legion[-\s]?go|ayaneo|(^|[^a-z])gpd([^a-z]|$)|miyoo|anbernic|handheld|portable[-\s]?console|掌机|游戏掌机|gamepad|手柄|控制器/, 'handheld'],
    /*** TV boxes & speakers — before generic `tv` / `mi` ***/
    [/apple[-\s]?tv|appletv|shield|mi[-\s]?box|机顶盒|播放器|mediabox|set[-\s]?top/, 'mediabox'],
    [/xiaoai|小爱|speaker|音箱|音响|echo/, 'speaker'],
    /*** tablets & laptops — `pad`/`laptop` before generic `phone`/`pc` ***/
    [/ipad|(^|[^a-z])pad([^a-z]|$)|平板/, 'tablet'],
    [/mac[-\s]?mini|macmini|nuc|软路由/, 'macmini'],
    [/macbook|笔记本|laptop/, 'laptop'],
    /* v3.9.162 all-in-one — after laptop so "macbook" still wins. */
    [/imac|all[-\s]?in[-\s]?one|(^|[^a-z])aio([^a-z]|$)/, 'aio'],
    /*** storage & server — v3.9.162 splits the old catch-all 'server' rule.
         Order: specific NAS brands (qnap branding) > disk arrays > nas >
         servers/VMs.  Each keyword set mirrors F.Profiles.ICONS. ***/
    [/qnap|(^|[^a-z])ts-[a-z0-9]|(^|[^a-z])tvs-[a-z0-9]/, 'qnap'],
    [/fnos|飞牛|truenas|unraid|(^|[^a-z])das([^a-z]|$)|(^|[^a-z])raid([^a-z]|$)|(^|[^a-z])disk([^a-z]|$)|(^|[^a-z])storage([^a-z]|$)/, 'storage'],
    /* UGREEN / 绿联 NAS — must precede the generic `nas` rule so names like
       `nas-ugreen` / `绿联NAS` resolve to the official UGREEN glyph.
       Keywords: ugreen, nas-ugreen (covered by ugreen), 绿联, dxp, dh2/dh4. */
    [/ugreen|绿联|(^|[^a-z])dxp([0-9]|[^a-z]|$)|(^|[^a-z])dh[24]([^a-z]|$)/, 'ugreen'],
    [/nas|synology|群晖|存储|ds[0-9]{3,4}/, 'nas'],
    [/pve|proxmox|esxi|vsphere|ubuntu|debian|centos|(^|[^a-z])linux([^a-z]|$)|docker|(^|[^a-z])vm([^a-z]|$)|服务器|虚拟机|(^|[^a-z])server([^a-z]|$)/, 'server'],
    /*** consoles — brand-level display labels (Nintendo / PlayStation)
         cover the whole family while these detectors keep matching every
         concrete model name, e.g. switch / ns / nintendo and ps4 / ps5 /
         ps-portal / playstation. ***/
    [/switch|nintendo|(^|[^a-z])ns([^a-z]|$)/, 'switch'],
    [/ps5|playstation|ps4|ps[-\s]?portal/, 'ps5'],
    [/xbox[-\s]?(series|one)?|xsx|xss|msft[-\s]?xbox/, 'xbox'],
    [/steam[-\s]?deck|rog[-\s]?ally|legion[-\s]?go|ayaneo|(^|[^a-z])gpd([^a-z]|$)|miyoo|anbernic|handheld|portable[-\s]?console|掌机|游戏掌机|gamepad|手柄|控制器/, 'handheld'],
    /*** v3.9.162 brands — before phones so `galaxy` maps to Samsung. ***/
    [/samsung|galaxy|(^|[^a-z])sm-[a-z0-9]/, 'samsung'],
    [/huawei|honor|harmony|(^|[^a-z])mate([^a-z]|$)|(^|[^a-z])nova([^a-z]|$)/, 'huawei'],
    /*** phones — one unified outline for iPhone / Xiaomi / Redmi / Pixel ***/
    [/iphone|reno|xiaomi|redmi|pixel|phone|手机|android/, 'phone'],
    [/headphone|headset|耳机/, 'headphone'],
    /*** camera, TV, desktop, network, generic IoT ***/
    [/cam|camera|ipc|摄像头|监控/, 'camera'],
    [/bravia|oled|(^|[^a-z])tv([^a-z]|$)|电视/, 'tv'],
    [/desktop|(^|[^a-z])pc([^a-z]|$)|win\d*|windows|ubuntu|电脑|台式/, 'pc'],
    [/openwrt|ap[-\s]|mesh|router|路由|miwifi|mi[-\s]?wifi/, 'router'],
    [/(^|[^a-z])iot([^a-z]|$)|智能家居|传感器|sensor|芯片|米家|小米|lumi/, 'iot']
  ];
  /* A few common Apple OUIs refine an otherwise generic hostname.  Locally
     administered (randomised) Apple addresses usually carry the name hint
     instead, so this is intentionally a light fallback, not a hard rule. */
  const APPLE_OUI = /^(00:03:93|00:0a:27|00:16:cb|00:17:f2|00:19:e3|00:1b:63|00:1c:b3|00:1e:c2|00:25:00|00:26:08|00:26:b0|08:00:07|10:9a:dd|3c:22:fb|40:30:04|54:26:96|58:55:ca|64:20:9c|7c:6d:62|a4:83:e7|a8:5e:45)/i;

  /* Docker bridge networks assign locally-administered MACs derived from the
     container IP: 02:42:<ipv4 in hex>.  Normalise to 12 lowercase hex digits
     so ':' / '-' / dotted forms all match, while requiring the full length
     so short strings never produce a false positive. */
  F.isDockerMac = function (mac) {
    const m = String(mac || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    return /^0242[0-9a-f]{8}$/.test(m);
  };

  F.detectDeviceIcon = function (hostname, mac) {
    /* Docker MAC wins over hostname keyword rules, but a manually configured
       profile icon still takes precedence upstream in F.Profiles.iconName(). */
    if (F.isDockerMac(mac)) return 'docker';
    const name = String(hostname || '').toLowerCase();
    for (let i = 0; i < DEVICE_RULES.length; i++) {
      if (DEVICE_RULES[i][0].test(name)) return DEVICE_RULES[i][1];
    }
    const addr = String(mac || '').trim().toLowerCase();
    if (addr && APPLE_OUI.test(addr)) return 'phone';
    /* Unclassified: wireless-ish names get the unified phone outline,
       everything else falls back to the neutral IoT chip. */
    return /iphone|phone|apple|wireless|wifi/i.test(name) ? 'phone' : 'iot';
  };

  /* One renderer for the whole theme — client list (18px), detail drawer
     (48px) and physical topology chips all call this.  Manual per-MAC
     profile wins; auto-detection comes next; iot is the final fallback. */
  F.getClientIconSvg = function (client, cls, strokeWidth) {
    let name;
    if (F.Profiles && typeof F.Profiles.iconName === 'function') {
      name = F.Profiles.iconName(client);
    } else {
      name = F.detectDeviceIcon(
        client && (client.hostname || client.name),
        client && (client.mac || client.id)
      );
    }
    return F.icon(name || 'iot', cls, strokeWidth || '1.6');
  };

  /* ---- Flux brand mark: Telemetry Crosshair -----------------------------
     One precision instrument vector used everywhere: sidebar / top bar,
     login card and browser tab.  The SAME 24x24 geometry drives all three so
     the brand stays pixel-identical at 16px (favicon) and 24px (chrome).

     Inline call sites (sidebar / top bar) bind --theme-primary / --theme-secondary
     via inline style on the gradient stops and the centre crosshair.  Because
     they are INLINE SVG nodes in the host document, every preset switch or
     custom picker change recolours the mark with a 0.25s transition, no JS
     rebuild required.  The browser tab icon is a data: URI document with no
     access to host CSS variables, so F.syncFavicon() resolves the live values
     and passes concrete hex colours into the same geometry. */
  F.brandSvg = function (primary, secondary, cls) {
    var inline = !primary && !secondary;                       /* sidebar / top bar */
    var p = primary   || 'var(--theme-primary, #0891B2)';
    var s = secondary || 'var(--theme-secondary, #4F46E5)';
    var trans = inline ? ' transition: stop-color .25s ease;' : '';
    var coreTrans = inline ? ' transition: stroke .25s ease;' : '';
    return '<svg class="brand-logo-svg flux-brand-logo' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" width="24" height="24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<defs><linearGradient id="flux-crosshair-grad" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">' +
        '<stop offset="0%" style="stop-color:' + p + ';' + trans + '" />' +
        '<stop offset="100%" style="stop-color:' + s + ';' + trans + '" />' +
      '</linearGradient></defs>' +
      '<path d="M3 8V3H8M16 3H21V8M21 16V21H16M8 21H3V16" stroke="url(#flux-crosshair-grad)" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" />' +
      '<path d="M12 3V6M12 18V21M3 12H6M18 12H21" stroke="url(#flux-crosshair-grad)" stroke-width="2" stroke-linecap="square" />' +
      '<path d="M9 12H15M12 9V15" style="stroke:' + p + ';' + coreTrans + '" stroke-width="2.2" stroke-linecap="square" />' +
    '</svg>';
  };

  /* Inline DOM node for the sidebar / top bar / login card. */
  F.brandEl = function (cls) {
    var t = document.createElement('template');
    t.innerHTML = F.brandSvg(null, null, cls).trim();
    return t.content.firstChild;
  };

  /* Dynamic Favicon — global, theme-aware tab icon.
     A data: URI SVG is its own document and cannot read host CSS variables,
     so we bake the CURRENT primary/secondary hex into the crosshair geometry
     and update the SVG icon link in <head>.  The ICO/PNG/apple-touch-icon
     links MUST stay: WebKit (iOS Chrome & Safari, macOS Safari) prefers
     bitmaps and ignores SVG data URIs, and /usr/share/flux/gen-icons keeps
     those bitmaps in sync with the UCI palette.  Exposed on window so the
     settings drawer / any caller can drive it explicitly. */
  window.updateDynamicFavicon = function (primaryHex, secondaryHex) {
    var cs = window.getComputedStyle(document.documentElement);
    var p = primaryHex || (cs.getPropertyValue('--theme-primary') || '').trim() || '#0891B2';
    var s = secondaryHex || (cs.getPropertyValue('--theme-secondary') || '').trim() || '#4F46E5';
    var svg = F.brandSvg(p, s);                                  /* full hex baked in */
    var href = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    var head = document.head || document.getElementsByTagName('head')[0];
    if (!head) return href;
    var svgLink = document.getElementById('flux-favicon');
    var updated = false;
    if (svgLink) {
      svgLink.setAttribute('rel', 'icon');
      svgLink.setAttribute('type', 'image/svg+xml');
      svgLink.setAttribute('href', href);
      svgLink.href = href;
      updated = true;
    }
    var links = head.querySelectorAll('link[rel~="icon"], link[rel*="icon"]');
    Array.prototype.forEach.call(links, function (link) {
      if (link.id === 'flux-favicon') return;
      var rel = (link.getAttribute('rel') || '').toLowerCase();
      var oldHref = link.getAttribute('href') || '';
      /* apple-touch-icon (iOS home screen) and ICO/PNG fallbacks are
         generated on-device from UCI colours — never strip them. */
      if (rel.indexOf('apple') >= 0) return;
      if (/\.(ico|png)(\?|$)/i.test(oldHref)) return;
      link.setAttribute('rel', 'icon');
      link.setAttribute('type', 'image/svg+xml');
      link.setAttribute('href', href);
      link.href = href;
      updated = true;
    });
    if (!updated) {
      var link = document.createElement('link');
      link.id = 'flux-favicon';
      link.rel = 'icon';
      link.type = 'image/svg+xml';
      link.setAttribute('href', href);
      head.appendChild(link);
    }
    return href;
  };

  /* Resolve live --theme-* values and hand them to the global updater.  Kept
     as the internal hook so the existing DOMContentLoaded / themechange
     listeners below automatically drive the new dynamic favicon. */
  F.syncFavicon = function () {
    var cs = window.getComputedStyle(document.documentElement);
    var p = (cs.getPropertyValue('--theme-primary') || '').trim();
    var s = (cs.getPropertyValue('--theme-secondary') || '').trim();
    if (!p || !s) return false;                                  /* vars not ready yet */
    window.updateDynamicFavicon(p, s);
    return true;
  };

  /* Register once at load: theme changes fire flux:themechange from the
     settings engine; the first paint is synced on DOMContentLoaded. */
  document.addEventListener('flux:themechange', function () { F.syncFavicon(); });
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', function () { F.syncFavicon(); });
  else
    F.syncFavicon();

  F.bytes = function (n) {
    if (n == null) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0, v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(v < 10 ? 1 : 0)) + ' ' + u[i];
  };
  /* One gateway-latency formatter for every surface (top network-status card
     and middle WAN information): always 2 decimals + " ms", tabular-nums via
     the caller's .mono class; "--" for missing / timed-out samples. */
  F.fmtLatency = function (ms) {
    const n = Number(ms);
    return isFinite(n) && n > 0 ? n.toFixed(2) + ' ms' : '--';
  };
  F.rate = function (bps) {
    if (bps == null) return '—';
    if (bps <= 0) return '0 bps';
    if (bps < 1024) return bps.toFixed(0) + ' bps';
    if (bps < 1048576) return (bps / 1024).toFixed(1) + ' Kbps';
    return (bps / 1048576).toFixed(1) + ' Mbps';
  };
  F.uptime = function (sec) {
    if (sec == null) return '—';
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    return d + 'd ' + h + 'h ' + m + 'm';
  };
  F.uptimeCN = function (sec) {
    if (sec == null) return '—';
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    return F.fmt(F._('%d 天 %d 小时 %d 分'), d, h, m);
  };
  F.num = n => (n == null ? '—' : Number(n).toLocaleString('en-US'));
  F.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  F.pct = v => F.clamp(Math.round(v), 0, 100);

  /* ---- per-device rate history (client-table mini area charts) ----------
   * One independent queue per device, keyed by MAC so a snapshot refresh
   * (which replaces the whole client object) never drops accumulated samples.
   * Stored newest-first: index 0 is the latest poll, the tail is the oldest.
   * Empty slots are seeded with 0 so a just-seen device draws a low baseline
   * that rises as real samples arrive.  Values are in Kbps (bps/1024), the
   * same unit F.rate() prints for sub-Mbps rates.
   *
   * The array object itself is exposed on the client as c.rxSeries/c.txSeries
   * (by reference), so every existing reader sees in-place updates. */
  F.RateHistory = (function () {
    const N = 18;                       // 16~20 samples retained per device
    const store = new Map();            // normalized MAC -> { rx:[], tx:[] }
    function key(c) {
      const raw = String((c && (c.mac || c.id)) || '').toLowerCase();
      return raw.replace(/[^0-9a-f]/g, '') || String((c && c.id) || 'unknown');
    }
    function ensure(c) {
      const k = key(c);
      let e = store.get(k);
      if (!e) {
        e = { rx: new Array(N).fill(0), tx: new Array(N).fill(0) };
        store.set(k, e);
      }
      return e;
    }
    /* Bind a client to its MAC-keyed arrays (idempotent, by reference). */
    function bind(c) {
      if (!c) return null;
      const e = ensure(c);
      c.rxSeries = e.rx; c.txSeries = e.tx;
      return e;
    }
    /* One sample per poll: newest pushed to head, oldest tail evicted. */
    function push(c, rxBps, txBps) {
      const e = ensure(c);
      e.rx.unshift(Math.max(0, Number(rxBps) || 0) / 1024); if (e.rx.length > N) e.rx.pop();
      e.tx.unshift(Math.max(0, Number(txBps) || 0) / 1024); if (e.tx.length > N) e.tx.pop();
      return e;
    }
    /* Drawing order is oldest -> newest (left -> right). Storage is newest
       first, so reverse a copy; never mutate the stored arrays. */
    function chrono(arr) { return (arr || []).slice().reverse(); }
    return { N, key, ensure, bind, push, chrono, store };
  })();

  F.store = {
    get(k, def) { try { const v = localStorage.getItem('flux.' + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set(k, v) { try { localStorage.setItem('flux.' + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem('flux.' + k); } catch (e) {} }
  };

  /* Single source of truth for CPU core count.  flux-api emits board.cores
     (derived from /proc/cpuinfo via flux-snapshot-native.sh); older snapshots
     may also expose hw.cores or top-level cpu_cores.  All three core-count
     readouts (CPU temperature card, system-load card, right-hand load panel)
     must call this helper so they can never disagree again. */
  F.cpuCores = function (s) {
    const pick = v => {
      const n = Number(v);
      return isFinite(n) && n >= 1 && n <= 256 ? Math.floor(n) : 0;
    };
    return pick(s && s.hw && s.hw.cores)
      || pick(s && s.board && s.board.cores)
      || pick(s && s.cpu_cores)
      || 2;
  };

  /* Privacy protection — public identifiers and client MACs are blurred
     BY DEFAULT.  Public IPv4 / IPv6 carry .fl-private-default / .fl-private;
     client MACs (list column, detail subtitle, MAC copy pill) carry
     .fl-private-mac.  Clicking a blurred value reveals it in place
     (.is-revealed) and the header eye button toggles reveal-all vs. default
     redaction.  filter:blur is purely visual: it never changes an element's
     layout box, so toggling or refreshing cannot shift the surrounding
     layout.  No snapshot value is altered, but copy buttons carrying
     redacted values are locked via F.copy(..., button) until revealed. */
  F.Privacy = {
    KEY: 'privacy_reveal',   // true = user revealed every sensitive value
    MAC_KEY: 'privacy_mac',  // legacy storage key, kept for old bookmarks
    _mem: null,
    get() {                  // true = reveal-all active
      if (this._mem != null) return this._mem;
      return F.store.get(this.KEY, false) === true;
    },
    set(on) {
      this._mem = !!on;
      F.store.set(this.KEY, this._mem);
      this.apply();
    },
    toggle() { this.set(!this.get()); },
    macDefault() { return true; },
    setMacDefault() { this.apply(); },
    /* True when el (or any descendant) still holds a blurred private value.
       Callers use this to disable copy actions so a redacted address can
       never be copied from a tooltip, button or drawer row. */
    isLocked(el) {
      if (!el || this.get()) return false;
      const SEL = '.fl-private-default, .fl-private, .fl-private-mac';
      const list = (el.matches && el.matches(SEL))
        ? [el]
        : (el.querySelectorAll ? Array.prototype.slice.call(el.querySelectorAll(SEL)) : []);
      return list.some(n => !n.classList.contains('is-revealed'));
    },
    bindReveal() {
      if (this._bound) return;
      this._bound = true;
      document.addEventListener('click', e => {
        const t = e.target && e.target.closest
          ? e.target.closest('.fl-private-default, .fl-private, .fl-private-mac') : null;
        if (t) t.classList.toggle('is-revealed');
      });
    },
    apply() {
      const revealed = this.get(), macOn = this.macDefault();
      const root = document.documentElement;
      root.classList.toggle('fl-privacy-revealed', revealed);
      root.classList.toggle('fl-privacy-mac', macOn);
      /* Legacy alias: 'fl-privacy' now means default redaction is active.
         Only explicitly tagged classes blur (public IP / optional MAC), so
         LAN IP and gateway remain legible. */
      root.classList.toggle('fl-privacy', !revealed);
      this.bindReveal();
      /* Sync every header button regardless of which shell rendered it.
         Privacy mode is ON while values are redacted (!revealed): the icon
         takes the accent active state, and returns to neutral when revealed. */
      F.$$('.fl-privacy-btn').forEach(b => {
        const on = !revealed;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.title = F._('隐私模式');
        b.setAttribute('aria-label', revealed
          ? F._('隐私模式：已显示明文 · 点击恢复默认模糊')
          : F._('隐私模式：公网地址与 MAC 默认模糊 · 点击显示明文'));
        const old = b.firstChild;
        if (old) b.replaceChild(F.icon(revealed ? 'eye' : 'eye-off', null, '1.75', 18), old);
      });
      document.dispatchEvent(new CustomEvent('flux:privacy', {
        detail: { enabled: !revealed, revealed, macDefault: macOn }
      }));
    },
    init() { this.apply(); }
  };

  F.debounce = function (fn, ms) {
    let t; return function () { clearTimeout(t); const a = arguments; t = setTimeout(() => fn.apply(this, a), ms); };
  };

  /* ---- Connection health tracker (v3.9.167) ----------------------------
   * Single source of truth for upstream reachability.  The live adapter
   * feeds it on every poll; the topbar "network status" card renders from
   * it.  Two consecutive failures flip ONLINE -> RECONNECTING; success (a
   * poll or an explicit probe) flips straight back to ONLINE.  State
   * changes emit `flux:health` so both the poller and the card stay in sync
   * without polling each other.  No console noise, no native error dialogs. */
  const HEALTH_FAIL_THRESHOLD = 2;
  F.Health = (function () {
    let online = true;
    let fails = 0;
    let lastChange = 0;
    function emit() {
      const detail = { online: online, failures: fails, since: lastChange };
      document.dispatchEvent(new CustomEvent('flux:health', { detail: detail }));
    }
    function setOnline(next) {
      if (next === online) return false;
      online = next;
      lastChange = Date.now();
      emit();
      return true;
    }
    return {
      get online() { return online; },
      get failures() { return fails; },
      ok: function () {
        fails = 0;
        setOnline(true);
      },
      fail: function () {
        fails += 1;
        if (fails >= HEALTH_FAIL_THRESHOLD) setOnline(false);
      },
      /* Probes during the down state keep the failure counter pinned at the
         threshold so the card text stays "reconnecting" until a real reply. */
      probeFail: function () { fails = Math.max(fails, HEALTH_FAIL_THRESHOLD); },
      reset: function () { fails = 0; setOnline(true); }
    };
  })();
})(window.Flux);



/* ---- 01-theme.js ---- */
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


/* ---- 02-mock.js ---- */
/* luci-theme-flux — Mock data source with per-second live simulation */
(function (F) {
  'use strict';

  const ICONS = ['desktop', 'laptop', 'desktop', 'phone', 'printer', 'watch', 'desktop', 'laptop'];

  function seedClients() {
    const defs = [
      { name: '02:00:00:00:28:c6', mac: '02:00:00:00:28:C6', ip: '192.0.2.102', online: true, wireless: false, rx: 290000, tx: 6000, today: 493.3 * 1048576, icon: 'desktop' },
      { name: 'Mac', mac: '02:00:00:00:11:02', ip: '192.0.2.103', online: true, wireless: false, rx: 13000, tx: 6000, today: 175.5 * 1048576, icon: 'laptop' },
      { name: '02:00:00:00:0a:de', mac: '02:00:00:00:0A:DE', ip: '192.0.2.222', online: true, wireless: false, rx: 9000, tx: 4000, today: 13.9 * 1073741824, icon: 'desktop' },
      { name: 'Demo iPhone', mac: '02:00:00:00:91:0f', ip: '192.0.2.104', online: true, wireless: true, rx: 96000, tx: 7000, today: 74.9 * 1048576, icon: 'phone' },
      { name: 'Demo NAS', mac: '02:00:00:00:3a:71', ip: '192.0.2.100', online: true, wireless: false, rx: 0, tx: 0, today: 160 * 1024, icon: 'printer' },
      { name: 'Watch', mac: '02:00:00:00:20:9b', ip: '192.0.2.105', online: true, wireless: true, rx: 0, tx: 0, today: 0, icon: 'watch' },
      { name: 'NAS-Backup', mac: '02:00:00:00:0e:92', ip: '192.0.2.110', online: false, wireless: false, rx: 0, tx: 0, today: 2.1 * 1073741824, icon: 'printer' },
      { name: 'Guest-Phone', mac: '02:00:00:00:ca:18', ip: '192.0.2.151', online: false, wireless: true, rx: 0, tx: 0, today: 48 * 1048576, icon: 'phone' },
      { name: 'Old-Laptop', mac: '02:00:00:00:aa:7d', ip: '192.0.2.120', online: false, wireless: true, rx: 0, tx: 0, today: 830 * 1048576, icon: 'laptop' }
    ];
    return defs.map((d, i) => Object.assign({}, d, {
      id: 'c' + i,
      iface: d.wireless ? 'wlan1' : 'br-lan',
      conns: d.online ? [509, 12, 34, 7, 2, 1][i] || 1 : 0,
      lease: i === 2 ? 'static' : 'dhcp',
      signal: d.wireless ? -52 : 0,
      linkRate: d.wireless ? 1201 : 0,
      since: Math.floor(Date.now() / 1000) - (i + 1) * 3600 * 28 - i * 720,
      rxSeries: Array.from({ length: 18 }, () => 0),
      txSeries: Array.from({ length: 18 }, () => 0)
    }));
  }

  function wave(n, base, amp, phase) {
    return Array.from({ length: n }, (_, i) =>
      Math.max(0, base + Math.sin(i / 2.7 + phase) * amp * .5 + Math.sin(i / 6.1 + phase * 1.7) * amp * .5 + (Math.random() - .5) * amp * .35));
  }

  const data = {
    board: {
      hostname: 'OpenWrt Demo',
      model: 'Generic x86_64',
      version: 'v24.10',
      arch: 'Intel x86_64',
      cores: 4
    },
    uptime: 6 * 86400 + 2 * 3600 + 14 * 60,
    wan: {
      ip: '198.51.100.24',
      publicIp: '203.0.113.30',
      publicIpCgnat: true,
      gateway: '198.51.100.1',
      latency: 2,
      latencyHistory: wave(30, 2.2, 1.6, 0.7),
      reconnects: 1,
      dns: ['203.0.113.170', '203.0.113.238'],
      ipv6: '2001:db8::991d',
      proto: 'PPPoE', dev: 'eth0', speed: '1000M',
      /* Demo-only values.  The NAT verdict is deliberately marked unverified:
         local fullcone/UPnP flags must never be presented as a measured NAT1. */
      nat: 'NAT?', natDetail: '演示数据 · STUN 未验证', natMethod: 'none', natVerified: false
    },
    rx: 10.4 * 1048576,
    tx: 48.2 * 1048576,
    conns: 279,
    connsMax: 6556,
    interfaces: [
      { name: 'WAN', proto: 'PPPoE', dev: 'eth0', addr: '198.51.100.24', state: 'up' },
      { name: 'WAN6', proto: 'DHCPv6', dev: 'eth0', addr: '2001:db8::10/64', state: 'up' },
      { name: 'LAN', proto: 'Static', dev: 'br-lan', addr: '192.0.2.1/24', state: 'up' },
      { name: 'WG0 / VPN', proto: 'Wireguard', dev: 'wg0', addr: '192.0.2.2/24', state: 'standby' }
    ],
    ports: [
      { name: 'eth0', role: 'WAN', speed: '1000M', up: true, macs: [] },
      { name: 'eth1', role: 'LAN1', speed: '1000M', up: true, macs: ['02:00:00:00:3a:71'] },
      { name: 'eth2', role: 'LAN2', speed: '2500M', up: true, macs: ['02:00:00:00:28:c6', '02:00:00:00:11:02'] },
      { name: 'eth3', role: 'LAN3', speed: '1000M', up: true, macs: ['02:00:00:00:0a:de'] },
      { name: 'eth4', role: 'LAN4', speed: 'Disconnected', up: false, macs: [] },
      { name: 'eth5', role: 'LAN5', speed: 'Disconnected', up: false, macs: [] }
    ],
    hw: { cpu: 4.2, memUsed: 766, memTotal: 4896, memCached: 690, diskUsed: 1.2, diskTotal: 4.8,
          temp: 33.6, tempHistory: wave(30, 32.5, 3.2, 1.1) },
    traffic: { rx: [], tx: [], peakRx: 128.4 * 1048576, peakTx: 52.1 * 1048576 },
    clients: seedClients(),
    load: { load1: 0.32, load5: 0.28, load15: 0.25 },
    /* v3.9.141 — wireless capability payload.  Default OFF so the mock
       preview keeps the exact wired-only layout; the live adapter receives
       the same shape from /cgi-bin/flux-api.  enableWirelessDemo() below
       seeds a realistic 2-radio setup for UI verification / demo. */
    wireless: { hasWireless: false, radios: [], assoc: {} },
    clientNames: F.store.get('clientNames', {}),
    staticLeases: F.store.get('staticLeases', {}),
    conntrack: []
  };

  // seed charts + sparklines
  data.traffic.rx = wave(72, 52, 62, 0.4);
  data.traffic.tx = wave(72, 22, 26, 1.9);
  /* Preview uses the same MAC-keyed queue as the live adapter: bind 18 zero
     slots, then push a synthetic wave oldest->newest so the first frame shows
     a real-looking curve (live mode instead pushes one genuine sample/poll). */
  data.clients.forEach((c, i) => {
    F.RateHistory.bind(c);
    const rxW = wave(F.RateHistory.N, c.rx / 1024 * .45, Math.max(1, c.rx / 1024 * .18), i);
    const txW = wave(F.RateHistory.N, c.tx / 1024 * .45, Math.max(1, c.tx / 1024 * .18), i + 2);
    for (let k = 0; k < F.RateHistory.N; k++) F.RateHistory.push(c, rxW[k] * 1024, txW[k] * 1024);
  });

  function makeConntrack(ip) {
    const rows = [];
    const proto = ['TCP', 'UDP', 'TCP', 'TCP'];
    for (let i = 0; i < 8; i++) {
      rows.push({
        proto: proto[i % proto.length],
        src: ip + ':' + (40000 + i * 137),
        dst: (i % 3 === 0 ? '203.0.113.30' : (i % 3 === 1 ? '203.0.113.170' : '198.51.100.1')) + ':' + [443, 53, 80, 443][i % 4],
        state: ['ESTABLISHED', 'ESTABLISHED', 'TIME_WAIT', 'NEW'][i % 4],
        bytes: (1024 * (i + 1) * 37)
      });
    }
    return rows;
  }

  /* live tick — mutate values in place, emit event */
  function tick() {
    data.uptime += 1;
    const drift = (v, amp, min, max) => F.clamp(v + (Math.random() - .5) * amp, min, max);
    data.rx = drift(data.rx, 3 * 1048576, 0.5 * 1048576, 135 * 1048576);
    data.tx = drift(data.tx, 2 * 1048576, 0.2 * 1048576, 60 * 1048576);
    data.conns = Math.round(drift(data.conns, 12, 120, 900));
    data.wan.latency = Math.max(1, Math.round(drift(data.wan.latency, 2, 1, 40)));
    data.load.load1 = +drift(data.load.load1, 0.12, 0.02, 5.2).toFixed(2);
    data.load.load5 = +drift(data.load.load5, 0.08, 0.02, 4.6).toFixed(2);
    data.load.load15 = +drift(data.load.load15, 0.05, 0.02, 4.2).toFixed(2);
    data.hw.cpu = +drift(data.hw.cpu, 2.4, 0.4, 62).toFixed(1);
    data.hw.temp = +drift(data.hw.temp, .5, 28, 78).toFixed(1);
    data.hw.memUsed = +drift(data.hw.memUsed, 4, 600, 4400).toFixed(0);
    data.hw.memCached = +drift(data.hw.memCached, 6, 120, 1400).toFixed(0);

    function push(series, val) { series.push(val); if (series.length > 72) series.shift(); }
    push(data.traffic.rx, data.rx / 1048576);
    push(data.traffic.tx, data.tx / 1048576);
    push(data.wan.latencyHistory, data.wan.latency);
    push(data.hw.tempHistory, data.hw.temp);
    data.traffic.peakRx = Math.max(data.traffic.peakRx, data.rx);
    data.traffic.peakTx = Math.max(data.traffic.peakTx, data.tx);

    data.clients.forEach(c => {
      if (!c.online) { F.RateHistory.push(c, 0, 0); return; }
      c.rx = Math.max(0, drift(c.rx, c.rx * .12 + 2000, 0, 80 * 1048576));
      c.tx = Math.max(0, drift(c.tx, c.tx * .12 + 1000, 0, 40 * 1048576));
      F.RateHistory.push(c, c.rx, c.tx);
    });
    document.dispatchEvent(new CustomEvent('flux:tick', { detail: data }));
  }

  /* Demo / verification helper: seed a realistic dual-band radio set and a
     matching assoc table so the wireless UI can be exercised without real
     hardware.  MACs align with the wireless:true clients above. */
  function enableWirelessDemo() {
    data.wireless = {
      hasWireless: true,
      radios: [
        { id: 'radio0', iface: 'wlan0', ssid: 'OpenWrt-Demo_5G', band: '5GHz', proto: '802.11ax', channel: '149', width: '80MHz', txpower: '20', noise: '-94', up: true, clients: 2 },
        { id: 'radio1', iface: 'wlan1', ssid: 'OpenWrt-Demo', band: '2.4GHz', proto: '802.11n', channel: '6', width: '40MHz', txpower: '20', noise: '-91', up: true, clients: 1 }
      ],
      assoc: {
        '02:00:00:00:91:0f': { ssid: 'OpenWrt-Demo_5G', band: '5GHz', iface: 'wlan0', rssi: -52, txRate: 1201, rxRate: 866 },
        '02:00:00:00:20:9b': { ssid: 'OpenWrt-Demo_5G', band: '5GHz', iface: 'wlan0', rssi: -61, txRate: 433, rxRate: 433 },
        '02:00:00:00:ca:18': { ssid: 'OpenWrt-Demo', band: '2.4GHz', iface: 'wlan1', rssi: -68, txRate: 144, rxRate: 144 }
      }
    };
    document.dispatchEvent(new CustomEvent('flux:tick', { detail: data }));
    return data.wireless;
  }

  F.mock = {
    data,
    tick,
    isMock: true,
    enableWirelessDemo,
    renameClient(id, name) {
      const c = data.clients.find(x => x.id === id);
      if (c) { c.name = name; data.clientNames[id] = name; F.store.set('clientNames', data.clientNames); }
    },
    assignStatic(id) {
      const c = data.clients.find(x => x.id === id);
      if (c) {
        c.lease = 'static'; c.name = c.ip;
        data.staticLeases[c.mac] = c.ip;
        F.store.set('staticLeases', data.staticLeases);
        if (F.toast) F.toast(F.fmt(F._('已为 %s 绑定静态地址 %s'), c.mac, c.ip));
        return true;
      }
      return false;
    },
    getConntrack(ip) {
      data.conntrack = makeConntrack(ip || '192.0.2.222');
      return data.conntrack;
    },
    async getDhcpLease(mac) {
      const c = data.clients.find(x => (x.mac || '').toLowerCase() === String(mac || '').toLowerCase());
      if (c && c.lease === 'static') {
        return { ok: true, enabled: true, name: c.name, ip: c.ip, leasetime: 'infinite', tags: '' };
      }
      return { ok: true, enabled: false };
    },
    async saveDhcpLease(payload) {
      const c = data.clients.find(x => (x.mac || '').toLowerCase() === String(payload.mac || '').toLowerCase());
      if (c) {
        c.lease = 'static';
        if (payload.ip) c.ip = payload.ip;
        if (payload.name) { c.name = payload.name; c.hostname = payload.name; }
      }
      if (F.toast) F.toast(F._('模拟模式：已保存静态租约（仅本地）'));
      return { ok: true, localOnly: true };
    },
    async deleteDhcpLease(mac) {
      const c = data.clients.find(x => (x.mac || '').toLowerCase() === String(mac || '').toLowerCase());
      if (c) c.lease = 'dhcp';
      if (F.toast) F.toast(F._('模拟模式：已删除静态租约（仅本地）'));
      return { ok: true, localOnly: true };
    },
    async setIcon(mac, icon) { return { ok: true, icon: true, mac, icon }; },
    async setAlias(mac, name) {
      if (F.toast) F.toast(F._('模拟模式：别名仅保存在本地'));
      return { ok: true, localOnly: true };
    },
    /* Mock has no router-side store: report no server profiles so the sync
       simply keeps the localStorage cache (same behaviour as an offline box). */
    async getClientProfiles() { return { ok: true, clients: {}, localOnly: true }; },
    async saveClientProfiles(items) { return { ok: true, saved: (items || []).length, localOnly: true }; },
    async deleteClientProfile(mac, field) { return { ok: true, removed: true, localOnly: true }; },
    async setMediumOverride(mac, medium) { return { ok: true, localOnly: true, medium }; },
    async reboot() { F.toast(F._('模拟模式：重启指令已忽略')); }
  };
})(window.Flux);


/* ---- 02b-live.js ---- */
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


/* ---- 03-api.js ---- */
/* luci-theme-flux — data adapter: real LuCI ubus RPC with Mock fallback */
(function (F) {
  'use strict';

  /* Detect a real router: either inside LuCI, or the local CGI bridge is
   * reachable.  The standalone preview page on the router has no window.L,
   * so probe the bridge instead of relying on the URL / LuCI globals. */
  function inLuCI() {
    return !!(window.L && window.L.env && /cgi-bin\/luci/.test(window.location.href));
  }
  function hasBridge() {
    // Only attempt on http(s) pages served from a router host (not file://).
    return /^https?:/.test(window.location.protocol);
  }

  const rpc = {
    call(method, params) {
      return new Promise((resolve, reject) => {
        if (!window.L || !L.rpc) return reject(new Error('no LuCI RPC'));
        L.rpc.declare({
          object: method[0],
          method: method[1],
          params: params || [],
          expect: { '': {} }
        })(...[], {})
          .then(resolve).catch(reject);
      });
    }
  };

  let adapter = null;

  /* A real router page must NEVER fall back to the bundled demo data: that
   * dataset carries documentation-range example IPs (198.51.100.24 /
   * 192.0.2.1), a 4-item interface whitelist and a fake "Full Cone / NAT1"
   * verdict.  Showing those as if they were the user's live network is exactly
   * the bug being fixed here.  We only use Mock on a local file:// preview.
   * On a router whose CGI/RPC read fails we return an OFFLINE adapter whose
   * address-like fields are empty and which carries readError=true, so the UI
   * can state "数据读取失败" instead of inventing values. */
  function offlineAdapter(reason) {
    const src = F.mock.data || {};
    const data = Object.assign({}, src, {
      isMock: false,
      offline: true,
      readError: true,
      readErrorReason: reason || 'bridge unavailable',
      wan: Object.assign({}, src.wan || {}, {
        ip: '', publicIp: '', publicIpCgnat: false, gateway: '',
        dns: [], ipv6: '', nat: 'NAT?', natDetail: '', natMethod: 'none',
        natVerified: false, readError: true
      }),
      interfaces: [],
      interfacesReadError: true,
      clients: [],
      offline_clients: []
    });
    return {
      ok: true, isMock: false, offline: true, data,
      async tick() {},
      async renameClient() {}, async assignStatic() { return false; },
      async getConntrack() { return []; }, async getDhcpLease() { return { ok: false }; },
      async saveDhcpLease() { return { ok: false }; }, async deleteDhcpLease() { return { ok: false }; },
      async setAlias() { return { ok: false }; }, async setIcon() { return { ok: false }; },
      async getClientProfiles() { return { ok: false, clients: {} }; },
      async saveClientProfiles() { return { ok: false }; }, async deleteClientProfile() { return { ok: false }; },
      async setMediumOverride() { return { ok: false }; },
      async reboot() {}
    };
  }

  F.initData = async function () {
    const onRouter = inLuCI() || hasBridge();
    if (onRouter) {
      try {
        if (typeof F.createLiveAdapter === 'function') {
          const live = await F.createLiveAdapter();
          if (live && live.ok) { adapter = live; return adapter; }
        }
      } catch (e) { console.warn('[flux] live adapter failed:', e); }
      /* Live read failed on a real router — do NOT serve demo IPs. */
      console.warn('[flux] router telemetry unavailable; showing offline state (no demo data)');
      adapter = offlineAdapter('live bridge unavailable');
      return adapter;
    }
    // Local file:// preview only: demo data is acceptable, and is labelled.
    adapter = F.mock;
    F.mock.isMock = true;
    return adapter;
  };

  F.data = function () { return adapter || F.mock; };
  F.snapshot = function () { return F.data().data; };
})(window.Flux);


/* ---- 04-charts.js ---- */
/* luci-theme-flux — SVG charts: dual-area lines + grouped bars + sparklines */
(function (F) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  function node(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }

  /* Catmull-Rom -> cubic bezier smoothing.  `tension` defaults to the classic
     1/6; a smaller value softens sharp reversals, and clamping the control
     points to the segment's own [min,max] band guarantees the curve never
     overshoots a local peak or dips below the 0 bps baseline. */
  function smoothPath(pts, tension) {
    if (!pts.length) return '';
    if (pts.length < 3) return 'M' + pts.map(p => p.join(' ')).join('L');
    const k = tension == null ? (1 / 6) : tension;
    let d = 'M' + pts[0][0] + ' ' + pts[0][1];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const lo = Math.min(p1[1], p2[1]), hi = Math.max(p1[1], p2[1]);
      const c1x = p1[0] + (p2[0] - p0[0]) * k;
      const c2x = p2[0] - (p3[0] - p1[0]) * k;
      const c1y = F.clamp(p1[1] + (p2[1] - p0[1]) * k, lo, hi);
      const c2y = F.clamp(p2[1] - (p3[1] - p1[1]) * k, lo, hi);
      d += 'C' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ',' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ',' + p2[0].toFixed(1) + ' ' + p2[1].toFixed(1);
    }
    return d;
  }
  /* Ultra-light 3-point weighted moving average applied at RENDER time only.
     Endpoints stay exact so the latest-sample dot sits on the true value;
     displayed numbers and raw tooltip data are never touched. */
  function renderSmooth(arr) {
    if (!arr || arr.length < 3) return arr;
    const out = arr.slice();
    for (let i = 1; i < arr.length - 1; i++) {
      out[i] = arr[i - 1] * .2 + arr[i] * .6 + arr[i + 1] * .2;
    }
    return out;
  }

  function buildSeries(series, max, W, H, pad) {
    return series.map((v, i) => [
      pad.l + i * (W - pad.l - pad.r) / Math.max(1, series.length - 1),
      pad.t + (1 - F.clamp(v / max, 0, 1)) * (H - pad.t - pad.b)
    ]);
  }

  /* Every chart SVG keeps its viewBox 1:1 with its real CSS pixel box,
     refreshed by ResizeObserver whenever the stage changes size.  A 10.5px
     tick therefore paints as a crisp 10.5px glyph on desktop and phone alike,
     with no non-uniform squash, no counter-scaling and no distorted text.
     Colour follows --chart-tick (#64748B day / #94A3B8 night), set inline so
     the drawn value is the single source of truth on preview and router. */
  function isMobileChart() { return window.innerWidth <= 768; }
  function tickFont() { return 10.5; }
  function styleTick(t) {
    t.style.setProperty('font-size', tickFont() + 'px', 'important');
    t.style.setProperty('fill', 'var(--chart-tick)', 'important');
    t.style.setProperty('font-family', 'var(--font-mono)', 'important');
    t.style.setProperty('font-variant-numeric', 'tabular-nums', 'important');
    return t;
  }
  /* Pixel-space chart padding for the 1:1 viewBox.  The left gutter fits
     "1.7 Mbps" / "21 GB" at 10.5px mono on both wide cards and 390px phones. */
  function chartPad(top) {
    return isMobileChart()
      ? { l: 64, r: 6, t: top, b: 20 }
      : { l: 66, r: 8, t: top, b: 20 };
  }
  /* Keep viewBox === CSS box so no axis label, stroke or capsule is stretched. */
  function applyViewBox(svg, w, h) {
    svg.setAttribute('viewBox', '0 0 ' + Math.round(w) + ' ' + Math.round(h));
    svg.removeAttribute('preserveAspectRatio');
  }
  function removeGridGroups(svg) {
    const grid = svg.querySelector('.fl-chart-grid');
    if (grid) grid.parentNode.removeChild(grid);
    const labels = svg.querySelector('.fl-chart-labels');
    if (labels) labels.parentNode.removeChild(labels);
  }
  function placeTick(t, x, y, anchor) {
    t.setAttribute('x', x);
    t.setAttribute('y', y);
    t.setAttribute('text-anchor', anchor);
    t.removeAttribute('transform');
    return t;
  }

  /* Y axis: five evenly spaced ticks.  The zero line reads "0 bps" as in
     the design; small ranges keep one decimal so low-rate routers still
     show a full, readable curve instead of a flat line on a 128 Mbps axis. */
  function axisLabel(v, max) {
    if (v <= 0) return '0 bps';
    if (max < 8) return (Math.round(v * 10) / 10) + ' Mbps';
    return Math.round(v) + ' Mbps';
  }

  /* Evenly spaced ticks, always including the last point.  Desktop keeps 8;
     phones thin to 5 so HH:MM labels never crowd each other. */
  function axisIndices(n) {
    if (n <= 1) return [0];
    const count = isMobileChart() ? 5 : 8;
    const out = [];
    for (let k = 0; k < count; k++) out.push(Math.round(k * (n - 1) / (count - 1)));
    return out.filter((v, i, a) => a.indexOf(v) === i);
  }

  function gridAndLabels(svg, W, H, pad, max, ticks, allGridLines, fmt, before) {
    const segments = ticks || 4;
    const format = fmt || axisLabel;
    const grid = node('g', { class: 'fl-chart-grid' });
    const labels = node('g', { class: 'fl-chart-labels' });
    for (let i = 0; i <= segments; i++) {
      const y = pad.t + i * (H - pad.t - pad.b) / segments;
      /* v3.9.124 — every labelled tick gets its own dashed guide, including
         the peak tick.  `allGridLines` is kept for API compatibility; the
         design no longer allows a label-only top row. */
      grid.appendChild(node('line', { x1: pad.l, y1: y, x2: W - pad.r, y2: y, class: 'fl-grid-line' }));
      const t = styleTick(node('text', { class: 'fl-grid-label' }));
      /* Right-anchored Y tick inside the card: 8px inset + 64px+ gutter. */
      placeTick(t, pad.l - 8, y + 3.5, 'end');
      t.textContent = format(max - i * max / segments, max);
      labels.appendChild(t);
    }
    if (before && before.parentNode === svg) {
      svg.insertBefore(grid, before);
      svg.insertBefore(labels, before);
    } else {
      svg.appendChild(grid);
      svg.appendChild(labels);
    }
    return labels;
  }

  function axisVolume(v) {
    if (v <= 0) return '0';
    const tb = 1099511627776, gb = 1073741824;
    if (v >= tb) return (v / tb).toFixed(v / tb < 10 ? 1 : 0) + ' TB';
    if (v >= gb) return (v / gb).toFixed(v / gb < 10 ? 1 : 0) + ' GB';
    return F.bytes(v);
  }

  /* Screen-space scale of the 1:1 viewBox (normally 1,1).  Keeps capsule
     corners circular and the live endpoint dot round on every card width. */
  function chartScale(svg) {
    const vb = svg && svg.viewBox && svg.viewBox.baseVal;
    const r = svg ? svg.getBoundingClientRect() : null;
    const sx = r && r.width && vb && vb.width ? r.width / vb.width : 1;
    const sy = r && r.height && vb && vb.height ? r.height / vb.height : 1;
    return { sx: sx || 1, sy: sy || 1 };
  }
  /* Place a text label centred on x with true 1:1 glyph aspect. */
  function placeCenteredTick(t, x, y) {
    t.setAttribute('x', x.toFixed(1));
    t.setAttribute('y', y);
    t.setAttribute('text-anchor', 'middle');
    t.removeAttribute('transform');
    return t;
  }
  /* ViewBox rx/ry that render as a circular radius on screen, even though the
     SVG viewBox is stretched non-uniformly into the card. */
  function capsuleRadius(w, h, sx, sy) {
    const r = Math.max(0.5, Math.min(w * sx, h * sy) / 2);
    return { rx: Math.min(w / 2, r / sx), ry: Math.min(h / 2, r / sy) };
  }
  /* Compact HTML tooltip anchored inside .fl-chart-wrap (outside the squashed
     SVG, so every glyph renders at natural size in both light and dark mode).
     `opts` supports side-safe placement: for column charts the tip sits beside
     the hovered bar instead of over its peak total ("5.2 GB"), flipping away
     from the container edges on the first/last day. */
  function chartTip(wrap) {
    const tip = F.el('div', 'fl-chart-tip');
    tip.style.display = 'none';
    wrap.appendChild(tip);
    return {
      show(title, rows, xPx, opts) {
        tip.innerHTML = '';
        tip.appendChild(F.el('div', 'fl-chart-tip-title', title));
        rows.forEach(row => {
          const line = F.el('div', 'fl-chart-tip-row' + (row.em ? ' is-em' : ''));
          const lab = F.el('span', 'fl-chart-tip-lab', '');
          if (row.color) {
            const dot = F.el('i', 'fl-chart-tip-dot');
            dot.style.background = row.color;
            lab.appendChild(dot);
          }
          lab.appendChild(document.createTextNode(row.label));
          line.appendChild(lab);
          line.appendChild(F.el('span', 'fl-chart-tip-val mono', row.value));
          tip.appendChild(line);
        });
        tip.style.display = 'block';
        const o = opts || {};
        const w = tip.offsetWidth || 150;
        const h = tip.offsetHeight || 72;
        const cw = wrap.clientWidth || 320;
        const ch = wrap.clientHeight || 176;
        const M = 4, GAP = 18;
        const cx = o.cxPx != null ? o.cxPx : xPx;
        const halfB = Math.max(0, (o.bwPx || 0) / 2);
        const rightX = cx + halfB + GAP;
        const leftX = cx - halfB - GAP - w;
        const fitsRight = rightX + w <= cw - M;
        const fitsLeft = leftX >= M;
        let side = o.side || 'auto';
        let left;
        if (side === 'right' && fitsRight) left = rightX;
        else if (side === 'left' && fitsLeft) left = leftX;
        else if (side === 'right' && fitsLeft) { side = 'left'; left = leftX; }
        else if (side === 'left' && fitsRight) { side = 'right'; left = rightX; }
        else if (fitsRight) { side = 'right'; left = rightX; }
        else if (fitsLeft) { side = 'left'; left = leftX; }
        else { side = 'top'; left = cx - w / 2; }
        tip.style.left = Math.round(F.clamp(left, M, Math.max(M, cw - w - M))) + 'px';
        tip.style.top = Math.round(o.top != null ? o.top
          : (side === 'top' ? M : F.clamp((ch - h) / 2, M, Math.max(M, ch - h - M)))) + 'px';
      },
      hide() { tip.style.display = 'none'; }
    };
  }

  /* ---------- 15-minute view: dual smoothed area curves ----------------- */
  F.AreaChart = function (opts) {
    let W = opts.width || 716, H = opts.height || 178;
    let pad = opts.pad || chartPad(12);
    const ticks = opts.ticks || 4;
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fl-area-svg' });
    const defs = node('defs', {});
    /* Translucent instrument fill: bright 0.26 at the curve, fading to a
       near-clear 0.02 at the baseline. --rate-rx/--rate-tx follow the live
       accent pair in both modes, so the wash always matches its own line. */
    const g1 = node('linearGradient', { id: 'flux-rx-grad', x1: 0, y1: 0, x2: 0, y2: 1 });
    g1.appendChild(node('stop', { offset: '0%', 'stop-color': 'var(--rate-rx)', 'stop-opacity': .26 }));
    g1.appendChild(node('stop', { offset: '100%', 'stop-color': 'var(--rate-rx)', 'stop-opacity': .02 }));
    const g2 = node('linearGradient', { id: 'flux-tx-grad', x1: 0, y1: 0, x2: 0, y2: 1 });
    g2.appendChild(node('stop', { offset: '0%', 'stop-color': 'var(--rate-tx)', 'stop-opacity': .26 }));
    g2.appendChild(node('stop', { offset: '100%', 'stop-color': 'var(--rate-tx)', 'stop-opacity': .02 }));
    defs.appendChild(g1); defs.appendChild(g2); svg.appendChild(defs);

    const initMax = opts.max || 128;
    let shownMax = initMax, easedInit = false, lastArgs = null;
    const areaGroup = node('g', {});
    const lineGroup = node('g', {});
    const dotGroup = node('g', { class: 'fl-live-dots' });
    svg.appendChild(areaGroup); svg.appendChild(lineGroup); svg.appendChild(dotGroup);
    const xAxis = node('g', { class: 'fl-chart-xaxis' });
    svg.appendChild(xAxis);
    let yLabels = gridAndLabels(svg, W, H, pad, initMax, ticks, opts.allGridLines, null, areaGroup);

    const api = {
      el: svg,
      update(rx, tx, maxV, times) {
        lastArgs = [rx, tx, maxV, times];
        const target = maxV || initMax;
        let m = target;
        if (opts.easeMax) {
          /* Target already carries 18% headroom above the live peak.  First
             frame snaps straight to the real scale (never start from the
             placeholder max), then rising bursts ease up quickly without
             clipping the crest and relax back slowly. */
          if (!easedInit) { shownMax = target; easedInit = true; }
          else {
            const diff = target - shownMax;
            shownMax = diff > 0
              ? Math.max(target / 1.18, shownMax + diff * .45)
              : shownMax + diff * .14;
            if (Math.abs(target - shownMax) < Math.max(.02, target * .015)) shownMax = target;
          }
          m = shownMax;
        }
        /* keep the axis in sync with the eased max */
        [...yLabels.children].forEach((t, i) => { t.textContent = axisLabel(m - i * m / ticks, m); });
        areaGroup.innerHTML = ''; lineGroup.innerHTML = ''; dotGroup.innerHTML = ''; xAxis.innerHTML = '';
        const draw = (series, color, fill, cls) => {
          if (!series || !series.length) return;
          const src = opts.soften ? renderSmooth(series) : series;
          const pts = buildSeries(src, m, W, H, pad);
          const line = smoothPath(pts, opts.soften ? .12 : undefined);
          const area = line + `L${pts[pts.length - 1][0]} ${H - pad.b}L${pts[0][0]} ${H - pad.b}Z`;
          areaGroup.appendChild(node('path', { d: area, fill: fill, class: 'fl-area' }));
          lineGroup.appendChild(node('path', { d: line, stroke: color, 'stroke-width': 1.6, fill: 'none', class: 'fl-line ' + cls }));
          if (opts.liveDot) {
            const last = pts[pts.length - 1];
            const sc = chartScale(svg);
            dotGroup.appendChild(node('ellipse', {
              cx: last[0], cy: last[1],
              rx: Math.min(6 / sc.sx, 16), ry: Math.min(6 / sc.sy, 16),
              fill: color, class: 'fl-live-halo'
            }));
            dotGroup.appendChild(node('ellipse', {
              cx: last[0], cy: last[1],
              rx: Math.min(3 / sc.sx, 8), ry: Math.min(3 / sc.sy, 8),
              fill: color, stroke: 'var(--bg-card)', 'stroke-width': 1,
              'vector-effect': 'non-scaling-stroke', class: 'fl-live-dot'
            }));
          }
        };
        draw(tx, 'var(--rate-tx)', 'url(#flux-tx-grad)', 'tx');
        draw(rx, 'var(--rate-rx)', 'url(#flux-rx-grad)', 'rx');

        if (times && times.length) {
          const n = times.length;
          axisIndices(n).forEach(i => {
            const x = pad.l + i * (W - pad.l - pad.r) / Math.max(1, n - 1);
            const t = styleTick(node('text', { class: 'fl-grid-label' }));
            placeCenteredTick(t, x, H - 6);
            t.textContent = times[i]; xAxis.appendChild(t);
          });
        }
      },
      resize(w, h) {
        if (w < 40 || h < 40) return;
        W = Math.round(w); H = Math.round(h); pad = opts.pad || chartPad(12);
        applyViewBox(svg, W, H);
        removeGridGroups(svg);
        yLabels = gridAndLabels(svg, W, H, pad, initMax, ticks, opts.allGridLines, null, areaGroup);
        if (lastArgs) api.update.apply(api, lastArgs);
      }
    };
    return api;
  };

  /* ---------- 今天 view: smooth area curves + hourly peak envelope -------
     Same visual language as the 15-minute live chart (Catmull-Rom smoothing,
     translucent gradient wash, dashed Y grid), extended with a hairline peak
     envelope and a compact hover tooltip showing both average and peak. */
  F.TodayChart = function (opts) {
    let W = opts.width || 716, H = opts.height || 220;
    let pad = chartPad(18);
    let plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fl-today-svg' });
    const defs = node('defs', {});
    const grad = (id, v) => {
      const g = node('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
      g.appendChild(node('stop', { offset: '0%', 'stop-color': 'var(' + v + ')', 'stop-opacity': .26 }));
      g.appendChild(node('stop', { offset: '100%', 'stop-color': 'var(' + v + ')', 'stop-opacity': .02 }));
      defs.appendChild(g);
    };
    grad('flux-today-rx-grad', '--rate-rx');
    grad('flux-today-tx-grad', '--rate-tx');
    svg.appendChild(defs);

    const initMax = opts.max || 128;
    const areaGroup = node('g', {}), lineGroup = node('g', {}),
          peakGroup = node('g', {}), hoverGroup = node('g', { class: 'fl-chart-hover' });
    const xAxis = node('g', { class: 'fl-chart-xaxis' });
    const hit = node('rect', {
      x: pad.l, y: pad.t, width: plotW, height: plotH,
      fill: 'transparent', class: 'fl-chart-hit'
    });
    F.add(svg, [areaGroup, lineGroup, peakGroup, xAxis, hoverGroup, hit]);
    let yLabels = gridAndLabels(svg, W, H, pad, initMax, 4, false, null, areaGroup);

    const tip = chartTip(opts.wrap || svg.parentElement);
    let last = null, lastPayload = null, hoveredIndex = -1;

    function renderHover() {
      if (!last || hoveredIndex < 0) return;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const i = hoveredIndex;
      const x = pad.l + i * plotW / Math.max(1, Math.max(1, last.rx.length || last.tx.length) - 1);
      const scale = chartScale(svg);
      hoverGroup.innerHTML = '';
      hoverGroup.appendChild(node('line', {
        x1: x, y1: pad.t, x2: x, y2: H - pad.b, class: 'fl-chart-hover-line'
      }));
      const dot = (v, color) => {
        if (v == null) return;
        const y = pad.t + (1 - F.clamp(v / last.max, 0, 1)) * plotH;
        hoverGroup.appendChild(node('ellipse', {
          cx: x, cy: y, rx: Math.min(4 / scale.sx, 9), ry: Math.min(4 / scale.sy, 9),
          fill: 'var(--chart-tip-bg, #ffffff)', stroke: color, 'stroke-width': 2,
          'vector-effect': 'non-scaling-stroke'
        }));
      };
      dot(last.tx && last.tx[i], 'var(--rate-tx)');
      dot(last.rx && last.rx[i], 'var(--rate-rx)');
      dot(last.rxPeak && last.rxPeak[i], 'var(--rate-rx)');

      const rows = [];
      const rate = v => F.rate((v || 0) * 1048576);
      if (last.rx && last.rx.length) rows.push({ label: F._('平均下载'), value: rate(last.rx[i]), color: 'var(--rate-rx)' });
      if (last.tx && last.tx.length) rows.push({ label: F._('平均上传'), value: rate(last.tx[i]), color: 'var(--rate-tx)' });
      if (last.rxPeak && last.rxPeak.length) rows.push({ label: F._('峰值下载'), value: rate(last.rxPeak[i]) });
      if (last.txPeak && last.txPeak.length) rows.push({ label: F._('峰值上传'), value: rate(last.txPeak[i]) });
      tip.show((last.labels && last.labels[i]) || '', rows, (x / W) * r.width, { top: 6 });
    }
    function hoverAt(e) {
      if (!last) return;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const xView = (e.clientX - r.left) / r.width * W;
      const n = Math.max(1, last.rx.length || last.tx.length);
      hoveredIndex = Math.round(F.clamp((xView - pad.l) / plotW, 0, 1) * (n - 1));
      renderHover();
    }
    function clearHover() { hoveredIndex = -1; hoverGroup.innerHTML = ''; tip.hide(); }
    svg.addEventListener('mousemove', hoverAt);
    svg.addEventListener('mouseleave', clearHover);

    const api = {
      el: svg,
      hideTip: clearHover,
      update(payload) {
        lastPayload = payload;
        const m = payload.max || initMax;
        const rx = payload.rx || [], tx = payload.tx || [];
        last = Object.assign({}, payload, { max: m });
        [...yLabels.children].forEach((t, i) => { t.textContent = axisLabel(m - i * m / 4, m); });
        areaGroup.innerHTML = ''; lineGroup.innerHTML = ''; peakGroup.innerHTML = '';
        xAxis.innerHTML = ''; hoverGroup.innerHTML = '';

        const draw = (series, color, fill, cls) => {
          if (!series || !series.length) return;
          const pts = buildSeries(series, m, W, H, pad);
          const line = smoothPath(pts);
          const area = line + `L${pts[pts.length - 1][0]} ${H - pad.b}L${pts[0][0]} ${H - pad.b}Z`;
          areaGroup.appendChild(node('path', { d: area, fill: fill, class: 'fl-area' }));
          lineGroup.appendChild(node('path', { d: line, stroke: color, 'stroke-width': 1.6, fill: 'none', class: 'fl-line ' + cls }));
        };
        draw(tx, 'var(--rate-tx)', 'url(#flux-today-tx-grad)', 'tx');
        draw(rx, 'var(--rate-rx)', 'url(#flux-today-rx-grad)', 'rx');

        /* Hairline peak envelope: a fine dashed line hugging the average
           curve, making hourly bursts visible without a second filled wash. */
        const envelope = (series, color) => {
          if (!series || !series.length) return;
          const pts = buildSeries(series, m, W, H, pad);
          peakGroup.appendChild(node('path', {
            d: smoothPath(pts), stroke: color, 'stroke-width': 1,
            'stroke-dasharray': '3 4', 'stroke-opacity': .55, fill: 'none',
            class: 'fl-peak-env', 'vector-effect': 'non-scaling-stroke'
          }));
        };
        envelope(payload.txPeak, 'var(--rate-tx)');
        envelope(payload.rxPeak, 'var(--rate-rx)');

        const n = Math.max(1, rx.length || tx.length);
        (payload.ticks || []).forEach(i => {
          if (i < 0 || i >= n) return;
          const x = pad.l + i * plotW / Math.max(1, n - 1);
          const t = styleTick(node('text', { class: 'fl-grid-label' }));
          placeCenteredTick(t, x, H - 6);
          t.textContent = (payload.labels && payload.labels[i]) || '';
          xAxis.appendChild(t);
        });
        if (hoveredIndex >= 0) renderHover();
      },
      resize(w, h) {
        if (w < 40 || h < 40) return;
        W = Math.round(w); H = Math.round(h); pad = chartPad(18);
        plotW = W - pad.l - pad.r; plotH = H - pad.t - pad.b;
        applyViewBox(svg, W, H);
        hit.setAttribute('x', pad.l); hit.setAttribute('y', pad.t);
        hit.setAttribute('width', plotW); hit.setAttribute('height', plotH);
        removeGridGroups(svg);
        yLabels = gridAndLabels(svg, W, H, pad, initMax, 4, false, null, areaGroup);
        if (lastPayload) api.update(lastPayload);
      }
    };
    return api;
  };

  /* ---------- 7-day view: single stacked capsule column per day ----------
     Download forms the lower half (--rate-rx), upload the upper half
     (--rate-tx), separated by a true 2px screen-space gap.  The total volume
     sits directly above each column; the busiest day gets a soft capsule. */
  F.WeekChart = function (opts) {
    let W = opts.width || 716, H = opts.height || 220;
    let pad = chartPad(22);
    let plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fl-week-svg' });
    const defs = node('defs', {});
    const grad = (id, v) => {
      const g = node('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
      g.appendChild(node('stop', { offset: '0%', 'stop-color': 'var(' + v + ')', 'stop-opacity': .95 }));
      g.appendChild(node('stop', { offset: '100%', 'stop-color': 'var(' + v + ')', 'stop-opacity': .72 }));
      defs.appendChild(g);
    };
    grad('flux-week-rx', '--rate-rx');
    grad('flux-week-tx', '--rate-tx');
    svg.appendChild(defs);

    const initMax = opts.max || 1;
    const barGroup = node('g', {}), labelGroup = node('g', {}),
          hoverGroup = node('g', { class: 'fl-chart-hover' });
    const xAxis = node('g', { class: 'fl-chart-xaxis' });
    const hit = node('rect', {
      x: pad.l, y: pad.t, width: plotW, height: plotH,
      fill: 'transparent', class: 'fl-chart-hit'
    });
    F.add(svg, [barGroup, labelGroup, xAxis, hoverGroup, hit]);
    let yLabels = gridAndLabels(svg, W, H, pad, initMax, 4, true, axisVolume, barGroup);

    const tip = chartTip(opts.wrap || svg.parentElement);
    let last = null, lastPayload = null;
    /* Hover state lives outside update() so the 1s telemetry tick can never
       clear it.  The hit rect is created once and never rebuilt; refresh only
       patches bar geometry / total text in place and re-renders the hover
       overlay from this index with the newest values. */
    let hoveredIndex = -1, shapeSig = '', dataSig = '', cols = [];

    function setRect(el, x, y, w, h, scale) {
      const rad = h > 0 ? capsuleRadius(w, h, scale.sx, scale.sy) : { rx: 0, ry: 0 };
      el.setAttribute('x', x.toFixed(1));
      el.setAttribute('y', y.toFixed(1));
      el.setAttribute('width', w.toFixed(1));
      el.setAttribute('height', Math.max(0, h).toFixed(1));
      el.setAttribute('rx', rad.rx.toFixed(2));
      el.setAttribute('ry', rad.ry.toFixed(2));
    }
    function buildColumns(n, groupW, bw, labels) {
      barGroup.innerHTML = ''; labelGroup.innerHTML = ''; xAxis.innerHTML = '';
      cols = [];
      for (let i = 0; i < n; i++) {
        const cx = pad.l + groupW * (i + .5);
        const col = node('g', { class: 'fl-week-col' });
        const rxRect = node('rect', { fill: 'url(#flux-week-rx)' });
        const txRect = node('rect', { fill: 'url(#flux-week-tx)' });
        F.add(col, [rxRect, txRect]);
        barGroup.appendChild(col);
        const pill = node('rect', {
          width: 48, height: 14, class: 'fl-week-peak-pill'
        });
        labelGroup.appendChild(pill);
        const total = styleTick(node('text', { class: 'fl-week-total' }));
        total.style.setProperty('font-size', '11px', 'important');
        labelGroup.appendChild(total);
        const xl = styleTick(node('text', { class: 'fl-grid-label' }));
        placeCenteredTick(xl, cx, H - 6);
        xl.textContent = labels[i] || '';
        xAxis.appendChild(xl);
        cols.push({ col, rxRect, txRect, pill, total, xl });
      }
    }
    function clearHover() {
      hoveredIndex = -1;
      hoverGroup.innerHTML = '';
      cols.forEach(c => c.col.classList.remove('is-dim'));
      tip.hide();
    }
    function renderHover() {
      if (!last || hoveredIndex < 0 || !cols[hoveredIndex]) {
        hoverGroup.innerHTML = '';
        tip.hide();
        return;
      }
      const i = hoveredIndex, n = cols.length;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const groupW = plotW / n;
      const cx = pad.l + groupW * (i + .5);
      const bw = Math.max(8, Math.min(34, groupW * .36));
      hoverGroup.innerHTML = '';
      hoverGroup.appendChild(node('rect', {
        x: pad.l + i * groupW + 2, y: pad.t, width: Math.max(4, groupW - 4), height: plotH,
        rx: 6, class: 'fl-chart-hover-band'
      }));
      cols.forEach((c, k) => c.col.classList.toggle('is-dim', k !== i));
      const rx = last.rx[i] || 0, tx = last.tx[i] || 0;
      const cxPx = (cx / W) * r.width, bwPx = (bw / W) * r.width;
      /* Left-edge days anchor the tip to the right, right-edge days to the
         left; mid-week prefers the side with room.  The tip sits vertically
         centred beside the column, clear of the bar and its peak "5.2 GB". */
      const side = i <= 1 ? 'right' : (i >= n - 2 ? 'left' : 'auto');
      tip.show((last.dates && last.dates[i]) ? last.dates[i] + ' ' + last.labels[i] : last.labels[i], [
        { label: F._('下载流量'), value: F.bytes(rx), color: 'var(--rate-rx)', em: false },
        { label: F._('上传流量'), value: F.bytes(tx), color: 'var(--rate-tx)', em: false },
        { label: F._('总流量'), value: F.bytes(rx + tx), em: true }
      ], cxPx, { cxPx, bwPx, side });
    }
    function hoverAt(e) {
      if (!last) return;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const xView = (e.clientX - r.left) / r.width * W;
      const n = Math.max(1, last.labels.length);
      hoveredIndex = Math.round(F.clamp((xView - pad.l) / (plotW / n) - .5, 0, n - 1));
      renderHover();
    }
    hit.addEventListener('mouseenter', hoverAt);
    hit.addEventListener('mousemove', hoverAt);
    hit.addEventListener('mouseleave', clearHover);
    svg.addEventListener('mouseleave', clearHover);

    const api = {
      el: svg,
      hideTip: clearHover,
      update(payload) {
        lastPayload = payload;
        const m = payload.max || initMax;
        const rx = payload.rx || [], tx = payload.tx || [], labels = payload.labels || [];
        const sig = JSON.stringify([rx, tx, labels, payload.dates, payload.peakIndex, m, W, H]);
        if (sig === dataSig) return;
        dataSig = sig;
        last = { rx, tx, labels, dates: payload.dates, max: m };
        [...yLabels.children].forEach((t, i) => { t.textContent = axisVolume(m - i * m / 4); });

        const n = Math.max(1, labels.length);
        const groupW = plotW / n;
        const bw = Math.max(8, Math.min(34, groupW * .36));
        const base = H - pad.b;
        const scale = chartScale(svg);
        /* True 2px visual gap regardless of card width. */
        const gap = Math.min(plotH * .08, 2 / scale.sy);
        const nextShape = n + '|' + labels.join('|');
        if (nextShape !== shapeSig || cols.length !== n) {
          shapeSig = nextShape;
          buildColumns(n, groupW, bw, labels);
          if (hoveredIndex >= n) hoveredIndex = n - 1;
        }
        for (let i = 0; i < n; i++) {
          const c = cols[i];
          const cx = pad.l + groupW * (i + .5);
          const x = cx - bw / 2;
          const total = (rx[i] || 0) + (tx[i] || 0);
          const usable = plotH - gap;
          const hRx = Math.max(total ? 2 / scale.sy : 0, (rx[i] || 0) / m * usable);
          const hTx = Math.max(total ? 2 / scale.sy : 0, (tx[i] || 0) / m * usable);
          setRect(c.rxRect, x, base - hRx, bw, hRx, scale);
          setRect(c.txRect, x, base - hRx - gap - hTx, bw, hTx, scale);

          const top = base - hRx - (hTx > 0 ? gap + hTx : 0);
          const yTotal = Math.max(pad.t - 4, top - 5 / scale.sy);
          const isPeak = i === payload.peakIndex;
          if (isPeak) {
            /* Soft capsule behind the busiest day's total. */
            const pw = 48, ph = 14;
            const rad = capsuleRadius(pw, ph, scale.sx, scale.sy);
            c.pill.style.display = '';
            c.pill.setAttribute('x', (cx - pw / 2).toFixed(1));
            c.pill.setAttribute('y', (yTotal - ph * .78).toFixed(1));
            c.pill.setAttribute('rx', rad.rx.toFixed(2));
            c.pill.setAttribute('ry', rad.ry.toFixed(2));
            c.total.classList.add('is-peak');
          } else {
            c.pill.style.display = 'none';
            c.total.classList.remove('is-peak');
          }
          placeCenteredTick(c.total, cx, yTotal);
          c.total.textContent = F.bytes(total);
        }
        if (hoveredIndex >= 0) renderHover();
      },
      resize(w, h) {
        if (w < 40 || h < 40) return;
        W = Math.round(w); H = Math.round(h); pad = chartPad(22);
        plotW = W - pad.l - pad.r; plotH = H - pad.t - pad.b;
        applyViewBox(svg, W, H);
        hit.setAttribute('x', pad.l); hit.setAttribute('y', pad.t);
        hit.setAttribute('width', plotW); hit.setAttribute('height', plotH);
        removeGridGroups(svg);
        yLabels = gridAndLabels(svg, W, H, pad, initMax, 4, true, axisVolume, barGroup);
        shapeSig = ''; dataSig = '';
        if (lastPayload) api.update(lastPayload);
      }
    };
    return api;
  };
  /* Legacy alias for any external caller still referencing F.BarChart. */
  F.BarChart = F.WeekChart;

  /* Tiny inline sparkline for table rows / KPI cards.
     A zero-rate device ("0 bps") must read as a quiet flat line hugging the
     bottom of the strip — never a random-looking wave.  The caller may also
     pass { flat: true } when the device's current rate is zero even though
     its history still holds older non-zero samples. */
  F.sparkline = function (series, color, opts) {
    const o = opts || {};
    const W = o.width || 84, H = o.height || 22;
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'fl-spark' });
    const allZero = !series.length || series.every(v => !(v > 0));
    const flat = o.flat === true || allZero;
    const values = flat ? series.map(() => 0) : series;
    /* Shared table scale (opts.max, same unit as series) keeps every device's
       mini-chart on one axis: low rates hug the bottom and only a real large
       transfer lifts a wave.  Without it each chart auto-fits its own peak,
       so a 1.9 Kbps device fills the whole strip as a giant colour block.
       Callers that omit max (KPI cards) keep the old per-chart auto-fit. */
    const max = (o.max > 0) ? o.max : (flat ? 1 : Math.max(1, ...series) * 1.15);
    /* v3.9.139 — 2px left/right insets keep the round stroke cap and the
       gradient fill clear of the SVG viewport edge, killing the right-hand
       "hair" that poked past the fade mask. CSS also clips via overflow. */
    const PAD_L = 2, PAD_R = 2;
    const pts = buildSeries(values, max, W, H, { l: PAD_L, r: PAD_R, t: 2, b: 2 });
    const d = flat
      ? `M${PAD_L} ${H - 2.5}L${W - PAD_R} ${H - 2.5}`
      : smoothPath(pts);
    if (flat) {
      /* No gradient / area fill for an idle line — a crisp 1px baseline. */
      svg.classList.add('is-flat');
      svg.appendChild(node('path', {
        d, stroke: color, 'stroke-width': 1.4, fill: 'none',
        'stroke-linecap': 'round', 'stroke-opacity': .55
      }));
      svg._fluxPatch = function (series2) {
        if (series2.length && series2.some(v => v > 0)) return false;
        const p = svg.querySelector('path');
        if (p) p.setAttribute('d', `M${PAD_L} ${H - 2.5}L${W - PAD_R} ${H - 2.5}`);
        return true;
      };
      return svg;
    }
    const fill = d + `L${pts[pts.length - 1][0]} ${H}L${PAD_L} ${H}Z`;
    const gid = 'fl-spark-' + Math.random().toString(36).slice(2, 8);
    const defs = node('defs', {});
    const g = node('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 });
    g.appendChild(node('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': .3 }));
    g.appendChild(node('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': 0 }));
    defs.appendChild(g); svg.appendChild(defs);
    svg.appendChild(node('path', { d: fill, fill: `url(#${gid})` }));
    svg.appendChild(node('path', { d: d, stroke: color, 'stroke-width': 1.6, fill: 'none', 'stroke-linecap': 'round' }));
    /* In-place patch hook for the 1s client-list refresh: updating the
       existing <path> d attributes avoids rebuilding every row's SVG.
       Returns false when the flat/idle state changed (caller replaces). */
    svg._fluxPatch = function (series2, max2) {
      const allZero2 = !series2.length || series2.every(v => !(v > 0));
      if ((o.flat === true || allZero2) !== flat) return false;
      const values2 = flat ? series2.map(() => 0) : series2;
      const maxV = (o.max > 0) ? o.max : (flat ? 1 : Math.max(1, ...series2) * 1.15);
      const pts2 = buildSeries(values2, maxV, W, H, { l: PAD_L, r: PAD_R, t: 2, b: 2 });
      const d2 = flat ? `M${PAD_L} ${H - 2.5}L${W - PAD_R} ${H - 2.5}` : smoothPath(pts2);
      const paths = svg.querySelectorAll('path');
      if (flat) {
        if (paths[0]) paths[0].setAttribute('d', d2);
      } else {
        if (paths[0]) paths[0].setAttribute('d', d2 + `L${pts2[pts2.length - 1][0]} ${H}L${PAD_L} ${H}Z`);
        if (paths[1]) paths[1].setAttribute('d', d2);
      }
      return true;
    };
    return svg;
  };

  /* Shared geometry for subordinate strips: the upload-only scale chart uses
     the same 1000-unit viewBox and [92, 990] plot window as the 15m area
     chart, so its timestamps line up vertically with the main axis. */
  F.ChartGeom = { node, smoothPath, renderSmooth, buildSeries };
})(window.Flux);


/* ---- 05-topbar.js ---- */
/* luci-theme-flux — dashboard KPI strip (single entry point)
   ------------------------------------------------------------
   The old standalone "自定义" popover has been removed.  Visibility, order
   and card density are now owned exclusively by the theme drawer, which
   calls F.Cards.set*() below.  Every card renders live snapshot data. */
(function (F) {
  'use strict';

  /* Ten core telemetry cards.  The drawer lists all ten; the strip renders the
     enabled subset in saved order.  All default on so a fresh setup shows the
     full dual-row grid immediately.  (uptime is intentionally not a card.) */
  /* v3.9.175 — names stay as raw msgids here.  flux.js is loaded BEFORE
     LuCI's admin/translations script in header.ut, so calling F._() at
     module scope froze every label to Chinese.  cardName() resolves at
     render time, after the real translator is installed. */
  const CARD_DEFS = [
    { id: 'online',  name: '网络状态', source: 'uptime',  defaultOn: true },
    { id: 'clients', name: '设备在线', source: 'clients', defaultOn: true },
    { id: 'rx',      name: '实时下载', source: 'rx',      defaultOn: true },
    { id: 'tx',      name: '实时上传', source: 'tx',      defaultOn: true },
    { id: 'conns',   name: '连接数',   source: 'conns',   defaultOn: true },
    { id: 'temp',    name: 'CPU 温度', source: 'temp',    defaultOn: true },
    { id: 'nat',     name: 'NAT 类型', source: 'nat',     defaultOn: true },
    { id: 'wan',     name: 'WAN 信息', source: 'wan',     defaultOn: true },
    { id: 'load',    name: '系统负载', source: 'load',    defaultOn: true },
    { id: 'mem',     name: '内存占用', source: 'mem',     defaultOn: true }
  ];
  F.CARD_DEFS = CARD_DEFS;
  F.cardName = function (id) {
    const d = CARD_DEFS.filter(x => x.id === id)[0];
    return d ? F._(d.name) : id;
  };
  F.CARD_LIMIT = 10;

  function defaultCards() {
    const c = { order: CARD_DEFS.map(d => d.id), on: {}, src: {}, v: 2 };
    CARD_DEFS.forEach(d => { c.on[d.id] = d.defaultOn; });
    return c;
  }
  F.defaultCards = defaultCards;

  function cfg() {
    let c = F.store.get('cards', null);
    if (!c || !Array.isArray(c.order)) return defaultCards();
    if (!c.on) c.on = {};
    if (!c.src) c.src = {};
    /* Drop ids that are no longer shipped (e.g. a removed uptime card) so
       stale localStorage/UCI data cannot resurrect hidden cards. */
    const valid = CARD_DEFS.map(d => d.id);
    c.order = c.order.filter(id => valid.indexOf(id) >= 0);
    CARD_DEFS.forEach(d => {
      if (c.order.indexOf(d.id) < 0) { c.order.push(d.id); c.on[d.id] = d.defaultOn; }
    });
    /* v1 -> v2 migration: the strip expanded from 8 to 10 cards.  A saved v1
       layout had temp/load/mem off or absent; open all ten so the dual-row
       grid shows up immediately after an upgrade, while keeping the user's
       saved card order.  Persist the migration once. */
    if (c.v !== 2) {
      CARD_DEFS.forEach(d => { c.on[d.id] = d.defaultOn; });
      c.v = 2;
      F.store.set('cards', c);
    }
    return c;
  }

  /* Public mutation API used by the drawer.  Every mutation is immediately
     visible on the background dashboard (real-time preview). */
  F.Cards = {
    get: cfg,
    set: function (c) { F.store.set('cards', c); if (F.renderTop) F.renderTop(); },
    persist: function () { F.store.set('cards', cfg()); },
    toggle: function (id, on) {
      const c = cfg();
      if (c.on[id] === !!on) return;
      c.on[id] = !!on;
      F.Cards.set(c);
    },
    move: function (id, dir) {
      const c = cfg(), i = c.order.indexOf(id), j = i + dir;
      if (i < 0 || j < 0 || j >= c.order.length) return false;
      c.order.splice(j, 0, c.order.splice(i, 1)[0]);
      F.Cards.set(c);
      return true;
    },
    reorder: function (fromId, toId) {
      const c = cfg(), i = c.order.indexOf(fromId), j = c.order.indexOf(toId);
      if (i < 0 || j < 0 || i === j) return false;
      c.order.splice(j, 0, c.order.splice(i, 1)[0]);
      F.Cards.set(c);
      return true;
    },
    reset: function () { F.Cards.set(defaultCards()); }
  };

  let stripEl, rowTop, rowBottom;
  /* Keep one DOM node per logical card.  flux:tick fires every second; if we
     rebuild the cards with innerHTML the hovered node is destroyed and the
     :hover transform/shadow transition restarts on every refresh, which shows
     up as a visible jitter.  Cards are now created once and only their inner
     content is refreshed. */
  const cardNodes = Object.create(null);
  let cardLayoutKey = '';

  /* ---------- KPI card density: compact / detailed / aggregate ---------- */
  const KPI_KEY = 'flux_kpi_card_style';
  /* Default mirrors /etc/config/flux option card_style 'aggregate'.  UCI is
     authoritative; this only paints the first frame on a fresh browser. */
  const KPI_DEFAULT = 'aggregate';
  const KPI_MODES = ['compact', 'detailed', 'aggregate'];

  function readStyle() {
    let v = null;
    try { v = localStorage.getItem(KPI_KEY); } catch (e) {}
    return KPI_MODES.indexOf(v) >= 0 ? v : KPI_DEFAULT;
  }

  F.KPI = {
    KEY: KPI_KEY,
    DEFAULT: KPI_DEFAULT,
    MODES: KPI_MODES,
    style: readStyle,
    set: function (mode) {
      mode = KPI_MODES.indexOf(mode) >= 0 ? mode : KPI_DEFAULT;
      try { localStorage.setItem(KPI_KEY, mode); } catch (e) {}
      if (stripEl) { stripEl.dataset.cardStyle = mode; stripEl.dataset.kpiMode = mode; }
      if (F.renderTop) F.renderTop();
      document.dispatchEvent(new CustomEvent('flux:kpistylechange', { detail: { style: mode } }));
      return mode;
    }
  };

  /* ---------- text helpers --------------------------------------------- */
  /* Precision-telemetry uptime.  Group from the largest unit actually
     present so the readout never wastes width on leading zeros:
       >= 1d -> 9d 19h 42m | < 1d -> 19h 42m | < 1h -> 42m 15s
     Digits glue to their unit letter; groups use one half-width space.
     upGroups() is the single source of truth for both the plain string and
     the styled DOM variant (tabular digits + de-emphasised unit letters). */
  function upGroups(sec) {
    if (sec == null) return null;
    sec = Math.max(0, Math.floor(sec));
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
          m = Math.floor(sec % 3600 / 60), s = sec % 60;
    if (d > 0) return [[d, 'd'], [h, 'h'], [m, 'm']];
    if (h > 0) return [[h, 'h'], [m, 'm']];
    return [[m, 'm'], [s, 's']];
  }
  function upShort(sec) {
    const g = upGroups(sec);
    return g ? g.map(p => p[0] + p[1]).join(' ') : '—';
  }
  function upLong(sec) { return upShort(sec); }
  function upWords(sec) { return upShort(sec); }
  /* Build the styled uptime inside a container already carrying .fl-uptime. */
  function appendUptime(box, sec) {
    const g = upGroups(sec);
    if (!g) { box.appendChild(document.createTextNode('—')); return; }
    g.forEach(function (p, i) {
      if (i) box.appendChild(document.createTextNode(' '));
      box.appendChild(F.el('span', 'fl-up-num', String(p[0])));
      box.appendChild(F.el('span', 'fl-up-unit', p[1]));
    });
  }
  /* Styled one-line uptime: "运行 9d 19h 42m". */
  function uptimeLine(prefix, sec, baseClass) {
    const box = F.el('div', baseClass + ' fl-uptime');
    box.appendChild(document.createTextNode(prefix));
    appendUptime(box, sec);
    return box;
  }
  /* v1.0.1 — NAT verdict is honesty-first.  The backend never claims NAT1
     from a local fullcone/UPnP switch; only a real STUN observation may.  A
     CGNAT uplink without STUN verification is reported as "受限于 CGNAT"
     with type NAT?, never as a specific cone.  natVerified/natMethod come
     from the new snapshot; natDetail is kept only as a fallback hint for old
     snapshots and is never trusted to assert Full Cone on its own. */
  function natIsCgnatUnverified(wan) {
    if (!wan) return false;
    if ((wan.natMethod || '') === 'cgnat') return true;
    return /受限于\s*CGNAT|cgnat-unverified/i.test(String(wan.natDetail || ''));
  }
  function natIsVerified(wan) {
    return !!(wan && (wan.natVerified === true || (wan.natMethod || '') === 'stun'));
  }
  function natType(wan) {
    const raw = String((wan && wan.nat) || '');
    const m = raw.match(/NAT\s*\d+/i);
    if (m) return m[0].replace(/\s+/g, '').toUpperCase();
    if (/NAT\s*\?/i.test(raw) || /^NAT$/i.test(raw)) return 'NAT?';
    return raw || '—';
  }
  /* NAT status grading. Only a STUN-verified Full Cone (NAT1) is healthy;
     Symmetric (NAT4) warns; CGNAT-unverified and unknown stay neutral and are
     explicitly labelled, never mistaken for a healthy NAT1. */
  function natGrade(wan) {
    const d = String((wan && wan.natDetail) || '');
    const t = natType(wan);
    if (/symmetric|对称/i.test(d) || /NAT\s*4/i.test(t)) return 'nat-sym';
    if (natIsVerified(wan) && (/NAT\s*1/i.test(t) || /full[\s-]?cone|完全/i.test(d))) return 'nat-full';
    return 'nat-plain';
  }
  function clientCounts(s) {
    const list = (s.clients || []).filter(x => x.online);
    /* Manual override wins over the 1.2.5 heuristic everywhere, so the
       "设备在线" counts + two-tone bar always match the client list. */
    if (F.MediumOverride && typeof F.MediumOverride.effective === 'function') {
      const eff = F.MediumOverride.effective;
      const wifi = list.filter(c => eff(c) === 'wifi').length;
      return { total: list.length, lan: list.length - wifi, wifi: wifi };
    }
    const w = F.wireless(s);
    if (w) {
      /* Wireless truth = assoclist. A client is wireless iff its MAC appears
         in the assoc map; everyone else online is counted as wired. */
      const wifi = list.filter(c => !!F.wirelessAssoc(w, c.mac)).length;
      return { total: list.length, lan: list.length - wifi, wifi: wifi };
    }
    /* Wired-only: byte-identical legacy logic — no assoc, no band labels. */
    const lan = list.filter(x => !x.wireless).length;
    return { total: list.length, lan: lan, wifi: list.length - lan };
  }

  /* v3.9.141 — micro band activity badges for the 'clients' card, shown only
     when wireless hardware exists. Each enabled band gets a soft accent chip;
     bands with no radio / disabled are dimmed. */
  function bandBadges(s) {
    const w = F.wireless(s);
    if (!w) return null;
    const wrap = F.el('span', 'kpi-band-badges');
    const order = ['2.4G', '5G', '6G'];
    const active = {};
    w.radios.forEach(r => {
      if (!r.up) return;
      const b = F.bandShort ? F.bandShort(r.band) : '';
      if (b) active[b] = true;
    });
    /* Fallback: derive activity from assoc bands when radio band labels vary. */
    Object.keys(w.assoc || {}).forEach(mac => {
      const b = F.bandShort ? F.bandShort(w.assoc[mac].band) : '';
      if (b) active[b] = true;
    });
    order.forEach(label => {
      const has = !!active[label];
      wrap.appendChild(F.el('span', 'kpi-band-chip' + (has ? ' is-on' : ''), label));
    });
    return wrap;
  }
  function hasTemp(s) {
    const v = Number(s && s.hw && s.hw.temp);
    return isFinite(v) && v > 0;
  }
  function tempVal(s) {
    const v = Number(s && s.hw && s.hw.temp);
    return isFinite(v) && v > 0 ? v.toFixed(1) + ' °C' : '—';
  }
  /* v3.9.139 — `minPx` gives low-occupancy bars a visible floor: at
     1,096 / 262,144 (0.4%) the fill would collapse to a 1px sliver. Only
     applied when pct > 0 so a genuinely empty bar stays empty. Used by the
     connections bar; memory keeps its true proportional width. */
  function progress(pct, minPx) {
    const bar = F.el('div', 'fl-bar');
    const fill = F.el('i', 'fl-bar-fill');
    const w = Math.max(0, Math.min(100, pct));
    fill.style.width = w + '%';
    if (w > 0 && minPx) {
      fill.style.minWidth = minPx + 'px';
      fill.style.borderRadius = '999px';
    }
    bar.appendChild(fill);
    return bar;
  }
  /* Memory: memUsed/memTotal arrive in MB.  Show a friendly MB/GB pair and a
     percentage; "available" is the gap. */
  function memParts(s) {
    const hw = s.hw || {};
    const used = Number(hw.memUsed) || 0;
    const total = Number(hw.memTotal) || 0;
    const pct = total > 0 ? used / total * 100 : 0;
    return { used: fmtMB(used), total: fmtMB(total), free: fmtMB(Math.max(0, total - used)), pct: pct };
  }
  function fmtMB(mb) {
    if (!isFinite(mb) || mb <= 0) return '0 MB';
    return mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB';
  }
  /* System load grading drives BOTH the hero value colour and the top-right
     capsule.  load1 is compared against the CPU core count so the thresholds
     stay meaningful on 1-core and 8-core boxes alike:
       ratio < 0.7  -> good   (emerald hero + theme SECONDARY capsule)
       0.7 .. 1.0   -> warn   (amber, elevated)
       > 1.0        -> alert  (red, overloaded)
     Data is the native OpenWrt load average (ubus system info / procfs), so
     the card works on any clean firmware with no proxy app installed. */
  function loadParts(s) {
    const l = (s && s.load) || {};
    const n = v => { const x = Number(v); return isFinite(x) && x >= 0 ? x : 0; };
    const cores = F.cpuCores(s);
    return { l1: n(l.load1), l5: n(l.load5), l15: n(l.load15), cores: cores };
  }
  function loadGrade(s) {
    const p = loadParts(s);
    const ratio = p.l1 / (p.cores || 2);
    if (ratio > 1) return { cls: 'alert', v: p.l1 };
    if (ratio >= 0.7) return { cls: 'warn', v: p.l1 };
    return { cls: 'good', v: p.l1 };
  }
  function loadStateLabel(s) {
    const c = loadGrade(s).cls;
    return c === 'alert' ? F._('高负载')
         : c === 'warn' ? F._('负载偏高')
         : F._('运行流畅');
  }
  function loadSubLine(s) {
    const p = loadParts(s);
    return F.fmt(F._('5m: %s · 15m: %s · %d 核'), p.l5.toFixed(2), p.l15.toFixed(2), p.cores);
  }
  /* Unified NAT card view (compact + detailed).  The hero holds ONLY the short
     type token ("NAT · CGNAT" / "NAT · NAT1"), a capsule on the right carries
     the status verdict ("● 受限于连接" / "● 公网直连"), and the foot gives one
     non-repeating explanation.  Honesty-first: only STUN-verified data may
     claim a cone type or a direct public mapping. */
  function natCard(wan, s) {
    const d = String((wan && wan.natDetail) || '');
    const t = natType(wan);
    const verified = natIsVerified(wan);
    const mappings = (s && s.conntrack || []).length || 0;
    const verifiedFoot = () => F.fmt(F._('STUN 已验证 · 映射 %d 条'), mappings);
    const hero = token => F.fmt(F._('NAT · %s'), token);

    if (natIsCgnatUnverified(wan)) {
      return {
        hero: hero(F._('CGNAT')), badge: F._('● 受限于连接'),
        tone: 'warn', foot: F._('无法验证外部映射'), grade: 'nat-plain'
      };
    }
    if (verified && (/NAT\s*1/i.test(t) || /full[\s-]?cone|完全/i.test(d))) {
      return {
        hero: hero('NAT1'), badge: F._('● 公网直连'),
        tone: 'ok', foot: verifiedFoot(), grade: 'nat-full'
      };
    }
    if (verified && (/symmetric|对称/i.test(d) || /NAT\s*4/i.test(t))) {
      return {
        hero: hero(/NAT\s*4/i.test(t) ? 'NAT4' : F._('对称型')),
        badge: F._('● 对称型'), tone: 'alert',
        foot: verifiedFoot(), grade: 'nat-sym'
      };
    }
    if (verified) {
      const cone = /restricted|受限/i.test(d) ? F._('端口受限')
                 : /cone|锥形/i.test(d) ? F._('锥形')
                 : F._('受限型');
      return {
        hero: hero(cone), badge: F._('● 受限连接'),
        tone: 'warn', foot: verifiedFoot(), grade: 'nat-plain'
      };
    }
    return {
      hero: hero(F._('未验证')), badge: F._('● 未验证'),
      tone: 'live', foot: F._('等待 STUN 验证'), grade: 'nat-plain'
    };
  }

  /* Inline prefix icon shared by both card densities: 14x14, 1.75 stroke.
     CSS (.kpi-ico) pins flex-shrink:0 / vertical-align:middle and the muted
     slate ink so the glyph never grows the line box or steals value colour. */
  function kpiIco(id) {
    return F.icon('kpi-' + id, 'kpi-ico', '1.75', 14);
  }

  /* Shared category labels — used by compact's 10x1 three-tier stack and
     detailed's top row so both densities speak the exact same vocabulary. */
  const KPI_CAT = {
    online: '网络状态', clients: '设备在线', rx: '实时下载', tx: '实时上传',
    conns: '连接数', temp: 'CPU 温度', mem: '内存占用',
    netinfo: 'WAN 信息', wan: 'WAN 信息', nat: 'NAT 类型', load: '系统负载'
  };
  function kpiCatText(id, s) {
    if (id === 'temp' && !hasTemp(s)) return F._('CPU 负载');
    return F._(KPI_CAT[id] || id.toUpperCase());
  }

  /* Lightweight 34px SVG mini ring for the detailed card's mid row.  Arc ink
     follows one shared status palette (emerald / amber / red) across all rings
     so colour always carries the same meaning in both light and dark modes. */
  function ringLabel(pct) {
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    if (p === 0) return '0%';
    if (p < 10) return p.toFixed(1) + '%';
    return Math.round(p) + '%';
  }
  function miniRing(pct, color, label, tip) {
    const NS = 'http://www.w3.org/2000/svg';
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    const R = 14, C = 2 * Math.PI * R;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('class', 'kpi-d-ring');
    svg.setAttribute('aria-hidden', 'true');
    /* Standard SVG <title> + global title attribute: native hover tooltip
       explaining what the arc's percentage actually measures. */
    if (tip) {
      svg.setAttribute('title', tip);
      const t = document.createElementNS(NS, 'title');
      t.textContent = tip;
      svg.appendChild(t);
    }
    const track = document.createElementNS(NS, 'circle');
    track.setAttribute('cx', 18); track.setAttribute('cy', 18); track.setAttribute('r', R);
    track.setAttribute('class', 'kpi-ring-track');
    track.setAttribute('transform', 'rotate(-90 18 18)');
    const arc = document.createElementNS(NS, 'circle');
    arc.setAttribute('cx', 18); arc.setAttribute('cy', 18); arc.setAttribute('r', R);
    arc.setAttribute('class', 'kpi-ring-arc');
    arc.setAttribute('transform', 'rotate(-90 18 18)');
    arc.setAttribute('stroke', color || 'var(--accent)');
    arc.setAttribute('stroke-dasharray', (C * p / 100).toFixed(2) + ' ' + C.toFixed(2));
    svg.appendChild(track);
    svg.appendChild(arc);
    /* Center readout stays upright: only the circles are rotated above, so
       the SVG itself is never rotated and the digits remain horizontal. */
    const txt = document.createElementNS(NS, 'text');
    txt.setAttribute('x', 18); txt.setAttribute('y', 18);
    txt.setAttribute('dy', '.34em'); txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('class', 'kpi-ring-txt');
    txt.textContent = label || ringLabel(p);
    svg.appendChild(txt);
    return svg;
  }
  /* Minimal ECG-style pulse line for the network status card, matching the
     size, stroke and translucent area wash of the download/upload sparklines. */
  function miniHeartbeat(down) {
    const NS = 'http://www.w3.org/2000/svg';
    const W = 96, H = 32, color = down ? 'var(--flux-warning)' : 'var(--flux-success)';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'fl-spark kpi-d-pulse');
    svg.setAttribute('aria-hidden', 'true');
    const defs = document.createElementNS(NS, 'defs');
    const g = document.createElementNS(NS, 'linearGradient');
    g.setAttribute('id', 'fl-pulse-' + Math.random().toString(36).slice(2, 8));
    g.setAttribute('x1', 0); g.setAttribute('y1', 0); g.setAttribute('x2', 0); g.setAttribute('y2', 1);
    const st1 = document.createElementNS(NS, 'stop');
    st1.setAttribute('offset', '0%'); st1.setAttribute('stop-color', color); st1.setAttribute('stop-opacity', '.26');
    const st2 = document.createElementNS(NS, 'stop');
    st2.setAttribute('offset', '100%'); st2.setAttribute('stop-color', color); st2.setAttribute('stop-opacity', '.02');
    g.appendChild(st1); g.appendChild(st2); defs.appendChild(g); svg.appendChild(defs);
    const d = down
      ? 'M2 25L94 25'
      : 'M2 25H24L29 19L34 28L40 6L45 30L50 17L55 25H72L77 19L82 28L88 6L93 30L94 25';
    const area = document.createElementNS(NS, 'path');
    area.setAttribute('d', down ? '' : d + `L94 ${H}L2 ${H}Z`);
    area.setAttribute('fill', 'url(#fl-pulse-grad)');
    const line = document.createElementNS(NS, 'path');
    line.setAttribute('d', d);
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', down ? 1.4 : 2);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('stroke-opacity', down ? .55 : 1);
    svg.appendChild(area); svg.appendChild(line);
    return svg;
  }
  /* Compact wired/wireless device counts for the right side of the detailed
     "设备在线" card, balancing the left-aligned hero metric. */
  function deviceCounts(cl) {
    const wrap = F.el('span', 'kpi-d-devcounts');
    [['network', cl.lan], ['wifi', cl.wifi]].forEach(([ico, n]) => {
      const item = F.el('span', 'kpi-d-devcount');
      item.appendChild(F.icon(ico, 'kpi-d-dev-ico', '1.75', 13));
      item.appendChild(F.el('span', 'mono', String(n == null ? 0 : n)));
      wrap.appendChild(item);
    });
    return wrap;
  }
  /* Unified status palette for every dashboard mini ring: normal load follows
     the live theme primary accent, escalations to fixed warning/danger tokens. */
  const RING_OK = 'var(--theme-primary)', RING_WARN = 'var(--flux-warning)', RING_ALERT = 'var(--flux-danger)';
  function ringColor(value, warnAt, alertAt) {
    return value >= alertAt ? RING_ALERT
         : value >= warnAt ? RING_WARN
         : RING_OK;
  }

  /* Privacy-aware formatter: fills a %s/%d template like F.fmt, but wraps the
     args at positions in privIdx (0-based) in .fl-private spans so the privacy
     layer blurs only sensitive fields. Non-sensitive text stays legible and
     the full unredacted value remains in each span's title for hover/copy. */
  function fmtPrivate(tpl, args, privIdx) {
    const frag = document.createDocumentFragment();
    let ai = 0;
    String(tpl).split(/(%[sd])/).forEach(seg => {
      if (seg === '%s' || seg === '%d') {
        const val = args[ai] == null ? '' : String(args[ai]);
        if (privIdx && privIdx.indexOf(ai) !== -1) {
          const sp = F.el('span', 'fl-private', val);
          sp.title = val;
          frag.appendChild(sp);
        } else {
          frag.appendChild(document.createTextNode(val));
        }
        ai++;
      } else if (seg) {
        frag.appendChild(document.createTextNode(seg));
      }
    });
    return frag;
  }

  /* Split the localized "100% 健康" / "100% OK" into a numeric core and a
     qualifier so CSS container queries can drop the qualifier (and then the
     "在线 ·" prefix) on narrow KPI cards without losing bilingual wording. */
  function okHealthNode() {
    const word = F.el('span', 'kpi-ok-word');
    const parts = String(F._('100% 健康') || '100%').trim().split(/\s+/);
    word.appendChild(F.el('span', 'kpi-ok-pct fl-num', parts[0] || '100%'));
    if (parts.length > 1)
      word.appendChild(F.el('span', 'kpi-ok-tail fl-unit', ' ' + parts.slice(1).join(' ')));
    return word;
  }

  /* ---------- Style A: compact — merged title/value + one info row ------ */
  function buildCompact(card, id, s) {
    const wan = s.wan || {}, cl = clientCounts(s), hw = s.hw || {};
    let first, second;
    const mk = (text, mods) => {
      const r = F.el('div', 'kpi-c-row kpi-c-primary' + (mods ? ' ' + mods : ''));
      const strong = F.el('span', 'kpi-c-strong');
      /* Compact cards are 14px, so numeric cores use mono, never display. */
      if (text && /\d/.test(text)) F.valueMarkup(strong, text, 'mono');
      else if (text) strong.textContent = text;
      r.appendChild(strong);
      return r;
    };
    const foot = text => F.el('div', 'kpi-c-secondary', text);

    switch (id) {
      case 'online': {
        /* v3.9.167 — health-aware: amber breathing dot + reconnect copy on a
           dropped upstream, while the rest of the snapshot stays untouched. */
        const down = F.Health && !F.Health.online;
        first = mk(down ? F._('连接中断 · 正在重连...') : '', 'is-ok' + (down ? ' is-reconnecting' : ''));
        if (!down) {
          first.lastChild.appendChild(F.el('span', 'kpi-ok-prefix fl-val-prefix', F._('在线 ·') + ' '));
          first.lastChild.appendChild(okHealthNode());
        }
        first.insertBefore(F.el('i', 'fl-dot' + (down ? ' fl-dot-warn' : '')), first.firstChild);
        second = down
          ? foot(F._('等待路由器响应'))
          : uptimeLine(F._('运行') + ' ', s.uptime, 'kpi-c-secondary');
        break;
      }
      case 'clients':
        first = mk(F.fmt(F._('%d 台设备在线'), cl.total));
        second = foot(F.fmt(F._('%d 台有线 · %d 台无线'), cl.lan, cl.wifi));
        /* Wireless present → micro band badges pinned to the card's top-right. */
        if (F.wireless(s)) {
          const bb = bandBadges(s);
          if (bb) { bb.classList.add('is-compact'); first.appendChild(bb); }
        }
        break;
      case 'rx':
        first = mk(F.fmt(F._('下载: %s'), F.rate(s.rx)), 'mono is-rx');
        second = F.el('div', 'kpi-c-secondary kpi-c-spark');
        second.appendChild(F.sparkline((s.traffic && s.traffic.rx || []).slice(-28), 'var(--theme-primary)', { width: 96, height: 14, area: true }));
        break;
      case 'tx':
        first = mk(F.fmt(F._('上传: %s'), F.rate(s.tx)), 'mono is-tx');
        second = F.el('div', 'kpi-c-secondary kpi-c-spark');
        second.appendChild(F.sparkline((s.traffic && s.traffic.tx || []).slice(-28), 'var(--theme-secondary)', { width: 96, height: 14, area: true }));
        break;
      case 'conns': {
        const pct = s.conns / (s.connsMax || 1) * 100;
        first = mk(`${F.num(s.conns)} / ${F.num(s.connsMax)}`, 'mono conns-value');
        second = F.el('div', 'kpi-c-secondary kpi-c-conns-row');
        second.appendChild(F.el('span', 'kpi-c-conns-label', F._('连接数')));
        second.appendChild(progress(pct, 6));
        break;
      }
      case 'temp':
        /* v3.9.155 — many embedded boards expose no thermal sensor (temp 0
           or missing). Fall back to the always-available CPU load so the 6th
           card never shows a dead placeholder. */
        if (hasTemp(s)) {
          first = mk(`CPU: ${tempVal(s)}`, 'mono');
          second = foot(F.fmt(F._('负载: %s · %d 核'), (hw.cpu != null ? hw.cpu + '%' : '—'), F.cpuCores(s)));
        } else {
          first = mk(F.fmt(F._('CPU 负载: %s'), (hw.cpu != null ? hw.cpu + '%' : '—')), 'mono');
          second = foot(F.fmt(F._('无温度传感器 · %d 核'), F.cpuCores(s)));
        }
        break;
      case 'mem': {
        const m = memParts(s);
        first = mk(`${m.used} / ${m.total}`, 'mono mem-value');
        second = F.el('div', 'kpi-c-secondary kpi-c-conns-row');
        second.appendChild(F.el('span', 'kpi-c-conns-label', F.fmt(F._('可用 %s'), m.free)));
        second.appendChild(progress(m.pct));
        break;
      }
      case 'netinfo':
      case 'wan':
        /* Privacy mode: redact the WAN IP and gateway inline, keep "WAN:"/proto
           legible. Full values stay in title for hover/copy. */
        first = mk('WAN: ', 'mono');
        first.lastChild.appendChild(F.el('span', 'fl-private fl-num-mono', wan.ip || '—'));
        first.title = wan.ip || '';
        second = foot('');
        second.appendChild(fmtPrivate(F._('%s · 网关 %s'), [wan.proto, wan.gateway], [1]));
        break;
      case 'nat': {
        const nv = natCard(wan, s);
        first = mk(nv.hero, nv.grade);
        second = foot(nv.foot);
        break;
      }
      case 'load': {
        const g = loadGrade(s);
        first = mk('', 'mono load-' + g.cls);
        /* Caption "系统负载:" stays neutral ink; only the numeric average
           carries the severity tier (emerald / amber / red). */
        first.lastChild.appendChild(F.el('span', 'kpi-load-label fl-val-prefix', F._('系统负载') + ': '));
        first.lastChild.appendChild(F.el('span', 'fl-num fl-num-mono', g.v.toFixed(2)));
        second = foot(loadSubLine(s));
        break;
      }
      default:
        first = mk(id.toUpperCase()); second = foot('—');
    }
    /* Inline prefix icon at the very front of the primary value row.  The
       row is already flex + gap:6px + align-items:center, so the 14px SVG
       sits flush before the value with zero added height. */
    first.insertBefore(kpiIco(id), first.firstChild);
    /* Third (top) tier of the >=1920px 10x1 compact stack: hidden below that
       breakpoint so the classic two-tier 60px card is unchanged there. */
    const catRow = F.el('div', 'kpi-c-cat');
    F.add(catRow, [kpiIco(id), F.el('span', 'kpi-c-cat-text', kpiCatText(id, s))]);
    F.add(card, [catRow, first, second]);
  }

  /* ---------- Style B: detailed — category / hero metric / detail ------ */
  function buildDetailed(card, id, s) {
    const wan = s.wan || {}, cl = clientCounts(s), hw = s.hw || {};
    const top = F.el('div', 'kpi-d-top');
    const mid = F.el('div', 'kpi-d-mid');
    const bot = F.el('div', 'kpi-d-bottom');
    /* badgeTone drives the top-right capsule skin. Healthy/online states use
       'live' (theme secondary, same capsule as 在线/已连接); degraded uses
       'warn' (amber), overload 'alert' (red). Live telemetry badges (实时 CPU
       temp / memory usage %), the WAN protocol badge (PPPOE) and a low system
       load also use 'live' so the strip speaks one secondary-tinted language. */
    let cat = '', badge = null, badgeTone = '', main, extra = null, tail = null, detailBandBadges = null;

    switch (id) {
      case 'online': {
        const down = F.Health && !F.Health.online;
        cat = F._('网络状态');
        main = F.el('span', 'kpi-d-main sm ' + (down ? 'reconnecting' : 'ok'));
        main.appendChild(F.el('i', 'fl-dot' + (down ? ' fl-dot-warn' : '')));
        if (down) {
          main.appendChild(document.createTextNode(F._('连接中断 · 正在重连...')));
        } else {
          main.appendChild(F.el('span', 'kpi-ok-prefix fl-val-prefix', F._('在线 ·') + ' '));
          main.appendChild(okHealthNode());
        }
        extra = miniHeartbeat(!!down);
        if (down) {
          bot.textContent = F._('等待路由器响应');
        } else {
          bot.classList.add('fl-uptime');
          bot.appendChild(document.createTextNode(F._('运行') + ' '));
          appendUptime(bot, s.uptime);
        }
        break;
      }
      case 'clients':
        /* Online device count is a healthy live state -> secondary capsule. */
        cat = F._('设备在线'); badge = F._('● 在线'); badgeTone = 'live';
        main = F.valueMarkup(F.el('span', 'kpi-d-main'), F.fmt(F._('%d 台设备在线'), cl.total), 'display');
        bot.textContent = F.fmt(F._('%d 台有线 · %d 台无线'), cl.lan, cl.wifi);
        extra = deviceCounts(cl);
        /* Detailed card keeps its own top row; band badges appended there. */
        if (F.wireless(s)) detailBandBadges = bandBadges(s);
        break;
      case 'rx':
        cat = F._('实时下载');
        main = F.valueMarkup(F.el('span', 'kpi-d-main rx'), F.rate(s.rx), 'display');
        extra = F.sparkline((s.traffic && s.traffic.rx || []).slice(-28), 'var(--theme-primary)', { width: 96, height: 32, area: true });
        bot.textContent = F.fmt(F._('峰值: %s'), F.rate(s.traffic && s.traffic.peakRx));
        break;
      case 'tx':
        cat = F._('实时上传');
        main = F.valueMarkup(F.el('span', 'kpi-d-main tx'), F.rate(s.tx), 'display');
        extra = F.sparkline((s.traffic && s.traffic.tx || []).slice(-28), 'var(--theme-secondary)', { width: 96, height: 32, area: true });
        bot.textContent = F.fmt(F._('峰值: %s'), F.rate(s.traffic && s.traffic.peakTx));
        break;
      case 'conns': {
        const pct = s.conns / (s.connsMax || 1) * 100;
        cat = F._('连接数');
        main = F.valueMarkup(F.el('span', 'kpi-d-main mono conns-value'), `${F.num(s.conns)} / ${F.num(s.connsMax)}`, 'mono');
        bot.textContent = F.fmt(F._('负载: %s%'), pct.toFixed(1));
        /* Mini Ring is the single progress indicator — no duplicate bar below. */
        extra = miniRing(pct, ringColor(pct, 60, 80));
        break;
      }
      case 'temp': {
        /* v3.9.155 — no thermal sensor => promote CPU load to the hero metric. */
        const cpuText = hw.cpu != null ? hw.cpu + '%' : '—';
        if (hasTemp(s)) {
          /* Live thermal reading -> secondary-tinted capsule, same as online. */
          cat = F._('CPU 温度'); badge = F._('实时'); badgeTone = 'live';
          main = F.valueMarkup(F.el('span', 'kpi-d-main'), tempVal(s), 'display');
        } else {
          cat = F._('CPU 负载'); badge = F._('无传感器');
          main = F.valueMarkup(F.el('span', 'kpi-d-main'), cpuText, 'display');
        }
        bot.textContent = F.fmt(F._('CPU 负载: %s · %d 核'), cpuText, F.cpuCores(s));
        if (hasTemp(s)) {
          /* Fixed 0–100 °C linear scale: 52 °C is 52% of the ring, matching the
             system-load temperature bar (tempPct = min(100, temp)).  Centre
             shows rounded degrees; the tooltip names the full scale so the arc
             is never mistaken for a share of the warning threshold.  Colour
             uses the unified ring thresholds: <60 green, 60–75 amber, >75 red. */
          const tv = Number(hw.temp);
          const ratio = Math.min(Math.max(tv, 0), 100);
          extra = miniRing(ratio, ringColor(tv, 60, 75), Math.round(tv) + '°',
            F.fmt(F._('CPU 温度量程 0-100°C（当前 %d°C）'), Math.round(tv)));
        } else {
          const cpuPct = Number(hw.cpu) || 0;
          extra = miniRing(cpuPct, ringColor(cpuPct, 60, 80));
        }
        break;
      }
      case 'mem': {
        const m = memParts(s);
        /* Live memory usage -> secondary-tinted capsule, same as online. */
        cat = F._('内存占用'); badge = `${m.pct.toFixed(1)}%`; badgeTone = 'live';
        main = F.valueMarkup(F.el('span', 'kpi-d-main mono mem-value'), `${m.used} / ${m.total}`, 'mono');
        bot.textContent = F.fmt(F._('可用: %s'), m.free);
        extra = miniRing(m.pct, ringColor(m.pct, 60, 80));
        break;
      }
      case 'netinfo':
      case 'wan':
        cat = F._('WAN 信息'); badge = `${wan.proto}`; badgeTone = 'live';
        /* Privacy mode: redact the WAN IP and gateway, keep the label/proto
           legible. Full values stay in title for hover/copy. */
        main = F.el('span', 'kpi-d-main mono sm fl-private', wan.ip || '—');
        main.title = wan.ip || '';
        bot.appendChild(fmtPrivate(F._('网关: %s · IPv6 已就绪'), [wan.gateway], [0]));
        bot.title = wan.gateway || '';
        break;
      case 'nat': {
        const nv = natCard(wan, s);
        cat = F._('NAT 类型');
        main = F.el('span', 'kpi-d-main sm ' + nv.grade, nv.hero);
        /* Right-hand status capsule balances the hero and carries the verdict
           without repeating the type word shown in the headline. */
        extra = F.el('span', 'kpi-d-badge kpi-d-nat-badge badge-' + nv.tone, nv.badge);
        bot.textContent = nv.foot;
        break;
      }
      case 'load': {
        const g = loadGrade(s);
        /* Capsule text + tone and the hero ink share one severity tier. */
        cat = F._('系统负载');
        badge = loadStateLabel(s);
        badgeTone = g.cls === 'good' ? 'live' : g.cls;
        main = F.valueMarkup(F.el('span', 'kpi-d-main load-' + g.cls), g.v.toFixed(2), 'display');
        bot.textContent = loadSubLine(s);
        /* No mini ring: load1 / cores is a 0..1+ saturation ratio, not a
           percentage of a fixed capacity, so an arc would read as a false
           "13% used" beside 0.26.  The subtitle carries the core count. */
        break;
      }
      default:
        cat = id.toUpperCase(); main = F.el('span', 'kpi-d-main mono', '—'); bot.textContent = '—';
    }

    /* Category label carries the inline prefix icon.  The row itself stays
       the same height because the 14px glyph is smaller than the label's
       line box; flex-shrink:0 keeps the text ellipsis intact. */
    const catWrap = F.el('span', 'kpi-d-cat');
    F.add(catWrap, [kpiIco(id), F.el('span', 'kpi-d-cat-text', cat)]);
    top.appendChild(catWrap);
    if (badge) top.appendChild(F.el('span', 'kpi-d-badge' + (badgeTone ? ' badge-' + badgeTone : ''), badge));
    if (detailBandBadges) top.appendChild(detailBandBadges);
    mid.appendChild(main);
    if (extra) mid.appendChild(extra);
    F.add(card, [top, mid, bot]);
    if (tail) card.appendChild(tail);
  }

  function updateCard(card, id, s, style) {
    /* The card element itself survives every tick; only its children change.
       That keeps :hover, the transform transition and the pointer target
       stable while the numbers refresh. */
    card.textContent = '';
    const cls = 'fl-status-card kpi-card-' + style;
    if (card.className !== cls) card.className = cls;
    if (card.dataset.id !== id) card.dataset.id = id;
    if (style === 'compact') buildCompact(card, id, s);
    else buildDetailed(card, id, s);
    return card;
  }

  /* Split visible cards in saved order into independent rows of at most five.
     Ten -> 5+5; cancelling cards from the back yields 5+4, 5+3, 5+2, 5+1,
     so the bottom row always has a real count that its own Flex row expands
     to fill edge-to-edge.  Five or fewer cards stay on a single full-width
     row.  --cols is published per row as a layout hint for diagnostics. */
  function splitRows(n) {
    if (n <= 0) return { top: 0, bottom: 0, single: true };
    if (n <= 5) return { top: n, bottom: 0, single: true };
    const top = Math.min(5, n);
    return { top: top, bottom: n - top, single: false };
  }

  function render() {
    if (!stripEl) return;
    const mobile = window.innerWidth <= 768;
    /* Phones always use the compact two-line cards and show only the first
       four enabled cards in a tidy 2×2 grid.  The user's saved style/visibility
       order stays intact in storage — we only cap it for the small viewport,
       so rotating / resizing back to desktop restores the full strip. */
    const s = F.snapshot(), c = cfg();
    const style = mobile ? 'compact' : readStyle();
    const enabled = c.order.filter(id => c.on[id] !== false);
    const visible = mobile ? enabled.slice(0, 4) : enabled.slice(0, 10);
    const plan = splitRows(visible.length);
    const topIds = visible.slice(0, plan.top);
    const bottomIds = plan.bottom ? visible.slice(plan.top) : [];
    const layoutKey = mobile + '|' + style + '|' + visible.join(',');

    stripEl.dataset.cardStyle = style;
    stripEl.dataset.kpiMode = style;
    stripEl.dataset.rows = plan.single ? '1' : '2';
    /* Mirror the mode onto the content canvas so the >=1640px detailed-mode
       max-width rule can stay CSS-only without :has().  Some LuCI views wrap
       the strip in an extra div, so walk up to the actual canvas as well. */
    if (stripEl.parentElement) stripEl.parentElement.dataset.kpiMode = style;
    const canvas = stripEl.closest('.fl-content.main-content');
    if (canvas) canvas.dataset.kpiMode = style;

    if (style === 'aggregate' && F.Aggregate) {
      rowTop.textContent = '';
      rowBottom.textContent = '';
      rowTop.style.display = 'none';
      rowBottom.style.display = 'none';
      /* Force the classic row lists to be re-attached when switching back. */
      cardLayoutKey = '';
      F.Aggregate.render(stripEl, s, c);
      return;
    }
    if (F.Aggregate) F.Aggregate.hide();
    /* Clear any inline display left by the aggregate branch so CSS owns row
       visibility: [data-rows="2"] shows the second Flex row, otherwise hides. */
    rowTop.style.display = '';
    rowBottom.style.display = '';

    visible.forEach(id => {
      if (!cardNodes[id]) cardNodes[id] = F.el('div');
      updateCard(cardNodes[id], id, s, style);
    });

    /* Only touch the row child lists when the user actually changes card
       density, visibility or order.  A plain data refresh leaves the exact
       same DOM in place, so a hovered card never restarts its animation. */
    if (layoutKey !== cardLayoutKey) {
      rowTop.textContent = '';
      rowTop.style.setProperty('--cols', String(Math.max(1, topIds.length)));
      topIds.forEach(id => rowTop.appendChild(cardNodes[id]));

      rowBottom.textContent = '';
      rowBottom.style.setProperty('--cols', String(Math.max(1, bottomIds.length)));
      bottomIds.forEach(id => rowBottom.appendChild(cardNodes[id]));
      cardLayoutKey = layoutKey;
    }
  }
  F.renderTop = render;

  /* Kept as a no-op so external callers (drawer open) remain safe. */
  F.closeCardsPanel = function () {};

  F.initTopbar = function (mount) {
    stripEl = F.el('div', 'fl-status-strip kpi-strip');
    stripEl.dataset.cardStyle = readStyle();
    stripEl.dataset.kpiMode = readStyle();
    rowTop = F.el('div', 'kpi-row kpi-row-top');
    rowBottom = F.el('div', 'kpi-row kpi-row-bottom');
    F.add(stripEl, [rowTop, rowBottom]);
    mount.appendChild(stripEl);
    render();
    document.addEventListener('flux:tick', render);
    /* Health flips (online <-> reconnecting) repaint the first card without
       waiting for the next data tick, so the amber state appears on the very
       second consecutive failure and clears the instant a probe succeeds. */
    document.addEventListener('flux:health', render);
  };

  /* Shared render primitives for the aggregate template (05b-aggregate.js).
     Both templates read the exact same F.snapshot() / F.Cards.get() data —
     no second data request or separate telemetry pipeline. */
  F.KpiUtil = {
    clientCounts, bandBadges, hasTemp, tempVal, memParts, fmtMB,
    loadParts, loadGrade, loadStateLabel, loadSubLine, natCard,
    natType, natGrade, kpiIco, KPI_CAT, miniRing, ringLabel,
    ringColor, miniHeartbeat, deviceCounts, fmtPrivate, okHealthNode,
    uptimeLine, progress
  };
})(window.Flux);


/* ---- 05b-aggregate.js ---- */
/* luci-theme-flux — aggregate KPI template (third card style).
   ------------------------------------------------------------
   Reads the exact same F.snapshot() and F.Cards.get() state as compact and
   detailed; there is no separate data request.  Row 1 pairs one enlarged
   live-traffic hero card (download + upload, each on its own sparkline scale)
   with the four core cards; Row 2 is a single-line status band.  Visibility
   checkboxes map onto the aggregate slots.  Only the skeleton is rebuilt when
   visibility or layout changes; every 1s tick patches text nodes, ring arcs
   and sparkline paths in place so the status band never flickers.

   Each core card has an upper half (category / hero / caption) and a lower
   secondary zone separated by a hairline.  All four separators align because
   the upper rows are fixed-height CSS grid tracks.  Both mini trend charts
   patch only their SVG `d` and `stroke` attributes on each tick — no DOM
   rebuild and no card repaint. */
(function (F) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const VIS_IDS = ['rx', 'tx', 'conns', 'online', 'clients', 'temp', 'mem', 'nat', 'wan', 'load'];
  let layout = null, refs = null, layoutKey = '';
  /* Fallback queues for firmwares whose CGI omits the 15-minute histories. */
  const latHistory = [];
  const tempHistory = [];
  const TEMP_LO = 20, TEMP_HI = 90, TEMP_WARN = 70, TEMP_ALERT = 85;
  /* The 85 °C guide stays a quiet neutral grey until the live reading reaches
     a threshold; only then does the dashed line and its caption take colour. */
  const GUIDE_TONES = {
    idle: 'var(--offline-ink)',
    warn: 'var(--flux-warning)',
    alert: 'var(--flux-danger)'
  };
  /* Layered half-sync palette: charts/rings follow the live theme accents,
     while health dots and threshold escalations keep their fixed semantics. */
  const ACCENT_PRIMARY = 'var(--theme-primary)';
  const ACCENT_SECONDARY = 'var(--theme-secondary)';
  const WARN = 'var(--flux-warning)';
  const DANGER = 'var(--flux-danger)';
  function levelColor(pct, warnAt, alertAt) {
    return pct >= alertAt ? DANGER : pct >= warnAt ? WARN : ACCENT_PRIMARY;
  }

  function on(c, id) { return c && c.on[id] !== false; }
  function keyOf(c) { return VIS_IDS.map(id => on(c, id) ? '1' : '0').join(''); }
  function svg(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(k => n.setAttribute(k, String(attrs[k])));
    return n;
  }
  function setText(el, txt) {
    const s = txt == null ? '' : String(txt);
    if (el && el.textContent !== s) el.textContent = s;
  }
  function dot(color, label) {
    const sp = F.el('span', 'fl-agg-legend-item');
    sp.appendChild(F.el('i', 'fl-agg-legend-dot')).style.background = color;
    sp.appendChild(document.createTextNode(label));
    return sp;
  }
  /* Split F.rate() into a large numeric core and a small unit so the traffic
     hero never truncates "47.7 Mbps" inside its column. */
  function rateBox() {
    const box = F.el('div', 'fl-agg-metric-val');
    const num = F.el('span', 'fl-num');
    const unit = F.el('span', 'fl-unit');
    F.add(box, [num, unit]);
    return { box, num, unit };
  }
  function patchRate(ref, bps) {
    const t = F.rate(bps);
    const m = /^(.*?)\s+(bps|Kbps|Mbps|Gbps)$/.exec(t);
    setText(ref.num, m ? m[1] : t);
    setText(ref.unit, m ? ' ' + m[2] : '');
  }

  /* ---- in-place patchable sparklines ---------------------------------- */
  /* Traffic hero: filled area + line, self-scaled to its visible window. */
  function makeSpark(color, w, h, cls) {
    const root = svg('svg', {
      viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none',
      class: cls || 'fl-agg-spark', 'aria-hidden': 'true'
    });
    const area = svg('path', { fill: color, 'fill-opacity': '.12', stroke: 'none' });
    const line = svg('path', {
      fill: 'none', stroke: color, 'stroke-width': '1.8',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    });
    root.appendChild(area); root.appendChild(line);
    return { root, area, line, w, h, color };
  }
  function patchSpark(ref, values) {
    const N = 24, w = ref.w, h = ref.h, pad = 2;
    const arr = (values || []).slice(-N);
    /* Same Mbps samples as the main chart, but self-scaled to the visible
       window.  Dividing Mbps by a Kbps peak used to squash every point to
       <0.1% of the height, turning both sparklines into flat placeholder lines. */
    const lo = arr.length ? Math.min.apply(null, arr) : 0;
    const hi = Math.max.apply(null, arr.concat([lo]));
    const span = Math.max(0.05, (hi - lo) * 1.25);
    const pts = arr.map((v, i) => [
      arr.length === 1 ? w / 2 : (i / (N - 1)) * w,
      h - pad - Math.max(0, Math.min(1, (Number(v) - lo) / span)) * (h - pad * 2)
    ]);
    let d = '';
    if (pts.length === 1) {
      d = `M0 ${pts[0][1].toFixed(1)}L${w} ${pts[0][1].toFixed(1)}`;
    } else if (pts.length > 1) {
      d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i], mx = (p[0] + q[0]) / 2;
        d += ` C${mx.toFixed(1)} ${p[1].toFixed(1)},${mx.toFixed(1)} ${q[1].toFixed(1)},${q[0].toFixed(1)} ${q[1].toFixed(1)}`;
      }
    }
    ref.line.setAttribute('d', d);
    ref.area.setAttribute('d', d ? `${d}L${w} ${h}L0 ${h}Z` : '');
  }
  /* Secondary trend line: full-width spreading for short histories, optional
     area fill, data-driven y domain (or explicit 0..90 scale), status-colour
     stroke.  Ticks only patch d + stroke/fill — never rebuild the SVG. */
  function makeTrend(color, w, h, opts) {
    const o = opts || {};
    const root = svg('svg', {
      viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none',
      class: 'fl-agg-spark fl-agg-extra-spark', 'aria-hidden': 'true'
    });
    const area = o.area ? svg('path', { fill: color, 'fill-opacity': '.16', stroke: 'none' }) : null;
    const line = svg('path', {
      fill: 'none', stroke: color, 'stroke-width': o.width || '2',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    });
    if (area) root.appendChild(area);
    root.appendChild(line);
    return { root, area, line, w, h };
  }
  function patchTrend(ref, values, lo, hi, color) {
    const arr = (values || []).slice(-30).map(Number).filter(v => isFinite(v));
    const w = ref.w, h = ref.h, pad = 3, xMax = w - (ref.padX || 0);
    /* When lo/hi are omitted the domain auto-fits the visible 15-min window:
       a small ±18% margin keeps real ripple visible without flat-lining on
       the card bottom, and a completely constant series sits mid-height. */
    let minV = lo, maxV = hi;
    if (minV == null || maxV == null) {
      if (!arr.length) { ref.line.setAttribute('d', ''); if (ref.area) ref.area.setAttribute('d', ''); return; }
      const dataLo = Math.min.apply(null, arr), dataHi = Math.max.apply(null, arr);
      if (dataHi - dataLo < 0.001) {
        const half = Math.max(0.2, Math.abs(dataLo) * 0.12);
        minV = dataLo - half; maxV = dataHi + half;
      } else {
        const margin = (dataHi - dataLo) * 0.18;
        minV = dataLo - margin; maxV = dataHi + margin;
      }
    }
    const span = Math.max(0.0001, maxV - minV);
    const yOf = v => h - pad - Math.max(0, Math.min(1, (v - minV) / span)) * (h - pad * 2);
    let d = '';
    if (arr.length === 1) {
      const y = yOf(arr[0]).toFixed(1);
      d = `M0 ${y}L${xMax} ${y}`;
    } else if (arr.length > 1) {
      d = `M0 ${yOf(arr[0]).toFixed(1)}`;
      for (let i = 1; i < arr.length; i++) {
        const px = (i - 1) / (arr.length - 1) * xMax, x = i / (arr.length - 1) * xMax;
        const mx = (px + x) / 2, py = yOf(arr[i - 1]), y = yOf(arr[i]);
        d += ` C${mx.toFixed(1)} ${py.toFixed(1)},${mx.toFixed(1)} ${y.toFixed(1)},${x.toFixed(1)} ${y.toFixed(1)}`;
      }
    }
    ref.line.setAttribute('d', d);
    if (color) ref.line.setAttribute('stroke', color);
    if (ref.area) {
      ref.area.setAttribute('d', d ? `${d}L${w} ${h}L0 ${h}Z` : '');
      if (color) ref.area.setAttribute('fill', color);
    }
  }
  /* Temperature trend uses a fixed 20–90 °C domain (so the 85 °C dashed guide
     stays aligned and small thermal drift is visible), a thicker line + area
     fill, a single alert guide, and an HTML current-point dot overlaid on the
     curve end so it stays a true circle despite preserveAspectRatio="none".
     The 70 °C threshold is expressed by the curve / dot colour instead. */
  function makeTempTrend(w, h) {
    const ref = makeTrend(ACCENT_PRIMARY, w, h, { area: true, width: '2.6' });
    ref.root.classList.add('fl-agg-temp-spark');
    ref.padX = 5; /* leave room for the live dot without clipping */
    const yOf = v => h - 2 - Math.max(0, Math.min(1, (v - TEMP_LO) / (TEMP_HI - TEMP_LO))) * (h - 4);
    const guide = (v, color, label) => {
      const y = yOf(v).toFixed(1);
      const ln = svg('line', {
        x1: 0, x2: w, y1: y, y2: y,
        stroke: color, 'stroke-width': '1.2',
        'stroke-dasharray': '3 2.5', 'stroke-opacity': '.85'
      });
      const t = svg('title', {}); t.textContent = label; ln.appendChild(t);
      ref.root.insertBefore(ln, ref.line);
      return ln;
    };
    ref.alertLine = guide(TEMP_ALERT, GUIDE_TONES.idle, F.fmt(F._('%d° 告警'), TEMP_ALERT));
    ref.lo = TEMP_LO; ref.hi = TEMP_HI; ref.yOf = yOf;
    const plot = F.el('div', 'fl-agg-temp-plot');
    const dot = F.el('i', 'fl-agg-temp-dot');
    dot.style.left = ((w - ref.padX) / w * 100).toFixed(2) + '%';
    dot.hidden = true;
    F.add(plot, [ref.root, dot]);
    ref.plot = plot; ref.dot = dot;
    return ref;
  }
  /* Same naming chain as the client list: alias > DHCP/reported hostname >
     Docker label > MAC.  Used only for the busiest-device caption. */
  function clientDisplayName(c) {
    const P = F.Profiles;
    if (P && P.primaryName) {
      const n = P.primaryName(c);
      if (n && !(P.isMacLike ? P.isMacLike(n) : /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(String(n).trim()))) return n;
    }
    const alias = String(c.name || '').trim();
    if (alias && alias !== '*' && !(P && P.isMacLike && P.isMacLike(alias))) return alias;
    const host = P && P.reportedHostname ? P.reportedHostname(c) : String(c.hostname || '').trim();
    if (host && host !== '*' && !(P && P.isMacLike && P.isMacLike(host))) return host;
    return String(c.mac || alias || '');
  }
  /* patch an existing miniRing's arc + centre label without recreating SVG */
  function patchRing(svgEl, pct, color, label) {
    if (!svgEl) return;
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    const C = 2 * Math.PI * 14;
    const arc = svgEl.querySelector('.kpi-ring-arc');
    const txt = svgEl.querySelector('.kpi-ring-txt');
    if (arc) {
      arc.setAttribute('stroke-dasharray', (C * p / 100).toFixed(2) + ' ' + C.toFixed(2));
      if (color) arc.setAttribute('stroke', color);
    }
    if (txt) setText(txt, label);
  }

  /* ---- skeleton (only on visibility / layout change) ----------------- */
  function build(stripEl, c) {
    const U = F.KpiUtil;
    const layoutEl = F.el('div', 'fl-agg-layout');
    const row1 = F.el('div', 'fl-agg-main-row');
    const band = F.el('div', 'fl-agg-status-band');
    const r = { slots: {}, band: {} };

    /* Row 1 left: enlarged live-traffic hero — download + upload only.
       Connection count lives in the status band so neither rate column is
       squeezed and every number stays complete. */
    if (on(c, 'rx') || on(c, 'tx')) {
      const hero = F.el('div', 'fl-agg-card fl-agg-traffic');
      const head = F.el('div', 'fl-agg-card-head');
      const title = F.el('span', 'fl-agg-card-title');
      title.appendChild(U.kpiIco('rx'));
      title.appendChild(document.createTextNode(F._('实时流量')));
      const headRight = F.el('span', 'fl-agg-traffic-head-right');
      const legend = F.el('span', 'fl-agg-legend');
      if (on(c, 'rx')) legend.appendChild(dot('var(--rate-rx)', F._('下载')));
      if (on(c, 'tx')) legend.appendChild(dot('var(--rate-tx)', F._('上传')));
      const live = F.el('span', 'fl-agg-live-pill');
      live.appendChild(F.el('i', 'fl-dot'));
      live.appendChild(document.createTextNode(F._('实时刷新 · 1 秒')));
      F.add(headRight, [legend, live]);
      F.add(head, [title, headRight]);
      hero.appendChild(head);

      const grid = F.el('div', 'fl-agg-traffic-grid');
      grid.style.setProperty('--agg-cols', String((on(c, 'rx') ? 1 : 0) + (on(c, 'tx') ? 1 : 0)));
      if (on(c, 'rx')) {
        const b = F.el('div', 'fl-agg-metric');
        const l = F.el('div', 'fl-agg-metric-lab');
        l.appendChild(F.icon('down', 'fl-agg-metric-ico rx'));
        l.appendChild(document.createTextNode(F._('下载')));
        const v = rateBox();
        v.box.classList.add('rx');
        const sp = makeSpark('var(--rate-rx)', 160, 34);
        const foot = F.el('div', 'fl-agg-metric-foot');
        F.add(b, [l, v.box, sp.root, foot]);
        grid.appendChild(b);
        r.slots.rx = { val: v, foot, spark: sp };
      }
      if (on(c, 'tx')) {
        const b = F.el('div', 'fl-agg-metric');
        const l = F.el('div', 'fl-agg-metric-lab');
        l.appendChild(F.icon('up', 'fl-agg-metric-ico tx'));
        l.appendChild(document.createTextNode(F._('上传')));
        const v = rateBox();
        v.box.classList.add('tx');
        const sp = makeSpark('var(--rate-tx)', 160, 34);
        const foot = F.el('div', 'fl-agg-metric-foot');
        F.add(b, [l, v.box, sp.root, foot]);
        grid.appendChild(b);
        r.slots.tx = { val: v, foot, spark: sp };
      }
      hero.appendChild(grid);
      row1.appendChild(hero);
    }

    /* Row 1 right: 4 equal-height core cards.  Upper half = category / hero
       / caption; lower half = aligned secondary info separated by a hairline. */
    const coreIds = ['online', 'clients', 'temp', 'mem'];
    coreIds.forEach(id => {
      if (!on(c, id)) return;
      const card = F.el('div', 'fl-agg-card fl-agg-core kpi-card-detailed');
      card.dataset.id = id;
      const top = F.el('div', 'kpi-d-top');
      const catWrap = F.el('span', 'kpi-d-cat');
      F.add(catWrap, [U.kpiIco(id), F.el('span', 'kpi-d-cat-text', F._(U.KPI_CAT[id]))]);
      top.appendChild(catWrap);
      const mid = F.el('div', 'fl-agg-core-mid');
      const val = F.el('div', 'kpi-d-main');
      mid.appendChild(val);
      const bot = F.el('div', 'kpi-d-bottom fl-agg-core-upper');
      const extra = F.el('div', 'fl-agg-core-extra');
      const slot = { card, val, bot, extra };

      if (id === 'online') {
        /* Upper: run uptime.  Lower: 15-min real gateway-latency trend +
           current latency / WAN reconnect count. */
        slot.sub = F.el('div', 'fl-agg-core-sub fl-agg-online-sub');
        bot.appendChild(slot.sub);
        const head = F.el('div', 'fl-agg-extra-head');
        slot.latLab = F.el('span', 'fl-agg-extra-lab', F._('网关延迟'));
        slot.latTxt = F.el('span', 'fl-agg-extra-val mono');
        F.add(head, [slot.latLab, slot.latTxt]);
        slot.latSpark = makeTrend(ACCENT_SECONDARY, 100, 20);
        slot.latCaption = F.el('div', 'fl-agg-extra-cap');
        F.add(extra, [head, slot.latSpark.root, slot.latCaption]);
      } else if (id === 'clients') {
        /* Upper: wired/wireless counts.  Lower: proportion bar (primary =
           wired, secondary = wireless) + today's total + busiest device. */
        const counts = F.el('div', 'fl-agg-devtxt');
        slot.wiredTxt = F.el('span', 'mono');
        slot.wifiTxt = F.el('span', 'mono');
        F.add(counts, [
          F.el('span', '', F._('有线') + ' '), slot.wiredTxt,
          F.el('span', 'fl-agg-devtxt-dot', ' · '),
          F.el('span', '', F._('无线') + ' '), slot.wifiTxt
        ]);
        slot.counts = counts;
        bot.appendChild(counts);
        const bar = F.el('div', 'fl-agg-mix-bar');
        slot.wiredBar = F.el('i', 'fl-agg-mix-wired');
        slot.wifiBar = F.el('i', 'fl-agg-mix-wifi');
        F.add(bar, [slot.wiredBar, slot.wifiBar]);
        const todayLine = F.el('div', 'fl-agg-extra-head');
        slot.todayLab = F.el('span', 'fl-agg-extra-lab', F._('今日合计'));
        slot.today = F.el('span', 'fl-agg-extra-val mono');
        F.add(todayLine, [slot.todayLab, slot.today]);
        const topLine = F.el('div', 'fl-agg-top-dev');
        slot.topDevLab = F.el('span', 'fl-agg-top-lab', F._('最活跃') + '：');
        slot.topDevName = F.el('span', 'fl-agg-top-name');
        slot.topDevVal = F.el('span', 'fl-agg-top-val mono');
        F.add(topLine, [slot.topDevLab, slot.topDevName, slot.topDevVal]);
        F.add(extra, [bar, todayLine, topLine]);
      } else if (id === 'temp') {
        slot.ring = U.miniRing(0, ACCENT_PRIMARY, '—');
        mid.appendChild(slot.ring);
        slot.sub = F.el('div', 'fl-agg-core-sub');
        /* Compact "负载" caption sits in the existing 22px caption row right
           below the ring — zero extra height, unambiguous ring semantics. */
        slot.ringCap = F.el('span', 'fl-agg-ring-cap', F._('负载'));
        F.add(bot, [slot.sub, slot.ringCap]);
        /* Lower: 20–90 °C 15-min real thermal trend + live dot, single 85 °C
           alert guide and real min–max caption (no fabricated samples). */
        slot.tempSpark = makeTempTrend(100, 40);
        const foot = F.el('div', 'fl-agg-temp-foot');
        slot.tempRange = F.el('span', 'fl-agg-temp-range mono');
        slot.tempWin = F.el('i', 'fl-agg-temp-win', F._('近 15 分钟'));
        slot.tempMM = F.el('span', '', '');
        F.add(slot.tempRange, [slot.tempWin, document.createTextNode(' '), slot.tempMM]);
        slot.tempRange.hidden = true;
        const a = F.el('span', 'fl-agg-thr fl-agg-thr-alert', F.fmt(F._('%d° 告警'), TEMP_ALERT));
        F.add(foot, [slot.tempRange, a]);
        slot.tempCap = foot;
        slot.noSensor = F.el('div', 'fl-agg-extra-cap', F._('无温度传感器'));
        slot.noSensor.hidden = true;
        F.add(extra, [slot.tempSpark.plot, foot, slot.noSensor]);
      } else if (id === 'mem') {
        slot.ring = U.miniRing(0, ACCENT_PRIMARY, '0%');
        mid.appendChild(slot.ring);
        slot.sub = F.el('div', 'fl-agg-core-sub');
        bot.appendChild(slot.sub);
        /* Lower: stacked bar (used / cache / remaining available) + values.
           Cache segment only appears when ubus system info exposes it. */
        const stack = F.el('div', 'fl-agg-stack');
        slot.usedBar = F.el('i', 'fl-agg-stack-used');
        slot.cacheBar = F.el('i', 'fl-agg-stack-cache');
        F.add(stack, [slot.usedBar, slot.cacheBar]);
        const cap = F.el('div', 'fl-agg-stack-cap');
        slot.usedTxt = F.el('span', 'fl-agg-stack-kv mono');
        slot.cacheTxt = F.el('span', 'fl-agg-stack-kv mono');
        F.add(cap, [slot.usedTxt, slot.cacheTxt]);
        const note = F.el('div', 'fl-agg-extra-cap', F._('已用 + 缓存，其余可用'));
        F.add(extra, [stack, cap, note]);
      }
      F.add(card, [top, mid, bot, extra]);
      row1.appendChild(card);
      r.slots[id] = slot;
    });
    layoutEl.appendChild(row1);

    /* Row 2: single-line status band — six balanced, page-unique segments:
       NAT / connections / today / load / disk / firmware+kernel. */
    function seg(id, title, iconId) {
      const el = F.el('div', 'fl-agg-seg');
      el.dataset.id = id;
      const row = F.el('div', 'fl-agg-seg-row');
      const lab = F.el('span', 'fl-agg-seg-lab');
      lab.appendChild(U.kpiIco(iconId || id));
      lab.appendChild(F.el('span', 'fl-agg-seg-title', title));
      const val = F.el('span', 'fl-agg-seg-val');
      const txt = F.el('span', 'fl-agg-seg-txt');
      val.appendChild(txt);
      F.add(row, [lab, val]);
      el.appendChild(row);
      band.appendChild(el);
      r.band[id] = { el, row, val, txt };
      return r.band[id];
    }
    if (on(c, 'nat')) {
      const x = seg('nat', F._('NAT'), 'nat');
      x.badge = F.el('span', 'kpi-d-badge fl-agg-seg-badge');
      x.val.appendChild(x.badge);
    }
    /* Compact status-band labels have their own short i18n keys: English
       shows "Conn." / "Today" / "Load" so the single-line band has room
       for large values, while zh_Hans.po maps them back to full Chinese. */
    if (on(c, 'conns')) seg('conns', F._('Conn.'), 'network');
    if (on(c, 'clients')) {
      const x = seg('today', F._('今日流量合计'), 'today');
      x.txt.className = 'fl-agg-seg-txt mono fl-agg-today';
      x.rx = F.el('span', 'fl-agg-today-rx fl-agg-today-part');
      F.add(x.rx, [F.el('span', 'fl-agg-today-arrow', '↓'), x.rxVal = F.el('span', 'fl-agg-today-val')]);
      x.sep = F.el('span', 'fl-agg-today-sep', '·');
      x.tx = F.el('span', 'fl-agg-today-tx fl-agg-today-part');
      F.add(x.tx, [F.el('span', 'fl-agg-today-arrow', '↑'), x.txVal = F.el('span', 'fl-agg-today-val')]);
      F.add(x.txt, [x.rx, x.sep, x.tx]);
    }
    if (on(c, 'load')) seg('load', F._('Load'), 'load');
    /* Two unique system metrics replacing the duplicated WAN / IPv6 segments. */
    seg('disk', F._('磁盘'), 'disk');
    seg('fw', F._('固件'), 'fw');
    /* Standalone hairline items let space-between center each divider in
       the gap between adjacent content-sized segments. */
    const bandSegs = Array.prototype.slice.call(band.querySelectorAll('.fl-agg-seg'));
    for (let i = 1; i < bandSegs.length; i++) {
      band.insertBefore(F.el('i', 'fl-agg-sep'), bandSegs[i]);
    }
    layoutEl.appendChild(band);

    layout = layoutEl;
    refs = r;
    stripEl.appendChild(layoutEl);
    layoutKey = keyOf(c);
    return layoutEl;
  }

  /* ---- 60s sliding window for the "1 分钟均值" footer ------------------
   * Reuses the same real-time sample stream that feeds the traffic hero's
   * mini waveforms (s.traffic.rx / s.traffic.tx in Mbps, fed from s.rx / s.tx
   * once per poll by 02b-live.js).  Wall-clock stamps keep the window exact
   * at 1s / 2s / 5s refresh cadences; only samples from the last 60 seconds
   * are averaged, startup uses the samples already collected, and with no
   * samples at all the footer renders "--".  No backend API or new dependency. */
  const AVG_WINDOW_MS = 60000;
  let avgQueue = [];   // [{ t, rx, tx }] in bps, oldest -> newest

  function minuteAvg(s, rxArr, txArr, now) {
    if (!avgQueue.length) {
      const n = Math.min(rxArr.length, txArr.length);
      const gap = (F.Settings && F.Settings.refreshMs) ? F.Settings.refreshMs() : 1000;
      for (let i = 0; i < n; i++) {
        const rx = rxArr[i] == null ? NaN : Number(rxArr[i]) * 1048576;
        const tx = txArr[i] == null ? NaN : Number(txArr[i]) * 1048576;
        if (isFinite(rx) && isFinite(tx))
          avgQueue.push({ t: now - (n - 1 - i) * gap, rx: rx, tx: tx });
      }
    }
    const last = avgQueue[avgQueue.length - 1];
    const rx = s.rx == null ? NaN : Number(s.rx);
    const tx = s.tx == null ? NaN : Number(s.tx);
    if (isFinite(rx) && isFinite(tx)) {
      if (last && now === last.t) { last.rx = rx; last.tx = tx; }
      else if (!last || now > last.t || last.rx !== rx || last.tx !== tx)
        avgQueue.push({ t: now, rx: rx, tx: tx });
    }
    const cut = now - AVG_WINDOW_MS;
    while (avgQueue.length && avgQueue[0].t < cut) avgQueue.shift();
    if (!avgQueue.length) return null;
    let sumRx = 0, sumTx = 0;
    for (let i = 0; i < avgQueue.length; i++) {
      sumRx += avgQueue[i].rx; sumTx += avgQueue[i].tx;
    }
    return { rx: sumRx / avgQueue.length, tx: sumTx / avgQueue.length };
  }

  /* ---- 1s incremental patch ----------------------------------------- */
  function update(s, c) {
    const U = F.KpiUtil;
    const wan = s.wan || {}, cl = U.clientCounts(s), hw = s.hw || {}, cores = F.cpuCores(s);
    const traffic = s.traffic || {};
    const down = !!(F.Health && !F.Health.online);
    const rxArr = traffic.rx || [], txArr = traffic.tx || [];
    const avg = minuteAvg(s, rxArr, txArr, Date.now());
    /* traffic hero — each sparkline reuses the exact main-chart Mbps series
       and self-scales to the visible 24-sample window.  Footers show the
       60-second mean so peaks remain unique to the trend panel below. */
    if (refs.slots.rx) {
      const x = refs.slots.rx;
      patchRate(x.val, s.rx);
      setText(x.foot, F.fmt(F._('1 分钟均值 %s'), avg ? F.rate(avg.rx) : '--'));
      patchSpark(x.spark, rxArr);
    }
    if (refs.slots.tx) {
      const x = refs.slots.tx;
      patchRate(x.val, s.tx);
      setText(x.foot, F.fmt(F._('1 分钟均值 %s'), avg ? F.rate(avg.tx) : '--'));
      patchSpark(x.spark, txArr);
    }

    /* core cards */
    if (refs.slots.online) {
      const x = refs.slots.online;
      const cls = 'kpi-d-main sm ' + (down ? 'reconnecting' : 'ok');
      if (x.val.className !== cls) x.val.className = cls;
      const state = down ? 'down' : 'ok';
      if (x.val.dataset.state !== state) {
        x.val.dataset.state = state;
        x.val.textContent = '';
        x.val.appendChild(F.el('i', 'fl-dot' + (down ? ' fl-dot-warn' : '')));
        if (down) x.val.appendChild(document.createTextNode(F._('连接中断 · 正在重连...')));
        else {
          x.val.appendChild(F.el('span', 'kpi-ok-prefix fl-val-prefix', F._('在线 ·') + ' '));
          x.val.appendChild(U.okHealthNode());
        }
      }
      setText(x.sub, down ? F._('等待路由器响应') : F._('运行') + ' ' + uptimeStr(s.uptime));
      const ms = Number(wan.latency), hasLat = isFinite(ms) && ms > 0;
      setText(x.latTxt, F.fmtLatency(wan.latency));
      const rec = Math.max(0, Math.round(Number(wan.reconnects) || 0));
      setText(x.latCaption, F.fmt(F._('近 15 分钟 · WAN 重连 %d 次'), rec));
      x.latSpark.root.title = F._('近 15 分钟网关延迟');
      /* Reuse the router's real 15-minute ping samples; older CGI without the
         history array falls back to the local tick queue. */
      let hist = Array.isArray(wan.latencyHistory) ? wan.latencyHistory : null;
      if (!hist) {
        if (hasLat) { latHistory.push(ms); if (latHistory.length > 30) latHistory.shift(); }
        hist = latHistory;
      }
      const latColor = !hasLat ? DANGER
        : ms >= 150 ? DANGER : ms >= 50 ? WARN : ACCENT_SECONDARY;
      /* Auto-fit y domain to the 15-min min/max (null lo/hi) so 1–2 ms
         gateway jitter produces a visible wave instead of a bottom flatline. */
      patchTrend(x.latSpark, hist, null, null, latColor);
    }
    if (refs.slots.clients) {
      const x = refs.slots.clients;
      F.valueMarkup(x.val, F.fmt(F._('%d 台'), cl.total), 'display');
      setText(x.wiredTxt, String(cl.lan == null ? 0 : cl.lan));
      setText(x.wifiTxt, String(cl.wifi == null ? 0 : cl.wifi));
      x.counts.title = F.fmt(F._('%d 台有线 · %d 台无线'), cl.lan, cl.wifi);
      const lan = Math.max(0, Number(cl.lan) || 0), wifi = Math.max(0, Number(cl.wifi) || 0);
      const tot = lan + wifi;
      x.wiredBar.style.width = (tot ? lan / tot * 100 : 0).toFixed(2) + '%';
      x.wifiBar.style.width = (tot ? wifi / tot * 100 : 0).toFixed(2) + '%';
      const list = Array.isArray(s.clients) ? s.clients : [];
      const online = list.filter(z => z && z.online);
      /* Exact same source + formula as the status band's 今日流量合计:
         online clients' per-MAC conntrack todayRx + todayTx.  The tooltip
         names the split so a rounded total never looks like download-only. */
      let todayRx = 0, todayTx = 0, top = null;
      online.forEach(z => {
        const rx = Number(z.todayRx) || 0, tx = Number(z.todayTx) || 0;
        const v = Number(z.today) || (rx + tx);
        todayRx += rx; todayTx += tx;
        if (!top || v > top.today) top = { name: clientDisplayName(z), today: v };
      });
      const todaySum = todayRx + todayTx;
      setText(x.today, todaySum > 0 ? F.bytes(todaySum) : '—');
      const todayTip = todaySum > 0
        ? F.fmt(F._('在线终端今日合计：下行 %s + 上行 %s（与状态带同源）'),
          F.bytes(todayRx), F.bytes(todayTx))
        : F._('在线终端今日合计（与状态带同源）');
      x.today.title = todayTip;
      x.todayLab.title = todayTip;
      if (top && top.today > 0) {
        setText(x.topDevName, top.name);
        setText(x.topDevVal, F.bytes(top.today));
        x.topDevName.title = F.fmt(F._('最活跃：%s · %s'), top.name, F.bytes(top.today));
        /* A bare MAC display name carries the same privacy blur as the
           client list's MAC column; named devices stay legible. */
        const P = F.Profiles;
        const bareMac = P && P.isMacLike ? P.isMacLike(top.name)
          : /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(String(top.name || '').trim());
        x.topDevName.classList.toggle('fl-private-mac', !!bareMac);
      } else {
        setText(x.topDevName, '—');
        setText(x.topDevVal, '');
        x.topDevName.title = '';
        x.topDevName.classList.remove('fl-private-mac');
      }
    }
    if (refs.slots.temp) {
      const x = refs.slots.temp;
      const has = U.hasTemp(s), tv = Number(hw.temp);
      const level = has ? (tv < 45 ? 'opt' : tv <= 65 ? 'norm' : tv <= 75 ? 'warm' : 'hot') : 'off';
      const hot = level === 'hot';
      F.valueMarkup(x.val, has ? U.tempVal(s) : (hw.cpu != null ? hw.cpu + '%' : '—'), 'display');
      x.val.className = 'kpi-d-main' + (hot ? ' is-hot' : '');
      const bandTxt = has ? (level === 'opt' ? F._('散热良好') : level === 'norm' ? F._('温度正常')
        : level === 'warm' ? F._('温度偏高') : F._('注意散热')) : '';
      /* Keep the caption short enough to never clip "温..."; the thermal band
         stays available in the hover title together with the full load readout. */
      const shortSub = F.fmt(F._('CPU 负载: %s · %d 核'),
        hw.cpu != null ? hw.cpu + '%' : '—', cores);
      setText(x.sub, shortSub);
      x.sub.title = shortSub + (bandTxt ? ' · ' + bandTxt : '');
      /* The ring always measures CPU LOAD (not temperature), so the hero
         temperature and the ring percentage can never be conflated. */
      const cpuPct = Math.max(0, Math.min(100, Number(hw.cpu) || 0));
      const cpuRingTxt = hw.cpu != null ? Math.round(cpuPct) + '%' : '—';
      const ringTip = F.fmt(F._('CPU 负载 %s'), cpuRingTxt);
      patchRing(x.ring, cpuPct, levelColor(cpuPct, 80, 90), cpuRingTxt);
      x.ring.setAttribute('title', ringTip);
      x.ringCap.title = ringTip;
      /* Curve, gradient area and glowing end dot share the live primary accent
         in the normal band; 70–85 °C escalates to warning, >=85 °C to danger. */
      const tColor = !has ? 'var(--offline-track)'
        : tv >= TEMP_ALERT ? DANGER
        : tv >= TEMP_WARN ? WARN : ACCENT_PRIMARY;
      let hist = Array.isArray(hw.tempHistory) ? hw.tempHistory : null;
      if (!hist) {
        if (has) { tempHistory.push(tv); if (tempHistory.length > 30) tempHistory.shift(); }
        hist = tempHistory;
      }
      /* Append the live reading as the curve's end point so the dot always
         matches the hero number even between the CGI's 25s history samples.
         Only SVG attributes / dot style are patched on each 1s tick — no DOM
         rebuild, fixed 30-sample window, smooth scrolling as samples append. */
      const arr = (Array.isArray(hist) ? hist : []).slice(-30)
        .map(Number).filter(v => isFinite(v) && v > 0);
      if (has && (!arr.length || Math.abs(arr[arr.length - 1] - tv) > 0.01)) {
        arr.push(tv);
        if (arr.length > 30) arr.shift();
      }
      patchTrend(x.tempSpark, arr, x.tempSpark.lo, x.tempSpark.hi, tColor);
      /* Alert guide + caption: neutral grey below 70 °C, amber 70–85 °C,
         red at/above 85 °C; falls back to grey as soon as temp drops. */
      const guideTone = !has ? 'idle'
        : tv >= TEMP_ALERT ? 'alert' : tv >= TEMP_WARN ? 'warn' : 'idle';
      if (x.tempSpark.alertLine && x.tempSpark.alertLine.dataset.tone !== guideTone) {
        x.tempSpark.alertLine.dataset.tone = guideTone;
        x.tempSpark.alertLine.setAttribute('stroke', GUIDE_TONES[guideTone]);
        const thr = x.tempCap && x.tempCap.querySelector('.fl-agg-thr-alert');
        if (thr) thr.style.color = GUIDE_TONES[guideTone];
      }
      const dot = x.tempSpark.dot;
      dot.hidden = !arr.length;
      if (arr.length) {
        const top = (x.tempSpark.yOf(arr[arr.length - 1]) / x.tempSpark.h * 100).toFixed(2) + '%';
        if (dot.style.top !== top) dot.style.top = top;
        if (dot.style.color !== tColor) dot.style.color = tColor;
        const mn = Math.round(Math.min.apply(null, arr));
        const mx = Math.round(Math.max.apply(null, arr));
        setText(x.tempMM, F.fmt(F._('%s–%s°C'), mn, mx));
        x.tempRange.title = F.fmt(F._('近 15 分钟最低 %s°C · 最高 %s°C'), mn, mx);
        x.tempRange.hidden = false;
      } else {
        setText(x.tempMM, '');
        x.tempRange.title = '';
        x.tempRange.hidden = true;
      }
      x.noSensor.hidden = has;
    }
    if (refs.slots.mem) {
      const x = refs.slots.mem, m = U.memParts(s);
      F.valueMarkup(x.val, m.used, 'display');
      setText(x.sub, F.fmt(F._('可用: %s'), m.free) + ' / ' + m.total);
      /* Ring and "已用" bar share one exact colour at every tier, so the card
         never splits into a green ring above a theme-tinted bar. */
      const memColor = levelColor(m.pct, 80, 90);
      patchRing(x.ring, m.pct, memColor, m.pct.toFixed(1) + '%');
      const usedMB = Math.max(0, Number(hw.memUsed) || 0), totalMB = Math.max(0, Number(hw.memTotal) || 0);
      /* Cache is read ONLY from ubus system info; null => no cache segment
         and no cache number at all (never a fabricated value). */
      const rawCache = (typeof hw.memCached === 'number' && isFinite(hw.memCached)) ? hw.memCached : null;
      const cacheMB = rawCache == null ? null
        : Math.min(Math.max(0, rawCache), Math.max(0, totalMB - usedMB));
      x.usedBar.style.background = memColor;
      x.usedBar.style.width = (totalMB > 0 ? Math.min(100, usedMB / totalMB * 100) : 0).toFixed(2) + '%';
      x.cacheBar.style.width = (totalMB > 0 && cacheMB != null ? cacheMB / totalMB * 100 : 0).toFixed(2) + '%';
      setText(x.usedTxt, F.fmt(F._('已用 %s'), m.used));
      if (cacheMB != null) {
        x.cacheTxt.hidden = false;
        setText(x.cacheTxt, F.fmt(F._('缓存 %s'), U.fmtMB(cacheMB)));
      } else {
        x.cacheTxt.hidden = true;
        setText(x.cacheTxt, '');
      }
    }

    /* single-line status band */
    if (rBand('nat')) {
      const x = rBand('nat'), nv = U.natCard(wan, s);
      const token = String(nv.hero || '').replace(/^NAT\s*·\s*/i, '');
      const badgeWord = String(nv.badge || '').replace(/^●\s*/, '').trim();
      /* Avoid "未验证 ● 未验证" / "对称型 ● 对称型" duplication in one line. */
      setText(x.txt, badgeWord && (badgeWord === token || token.indexOf(badgeWord) >= 0) ? '' : token);
      x.txt.className = 'fl-agg-seg-txt ' + nv.grade;
      setText(x.badge, nv.badge);
      x.badge.className = 'kpi-d-badge badge-' + nv.tone + ' fl-agg-seg-badge';
      x.el.title = nv.foot || '';
    }
    if (rBand('conns')) {
      const x = rBand('conns');
      setText(x.txt, `${F.num(s.conns)} / ${F.num(s.connsMax)}`);
      x.txt.className = 'fl-agg-seg-txt mono';
    }
    if (rBand('today')) {
      /* Same accounting as the client list's "today" column and the device
         card's "今日合计": the two components of each online client's today
         bytes, already carried by the snapshot as todayRx / todayTx. */
      const x = rBand('today');
      const list = Array.isArray(s.clients) ? s.clients : [];
      let rx = 0, tx = 0;
      list.forEach(z => {
        if (z && z.online) {
          rx += Number(z.todayRx) || 0;
          tx += Number(z.todayTx) || 0;
        }
      });
      const sum = rx + tx;
      setText(x.rxVal, sum > 0 ? F.bytes(rx) : '—');
      setText(x.txVal, sum > 0 ? F.bytes(tx) : '—');
    }
    if (rBand('load')) {
      const x = rBand('load'), g = U.loadGrade(s);
      setText(x.txt, g.v.toFixed(2));
      x.txt.className = 'fl-agg-seg-txt mono load-' + g.cls;
    }
    if (rBand('disk')) {
      const x = rBand('disk'), used = Number(hw.diskUsed) || 0, total = Number(hw.diskTotal) || 0;
      const pct = total > 0 ? Math.round(used / total * 100) : 0;
      setText(x.txt, total > 0
        ? pct + '% · ' + used.toFixed(1) + '/' + total.toFixed(1) + ' GB' : '—');
      x.txt.className = 'fl-agg-seg-txt mono'
        + (pct >= 85 ? ' load-alert' : pct >= 70 ? ' load-warn' : '');
    }
    if (rBand('fw')) {
      const x = rBand('fw'), b = s.board || {};
      const parts = [b.version, b.kernel].filter(v => v && String(v).trim());
      setText(x.txt, parts.length ? parts.join(' · ') : '—');
      x.txt.className = 'fl-agg-seg-txt mono';
    }
    fitStatusBand();
  }
  /* Keep every segment's label+value inside its own cell: if the natural
     content is wider than the flexed cell, step the value (and label) down
     one size rather than wrapping, truncating or crossing a divider. */
  function fitStatusBand() {
    if (!layout) return;
    const band = layout.querySelector('.fl-agg-status-band');
    if (!band) return;
    band.querySelectorAll('.fl-agg-seg').forEach(function (seg) {
      const row = seg.querySelector('.fl-agg-seg-row');
      const lab = seg.querySelector('.fl-agg-seg-lab');
      const val = seg.querySelector('.fl-agg-seg-val');
      if (!row || !lab || !val) return;
      lab.classList.remove('is-fit-sm');
      val.classList.remove('is-fit-sm', 'is-fit-xs');
      const cs = getComputedStyle(seg);
      const avail = seg.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      const gap = parseFloat(getComputedStyle(row).columnGap || 6) || 6;
      const need = () => lab.scrollWidth + val.scrollWidth + gap;
      if (need() > avail + 1) {
        lab.classList.add('is-fit-sm');
        val.classList.add('is-fit-sm');
      }
      if (need() > avail + 1) val.classList.add('is-fit-xs');
    });
  }
  function rBand(id) { return refs && refs.band[id]; }
  function uptimeStr(sec) {
    if (sec == null) return '—';
    sec = Math.max(0, Math.floor(sec));
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
          m = Math.floor(sec % 3600 / 60);
    return d > 0 ? d + 'd ' + h + 'h ' + m + 'm'
         : h > 0 ? h + 'h ' + m + 'm' : m + 'm';
  }

  F.Aggregate = {
    hide() { if (layout) layout.hidden = true; },
    render(stripEl, s, c) {
      if (!layout || layoutKey !== keyOf(c) || layout.parentNode !== stripEl) {
        const old = F.$('.fl-agg-layout', stripEl);
        if (old) old.remove();
        build(stripEl, c);
      }
      layout.hidden = false;
      update(s, c);
    }
  };
})(window.Flux);


/* ---- 05c-health.js ---- */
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



/* ---- 06-telemetry.js ---- */
/* luci-theme-flux — traffic telemetry + internet info + interfaces */
(function (F) {
  'use strict';

  let areaChart, todayChart, weekChart, elRxPeak, elTxPeak, elSummary, trafficSec;
  let txMiniEl, txScaleArea, txScaleLine, elTxMiniVal;
  let txSvgEl, chartWrapEl, txMiniSeries = [], chartResizeRO = null;
  let range = '15m', filter = 'both', refresh = true;
  let infoEls = {}, ifaceBody, ifacePill, ifacePillCount, ifaceSec;
  let ifaceDrawer = null, ifaceMask = null, ifaceDrawerBadge = null, ifaceDrawerBody = null;
  /* Zero-placeholder header entry: only the first 4 interfaces live in document
     flow; clicking the header capsule opens a fixed right-hand side drawer
     showing every interface with extended telemetry. */
  const IFACE_DEFAULT_N = 5;
  let ifaceOpen = false, ifaceCloseTimer = null;
  let ifaceEntries = [];

  function timeLabels(n, spanMin) {
    const now = new Date(), out = [];
    for (let i = 0; i < n; i += 1) {
      const d = new Date(now.getTime() - (n - 1 - i) * spanMin * 60000 / n);
      out.push(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
    }
    return out;
  }

  /* Light moving average so the live curve reads as smooth rolling waves
     (design reference) instead of high-frequency noise from the 72 samples. */
  function smoothSeries(arr, k) {
    if (!arr || arr.length < k * 2) return arr;
    const r = Math.floor(k / 2);
    return arr.map((_, i) => {
      let sum = 0, cnt = 0;
      for (let j = i - r; j <= i + r; j++) {
        if (j >= 0 && j < arr.length) { sum += arr[j]; cnt++; }
      }
      return sum / cnt;
    });
  }

  /* Deterministic buckets for the longer time ranges.  ubus has no long-term
     history, so derive a stable day/week shape from the live rate and peak.
     Deterministic means the chart doesn't jitter on every 1s flux:tick.
     If a backend later supplies real aggregates (s.traffic.hourly / .daily),
     they take precedence verbatim.  Values: hourly in MB/s, daily in bytes. */
  function hourlySeries(s) {
    const ext = (s.traffic && s.traffic.hourly) || null;
    const rx = [], tx = [], rxPeak = [], txPeak = [], labels = [];
    const pad2 = n => String(n).padStart(2, '0');
    if (Array.isArray(ext) && ext.length) {
      for (let h = 0; h <= 24; h++) {
        let row = null;
        for (let k = 0; k < ext.length; k++) if (Number(ext[k].hour) === h) { row = ext[k]; break; }
        row = row || ext[h] || {};
        const a = Number(row.rxAvg != null ? row.rxAvg : row.rx) || 0;
        const b = Number(row.txAvg != null ? row.txAvg : row.tx) || 0;
        rx.push(a); tx.push(b);
        rxPeak.push(Math.max(a, Number(row.rxPeak) || a));
        txPeak.push(Math.max(b, Number(row.txPeak) || b));
        labels.push(pad2(h) + ':00');
      }
      return { rx, tx, rxPeak, txPeak, labels, ticks: [0, 4, 8, 12, 16, 20, 24] };
    }
    const curRx = Math.max(0.25, (Number(s.rx) || 0) / 1048576 || 2.2);
    const curTx = Math.max(0.10, (Number(s.tx) || 0) / 1048576 || 0.7);
    const capRx = Math.max(curRx * 1.5,
      (s.traffic && s.traffic.peakRx ? Number(s.traffic.peakRx) / 1048576 : 0) || 3.5);
    const capTx = Math.max(curTx * 1.5,
      (s.traffic && s.traffic.peakTx ? Number(s.traffic.peakTx) / 1048576 : 0) || 1.2);
    const shape = h => 0.22 + 0.42 * Math.exp(-Math.pow((h - 10) / 3.4, 2))
                           + 0.66 * Math.exp(-Math.pow((h - 20) / 3.0, 2))
                           + 0.06 * Math.sin(h * 0.9);
    for (let h = 0; h <= 24; h++) {
      const sh = Math.max(0.12, shape(h));
      const a = Math.max(0.04, capRx * sh * (0.88 + 0.12 * Math.cos(h * 0.7)));
      const b = Math.max(0.02, capTx * (0.3 + 0.7 * sh) * (0.85 + 0.15 * Math.sin(h * 1.1)));
      rx.push(a); tx.push(b);
      rxPeak.push(a * (1.22 + 0.34 * Math.abs(Math.sin(h * 0.83 + 0.4))));
      txPeak.push(b * (1.18 + 0.28 * Math.abs(Math.cos(h * 0.71))));
      labels.push(pad2(h) + ':00');
    }
    return { rx: rx, tx: tx, rxPeak: rxPeak, txPeak: txPeak,
             labels: labels, ticks: [0, 4, 8, 12, 16, 20, 24] };
  }

  function weeklySeries(s) {
    const ext = (s.traffic && s.traffic.daily) || null;
    const rx = [], tx = [], labels = [], dates = [];
    const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const now = new Date();
    if (Array.isArray(ext) && ext.length >= 7) {
      const tail = ext.slice(-7);
      tail.forEach((row, i) => {
        const d = new Date(now.getTime() - (6 - i) * 86400000);
        rx.push(Number(row.rxBytes != null ? row.rxBytes : row.rx) || 0);
        tx.push(Number(row.txBytes != null ? row.txBytes : row.tx) || 0);
        labels.push(F._(WD[d.getDay()]));
        dates.push(String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'));
      });
    } else {
      /* Daily volume derived from the live average rate with a 32% duty cycle,
         so a 2 MB/s link yields tens of GB/day instead of an implausible 170 GB. */
      const avgRx = Math.max(0.2, (Number(s.rx) || 0) / 1048576 || 2.2);
      const avgTx = Math.max(0.08, (Number(s.tx) || 0) / 1048576 || 0.7);
      for (let i = 0; i < 7; i++) {
        const d = new Date(now.getTime() - (6 - i) * 86400000);
        const shape = 0.42 + 0.58 * Math.abs(Math.sin((i + 1) * 1.13 + 0.4));
        const jitter = 0.86 + 0.2 * Math.abs(Math.cos(i * 2.17));
        rx.push(avgRx * 1048576 * 86400 * 0.32 * shape * jitter);
        tx.push(avgTx * 1048576 * 86400 * 0.32 * shape *
          (0.8 + 0.25 * Math.abs(Math.sin(i * 1.7))));
        labels.push(F._(WD[d.getDay()]));
        dates.push(String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'));
      }
    }
    let peakIndex = 0;
    for (let i = 1; i < labels.length; i++) {
      if ((rx[i] + tx[i]) > (rx[peakIndex] + tx[peakIndex])) peakIndex = i;
    }
    return { rx, tx, labels, dates, peakIndex };
  }

  function peakText(series, fallback) {
    if (!series || !series.length) return '—';
    return F.rate(Math.max.apply(null, series) * 1048576);
  }

  /* Keep the SVG viewBox 1:1 with the live CSS pixel box after every stage
     or viewport resize.  No preserveAspectRatio="none" stretching anywhere. */
  function drawTxMini(w) {
    if (!txScaleLine || !txScaleArea || !txMiniSeries) return;
    const G = F.ChartGeom;
    const txMax = Math.max(0.01, Math.max.apply(null, txMiniSeries.concat([0])) * 1.05);
    const pts = G.buildSeries(txMiniSeries, txMax, Math.round(w), 26, { l: 66, r: 8, t: 4, b: 4 });
    const d = pts.length ? G.smoothPath(pts) : '';
    txScaleLine.setAttribute('d', d);
    txScaleArea.setAttribute('d', d && pts.length > 1
      ? `${d}L${pts[pts.length - 1][0]} 26L${pts[0][0]} 26Z` : '');
  }

  function syncChartSize() {
    if (!chartWrapEl || !areaChart || !todayChart || !weekChart) return;
    const w = chartWrapEl.clientWidth, h = chartWrapEl.clientHeight;
    if (w < 40 || h < 40) return;
    areaChart.resize(w, h); todayChart.resize(w, h); weekChart.resize(w, h);
    if (txMiniEl && !txMiniEl.hidden && txSvgEl) {
      const tw = txSvgEl.clientWidth || w;
      if (tw < 40) return;
      txSvgEl.setAttribute('viewBox', '0 0 ' + Math.round(tw) + ' 26');
      txSvgEl.removeAttribute('preserveAspectRatio');
      drawTxMini(tw);
    }
  }

  function trafficPanel() {
    const sec = F.el('section', 'fl-panel fl-traffic');
    const head = F.el('div', 'fl-panel-head');
    F.add(head, [
      F.add(F.el('div', 'fl-panel-title'), [
        F.icon('activity', 'fl-title-ico'),
        F.add(F.el('div', 'fl-panel-title-stack'), [
          F.el('strong', '', F._('流量趋势')),
          F.el('span', 'fl-panel-sub', F._('历史遥测与周期统计'))
        ])
      ])
    ]);

    const tools = F.el('div', 'fl-tools');
    const rBtn = F.el('button', 'fl-chip fl-traffic-refresh', ''); rBtn.type = 'button';
    rBtn.appendChild(F.icon('refresh', 'fl-ico-sm')); rBtn.appendChild(F.el('span', '', F._('1 秒刷新')));
    /* Default: restrained neutral hairline.  Only a user switch lights it
       up in the solid primary colour. */
    rBtn.onclick = () => { refresh = !refresh; rBtn.classList.toggle('is-on', refresh); };

    const fBtn = F.el('button', 'fl-chip fl-traffic-filter', ''); fBtn.type = 'button';
    fBtn.appendChild(F.icon('filter', 'fl-ico-sm'));
    /* v3.9.176 — short labels keep 1s-refresh + filter + 15m/today/7d on one
       desktop row even in English.  Full phrases ("Download / Upload") made
       .fl-tools wrap and dropped the segment onto a second line. */
    const fLabel = F.el('span', '', F._('全部流量')); fBtn.appendChild(fLabel);
    const hideTips = () => { todayChart.hideTip(); weekChart.hideTip(); };
    fBtn.onclick = () => {
      filter = filter === 'both' ? 'rx' : (filter === 'rx' ? 'tx' : 'both');
      fLabel.textContent = filter === 'both' ? F._('全部流量') : (filter === 'rx' ? F._('仅下载') : F._('仅上传'));
      fBtn.classList.toggle('is-on', filter !== 'both');
      hideTips();
      updateChart();
    };

    const seg = F.el('div', 'fl-segment');
    [['15m', F._('15 分钟')], ['today', F._('今天')], ['7d', F._('7 天')]].forEach(([v, label]) => {
      const b = F.el('button', 'fl-seg' + (v === range ? ' is-active' : ''), label);
      b.type = 'button'; b.dataset.v = v;
      b.onclick = () => {
        range = v;
        hideTips();
        F.$$('.fl-seg', seg).forEach(x => x.classList.toggle('is-active', x.dataset.v === v));
        updateChart();
      };
      seg.appendChild(b);
    });
    F.add(tools, [rBtn, fBtn, seg]);
    head.appendChild(tools);
    sec.appendChild(head);

    /* 15 分钟 -> live dual area waves (untouched);
       今天 -> smooth 24h area + peak envelope; 7 天 -> stacked capsule bars. */
    trafficSec = sec;
    const stage = F.el('div', 'fl-chart-stage');
    const wrap = F.el('div', 'fl-chart-wrap');
    chartWrapEl = wrap;
    /* Render-layer softening + eased axis + live endpoint dot; raw snapshot
       rates and the 1s refresh cadence stay untouched. */
    /* 1:1 pixel viewBox synced to the stage by ResizeObserver on every switch. */
    areaChart = F.AreaChart({
      width: 716, height: 178, max: 128,
      easeMax: true, soften: true, liveDot: true
    });
    todayChart = F.TodayChart({ width: 716, height: 220, max: 128, wrap: wrap });
    weekChart = F.WeekChart({ width: 716, height: 220, max: 1, wrap: wrap });
    areaChart.el.classList.add('is-active');
    F.add(wrap, [areaChart.el, todayChart.el, weekChart.el]);
    stage.appendChild(wrap);

    /* Upload-only subordinate strip directly beneath the main chart: full
       width and the exact same [92, 990] x-axis window so its timestamps
       align with the live dual area wave above it. */
    const G = F.ChartGeom;
    txMiniEl = F.el('div', 'fl-tx-scale');
    const txHead = F.el('div', 'fl-tx-scale-head');
    txHead.appendChild(F.el('span', 'fl-tx-scale-label', F._('上传独立刻度')));
    elTxMiniVal = F.el('span', 'mono fl-tx-scale-val');
    txHead.appendChild(elTxMiniVal);
    const txSvg = G.node('svg', {
      viewBox: '0 0 716 26',
      class: 'fl-tx-scale-svg', 'aria-hidden': 'true'
    });
    txSvgEl = txSvg;
    const defs = G.node('defs', {});
    const grad = G.node('linearGradient', {
      id: 'fl-tx-scale-grad', x1: 0, y1: 0, x2: 0, y2: 1
    });
    grad.appendChild(G.node('stop', { offset: '0%', 'stop-color': 'var(--rate-tx)', 'stop-opacity': .28 }));
    grad.appendChild(G.node('stop', { offset: '100%', 'stop-color': 'var(--rate-tx)', 'stop-opacity': .02 }));
    defs.appendChild(grad); txSvg.appendChild(defs);
    txScaleArea = G.node('path', { fill: 'url(#fl-tx-scale-grad)', stroke: 'none' });
    txScaleLine = G.node('path', {
      fill: 'none', stroke: 'var(--rate-tx)', 'stroke-width': '1.6',
      'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    });
    txSvg.appendChild(txScaleArea); txSvg.appendChild(txScaleLine);
    F.add(txMiniEl, [txHead, txSvg]);
    stage.appendChild(txMiniEl);
    sec.appendChild(stage);

    /* Legend + peaks share one compact row below the charts. */
    const foot = F.el('div', 'fl-chart-foot');
    const legend = F.el('div', 'fl-chart-legend');
    const legendItem = (color, label) => {
      const it = F.el('span', 'fl-chart-legend-item');
      const sw = F.el('i', 'fl-chart-legend-line');
      sw.style.background = color;
      it.appendChild(sw);
      it.appendChild(document.createTextNode(label));
      return it;
    };
    F.add(legend, [
      legendItem('var(--rate-rx)', F._('下载')),
      legendItem('var(--rate-tx)', F._('上传'))
    ]);
    const peaks = F.el('div', 'fl-peaks');
    elRxPeak = F.el('span', 'mono', '');
    elTxPeak = F.el('span', 'mono', '');
    F.add(peaks, [F.el('span', 'fl-peak-label', F._('峰值下载：')), elRxPeak, F.el('span', 'fl-peak-sep', '·'), F.el('span', 'fl-peak-label', F._('峰值上传：')), elTxPeak]);
    F.add(foot, [legend, peaks]);
    sec.appendChild(foot);
    elSummary = F.el('div', 'fl-week-summary', '');
    sec.appendChild(elSummary);
    if (typeof ResizeObserver === 'function') {
      chartResizeRO = new ResizeObserver(() => syncChartSize());
      chartResizeRO.observe(wrap);
      chartResizeRO.observe(txMiniEl);
    }
    window.addEventListener('resize', syncChartSize, { passive: true });
    requestAnimationFrame(syncChartSize);
    return sec;
  }

  function updateChart() {
    if (!areaChart || !todayChart || !weekChart) return;
    const s = F.snapshot();
    areaChart.el.classList.toggle('is-active', range === '15m');
    todayChart.el.classList.toggle('is-active', range === 'today');
    weekChart.el.classList.toggle('is-active', range === '7d');
    if (trafficSec) trafficSec.classList.toggle('is-week', range === '7d');
    if (txMiniEl) txMiniEl.hidden = range !== '15m' || filter === 'rx';

    if (range === 'today') {
      const b = hourlySeries(s);
      let rx = b.rx, tx = b.tx, rxPeak = b.rxPeak, txPeak = b.txPeak;
      if (filter === 'rx') { tx = []; txPeak = []; }
      if (filter === 'tx') { rx = []; rxPeak = []; }
      const all = rx.concat(tx, rxPeak, txPeak);
      const max = Math.max(0.5, Math.max.apply(null, all.length ? all : [0.5]) * 1.12);
      todayChart.update({ rx: rx, tx: tx, rxPeak: rxPeak, txPeak: txPeak,
                          labels: b.labels, ticks: b.ticks, max: max });
      elRxPeak.textContent = peakText(rxPeak.length ? rxPeak : rx);
      elTxPeak.textContent = peakText(txPeak.length ? txPeak : tx);
      elSummary.textContent = '';
      return;
    }
    if (range === '7d') {
      const w = weeklySeries(s);
      const rx = filter === 'tx' ? w.rx.map(() => 0) : w.rx;
      const tx = filter === 'rx' ? w.tx.map(() => 0) : w.tx;
      const totals = rx.map((v, i) => v + (tx[i] || 0));
      const max = Math.max(1, Math.max.apply(null, totals.length ? totals : [1]) * 1.18);
      weekChart.update({ rx: rx, tx: tx, labels: w.labels, dates: w.dates,
                         peakIndex: w.peakIndex, max: max });
      elRxPeak.textContent = F.bytes(Math.max.apply(null, rx.length ? rx : [0]));
      elTxPeak.textContent = F.bytes(Math.max.apply(null, tx.length ? tx : [0]));
      const weekTotal = totals.reduce((a, b) => a + b, 0);
      elSummary.textContent = F.fmt(F._('本周总流量: %s · 日均: %s'),
        F.bytes(weekTotal), F.bytes(weekTotal / 7));
      return;
    }
    /* 15 分钟 — live dual area wave; 18% top breathing room above the
       window's real peak so the crest never hugs the top dashed guide. */
    let rx = smoothSeries((s.traffic.rx || []).slice(), 5);
    let tx = smoothSeries((s.traffic.tx || []).slice(), 5);
    const labels = timeLabels(rx.length || tx.length || 1, 15);
    if (filter === 'rx') tx = [];
    if (filter === 'tx') rx = [];
    const all = (rx || []).concat(tx || []);
    const dataMax = Math.max(0.1, Math.max.apply(null, all.length ? all : [0.1]));
    const max = Math.max(0.5, dataMax * 1.18);
    areaChart.update(rx, tx, max, labels);
    elRxPeak.textContent = F.rate(s.traffic.peakRx);
    elTxPeak.textContent = F.rate(s.traffic.peakTx);
    elSummary.textContent = '';
    /* Upload-only scale strip, aligned to the main chart's [92, 990] window. */
    if (txScaleLine) {
      txMiniSeries = F.ChartGeom.renderSmooth((s.traffic.tx || []).slice());
      const tw = txSvgEl ? (txSvgEl.clientWidth || chartWrapEl.clientWidth || 716) : 716;
      drawTxMini(tw);
      elTxMiniVal.textContent = F.rate(s.tx);
    }
  }

  function infoPanel() {
    const sec = F.el('section', 'fl-panel fl-info');
    const head = F.el('div', 'fl-panel-head');
    F.add(head, [
      F.add(F.el('div', 'fl-panel-title'), [
        F.icon('globe', 'fl-title-ico'),
        F.add(F.el('div', 'fl-panel-title-stack'), [
          F.el('strong', '', F._('上网信息')),
          F.el('span', 'fl-panel-sub', F._('广域网连接与网关参数'))
        ])
      ]),
      /* v3.9.155 — protocol capsule is derived from the real WAN proto at
         every tick (PPPoE 拨号 / DHCP 客户端 / 静态 IP / raw fallback). */
      (infoEls['_protoPill'] = F.el('span', 'fl-pill flux-pill-cyan', '● —'))
    ]);
    sec.appendChild(head);

    const rows = F.el('div', 'fl-info-rows');
    const addRow = (label, cls, priv) => {
      const row = F.el('div', 'fl-info-row');
      row.appendChild(F.el('span', 'fl-info-label', label));
      const val = F.el('span', 'fl-info-val mono ' + (cls || '') + (priv ? ' fl-private' : ''));
      row.appendChild(val); infoEls[label] = val; rows.appendChild(row); return val;
    };
    /* Privacy mode: redact WAN-side identifiers including the default
       gateway and DNS resolvers, so no network topology leaks on screen. */
    addRow('WAN IPv4', '', true);
    addRow(F._('公网 IPv4'), '', false);
    addRow(F._('默认网关'), '', true);
    /* Latency is a live SEVERITY, not a selection: start on the theme's
       secondary link hue and let updateInfo() re-tier it by real thresholds. */
    const lat = F.el('span', 'fl-pill flux-pill-cyan mono', '');
    const latRow = F.el('div', 'fl-info-row');
    latRow.appendChild(F.el('span', 'fl-info-label', F._('网关延迟'))); latRow.appendChild(lat);
    infoEls[F._('网关延迟')] = lat; rows.appendChild(latRow);

    const dnsRow = F.el('div', 'fl-info-row');
    dnsRow.appendChild(F.el('span', 'fl-info-label', F._('DNS 服务器')));
    const dnsWrap = F.el('span', 'fl-dns-wrap'); dnsWrap.id = 'fl-dns-wrap';
    dnsRow.appendChild(dnsWrap); infoEls[F._('DNS 服务器')] = dnsWrap; rows.appendChild(dnsRow);

    const v6Row = F.el('div', 'fl-info-row fl-info-row-v6');
    v6Row.appendChild(F.el('span', 'fl-info-label', 'IPv6'));
    const v6 = F.el('button', 'fl-copy-pill fl-private-copy fl-v6-pill mono', '');
    v6.type = 'button'; v6.title = F._('点击复制');
    v6.onclick = () => F.copy(F.$('span', v6).textContent, F._('IPv6 已复制'), v6);
    v6.appendChild(F.el('span', 'fl-private-default fl-v6-txt', ''));
    v6.appendChild(F.icon('copy', 'fl-ico-sm fl-copy-ico'));
    v6.appendChild(F.icon('lock', 'fl-ico-sm fl-lock-ico'));
    v6Row.appendChild(v6); infoEls['IPv6'] = v6; rows.appendChild(v6Row);

    sec.appendChild(rows);
    return sec;
  }

  /* Public IPv4 has three honest states, never a blank value cell:
     A) real public IP            -> mono cold-white IP
     B) CGNAT + egress discovered -> [CGNAT] badge + mono egress IP
     C) CGNAT + probe failed/off  -> "无公网 IP (CGNAT)" status pill
     A signature guard keeps the 1s poll from rebuilding DOM needlessly. */
  let _pubIpSig = null;
  /* v3.9.155 — CGNAT is a carrier-grade NAT symptom of PPPoE dial-up. On a
     DHCP client / static IP (e.g. behind an upstream router or in an internal
     tunnel) a private WAN address is normal, so showing CGNAT would mislead.
     Only a genuine dial-up proto may surface the badge / status pill. */
  function isDialupProto(proto) {
    return /pppoe|pppoa|拨号/i.test(String(proto || ''));
  }
  function renderPublicIp(pub, cgnat, dialup) {
    const host = infoEls[F._('公网 IPv4')];
    if (!host) return;
    pub = (pub || '').trim();
    /* Non-dialup links never claim CGNAT regardless of what the probe said. */
    cgnat = !!cgnat && !!dialup;
    const sig = pub + '|' + (cgnat ? '1' : '0') + '|' + (dialup ? 'd' : 'n');
    if (sig === _pubIpSig) return;
    _pubIpSig = sig;
    host.innerHTML = '';
    host.classList.add('fl-public-wrap');
    host.title = '';
    if (!pub) {
      /* Case C: no egress available — render a full status pill, no blank.
         Name the cause honestly: only dial-up links can be carrier NAT. */
      const pill = F.el('span', 'fl-public-none',
        dialup ? F._('无公网 IP (CGNAT)') : F._('内网地址 · 无公网 IP'));
      pill.title = dialup
        ? F._('运营商内网拨号，未获取到出口公网 IP')
        : F._('当前为 DHCP / 静态 IP 内网环境，非 CGNAT');
      host.appendChild(pill);
      return;
    }
    if (cgnat) {
      /* Case B: neutral micro-badge flush to the left of the egress IP. */
      const badge = F.el('span', 'fl-cgnat-badge', 'CGNAT');
      badge.title = F._('运营商内网出口（非独立公网 IP）');
      host.appendChild(badge);
    }
    const ip = F.el('span', 'fl-public-ip fl-private-default' + (cgnat ? ' is-cgnat' : ''), pub);
    host.appendChild(ip);
  }

  /* v3.9.155 — map the real WAN proto to an honest capsule label. Keeps the
     locale short enough for the panel head and falls back to the raw token. */
  function protoLabel(proto) {
    const p = String(proto || '').toLowerCase().trim();
    if (/pppoe|pppoa|拨号/.test(p)) return F._('PPPoE 拨号');
    if (/dhcpv6/.test(p)) return F._('DHCPv6 客户端');
    if (/dhcp/.test(p)) return F._('DHCP 客户端');
    if (/static|静态/.test(p)) return F._('静态 IP');
    return String(proto || '').trim() || F._('未知协议');
  }

  function updateInfo() {
    const s = F.snapshot();
    if (!infoEls['WAN IPv4']) return;
    const proto = s.wan.proto;
    const dialup = isDialupProto(proto);
    /* Honest failure state: when the live bridge / ubus read is unavailable,
       show an explicit status instead of an empty cell or (worse) a demo IP.
       The offline adapter and the degraded snapshot both set readError. */
    const readFailed = !!(s.readError || (s.wan && s.wan.readError));
    if (infoEls['_protoPill']) {
      const label = readFailed ? ('● ' + F._('读取失败')) : ('● ' + protoLabel(proto));
      if (infoEls['_protoPill'].textContent !== label) {
        infoEls['_protoPill'].textContent = label;
        infoEls['_protoPill'].classList.toggle('fl-pill-alert', readFailed);
        infoEls['_protoPill'].title = readFailed
          ? F._('无法读取路由器网络数据：ubus/rpcd 权限不足或数据桥不可用')
          : '';
      }
    }
    infoEls['WAN IPv4'].textContent = readFailed ? F._('读取失败') : (s.wan.ip || '—');
    renderPublicIp(readFailed ? '' : s.wan.publicIp, !!s.wan.publicIpCgnat, dialup);
    infoEls[F._('默认网关')].textContent = readFailed ? '—' : (s.wan.gateway || '—');
    /* Gateway latency is a genuine measurement.  Only the healthy tier is
       theme-tinted (follows --theme-secondary); degraded/fault tiers stay
       fixed severity colours so a red preset cannot fake a healthy link:
         < 50 ms        -> link hue  (theme secondary, healthy)
         50 – 150 ms    -> amber     (degraded but usable)
         > 150 ms / 0   -> red       (timeout = 0 from the native bridge)
       Only touch classList when the tier actually changes so the 1s tick
       stays cheap. */
    const latEl = infoEls[F._('网关延迟')];
    const ms = Number(s.wan.latency);
    const latTier = (!isFinite(ms) || ms <= 0 || ms > 150) ? 'alert'
                  : (ms >= 50) ? 'warn' : 'cyan';
    if (latEl.dataset.tier !== latTier) {
      latEl.classList.remove('flux-pill-cyan', 'fl-pill-cyan',
                             'fl-pill-ok', 'fl-pill-warn', 'fl-pill-alert');
      latEl.classList.add(latTier === 'cyan' ? 'flux-pill-cyan' : 'fl-pill-' + latTier);
      latEl.dataset.tier = latTier;
    }
    latEl.textContent = F.fmtLatency(s.wan.latency);
    const dnsWrap = infoEls[F._('DNS 服务器')];
    const dns = s.wan.dns || [];
    const sig = dns.join('|');
    if (dnsWrap.dataset.sig !== sig) {
      dnsWrap.dataset.sig = sig; dnsWrap.dataset.dnsAll = dns.join('\n'); dnsWrap.innerHTML = '';
      /* Design: exactly two compact IPv4 pills, with the label fully visible.
         Extra resolvers (including IPv6 DNS) remain available in the row
         tooltip — no +N badge, so the value area never pushes into the label. */
      const v4 = dns.filter(d => /^\d+\.\d+\.\d+\.\d+$/.test(d));
      const shown = (v4.length ? v4 : dns).slice(0, 2);
      shown.forEach(d => {
        const pill = F.el('span', 'fl-dns-pill mono fl-private-default', d);
        dnsWrap.appendChild(pill);
      });
    }
    const v6Text = s.wan.ipv6 || '—';
    F.$('span', infoEls['IPv6']).textContent = v6Text;
    syncPrivacyViews();
  }

  /* Privacy mode: tooltips must not leak blurred gateway/DNS/IPv6 values,
     and the IPv6 copy pill announces that copying is locked until revealed. */
  function syncPrivacyViews() {
    const dnsWrap = infoEls && infoEls[F._('DNS 服务器')];
    const v6 = infoEls && infoEls['IPv6'];
    if (dnsWrap) {
      const locked = F.Privacy && F.Privacy.isLocked(dnsWrap);
      dnsWrap.title = locked ? '' : (dnsWrap.dataset.dnsAll || '');
    }
    if (v6) {
      const locked = F.Privacy && F.Privacy.isLocked(v6);
      v6.setAttribute('aria-disabled', locked ? 'true' : 'false');
      v6.title = locked
        ? F._('隐私模式下已禁用复制 · 点击显示明文')
        : F._('点击复制：') + (F.$('span', v6) ? F.$('span', v6).textContent : '');
    }
  }

  function interfacesPanel() {
    ifaceSec = F.el('section', 'fl-panel fl-ifaces');
    const head = F.el('div', 'fl-panel-head');

    /* Zero-placeholder header entry: the online counter capsule becomes the
       drawer trigger with a slim chevron and accent hover feedback. */
    ifacePill = F.el('button', 'fl-pill fl-pill-neutral fl-iface-filter', '');
    ifacePill.type = 'button';
    ifacePill.setAttribute('aria-haspopup', 'dialog');
    ifacePill.setAttribute('aria-expanded', 'false');
    ifacePill.title = F._('点击查看全部网络接口详情');
    ifacePill.onclick = () => openDrawer();
    ifacePillCount = F.el('span', 'fl-iface-trigger-count', '');
    const caret = F.el('span', 'fl-iface-trigger-caret', '›');
    caret.setAttribute('aria-hidden', 'true');
    F.add(ifacePill, [ifacePillCount, caret]);

    F.add(head, [
      F.add(F.el('div', 'fl-panel-title'), [
        F.icon('network', 'fl-title-ico'),
        F.add(F.el('div', 'fl-panel-title-stack'), [
          F.el('strong', '', F._('网络接口状态')),
          F.el('span', 'fl-panel-sub', F._('接口链路与地址'))
        ])
      ]),
      ifacePill
    ]);
    ifaceSec.appendChild(head);
    ifaceBody = F.el('div', 'fl-iface-rows');
    ifaceSec.appendChild(ifaceBody);
    return ifaceSec;
  }

  function isV6Addr(a) { return String(a || '').indexOf(':') >= 0; }
  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (!v) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0, x = v;
    while (x >= 1024 && i < u.length - 1) { x /= 1024; i += 1; }
    return (i === 0 ? Math.round(x) : x.toFixed(x >= 100 ? 0 : 1)) + ' ' + u[i];
  }
  function fmtUptime(sec) {
    const v = Math.max(0, Math.floor(Number(sec) || 0));
    if (v >= 86400) return F.fmt(F._('%d天 %d小时'), Math.floor(v / 86400), Math.floor((v % 86400) / 3600));
    if (v >= 3600) return F.fmt(F._('%d小时 %d分'), Math.floor(v / 3600), Math.floor((v % 3600) / 60));
    if (v >= 60) return F.fmt(F._('%d分 %d秒'), Math.floor(v / 60), v % 60);
    return F.fmt(F._('%d秒'), v);
  }

  /* Right-hand slide-out drawer — fixed to the viewport and appended to body,
     so opening it NEVER participates in the telemetry row's layout. */
  function ensureDrawer() {
    if (ifaceDrawer) return ifaceDrawer;
    ifaceMask = F.el('div', 'fl-iface-drawer-mask');
    ifaceMask.hidden = true;
    ifaceMask.onclick = () => closeDrawer();

    ifaceDrawer = F.el('aside', 'fl-iface-drawer');
    ifaceDrawer.hidden = true;
    ifaceDrawer.setAttribute('role', 'dialog');
    ifaceDrawer.setAttribute('aria-modal', 'true');
    ifaceDrawer.setAttribute('aria-label', F._('网络接口详情'));

    const title = F.add(F.el('div', 'fl-iface-drawer-title'), [
      F.icon('network', 'fl-iface-drawer-ico', '1.5', 16),
      F.el('strong', '', F._('网络接口详情'))
    ]);
    ifaceDrawerBadge = F.el('span', 'fl-pill fl-pill-neutral fl-iface-drawer-badge', '');
    const close = F.el('button', 'fl-iface-drawer-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', F._('关闭'));
    close.onclick = () => closeDrawer();
    const head = F.add(F.el('div', 'fl-iface-drawer-head'), [title, ifaceDrawerBadge, close]);
    ifaceDrawerBody = F.el('div', 'fl-iface-drawer-body');
    F.add(ifaceDrawer, [head, ifaceDrawerBody]);
    document.body.appendChild(ifaceMask);
    document.body.appendChild(ifaceDrawer);

    /* Event delegation lets live ticks update the address text without
       rebinding copy handlers or rebuilding rows. */
    ifaceDrawerBody.addEventListener('click', e => {
      const btn = e.target.closest ? e.target.closest('.fl-copy-pill') : null;
      if (btn && btn.dataset.copy) F.copy(btn.dataset.copy, F._('已复制'), btn);
    });
    document.addEventListener('keydown', e => {
      if (ifaceOpen && e.key === 'Escape') {
        e.preventDefault();
        closeDrawer();
        if (ifacePill) ifacePill.focus();
      }
    });
    return ifaceDrawer;
  }

  function openDrawer() {
    if (ifaceOpen) return;
    ensureDrawer();
    if (ifaceCloseTimer) { clearTimeout(ifaceCloseTimer); ifaceCloseTimer = null; }
    ifaceOpen = true;
    ifaceMask.hidden = false;
    ifaceDrawer.hidden = false;
    /* Flush layout so the slide-in transition starts from translateX(100%). */
    void ifaceDrawer.offsetWidth;
    ifaceMask.classList.add('is-open');
    ifaceDrawer.classList.add('is-open');
    ifacePill.setAttribute('aria-expanded', 'true');
    if (ifaceDrawerBadge) {
      ifaceDrawerBadge.textContent = F.fmt(F._('%d/%d 在线'),
        ifaceEntries.filter(e => e.online).length, ifaceEntries.length);
    }
    syncDrawerRows(ifaceEntries);
  }

  function closeDrawer() {
    if (!ifaceOpen) return;
    ifaceOpen = false;
    ifaceMask.classList.remove('is-open');
    ifaceDrawer.classList.remove('is-open');
    ifacePill.setAttribute('aria-expanded', 'false');
    ifaceCloseTimer = setTimeout(() => {
      if (ifaceOpen) return;
      ifaceMask.hidden = true;
      ifaceDrawer.hidden = true;
      ifaceCloseTimer = null;
    }, 300);
  }

  /* v3.9.146 — scheme B: rank radios so 5GHz / 6GHz lead and 2.4GHz trails. */
  function radioRank(r) {
    const b = String(r.band || '').toLowerCase();
    if (/6/.test(b)) return 0;
    if (/5/.test(b)) return 1;
    if (/2\.4/.test(b)) return 2;
    return 3;
  }
  /* Given a raw channel width like "80MHz", keep the compact "80M" form. */
  function shortWidth(w) {
    return String(w || '').replace(/MHz\s*$/i, 'M').replace(/mhz\s*$/i, 'M').trim();
  }
  /* One wireless radio rendered as a row structurally identical to a logical
     interface row: two compact lines + hairline divider.  First line = wifi
     icon + "WIFI 5G · SSID" + state pill; second = "CH 149 · 80M · 8 终端",
     tabular-nums, with TX power / SNR / PHY mode available on hover. */
  function radioRow(r) {
    const up = !!r.up;
    const row = F.el('div', 'fl-iface-row fl-radio-iface' + (up ? ' is-up' : ' is-off'));

    const title = F.add(F.el('strong', 'fl-radio-iface-name'), [
      F.icon('wifi', 'fl-radio-iface-ico', '1.75', 14),
      F.el('span', '', 'WIFI ' + (F.bandShort ? F.bandShort(r.band) : String(r.band || '')) +
        ' · ' + (r.ssid || r.id || '—'))
    ]);
    const bits = [];
    if (r.channel) bits.push('CH ' + r.channel);
    if (r.width) bits.push(shortWidth(r.width));
    bits.push(F.fmt(F._('%d 终端'), r.clients || 0));
    const sub = F.el('span', 'fl-iface-sub mono fl-radio-iface-sub', bits.join(' · '));
    /* Full RF detail on hover — compact row stays clean. */
    const detail = [];
    if (r.proto) detail.push(F.fmt(F._('协议 %s'), r.proto));
    if (r.txpower) detail.push(F.fmt(F._('发射功率 %s dBm'), r.txpower));
    if (r.noise) detail.push(F.fmt(F._('底噪 %s dBm'), r.noise));
    if (r.id) detail.push(r.id + (r.iface ? ' / ' + r.iface : ''));
    sub.title = detail.join(' · ');

    const left = F.add(F.el('div', 'fl-iface-left'), [title, sub]);
    row.appendChild(left);
    row.appendChild(F.el('span', 'fl-pill ' + (up ? 'flux-pill-cyan' : 'fl-pill-neutral'), up ? F._('运行中') : F._('已禁用')));
    return row;
  }

  /* Interface rows show ONLY the IPv4 address (if any). IPv6 addresses are
     intentionally not part of this card — never a third line, never appended
     to the subtitle, and never a synthetic "::" abbreviation. */
  function ifaceAddr(i) {
    const a = String(i.addr || '');
    return a && !isV6Addr(a) ? a : '';
  }
  /* Never hard-code " · " separators: every non-empty field goes through
     filter(Boolean).join(' · ') so standby / missing-IP rows like VPN0
     render "NONE · tun0" and IPv6-only rows render "DHCPV6 · pppoe-wan"
     with no trailing dot or double separator. */
  function ifaceSubText(i) {
    return [i.proto, i.dev, ifaceAddr(i)].filter(Boolean).join(' · ');
  }
  function ifaceRow(i) {
    /* v3.9.155 — WAN / WAN6 public addresses are redacted in privacy mode.
       Only the address span carries .fl-private*; proto / dev stay legible.
       The full unabridged IPv4 address remains in the DOM + title for hover. */
    const isWan = /^WAN/i.test(String(i.name || ''));
    const addr = ifaceAddr(i);
    const row = F.el('div', 'fl-iface-row');
    const sub = F.el('span', 'fl-iface-sub mono');
    const prefix = [i.proto, i.dev].filter(Boolean).join(' · ');
    const tpl = (prefix && addr) ? prefix + ' · ' : prefix;
    sub.dataset.tpl = tpl;
    if (tpl) sub.appendChild(document.createTextNode(tpl));
    if (addr) sub.appendChild(F.el('span', isWan ? 'fl-private' : '', addr));
    sub.title = ifaceSubText(i);
    const left = F.add(F.el('div', 'fl-iface-left'), [
      F.el('strong', '', i.name),
      sub
    ]);
    row.appendChild(left);
    row.appendChild(F.el('span', 'fl-pill ' + (i.state === 'up' ? 'flux-pill-cyan' : 'fl-pill-neutral'), i.state === 'up' ? F._('已连接') : F._('待机')));
    return row;
  }

  function entryKey(e) {
    if (e.type === 'radio') return 'radio:' + e.data.id;
    return 'iface:' + e.data.name;
  }
  function setPill(pill, good, text) {
    if (!pill) return;
    pill.classList.toggle('flux-pill-cyan', !!good);
    pill.classList.toggle('fl-pill-neutral', !good);
    if (pill.textContent !== text) pill.textContent = text;
  }
  /* Live ticks touch ONLY text nodes / state classes — never rebuild rows. */
  function patchEntry(el, e) {
    const pill = el.querySelector(':scope > .fl-pill');
    if (e.type === 'radio') {
      const r = e.data, up = !!r.up;
      el.classList.toggle('is-up', up);
      el.classList.toggle('is-off', !up);
      const nameSpan = el.querySelector('.fl-radio-iface-name > span');
      const name = 'WIFI ' + (F.bandShort ? F.bandShort(r.band) : String(r.band || '')) +
        ' · ' + (r.ssid || r.id || '—');
      if (nameSpan && nameSpan.textContent !== name) nameSpan.textContent = name;
      const bits = [];
      if (r.channel) bits.push('CH ' + r.channel);
      if (r.width) bits.push(shortWidth(r.width));
      bits.push(F.fmt(F._('%d 终端'), r.clients || 0));
      const sub = el.querySelector('.fl-radio-iface-sub');
      if (sub && sub.textContent !== bits.join(' · ')) sub.textContent = bits.join(' · ');
      const detail = [];
      if (r.proto) detail.push(F.fmt(F._('协议 %s'), r.proto));
      if (r.txpower) detail.push(F.fmt(F._('发射功率 %s dBm'), r.txpower));
      if (r.noise) detail.push(F.fmt(F._('底噪 %s dBm'), r.noise));
      if (r.id) detail.push(r.id + (r.iface ? ' / ' + r.iface : ''));
      if (sub) sub.title = detail.join(' · ');
      setPill(pill, up, up ? F._('运行中') : F._('已禁用'));
    } else {
      const i = e.data, isWan = /^WAN/i.test(String(i.name || ''));
      const sub = el.querySelector('.fl-iface-sub');
      const prefix = [i.proto, i.dev].filter(Boolean).join(' · ');
      const full = ifaceAddr(i);
      const tpl = (prefix && full) ? prefix + ' · ' : prefix;
      if (sub) {
        if (sub.dataset.tpl !== tpl) {
          sub.dataset.tpl = tpl;
          if (sub.firstChild && sub.firstChild.nodeType === 3) sub.firstChild.nodeValue = tpl;
          else sub.insertBefore(document.createTextNode(tpl), sub.firstChild);
          if (!tpl && sub.firstChild && sub.firstChild.nodeType === 3 && !sub.firstChild.nodeValue) {
            sub.removeChild(sub.firstChild);
          }
        }
        const txt = full;
        const addr = sub.querySelector('span');
        if (!txt) {
          if (addr) addr.remove();
        } else if (addr) {
          if (addr.textContent !== txt) addr.textContent = txt;
          addr.classList.toggle('fl-private', isWan);
        } else {
          sub.appendChild(F.el('span', isWan ? 'fl-private' : '', txt));
        }
        sub.title = ifaceSubText(i);
      }
      const strong = el.querySelector('.fl-iface-left strong');
      if (strong && strong.textContent !== String(i.name || '')) strong.textContent = i.name;
      setPill(pill, i.state === 'up', i.state === 'up' ? F._('已连接') : F._('待机'));
    }
  }
  function syncIfaceRows(container, entries, limit) {
    if (!container) return;
    const target = limit > 0 ? entries.slice(0, limit) : entries;
    const keys = target.map(entryKey).join('|');
    if (container.dataset.keys !== keys) {
      container.dataset.keys = keys;
      container.innerHTML = '';
      if (!target.length) {
        container.appendChild(F.el('div', 'fl-iface-empty', F._('暂无接口数据')));
      } else {
        target.forEach(e => container.appendChild(e.type === 'radio' ? radioRow(e.data) : ifaceRow(e.data)));
      }
      return;
    }
    const kids = container.children;
    target.forEach((e, idx) => { if (kids[idx]) patchEntry(kids[idx], e); });
  }

  /* ---- Drawer rows: richer fields, identical incremental-update discipline ---- */
  function drawerCopyRow(tag, addr, priv) {
    const line = F.el('div', 'fl-iface-drawer-addr');
    line.appendChild(F.el('span', 'fl-iface-drawer-addr-tag', tag));
    const btn = F.el('button', 'fl-copy-pill mono' + (priv ? ' fl-private-copy' : ''));
    btn.type = 'button';
    btn.title = F._('点击复制');
    btn.dataset.copy = addr;
    btn.appendChild(F.el('span', priv ? 'fl-private' : '', addr));
    btn.appendChild(F.icon('copy', 'fl-ico-sm fl-copy-ico'));
    if (priv) btn.appendChild(F.icon('lock', 'fl-ico-sm fl-lock-ico'));
    line.appendChild(btn);
    return line;
  }
  function drawerKv(key, label, value, priv) {
    const kv = F.el('div', 'fl-iface-drawer-kv');
    kv.appendChild(F.el('span', 'fl-iface-drawer-kv-label', label));
    const val = F.el('span', 'fl-iface-drawer-kv-val' + (priv ? ' fl-private' : ''), value);
    val.dataset.kv = key;
    kv.appendChild(val);
    return kv;
  }
  /* Optional telemetry is rendered ONLY when the backend actually reports it. */
  function drawerModel(e) {
    if (e.type === 'radio') {
      const r = e.data, up = !!r.up;
      const bits = [];
      if (r.channel) bits.push('CH ' + r.channel);
      if (r.width) bits.push(shortWidth(r.width));
      bits.push(F.fmt(F._('%d 终端'), r.clients || 0));
      const extra = [];
      if (r.proto) extra.push({ key: 'proto', label: F._('协议'), val: String(r.proto) });
      if (r.txpower) extra.push({ key: 'txpower', label: F._('发射功率'), val: r.txpower + ' dBm' });
      if (r.noise) extra.push({ key: 'noise', label: F._('底噪'), val: r.noise + ' dBm' });
      return {
        name: 'WIFI ' + (F.bandShort ? F.bandShort(r.band) : String(r.band || '')) +
          ' · ' + (r.ssid || r.id || '—'),
        wifi: true, good: up, pill: up ? F._('运行中') : F._('已禁用'),
        meta: bits.join(' · '), addrs: [], extra: extra
      };
    }
    const i = e.data, up = i.state === 'up', isWan = /^WAN/i.test(String(i.name || ''));
    const meta = [i.proto, i.dev].filter(Boolean).join(' · ');
    const v4 = !isV6Addr(i.addr) ? String(i.addr || '') : String(i.ipv4 || '');
    const v6 = String(i.ipv6 || (isV6Addr(i.addr) ? i.addr : ''));
    const addrs = [];
    if (v4) addrs.push({ tag: 'IPv4', addr: v4, priv: isWan });
    if (v6 && v6 !== v4) addrs.push({ tag: 'IPv6', addr: v6, priv: isWan });
    const extra = [];
    if (i.mac) extra.push({ key: 'mac', label: 'MAC', val: i.mac, priv: true });
    if (i.mtu) extra.push({ key: 'mtu', label: 'MTU', val: String(i.mtu) });
    if (Number(i.uptime) > 0) extra.push({ key: 'uptime', label: F._('在线时长'), val: fmtUptime(i.uptime) });
    if (i.rx != null || i.tx != null) {
      extra.push({ key: 'rx', label: F._('累计接收'), val: fmtBytes(i.rx) });
      extra.push({ key: 'tx', label: F._('累计发送'), val: fmtBytes(i.tx) });
    }
    return {
      name: String(i.name || ''), wifi: false, good: up,
      pill: up ? F._('已连接') : F._('待机'),
      meta: meta, addrs: addrs, extra: extra
    };
  }
  function patchDrawerItem(item, e) {
    const m = drawerModel(e);
    const nameSpan = item.querySelector('.fl-iface-drawer-name > span');
    if (nameSpan && nameSpan.textContent !== m.name) nameSpan.textContent = m.name;
    const wifiIco = item.querySelector('.fl-iface-drawer-name > svg');
    if (wifiIco) wifiIco.style.display = m.wifi ? '' : 'none';
    setPill(item.querySelector(':scope > .fl-iface-drawer-item-top > .fl-pill'), m.good, m.pill);
    const meta = item.querySelector('.fl-iface-drawer-meta');
    if (meta && meta.textContent !== m.meta) meta.textContent = m.meta;
    const addrsEl = item.querySelector('.fl-iface-drawer-addrs');
    const extraEl = item.querySelector('.fl-iface-drawer-extra');
    const sig = JSON.stringify([m.addrs, m.extra]);
    if (addrsEl.dataset.sig !== sig) {
      addrsEl.dataset.sig = sig;
      addrsEl.innerHTML = '';
      m.addrs.forEach(a => addrsEl.appendChild(drawerCopyRow(a.tag, a.addr, a.priv)));
      extraEl.innerHTML = '';
      m.extra.forEach(x => extraEl.appendChild(drawerKv(x.key, x.label, x.val, x.priv)));
      return;
    }
    /* Same field shape: only value nodes change, preserving DOM & scroll. */
    const addrBtns = addrsEl.querySelectorAll('.fl-copy-pill');
    m.addrs.forEach((a, idx) => {
      const btn = addrBtns[idx];
      if (!btn) return;
      if (btn.dataset.copy !== a.addr) btn.dataset.copy = a.addr;
      const span = btn.querySelector('span');
      if (span) {
        if (span.textContent !== a.addr) span.textContent = a.addr;
        span.classList.toggle('fl-private', !!a.priv);
      }
    });
    const kvVals = extraEl.querySelectorAll('.fl-iface-drawer-kv-val');
    m.extra.forEach((x, idx) => {
      const val = kvVals[idx];
      if (!val) return;
      if (val.textContent !== x.val) val.textContent = x.val;
      val.classList.toggle('fl-private', !!x.priv);
    });
  }
  function drawerItem(e) {
    const item = F.el('div', 'fl-iface-drawer-item');
    const name = F.add(F.el('div', 'fl-iface-drawer-name'), [
      e.type === 'radio' ? F.icon('wifi', 'fl-radio-iface-ico', '1.75', 14) : null,
      F.el('span', '', '')
    ].filter(Boolean));
    const top = F.add(F.el('div', 'fl-iface-drawer-item-top'), [name, F.el('span', 'fl-pill', '')]);
    F.add(item, [top, F.el('div', 'fl-iface-drawer-meta', ''),
      F.el('div', 'fl-iface-drawer-addrs'), F.el('div', 'fl-iface-drawer-extra')]);
    patchDrawerItem(item, e);
    return item;
  }
  function syncDrawerRows(entries) {
    if (!ifaceDrawerBody) return;
    const keys = entries.map(entryKey).join('|');
    if (ifaceDrawerBody.dataset.keys !== keys) {
      ifaceDrawerBody.dataset.keys = keys;
      ifaceDrawerBody.innerHTML = '';
      if (!entries.length) {
        ifaceDrawerBody.appendChild(F.el('div', 'fl-iface-empty', F._('暂无接口数据')));
        return;
      }
      entries.forEach(e => ifaceDrawerBody.appendChild(drawerItem(e)));
      return;
    }
    const kids = ifaceDrawerBody.children;
    entries.forEach((e, idx) => { if (kids[idx]) patchDrawerItem(kids[idx], e); });
  }

  function updateIfaces() {
    if (!ifaceBody) return;
    const s = F.snapshot();
    const all = Array.isArray(s.interfaces) ? s.interfaces : [];
    const w = F.wireless(s);
    const radios = w ? w.radios.slice().sort((a, b) => radioRank(a) - radioRank(b)) : [];

    /* UP/online first (stable within each group), standby/disconnected below. */
    const sorted = all.slice().sort((a, b) =>
      (a.state === 'up' ? 0 : 1) - (b.state === 'up' ? 0 : 1));

    const entries = [];
    sorted.forEach(i => entries.push({ type: 'iface', online: i.state === 'up', data: i }));
    radios.forEach(r => entries.push({ type: 'radio', online: !!r.up, data: r }));
    entries.sort((a, b) => Number(b.online) - Number(a.online));
    ifaceEntries = entries;

    const badge = F.fmt(F._('%d/%d 在线'), entries.filter(e => e.online).length, entries.length);
    if (ifacePillCount && ifacePillCount.textContent !== badge) ifacePillCount.textContent = badge;
    if (ifaceDrawerBadge && ifaceDrawerBadge.textContent !== badge) ifaceDrawerBadge.textContent = badge;

    syncIfaceRows(ifaceBody, entries, IFACE_DEFAULT_N);
    if (ifaceOpen) syncDrawerRows(entries);
  }

  F.initTelemetry = function (mount) {
    const row = F.el('div', 'fl-grid-row fl-grid-telemetry');
    F.add(row, [trafficPanel(), infoPanel(), interfacesPanel()]);
    mount.appendChild(row);
    updateChart(); updateInfo(); updateIfaces();
    document.addEventListener('flux:tick', () => {
      if (!refresh) return;
      updateChart(); updateInfo(); updateIfaces();
    });
    document.addEventListener('flux:privacy', syncPrivacyViews);
    document.addEventListener('click', () => setTimeout(syncPrivacyViews, 0));
  };
})(window.Flux);



/* ---- 06b-profiles.js ---- */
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


/* ---- 07-clients.js ---- */
/* luci-theme-flux — client table + slide-over detail drawer */
(function (F) {
  'use strict';

  let tbody, tabs, panel, flowHead, range7Btn, acctWarn, selectedId = null, drawerTrend = 'live';
  let mediumMenu = null;
  let footerEl = null, footCount = null, footRate = null;
  const REPO_URL = 'https://github.com/waynesg/luci-theme-flux';
  /* Default 10-device page.  listExpanded is panel-lifetime state: routine
     1s ticks, tab/range switches and search filtering never reset it. */
  const PAGE_SIZE = 10;
  let listExpanded = false, moreWrap = null, moreBtn = null, moreLabel = null;

  /* Quick-search state (方案二: collapsible magnifier capsule).  The search
     box lives in the panel head, which is built ONCE by clientPanel(); tick
     refreshes only rebuild tbody, so this closure state survives redraws. */
  let searchQuery = '';
  let searchBox = null, searchInput = null, searchClear = null, searchBtn = null;

  /* Desktop equal-height fitter.  The clients card borrows its height from
     the hardware card, so the leftover scroll viewport is rarely an exact
     multiple of a row.  Without quantising, the last device is sliced in
     half by the card border.  The CSS scrollport already reserves 12px above
     the border; we spread that exact viewport over an integer number of rows
     and keep a further 12px content gutter.  Mandatory snap then makes every
     resting position show whole rows only, with a permanent bottom gap. */
  const CLIENT_BOTTOM_GAP = 12;
  let fitCount = -1, fitViewport = -1, fitEnv = '', fitRO = null;

  /* v3.9.159 — per-row DOM reuse.  A live tick fires every second; the old
     renderTable blew away `tbody.innerHTML` and rebuilt every row (device
     icon SVG, access capsule, two sparkline SVGs, rates, totals).  On a busy
     router with 40+ clients that is hundreds of SVG nodes churned per second,
     which on mobile browsers reads as the whole list "resetting" each tick.
     Keep one row node per client id and only rebuild a row when its visible
     signature actually changes; untouched rows are never detached, so there
     is no flash and no focus/scroll loss.

     v3.9.160 — the cache key is now a generic slot key, not strictly a client
     id: normal rows use "row:<id>", while the few-device helper nodes use
     fixed keys ("div:recent", "tip:few").  This lets the separator and tip be
     reused across ticks too, so they never blink on the sparse-device view. */
  const rowCache = new Map();   // slotKey -> { el, sig }

  /* Build the full haystack for one client across every identity field the
     user can search by: Flux alias, custom/DHCP hostname, dynamic hostname,
     IPv4 (incl. a trailing-octet query like ".137") and MAC (colon-insensitive).
     Everything is lower-cased; MAC separators are stripped in both haystack
     and needle so "a4:83" and "a483" both match. */
  function clientHaystack(c) {
    const s = F.snapshot() || {};
    const profile = (F.Profiles && F.Profiles.get) ? F.Profiles.get(c) : {};
    const raw = [
      profile.alias,
      (F.Profiles && F.Profiles.primaryName) ? F.Profiles.primaryName(c) : (c.name || ''),
      c.hostname, c.name,
      (F.Profiles && F.Profiles.subtitle) ? F.Profiles.subtitle(c) : '',
      c.ip, c.mac, c.id
    ];
    const parts = [];
    raw.forEach(v => { if (v != null) parts.push(String(v).toLowerCase()); });
    const joined = parts.join(' ');
    return joined + ' ' + joined.replace(/[:\-.]/g, '');
  }
  function queryMatches(c, q) {
    if (!q) return true;
    const needle = String(q).toLowerCase().trim();
    if (!needle) return true;
    const hay = clientHaystack(c);
    if (hay.indexOf(needle) !== -1) return true;
    /* MAC fuzzy: strip separators from the needle too (e.g. "a4:83" → "a483"). */
    const compact = needle.replace(/[:\-.]/g, '');
    return compact.length >= 2 && hay.indexOf(compact) !== -1;
  }
  function toggleSearch(open) {
    if (!searchBox) return;
    const want = (open == null) ? !searchBox.classList.contains('is-open') : !!open;
    searchBox.classList.toggle('is-open', want);
    searchBtn.setAttribute('aria-expanded', want ? 'true' : 'false');
    if (want) { try { searchInput.focus(); } catch (e) {} }
    else if (!searchQuery) { /* already collapsed */ }
  }
  function clearSearch(collapse) {
    searchQuery = '';
    if (searchInput) searchInput.value = '';
    if (searchClear) searchClear.classList.remove('is-visible');
    renderTable();
    if (collapse) toggleSearch(false);
  }
  function buildSearchBox() {
    const box = F.el('div', 'fl-client-search');
    searchBtn = F.el('button', 'fl-client-search-btn');
    searchBtn.type = 'button';
    searchBtn.title = F._('搜索设备（/）');
    searchBtn.setAttribute('aria-label', F._('搜索设备'));
    searchBtn.setAttribute('aria-expanded', 'false');
    searchBtn.appendChild(F.icon('search', 'fl-client-search-ico'));
    searchBtn.onclick = e => { e.stopPropagation(); toggleSearch(true); };

    const inputWrap = F.el('span', 'fl-client-search-inputwrap');
    inputWrap.appendChild(F.icon('search', 'fl-client-search-ico fl-client-search-ico-in'));
    searchInput = F.el('input', 'fl-client-search-input');
    searchInput.type = 'text';
    searchInput.placeholder = F._('搜索设备 / IP / MAC...');
    searchInput.setAttribute('aria-label', F._('搜索设备 / IP / MAC'));
    searchInput.autocomplete = 'off';
    searchInput.spellcheck = false;
    searchInput.oninput = () => {
      searchQuery = searchInput.value;
      if (searchClear) searchClear.classList.toggle('is-visible', !!searchQuery);
      renderTable();
    };
    searchInput.onfocus = () => { searchBox.classList.add('is-focused'); };
    searchInput.onblur = () => {
      searchBox.classList.remove('is-focused');
      /* Collapse only when empty; keep open while a query is present. */
      if (!searchInput.value) toggleSearch(false);
    };
    searchClear = F.el('button', 'fl-client-search-clear', '×');
    searchClear.type = 'button';
    searchClear.title = F._('清空搜索');
    searchClear.setAttribute('aria-label', F._('清空搜索'));
    searchClear.onclick = e => { e.stopPropagation(); clearSearch(false); try { searchInput.focus(); } catch (err) {} };
    inputWrap.appendChild(searchInput);
    inputWrap.appendChild(searchClear);
    searchBox = box;
    F.add(box, [searchBtn, inputWrap]);
    return box;
  }

  /* Global "/" shortcut — focus the client search when no other field owns
     focus. Bound once; ignores typing inside inputs/textareas/contenteditable. */
  let searchKeyBound = false;
  function bindSearchShortcut() {
    if (searchKeyBound) return;
    searchKeyBound = true;
    document.addEventListener('keydown', e => {
      if (!searchBox) return;
      const t = e.target;
      const tag = t && t.tagName ? String(t.tagName).toLowerCase() : '';
      const typing = tag === 'input' || tag === 'textarea' || (t && t.isContentEditable);
      if (e.key === '/' && !typing) {
        e.preventDefault(); toggleSearch(true); return;
      }
      if (e.key === 'Escape' && (typing ? t === searchInput : searchBox.classList.contains('is-open'))) {
        e.preventDefault(); clearSearch(true);
        if (typing) try { t.blur(); } catch (err) {}
      }
    });
  }

  /* 账本积累天数：纯净设备从 1 天起算，满 7 天后才是完整周期。
     历史不足时用真实天数标注，不假装已经统计满 7 天。 */
  function histDays(s) {
    return Math.max(0, Math.min(7, Number((s && s.historyDays) || 0) || 0));
  }
  /* v3.9.175 — one complete msgid per sentence.  The old fragments
     ("Last 7 days" + "Download") produced "Last 7 daysDownload" in English.
     The translated template now owns the space and the abbreviated "7d". */
  function weekTitle(s) {
    const d = histDays(s);
    return (d > 0 && d < 7) ? F.fmt(F._('近 %d 天'), d) : F._('近 7 天');
  }
  function weekStatTitle(s, kind) {
    const tpl = kind === 'rx' ? F._('%s 下载') : (kind === 'tx' ? F._('%s 上传') : F._('%s 总计'));
    return F.fmt(tpl, weekTitle(s));
  }
  let activeTab = 'online', clientRange = 'today';

  /* wlan* interfaces are wireless.  The live bridge often flattens every
     client to br-lan, so well-known portable names (iPhone / Watch / phone)
     take priority over that generic bridge interface and still read Wi-Fi. */
  function isWirelessClient(c) {
    const iface = String(c.iface || '').toLowerCase();
    if (/^wlan/.test(iface)) return true;
    if (/iphone|phone|watch|手环|手机|android|galaxy/i.test(String(c.name || ''))) return true;
    if (/^(br-lan|br[0-9]|eth[0-9]|lan[0-9])/.test(iface)) return false;
    return c.wireless === true;
  }
  F.isWirelessClient = isWirelessClient;

  /* One authoritative icon name per client: manual profile > auto-detect. */
  function clientIcon(c, s) {
    if (F.Profiles) return F.Profiles.iconName(c);
    const n = String((c && (c.hostname || c.name)) || '') + ' ' +
              String((s && s.clientNames && s.clientNames[c.id]) || '');
    return (typeof F.detectDeviceIcon === 'function' && F.detectDeviceIcon(n, c && c.mac)) ||
           c.icon || 'iot';
  }

  /* Final column ('在线时长'): derived from the snapshot's first-seen epoch
     (c.since) so it needs no extra backend field.  Compact tiers down to
     seconds: 3d 14h / 45m / 12s; offline or missing since → '--'. */
  function fmtDur(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600),
          m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'm';
    if (m > 0) return m + 'm';
    return s + 's';
  }
  function rowUptimeText(c, nowSec) {
    if (!c.online) return '--';
    const since = Number(c.since) || 0;
    if (since <= 0) return '--';
    const elapsed = nowSec - since;
    if (!isFinite(elapsed) || elapsed < 0) return '--';
    return fmtDur(elapsed);
  }

  function clientPanel() {
    const sec = F.el('section', 'fl-panel fl-clients');
    const head = F.el('div', 'fl-panel-head fl-clients-head');
    head.appendChild(
      F.add(F.el('div', 'fl-panel-title'), [
        F.icon('devices', 'fl-title-ico'),
        F.add(F.el('div', 'fl-panel-title-stack'), [
          F.el('strong', '', F._('客户端')),
          F.el('span', 'fl-panel-sub', F._('终端接入与流量'))
        ])
      ])
    );
    /* Online/offline sits immediately right of the title (16px); the time
       switch is pushed to the far right edge of the panel. */
    tabs = F.el('div', 'fl-segment fl-clients-tabs');
    [['online', F._('在线')], ['offline', F._('离线')]].forEach(([v, label]) => {
      const b = F.el('button', 'fl-seg', label); b.type = 'button'; b.dataset.f = v;
      b.onclick = () => { switchTab(v); };
      if (v === activeTab) b.classList.add('is-active');
      tabs.appendChild(b);
    });
    head.appendChild(tabs);
    /* Quick-search capsule sits immediately LEFT of the time switch (8px gap).
       The range segment keeps margin-left:auto so both controls hug the right
       edge with the search button directly adjacent to the toggle. */
    head.appendChild(buildSearchBox());
    const rangeSeg = F.el('div', 'fl-segment fl-clients-range');
    [['today', F._('今日')], ['7d', F._('近 7 天')]].forEach(([v, label]) => {
      const b = F.el('button', 'fl-seg' + (v === clientRange ? ' is-active' : ''), label); b.type = 'button';
      if (v === '7d') range7Btn = b;
      b.onclick = () => {
        clientRange = v;
        F.$$('.fl-seg', rangeSeg).forEach(x => x.classList.toggle('is-active', x === b));
        if (flowHead) flowHead.textContent = v === '7d'
          ? F.fmt(F._('%s 流量'), weekTitle(F.snapshot())) : F._('今日流量');
        renderTable();
      };
      rangeSeg.appendChild(b);
    });
    head.appendChild(rangeSeg);
    sec.appendChild(head);

    /* Shown only when the router cannot do conntrack byte accounting — the
       one hard prerequisite.  Hidden by default so healthy layouts are
       pixel-identical to before. */
    acctWarn = F.el('div', 'fl-acct-warn',
      F._('当前固件未启用连接计费（nf_conntrack_acct），客户端流量暂不可用'));
    acctWarn.style.display = 'none';
    sec.appendChild(acctWarn);

    const table = F.el('div', 'fl-table');
    const th = F.el('div', 'fl-tr fl-th');
    /* 7 columns: device · MAC (desktop/laptop) · access (Wi-Fi / 有线, plus
       Wi-Fi RSSI pill) · download · upload · today total · uptime (last).
       Uptime hides on narrow laptops (<1280px); MAC + uptime hide on phone
       cards (<=768px), so header and rows always share the same tracks. */
    const heads = [
      { label: F._('设备') },
      { label: F._('MAC 地址'), cls: 'fl-mac-cell' },
      { label: F._('接入方式') },
      { label: F._('下载') },
      { label: F._('上传') },
      { label: clientRange === '7d' ? F._('近 7 天流量') : F._('今日流量'), right: true, flow: true },
      { label: F._('在线时长'), cls: 'fl-uptime-cell', right: true }
    ];
    heads.forEach(h => {
      const c = F.el('div', 'fl-td' + (h.cls ? ' ' + h.cls : ''), h.label);
      if (h.right) c.style.textAlign = 'right';
      if (h.flow) flowHead = c;
      th.appendChild(c);
    });
    table.appendChild(th);
    /* The scroll shell is a relative flex box with no intrinsic content
       height; the list inside it is absolutely positioned. This keeps 28+
       device rows from stretching the bottom grid row — the hardware card's
       natural height remains the sole baseline and both card bottoms align. */
    const scrollShell = F.el('div', 'fl-client-scroll-shell');
    tbody = F.el('div', 'fl-tbody');
    scrollShell.appendChild(tbody);
    table.appendChild(scrollShell);
    sec.appendChild(table);
    moreWrap = F.el('div', 'fl-client-more-wrap');
    moreBtn = F.el('button', 'fl-client-more-btn');
    moreBtn.type = 'button';
    moreLabel = F.el('span', 'fl-client-more-label');
    moreBtn.appendChild(moreLabel);
    moreBtn.appendChild(moreChevron());
    moreBtn.onclick = () => { listExpanded = !listExpanded; renderTable(); };
    moreWrap.appendChild(moreBtn);
    sec.appendChild(moreWrap);
    footerEl = buildFooter();
    sec.appendChild(footerEl);
    return sec;
  }

  /* Single-row page-bottom footer under the last client divider.
     The version is read from the cache-busted ?v= on flux.js, which is
     driven by /usr/share/flux/version — no second version constant to drift. */
  function themeVersion() {
    const scripts = document.scripts || [];
    for (let i = 0; i < scripts.length; i++) {
      const src = scripts[i].src || '';
      const m = /(?:[?&])v=([0-9A-Za-z._-]+)/.exec(src);
      if (m && /flux\.js/i.test(src)) return m[1];
    }
    return '1.2.6';
  }
  F.themeVersion = themeVersion;

  /* 14px GitHub mark, fill:currentColor so it tracks the footer ink and its
     hover highlight without a separate colour rule. */
  function githubIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'fl-footer-ico');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z');
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  }

  function buildFooter() {
    const foot = F.el('footer', 'flux-dashboard-footer');
    const left = F.el('div', 'fl-footer-left');
    left.appendChild(F.el('i', 'fl-footer-dot'));
    const text = F.el('span', 'fl-footer-text');
    footCount = F.el('span', 'fl-footer-count');
    footRate = F.el('span', 'fl-footer-rate');
    F.add(text, [footCount, footRate]);
    left.appendChild(text);
    /* Quiet brand slot doubles as the update check trigger: same low-key ink
       until a newer release is detected, then a minimal badge appears beside
       the version.  F.Updates decorates this button once built. */
    const link = F.el('button', 'fl-footer-brand');
    link.type = 'button';
    link.title = F._('检查更新');
    link.setAttribute('aria-label', F._('检查更新'));
    link.appendChild(githubIcon());
    link.appendChild(F.el('span', 'fl-footer-brand-txt', 'luci-theme-flux v' + themeVersion()));
    link.appendChild(F.el('span', 'fl-footer-update', ''));
    link.onclick = () => { if (F.Updates) F.Updates.open(); };
    F.add(foot, [left, link]);
    if (F.Updates) F.Updates.bind(link);
    return foot;
  }

  /* Footer describes what is ACTUALLY rendered on screen.  The "online" tab
     intentionally appends up to 4 recent-offline rows when few devices are
     online (see renderTable), so the visible row count can include offline
     devices — calling all of them "online devices" contradicted the tab
     badges.  Branch on the rendered online/offline breakdown instead. */
  function footerCountText(shownRows, totalRows, online, offline) {
    const paged = totalRows > PAGE_SIZE && !listExpanded;
    const cap = Math.min(shownRows, PAGE_SIZE);
    if (!offline) {
      return paged
        ? F.fmt(F._('已显示 %d / %d 台在线设备'), cap, totalRows)
        : F.fmt(F._('已显示 %d 台在线设备'), shownRows);
    }
    if (!online) {
      return paged
        ? F.fmt(F._('已显示 %d / %d 台离线设备'), cap, totalRows)
        : F.fmt(F._('已显示 %d 台离线设备'), shownRows);
    }
    return paged
      ? F.fmt(F._('已显示 %d / %d 台设备 · 在线 %d · 离线 %d'), cap, totalRows, online, offline)
      : F.fmt(F._('已显示 %d 台设备 · 在线 %d · 离线 %d'), shownRows, online, offline);
  }

  function footerRateText() {
    const ms = F.Settings && F.Settings.refreshMs ? F.Settings.refreshMs() : 1000;
    const rate = (Math.round(ms / 100) / 10) + 's';
    return ' · ' + F.fmt(F._('实时遥测 %s 刷新'), rate);
  }

  function updateFooter(s, counts, shownRows, totalRows, breakdown) {
    if (!footerEl) return;
    const bd = breakdown || { online: shownRows, offline: 0 };
    const shown = footerCountText(shownRows, totalRows, bd.online, bd.offline);
    if (footCount.textContent !== shown) footCount.textContent = shown;
    const live = footerRateText();
    if (footRate.textContent !== live) footRate.textContent = live;
    /* Daily total already lives in the top status band — do not repeat it
       here; the footer shows only the rendered device count and refresh rate. */
  }

  /* v3.9.141 — compact wireless access badge (v1.2.5 logic).  Only used when
     w is present AND the client MAC is found in the live assoc table; wired
     and unmatched clients keep the exact legacy capsule. RSSI is tabular-nums.
     Colours come from current theme variables, never v1.2.5 hardcoded hex. */
  function wirelessAccessBadge(c, w) {
    const a = F.wirelessAssoc(w, c.mac);
    if (!a) return null;
    const band = F.bandShort ? F.bandShort(a.band) : String(a.band || '');
    const is24 = /2\.4/.test(String(a.band || ''));
    const is6 = /6/.test(String(a.band || ''));
    const rssi = Number(a.rssi);
    const rssiText = isFinite(rssi) && rssi !== 0 ? (rssi + ' dBm') : '—';
    const wrap = F.el('span', 'fl-access-wifi' + (is24 ? ' is-2g4' : (is6 ? ' is-6g' : ' is-5g')));
    wrap.appendChild(F.icon('wifi', 'fl-access-ico'));
    wrap.appendChild(F.el('span', 'fl-access-band', band));
    wrap.appendChild(F.el('span', 'fl-access-rssi mono', rssiText));
    return wrap;
  }
  function assocTitle(c, w) {
    const a = F.wirelessAssoc(w, c.mac);
    if (!a) return accessText(c);
    const rate = Math.max(Number(a.txRate) || 0, Number(a.rxRate) || 0);
    const ssid = a.ssid || (F.Profiles ? F.Profiles.displayName(c) : (c.name || c.mac));
    return ssid + ' · ' + (rate ? rate + ' Mbps' : F._('无线接入'));
  }

  function switchTab(v) {
    activeTab = v;
    F.$$('.fl-seg', tabs).forEach(x => x.classList.toggle('is-active', x.dataset.f === v));
    renderTable();
  }

  /* v3.9.160 — offline recency proxy.  The native snapshot carries no
     lastSeen epoch, so "最近活跃过" is approximated with the freshest signal
     available: today's accounting first (a device that moved bytes today was
     plainly active), then weekly total, then first-seen (since) as a stable
     tiebreaker.  Sort is deterministic so the backfill set doesn't churn. */
  function recentOffline(all) {
    return all.filter(c => !c.online).slice().sort((a, b) =>
      (Number(b.today) || 0) - (Number(a.today) || 0) ||
      (Number(b.week) || 0) - (Number(a.week) || 0) ||
      (Number(b.since) || 0) - (Number(a.since) || 0));
  }

  /* Quantise the desktop list so clientHeight === N * rowHeight + 12px.
     Called only when the viewport or the slot count changes — never on every
     1s tick.  `position:absolute` is the desktop equal-height signal; the
     single-column/mobile layout deliberately falls back to natural flow. */
  function fitClientRows() {
    if (!tbody) return;
    const probe = tbody.querySelector('.fl-client-row');
    const desktop = getComputedStyle(tbody).position === 'absolute';
    const root = document.documentElement;
    const env = [root.getAttribute('data-flux-scale'),
                 root.getAttribute('data-flux-density'),
                 root.getAttribute('data-mode')].join('|');
    if (!desktop || !probe) {
      if (tbody.classList.contains('is-fitted') || tbody.style.getPropertyValue('--fl-client-row-fit')) {
        tbody.classList.remove('is-fitted');
        tbody.style.removeProperty('--fl-client-row-fit');
      }
      fitCount = tbody.children.length;
      fitViewport = tbody.clientHeight;
      fitEnv = env;
      return;
    }

    const viewport = tbody.clientHeight;
    const count = tbody.children.length;
    if (count === fitCount && viewport === fitViewport && env === fitEnv &&
        tbody.classList.contains('is-fitted')) return;
    fitCount = count;
    fitViewport = viewport;
    fitEnv = env;

    /* Measure the NATURAL height with the override temporarily lifted, then
       restore it.  Density / font-scale changes are therefore picked up from
       the live DOM instead of being hard-coded here. */
    const prev = tbody.style.getPropertyValue('--fl-client-row-fit');
    tbody.style.removeProperty('--fl-client-row-fit');
    const natural = probe.getBoundingClientRect().height;
    if (prev) tbody.style.setProperty('--fl-client-row-fit', prev);
    if (!natural || !isFinite(natural)) return;

    /* CSS already lifted the scrollport bottom by CLIENT_BOTTOM_GAP via
       `inset: 0 0 12px 0`; clientHeight is therefore the exact row canvas. */
    const usable = viewport;
    if (usable <= 0) return;
    const rows = Math.max(1, Math.round(usable / natural));
    const rowH = usable / rows;
    if (!isFinite(rowH) || rowH < 24) return;

    tbody.style.setProperty('--fl-client-row-fit', rowH.toFixed(3) + 'px');
    tbody.classList.add('is-fitted');

    alignFittedScroll();
  }

  /* Native smooth scrolling is left alone; only AFTER the gesture settles do
     we park the scrollport on the row grid.  At the very bottom the 12px
     content gutter would otherwise leave the viewport 12px off-grid, which
     shows a sliver of the previous row at the top. */
  function alignFittedScroll() {
    if (!tbody || !tbody.classList.contains('is-fitted')) return;
    const rowH = parseFloat(tbody.style.getPropertyValue('--fl-client-row-fit'));
    if (!rowH || !isFinite(rowH)) return;
    const max = tbody.scrollHeight - tbody.clientHeight;
    let target = Math.round(tbody.scrollTop / rowH) * rowH;
    if (target > max) target = Math.floor(max / rowH) * rowH;
    if (Math.abs(target - tbody.scrollTop) <= 0.5) return;
    const behavior = tbody.style.scrollBehavior;
    tbody.style.scrollBehavior = 'auto';
    tbody.scrollTop = target;
    tbody.style.scrollBehavior = behavior;
  }

  function bindClientFit() {
    if (fitRO || !tbody) return;
    tbody.addEventListener('scrollend', alignFittedScroll);
    if (typeof ResizeObserver === 'function') {
      fitRO = new ResizeObserver(() => fitClientRows());
      fitRO.observe(tbody);
      if (tbody.parentElement) fitRO.observe(tbody.parentElement);
    } else {
      window.addEventListener('resize', fitClientRows);
    }
  }

  /* Patch the per-second changing fields of an existing row in place:
     live rate text, idle state, sparkline paths, today/week total.  Uptime
     is patched separately below.  No row or SVG node is rebuilt on a tick. */
  function patchRowLive(row, c, sparkMax) {
    if (!row) return;
    const cells = row.querySelectorAll('.fl-rate-cell');
    const rxIdle = !(c.rx > 0), txIdle = !(c.tx > 0);
    const rxTxt = cells[0] && cells[0].querySelector('.rx');
    const txTxt = cells[1] && cells[1].querySelector('.tx');
    if (rxTxt && rxTxt.textContent !== F.rate(c.rx)) rxTxt.textContent = F.rate(c.rx);
    if (txTxt && txTxt.textContent !== F.rate(c.tx)) txTxt.textContent = F.rate(c.tx);
    if (cells[0]) cells[0].classList.toggle('is-idle', rxIdle);
    if (cells[1]) cells[1].classList.toggle('is-idle', txIdle);
    [['rx', c.rxSeries, rxIdle, 'var(--rate-rx)'],
     ['tx', c.txSeries, txIdle, 'var(--rate-tx)']].forEach((p, i) => {
      const holder = cells[i];
      if (!holder) return;
      const svg = holder.querySelector('.fl-spark');
      const series = F.RateHistory.chrono(p[1]).slice(-F.RateHistory.N);
      if (svg && svg._fluxPatch && svg._fluxPatch(series, sparkMax)) return;
      const fresh = F.sparkline(series, p[2] ? 'var(--offline-ink)' : p[3],
        { width: 70, height: 20, flat: p[2], max: sparkMax });
      if (svg) svg.replaceWith(fresh); else holder.insertBefore(fresh, holder.firstChild);
    });
    const total = row.querySelector('.fl-today');
    const totTxt = F.bytes(clientRange === '7d' ? (Number(c.week) || 0) : (Number(c.today) || 0));
    if (total && total.textContent !== totTxt) total.textContent = totTxt;
  }

  function renderTable() {
    if (!tbody) return;
    const s = F.snapshot();
    const w = F.wireless(s);
    const wLabel = weekTitle(s);
    if (flowHead && clientRange === '7d') flowHead.textContent = F.fmt(F._('%s 流量'), wLabel);
    if (range7Btn) range7Btn.textContent = wLabel;
    if (acctWarn) acctWarn.style.display = (Number(s.ctAcct) === 1 || s.ctAcct == null) ? 'none' : '';
    /* Defensive: a malformed/transient snapshot must never throw here and
       leave a half-rendered table (the old counts would then disagree with
       the empty body). */
    const allClients = Array.isArray(s.clients) ? s.clients : [];
    /* Shared mini-chart axis: peak across every online device's rate history,
       floored at 100 Kbps (102400 bps) so a 240 bps / 1.9 Kbps idle device
       stays low instead of auto-fitting its own tiny max into a full-height
       colour block.  Series are in Kbps (bps/1024) — hence the 100 floor. */
    let peakKbps = 0;
    allClients.forEach(c => {
      if (!c.online) return;
      (c.rxSeries || []).forEach(v => { if (v > peakKbps) peakKbps = v; });
      (c.txSeries || []).forEach(v => { if (v > peakKbps) peakKbps = v; });
    });
    const sparkMax = Math.max(peakKbps, 100);
    const searching = !!searchQuery && !!searchQuery.trim();

    /* Always refresh the counts FIRST, including on the empty path, so the
       tabs can never show stale numbers above a "暂无设备" body. */
    const counts = { online: allClients.filter(c => c.online).length, offline: allClients.filter(c => !c.online).length };
    F.$$('.fl-seg', tabs).forEach(b => {
      const v = b.dataset.f;
      if (counts[v] != null) b.textContent = F.fmt(v === 'online' ? F._('在线 %d') : F._('离线 %d'), counts[v]);
    });
    /* One shared timestamp for this render pass so every row's uptime agrees. */
    const nowSec = Math.floor(Date.now() / 1000);

    /* Build the ordered render plan.  Each slot has a stable key so its DOM
       node can be reused across ticks: device rows use "row:<id>", the
       few-device helpers use fixed keys.  Only the 在线 tab and a non-search
       view get the sparse helpers — 离线 tab and cross-state search keep the
       exact legacy list. */
    /* Default order: today's traffic descending, so the heaviest talkers
       stay at the top instead of DHCP-lease order.  Name/MAC breaks ties. */
    const byToday = (a, b) => (Number(b.today) || 0) - (Number(a.today) || 0)
      || String(a.name || a.mac || '').localeCompare(String(b.name || b.mac || ''));

    const plan = [];
    if (searching) {
      /* Cross-state global search: ignore the online/offline tab entirely and
         run the multi-field match over the FULL client set. */
      allClients.filter(c => queryMatches(c, searchQuery)).sort(byToday)
        .forEach(c => plan.push({ key: 'row:' + c.id, kind: 'row', c }));
    } else if (activeTab === 'online') {
      allClients.filter(c => c.online).sort(byToday)
        .forEach(c => plan.push({ key: 'row:' + c.id, kind: 'row', c }));
      /* v3.9.160 — few-device smart fill.  Online <= 4 AND offline devices
         exist: append a compact 近期离线 separator + up to 4 recent offline
         rows so the left card no longer leaves a big blank beside the hardware
         card.  Target ~5–6 visible rows. */
      if (counts.online <= 4 && counts.offline > 0) {
        plan.push({ key: 'div:recent', kind: 'divider', count: counts.offline });
        const want = Math.min(4, Math.max(1, 6 - counts.online));
        recentOffline(allClients).slice(0, want)
          .forEach(c => plan.push({ key: 'row:' + c.id, kind: 'row', c }));
      }
    } else {
      allClients.filter(c => !c.online).sort(byToday)
        .forEach(c => plan.push({ key: 'row:' + c.id, kind: 'row', c }));
    }

    /* Whole-network tip: only when online+offline total is tiny (<= 3).  It
       sits at the very bottom of the list in any non-search tab. */
    const total = counts.online + counts.offline;
    if (!searching && total > 0 && total <= 3) {
      plan.push({ key: 'tip:few', kind: 'tip' });
    }

    /* Default 10-device page.  Keep the full row count for the footer and
       the expand control, then truncate only the rendered slots.  Helpers
       (recent-offline divider / few-device tip) only appear below 5 rows,
       so the first PAGE_SIZE slots are always device rows. */
    const totalRows = plan.filter(slot => slot.kind === 'row').length;
    if (!listExpanded && totalRows > PAGE_SIZE) {
      let seen = 0;
      for (let i = 0; i < plan.length; i++) {
        if (plan[i].kind === 'row' && ++seen === PAGE_SIZE) { plan.length = i + 1; break; }
      }
    }
    const shownRows = plan.filter(slot => slot.kind === 'row').length;
    const shownOnline = plan.filter(slot => slot.kind === 'row' && slot.c.online).length;
    const breakdown = { online: shownOnline, offline: shownRows - shownOnline };
    syncMoreButton(totalRows);

    if (!plan.length) {
      rowCache.clear();
      tbody.innerHTML = '';
      if (searching) {
        const empty = F.el('div', 'fl-empty fl-search-empty');
        empty.appendChild(F.el('div', 'fl-search-empty-msg', F._('未找到匹配的终端设备')));
        const cb = F.el('button', 'fl-search-empty-btn', F._('清空搜索'));
        cb.type = 'button';
        cb.onclick = () => { clearSearch(true); };
        empty.appendChild(cb);
        tbody.appendChild(empty);
      } else {
        tbody.appendChild(F.el('div', 'fl-empty', F._('暂无设备')));
      }
      fitClientRows();
      updateFooter(s, counts, 0, 0, { online: 0, offline: 0 });
      return;
    }

    /* Signature of every value a slot renders.  Unchanged => reuse the node
       (including sparkline SVGs) as-is, no detach/reflow flash.  Helper slots
       fold their small dynamic state (offline count) into the signature. */
    /* Live numbers (rate / today / sparkline / uptime) are excluded from the
       signature and patched in place by patchRowLive(); including them made
       every row rebuild its DOM and both SVGs on every 1s tick. */
    const sigOf = c => JSON.stringify([
      c.id, c.name, c.mac, c.ip, c.online, c.band, c.signal, c.rssi,
      clientRange, searchQuery && searching,
      F.MediumOverride ? [F.MediumOverride.override(c), F.MediumOverride.effective(c)] : null,
      selectedId === c.id, w ? [w.name, w.ssid] : null,
      F.Profiles && F.Profiles.primaryName ? F.Profiles.primaryName(c) : null,
      F.Profiles && F.Profiles.subtitle ? F.Profiles.subtitle(c) : null
    ]);
    const sigFor = slot => slot.kind === 'row' ? sigOf(slot.c)
      : (slot.kind === 'divider' ? 'div:' + slot.count : 'tip:v1');

    const wanted = new Set();
    plan.forEach((slot, index) => {
      wanted.add(slot.key);
      const sig = sigFor(slot);
      let entry = rowCache.get(slot.key);
      if (entry && entry.sig === sig) {
        // Fast path: patch live numbers in place, reorder only on drift.
        if (slot.kind === 'row') patchRowLive(entry.el, slot.c, sparkMax);
        const cur = tbody.children[index];
        if (cur !== entry.el) tbody.insertBefore(entry.el, cur || null);
        return;
      }
      let node;
      if (slot.kind === 'row') {
        node = buildRow(slot.c, w, searching, sparkMax, nowSec);
        node.dataset.id = slot.c.id;
      } else if (slot.kind === 'divider') {
        node = buildRecentDivider(slot.count);
      } else {
        node = buildFewTip();
      }
      node.dataset.slot = slot.key;
      if (entry) { entry.el.replaceWith(node); entry.sig = sig; entry.el = node; }
      else rowCache.set(slot.key, { el: node, sig });
      const cur = tbody.children[index];
      if (cur !== node) tbody.insertBefore(node, cur || null);
    });
    // Drop slots that left the render plan.
    rowCache.forEach((entry, key) => {
      if (!wanted.has(key)) { if (entry.el.parentNode) entry.el.parentNode.removeChild(entry.el); rowCache.delete(key); }
    });
    /* The 近期离线终端 divider owns the only seam above its heading.  Drop the
       preceding row's solid bottom border so it never stacks with the divider's
       dashed top border; recomputed every tick so reused nodes stay in sync. */
    for (let i = 0; i < tbody.children.length - 1; i++) {
      const el = tbody.children[i], next = tbody.children[i + 1];
      el.classList.toggle('fl-before-seam', next.classList.contains('fl-client-divider'));
    }
    /* Uptime ticks at 1s granularity: patch the text in place instead of
       including it in sigOf (which would rebuild every row + sparkline each
       second).  Reused rows get their fresh value here too. */
    plan.forEach((slot, index) => {
      if (slot.kind !== 'row') return;
      const node = tbody.children[index];
      const cell = node && node.querySelector('.fl-uptime-cell');
      if (!cell) return;
      const txt = rowUptimeText(slot.c, nowSec);
      if (cell.textContent !== txt) cell.textContent = txt;
      cell.title = txt !== '--' ? F._('在线时长') + ' ' + txt : '';
    });
    fitClientRows();
    updateFooter(s, counts, shownRows, totalRows, breakdown);
  }

  /* 12x12 linear chevron in its own coordinate space so stroke-width 1.75
     stays a crisp hairline instead of scaling down inside a 24x24 viewBox. */
  function moreChevron() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'fl-client-more-ico');
    svg.setAttribute('viewBox', '0 0 12 12');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.75');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M2.75 4.5L6 7.75L9.25 4.5');
    svg.appendChild(path);
    return svg;
  }

  /* Embedded hairline control between the visible rows and the footer seam.
     When visible, its flanking hairline is the only separator above the
     footer, so the footer drops its own top border (.is-seamless). */
  function syncMoreButton(totalRows) {
    if (!moreWrap || !moreBtn) return;
    const visible = totalRows > PAGE_SIZE;
    moreWrap.classList.toggle('is-hidden', !visible);
    if (footerEl) footerEl.classList.toggle('is-seamless', visible);
    if (!visible) return;
    const label = listExpanded
      ? F._('收起列表')
      : F.fmt(F._('展开剩余 %d 台'), totalRows - PAGE_SIZE);
    if (moreLabel.textContent !== label) moreLabel.textContent = label;
    moreBtn.classList.toggle('is-expanded', listExpanded);
  }

  /* Compact separator row above the backfilled offline devices.  Reuses a
     client-row-like grid so its label aligns with the first column and the
     "查看全部" button sits at the far right edge. */
  function buildRecentDivider(count) {
    const row = F.el('div', 'fl-tr fl-client-divider');
    const label = F.el('span', 'fl-client-divider-label');
    label.appendChild(F.icon('clock', 'fl-client-divider-ico'));
    label.appendChild(F.el('span', '', F.fmt(F._('近期离线终端 (%d)'), count)));
    const more = F.el('button', 'fl-client-divider-more', F._('查看全部'));
    more.type = 'button';
    more.appendChild(F.icon('chevron', 'fl-client-divider-arrow'));
    more.onclick = e => { e.stopPropagation(); switchTab('offline'); };
    F.add(row, [label, more]);
    return row;
  }

  /* Bottom hint for whole-network-small case: dashed hairline, subtle fill,
     left copy + right jump link to LuCI's DHCP static-lease page. */
  function buildFewTip() {
    const bar = F.el('div', 'fl-client-tip');
    const msg = F.el('span', 'fl-client-tip-msg');
    msg.appendChild(F.icon('lightbulb', 'fl-client-tip-ico'));
    msg.appendChild(F.el('span', '', F._('当前直连终端较少 · 支持点击任意设备配置静态 IP 与备注')));
    const link = F.el('a', 'fl-client-tip-link', F._('静态租约管理'));
    link.href = '/cgi-bin/luci/admin/network/dhcp';
    link.appendChild(F.icon('chevron', 'fl-client-tip-arrow'));
    F.add(bar, [msg, link]);
    return bar;
  }

  /* Build a single client row from scratch.  Extracted from the former
     in-place loop so the reuse path above can call it for changed rows only. */
  function buildRow(c, w, searching, sparkMax, nowSec) {
      /* v3.9.154 — mark offline rows so CSS can selectively de-noise the
         access/rate columns (no blanket grayscale): the icon + text, live
         rate and flat track go neutral while name + historical total stay
         readable. Applies both in the 离线 tab and in cross-state search. */
      const row = F.el('div', 'fl-tr fl-client-row'
        + (selectedId === c.id ? ' is-selected' : '')
        + (c.online ? '' : ' is-offline'));
      row.onclick = () => openDrawer(c.id);

      /* 1.2.5 automatic heuristic + optional UCI manual override.  Every
         access badge, tooltip and topbar count reads the SAME effectiveMedium. */
      const mo = F.MediumOverride;
      const ov = mo ? mo.override(c) : null;
      const autoMedium = mo ? mo.auto(c) : (isWirelessClient(c) ? 'wifi' : 'wired');
      const medium = ov || autoMedium;
      const wireless = medium === 'wifi';
      const dev = F.el('div', 'fl-td fl-dev-cell');
      const iconBox = F.el('span', 'fl-dev-icon'); iconBox.appendChild(F.getClientIconSvg(c));
      const primary = F.Profiles ? F.Profiles.primaryName(c) : (c.name || c.mac);
      /* Subtitle primary text: a valid hostname (or IPv4) — never a MAC, so
         a device reporting its MAC as the name no longer doubles up.  The
         full MAC lives in its own wide-screen column (see macCell below). */
      const subText = F.Profiles ? F.Profiles.subtitle(c) : (c.ip || '');
      const nameLine = F.el('span', 'fl-dev-name-line');
      /* v3.9.155 — a device whose display name is a bare MAC (no alias and
         no hostname) is redacted in privacy mode; named devices stay legible. */
      const bareMac = F.Profiles && typeof F.Profiles.isMacLike === 'function'
        ? F.Profiles.isMacLike(primary) : /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(primary);
      const nameStrong = F.el('strong', bareMac ? 'fl-private-mac' : '', primary);
      /* Native tooltip for extreme hostnames; skip MAC-like names so privacy
         mode never leaks a redacted identifier through the title attribute. */
      if (!bareMac) nameStrong.title = primary;
      nameLine.appendChild(nameStrong);
      /* Docker containers with a DHCP lease or user alias keep that name; a
         restrained neutral capsule makes their virtual origin unmistakable.
         Skip when the title already reads "Docker 容器" to avoid duplication. */
      if (F.Profiles && F.Profiles.isDockerClient && F.Profiles.isDockerClient(c)
          && primary !== F._('Docker 容器')) {
        nameLine.appendChild(F.el('span', 'fl-dev-docker-tag', 'Docker'));
      }
      /* Cross-state search surfaces offline devices in the same list — mark
         them with a small neutral badge so online status stays unambiguous. */
      if (searching && !c.online) nameLine.appendChild(F.el('span', 'fl-dev-offline-badge', F._('离线')));
      const subLine = F.el('span', 'fl-dev-sub mono');
      if (subText) {
        subLine.appendChild(F.el('span', 'fl-dev-sub-txt', subText));
        subLine.title = subText;
      }
      const meta = F.add(F.el('span', 'fl-dev-meta'), [
        nameLine,
        subLine
      ]);
      F.add(dev, [iconBox, meta]);

      /* Column 2 — full MAC (wide screens only).  Monospace, quiet grey; the
         copy glyph fades in on hover and a click copies the address without
         bubbling to the row drawer.  Privacy mode blurs the text only. */
      const macCell = F.el('div', 'fl-td fl-mac-cell');
      const macFull = String(c.mac || '').trim().toUpperCase();
      if (macFull) {
        const macBtn = F.el('button', 'fl-mac-copy fl-private-copy-mac mono');
        macBtn.type = 'button';
        macBtn.title = F._('点击复制') + ' MAC';
        macBtn.setAttribute('aria-label', F._('点击复制') + ' MAC ' + macFull);
        macBtn.appendChild(F.el('span', 'fl-mac-txt fl-private-mac', macFull));
        macBtn.appendChild(F.icon('copy', 'fl-mac-ico fl-copy-ico'));
        macBtn.appendChild(F.icon('lock', 'fl-mac-ico fl-lock-ico'));
        macBtn.onclick = e => { e.stopPropagation(); F.copy(macFull, F._('已复制'), macBtn); };
        macCell.appendChild(macBtn);
      } else {
        macCell.appendChild(F.el('span', 'fl-mac-none', '—'));
      }

      const bandText = String(c.band || '').trim();
      /* Suppress assoc band/RSSI detail on overridden rows so no stale 1.2.5
         port/speed/band label can contradict the manual choice. */
      const wifiBadge = (w && wireless && !ov) ? wirelessAccessBadge(c, w) : null;
      const access = F.el('div', 'fl-td fl-access-cell');
      if (wifiBadge) {
        /* Wireless + assoc match → signal/band/RSSI capsule with hover detail. */
        access.appendChild(wifiBadge);
        access.title = assocTitle(c, w);
      } else {
        /* Wired-only, or wireless without assoc truth → compact capsule.
           With a band hint from the snapshot, say Wi-Fi 5G / Wi-Fi 2.4G so
           the access column stays informative without the assoc table. */
        let wifiTag = 'Wi-Fi';
        if (wireless && !ov && bandText) {
          const bs = F.bandShort ? F.bandShort(bandText) : '';
          if (bs) wifiTag = 'Wi-Fi ' + bs;
        }
        F.add(access, [
          F.icon(wireless ? 'wifi' : 'network', 'fl-access-ico'),
          F.el('span', 'fl-access-tag', wireless ? wifiTag : F._('有线'))
        ]);
        access.title = accessText(c);
      }
      /* Manual override wins the hover tooltip: never show a contradictory
         "有线接入 · ethX (1G)" for a device forced to Wi-Fi. */
      if (ov) {
        access.classList.add('has-manual-medium');
        access.appendChild(F.el('i', 'fl-access-manual-dot'));
        access.title = F.fmt(F._('手动标注覆盖（自动识别：%s）'),
          mo ? mo.label(autoMedium) : (autoMedium === 'wifi' ? 'Wi-Fi' : F._('有线')));
      }

      /* Final column — compact online duration, right-aligned tabular mono;
         '--' for offline devices or snapshots without a first-seen epoch. */
      const uptimeCell = F.el('div', 'fl-td fl-uptime-cell mono');
      const uptime = rowUptimeText(c, nowSec);
      uptimeCell.textContent = uptime;
      if (uptime !== '--') uptimeCell.title = F._('在线时长') + ' ' + uptime;

      /* A device reporting 0 bps draws a quiet neutral baseline + muted "0 bps"
         ink; only a live >0 bps readout lights the download accent / upload
         blue.  Idle direction cells carry `.is-idle` so CSS can de-noise the
         number and flat track for online devices too. */
      const rxIdle = !(c.rx > 0), txIdle = !(c.tx > 0);
      const rxCell = F.el('div', 'fl-td fl-rate-cell fl-rx-cell' + (rxIdle ? ' is-idle' : ''));
      F.add(rxCell, [
        F.sparkline(F.RateHistory.chrono(c.rxSeries).slice(-F.RateHistory.N),
          rxIdle ? 'var(--offline-ink)' : 'var(--rate-rx)',
          { width: 56, height: 20, flat: rxIdle, max: sparkMax }),
        F.el('span', 'mono rx', F.rate(c.rx))
      ]);
      const txCell = F.el('div', 'fl-td fl-rate-cell fl-tx-cell' + (txIdle ? ' is-idle' : ''));
      F.add(txCell, [
        F.sparkline(F.RateHistory.chrono(c.txSeries).slice(-F.RateHistory.N),
          txIdle ? 'var(--offline-ink)' : 'var(--rate-tx)',
          { width: 56, height: 20, flat: txIdle, max: sparkMax }),
        F.el('span', 'mono tx', F.rate(c.tx))
      ]);

      const total = F.el('div', 'fl-td fl-today mono');
      /* 7-day column is a real per-MAC ledger sum from the router, not a
         multiple of today — an offline device keeps its historical total. */
      const weekTotal = Number(c.week) || 0;
      total.textContent = F.bytes(clientRange === '7d' ? weekTotal : (Number(c.today) || 0));
      F.add(row, [dev, macCell, access, rxCell, txCell, total, uptimeCell]);
      return row;
  }

  /* ---------- drawer ---------- */
  function copyPill(text, label, priv) {
    const b = F.el('button', 'fl-copy-pill mono' + (priv ? ' fl-private-copy' : ''), ''); b.type = 'button';
    /* Privacy mode: tag ONLY the value text; the copy glyph swaps to a lock
       while blurred and F.copy refuses to copy until the value is revealed. */
    b.appendChild(F.el('span', priv === 'mac' ? 'fl-private-mac'
      : (priv ? 'fl-private-default' : ''), (label ? label + ' ' : '') + text));
    b.appendChild(F.icon('copy', 'fl-ico-sm fl-copy-ico'));
    if (priv) b.appendChild(F.icon('lock', 'fl-ico-sm fl-lock-ico'));
    b.onclick = () => F.copy(text, F._('已复制'), b);
    return b;
  }

  /* ---- compact icon-slot picker (one-layer grid, instant apply) -------- */
  function buildQuickIconPicker(c, big, current, apply) {
    const picker = F.el('div', 'fl-icon-picker');
    picker.setAttribute('role', 'listbox');
    picker.appendChild(F.el('div', 'fl-icon-picker-head', F._('选择设备图标')));
    const grid = F.el('div', 'fl-icon-picker-grid');
    const buttons = [];
    const full = F.Profiles.SLOT_ICONS || [];
    full.forEach(item => {
      const name = item.name;
      const b = F.el('button', 'fl-icon-opt' + (name === current ? ' is-active' : ''), '');
      b.type = 'button'; b.dataset.icon = name;
      b.title = F._(item.label) + ' · ' + F._(item.group);
      b.appendChild(F.icon(name, null, '1.6'));
      b.appendChild(F.el('span', '', F._(item.label)));
      b.onclick = e => {
        e.stopPropagation();
        buttons.forEach(x => x.classList.toggle('is-active', x === b));
        apply(name);
      };
      buttons.push(b); grid.appendChild(b);
    });
    picker.appendChild(grid);
    picker.setCurrent = name =>
      buttons.forEach(x => x.classList.toggle('is-active', x.dataset.icon === name));
    picker.close = () => {
      picker.classList.remove('is-open');
      big.setAttribute('aria-expanded', 'false');
    };
    return picker;
  }

  /* ---------- client identity editor ---------- */
  function buildProfileEditor(c, s, big, editBtn, onApplied) {
    const profile = F.Profiles.get(c);
    const editor = F.el('div', 'fl-profile-editor');
    editor.dataset.role = 'profile-editor';

    /* Title block: heading + one-line subtitle.  The quick-filter search box
       from the previous iteration is intentionally gone — the effect design
       uses a clean heading and a two-layer tab/tile control only. */
    const titleBlock = F.el('div', 'fl-profile-title-block');
    /* Use a Chinese msgid so the zh fallback renders Chinese even before the
       LuCI translator is installed; the en catalog maps it back to
       "Custom Device Identity".  (A bare English msgid leaked through in zh.) */
    titleBlock.appendChild(F.el('div', 'fl-profile-title', F._('自定义设备标识')));
    titleBlock.appendChild(F.el('div', 'fl-profile-subtitle', F._('自定义设备类型图标与名称显示')));
    editor.appendChild(titleBlock);

    let selected = profile.icon || clientIcon(c, s);
    const initialIcon = selected;
    const iconButtons = [];
    const tabs = F.el('div', 'custom-tabs');
    const grid = F.el('div', 'fl-profile-icon-grid');
    const first = F.Profiles.ICONS.find(i => i.name === selected);

    /* Two-layer control: underline tabs pick a category; the 4-column tile
       grid renders only that category.  Tabs use .active (not .is-active)
       to mirror the exact class contract from the design spec. */
    let activeCat = first ? first.cat : F.Profiles.CATEGORIES[0].id;
    const renderIcons = () => {
      const items = F.Profiles.ICONS.filter(i => i.cat === activeCat);
      grid.innerHTML = ''; iconButtons.length = 0;
      items.forEach(item => {
        const b = F.el('button', 'fl-profile-icon' + (item.name === selected ? ' is-active' : ''), '');
        b.type = 'button'; b.dataset.icon = item.name; b.title = F._(item.label);
        b.appendChild(F.icon(item.name, null, '1.6'));
        b.appendChild(F.el('span', '', F._(item.label)));
        b.onclick = () => {
          selected = item.name;
          iconButtons.forEach(x => x.classList.toggle('is-active', x === b));
          if (big.setIcon) big.setIcon(selected);
        };
        iconButtons.push(b); grid.appendChild(b);
      });
    };
    const selectCat = id => {
      activeCat = id;
      F.$$('.custom-tab-item', tabs).forEach(t => t.classList.toggle('active', t.dataset.cat === id));
      renderIcons();
    };
    F.Profiles.CATEGORIES.forEach(cat => {
      const t = F.el('button', 'custom-tab-item', F._(cat.label));
      t.type = 'button'; t.dataset.cat = cat.id; t.title = F._(cat.title);
      t.onclick = () => selectCat(cat.id);
      tabs.appendChild(t);
    });
    editor.appendChild(tabs);
    editor.appendChild(grid);
    selectCat(activeCat);

    const fields = F.el('div', 'fl-profile-fields');

    const aliasField = F.el('label', 'fl-profile-field');
    aliasField.appendChild(F.el('span', '', F._('自定义显示名称（备注名）')));
    const aliasInput = F.el('input');
    aliasInput.type = 'text';
    aliasInput.placeholder = F._('输入中文备注，例如：客厅电视、书房 MacBook');
    /* UI layer only: the system hostname is no longer duplicated here — it
       is owned solely by the DHCP static-lease card below (/etc/config/dhcp
       option name).  This editor persists icon + alias to /etc/config/flux. */
    aliasInput.value = profile.alias || '';
    aliasInput.dataset.role = 'alias-input';
    aliasField.appendChild(aliasInput);
    fields.appendChild(aliasField);
    editor.appendChild(fields);

    const actions = F.el('div', 'fl-profile-actions');
    const cancel = F.el('button', 'fl-btn fl-btn-outline', F._('取消'));
    cancel.type = 'button';
    cancel.onclick = () => {
      selected = initialIcon;
      iconButtons.forEach(x => x.classList.toggle('is-active', x.dataset.icon === initialIcon));
      if (big.setIcon) big.setIcon(initialIcon);
      editor.toggle(false);
    };

    const save = F.el('button', 'fl-btn fl-btn-primary', F._('保存设置'));
    save.type = 'button'; save.dataset.role = 'profile-save';
    save.onclick = () => {
      /* UI display layer only: icon + display alias, persisted to
         /etc/config/flux.  The hostname is deliberately NOT part of this
         payload — the DHCP static-lease card owns it exclusively. */
      const alias = aliasInput.value.trim();
      if (!F.Profiles.save(c, { icon: selected, alias: alias })) {
        F.toast && F.toast(F._('本地存储不可用，设置未保存')); return;
      }
      onApplied && onApplied(selected);
      editor.toggle(false);

      // Mirror the chosen icon into /etc/config/flux so it survives a cache
      // clear and follows the MAC across browsers / firmware upgrades.  Write
      // it unconditionally (the CGI upsert is idempotent) so an icon chosen in
      // an older session is never left out of sync with the local profile.
      if (selected && F.data().setIcon) {
        Promise.resolve(F.data().setIcon(c.mac, selected)).catch(() => {});
      }

      // Persist the custom alias into /etc/config/flux (survives browser
      // cache clears and is shared across devices on the same router).  An
      // emptied field must DELETE the router-side name too, otherwise the
      // stale UCI alias would reappear after a cache clear / on another browser.
      const ad = F.data();
      if (alias && ad.setAlias) {
        Promise.resolve(ad.setAlias(c.mac, alias)).catch(() => {});
      } else if (!alias && ad.deleteClientProfile) {
        Promise.resolve(ad.deleteClientProfile(c.mac, 'name')).catch(() => {});
      }
      F.toast && F.toast(F._('设备标识已保存'));
    };
    F.add(actions, [cancel, save]); editor.appendChild(actions);

    editor.toggle = open => {
      editor.classList.toggle('is-open', !!open);
      editBtn.setAttribute('aria-expanded', editor.classList.contains('is-open') ? 'true' : 'false');
      if (open) aliasInput.focus();
    };
    return editor;
  }

  /* ---- access-medium dropdown in the top status-pill row ---------------
     The old standalone override card is gone.  The `Wi-Fi ▾` / `有线 ▾` pill
     next to `● 在线` is the sole trigger: its portal menu is appended to
     document.body with position:fixed so `.fl-drawer-scroll` overflow can
     never clip it.  Click-to-save reuses F.MediumOverride.save (UCI-backed,
     real normalised MAC), and `auto` deletes the UCI key. */
  function closeMediumMenu() {
    if (!mediumMenu) return;
    const m = mediumMenu;
    mediumMenu = null;
    if (m.trigger) { m.trigger.setAttribute('aria-expanded', 'false'); m.trigger.classList.remove('is-open'); }
    if (m.el && m.el.parentNode) m.el.remove();
  }
  document.addEventListener('click', e => {
    if (!mediumMenu) return;
    const t = e.target;
    if (mediumMenu.el.contains(t) || mediumMenu.trigger.contains(t)) return;
    closeMediumMenu();
  }, true);
  document.addEventListener('keydown', e => {
    if (!mediumMenu || (e.key !== 'Escape' && e.key !== 'Esc')) return;
    e.preventDefault(); e.stopPropagation();
    const tr = mediumMenu.trigger;
    closeMediumMenu();
    if (tr && tr.focus) tr.focus();
  }, true);
  document.addEventListener('scroll', () => { if (mediumMenu) closeMediumMenu(); }, true);
  window.addEventListener('resize', () => { if (mediumMenu) mediumMenu.reposition(); });

  function buildAccessTrigger(c) {
    const mo = F.MediumOverride;
    const virtual = !!(F.Profiles && F.Profiles.isDockerClient && F.Profiles.isDockerClient(c));
    const validMac = !!(mo && mo.normMac(c.mac)) && !virtual;
    const ov = mo ? mo.override(c) : null;
    const autoM = mo ? mo.auto(c) : (isWirelessClient(c) ? 'wifi' : 'wired');
    const autoLabel = mo ? mo.label(autoM) : (autoM === 'wifi' ? 'Wi-Fi' : F._('有线'));
    const effLabel = mo ? mo.label(mo.effective(c)) : autoLabel;
    const badgeText = ov ? effLabel
      : (autoM === 'wifi' && String(c.band || '').trim() ? String(c.band).trim() + ' Wi-Fi' : effLabel);
    const hoverTitle = ov
      ? F.fmt(F._('手动覆盖（自动识别：%s）'), autoLabel)
      : F.fmt(F._('当前自动识别：%s'), autoLabel);

    if (!validMac) {
      const staticBadge = F.el('span', 'fl-id-badge fl-badge-access', badgeText);
      staticBadge.title = hoverTitle;
      return staticBadge;
    }

    /* NB: the editable trigger must NOT carry `fl-badge-access` — that class
       is reserved for the read-only neutral fallback pill and its dark-mode
       rule (html[data-mode] + two classes) would out-rank the solid fill. */
    const btn = F.el('button', 'fl-id-badge fl-access-trigger'
      + (ov ? ' is-manual' : ''));
    btn.type = 'button';
    btn.dataset.role = 'access-trigger';
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.title = hoverTitle;
    /* Plan B solid trigger: medium glyph (Wi-Fi waves / ethernet jack) +
       bold label + a stroked 12px chevron SVG.  The glyph re-syncs with the
       effective medium so switching Wi-Fi ⇄ wired updates it instantly. */
    const mediaIco = F.el('span', 'fl-access-media-ico');
    const setMediaIcon = m => {
      mediaIco.innerHTML = '';
      mediaIco.appendChild(F.icon(m === 'wifi' ? 'wifi' : 'ethernet'));
    };
    setMediaIcon(mo ? mo.effective(c) : autoM);
    const dot = F.el('i', 'fl-access-menu-dot');
    dot.style.display = ov ? '' : 'none';
    const txt = F.el('span', 'fl-access-menu-txt', badgeText);
    const caret = F.el('i', 'fl-access-menu-caret');
    caret.appendChild(F.icon('chevron-down'));
    F.add(btn, [mediaIco, dot, txt, caret]);

    let busy = false;
    const syncTrigger = () => {
      const nowOv = mo.override(c);
      const nowAuto = mo.auto(c);
      const nowAutoLabel = mo.label(nowAuto);
      const nowEff = mo.label(mo.effective(c));
      txt.textContent = nowOv ? nowEff
        : (nowAuto === 'wifi' && String(c.band || '').trim() ? String(c.band).trim() + ' Wi-Fi' : nowEff);
      setMediaIcon(mo.effective(c));
      btn.classList.toggle('is-manual', !!nowOv);
      dot.style.display = nowOv ? '' : 'none';
      btn.title = nowOv
        ? F.fmt(F._('手动覆盖（自动识别：%s）'), nowAutoLabel)
        : F.fmt(F._('当前自动识别：%s'), nowAutoLabel);
      const card = document.querySelector('.fl-drawer .fl-netstat-sec .fl-duo > .fl-netstat-card');
      if (card) {
        const main = card.querySelector('.fl-netstat-main');
        if (main) main.textContent = accessText(c);
        const sub = card.querySelector('.fl-netstat-sub');
        if (sub) sub.textContent = linkText(c);
      }
    };

    btn.onclick = (e) => {
      e.stopPropagation();
      if (mediumMenu && mediumMenu.trigger === btn) { closeMediumMenu(); return; }
      closeMediumMenu();
      const selected = mo.override(c) || 'auto';
      const menu = F.el('div', 'fl-access-menu');
      menu.setAttribute('role', 'menu');
      const items = [
        ['auto', F.fmt(F._('自动（%s）'), autoLabel)],
        ['wired', F._('有线')],
        ['wifi', 'Wi-Fi']
      ];
      items.forEach(([val, text]) => {
        const opt = F.el('button', 'fl-access-menu-item' + (val === selected ? ' is-active' : ''));
        opt.type = 'button'; opt.dataset.medium = val;
        opt.setAttribute('role', 'menuitemradio');
        opt.setAttribute('aria-checked', val === selected ? 'true' : 'false');
        opt.appendChild(F.el('span', 'fl-access-menu-label', text));
        opt.appendChild(F.el('span', 'fl-access-menu-check', val === selected ? '✓' : ''));
        opt.onclick = async () => {
          if (busy) return;
          closeMediumMenu();
          if (val === selected) return;
          busy = true; btn.classList.add('is-saving');
          try {
            const res = await mo.save(c, val);
            if (res && res.ok) {
              syncTrigger();
              F.toast && F.toast(val === 'auto'
                ? F._('接入方式已恢复自动识别') : F._('接入方式已保存并生效'));
            } else {
              syncTrigger();
              F.toast && F.toast(F._('保存失败：') + ((res && res.error) || F._('未知错误')));
            }
          } catch (err) {
            syncTrigger();
            F.toast && F.toast(F._('保存失败：') + String(err && (err.message || err)));
          } finally {
            busy = false; btn.classList.remove('is-saving');
          }
        };
        menu.appendChild(opt);
      });
      menu.appendChild(F.el('div', 'fl-access-menu-hint', F._('外部 AP / Mesh 设备可手动覆盖')));
      menu.style.visibility = 'hidden';
      document.body.appendChild(menu);
      const reposition = () => {
        const r = btn.getBoundingClientRect();
        const w = Math.max(206, Math.min(256, r.width + 46));
        const h = menu.offsetHeight || 150;
        const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
        let top = r.bottom + 6;
        if (top + h > window.innerHeight - 8) {
          const above = r.top - h - 6;
          top = above >= 8 ? above : Math.max(8, window.innerHeight - h - 8);
        }
        menu.style.width = w + 'px';
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
      };
      reposition();
      menu.style.visibility = '';
      mediumMenu = { el: menu, trigger: btn, reposition: reposition };
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('is-open');
    };
    return btn;
  }

  /* ---- drawer helpers ------------------------------------------------- */
  function uptimeText(since, online) {
    if (!since || since <= 0) return online ? F._('已在线 刚刚') : F._('离线');
    const secs = Math.max(0, Math.floor(Date.now() / 1000) - since);
    const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600);
    const m = Math.floor((secs % 3600) / 60);
    if (!online) {
      if (d > 0) return F.fmt(F._('离线 · %d 天前活跃'), d);
      if (h > 0) return F.fmt(F._('离线 · %d 小时前活跃'), h);
      return F.fmt(F._('离线 · %d 分钟前活跃'), Math.max(1, m));
    }
    if (d > 0) return F.fmt(F._('已在线 %d 天 %d 小时'), d, h);
    if (h > 0) return F.fmt(F._('已在线 %d 小时 %d 分'), h, m);
    return F.fmt(F._('已在线 %d 分'), Math.max(1, m));
  }
  function accessText(c) {
    const mo = F.MediumOverride;
    const ov = mo && mo.override(c);
    /* A manual override is authoritative: never echo the 1.2.5 ethX / speed
       detail that may contradict the user's explicit choice. */
    if (ov) return (mo.label(ov) + ' · ' + F._('手动标注覆盖'));
    if (isWirelessClient(c)) {
      // Real band from the router's assoclist (flux-api `band`) when present.
      // Never fabricate 2.4GHz from a fallback `wlan0` device name — on boxes
      // with no local radio that label is simply wrong (external AP / wired
      // device).  Show an honest "Wi-Fi" when the band is not measurable.
      const band = String(c.band || '').trim();
      const radio = String(c.iface || c.device || '').trim();
      const where = band
        ? (radio && radio !== 'wlan0' ? radio : F.fmt(F._('%s 频段'), band))
        : (radio && radio !== 'wlan0' ? radio : F._('外部 AP'));
      return (band ? band + ' Wi-Fi' : 'Wi-Fi') + ' · ' + where;
    }
    return F.fmt(F._('有线接入 · %s'), (c.iface || c.device || 'br-lan'));
  }
  function linkText(c) {
    const mo = F.MediumOverride;
    const ov = mo && mo.override(c);
    /* Forced Wi-Fi on a bridged device has no trustworthy physical link. */
    if (ov === 'wifi') return '';
    if (!ov && isWirelessClient(c)) {
      const sig = Number(c.signal || 0), rate = Number(c.linkRate || 0);
      if (!sig && !rate) return F._('经外部 AP 接入 · 信号不可测');
      return F.fmt(F._('信号 %s dBm'), sig) + (rate ? ' · ' + F.fmt(F._('协商 %s Mbps'), rate) : '');
    }
    const port = c.port || '';
    const spd = Number(c.portSpeed || 0);
    /* Forced wired on a formerly Wi-Fi device with no real FDB/speed evidence:
       show no fake port or rate at all. */
    if (ov === 'wired' && !port && !(spd > 0)) return '';
    return F.fmt(F._('物理端口: %s'), (port || '—') + (spd > 0 ? ' (' + spd + 'M)' : ''));
  }
  function toggle(el, on) {
    if (!el) return;
    el.classList.toggle('is-on', !!on);
    el.setAttribute('aria-checked', on ? 'true' : 'false');
  }

  function openDrawer(id) {
    const s = F.snapshot();
    const c = s.clients.find(x => x.id === id);
    if (!c) return;
    selectedId = id; renderTable();
    closeDrawer();

    panel = F.el('div', 'fl-drawer-wrap');
    const backdrop = F.el('div', 'fl-drawer-backdrop');
    backdrop.onclick = closeDrawer;
    const drawer = F.el('aside', 'fl-drawer');
    const head = F.el('div', 'fl-drawer-head');
    F.add(head, [F.el('strong', '', F._('终端详情'))]);
    const x = F.el('button', 'fl-icon-btn', ''); x.type = 'button'; x.title = F._('关闭');
    x.setAttribute('aria-label', F._('关闭'));
    x.appendChild(F.icon('close-x')); x.onclick = closeDrawer;
    head.appendChild(x);
    drawer.appendChild(head);

    const scroll = F.el('div', 'fl-drawer-scroll');

    // ---- segment 1: device identity ------------------------------------
    const idSec = F.el('section', 'fl-drawer-sec fl-id-sec');
    const iconWrap = F.el('div', 'fl-icon-slot-wrap');
    const big = F.el('div', 'fl-big-icon fl-icon-slot');
    big.appendChild(F.getClientIconSvg(c));
    big.title = F._('点击更换设备图标');
    big.setAttribute('role', 'button');
    big.setAttribute('aria-expanded', 'false');
    big.tabIndex = 0;
    /* Hover affordance: a translucent scrim with a tiny edit glyph.  It is a
       child of the slot so it inherits the rounded clip on hover. */
    const slotMask = F.el('span', 'fl-icon-slot-mask');
    slotMask.appendChild(F.icon('edit', 'fl-icon-slot-mask-ico'));
    /* v3.9.176 — "Change Icon" wrapped to two lines inside the 48px rounded
       slot.  A one-word "Edit" label stays single-line and centred. */
    slotMask.appendChild(F.el('span', 'fl-icon-slot-mask-label', F._('编辑')));
    big.appendChild(slotMask);
    big.setIcon = name => {
      big.innerHTML = '';
      big.appendChild(F.icon(name, null, '1.6'));
      big.appendChild(slotMask);
    };
    const changeTag = F.el('span', 'fl-icon-change-tag', F._('更换'));
    const quickPicker = buildQuickIconPicker(c, big, F.Profiles.iconName(c), name => {
      const prev = (F.Profiles.get(c).icon || c.icon || clientIcon(c, s));
      if (!F.Profiles.save(c, { icon: name })) {
        F.toast && F.toast(F._('本地存储不可用，图标未更新')); return;
      }
      c.icon = name;
      big.setIcon(name);
      quickPicker.setCurrent(name);
      quickPicker.close();
      if (name !== prev && F.data().setIcon) {
        Promise.resolve(F.data().setIcon(c.mac, name)).then(res => {
          F.toast && F.toast(res && res.ok
            ? F._('设备图标已更新并保存到路由器')
            : F._('设备图标已更新，写入路由器配置失败'));
        }).catch(() => F.toast && F.toast(F._('设备图标已更新，写入路由器配置失败')));
      } else {
        F.toast && F.toast(F._('设备图标已更新'));
      }
    });
    F.add(iconWrap, [big, changeTag, quickPicker]);
    const idMeta = F.el('div', 'fl-id-meta');
    const nameRow = F.el('div', 'fl-name-row');
    const nameEl = F.el('strong', 'fl-id-name', F.Profiles.primaryName(c));
    const edit = F.el('button', 'fl-icon-btn fl-edit', '');
    edit.type = 'button'; edit.title = F._('自定义设备标识');
    edit.setAttribute('aria-label', F._('自定义设备标识'));
    edit.setAttribute('aria-expanded', 'false');
    edit.appendChild(F.icon('edit'));

    const subEl = F.el('span', 'fl-id-sub', '');
    const staticBadge = F.el('span', 'fl-id-badge fl-badge-lease', '');
    function syncHeader(iconName) {
      /* Privacy mode: the drawer header must redact the MAC just like the
         table row does.  Keep the hostname legible and tag only the MAC span
         (plus the title when the "name" is itself a bare MAC). */
      const primary = F.Profiles.primaryName(c);
      const bareMac = F.Profiles && typeof F.Profiles.isMacLike === 'function'
        ? F.Profiles.isMacLike(primary)
        : /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(primary);
      nameEl.textContent = primary;
      nameEl.classList.toggle('fl-private-mac', bareMac);

      subEl.innerHTML = '';
      const host = F.Profiles.effectiveHostname(c);
      const mac = String(c.mac || '').trim();
      if (host) subEl.appendChild(F.el('span', '', host));
      if (mac) {
        if (host) subEl.appendChild(document.createTextNode(' · '));
        subEl.appendChild(F.el('span', 'fl-private-mac', mac));
      }
      subEl.style.display = (host || mac) ? '' : 'none';
      if (iconName && big.setIcon) big.setIcon(iconName);
      const st = c.lease === 'static';
      staticBadge.textContent = st ? F._('静态租约') : F._('动态分配');
      staticBadge.classList.toggle('is-static', st);
    }

    const editor = buildProfileEditor(c, s, big, edit, syncHeader);
    /* v3.9.126 — the big icon slot ("更换图标") and the small pencil both
       open the SAME full identity editor (category tabs + icon grid + alias).
       The hostname lives only in the DHCP card below.  The old compact
       quick-picker made the slot feel like it "jumped" to a different panel;
       one destination keeps the affordance honest and both entries stay
       mutually exclusive. */
    const toggleEditor = () => {
      const open = !editor.classList.contains('is-open');
      editor.toggle(open);
      big.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (quickPicker.classList.contains('is-open')) quickPicker.close();
    };
    edit.onclick = toggleEditor;
    big.onclick = toggleEditor;
    big.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleEditor(); }
    };

    const onlineBadge = F.el('span', 'fl-id-badge fl-badge-online');
    onlineBadge.appendChild(F.el('i', 'fl-id-badge-dot'));
    onlineBadge.appendChild(F.el('span', 'fl-id-badge-text', c.online ? F._('在线') : F._('离线')));
    if (!c.online) onlineBadge.classList.add('is-offline');
    const accessBadge = buildAccessTrigger(c);
    F.add(nameRow, [nameEl, edit]);
    F.add(idMeta, [nameRow, subEl,
      /* Tag order: ● 在线 → read-only lease label → solid access trigger.
         The row is a plain inline-flex (gap 8px), no margin-left:auto — the
         access button always sits right after the lease badge. */
      F.add(F.el('div', 'fl-id-tags'), [onlineBadge, staticBadge, accessBadge])]);
    syncHeader();
    F.add(idSec, [iconWrap, idMeta]);
    const copyRow = F.el('div', 'fl-copy-row');
    /* Privacy mode: the LAN IPv4 stays legible (a private RFC1918 address is
       not identifying); only the globally unique MAC is redacted. */
    F.add(copyRow, [copyPill(c.ip, 'IPv4:', false), copyPill(c.mac, 'MAC:', 'mac')]);
    idSec.appendChild(copyRow);
    scroll.appendChild(idSec);
    scroll.appendChild(editor);

    // ---- segment 2: DHCP static lease config card -----------------------
    const dhcpSec = F.el('section', 'fl-drawer-sec fl-dhcp-sec');
    const dhcpHead = F.el('div', 'fl-sec-head fl-dhcp-head');
    dhcpHead.appendChild(F.el('strong', '', F._('DHCP 静态租约 / 固定 IP')));

    // Standard flex switch: label text on the left, an independently wrapped
    // 38×22 track on the right, and a 16px knob that never leaves the track.
    const swGroup = F.el('label', 'fl-ip-switch-group');
    swGroup.appendChild(F.el('span', 'fl-ip-switch-text', F._('启用静态IP')));
    const dhcpState = F.el('span', 'fl-dhcp-state', '');
    swGroup.appendChild(dhcpState);
    const sw = F.el('span', 'fl-ip-switch');
    const swInput = F.el('input', 'fl-ip-switch-input');
    swInput.type = 'checkbox';
    swInput.setAttribute('role', 'switch');
    swInput.setAttribute('aria-checked', 'false');
    const swKnob = F.el('i', 'fl-ip-switch-knob');
    F.add(sw, [swInput, swKnob]);
    swGroup.appendChild(sw);
    dhcpHead.appendChild(swGroup);
    dhcpSec.appendChild(dhcpHead);

    const dhcpForm = F.el('div', 'fl-dhcp-form');
    const grid = F.el('div', 'fl-dhcp-grid');
    const mkField = (label, control) =>
      F.add(F.el('label', 'fl-dhcp-field'), [F.el('span', '', label), control]);
    const nameInput = F.el('input'); nameInput.type = 'text';
    /* Single source: the UCI query below overwrites this with the exact
       `option name` from /etc/config/dhcp.  Until it resolves, echo the
       reported hostname as a best-effort placeholder — normalised first so a
       device-reported name with '_' / spaces never pre-fills an invalid value. */
    nameInput.value = F.Profiles.sanitizeHostname(F.Profiles.reportedHostname(c));
    nameInput.placeholder = F._('绑定主机名（可留空，仅绑定 MAC + IP）');
    /* LAN IP is not identifying — keep the bound address legible in
       privacy mode so the static-lease editor stays readable at a glance. */
    const ipInput = F.el('input', 'fl-dhcp-ip'); ipInput.type = 'text'; ipInput.value = c.ip || '';
    ipInput.placeholder = F._('绑定 IP 地址');
    const leaseSel = F.el('select');
    /* Short, uniform lease labels (option values stay untouched for UCI). */
    [['infinite', F._('永久')], ['12h', F._('12 小时')], ['24h', F._('24 小时')], ['7d', F._('7 天')]].forEach(([v, t]) => {
      const o = F.el('option', '', t); o.value = v; leaseSel.appendChild(o);
    });
    // Compact single-row 3-column form. Tags are no longer shown in the UI;
    // the backend keeps any existing `option tag` when the field is omitted.
    F.add(grid, [
      mkField(F._('绑定主机名'), nameInput), mkField(F._('绑定 IP 地址'), ipInput),
      mkField(F._('租约时间'), leaseSel)
    ]);
    dhcpForm.appendChild(grid);
    const dhcpFoot = F.el('div', 'fl-dhcp-foot');
    const dhcpStatus = F.el('span', 'fl-dhcp-status', '');
    const saveBtn = F.el('button', 'fl-btn fl-btn-primary fl-dhcp-save', F._('保存配置'));
    saveBtn.type = 'button';
    dhcpFoot.appendChild(dhcpStatus); dhcpFoot.appendChild(saveBtn);
    dhcpForm.appendChild(dhcpFoot);
    dhcpSec.appendChild(dhcpForm);
    scroll.appendChild(dhcpSec);

    let dhcpEnabled = c.lease === 'static';
    let dhcpSavedOnce = c.lease === 'static';
    /* One place drives both the switch-side badge and the footer status so
       the two can never disagree about whether UCI is actually saved. */
    function setDhcpStatus(kind, text) {
      dhcpStatus.textContent = text;
      dhcpStatus.classList.toggle('is-ok', kind === 'saved');
      dhcpStatus.classList.toggle('is-err', kind === 'error');
      dhcpState.textContent =
        kind === 'saved' ? F._('已保存') :
        kind === 'dirty' ? F._('未保存') :
        kind === 'error' ? F._('保存失败') :
        kind === 'offline' ? F._('离线') :
        dhcpEnabled ? F._('静态租约') : F._('动态分配');
      dhcpState.className = 'fl-dhcp-state' +
        (kind === 'saved' ? ' is-ok' : kind === 'dirty' ? ' is-dirty' :
         kind === 'error' ? ' is-err' : '');
    }
    function markDirty() {
      setDhcpStatus('dirty', dhcpEnabled
        ? F._('未保存的更改 · 点击「保存配置」写入 /etc/config/dhcp')
        : F._('关闭后点击「保存配置」将删除静态租约'));
      saveBtn.textContent = F._('保存配置');
    }
    function renderDhcpState() {
      swInput.checked = dhcpEnabled;
      sw.classList.toggle('is-on', dhcpEnabled);
      swInput.setAttribute('aria-checked', dhcpEnabled ? 'true' : 'false');
      swGroup.classList.toggle('is-on', dhcpEnabled);
      dhcpForm.classList.toggle('is-open', dhcpEnabled);
      saveBtn.textContent = dhcpEnabled && dhcpSavedOnce ? F._('修改配置') : F._('保存配置');
    }
    // Echo back the real DHCP host config for this MAC (async).  The UCI
    // `option name` is the single source for the binding-hostname field.
    if (F.data().getDhcpLease) {
      Promise.resolve(F.data().getDhcpLease(c.mac)).then(lease => {
        if (!lease || !lease.ok) {
          setDhcpStatus('offline', F._('无法读取 DHCP 配置（离线模式）'));
          return;
        }
        dhcpEnabled = !!lease.enabled;
        if (lease.enabled) {
          // Even an existing UCI name may contain legacy '_' from another
          // manager; normalise it on echo so opening the drawer never shows
          // a value the same form would reject on save.
          nameInput.value = F.Profiles.sanitizeHostname(lease.name || '');
          if (lease.ip) ipInput.value = lease.ip;
          if (lease.leasetime) leaseSel.value = lease.leasetime;
          dhcpSavedOnce = true;
          setDhcpStatus('saved', F._('✓ 已保存 · /etc/config/dhcp 静态租约已生效'));
        } else {
          dhcpSavedOnce = false;
          setDhcpStatus('', F._('未启用静态租约（当前为动态分配）'));
        }
        syncHeader();
        renderDhcpState();
      }).catch(() => {});
    }
    swInput.onchange = () => {
      dhcpEnabled = swInput.checked;
      markDirty();
      renderDhcpState();
    };
    [nameInput, ipInput, leaseSel].forEach(el => {
      el.addEventListener('input', markDirty);
      el.addEventListener('change', markDirty);
    });
    saveBtn.onclick = async () => {
      const name = nameInput.value.trim();
      const ipOk = /^(\d{1,3}\.){3}\d{1,3}$/.test(ipInput.value.trim());
      // Empty name is valid: the lease binds MAC + IP only and the backend
      // omits/removes `option name`.  Only reject a *filled* value that is
      // still illegal after pre-fill normalisation.
      if (dhcpEnabled && name && !F.Profiles.validHostname(name)) {
        setDhcpStatus('error', F._('绑定主机名只能包含字母、数字和 -，且需以字母或数字开头、结尾')); return;
      }
      if (dhcpEnabled && !ipOk) {
        setDhcpStatus('error', F._('IP 地址格式无效')); return;
      }
      saveBtn.disabled = true; saveBtn.textContent = F._('保存中…');
      let res;
      if (dhcpEnabled) {
        res = await F.data().saveDhcpLease({
          mac: c.mac, name: name, ip: ipInput.value.trim(), leasetime: leaseSel.value
        });
      } else {
        res = await F.data().deleteDhcpLease(c.mac);
      }
      saveBtn.disabled = false;
      if (res && res.ok) {
        dhcpSavedOnce = dhcpEnabled;
        /* Keep the live client object in step with the saved UCI name so the
           drawer header / table never show a hostname that UCI no longer has. */
        if (dhcpEnabled) { c.name = name; c.hostname = name; }
        setDhcpStatus('saved', dhcpEnabled
          ? F._('✓ 已保存并重载 dnsmasq · /etc/config/dhcp')
          : F._('✓ 已删除静态租约并重载 dnsmasq'));
        if (!dhcpEnabled) nameInput.value = F.Profiles.sanitizeHostname(F.Profiles.reportedHostname(c));
        syncHeader(); renderTable(); renderDhcpState();
        F.toast && F.toast(res.localOnly ? F._('本地已保存，未同步至路由器') : F._('DHCP 配置已生效'));
      } else {
        setDhcpStatus('error', F._('保存失败：') + ((res && res.error) || F._('未知错误')));
      }
      saveBtn.textContent = dhcpEnabled && dhcpSavedOnce ? F._('修改配置') : F._('保存配置');
    };
    renderDhcpState();

    // traffic
    const trSec = F.el('section', 'fl-drawer-sec fl-traffic-sec');
    const trHead = F.el('div', 'fl-sec-head fl-traffic-head');
    trHead.appendChild(F.el('strong', '', F._('流量与统计')));
    const trendSeg = F.el('div', 'fl-segment');
    [['live', F._('实时趋势')], ['7d', weekTitle(F.snapshot())]].forEach(([v, label]) => {
      const b = F.el('button', 'fl-seg' + (v === drawerTrend ? ' is-active' : ''), label); b.type = 'button';
      b.onclick = () => { drawerTrend = v; F.$$('.fl-seg', trendSeg).forEach(x => x.classList.toggle('is-active', x === b)); updateDrawerChart(c); };
      trendSeg.appendChild(b);
    });
    trHead.appendChild(trendSeg); scroll.appendChild(trHead);

    const rates = F.el('div', 'fl-drawer-rates');
    const rxBox = F.add(F.el('div', 'fl-rate-box'), [F.el('span', 'fl-rate-label', F._('↓ 当前下载')), F.el('strong', 'mono rx', F.rate(c.rx))]);
    const txBox = F.add(F.el('div', 'fl-rate-box'), [F.el('span', 'fl-rate-label', F._('↑ 当前上传')), F.el('strong', 'mono tx', F.rate(c.tx))]);
    F.add(rates, [rxBox, txBox]); scroll.appendChild(rates);
    // Compact drawer chart: 96px on screen, 3 Y guides (peak / median / 0).
    // `ticks` counts segments: 2 segments => 3 labels/grid lines.
    const dChart = F.AreaChart({
      width: 700, height: 140, max: 320,
      ticks: 2, allGridLines: true,
      pad: { l: 68, r: 8, t: 10, b: 18 }
    });
    dChart.el.classList.add('fl-drawer-chart');
    scroll.appendChild(dChart.el);
    panel._chart = dChart;

    const stats = F.el('div', 'fl-stat3');
    const wLabel = weekTitle(F.snapshot());
    [[weekStatTitle(s, 'rx'), F.bytes(Number(c.weekRx) || 0)],
     [weekStatTitle(s, 'tx'), F.bytes(Number(c.weekTx) || 0)],
     [weekStatTitle(s, 'total'), F.bytes(Number(c.week) || 0)]].forEach(([k, v]) => {
      stats.appendChild(F.add(F.el('div', 'fl-stat3-item'), [F.el('span', '', k), F.el('strong', 'mono', v)]));
    });
    scroll.appendChild(stats);
    /* Honest cold-start note: a clean install only has as many days as it has
       been running, so avoid implying a full 7-day window is available. */
    const hd = histDays(F.snapshot());
    if (hd > 0 && hd < 7) {
      const note = F.el('div', 'fl-history-note',
        F.fmt(F._('流量账本积累中：已记录 %d/7 天，满 7 天后显示完整周期'), hd));
      scroll.appendChild(note);
    }

    // ---- segment 4: network & connection status (medium card is OFF by default) ----
    const connSec = F.el('section', 'fl-drawer-sec fl-netstat-sec');
    const conn2 = F.el('div', 'fl-duo');
    const leftCard = F.add(F.el('div', 'fl-info-box fl-netstat-card'), [
      F.el('span', 'fl-info-box-k', F._('接入方式与接口')),
      F.el('strong', 'fl-netstat-main', accessText(c))
    ]);
    const linkStr = linkText(c);
    if (linkStr) leftCard.appendChild(F.el('small', 'mono fl-netstat-sub', linkStr));
    const rightCard = F.add(F.el('div', 'fl-info-box fl-netstat-card'), [
      F.el('span', 'fl-info-box-k', F._('在线时长与连接')),
      F.el('strong', 'fl-netstat-main mono', uptimeText(c.since, c.online))
    ]);
    const connLink = F.el('div', 'fl-info-box-links fl-conn-link', '');
    connLink.appendChild(F.el('span', '', F.fmt(F._('活跃连接: %d 条'), (c.conns || 0))));
    connLink.appendChild(F.el('span', 'fl-conn-more', F._('查看明细 ›')));
    connLink.setAttribute('role', 'button');
    const detail = F.el('div', 'fl-conn-detail');
    connLink.onclick = () => {
      const open = detail.classList.toggle('is-open');
      connLink.classList.toggle('is-open', open);
      if (open) renderConnDetail(detail, c.ip);
    };
    rightCard.appendChild(connLink);
    rightCard.appendChild(detail);
    F.add(conn2, [leftCard, rightCard]);
    connSec.appendChild(conn2); scroll.appendChild(connSec);

    drawer.appendChild(scroll);
    F.add(panel, [backdrop, drawer]);
    document.body.appendChild(panel);
    requestAnimationFrame(() => panel.classList.add('is-open'));
    updateDrawerChart(c);
  }

  // Render the expandable per-device TCP/UDP connection list inside the card.
  async function renderConnDetail(host, ip) {
    host.innerHTML = '';
    const loading = F.el('div', 'fl-conn-detail-msg', F._('读取连接明细…'));
    host.appendChild(loading);
    let rows = [];
    try { rows = await F.data().getConntrack(ip) || []; } catch (e) { rows = []; }
    host.innerHTML = '';
    if (!rows.length) {
      host.appendChild(F.el('div', 'fl-conn-detail-msg', F._('当前无活跃连接')));
      return;
    }
    const t = F.el('div', 'fl-conn-table');
    const th = F.el('div', 'fl-conn-row fl-conn-th');
    [F._('协议'), F._('源地址'), F._('目标地址'), F._('状态'), F._('流量')].forEach(k => th.appendChild(F.el('span', 'mono', k)));
    t.appendChild(th);
    rows.forEach(r => {
      const row = F.el('div', 'fl-conn-row');
      /* Privacy mode: src is the LAN client IP:port (not identifying, keep
         legible); dst is the remote/public endpoint — redact that column. */
      const cols = [r.proto, r.src, r.dst, r.state, F.bytes(r.bytes)];
      /* Column 2 is the remote/public endpoint — default-blurred like other
         public addresses; LAN source stays legible. */
      cols.forEach((v, i) => row.appendChild(F.el('span', 'mono' + (i === 2 ? ' fl-private-default' : ''), v)));
      t.appendChild(row);
    });
    host.appendChild(t);
  }

  function updateDrawerChart(c) {
    if (!panel || !panel._chart) return;
    /* 7d trend is the router's real daily ledger, not a scaled live curve. */
    const rx = drawerTrend === 'live' ? F.RateHistory.chrono(c.rxSeries) : (c.weekRxSeries || []).slice();
    const tx = drawerTrend === 'live' ? F.RateHistory.chrono(c.txSeries) : (c.weekTxSeries || []).slice();
    panel._chart.update(rx, tx, Math.max(64, Math.ceil(Math.max(...rx, ...tx) / 32) * 32), null);
  }

  function closeDrawer() {
    closeMediumMenu();
    if (!panel) return;
    const p = panel; panel = null; selectedId = null;
    p.classList.remove('is-open');
    setTimeout(() => p.remove(), 260);
    renderTable();
  }

  F.initClients = function (mount) {
    mount.appendChild(clientPanel());
    bindSearchShortcut();
    bindClientFit();
    renderTable();
    document.addEventListener('flux:refreshchange', function () {
      if (!footerEl) return;
      const live = footerRateText();
      if (footRate.textContent !== live) footRate.textContent = live;
    });
  };
  F.renderClients = renderTable;
  F.fitClients = fitClientRows;   // exposed for console/QA verification
})(window.Flux);



/* ---- 07a-medium.js ---- */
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


/* ---- 08-hardware.js ---- */
/* luci-theme-flux — hardware topology busbar, system load */
(function (F) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  let portsEl, metaEl, msBadgeEl, sig = '', rowsMeta = [], tipEl = null, lastSnapshot = null;
  let sumUpEl, sumDownEl, sumCapEl;
  let ro = null;

  /* Icon + title as ONE flex group so space-between keeps them adjacent on
     the left and only the status tag floats right. */
  function hwTitle(icon, label) {
    const wrap = F.el('div', 'fl-hw-card-title');
    F.add(wrap, [F.icon(icon, 'fl-hw-title-ico', '1.5', 16), F.el('strong', '', label)]);
    return wrap;
  }

  /* Lightweight inline chip/RAM line icon + single-line header for the
     Memory & Storage cell, matching the physical-ports header baseline.
     Icon colour follows the live theme accent (see 06b-sysload.css). */
  function msHeader() {
    const wrap = F.el('div', 'fl-hw-card-head fl-ms-head');
    const line = F.el('div', 'fl-hw-card-title fl-ms-title-line');
    const ico = document.createElementNS(SVG_NS, 'svg');
    ico.setAttribute('class', 'fl-ms-head-ico');
    ico.setAttribute('viewBox', '0 0 16 16');
    ico.setAttribute('width', '16');
    ico.setAttribute('height', '16');
    ico.setAttribute('fill', 'none');
    ico.setAttribute('stroke', 'currentColor');
    ico.setAttribute('stroke-width', '1.3');
    ico.setAttribute('stroke-linecap', 'round');
    ico.setAttribute('stroke-linejoin', 'round');
    ico.setAttribute('aria-hidden', 'true');
    ico.innerHTML = '<rect x="3" y="3" width="10" height="10" rx="1.6"/>' +
      '<rect x="6" y="6" width="4" height="4" rx=".6"/>' +
      '<path d="M5.5 1.5V3 M8 1.5V3 M10.5 1.5V3 M5.5 13V14.5 M8 13V14.5 M10.5 13V14.5 ' +
      'M1.5 5.5H3 M1.5 8H3 M1.5 10.5H3 M13 5.5H14.5 M13 8H14.5 M13 10.5H14.5"/>';
    line.appendChild(ico);
    line.appendChild(F.el('strong', '', F._('内存与存储')));
    wrap.appendChild(line);
    /* Host slot: SysLoad paints a static pill (<=3) or a clickable 3/N
       button here on every snapshot, so the header never needs a reload. */
    msBadgeEl = F.el('span', 'fl-ms-badge-slot');
    wrap.appendChild(msBadgeEl);
    return wrap;
  }
  function hardwarePanel() {
    /* Two peer, standalone cards — no outer panel wrapper and no aggregate
       title row.  They sit at the exact same hierarchy as the telemetry cards
       above, with a single grid gap between them and no nested chrome. */
    const split = F.el('div', 'fl-hw-split');

    const portsCard = F.el('div', 'fl-hw-minimal-card fl-hw-ports-card');
    const portsHead = F.el('div', 'fl-hw-card-head');
    metaEl = F.el('span', 'fl-hw-card-meta mono', '', 'LINK');
    F.add(portsHead, [hwTitle('ethernet', F._('物理网口')), metaEl]);
    portsCard.appendChild(portsHead);
    portsEl = F.el('div', 'fl-ports-grid');
    portsCard.appendChild(portsEl);
    portsCard.appendChild(linkSummary());
    split.appendChild(portsCard);

    /* Memory & Storage area is self-contained (08b-sysload.js owns markup
       + live updates).  Both cards share the exact same top and bottom edge. */
    const loadCard = F.el('div', 'fl-hw-minimal-card fl-hw-load-card');
    loadCard.appendChild(msHeader());
    loadCard.appendChild(F.SysLoad.create());
    split.appendChild(loadCard);

    /* The quick-action strip was removed from the dashboard; the 1px
       client-row seam (on .fl-clients / .fl-hw-split) closes the pair. */
    return split;
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, ch =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  /* Physical-port card attribution: the snapshot publishes per-port MACs
     (ports[].macs) from the bridge FDB map; client objects themselves carry
     no ethX / port / link-speed fields. */
  function linkedClients(s, p) {
    const macs = Array.isArray(p.macs) ? p.macs : [];
    if (!macs.length) return [];
    const set = new Set(macs.map(m => String(m || '').toLowerCase()));
    return (s.clients || []).filter(c => c.online && set.has(String(c.mac || '').toLowerCase()));
  }

  /* Single-instantiation footer bar: live ticks only mutate text nodes. */
  function linkSummary() {
    const bar = F.el('div', 'fl-port-summary');
    const left = F.el('div', 'fl-port-summary-left fl-port-legend');
    /* Minimal link-state legend (not live data): dot colours echo the RJ45
       rate capsules — green 1000M, cyan 2.5G, hollow grey not connected. */
    [
      ['is-gig', '1000M'],
      ['is-multi', '2.5G'],
      ['is-off', F._('未连接')]
    ].forEach(item => {
      const el = F.el('span', 'fl-port-legend-item ' + item[0]);
      F.add(el, [F.el('i', 'fl-port-legend-dot'), F.el('span', '', item[1])]);
      left.appendChild(el);
    });
    const right = F.el('div', 'fl-port-summary-right');
    sumCapEl = F.el('span', 'fl-port-summary-cap', F._('总吞吐') + ':');
    const up = F.el('span', 'fl-port-summary-up');
    sumUpEl = F.el('span', 'fl-port-summary-num mono');
    F.add(up, [F.el('i', 'fl-port-summary-arr', '↑'), sumUpEl]);
    const down = F.el('span', 'fl-port-summary-down');
    sumDownEl = F.el('span', 'fl-port-summary-num mono');
    F.add(down, [F.el('i', 'fl-port-summary-arr-down', '↓'), sumDownEl]);
    F.add(right, [sumCapEl, up, down]);
    F.add(bar, [left, right]);
    return bar;
  }

  /* Near-square wireframe RJ45 (viewBox 0 0 48 44, shown 54x50):
     double rounded hairline frame, standard inverted-"凸" latch socket
     (wide top, narrow bottom tab), 8 thin gold fingers confined to the
     top third, and two small LED / mounting holes at the bottom corners.
     CSS uses non-scaling-stroke so the hairlines stay exactly as thin. */
  function rj45Svg() {
    return '<span class="fl-port-icon">' +
      '<svg class="fl-rj45-svg" viewBox="0 0 48 44" width="54" height="50" ' +
        'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">' +
        '<rect class="fl-rj-frame" x="3" y="3" width="42" height="38" rx="5"/>' +
        '<rect class="fl-rj-inner" x="6" y="6" width="36" height="32" rx="3" stroke-opacity="0.45" stroke-width="1"/>' +
        '<path class="fl-rj-slot" d="M12 10 H36 V26 H29 V30 H27 V33 H21 V30 H19 V26 H12 Z"/>' +
        '<path class="fl-rj-pin" d="M15.5 10 V17 M18 10 V17 M20.5 10 V17 M23 10 V17 ' +
          'M25.5 10 V17 M28 10 V17 M30.5 10 V17 M33 10 V17" stroke-width="1.2" stroke-linecap="round"/>' +
        '<circle class="fl-rj-led" cx="11" cy="34" r="2.2"/>' +
        '<circle class="fl-rj-led" cx="37" cy="34" r="2.2"/>' +
        '<circle class="fl-rj-led-hi" cx="10.3" cy="33.3" r="0.45"/>' +
        '<circle class="fl-rj-led-hi" cx="36.3" cy="33.3" r="0.45"/>' +
      '</svg>' +
    '</span>';
  }

  function rateInfo(p) {
    const up = !!p.up;
    const mb = parseInt(String(p.speed || '').replace(/[^0-9]/g, ''), 10) || 0;
    const tier = !up ? 'off' : (mb >= 2500 ? 'multi' : 'gig');
    let label = 'OFF';
    if (up) label = mb >= 10000 ? (mb / 1000) + 'G' : (mb ? mb + 'M' : 'LINK');
    return { up: up, mb: mb, tier: tier, label: label };
  }

  /* Compact bps micro-readout: single formatter shared by the rate row under
     each port card, the footer totals and the port tooltip (RX/TX), so all
     three readouts always agree. */
  function fmtMicro(bytesPerSec) {
    const b = Math.max(0, Number(bytesPerSec) || 0) * 8; // bits per second
    if (b >= 1073741824) return (b / 1073741824).toFixed(1) + 'Gbps';
    if (b >= 1048576) return (b / 1048576).toFixed(b >= 10485760 ? 0 : 1) + 'Mbps';
    if (b >= 1024) return Math.round(b / 1024) + 'Kbps';
    return Math.round(b) + 'bps';
  }

  /* Body-level singleton tooltip: position:absolute, never in document flow. */
  function ensureTip() {
    if (tipEl) return tipEl;
    tipEl = F.el('div', 'fl-port-tooltip');
    document.body.appendChild(tipEl);
    const hide = () => { tipEl.classList.remove('is-show'); tipEl._card = null; };
    const move = e => {
      const card = e.target && e.target.closest ? e.target.closest('.fl-port-node') : null;
      if (!card) { hide(); return; }
      const html = card.dataset.tip || '';
      if (tipEl.dataset.html !== html) { tipEl.innerHTML = html; tipEl.dataset.html = html; }
      tipEl._card = card;
      tipEl.classList.add('is-show');
      const r = card.getBoundingClientRect(), t = tipEl.getBoundingClientRect();
      let x = r.left + r.width / 2 - t.width / 2;
      let y = r.top - t.height - 10;
      if (y < 8) y = r.bottom + 10;
      x = Math.max(8, Math.min(window.innerWidth - t.width - 8, x));
      tipEl.style.left = Math.round(x + window.scrollX) + 'px';
      tipEl.style.top = Math.round(y + window.scrollY) + 'px';
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseleave', hide);
    window.addEventListener('scroll', hide, { passive: true });
    return tipEl;
  }

  /* RX/TX come from the exact same per-port values the card row shows
     (WAN falls back to the router-wide throughput) so the two never drift. */
  function tipHtml(p, info, rx, tx) {
    const duplex = !info.up ? F._('未连接')
      : (/half/i.test(String(p.duplex || '')) ? F._('半双工') : F._('全双工'));
    return '<div class="fl-ptt-name mono">' + esc((p.name || '').toUpperCase() + ' ' + (p.role || '')) + '</div>' +
      '<div class="fl-ptt-row"><span>' + F._('双工模式') + '</span><b>' + esc(duplex) + '</b></div>' +
      '<div class="fl-ptt-row"><span>RX</span><b class="mono">' + fmtMicro(rx) + '</b></div>' +
      '<div class="fl-ptt-row"><span>TX</span><b class="mono">' + fmtMicro(tx) + '</b></div>' +
      '<div class="fl-ptt-row"><span>' + F._('链路速率') + '</span><b class="mono">' + esc(info.label) + '</b></div>';
  }

  /* Port-count-driven scale ladder with 6 ports as the 1:1 baseline.
     CSS clamps the effective icon scale to [0.82, 1.22] as a second guard,
     so sparse 2-port boards never render clumsy oversized icons and dense
     9+ port boards never shrink to illegible hairlines.  --port-gap drives
     both the vertical rhythm between bus rows and the horizontal gutter
     between port columns; layoutBuses() reads real offsetLeft/offsetWidth
     so topology wires follow the gap automatically. */
  const PORT_SCALE_MIN = 0.82, PORT_SCALE_MAX = 1.22;
  function applyPortScale(n) {
    const count = Math.max(1, Number(n) || 1);
    let scale, gap;
    if (count <= 2) { scale = 1.22; gap = 14; }
    else if (count <= 4) { scale = 1.12; gap = 14; }
    else if (count <= 6) { scale = 1.00; gap = 14; }  /* 6-port baseline */
    else if (count <= 8) { scale = 0.86; gap = 10; }
    else { scale = 0.82; gap = 8; }
    scale = Math.min(PORT_SCALE_MAX, Math.max(PORT_SCALE_MIN, scale));
    if (portsEl.dataset.portCount !== String(count)) {
      portsEl.dataset.portCount = String(count);
      portsEl.style.setProperty('--port-scale', String(scale));
      portsEl.style.setProperty('--port-gap', gap + 'px');
    }
    return scale + '|' + gap;
  }

  /* Columns per bus row: <=6 ports sit on a single full busbar; 7-8 use 4+4,
     >8 wrap naturally onto 6-wide busbars (4-6 per row).  Narrow containers
     reduce to 3 or 2 so labels never collide. */
  function colsFor(n, w) {
    const width = w || portsEl.clientWidth || 1000;
    if (width < 420) return Math.min(2, Math.max(1, n));
    if (width < 620) return Math.min(3, Math.max(1, n));
    if (n <= 6) return Math.max(1, n);
    return n <= 8 ? 4 : 6;
  }

  /* Three-line rounded topology per row:
     1. Centre stem drops ~14px from the RJ45 bottom to a 3px glowing dot,
        leaving a strict 6px gap above the rate capsule (never touching it);
     2. Symmetric left/right elbows (rx=6) drop from the port bottom corners
        and turn outward into the shared horizontal 1px bus;
     3. r=2.5 junction dots sit at the midpoint BETWEEN neighbouring ports.
     Built once per structure/resize; ticks only flip data-* attributes. */
  function layoutBuses() {
    rowsMeta.forEach(meta => {
      const row = meta.row, svg = meta.svg;
      const zone = row.querySelector('.fl-port-bus-zone');
      const W = row.clientWidth || portsEl.clientWidth || 600;
      const H = zone ? (zone.offsetHeight || 22) : 22;
      const top = zone ? zone.offsetTop : 0;
      const yBus = 6;
      const yDot = Math.min(H - 7.5, 14);
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.style.top = top + 'px';
      svg.style.height = H + 'px';
      let html = '';
      const centers = meta.cells.map(c => c.el.offsetLeft + c.el.offsetWidth / 2);
      meta.cells.forEach((c, i) => {
        const left = c.el.offsetLeft;
        const w = c.el.offsetWidth;
        const cx = centers[i];
        const x2 = Math.min(W, left + w);
        const xl = Math.max(0, cx - 14);
        const xr = Math.min(W, cx + 14);
        const dir = i % 2 === 0 ? 1 : -1;
        const hEnd = cx + dir * Math.min(w * 0.44, 52);
        html += '<g class="fl-bus-group" data-idx="' + i + '">' +
          '<line class="fl-bus-seg" x1="' + left + '" y1="' + yBus + '" x2="' + x2 + '" y2="' + yBus + '"/>' +
          '<path class="fl-bus-elbow" d="M' + xl + ',-1 V0 Q' + xl + ',' + yBus + ' ' + (xl - 6) + ',' + yBus + '"/>' +
          '<path class="fl-bus-elbow" d="M' + xr + ',-1 V0 Q' + xr + ',' + yBus + ' ' + (xr + 6) + ',' + yBus + '"/>' +
          '<line class="fl-bus-stem" x1="' + cx + '" y1="-1" x2="' + cx + '" y2="' + yDot + '"/>' +
          '<circle class="fl-bus-dot" cx="' + cx + '" cy="' + yDot + '" r="1.5"/>' +
          '<path class="fl-bus-flow-v" d="M' + cx + ',-1 V' + yDot + '"/>' +
          '<path class="fl-bus-flow-h" d="M' + cx + ',' + yBus + ' L' + hEnd + ',' + yBus + '"/>' +
        '</g>';
      });
      for (let i = 0; i < centers.length - 1; i++) {
        const mx = (centers[i] + centers[i + 1]) / 2;
        html += '<circle class="fl-bus-jdot" data-gap="' + i + '" cx="' + mx + '" cy="' + yBus + '" r="2.5"/>';
      }
      svg.innerHTML = html;
      meta.groups = Array.prototype.slice.call(svg.querySelectorAll('.fl-bus-group'));
      meta.jdots = Array.prototype.slice.call(svg.querySelectorAll('.fl-bus-jdot'));
    });
    if (lastSnapshot) applyState(lastSnapshot);
  }

  function buildRows(ports, cols) {
    portsEl.innerHTML = '';
    rowsMeta = [];
    for (let i = 0; i < ports.length; i += cols) {
      const chunk = ports.slice(i, i + cols);
      const row = F.el('div', 'fl-ports-row');
      row.style.setProperty('--bus-cols', String(cols));
      const cells = [];
      chunk.forEach(p => {
        const name = String(p.name || '');
        const role = String(p.role || '').toUpperCase();
        const node = F.el('div', 'fl-port-node');
        node.dataset.key = name;
        node.innerHTML =
          '<div class="fl-port-top"><strong class="fl-port-name mono">' + esc(name) + '</strong>' +
            '<span class="fl-port-role">' + esc(role) + '</span></div>' +
          rj45Svg() +
          '<div class="fl-port-bus-zone" aria-hidden="true"></div>' +
          '<span class="fl-port-rate-pill mono"></span>' +
          '<span class="fl-port-flow mono"></span>';
        row.appendChild(node);
        cells.push({
          el: node,
          pill: node.querySelector('.fl-port-rate-pill'),
          flow: node.querySelector('.fl-port-flow')
        });
      });
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'fl-port-bus-svg');
      svg.setAttribute('aria-hidden', 'true');
      row.appendChild(svg);
      portsEl.appendChild(row);
      rowsMeta.push({ row: row, svg: svg, cells: cells, groups: [], ports: chunk });
    }
    layoutBuses();
  }

  function applyState(s) {
    const ports = s.ports || [];
    let k = 0;
    let totalRx = 0, totalTx = 0;
    rowsMeta.forEach(meta => {
      meta.ports.forEach((p, i) => {
        const ref = meta.cells[i];
        const g = meta.groups[i];
        if (!ref) return;
        const info = rateInfo(p);
        const linked = linkedClients(s, p);
        const linkedRx = linked.reduce((a, x) => a + (Number(x.rx) || 0), 0);
        const linkedTx = linked.reduce((a, x) => a + (Number(x.tx) || 0), 0);
        const isWan = /wan/i.test(String(p.role || '')) || /^eth0$/i.test(String(p.name || ''));
        /* WAN falls back to the router's global traffic when no client is
           bound to the physical WAN port; LAN ports sum their linked clients. */
        const rx = isWan ? Math.max(linkedRx, Number(s.rx) || 0) : linkedRx;
        const tx = isWan ? Math.max(linkedTx, Number(s.tx) || 0) : linkedTx;
        const live = info.up && (rx + tx) > 0;
        /* One pair of displayed values per port: the card row, its pulse and
           the tooltip all read these (down ports report 0). */
        const showRx = info.up ? rx : 0;
        const showTx = info.up ? tx : 0;
        if (info.up) {
          totalRx += rx;
          totalTx += tx;
        }
        const node = ref.el;
        if (node.dataset.tier !== info.tier) node.dataset.tier = info.tier;
        if (node.dataset.up !== String(info.up)) node.dataset.up = String(info.up);
        if (ref.pill.textContent !== info.label) ref.pill.textContent = info.label;
        const flowKey = info.up ? (fmtMicro(showTx) + '|' + fmtMicro(showRx)) : '';
        if (ref.flow.dataset.key !== flowKey) {
          ref.flow.dataset.key = flowKey;
          ref.flow.innerHTML = info.up
            ? '<span class="fl-flow-up">↑</span> ' + fmtMicro(showTx) +
              '  <span class="fl-flow-down">↓</span> ' + fmtMicro(showRx)
            : '';
        }
        node.classList.toggle('is-live', live);
        /* Higher traffic → brisker light pulse (0.85s fast … 2.6s gentle). */
        const dur = live
          ? Math.max(0.85, Math.min(2.6, 2.6 - Math.log10(1 + (rx + tx) / 4096) * 0.55))
          : 2.4;
        const durStr = dur.toFixed(2) + 's';
        if (node.style.getPropertyValue('--pulse-dur') !== durStr) node.style.setProperty('--pulse-dur', durStr);
        const html = tipHtml(p, info, showRx, showTx);
        if (node.dataset.tip !== html) {
          node.dataset.tip = html;
          /* Refresh the open tooltip in place while it hovers this port. */
          if (tipEl && tipEl.classList.contains('is-show') && tipEl._card === node) {
            tipEl.innerHTML = html;
            tipEl.dataset.html = html;
          }
        }
        if (g) {
          if (g.dataset.tier !== info.tier) g.dataset.tier = info.tier;
          if (g.dataset.live !== String(live)) g.dataset.live = String(live);
          if (g.style.getPropertyValue('--pulse-dur') !== durStr) g.style.setProperty('--pulse-dur', durStr);
        }
        k++;
      });
      /* Midpoint bus dots inherit the strongest adjacent link tier. */
      const tiers = meta.ports.map(p => rateInfo(p).tier);
      (meta.jdots || []).forEach((dot, i) => {
        const a = tiers[i], b = tiers[i + 1];
        const tier = (a === 'multi' || b === 'multi') ? 'multi'
          : ((a === 'gig' || b === 'gig') ? 'gig' : 'off');
        if (dot.dataset.tier !== tier) dot.dataset.tier = tier;
      });
    });
    /* Footer summary: static legend is built once; only the right-side
       total-throughput readout is updated per tick. */
    if (sumCapEl) {
      const cap = F._('总吞吐') + ':';
      if (sumCapEl.textContent !== cap) sumCapEl.textContent = cap;
    }
    if (sumUpEl) {
      const u = fmtMicro(totalTx);
      if (sumUpEl.textContent !== u) sumUpEl.textContent = u;
    }
    if (sumDownEl) {
      const d = fmtMicro(totalRx);
      if (sumDownEl.textContent !== d) sumDownEl.textContent = d;
    }
    return k;
  }

  function updatePorts(s) {
    const ports = s.ports || [];
    const n = ports.length;
    lastSnapshot = s;
    ensureTip();
    const scaleSig = applyPortScale(n);
    const cols = colsFor(n, portsEl.clientWidth);
    /* Structure signature intentionally EXCLUDES speed/up/rx/tx so a live
       tick never rebuilds nodes or restarts the SVG pulse animation. */
    const current = cols + '|' + scaleSig + '|' + ports.map(p =>
      String(p.name || '') + ':' + String(p.role || '')).join(';');
    if (sig !== current) {
      sig = current;
      buildRows(ports, cols);
    }
    const seen = applyState(s);
    if (metaEl) metaEl.textContent = seen ? F.fmt(F._('%d/%d 已连'), ports.filter(p => p.up).length, seen) : '';
  }

  function onResize() {
    if (!portsEl || !lastSnapshot) return;
    const n = (lastSnapshot.ports || []).length;
    const cols = colsFor(n, portsEl.clientWidth);
    const curCols = rowsMeta.length ? Number(rowsMeta[0].row.style.getPropertyValue('--bus-cols')) : 0;
    if (cols !== curCols) {
      sig = '';
      updatePorts(lastSnapshot);
    } else {
      layoutBuses();
    }
  }

  /* Short band label used by the KPI badge and the client badges. */
  function bandShort(band) {
    const b = String(band || '').toLowerCase();
    if (/6/.test(b)) return '6G';
    if (/5/.test(b)) return '5G';
    if (/2\.4/.test(b)) return '2.4G';
    return String(band || '').trim();
  }
  F.bandShort = bandShort;

  function update() {
    const s = F.snapshot(); if (!s) return;
    updatePorts(s);
    if (F.SysLoad) {
      F.SysLoad.update(s);
      F.SysLoad.syncBadge(msBadgeEl);
    }
  }

  F.initHardware = function (mount) {
    mount.appendChild(hardwarePanel());
    update();
    if (window.ResizeObserver) {
      ro = new ResizeObserver(() => onResize());
      ro.observe(portsEl);
    } else {
      window.addEventListener('resize', onResize, { passive: true });
    }
    document.addEventListener('flux:tick', update);
    document.addEventListener(F.Profiles ? F.Profiles.EVENT : 'flux:clientprofiles', update);
  };
})(window.Flux);



/* ---- 08b-sysload.js ---- */
/* luci-theme-flux — Memory & Storage panel (single waffle + plan-A tiles).
 * -------------------------------------------------------------------------
 * Replaces the former System Load panel in the lower-right hardware cell.
 * Geometry lives in 06b-sysload.css; this module builds:
 *   - one 100-cell (5 x 20, column-major, 1 cell = 1%) memory waffle inside
 *     a rounded recessed well beside a 2 x 2 metric grid with a faint cross
 *     divider and colour-coded dots matching the waffle categories;
 *   - up to 3 thin-framed storage tiles (plan A: recessed plate + 1px border
 *     + 2px bottom waterline) laid out in a single responsive row
 *     (--cols = min(max(visible, 1), 3)), never a second row and never a
 *     coloured top border;
 *   - the "All storage partitions" dialog (plain DOM, no library) listing
 *     every real partition as the same plan-A tile, with a filtered-mount
 *     footnote, live in-place updates and focus/scroll restoration.
 * Data comes from flux-api -> hw.memDetail (bytes), hw.mounts (1K blocks)
 * and hw.dockerRoot (optional docker data-root path, read from
 * /etc/docker/daemon.json by the snapshot CGI; no docker commands run in the
 * polling path).
 *
 * Partitions are grouped by underlying device (fallback: identical volume
 * signature), system pseudo filesystems / /rom / non-root tmpfs + overlay /
 * container runtime sub-mounts are filtered out (filteredCount drives the
 * dialog footnote), the home card shows the top 3 by utility (root first,
 * >= 80/90% alert partitions jump the queue, then /tmp, Docker data disk /
 * host data disks, other and /boot last) and the rest live in the dialog.
 */
(function (F) {
  'use strict';

  var panel = null, refs = null, totalCount = 0, filteredCount = 0;
  var orderedCache = [], shownCache = [];
  var MEM_CELLS = 100, MAX_CARDS = 3, WARN_PCT = 80, DANGER_PCT = 90;
  var modal = null, modalRefs = null, lastTrigger = null;
  var modalStructSig = '';
  var SVG_NS = 'http://www.w3.org/2000/svg';

  /* Pseudo filesystems that never represent real storage. tmpfs / ramfs /
     overlay are handled separately because /tmp and / are whitelisted. */
  var PSEUDO_FS = {
    proc: 1, sysfs: 1, devtmpfs: 1, devpts: 1, cgroup: 1, cgroup2: 1,
    debugfs: 1, pstore: 1, securityfs: 1, tracefs: 1, bpf: 1, bpffs: 1,
    nsfs: 1, mqueue: 1, hugetlbfs: 1, autofs: 1, configfs: 1, fusectl: 1,
    efivarfs: 1, rpc_pipefs: 1, nfsd: 1, binfmt_misc: 1, selinuxfs: 1,
    pstorefs: 1, shm: 1
  };
  /* Container runtime sub-mounts: host data disks stay, per-layer / per-
     container binds never become rows of their own. */
  var CONTAINER_PATH_RE = /(?:\/docker\/(?:overlay2|containers|volumes)(?:\/|$)|\/containerd(?:\/|$)|\/buildkit(?:\/|$)|\/var\/run\/docker(?:\/|$)|\/run\/docker(?:\/|$)|\/kubelet(?:\/|$))/;

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  function L() {
    return {
      title: F._('内存与存储'),
      partitions: F._('%d 个分区'),
      partitionsCap: F._('%d/%d 个分区'),
      memory: F._('内存'),
      total: F._('总计 %s'),
      swap: F._('Swap %s'),
      used: F._('已用'), buffered: F._('缓冲'), cached: F._('缓存'), free: F._('空闲'),
      storage: F._('存储'),
      freeSuffix: F._('%s 剩余'),
      usedPct: F._('占用 %s'),
      freeCap: F._('剩余 %s'),
      sys: F._('系统空间'), tmp: F._('临时空间'), boot: F._('启动分区'),
      overlay: F._('覆盖分区'),
      rootSuffix: F._('（根分区）'),
      sysShort: F._('系统'), tmpShort: F._('临时'),
      bootShort: F._('启动'), overlayShort: F._('覆盖'),
      noMounts: F._('无挂载数据'),
      memTip: F._('净已用 %s · 缓冲 %s · 缓存 %s · 空闲 %s'),
      allTitle: F._('全部存储分区'),
      allCount: F._('共 %d 个'),
      altMount: F._('另挂载于 %s'),
      ro: F._('只读'),
      dockerTip: F._('Docker 数据盘'),
      close: F._('关闭弹窗'),
      filteredNote: F._('已过滤 %d 个系统/容器虚拟挂载'),
      hiddenWarn: F._('有 %d 个未展示分区空间不足，点击查看全部'),
      viewAll: F._('点击查看全部 %d 个分区')
    };
  }

  /* Adaptive byte formatter: B / KB / MB / GB / TB. Memory keeps two GB
     decimals (3.76 GB) and integer MB above 100 (324 MB); small storage
     readings keep one decimal (7.3 MB, 63.9 MB). */
  function fmtBytes(bytes) {
    var b = Math.max(0, num(bytes));
    if (b >= 1099511627776) return (b / 1099511627776).toFixed(2) + ' TB';
    var mb = b / 1048576;
    if (mb >= 1024) return (mb / 1024).toFixed(2) + ' GB';
    if (mb >= 100) return Math.round(mb) + ' MB';
    if (mb >= 1) return (Math.round(mb * 10) / 10) + ' MB';
    var kb = b / 1024;
    if (kb >= 1) return (kb >= 100 ? Math.round(kb) : Math.round(kb * 10) / 10) + ' KB';
    return Math.round(b) + ' B';
  }
  /* Split into number + unit so the storage tile can render a big number
     with a secondary "MB 剩余" suffix ("MB free" in English). */
  function fmtSplit(bytes) {
    var s = fmtBytes(bytes);
    var i = s.lastIndexOf(' ');
    return { num: s.slice(0, i), unit: s.slice(i + 1) };
  }
  /* Same-unit capacity pair prints the unit once at the end
     ("235 / 883 MB"); cross-unit pairs keep both ("29.9 MB / 1.88 GB"). */
  function fmtPair(a, b) {
    var fa = fmtBytes(a), fb = fmtBytes(b);
    var ua = fa.replace(/^.* /, ''), ub = fb.replace(/^.* /, '');
    return ua === ub ? fa.replace(/ [\w]+$/, '') + ' / ' + fb : fa + ' / ' + fb;
  }
  /* Compact fallback for narrow tiles: single-letter units and no spaces
     ("235/883M", "40.2M/1.9G"); the full MB/GB pair stays in the title. */
  function fmtCompact(bytes) {
    var b = Math.max(0, num(bytes));
    if (b >= 1099511627776) return (b / 1099511627776).toFixed(1) + 'G';
    var mb = b / 1048576;
    if (mb >= 1024) return (mb / 1024).toFixed(1) + 'G';
    if (mb >= 1) return (mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10) + 'M';
    var kb = b / 1024;
    if (kb >= 1) return (kb >= 100 ? Math.round(kb) : Math.round(kb * 10) / 10) + 'K';
    return Math.round(b) + 'B';
  }
  function fmtPairCompact(a, b) {
    return fmtCompact(a) + '/' + fmtCompact(b);
  }
  /* Capacity line paints the full pair first; if the tile is too narrow it
     degrades to the compact form, and only then CSS ellipsis + title. */
  function setCapText(cap, used, total) {
    var full = fmtPair(used, total);
    cap.title = full;
    setText(cap, full);
    if (cap.scrollWidth > cap.clientWidth + 1) {
      setText(cap, fmtPairCompact(used, total));
    }
  }

  /* Allocate exactly N cells across categories by largest-remainder shares.
     Every category with a positive value lights at least one cell; the
     sum is guaranteed to equal n (100 memory cells == exactly 100%). */
  function allocate(vals, n) {
    var sum = 0, i, j, out = [], frac = [], total = 0;
    for (i = 0; i < vals.length; i++) sum += Math.max(0, vals[i]);
    if (sum <= 0) {
      return vals.map(function (_, idx) { return idx === vals.length - 1 ? n : 0; });
    }
    for (i = 0; i < vals.length; i++) {
      var raw = Math.max(0, vals[i]) / sum * n;
      out[i] = Math.floor(raw);
      frac[i] = raw - out[i];
      total += out[i];
    }
    var left = n - total;
    while (left > 0) {
      var best = -1, pick = 0;
      for (i = 0; i < vals.length; i++) {
        if (frac[i] > best) { best = frac[i]; pick = i; }
      }
      out[pick]++; frac[pick] = -1; left--;
    }
    for (i = 0; i < vals.length; i++) {
      if (vals[i] > 0 && out[i] < 1) {
        var donor = -1, biggest = 1;
        for (j = 0; j < vals.length; j++) {
          var floor = vals[j] > 0 ? 1 : 0;
          if (out[j] > floor && out[j] > biggest) { biggest = out[j]; donor = j; }
        }
        if (donor >= 0) { out[donor]--; out[i] = 1; }
      }
    }
    total = 0;
    for (i = 0; i < out.length; i++) total += out[i];
    while (total < n) {
      var big = 0;
      for (i = 1; i < vals.length; i++) if (vals[i] > vals[big]) big = i;
      out[big]++; total++;
    }
    while (total > n) {
      var shrink = -1, mx = -1;
      for (i = 0; i < vals.length; i++) {
        var min = vals[i] > 0 ? 1 : 0;
        if (out[i] > min && out[i] > mx) { mx = out[i]; shrink = i; }
      }
      if (shrink < 0) break;
      out[shrink]--; total--;
    }
    return out;
  }

  function parseMem(h) {
    var d = h.memDetail || {};
    var total = num(d.total) || num(h.memTotal) * 1048576;
    var available = num(d.available) || Math.max(0, total - num(h.memUsed) * 1048576);
    var free = num(d.free) || available;
    var buffered = num(d.buffered);
    var cached = num(d.cached);
    /* Older firmwares / mock data only expose the combined cache figure. */
    if (!d.cached && typeof h.memCached === 'number') {
      var combined = Math.max(0, h.memCached * 1048576);
      buffered = buffered || Math.min(combined, Math.round(combined * 0.16));
      cached = Math.max(0, combined - buffered);
    }
    free = Math.min(free, total);
    var netUsed = Math.max(0, total - free - buffered - cached);
    var swapTotal = num(d.swapTotal);
    var swapFree = Math.min(num(d.swapFree), swapTotal);
    return {
      total: total, available: available, free: free,
      buffered: buffered, cached: cached, netUsed: netUsed,
      swapTotal: swapTotal, swapFree: swapFree,
      swapUsed: Math.max(0, swapTotal - swapFree)
    };
  }

  /* ---- mount filtering / dedupe ----------------------------------------- */
  function devKey(dev) { return String(dev || '').replace(/^\/dev\//, '').trim(); }
  function mountPrio(p) {
    if (p === '/') return 0;
    if (p === '/boot') return 1;
    if (p === '/overlay') return 2;
    if (p === '/tmp') return 3;
    return 4 + String(p).split('/').length * 100 + String(p).length;
  }
  function inferFs(dev) {
    var d = String(dev || '');
    if (/^tmpfs/i.test(d)) return 'tmpfs';
    if (/^overlay/i.test(d)) return 'overlay';
    if (/^\/dev\//.test(d)) return '';
    return d.split(':')[0] || '';
  }
  function devShort(dev, fstype) {
    var d = String(dev || '');
    if (fstype === 'overlay' || /^overlay/i.test(d)) return 'overlayfs';
    if (fstype === 'tmpfs' || /tmpfs/i.test(d)) return 'tmpfs';
    if (/^\/dev\//.test(d)) return d.replace(/^\/dev\//, '');
    return fstype || d || 'disk';
  }
  /* Tech micro-pill on the tile headline.  Root shows the real root fs
     (overlay normalised to overlayfs); /tmp is always tmpfs; other mounts
     show the block-device short name unless the mount path already
     contains it (e.g. /mnt/sda1) — then the fs type avoids duplication. */
  function chipLabel(g) {
    var m = String(g.mount || '');
    var f = String(g.fstype || '');
    if (m === '/') return /^overlay/i.test(f) ? 'overlayfs' : (f || devShort(g.device, f));
    if (m === '/tmp') return 'tmpfs';
    var ds = String(g.device || '').replace(/^\/dev\//, '');
    if (ds) return m.indexOf(ds) >= 0 ? (f || ds) : ds;
    return f || 'disk';
  }
  function partLabel(m) {
    /* short: compact name for the tile headline; title: full name for tips. */
    if (m.mount === '/') return { title: L().sys, short: L().sysShort, sub: '/' };
    if (m.mount === '/tmp') return { title: L().tmp, short: L().tmpShort, sub: '/tmp' };
    if (m.mount === '/boot') return { title: L().boot, short: L().bootShort, sub: '/boot' };
    if (m.mount === '/overlay') return { title: L().overlay, short: L().overlayShort, sub: '/overlay' };
    var seg = String(m.mount || '').replace(/\/+$/, '').split('/').pop();
    return { title: seg || m.mount, short: seg || m.mount, sub: m.mount };
  }
  function pctOf(m) {
    return m && m.total ? Math.max(0, Math.min(100, m.used / m.total * 100)) : 0;
  }
  function sevOf(pct) { return pct >= DANGER_PCT ? 'alert' : (pct >= WARN_PCT ? 'warn' : 'ok'); }

  /* A mount row is dropped (and counted in filteredCount) when it is a
     system pseudo filesystem, a non-/tmp tmpfs, a non-root overlay, the
     read-only firmware /rom, a container runtime sub-mount, an invalid
     (total <= 0) entry, or lives under /dev, /proc or /sys.  '/' and '/tmp'
     are always whitelisted; real block-device host mounts are kept. */
  function isFilteredMount(mount, fstype, total) {
    if (!(total > 0)) return true;
    if (mount === '/' || mount === '/tmp') return false;
    if (/^\/(dev|proc|sys)(\/|$)/.test(mount)) return true;
    if (CONTAINER_PATH_RE.test(mount)) return true;
    if (mount === '/rom' || (fstype === 'squashfs' && /(^|\/)rom$/.test(mount))) return true;
    if (fstype === 'tmpfs' || fstype === 'ramfs' || fstype === 'devtmpfs') return true;
    if (PSEUDO_FS[fstype] || /^cgroup/.test(fstype)) return true;
    if (fstype === 'overlay') return true;
    return false;
  }

  /* Fallback duplicate detection for rows without a /dev device node:
     same filesystem + exact size signature, or an overlay root whose
     backing device is mounted elsewhere (e.g. '/' over /dev/loop0). */
  function sameVolume(a, b) {
    if (!a || a.total !== b.total || a.used !== b.used) return false;
    if (a.fstype === b.fstype) return true;
    return (a.mount === '/' && a.fstype === 'overlay') ||
           (b.mount === '/' && b.fstype === 'overlay');
  }

  function finalizeGroup(arr) {
    arr = arr.slice().sort(function (a, b) {
      return mountPrio(a.mount) - mountPrio(b.mount);
    });
    var main = arr[0], realDev = null;
    for (var i = 0; i < arr.length; i++) {
      if (/^\/dev\//.test(arr[i].device)) { realDev = arr[i]; break; }
    }
    var out = {
      mount: main.mount,
      device: realDev ? realDev.device : main.device,
      fstype: main.fstype,
      ro: !!(main.ro || (realDev && realDev.ro)),
      total: main.total, used: main.used, avail: main.avail,
      pct: pctOf(main),
      short: devShort(main.device, main.fstype),
      extraMounts: [],
      isDockerRoot: false
    };
    arr.forEach(function (x) {
      if (x.mount !== out.mount && out.extraMounts.indexOf(x.mount) < 0) {
        out.extraMounts.push(x.mount);
      }
    });
    out.extraMounts.sort(function (a, b) { return mountPrio(a) - mountPrio(b); });
    return out;
  }

  function parseMounts(list, dockerRoot) {
    var filtered = 0, clean = [];
    (list || []).forEach(function (m) {
      if (!m || !m.mount) { filtered++; return; }
      var mount = String(m.mount);
      var dev = String(m.device || '');
      var total = num(m.total) * 1024;
      var fstype = String(m.fstype || '').toLowerCase() || inferFs(dev);
      if (isFilteredMount(mount, fstype, total)) { filtered++; return; }
      var used = num(m.used) * 1024;
      if (!used && m.pct) used = Math.round(total * num(m.pct) / 100);
      used = Math.max(0, Math.min(used, total));
      var avail = num(m.avail) * 1024;
      if (!(avail > 0)) avail = Math.max(0, total - used);
      clean.push({
        device: dev, mount: mount, fstype: fstype, ro: !!m.ro,
        total: total, used: used, avail: avail,
        pct: num(m.pct) || (total ? used / total * 100 : 0)
      });
    });

    /* Group 1: real /dev devices keyed by device node; tmpfs by mount path.
       Group 2: overlay roots / other named devices match an existing real
       group by exact volume signature, otherwise stand alone. */
    var buckets = {}, keys = [], fallback = [];
    clean.forEach(function (m) {
      var k = null;
      if (/^\/dev\//.test(m.device)) k = 'dev:' + devKey(m.device);
      else if (m.fstype === 'tmpfs' || m.fstype === 'ramfs') k = 'tmp:' + m.mount;
      if (k) {
        if (!buckets[k]) { buckets[k] = []; keys.push(k); }
        buckets[k].push(m);
      } else fallback.push(m);
    });
    fallback.forEach(function (m) {
      var hit = null;
      for (var i = 0; i < keys.length && !hit; i++) {
        if (keys[i].indexOf('dev:') !== 0) continue;
        var g = buckets[keys[i]];
        if (g[0] && sameVolume(g[0], m)) hit = keys[i];
      }
      if (hit) { buckets[hit].push(m); return; }
      var k2 = 'fs:' + (m.fstype || 'fs') + ':' + m.mount;
      if (!buckets[k2]) { buckets[k2] = []; keys.push(k2); }
      buckets[k2].push(m);
    });

    var groups = keys.map(function (k) { return finalizeGroup(buckets[k]); });
    markDockerRoot(groups, dockerRoot);
    return { groups: groups, filtered: filtered };
  }

  /* Lightweight Docker data-root marking: the snapshot CGI reports the
     data-root path from /etc/docker/daemon.json (empty when absent); mark
     the host partition that carries it, or a standalone /opt/docker mount.
     Never creates an extra virtual partition. */
  function isPathUnder(p, root) {
    if (!root) return false;
    if (p === root) return true;
    if (root === '/') return p.charAt(0) === '/';
    return p.indexOf(root + '/') === 0;
  }
  function markDockerRoot(groups, dockerRoot) {
    var target = String(dockerRoot || '').trim().replace(/\/+$/, '');
    var best = null;
    if (target) {
      groups.forEach(function (g) {
        if (isPathUnder(target, g.mount) &&
            (!best || g.mount.length > best.mount.length)) best = g;
      });
    }
    if (!best) {
      groups.forEach(function (g) {
        if (g.mount === '/opt/docker' || g.mount.indexOf('/opt/docker/') === 0) {
          if (!best || g.mount.length > best.mount.length) best = g;
        }
      });
    }
    if (best) best.isDockerRoot = true;
  }

  /* Home order (only when N > 3 are the first three picked):
       1. '/' always first;
       2. alert partitions jump in: >= 90% (danger) before >= 80% (warn),
          each tier by usage desc;
       3. remaining seats: /tmp -> Docker data disk / host data disks
          (isDockerRoot, /mnt/*, /opt, /srv, largest) -> other -> /boot. */
  function seatRank(g) {
    if (g.mount === '/tmp') return 0;
    if (/^\/(mnt|opt|srv|media|data)(\/|$)/.test(g.mount) ||
        /(?:usb|sd[a-z]\d|nvme|mmcblk)/i.test(g.mount)) {
      if (g.isDockerRoot) return 1;
      if (/^\/mnt(\/|$)/.test(g.mount)) return 2;
      if (/^\/opt(\/|$)/.test(g.mount)) return 3;
      if (/^\/srv(\/|$)/.test(g.mount)) return 4;
      return 5;
    }
    if (g.mount === '/boot') return 9;
    return 6;
  }
  function orderGroups(groups) {
    var root = [], rest = [];
    groups.forEach(function (g) { (g.mount === '/' ? root : rest).push(g); });
    if (!root.length) {
      for (var i = 0; i < rest.length; i++) {
        if (rest[i].mount === '/overlay') { root = [rest.splice(i, 1)[0]]; break; }
      }
    }
    var urgent = rest.filter(function (g) { return pctOf(g) >= WARN_PCT; })
      .sort(function (a, b) {
        var sa = pctOf(a) >= DANGER_PCT ? 1 : 0;
        var sb = pctOf(b) >= DANGER_PCT ? 1 : 0;
        if (sa !== sb) return sb - sa;
        return pctOf(b) - pctOf(a);
      });
    var normal = rest.filter(function (g) { return pctOf(g) < WARN_PCT; })
      .sort(function (a, b) {
        var d = seatRank(a) - seatRank(b);
        if (d) return d;
        return b.total - a.total;
      });
    return root.concat(urgent, normal);
  }
  function hiddenAlert(ordered, shownN) {
    var nWarn = 0, nAlert = 0;
    ordered.slice(shownN).forEach(function (g) {
      var p = pctOf(g);
      if (p >= DANGER_PCT) nAlert++; else if (p >= WARN_PCT) nWarn++;
    });
    return { level: nAlert ? 'alert' : (nWarn ? 'warn' : ''), count: nAlert + nWarn };
  }

  /* ---- DOM construction (once) ----------------------------------------- */
  function el(tag, cls, text, title) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (title) e.title = title;
    return e;
  }
  function cells(container, n, cls) {
    var out = [];
    for (var i = 0; i < n; i++) {
      var c = el('i', cls, '', '');
      container.appendChild(c);
      out.push(c);
    }
    return out;
  }
  function setText(node, txt) { if (node && node.textContent !== txt) node.textContent = txt; }
  function setHidden(node, on) { if (node && node.hidden !== !!on) node.hidden = !!on; }
  function chevronSvg() {
    var s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('class', 'fl-ms-pill-chev');
    s.setAttribute('viewBox', '0 0 8 8');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<path d="M1.4 2.7 4 5.4 6.6 2.7" fill="none" stroke="currentColor" ' +
      'stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>';
    return s;
  }

  function buildPanel() {
    var Lb = L();
    var root = el('div', 'flux-sysload-panel fl-ms-panel');

    /* ---- upper: memory ---- */
    var mem = el('div', 'fl-ms-mem');
    var memHead = el('div', 'fl-ms-sec-head');
    var memLeft = el('div', 'fl-ms-sec-left');
    memLeft.appendChild(el('strong', 'fl-ms-sec-title', Lb.memory));
    var pctPill = el('span', 'fl-ms-pct-pill mono', '', '');
    memLeft.appendChild(pctPill);
    var memMeta = el('div', 'fl-ms-sec-meta');
    var swapTxt = el('span', 'fl-ms-swap mono', '');
    swapTxt.hidden = true;
    var totalTxt = el('span', 'fl-ms-sec-right mono', '');
    memMeta.appendChild(swapTxt);
    memMeta.appendChild(totalTxt);
    memHead.appendChild(memLeft);
    memHead.appendChild(memMeta);
    mem.appendChild(memHead);

    /* 5 x 20 column-major waffle (100 cells = 1% each) beside a 2 x 2
       metric grid with a faint cross divider. */
    var memBody = el('div', 'fl-ms-membody');
    var waffle = el('div', 'flux-waffle-well fl-ms-waffle');
    var memCells = cells(waffle, MEM_CELLS, 'fl-ms-cell is-free');
    memBody.appendChild(waffle);

    var metrics = el('div', 'fl-ms-metrics');
    var defs = [
      { kind: 'used', label: Lb.used, pct: true },
      { kind: 'buf', label: Lb.buffered },
      { kind: 'cache', label: Lb.cached, pct: true },
      { kind: 'free', label: Lb.free }
    ];
    var metricVals = [], metricPcts = [];
    defs.forEach(function (d) {
      var box = el('div', 'fl-ms-metric fl-ms-metric-' + d.kind);
      var line = el('div', 'fl-ms-metric-line');
      line.appendChild(el('i', 'fl-ms-dot is-' + d.kind));
      line.appendChild(el('span', 'fl-ms-metric-label', d.label));
      var row = el('div', 'fl-ms-metric-row');
      var v = el('strong', 'fl-ms-metric-val mono', '—');
      row.appendChild(v);
      var p = null;
      if (d.pct) {
        p = el('em', 'fl-ms-metric-pct mono', '');
        row.appendChild(p);
      }
      box.appendChild(line);
      box.appendChild(row);
      metrics.appendChild(box);
      metricVals.push(v);
      metricPcts.push(p);
    });
    memBody.appendChild(metrics);
    mem.appendChild(memBody);
    root.appendChild(mem);

    root.appendChild(el('div', 'fl-ms-divider'));

    /* ---- lower: storage tiles (plan A, no waffle) ---- */
    var storage = el('div', 'fl-ms-storage');
    var stHead = el('div', 'fl-ms-sec-head');
    stHead.appendChild(el('strong', 'fl-ms-sec-title', Lb.storage));
    storage.appendChild(stHead);

    var grid = el('div', 'fl-ms-part-grid');
    grid.style.setProperty('--cols', '1');
    var cards = [];
    for (var r = 0; r < MAX_CARDS; r++) {
      var card = el('div', 'fl-ms-tile fl-ms-partcard');
      card.hidden = true;
      /* Row 1: mount path (primary) + tech micro-pill (fs/device), pct pill. */
      var head = el('div', 'fl-ms-pc-head');
      var left = el('div', 'fl-ms-pc-left');
      var path = el('strong', 'fl-ms-pc-path mono', '');
      var chip = el('span', 'fl-ms-pc-chip mono', '');
      left.appendChild(path);
      left.appendChild(chip);
      var pct = el('span', 'fl-ms-pc-pct mono', '');
      head.appendChild(left);
      head.appendChild(pct);
      var main = el('div', 'fl-ms-pc-main');
      var freeNum = el('strong', 'fl-ms-pc-free mono', '');
      var freeUnit = el('span', 'fl-ms-pc-unit mono', '');
      main.appendChild(freeNum);
      main.appendChild(freeUnit);
      /* Row 3: capacity only, left-aligned on the same edge as rows 1-2. */
      var foot = el('div', 'fl-ms-pc-foot');
      var cap = el('span', 'fl-ms-pc-cap mono', '');
      foot.appendChild(cap);
      var bar = el('div', 'fl-ms-bar');
      var fill = el('i', 'fl-ms-fill');
      bar.appendChild(fill);
      card.appendChild(head);
      card.appendChild(main);
      card.appendChild(foot);
      card.appendChild(bar);
      grid.appendChild(card);
      cards.push({ card: card, path: path, chip: chip, pct: pct,
                   freeNum: freeNum, freeUnit: freeUnit, cap: cap,
                   fill: fill });
    }
    storage.appendChild(grid);
    root.appendChild(storage);

    refs = {
      pctPill: pctPill, swapTxt: swapTxt, totalTxt: totalTxt,
      waffle: waffle, memCells: memCells,
      metricVals: metricVals, metricPcts: metricPcts,
      stHead: stHead, grid: grid, cards: cards
    };
    return root;
  }

  /* ---- tile painting (shared by home cards and dialog rows) ------------- */
  function tileTip(g, exactPct, avail, Lb) {
    var t = partLabel(g).title;
    if (g.mount === '/') t += Lb.rootSuffix;
    var parts = [t, g.mount];
    if (g.device) parts.push(g.device + (g.fstype ? ' (' + g.fstype + ')' : ''));
    parts.push(F.fmt(Lb.usedPct, exactPct.toFixed(1) + '%'));
    parts.push(F.fmt(Lb.freeCap, fmtBytes(avail)));
    if (g.extraMounts && g.extraMounts.length) {
      parts.push(F.fmt(Lb.altMount, g.extraMounts.join(', ')));
    }
    if (g.isDockerRoot) parts.push(Lb.dockerTip);
    return parts.join(' · ');
  }
  function paintBar(fill, pct) {
    var zero = !(pct > 0);
    var txt = zero ? '0%' : Math.min(100, pct).toFixed(1) + '%';
    if (fill.dataset.w !== txt) {
      fill.dataset.w = txt;
      fill.style.width = txt;
    }
    var z = zero ? '1' : '0';
    if (fill.dataset.zero !== z) fill.dataset.zero = z;
  }
  function paintSev(node, sev) {
    if (node.dataset.sev !== sev) node.dataset.sev = sev;
  }

  /* ---- "All storage partitions" dialog (lazy, body-level) --------------- */
  function buildModalRow(g) {
    var Lb = L();
    var row = el('div', 'fl-ms-tile fl-ms-mrow');
    var info = el('div', 'fl-ms-mr-info');
    var l1 = el('div', 'fl-ms-mr-l1');
    var lb = partLabel(g);
    var name = el('strong', 'fl-ms-mr-name', lb.title);
    var path = el('span', 'fl-ms-mr-path mono', lb.sub);
    var tag = el('span', 'fl-ms-mr-tag mono', g.short || '');
    tag.hidden = !g.short;
    var ro = el('span', 'fl-ms-mr-tag fl-ms-mr-ro mono', 'ro', Lb.ro);
    ro.hidden = !g.ro;
    var docker = el('span', 'fl-ms-mr-tag fl-ms-mr-docker mono', 'docker', Lb.dockerTip);
    docker.hidden = !g.isDockerRoot;
    F.add(l1, [name, path, tag, ro, docker]);
    var subParts = [];
    if (g.device) subParts.push(g.device);
    if (g.fstype) subParts.push(g.fstype);
    if (g.extraMounts && g.extraMounts.length) {
      subParts.push(F.fmt(Lb.altMount, g.extraMounts.join(', ')));
    }
    var l2 = el('div', 'fl-ms-mr-l2 mono', subParts.join(' · '));
    info.appendChild(l1);
    info.appendChild(l2);

    var val = el('div', 'fl-ms-mr-val');
    var v1 = el('div', 'fl-ms-mr-v1');
    var freeNum = el('strong', 'fl-ms-mr-free mono', '');
    var freeUnit = el('span', 'fl-ms-mr-unit mono', '');
    F.add(v1, [freeNum, freeUnit]);
    var v2 = el('div', 'fl-ms-mr-v2');
    var pct = el('span', 'fl-ms-mr-pct mono', '');
    var cap = el('span', 'fl-ms-mr-cap mono', '');
    F.add(v2, [pct, cap]);
    F.add(val, [v1, v2]);

    var bar = el('div', 'fl-ms-bar fl-ms-mr-bar');
    var fill = el('i', 'fl-ms-fill');
    bar.appendChild(fill);

    F.add(row, [info, val, bar]);
    return { row: row, name: name, path: path, tag: tag, ro: ro, docker: docker,
             l2: l2, freeNum: freeNum, freeUnit: freeUnit, pct: pct, cap: cap,
             fill: fill };
  }

  function paintModalRow(rr, g) {
    var Lb = L();
    var exact = pctOf(g);
    var sev = sevOf(exact);
    var avail = g.avail > 0 ? g.avail : Math.max(0, g.total - g.used);
    paintSev(rr.row, sev);
    var lb = partLabel(g);
    setText(rr.name, lb.title);
    setText(rr.path, lb.sub);
    setText(rr.tag, g.short || '');
    setHidden(rr.tag, !g.short);
    setHidden(rr.ro, !g.ro);
    setHidden(rr.docker, !g.isDockerRoot);
    var subParts = [];
    if (g.device) subParts.push(g.device);
    if (g.fstype) subParts.push(g.fstype);
    if (g.extraMounts && g.extraMounts.length) {
      subParts.push(F.fmt(Lb.altMount, g.extraMounts.join(', ')));
    }
    setText(rr.l2, subParts.join(' · '));
    var fs = fmtSplit(avail);
    setText(rr.freeNum, fs.num);
    setText(rr.freeUnit, F.fmt(Lb.freeSuffix, fs.unit));
    setText(rr.pct, Math.round(exact) + '%');
    setText(rr.cap, fmtPair(g.used, g.total));
    paintBar(rr.fill, exact);
    rr.row.title = tileTip(g, exact, avail, Lb);
  }

  function modalStructure() {
    return orderedCache.map(function (g) { return g.mount + '|' + (g.device || ''); }).join(';');
  }

  function renderModal() {
    if (!modalRefs) return;
    var Lb = L();
    modalStructSig = modalStructure();
    var list = modalRefs.list;
    var keepTop = list.scrollTop;
    list.innerHTML = '';
    var rows = [];
    if (!orderedCache.length) {
      list.appendChild(el('div', 'fl-ms-modal-empty', Lb.noMounts));
    } else {
      orderedCache.forEach(function (g) {
        var rr = buildModalRow(g);
        paintModalRow(rr, g);
        list.appendChild(rr.row);
        rows.push({ refs: rr, group: g });
      });
    }
    modalRefs.rows = rows;
    list.scrollTop = keepTop;
    syncModalMeta();
  }
  function patchModal() {
    if (!modalRefs || !modalRefs.rows) return;
    modalRefs.rows.forEach(function (item, i) {
      var g = orderedCache[i];
      if (g) { item.group = g; paintModalRow(item.refs, g); }
    });
    syncModalMeta();
  }
  function syncModalMeta() {
    if (!modalRefs) return;
    var Lb = L();
    setText(modalRefs.count, F.fmt(Lb.allCount, orderedCache.length));
    if (modalRefs.foot) {
      if (filteredCount > 0) {
        setText(modalRefs.foot, F.fmt(Lb.filteredNote, filteredCount));
        modalRefs.foot.hidden = false;
      } else {
        modalRefs.foot.hidden = true;
        setText(modalRefs.foot, '');
      }
    }
  }

  function closeModal() {
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.documentElement.classList.remove('flux-ms-modal-open');
    if (lastTrigger && lastTrigger.isConnected && typeof lastTrigger.focus === 'function') {
      try { lastTrigger.focus({ preventScroll: true }); } catch (e) { lastTrigger.focus(); }
    }
    lastTrigger = null;
  }

  function openModal(trigger) {
    ensureModal();
    lastTrigger = trigger || null;
    renderModal();
    modal.hidden = false;
    document.documentElement.classList.add('flux-ms-modal-open');
    if (modalRefs && modalRefs.close) {
      try { modalRefs.close.focus({ preventScroll: true }); } catch (e) { modalRefs.close.focus(); }
    }
  }

  function ensureModal() {
    if (modal) return;
    var Lb = L();
    modal = el('div', 'flux-ms-modal');
    modal.hidden = true;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    var backdrop = el('div', 'flux-ms-modal-backdrop');
    var card = el('div', 'flux-ms-modal-card');
    var head = el('div', 'fl-ms-modal-head');
    var tw = el('div', 'fl-ms-modal-titlewrap');
    var title = el('strong', 'fl-ms-modal-title', Lb.allTitle);
    title.id = 'flux-ms-modal-title';
    modal.setAttribute('aria-labelledby', title.id);
    var count = el('span', 'fl-ms-modal-count mono', '');
    tw.appendChild(title); tw.appendChild(count);
    var close = el('button', 'fl-ms-modal-close');
    close.type = 'button';
    close.setAttribute('aria-label', Lb.close);
    close.title = Lb.close;
    close.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true">' +
      '<path d="M2.5 2.5 9.5 9.5 M9.5 2.5 2.5 9.5" fill="none" stroke="currentColor" ' +
      'stroke-width="1.4" stroke-linecap="round"/></svg>';
    head.appendChild(tw); head.appendChild(close);
    var list = el('div', 'fl-ms-modal-list');
    var foot = el('div', 'fl-ms-modal-foot mono', '');
    foot.hidden = true;
    card.appendChild(head); card.appendChild(list); card.appendChild(foot);
    modal.appendChild(backdrop); modal.appendChild(card);
    modal.addEventListener('click', function (e) {
      if (e.target === modal || e.target === backdrop) closeModal();
    });
    close.addEventListener('click', closeModal);
    document.addEventListener('keydown', function (e) {
      if (!modal || modal.hidden) return;
      if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); closeModal(); }
    });
    document.body.appendChild(modal);
    modalRefs = { backdrop: backdrop, card: card, title: title,
                  count: count, close: close, list: list, foot: foot, rows: [] };
  }

  /* ---- live update ------------------------------------------------------ */
  function updateMemory(h) {
    var m = parseMem(h), Lb = L();
    var pct = m.total ? Math.round(m.netUsed / m.total * 100) : 0;
    setText(refs.pctPill, pct + '%');
    setText(refs.totalTxt, F.fmt(Lb.total, fmtBytes(m.total)));
    if (m.swapTotal > 0) {
      setText(refs.swapTxt, F.fmt(Lb.swap, fmtPair(m.swapUsed, m.swapTotal)));
      setHidden(refs.swapTxt, false);
    } else {
      setHidden(refs.swapTxt, true);
      setText(refs.swapTxt, '');
    }
    /* order matches the 2 x 2 grid: used / buf / cache / free */
    var vals = [m.netUsed, m.buffered, m.cached, m.free];
    var kinds = ['used', 'buf', 'cache', 'free'];
    var alloc = allocate(vals, MEM_CELLS);
    var offset = 0, i, k;
    for (k = 0; k < kinds.length; k++) {
      var cls = 'fl-ms-cell is-' + kinds[k];
      for (i = 0; i < alloc[k]; i++) {
        var node = refs.memCells[offset + i];
        if (node && node.className !== cls) node.className = cls;
      }
      offset += alloc[k];
    }
    for (; offset < MEM_CELLS; offset++) {
      if (refs.memCells[offset].className !== 'fl-ms-cell is-free') {
        refs.memCells[offset].className = 'fl-ms-cell is-free';
      }
    }
    for (k = 0; k < vals.length; k++) setText(refs.metricVals[k], fmtBytes(vals[k]));
    var pcts = [
      m.total ? Math.round(m.netUsed / m.total * 100) : 0,
      null,
      m.total ? Math.round(m.cached / m.total * 100) : 0,
      null
    ];
    for (k = 0; k < pcts.length; k++) {
      if (refs.metricPcts[k]) setText(refs.metricPcts[k], pcts[k] == null ? '' : pcts[k] + '%');
    }
    refs.waffle.title = F.fmt(Lb.memTip,
      fmtBytes(m.netUsed), fmtBytes(m.buffered), fmtBytes(m.cached), fmtBytes(m.free));
  }

  function updateStorage(h) {
    var Lb = L();
    var parsed = parseMounts(h.mounts, h.dockerRoot);
    var ordered = orderGroups(parsed.groups);
    var cardsData = ordered.slice(0, MAX_CARDS);
    orderedCache = ordered;
    shownCache = cardsData;
    totalCount = parsed.groups.length;
    filteredCount = parsed.filtered;

    if (cardsData.length) {
      refs.stHead.removeAttribute('title');
      refs.grid.hidden = false;
      refs.grid.style.setProperty('--cols', String(Math.min(Math.max(cardsData.length, 1), MAX_CARDS)));
      for (var i = 0; i < refs.cards.length; i++) {
        var c = refs.cards[i];
        var p = cardsData[i];
        if (!p) { c.card.hidden = true; continue; }
        c.card.hidden = false;
        var lb = partLabel(p);
        var exact = pctOf(p);
        var avail = p.avail > 0 ? p.avail : Math.max(0, p.total - p.used);
        var sev = sevOf(exact);
        paintSev(c.card, sev);
        setText(c.path, lb.sub);
        c.path.title = lb.sub;
        var chipTxt = chipLabel(p);
        setText(c.chip, chipTxt);
        c.chip.hidden = !chipTxt;
        setText(c.pct, Math.round(exact) + '%');
        var fs = fmtSplit(avail);
        setText(c.freeNum, fs.num);
        setText(c.freeUnit, F.fmt(Lb.freeSuffix, fs.unit));
        setCapText(c.cap, p.used, p.total);
        paintBar(c.fill, exact);
        c.card.title = tileTip(p, exact, avail, Lb);
      }
    } else {
      refs.grid.hidden = true;
      refs.stHead.title = Lb.noMounts;
    }

    if (modal && !modal.hidden) {
      var ss = modalStructure();
      if (ss !== modalStructSig) renderModal();
      else patchModal();
    }
    return cardsData.length;
  }

  function update(s) {
    if (!panel) return 0;
    if (!refs || !panel.querySelector('.fl-ms-panel')) {
      panel.innerHTML = '';
      panel.appendChild(buildPanel());
    }
    var h = (s && s.hw) || {};
    updateMemory(h);
    return updateStorage(h);
  }

  /* Header badge: static info pill for <= 3 partitions, clickable 3/N
     button with optional alert dot + chevron when more rows are folded. */
  function syncBadge(host) {
    if (!host) return;
    var total = orderedCache.length;
    var shown = shownCache.length;
    var folded = total > shown;
    var alert = folded ? hiddenAlert(orderedCache, shown) : { level: '', count: 0 };
    var sig = [total, shown, alert.level, alert.count].join('|');
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    var Lb = L();
    var node;
    if (folded) {
      node = el('button', 'fl-ms-part-pill is-btn mono');
      node.type = 'button';
      node.setAttribute('aria-haspopup', 'dialog');
      if (alert.level) {
        node.dataset.alert = alert.level;
        node.appendChild(el('i', 'fl-ms-pill-dot'));
      }
      node.appendChild(el('span', '', F.fmt(Lb.partitionsCap, shown, total)));
      node.appendChild(chevronSvg());
      node.title = alert.count ? F.fmt(Lb.hiddenWarn, alert.count) : F.fmt(Lb.viewAll, total);
      node.addEventListener('click', function () { openModal(node); });
    } else {
      node = el('span', 'fl-ms-part-pill mono',
        total ? F.fmt(Lb.partitions, total) : '—');
    }
    while (host.firstChild) host.removeChild(host.firstChild);
    host.appendChild(node);
  }

  F.SysLoad = {
    create: function () {
      panel = el('div', 'flux-sysload-panel');
      return panel;
    },
    totalCount: function () { return totalCount; },
    filteredCount: function () { return filteredCount; },
    headBadge: function (n, total) {
      var shown = n == null ? MAX_CARDS : n;
      return (total && total > shown)
        ? F.fmt(L().partitionsCap, shown, total)
        : F.fmt(L().partitions, shown);
    },
    /* Ordered real partitions for the health alert evaluator (same filter /
       dedupe / sort as the card, no extra polling). */
    partitions: function (hw) {
      if (!hw || !hw.mounts) return [];
      var parsed = parseMounts(hw.mounts, hw.dockerRoot);
      return orderGroups(parsed.groups);
    },
    update: update,
    syncBadge: syncBadge
  };
})(window.Flux);


/* ---- 09-app.js ---- */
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



/* ---- 10-settings.js ---- */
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



/* ---- 11-mobile.js ---- */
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


/* ---- 12-updates.js ---- */
/* luci-theme-flux — minimal update check & root-gated one-click upgrade.
   Quiet by default: jsDelivr's static version.json is tried first (no GitHub
   API rate limit), with the Releases API as fallback.  Every fresh page load
   quietly re-checks so a newly published release lights up the footer badge
   automatically; only positive "update available" verdicts are cached (12h),
   and clicking the footer version always forces an immediate re-check. */
(function (F) {
  'use strict';

  const CDN_JSON = 'https://cdn.jsdelivr.net/gh/waynesg/luci-theme-flux@main/version.json';
  const API = 'https://api.github.com/repos/waynesg/luci-theme-flux/releases/latest';
  const REPO = 'https://github.com/waynesg/luci-theme-flux';
  const RELEASES = REPO + '/releases';
  const CGI = '/cgi-bin/flux-upgrade';
  const CACHE_KEY = 'flux_update_check_v1';
  const MIRROR_KEY = 'flux_update_mirror_v1';
  const TTL = 12 * 3600 * 1000;
  /* Mirrors the CGI bridge's strict allow-list; untrusted URLs never reach
     the upgrade endpoint, and only verified URLs build manual commands. */
  const ALLOWED_URL = /^https:\/\/github\.com\/waynesg\/luci-theme-flux\/releases\/download\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.(?:ipk|apk)$/;
  /* Host-only HTTPS accelerator prefix: no path, query, userinfo or shell meta. */
  const ALLOWED_MIRROR = /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{2,5})?\/?$/;

  let brandEl = null, badgeEl = null, ui = null, overlay = null;
  let inflight = null, lastFetch = 0, cached = null, busy = false, currentRes = null;

  function currentVersion() {
    return (F.themeVersion && F.themeVersion()) || '1.2.6';
  }
  function parseVer(v) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || '').trim());
    return m ? [+m[1], +m[2], +m[3]] : null;
  }
  function cmpVer(a, b) {
    const x = parseVer(a), y = parseVer(b);
    if (!x || !y) return 0;
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
    return 0;
  }
  function readCache() {
    try {
      const o = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      /* Cache only positive verdicts: an "up to date" result must never
         suppress automatic detection of a release published afterwards.
         Discard the cache when the installed version changed, so an upgrade
         never keeps reporting the previous check's verdict. */
      return o && o.update && typeof o.checkedAt === 'number'
        && Date.now() - o.checkedAt <= TTL
        && o.current === currentVersion() ? o : null;
    } catch (e) { return null; }
  }
  function writeCache(o) {
    try {
      if (o) localStorage.setItem(CACHE_KEY, JSON.stringify(o));
      else localStorage.removeItem(CACHE_KEY);
    } catch (e) {}
  }
  function readMirror() {
    try {
      const m = String(localStorage.getItem(MIRROR_KEY) || '').trim();
      return validMirror(m) ? m : '';
    } catch (e) { return ''; }
  }
  function writeMirror(m) {
    try {
      if (m) localStorage.setItem(MIRROR_KEY, m);
      else localStorage.removeItem(MIRROR_KEY);
    } catch (e) {}
  }
  function validMirror(m) {
    m = String(m || '').trim();
    if (!m || m.length > 128) return false;
    if (!ALLOWED_MIRROR.test(m)) return false;
    if (m.indexOf('..') >= 0 || /github\.com|githubusercontent\.com/.test(m)) return false;
    return true;
  }
  function fetchJson(url, opts, ms) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), ms || 8000) : null;
    const init = Object.assign({}, opts || {});
    if (ctrl) init.signal = ctrl.signal;
    return fetch(url, init).then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).finally(() => { if (timer) clearTimeout(timer); });
  }
  function safeAssets(urls) {
    return (urls || []).filter(u => typeof u === 'string' && ALLOWED_URL.test(u))
      .map(browser_download_url => ({ browser_download_url }));
  }
  function pickAsset(assets, manager) {
    const ext = manager === 'apk' ? '.apk' : manager === 'opkg' ? '.ipk' : '';
    let fallback = '';
    for (let i = 0; i < assets.length; i++) {
      const u = assets[i] && assets[i].browser_download_url;
      if (!u || !ALLOWED_URL.test(u)) continue;
      if (!fallback) fallback = u;
      if (ext && u.toLowerCase().endsWith(ext)) return u;
    }
    return ext ? '' : fallback;
  }
  function anyAsset(assets) {
    for (let i = 0; i < assets.length; i++) {
      const u = assets[i] && assets[i].browser_download_url;
      if (u && ALLOWED_URL.test(u)) return u;
    }
    return '';
  }
  function mirrorPrefix(m) {
    return validMirror(m) ? m.replace(/\/+$/, '') : '';
  }
  function manualCommand(url, manager, mirror) {
    if (!ALLOWED_URL.test(url || '') || !manager) return '';
    const p = mirrorPrefix(mirror);
    const dl = p ? p + '/' + url : url;
    const file = url.split('/').pop();
    if (manager === 'apk') return 'wget -O /tmp/' + file + ' "' + dl + '" && apk add --allow-untrusted /tmp/' + file;
    return 'wget -O /tmp/' + file + ' "' + dl + '" && opkg install --force-reinstall /tmp/' + file;
  }
  function setText(el, txt) {
    const s = txt == null ? '' : String(txt);
    if (el.textContent !== s) el.textContent = s;
    el.hidden = !s;
  }
  function decorate(res) {
    if (badgeEl) {
      badgeEl.textContent = '';
      if (res && res.update) {
        badgeEl.appendChild(F.el('i', 'fl-footer-update-dot'));
        badgeEl.appendChild(document.createTextNode(' ' + F.fmt(F._('有新版本 %s'), 'v' + res.latest)));
        badgeEl.classList.add('is-visible');
      } else {
        badgeEl.classList.remove('is-visible');
      }
    }
    return res;
  }

  function buildResult(rel, manager, source) {
    const current = currentVersion();
    const latest = rel ? String(rel.latest || '').replace(/^v/, '') : '';
    const result = {
      checkedAt: Date.now(), current, latest,
      tag: rel ? (rel.tag || '') : '',
      name: rel ? (rel.name || '') : '',
      body: rel ? String(rel.body || '').slice(0, 2000) : '',
      htmlUrl: (rel && rel.htmlUrl) || RELEASES,
      assets: (rel && Array.isArray(rel.assets)) ? rel.assets : [],
      manager,
      source: source || '',
      error: rel ? '' : 'network error',
      update: latest ? cmpVer(latest, current) > 0 : false
    };
    result.asset = pickAsset(result.assets, manager);
    result.manualUrl = result.asset || anyAsset(result.assets);
    return result;
  }

  async function check(force) {
    if (!force) {
      const c = readCache();
      if (c) return decorate(c);
    }
    if (inflight) return inflight;
    if (!force && Date.now() - lastFetch < 8000) return decorate(cached || { error: 'rate limited' });
    lastFetch = Date.now();
    inflight = (async () => {
      let manager = '';
      if (/^https?:/.test(location.protocol)) {
        try {
          const g = await fetchJson(CGI, { credentials: 'same-origin' }, 4000);
          manager = (g && g.manager) || '';
        } catch (e) { /* bridge absent: still show release info */ }
      }
      let rel = null, err = '', source = '';
      const fromApi = async () => {
        const api = await fetchJson(API, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' }, 7000);
        if (!api || !api.tag_name) throw new Error('invalid release payload');
        return {
          latest: api.tag_name,
          tag: api.tag_name,
          name: api.name || '',
          body: String(api.body || ''),
          htmlUrl: api.html_url || RELEASES,
          assets: Array.isArray(api.assets) ? api.assets : []
        };
      };
      /* 1) Static version.json via jsDelivr — no api.github.com rate limit.
         @main is cached at the edge for up to 12h, so append a cache-busting
         timestamp; browser 'no-store' alone cannot expire an edge cache. */
      try {
        const vj = await fetchJson(CDN_JSON + '?t=' + Date.now(), { cache: 'no-store' }, 6000);
        if (!vj || !vj.version) throw new Error('invalid version.json');
        const urls = safeAssets([vj.ipk_url, vj.apk_url]);
        if (!urls.length) throw new Error('no package urls in version.json');
        rel = {
          latest: vj.version,
          tag: 'v' + String(vj.version).replace(/^v/, ''),
          name: '',
          body: String(vj.notes || ''),
          htmlUrl: REPO + '/releases/tag/v' + String(vj.version).replace(/^v/, ''),
          assets: urls
        };
        source = 'jsDelivr CDN';
        /* If the CDN still appears stale (no newer version), cross-check the
           authoritative Releases API before declaring "already up to date". */
        if (cmpVer(rel.latest, currentVersion()) <= 0) {
          try {
            const apiRel = await fromApi();
            if (cmpVer(apiRel.latest, rel.latest) > 0) {
              rel = apiRel;
              source = 'GitHub API';
            }
          } catch (e2) { /* API rate-limited: keep the CDN verdict */ }
        }
      } catch (e) {
        err = (e && e.message) || 'network error';
        /* 2) Fallback to the official Releases API. */
        try {
          rel = await fromApi();
          source = 'GitHub API';
          err = '';
        } catch (e2) { err = (e2 && e2.message) || err; }
      }
      const result = buildResult(rel, manager, source);
      result.error = rel ? '' : err;
      if (rel) writeCache(result.update ? result : null);
      cached = result;
      return decorate(result);
    })().finally(() => { inflight = null; });
    return inflight;
  }

  function buildOverlay() {
    if (overlay) return;
    overlay = F.el('div', 'fl-upd-wrap');
    overlay.hidden = true;
    const dlg = F.el('div', 'fl-upd-dialog');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');

    const head = F.el('div', 'fl-upd-head');
    const title = F.el('span', 'fl-upd-title');
    const close = F.el('button', 'fl-upd-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', F._('关闭弹窗'));
    close.onclick = closeOverlay;
    F.add(head, [title, close]);

    const body = F.el('div', 'fl-upd-body');
    const ver = F.el('div', 'fl-upd-ver');
    const notes = F.el('div', 'fl-upd-notes');
    const msg = F.el('div', 'fl-upd-msg');
    const manual = F.el('div', 'fl-upd-manual');
    const log = F.el('pre', 'fl-upd-log');
    const mirrorRow = F.el('label', 'fl-upd-mirror-row');
    const mirrorLabel = F.el('span', 'fl-upd-mirror-label', F._('下载加速前缀（可选）'));
    const mirrorInput = F.el('input', 'fl-upd-mirror');
    mirrorInput.type = 'text';
    mirrorInput.placeholder = F._('如 https://ghproxy.net/，留空自动回退');
    mirrorInput.value = readMirror();
    mirrorInput.setAttribute('spellcheck', 'false');
    mirrorInput.addEventListener('input', () => {
      const v = mirrorInput.value.trim();
      if (!v || validMirror(v)) writeMirror(v);
      if (currentRes && currentRes.update && currentRes.asset && !ui.primary.disabled) {
        showManual(currentRes, mirrorInput.value);
      }
    });
    F.add(mirrorRow, [mirrorLabel, mirrorInput]);
    F.add(body, [ver, notes, msg, mirrorRow, manual, log]);

    const foot = F.el('div', 'fl-upd-foot');
    const link = F.el('a', 'fl-upd-link', F._('查看 Release'));
    link.href = RELEASES; link.target = '_blank'; link.rel = 'noopener noreferrer';
    const actions = F.el('span', 'fl-upd-actions');
    const cancel = F.el('button', 'fl-upd-btn fl-upd-btn-ghost', F._('关闭弹窗'));
    cancel.type = 'button';
    cancel.onclick = closeOverlay;
    const primary = F.el('button', 'fl-upd-btn fl-upd-btn-primary', F._('一键升级'));
    primary.type = 'button';
    primary.hidden = true;
    F.add(actions, [cancel, primary]);
    F.add(foot, [link, actions]);

    F.add(dlg, [head, body, foot]);
    overlay.appendChild(dlg);
    overlay.onclick = e => { if (e.target === overlay && !busy) closeOverlay(); };
    document.body.appendChild(overlay);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !overlay.hidden && !busy) closeOverlay();
    });
    ui = { title, ver, notes, msg, mirrorRow, mirrorInput, manual, log, link, primary };
  }

  function closeOverlay() {
    if (overlay && !busy) overlay.hidden = true;
  }
  function openOverlay() {
    buildOverlay();
    overlay.hidden = false;
    ui.title.textContent = F._('检查更新');
    setText(ui.ver, F._('正在检查更新...'));
    setText(ui.notes, '');
    setText(ui.msg, '');
    ui.mirrorRow.hidden = true;
    ui.mirrorInput.value = readMirror();
    setText(ui.manual, '');
    setText(ui.log, '');
    ui.primary.hidden = true;
    ui.primary.disabled = false;
    ui.primary.textContent = F._('一键升级');
    ui.primary.onclick = null;
    ui.link.href = RELEASES;
  }

  function showManual(res, mirror) {
    ui.manual.textContent = '';
    if (!res || !res.manualUrl || !ALLOWED_URL.test(res.manualUrl)) {
      ui.manual.hidden = true;
      return;
    }
    const link = F.el('a', 'fl-upd-manual-link', res.manualUrl);
    link.href = res.manualUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
    const cmd = manualCommand(res.manualUrl, res.manager, mirror);
    ui.manual.appendChild(F.el('span', '', F._('手动下载与安装命令：')));
    ui.manual.appendChild(link);
    if (cmd) ui.manual.appendChild(F.el('code', 'fl-upd-cmd', cmd));
    ui.manual.hidden = false;
  }

  function render(res) {
    if (!ui || overlay.hidden) return;
    currentRes = res;
    ui.link.href = (res && res.htmlUrl) || RELEASES;
    ui.title.textContent = res && res.update ? F._('发现新版本') : F._('检查更新');
    const cur = 'v' + (res && res.current ? res.current : currentVersion());
    if (!res || res.error) {
      setText(ui.ver, F._('无法连接更新源，请稍后重试或手动升级'));
      setText(ui.notes, '');
      setText(ui.msg, (res && res.error) ? String(res.error) : F._('网络错误'));
      ui.mirrorRow.hidden = true;
      showManual(res, ui.mirrorInput.value);
      ui.primary.hidden = true;
      return;
    }
    if (res.update) {
      setText(ui.ver, F.fmt(F._('当前版本 %s → 最新版本 %s'), cur, 'v' + res.latest));
      setText(ui.notes, res.body ? F._('更新摘要') + '\n' + res.body : '');
    } else {
      setText(ui.ver, F.fmt(F._('当前已是最新版本（%s）'), cur));
      setText(ui.notes, '');
    }
    setText(ui.log, '');
    ui.mirrorRow.hidden = !res.update;
    if (res.update && res.asset) {
      setText(ui.msg, '');
      showManual(null, ui.mirrorInput.value);
      ui.primary.hidden = false;
      ui.primary.disabled = false;
      ui.primary.textContent = F._('一键升级');
      ui.primary.onclick = () => doUpgrade(res.asset, ui.mirrorInput.value);
    } else {
      setText(ui.msg, res.update ? F._('未找到适用于本设备的安装包') : '');
      showManual(res.update ? res : null, ui.mirrorInput.value);
      ui.primary.hidden = true;
      ui.primary.onclick = null;
    }
  }

  async function doUpgrade(url, mirror) {
    if (busy || !ALLOWED_URL.test(url || '')) return;
    const m = String(mirror || '').trim();
    if (m && !validMirror(m)) {
      setText(ui.msg, F._('加速前缀格式无效') + '：' + F._('如 https://ghproxy.net/，留空自动回退'));
      return;
    }
    writeMirror(m);
    busy = true;
    ui.primary.disabled = true;
    ui.primary.textContent = F._('正在下载并安装...');
    setText(ui.msg, '');
    setText(ui.log, '');
    try {
      const res = await fetchJson(CGI, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, mirror: m })
      }, 180000);
      if (!res || !res.ok) {
        setText(ui.msg, F._('下载或安装失败') + (res && res.error ? '：' + res.error : ''));
        setText(ui.log, (res && res.log) || '');
        showManual(currentRes, m);
        ui.primary.disabled = false;
        ui.primary.textContent = F._('一键升级');
        ui.primary.onclick = () => doUpgrade(url, ui.mirrorInput.value);
        return;
      }
      ui.title.textContent = F._('升级完成');
      setText(ui.msg, F._('升级完成，请刷新页面生效'));
      setText(ui.log, res.log || '');
      ui.mirrorRow.hidden = true;
      showManual(null, m);
      ui.primary.disabled = false;
      ui.primary.textContent = F._('立即刷新');
      ui.primary.onclick = () => { window.location.reload(); };
    } catch (e) {
      setText(ui.msg, F._('下载或安装失败') + '：' + ((e && e.message) || F._('网络错误')));
      showManual(currentRes, m);
      ui.primary.disabled = false;
      ui.primary.textContent = F._('一键升级');
      ui.primary.onclick = () => doUpgrade(url, ui.mirrorInput.value);
    } finally {
      busy = false;
    }
  }

  F.Updates = {
    bind(btn) {
      brandEl = btn;
      badgeEl = btn.querySelector('.fl-footer-update');
      /* Paint a cached "update available" badge immediately, then quietly
         re-check on every fresh page load so new releases appear without a
         click.  The 3s delay keeps initial dashboard rendering snappy. */
      const c = readCache();
      if (c) decorate(c);
      setTimeout(() => { check(false); }, 3000);
    },
    async open() {
      openOverlay();
      const res = await check(true);
      render(res);
    },
    check
  };
})(window.Flux);


/* ---- 13-sidebar.js ---- */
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
