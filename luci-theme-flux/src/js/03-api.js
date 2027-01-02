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
