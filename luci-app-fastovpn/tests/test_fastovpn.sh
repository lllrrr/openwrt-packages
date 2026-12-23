#!/usr/bin/env bash
# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only
# End-to-end local test suite for luci-app-fastovpn
# Uses real openssl for ECDSA PKI & CRL verification, plus isolated temp mocks for uci/ubus/jshn.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RPCD_ORIG="$REPO_DIR/root/usr/libexec/rpcd/fastovpn"
FOVPN_PY="$(python3 -c 'import sys; print(sys.executable)')"
export FOVPN_PY

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin" "$TMP/etc/config" "$TMP/etc/fastovpn" "$TMP/libubox" "$TMP/var/run"

export FOVPN_TMP="$TMP"
export FOVPN_LIB_DIR="$REPO_DIR/root/usr/libexec/fastovpn"
export FOVPN_DIR="$TMP/etc/fastovpn"
export FOVPN_PKI_DIR="$TMP/etc/fastovpn/pki"
export FOVPN_CCD_DIR="$TMP/etc/fastovpn/ccd"
export FOVPN_LOG_FILE="$TMP/fastovpn.log"
export FOVPN_STATE_FILE="$TMP/fastovpn.state"
export FOVPN_STATUS_FILE="$TMP/fastovpn.status"
export FOVPN_MGMT_SOCK="$TMP/var/run/fastovpn.sock"
export FOVPN_INIT="$TMP/bin/fastovpn_init"
export MOCK_LOG="$TMP/mock_actions.log"
export UCI_DB="$TMP/uci_db.json"
: > "$MOCK_LOG"

# Redirect system paths in rpcd copy
sed -e "s|/usr/share/libubox/jshn.sh|$TMP/libubox/jshn.sh|g" \
    -e "s|/etc/config/fastovpn|$TMP/etc/config/fastovpn|g" \
    -e "s|/etc/init.d/firewall|$TMP/bin/fw_reload|g" \
    -e "s|/etc/init.d/dropbear|$TMP/bin/db_restart|g" \
    -e "s|/etc/init.d/fastovpn|$TMP/bin/fastovpn_init|g" \
    "$RPCD_ORIG" > "$TMP/fastovpn"
chmod +x "$TMP/fastovpn"

for mock in fastovpn_init fw_reload db_restart fw4; do
	cat > "$TMP/bin/$mock" <<-EOF
	#!/bin/sh
	echo "$mock \$@" >> "\$MOCK_LOG"
	exit 0
	EOF
	chmod +x "$TMP/bin/$mock"
done

# Python-backed UCI mock supporting sections, lists, anonymous @zone[0]
cat > "$TMP/bin/uci" <<'EOF'
#!/usr/bin/env bash
exec "$FOVPN_PY" "$FOVPN_TMP/uci_mock.py" "$@"
EOF
chmod +x "$TMP/bin/uci"

cat > "$TMP/uci_mock.py" <<'PY'
import json, os, sys

db_path = os.environ["UCI_DB"]
def load():
    if not os.path.exists(db_path):
        return {
            "firewall": {
                "__order__": ["zone0"],
                "zone0": {"__type__": "zone", "name": "lan", "network": ["lan"]},
            },
            "network": {
                "__order__": ["lan"],
                "lan": {"__type__": "interface", "ipaddr": "192.168.10.1", "netmask": "255.255.255.0"},
            },
            "dropbear": {
                "__order__": ["cfg014dd4"],
                "cfg014dd4": {"__type__": "dropbear", "Port": "22", "DirectInterface": "lan"},
            },
            "ddns": {
                "__order__": ["myddns"],
                "myddns": {"__type__": "service", "lookup_host": "vpn.example.com"},
            },
            "fastovpn": {
                "__order__": ["global"],
                "global": {"__type__": "fastovpn", "version": "1", "log_max_lines": "500", "log_monitor": "1"},
            },
        }
    with open(db_path) as f:
        return json.load(f)

def save(db):
    with open(db_path, "w") as f:
        json.dump(db, f)

args = sys.argv[1:]
quiet = False
if args and args[0] == "-q":
    quiet = True
    args = args[1:]

if not args:
    sys.exit(1)

cmd = args[0]
db = load()

def resolve_sec(pkg, sec):
    p = db.get(pkg, {})
    if sec.startswith("@") and "[" in sec and sec.endswith("]"):
        t = sec[1:sec.index("[")]
        idx = int(sec[sec.index("[")+1:-1])
        matches = [k for k in p.get("__order__", []) if p.get(k, {}).get("__type__") == t]
        if idx < len(matches):
            return matches[idx]
        return None
    return sec

