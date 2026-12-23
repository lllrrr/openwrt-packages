#!/usr/bin/env bash
# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only
# End-to-end local test suite for root/usr/libexec/rpcd/fastwg
# Uses isolated temp mocks for uci, wg, ubus, jsonfilter, and /usr/share/libubox/jshn.sh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RPCD_ORIG="$REPO_DIR/root/usr/libexec/rpcd/fastwg"
FWG_PY="$(python3 -c 'import sys; print(sys.executable)')"
export FWG_PY

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin" "$TMP/etc/config" "$TMP/libubox"

export FWG_LIB_DIR="$REPO_DIR/root/usr/libexec/fastwg"
export FWG_LOG_FILE="$TMP/fastwg.log"
export FWG_STATE_FILE="$TMP/fastwg.state"
export FWG_DDNS_TS_FILE="$TMP/fastwg.ddns_ts"
export FWG_WG_DUMP_FILE="$TMP/wg_dump.txt"

# Copy rpcd script and redirect /etc/config/fastwg & jshn.sh for isolated testing
sed -e "s|/usr/share/libubox/jshn.sh|$TMP/libubox/jshn.sh|g" \
    -e "s|/etc/config/fastwg|$TMP/etc/config/fastwg|g" \
    -e "s|/etc/init.d/firewall|$TMP/bin/fw_reload|g" \
    -e "s|/etc/init.d/dropbear|$TMP/bin/db_restart|g" \
    -e "s|/etc/init.d/fastwg|$TMP/bin/fastwg_init|g" \
    "$RPCD_ORIG" > "$TMP/fastwg"
chmod +x "$TMP/fastwg"

cat > "$TMP/bin/fastwg_init" <<'EOF'
#!/bin/sh
echo "fastwg_init $@" >> "$FWG_LOG"
EOF
chmod +x "$TMP/bin/fastwg_init"

cat > "$TMP/bin/fw_reload" <<'EOF'
#!/bin/sh
echo "fw_reload $@" >> "$FWG_LOG"
EOF
chmod +x "$TMP/bin/fw_reload"

cat > "$TMP/bin/db_restart" <<'EOF'
#!/bin/sh
echo "db_restart $@" >> "$FWG_LOG"
EOF
chmod +x "$TMP/bin/db_restart"

cat > "$TMP/bin/ifup" <<'EOF'
#!/bin/sh
echo "ifup $@" >> "$FWG_LOG"
EOF
chmod +x "$TMP/bin/ifup"

cat > "$TMP/bin/ifdown" <<'EOF'
#!/bin/sh
echo "ifdown $@" >> "$FWG_LOG"
EOF
chmod +x "$TMP/bin/ifdown"

cat > "$TMP/bin/fw4" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$TMP/bin/fw4"

# Minimal Python-backed jshn.sh emulator implementing the exact OpenWrt jshn API
cat > "$TMP/libubox/jshn.sh" <<'EOF'
_JSHN_PY="$FWG_TMP/jshn_helper.py"
_JSHN_FILE="$FWG_TMP/jshn_state.json"

json_init() {
	"$FWG_PY" "$_JSHN_PY" init "$_JSHN_FILE"
}
json_load() {
	printf '%s' "$1" | "$FWG_PY" "$_JSHN_PY" load "$_JSHN_FILE"
}
json_add_object() {
	"$FWG_PY" "$_JSHN_PY" add_object "$_JSHN_FILE" "${1:-}"
}
json_close_object() {
	"$FWG_PY" "$_JSHN_PY" close_object "$_JSHN_FILE"
}
json_add_array() {
	"$FWG_PY" "$_JSHN_PY" add_array "$_JSHN_FILE" "${1:-}"
}
json_close_array() {
	"$FWG_PY" "$_JSHN_PY" close_array "$_JSHN_FILE"
}
json_add_string() {
	"$FWG_PY" "$_JSHN_PY" add_string "$_JSHN_FILE" "${1:-}" "${2:-}"
}
json_add_int() {
	"$FWG_PY" "$_JSHN_PY" add_int "$_JSHN_FILE" "${1:-}" "${2:-0}"
}
json_add_boolean() {
	"$FWG_PY" "$_JSHN_PY" add_bool "$_JSHN_FILE" "${1:-}" "${2:-0}"
}
json_dump() {
	"$FWG_PY" "$_JSHN_PY" dump "$_JSHN_FILE"
}
json_select() {
	"$FWG_PY" "$_JSHN_PY" select "$_JSHN_FILE" "${1:-}"
}
json_is_a() {
	"$FWG_PY" "$_JSHN_PY" is_a "$_JSHN_FILE" "${1:-}" "${2:-}"
}
json_get_type() {
	local _var="$1" _key="$2" _out
	_out="$("$FWG_PY" "$_JSHN_PY" get_type "$_JSHN_FILE" "$_key")" || return 1
	eval "$_var=\"\$_out\""
}
json_get_var() {
	local _var="$1" _key="$2" _out
	_out="$("$FWG_PY" "$_JSHN_PY" get_var "$_JSHN_FILE" "$_key")" || { eval "$_var=''"; return 1; }
	eval "$_var=\"\$_out\""
}
EOF

cat > "$TMP/jshn_helper.py" <<'PY'
import json, sys, os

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
    node = st["root"]
    for step in st["stack"]:
        node = node[step]
    return node

if op == "init":
    save_state({"root": {}, "stack": []})
elif op == "load":
    data = json.loads(sys.stdin.read() or "{}")
    save_state({"root": data, "stack": []})
elif op == "add_object":
    key = sys.argv[3]
    st = load_state()
    node = cur_node(st)
    if isinstance(node, list):
        node.append({})
        st["stack"].append(len(node) - 1)
    else:
        node[key] = {}
        st["stack"].append(key)
    save_state(st)
elif op == "add_array":
    key = sys.argv[3]
    st = load_state()
    node = cur_node(st)
    if isinstance(node, list):
        node.append([])
        st["stack"].append(len(node) - 1)
    else:
        node[key] = []
        st["stack"].append(key)
    save_state(st)
elif op in ("close_object", "close_array"):
    st = load_state()
    if st["stack"]:
        st["stack"].pop()
    save_state(st)
