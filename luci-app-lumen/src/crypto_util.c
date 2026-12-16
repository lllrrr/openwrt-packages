/* SPDX-License-Identifier: MIT */
/*
 * crypto_util.c - OpenSSL 3 native cryptographic primitives & TLS context builder
 * Uses pure OpenSSL 3 EVP_PKEY / HMAC / X509 APIs (zero deprecated EC_KEY_* calls).
 */
#include "lumend.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <sys/stat.h>
#include <unistd.h>

#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/pem.h>
#include <openssl/err.h>
#include <openssl/rand.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>
#include <openssl/ecdsa.h>
#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/asn1.h>

static void hex_encode(const uint8_t *in, size_t len, char *out)
{
	static const char hex[] = "0123456789abcdef";
	for (size_t i = 0; i < len; i++) {
		out[i * 2] = hex[(in[i] >> 4) & 0x0f];
		out[i * 2 + 1] = hex[in[i] & 0x0f];
	}
	out[len * 2] = '\0';
}

static int hex_nibble(char c)
{
	if (c >= '0' && c <= '9') return c - '0';
	if (c >= 'a' && c <= 'f') return c - 'a' + 10;
	if (c >= 'A' && c <= 'F') return c - 'A' + 10;
	return -1;
}

/* 证书 id 会直接拼进 /etc/lumen/certs/<id>/ 与状态文件键名，
 * 只允许字母数字、下划线、连字符，长度 1..32，杜绝路径穿越 */
bool lumen_safe_id(const char *s)
{
	if (!s || !s[0] || strlen(s) > 32)
		return false;
	for (const char *p = s; *p; p++) {
		if (!isalnum((unsigned char)*p) && *p != '_' && *p != '-')
			return false;
	}
	return true;
}

static int hex_decode(const char *hex, uint8_t *out, size_t max_out)
{
	size_t slen = strlen(hex);
	if (slen % 2 != 0 || slen / 2 > max_out)
		return -1;
	for (size_t i = 0; i < slen / 2; i++) {
		int hi = hex_nibble(hex[i * 2]);
		int lo = hex_nibble(hex[i * 2 + 1]);
		if (hi < 0 || lo < 0)
			return -1;
		out[i] = (uint8_t)((hi << 4) | lo);
	}
	return (int)(slen / 2);
}

static size_t b64url_encode(const uint8_t *in, size_t len, char *out, size_t out_sz)
{
	if (out_sz < ((len + 2) / 3) * 4 + 2)
		return 0;
	int n = EVP_EncodeBlock((unsigned char *)out, in, (int)len);
	if (n < 0) {
		out[0] = '\0';
		return 0;
	}
	size_t w = 0;
	for (int i = 0; i < n; i++) {
		char c = out[i];
		if (c == '=')
			break;
		if (c == '+') c = '-';
		else if (c == '/') c = '_';
		out[w++] = c;
	}
	out[w] = '\0';
	return w;
}

void lumen_sha256_hex_buf(const void *data, size_t len, char out_hex[65])
{
	uint8_t d[32];
	unsigned int dlen = 0;
	EVP_Digest(data ? data : "", len, d, &dlen, EVP_sha256(), NULL);
	hex_encode(d, 32, out_hex);
}

void lumen_hmac_sha256_hex_buf(const void *key, size_t klen, const void *msg, size_t mlen, char out_hex[65])
{
	uint8_t mac[32];
	unsigned int outlen = 0;
	HMAC(EVP_sha256(), key, (int)klen, (const unsigned char *)(msg ? msg : ""), mlen, mac, &outlen);
	hex_encode(mac, 32, out_hex);
}

int lumen_hmac_sha256_hexkey_buf(const char *hex_key, const void *msg, size_t mlen, char out_hex[65])
{
	uint8_t kbin[128];
	int klen = hex_decode(hex_key, kbin, sizeof(kbin));
	if (klen < 0)
		return -1;
	lumen_hmac_sha256_hex_buf(kbin, (size_t)klen, msg, mlen, out_hex);
	return 0;
}

void lumen_hmac_sha1_b64_buf(const char *key, const char *msg, char out_b64[64])
{
	uint8_t mac[20];
	unsigned int mlen = 0;
	HMAC(EVP_sha1(), key, (int)strlen(key), (const unsigned char *)msg, strlen(msg), mac, &mlen);
	EVP_EncodeBlock((unsigned char *)out_b64, mac, (int)mlen);
}