def fmt_val(v):
    if isinstance(v, list):
        return " ".join(str(x) for x in v)
    return str(v)

if cmd == "commit":
    save(db)
    sys.exit(0)
elif cmd == "get":
    parts = args[1].split(".")
    pkg, sec = parts[0], resolve_sec(parts[0], parts[1])
    if sec is None or sec not in db.get(pkg, {}):
        sys.exit(1)
    s = db[pkg][sec]
    if len(parts) == 2:
        print(s["__type__"])
    else:
        opt = parts[2]
        if opt not in s:
            sys.exit(1)
        print(fmt_val(s[opt]))
elif cmd == "set":
    spec = args[1]
    lhs, rhs = spec.split("=", 1)
    parts = lhs.split(".")
    pkg = parts[0]
    db.setdefault(pkg, {"__order__": []})
    sec = resolve_sec(pkg, parts[1]) or parts[1]
    if len(parts) == 2:
        if sec not in db[pkg]:
            db[pkg]["__order__"].append(sec)
        db[pkg].setdefault(sec, {})["__type__"] = rhs
    else:
        if sec not in db[pkg]:
            db[pkg]["__order__"].append(sec)
            db[pkg][sec] = {"__type__": "section"}
        db[pkg][sec][parts[2]] = rhs
    save(db)
elif cmd == "add_list":
    lhs, rhs = args[1].split("=", 1)
    parts = lhs.split(".")
    pkg = parts[0]
    sec = resolve_sec(pkg, parts[1])
    s = db[pkg][sec]
    opt = parts[2]
    cur = s.get(opt, [])
    if not isinstance(cur, list):
        cur = [cur]
    cur.append(rhs)
    s[opt] = cur
    save(db)
elif cmd == "del_list":
    lhs, rhs = args[1].split("=", 1)
    parts = lhs.split(".")
    pkg = parts[0]
    sec = resolve_sec(pkg, parts[1])
    if sec and sec in db.get(pkg, {}):
        s = db[pkg][sec]
        opt = parts[2]
        if opt in s and isinstance(s[opt], list):
            s[opt] = [x for x in s[opt] if x != rhs]
            save(db)
elif cmd == "delete":
    parts = args[1].split(".")
    pkg = parts[0]
    if pkg in db:
        sec = resolve_sec(pkg, parts[1])
        if sec and sec in db[pkg]:
            if len(parts) == 2:
                del db[pkg][sec]
                db[pkg]["__order__"] = [x for x in db[pkg]["__order__"] if x != sec]
            else:
                db[pkg][sec].pop(parts[2], None)
            save(db)
elif cmd == "show":
    pkg = args[1]
    p = db.get(pkg, {})
    for sec in p.get("__order__", []):
        s = p[sec]
        print(f"{pkg}.{sec}={s['__type__']}")
        for k, v in s.items():
            if k == "__type__":
                continue
            if isinstance(v, list):
                joined = " ".join(f"'{x}'" for x in v)
                print(f"{pkg}.{sec}.{k}={joined}")
            else:
                print(f"{pkg}.{sec}.{k}='{v}'")
PY

# Python-backed jshn.sh mock (handles multiline PEM strings cleanly)
cat > "$TMP/libubox/jshn.sh" <<'EOF'
_JSHN_PY="$FOVPN_TMP/jshn_helper.py"
_JSHN_FILE="$FOVPN_TMP/jshn_state.json"

