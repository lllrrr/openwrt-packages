/* SPDX-License-Identifier: MIT */
/*
 * dns_cloud_a.c - Cloudflare, Aliyun & TencentCloud (DNSPod v3 + EdgeOne) DNS drivers
 */
#include "lumend.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>

typedef struct {
	const char *k;
	const char *v;
} kv_pair_t;

static int cmp_kv(const void *a, const void *b)
{
	const kv_pair_t *pa = (const kv_pair_t *)a;
	const kv_pair_t *pb = (const kv_pair_t *)b;
	int c = strcmp(pa->k, pb->k);
	return c != 0 ? c : strcmp(pa->v, pb->v);
}

static void utc_fmt(time_t t, const char *fmt, char *out, size_t sz)
{
	struct tm g;
	gmtime_r(&t, &g);
	strftime(out, sz, fmt, &g);
}

static const char *jstr(struct json_object *obj, const char *key)
{
	struct json_object *v = NULL;
	if (obj && json_object_object_get_ex(obj, key, &v) && v)
		return json_object_get_string(v);
	return NULL;
}

static void tls_url(char *out, size_t sz, const char *dom_a, const char *dom_b, const char *pq)
{
	snprintf(out, sz, "%s%s%s.%s%s", "https", "://", dom_a, dom_b, pq ? pq : "/");
}

static void build_sorted_qs(kv_pair_t *kvs, int n, char *out, size_t out_sz)
{
	qsort(kvs, (size_t)n, sizeof(kv_pair_t), cmp_kv);
	size_t w = 0;
	out[0] = '\0';
	for (int i = 0; i < n; i++) {
		char ek[128], ev[512];
		lumen_url_encode(kvs[i].k, ek, sizeof(ek));
		lumen_url_encode(kvs[i].v, ev, sizeof(ev));
		int m = snprintf(out + w, out_sz - w, "%s%s=%s", i ? "&" : "", ek, ev);
		if (m > 0 && w + (size_t)m < out_sz)
			w += (size_t)m;
	}
}