elif op == "add_string":
    key, val = sys.argv[3], sys.argv[4]
    st = load_state()
    node = cur_node(st)
    if isinstance(node, list): node.append(str(val))
    else: node[key] = str(val)
    save_state(st)
elif op == "add_int":
    key, val = sys.argv[3], int(sys.argv[4])
    st = load_state()
    node = cur_node(st)
    if isinstance(node, list): node.append(val)
    else: node[key] = val
    save_state(st)
elif op == "add_bool":
    key, val = sys.argv[3], sys.argv[4] in ("1", "true", "True")
    st = load_state()
    node = cur_node(st)
    if isinstance(node, list): node.append(val)
    else: node[key] = val
    save_state(st)
elif op == "dump":
    st = load_state()
    print(json.dumps(st["root"]))
elif op == "select":
    key = sys.argv[3]
    st = load_state()
    if key == "..":
        if st["stack"]: st["stack"].pop()
    else:
        node = cur_node(st)
        if key in node:
            st["stack"].append(key)
        else:
            sys.exit(1)
    save_state(st)
elif op == "is_a":
    key, typ = sys.argv[3], sys.argv[4]
    st = load_state()
    node = cur_node(st)
    if key not in node: sys.exit(1)
    v = node[key]
    ok = (typ == "array" and isinstance(v, list)) or (typ == "object" and isinstance(v, dict)) or (typ == "string" and isinstance(v, str))
    sys.exit(0 if ok else 1)
elif op == "get_type":
    key = sys.argv[3]
    st = load_state()
    node = cur_node(st)
    if isinstance(node, list):
        idx = int(key) - 1
        if 0 <= idx < len(node):
            v = node[idx]
        else:
            print(""); sys.exit(0)
    elif key in node:
        v = node[key]
    else:
        print(""); sys.exit(0)
    if isinstance(v, bool): print("boolean")
    elif isinstance(v, int): print("int")
    elif isinstance(v, list): print("array")
    elif isinstance(v, dict): print("object")
    else: print("string")
elif op == "get_var":
    key = sys.argv[3]
    st = load_state()
    node = cur_node(st)
    if isinstance(node, list):
        idx = int(key) - 1
        if 0 <= idx < len(node):
            v = node[idx]
        else:
            sys.exit(1)
    elif key in node:
        v = node[key]
    else:
        sys.exit(1)
    if isinstance(v, bool): print("1" if v else "0")
    else: print(str(v))
PY

# Mock UCI backed by JSON store
cat > "$TMP/uci_helper.py" <<'PY'
import json, sys, os, re

db_path = os.environ["FWG_UCI_DB"]
def load():
    if not os.path.exists(db_path): return {}
    with open(db_path) as f: return json.load(f)
def save(db):
    with open(db_path, "w") as f: json.dump(db, f, indent=2)

args = sys.argv[1:]
quiet = False
if args and args[0] == "-q":
    quiet = True
    args = args[1:]

if not args: sys.exit(1)
cmd = args[0]
db = load()

def parse_ref(ref):
    m = re.match(r"^([^.]+)\.([^.]+)(?:\.([^.]+))?$", ref)
    if not m: return None, None, None
    return m.group(1), m.group(2), m.group(3)

def resolve_sec(pkg, sec):
    m = re.match(r"^@([a-zA-Z0-9_]+)\[(\d+)\]$", sec)
    if m:
        stype, idx = m.group(1), int(m.group(2))
        matches = [k for k, v in db.get(pkg, {}).items() if v.get(".type") == stype]
        return matches[idx] if idx < len(matches) else None
    return sec

if cmd == "get":
    pkg, sec, opt = parse_ref(args[1])
    sec = resolve_sec(pkg, sec)
    if not sec or pkg not in db or sec not in db[pkg]:
        sys.exit(1)
    if opt is None:
        print(db[pkg][sec][".type"])
    else:
        if opt not in db[pkg][sec]:
            sys.exit(1)
        val = db[pkg][sec][opt]
        if isinstance(val, list):
            print(" ".join(str(x) for x in val))
        else:
            print(str(val))
elif cmd == "set":
    spec = args[1]
    ref, val = spec.split("=", 1)
    pkg, sec, opt = parse_ref(ref)
    sec = resolve_sec(pkg, sec)
    db.setdefault(pkg, {})
    if opt is None:
        db[pkg].setdefault(sec, {})[".type"] = val
    else:
        db[pkg].setdefault(sec, {})[opt] = val
    save(db)
elif cmd == "add_list":
    spec = args[1]
    ref, val = spec.split("=", 1)
    pkg, sec, opt = parse_ref(ref)
    sec = resolve_sec(pkg, sec)
    db.setdefault(pkg, {}).setdefault(sec, {})
    cur = db[pkg][sec].get(opt, [])
    if not isinstance(cur, list):
        cur = [cur]
    if val not in cur:
        cur.append(val)
    db[pkg][sec][opt] = cur
    save(db)
elif cmd == "del_list":
    spec = args[1]
    ref, val = spec.split("=", 1)
    pkg, sec, opt = parse_ref(ref)
    sec = resolve_sec(pkg, sec)
    if pkg in db and sec in db[pkg] and opt in db[pkg][sec]:
        cur = db[pkg][sec][opt]
        if isinstance(cur, list) and val in cur:
            cur.remove(val)
            if not cur:
                del db[pkg][sec][opt]
            save(db)
elif cmd == "delete":
    pkg, sec, opt = parse_ref(args[1])
    sec = resolve_sec(pkg, sec)
    if sec and pkg in db and sec in db[pkg]:
        if opt is None:
            del db[pkg][sec]
        elif opt in db[pkg][sec]:
            del db[pkg][sec][opt]
        save(db)
elif cmd == "show":
    pkg = args[1]
    if pkg not in db: sys.exit(1)
    for sec, data in db[pkg].items():
        print(f"{pkg}.{sec}={data['.type']}")
        for k, v in data.items():
            if k == ".type": continue
            if isinstance(v, list):
                joined = " ".join(f"'{x}'" for x in v)
                print(f"{pkg}.{sec}.{k}={joined}")
            else:
                print(f"{pkg}.{sec}.{k}='{v}'")
elif cmd == "commit":
    pass
PY