static EVP_PKEY *load_ec_privkey(const char *key_path)
{
	FILE *fp = fopen(key_path, "r");
	if (!fp) return NULL;
	EVP_PKEY *pkey = PEM_read_PrivateKey(fp, NULL, NULL, NULL);
	fclose(fp);
	return pkey;
}

int lumen_acme_keygen_file(const char *key_pem)
{
	EVP_PKEY *pkey = EVP_EC_gen("P-256");
	if (!pkey) return -1;
	umask(0077);
	FILE *fp = fopen(key_pem, "w");
	if (!fp) {
		EVP_PKEY_free(pkey);
		return -1;
	}
	int ok = PEM_write_PrivateKey(fp, pkey, NULL, NULL, 0, NULL, NULL);
	fclose(fp);
	chmod(key_pem, 0600);
	EVP_PKEY_free(pkey);
	return ok == 1 ? 0 : -1;
}

int lumen_acme_jwk_info(const char *key_pem, const char *token_opt, char *jwk_out, size_t jwk_sz,
                        char *key_auth_out, size_t ka_sz, char *dns01_out, size_t d01_sz)
{
	EVP_PKEY *pkey = load_ec_privkey(key_pem);
	if (!pkey) return -1;

	BIGNUM *bn_x = NULL, *bn_y = NULL;
	uint8_t xb[32], yb[32];
	char x_b64[64], y_b64[64], jwk[256], thumb[64];
	int rc = -1;

	if (EVP_PKEY_get_bn_param(pkey, OSSL_PKEY_PARAM_EC_PUB_X, &bn_x) != 1 ||
	    EVP_PKEY_get_bn_param(pkey, OSSL_PKEY_PARAM_EC_PUB_Y, &bn_y) != 1)
		goto out;
	if (BN_bn2binpad(bn_x, xb, 32) != 32 || BN_bn2binpad(bn_y, yb, 32) != 32)
		goto out;
	if (!b64url_encode(xb, 32, x_b64, sizeof(x_b64)) || !b64url_encode(yb, 32, y_b64, sizeof(y_b64)))
		goto out;

	int n = snprintf(jwk, sizeof(jwk), "{\"crv\":\"P-256\",\"kty\":\"EC\",\"x\":\"%s\",\"y\":\"%s\"}", x_b64, y_b64);
	if (n <= 0 || (size_t)n >= sizeof(jwk))
		goto out;
	if (jwk_out && jwk_sz > 0)
		snprintf(jwk_out, jwk_sz, "%s", jwk);

	uint8_t dig[32];
	unsigned int dlen = 0;
	if (EVP_Digest(jwk, (size_t)n, dig, &dlen, EVP_sha256(), NULL) != 1 || dlen != 32)
		goto out;
	b64url_encode(dig, 32, thumb, sizeof(thumb));

	if (token_opt && token_opt[0]) {
		char ka[512];
		int kn = snprintf(ka, sizeof(ka), "%s.%s", token_opt, thumb);
		if (key_auth_out && ka_sz > 0)
			snprintf(key_auth_out, ka_sz, "%s", ka);
		if (dns01_out && d01_sz > 0) {
			uint8_t td[32];
			unsigned int tlen = 0;
			EVP_Digest(ka, (size_t)kn, td, &tlen, EVP_sha256(), NULL);
			b64url_encode(td, 32, dns01_out, d01_sz);
		}
	}
	rc = 0;
out:
	BN_free(bn_x);
	BN_free(bn_y);
	EVP_PKEY_free(pkey);
	return rc;
}

