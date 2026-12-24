#!/bin/sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
PKG="$ROOT/package/luci-app-upnp-nat-relay"
INIT="$PKG/root/etc/init.d/upnp_nat_relay"
RELAY="$PKG/root/usr/bin/upnp-nat-relay"
MAKEFILE="$PKG/Makefile"
UI_DIR="$PKG/htdocs/luci-static/resources/view/upnp-nat-relay"
SETTINGS="$UI_DIR/settings.js"
WIZARD="$UI_DIR/wizard.js"
DIAGNOSTICS="$UI_DIR/diagnostics.js"
ACL="$PKG/root/usr/share/rpcd/acl.d/luci-app-upnp-nat-relay.json"
MENU="$PKG/root/usr/share/luci/menu.d/luci-app-upnp-nat-relay.json"
CONFIG="$PKG/root/etc/config/upnp_nat_relay"

if grep -q 'procd_set_param file /etc/config/upnp_nat_relay' "$INIT"; then
	echo 'FAIL: relay UCI file watch can restart the process during a hot config update' >&2
	exit 1
fi

if grep -q 'cfg_openclash_auto_restart.*=.*1' "$RELAY"; then
	echo 'FAIL: legacy auto restart can still invoke an OpenClash restart' >&2
	exit 1
fi

for opt in openclash_auto_restart openclash_mode openclash_return_strategy openclash_backup openclash_rule_remark openclash_sync_interval; do
	if ! grep -q "$opt" "$MAKEFILE"; then
		echo "FAIL: package upgrade does not migrate the deprecated option: $opt" >&2
		exit 1
	fi
	if grep -q "^[[:space:]]*list ${opt}\|^[[:space:]]*option ${opt}" "$CONFIG"; then
		echo "FAIL: default config still ships deprecated option: $opt" >&2
		exit 1
	fi
done

if [ -e "$UI_DIR/openclash.js" ]; then
	echo 'FAIL: obsolete independent OpenClash LuCI page remains' >&2
	exit 1
fi

if grep -q 'openclash' "$MENU"; then
	echo 'FAIL: menu still exposes an OpenClash-specific route' >&2
	exit 1
fi

for obsolete in '_sync_oc_now' '_generate_rule' '_write_oc' 'openclash_return_strategy' 'openclash_rule_remark' 'openclash_backup' 'openclash_sync_interval' 'callSetupOpenclash' 'openclash_mode'; do
	if grep -rq "$obsolete" "$UI_DIR"; then
		echo "FAIL: obsolete OpenClash write control remains in LuCI: $obsolete" >&2
		exit 1
	fi
done

for obsolete_label in 'Sync OpenClash Now' 'Generate RETURN Rule' 'Write OpenClash Rule' 'Restart OpenClash manually to apply' 'Remove OpenClash Rules'; do
	if grep -rq "$obsolete_label" "$UI_DIR"; then
		echo "FAIL: LuCI still exposes an obsolete OpenClash action: $obsolete_label" >&2
		exit 1
	fi
done

grep -q "method: 'proxy-compat'" "$SETTINGS" || { echo 'FAIL: Settings does not read the proxy compatibility RPC' >&2; exit 1; }
grep -q "method: 'remove-openclash-rule'" "$SETTINGS" || { echo 'FAIL: Settings lost the legacy cleanup RPC' >&2; exit 1; }
grep -q 'ubr-proxy-compat-status' "$SETTINGS" || { echo 'FAIL: Settings has no proxy compatibility status card' >&2; exit 1; }
grep -q 'insertBefore(widget.node, field.firstChild)' "$SETTINGS" || { echo 'FAIL: proxy compatibility card must render above its description' >&2; exit 1; }
grep -q 'Proxy compatibility' "$SETTINGS" || { echo 'FAIL: Settings has no proxy compatibility section' >&2; exit 1; }
grep -q 'proxy-compat' "$ACL" || { echo 'FAIL: ACL does not allow proxy-compat' >&2; exit 1; }
grep -q 'do_proxy_compat' "$RELAY" || { echo 'FAIL: backend proxy compatibility probe is missing' >&2; exit 1; }

if grep -q 'openclash_restart_service' "$RELAY"; then
	echo 'FAIL: relay still has an OpenClash restart path' >&2
	exit 1
fi

if grep -q 'openclash' "$WIZARD"; then
	echo 'FAIL: wizard still has an OpenClash-specific step' >&2
	exit 1
fi

if grep -q 'openclash' "$DIAGNOSTICS"; then
	echo 'FAIL: diagnostics still has an OpenClash-specific control' >&2
	exit 1
fi

echo 'PASS: UPnP hot apply contract and proxy compatibility cleanup'