cat > "$TMP/bin/uci" <<'EOF'
#!/bin/sh
exec "$FWG_PY" "$FWG_TMP/uci_helper.py" "$@"
EOF
chmod +x "$TMP/bin/uci"

# Deterministic mock `wg` producing valid 44-char base64 keys
cat > "$TMP/bin/wg" <<'EOF'
#!/usr/bin/env python3
import sys, base64, hashlib, os

counter_file = os.environ["FWG_WG_CNT"]
def next_key(prefix):
    n = 0
    if os.path.exists(counter_file):
        n = int(open(counter_file).read().strip() or "0")
    n += 1
    with open(counter_file, "w") as f: f.write(str(n))
    digest = hashlib.sha256(f"{prefix}-{n}".encode()).digest()
    return base64.b64encode(digest).decode()

cmd = sys.argv[1]
if cmd == "genkey":
    print(next_key("priv"))
elif cmd == "genpsk":
    print(next_key("psk"))
elif cmd == "pubkey":
    priv = sys.stdin.read().strip()
    digest = hashlib.sha256(f"pub:{priv}".encode()).digest()
    print(base64.b64encode(digest).decode())
elif cmd == "set":
    with open(os.environ["FWG_LOG"], "a") as f:
        f.write("wg " + " ".join(sys.argv[1:]) + "\n")
    sys.exit(0)
elif cmd == "show":
    iface = sys.argv[2]
    if len(sys.argv) >= 4 and sys.argv[3] == "dump":
        dump_file = os.environ.get("FWG_WG_DUMP_FILE", "")
        if dump_file and os.path.exists(dump_file):
            sys.stdout.write(open(dump_file).read())
        else:
            print("srvpub\tsrvpsk\t51828\toff")
    sys.exit(0)
EOF
chmod +x "$TMP/bin/wg"

cat > "$TMP/bin/ubus" <<'EOF'
#!/bin/sh
if [ "$1" = "call" ] && [ "$2" = "network.interface.wan" ]; then
	echo '{"ipv4-address":[{"address":"203.0.113.10","mask":24}]}'
elif [ "$1" = "call" ] && [ "$2" = "network.interface.lan" ]; then
	echo '{"ipv4-address":[{"address":"192.168.10.1","mask":24}]}'
fi
EOF
chmod +x "$TMP/bin/ubus"

# Minimal jsonfilter mock using python3 for the two queries used by rpcd
cat > "$TMP/bin/jsonfilter" <<'EOF'
#!/usr/bin/env python3
import json, sys
expr = sys.argv[2]
data = json.loads(sys.stdin.read() or "{}")
try:
    if "address" in expr:
        print(data["ipv4-address"][0]["address"])
    elif "mask" in expr:
        print(data["ipv4-address"][0]["mask"])
except Exception:
    sys.exit(1)
EOF
chmod +x "$TMP/bin/jsonfilter"

export PATH="$TMP/bin:$PATH"
export FWG_TMP="$TMP"
export FWG_UCI_DB="$TMP/uci_db.json"
export FWG_WG_CNT="$TMP/wg_cnt"
export FWG_LOG="$TMP/actions.log"

# Seed initial OpenWrt-like UCI state (lan zone, wan zone, ddns)
cat > "$FWG_UCI_DB" <<'JSON'
{
  "network": {
    "lan": { ".type": "interface", "ipaddr": "192.168.10.1", "netmask": "255.255.255.0" }
  },
  "firewall": {
    "cfg02dc81": { ".type": "zone", "name": "lan", "network": ["lan"], "input": "ACCEPT", "output": "ACCEPT", "forward": "ACCEPT" },
    "cfg03dc81": { ".type": "zone", "name": "wan", "network": ["wan", "wan6"], "input": "REJECT", "output": "ACCEPT", "forward": "REJECT", "masq": "1" }
  },
  "ddns": {
    "home": { ".type": "service", "lookup_host": "home.example.com", "enabled": "1" }
  }
}
JSON
touch "$TMP/etc/config/fastwg"

call_rpc() {
	local method="$1"
	local payload="${2:-{\}}"
	printf '%s' "$payload" | "$TMP/fastwg" call "$method"
}

echo "=== 1. rpcd list JSON check ==="
"$TMP/fastwg" list | python3 -m json.tool > /dev/null
echo "PASS: list is valid JSON"

echo "=== 2. get_overview (fresh) ==="
OV=$(call_rpc get_overview)
python3 - <<PY
import json
d = json.loads('''$OV''')
assert d["server"]["configured"] is False
assert d["detected"]["lan_subnets"] == ["192.168.10.0/24"], d["detected"]
assert d["detected"]["ddns_hosts"] == ["home.example.com"], d["detected"]
assert d["detected"]["wan_ip"] == "203.0.113.10", d["detected"]
print("PASS: initial overview auto-detected LAN, DDNS, WAN IP")
PY

echo "=== 3. init_server ==="
RES=$(call_rpc init_server '{"iface":"wg0","port":52820,"tunnel_cidr":"10.66.66.1/24","endpoint_host":"home.example.com","mtu":1420,"auto_snat":1}')
python3 - <<PY
import json
d = json.loads('''$RES''')
assert d["ok"] is True, d
assert d["is_private"] is True, d
assert d["port"] == 52820
db = json.load(open("$FWG_UCI_DB"))
assert "wg0" in db["firewall"]["cfg02dc81"]["network"], "wg0 missing in lan zone"
assert db["firewall"]["fastwg_in_wg0"]["dest_port"] == "52820"
assert db["firewall"]["fastwg_in_wg0"]["proto"] == "udp"
assert db["firewall"]["fastwg_in_wg0"]["src"] == "wan"
assert db["network"]["wg0"]["proto"] == "wireguard"
assert db["network"]["wg0"]["listen_port"] == "52820"
print("PASS: server initialized, lan zone bound, WAN UDP rule created")
PY

echo "=== 4. reject invalid input ==="
BAD=$(call_rpc init_server '{"iface":"wg0;rm","port":99999}')
python3 - <<PY
import json
d = json.loads('''$BAD''')
assert d["ok"] is False, d
print("PASS: invalid iface rejected:", d["error"])
PY