json_init() { "$FOVPN_PY" "$_JSHN_PY" init "$_JSHN_FILE"; }
json_load() { printf '%s' "$1" | "$FOVPN_PY" "$_JSHN_PY" load "$_JSHN_FILE"; }
json_add_object() { "$FOVPN_PY" "$_JSHN_PY" add_object "$_JSHN_FILE" "${1:-}"; }
json_close_object() { "$FOVPN_PY" "$_JSHN_PY" close_object "$_JSHN_FILE"; }
json_add_array() { "$FOVPN_PY" "$_JSHN_PY" add_array "$_JSHN_FILE" "${1:-}"; }
json_close_array() { "$FOVPN_PY" "$_JSHN_PY" close_array "$_JSHN_FILE"; }
json_add_string() { printf '%s' "${2:-}" | "$FOVPN_PY" "$_JSHN_PY" add_string "$_JSHN_FILE" "${1:-}"; }
json_add_int() { "$FOVPN_PY" "$_JSHN_PY" add_int "$_JSHN_FILE" "${1:-}" "${2:-0}"; }
json_add_boolean() { "$FOVPN_PY" "$_JSHN_PY" add_bool "$_JSHN_FILE" "${1:-}" "${2:-0}"; }
json_dump() { "$FOVPN_PY" "$_JSHN_PY" dump "$_JSHN_FILE"; }
json_select() { "$FOVPN_PY" "$_JSHN_PY" select "$_JSHN_FILE" "${1:-}"; }
json_is_a() { "$FOVPN_PY" "$_JSHN_PY" is_a "$_JSHN_FILE" "${1:-}" "${2:-}"; }
json_get_type() {
	local _var="$1" _key="$2" _out
	_out="$("$FOVPN_PY" "$_JSHN_PY" get_type "$_JSHN_FILE" "$_key")" || return 1
	eval "$_var=\"\$_out\""
}
json_get_var() {
	local _var="$1" _key="$2" _out
	_out="$("$FOVPN_PY" "$_JSHN_PY" get_var "$_JSHN_FILE" "$_key")" || { printf -v "$_var" '' 2>/dev/null || eval "$_var=''"; return 1; }
	eval "$_var=\$("$FOVPN_PY" "$_JSHN_PY" get_var "$_JSHN_FILE" "$_key" --shquote)"
}
EOF

# Note: POSIX sh fallback for json_add_string expects key=$1 and value=$2, fix wrapper to read from $2 safely
cat > "$TMP/libubox/jshn.sh" <<'EOF'
_JSHN_PY="$FOVPN_TMP/jshn_helper.py"
_JSHN_FILE="$FOVPN_TMP/jshn_state.json"

json_init() { "$FOVPN_PY" "$_JSHN_PY" init "$_JSHN_FILE"; }
json_load() { printf '%s' "$1" | "$FOVPN_PY" "$_JSHN_PY" load "$_JSHN_FILE"; }
json_add_object() { "$FOVPN_PY" "$_JSHN_PY" add_object "$_JSHN_FILE" "${1:-}"; }
json_close_object() { "$FOVPN_PY" "$_JSHN_PY" close_object "$_JSHN_FILE"; }
json_add_array() { "$FOVPN_PY" "$_JSHN_PY" add_array "$_JSHN_FILE" "${1:-}"; }
json_close_array() { "$FOVPN_PY" "$_JSHN_PY" close_array "$_JSHN_FILE"; }
json_add_string() { printf '%s' "${2:-}" | "$FOVPN_PY" "$_JSHN_PY" add_string_stdin "$_JSHN_FILE" "${1:-}"; }
json_add_int() { "$FOVPN_PY" "$_JSHN_PY" add_int "$_JSHN_FILE" "${1:-}" "${2:-0}"; }
json_add_boolean() { "$FOVPN_PY" "$_JSHN_PY" add_bool "$_JSHN_FILE" "${1:-}" "${2:-0}"; }
json_dump() { "$FOVPN_PY" "$_JSHN_PY" dump "$_JSHN_FILE"; }
json_select() { "$FOVPN_PY" "$_JSHN_PY" select "$_JSHN_FILE" "${1:-}"; }
json_is_a() { "$FOVPN_PY" "$_JSHN_PY" is_a "$_JSHN_FILE" "${1:-}" "${2:-}"; }
json_get_type() {
	local _var="$1" _key="$2" _out
	_out="$("$FOVPN_PY" "$_JSHN_PY" get_type "$_JSHN_FILE" "$_key")" || return 1
	eval "$_var=\$_out"
}
json_get_var() {
	local _var="$1" _key="$2" _q
	_q="$("$FOVPN_PY" "$_JSHN_PY" get_var_quoted "$_JSHN_FILE" "$_key")" || { eval "$_var=''"; return 1; }
	eval "$_var=$_q"
}
EOF

cat > "$TMP/jshn_helper.py" <<'PY'
import json, os, shlex, sys

op = sys.argv[1]
path = sys.argv[2]

def load_state():
    if not os.path.exists(path):
        return {"root": {}, "stack": []}
    with open(path) as f:
        return json.load(f)

def save_state(st):
    with open(path, "w") as f:
        json.dump(st, f)

def cur_node(st):
    n = st["root"]
    for step in st["stack"]:
        n = n[step]
    return n

