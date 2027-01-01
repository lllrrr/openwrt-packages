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