echo "=== 5. add_peer (router spoke + mobile device) ==="
P1=$(call_rpc add_peer '{"name":"Parents-Router","type":"router","lan_subnets":["192.168.20.0/24"],"keepalive":25}')
P2=$(call_rpc add_peer '{"name":"MyPhone","type":"device","full_tunnel":0,"keepalive":25}')
P1_ID=$(python3 -c "import json; d=json.loads('''$P1'''); assert d['ok'], d; assert d['tunnel_ip']=='10.66.66.2', d; print(d['id'])")
P2_ID=$(python3 -c "import json; d=json.loads('''$P2'''); assert d['ok'], d; assert d['tunnel_ip']=='10.66.66.3', d; print(d['id'])")
python3 - <<PY
import json
db = json.load(open("$FWG_UCI_DB"))
assert db["network"]["fastwg_${P1_ID}"]["route_allowed_ips"] == "1"
assert "10.66.66.2/32" in db["network"]["fastwg_${P1_ID}"]["allowed_ips"]
assert "192.168.20.0/24" in db["network"]["fastwg_${P1_ID}"]["allowed_ips"]
assert db["firewall"]["fastwg_snat_wg0_1"]["target"] == "SNAT"
assert db["firewall"]["fastwg_snat_wg0_1"]["src"] == "lan"
assert db["firewall"]["fastwg_snat_wg0_1"]["src_ip"] == "10.66.66.0/24"
assert db["firewall"]["fastwg_snat_wg0_1"]["dest_ip"] == "192.168.20.0/24"
assert db["firewall"]["fastwg_snat_wg0_1"]["snat_ip"] == "10.66.66.1"
print("PASS: peers created, IPs auto-allocated (.2, .3), SNAT rule auto-generated")
PY

echo "=== 6. export_peer (split tunnel includes hub + spoke LAN for phone) ==="
EXP=$(call_rpc export_peer "{\"id\":\"$P2_ID\"}")
EXP="$EXP" python3 - <<'PY'
import json, os
d = json.loads(os.environ["EXP"])
assert d["ok"] is True, d
allowed = d["payload"]["allowed_ips"]
assert "10.66.66.0/24" in allowed, allowed
assert "192.168.10.0/24" in allowed, allowed
assert "192.168.20.0/24" in allowed, allowed
assert "DNS" not in d["conf"]
assert "Endpoint = home.example.com:52820" in d["conf"]
print("PASS: mobile export contains tunnel + hub LAN + spoke LAN, no DNS")
PY
call_rpc update_peer "{\"id\":\"$P2_ID\",\"full_tunnel\":2}" > /dev/null
EXP2=$(call_rpc export_peer "{\"id\":\"$P2_ID\"}")
OV2=$(call_rpc get_overview)
EXP2="$EXP2" OV2="$OV2" P2_ID="$P2_ID" python3 - <<'PY'
import json, os
d = json.loads(os.environ["EXP2"])
assert d["ok"] is True, d
allowed = d["payload"]["allowed_ips"]
assert "10.66.66.0/24" in allowed and "192.168.10.0/24" in allowed, allowed
assert "192.168.20.0/24" not in allowed, allowed
ov = json.loads(os.environ["OV2"])
peer = [x for x in ov["peers"] if x["id"] == os.environ["P2_ID"]][0]
assert peer["full_tunnel"] == 2, peer
print("PASS: server-LAN-only mode (full_tunnel=2) excludes remote router LANs")
PY
call_rpc update_peer "{\"id\":\"$P2_ID\",\"full_tunnel\":0}" > /dev/null

echo "=== 7. wipe_peer_key blocks re-export, regen_peer_key restores ==="
call_rpc wipe_peer_key "{\"id\":\"$P2_ID\"}" > /dev/null
EXP_WIPED=$(call_rpc export_peer "{\"id\":\"$P2_ID\"}")
EXP_WIPED="$EXP_WIPED" python3 -c "import json, os; d=json.loads(os.environ['EXP_WIPED']); assert d['ok'] is False, d; print('PASS: wiped key blocks export')"
call_rpc regen_peer_key "{\"id\":\"$P2_ID\"}" > /dev/null
EXP_REGEN=$(call_rpc export_peer "{\"id\":\"$P2_ID\"}")
EXP_REGEN="$EXP_REGEN" python3 -c "import json, os; d=json.loads(os.environ['EXP_REGEN']); assert d['ok'] is True, d; print('PASS: regen key restores export')"

echo "=== 8. apply_return_code updates spoke LAN & rejects overlap ==="
P3=$(call_rpc add_peer '{"name":"Office-Router","type":"router"}')
P3_PUB=$(P3="$P3" python3 -c "import json, os; d=json.loads(os.environ['P3']); assert d['ok']; print(d['public_key'])")
OVLP=$(call_rpc apply_return_code "{\"pubkey\":\"$P3_PUB\",\"lan_subnets\":[\"192.168.10.0/24\"]}")
OVLP="$OVLP" python3 -c "import json, os; d=json.loads(os.environ['OVLP']); assert d['ok'] is False and 'overlap' in d['error'], d; print('PASS: overlapping LAN rejected')"
OKRET=$(call_rpc apply_return_code "{\"pubkey\":\"$P3_PUB\",\"lan_subnets\":[\"192.168.30.0/24\"]}")
OKRET="$OKRET" python3 -c "import json, os; d=json.loads(os.environ['OKRET']); assert d['ok'] is True and d['lan_subnets']==['192.168.30.0/24'], d; print('PASS: return code updated spoke LAN')"

echo "=== 9. health check & repair_firewall ==="
python3 - <<PY
import json
db = json.load(open("$FWG_UCI_DB"))
del db["firewall"]["fastwg_in_wg0"]
json.dump(db, open("$FWG_UCI_DB", "w"))
PY
OV2=$(call_rpc get_overview)
OV2="$OV2" python3 -c "import json, os; d=json.loads(os.environ['OV2']); assert d['health']['wan_rule_exists'] is False; print('PASS: health detects missing WAN rule')"
call_rpc repair_firewall > /dev/null
OV3=$(call_rpc get_overview)
OV3="$OV3" python3 -c "import json, os; d=json.loads(os.environ['OV3']); assert d['health']['wan_rule_exists'] is True and d['health']['in_lan_zone'] is True and d['health']['snat_exists'] is True and len(d['health']['snat_rules']) >= 1; print('PASS: repair_firewall restored all firewall rules + snat_rules populated')"