if op == "init":
    save_state({"root": {}, "stack": []})
elif op == "load":
    data = json.loads(sys.stdin.read() or "{}")
    save_state({"root": data, "stack": []})
elif op == "add_object":
    key = sys.argv[3]
    st = load_state(); node = cur_node(st)
    if isinstance(node, list):
        node.append({}); st["stack"].append(len(node) - 1)
    else:
        node[key] = {}; st["stack"].append(key)
    save_state(st)
elif op == "add_array":
    key = sys.argv[3]
    st = load_state(); node = cur_node(st)
    if isinstance(node, list):
        node.append([]); st["stack"].append(len(node) - 1)
    else:
        node[key] = []; st["stack"].append(key)
    save_state(st)
elif op in ("close_object", "close_array"):
    st = load_state()
    if st["stack"]: st["stack"].pop()
    save_state(st)
elif op == "add_string_stdin":
    key = sys.argv[3]; val = sys.stdin.read()
    st = load_state(); node = cur_node(st)
    if isinstance(node, list): node.append(val)
    else: node[key] = val
    save_state(st)
elif op == "add_int":
    key, val = sys.argv[3], int(sys.argv[4])
    st = load_state(); node = cur_node(st)
    if isinstance(node, list): node.append(val)
    else: node[key] = val
    save_state(st)
elif op == "add_bool":
    key, val = sys.argv[3], sys.argv[4] in ("1", "true", "True")
    st = load_state(); node = cur_node(st)
    if isinstance(node, list): node.append(val)
    else: node[key] = val
    save_state(st)
elif op == "dump":
    print(json.dumps(load_state()["root"]))
elif op == "select":
    key = sys.argv[3]
    st = load_state()
    if key == "..":
        if st["stack"]: st["stack"].pop()
    else:
        node = cur_node(st)
        if isinstance(node, list):
            st["stack"].append(int(key) - 1)
        else:
            st["stack"].append(key)
    save_state(st)
elif op == "is_a":
    key, typ = sys.argv[3], sys.argv[4]
    node = cur_node(load_state())
    if not isinstance(node, dict) or key not in node: sys.exit(1)
    v = node[key]
    ok = (typ == "array" and isinstance(v, list)) or (typ == "object" and isinstance(v, dict)) or (typ == "string" and isinstance(v, str))
    sys.exit(0 if ok else 1)
elif op == "get_type":
    key = sys.argv[3]
    node = cur_node(load_state())
    if isinstance(node, list):
        idx = int(key) - 1
        if idx < 0 or idx >= len(node): sys.exit(1)
        v = node[idx]
    elif isinstance(node, dict) and key in node:
        v = node[key]
    else:
        sys.exit(1)
    if isinstance(v, bool): print("boolean")
    elif isinstance(v, int): print("int")
    elif isinstance(v, list): print("array")
    elif isinstance(v, dict): print("object")
    else: print("string")
elif op == "get_var_quoted":
    key = sys.argv[3]
    node = cur_node(load_state())
    if isinstance(node, list):
        idx = int(key) - 1
        if idx < 0 or idx >= len(node): sys.exit(1)
        v = node[idx]
    elif isinstance(node, dict) and key in node:
        v = node[key]
    else:
        sys.exit(1)
    if isinstance(v, bool):
        out = "1" if v else "0"
    elif v is None:
        out = ""
    else:
        out = str(v)
    print(shlex.quote(out))
PY

export PATH="$TMP/bin:$PATH"

call_rpc() {
	local method="$1" payload="${2:-}"
	[ -n "$payload" ] || payload='{}'
	printf '%s' "$payload" | "$TMP/fastovpn" call "$method"
}

pass() { echo "  [PASS] $1"; }
fail() { echo "  [FAIL] $1" >&2; exit 1; }

echo "==> 1. rpcd list & initial overview"
LIST="$( "$TMP/fastovpn" list )"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert "init_server" in d and "import_client" in d and "apply_return_code" in d' <<< "$LIST"
pass "rpcd list JSON valid"

OV="$(call_rpc get_overview)"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["health"]["role"]=="none" and d["server"]["port"]==1194 and d["server"]["proto"]=="tcp" and d["health"]["dropbear_direct_lan"] is True' <<< "$OV"
pass "initial overview defaults (tcp/1194, Dropbear DirectInterface detected)"

