'use strict';

// Capability matrix. Every "supported" value must come from a positive
// observation; everything else is "unknown" and must not be presented as a
// working control.

import * as util from 'switch-manager.util';
import * as read_sources from 'switch-manager.providers';
import * as bridges from 'switch-manager.bridges';
import * as links from 'switch-manager.links';
import * as ustp from 'switch-manager.ustp';

function feature(state, confidence, evidence, provider) {
	return {
		state: state,
		confidence: confidence,
		evidence: evidence,
		provider: provider
	};
}

function bridge_link_info(name) {
	let link = links.by_name(name);

	return link?.linkinfo?.info_data ?? null;
}

function info_feature(info, key, evidence, missing) {
	if (info == null)
		return feature('unknown', 'low', 'bridge not present', null);

	return info[key] != null
		? feature('supported', 'high', evidence, 'ip')
		: feature('unknown', 'low', missing, 'ip');
}

function isolation_feature(bridge) {
	for (let port in bridge.ports)
		if (util.stat_is_file(`${util.SYS_NET}/${port}/brport/isolated`))
			return feature('supported', 'high', 'sysfs:brport/isolated', 'bridge');

	return feature('unknown', 'low', 'no bridge port isolation attribute', null);
}

// Capabilities of each configured bridge. A board can have several bridges with
// different VLAN filtering or STP state, so the UI can no longer assume that
// the first bridge speaks for all of them.
export function by_bridge() {
	let out = {};
	let ustp_state = ustp.status();
	let rstp = ustp_state.available
		? feature('supported', 'high',
			ustp_state.daemon
				? 'ustp:/sbin/bridge-stp+running'
				: 'ustp:/sbin/bridge-stp, daemon not running',
			'ustp')
		: feature('unsupported', 'high', 'kernel bridge: STP only', 'bridge');

	for (let bridge in bridges.list()) {
		let info = bridge_link_info(bridge.name);

		out[bridge.name] = {
			vlanFiltering: info_feature(info, 'vlan_filtering',
				'ip:linkinfo.vlan_filtering', 'ip:linkinfo.vlan_filtering absent'),
			stp: info_feature(info, 'stp_state',
				'ip:linkinfo.stp_state', 'ip:linkinfo.stp_state absent'),
			rstp: rstp,
			igmpSnooping: info_feature(info, 'mcast_snooping',
				'ip:linkinfo.mcast_snooping', 'ip:linkinfo.mcast_snooping absent'),
			portIsolation: isolation_feature(bridge)
		};
	}

	return out;
};

export function global() {
	let bridge_list = bridges.list();
	let dsa_devices = read_sources.devices_for('dsa');
	let per_bridge = by_bridge();
	let vlan_supported = false;
	let stp_supported = false;
	let rstp_supported = false;
	let igmp_supported = false;
	let isolation_supported = false;

	for (let name in per_bridge) {
		let caps = per_bridge[name];

		if (caps.vlanFiltering.state == 'supported')
			vlan_supported = true;

		if (caps.stp.state == 'supported')
			stp_supported = true;

		if (caps.rstp.state == 'supported')
			rstp_supported = true;

		if (caps.igmpSnooping.state == 'supported')
			igmp_supported = true;

		if (caps.portIsolation.state == 'supported')
			isolation_supported = true;
	}

	let has_bridge = length(bridge_list) > 0;

	let out = {
		dsa: length(dsa_devices) > 0
			? feature('supported', 'high', 'sysfs:phys_switch_id', 'dsa')
			: feature('unsupported', 'high', 'sysfs:phys_switch_id absent', 'dsa'),
		vlanFiltering: vlan_supported
			? feature('supported', 'high', 'ip:linkinfo.vlan_filtering', 'ip')
			: feature('unknown', 'low', has_bridge
				? 'ip:linkinfo.vlan_filtering absent'
				: 'no bridge', has_bridge ? 'ip' : null),
		stp: stp_supported
			? feature('supported', 'high', 'ip:linkinfo.stp_state', 'ip')
			: feature('unknown', 'low', has_bridge
				? 'ip:linkinfo.stp_state absent'
				: 'no bridge', has_bridge ? 'ip' : null),
		// The kernel bridge implements 802.1D STP only. RSTP needs the ustp
		// helper; when it is installed the kernel hands STP to it. Claiming
		// RSTP without that helper would be wrong.
		rstp: rstp_supported
			? feature('supported', 'high', 'ustp:/sbin/bridge-stp', 'ustp')
			: feature(has_bridge ? 'unsupported' : 'unknown',
				has_bridge ? 'high' : 'low',
				has_bridge ? 'kernel bridge: STP only' : 'no bridge',
				has_bridge ? 'bridge' : null),
		igmpSnooping: igmp_supported
			? feature('supported', 'high', 'ip:linkinfo.mcast_snooping', 'ip')
			: feature('unknown', 'low', has_bridge
				? 'ip:linkinfo.mcast_snooping absent'
				: 'no bridge', has_bridge ? 'ip' : null),
		portIsolation: isolation_supported
			? feature('supported', 'high', 'sysfs:brport/isolated', 'bridge')
			: feature('unknown', 'low', has_bridge
				? 'no bridge port isolation attribute'
				: 'no bridge', has_bridge ? 'bridge' : null)
	};

	return out;
};