echo "=== 9b. set_peer_enabled (block & allow without losing keys) ==="
: > "$FWG_LOG"
call_rpc set_peer_enabled "{\"id\":\"$P1_ID\",\"enabled\":0}" > /dev/null
P1_ID="$P1_ID" FWG_UCI_DB="$FWG_UCI_DB" FWG_LOG="$FWG_LOG" python3 - <<'PY'
import json, os
db = json.load(open(os.environ["FWG_UCI_DB"]))
pid = os.environ["P1_ID"]
assert db["fastwg"][pid]["enabled"] == "0"
assert f"fastwg_{pid}" not in db["network"], "disabled peer must be removed from network"
assert "private_key" in db["fastwg"][pid], "keys must be preserved"
snat_dests = [v.get("dest_ip") for k, v in db["firewall"].items() if k.startswith("fastwg_snat_wg0_")]
assert "192.168.20.0/24" not in snat_dests, f"disabled spoke LAN should be removed from SNAT: {snat_dests}"
log = open(os.environ["FWG_LOG"]).read()
assert f"wg set wg0 peer {db['fastwg'][pid]['public_key']} remove" in log, log
print("PASS: blocked peer dropped live, removed from network/SNAT, keys preserved")
PY
EXP_AFTER_BLOCK=$(call_rpc export_peer "{\"id\":\"$P2_ID\"}")
EXP_AFTER_BLOCK="$EXP_AFTER_BLOCK" python3 -c "import json, os; a=json.loads(os.environ['EXP_AFTER_BLOCK'])['payload']['allowed_ips']; assert '192.168.20.0/24' not in a, a; print('PASS: export excludes blocked spoke LAN')"
call_rpc set_peer_enabled "{\"id\":\"$P1_ID\",\"enabled\":1}" > /dev/null
P1_ID="$P1_ID" FWG_UCI_DB="$FWG_UCI_DB" python3 - <<'PY'
import json, os
db = json.load(open(os.environ["FWG_UCI_DB"]))
pid = os.environ["P1_ID"]
assert db["fastwg"][pid]["enabled"] == "1"
assert f"fastwg_{pid}" in db["network"], "re-enabled peer must be restored in network"
snat_dests = [v.get("dest_ip") for k, v in db["firewall"].items() if k.startswith("fastwg_snat_wg0_")]
assert "192.168.20.0/24" in snat_dests, f"re-enabled spoke LAN should be back in SNAT: {snat_dests}"
print("PASS: re-enabled peer restored in network and SNAT")
PY

echo "=== 9c. set_service_state (stop & start without removing config) ==="
: > "$FWG_LOG"
call_rpc set_service_state '{"enabled":0}' > /dev/null
FWG_UCI_DB="$FWG_UCI_DB" FWG_LOG="$FWG_LOG" python3 - <<'PY'
import json, os
db = json.load(open(os.environ["FWG_UCI_DB"]))
assert db["network"]["wg0"]["disabled"] == "1"
assert db["firewall"]["fastwg_in_wg0"]["enabled"] == "0"
assert "ifdown wg0" in open(os.environ["FWG_LOG"]).read()
print("PASS: stop disabled interface, disabled WAN rule, called ifdown")
PY
OV_STOP=$(call_rpc get_overview)
OV_STOP="$OV_STOP" python3 -c "import json, os; d=json.loads(os.environ['OV_STOP']); assert d['health']['service_enabled'] is False and d['health']['issues'] == [], d['health']; print('PASS: stopped service reports clean health with zero false issues')"
: > "$FWG_LOG"
call_rpc set_service_state '{"enabled":1}' > /dev/null
FWG_UCI_DB="$FWG_UCI_DB" FWG_LOG="$FWG_LOG" python3 - <<'PY'
import json, os
db = json.load(open(os.environ["FWG_UCI_DB"]))
assert "disabled" not in db["network"]["wg0"]
assert db["firewall"]["fastwg_in_wg0"]["enabled"] == "1"
assert "ifup wg0" in open(os.environ["FWG_LOG"]).read()
print("PASS: start cleared disabled, re-enabled WAN rule, called ifup")
PY

echo "=== 9d. dropbear DirectInterface='lan' detection & one-click fix ==="
FWG_UCI_DB="$FWG_UCI_DB" python3 - <<'PY'
import json, os
db = json.load(open(os.environ["FWG_UCI_DB"]))
db["dropbear"] = {
    "main": {
        ".type": "dropbear",
        "PasswordAuth": "on",
        "Port": "22859",
        "_direct": "1",
        "DirectInterface": "lan"
    }
}
json.dump(db, open(os.environ["FWG_UCI_DB"], "w"), indent=2)
PY
OV_DB1=$(call_rpc get_overview)
OV_DB1="$OV_DB1" python3 -c "import json, os; h=json.loads(os.environ['OV_DB1'])['health']; assert h['dropbear_direct_lan'] is True and h['dropbear_port']=='22859', h; print('PASS: detected Dropbear DirectInterface=lan on port 22859')"
: > "$FWG_LOG"
FIX_DB=$(call_rpc fix_dropbear_direct)
FIX_DB="$FIX_DB" FWG_UCI_DB="$FWG_UCI_DB" FWG_LOG="$FWG_LOG" python3 - <<'PY'
import json, os
r = json.loads(os.environ["FIX_DB"])
assert r["ok"] is True and r["fixed"] == 1, r
db = json.load(open(os.environ["FWG_UCI_DB"]))
assert "DirectInterface" not in db["dropbear"]["main"]
assert "_direct" not in db["dropbear"]["main"]
assert db["dropbear"]["main"]["Interface"] == "lan"
assert "db_restart restart" in open(os.environ["FWG_LOG"]).read()
print("PASS: fix_dropbear_direct switched to Interface=lan and restarted dropbear")
PY
OV_DB2=$(call_rpc get_overview)
OV_DB2="$OV_DB2" python3 -c "import json, os; h=json.loads(os.environ['OV_DB2'])['health']; assert h['dropbear_direct_lan'] is False, h; print('PASS: health clears Dropbear warning after fix')"

