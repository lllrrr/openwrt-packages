#!/bin/sh
# Reliability assertions for the configuration rollback guard, run in a
# throwaway OpenWrt chroot:
#
#   1. An expired, never-confirmed change is recovered by the next apply:
#      the backup is restored, the old state is marked rolled_back, and the
#      new change is applied with a fresh token instead of returning busy.
#   2. The rollback watchdog waits for the configuration lock instead of
#      dropping the rollback when it cannot acquire it immediately.
#   3. The boot guard restores an unconfirmed change when the network file
#      still matches the applied copy, and removes the marker and copy.
#   4. The boot guard refuses to restore when the network file changed after
#      the apply, and still removes the marker and copy.
#   5. A marker whose backup path is outside /etc/switch-manager is discarded
#      without touching the network file.
#   6. With no marker at all, the boot guard leaves the network file alone.
#
# This validates backend logic only, against a synthetic DSA/sysfs fixture.
# It is not a substitute for testing on real hardware.
#
# Usage: tests/backend/reliability/run.sh [rootfs-dir]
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

WORK=$(mktemp -d "$(dirname -- "$ROOTFS")/sm-reliability.XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

R=$WORK/rootfs
cp -a "$ROOTFS" "$R"
rm -rf "$R/usr/share/ucode/switch-manager"
cp -a "$SRC/root/usr/share/ucode/switch-manager" "$R/usr/share/ucode/"
cp -a "$SRC/root/etc/." "$R/etc/"
mkdir -p "$R/test" "$R/test-bin" "$R/test-fixtures" "$R/sys/class/net" \
	"$R/etc/switch-manager" "$R/tmp/switch-manager"
[ -e "$R/dev/null" ] || sudo mknod -m 666 "$R/dev/null" c 1 3

# The backend runs a constant `ip -d -j link show`; serve a fixture instead.
cat > "$R/test-bin/ip" <<'EOF'
#!/bin/sh
cat /test-fixtures/links.json
EOF
chmod +x "$R/test-bin/ip"

cat > "$R/test-fixtures/links.json" <<'EOF'
[
	{ "ifindex": 1, "ifname": "lo", "flags": [ "LOOPBACK" ] },
	{ "ifindex": 2, "ifname": "br-lan", "flags": [ "BROADCAST", "UP" ],
	  "linkinfo": { "info_kind": "bridge", "info_data": { "vlan_filtering": 1, "stp_state": 1 } } },
	{ "ifindex": 3, "ifname": "lan1", "master": "br-lan", "flags": [ "BROADCAST", "UP" ] },
	{ "ifindex": 4, "ifname": "lan2", "master": "br-lan", "flags": [ "BROADCAST", "UP" ] }
]
EOF

mkport() {
	mkdir -p "$R/sys/class/net/$1/statistics" "$R/sys/class/net/$1/device"
	printf '01000000\n' > "$R/sys/class/net/$1/phys_switch_id"
	printf '%s\n' "$2" > "$R/sys/class/net/$1/phys_port_name"
	printf 'up\n' > "$R/sys/class/net/$1/operstate"
	printf '1\n' > "$R/sys/class/net/$1/carrier"
	printf '1000\n' > "$R/sys/class/net/$1/speed"
	printf 'full\n' > "$R/sys/class/net/$1/duplex"
	printf '1500\n' > "$R/sys/class/net/$1/mtu"
	printf '1\n' > "$R/sys/class/net/$1/statistics/rx_bytes"
}
mkport lan1 p1
mkport lan2 p2
mkdir -p "$R/sys/class/net/br-lan" "$R/sys/class/net/lo"

NETWORK_BASE="config interface 'loopback'
	option device 'lo'
	option proto 'static'

config device
	option name 'br-lan'
	option type 'bridge'
	list ports 'lan1'
	list ports 'lan2'
"

# One `list` value per line: multi-value `list` is a parse error in UCI.
printf '%s' "$NETWORK_BASE" > "$R/etc/config/network"
printf '%s' "$NETWORK_BASE" > "$R/etc/switch-manager/network.backup"

cat > "$R/test/reliability.uc" <<'EOF'
import * as fs from 'fs';
import * as config from 'switch-manager.config';

let now = int(clock()[0]);
let old_token = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

// Simulate a change applied in an earlier RPC call whose watchdog died.
fs.writefile('/tmp/switch-manager/state.json', sprintf('%J', {
	token: old_token,
	created: now - 200,
	expires: now - 100,
	confirmed: false,
	rolled_back: false,
	backup: '/etc/switch-manager/network.backup',
	action: 'port.state',
	name: 'lan1'
}));
fs.chmod('/tmp/switch-manager/state.json', 384);

// The expired change disabled lan1; the backup holds the pre-change file.
fs.writefile('/etc/config/network', fs.readfile('/etc/switch-manager/network.backup') +
	"\nconfig device\n\toption name 'lan1'\n\toption enabled '0'\n");

let result = config.apply({ action: 'port.state', device: 'lan1', enabled: false }, 30);
print(sprintf('apply result: %J\n', result));

let state = config.read_state();
print(sprintf('new state: token_changed=%s confirmed=%s rolled_back=%s action=%s\n',
	state != null && state.token != old_token,
	state != null ? state.confirmed : null,
	state != null ? state.rolled_back : null,
	state != null ? state.action : null));
print('token=' + (state != null ? state.token : 'none') + '\n');
print('network:\n' + fs.readfile('/etc/config/network'));
EOF

echo "== expired pending recovery"
OUT=$WORK/apply.out
sudo chroot "$R" /usr/bin/env -i PATH=/test-bin:/sbin:/usr/sbin:/bin:/usr/bin \
	/usr/bin/ucode /test/reliability.uc > "$OUT"

grep -q '"ok": true' "$OUT"
grep -q 'token_changed=true' "$OUT"
grep -q 'confirmed=false' "$OUT"
grep -q 'rolled_back=false' "$OUT"
# The new change is applied on top of the restored file.
grep -q "option enabled '0'" "$OUT"

TOKEN=$(sed -n 's/^token=//p' "$OUT")
[ -n "$TOKEN" ] && [ "$TOKEN" != none ]
sudo pkill -f "$TOKEN" 2>/dev/null || true

echo "   expired change restored, new apply accepted"

echo
echo "== watchdog waits for a held lock"
# The file differs from the backup; the watchdog must put the backup back.
printf '%s\toption mtu 1400\n' "$NETWORK_BASE" | sudo tee "$R/etc/config/network" >/dev/null
printf '%s' "$NETWORK_BASE" | sudo tee "$R/etc/switch-manager/network.backup" >/dev/null

TOKEN=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
sudo rm -f "$R/tmp/switch-manager/state.json"
cat > "$R/tmp/switch-manager/state.json" <<EOF
{ "token": "$TOKEN", "created": 0, "expires": 1, "confirmed": false, "rolled_back": false, "backup": "/etc/switch-manager/network.backup", "action": "port.state", "name": "lan1" }
EOF

rm -rf "$R/tmp/switch-manager/lock"
mkdir "$R/tmp/switch-manager/lock"
( sleep 3; rm -rf "$R/tmp/switch-manager/lock" ) &
RELEASER=$!
sudo chroot "$R" /usr/bin/env -i PATH=/test-bin:/sbin:/usr/sbin:/bin:/usr/bin \
	/usr/bin/ucode /usr/share/ucode/switch-manager/rollback.uc "$TOKEN"
wait "$RELEASER" 2>/dev/null || true

if sudo grep -q "mtu 1400" "$R/etc/config/network"; then
	echo "watchdog did not restore the backup after waiting for the lock" >&2
	exit 1
fi

STATE=$WORK/state.json
sudo cat "$R/tmp/switch-manager/state.json" > "$STATE"
grep -q '"rolled_back": true' "$STATE"
grep -q '"error": null' "$STATE"

echo "   watchdog waited for the lock and restored the backup"

boot_guard() {
	sudo chroot "$R" /usr/bin/env -i PATH=/test-bin:/sbin:/usr/sbin:/bin:/usr/bin \
		/usr/bin/ucode /usr/share/ucode/switch-manager/boot.uc
}

write_marker() {
	sudo tee "$R/etc/switch-manager/pending.json" >/dev/null <<EOF
{ "token": "$1", "created": 0, "expires": 1, "backup": "$2", "applied": "/etc/switch-manager/pending.network", "action": "port.state", "name": "lan1" }
EOF
}

echo
echo "== boot guard restores an unconfirmed change"
BOOT_APPLIED=$(printf '%s\toption mtu 1400\n' "$NETWORK_BASE")
printf '%s' "$NETWORK_BASE" | sudo tee "$R/etc/switch-manager/network.backup" >/dev/null
printf '%s' "$BOOT_APPLIED" | sudo tee "$R/etc/switch-manager/pending.network" >/dev/null
printf '%s' "$BOOT_APPLIED" | sudo tee "$R/etc/config/network" >/dev/null
write_marker cccccccccccccccccccccccccccccccc /etc/switch-manager/network.backup

boot_guard

sudo cmp -s "$R/etc/config/network" "$R/etc/switch-manager/network.backup" ||
	fail "boot guard did not restore the unconfirmed configuration"
sudo test -e "$R/etc/switch-manager/pending.json" &&
	fail "boot guard left the pending marker behind"
sudo test -e "$R/etc/switch-manager/pending.network" &&
	fail "boot guard left the applied copy behind"
[ "$(sudo stat -c %a "$R/etc/config/network")" = 600 ] ||
	fail "restored network file is not mode 0600"

echo "   unconfirmed change restored, marker and copy removed"

echo
echo "== boot guard keeps a file edited after the apply"
BOOT_EDITED=$(printf '%s\toption mtu 1300\n' "$NETWORK_BASE")
printf '%s' "$BOOT_EDITED" > "$WORK/edited.network"
printf '%s' "$BOOT_APPLIED" | sudo tee "$R/etc/switch-manager/pending.network" >/dev/null
printf '%s' "$BOOT_EDITED" | sudo tee "$R/etc/config/network" >/dev/null
write_marker dddddddddddddddddddddddddddddddd /etc/switch-manager/network.backup

boot_guard

sudo cmp -s "$R/etc/config/network" "$WORK/edited.network" ||
	fail "boot guard overwrote a configuration edited after the apply"
sudo test -e "$R/etc/switch-manager/pending.json" &&
	fail "boot guard left the pending marker behind after a mismatch"
sudo test -e "$R/etc/switch-manager/pending.network" &&
	fail "boot guard left the applied copy behind after a mismatch"

echo "   edited file preserved, marker and copy removed"

echo
echo "== boot guard ignores a backup path outside its directory"
BOOT_FOREIGN=$(printf '%s\toption mtu 1200\n' "$NETWORK_BASE")
printf '%s' "$BOOT_FOREIGN" > "$WORK/foreign.network"
printf '%s' "$BOOT_FOREIGN" | sudo tee "$R/etc/config/network" >/dev/null
printf '%s' "$BOOT_FOREIGN" | sudo tee "$R/etc/switch-manager/pending.network" >/dev/null
printf '%s' "$NETWORK_BASE" | sudo tee "$R/tmp/evil.network" >/dev/null
write_marker eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee /tmp/evil.network

boot_guard

sudo cmp -s "$R/etc/config/network" "$WORK/foreign.network" ||
	fail "boot guard restored from a backup outside /etc/switch-manager"
sudo test -e "$R/etc/switch-manager/pending.json" &&
	fail "boot guard kept a marker with an invalid backup path"

echo "   foreign backup ignored, marker removed"

echo
echo "== boot guard leaves the file alone without a marker"
BOOT_PLAIN=$(printf '%s\toption mtu 1200\n' "$NETWORK_BASE")
printf '%s' "$BOOT_PLAIN" > "$WORK/plain.network"
printf '%s' "$BOOT_PLAIN" | sudo tee "$R/etc/config/network" >/dev/null
sudo rm -f "$R/etc/switch-manager/pending.json" "$R/etc/switch-manager/pending.network"

boot_guard

sudo cmp -s "$R/etc/config/network" "$WORK/plain.network" ||
	fail "boot guard touched the network file without a marker"
sudo test -e "$R/etc/switch-manager/pending.json" &&
	fail "boot guard created a marker on a clean boot"

echo "   no marker, no change"

echo
echo "== init script runs the guard at boot"
sudo chroot "$R" /etc/init.d/switch-manager enable
[ -L "$R/etc/rc.d/S19switch-manager" ] ||
	fail "init script did not register as S19, before network (S20)"

printf '%s' "$BOOT_APPLIED" | sudo tee "$R/etc/config/network" >/dev/null
printf '%s' "$BOOT_APPLIED" | sudo tee "$R/etc/switch-manager/pending.network" >/dev/null
write_marker ffffffffffffffffffffffffffffffff /etc/switch-manager/network.backup

sudo chroot "$R" /etc/init.d/switch-manager boot

sudo cmp -s "$R/etc/config/network" "$R/etc/switch-manager/network.backup" ||
	fail "init script boot hook did not run the rollback guard"
sudo test -e "$R/etc/switch-manager/pending.json" &&
	fail "init script boot hook left the marker behind"

echo "   enabled as S19 and the boot hook restored the change"

echo
echo "== deleting backups and rollback snapshots"
# A symlink with a valid backup name must be ignored as a non-file and must
# never redirect the delete to its target.
printf 'do not delete\n' | sudo tee "$R/tmp/evil-target" >/dev/null
sudo ln -sfn /tmp/evil-target "$R/etc/switch-manager/network.manual-333"

cat > "$R/test/delete-backup.uc" <<'EOF'
import * as fs from 'fs';
import * as config from 'switch-manager.config';

const DIR = '/etc/switch-manager';
let failed = 0;

function check(cond, label) {
	if (cond) {
		print('ok ' + label + '\n');
	}
	else {
		print('FAIL ' + label + '\n');
		failed++;
	}
}

function exists(path) {
	return fs.lstat(path) != null;
}

for (let name in [ 'network.backup', 'network.manual-111', 'network.manual-222',
	'network.manual-999', 'pending.json', 'pending.network' ])
	fs.unlink(DIR + '/' + name);

fs.unlink('/tmp/switch-manager/state.json');
if (fs.lstat('/tmp/switch-manager/lock') != null)
	fs.rmdir('/tmp/switch-manager/lock');

fs.writefile(DIR + '/network.backup', 'automatic backup\n');
fs.writefile(DIR + '/network.manual-111', 'manual 111\n');
fs.writefile(DIR + '/network.manual-222', 'manual 222\n');

let result = config.delete_backup('../network.backup');
check(result.ok === false && result.code === 'config.invalid_backup', 'path traversal rejected');

result = config.delete_backup('/etc/switch-manager/network.backup');
check(result.ok === false && result.code === 'config.invalid_backup', 'absolute path rejected');

result = config.delete_backup('network.manual-abc');
check(result.ok === false && result.code === 'config.invalid_backup', 'bad suffix rejected');

result = config.delete_backup('network.manual-999');
check(result.ok === false && result.code === 'config.backup_missing', 'missing backup reported');

result = config.delete_backup('network.manual-333');
check(result.ok === false && result.code === 'config.backup_missing', 'symlink rejected as non-file');
check(fs.readfile('/tmp/evil-target') == 'do not delete\n', 'symlink target preserved');

// A held configuration lock refuses deletion without touching any file.
fs.mkdir('/tmp/switch-manager/lock');
result = config.delete_backup('network.manual-111');
check(result.ok === false && result.code === 'config.busy', 'busy lock reported');
check(exists(DIR + '/network.manual-111'), 'busy lock left the file in place');
fs.rmdir('/tmp/switch-manager/lock');

let list = config.list_backups();
check(length(list.backups) == 3, 'three valid backups listed initially');

result = config.delete_backup('network.manual-111');
check(result.ok === true && result.name == 'network.manual-111', 'manual backup deleted');
check(!exists(DIR + '/network.manual-111'), 'manual backup file removed');
check(exists(DIR + '/network.backup') && exists(DIR + '/network.manual-222'),
	'other backups preserved');

list = config.list_backups();
check(length(list.backups) == 2, 'deleted backup no longer listed');

// The automatic rollback snapshot is protected while a change is pending.
fs.writefile('/tmp/switch-manager/state.json', sprintf('%J', {
	token: '11111111111111111111111111111111',
	created: 0,
	expires: int(clock()[0]) + 1000,
	confirmed: false,
	rolled_back: false,
	backup: '/etc/switch-manager/network.backup',
	action: 'port.state',
	name: 'lan1'
}));
result = config.delete_backup('network.backup');
check(result.ok === false && result.code == 'config.backup_in_use',
	'pending state protects the rollback snapshot');
check(exists(DIR + '/network.backup'), 'rollback snapshot kept while pending');
fs.unlink('/tmp/switch-manager/state.json');

// The persistent boot-guard marker also protects it even without /tmp state.
fs.writefile(DIR + '/pending.json', '{}');
result = config.delete_backup('network.backup');
check(result.ok === false && result.code == 'config.backup_in_use',
	'boot guard marker protects the rollback snapshot');
check(exists(DIR + '/network.backup'), 'rollback snapshot kept with marker');
fs.unlink(DIR + '/pending.json');

result = config.delete_backup('network.backup');
check(result.ok === true && result.name == 'network.backup',
	'rollback snapshot deleted when idle');
check(!exists(DIR + '/network.backup'), 'rollback snapshot file removed');

result = config.delete_backup('network.manual-222');
check(result.ok === true, 'last manual backup deleted');
check(length(config.list_backups().backups) == 0, 'backup list empty after deletes');

if (failed > 0)
	exit(1);
EOF

sudo chroot "$R" /usr/bin/env -i PATH=/test-bin:/sbin:/usr/sbin:/bin:/usr/bin \
	/usr/bin/ucode /test/delete-backup.uc > "$WORK/delete-backup.out" ||
	fail "delete backup assertions failed: $(cat "$WORK/delete-backup.out")"

sudo test -f "$R/tmp/evil-target" ||
	fail "deleting a backed-up symlink name removed its target"

echo "   names validated, pending snapshots protected, manual and idle snapshots deleted"

echo
echo "all reliability assertions passed"