echo "==> 2. init_server (TCP 1194, ECDSA P-256 PKI + tls-crypt + CRL)"
INIT_RES="$(call_rpc init_server '{"iface":"ovpn0","proto":"tcp","port":1194,"tunnel_cidr":"10.77.77.0/24","endpoint_host":"vpn.example.com","lan_subnets":["192.168.10.0/24"],"auto_snat":1,"client_to_client":1,"keepalive_interval":10,"keepalive_timeout":60,"dns_servers":["1.1.1.1"],"regenerate_pki":0}')"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is True and d["tunnel_ip"]=="10.77.77.1" and d["port"]==1194 and d["proto"]=="tcp" and len(d["ca_fingerprint"])==64, d' <<< "$INIT_RES"
openssl verify -CAfile "$FOVPN_PKI_DIR/ca.crt" "$FOVPN_PKI_DIR/server.crt" >/dev/null
grep -q '^proto tcp-server$' "$FOVPN_DIR/server.conf"
grep -q '^dh none$' "$FOVPN_DIR/server.conf"
grep -q '^ccd-exclusive$' "$FOVPN_DIR/server.conf"
grep -q '^crl-verify ' "$FOVPN_DIR/server.conf"
grep -q '^tcp-nodelay$' "$FOVPN_DIR/server.conf"
grep -q 'BEGIN OpenVPN Static key V1' "$FOVPN_PKI_DIR/tls-crypt.key"
[ "$(uci -q get firewall.fastovpn_in_ovpn0.proto)" = "tcp" ] || fail "WAN rule proto != tcp"
[ "$(uci -q get firewall.fastovpn_in_ovpn0.dest_port)" = "1194" ] || fail "WAN rule port != 1194"
[ "$(uci -q get network.ovpn0.proto)" = "none" ] || fail "network.ovpn0 proto != none"
[ "$(uci -q get firewall.@zone[0].network)" = "lan ovpn0" ] || fail "ovpn0 not added to lan zone network"
[ "$(uci -q get firewall.@zone[0].device)" = "ovpn0" ] || fail "ovpn0 not added to lan zone device"
pass "init_server PKI, server.conf, network & firewall verified"

echo "==> 3. add_peer (router + mobile) & double-write route/iroute"
R_RES="$(call_rpc add_peer '{"name":"Office-Router","type":"router","lan_subnets":["192.168.20.0/24"]}')"
R_ID="$(python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is True and d["tunnel_ip"]=="10.77.77.2", d; print(d["id"])' <<< "$R_RES")"
openssl verify -CAfile "$FOVPN_PKI_DIR/ca.crt" "$FOVPN_PKI_DIR/peers/$R_ID/client.crt" >/dev/null
grep -q '^ifconfig-push 10.77.77.2 255.255.255.0$' "$FOVPN_CCD_DIR/$R_ID"
grep -q '^iroute 192.168.20.0 255.255.255.0$' "$FOVPN_CCD_DIR/$R_ID"
grep -q '^route 192.168.20.0 255.255.255.0$' "$FOVPN_DIR/server.conf"
[ "$(uci -q get firewall.fastovpn_snat_ovpn0_1.dest_ip)" = "192.168.20.0/24" ] || fail "SNAT dest_ip mismatch"
[ "$(uci -q get firewall.fastovpn_snat_ovpn0_1.snat_ip)" = "10.77.77.1" ] || fail "SNAT snat_ip mismatch"
pass "router peer cert, CCD iroute, server.conf route & SNAT verified"

# CIDR overlap rejection
DUP_RES="$(call_rpc add_peer '{"name":"Bad-Router","type":"router","lan_subnets":["192.168.20.128/25"]}')"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is False and "overlap" in d["error"], d' <<< "$DUP_RES"
pass "overlapping router LAN subnet rejected"

M_RES="$(call_rpc add_peer '{"name":"iPhone","type":"mobile","full_tunnel":1}')"
M_ID="$(python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is True and d["tunnel_ip"]=="10.77.77.3", d; print(d["id"])' <<< "$M_RES")"
! grep -q 'redirect-gateway' "$FOVPN_CCD_DIR/$M_ID" || fail "CCD should not duplicate redirect-gateway"
grep -q 'push "dhcp-option DNS 1.1.1.1"' "$FOVPN_CCD_DIR/$M_ID"
pass "mobile full-tunnel peer & DNS push (no duplicate redirect-gateway) verified"

