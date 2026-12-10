#!/bin/sh
# Unit tests for STP/RSTP detection and configuration, run in a throwaway
# OpenWrt rootfs chroot with a synthetic bridge/sysfs fixture.
#
# Covers:
#   1. ustp detection: the /sbin/bridge-stp kernel helper and the ustp ubus
#      object are reported independently.
#   2. Per-bridge STP mode mapping from the kernel stp_state
#      (0 = off, 1 = kernel STP, 2 = user-space daemon) and the effective
#      protocol (stp/rstp) for each mode.
#   3. Capability reporting: RSTP is only "supported" when the ustp helper is
#      installed; without it the kernel bridge can only do 802.1D STP.
#   4. When STP is enabled from the app and ustp is installed, an explicit
#      stp_proto 'stp' is written so the existing checkbox keeps its 802.1D
#      meaning instead of silently becoming RSTP. An explicit protocol that
#      is already configured is preserved. Disabling STP removes both options.
#   5. The app never writes the netifd `stp_kernel` option (its parser is
#      broken in the supported releases).
#
# This validates backend logic only against a fixture; it is not a substitute
# for validating RSTP on real hardware.
#
# Usage: tests/backend/stp/run.sh [rootfs-dir]
#   rootfs-dir defaults to $ROOTFS or /home/arthur/claude/build/rootfs-24.10.8
# Requires passwordless sudo for chroot(8) and mknod(8).

set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC=$(CDPATH= cd -- "$HERE/../../.." && pwd)
ROOTFS=${1:-${ROOTFS:-/home/arthur/claude/build/rootfs-24.10.8}}

if [ ! -x "$ROOTFS/usr/bin/ucode" ]; then
	echo "rootfs not found: $ROOTFS" >&2
	exit 1
fi

fail() {
	echo "$*" >&2
	exit 1
}