echo "=== 10. import_client (spoke router simulation) ==="
EXP_P1=$(call_rpc export_peer "{\"id\":\"$P1_ID\"}")
# Reset DB to fresh spoke router
cat > "$FWG_UCI_DB" <<'JSON'
{
  "network": {
    "lan": { ".type": "interface", "ipaddr": "192.168.20.1", "netmask": "255.255.255.0" }
  },
  "firewall": {
    "cfg02dc81": { ".type": "zone", "name": "lan", "network": ["lan"], "input": "ACCEPT", "output": "ACCEPT", "forward": "ACCEPT" }
  }
}
JSON
IMP_PAYLOAD=$(EXP_P1="$EXP_P1" python3 -c "import json, os; print(json.dumps(json.loads(os.environ['EXP_P1'])['payload']))")
IMP=$(call_rpc import_client "$IMP_PAYLOAD")
IMP="$IMP" python3 - <<'PY'
import json, os
d = json.loads(os.environ["IMP"])
assert d["ok"] is True, d
assert d["return_payload"]["lan_subnets"] == ["192.168.20.0/24"], d
db = json.load(open(os.environ["FWG_UCI_DB"]))
assert "wg0" in db["firewall"]["cfg02dc81"]["network"]
assert db["network"]["fastwg_srv"]["route_allowed_ips"] == "1"
assert db["network"]["fastwg_srv"]["endpoint_host"] == "home.example.com"
assert db["network"]["fastwg_srv"]["endpoint_port"] == "52820"
print("PASS: client import configured interface, peer, lan zone, and generated return payload")
PY

echo "=== 11. remove_config (clean uninstall) ==="
call_rpc remove_config '{"role":"client"}' > /dev/null
python3 - <<PY
import json
db = json.load(open("$FWG_UCI_DB"))
assert "wg0" not in db["network"]
assert "fastwg_srv" not in db["network"]
assert "wg0" not in db["firewall"]["cfg02dc81"]["network"]
print("PASS: remove_config cleanly removed interface, peer, and lan zone binding")
PY

echo "=== 12. logs RPC (get_logs, set_log_settings, rotation, clear_logs) ==="
LOGS1=$(call_rpc get_logs)
LOGS1="$LOGS1" python3 - <<'PY'
import json, os
d = json.loads(os.environ["LOGS1"])
assert d["ok"] is True, d
assert d["path"].endswith("fastwg.log"), d
assert d["max_lines"] == 500, d
assert d["line_count"] >= 5 and len(d["entries"]) == d["line_count"], d
assert d["error_count"] >= 1, d
print("PASS: get_logs returns entries, counts, and error tracking")
PY

SETLOG=$(call_rpc set_log_settings '{"max_lines":300,"monitor_enabled":0}')
SETLOG="$SETLOG" FWG_LOG="$FWG_LOG" python3 - <<'PY'
import json, os
d = json.loads(os.environ["SETLOG"])
assert d["ok"] is True and d["max_lines"] == 300 and d["monitor_enabled"] is False, d
assert "fastwg_init reload" in open(os.environ["FWG_LOG"]).read()
print("PASS: set_log_settings updated config and reloaded init script")
PY

BADLOG=$(call_rpc set_log_settings '{"max_lines":10,"monitor_enabled":1}')
BADLOG="$BADLOG" python3 -c "import json, os; d=json.loads(os.environ['BADLOG']); assert d['ok'] is False, d; print('PASS: invalid max_lines rejected')"

# Rotation check (320 lines -> trimmed to 300)
python3 - <<PY
with open("$FWG_LOG_FILE", "w") as f:
    for i in range(320):
        f.write(f"2026-12-20 07:00:00\tinfo\top\tTest\tline {i}\n")
PY
. "$FWG_LIB_DIR/log.sh"
fwg_log info op "Test" "final line"
LINES_AFTER=$(wc -l < "$FWG_LOG_FILE")
[ "$LINES_AFTER" -eq 300 ] || { echo "FAIL: expected 300 lines after trim, got $LINES_AFTER"; exit 1; }
echo "PASS: log rotation trimmed to max_lines=300"

call_rpc clear_logs > /dev/null
LOGS_CLR=$(call_rpc get_logs)
LOGS_CLR="$LOGS_CLR" python3 -c "import json, os; d=json.loads(os.environ['LOGS_CLR']); assert d['line_count'] == 0, d; print('PASS: clear_logs emptied standalone log')"

echo "=== 13. monitor.sh --once (online/offline/endpoint change + client DDNS refresh) ==="
# Restore enabled monitor setting & seed server with 1 peer
call_rpc set_log_settings '{"max_lines":500,"monitor_enabled":1}' > /dev/null
cat > "$FWG_UCI_DB" <<'JSON'
{
  "fastwg": {
    "global": { ".type": "fastwg", "version": "1", "log_max_lines": "500", "log_monitor": "1" },
    "server": { ".type": "server", "iface": "wg0" },
    "p1": { ".type": "peer", "name": "Branch-Router", "tunnel_ip": "10.66.66.2", "public_key": "PUBPEER1", "enabled": "1" }
  },
  "network": {
    "wg0": { ".type": "interface", "proto": "wireguard" }
  }
}
JSON
NOW_TS=$(date +%s)
OLD_TS=$((NOW_TS - 300))
call_rpc clear_logs > /dev/null
rm -f "$FWG_STATE_FILE" "$FWG_DDNS_TS_FILE"

printf 'srv\t-\t51828\toff\nPUBPEER1\t-\t203.0.113.10:51828\t10.66.66.2/32\t%s\t100\t200\t25\n' "$NOW_TS" > "$FWG_WG_DUMP_FILE"
"$FWG_LIB_DIR/monitor.sh" --once
printf 'srv\t-\t51828\toff\nPUBPEER1\t-\t203.0.113.99:51828\t10.66.66.2/32\t%s\t150\t250\t25\n' "$NOW_TS" > "$FWG_WG_DUMP_FILE"
"$FWG_LIB_DIR/monitor.sh" --once
printf 'srv\t-\t51828\toff\nPUBPEER1\t-\t203.0.113.99:51828\t10.66.66.2/32\t%s\t150\t250\t25\n' "$OLD_TS" > "$FWG_WG_DUMP_FILE"
"$FWG_LIB_DIR/monitor.sh" --once

