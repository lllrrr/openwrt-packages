#!/bin/sh
# Unit tests for the `ethtool --module-info` text parser in ports.uc, run in a
# throwaway OpenWrt rootfs chroot.
#
# The fixtures are the text layouts produced by ethtool: a populated SFP
# module, a copper/unsupported port and partial output. This validates field
# mapping and fallbacks without requiring an SFP.
#
# Usage: tests/backend/transceiver/run.sh [rootfs-dir]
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

WORK=$(mktemp -d "$(dirname -- "$ROOTFS")/sm-transceiver.XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

R=$WORK/rootfs
cp -a "$ROOTFS" "$R"
rm -rf "$R/usr/share/ucode/switch-manager"
cp -a "$SRC/root/usr/share/ucode/switch-manager" "$R/usr/share/ucode/"
mkdir -p "$R/test" "$R/sys/class/net" "$R/tmp/switch-manager"
[ -e "$R/dev/null" ] || sudo mknod -m 666 "$R/dev/null" c 1 3

cat > "$R/test/transceiver.uc" <<'EOF'
import * as ports from 'switch-manager.ports';

let failures = 0;

function eq(label, got, want) {
	if (got != want) {
		print(sprintf('FAIL %s: got %J, want %J\n', label, got, want));
		failures++;
	}
}

// Captured layout for a populated SFP. Values include a colon, a space and a
// unit suffix so the label/value split is exercised.
const SFP = join('\n', [
	'        Identifier                                : 0x03 (SFP)',
	'        Extended identifier                       : 0x04 (GBIC/SFP defined by 2-wire interface ID)',
	'        Connector                                 : 0x07 (LC)',
	'        Transceiver codes                         : 0x00 0x00 0x00 0x01 0x20 0x40 0x0d 0x00',
	'        Encoding                                  : 0x03 (NRZ)',
	'        BR, Nominal                               : 10300MBd',
	'        Rate identifier                           : 0x00 (unspecified)',
	'        Length (SMF,km)                           : 10km',
	'        Length (OM3)                              : 300m',
	'        Laser wavelength                          : 1310nm',
	'        Vendor name                               : ACME: Networks',
	'        Vendor OUI                                : 00:00:00',
	'        Vendor PN                                 : SFP-1G-LX',
	'        Vendor rev                                : A',
	'        Vendor SN                                 : SN12345678',
	'        Date code                                 : 2024-07-25',
	'        Temperature                               : 35.2C',
	'        Voltage                                   : 3.3V',
	'        Current                                   : 7.0mA',
	'        TX power                                  : -2.1dBm',
	'        RX power                                  : -2.5dBm',
	''
]);

let a = ports.parse_module_info(SFP);
eq('sfp.present', a.present, true);
eq('sfp.identifier', a.identifier, '0x03 (SFP)');
eq('sfp.connector', a.connector, '0x07 (LC)');
eq('sfp.vendor', a.vendor, 'ACME: Networks');
eq('sfp.partNumber', a.partNumber, 'SFP-1G-LX');
eq('sfp.serial', a.serial, 'SN12345678');
eq('sfp.dateCode', a.dateCode, '2024-07-25');
eq('sfp.bitRate', a.bitRate, '10300MBd');
eq('sfp.distance', a.distance, '10km');
eq('sfp.temperature', a.temperature, '35.2C');
eq('sfp.voltage', a.voltage, '3.3V');
eq('sfp.current', a.current, '7.0mA');
eq('sfp.txPower', a.txPower, '-2.1dBm');
eq('sfp.rxPower', a.rxPower, '-2.5dBm');

// Distance fallback: SMF and 50um empty, OM3 populated.
const OM3 = join('\n', [
	'\tIdentifier\t:\t0x03 (SFP)',
	'\tLength (SMF)\t: ',
	'\tLength (50um)\t: ',
	'\tLength (50um,OM3)\t: 300m',
	''
]);
eq('om3.distance', ports.parse_module_info(OM3).distance, '300m');

// A request that reaches a copper port: ethtool reports an error string.
let copper = ports.parse_module_info('Cannot get module info: Operation not supported\n');
eq('copper.present', copper.present, false);
eq('copper.reason', copper.reason, 'module information unavailable');

// Newer ethtool wording for the same condition.
let netlink = ports.parse_module_info('netlink error: Operation not supported\n');
eq('netlink.present', netlink.present, false);
eq('netlink.reason', netlink.reason, 'module information unavailable');

// Empty and non-string input.
eq('empty.present', ports.parse_module_info('').present, false);
eq('null.present', ports.parse_module_info(null).present, false);

// Output with no Identifier line must not be presented as a module.
let partial = ports.parse_module_info('Temperature : 30C\nVoltage : 3.3V\n');
eq('partial.present', partial.present, false);
eq('partial.reason', partial.reason, 'no module information');

// Identifier alone is enough; every other field stays null rather than empty.
let bare = ports.parse_module_info('Identifier : 0x03 (SFP)\n');
eq('bare.present', bare.present, true);
eq('bare.connector', bare.connector, null);
eq('bare.temperature', bare.temperature, null);

if (failures > 0)
	exit(1);

print('transceiver parser: all assertions passed\n');
EOF

sudo chroot "$R" /usr/bin/env -i PATH=/sbin:/usr/sbin:/bin:/usr/bin \
	/usr/bin/ucode /test/transceiver.uc
