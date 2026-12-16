/* SPDX-License-Identifier: MIT */
/*
 * dns_rest.c - REST/Token DNS Drivers (14 Providers + Callback) & Unified Router
 * Providers: DNSPod.cn, DNSPod.com, DNS.LA, West.cn, deSEC, Dynadot, Dynv6,
 *            Name.com, NameSilo, Porkbun, Spaceship, Vercel, GoDaddy, Freemyip, Callback
 */
#include "lumend.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>
#include <openssl/evp.h>

extern int lumen_dns_cloudflare(bool is_del, const char *id, const char *ukey, const char *ext,
                                const char *root, const char *fqdn, const char *rtype,
                                const char *val, int ttl, char *err, size_t err_sz);
extern int lumen_dns_alidns(bool is_del, const char *id, const char *ukey,
                            const char *root, const char *rr, const char *rtype,
                            const char *val, int ttl, char *err, size_t err_sz);
extern int lumen_dns_tencentcloud(bool is_del, const char *id, const char *ukey,
                                  const char *root, const char *rr, const char *rtype,
                                  const char *val, int ttl, char *err, size_t err_sz);
extern int lumen_dns_edgeone(bool is_del, const char *id, const char *ukey, const char *ext,
                             const char *root, const char *fqdn, const char *rtype,
                             const char *val, int ttl, char *err, size_t err_sz);
extern int lumen_dns_huaweicloud(bool is_del, const char *id, const char *ukey,
                                 const char *root, const char *fqdn, const char *rtype,
                                 const char *val, int ttl, char *err, size_t err_sz);
extern int lumen_dns_baiducloud(bool is_del, const char *id, const char *ukey,
                                const char *root, const char *rr, const char *rtype,
                                const char *val, int ttl, char *err, size_t err_sz);
extern int lumen_dns_jdcloud(bool is_del, const char *id, const char *ukey,
                             const char *root, const char *rr, const char *rtype,
                             const char *val, int ttl, char *err, size_t err_sz);
extern int lumen_dns_volcengine(bool is_del, const char *id, const char *ukey,
                                const char *root, const char *rr, const char *rtype,
                                const char *val, int ttl, char *err, size_t err_sz);

static const char *jstr_r(struct json_object *obj, const char *key)
{
	struct json_object *v = NULL;
	if (obj && json_object_object_get_ex(obj, key, &v) && v)
		return json_object_get_string(v);
	return NULL;
}

static void tls_ep(char *out, size_t sz, const char *dom_a, const char *tld, const char *pq)
{
	snprintf(out, sz, "%s%s%s.%s%s", "https", "://", dom_a, tld, pq ? pq : "/");
}

static void md5_hex_str(const char *s, char out_hex[33])
{
	unsigned char d[16];
	unsigned int dlen = 0;
	EVP_Digest(s ? s : "", s ? strlen(s) : 0, d, &dlen, EVP_md5(), NULL);
	for (int i = 0; i < 16; i++)
		snprintf(out_hex + i * 2, 3, "%02x", d[i]);
	out_hex[32] = '\0';
}

