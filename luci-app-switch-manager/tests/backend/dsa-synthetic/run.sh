#!/bin/sh
# Run the DSA discovery/capability unit assertions in a throwaway OpenWrt
# 24.10 chroot with a synthetic /sys/class/net.
#
# This validates backend logic only. It is not a substitute for validating on
# real DSA hardware: the fixture encodes what the kernel/sysfs is expected to
# look like, not what a specific driver actually does.
#
# Usage: tests/backend/dsa-synthetic/run.sh [rootfs-dir]
#   rootfs-dir defaults to /home/arthur/claude/build/rootfs-24.10.8
# Requires passwordless sudo for chroot(8).

set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC=$(CDPATH= cd -- "$HERE/../../.." && pwd)
ROOTFS=${1:-${ROOTFS:-/home/arthur/claude/build/rootfs-24.10.8}}

if [ ! -x "$ROOTFS/usr/bin/ucode" ]; then
	echo "rootfs not found: $ROOTFS" >&2
	exit 1
fi

WORK=$(mktemp -d "$(dirname -- "$ROOTFS")/dsa-unit.XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

R=$WORK/rootfs
cp -a "$ROOTFS" "$R"

NET=$R/sys/class/net
mkdir -p "$NET" "$R/test" "$R/test-bin" "$R/test-fixtures"

# Replace any stale installed copy: ucode resolves module names from the
# default /usr/share/ucode path before -L additions.
rm -rf "$R/usr/share/ucode/switch-manager"
cp -a "$SRC/root/usr/share/ucode/switch-manager" "$R/usr/share/ucode/"
cp "$HERE/run.uc" "$R/test/run.uc"

# The backend runs a constant `ip -d -j link show`; the fake binary serves the
# fixture from /test-fixtures/links.json.
cat > "$R/test-bin/ip" <<'EOF'
#!/bin/sh
cat /test-fixtures/links.json
EOF
chmod +x "$R/test-bin/ip"

# Only br-lan is configured in UCI; everything else comes from the fake ip dump.
cat > "$R/etc/config/network" <<'EOF'
config device
	option name 'br-lan'
	option type 'bridge'
	list ports 'lan1'
	list ports 'lan2'
EOF

mkport() {
	name=$1
	pname=$2
	id=$3
	driver=$4

	mkdir -p "$NET/$name/statistics" "$NET/$name/device"
	printf '%s\n' "$id" > "$NET/$name/phys_switch_id"
	printf '%s\n' "$pname" > "$NET/$name/phys_port_name"
	printf 'up\n' > "$NET/$name/operstate"
	printf '1\n' > "$NET/$name/carrier"
	printf '1000\n' > "$NET/$name/speed"
	printf 'full\n' > "$NET/$name/duplex"
	printf '1500\n' > "$NET/$name/mtu"
	printf '1000\n' > "$NET/$name/statistics/rx_bytes"
	printf '2000\n' > "$NET/$name/statistics/tx_bytes"
	ln -s "../../../../bus/mdio_bus/devices/$driver" "$NET/$name/device/driver"
}

reset_scene() {
	rm -rf "$NET"
	mkdir -p "$NET"
}

write_links_dsa() {
	cat > "$R/test-fixtures/links.json" <<'EOF'
[
	{ "ifindex": 1, "ifname": "lo", "flags": [ "LOOPBACK", "UP" ] },
	{ "ifindex": 2, "ifname": "br-lan", "flags": [ "BROADCAST", "MULTICAST", "UP" ],
	  "linkinfo": { "info_kind": "bridge", "info_data": {
		"vlan_filtering": 1, "vlan_default_pvid": 1, "stp_state": 1,
		"mcast_snooping": 1, "priority": 32768,
		"forward_delay": 1500, "hello_time": 200, "max_age": 2000,
		"ageing_time": 30000 } } },
	{ "ifindex": 3, "ifname": "lan1", "master": "br-lan", "flags": [ "BROADCAST", "MULTICAST", "UP" ] },
	{ "ifindex": 4, "ifname": "lan2", "master": "br-lan", "flags": [ "BROADCAST", "MULTICAST", "UP" ] },
	{ "ifindex": 5, "ifname": "lan3", "master": "br-lan", "flags": [ "BROADCAST", "MULTICAST", "UP" ] },
	{ "ifindex": 6, "ifname": "lan4", "master": "br-lan", "flags": [ "BROADCAST", "MULTICAST", "UP" ] },
	{ "ifindex": 11, "ifname": "lan5", "master": "br-lan", "flags": [ "BROADCAST", "MULTICAST", "UP" ] },
	{ "ifindex": 12, "ifname": "lan6", "master": "br-lan", "flags": [ "BROADCAST", "MULTICAST", "UP" ] },
	{ "ifindex": 7, "ifname": "eth9", "flags": [ "BROADCAST", "MULTICAST" ] },
	{ "ifindex": 8, "ifname": "wlan0", "flags": [ "BROADCAST", "MULTICAST" ] },
	{ "ifindex": 9, "ifname": "vlan10", "link": 10, "flags": [ "BROADCAST", "MULTICAST" ] },
	{ "ifindex": 10, "ifname": "dummy0", "flags": [],
	  "linkinfo": { "info_kind": "dummy" } }
]
EOF
}

write_links_portname() {
	cat > "$R/test-fixtures/links.json" <<'EOF'
[
	{ "ifindex": 1, "ifname": "lo", "flags": [ "LOOPBACK", "UP" ] },
	{ "ifindex": 13, "ifname": "lan7", "flags": [ "BROADCAST", "MULTICAST", "UP" ] }
]
EOF
}

write_links_empty() {
	cat > "$R/test-fixtures/links.json" <<'EOF'
[
	{ "ifindex": 1, "ifname": "lo", "flags": [ "LOOPBACK", "UP" ] },
	{ "ifindex": 7, "ifname": "eth9", "flags": [ "BROADCAST", "MULTICAST" ] },
	{ "ifindex": 8, "ifname": "wlan0", "flags": [ "BROADCAST", "MULTICAST" ] }
]
EOF
}

run_scene() {
	echo "$1" > "$R/test-fixtures/scene"
	sudo chroot "$R" /usr/bin/env -i \
		PATH=/test-bin:/sbin:/usr/sbin:/bin:/usr/bin \
		/usr/bin/ucode /test/run.uc
}

setup_common() {
	mkdir -p "$NET/lo" "$NET/wlan0/wireless" "$NET/br-lan" "$NET/vlan10" "$NET/dummy0"
	mkdir -p "$NET/eth9/device"
	printf 'up\n' > "$NET/eth9/operstate"
	printf '2500\n' > "$NET/eth9/speed"
	printf 'full\n' > "$NET/eth9/duplex"
	printf '1500\n' > "$NET/eth9/mtu"
	ln -s "../../../../drivers/net/ethernet/qualcomm/qca8081" "$NET/eth9/device/driver"
}

echo "== DSA fixture"
reset_scene
setup_common
mkport lan1 p1 01000000 mt7530
mkport lan2 p2 01000000 mt7530
mkport lan3 p3 01000000 mt7530
mkport lan4 p4 01000000 mt7530
mkport lan5 p5 02000000 mt7531
mkport lan6 p6 02000000 mt7531
mkdir -p "$NET/lan1/brport"
printf '1\n' > "$NET/lan1/brport/isolated"
# The first switch exposes a device-tree model; the second only a compatible
# string. Both are reported, with the source named.
mkdir -p "$NET/lan1/device/of_node" "$NET/lan5/device/of_node"
printf 'MT7530 Test Switch\n' > "$NET/lan1/device/of_node/model"
printf 'mediatek,mt7530\n' > "$NET/lan1/device/of_node/compatible"
printf 'mediatek,mt7531\n' > "$NET/lan5/device/of_node/compatible"
write_links_dsa
run_scene dsa

echo
echo "== phys_port_name only (no phys_switch_id)"
reset_scene
setup_common
mkport lan7 p7 '' mt7530
write_links_portname
run_scene portname

echo
echo "== empty fixture (no DSA attributes)"
reset_scene
setup_common
write_links_empty
run_scene empty