echo "==> 4. export_peer (.ovpn inline) & api.js parser check"
EXP_R="$(call_rpc export_peer "{\"id\":\"$R_ID\"}")"
export EXP_R
node - <<'JS'
const exp = JSON.parse(process.env.EXP_R);
if (!exp.ok) throw new Error('export failed');
if (!exp.ovpn.includes('route-nopull')) throw new Error('router ovpn missing route-nopull');
if (!exp.ovpn.includes('route 192.168.10.0 255.255.255.0')) throw new Error('router ovpn missing server LAN route');
for (const tag of ['ca', 'cert', 'key', 'tls-crypt']) {
  if (!exp.ovpn.includes(`<${tag}>`) || !exp.ovpn.includes(`</${tag}>`))
    throw new Error(`missing <${tag}> block`);
}
JS
EXP_M="$(call_rpc export_peer "{\"id\":\"$M_ID\"}")"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] and "redirect-gateway def1" in d["ovpn"] and "dhcp-option DNS 1.1.1.1" in d["ovpn"]' <<< "$EXP_M"
call_rpc update_peer "{\"id\":\"$M_ID\",\"full_tunnel\":2}" >/dev/null
EXP_M2="$(call_rpc export_peer "{\"id\":\"$M_ID\"}")"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); o=d["ovpn"]; assert d["ok"] and d["payload"]["full_tunnel"]==2 and "route-nopull" in o and "route 192.168.10.0 255.255.255.0" in o and "192.168.20.0" not in o and "redirect-gateway" not in o, o' <<< "$EXP_M2"
OV_M2="$(call_rpc get_overview)"
python3 -c "import json,sys; d=json.loads(sys.stdin.read()); p=[x for x in d['peers'] if x['id']=='$M_ID'][0]; assert p['full_tunnel']==2, p" <<< "$OV_M2"
call_rpc update_peer "{\"id\":\"$M_ID\",\"full_tunnel\":1}" >/dev/null
pass "export_peer router, mobile full tunnel, and server-LAN-only mode verified"

echo "==> 5. set_peer_enabled (block/restore), wipe_peer_key, regen_peer_key & CRL revocation"
call_rpc set_peer_enabled "{\"id\":\"$R_ID\",\"enabled\":0}" >/dev/null
grep -qx 'disable' "$FOVPN_CCD_DIR/$R_ID" || fail "CCD disable not written"
! grep -q '^route 192.168.20.0 255.255.255.0$' "$FOVPN_DIR/server.conf" || fail "route not removed on disable"
[ -z "$(uci -q get firewall.fastovpn_snat_ovpn0_1.dest_ip || true)" ] || fail "SNAT not removed on disable"

call_rpc set_peer_enabled "{\"id\":\"$R_ID\",\"enabled\":1}" >/dev/null
grep -q '^iroute 192.168.20.0 255.255.255.0$' "$FOVPN_CCD_DIR/$R_ID" || fail "CCD iroute not restored"
grep -q '^route 192.168.20.0 255.255.255.0$' "$FOVPN_DIR/server.conf" || fail "route not restored"
pass "peer block/allow CCD & route/SNAT sync verified"

call_rpc wipe_peer_key "{\"id\":\"$M_ID\"}" >/dev/null
[ ! -f "$FOVPN_PKI_DIR/peers/$M_ID/client.key" ] || fail "client.key not wiped"
WIPE_EXP="$(call_rpc export_peer "{\"id\":\"$M_ID\"}")"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is False' <<< "$WIPE_EXP"
pass "wipe_peer_key blocks export cleanly"

OLD_SERIAL="$(openssl x509 -in "$FOVPN_PKI_DIR/peers/$M_ID/client.crt" -noout -serial)"
cp "$FOVPN_PKI_DIR/peers/$M_ID/client.crt" "$TMP/old_mobile.crt"
call_rpc regen_peer_key "{\"id\":\"$M_ID\"}" >/dev/null
[ -s "$FOVPN_PKI_DIR/peers/$M_ID/client.key" ] || fail "client.key not regenerated"
if openssl verify -CAfile "$FOVPN_PKI_DIR/ca.crt" -CRLfile "$FOVPN_PKI_DIR/crl.pem" -crl_check "$TMP/old_mobile.crt" >/dev/null 2>&1; then
	fail "old cert should be revoked in CRL after regen"
fi
openssl verify -CAfile "$FOVPN_PKI_DIR/ca.crt" -CRLfile "$FOVPN_PKI_DIR/crl.pem" -crl_check "$FOVPN_PKI_DIR/peers/$M_ID/client.crt" >/dev/null
pass "regen_peer_key revokes old cert in CRL and signs valid new cert ($OLD_SERIAL)"