WORK=$(mktemp -d "$(dirname -- "$ROOTFS")/sm-stp.XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

R=$WORK/rootfs
cp -a "$ROOTFS" "$R"
rm -rf "$R/usr/share/ucode/switch-manager"
cp -a "$SRC/root/usr/share/ucode/switch-manager" "$R/usr/share/ucode/"
mkdir -p "$R/test" "$R/test-bin" "$R/test-fixtures" "$R/sys/class/net" \
	"$R/etc/switch-manager" "$R/tmp/switch-manager"
[ -e "$R/dev/null" ] || sudo mknod -m 666 "$R/dev/null" c 1 3

# The backend runs a constant `ip -d -j link show`; serve a fixture instead.
cat > "$R/test-bin/ip" <<'EOF'
#!/bin/sh
cat /test-fixtures/links.json
EOF
chmod +x "$R/test-bin/ip"

# `ubus -S list ustp` is the daemon probe. "ustp" means the object exists.
cat > "$R/test-bin/ubus" <<'EOF'
#!/bin/sh
cat /test-fixtures/ubus-list
EOF
chmod +x "$R/test-bin/ubus"

cat > "$R/test-fixtures/ubus-list" <<'EOF'
ustp
EOF

mkdir -p "$R/sbin"
cat > "$R/sbin/bridge-stp" <<'EOF'
#!/bin/sh
# Stand-in for the ustp kernel helper installed by the ustp package.
exit 1
EOF
chmod 755 "$R/sbin/bridge-stp"

mkport() {
	mkdir -p "$R/sys/class/net/$1/statistics" "$R/sys/class/net/$1/device"
	printf '01000000\n' > "$R/sys/class/net/$1/phys_switch_id"
	printf '%s\n' "$2" > "$R/sys/class/net/$1/phys_port_name"
	printf 'up\n' > "$R/sys/class/net/$1/operstate"
	printf '1\n' > "$R/sys/class/net/$1/carrier"
	printf '1000\n' > "$R/sys/class/net/$1/speed"
	printf 'full\n' > "$R/sys/class/net/$1/duplex"
	printf '1500\n' > "$R/sys/class/net/$1/mtu"
}
mkport lan1 p1
mkport lan2 p2
mkport lan3 p3
mkdir -p "$R/sys/class/net/lo" "$R/sys/class/net/br-lan" \
	"$R/sys/class/net/br-guest" "$R/sys/class/net/br-iot"

NETWORK_BASE="config interface 'loopback'
	option device 'lo'
	option proto 'static'

config device
	option name 'br-lan'
	option type 'bridge'
	list ports 'lan1'
	option stp '1'

config device
	option name 'br-guest'
	option type 'bridge'
	list ports 'lan2'
	option stp '1'
	option stp_proto 'rstp'

config device
	option name 'br-iot'
	option type 'bridge'
	list ports 'lan3'
"
printf '%s' "$NETWORK_BASE" > "$R/etc/config/network"

write_links() {
	# $1: br-guest stp_state — 2 with a working user-space daemon, 1 without.
	cat > "$R/test-fixtures/links.json" <<EOF
[
	{ "ifindex": 1, "ifname": "lo", "flags": [ "LOOPBACK" ] },
	{ "ifindex": 2, "ifname": "br-lan", "flags": [ "BROADCAST", "UP" ],
	  "linkinfo": { "info_kind": "bridge", "info_data": { "vlan_filtering": 1,
		"stp_state": 1, "priority": 32768, "forward_delay": 1500,
		"hello_time": 200, "max_age": 2000, "ageing_time": 30000 } } },
	{ "ifindex": 3, "ifname": "br-guest", "flags": [ "BROADCAST", "UP" ],
	  "linkinfo": { "info_kind": "bridge", "info_data": { "vlan_filtering": 0,
		"stp_state": $1, "priority": 32768, "forward_delay": 1500,
		"hello_time": 200, "max_age": 2000, "ageing_time": 30000 } } },
	{ "ifindex": 4, "ifname": "br-iot", "flags": [ "BROADCAST", "UP" ],
	  "linkinfo": { "info_kind": "bridge", "info_data": { "vlan_filtering": 0,
		"stp_state": 0, "priority": 32768, "forward_delay": 1500,
		"hello_time": 200, "max_age": 2000, "ageing_time": 30000 } } },
	{ "ifindex": 5, "ifname": "lan1", "master": "br-lan", "flags": [ "BROADCAST", "UP" ] },
	{ "ifindex": 6, "ifname": "lan2", "master": "br-guest", "flags": [ "BROADCAST", "UP" ] },
	{ "ifindex": 7, "ifname": "lan3", "master": "br-iot", "flags": [ "BROADCAST", "UP" ] }
]
EOF
}

cat > "$R/test/stp.uc" <<'EOF'
import * as fs from 'fs';
import * as ustp from 'switch-manager.ustp';
import * as bridges from 'switch-manager.bridges';
import * as capabilities from 'switch-manager.capabilities';
import * as config from 'switch-manager.config';

let failures = 0;

function eq(label, got, want) {
	if (got != want) {
		print(sprintf('FAIL %s: got %J, want %J\n', label, got, want));
		failures++;
	}
}

function bridge_map() {
	let out = {};

	for (let bridge in bridges.list())
		out[bridge.name] = bridge;

	return out;
}

function change_for(result, option) {
	for (let item in result.changes ?? [])
		if (item.option == option)
			return item;

	return null;
}

// ---------- ustp detection ----------
let status = ustp.status();
eq('helper present', status.helper, true);
eq('daemon present', status.daemon, true);
eq('ustp available', status.available, true);

// ---------- per-bridge mode and protocol ----------
let list = bridge_map();
eq('br-lan state', list['br-lan'].stp.state, 1);
eq('br-lan mode', list['br-lan'].stp.mode, 'kernel');
eq('br-lan protocol (kernel STP)', list['br-lan'].stp.protocol, 'stp');
eq('br-guest state', list['br-guest'].stp.state, 2);
eq('br-guest mode', list['br-guest'].stp.mode, 'user');
eq('br-guest protocol (explicit rstp)', list['br-guest'].stp.protocol, 'rstp');
eq('br-iot protocol (off)', list['br-iot'].stp.protocol, null);
eq('br-iot mode (off)', list['br-iot'].stp.mode, 'off');

// ---------- capability reporting ----------
let caps = capabilities.global();
eq('rstp supported with ustp', caps.rstp.state, 'supported');
eq('rstp provider', caps.rstp.provider, 'ustp');
eq('br-lan rstp capable', capabilities.by_bridge()['br-lan'].rstp.state, 'supported');
let deps = {};
for (let dep in capabilities.providers())
	deps[dep.name] = dep;
eq('ustp dependency listed', deps.ustp != null, true);
eq('ustp dependency available', deps.ustp.available, true);

// ---------- preview: enable STP on a bridge without a protocol ----------
let enable = config.validate({ action: 'bridge.update', name: 'br-iot',
	ports: [ 'lan3' ], stp: true });
eq('enable ok', enable.ok, true);
let stp_change = change_for(enable, 'stp');
eq('enable stp option', stp_change != null ? stp_change.to : null, '1');
let proto_change = change_for(enable, 'stp_proto');
eq('enable writes explicit stp protocol', proto_change != null ? proto_change.to : null, 'stp');

// ---------- preview: an explicit protocol is preserved ----------
let preserve = config.validate({ action: 'bridge.update', name: 'br-guest',
	ports: [ 'lan2' ], stp: true });
eq('preserve ok', preserve.ok, true);
eq('preserve keeps protocol', change_for(preserve, 'stp_proto'), null);
eq('preserve keeps stp', change_for(preserve, 'stp'), null);

// ---------- preview: explicit protocol selection ----------
let rstp = config.validate({ action: 'bridge.update', name: 'br-lan',
	ports: [ 'lan1' ], stp: true, stp_proto: 'rstp' });
eq('select rstp ok', rstp.ok, true);
eq('select rstp plan', rstp.plan.stp_proto, 'rstp');
let rproto = change_for(rstp, 'stp_proto');
eq('select rstp writes protocol', rproto != null ? rproto.to : null, 'rstp');

// An unknown protocol must be rejected rather than silently ignored.
let badproto = config.validate({ action: 'bridge.update', name: 'br-lan',
	ports: [ 'lan1' ], stp: true, stp_proto: 'mstp' });
eq('unknown protocol rejected', badproto.ok, false);
eq('unknown protocol code', badproto.code, 'bridge.invalid_protocol');

// ---------- preview: disabling STP removes both options ----------
let disable = config.validate({ action: 'bridge.update', name: 'br-guest',
	ports: [ 'lan2' ], stp: false });
eq('disable ok', disable.ok, true);
eq('disable clears stp', change_for(disable, 'stp') != null, true);
let clear = change_for(disable, 'stp_proto');
eq('disable clears protocol', clear != null ? clear.to : null, null);

// ---------- apply writes stp and stp_proto, never stp_kernel ----------
let applied = config.apply({ action: 'bridge.update', name: 'br-iot',
	ports: [ 'lan3' ], stp: true }, 30);
eq('apply ok', applied.ok, true);

if (applied.ok) {
	let network = fs.readfile('/etc/config/network');
	let line = '';

	for (let l in split(network, '\n'))
		if (match(l, /option stp_proto/) != null)
			line = trim(l);

	eq('applied stp_proto', line, "option stp_proto 'stp'");
	eq('applied stp', match(network, /option stp '1'/) != null, true);
	eq('no stp_kernel written', match(network, /stp_kernel/) != null, false);

	config.confirm(applied.token);
	print('token=' + applied.token + '\n');
}

// ---------- apply switches the protocol to RSTP ----------
let rstp_applied = config.apply({ action: 'bridge.update', name: 'br-iot',
	ports: [ 'lan3' ], stp: true, stp_proto: 'rstp' }, 30);
eq('rstp apply ok', rstp_applied.ok, true);

if (rstp_applied.ok) {
	let network = fs.readfile('/etc/config/network');

	eq('rstp applied', match(network, /option stp_proto 'rstp'/) != null, true);
	eq('rstp kept stp on', match(network, /option stp '1'/) != null, true);

	config.confirm(rstp_applied.token);
	print('token=' + rstp_applied.token + '\n');
}

if (failures > 0)
	exit(1);

print('stp: all assertions passed\n');
EOF

cat > "$R/test/stp-no-ustp.uc" <<'EOF'
import * as ustp from 'switch-manager.ustp';
import * as bridges from 'switch-manager.bridges';
import * as capabilities from 'switch-manager.capabilities';
import * as config from 'switch-manager.config';

let failures = 0;

function eq(label, got, want) {
	if (got != want) {
		print(sprintf('FAIL %s: got %J, want %J\n', label, got, want));
		failures++;
	}
}

function change_for(result, option) {
	for (let item in result.changes ?? [])
		if (item.option == option)
			return item;

	return null;
}

let status = ustp.status();
eq('helper absent', status.helper, false);
eq('daemon absent', status.daemon, false);
eq('ustp unavailable', status.available, false);

let list = {};

for (let bridge in bridges.list())
	list[bridge.name] = bridge;

// br-guest is configured with stp_proto 'rstp' but the kernel is running
// 802.1D STP (state 1): reporting RSTP here would be a lie.
eq('kernel mode without ustp', list['br-guest'].stp.mode, 'kernel');
eq('effective protocol without ustp', list['br-guest'].stp.protocol, 'stp');

let caps = capabilities.global();
eq('rstp unsupported without ustp', caps.rstp.state, 'unsupported');
eq('per-bridge rstp unsupported', capabilities.by_bridge()['br-lan'].rstp.state, 'unsupported');

let enable = config.validate({ action: 'bridge.update', name: 'br-iot',
	ports: [ 'lan3' ], stp: true });
eq('enable ok', enable.ok, true);
eq('enable stp option', change_for(enable, 'stp') != null, true);
eq('no protocol written without ustp', change_for(enable, 'stp_proto'), null);

// RSTP cannot be selected when the kernel would only run 802.1D STP.
let rstp = config.validate({ action: 'bridge.update', name: 'br-iot',
	ports: [ 'lan3' ], stp: true, stp_proto: 'rstp' });
eq('rstp rejected without ustp', rstp.ok, false);
eq('rstp rejection code', rstp.code, 'bridge.rstp_unavailable');

if (failures > 0)
	exit(1);

print('stp without ustp: all assertions passed\n');
EOF

run() {
	sudo chroot "$R" /usr/bin/env -i PATH=/test-bin:/sbin:/usr/sbin:/bin:/usr/bin \
		/usr/bin/ucode "$1"
}

echo "== ustp installed"
write_links 2
OUT=$WORK/stp.out
if ! run /test/stp.uc > "$OUT"; then
	cat "$OUT"
	fail "stp assertions failed"
fi
cat "$OUT"

TOKEN=$(sed -n 's/^token=//p' "$OUT")
for T in $TOKEN; do sudo pkill -f "$T" 2>/dev/null || true; done

echo
echo "== ustp not installed"
rm -f "$R/sbin/bridge-stp"
: > "$R/test-fixtures/ubus-list"
printf '%s' "$NETWORK_BASE" | sudo tee "$R/etc/config/network" >/dev/null
write_links 1
run /test/stp-no-ustp.uc

echo
echo "stp: backend tests passed"
