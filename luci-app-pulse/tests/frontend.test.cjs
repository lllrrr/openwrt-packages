const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const resources = path.resolve(__dirname, '../htdocs/luci-static/resources');
const read = name => fs.readFileSync(path.join(resources, name), 'utf8');
const view = read('view/pulse/index.js');
const devices = {
 eth0: {}, eth1: {}, macvlan0: { parent: 'eth1' }, macvlan1: { parent: 'eth1' },
 'br-lan': { ports: ['eth0'] }, lo: {}, veth123: {}
};
const interfaces = [
 { interface: 'wan2', device: 'macvlan1', 'ipv4-address': [{ address: '198.51.100.2' }], 'dns-server': ['9.9.9.9'] },
 { interface: 'WAN', device: 'macvlan0', 'ipv4-address': [{ address: '192.0.2.1' }], 'dns-server': ['1.1.1.1'] },
 { interface: 'lan', device: 'br-lan' }
];

// 调用实际视图函数, 只替换 LuCI 提供的依赖. 每次加载保留独立的页面状态.
function dashboard({ preference = () => null, history = request => request, count = () => {}, now = Date.now } = {}) {
 const replies = { getNetworkDevices: devices, dump: interfaces, getMountPoints: [], getBuiltinEthernetPorts: [] };
 const deps = {
  Date: { now },
  rpc: { declare: ({ method, params, nobatch }) => async (...args) => {
   count(method, nobatch);
   return method === 'history' ? history(Object.fromEntries(args.map((value, i) => [params[i], value]))) : replies[method] || {};
  } },
  fs: { exec: async () => ({ code: 0, stdout: 'absent' }), read: async () => '{}' },
  L: { resolveDefault: (promise, fallback) => promise.catch(() => fallback) },
  localStorage: { getItem: preference, removeItem() {} }, view: { extend: page => page },
  storage: { discover: () => [] }, firewall: { getZones: async () => [] }, _: value => value
 };
 const code = view.replace('return view.extend({', 'const page = view.extend({');
 return new Function(...Object.keys(deps), code + `
  return { page, loadTraffic, loadHistory, defaultDevice, visibleDeviceNames, deviceNetworks,
   deviceAddresses, deviceDNS, visualTraffic, chartSegments, trafficPeak, trafficScale, smoothPath, parseDocker, loadDocker };`)(...Object.values(deps));
}

test('网口名称缓存不影响实时状态, Docker 独立查询且忽略运行时长', async () => {
 new Function(read('pulse/storage.js'));
 let time = 0;
 const calls = [];
 const h = dashboard({ now: () => time, count: (name, nobatch) => calls.push([name, nobatch]) });
 for (time of [0, 2000, 60000]) await h.page.load();
 assert.equal(calls.filter(([m]) => m === 'getBuiltinEthernetPorts').length, 2);
 assert.equal(calls.filter(([m]) => m === 'getNetworkDevices').length, 3);
 assert.ok(!calls.some(([m]) => m === 'exec'));
 await h.loadDocker();
 assert.deepEqual(calls.at(-1), ['exec', true]);
 const docker = status => h.parseDocker('ok\n' + JSON.stringify({ name: 'proxy', state: 'running', status }));
 assert.deepEqual(docker('Up 10 seconds'), docker('Up 20 seconds'));
 assert.equal(docker('Up 20 seconds (unhealthy)').containers[0].kind, 'error');
});

test('标签页独立选择接口, 存储不可用或设备消失时安全回退', async () => {
 let saved = 'eth0';
 const preference = () => saved;
 const a = dashboard({ preference }), b = dashboard({ preference });
 const pending = a.page.load();
 saved = 'macvlan1';
 const first = await pending;
 assert.equal(first.traffic.device, 'eth0');
 assert.equal((await b.page.load()).traffic.device, 'macvlan1');
 assert.equal((await a.loadTraffic(first, a.page.deviceChoice)).traffic.device, 'eth0');
 const blocked = dashboard({ preference: () => { throw Error('禁用存储'); } });
 assert.equal((await blocked.page.load()).traffic.device, 'macvlan0');
 assert.equal((await blocked.loadTraffic(first, 'eth1')).traffic.device, 'eth1');
 assert.equal((await blocked.loadTraffic(first, 'removed')).traffic.device, 'macvlan0');
});

