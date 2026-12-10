'use strict';

// Unit assertions for DSA discovery and capability detection. This runs inside
// a throwaway OpenWrt 24.10 chroot whose /sys/class/net is a synthetic fixture,
// so it validates the logic only: it cannot prove driver behaviour on real
// hardware.
//
// The scenario name is read from /test-fixtures/scene ("dsa" or "empty").

import * as fs from 'fs';
import * as discovery from 'switch-manager.discovery';
import * as providers from 'switch-manager.providers';
import * as capabilities from 'switch-manager.capabilities';
import * as ports from 'switch-manager.ports';

let failures = 0;

function ok(name) {
	printf('ok   %s\n', name);
};

function fail(name, detail) {
	failures++;
	printf('FAIL %s%s\n', name, detail != null ? ` (${detail})` : '');
};

function check(name, cond, detail) {
	if (cond)
		ok(name);
	else
		fail(name, detail);
};

function repr(value) {
	let t = type(value);

	if (value == null)
		return 'null';

	if (t == 'string')
		return `"${value}"`;

	if (t == 'array' || t == 'object')
		return sprintf('%J', value);

	return `${value}`;
};

function eq(name, got, want) {
	check(name, got == want, `got ${repr(got)} want ${repr(want)}`);
};

function csv(list) {
	return type(list) == 'array' ? join(',', list) : null;
};

function by_name(list) {
	let out = {};

	for (let item in list)
		out[item.name] = item;

	return out;
};

let scene = trim(fs.readfile('/test-fixtures/scene') ?? '') || 'dsa';

printf('== scenario: %s\n', scene);

let devices = discovery.devices();
let ifaces = by_name(discovery.interfaces());
let port_list = ports.list();
let caps = capabilities.global();
let switching = capabilities.switching();
let by_bridge = capabilities.by_bridge();

let dsa_descriptor = null;

for (let item in switching)
	if (item.id == 'dsa')
		dsa_descriptor = item;

