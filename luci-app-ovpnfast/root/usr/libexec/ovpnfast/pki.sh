#!/bin/sh
# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only
# Pure OpenSSL ECDSA (prime256v1) PKI + OpenVPN tls-crypt + native CRL helper (no easy-rsa)

OVPNF_DIR="${OVPNF_DIR:-/etc/ovpnfast}"
OVPNF_PKI_DIR="${OVPNF_PKI_DIR:-${OVPNF_DIR}/pki}"
OVPNF_CERT_DAYS="${OVPNF_CERT_DAYS:-3650}"

ovpnf_pki_ensure_dirs() {
	mkdir -p "$OVPNF_DIR" "${OVPNF_DIR}/ccd" "$OVPNF_PKI_DIR" "${OVPNF_PKI_DIR}/peers" "${OVPNF_PKI_DIR}/newcerts" 2>/dev/null || return 1
	chmod 700 "$OVPNF_DIR" "${OVPNF_DIR}/ccd" "$OVPNF_PKI_DIR" "${OVPNF_PKI_DIR}/peers" "${OVPNF_PKI_DIR}/newcerts" 2>/dev/null || true
	[ -f "${OVPNF_PKI_DIR}/index.txt" ] || (umask 077; : > "${OVPNF_PKI_DIR}/index.txt")
	[ -f "${OVPNF_PKI_DIR}/index.txt.attr" ] || (umask 077; printf 'unique_subject = no\n' > "${OVPNF_PKI_DIR}/index.txt.attr")
	[ -f "${OVPNF_PKI_DIR}/serial" ] || (umask 077; printf '01\n' > "${OVPNF_PKI_DIR}/serial")
	[ -f "${OVPNF_PKI_DIR}/crlnumber" ] || (umask 077; printf '01\n' > "${OVPNF_PKI_DIR}/crlnumber")
}

ovpnf_pki_write_openssl_cnf() {
	local cnf="${OVPNF_PKI_DIR}/openssl.cnf"
	(
		umask 077
		cat > "$cnf" <<-EOF
		[ ca ]
		default_ca = CA_default

		[ CA_default ]
		dir = ${OVPNF_PKI_DIR}
		certs = \$dir
		crl_dir = \$dir
		new_certs_dir = \$dir/newcerts
		database = \$dir/index.txt
		serial = \$dir/serial
		crlnumber = \$dir/crlnumber
		crl = \$dir/crl.pem
		certificate = \$dir/ca.crt
		private_key = \$dir/ca.key
		default_days = ${OVPNF_CERT_DAYS}
		default_crl_days = ${OVPNF_CERT_DAYS}
		default_md = sha256
		preserve = no
		policy = policy_any
		unique_subject = no
		crl_extensions = crl_ext

		[ policy_any ]
		commonName = supplied

		[ req ]
		default_md = sha256
		distinguished_name = req_dn
		prompt = no

		[ req_dn ]
		CN = OVPNFast

		[ v3_ca ]
		basicConstraints = critical,CA:TRUE
		keyUsage = critical,keyCertSign,cRLSign
		subjectKeyIdentifier = hash
		authorityKeyIdentifier = keyid:always,issuer

		[ v3_server ]
		basicConstraints = CA:FALSE
		keyUsage = digitalSignature,keyEncipherment
		extendedKeyUsage = serverAuth
		subjectKeyIdentifier = hash
		authorityKeyIdentifier = keyid,issuer

		[ v3_client ]
		basicConstraints = CA:FALSE
		keyUsage = digitalSignature
		extendedKeyUsage = clientAuth
		subjectKeyIdentifier = hash
		authorityKeyIdentifier = keyid,issuer

		[ crl_ext ]
		authorityKeyIdentifier = keyid:always
		EOF
	)
	chmod 600 "$cnf" 2>/dev/null || true
}