char *lumen_acme_sign_jws_alloc(const char *key_pem, const char *prot_json, const char *payload_or_null)
{
	EVP_PKEY *pkey = load_ec_privkey(key_pem);
	if (!pkey || !prot_json) {
		EVP_PKEY_free(pkey);
		return NULL;
	}

	size_t prot_len = strlen(prot_json);
	size_t pay_len = payload_or_null ? strlen(payload_or_null) : 0;
	size_t prot_b64_sz = ((prot_len + 2) / 3) * 4 + 8;
	size_t pay_b64_sz = ((pay_len + 2) / 3) * 4 + 8;

	char *prot_b64 = malloc(prot_b64_sz);
	char *pay_b64 = calloc(1, pay_b64_sz);
	char *sign_in = NULL;
	char *out_jws = NULL;
	if (!prot_b64 || !pay_b64)
		goto out;

	b64url_encode((const uint8_t *)prot_json, prot_len, prot_b64, prot_b64_sz);
	if (payload_or_null)
		b64url_encode((const uint8_t *)payload_or_null, pay_len, pay_b64, pay_b64_sz);

	size_t sin_len = strlen(prot_b64) + 1 + strlen(pay_b64);
	sign_in = malloc(sin_len + 1);
	if (!sign_in)
		goto out;
	snprintf(sign_in, sin_len + 1, "%s.%s", prot_b64, pay_b64);

	EVP_MD_CTX *mctx = EVP_MD_CTX_new();
	uint8_t der_sig[128];
	size_t der_len = sizeof(der_sig);
	if (mctx &&
	    EVP_DigestSignInit(mctx, NULL, EVP_sha256(), NULL, pkey) == 1 &&
	    EVP_DigestSign(mctx, der_sig, &der_len, (const uint8_t *)sign_in, sin_len) == 1) {
		const unsigned char *p = der_sig;
		ECDSA_SIG *esig = d2i_ECDSA_SIG(NULL, &p, (long)der_len);
		if (esig) {
			const BIGNUM *r = NULL, *s = NULL;
			ECDSA_SIG_get0(esig, &r, &s);
			uint8_t rs[64];
			if (r && s && BN_bn2binpad(r, rs, 32) == 32 && BN_bn2binpad(s, rs + 32, 32) == 32) {
				char sig_b64[128];
				b64url_encode(rs, 64, sig_b64, sizeof(sig_b64));
				size_t jlen = sin_len + strlen(sig_b64) + 64;
				out_jws = malloc(jlen);
				if (out_jws) {
					snprintf(out_jws, jlen,
						"{\"protected\":\"%s\",\"payload\":\"%s\",\"signature\":\"%s\"}",
						prot_b64, pay_b64, sig_b64);
				}
			}
			ECDSA_SIG_free(esig);
		}
	}
	EVP_MD_CTX_free(mctx);

out:
	free(sign_in);
	free(prot_b64);
	free(pay_b64);
	EVP_PKEY_free(pkey);
	return out_jws;
}

char *lumen_acme_make_csr_alloc(const char *key_pem, const char *domains_csv)
{
	EVP_PKEY *pkey = load_ec_privkey(key_pem);
	if (!pkey || !domains_csv) {
		EVP_PKEY_free(pkey);
		return NULL;
	}

	char dom_copy[1024];
	snprintf(dom_copy, sizeof(dom_copy), "%s", domains_csv);
	char san_val[2048] = {0};
	char primary_cn[128] = {0};
	size_t san_off = 0;
	char *saveptr = NULL;
	for (char *tok = strtok_r(dom_copy, ",; ", &saveptr); tok; tok = strtok_r(NULL, ",; ", &saveptr)) {
		if (!tok[0]) continue;
		if (!primary_cn[0])
			snprintf(primary_cn, sizeof(primary_cn), "%s", tok);
		int w = snprintf(san_val + san_off, sizeof(san_val) - san_off, "%sDNS:%s", san_off ? "," : "", tok);
		if (w > 0 && san_off + (size_t)w < sizeof(san_val))
			san_off += (size_t)w;
	}

	char *csr_b64 = NULL;
	if (!primary_cn[0]) {
		EVP_PKEY_free(pkey);
		return NULL;
	}

	X509_REQ *req = X509_REQ_new();
	X509_NAME *subj = X509_NAME_new();
	STACK_OF(X509_EXTENSION) *exts = sk_X509_EXTENSION_new_null();
	if (req && subj && exts) {
		X509_REQ_set_version(req, 0);
		X509_NAME_add_entry_by_txt(subj, "CN", MBSTRING_ASC, (const unsigned char *)primary_cn, -1, -1, 0);
		X509_REQ_set_subject_name(req, subj);
		X509_REQ_set_pubkey(req, pkey);

		X509V3_CTX v3ctx;
		X509V3_set_ctx_nodb(&v3ctx);
		X509V3_set_ctx(&v3ctx, NULL, NULL, req, NULL, 0);
		X509_EXTENSION *ext = X509V3_EXT_conf_nid(NULL, &v3ctx, NID_subject_alt_name, san_val);
		if (ext) {
			sk_X509_EXTENSION_push(exts, ext);
			X509_REQ_add_extensions(req, exts);
			if (X509_REQ_sign(req, pkey, EVP_sha256()) > 0) {
				unsigned char *der = NULL;
				int der_len = i2d_X509_REQ(req, &der);
				if (der && der_len > 0) {
					size_t b64_sz = (((size_t)der_len + 2) / 3) * 4 + 8;
					csr_b64 = malloc(b64_sz);
					if (csr_b64)
						b64url_encode(der, (size_t)der_len, csr_b64, b64_sz);
					OPENSSL_free(der);
				}
			}
		}
	}
	sk_X509_EXTENSION_pop_free(exts, X509_EXTENSION_free);
	X509_NAME_free(subj);
	X509_REQ_free(req);
	EVP_PKEY_free(pkey);
	return csr_b64;
}

