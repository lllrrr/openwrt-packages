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