echo "==> 6. status-version 2 live_peers parsing & monitor.sh"
cat > "$FOVPN_STATUS_FILE" <<EOF
TITLE,OpenVPN 2.6.12
TIME,2026-12-22 08:00:00,1797926400
HEADER,CLIENT_LIST,Common Name,Real Address,Virtual Address,Virtual IPv6 Address,Bytes Received,Bytes Sent,Connected Since,Connected Since (time_t),Username,Client ID,Peer ID,Data Cipher
CLIENT_LIST,$R_ID,203.0.113.9:51234,10.77.77.2,,4096,8192,2026-12-22 07:55:00,1797926100,UNDEF,0,0,AES-256-GCM
EOF
OV2="$(call_rpc get_overview)"
python3 -c "import json,sys; d=json.loads(sys.stdin.read()); lp=d['live_peers']; assert len(lp)==1 and lp[0]['peer_id']=='$R_ID' and lp[0]['rx_bytes']==4096 and lp[0]['tx_bytes']==8192 and lp[0]['cipher']=='AES-256-GCM', lp" <<< "$OV2"
"$FOVPN_LIB_DIR/monitor.sh" --once
grep -q "Peer Online" "$FOVPN_LOG_FILE" || fail "monitor did not log Peer Online"
sed -i 's/203.0.113.9:51234/198.51.100.2:44321/' "$FOVPN_STATUS_FILE"
"$FOVPN_LIB_DIR/monitor.sh" --once
grep -q "Endpoint Changed" "$FOVPN_LOG_FILE" || fail "monitor did not log Endpoint Changed"
: > "$FOVPN_STATUS_FILE"
"$FOVPN_LIB_DIR/monitor.sh" --once
grep -q "Peer Offline" "$FOVPN_LOG_FILE" || fail "monitor did not log Peer Offline"
pass "status-version 2 parsing & monitor.sh online/change/offline verified"

echo "==> 7. apply_return_code & delete_peer with CRL revocation"
RET_RES="$(call_rpc apply_return_code "{\"peer_id\":\"$R_ID\",\"lan_subnets\":[\"192.168.30.0/24\"]}")"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is True and d["lan_subnets"]==["192.168.30.0/24"], d' <<< "$RET_RES"
grep -q '^iroute 192.168.30.0 255.255.255.0$' "$FOVPN_CCD_DIR/$R_ID"
grep -q '^route 192.168.30.0 255.255.255.0$' "$FOVPN_DIR/server.conf"
cp "$FOVPN_PKI_DIR/peers/$M_ID/client.crt" "$TMP/del_mobile.crt"
call_rpc delete_peer "{\"id\":\"$M_ID\",\"revoke\":1}" >/dev/null
[ ! -f "$FOVPN_CCD_DIR/$M_ID" ] || fail "CCD file not removed on delete"
if openssl verify -CAfile "$FOVPN_PKI_DIR/ca.crt" -CRLfile "$FOVPN_PKI_DIR/crl.pem" -crl_check "$TMP/del_mobile.crt" >/dev/null 2>&1; then
	fail "deleted peer cert should be revoked in CRL"
fi
pass "apply_return_code & delete_peer CRL revocation verified"

echo "==> 8. Switch TCP -> UDP 443, fix Dropbear, import_client & remove_config"
call_rpc init_server '{"iface":"ovpn0","proto":"udp","port":443,"tunnel_cidr":"10.77.77.0/24","endpoint_host":"vpn.example.com","lan_subnets":["192.168.10.0/24"],"auto_snat":1,"client_to_client":1,"keepalive_interval":10,"keepalive_timeout":60}' >/dev/null
grep -q '^proto udp$' "$FOVPN_DIR/server.conf"
grep -q '^explicit-exit-notify 1$' "$FOVPN_DIR/server.conf"
[ "$(uci -q get firewall.fastovpn_in_ovpn0.proto)" = "udp" ] || fail "WAN rule not switched to udp"
[ "$(uci -q get firewall.fastovpn_in_ovpn0.dest_port)" = "443" ] || fail "WAN rule not switched to 443"
call_rpc fix_dropbear_direct >/dev/null
[ "$(uci -q get dropbear.cfg014dd4.Interface)" = "lan" ] || fail "Dropbear Interface not set to lan"
[ -z "$(uci -q get dropbear.cfg014dd4.DirectInterface || true)" ] || fail "Dropbear DirectInterface not deleted"
pass "TCP->UDP/443 switch & Dropbear DirectInterface fix verified"

