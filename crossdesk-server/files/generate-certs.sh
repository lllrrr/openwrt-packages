#!/bin/sh
set -eu

# OpenWrt BusyBox ash/sh compatible self-signed CA + SAN server certificate generator.
# Usage: generate-certs.sh <PRIMARY_HOST_OR_IP> <OUTPUT_DIR> [EXTRA_IPS_CSV] [EXTRA_DOMAINS_CSV]

if [ "$#" -lt 1 ] || [ "$#" -gt 4 ]; then
	echo "Usage: $0 <PRIMARY_HOST_OR_IP> [OUTPUT_DIR] [EXTRA_IPS_CSV] [EXTRA_DOMAINS_CSV]" >&2
	exit 1
fi

PRIMARY_HOST="$1"
OUTPUT_DIR="${2:-$(pwd)}"
EXTRA_IPS="${3:-}"
EXTRA_DOMAINS="${4:-}"

if ! command -v openssl >/dev/null 2>&1; then
	echo "ERROR: openssl CLI not found (install openssl-util)" >&2
	exit 1
fi

is_valid_san_token() {
	case "$1" in
		*[!0-9A-Za-z._:-]*|"") return 1 ;;
		*) return 0 ;;
	esac
}

is_ipv4() {
	ip="$1"
	case "$ip" in
		*[!0-9.]*|""|.*|*.|*..*) return 1 ;;
	esac
	old_ifs="$IFS"
	IFS="."
	set -- $ip
	IFS="$old_ifs"
	[ "$#" -eq 4 ] || return 1
	for oct in "$1" "$2" "$3" "$4"; do
		[ -n "$oct" ] || return 1
		[ "$oct" -ge 0 ] 2>/dev/null && [ "$oct" -le 255 ] 2>/dev/null || return 1
	done
	return 0
}

is_ipv6() {
	case "$1" in
		*:*)
			case "$1" in
				*[!0-9a-fA-F:]*) return 1 ;;
				*) return 0 ;;
			esac
			;;
		*) return 1 ;;
	esac
}

san_list=""

append_san() {
	entry="$1"
	[ -n "$entry" ] || return 0
	case ",$san_list," in
		*",$entry,"*) return 0 ;;
	esac
	if [ -z "$san_list" ]; then
		san_list="$entry"
	else
		san_list="$san_list,$entry"
	fi
}

add_host_auto() {
	host="$1"
	[ -n "$host" ] || return 0
	is_valid_san_token "$host" || {
		echo "ERROR: invalid host/IP character in '${host}'" >&2
		exit 1
	}
	if is_ipv4 "$host" || is_ipv6 "$host"; then
		append_san "IP:$host"
	else
		append_san "DNS:$host"
	fi
}

add_csv_items() {
	kind="$1"
	csv="$2"
	[ -n "$csv" ] || return 0
	old_ifs="$IFS"
	IFS=","
	for item in $csv; do
		item="$(printf '%s' "$item" | tr -d ' \t\r\n')"
		[ -n "$item" ] || continue
		is_valid_san_token "$item" || {
			echo "ERROR: invalid SAN entry '${item}'" >&2
			exit 1
		}
		append_san "${kind}:${item}"
	done
	IFS="$old_ifs"
}

add_host_auto "$PRIMARY_HOST"
add_csv_items "IP" "$EXTRA_IPS"
add_csv_items "DNS" "$EXTRA_DOMAINS"

if [ -z "$san_list" ]; then
	echo "ERROR: no valid host or IP provided for SAN" >&2
	exit 1
fi

mkdir -p "$OUTPUT_DIR"
STAGE_DIR="$(mktemp -d "${OUTPUT_DIR}/.gen.XXXXXX")"
chmod 0700 "$STAGE_DIR"

cleanup() {
	rm -rf "$STAGE_DIR"
}
trap cleanup EXIT INT TERM