MON_LOG="$(cat "$FWG_LOG_FILE")"
MON_LOG="$MON_LOG" python3 - <<'PY'
import os
txt = os.environ["MON_LOG"]
assert "Peer Online" in txt and "Branch-Router (10.66.66.2) connected" in txt, txt
assert "Endpoint Changed" in txt and "203.0.113.10:51828 -> 203.0.113.99:51828" in txt, txt
assert "Peer Offline" in txt and "offline" in txt, txt
print("PASS: monitor.sh logged online, endpoint change, and offline transitions")
PY

echo "=== 14. WAN hotplug 95-fastwg & client DDNS refresh ==="
# Server WAN up: log only, NO ifup
: > "$FWG_LOG"
ACTION=ifup INTERFACE=wan FWG_HOTPLUG_NO_SLEEP=1 "$REPO_DIR/root/etc/hotplug.d/iface/95-fastwg"
python3 - <<PY
log = open("$FWG_LOG").read()
wlog = open("$FWG_LOG_FILE").read()
assert "ifup" not in log, log
assert "server wg0 kept running" in wlog, wlog
print("PASS: server WAN ifup logged without interrupting wg0")
PY

# Client WAN up: reload wg0 + offline DDNS refresh
cat > "$FWG_UCI_DB" <<'JSON'
{
  "fastwg": {
    "global": { ".type": "fastwg", "version": "1", "log_max_lines": "500", "log_monitor": "1" },
    "client": { ".type": "client", "iface": "wg0" }
  },
  "network": {
    "wg0": { ".type": "interface", "proto": "wireguard" },
    "fastwg_srv": { ".type": "wireguard_wg0", "public_key": "SRVPUB1", "endpoint_host": "hub.example.com", "endpoint_port": "51828" }
  }
}
JSON
: > "$FWG_LOG"
ACTION=ifup INTERFACE=wan FWG_HOTPLUG_NO_SLEEP=1 "$REPO_DIR/root/etc/hotplug.d/iface/95-fastwg"
rm -f "$FWG_STATE_FILE" "$FWG_DDNS_TS_FILE"
printf 'cli\t-\t0\toff\nSRVPUB1\t-\t198.51.100.1:51828\t10.66.66.0/24\t%s\t0\t0\t25\n' "$OLD_TS" > "$FWG_WG_DUMP_FILE"
"$FWG_LIB_DIR/monitor.sh" --once
python3 - <<PY
log = open("$FWG_LOG").read()
wlog = open("$FWG_LOG_FILE").read()
assert "ifup wg0" in log, log
assert "reloaded wg0 to refresh DDNS endpoint" in wlog, wlog
assert "wg set wg0 peer SRVPUB1 endpoint hub.example.com:51828" in log, log
print("PASS: client WAN ifup reloaded wg0 and offline monitor refreshed DDNS endpoint")
PY

echo "=== 15. CIDR bounds, overlap detection, IPv6 endpoint brackets, and health i18n ==="
cat > "$FWG_UCI_DB" <<'JSON'
{
  "network": {
    "lan": { ".type": "interface", "ipaddr": "192.168.10.1", "netmask": "255.255.255.0" }
  },
  "firewall": {
    "cfg02dc81": { ".type": "zone", "name": "lan", "network": ["lan"], "input": "ACCEPT", "output": "ACCEPT", "forward": "ACCEPT" }
  }
}
JSON
call_rpc init_server '{"iface":"wg0","port":52820,"tunnel_cidr":"10.66.66.1/24","endpoint_host":"2001:db8::1","mtu":1420,"auto_snat":1}' > /dev/null
OOB=$(call_rpc add_peer '{"name":"BadIP","type":"device","tunnel_ip":"10.99.99.5"}')
OOB="$OOB" python3 -c "import json, os; d=json.loads(os.environ['OOB']); assert d['ok'] is False and 'outside' in d['error'], d; print('PASS: out-of-subnet manual tunnel_ip rejected')"
PA=$(call_rpc add_peer '{"name":"RouterA","type":"router","lan_subnets":["192.168.20.0/24"]}')
PB=$(call_rpc add_peer '{"name":"RouterB","type":"router"}')
PA_ID=$(PA="$PA" python3 -c "import json, os; d=json.loads(os.environ['PA']); assert d['ok'], d; print(d['id'])")
PB_PUB=$(PB="$PB" python3 -c "import json, os; d=json.loads(os.environ['PB']); assert d['ok'], d; print(d['public_key'])")
EXP6=$(call_rpc export_peer "{\"id\":\"$PA_ID\"}")
EXP6="$EXP6" python3 -c "import json, os; d=json.loads(os.environ['EXP6']); assert d['ok'] and 'Endpoint = [2001:db8::1]:52820' in d['conf'], d; print('PASS: bare IPv6 endpoint bracketed in export')"
SUP=$(call_rpc apply_return_code "{\"pubkey\":\"$PB_PUB\",\"lan_subnets\":[\"192.168.0.0/16\"]}")
SUP="$SUP" python3 -c "import json, os; d=json.loads(os.environ['SUP']); assert d['ok'] is False and 'server LAN' in d['error'], d; print('PASS: supernet overlapping server LAN rejected')"
P2P=$(call_rpc apply_return_code "{\"pubkey\":\"$PB_PUB\",\"lan_subnets\":[\"192.168.20.128/25\"]}")
P2P="$P2P" python3 -c "import json, os; d=json.loads(os.environ['P2P']); assert d['ok'] is False and 'another remote router' in d['error'], d; print('PASS: subnet overlapping another peer LAN rejected')"
# Delete WAN rule & check health.issues exist in zh_Hans po
python3 - <<PY
import json
db = json.load(open("$FWG_UCI_DB"))
del db["firewall"]["fastwg_in_wg0"]
json.dump(db, open("$FWG_UCI_DB", "w"))
PY
OV_HI=$(call_rpc get_overview)
OV_HI="$OV_HI" REPO_DIR="$REPO_DIR" python3 - <<'PY'
import json, os, re
issues = json.loads(os.environ["OV_HI"])["health"]["issues"]
po_text = open(os.path.join(os.environ["REPO_DIR"], "po/zh_Hans/fastwg.po"), encoding="utf-8").read()
msgids = set(m.replace('\\"', '"') for m in re.findall(r'^msgid "((?:\\.|[^"])*)"$', po_text, re.M))
for iss in issues:
    if "DirectInterface" in iss:
        continue
    assert iss in msgids, f"Missing zh_Hans translation for health issue: {iss!r}"