test('默认请求一分钟流量, 仅旧采样器拒绝参数时回退一次', async () => {
 const compact = { device: 'macvlan0', traffic_window_ms: 60000, compact_vitals: true };
 const h = dashboard(), data = await h.page.load();
 assert.deepEqual(data.traffic, compact);
 assert.deepEqual((await h.loadTraffic(data, '', 300000)).traffic, { ...compact, traffic_window_ms: 300000 });
 assert.equal(data.windowMs, 60000);
 const calls = [];
 const legacy = dashboard({ history(request) {
  calls.push(request);
  return request.compact_vitals ? 2 : request;
 } });
 assert.equal((await legacy.page.load()).traffic.device, 'macvlan0');
 await legacy.loadHistory('eth1');
 assert.deepEqual(calls, [compact, { device: 'macvlan0' }, { device: 'eth1' }]);
 const missing = dashboard({ history: request => request.compact_vitals ? 4 : request });
 assert.equal(await missing.loadHistory('eth1'), null);
});

test('自动选择依次优先 WAN, WAN 前缀和默认路由', () => {
 const { visibleDeviceNames, defaultDevice } = dashboard();
 const names = visibleDeviceNames(devices);
 assert.ok(!names.includes('lo') && !names.includes('veth123'));
 const route = { interface: 'internet', device: 'eth0', route: [{ target: '0.0.0.0', mask: 0 }] };
 assert.equal(defaultDevice(names, interfaces), 'macvlan0');
 assert.equal(defaultDevice(names, [route, interfaces[0]]), 'macvlan1');
 assert.equal(defaultDevice(names, [route]), 'eth0');
 assert.equal(defaultDevice(names, [{ interface: 'wan', device: 'eth1', l3_device: 'macvlan0' }]), 'macvlan0');
 assert.equal(defaultDevice([], []), '');
});

test('父设备汇总 IP 和 DNS, 子接口和 DSA 端口保持隔离', () => {
 const { deviceAddresses, deviceNetworks, deviceDNS } = dashboard();
 const addresses = name => deviceAddresses(name, devices, interfaces, 4).map(item => item.address);
 assert.deepEqual(addresses('eth1'), ['198.51.100.2', '192.0.2.1']);
 assert.deepEqual(addresses('macvlan1'), ['198.51.100.2']);
 assert.deepEqual(deviceNetworks('eth0', devices, interfaces), ['lan']);
 assert.deepEqual(deviceNetworks('eth0', { lan1: { parent: 'eth0', devtype: 'dsa' } }, [{ device: 'lan1', interface: 'lan' }]), []);
 assert.deepEqual(deviceNetworks('missing', { a: { parent: 'b' }, b: { parent: 'a' } }, [{ device: 'a', interface: 'loop' }]), []);
 assert.equal(deviceDNS('eth1', devices, interfaces, ''), '9.9.9.9, 1.1.1.1');
 assert.equal(deviceDNS('macvlan1', devices, interfaces, ''), '9.9.9.9');
 assert.equal(deviceDNS('eth0', devices, interfaces, 'nameserver 127.0.0.1'), '127.0.0.1 (system resolver)');
});

test('流量平滑不修改原始读数, 不跨越断点或制造新峰值', () => {
 const { visualTraffic, chartSegments, trafficPeak, trafficScale, smoothPath } = dashboard();
 const raw = [100, 900, 300, null, 80].map((up, i) => Object.freeze({ t: i * 1000, up, down: up }));
 const draw = visualTraffic([...raw, { t: 12000, up: 10, down: 10 }]);
 assert.ok(draw[1].up > 300 && draw[1].up < 900);
 assert.equal(raw[1].up, 900);
 assert.deepEqual(draw.slice(3).map(s => s.up), [null, 80, 10]);
 for (const windowMs of [60000, 300000]) {
  const paths = chartSegments(draw, 'up', 1000, windowMs, true);
  assert.deepEqual(paths.map(p => p.length), [3, 1, 1]);
  assert.equal(paths[0][0][0], 800 * (1 - 12000 / windowMs));
  assert.equal(paths.at(-1)[0][0], 800);
 }
 assert.equal(trafficPeak([], 'up'), null);
 assert.equal(trafficPeak([{ up: 0 }], 'up').value, 0);
 for (const peak of [0, 12 * 1024 ** 2, 1e12]) {
  const scale = trafficScale(peak);
  assert.ok(scale.ceiling >= peak && Number.isInteger(scale.step) && scale.step >= 1);
 }
 assert.doesNotMatch(smoothPath([[0, 0], [10, 100], [20, 0]]), /NaN|Infinity/);
});