ROOT_KEY="${STAGE_DIR}/api.crossdesk.cn_root.key"
ROOT_CERT="${STAGE_DIR}/api.crossdesk.cn_root.crt"
SERVER_KEY="${STAGE_DIR}/api.crossdesk.cn.key"
SERVER_CSR="${STAGE_DIR}/api.crossdesk.cn.csr"
SERVER_LEAF="${STAGE_DIR}/api.crossdesk.cn_leaf.crt"
SERVER_BUNDLE="${STAGE_DIR}/api.crossdesk.cn_bundle.crt"
ROOT_CNF="${STAGE_DIR}/root.cnf"
SAN_CNF="${STAGE_DIR}/san.cnf"
ROOT_SRL="${STAGE_DIR}/api.crossdesk.cn_root.srl"

SUBJ="/C=CN/ST=Zhejiang/L=Hangzhou/O=CrossDesk/OU=CrossDesk/CN=${PRIMARY_HOST}"

cat > "$ROOT_CNF" <<EOF
[ req ]
distinguished_name = req_distinguished_name
x509_extensions = v3_ca
prompt = no

[ req_distinguished_name ]
C = CN
ST = Zhejiang
L = Hangzhou
O = CrossDesk
OU = CrossDesk
CN = CrossDesk Self-Signed Root CA

[ v3_ca ]
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always,issuer
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
EOF

cat > "$SAN_CNF" <<EOF
[ req ]
default_bits = 2048
distinguished_name = req_distinguished_name
req_extensions = req_ext
prompt = no

[ req_distinguished_name ]
C = CN
ST = Zhejiang
L = Hangzhou
O = CrossDesk
OU = CrossDesk
CN = ${PRIMARY_HOST}

[ req_ext ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = ${san_list}
EOF

umask 077
openssl genrsa -out "$ROOT_KEY" 4096 >/dev/null 2>&1
openssl req -x509 -new -nodes -key "$ROOT_KEY" -sha256 -days 3650 \
	-out "$ROOT_CERT" -config "$ROOT_CNF" -extensions v3_ca

openssl genrsa -out "$SERVER_KEY" 2048 >/dev/null 2>&1
openssl req -new -key "$SERVER_KEY" -out "$SERVER_CSR" -subj "$SUBJ"
openssl x509 -req -in "$SERVER_CSR" -CA "$ROOT_CERT" -CAkey "$ROOT_KEY" \
	-CAcreateserial -CAserial "$ROOT_SRL" -out "$SERVER_LEAF" \
	-days 825 -sha256 -extfile "$SAN_CNF" -extensions req_ext

cat "$SERVER_LEAF" "$ROOT_CERT" > "$SERVER_BUNDLE"

# Verify leaf certificate signature & key pair modulus match before atomic publish
openssl verify -CAfile "$ROOT_CERT" "$SERVER_LEAF" >/dev/null
cert_pub="$(openssl x509 -in "$SERVER_LEAF" -noout -pubkey | openssl sha256)"
key_pub="$(openssl pkey -in "$SERVER_KEY" -pubout | openssl sha256)"
if [ "$cert_pub" != "$key_pub" ]; then
	echo "ERROR: generated certificate and key mismatch" >&2
	exit 1
fi

chmod 0600 "$SERVER_KEY"
chmod 0644 "$ROOT_CERT" "$SERVER_BUNDLE"

mv -f "$SERVER_KEY" "${OUTPUT_DIR}/api.crossdesk.cn.key"
mv -f "$ROOT_CERT" "${OUTPUT_DIR}/api.crossdesk.cn_root.crt"
mv -f "$SERVER_BUNDLE" "${OUTPUT_DIR}/api.crossdesk.cn_bundle.crt"

echo "CrossDesk self-signed certificates generated successfully:"
echo "  SAN:              ${san_list}"
echo "  Client root cert: ${OUTPUT_DIR}/api.crossdesk.cn_root.crt  <-- import this file on clients"
echo "  Server bundle:    ${OUTPUT_DIR}/api.crossdesk.cn_bundle.crt"
echo "  Server key:       ${OUTPUT_DIR}/api.crossdesk.cn.key"
