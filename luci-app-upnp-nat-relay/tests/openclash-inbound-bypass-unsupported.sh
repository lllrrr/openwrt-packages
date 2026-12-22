#!/bin/sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
PKG="$ROOT/package/luci-app-upnp-nat-relay"
RELAY="$PKG/root/usr/bin/upnp-nat-relay"
RPCD="$PKG/root/usr/libexec/rpcd/upnp_nat_relay"
UI_DIR="$PKG/htdocs/luci-static/resources/view/upnp-nat-relay"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

for function in \
	openclash_apply \
	openclash_sync_per_mapping \
	openclash_set_lan_ac_traffic_rule \
	openclash_generate_return_rule \
	openclash_generate_per_mapping_rules \
	openclash_setup \
	openclash_sync \
	openclash_generate_rule; do
	if grep -q "^${function}()" "$RELAY"; then
		echo "FAIL: legacy OpenClash write function remains: $function" >&2
		exit 1
	fi
done

mkdir -p "$TMP/bin"
cat > "$TMP/bin/uci" <<'EOF2'
#!/bin/sh
for _arg in "$@"; do
	case "$_arg" in
		add|set|delete|commit)
			printf '%s\n' "$*" >> "$UCI_MUTATIONS"
			exit 0
			;;
	esac
done
exit 1
EOF2
chmod +x "$TMP/bin/uci"
: > "$TMP/uci-mutations"

for flag in --setup-openclash --generate-openclash-rule --sync-openclash --restart-openclash --openclash-rule-cache; do
	if UCI_MUTATIONS="$TMP/uci-mutations" PATH="$TMP/bin:$PATH" "$RELAY" "$flag" > "$TMP/out.json" 2>/dev/null; then
		echo "FAIL: removed CLI flag still succeeds: $flag" >&2
		exit 1
	fi
done
[ ! -s "$TMP/uci-mutations" ] || { echo 'FAIL: removed CLI paths mutated UCI' >&2; cat "$TMP/uci-mutations" >&2; exit 1; }

sed "s|UPNP_NAT_RELAY_BIN=\"/usr/bin/upnp-nat-relay\"|UPNP_NAT_RELAY_BIN=\"$RELAY\"|" "$RPCD" > "$TMP/rpcd"
chmod +x "$TMP/rpcd"

"$TMP/rpcd" list > "$TMP/methods.json"
for method in proxy-compat remove-openclash-rule; do
	grep -q "\"$method\"" "$TMP/methods.json" || { echo "FAIL: rpcd list lost $method" >&2; exit 1; }
done
for method in setup-openclash generate-openclash-rule sync-openclash restart-openclash openclash-rule-cache; do
	if grep -q "\"$method\"" "$TMP/methods.json"; then
		echo "FAIL: rpcd list still exposes removed method: $method" >&2
		exit 1
	fi
	"$TMP/rpcd" call "$method" > "$TMP/rpc.json"
	grep -q '"error":"unknown_method"' "$TMP/rpc.json" || { echo "FAIL: rpcd accepted removed method $method: $(cat "$TMP/rpc.json")" >&2; exit 1; }
done

if grep -Eq "method: '(setup-openclash|generate-openclash-rule|sync-openclash|restart-openclash|openclash-rule-cache)'" "$UI_DIR"/*.js; then
	echo 'FAIL: LuCI still declares a removed OpenClash RPC' >&2
	exit 1
fi

if grep -Eq 'nft (add|delete) element inet fw4 localnetwork([[:space:]]|$)|openclash_(inject|remove)_localnetwork' "$RELAY"; then
	echo 'FAIL: relay still mutates OpenClash shared localnetwork without ownership' >&2
	exit 1
fi

echo 'PASS: legacy OpenClash write/sync paths are removed while read-only proxy compatibility and explicit cleanup remain'
