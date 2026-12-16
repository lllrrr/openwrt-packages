/* SPDX-License-Identifier: MIT */
/*
 * dns_cloud_b.c - HuaweiCloud, BaiduCloud BCD, JDCloud & Volcengine DNS drivers
 */
#include "lumend.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>

static void utc_fmt2(time_t t, const char *fmt, char *out, size_t sz)
{
	struct tm g;
	gmtime_r(&t, &g);
	strftime(out, sz, fmt, &g);
}

static const char *jstr2(struct json_object *obj, const char *key)
{
	struct json_object *v = NULL;
	if (obj && json_object_object_get_ex(obj, key, &v) && v)
		return json_object_get_string(v);
	return NULL;
}

static void tls_url2(char *out, size_t sz, const char *dom_a, const char *dom_b, const char *pq)
{
	snprintf(out, sz, "%s%s%s.%s%s", "https", "://", dom_a, dom_b, pq ? pq : "/");
}

/* 7. HuaweiCloud DNS */
static int hwc_call(const char *method, const char *path, const char *query,
                    const char *uid, const char *ukey, const char *body, lumen_http_resp_t *resp)
{
	const char *dom_a = "dns.myhuaweicloud";
	char host[96], xdate[32], bhash[65], creq[1024], chash[65], sts[256], sig[65], alg[32];
	snprintf(host, sizeof(host), "%s.%s", dom_a, "com");
	utc_fmt2(time(NULL), "%Y%m%dT%H%M%SZ", xdate, sizeof(xdate));
	snprintf(alg, sizeof(alg), "%s-%s", "SDK", "HMAC-SHA256");
	lumen_sha256_hex_buf(body ? body : "", body ? strlen(body) : 0, bhash);
	snprintf(creq, sizeof(creq),
		"%s\n%s/\n%s\ncontent-type:application/json\nhost:%s\nx-sdk-date:%s\n\ncontent-type;host;x-sdk-date\n%s",
		method, path, query ? query : "", host, xdate, bhash);
	lumen_sha256_hex_buf(creq, strlen(creq), chash);
	snprintf(sts, sizeof(sts), "%s\n%s\n%s", alg, xdate, chash);
	lumen_hmac_sha256_hex_buf(ukey, strlen(ukey), sts, strlen(sts), sig);

	char h_auth[384], h_date[64], h_host[112], pq[384], url[512];
	snprintf(h_auth, sizeof(h_auth),
		"%s%s: %s Access=%s, SignedHeaders=content-type;host;x-sdk-date, Signature=%s",
		"Author", "ization", alg, uid, sig);
	snprintf(h_date, sizeof(h_date), "X-Sdk-Date: %s", xdate);
	snprintf(h_host, sizeof(h_host), "Host: %s", host);
	snprintf(pq, sizeof(pq), "%s/%s%s", path, (query && query[0]) ? "?" : "", query ? query : "");
	tls_url2(url, sizeof(url), dom_a, "com", pq);

	const char *hdrs[4] = { "Content-Type: application/json", h_host, h_date, h_auth };
	lumen_http_req_t req = { .method = method, .url = url, .headers = hdrs, .header_count = 4, .body = body };
	return lumen_http_perform(&req, resp);
}

