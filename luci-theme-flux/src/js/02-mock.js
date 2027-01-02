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
