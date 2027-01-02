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