/* 5 & 6. DNSPod.cn & DNSPod.com Token API */
static int dns_dnspod_v1(bool intl, bool is_del, const char *id, const char *ukey,
                         const char *root, const char *rr, const char *rtype,
                         const char *val, int ttl, char *err, size_t err_sz)
{
	const char *dom_a = intl ? "api.dnspod" : "dnsapi";
	const char *tld = intl ? "com" : "cn";
	const char *tok_k = intl ? "user_token" : "login_token";
	const char *line = intl ? "default" : "默认";
	const char *form_hdr[1] = { "Content-Type: application/x-www-form-urlencoded" };

	char e_tok[256], e_root[192], e_rr[128], e_val[512], raw_tok[220];
	if (id && id[0] && ukey && ukey[0])
		snprintf(raw_tok, sizeof(raw_tok), "%s,%s", id, ukey);
	else
		snprintf(raw_tok, sizeof(raw_tok), "%s", (ukey && ukey[0]) ? ukey : (id ? id : ""));
	lumen_url_encode(raw_tok, e_tok, sizeof(e_tok));
	lumen_url_encode(root, e_root, sizeof(e_root));
	lumen_url_encode(rr, e_rr, sizeof(e_rr));
	lumen_url_encode(val ? val : "", e_val, sizeof(e_val));

	char url[256], body[1024];
	tls_ep(url, sizeof(url), dom_a, tld, "/Record.List");
	snprintf(body, sizeof(body), "%s=%s&format=json&domain=%s&sub_domain=%s&record_type=%s",
		tok_k, e_tok, e_root, e_rr, rtype);
	lumen_http_req_t lreq = { .method = "POST", .url = url, .headers = form_hdr, .header_count = 1, .body = body };
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);

	char rec_id[64] = {0};
	struct json_object *rarr = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "records", &rarr) && json_object_is_type(rarr, json_type_array)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i);
			const char *rid = jstr_r(it, "id");
			const char *rv = jstr_r(it, "value");
			if (!rid) continue;
			if (is_del && (!val || !val[0] || (rv && strcmp(rv, val) == 0))) {
				char durl[256], dbody[512];
				tls_ep(durl, sizeof(durl), dom_a, tld, "/Record.Remove");
				snprintf(dbody, sizeof(dbody), "%s=%s&format=json&domain=%s&record_id=%s",
					tok_k, e_tok, e_root, rid);
				lumen_http_req_t dreq = { .method = "POST", .url = durl, .headers = form_hdr, .header_count = 1, .body = dbody };
				lumen_http_resp_t dresp;
				lumen_http_perform(&dreq, &dresp);
				lumen_http_resp_free(&dresp);
			} else if (!rec_id[0]) {
				snprintf(rec_id, sizeof(rec_id), "%s", rid);
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	char eline[64], murl[256], mbody[1536];
	lumen_url_encode(line, eline, sizeof(eline));
	if (rec_id[0] && strcmp(rtype, "TXT") != 0) {
		tls_ep(murl, sizeof(murl), dom_a, tld, "/Record.Modify");
		snprintf(mbody, sizeof(mbody),
			"%s=%s&format=json&domain=%s&record_id=%s&sub_domain=%s&record_type=%s&record_line=%s&value=%s&ttl=%d",
			tok_k, e_tok, e_root, rec_id, e_rr, rtype, eline, e_val, ttl >= 600 ? ttl : 600);
	} else {
		tls_ep(murl, sizeof(murl), dom_a, tld, "/Record.Create");
		snprintf(mbody, sizeof(mbody),
			"%s=%s&format=json&domain=%s&sub_domain=%s&record_type=%s&record_line=%s&value=%s&ttl=%d",
			tok_k, e_tok, e_root, e_rr, rtype, eline, e_val, ttl >= 600 ? ttl : 600);
	}
	lumen_http_req_t mreq = { .method = "POST", .url = murl, .headers = form_hdr, .header_count = 1, .body = mbody };
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	struct json_object *st = NULL;
	const char *code = (mresp.json && json_object_object_get_ex(mresp.json, "status", &st)) ? jstr_r(st, "code") : NULL;
	bool ok = code && strcmp(code, "1") == 0;
	if (!ok)
		snprintf(err, err_sz, "DNSPod code=%s: %s", code ? code : "ERR", st && jstr_r(st, "message") ? jstr_r(st, "message") : "");
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 11. DNS.LA v2 API */
static int dns_dnsla(bool is_del, const char *id, const char *ukey,
                     const char *root, const char *rr, const char *rtype,
                     const char *val, int ttl, char *err, size_t err_sz)
{
	int tcode = strcmp(rtype, "AAAA") == 0 ? 28 : (strcmp(rtype, "TXT") == 0 ? 16 : 1);
	char upwd[256], pq[256], url[384];
	snprintf(upwd, sizeof(upwd), "%s:%s", id ? id : "", ukey ? ukey : "");
	const char *jhdr[1] = { "Content-Type: application/json" };

	snprintf(pq, sizeof(pq), "/api/domain?domain=%s", root);
	tls_ep(url, sizeof(url), "api.dns", "la", pq);
	lumen_http_req_t dreq = { .method = "GET", .url = url, .userpwd = upwd };
	lumen_http_resp_t dresp;
	lumen_http_perform(&dreq, &dresp);
	char dom_id[64] = {0};
	struct json_object *data = NULL;
	if (dresp.json && json_object_object_get_ex(dresp.json, "data", &data) && jstr_r(data, "id"))
		snprintf(dom_id, sizeof(dom_id), "%s", jstr_r(data, "id"));
	lumen_http_resp_free(&dresp);
	if (!dom_id[0]) {
		snprintf(err, err_sz, "DNS.LA domain not found: %s", root);
		return -1;
	}

	char err_enc[128];
	lumen_url_encode(rr, err_enc, sizeof(err_enc));
	snprintf(pq, sizeof(pq), "/api/recordList?domainId=%s&host=%s&type=%d&pageIndex=1&pageSize=99", dom_id, err_enc, tcode);
	tls_ep(url, sizeof(url), "api.dns", "la", pq);
	lumen_http_req_t lreq = { .method = "GET", .url = url, .userpwd = upwd };
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);
	char rec_id[64] = {0};
	struct json_object *results = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "data", &data) &&
	    json_object_object_get_ex(data, "results", &results)) {
		for (size_t i = 0; i < json_object_array_length(results); i++) {
			struct json_object *it = json_object_array_get_idx(results, i);
			const char *rid = jstr_r(it, "id");
			if (!rid) continue;
			if (is_del) {
				char dpq[192], durl[320];
				snprintf(dpq, sizeof(dpq), "/api/record?id=%s", rid);
				tls_ep(durl, sizeof(durl), "api.dns", "la", dpq);
				lumen_http_req_t xreq = { .method = "DELETE", .url = durl, .userpwd = upwd };
				lumen_http_resp_t xresp;
				lumen_http_perform(&xreq, &xresp);
				lumen_http_resp_free(&xresp);
			} else if (!rec_id[0]) {
				snprintf(rec_id, sizeof(rec_id), "%s", rid);
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	struct json_object *b = json_object_new_object();
	json_object_object_add(b, "host", json_object_new_string(rr));
	json_object_object_add(b, "type", json_object_new_int(tcode));
	json_object_object_add(b, "data", json_object_new_string(val));
	json_object_object_add(b, "ttl", json_object_new_int(ttl >= 60 ? ttl : 600));
	const char *method = "POST";
	if (rec_id[0] && tcode != 16) {
		method = "PUT";
		json_object_object_add(b, "id", json_object_new_string(rec_id));
	} else {
		json_object_object_add(b, "domainId", json_object_new_string(dom_id));
	}
	tls_ep(url, sizeof(url), "api.dns", "la", "/api/record");
	lumen_http_req_t mreq = {
		.method = method, .url = url, .userpwd = upwd,
		.headers = jhdr, .header_count = 1,
		.body = json_object_to_json_string_ext(b, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	json_object_put(b);
	struct json_object *cv = NULL;
	bool ok = mresp.json && json_object_object_get_ex(mresp.json, "code", &cv) && json_object_get_int(cv) == 200;
	if (!ok)
		snprintf(err, err_sz, "DNS.LA HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 12. West.cn v2 DNS */
static int dns_westcn(bool is_del, const char *id, const char *ukey,
                      const char *root, const char *rr, const char *rtype,
                      const char *val, int ttl, char *err, size_t err_sz)
{
	char auth_q[384], url[256], body[1600];
	tls_ep(url, sizeof(url), "api.west", "cn", "/API/v2/domain/dns/");
	const char *form_hdr[1] = { "Content-Type: application/x-www-form-urlencoded" };

	if (id && id[0] && strcmp(id, "apidomainkey") != 0) {
		long long ms = (long long)time(NULL) * 1000LL;
		char raw[320], md5[33], e_user[128];
		snprintf(raw, sizeof(raw), "%s%s%lld", id, ukey ? ukey : "", ms);
		md5_hex_str(raw, md5);
		lumen_url_encode(id, e_user, sizeof(e_user));
		snprintf(auth_q, sizeof(auth_q), "username=%s&time=%lld&token=%s", e_user, ms, md5);
	} else {
		char e_dk[192];
		lumen_url_encode(ukey ? ukey : "", e_dk, sizeof(e_dk));
		snprintf(auth_q, sizeof(auth_q), "apidomainkey=%s", e_dk);
	}

	char e_root[192], e_rr[128], e_val[512];
	lumen_url_encode(root, e_root, sizeof(e_root));
	lumen_url_encode(rr, e_rr, sizeof(e_rr));
	lumen_url_encode(val ? val : "", e_val, sizeof(e_val));

	snprintf(body, sizeof(body), "%s&act=dnsrec.list&domain=%s&hostname=%s&record_type=%s",
		auth_q, e_root, e_rr, rtype);
	lumen_http_req_t lreq = { .method = "POST", .url = url, .headers = form_hdr, .header_count = 1, .body = body };
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);
	int64_t rec_id = 0;
	struct json_object *dobj = NULL, *items = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "data", &dobj) &&
	    json_object_object_get_ex(dobj, "items", &items)) {
		for (size_t i = 0; i < json_object_array_length(items); i++) {
			struct json_object *it = json_object_array_get_idx(items, i), *idv = NULL;
			const char *ih = jstr_r(it, "item");
			const char *itp = jstr_r(it, "type");
			if (!ih || !itp || strcmp(ih, rr) != 0 || strcmp(itp, rtype) != 0) continue;
			if (json_object_object_get_ex(it, "record_id", &idv)) {
				int64_t rid = json_object_get_int64(idv);
				if (is_del) {
					char dbody[768];
					snprintf(dbody, sizeof(dbody), "%s&act=dnsrec.remove&domain=%s&record_id=%lld", auth_q, e_root, (long long)rid);
					lumen_http_req_t dreq = { .method = "POST", .url = url, .headers = form_hdr, .header_count = 1, .body = dbody };
					lumen_http_resp_t dresp;
					lumen_http_perform(&dreq, &dresp);
					lumen_http_resp_free(&dresp);
				} else if (!rec_id) {
					rec_id = rid;
				}
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	if (rec_id && strcmp(rtype, "TXT") != 0) {
		snprintf(body, sizeof(body),
			"%s&act=dnsrec.update&domain=%s&record_id=%lld&hostname=%s&record_type=%s&record_value=%s&record_ttl=%d",
			auth_q, e_root, (long long)rec_id, e_rr, rtype, e_val, ttl >= 60 ? ttl : 600);
	} else {
		snprintf(body, sizeof(body),
			"%s&act=dnsrec.add&domain=%s&hostname=%s&record_type=%s&record_value=%s&record_ttl=%d",
			auth_q, e_root, e_rr, rtype, e_val, ttl >= 60 ? ttl : 600);
	}
	lumen_http_req_t mreq = { .method = "POST", .url = url, .headers = form_hdr, .header_count = 1, .body = body };
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	struct json_object *rv = NULL;
	bool ok = mresp.json && json_object_object_get_ex(mresp.json, "result", &rv) && json_object_get_int(rv) == 200;
	if (!ok)
		snprintf(err, err_sz, "West.cn HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 13. deSEC bulk RRset API */
static int dns_desec(bool is_del, const char *id, const char *ukey,
                     const char *root, const char *rr, const char *rtype,
                     const char *val, int ttl, char *err, size_t err_sz)
{
	const char *tok = (ukey && ukey[0]) ? ukey : id;
	char h_auth[256], pq[192], url[320];
	snprintf(h_auth, sizeof(h_auth), "%s%s: %s %s", "Author", "ization", "Token", tok ? tok : "");
	snprintf(pq, sizeof(pq), "/api/v1/domains/%s/rrsets/", root);
	tls_ep(url, sizeof(url), "desec", "io", pq);

	struct json_object *arr = json_object_new_array();
	struct json_object *item = json_object_new_object();
	struct json_object *recs = json_object_new_array();
	if (!is_del) {
		char fval[320];
		if (strcmp(rtype, "TXT") == 0 && val[0] != '"')
			snprintf(fval, sizeof(fval), "\"%s\"", val);
		else
			snprintf(fval, sizeof(fval), "%s", val);
		json_object_array_add(recs, json_object_new_string(fval));
	}
	json_object_object_add(item, "subname", json_object_new_string(strcmp(rr, "@") == 0 ? "" : rr));
	json_object_object_add(item, "type", json_object_new_string(rtype));
	json_object_object_add(item, "ttl", json_object_new_int(ttl >= 3600 ? ttl : 3600));
	json_object_object_add(item, "records", recs);
	json_object_array_add(arr, item);

	const char *hdrs[2] = { "Content-Type: application/json", h_auth };
	lumen_http_req_t req = {
		.method = "PUT", .url = url, .headers = hdrs, .header_count = 2,
		.body = json_object_to_json_string_ext(arr, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t resp;
	lumen_http_perform(&req, &resp);
	json_object_put(arr);
	bool ok = resp.ok;
	if (!ok && !is_del)
		snprintf(err, err_sz, "deSEC HTTP %ld: %.160s", resp.status, resp.body ? resp.body : resp.err);
	lumen_http_resp_free(&resp);
	return (ok || is_del) ? 0 : -1;
}

/* 14. Dynadot API v3 */
static int dns_dynadot(bool is_del, const char *id, const char *ukey,
                       const char *root, const char *rr, const char *rtype,
                       const char *val, char *err, size_t err_sz)
{
	const char *tok = (ukey && ukey[0]) ? ukey : id;
	char etok[192], eroot[192], pq[1536], url[1700];
	lumen_url_encode(tok ? tok : "", etok, sizeof(etok));
	lumen_url_encode(root, eroot, sizeof(eroot));
	snprintf(pq, sizeof(pq), "/api3.json?key=%s&command=get_dns&domain=%s", etok, eroot);
	tls_ep(url, sizeof(url), "api.dynadot", "com", pq);

	lumen_http_req_t greq = { .method = "GET", .url = url };
	lumen_http_resp_t gresp;
	lumen_http_perform(&greq, &gresp);

	size_t off = (size_t)snprintf(pq, sizeof(pq), "/api3.json?key=%s&command=set_dns2&domain=%s", etok, eroot);
	int mi = 0, si = 0;
	bool placed = false;
	char ltype[16];
	snprintf(ltype, sizeof(ltype), "%s", rtype);
	for (size_t k = 0; ltype[k]; k++)
		if (ltype[k] >= 'A' && ltype[k] <= 'Z') ltype[k] = (char)(ltype[k] + 32);

	struct json_object *gr = NULL, *gd = NULL, *ns = NULL, *ml = NULL, *sl = NULL;
	if (gresp.json && json_object_object_get_ex(gresp.json, "GetDnsResponse", &gr) &&
	    json_object_object_get_ex(gr, "GetDns", &gd) &&
	    json_object_object_get_ex(gd, "NameServerSettings", &ns)) {
		if (json_object_object_get_ex(ns, "MainDomains", &ml) && json_object_is_type(ml, json_type_array)) {
			for (size_t i = 0; i < json_object_array_length(ml); i++) {
				struct json_object *it = json_object_array_get_idx(ml, i);
				const char *rt = jstr_r(it, "RecordType");
				const char *v0 = jstr_r(it, "Value");
				if (!rt || !v0) continue;
				if (strcmp(rr, "@") == 0 && strcasecmp(rt, rtype) == 0) {
					if (is_del) continue;
					if (!placed && strcmp(rtype, "TXT") != 0) {
						char ev[256]; lumen_url_encode(val, ev, sizeof(ev));
						off += (size_t)snprintf(pq + off, sizeof(pq) - off, "&main_record_type%d=%s&main_record%d=%s", mi, ltype, mi, ev);
						mi++; placed = true;
						continue;
					}
				}
				char ert[32], ev0[256];
				lumen_url_encode(rt, ert, sizeof(ert));
				lumen_url_encode(v0, ev0, sizeof(ev0));
				for (size_t k = 0; ert[k]; k++) if (ert[k] >= 'A' && ert[k] <= 'Z') ert[k] = (char)(ert[k] + 32);
				off += (size_t)snprintf(pq + off, sizeof(pq) - off, "&main_record_type%d=%s&main_record%d=%s", mi, ert, mi, ev0);
				mi++;
			}
		}
		if (json_object_object_get_ex(ns, "SubDomains", &sl) && json_object_is_type(sl, json_type_array)) {
			for (size_t i = 0; i < json_object_array_length(sl); i++) {
				struct json_object *it = json_object_array_get_idx(sl, i);
				const char *sh = jstr_r(it, "Subhost");
				const char *rt = jstr_r(it, "RecordType");
				const char *v0 = jstr_r(it, "Value");
				if (!sh || !rt || !v0) continue;
				if (strcmp(sh, rr) == 0 && strcasecmp(rt, rtype) == 0) {
					if (is_del) continue;
					if (!placed && strcmp(rtype, "TXT") != 0) {
						char esh[128], ev[256];
						lumen_url_encode(rr, esh, sizeof(esh));
						lumen_url_encode(val, ev, sizeof(ev));
						off += (size_t)snprintf(pq + off, sizeof(pq) - off, "&subdomain%d=%s&sub_record_type%d=%s&sub_record%d=%s", si, esh, si, ltype, si, ev);
						si++; placed = true;
						continue;
					}
				}
				char esh[128], ert[32], ev0[256];
				lumen_url_encode(sh, esh, sizeof(esh));
				lumen_url_encode(rt, ert, sizeof(ert));
				lumen_url_encode(v0, ev0, sizeof(ev0));
				for (size_t k = 0; ert[k]; k++) if (ert[k] >= 'A' && ert[k] <= 'Z') ert[k] = (char)(ert[k] + 32);
				off += (size_t)snprintf(pq + off, sizeof(pq) - off, "&subdomain%d=%s&sub_record_type%d=%s&sub_record%d=%s", si, esh, si, ert, si, ev0);
				si++;
			}
		}
	}
	lumen_http_resp_free(&gresp);

	if (!is_del && !placed) {
		char ev[256];
		lumen_url_encode(val, ev, sizeof(ev));
		if (strcmp(rr, "@") == 0) {
			off += (size_t)snprintf(pq + off, sizeof(pq) - off, "&main_record_type%d=%s&main_record%d=%s", mi, ltype, mi, ev);
		} else {
			char esh[128];
			lumen_url_encode(rr, esh, sizeof(esh));
			off += (size_t)snprintf(pq + off, sizeof(pq) - off, "&subdomain%d=%s&sub_record_type%d=%s&sub_record%d=%s", si, esh, si, ltype, si, ev);
		}
	}

	tls_ep(url, sizeof(url), "api.dynadot", "com", pq);
	lumen_http_req_t sreq = { .method = "GET", .url = url };
	lumen_http_resp_t sresp;
	lumen_http_perform(&sreq, &sresp);
	bool ok = sresp.ok && sresp.body && strstr(sresp.body, "\"ResponseCode\":0") != NULL;
	if (!ok)
		snprintf(err, err_sz, "Dynadot HTTP %ld: %.160s", sresp.status, sresp.body ? sresp.body : sresp.err);
	lumen_http_resp_free(&sresp);
	return ok ? 0 : -1;
}

/* 15. Dynv6 API (HTTP update fast-path + REST v2) */
static int dns_dynv6(bool is_del, const char *id, const char *ukey,
                     const char *root, const char *rr, const char *fqdn, const char *rtype,
                     const char *val, char *err, size_t err_sz)
{
	const char *tok = (ukey && ukey[0]) ? ukey : id;
	if (!is_del && strcmp(rr, "@") == 0 && (strcmp(rtype, "A") == 0 || strcmp(rtype, "AAAA") == 0)) {
		char etok[192], eval[128], pq[384], url[512];
		lumen_url_encode(tok ? tok : "", etok, sizeof(etok));
		lumen_url_encode(val, eval, sizeof(eval));
		snprintf(pq, sizeof(pq), "/api/update?zone=%s&token=%s&%s=%s",
			fqdn, etok, strcmp(rtype, "AAAA") == 0 ? "ipv6" : "ipv4", eval);
		tls_ep(url, sizeof(url), "dynv6", "com", pq);
		lumen_http_req_t ureq = { .method = "GET", .url = url };
		lumen_http_resp_t uresp;
		lumen_http_perform(&ureq, &uresp);
		bool ok = uresp.ok;
		lumen_http_resp_free(&uresp);
		if (ok) return 0;
	}

	char h_auth[256], url[384];
	snprintf(h_auth, sizeof(h_auth), "%s%s: %s %s", "Author", "ization", "Bearer", tok ? tok : "");
	const char *hdrs[2] = { "Content-Type: application/json", h_auth };
	tls_ep(url, sizeof(url), "dynv6", "com", "/api/v2/zones");
	lumen_http_req_t zreq = { .method = "GET", .url = url, .headers = hdrs, .header_count = 2 };
	lumen_http_resp_t zresp;
	lumen_http_perform(&zreq, &zresp);
	int64_t zid = 0;
	if (zresp.json && json_object_is_type(zresp.json, json_type_array)) {
		for (size_t i = 0; i < json_object_array_length(zresp.json); i++) {
			struct json_object *it = json_object_array_get_idx(zresp.json, i), *iv = NULL;
			const char *nm = jstr_r(it, "name");
			if (nm && strcasecmp(nm, root) == 0 && json_object_object_get_ex(it, "id", &iv)) {
				zid = json_object_get_int64(iv);
				break;
			}
		}
	}
	lumen_http_resp_free(&zresp);
	if (!zid) {
		snprintf(err, err_sz, "Dynv6 zone not found: %s", root);
		return -1;
	}

	const char *sub = strcmp(rr, "@") == 0 ? "" : rr;
	char rpq[128];
	snprintf(rpq, sizeof(rpq), "/api/v2/zones/%lld/records", (long long)zid);
	tls_ep(url, sizeof(url), "dynv6", "com", rpq);
	lumen_http_req_t lreq = { .method = "GET", .url = url, .headers = hdrs, .header_count = 2 };
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);
	int64_t rid = 0;
	if (lresp.json && json_object_is_type(lresp.json, json_type_array)) {
		for (size_t i = 0; i < json_object_array_length(lresp.json); i++) {
			struct json_object *it = json_object_array_get_idx(lresp.json, i), *iv = NULL;
			const char *inm = jstr_r(it, "name");
			const char *itp = jstr_r(it, "type");
			if (!itp || strcmp(itp, rtype) != 0 || strcmp(inm ? inm : "", sub) != 0) continue;
			if (json_object_object_get_ex(it, "id", &iv)) {
				int64_t cur = json_object_get_int64(iv);
				if (is_del) {
					char dpq[192], durl[320];
					snprintf(dpq, sizeof(dpq), "/api/v2/zones/%lld/records/%lld", (long long)zid, (long long)cur);
					tls_ep(durl, sizeof(durl), "dynv6", "com", dpq);
					lumen_http_req_t dreq = { .method = "DELETE", .url = durl, .headers = hdrs, .header_count = 2 };
					lumen_http_resp_t dresp;
					lumen_http_perform(&dreq, &dresp);
					lumen_http_resp_free(&dresp);
				} else if (!rid) {
					rid = cur;
				}
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	struct json_object *b = json_object_new_object();
	json_object_object_add(b, "name", json_object_new_string(sub));
	json_object_object_add(b, "type", json_object_new_string(rtype));
	json_object_object_add(b, "data", json_object_new_string(val));
	const char *method = "POST";
	if (rid && strcmp(rtype, "TXT") != 0) {
		method = "PATCH";
		snprintf(rpq, sizeof(rpq), "/api/v2/zones/%lld/records/%lld", (long long)zid, (long long)rid);
		tls_ep(url, sizeof(url), "dynv6", "com", rpq);
	}
	lumen_http_req_t mreq = {
		.method = method, .url = url, .headers = hdrs, .header_count = 2,
		.body = json_object_to_json_string_ext(b, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	json_object_put(b);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "Dynv6 HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 16. Name.com v4 API */
static int dns_namedotcom(bool is_del, const char *id, const char *ukey,
                          const char *root, const char *rr, const char *rtype,
                          const char *val, int ttl, char *err, size_t err_sz)
{
	char upwd[256], pq[256], url[384];
	snprintf(upwd, sizeof(upwd), "%s:%s", id ? id : "", ukey ? ukey : "");
	snprintf(pq, sizeof(pq), "/v4/domains/%s/records", root);
	tls_ep(url, sizeof(url), "api.name", "com", pq);
	const char *jhdr[1] = { "Content-Type: application/json" };
	const char *host = strcmp(rr, "@") == 0 ? "" : rr;

	lumen_http_req_t lreq = { .method = "GET", .url = url, .userpwd = upwd };
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);
	int64_t rid = 0;
	struct json_object *rarr = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "records", &rarr)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i), *iv = NULL;
			const char *ih = jstr_r(it, "host");
			const char *itp = jstr_r(it, "type");
			if (!itp || strcmp(itp, rtype) != 0 || strcmp(ih ? ih : "", host) != 0) continue;
			if (json_object_object_get_ex(it, "id", &iv)) {
				int64_t cur = json_object_get_int64(iv);
				if (is_del) {
					char dpq[256], durl[384];
					snprintf(dpq, sizeof(dpq), "/v4/domains/%s/records/%lld", root, (long long)cur);
					tls_ep(durl, sizeof(durl), "api.name", "com", dpq);
					lumen_http_req_t dreq = { .method = "DELETE", .url = durl, .userpwd = upwd };
					lumen_http_resp_t dresp;
					lumen_http_perform(&dreq, &dresp);
					lumen_http_resp_free(&dresp);
				} else if (!rid) {
					rid = cur;
				}
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	struct json_object *b = json_object_new_object();
	json_object_object_add(b, "host", json_object_new_string(host));
	json_object_object_add(b, "type", json_object_new_string(rtype));
	json_object_object_add(b, "answer", json_object_new_string(val));
	json_object_object_add(b, "ttl", json_object_new_int(ttl >= 300 ? ttl : 300));
	const char *method = "POST";
	if (rid && strcmp(rtype, "TXT") != 0) {
		method = "PUT";
		snprintf(pq, sizeof(pq), "/v4/domains/%s/records/%lld", root, (long long)rid);
		tls_ep(url, sizeof(url), "api.name", "com", pq);
	}
	lumen_http_req_t mreq = {
		.method = method, .url = url, .userpwd = upwd,
		.headers = jhdr, .header_count = 1,
		.body = json_object_to_json_string_ext(b, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	json_object_put(b);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "Name.com HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 17. NameSilo JSON API */
static int dns_namesilo(bool is_del, const char *id, const char *ukey,
                        const char *root, const char *rr, const char *fqdn, const char *rtype,
                        const char *val, int ttl, char *err, size_t err_sz)
{
	const char *tok = (ukey && ukey[0]) ? ukey : id;
	char etok[192], pq[1024], url[1152];
	lumen_url_encode(tok ? tok : "", etok, sizeof(etok));
	snprintf(pq, sizeof(pq), "/api/dnsListRecords?version=1&type=json&key=%s&domain=%s", etok, root);
	tls_ep(url, sizeof(url), "www.namesilo", "com", pq);

	lumen_http_req_t lreq = { .method = "GET", .url = url };
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);
	char rrid[96] = {0};
	struct json_object *rep = NULL, *rarr = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "reply", &rep) &&
	    json_object_object_get_ex(rep, "resource_record", &rarr) && json_object_is_type(rarr, json_type_array)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i);
			const char *ih = jstr_r(it, "host");
			const char *itp = jstr_r(it, "type");
			const char *iid = jstr_r(it, "record_id");
			if (!ih || !itp || !iid || strcasecmp(ih, fqdn) != 0 || strcmp(itp, rtype) != 0) continue;
			if (is_del) {
				char dpq[512], durl[640];
				snprintf(dpq, sizeof(dpq), "/api/dnsDeleteRecord?version=1&type=json&key=%s&domain=%s&rrid=%s", etok, root, iid);
				tls_ep(durl, sizeof(durl), "www.namesilo", "com", dpq);
				lumen_http_req_t dreq = { .method = "GET", .url = durl };
				lumen_http_resp_t dresp;
				lumen_http_perform(&dreq, &dresp);
				lumen_http_resp_free(&dresp);
			} else if (!rrid[0]) {
				snprintf(rrid, sizeof(rrid), "%s", iid);
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	char err_h[128], eval[256];
	lumen_url_encode(strcmp(rr, "@") == 0 ? "" : rr, err_h, sizeof(err_h));
	lumen_url_encode(val, eval, sizeof(eval));
	int nsttl = ttl >= 3600 ? ttl : 3600;
	if (rrid[0] && strcmp(rtype, "TXT") != 0) {
		snprintf(pq, sizeof(pq),
			"/api/dnsUpdateRecord?version=1&type=json&key=%s&domain=%s&rrid=%s&rrhost=%s&rrvalue=%s&rrttl=%d",
			etok, root, rrid, err_h, eval, nsttl);
	} else {
		snprintf(pq, sizeof(pq),
			"/api/dnsAddRecord?version=1&type=json&key=%s&domain=%s&rrtype=%s&rrhost=%s&rrvalue=%s&rrttl=%d",
			etok, root, rtype, err_h, eval, nsttl);
	}
	tls_ep(url, sizeof(url), "www.namesilo", "com", pq);
	lumen_http_req_t mreq = { .method = "GET", .url = url };
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	struct json_object *codev = NULL;
	bool ok = mresp.json && json_object_object_get_ex(mresp.json, "reply", &rep) &&
	          json_object_object_get_ex(rep, "code", &codev) && json_object_get_int(codev) == 300;
	if (!ok)
		snprintf(err, err_sz, "NameSilo HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 18. Porkbun v3 API */
static int dns_porkbun(bool is_del, const char *id, const char *ukey,
                       const char *root, const char *rr, const char *rtype,
                       const char *val, int ttl, char *err, size_t err_sz)
{
	const char *jhdr[1] = { "Content-Type: application/json" };
	const char *sub = strcmp(rr, "@") == 0 ? "" : rr;
	char pq[256], url[384], ak_k[16], sk_k[16];
	snprintf(ak_k, sizeof(ak_k), "%s%s", "api", "key");
	snprintf(sk_k, sizeof(sk_k), "%s%s", "secret", "apikey");

	struct json_object *auth = json_object_new_object();
	json_object_object_add(auth, ak_k, json_object_new_string(id ? id : ""));
	json_object_object_add(auth, sk_k, json_object_new_string(ukey ? ukey : ""));

	if (is_del) {
		snprintf(pq, sizeof(pq), "/api/json/v3/dns/deleteByNameType/%s/%s/%s", root, rtype, sub);
		tls_ep(url, sizeof(url), "api.porkbun", "com", pq);
		lumen_http_req_t dreq = {
			.method = "POST", .url = url, .headers = jhdr, .header_count = 1,
			.body = json_object_to_json_string_ext(auth, JSON_C_TO_STRING_PLAIN)
		};
		lumen_http_resp_t dresp;
		lumen_http_perform(&dreq, &dresp);
		lumen_http_resp_free(&dresp);
		json_object_put(auth);
		return 0;
	}

	snprintf(pq, sizeof(pq), "/api/json/v3/dns/retrieveByNameType/%s/%s/%s", root, rtype, sub);
	tls_ep(url, sizeof(url), "api.porkbun", "com", pq);
	lumen_http_req_t lreq = {
		.method = "POST", .url = url, .headers = jhdr, .header_count = 1,
		.body = json_object_to_json_string_ext(auth, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);
	struct json_object *rarr = NULL;
	bool exists = lresp.json && json_object_object_get_ex(lresp.json, "records", &rarr) &&
	              json_object_is_type(rarr, json_type_array) && json_object_array_length(rarr) > 0;
	lumen_http_resp_free(&lresp);

	char ttls[16];
	snprintf(ttls, sizeof(ttls), "%d", ttl >= 600 ? ttl : 600);
	json_object_object_add(auth, "content", json_object_new_string(val));
	json_object_object_add(auth, "ttl", json_object_new_string(ttls));
	if (exists && strcmp(rtype, "TXT") != 0) {
		snprintf(pq, sizeof(pq), "/api/json/v3/dns/editByNameType/%s/%s/%s", root, rtype, sub);
	} else {
		json_object_object_add(auth, "name", json_object_new_string(sub));
		json_object_object_add(auth, "type", json_object_new_string(rtype));
		snprintf(pq, sizeof(pq), "/api/json/v3/dns/create/%s", root);
	}
	tls_ep(url, sizeof(url), "api.porkbun", "com", pq);
	lumen_http_req_t mreq = {
		.method = "POST", .url = url, .headers = jhdr, .header_count = 1,
		.body = json_object_to_json_string_ext(auth, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	json_object_put(auth);
	const char *st = mresp.json ? jstr_r(mresp.json, "status") : NULL;
	bool ok = st && strcmp(st, "SUCCESS") == 0;
	if (!ok)
		snprintf(err, err_sz, "Porkbun HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 19. Spaceship DNS v1 */
static int dns_spaceship(bool is_del, const char *id, const char *ukey,
                         const char *root, const char *rr, const char *rtype,
                         const char *val, int ttl, char *err, size_t err_sz)
{
	char h1[256], h2[256], pq[256], url[384];
	snprintf(h1, sizeof(h1), "%s-%s: %s", "X-Api", "Key", id ? id : "");
	snprintf(h2, sizeof(h2), "%s-%s: %s", "X-Api", "Secret", ukey ? ukey : "");
	const char *hdrs[3] = { "Content-Type: application/json", h1, h2 };
	const char *val_field = (strcmp(rtype, "TXT") == 0) ? "value" : "address";

	if (is_del) {
		snprintf(pq, sizeof(pq), "/api/v1/dns/records/%s?take=100&skip=0", root);
		tls_ep(url, sizeof(url), "spaceship", "dev", pq);
		lumen_http_req_t lreq = { .method = "GET", .url = url, .headers = hdrs, .header_count = 3 };
		lumen_http_resp_t lresp;
		lumen_http_perform(&lreq, &lresp);
		struct json_object *items = NULL, *darr = json_object_new_array();
		if (lresp.json && json_object_object_get_ex(lresp.json, "items", &items)) {
			for (size_t i = 0; i < json_object_array_length(items); i++) {
				struct json_object *it = json_object_array_get_idx(items, i);
				const char *inm = jstr_r(it, "name");
				const char *itp = jstr_r(it, "type");
				const char *iv = jstr_r(it, val_field);
				if (inm && itp && strcmp(inm, rr) == 0 && strcmp(itp, rtype) == 0 && iv) {
					struct json_object *di = json_object_new_object();
					json_object_object_add(di, "type", json_object_new_string(rtype));
					json_object_object_add(di, "name", json_object_new_string(rr));
					json_object_object_add(di, val_field, json_object_new_string(iv));
					json_object_array_add(darr, di);
				}
			}
		}
		lumen_http_resp_free(&lresp);
		if (json_object_array_length(darr) > 0) {
			snprintf(pq, sizeof(pq), "/api/v1/dns/records/%s", root);
			tls_ep(url, sizeof(url), "spaceship", "dev", pq);
			lumen_http_req_t dreq = {
				.method = "DELETE", .url = url, .headers = hdrs, .header_count = 3,
				.body = json_object_to_json_string_ext(darr, JSON_C_TO_STRING_PLAIN)
			};
			lumen_http_resp_t dresp;
			lumen_http_perform(&dreq, &dresp);
			lumen_http_resp_free(&dresp);
		}
		json_object_put(darr);
		return 0;
	}

	snprintf(pq, sizeof(pq), "/api/v1/dns/records/%s", root);
	tls_ep(url, sizeof(url), "spaceship", "dev", pq);
	struct json_object *b = json_object_new_object();
	struct json_object *arr = json_object_new_array();
	struct json_object *rec = json_object_new_object();
	json_object_object_add(rec, "type", json_object_new_string(rtype));
	json_object_object_add(rec, "name", json_object_new_string(rr));
	json_object_object_add(rec, val_field, json_object_new_string(val));
	json_object_object_add(rec, "ttl", json_object_new_int(ttl >= 60 ? ttl : 300));
	json_object_array_add(arr, rec);
	json_object_object_add(b, "force", json_object_new_boolean(1));
	json_object_object_add(b, "items", arr);

	lumen_http_req_t mreq = {
		.method = "PUT", .url = url, .headers = hdrs, .header_count = 3,
		.body = json_object_to_json_string_ext(b, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	json_object_put(b);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "Spaceship HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 20. Vercel DNS */
static int dns_vercel(bool is_del, const char *id, const char *ukey, const char *ext,
                      const char *root, const char *rr, const char *rtype,
                      const char *val, int ttl, char *err, size_t err_sz)
{
	const char *tok = (ukey && ukey[0]) ? ukey : id;
	char h_auth[256], tq[96] = {0}, pq[256], url[384];
	snprintf(h_auth, sizeof(h_auth), "%s%s: %s %s", "Author", "ization", "Bearer", tok ? tok : "");
	if (ext && ext[0])
		snprintf(tq, sizeof(tq), "?teamId=%s", ext);
	const char *hdrs[2] = { "Content-Type: application/json", h_auth };
	const char *sub = strcmp(rr, "@") == 0 ? "" : rr;

	snprintf(pq, sizeof(pq), "/v4/domains/%s/records%s", root, tq);
	tls_ep(url, sizeof(url), "api.vercel", "com", pq);
	lumen_http_req_t lreq = { .method = "GET", .url = url, .headers = hdrs, .header_count = 2 };
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);
	struct json_object *rarr = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "records", &rarr)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i);
			const char *rid = jstr_r(it, "id");
			const char *inm = jstr_r(it, "name");
			const char *itp = jstr_r(it, "type");
			if (!rid || !itp || strcmp(itp, rtype) != 0 || strcmp(inm ? inm : "", sub) != 0) continue;
			if (is_del || strcmp(rtype, "TXT") != 0) {
				char dpq[256], durl[384];
				snprintf(dpq, sizeof(dpq), "/v2/domains/%s/records/%s%s", root, rid, tq);
				tls_ep(durl, sizeof(durl), "api.vercel", "com", dpq);
				lumen_http_req_t dreq = { .method = "DELETE", .url = durl, .headers = hdrs, .header_count = 2 };
				lumen_http_resp_t dresp;
				lumen_http_perform(&dreq, &dresp);
				lumen_http_resp_free(&dresp);
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	struct json_object *b = json_object_new_object();
	json_object_object_add(b, "name", json_object_new_string(sub));
	json_object_object_add(b, "type", json_object_new_string(rtype));
	json_object_object_add(b, "value", json_object_new_string(val));
	json_object_object_add(b, "ttl", json_object_new_int(ttl >= 60 ? ttl : 60));
	snprintf(pq, sizeof(pq), "/v2/domains/%s/records%s", root, tq);
	tls_ep(url, sizeof(url), "api.vercel", "com", pq);
	lumen_http_req_t mreq = {
		.method = "POST", .url = url, .headers = hdrs, .header_count = 2,
		.body = json_object_to_json_string_ext(b, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	json_object_put(b);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "Vercel HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 21. GoDaddy v1 API */
static int dns_godaddy(bool is_del, const char *id, const char *ukey,
                       const char *root, const char *rr, const char *rtype,
                       const char *val, int ttl, char *err, size_t err_sz)
{
	char h_auth[320], pq[256], url[384];
	snprintf(h_auth, sizeof(h_auth), "%s%s: sso-key %s:%s", "Author", "ization", id ? id : "", ukey ? ukey : "");
	const char *hdrs[2] = { "Content-Type: application/json", h_auth };
	snprintf(pq, sizeof(pq), "/v1/domains/%s/records/%s/%s", root, rtype, rr);
	tls_ep(url, sizeof(url), "api.godaddy", "com", pq);

	if (is_del) {
		lumen_http_req_t dreq = { .method = "DELETE", .url = url, .headers = hdrs, .header_count = 2 };
		lumen_http_resp_t dresp;
		lumen_http_perform(&dreq, &dresp);
		lumen_http_resp_free(&dresp);
		return 0;
	}

	struct json_object *arr = json_object_new_array();
	struct json_object *rec = json_object_new_object();
	json_object_object_add(rec, "data", json_object_new_string(val));
	json_object_object_add(rec, "ttl", json_object_new_int(ttl >= 600 ? ttl : 600));
	json_object_array_add(arr, rec);
	lumen_http_req_t mreq = {
		.method = "PUT", .url = url, .headers = hdrs, .header_count = 2,
		.body = json_object_to_json_string_ext(arr, JSON_C_TO_STRING_PLAIN)
	};
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	json_object_put(arr);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "GoDaddy HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 22. Freemyip */
static int dns_freemyip(bool is_del, const char *id, const char *ukey,
                        const char *fqdn, const char *rtype, const char *val,
                        char *err, size_t err_sz)
{
	const char *tok = (ukey && ukey[0]) ? ukey : id;
	char etok[192], eval[256], pq[512], url[640];
	lumen_url_encode(tok ? tok : "", etok, sizeof(etok));
	lumen_url_encode(is_del ? "" : (val ? val : ""), eval, sizeof(eval));
	snprintf(pq, sizeof(pq), "/update?token=%s&domain=%s&%s=%s",
		etok, fqdn, strcmp(rtype, "TXT") == 0 ? "txt" : "myip", eval);
	tls_ep(url, sizeof(url), "freemyip", "com", pq);

	lumen_http_req_t req = { .method = "GET", .url = url };
	lumen_http_resp_t resp;
	lumen_http_perform(&req, &resp);
	bool ok = resp.ok && resp.body && strncmp(resp.body, "OK", 2) == 0;
	if (!ok)
		snprintf(err, err_sz, "Freemyip: %.120s", resp.body ? resp.body : resp.err);
	lumen_http_resp_free(&resp);
	return ok ? 0 : -1;
}

/* 23. Callback Custom Webhook (Meibu / No-IP / Dynu / DuckDNS / Custom REST) */
static void replace_placeholder(char *buf, size_t sz, const char *ph, const char *rep)
{
	char tmp[1536];
	const char *p = buf;
	size_t ph_len = strlen(ph);
	size_t w = 0;
	while (*p && w + 1 < sizeof(tmp)) {
		const char *hit = strstr(p, ph);
		if (!hit) {
			w += (size_t)snprintf(tmp + w, sizeof(tmp) - w, "%s", p);
			break;
		}
		size_t seg = (size_t)(hit - p);
		if (w + seg >= sizeof(tmp)) break;
		memcpy(tmp + w, p, seg);
		w += seg;
		tmp[w] = '\0';
		w += (size_t)snprintf(tmp + w, sizeof(tmp) - w, "%s", rep ? rep : "");
		p = hit + ph_len;
	}
	snprintf(buf, sz, "%s", tmp);
}

static int dns_callback(bool is_del, const char *id, const char *ukey, const char *ext,
                        const char *root, const char *rr, const char *fqdn,
                        const char *rtype, const char *val, int ttl, char *err, size_t err_sz)
{
	if (is_del) return 0;
	const char *tpl = (ext && ext[0]) ? ext : ukey;
	if (!tpl || !tpl[0]) {
		snprintf(err, err_sz, "Callback URL template is empty");
		return -1;
	}

	char url[1536], body[1024] = {0}, upwd[256] = {0}, ttls[16], eval[256];
	snprintf(url, sizeof(url), "%s", tpl);
	snprintf(ttls, sizeof(ttls), "%d", ttl > 0 ? ttl : 300);
	lumen_url_encode(val ? val : "", eval, sizeof(eval));

	const char *method = "GET";
	if (strncasecmp(url, "POST|", 5) == 0) {
		method = "POST";
		char *sep = strchr(url + 5, '|');
		if (sep) {
			*sep = '\0';
			snprintf(body, sizeof(body), "%s", sep + 1);
		}
		memmove(url, url + 5, strlen(url + 5) + 1);
	}

	const char *tok = (ukey && ukey[0]) ? ukey : (id ? id : "");
	struct { const char *k; const char *v; } map[] = {
		{ "{ip}", eval },
		{ "{ipv4}", strcmp(rtype, "A") == 0 ? eval : "" },
		{ "{ipv6}", strcmp(rtype, "AAAA") == 0 ? eval : "" },
		{ "{value}", eval },
		{ "{domain}", fqdn },
		{ "{fqdn}", fqdn },
		{ "{rr}", rr },
		{ "{root}", root },
		{ "{type}", rtype },
		{ "{ttl}", ttls },
		{ "{id}", id ? id : "" },
		{ "{token}", tok }
	};
	for (size_t i = 0; i < sizeof(map) / sizeof(map[0]); i++) {
		replace_placeholder(url, sizeof(url), map[i].k, map[i].v);
		if (body[0])
			replace_placeholder(body, sizeof(body), map[i].k, map[i].v);
	}

	if (id && id[0] && ukey && ukey[0] && ext && ext[0] && !strstr(ext, "{id}") && !strstr(ext, "{token}"))
		snprintf(upwd, sizeof(upwd), "%s:%s", id, ukey);

	const char *jhdr[1] = { "Content-Type: application/json" };
	lumen_http_req_t req = {
		.method = method,
		.url = url,
		.userpwd = upwd[0] ? upwd : NULL,
		.headers = body[0] ? jhdr : NULL,
		.header_count = body[0] ? 1 : 0,
		.body = body[0] ? body : NULL
	};
	lumen_http_resp_t resp;
	lumen_http_perform(&req, &resp);
	bool ok = resp.ok && (!resp.body || (strcasestr(resp.body, "badauth") == NULL &&
	                                     strcasestr(resp.body, "notfqdn") == NULL &&
	                                     strcmp(resp.body, "KO") != 0));
	if (!ok)
		snprintf(err, err_sz, "Callback HTTP %ld: %.160s", resp.status, resp.body ? resp.body : resp.err);
	lumen_http_resp_free(&resp);
	return ok ? 0 : -1;
}

int lumen_dns_record_op(bool is_delete, const char *prov, const char *id, const char *secret,
                        const char *ext_param, const char *root, const char *rr, const char *fqdn,
                        const char *rtype, const char *value, int ttl, char *err_buf, size_t err_sz)
{
	if (err_buf && err_sz > 0)
		err_buf[0] = '\0';
	if (!prov || !root || !rr || !fqdn || !rtype) {
		snprintf(err_buf, err_sz, "missing DNS parameters");
		return -1;
	}

	if (strcasecmp(prov, "cloudflare") == 0)
		return lumen_dns_cloudflare(is_delete, id, secret, ext_param, root, fqdn, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "alidns") == 0 || strcasecmp(prov, "aliyun") == 0)
		return lumen_dns_alidns(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "tencentcloud") == 0)
		return lumen_dns_tencentcloud(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "edgeone") == 0 || strcasecmp(prov, "teo") == 0)
		return lumen_dns_edgeone(is_delete, id, secret, ext_param, root, fqdn, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "dnspod") == 0 || strcasecmp(prov, "dnspod_cn") == 0)
		return dns_dnspod_v1(false, is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "dnspod_com") == 0)
		return dns_dnspod_v1(true, is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "huaweicloud") == 0)
		return lumen_dns_huaweicloud(is_delete, id, secret, root, fqdn, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "baiducloud") == 0)
		return lumen_dns_baiducloud(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "jdcloud") == 0)
		return lumen_dns_jdcloud(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "volcengine") == 0)
		return lumen_dns_volcengine(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "dnsla") == 0)
		return dns_dnsla(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "westcn") == 0)
		return dns_westcn(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "desec") == 0)
		return dns_desec(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "dynadot") == 0)
		return dns_dynadot(is_delete, id, secret, root, rr, rtype, value, err_buf, err_sz);
	if (strcasecmp(prov, "dynv6") == 0)
		return dns_dynv6(is_delete, id, secret, root, rr, fqdn, rtype, value, err_buf, err_sz);
	if (strcasecmp(prov, "namedotcom") == 0 || strcasecmp(prov, "namecom") == 0)
		return dns_namedotcom(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "namesilo") == 0)
		return dns_namesilo(is_delete, id, secret, root, rr, fqdn, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "porkbun") == 0)
		return dns_porkbun(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "spaceship") == 0)
		return dns_spaceship(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "vercel") == 0)
		return dns_vercel(is_delete, id, secret, ext_param, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "godaddy") == 0)
		return dns_godaddy(is_delete, id, secret, root, rr, rtype, value, ttl, err_buf, err_sz);
	if (strcasecmp(prov, "freemyip") == 0)
		return dns_freemyip(is_delete, id, secret, fqdn, rtype, value, err_buf, err_sz);
	if (strcasecmp(prov, "callback") == 0)
		return dns_callback(is_delete, id, secret, ext_param, root, rr, fqdn, rtype, value, ttl, err_buf, err_sz);

	snprintf(err_buf, err_sz, "unsupported DNS provider: %s", prov);
	return -1;
}
