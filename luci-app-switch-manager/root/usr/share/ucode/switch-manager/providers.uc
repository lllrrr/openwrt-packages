'use strict';

// Read-only switching providers. The RPC layer and capability reporting talk
// to this registry instead of a concrete switch implementation, so a second
// backend can be added without changing response shapes. Bridges, VLANs,
// isolation and configuration are intentionally not part of this seam: they
// remain Linux bridge/UCI operations shared by every provider.
//
// Traffic counters are Linux per-netdev counters, so they are read once here
// and annotated with the provider that owns the interface. This avoids
// double-counting when more than one provider detects switch ports.

import * as dsa from 'switch-manager.providers.dsa';
import * as ssdk from 'switch-manager.providers.ssdk';
import * as stat_api from 'switch-manager.statistics';

const PROVIDERS = [ dsa, ssdk ];

export function descriptors() {
	let out = [];

	for (let provider in PROVIDERS) {
		let devices = provider.devices();
		let ids = [];

		for (let dev in devices)
			push(ids, dev.id);

		let detected = length(devices) > 0;
		let available = provider.available();

		push(out, {
			id: provider.id,
			name: provider.name,
			available: available,
			switchDetected: detected,
			status: !available ? 'unavailable' : (detected ? 'ok' : 'not_detected'),
			confidence: provider.confidence,
			evidence: provider.evidence,
			version: null,
			readOnly: provider.readOnly === true,
			reason: detected
				? null
				: (!available ? (provider.unavailableReason ?? provider.reason) : provider.reason),
			devices: ids
		});
	}

	return out;
};

export function hasSwitch() {
	for (let provider in PROVIDERS)
		if (length(provider.devices()) > 0)
			return true;

	return false;
};

export function devices() {
	let out = [];

	for (let provider in PROVIDERS)
		for (let dev in provider.devices())
			push(out, dev);

	return out;
};

export function devices_for(provider_id) {
	let out = [];

	for (let provider in PROVIDERS)
		if (provider.id == provider_id)
			for (let dev in provider.devices())
				push(out, dev);

	return out;
};

export function deviceMap() {
	let out = {};

	for (let dev in devices())
		out[dev.id] = dev;

	return out;
};

export function listPorts() {
	let out = [];
	let seen = {};

	for (let provider in PROVIDERS)
		for (let port in provider.listPorts()) {
			if (seen[port.name] === true)
				continue;

			seen[port.name] = true;
			push(out, port);
		}

	return out;
};

// Dynamic link state for polling. Static fields (label, MTU, membership) are
// intentionally omitted; the views keep those from the initial page load.
export function live() {
	let out = [];
	let seen = {};

	for (let provider in PROVIDERS) {
		if (provider.live == null)
			continue;

		for (let port in provider.live()) {
			if (seen[port.name] === true)
				continue;

			seen[port.name] = true;
			push(out, port);
		}
	}

	return out;
};

export function portDetails(name) {
	for (let provider in PROVIDERS) {
		let detail = provider.portDetails(name);

		if (detail != null)
			return detail;
	}

	return null;
};

function owner(name) {
	for (let provider in PROVIDERS)
		if (provider.owns != null && provider.owns(name))
			return provider;

	return null;
}

// True when any switching provider claims this netdev as a switch port. Used
// to keep provider-owned ports out of the "other interfaces" list.
export function owns(name) {
	return owner(name) != null;
};

export function statistics(names) {
	let result = stat_api.snapshot(names);

	for (let port in result.ports) {
		let provider = owner(port.name);

		port.provider = provider != null ? provider.id : null;
		port.id = provider != null ? `${provider.id}:port:${port.name}` : `port:${port.name}`;
	}

	return { ports: result.ports, elapsed: result.elapsed };
};

export function summary(names) {
	return stat_api.summary(names);
};