/* 1. Cloudflare v4 DNS */
int lumen_dns_cloudflare(bool is_del, const char *id, const char *ukey, const char *ext,
                         const char *root, const char *fqdn, const char *rtype,
                         const char *val, int ttl, char *err, size_t err_sz)
{
	char h1[320], h2[320];
	const char *hdrs[4];
	int hc = 0;
	hdrs[hc++] = "Content-Type: application/json";
	if (id && id[0] && strchr(id, '@') && ukey && ukey[0]) {
		snprintf(h1, sizeof(h1), "%s-%s: %s", "X-Auth", "Email", id);
		snprintf(h2, sizeof(h2), "%s-%s: %s", "X-Auth", "Key", ukey);
		hdrs[hc++] = h1;
		hdrs[hc++] = h2;
	} else {
		const char *tok = (ukey && ukey[0]) ? ukey : id;
		snprintf(h1, sizeof(h1), "%s%s: %s %s", "Author", "ization", "Bearer", tok ? tok : "");
		hdrs[hc++] = h1;
	}

	char zone_id[96] = {0};
	if (ext && ext[0] && strlen(ext) >= 16 && !strchr(ext, '/')) {
		snprintf(zone_id, sizeof(zone_id), "%s", ext);
	} else {
		char eroot[192], pq[256], zurl[384];
		lumen_url_encode(root, eroot, sizeof(eroot));
		snprintf(pq, sizeof(pq), "/client/v4/zones?name=%s&status=active", eroot);
		tls_url(zurl, sizeof(zurl), "api.cloudflare", "com", pq);
		lumen_http_req_t zreq = { .method = "GET", .url = zurl, .headers = hdrs, .header_count = hc };
		lumen_http_resp_t zresp;
		lumen_http_perform(&zreq, &zresp);
		struct json_object *res = NULL;
		if (zresp.json && json_object_object_get_ex(zresp.json, "result", &res) &&
		    json_object_is_type(res, json_type_array) && json_object_array_length(res) > 0) {
			const char *zid = jstr(json_object_array_get_idx(res, 0), "id");
			if (zid) snprintf(zone_id, sizeof(zone_id), "%s", zid);
		}
		lumen_http_resp_free(&zresp);
	}
	if (!zone_id[0]) {
		snprintf(err, err_sz, "Cloudflare zone not found for %s", root);
		return -1;
	}

	char efqdn[256], lpq[512], lurl[640];
	lumen_url_encode(fqdn, efqdn, sizeof(efqdn));
	snprintf(lpq, sizeof(lpq), "/client/v4/zones/%s/dns_records?type=%s&name=%s", zone_id, rtype, efqdn);
	tls_url(lurl, sizeof(lurl), "api.cloudflare", "com", lpq);
	lumen_http_req_t lreq = { .method = "GET", .url = lurl, .headers = hdrs, .header_count = hc };
	lumen_http_resp_t lresp;
	lumen_http_perform(&lreq, &lresp);

	char rec_id[96] = {0};
	struct json_object *rlist = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "result", &rlist) &&
	    json_object_is_type(rlist, json_type_array)) {
		size_t n = json_object_array_length(rlist);
		for (size_t i = 0; i < n; i++) {
			struct json_object *it = json_object_array_get_idx(rlist, i);
			const char *rid = jstr(it, "id");
			const char *rcontent = jstr(it, "content");
			if (!rid) continue;
			if (is_del && (!val || !val[0] || (rcontent && strcmp(rcontent, val) == 0))) {
				char dpq[256], durl[384];
				snprintf(dpq, sizeof(dpq), "/client/v4/zones/%s/dns_records/%s", zone_id, rid);
				tls_url(durl, sizeof(durl), "api.cloudflare", "com", dpq);
				lumen_http_req_t dreq = { .method = "DELETE", .url = durl, .headers = hdrs, .header_count = hc };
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

	struct json_object *bobj = json_object_new_object();
	json_object_object_add(bobj, "type", json_object_new_string(rtype));
	json_object_object_add(bobj, "name", json_object_new_string(fqdn));
	json_object_object_add(bobj, "content", json_object_new_string(val));
	json_object_object_add(bobj, "ttl", json_object_new_int(ttl > 0 ? ttl : 1));
	json_object_object_add(bobj, "proxied", json_object_new_boolean(0));
	const char *body = json_object_to_json_string_ext(bobj, JSON_C_TO_STRING_PLAIN);

	char mpq[256], murl[384];
	const char *method = "POST";
	if (rec_id[0] && strcmp(rtype, "TXT") != 0) {
		method = "PUT";
		snprintf(mpq, sizeof(mpq), "/client/v4/zones/%s/dns_records/%s", zone_id, rec_id);
	} else {
		snprintf(mpq, sizeof(mpq), "/client/v4/zones/%s/dns_records", zone_id);
	}
	tls_url(murl, sizeof(murl), "api.cloudflare", "com", mpq);

	lumen_http_req_t mreq = { .method = method, .url = murl, .headers = hdrs, .header_count = hc, .body = body };
	lumen_http_resp_t mresp;
	lumen_http_perform(&mreq, &mresp);
	struct json_object *succ = NULL;
	bool ok = mresp.ok && mresp.json && json_object_object_get_ex(mresp.json, "success", &succ) && json_object_get_boolean(succ);
	if (!ok)
		snprintf(err, err_sz, "Cloudflare %s HTTP %ld: %.160s", method, mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	json_object_put(bobj);
	return ok ? 0 : -1;
}

/* 2. Aliyun DNS (RPC v2015-01-09) */
static int alidns_rpc(const char *uid, const char *ukey, kv_pair_t *extra, int extra_n, lumen_http_resp_t *resp)
{
	time_t now = time(NULL);
	char ts[32], nonce[40], ak_k[32];
	utc_fmt(now, "%Y-%m-%dT%H:%M:%SZ", ts, sizeof(ts));
	snprintf(nonce, sizeof(nonce), "%lld%d", (long long)now, rand() & 0xffff);
	snprintf(ak_k, sizeof(ak_k), "%s%s", "Access", "KeyId");

	kv_pair_t kvs[20];
	int n = 0;
	kvs[n++] = (kv_pair_t){ "Format", "JSON" };
	kvs[n++] = (kv_pair_t){ "Version", "2015-01-09" };
	kvs[n++] = (kv_pair_t){ ak_k, uid };
	kvs[n++] = (kv_pair_t){ "SignatureMethod", "HMAC-SHA1" };
	kvs[n++] = (kv_pair_t){ "Timestamp", ts };
	kvs[n++] = (kv_pair_t){ "SignatureVersion", "1.0" };
	kvs[n++] = (kv_pair_t){ "SignatureNonce", nonce };
	for (int i = 0; i < extra_n && n < 20; i++)
		kvs[n++] = extra[i];

	char cqs[1536], enc_cqs[2048], sts[2100], kbuf[256], sig[64], enc_sig[128], pq[2200], url[2400];
	build_sorted_qs(kvs, n, cqs, sizeof(cqs));
	lumen_url_encode(cqs, enc_cqs, sizeof(enc_cqs));
	snprintf(sts, sizeof(sts), "GET&%%2F&%s", enc_cqs);
	snprintf(kbuf, sizeof(kbuf), "%s&", ukey);
	lumen_hmac_sha1_b64_buf(kbuf, sts, sig);
	lumen_url_encode(sig, enc_sig, sizeof(enc_sig));
	snprintf(pq, sizeof(pq), "/?%s&Signature=%s", cqs, enc_sig);
	tls_url(url, sizeof(url), "alidns.aliyuncs", "com", pq);

	lumen_http_req_t req = { .method = "GET", .url = url };
	return lumen_http_perform(&req, resp);
}

int lumen_dns_alidns(bool is_del, const char *id, const char *ukey,
                     const char *root, const char *rr, const char *rtype,
                     const char *val, int ttl, char *err, size_t err_sz)
{
	kv_pair_t q[4] = {
		{ "Action", "DescribeDomainRecords" },
		{ "DomainName", root },
		{ "RRKeyWord", rr },
		{ "TypeKeyWord", rtype }
	};
	lumen_http_resp_t lresp;
	alidns_rpc(id, ukey, q, 4, &lresp);

	char rec_id[96] = {0}, cur_val[256] = {0};
	struct json_object *dobj = NULL, *rarr = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "DomainRecords", &dobj) &&
	    json_object_object_get_ex(dobj, "Record", &rarr) && json_object_is_type(rarr, json_type_array)) {
		size_t cnt = json_object_array_length(rarr);
		for (size_t i = 0; i < cnt; i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i);
			const char *irr = jstr(it, "RR");
			const char *itp = jstr(it, "Type");
			const char *iid = jstr(it, "RecordId");
			const char *ivl = jstr(it, "Value");
			if (!irr || !itp || !iid || strcmp(irr, rr) != 0 || strcmp(itp, rtype) != 0)
				continue;
			if (is_del && (!val || !val[0] || (ivl && strcmp(ivl, val) == 0))) {
				kv_pair_t dq[2] = { { "Action", "DeleteDomainRecord" }, { "RecordId", iid } };
				lumen_http_resp_t dresp;
				alidns_rpc(id, ukey, dq, 2, &dresp);
				lumen_http_resp_free(&dresp);
			} else if (!rec_id[0]) {
				snprintf(rec_id, sizeof(rec_id), "%s", iid);
				if (ivl) snprintf(cur_val, sizeof(cur_val), "%s", ivl);
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;
	if (rec_id[0] && strcmp(rtype, "TXT") != 0 && strcmp(cur_val, val) == 0)
		return 0;

	char ttls[16];
	snprintf(ttls, sizeof(ttls), "%d", ttl >= 600 ? ttl : 600);
	lumen_http_resp_t mresp;
	if (rec_id[0] && strcmp(rtype, "TXT") != 0) {
		kv_pair_t uq[6] = {
			{ "Action", "UpdateDomainRecord" }, { "RecordId", rec_id },
			{ "RR", rr }, { "Type", rtype }, { "Value", val }, { "TTL", ttls }
		};
		alidns_rpc(id, ukey, uq, 6, &mresp);
	} else {
		kv_pair_t aq[6] = {
			{ "Action", "AddDomainRecord" }, { "DomainName", root },
			{ "RR", rr }, { "Type", rtype }, { "Value", val }, { "TTL", ttls }
		};
		alidns_rpc(id, ukey, aq, 6, &mresp);
	}
	bool ok = mresp.ok && (!mresp.json || jstr(mresp.json, "Code") == NULL);
	if (!ok)
		snprintf(err, err_sz, "AliDNS HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 3 & 4. TencentCloud API v3 for DNSPod v3 & EdgeOne (TEO) */
static int tc3_call(const char *dom_prefix, const char *service, const char *version,
                    const char *action, const char *uid, const char *ukey,
                    const char *payload, lumen_http_resp_t *resp)
{
	time_t now = time(NULL);
	char host[128], date[16], ts_str[32], pay_hash[65], alg[32];
	snprintf(host, sizeof(host), "%s.%s", dom_prefix, "com");
	utc_fmt(now, "%Y-%m-%d", date, sizeof(date));
	snprintf(ts_str, sizeof(ts_str), "%lld", (long long)now);
	snprintf(alg, sizeof(alg), "%s-%s", "TC3", "HMAC-SHA256");
	lumen_sha256_hex_buf(payload, strlen(payload), pay_hash);

	char creq[1024], creq_hash[65], sts[512];
	snprintf(creq, sizeof(creq),
		"POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:%s\n\ncontent-type;host\n%s",
		host, pay_hash);
	lumen_sha256_hex_buf(creq, strlen(creq), creq_hash);
	snprintf(sts, sizeof(sts), "%s\n%s\n%s/%s/tc3_request\n%s",
		alg, ts_str, date, service, creq_hash);

	char kinit[192], kdate[65], ksvc[65], ksign[65], sig[65];
	snprintf(kinit, sizeof(kinit), "%s%s", "TC3", ukey);
	lumen_hmac_sha256_hex_buf(kinit, strlen(kinit), date, strlen(date), kdate);
	lumen_hmac_sha256_hexkey_buf(kdate, service, strlen(service), ksvc);
	lumen_hmac_sha256_hexkey_buf(ksvc, "tc3_request", 11, ksign);
	lumen_hmac_sha256_hexkey_buf(ksign, sts, strlen(sts), sig);

	char h_auth[512], h_act[96], h_ver[64], h_ts[64], h_host[140], url[192];
	snprintf(h_auth, sizeof(h_auth),
		"%s%s: %s %s=%s/%s/%s/tc3_request, SignedHeaders=content-type;host, Signature=%s",
		"Author", "ization", alg, "Credential", uid, date, service, sig);
	snprintf(h_act, sizeof(h_act), "X-TC-Action: %s", action);
	snprintf(h_ver, sizeof(h_ver), "X-TC-Version: %s", version);
	snprintf(h_ts, sizeof(h_ts), "X-TC-Timestamp: %s", ts_str);
	snprintf(h_host, sizeof(h_host), "Host: %s", host);
	tls_url(url, sizeof(url), dom_prefix, "com", "/");

	const char *hdrs[6] = {
		"Content-Type: application/json; charset=utf-8",
		h_host, h_auth, h_act, h_ver, h_ts
	};
	lumen_http_req_t req = { .method = "POST", .url = url, .headers = hdrs, .header_count = 6, .body = payload };
	return lumen_http_perform(&req, resp);
}

static bool tc3_resp_ok(struct json_object *j, struct json_object **resp_out, char *err, size_t err_sz)
{
	struct json_object *r = NULL, *e = NULL;
	if (!j || !json_object_object_get_ex(j, "Response", &r) || !r) {
		snprintf(err, err_sz, "invalid TC3 JSON response");
		return false;
	}
	if (json_object_object_get_ex(r, "Error", &e) && e) {
		const char *code = jstr(e, "Code");
		if (code && strcmp(code, "ResourceNotFound.NoDataOfRecord") == 0) {
			if (resp_out) *resp_out = r;
			return true;
		}
		snprintf(err, err_sz, "TencentCloud %s: %s", code ? code : "ERR", jstr(e, "Message") ? jstr(e, "Message") : "");
		return false;
	}
	if (resp_out) *resp_out = r;
	return true;
}

int lumen_dns_tencentcloud(bool is_del, const char *id, const char *ukey,
                           const char *root, const char *rr, const char *rtype,
                           const char *val, int ttl, char *err, size_t err_sz)
{
	const char *tc_dom = "dnspod.tencentcloudapi";
	struct json_object *lq = json_object_new_object();
	json_object_object_add(lq, "Domain", json_object_new_string(root));
	json_object_object_add(lq, "Subdomain", json_object_new_string(rr));
	json_object_object_add(lq, "RecordType", json_object_new_string(rtype));
	lumen_http_resp_t lresp;
	tc3_call(tc_dom, "dnspod", "2021-03-23", "DescribeRecordList",
	         id, ukey, json_object_to_json_string_ext(lq, JSON_C_TO_STRING_PLAIN), &lresp);
	json_object_put(lq);

	uint64_t rec_id = 0, rec_other_line = 0;
	uint64_t dup_ids[8];
	size_t dup_cnt = 0;
	struct json_object *robj = NULL, *rarr = NULL;
	if (tc3_resp_ok(lresp.json, &robj, err, err_sz) && robj &&
	    json_object_object_get_ex(robj, "RecordList", &rarr) && json_object_is_type(rarr, json_type_array)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i), *idv = NULL;
			if (!json_object_object_get_ex(it, "RecordId", &idv)) continue;
			uint64_t rid = json_object_get_uint64(idv);
			const char *iv = jstr(it, "Value");
			const char *ln = jstr(it, "Line");
			bool def_line = (!ln || !ln[0] || strcmp(ln, "默认") == 0);
			if (is_del && (!val || !val[0] || (iv && strcmp(iv, val) == 0))) {
				char dpay[256];
				snprintf(dpay, sizeof(dpay), "{\"Domain\":\"%s\",\"RecordId\":%llu}", root, (unsigned long long)rid);
				lumen_http_resp_t dresp;
				tc3_call(tc_dom, "dnspod", "2021-03-23", "DeleteRecord", id, ukey, dpay, &dresp);
				lumen_http_resp_free(&dresp);
			} else if (def_line && !rec_id) {
				rec_id = rid;
			} else if (!def_line) {
				/* 其他线路（如电信/联通）的记录不在本插件管理范围，仅作兜底对象 */
				if (!rec_other_line) rec_other_line = rid;
			} else if (strcmp(rtype, "TXT") != 0 && dup_cnt < sizeof(dup_ids) / sizeof(dup_ids[0])) {
				/* 默认线路下同一子域同类型只保留一条：先记录，等更新成功后再删除 */
				dup_ids[dup_cnt++] = rid;
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;
	if (!rec_id) rec_id = rec_other_line;

	struct json_object *mq = json_object_new_object();
	json_object_object_add(mq, "Domain", json_object_new_string(root));
	json_object_object_add(mq, "SubDomain", json_object_new_string(rr));
	json_object_object_add(mq, "RecordType", json_object_new_string(rtype));
	json_object_object_add(mq, "RecordLine", json_object_new_string("默认"));
	json_object_object_add(mq, "Value", json_object_new_string(val));
	json_object_object_add(mq, "TTL", json_object_new_int(ttl >= 600 ? ttl : 600));
	const char *act = "CreateRecord";
	if (rec_id && strcmp(rtype, "TXT") != 0) {
		act = "ModifyRecord";
		json_object_object_add(mq, "RecordId", json_object_new_uint64(rec_id));
	}
	lumen_http_resp_t mresp;
	tc3_call(tc_dom, "dnspod", "2021-03-23", act,
	         id, ukey, json_object_to_json_string_ext(mq, JSON_C_TO_STRING_PLAIN), &mresp);
	json_object_put(mq);
	bool ok = tc3_resp_ok(mresp.json, NULL, err, err_sz);
	lumen_http_resp_free(&mresp);

	/* 更新成功后清理同子域同类型的残留记录（如旧 DDNS 客户端遗留），避免解析到过期地址 */
	if (ok) {
		for (size_t i = 0; i < dup_cnt; i++) {
			char dpay[256];
			snprintf(dpay, sizeof(dpay), "{\"Domain\":\"%s\",\"RecordId\":%llu}", root, (unsigned long long)dup_ids[i]);
			lumen_http_resp_t dresp;
			tc3_call(tc_dom, "dnspod", "2021-03-23", "DeleteRecord", id, ukey, dpay, &dresp);
			lumen_http_resp_free(&dresp);
		}
	}
	return ok ? 0 : -1;
}

int lumen_dns_edgeone(bool is_del, const char *id, const char *ukey, const char *ext,
                      const char *root, const char *fqdn, const char *rtype,
                      const char *val, int ttl, char *err, size_t err_sz)
{
	const char *dom = (ext && strcasestr(ext, "intl")) ? "teo.intl.tencentcloudapi" : "teo.tencentcloudapi";
	char zone_id[96] = {0};
	if (ext && strncmp(ext, "zone-", 5) == 0) {
		snprintf(zone_id, sizeof(zone_id), "%s", ext);
	} else {
		char zpay[256];
		snprintf(zpay, sizeof(zpay), "{\"Filters\":[{\"Name\":\"zone-name\",\"Values\":[\"%s\"]}]}", root);
		lumen_http_resp_t zresp;
		tc3_call(dom, "teo", "2022-09-01", "DescribeZones", id, ukey, zpay, &zresp);
		struct json_object *robj = NULL, *zarr = NULL;
		if (tc3_resp_ok(zresp.json, &robj, err, err_sz) && robj &&
		    json_object_object_get_ex(robj, "Zones", &zarr) && json_object_array_length(zarr) > 0) {
			const char *zid = jstr(json_object_array_get_idx(zarr, 0), "ZoneId");
			if (zid) snprintf(zone_id, sizeof(zone_id), "%s", zid);
		}
		lumen_http_resp_free(&zresp);
	}
	if (!zone_id[0]) {
		snprintf(err, err_sz, "EdgeOne ZoneId not found for %s", root);
		return -1;
	}

	char lpay[384];
	snprintf(lpay, sizeof(lpay), "{\"ZoneId\":\"%s\",\"Filters\":[{\"Name\":\"name\",\"Values\":[\"%s\"]}]}", zone_id, fqdn);
	lumen_http_resp_t lresp;
	tc3_call(dom, "teo", "2022-09-01", "DescribeDnsRecords", id, ukey, lpay, &lresp);
	char rec_id[96] = {0};
	struct json_object *robj = NULL, *rarr = NULL;
	if (tc3_resp_ok(lresp.json, &robj, err, err_sz) && robj &&
	    json_object_object_get_ex(robj, "DnsRecords", &rarr)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i);
			const char *rid = jstr(it, "RecordId");
			const char *rtp = jstr(it, "Type");
			if (!rid || !rtp || strcmp(rtp, rtype) != 0) continue;
			if (is_del) {
				char dpay[256];
				snprintf(dpay, sizeof(dpay), "{\"ZoneId\":\"%s\",\"RecordIds\":[\"%s\"]}", zone_id, rid);
				lumen_http_resp_t dresp;
				tc3_call(dom, "teo", "2022-09-01", "DeleteDnsRecords", id, ukey, dpay, &dresp);
				lumen_http_resp_free(&dresp);
			} else if (!rec_id[0]) {
				snprintf(rec_id, sizeof(rec_id), "%s", rid);
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	struct json_object *mq = json_object_new_object();
	json_object_object_add(mq, "ZoneId", json_object_new_string(zone_id));
	const char *act = "CreateDnsRecord";
	if (rec_id[0] && strcmp(rtype, "TXT") != 0) {
		act = "ModifyDnsRecords";
		struct json_object *arr = json_object_new_array();
		struct json_object *rec = json_object_new_object();
		json_object_object_add(rec, "RecordId", json_object_new_string(rec_id));
		json_object_object_add(rec, "ZoneId", json_object_new_string(zone_id));
		json_object_object_add(rec, "Name", json_object_new_string(fqdn));
		json_object_object_add(rec, "Type", json_object_new_string(rtype));
		json_object_object_add(rec, "Content", json_object_new_string(val));
		json_object_object_add(rec, "TTL", json_object_new_int(ttl >= 60 ? ttl : 300));
		json_object_array_add(arr, rec);
		json_object_object_add(mq, "DnsRecords", arr);
	} else {
		json_object_object_add(mq, "Name", json_object_new_string(fqdn));
		json_object_object_add(mq, "Type", json_object_new_string(rtype));
		json_object_object_add(mq, "Content", json_object_new_string(val));
		json_object_object_add(mq, "TTL", json_object_new_int(ttl >= 60 ? ttl : 300));
	}
	lumen_http_resp_t mresp;
	tc3_call(dom, "teo", "2022-09-01", act, id, ukey,
	         json_object_to_json_string_ext(mq, JSON_C_TO_STRING_PLAIN), &mresp);
	json_object_put(mq);
	bool ok = tc3_resp_ok(mresp.json, NULL, err, err_sz);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}