ovpnf_pki_gen_tlscrypt() {
	local out="${OVPNF_PKI_DIR}/tls-crypt.key" hex i line
	if command -v openvpn >/dev/null 2>&1; then
		if (umask 077; openvpn --genkey secret "$out" >/dev/null 2>&1); then
			chmod 600 "$out" 2>/dev/null || true
			return 0
		fi
		if (umask 077; openvpn --genkey --secret "$out" >/dev/null 2>&1); then
			chmod 600 "$out" 2>/dev/null || true
			return 0
		fi
	fi
	# POSIX fallback producing standard OpenVPN 2048-bit Static key V1 format
	hex="$(openssl rand -hex 256 2>/dev/null)" || return 1
	[ "${#hex}" -eq 512 ] || return 1
	(
		umask 077
		printf '%s\n' "# 2048 bit OpenVPN static key"
		printf '%s\n' "-----BEGIN OpenVPN Static key V1-----"
		i=0
		while [ "$i" -lt 16 ]; do
			line="$(printf '%s' "$hex" | cut -c "$((i * 32 + 1))-$((i * 32 + 32))")"
			printf '%s\n' "$line"
			i=$((i + 1))
		done
		printf '%s\n' "-----END OpenVPN Static key V1-----"
	) > "$out" || return 1
	chmod 600 "$out" 2>/dev/null || true
}

ovpnf_pki_gen_crl() {
	command -v openssl >/dev/null 2>&1 || return 1
	ovpnf_pki_ensure_dirs || return 1
	[ -f "${OVPNF_PKI_DIR}/ca.key" ] && [ -f "${OVPNF_PKI_DIR}/ca.crt" ] || return 1
	ovpnf_pki_write_openssl_cnf || return 1
	openssl ca -batch -config "${OVPNF_PKI_DIR}/openssl.cnf" -gencrl -out "${OVPNF_PKI_DIR}/crl.pem.tmp" >/dev/null 2>&1 || {
		rm -f "${OVPNF_PKI_DIR}/crl.pem.tmp" 2>/dev/null || true
		return 1
	}
	mv -f "${OVPNF_PKI_DIR}/crl.pem.tmp" "${OVPNF_PKI_DIR}/crl.pem"
	chmod 644 "${OVPNF_PKI_DIR}/crl.pem" 2>/dev/null || true
}

ovpnf_pki_ready() {
	[ -s "${OVPNF_PKI_DIR}/ca.crt" ] && [ -s "${OVPNF_PKI_DIR}/ca.key" ] && \
	[ -s "${OVPNF_PKI_DIR}/server.crt" ] && [ -s "${OVPNF_PKI_DIR}/server.key" ] && \
	[ -s "${OVPNF_PKI_DIR}/tls-crypt.key" ]
}

ovpnf_pki_sign_cert() {
	local key="$1" crt="$2" cn="$3" ext="$4" cnf="${OVPNF_PKI_DIR}/openssl.cnf" tmp_csr="${2}.csr"
	(umask 077; openssl ecparam -name prime256v1 -genkey -noout -out "$key" >/dev/null 2>&1) || return 1
	openssl req -new -key "$key" -out "$tmp_csr" -subj "/CN=${cn}" -config "$cnf" >/dev/null 2>&1 || { rm -f "$tmp_csr"; return 1; }
	openssl ca -batch -config "$cnf" -extensions "$ext" -notext -in "$tmp_csr" -out "$crt" >/dev/null 2>&1 || { rm -f "$tmp_csr"; return 1; }
	rm -f "$tmp_csr"
	chmod 600 "$key" 2>/dev/null || true
	chmod 644 "$crt" 2>/dev/null || true
}