print("PASS: all emitted health.issues match po/zh_Hans/fastwg.po")
PY

echo "=== 16. Single-role mutual exclusion & interface rename cleanup ==="
cat > "$FWG_UCI_DB" <<'JSON'
{
  "network": {
    "lan": { ".type": "interface", "ipaddr": "192.168.10.1", "netmask": "255.255.255.0" }
  },
  "firewall": {
    "cfg02dc81": { ".type": "zone", "name": "lan", "network": ["lan"], "input": "ACCEPT", "output": "ACCEPT", "forward": "ACCEPT" }
  }
}
JSON
call_rpc init_server '{"iface":"wg0","port":51828,"tunnel_cidr":"10.66.66.1/24","endpoint_host":"hub.example.com","mtu":1420,"auto_snat":1}' > /dev/null
PX=$(call_rpc add_peer '{"name":"SpokeX","type":"router","lan_subnets":["192.168.30.0/24"]}')
PX_ID=$(PX="$PX" python3 -c "import json, os; d=json.loads(os.environ['PX']); assert d['ok'], d; print(d['id'])")
PX_EXP=$(call_rpc export_peer "{\"id\":\"$PX_ID\"}")

# Rename server iface wg0 -> wg_s2 and verify old network/firewall/zone entries are removed
: > "$FWG_LOG"
RS=$(call_rpc init_server '{"iface":"wg_s2","port":51829,"tunnel_cidr":"10.66.66.1/24","endpoint_host":"hub.example.com","mtu":1420,"auto_snat":1}')
RS="$RS" python3 - <<PY
import json, os
assert json.loads(os.environ["RS"])["ok"] is True
db = json.load(open("$FWG_UCI_DB"))
log = open("$FWG_LOG").read()
assert "ifdown wg0" in log, log
assert "wg0" not in db["network"], db["network"]
assert "fastwg_in_wg0" not in db["firewall"], db["firewall"]
assert not any(k.startswith("fastwg_snat_wg0_") for k in db["firewall"]), db["firewall"]
assert "wg0" not in db["firewall"]["cfg02dc81"]["network"], db["firewall"]["cfg02dc81"]
assert "wg_s2" in db["network"] and "fastwg_in_wg_s2" in db["firewall"]
assert db["network"]["fastwg_${PX_ID}"][".type"] == "wireguard_wg_s2"
print("PASS: server iface rename tears down old interface, rules, and zone binding")
PY

# Switch server -> client directly (without remove_config) and verify server state is cleaned
CLI_P1=$(PX_EXP="$PX_EXP" python3 -c "import json, os; p=json.loads(os.environ['PX_EXP'])['payload']; p['iface']='wg_c1'; print(json.dumps(p))")
IC1=$(call_rpc import_client "$CLI_P1")
IC1="$IC1" python3 - <<PY
import json, os
assert json.loads(os.environ["IC1"])["ok"] is True
db = json.load(open("$FWG_UCI_DB"))
assert "server" not in db["fastwg"], db["fastwg"]
assert not any(v.get(".type") == "peer" for v in db["fastwg"].values()), db["fastwg"]
assert "wg_s2" not in db["network"], db["network"]
assert "fastwg_${PX_ID}" not in db["network"], db["network"]
assert "fastwg_in_wg_s2" not in db["firewall"], db["firewall"]
assert not any(k.startswith("fastwg_snat_wg_s2_") for k in db["firewall"]), db["firewall"]
assert "wg_s2" not in db["firewall"]["cfg02dc81"]["network"]
assert "wg_c1" in db["network"] and "wg_c1" in db["firewall"]["cfg02dc81"]["network"]
print("PASS: import_client cleans up previous server role cleanly")
PY

# Rename client iface wg_c1 -> wg_c2 and verify old client iface is torn down
: > "$FWG_LOG"
CLI_P2=$(PX_EXP="$PX_EXP" python3 -c "import json, os; p=json.loads(os.environ['PX_EXP'])['payload']; p['iface']='wg_c2'; print(json.dumps(p))")
IC2=$(call_rpc import_client "$CLI_P2")
IC2="$IC2" python3 - <<PY
import json, os
assert json.loads(os.environ["IC2"])["ok"] is True
db = json.load(open("$FWG_UCI_DB"))
log = open("$FWG_LOG").read()
assert "ifdown wg_c1" in log, log
assert "wg_c1" not in db["network"], db["network"]
assert "wg_c1" not in db["firewall"]["cfg02dc81"]["network"]
assert "wg_c2" in db["network"] and "wg_c2" in db["firewall"]["cfg02dc81"]["network"]
print("PASS: client iface rename tears down old interface and zone binding")
PY

# Validation failure in init_server must NOT wipe existing client role
BAD_SRV=$(call_rpc init_server '{"iface":"wg0","port":99999,"tunnel_cidr":"10.66.66.1/24"}')
BAD_SRV="$BAD_SRV" python3 - <<PY
import json, os
assert json.loads(os.environ["BAD_SRV"])["ok"] is False
db = json.load(open("$FWG_UCI_DB"))
assert "client" in db["fastwg"] and "wg_c2" in db["network"]
print("PASS: failed init_server validation preserves existing client role")
PY

# Switch client -> server directly (without remove_config) and verify client state is cleaned
SW_SRV=$(call_rpc init_server '{"iface":"wg0","port":51828,"tunnel_cidr":"10.66.66.1/24","auto_snat":1}')
SW_SRV="$SW_SRV" python3 - <<PY
import json, os
assert json.loads(os.environ["SW_SRV"])["ok"] is True
db = json.load(open("$FWG_UCI_DB"))
assert "client" not in db["fastwg"], db["fastwg"]
assert "fastwg_srv" not in db["network"], db["network"]
assert "wg_c2" not in db["network"], db["network"]
assert "wg_c2" not in db["firewall"]["cfg02dc81"]["network"]
assert "wg0" in db["network"] and "wg0" in db["firewall"]["cfg02dc81"]["network"]
print("PASS: init_server cleans up previous client role cleanly")
PY

echo ""
echo "ALL 16 TESTS PASSED!"