static int asn1_time_to_epoch(const ASN1_TIME *t, time_t *out_epoch, char *iso_buf, size_t iso_sz)
{
	struct tm tm_utc;
	memset(&tm_utc, 0, sizeof(tm_utc));
	if (!t || ASN1_TIME_to_tm(t, &tm_utc) != 1)
		return -1;
	snprintf(iso_buf, iso_sz, "%04d-%02d-%02d %02d:%02d:%02d UTC",
		tm_utc.tm_year + 1900, tm_utc.tm_mon + 1, tm_utc.tm_mday,
		tm_utc.tm_hour, tm_utc.tm_min, tm_utc.tm_sec);
	*out_epoch = timegm(&tm_utc);
	return 0;
}

static void extract_cert_domains(X509 *cert, char domains[][128], int *cnt, int max_domains)
{
	*cnt = 0;
	GENERAL_NAMES *sans = X509_get_ext_d2i(cert, NID_subject_alt_name, NULL, NULL);
	if (sans) {
		int num = sk_GENERAL_NAME_num(sans);
		for (int i = 0; i < num && *cnt < max_domains; i++) {
			const GENERAL_NAME *gn = sk_GENERAL_NAME_value(sans, i);
			if (gn->type == GEN_DNS && gn->d.dNSName) {
				const unsigned char *data = ASN1_STRING_get0_data(gn->d.dNSName);
				int len = ASN1_STRING_length(gn->d.dNSName);
				if (data && len > 0 && len < 127) {
					memcpy(domains[*cnt], data, (size_t)len);
					domains[*cnt][len] = '\0';
					for (int k = 0; k < len; k++)
						domains[*cnt][k] = (char)tolower((unsigned char)domains[*cnt][k]);
					(*cnt)++;
				}
			}
		}
		GENERAL_NAMES_free(sans);
	}
	if (*cnt == 0 && max_domains > 0) {
		X509_NAME *subj = X509_get_subject_name(cert);
		if (subj) {
			char cn[128] = {0};
			if (X509_NAME_get_text_by_NID(subj, NID_commonName, cn, sizeof(cn)) > 0) {
				for (size_t k = 0; cn[k]; k++)
					cn[k] = (char)tolower((unsigned char)cn[k]);
				snprintf(domains[0], 128, "%s", cn);
				*cnt = 1;
			}
		}
	}
}

struct json_object *lumen_cert_info_json(const char *cert_pem)
{
	struct json_object *obj = json_object_new_object();
	FILE *fp = fopen(cert_pem, "r");
	if (!fp) {
		json_object_object_add(obj, "ok", json_object_new_boolean(0));
		json_object_object_add(obj, "error", json_object_new_string("cannot open certificate"));
		return obj;
	}
	X509 *cert = PEM_read_X509(fp, NULL, NULL, NULL);
	fclose(fp);
	if (!cert) {
		json_object_object_add(obj, "ok", json_object_new_boolean(0));
		json_object_object_add(obj, "error", json_object_new_string("invalid PEM certificate"));
		return obj;
	}

