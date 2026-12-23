#!/bin/sh
# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only
# Pure OpenSSL ECDSA (prime256v1) PKI + OpenVPN tls-crypt + native CRL helper (no easy-rsa)

FOVPN_DIR="${FOVPN_DIR:-/etc/fastovpn}"
FOVPN_PKI_DIR="${FOVPN_PKI_DIR:-${FOVPN_DIR}/pki}"
FOVPN_CERT_DAYS="${FOVPN_CERT_DAYS:-3650}"

fovpn_pki_ensure_dirs() {
	mkdir -p "$FOVPN_DIR" "${FOVPN_DIR}/ccd" "$FOVPN_PKI_DIR" "${FOVPN_PKI_DIR}/peers" "${FOVPN_PKI_DIR}/newcerts" 2>/dev/null || return 1
	chmod 700 "$FOVPN_DIR" "${FOVPN_DIR}/ccd" "$FOVPN_PKI_DIR" "${FOVPN_PKI_DIR}/peers" "${FOVPN_PKI_DIR}/newcerts" 2>/dev/null || true
	[ -f "${FOVPN_PKI_DIR}/index.txt" ] || (umask 077; : > "${FOVPN_PKI_DIR}/index.txt")
	[ -f "${FOVPN_PKI_DIR}/index.txt.attr" ] || (umask 077; printf 'unique_subject = no\n' > "${FOVPN_PKI_DIR}/index.txt.attr")
	[ -f "${FOVPN_PKI_DIR}/serial" ] || (umask 077; printf '01\n' > "${FOVPN_PKI_DIR}/serial")
	[ -f "${FOVPN_PKI_DIR}/crlnumber" ] || (umask 077; printf '01\n' > "${FOVPN_PKI_DIR}/crlnumber")
}

