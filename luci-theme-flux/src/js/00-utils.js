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