	char cn[128] = {0}, issuer_cn[128] = {0};
	X509_NAME *subj = X509_get_subject_name(cert);
	X509_NAME *iss = X509_get_issuer_name(cert);
	if (subj) X509_NAME_get_text_by_NID(subj, NID_commonName, cn, sizeof(cn));
	if (iss) X509_NAME_get_text_by_NID(iss, NID_commonName, issuer_cn, sizeof(issuer_cn));

	char domains[LUMEN_MAX_CERT_DOMAINS][128];
	int dcnt = 0;
	extract_cert_domains(cert, domains, &dcnt, LUMEN_MAX_CERT_DOMAINS);

	time_t nb = 0, na = 0, now = time(NULL);
	char nb_iso[64] = {0}, na_iso[64] = {0};
	asn1_time_to_epoch(X509_get0_notBefore(cert), &nb, nb_iso, sizeof(nb_iso));
	asn1_time_to_epoch(X509_get0_notAfter(cert), &na, na_iso, sizeof(na_iso));
	long days_left = na > 0 ? (long)((na - now) / 86400) : -999;
	long days_elapsed = (nb > 0 && now >= nb) ? (long)((now - nb) / 86400) : 0;

	json_object_object_add(obj, "ok", json_object_new_boolean(1));
	json_object_object_add(obj, "cn", json_object_new_string(cn));
	json_object_object_add(obj, "issuer", json_object_new_string(issuer_cn));
	json_object_object_add(obj, "not_before_str", json_object_new_string(nb_iso));
	json_object_object_add(obj, "not_after_str", json_object_new_string(na_iso));
	json_object_object_add(obj, "not_before", json_object_new_int64((int64_t)nb));
	json_object_object_add(obj, "not_after", json_object_new_int64((int64_t)na));
	json_object_object_add(obj, "days_left", json_object_new_int64(days_left));
	json_object_object_add(obj, "days_elapsed", json_object_new_int64(days_elapsed));

	struct json_object *darr = json_object_new_array();
	for (int i = 0; i < dcnt; i++)
		json_object_array_add(darr, json_object_new_string(domains[i]));
	json_object_object_add(obj, "domains", darr);

	X509_free(cert);
	return obj;
}

static void add_x509_v3_ext(X509 *cert, int nid, const char *val)
{
	X509V3_CTX v3ctx;
	X509V3_set_ctx_nodb(&v3ctx);
	X509V3_set_ctx(&v3ctx, cert, cert, NULL, NULL, 0);
	X509_EXTENSION *ext = X509V3_EXT_conf_nid(NULL, &v3ctx, nid, val);
	if (ext) {
		X509_add_ext(cert, ext, -1);
		X509_EXTENSION_free(ext);
	}
}

static void apply_nonblock_ssl_modes(SSL_CTX *ctx)
{
	/*
	 * Essential for non-blocking epoll streaming with dynamic realloc/memmove buffers:
	 *   - ENABLE_PARTIAL_WRITE: accept partial SSL_write progress on tight WAN windows
	 *   - ACCEPT_MOVING_WRITE_BUFFER: allow realloc()/memmove() between WANT_WRITE retries
	 *   - RELEASE_BUFFERS: return idle 32 KiB per-SSL record buffers to keep RSS tiny
	 */
	SSL_CTX_set_mode(ctx,
		SSL_MODE_ENABLE_PARTIAL_WRITE |
		SSL_MODE_ACCEPT_MOVING_WRITE_BUFFER |
		SSL_MODE_RELEASE_BUFFERS);
	SSL_CTX_sess_set_cache_size(ctx, 64);
}