export function providers() {
	let dsa_devices = read_sources.devices_for('dsa');
	let descriptors = read_sources.descriptors();
	let ustp_state = ustp.status();
	let vendor = [];

	for (let descriptor in descriptors)
		if (descriptor.id != 'dsa' && descriptor.available && descriptor.switchDetected)
			push(vendor, descriptor.id);

	return [
		{
			name: 'dsa',
			available: length(dsa_devices) > 0,
			reason: length(dsa_devices) > 0 ? null : 'no DSA attributes'
		},
		{ name: 'ip', available: util.command_exists('ip') },
		{ name: 'rtnl', available: true },
		{ name: 'ubus.network.device', available: true },
		{ name: 'ethtool', available: util.command_exists('ethtool') },
		{ name: 'bridge', available: util.command_exists('bridge') },
		{ name: 'ustp', available: ustp_state.helper, daemon: ustp_state.daemon },
		{ name: 'vendor', available: length(vendor) > 0, providers: vendor }
	];
};

// Switching providers own switch hardware (ports, VLANs, counters). This is
// separate from `providers()`, which lists the runtime evidence sources the
// generic backend uses. A provider can be available while detecting no switch:
// its Linux-side features (bridges) keep working on a board without a switch.
export function switching() {
	return read_sources.descriptors();
};

function device_capabilities(dev) {
	let has_ports = length(dev.ports) > 0;
	let provider = dev.provider ?? 'dsa';
	let switch_evidence = provider == 'ssdk' ? 'of:qcom,id' : 'sysfs:phys_switch_id';
	let port_evidence = provider == 'ssdk' ? 'of:qcom,id+sysfs' : 'sysfs:phys_port_name';
	let detail_evidence = provider == 'ssdk'
		? 'sysfs+ubus.network.device+ethtool+ssdk_sh'
		: 'sysfs+ubus.network.device+ethtool';

	return {
		switch: feature('supported', 'high', switch_evidence, provider),
		ports: has_ports
			? feature('supported', 'high', port_evidence, provider)
			: feature('unknown', 'low', 'no user ports', provider),
		portDetails: has_ports
			? feature('supported', 'high', detail_evidence, provider)
			: feature('unknown', 'low', 'no user ports', provider),
		statistics: has_ports
			? feature('supported', 'high', 'sysfs:statistics', 'sysfs')
			: feature('unknown', 'low', 'no user ports', 'sysfs')
	};
}

export function devices() {
	let out = {};

	for (let dev in read_sources.devices())
		out[dev.id] = {
			id: dev.id,
			provider: dev.provider ?? 'dsa',
			nativeId: dev.switchId ?? dev.id,
			driver: dev.driver,
			model: dev.model,
			portCount: dev.portCount,
			confidence: dev.confidence,
			evidence: dev.evidence,
			capabilities: device_capabilities(dev)
		};

	return out;
};

export function per_port() {
	let out = {};

	for (let dev in read_sources.devices())
		for (let name in dev.ports)
			out[name] = {
				id: `${dev.provider ?? 'dsa'}:port:${name}`,
				provider: dev.provider ?? 'dsa',
				deviceId: dev.id,
				adminState: feature(
					util.stat_is_file(`${util.SYS_NET}/${name}/flags`) ? 'supported' : 'unknown',
					'medium',
					'sysfs:flags',
					'sysfs'
				)
			};

	return out;
};

export function all() {
	return {
		global: global(),
		bridges: by_bridge(),
		perPort: per_port(),
		providers: providers(),
		switching: switching(),
		devices: devices()
	};
};