# Test import_client using exported router .ovpn PEM blocks
IMP_PAYLOAD="$(python3 - <<PY
import json, os, re
exp = json.loads(os.environ["EXP_R"])
ovpn = exp["ovpn"]
def blk(tag):
    m = re.search(rf'<{tag}>\s*([\s\S]*?)\s*</{tag}>', ovpn)
    return m.group(1).strip()
print(json.dumps({
    "iface": "ovpn_cli",
    "name": "Office-Router",
    "peer_id": "$R_ID",
    "proto": "tcp",
    "endpoint_host": "vpn.example.com",
    "endpoint_port": 1194,
    "tunnel_ip": "10.77.77.2",
    "route_cidrs": ["192.168.10.0/24"],
    "full_tunnel": 0,
    "dns_servers": [],
    "ca_pem": blk("ca"),
    "cert_pem": blk("cert"),
    "key_pem": blk("key"),
    "tlscrypt_pem": blk("tls-crypt"),
}))
PY
)"
# Test corrupted PEM rejection
BAD_PEM_RES="$(call_rpc import_client '{"iface":"ovpn_cli","proto":"tcp","endpoint_host":"vpn.example.com","endpoint_port":1194,"ca_pem":"-----BEGIN CERTIFICATE-----\nBAD\n-----END CERTIFICATE-----","cert_pem":"-----BEGIN CERTIFICATE-----\nBAD\n-----END CERTIFICATE-----","key_pem":"-----BEGIN PRIVATE KEY-----\nBAD\n-----END PRIVATE KEY-----","tlscrypt_pem":"-----BEGIN OpenVPN Static key V1-----\nBAD\n-----END OpenVPN Static key V1-----"}')"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is False, d' <<< "$BAD_PEM_RES"
pass "corrupted PEM block rejected by openssl validator"

# Import client WITHOUT removing server first — verifies single-role mutual exclusion cleanup
IMP_RES="$(call_rpc import_client "$IMP_PAYLOAD")"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is True and d["return_payload"]["peer_id"], d' <<< "$IMP_RES"
[ -z "$(uci -q get fastovpn.server.iface || true)" ] || fail "server role not cleaned up on import_client"
[ -z "$(uci -q get firewall.fastovpn_in_ovpn0.target || true)" ] || fail "old server WAN rule not cleaned up on import_client"
grep -q '^dev ovpn_cli$' "$FOVPN_DIR/client.conf"
grep -q '^route-nopull$' "$FOVPN_DIR/client.conf"
grep -q '^route 192.168.10.0 255.255.255.0$' "$FOVPN_DIR/client.conf"
[ -s "$FOVPN_PKI_DIR/client/ca.crt" ] && [ -s "$FOVPN_PKI_DIR/client/client.key" ] || fail "client certs missing"

# Re-init server with regenerate_pki=1 while client exists — verifies single-role & stale peer cleanup
REGEN_RES="$(call_rpc init_server '{"iface":"ovpn0","proto":"tcp","port":1194,"tunnel_cidr":"10.77.77.0/24","lan_subnets":["192.168.10.0/24"],"regenerate_pki":1}')"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is True, d' <<< "$REGEN_RES"
[ -z "$(uci -q get fastovpn.client.iface || true)" ] || fail "client role not cleaned up on init_server"
[ -z "$(uci -q show fastovpn | sed -n "s/^fastovpn\.\([^.=]*\)=peer$/\1/p")" ] || fail "stale peers not cleared on regenerate_pki=1"
call_rpc remove_config '{"role":"server"}' >/dev/null
[ ! -f "$FOVPN_DIR/server.conf" ] || fail "server.conf not removed"
pass "single-role mutual exclusion, regen_pki cleanup, import_client & remove_config verified"

echo "==> 9. Logs API"
call_rpc set_log_settings '{"max_lines":300,"monitor_enabled":0}' >/dev/null
LOG_RES="$(call_rpc get_logs)"
python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); assert d["ok"] is True and d["max_lines"]==300 and d["monitor_enabled"] is False and len(d["entries"])>0, d' <<< "$LOG_RES"
call_rpc clear_logs >/dev/null
[ ! -s "$FOVPN_LOG_FILE" ] || fail "log file not cleared"
pass "logs settings, read, and clear verified"

echo ""
echo "All luci-app-fastovpn backend & PKI tests PASSED!"
