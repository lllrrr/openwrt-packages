/* ============================================================
   luci-theme-flux — minimal telemetry login (v2.3)
   1) keep mode + accents in sync with the dashboard theme engine
   2) show/hide password
   3) Canvas login effects: topographic contour / fiber / topology
      (aurora is a pure CSS layer)

   The topographic contour renderer samples one periodic scalar field on
   a coarse grid and extracts isolines with Marching Squares — no external
   libraries, one cached field per frame, low frame-rate throttle.
   ============================================================ */
(function () {
  'use strict';

  var T = window.FluxLoginTheme;
  if (T) T.apply();

  /* ---- password visibility -------------------------------------------- */
  var pwd = document.getElementById('luci_password');
  var user = document.getElementById('luci_username');
  var eye = document.getElementById('fx-pwd-toggle');
  if (eye && pwd) {
    eye.addEventListener('click', function () {
      var show = pwd.type === 'password';
      pwd.type = show ? 'text' : 'password';
      eye.classList.toggle('is-shown', show);
      /* Titles are server-rendered through LuCI's translator in sysauth.ut;
         never hardcode a UI language in this static asset. */
      eye.title = eye.getAttribute(show ? 'data-hide-title' : 'data-show-title') || '';
      pwd.focus();
    });
  }
  if (user && user.value && pwd && !pwd.value) pwd.focus();

  /* ---- telemetry status: protocol-aware, translator-supplied strings ----
     The two variants are rendered by sysauth.ut via _(), so switching LuCI
     language needs no change here.  Only the protocol decision is runtime. */
  var telemetry = document.getElementById('fx-telemetry-status');
  if (telemetry) {
    var isHttps = window.location.protocol === 'https:';
    var label = telemetry.getAttribute(isHttps ? 'data-https' : 'data-http');
    if (label) telemetry.textContent = label;
    telemetry.setAttribute('data-protocol', isHttps ? 'tls' : 'local');
  }

  /* ---- background effect selection --------------------------------------
     sysauth.ut renders <body data-login-effect> straight from UCI so a new
     device gets the right effect before any script runs.  localStorage is
     only a fallback for standalone previews / stale templates. */
  var VALID_EFFECTS = ['contour', 'fiber', 'aurora', 'topology'];
  /* Old installs may still carry the retired starburst id in UCI or
     localStorage.  Fold it into the contour renderer at every entry point. */
  var LEGACY_EFFECTS = { starlight: 'contour' };
  function normalizeEffect(v) {
    return LEGACY_EFFECTS[v] || v;
  }
  function readEffect() {
    var v = document.body ? document.body.getAttribute('data-login-effect') : null;
    if (v) {
      v = normalizeEffect(v);
      if (VALID_EFFECTS.indexOf(v) >= 0) {
        if (document.body) document.body.setAttribute('data-login-effect', v);
        return v;
      }
    }
    var local = null, bundle = null;
    try { local = JSON.parse(localStorage.getItem('flux.loginEffect') || 'null'); } catch (e) {}
    try { bundle = JSON.parse(localStorage.getItem('flux.settings.v1') || 'null'); } catch (e) {}
    v = normalizeEffect(local || (bundle && bundle.loginEffect) || 'contour');
    if (VALID_EFFECTS.indexOf(v) < 0) v = 'contour';
    if (document.body) document.body.setAttribute('data-login-effect', v);
    return v;
  }
  var EFFECT = readEffect();

  /* ---- login effects master switch -------------------------------------
     Theme Settings exposes a single "登录页特效开关".  The setting is
     mirrored into flux.loginPulse by the dashboard engine.  When OFF we
     skip every engine (contour / fiber / aurora / topology) and hide all
     layers via the data-flux-login-pulse="0" CSS guard — zero CPU cost. */
  function pulseEnabled() {
    try {
      var raw = localStorage.getItem('flux.loginPulse');
      if (raw == null) return true;
      var v = JSON.parse(raw);
      return v !== false && v !== '0' && v !== 'false';
    } catch (e) { return true; }
  }
  var FX_ON = pulseEnabled();
  document.documentElement.setAttribute('data-flux-login-pulse', FX_ON ? '1' : '0');



  /* ==================================================================
     Advanced effects — contour / fiber / topology share one canvas.  All
     read the live primary / secondary accent variables, pause completely
     while the tab is hidden, and draw one static frame when the OS asks
     for reduced motion.  aurora is a pure CSS layer (no script engine).
     ================================================================== */
  var advCanvas = document.getElementById('flux-login-canvas');
  var actx = advCanvas && advCanvas.getContext ? advCanvas.getContext('2d') : null;
  var AW = 0, AH = 0, AColors = [[6, 182, 212], [129, 140, 248]];
  var contourLight = false;   /* light mode lowers every contour's alpha */

  function parseColor(c) {
    c = (c || '').trim();
    if (c.charAt(0) === '#') {
      var h = c.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      if (h.length >= 6)
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    var m = c.match(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
    if (m) return [+m[1], +m[2], +m[3]];
    return [6, 182, 212];
  }
  function argb(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
  function mixRGB(a, b) {
    return [Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2), Math.round((a[2] + b[2]) / 2)];
  }
  function refreshAdvancedColors() {
    var root = document.documentElement, cs = getComputedStyle(root);
    /* The dashboard exposes --accent / --accent-secondary; the login page
       sets --theme-primary / --theme-secondary.  Accept either pair so the
       contours always track the active theme. */
    var primary = (cs.getPropertyValue('--accent') || cs.getPropertyValue('--theme-primary') || '#0891b2').trim();
    var secondary = (cs.getPropertyValue('--accent-2') || cs.getPropertyValue('--accent-secondary') || cs.getPropertyValue('--theme-secondary') || '#4f46e5').trim();
    AColors = [parseColor(primary), parseColor(secondary)];
    contourLight = root.getAttribute('data-mode') === 'light';
  }
  function sizeAdvanced() {
    if (!advCanvas) return;
    AW = window.innerWidth; AH = window.innerHeight;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    advCanvas.width = Math.round(AW * dpr);
    advCanvas.height = Math.round(AH * dpr);
    advCanvas.style.width = AW + 'px';
    advCanvas.style.height = AH + 'px';
    actx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  var REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function runAdvLoop(frame) {
    var raf = 0;
    function tick(t) {
      raf = 0;
      if (document.hidden) return;
      frame(t);
      if (!REDUCED) raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
      } else if (!REDUCED && !raf) {
        raf = requestAnimationFrame(tick);
      }
    });
  }

  /* ------------------------------------------------------------------
     Topographic contour — a slow-breathing scalar field extracted into
     isolines with Marching Squares.  The field is sampled ONCE per frame
     on a coarse grid (one Float32Array) and reused by every level, so the
     cost is independent of the number of visible contours.

     Visual contract:
       - every 3rd isoline is "major": 1.4px, alpha .28 (.16 in light
         mode), dual-colour gradient stroke
       - major lines 0, 6, 12... get a whisper-thin dashed overlay
       - major lines carry a few 3.2px survey ticks
       - minor isolines: 0.8px hairlines at alpha .12 (.08 light)
       - pointer inside 180px raises a smooth local "elevation"
     ------------------------------------------------------------------ */
  function startContour() {
    if (!actx) return;
    var CELL = (AW * AH > 1600000) ? 26 : 20;   /* css px per grid cell */
    var nx = 0, ny = 0, field = null;
    var LMIN = -2.2, LSTEP = 0.42, LEVELS = 13;
    var ticks = [], lastDraw = -1e9;
    var ptr = { x: -9999, y: -9999, tx: -9999, ty: -9999,
                on: false, amp: 0, seen: false };

    function resize() {
      nx = Math.max(2, Math.ceil(AW / CELL) + 1);
      ny = Math.max(2, Math.ceil(AH / CELL) + 1);
      field = new Float32Array(nx * ny);
    }
    function onPointer(e) {
      if (!ptr.seen) { ptr.x = e.clientX; ptr.y = e.clientY; ptr.seen = true; }
      ptr.tx = e.clientX; ptr.ty = e.clientY; ptr.on = true;
    }
    function onLeave() { ptr.on = false; }

    /* Linear position of an edge/level intersection. */
    function frac(a, b, level) {
      var d = b - a;
      return Math.abs(d) < 1e-6 ? 0.5 : (level - a) / d;
    }

    /* f(x,y,t): four incommensurate periodic sines + pointer elevation. */
    function sample(t) {
      var kx = 2 * Math.PI / 260, ky = 2 * Math.PI / 205,
          kd = 2 * Math.PI / 330, ks = 2 * Math.PI / 470;
      var a = t * 0.32, b = -t * 0.27, c = t * 0.19, d = -t * 0.15;
      var bulge = 2.6 * ptr.amp, bx = ptr.x, by = ptr.y;
      for (var j = 0; j < ny; j++) {
        var y = j * CELL, row = j * nx;
        for (var i = 0; i < nx; i++) {
          var x = i * CELL;
          var v = Math.sin(x * kx + a)
                + Math.sin(y * ky + b) * 0.9
                + Math.sin((x + y) * kd + c) * 0.55
                + Math.sin((x - y) * ks + d) * 0.42;
          if (bulge > 0.01) {
            var dx = x - bx, dy = y - by, d2 = dx * dx + dy * dy;
            if (d2 < 32400) {                       /* (180px)^2 */
              var q = 1 - d2 / 32400;
              v += bulge * q * q * (3 - 2 * q);     /* smooth elevation dome */
            }
          }
          field[row + i] = v;
        }
      }
    }

    /* Emit one isoline into the current path; collect sparse tick sites.
       Edges: T=(tx,y0) R=(x1,ry) B=(bx,y1) L=(x0,ly).  Cases 5/10 are
       resolved with the cell-centre average so saddles stay continuous. */
    function trace(level, wantTicks) {
      ticks.length = 0;
      var seg = 0;
      for (var j = 0; j < ny - 1; j++) {
        var y0 = j * CELL, y1 = y0 + CELL, row = j * nx, row2 = row + nx;
        for (var i = 0; i < nx - 1; i++) {
          var v0 = field[row + i], v1 = field[row + i + 1],
              v2 = field[row2 + i + 1], v3 = field[row2 + i];
          var code = (v0 >= level ? 1 : 0) | (v1 >= level ? 2 : 0) |
                     (v2 >= level ? 4 : 0) | (v3 >= level ? 8 : 0);
          if (code === 0 || code === 15) continue;
          var x0 = i * CELL, x1 = x0 + CELL;
          var tx = x0 + CELL * frac(v0, v1, level);
          var ry = y0 + CELL * frac(v1, v2, level);
          var bx = x0 + CELL * frac(v3, v2, level);
          var ly = y0 + CELL * frac(v0, v3, level);
          var pairs;
          switch (code) {
            case 1: case 14: pairs = [[x0, ly, tx, y0]]; break;
            case 2: case 13: pairs = [[tx, y0, x1, ry]]; break;
            case 3: case 12: pairs = [[x0, ly, x1, ry]]; break;
            case 4: case 11: pairs = [[x1, ry, bx, y1]]; break;
            case 6: case 9:  pairs = [[tx, y0, bx, y1]]; break;
            case 7: case 8:  pairs = [[bx, y1, x0, ly]]; break;
            case 5:
              pairs = ((v0 + v1 + v2 + v3) * 0.25 >= level)
                ? [[tx, y0, x1, ry], [bx, y1, x0, ly]]
                : [[x0, ly, tx, y0], [x1, ry, bx, y1]];
              break;
            case 10:
              pairs = ((v0 + v1 + v2 + v3) * 0.25 >= level)
                ? [[x0, ly, tx, y0], [x1, ry, bx, y1]]
                : [[tx, y0, x1, ry], [bx, y1, x0, ly]];
              break;
          }
          for (var k = 0; k < pairs.length; k++) {
            var s = pairs[k];
            actx.moveTo(s[0], s[1]); actx.lineTo(s[2], s[3]);
            if (wantTicks && seg % 47 === 0 && ticks.length < 12) {
              var mx = (s[0] + s[2]) * 0.5, my = (s[1] + s[3]) * 0.5;
              var dx = s[2] - s[0], dy = s[3] - s[1];
              var len = Math.sqrt(dx * dx + dy * dy) || 1;
              ticks.push([mx, my, -dy / len, dx / len]);
            }
            seg++;
          }
        }
      }
    }

    /* Survey ticks sit ON the isoline and cross it at a right angle. */
    function drawTicks() {
      if (!ticks.length) return;
      actx.setLineDash([]);
      actx.lineWidth = 0.8;
      actx.strokeStyle = argb(AColors[1], contourLight ? 0.16 : 0.30);
      actx.beginPath();
      for (var k = 0; k < ticks.length; k++) {
        var q = ticks[k];
        actx.moveTo(q[0] - q[2] * 3.2, q[1] - q[3] * 3.2);
        actx.lineTo(q[0] + q[2] * 3.2, q[1] + q[3] * 3.2);
      }
      actx.stroke();
    }

    function draw(t) {
      if (typeof t !== 'number' || t - lastDraw < 55) return;  /* ~18 fps */
      lastDraw = t;
      /* Pointer eases in/out: no jump when the cursor enters or leaves. */
      ptr.x += (ptr.tx - ptr.x) * 0.14;
      ptr.y += (ptr.ty - ptr.y) * 0.14;
      ptr.amp += ((ptr.on ? 1 : 0) - ptr.amp) * 0.08;

      sample(t * 0.001);
      actx.clearRect(0, 0, AW, AH);
      actx.lineCap = 'round';
      var mainA = contourLight ? 0.16 : 0.28;
      var subA = contourLight ? 0.08 : 0.12;
      var grad = actx.createLinearGradient(0, 0, AW, AH);
      grad.addColorStop(0, argb(AColors[0], mainA));
      grad.addColorStop(0.5, argb(mixRGB(AColors[0], AColors[1]), mainA * 0.8));
      grad.addColorStop(1, argb(AColors[1], mainA));

      for (var li = 0; li < LEVELS; li++) {
        var major = li % 3 === 0;
        var level = LMIN + li * LSTEP;
        actx.beginPath();
        trace(level, major);
        actx.setLineDash([]);
        if (major) {
          actx.lineWidth = 1.4;
          actx.strokeStyle = grad;
          actx.stroke();
          if (li % 6 === 0) {                 /* faint dashed segmentation */
            actx.strokeStyle = argb(AColors[1], mainA * 0.32);
            actx.setLineDash([2, 9]);
            actx.stroke();
            actx.setLineDash([]);
          }
          drawTicks();
        } else {
          actx.lineWidth = 0.8;
          actx.strokeStyle = argb(AColors[0], subA);
          actx.stroke();
        }
      }
    }

    sizeAdvanced(); refreshAdvancedColors(); resize();
    window.FluxRedrawAdv = function () { lastDraw = -1e9; draw(performance.now()); };
    runAdvLoop(draw);
    window.addEventListener('resize', function () {
      sizeAdvanced(); resize(); window.FluxRedrawAdv();
    });
    window.addEventListener('pointermove', onPointer, { passive: true });
    document.addEventListener('pointerleave', onLeave);
  }

  /* Fiber — data pulses riding a 40px orthogonal grid.  Each 2px beam has
     a bright head / transparent tail gradient plus an 8px glow; crossing
     a grid intersection fires a short 3.5px starburst.  One canvas only. */
  function startFiber() {
    if (!actx) return;
    var GRID = 40, beams = [], sparks = [], lastT = 0;
    function seed() {
      beams = []; sparks = [];
      var n = 16 + Math.floor(Math.random() * 7); /* 16–22 beams */
      for (var i = 0; i < n; i++) {
        var vertical = i % 2 === 1;
        var span = vertical ? AH : AW;
        var trackMax = vertical ? AW : AH;
        beams.push({
          vertical: vertical,
          track: Math.floor(Math.random() * Math.max(1, trackMax / GRID)) * GRID,
          pos: Math.random() * span,
          len: 50 + Math.random() * 45,
          speed: (105 + Math.random() * 145) * (Math.random() < .5 ? -1 : 1),
          ci: i % 2
        });
      }
    }
    function step(dt) {
      var i, b, old, span, wrapped, a, z;
      for (i = 0; i < beams.length; i++) {
        b = beams[i]; span = b.vertical ? AH : AW;
        old = b.pos; b.pos += b.speed * dt; wrapped = false;
        if (b.pos < -b.len) { b.pos = span + b.len; wrapped = true; }
        else if (b.pos > span + b.len) { b.pos = -b.len; wrapped = true; }
        a = Math.floor(old / GRID); z = Math.floor(b.pos / GRID);
        if (!wrapped && a !== z && sparks.length < 90) {
          sparks.push({
            x: b.vertical ? b.track : z * GRID,
            y: b.vertical ? z * GRID : b.track,
            t: 0, ci: b.ci
          });
        }
      }
      for (i = sparks.length - 1; i >= 0; i--) {
        sparks[i].t += dt;
        if (sparks[i].t > .35) sparks.splice(i, 1);
      }
    }
    function draw() {
      actx.clearRect(0, 0, AW, AH);
      var mode = document.documentElement.getAttribute('data-mode');
      var dark = mode === 'dark' || (!mode && window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
      actx.lineWidth = 1;
      actx.strokeStyle = dark ? 'rgba(148,163,184,0.08)' : 'rgba(100,116,139,0.10)';
      actx.beginPath();
      for (var gx = 0; gx <= AW; gx += GRID) { actx.moveTo(gx + .5, 0); actx.lineTo(gx + .5, AH); }
      for (var gy = 0; gy <= AH; gy += GRID) { actx.moveTo(0, gy + .5); actx.lineTo(AW, gy + .5); }
      actx.stroke();

      var i, b, c, dir, tx, ty, hx, hy, grad;
      actx.lineCap = 'round';
      for (i = 0; i < beams.length; i++) {
        b = beams[i]; c = AColors[b.ci]; dir = b.speed >= 0 ? 1 : -1;
        hx = b.vertical ? b.track : b.pos;
        hy = b.vertical ? b.pos : b.track;
        tx = b.vertical ? b.track : b.pos - dir * b.len;
        ty = b.vertical ? b.pos - dir * b.len : b.track;
        grad = actx.createLinearGradient(tx, ty, hx, hy);
        grad.addColorStop(0, argb(c, 0));
        grad.addColorStop(1, argb(c, .9));
        actx.strokeStyle = grad; actx.lineWidth = 2;
        actx.shadowBlur = 8; actx.shadowColor = argb(c, .55);
        actx.beginPath(); actx.moveTo(tx, ty); actx.lineTo(hx, hy); actx.stroke();
        actx.shadowBlur = 0;
      }
      for (i = 0; i < sparks.length; i++) {
        var s = sparks[i], k = 1 - s.t / .35, r = 3.5 * (.6 + .4 * k);
        c = AColors[s.ci];
        actx.fillStyle = argb(c, .55 * k);
        actx.shadowBlur = 10; actx.shadowColor = argb(c, .8 * k);
        actx.beginPath(); actx.arc(s.x, s.y, r, 0, Math.PI * 2); actx.fill();
        actx.shadowBlur = 0;
        actx.strokeStyle = argb(c, .42 * k); actx.lineWidth = 1;
        actx.beginPath();
        actx.moveTo(s.x - 9, s.y); actx.lineTo(s.x + 9, s.y);
        actx.moveTo(s.x, s.y - 9); actx.lineTo(s.x, s.y + 9);
        actx.stroke();
      }
    }
    sizeAdvanced(); refreshAdvancedColors(); seed(); draw();
    window.FluxRedrawAdv = draw;
    runAdvLoop(function (t) {
      var now = t || Date.now();
      if (!lastT) lastT = now;
      var dt = Math.min(.05, (now - lastT) / 1000);
      lastT = now;
      step(dt); draw();
    });
    window.addEventListener('resize', function () {
      sizeAdvanced(); refreshAdvancedColors(); seed(); if (REDUCED) draw();
    });
    window.addEventListener('storage', function () {
      refreshAdvancedColors(); if (REDUCED) draw();
    });
  }

  /* Topology — 26 low-speed router nodes, 2.5–3.5px dots with a 6px glow,
     1.1px proximity links (max alpha .42) and 160px pointer attraction. */
  function startTopology() {
    if (!actx) return;
    var nodes = [], mouse = { x: -9999, y: -9999, on: false };
    var COUNT = 26, LINK = 140, GRAB = 160;

    function seed() {
      nodes = [];
      for (var i = 0; i < COUNT; i++) {
        nodes.push({
          x: Math.random() * AW, y: Math.random() * AH,
          vx: (Math.random() - .5) * .28, vy: (Math.random() - .5) * .28,
          r: 2.5 + Math.random(), ci: i % 2
        });
      }
    }
    function step() {
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (mouse.on) {
          var dx = mouse.x - n.x, dy = mouse.y - n.y;
          var d = Math.sqrt(dx * dx + dy * dy);
          if (d > 1 && d < GRAB) { n.vx += dx / d * .004; n.vy += dy / d * .004; }
        }
        var sp = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
        if (sp > .38) { n.vx *= .38 / sp; n.vy *= .38 / sp; }
        n.x += n.vx; n.y += n.vy;
        if (n.x < 6 || n.x > AW - 6) { n.vx *= -1; n.x = Math.max(6, Math.min(AW - 6, n.x)); }
        if (n.y < 6 || n.y > AH - 6) { n.vy *= -1; n.y = Math.max(6, Math.min(AH - 6, n.y)); }
      }
    }
    function draw() {
      actx.clearRect(0, 0, AW, AH);
      var i, j, a, b, dx, dy, d, c;
      actx.lineWidth = 1.1;
      for (i = 0; i < nodes.length; i++) {
        for (j = i + 1; j < nodes.length; j++) {
          a = nodes[i]; b = nodes[j];
          dx = a.x - b.x; dy = a.y - b.y; d = Math.sqrt(dx * dx + dy * dy);
          if (d >= LINK) continue;
          c = a.ci === b.ci ? AColors[a.ci] : mixRGB(AColors[0], AColors[1]);
          actx.strokeStyle = argb(c, .42 * (1 - d / LINK));
          actx.beginPath(); actx.moveTo(a.x, a.y); actx.lineTo(b.x, b.y); actx.stroke();
        }
      }
      /* Pointer links — faint, only inside the 160px gravity radius. */
      if (mouse.on) {
        for (i = 0; i < nodes.length; i++) {
          a = nodes[i];
          dx = mouse.x - a.x; dy = mouse.y - a.y; d = Math.sqrt(dx * dx + dy * dy);
          if (d >= GRAB) continue;
          actx.strokeStyle = argb(AColors[1], .30 * (1 - d / GRAB));
          actx.beginPath(); actx.moveTo(mouse.x, mouse.y); actx.lineTo(a.x, a.y); actx.stroke();
        }
      }
      for (i = 0; i < nodes.length; i++) {
        a = nodes[i]; c = AColors[a.ci];
        actx.fillStyle = argb(c, .92);
        actx.shadowBlur = 6; actx.shadowColor = argb(c, .55);
        actx.beginPath(); actx.arc(a.x, a.y, a.r, 0, Math.PI * 2); actx.fill();
        actx.shadowBlur = 0;
      }
    }

    sizeAdvanced(); refreshAdvancedColors(); seed();
    window.FluxRedrawAdv = draw;
    runAdvLoop(function () { step(); draw(); });
    window.addEventListener('resize', function () {
      sizeAdvanced(); seed(); if (REDUCED) draw();
    });
    window.addEventListener('pointermove', function (e) {
      mouse.x = e.clientX; mouse.y = e.clientY; mouse.on = true;
    });
    document.addEventListener('pointerleave', function () { mouse.on = false; });
  }

  function startAdvanced(effect) {
    /* aurora is deliberately script-free: a pure CSS layer. */
    if (!actx || effect === 'aurora') return;
    if (effect === 'contour') startContour();
    else if (effect === 'fiber') startFiber();
    else if (effect === 'topology') startTopology();
    window.addEventListener('storage', function (e) {
      if (!e.key || e.key.indexOf('flux.') === 0) {
        refreshAdvancedColors();
        if (REDUCED && window.FluxRedrawAdv) window.FluxRedrawAdv();
      }
    });
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', refreshAdvancedColors);
      else if (mq.addListener) mq.addListener(refreshAdvancedColors);
    }
  }

  /* Dispatch only after every engine's variables are initialised.  The
     master switch gates ALL canvas effects; aurora stays CSS-only. */
  if (FX_ON) startAdvanced(EFFECT);
})();
