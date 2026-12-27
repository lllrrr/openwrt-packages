'use strict';
'require baseclass';

/* Shared interface/device helpers for the Network settings page and the Setup
 * Wizard. LuCI's `network.getDevices()` and `network.getNetworks()` objects
 * differ between releases, so every helper accepts either LuCI objects or the
 * plain objects returned by RPC/tests. */

function getDeviceName(dev) {
	return dev ? (typeof(dev) === 'string' ? dev : (dev.getName ? dev.getName() : dev.name)) : '';
}

function getInterfaceName(iface) {
	return iface ? (typeof(iface) === 'string' ? iface : (iface.getName ? iface.getName() : iface.name)) : '';
}

function normalizeDeviceAddrs(dev) {
	var addrs = dev ? (dev.getIPAddrs ? dev.getIPAddrs() : (dev.ipaddrs || dev.ipaddrs4 || [])) : [];
	if (!Array.isArray(addrs))
		addrs = [ addrs ];
	return addrs;
}

function ipv4SubnetFromCIDR(cidrAddr) {
	var parts = String(cidrAddr || '').split('/');
	var cidr = +parts[1];
	if (!parts[0] || isNaN(cidr) || cidr < 0 || cidr > 32)
		return '';
	var octets = parts[0].split('.');
	if (octets.length !== 4)
		return '';
	for (var k = 0; k < octets.length; k++) {
		octets[k] = +octets[k];
		if (isNaN(octets[k]) || octets[k] < 0 || octets[k] > 255)
			return '';
	}
	if (cidr === 0)
		return '0.0.0.0/0';
	var ipInt = octets[0] * 16777216 + octets[1] * 65536 + octets[2] * 256 + octets[3];
	var block = Math.pow(2, 32 - cidr);
	var netInt = Math.floor(ipInt / block) * block;
	var o1 = Math.floor(netInt / 16777216);
	var rem = netInt % 16777216;
	var o2 = Math.floor(rem / 65536);
	rem = rem % 65536;
	var o3 = Math.floor(rem / 256);
	var o4 = rem % 256;
	return [ o1, o2, o3, o4 ].join('.') + '/' + cidr;
}

function findDevice(devices, name) {
	devices = devices || [];
	for (var i = 0; i < devices.length; i++) {
		if (getDeviceName(devices[i]) === name)
			return devices[i];
	}
	return null;
}

function getInterfaceDeviceName(iface) {
	var dev = null;
	if (!iface)
		return '';
	if (iface.getL3Device)
		dev = iface.getL3Device();
	if (!dev && iface.getDevice)
		dev = iface.getDevice();
	return getDeviceName(dev) || iface.l3_device || iface.device || '';
}

function getInterfaceAddrs(devices, iface) {
	var addrs = normalizeDeviceAddrs(iface);
	var dev = findDevice(devices, getInterfaceDeviceName(iface));
	if (dev)
		addrs = addrs.concat(normalizeDeviceAddrs(dev));
	return addrs;
}

function formatInterfaceLabel(ifName, devName) {
	if (devName && devName !== ifName)
		return '%s (%s)'.format(ifName, devName);
	return ifName;
}

function buildInterfaceChoices(devices, interfaces) {
	devices = devices || [];
	interfaces = interfaces || [];
	var choices = [];
	var seen = {};
	for (var i = 0; i < interfaces.length; i++) {
		var ifName = getInterfaceName(interfaces[i]);
		if (!ifName || seen[ifName])
			continue;
		var ifDevName = getInterfaceDeviceName(interfaces[i]);
		seen[ifName] = true;
		choices.push({ name: ifName, label: formatInterfaceLabel(ifName, ifDevName), addrs: getInterfaceAddrs(devices, interfaces[i]) });
	}
	for (var j = 0; j < devices.length; j++) {
		var devName = getDeviceName(devices[j]);
		if (!devName || seen[devName])
			continue;
		seen[devName] = true;
		choices.push({ name: devName, label: '%s (%s)'.format(devName, _('device')), addrs: normalizeDeviceAddrs(devices[j]), device: true });
	}
	return choices;
}

function getChoiceAddrs(choices, ifname) {
	choices = choices || [];
	if (!ifname)
		return [];
	for (var i = 0; i < choices.length; i++) {
		if (choices[i].name === ifname)
			return choices[i].addrs || [];
	}
	return [];
}

function getDeviceIPv4(choices, ifname) {
	var addrs = getChoiceAddrs(choices, ifname);
	for (var j = 0; j < addrs.length; j++) {
		var addr = addrs[j];
		if (!addr)
			continue;
		if (typeof(addr) === 'string') {
			addr = addr.split('/')[0];
		} else if (addr.address) {
			addr = addr.address;
		} else {
			continue;
		}
		if (/^\d+\.\d+\.\d+\.\d+$/.test(addr))
			return addr;
	}
	return '';
}

function getDeviceSubnet(choices, ifname) {
	var addrs = getChoiceAddrs(choices, ifname);
	for (var j = 0; j < addrs.length; j++) {
		var addr = addrs[j];
		if (!addr)
			continue;
		if (typeof(addr) === 'string') {
			addr = addr;
		} else if (addr.address && addr.mask) {
			addr = addr.address + '/' + addr.mask;
		} else if (addr.address && addr.prefix) {
			addr = addr.address + '/' + addr.prefix;
		} else {
			continue;
		}
		var subnet = ipv4SubnetFromCIDR(addr);
		if (subnet)
			return subnet;
	}
	return '';
}

return baseclass.extend({
	getDeviceName: getDeviceName,
	getInterfaceName: getInterfaceName,
	normalizeDeviceAddrs: normalizeDeviceAddrs,
	ipv4SubnetFromCIDR: ipv4SubnetFromCIDR,
	findDevice: findDevice,
	getInterfaceDeviceName: getInterfaceDeviceName,
	getInterfaceAddrs: getInterfaceAddrs,
	formatInterfaceLabel: formatInterfaceLabel,
	buildInterfaceChoices: buildInterfaceChoices,
	getChoiceAddrs: getChoiceAddrs,
	getDeviceIPv4: getDeviceIPv4,
	getDeviceSubnet: getDeviceSubnet
});