SSL_CTX *lumen_create_fallback_ssl_ctx(void)
{
	SSL_CTX *ctx = SSL_CTX_new(TLS_server_method());
	if (!ctx) return NULL;
	SSL_CTX_set_min_proto_version(ctx, TLS1_2_VERSION);
	SSL_CTX_set_options(ctx, SSL_OP_SINGLE_ECDH_USE | SSL_OP_NO_COMPRESSION);
	apply_nonblock_ssl_modes(ctx);

	EVP_PKEY *pkey = EVP_EC_gen("P-256");
	X509 *x509 = X509_new();
	if (!pkey || !x509) {
		EVP_PKEY_free(pkey);
		X509_free(x509);
		SSL_CTX_free(ctx);
		return NULL;
	}
	X509_set_version(x509, 2);

	uint64_t rnd_ser = 0;
	if (RAND_bytes((unsigned char *)&rnd_ser, sizeof(rnd_ser)) != 1 || rnd_ser == 0)
		rnd_ser = (uint64_t)time(NULL);
	ASN1_INTEGER_set_uint64(X509_get_serialNumber(x509), (rnd_ser & 0x7fffffffffffffffULL) | 1ULL);

	X509_gmtime_adj(X509_getm_notBefore(x509), -3600);
	X509_gmtime_adj(X509_getm_notAfter(x509), 315360000L);
	X509_set_pubkey(x509, pkey);
	X509_NAME *name = X509_get_subject_name(x509);
	X509_NAME_add_entry_by_txt(name, "CN", MBSTRING_ASC, (const unsigned char *)"lumen.local", -1, -1, 0);
	X509_set_issuer_name(x509, name);

	add_x509_v3_ext(x509, NID_basic_constraints, "CA:FALSE");
	add_x509_v3_ext(x509, NID_key_usage, "digitalSignature,keyEncipherment");
	add_x509_v3_ext(x509, NID_ext_key_usage, "serverAuth");
	add_x509_v3_ext(x509, NID_subject_alt_name, "DNS:lumen.local,DNS:localhost,IP:127.0.0.1,IP:::1");

	if (X509_sign(x509, pkey, EVP_sha256()) <= 0 ||
	    SSL_CTX_use_certificate(ctx, x509) != 1 ||
	    SSL_CTX_use_PrivateKey(ctx, pkey) != 1) {
		EVP_PKEY_free(pkey);
		X509_free(x509);
		SSL_CTX_free(ctx);
		return NULL;
	}
	EVP_PKEY_free(pkey);
	X509_free(x509);
	return ctx;
}

SSL_CTX *lumen_create_cert_ssl_ctx(const char *cert_path, const char *key_path, char domains[][128], int *domain_cnt, int max_domains)
{
	SSL_CTX *ctx = SSL_CTX_new(TLS_server_method());
	if (!ctx) return NULL;
	SSL_CTX_set_min_proto_version(ctx, TLS1_2_VERSION);
	SSL_CTX_set_options(ctx, SSL_OP_SINGLE_ECDH_USE | SSL_OP_NO_COMPRESSION);
	apply_nonblock_ssl_modes(ctx);

	if (SSL_CTX_use_certificate_chain_file(ctx, cert_path) != 1 ||
	    SSL_CTX_use_PrivateKey_file(ctx, key_path, SSL_FILETYPE_PEM) != 1 ||
	    SSL_CTX_check_private_key(ctx) != 1) {
		SSL_CTX_free(ctx);
		return NULL;
	}

	if (domains && domain_cnt) {
		*domain_cnt = 0;
		FILE *fp = fopen(cert_path, "r");
		if (fp) {
			X509 *leaf = PEM_read_X509(fp, NULL, NULL, NULL);
			fclose(fp);
			if (leaf) {
				extract_cert_domains(leaf, domains, domain_cnt, max_domains);
				X509_free(leaf);
			}
		}
	}
	return ctx;
}

SSL_CTX *lumen_create_client_ssl_ctx(bool insecure)
{
	SSL_CTX *ctx = SSL_CTX_new(TLS_client_method());
	if (!ctx) return NULL;
	SSL_CTX_set_min_proto_version(ctx, TLS1_2_VERSION);
	apply_nonblock_ssl_modes(ctx);
	if (insecure) {
		SSL_CTX_set_verify(ctx, SSL_VERIFY_NONE, NULL);
	} else {
		SSL_CTX_set_verify(ctx, SSL_VERIFY_PEER, NULL);
		SSL_CTX_set_default_verify_paths(ctx);
		if (access("/etc/ssl/certs/ca-certificates.crt", R_OK) == 0)
			SSL_CTX_load_verify_locations(ctx, "/etc/ssl/certs/ca-certificates.crt", NULL);
	}
	return ctx;
}

int lumen_crypto_cli(int argc, char **argv)
{
	if (argc >= 3 && strcmp(argv[1], "cert-info") == 0) {
		struct json_object *j = lumen_cert_info_json(argv[2]);
		puts(json_object_to_json_string_ext(j, JSON_C_TO_STRING_PLAIN));
		json_object_put(j);
		return 0;
	}
	return 1;
}