if (scene == 'dsa') {
	// ---- device grouping -------------------------------------------------
	eq('two DSA devices', length(devices), 2);

	let dev = devices[0] ?? {};

	eq('device id', dev.id, 'dsa:01000000');
	eq('switch id', dev.switchId, '01000000');
	eq('device driver', dev.driver, 'mt7530');
	eq('confidence', dev.confidence, 'high');
	eq('port count', dev.portCount, 4);
	eq('ports', csv(dev.ports), 'lan1,lan2,lan3,lan4');
	eq('port names', csv(dev.portNames), 'p1,p2,p3,p4');
	eq('device tree model', dev.model, 'MT7530 Test Switch');
	eq('device tree model source', dev.modelSource, 'device-tree:model');

	let dev2 = devices[1] ?? {};

	eq('second device id', dev2.id, 'dsa:02000000');
	eq('second device driver', dev2.driver, 'mt7531');
	eq('second port count', dev2.portCount, 2);
	eq('second ports', csv(dev2.ports), 'lan5,lan6');
	eq('second port names', csv(dev2.portNames), 'p5,p6');
	eq('second compatible model', dev2.model, 'mediatek,mt7531');
	eq('second model source', dev2.modelSource, 'device-tree:compatible');

	// ---- classification --------------------------------------------------
	eq('lan1 kind', ifaces.lan1?.kind, 'dsa_port');
	eq('lan1 driver', ifaces.lan1?.driver, 'mt7530');
	eq('br-lan kind', ifaces['br-lan']?.kind, 'bridge');
	eq('eth9 kind', ifaces.eth9?.kind, 'ethernet');
	eq('eth9 driver', ifaces.eth9?.driver, 'qca8081');
	eq('wlan0 kind', ifaces.wlan0?.kind, 'wireless');
	eq('vlan10 kind', ifaces.vlan10?.kind, 'vlan');
	eq('dummy0 kind', ifaces.dummy0?.kind, 'virtual');
	eq('lo kind', ifaces.lo?.kind, 'loopback');

	// ---- non-DSA interfaces ----------------------------------------------
	let others = by_name(discovery.other_interfaces());

	eq('eth9 excluded from dsa', others.eth9?.kind, 'ethernet');
	eq('eth9 reason', others.eth9?.reason, 'no DSA attributes (phys_switch_id absent)');
	eq('wlan0 excluded from dsa', others.wlan0?.kind, 'wireless');
	check('dsa ports not in others', others.lan1 == null);

	// ---- port summaries --------------------------------------------------
	eq('six port summaries', length(port_list), 6);

	let p1 = by_name(port_list).lan1 ?? {};

	eq('port label', p1.label, 'p1');
	eq('port device id', p1.deviceId, 'dsa:01000000');
	eq('port bridge', p1.bridge, 'br-lan');
	eq('port link', p1.link, true);
	eq('port speed', p1.speed, 1000);
	eq('port duplex', p1.duplex, 'full');
	eq('port mtu', p1.mtu, 1500);
	eq('second switch port owner', (by_name(port_list).lan5 ?? {}).deviceId, 'dsa:02000000');

	// ---- capabilities ----------------------------------------------------
	eq('dsa capability', caps.dsa?.state, 'supported');
	eq('dsa evidence', caps.dsa?.evidence, 'sysfs:phys_switch_id');

	let br = by_bridge['br-lan'] ?? {};

	eq('bridge vlan filtering', br.vlanFiltering?.state, 'supported');
	eq('bridge stp', br.stp?.state, 'supported');
	eq('bridge igmp snooping', br.igmpSnooping?.state, 'supported');
	eq('bridge port isolation', br.portIsolation?.state, 'supported');

	eq('dsa provider detected', dsa_descriptor?.switchDetected, true);
	eq('dsa provider status', dsa_descriptor?.status, 'ok');
	eq('dsa runtime source available', (providers.descriptors()[0] ?? {}).available, true);
}
else if (scene == 'portname') {
	// Some drivers expose phys_port_name without phys_switch_id. That is still
	// a DSA port, but the device cannot be grouped by switch id, so it gets a
	// per-interface group with medium confidence.
	eq('one DSA device', length(devices), 1);

	let dev = devices[0] ?? {};

	eq('fallback device id', dev.id, 'dsa:if:lan7');
	eq('fallback switch id', dev.switchId, null);
	eq('fallback confidence', dev.confidence, 'medium');
	eq('fallback evidence', csv(dev.evidence), 'sysfs:phys_port_name,sysfs:device/driver,sysfs:driver');
	eq('fallback model from driver', dev.model, 'mt7530');
	eq('fallback model source', dev.modelSource, 'driver');
	eq('fallback port count', dev.portCount, 1);
	eq('fallback ports', csv(dev.ports), 'lan7');
	eq('fallback port names', csv(dev.portNames), 'p7');
	eq('fallback kind', (by_name(discovery.interfaces()).lan7 ?? {}).kind, 'dsa_port');
	eq('fallback port summaries', length(port_list), 1);
	eq('fallback device capability', caps.dsa?.state, 'supported');
}
else if (scene == 'empty') {
	// A board with Ethernet ports and bridges but no DSA evidence must report
	// no switch and must not invent ports.
	eq('no DSA device', length(devices), 0);
	eq('no DSA ports', length(port_list), 0);
	eq('dsa capability unsupported', caps.dsa?.state, 'unsupported');
	eq('dsa evidence absent', caps.dsa?.evidence, 'sysfs:phys_switch_id absent');
	eq('dsa provider not detected', dsa_descriptor?.switchDetected, false);
	eq('dsa provider not_detected', dsa_descriptor?.status, 'not_detected');

	let ifaces2 = by_name(discovery.interfaces());

	eq('eth9 still ethernet', ifaces2.eth9?.kind, 'ethernet');
	eq('wlan0 still wireless', ifaces2.wlan0?.kind, 'wireless');
}
else {
	fail('unknown scenario', scene);
};

if (failures > 0) {
	printf('\n%d assertion(s) failed\n', failures);
	exit(1);
}

printf('\nall assertions passed\n');