ovpnf_pki_init() {
	local regen="${1:-0}" cnf="${OVPNF_PKI_DIR}/openssl.cnf"
	command -v openssl >/dev/null 2>&1 || return 1
	if [ "$regen" != "1" ] && ovpnf_pki_ready; then
		[ -s "${OVPNF_PKI_DIR}/crl.pem" ] || ovpnf_pki_gen_crl || return 1
		return 0
	fi

	if [ "$regen" = "1" ]; then
		rm -rf "${OVPNF_PKI_DIR}/newcerts" "${OVPNF_PKI_DIR}/peers" 2>/dev/null || true
		rm -f "${OVPNF_PKI_DIR}/index.txt" "${OVPNF_PKI_DIR}/index.txt.old" "${OVPNF_PKI_DIR}/index.txt.attr" \
			"${OVPNF_PKI_DIR}/index.txt.attr.old" "${OVPNF_PKI_DIR}/serial" "${OVPNF_PKI_DIR}/serial.old" \
			"${OVPNF_PKI_DIR}/crlnumber" "${OVPNF_PKI_DIR}/crlnumber.old" "${OVPNF_PKI_DIR}/crl.pem" \
			"${OVPNF_PKI_DIR}/ca.key" "${OVPNF_PKI_DIR}/ca.crt" \
			"${OVPNF_PKI_DIR}/server.key" "${OVPNF_PKI_DIR}/server.crt" \
			"${OVPNF_PKI_DIR}/tls-crypt.key" 2>/dev/null || true
	fi

	ovpnf_pki_ensure_dirs || return 1
	ovpnf_pki_write_openssl_cnf || return 1

	# Generate ECDSA P-256 CA
	(umask 077; openssl ecparam -name prime256v1 -genkey -noout -out "${OVPNF_PKI_DIR}/ca.key" >/dev/null 2>&1) || return 1
	openssl req -new -x509 -days "$OVPNF_CERT_DAYS" -key "${OVPNF_PKI_DIR}/ca.key" \
		-out "${OVPNF_PKI_DIR}/ca.crt" -subj "/CN=OVPNFast-CA" \
		-config "$cnf" -extensions v3_ca >/dev/null 2>&1 || return 1
	chmod 600 "${OVPNF_PKI_DIR}/ca.key" 2>/dev/null || true
	chmod 644 "${OVPNF_PKI_DIR}/ca.crt" 2>/dev/null || true

	ovpnf_pki_sign_cert "${OVPNF_PKI_DIR}/server.key" "${OVPNF_PKI_DIR}/server.crt" "OVPNFast-Server" "v3_server" || return 1
	ovpnf_pki_gen_tlscrypt || return 1
	ovpnf_pki_gen_crl || return 1
}

ovpnf_pki_revoke_peer() {
	local peer_id="$1" cert="${OVPNF_PKI_DIR}/peers/${1}/client.crt"
	[ -s "$cert" ] || return 0
	[ -s "${OVPNF_PKI_DIR}/ca.key" ] && [ -s "${OVPNF_PKI_DIR}/ca.crt" ] || return 0
	ovpnf_pki_ensure_dirs || return 1
	ovpnf_pki_write_openssl_cnf || return 1
	openssl ca -batch -config "${OVPNF_PKI_DIR}/openssl.cnf" -revoke "$cert" >/dev/null 2>&1 || true
	ovpnf_pki_gen_crl || return 1
}

ovpnf_pki_issue_peer() {
	local peer_id="$1" pdir="${OVPNF_PKI_DIR}/peers/${1}"
	command -v openssl >/dev/null 2>&1 && ovpnf_pki_ready || return 1
	ovpnf_pki_ensure_dirs && ovpnf_pki_write_openssl_cnf || return 1

	# Revoke previous certificate for this peer CN if re-issuing
	[ -s "${pdir}/client.crt" ] && ovpnf_pki_revoke_peer "$peer_id"
	mkdir -p "$pdir" && chmod 700 "$pdir"
	rm -f "${pdir}/client.key" "${pdir}/client.crt" "${pdir}/client.crt.csr" 2>/dev/null || true
	ovpnf_pki_sign_cert "${pdir}/client.key" "${pdir}/client.crt" "$peer_id" "v3_client" || return 1
}

ovpnf_pki_wipe_peer_key() {
	local peer_id="$1"
	rm -f "${OVPNF_PKI_DIR}/peers/${peer_id}/client.key" 2>/dev/null || true
}

ovpnf_pki_delete_peer() {
	local peer_id="$1" revoke="${2:-1}"
	[ "$revoke" = "1" ] && ovpnf_pki_revoke_peer "$peer_id"
	rm -rf "${OVPNF_PKI_DIR}/peers/${peer_id}" 2>/dev/null || true
}

ovpnf_pki_peer_has_key() {
	[ -s "${OVPNF_PKI_DIR}/peers/${1}/client.key" ] && [ -s "${OVPNF_PKI_DIR}/peers/${1}/client.crt" ]
}

ovpnf_pki_cert_fingerprint() {
	local cert="${1:-${OVPNF_PKI_DIR}/ca.crt}"
	[ -s "$cert" ] || return 0
	openssl x509 -in "$cert" -noout -fingerprint -sha256 2>/dev/null | sed 's/^[^=]*=//' | tr -d ':'
}

ovpnf_pki_cert_enddate() {
	local cert="${1:-${OVPNF_PKI_DIR}/ca.crt}"
	[ -s "$cert" ] || return 0
	openssl x509 -in "$cert" -noout -enddate 2>/dev/null | sed 's/^notAfter=//'
}