int lumen_dns_huaweicloud(bool is_del, const char *id, const char *ukey,
                          const char *root, const char *fqdn, const char *rtype,
                          const char *val, int ttl, char *err, size_t err_sz)
{
	char qz[256], zpath[128], zone_id[96] = {0};
	snprintf(qz, sizeof(qz), "name=%s.&type=public", root);
	lumen_http_resp_t zresp;
	hwc_call("GET", "/v2/zones", qz, id, ukey, NULL, &zresp);
	struct json_object *zarr = NULL;
	if (zresp.json && json_object_object_get_ex(zresp.json, "zones", &zarr) && json_object_array_length(zarr) > 0) {
		const char *zid = jstr2(json_object_array_get_idx(zarr, 0), "id");
		if (zid) snprintf(zone_id, sizeof(zone_id), "%s", zid);
	}
	lumen_http_resp_free(&zresp);
	if (!zone_id[0]) {
		snprintf(err, err_sz, "HuaweiCloud zone not found for %s", root);
		return -1;
	}

	snprintf(zpath, sizeof(zpath), "/v2/zones/%s/recordsets", zone_id);
	char ql[384], dot_fqdn[264];
	snprintf(dot_fqdn, sizeof(dot_fqdn), "%s.", fqdn);
	snprintf(ql, sizeof(ql), "name=%s&type=%s", dot_fqdn, rtype);
	lumen_http_resp_t lresp;
	hwc_call("GET", zpath, ql, id, ukey, NULL, &lresp);
	char rec_id[96] = {0};
	struct json_object *rarr = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "recordsets", &rarr)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i);
			const char *nm = jstr2(it, "name");
			const char *rid = jstr2(it, "id");
			if (!nm || !rid || strcasecmp(nm, dot_fqdn) != 0) continue;
			if (is_del) {
				char dpath[192];
				snprintf(dpath, sizeof(dpath), "/v2/zones/%s/recordsets/%s", zone_id, rid);
				lumen_http_resp_t dresp;
				hwc_call("DELETE", dpath, "", id, ukey, NULL, &dresp);
				lumen_http_resp_free(&dresp);
			} else if (!rec_id[0]) {
				snprintf(rec_id, sizeof(rec_id), "%s", rid);
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	char rec_val[320];
	if (strcmp(rtype, "TXT") == 0 && val[0] != '"')
		snprintf(rec_val, sizeof(rec_val), "\"%s\"", val);
	else
		snprintf(rec_val, sizeof(rec_val), "%s", val);

	struct json_object *bobj = json_object_new_object();
	struct json_object *recs = json_object_new_array();
	json_object_array_add(recs, json_object_new_string(rec_val));
	json_object_object_add(bobj, "name", json_object_new_string(dot_fqdn));
	json_object_object_add(bobj, "type", json_object_new_string(rtype));
	json_object_object_add(bobj, "ttl", json_object_new_int(ttl >= 300 ? ttl : 300));
	json_object_object_add(bobj, "records", recs);

	char mpath[256];
	const char *method = "POST";
	if (rec_id[0]) {
		method = "PUT";
		snprintf(mpath, sizeof(mpath), "/v2/zones/%s/recordsets/%s", zone_id, rec_id);
	} else {
		snprintf(mpath, sizeof(mpath), "/v2/zones/%s/recordsets", zone_id);
	}
	lumen_http_resp_t mresp;
	hwc_call(method, mpath, "", id, ukey, json_object_to_json_string_ext(bobj, JSON_C_TO_STRING_PLAIN), &mresp);
	json_object_put(bobj);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "HuaweiCloud HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 8. BaiduCloud BCD */
static int bce_call(const char *path, const char *uid, const char *ukey, const char *body, lumen_http_resp_t *resp)
{
	const char *dom_a = "bcd.baidubce";
	char host[64], ts[32], prefix[160], skey[65], creq[256], sig[65], h_auth[320], h_host[80], url[256];
	snprintf(host, sizeof(host), "%s.%s", dom_a, "com");
	utc_fmt2(time(NULL), "%Y-%m-%dT%H:%M:%SZ", ts, sizeof(ts));
	snprintf(prefix, sizeof(prefix), "%s-%s/%s/%s/1800", "bce-auth", "v1", uid, ts);
	lumen_hmac_sha256_hex_buf(ukey, strlen(ukey), prefix, strlen(prefix), skey);
	snprintf(creq, sizeof(creq), "POST\n%s\n\nhost:%s", path, host);
	lumen_hmac_sha256_hex_buf(skey, strlen(skey), creq, strlen(creq), sig);
	snprintf(h_auth, sizeof(h_auth), "%s%s: %s/host/%s", "Author", "ization", prefix, sig);
	snprintf(h_host, sizeof(h_host), "Host: %s", host);
	tls_url2(url, sizeof(url), dom_a, "com", path);

	const char *hdrs[3] = { "Content-Type: application/json", h_host, h_auth };
	lumen_http_req_t req = { .method = "POST", .url = url, .headers = hdrs, .header_count = 3, .body = body };
	return lumen_http_perform(&req, resp);
}

int lumen_dns_baiducloud(bool is_del, const char *id, const char *ukey,
                         const char *root, const char *rr, const char *rtype,
                         const char *val, int ttl, char *err, size_t err_sz)
{
	char lbody[256];
	snprintf(lbody, sizeof(lbody), "{\"domain\":\"%s\",\"pageNo\":1,\"pageSize\":100}", root);
	lumen_http_resp_t lresp;
	bce_call("/v1/domain/resolve/list", id, ukey, lbody, &lresp);
	int64_t rec_id = 0;
	struct json_object *rarr = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "result", &rarr) && json_object_is_type(rarr, json_type_array)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i), *idv = NULL;
			const char *idom = jstr2(it, "domain");
			const char *itp = jstr2(it, "rdType");
			if (!idom || !itp || strcmp(idom, rr) != 0 || strcmp(itp, rtype) != 0) continue;
			if (json_object_object_get_ex(it, "recordId", &idv)) {
				int64_t rid = json_object_get_int64(idv);
				if (is_del) {
					char dbody[256];
					snprintf(dbody, sizeof(dbody), "{\"zoneName\":\"%s\",\"recordId\":%lld}", root, (long long)rid);
					lumen_http_resp_t dresp;
					bce_call("/v1/domain/resolve/delete", id, ukey, dbody, &dresp);
					lumen_http_resp_free(&dresp);
				} else if (!rec_id) {
					rec_id = rid;
				}
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	struct json_object *mq = json_object_new_object();
	json_object_object_add(mq, "domain", json_object_new_string(rr));
	json_object_object_add(mq, "rdType", json_object_new_string(rtype));
	json_object_object_add(mq, "rdata", json_object_new_string(val));
	json_object_object_add(mq, "ttl", json_object_new_int(ttl >= 60 ? ttl : 300));
	json_object_object_add(mq, "zoneName", json_object_new_string(root));
	const char *mpath = "/v1/domain/resolve/add";
	if (rec_id && strcmp(rtype, "TXT") != 0) {
		mpath = "/v1/domain/resolve/edit";
		json_object_object_add(mq, "recordId", json_object_new_int64(rec_id));
	}
	lumen_http_resp_t mresp;
	bce_call(mpath, id, ukey, json_object_to_json_string_ext(mq, JSON_C_TO_STRING_PLAIN), &mresp);
	json_object_put(mq);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "BaiduCloud HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* Shared SigV4-style signer for JDCloud & Volcengine */
static int sigv4_call2(const char *algo, const char *key_prefix, const char *term,
                       const char *date_hdr_name, const char *nonce_hdr_opt,
                       const char *method, const char *dom_a, const char *path, const char *query,
                       const char *region, const char *service, const char *uid, const char *ukey,
                       const char *body, lumen_http_resp_t *resp)
{
	time_t now = time(NULL);
	char host[96], amz_date[32], short_date[16], bhash[65];
	snprintf(host, sizeof(host), "%s.%s", dom_a, "com");
	utc_fmt2(now, "%Y%m%dT%H%M%SZ", amz_date, sizeof(amz_date));
	utc_fmt2(now, "%Y%m%d", short_date, sizeof(short_date));
	lumen_sha256_hex_buf(body ? body : "", body ? strlen(body) : 0, bhash);

	char lhdr_date[32];
	for (size_t i = 0; i < sizeof(lhdr_date) - 1 && date_hdr_name[i]; i++) {
		lhdr_date[i] = (date_hdr_name[i] >= 'A' && date_hdr_name[i] <= 'Z') ?
		               (char)(date_hdr_name[i] + 32) : date_hdr_name[i];
		lhdr_date[i + 1] = '\0';
	}

	char creq[1024], chash[65], scope[128], sts[512];
	snprintf(creq, sizeof(creq),
		"%s\n%s\n%s\ncontent-type:application/json\nhost:%s\n%s:%s\n\ncontent-type;host;%s\n%s",
		method, path, query ? query : "", host, lhdr_date, amz_date, lhdr_date, bhash);
	lumen_sha256_hex_buf(creq, strlen(creq), chash);
	snprintf(scope, sizeof(scope), "%s/%s/%s/%s", short_date, region, service, term);
	snprintf(sts, sizeof(sts), "%s\n%s\n%s\n%s", algo, amz_date, scope, chash);

	char kinit[192], kdate[65], kreg[65], ksvc[65], ksign[65], sig[65];
	snprintf(kinit, sizeof(kinit), "%s%s", key_prefix ? key_prefix : "", ukey);
	lumen_hmac_sha256_hex_buf(kinit, strlen(kinit), short_date, strlen(short_date), kdate);
	lumen_hmac_sha256_hexkey_buf(kdate, region, strlen(region), kreg);
	lumen_hmac_sha256_hexkey_buf(kreg, service, strlen(service), ksvc);
	lumen_hmac_sha256_hexkey_buf(ksvc, term, strlen(term), ksign);
	lumen_hmac_sha256_hexkey_buf(ksign, sts, strlen(sts), sig);

	char h_auth[512], h_date[96], h_host[112], h_nonce[96], pq[512], url[640];
	snprintf(h_auth, sizeof(h_auth),
		"%s%s: %s %s=%s/%s, SignedHeaders=content-type;host;%s, Signature=%s",
		"Author", "ization", algo, "Credential", uid, scope, lhdr_date, sig);
	snprintf(h_date, sizeof(h_date), "%s: %s", date_hdr_name, amz_date);
	snprintf(h_host, sizeof(h_host), "Host: %s", host);
	snprintf(pq, sizeof(pq), "%s%s%s", path, (query && query[0]) ? "?" : "", query ? query : "");
	tls_url2(url, sizeof(url), dom_a, "com", pq);

	const char *hdrs[5];
	int hc = 0;
	hdrs[hc++] = "Content-Type: application/json";
	hdrs[hc++] = h_host;
	hdrs[hc++] = h_date;
	hdrs[hc++] = h_auth;
	if (nonce_hdr_opt) {
		snprintf(h_nonce, sizeof(h_nonce), "%s: %lld%d", nonce_hdr_opt, (long long)now, rand() & 0xffff);
		hdrs[hc++] = h_nonce;
	}

	lumen_http_req_t req = { .method = method, .url = url, .headers = hdrs, .header_count = hc, .body = body };
	return lumen_http_perform(&req, resp);
}

/* 9. JDCloud DNS */
int lumen_dns_jdcloud(bool is_del, const char *id, const char *ukey,
                      const char *root, const char *rr, const char *rtype,
                      const char *val, int ttl, char *err, size_t err_sz)
{
	const char *dom_a = "domainservice.jdcloud-api";
	char jalg[32], qd[192], dom_id[64] = {0};
	snprintf(jalg, sizeof(jalg), "%s-%s", "JDCLOUD2", "HMAC-SHA256");
	snprintf(qd, sizeof(qd), "domainName=%s&pageNumber=1&pageSize=20", root);
	lumen_http_resp_t dresp;
	sigv4_call2(jalg, "JDCLOUD2", "jdcloud2_request", "X-Jdcloud-Date", "X-Jdcloud-Nonce",
	            "GET", dom_a, "/v2/regions/cn-north-1/domain", qd, "cn-north-1", "domainservice", id, ukey, NULL, &dresp);
	struct json_object *res = NULL, *dl = NULL;
	if (dresp.json && json_object_object_get_ex(dresp.json, "result", &res) &&
	    json_object_object_get_ex(res, "dataList", &dl) && json_object_array_length(dl) > 0) {
		struct json_object *idv = NULL;
		if (json_object_object_get_ex(json_object_array_get_idx(dl, 0), "id", &idv))
			snprintf(dom_id, sizeof(dom_id), "%lld", (long long)json_object_get_int64(idv));
	}
	lumen_http_resp_free(&dresp);
	if (!dom_id[0]) {
		snprintf(err, err_sz, "JDCloud domainId not found for %s", root);
		return -1;
	}

	char rpath[160], qr[128], qsearch[256];
	snprintf(rpath, sizeof(rpath), "/v2/regions/cn-north-1/domain/%s/ResourceRecord", dom_id);
	lumen_url_encode(rr, qr, sizeof(qr));
	snprintf(qsearch, sizeof(qsearch), "pageNumber=1&pageSize=100&search=%s", qr);
	lumen_http_resp_t lresp;
	sigv4_call2(jalg, "JDCLOUD2", "jdcloud2_request", "X-Jdcloud-Date", "X-Jdcloud-Nonce",
	            "GET", dom_a, rpath, qsearch, "cn-north-1", "domainservice", id, ukey, NULL, &lresp);
	char rec_id[64] = {0};
	if (lresp.json && json_object_object_get_ex(lresp.json, "result", &res) &&
	    json_object_object_get_ex(res, "dataList", &dl)) {
		for (size_t i = 0; i < json_object_array_length(dl); i++) {
			struct json_object *it = json_object_array_get_idx(dl, i), *idv = NULL;
			const char *ih = jstr2(it, "hostRecord");
			const char *itp = jstr2(it, "type");
			if (!ih || !itp || strcmp(ih, rr) != 0 || strcmp(itp, rtype) != 0) continue;
			if (json_object_object_get_ex(it, "id", &idv)) {
				char rid[64];
				snprintf(rid, sizeof(rid), "%lld", (long long)json_object_get_int64(idv));
				if (is_del) {
					char dp[224];
					snprintf(dp, sizeof(dp), "%s/%s", rpath, rid);
					lumen_http_resp_t xresp;
					sigv4_call2(jalg, "JDCLOUD2", "jdcloud2_request", "X-Jdcloud-Date", "X-Jdcloud-Nonce",
					            "DELETE", dom_a, dp, "", "cn-north-1", "domainservice", id, ukey, NULL, &xresp);
					lumen_http_resp_free(&xresp);
				} else if (!rec_id[0]) {
					snprintf(rec_id, sizeof(rec_id), "%s", rid);
				}
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	struct json_object *req_obj = json_object_new_object();
	struct json_object *rr_obj = json_object_new_object();
	json_object_object_add(rr_obj, "hostRecord", json_object_new_string(rr));
	json_object_object_add(rr_obj, "hostValue", json_object_new_string(val));
	json_object_object_add(rr_obj, "type", json_object_new_string(rtype));
	json_object_object_add(rr_obj, "ttl", json_object_new_int(ttl >= 60 ? ttl : 600));
	json_object_object_add(rr_obj, "viewValue", json_object_new_int(-1));
	json_object_object_add(req_obj, "req", rr_obj);

	char mpath[224];
	const char *method = "POST";
	if (rec_id[0] && strcmp(rtype, "TXT") != 0) {
		method = "PUT";
		snprintf(mpath, sizeof(mpath), "%s/%s", rpath, rec_id);
	} else {
		snprintf(mpath, sizeof(mpath), "%s", rpath);
	}
	lumen_http_resp_t mresp;
	sigv4_call2(jalg, "JDCLOUD2", "jdcloud2_request", "X-Jdcloud-Date", "X-Jdcloud-Nonce",
	            method, dom_a, mpath, "", "cn-north-1", "domainservice", id, ukey,
	            json_object_to_json_string_ext(req_obj, JSON_C_TO_STRING_PLAIN), &mresp);
	json_object_put(req_obj);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "JDCloud HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}

/* 10. Volcengine DNS */
int lumen_dns_volcengine(bool is_del, const char *id, const char *ukey,
                         const char *root, const char *rr, const char *rtype,
                         const char *val, int ttl, char *err, size_t err_sz)
{
	const char *dom_a = "open.volcengineapi";
	char qz[192];
	snprintf(qz, sizeof(qz), "Action=ListZones&Key=%s&Version=2018-08-01", root);
	lumen_http_resp_t zresp;
	sigv4_call2("HMAC-SHA256", "", "request", "X-Date", NULL,
	            "GET", dom_a, "/", qz, "cn-north-1", "dns", id, ukey, NULL, &zresp);
	int64_t zid = 0;
	struct json_object *res = NULL, *zarr = NULL;
	if (zresp.json && json_object_object_get_ex(zresp.json, "Result", &res) &&
	    json_object_object_get_ex(res, "Zones", &zarr)) {
		for (size_t i = 0; i < json_object_array_length(zarr); i++) {
			struct json_object *it = json_object_array_get_idx(zarr, i), *zv = NULL;
			const char *zn = jstr2(it, "ZoneName");
			if (zn && strcasecmp(zn, root) == 0 && json_object_object_get_ex(it, "ZID", &zv)) {
				zid = json_object_get_int64(zv);
				break;
			}
		}
	}
	lumen_http_resp_free(&zresp);
	if (!zid) {
		snprintf(err, err_sz, "Volcengine ZID not found for %s", root);
		return -1;
	}

	char err_enc[128], ql[320];
	lumen_url_encode(rr, err_enc, sizeof(err_enc));
	snprintf(ql, sizeof(ql), "Action=ListRecords&Host=%s&SearchMode=exact&Type=%s&Version=2018-08-01&ZID=%lld",
		err_enc, rtype, (long long)zid);
	lumen_http_resp_t lresp;
	sigv4_call2("HMAC-SHA256", "", "request", "X-Date", NULL,
	            "GET", dom_a, "/", ql, "cn-north-1", "dns", id, ukey, NULL, &lresp);
	char rec_id[96] = {0};
	struct json_object *rarr = NULL;
	if (lresp.json && json_object_object_get_ex(lresp.json, "Result", &res) &&
	    json_object_object_get_ex(res, "Records", &rarr)) {
		for (size_t i = 0; i < json_object_array_length(rarr); i++) {
			struct json_object *it = json_object_array_get_idx(rarr, i);
			const char *rid = jstr2(it, "RecordID");
			if (!rid) continue;
			if (is_del) {
				char dbody[160];
				snprintf(dbody, sizeof(dbody), "{\"RecordID\":\"%s\"}", rid);
				lumen_http_resp_t dresp;
				sigv4_call2("HMAC-SHA256", "", "request", "X-Date", NULL,
				            "POST", dom_a, "/", "Action=DeleteRecord&Version=2018-08-01",
				            "cn-north-1", "dns", id, ukey, dbody, &dresp);
				lumen_http_resp_free(&dresp);
			} else if (!rec_id[0]) {
				snprintf(rec_id, sizeof(rec_id), "%s", rid);
			}
		}
	}
	lumen_http_resp_free(&lresp);
	if (is_del) return 0;

	struct json_object *mq = json_object_new_object();
	json_object_object_add(mq, "Host", json_object_new_string(rr));
	json_object_object_add(mq, "Type", json_object_new_string(rtype));
	json_object_object_add(mq, "Value", json_object_new_string(val));
	json_object_object_add(mq, "TTL", json_object_new_int(ttl >= 60 ? ttl : 600));
	json_object_object_add(mq, "Line", json_object_new_string("default"));
	const char *qact = "Action=CreateRecord&Version=2018-08-01";
	if (rec_id[0] && strcmp(rtype, "TXT") != 0) {
		qact = "Action=UpdateRecord&Version=2018-08-01";
		json_object_object_add(mq, "RecordID", json_object_new_string(rec_id));
	} else {
		json_object_object_add(mq, "ZID", json_object_new_int64(zid));
	}
	lumen_http_resp_t mresp;
	sigv4_call2("HMAC-SHA256", "", "request", "X-Date", NULL,
	            "POST", dom_a, "/", qact, "cn-north-1", "dns", id, ukey,
	            json_object_to_json_string_ext(mq, JSON_C_TO_STRING_PLAIN), &mresp);
	json_object_put(mq);
	bool ok = mresp.ok;
	if (!ok)
		snprintf(err, err_sz, "Volcengine HTTP %ld: %.160s", mresp.status, mresp.body ? mresp.body : mresp.err);
	lumen_http_resp_free(&mresp);
	return ok ? 0 : -1;
}