fovpn_pki_write_openssl_cnf() {
	local cnf="${FOVPN_PKI_DIR}/openssl.cnf"
	(
		umask 077
		cat > "$cnf" <<-EOF
		[ ca ]
		default_ca = CA_default

		[ CA_default ]
		dir = ${FOVPN_PKI_DIR}
		certs = \$dir
		crl_dir = \$dir
		new_certs_dir = \$dir/newcerts
		database = \$dir/index.txt
		serial = \$dir/serial
		crlnumber = \$dir/crlnumber
		crl = \$dir/crl.pem
		certificate = \$dir/ca.crt
		private_key = \$dir/ca.key
		default_days = ${FOVPN_CERT_DAYS}
		default_crl_days = ${FOVPN_CERT_DAYS}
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
		CN = FastOVPN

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

fovpn_pki_gen_tlscrypt() {
	local out="${FOVPN_PKI_DIR}/tls-crypt.key" hex i line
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

fovpn_pki_gen_crl() {
	command -v openssl >/dev/null 2>&1 || return 1
	fovpn_pki_ensure_dirs || return 1
	[ -f "${FOVPN_PKI_DIR}/ca.key" ] && [ -f "${FOVPN_PKI_DIR}/ca.crt" ] || return 1
	fovpn_pki_write_openssl_cnf || return 1
	openssl ca -batch -config "${FOVPN_PKI_DIR}/openssl.cnf" -gencrl -out "${FOVPN_PKI_DIR}/crl.pem.tmp" >/dev/null 2>&1 || {
		rm -f "${FOVPN_PKI_DIR}/crl.pem.tmp" 2>/dev/null || true
		return 1
	}
	mv -f "${FOVPN_PKI_DIR}/crl.pem.tmp" "${FOVPN_PKI_DIR}/crl.pem"
	chmod 644 "${FOVPN_PKI_DIR}/crl.pem" 2>/dev/null || true
}

fovpn_pki_ready() {
	[ -s "${FOVPN_PKI_DIR}/ca.crt" ] && [ -s "${FOVPN_PKI_DIR}/ca.key" ] && \
	[ -s "${FOVPN_PKI_DIR}/server.crt" ] && [ -s "${FOVPN_PKI_DIR}/server.key" ] && \
	[ -s "${FOVPN_PKI_DIR}/tls-crypt.key" ]
}

fovpn_pki_sign_cert() {
	local key="$1" crt="$2" cn="$3" ext="$4" cnf="${FOVPN_PKI_DIR}/openssl.cnf" tmp_csr="${2}.csr"
	(umask 077; openssl ecparam -name prime256v1 -genkey -noout -out "$key" >/dev/null 2>&1) || return 1
	openssl req -new -key "$key" -out "$tmp_csr" -subj "/CN=${cn}" -config "$cnf" >/dev/null 2>&1 || { rm -f "$tmp_csr"; return 1; }
	openssl ca -batch -config "$cnf" -extensions "$ext" -notext -in "$tmp_csr" -out "$crt" >/dev/null 2>&1 || { rm -f "$tmp_csr"; return 1; }
	rm -f "$tmp_csr"
	chmod 600 "$key" 2>/dev/null || true
	chmod 644 "$crt" 2>/dev/null || true
}

fovpn_pki_init() {
	local regen="${1:-0}" cnf="${FOVPN_PKI_DIR}/openssl.cnf"
	command -v openssl >/dev/null 2>&1 || return 1
	if [ "$regen" != "1" ] && fovpn_pki_ready; then
		[ -s "${FOVPN_PKI_DIR}/crl.pem" ] || fovpn_pki_gen_crl || return 1
		return 0
	fi

	if [ "$regen" = "1" ]; then
		rm -rf "${FOVPN_PKI_DIR}/newcerts" "${FOVPN_PKI_DIR}/peers" 2>/dev/null || true
		rm -f "${FOVPN_PKI_DIR}/index.txt" "${FOVPN_PKI_DIR}/index.txt.old" "${FOVPN_PKI_DIR}/index.txt.attr" \
			"${FOVPN_PKI_DIR}/index.txt.attr.old" "${FOVPN_PKI_DIR}/serial" "${FOVPN_PKI_DIR}/serial.old" \
			"${FOVPN_PKI_DIR}/crlnumber" "${FOVPN_PKI_DIR}/crlnumber.old" "${FOVPN_PKI_DIR}/crl.pem" \
			"${FOVPN_PKI_DIR}/ca.key" "${FOVPN_PKI_DIR}/ca.crt" \
			"${FOVPN_PKI_DIR}/server.key" "${FOVPN_PKI_DIR}/server.crt" \
			"${FOVPN_PKI_DIR}/tls-crypt.key" 2>/dev/null || true
	fi

	fovpn_pki_ensure_dirs || return 1
	fovpn_pki_write_openssl_cnf || return 1

	# Generate ECDSA P-256 CA
	(umask 077; openssl ecparam -name prime256v1 -genkey -noout -out "${FOVPN_PKI_DIR}/ca.key" >/dev/null 2>&1) || return 1
	openssl req -new -x509 -days "$FOVPN_CERT_DAYS" -key "${FOVPN_PKI_DIR}/ca.key" \
		-out "${FOVPN_PKI_DIR}/ca.crt" -subj "/CN=FastOVPN-CA" \
		-config "$cnf" -extensions v3_ca >/dev/null 2>&1 || return 1
	chmod 600 "${FOVPN_PKI_DIR}/ca.key" 2>/dev/null || true
	chmod 644 "${FOVPN_PKI_DIR}/ca.crt" 2>/dev/null || true

	fovpn_pki_sign_cert "${FOVPN_PKI_DIR}/server.key" "${FOVPN_PKI_DIR}/server.crt" "FastOVPN-Server" "v3_server" || return 1
	fovpn_pki_gen_tlscrypt || return 1
	fovpn_pki_gen_crl || return 1
}

fovpn_pki_revoke_peer() {
	local peer_id="$1" cert="${FOVPN_PKI_DIR}/peers/${1}/client.crt"
	[ -s "$cert" ] || return 0
	[ -s "${FOVPN_PKI_DIR}/ca.key" ] && [ -s "${FOVPN_PKI_DIR}/ca.crt" ] || return 0
	fovpn_pki_ensure_dirs || return 1
	fovpn_pki_write_openssl_cnf || return 1
	openssl ca -batch -config "${FOVPN_PKI_DIR}/openssl.cnf" -revoke "$cert" >/dev/null 2>&1 || true
	fovpn_pki_gen_crl || return 1
}

fovpn_pki_issue_peer() {
	local peer_id="$1" pdir="${FOVPN_PKI_DIR}/peers/${1}"
	command -v openssl >/dev/null 2>&1 && fovpn_pki_ready || return 1
	fovpn_pki_ensure_dirs && fovpn_pki_write_openssl_cnf || return 1

	# Revoke previous certificate for this peer CN if re-issuing
	[ -s "${pdir}/client.crt" ] && fovpn_pki_revoke_peer "$peer_id"
	mkdir -p "$pdir" && chmod 700 "$pdir"
	rm -f "${pdir}/client.key" "${pdir}/client.crt" "${pdir}/client.crt.csr" 2>/dev/null || true
	fovpn_pki_sign_cert "${pdir}/client.key" "${pdir}/client.crt" "$peer_id" "v3_client" || return 1
}

fovpn_pki_wipe_peer_key() {
	local peer_id="$1"
	rm -f "${FOVPN_PKI_DIR}/peers/${peer_id}/client.key" 2>/dev/null || true
}

fovpn_pki_delete_peer() {
	local peer_id="$1" revoke="${2:-1}"
	[ "$revoke" = "1" ] && fovpn_pki_revoke_peer "$peer_id"
	rm -rf "${FOVPN_PKI_DIR}/peers/${peer_id}" 2>/dev/null || true
}

fovpn_pki_peer_has_key() {
	[ -s "${FOVPN_PKI_DIR}/peers/${1}/client.key" ] && [ -s "${FOVPN_PKI_DIR}/peers/${1}/client.crt" ]
}

fovpn_pki_cert_fingerprint() {
	local cert="${1:-${FOVPN_PKI_DIR}/ca.crt}"
	[ -s "$cert" ] || return 0
	openssl x509 -in "$cert" -noout -fingerprint -sha256 2>/dev/null | sed 's/^[^=]*=//' | tr -d ':'
}

fovpn_pki_cert_enddate() {
	local cert="${1:-${FOVPN_PKI_DIR}/ca.crt}"
	[ -s "$cert" ] || return 0
	openssl x509 -in "$cert" -noout -enddate 2>/dev/null | sed 's/^notAfter=//'
}
