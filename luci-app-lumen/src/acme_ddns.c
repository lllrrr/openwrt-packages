/* SPDX-License-Identifier: MIT */
/*
 * acme_ddns.c - Pure-C11 DDNS Synchronizer & RFC 8555 ACME v2 Certificate Client
 * Supports Let's Encrypt Production & Staging, sequential multi-SAN DNS-01 (Wildcard + Apex
 * across all 22 Providers without TXT RRset overwrite) & HTTP-01, with live progress state.
 */
#include "ctl_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
#include <sys/stat.h>

static const char *uci_str(struct uci_context *ctx, struct uci_section *s, const char *k, const char *def)
{
	const char *v = uci_lookup_option_string(ctx, s, k);
	return (v && v[0]) ? v : def;
}

static bool uci_bool(struct uci_context *ctx, struct uci_section *s, const char *k, bool def)
{
	const char *v = uci_lookup_option_string(ctx, s, k);
	if (!v || !v[0]) return def;
	return (strcmp(v, "1") == 0 || strcasecmp(v, "true") == 0 || strcasecmp(v, "yes") == 0);
}

static void uci_normalized_dom_csv(struct uci_context *ctx, struct uci_section *s, const char *k, char *out, size_t out_sz)
{
	out[0] = '\0';
	struct uci_option *o = uci_lookup_option(ctx, s, k);
	if (!o) return;
	size_t off = 0;

	if (o->type == UCI_TYPE_STRING && o->v.string) {
		char buf[1024];
		snprintf(buf, sizeof(buf), "%s", o->v.string);
		char *save = NULL;
		for (char *tok = strtok_r(buf, " ,;\t\r\n", &save); tok; tok = strtok_r(NULL, " ,;\t\r\n", &save)) {
			char clean[192];
			lumen_normalize_domain(tok, clean, sizeof(clean));
			if (!clean[0]) continue;
			int w = snprintf(out + off, out_sz - off, "%s%s", off ? "," : "", clean);
			if (w > 0 && off + (size_t)w < out_sz) off += (size_t)w;
		}
	} else if (o->type == UCI_TYPE_LIST) {
		struct uci_element *e;
		uci_foreach_element(&o->v.list, e) {
			if (!e->name || !e->name[0]) continue;
			char clean[192];
			lumen_normalize_domain(e->name, clean, sizeof(clean));
			if (!clean[0]) continue;
			int w = snprintf(out + off, out_sz - off, "%s%s", off ? "," : "", clean);
			if (w > 0 && off + (size_t)w < out_sz) off += (size_t)w;
		}
	}
}

static const char *jget_str(struct json_object *obj, const char *k)
{
	struct json_object *v = NULL;
	if (obj && json_object_object_get_ex(obj, k, &v) && v)
		return json_object_get_string(v);
	return "";
}

static void write_acme_job_progress(const char *cid, bool running, bool ok, const char *stage, const char *err_msg, int days_left)
{
	mkdir(LUMEN_RUNTIME_DIR, 0755);
	struct json_object *j = json_object_new_object();
	json_object_object_add(j, "id", json_object_new_string(cid ? cid : ""));
	json_object_object_add(j, "running", json_object_new_boolean(running));
	json_object_object_add(j, "done", json_object_new_boolean(!running));
	json_object_object_add(j, "ok", json_object_new_boolean(ok));
	json_object_object_add(j, "stage", json_object_new_string(stage ? stage : ""));
	if (err_msg && err_msg[0])
		json_object_object_add(j, "error", json_object_new_string(err_msg));
	if (days_left >= 0)
		json_object_object_add(j, "days_left", json_object_new_int(days_left));
	json_object_object_add(j, "updated_at", json_object_new_int64((int64_t)time(NULL)));

	char tmp[280];
	snprintf(tmp, sizeof(tmp), "%s.tmp.%d", LUMEN_ACME_JOB_STATE, (int)getpid());
	if (json_object_to_file_ext(tmp, j, JSON_C_TO_STRING_PLAIN) == 0) {
		chmod(tmp, 0644);
		rename(tmp, LUMEN_ACME_JOB_STATE);
	} else {
		unlink(tmp);
	}
	json_object_put(j);
}

/* ========================= DDNS Engine ========================= */

int lumen_cmd_ddns_sync(const char *only_id, bool force)
{
	mkdir(LUMEN_ETC_DIR, 0700);
	mkdir(LUMEN_ETC_DIR "/state", 0700);

	struct uci_context *ctx = uci_alloc_context();
	struct uci_package *pkg = NULL;
	if (!ctx || uci_load(ctx, "lumen", &pkg) != UCI_OK || !pkg) {
		if (ctx) uci_free_context(ctx);
		puts("{\"ok\":false,\"error\":\"cannot load /etc/config/lumen\"}");
		return 1;
	}

	struct json_object *state = lumen_load_json_file_obj(LUMEN_DDNS_STATE);
	int updated = 0, skipped = 0, failed = 0;
	char last_err[256] = {0};

	struct uci_element *e;
	uci_foreach_element(&pkg->sections, e) {
		struct uci_section *s = uci_to_section(e);
		if (strcmp(s->type, "ddns") != 0) continue;
		const char *sid = s->e.name;
		if (only_id && only_id[0] && strcmp(only_id, sid) != 0)
			continue;
		if (!only_id && !uci_bool(ctx, s, "enabled", true))
			continue;

		const char *prov = uci_str(ctx, s, "provider", "cloudflare");
		const char *aid = uci_str(ctx, s, "api_id", "");
		const char *asec = uci_str(ctx, s, "api_secret", "");
		const char *ext = uci_str(ctx, s, "ext_param", "");
		int ttl = atoi(uci_str(ctx, s, "ttl", "120"));
		bool v4_en = uci_bool(ctx, s, "ipv4_enable", false);
		bool v6_en = uci_bool(ctx, s, "ipv6_enable", true);

		char dom_csv[768];
		uci_normalized_dom_csv(ctx, s, "domain", dom_csv, sizeof(dom_csv));
		if (!dom_csv[0] || (!v4_en && !v6_en))
			continue;

		struct json_object *prev = NULL;
		json_object_object_get_ex(state, sid, &prev);
		const char *prev_v4 = prev ? jget_str(prev, "ipv4") : "";
		const char *prev_v6 = prev ? jget_str(prev, "ipv6") : "";
		const char *prev_doms = prev ? jget_str(prev, "domains") : "";

		char cur_v4[64] = {0}, cur_v6[64] = {0}, rule_err[256] = {0};
		bool rule_ok = true;

		if (v4_en) {
			const char *sm = uci_str(ctx, s, "ipv4_source", "iface");
			const char *sv = strcmp(sm, "url") == 0 ? uci_str(ctx, s, "ipv4_url", "") :
			                 (strcmp(sm, "cmd") == 0 ? uci_str(ctx, s, "ipv4_cmd", "") : uci_str(ctx, s, "ipv4_iface", "wan"));
			if (lumen_detect_ip(4, sm, sv, cur_v4, sizeof(cur_v4), rule_err, sizeof(rule_err)) != 0)
				rule_ok = false;
		}
		if (v6_en) {
			const char *sm = uci_str(ctx, s, "ipv6_source", "iface");
			const char *sv = strcmp(sm, "url") == 0 ? uci_str(ctx, s, "ipv6_url", "") :
			                 (strcmp(sm, "cmd") == 0 ? uci_str(ctx, s, "ipv6_cmd", "") : uci_str(ctx, s, "ipv6_iface", "auto"));
			if (lumen_detect_ip(6, sm, sv, cur_v6, sizeof(cur_v6), rule_err, sizeof(rule_err)) != 0)
				rule_ok = false;
		}

		bool same_doms = (strcmp(prev_doms, dom_csv) == 0);
		bool need_v4 = v4_en && cur_v4[0] && (force || !same_doms || strcmp(prev_v4, cur_v4) != 0);
		bool need_v6 = v6_en && cur_v6[0] && (force || !same_doms || strcmp(prev_v6, cur_v6) != 0);

		if (!need_v4 && !need_v6 && rule_ok) {
			skipped++;
			continue;
		}

		char dcopy[768];
		snprintf(dcopy, sizeof(dcopy), "%s", dom_csv);
		char *save = NULL;
		for (char *fqdn = strtok_r(dcopy, ",", &save); fqdn; fqdn = strtok_r(NULL, ",", &save)) {
			if (!fqdn[0]) continue;
			char rr[128], root[128], op_err[200];
			lumen_split_fqdn(pkg, fqdn, rr, sizeof(rr), root, sizeof(root));
			if (need_v4) {
				if (lumen_dns_record_op(false, prov, aid, asec, ext, root, rr, fqdn, "A", cur_v4, ttl, op_err, sizeof(op_err)) != 0) {
					rule_ok = false;
					snprintf(rule_err, sizeof(rule_err), "%s", op_err);
				}
			}
			if (need_v6) {
				if (lumen_dns_record_op(false, prov, aid, asec, ext, root, rr, fqdn, "AAAA", cur_v6, ttl, op_err, sizeof(op_err)) != 0) {
					rule_ok = false;
					snprintf(rule_err, sizeof(rule_err), "%s", op_err);
				}
			}
		}

		struct json_object *st = json_object_new_object();
		json_object_object_add(st, "ok", json_object_new_boolean(rule_ok));
		json_object_object_add(st, "domains", json_object_new_string(dom_csv));
		json_object_object_add(st, "ipv4", json_object_new_string(cur_v4));
		json_object_object_add(st, "ipv6", json_object_new_string(cur_v6));
		json_object_object_add(st, "updated_at", json_object_new_int64((int64_t)time(NULL)));
		json_object_object_add(st, "message", json_object_new_string(rule_ok ? "OK" : rule_err));
		json_object_object_add(state, sid, st);

		if (rule_ok) {
			updated++;
			lumen_log("INFO", "DDNS [%s] synced (%s%s%s)", sid, cur_v4, (cur_v4[0] && cur_v6[0]) ? " / " : "", cur_v6);
		} else {
			failed++;
			snprintf(last_err, sizeof(last_err), "%s", rule_err);
			lumen_log("ERR", "DDNS [%s] failed: %s", sid, rule_err);
		}
	}

	lumen_save_json_file_obj(LUMEN_DDNS_STATE, state);
	json_object_put(state);
	uci_free_context(ctx);

	struct json_object *out = json_object_new_object();
	json_object_object_add(out, "ok", json_object_new_boolean(failed == 0));
	json_object_object_add(out, "updated", json_object_new_int(updated));
	json_object_object_add(out, "skipped", json_object_new_int(skipped));
	json_object_object_add(out, "failed", json_object_new_int(failed));
	if (last_err[0])
		json_object_object_add(out, "error", json_object_new_string(last_err));
	puts(json_object_to_json_string_ext(out, JSON_C_TO_STRING_PLAIN));
	json_object_put(out);
	return failed == 0 ? 0 : 1;
}

/* ========================= RFC 8555 ACME v2 Engine ========================= */

typedef struct {
	char dir_url[256];
	char new_nonce[256];
	char new_account[256];
	char new_order[256];
	char acct_key[256];
	char kid[512];
	char nonce[256];
} acme_sess_t;

static int acme_fetch_nonce(acme_sess_t *s)
{
	if (s->nonce[0]) return 0;
	lumen_http_req_t req = { .method = "HEAD", .url = s->new_nonce, .timeout_sec = 15 };
	lumen_http_resp_t resp;
	lumen_http_perform(&req, &resp);
	if (resp.replay_nonce[0])
		snprintf(s->nonce, sizeof(s->nonce), "%s", resp.replay_nonce);
	lumen_http_resp_free(&resp);
	return s->nonce[0] ? 0 : -1;
}

static int acme_signed_post(acme_sess_t *s, const char *url, const char *payload_or_null,
                            bool use_jwk, lumen_http_resp_t *resp)
{
	if (!resp)
		return -1;
	memset(resp, 0, sizeof(*resp));

	const char *jose_hdr[1] = { "Content-Type: application/jose+json" };
	for (int attempt = 0; attempt < 2; attempt++) {
		if (acme_fetch_nonce(s) != 0)
			return -1;

		char prot[1024];
		if (use_jwk) {
			char jwk[256];
			if (lumen_acme_jwk_info(s->acct_key, NULL, jwk, sizeof(jwk), NULL, 0, NULL, 0) != 0)
				return -1;
			snprintf(prot, sizeof(prot), "{\"alg\":\"ES256\",\"jwk\":%s,\"nonce\":\"%s\",\"url\":\"%s\"}",
				jwk, s->nonce, url);
		} else {
			snprintf(prot, sizeof(prot), "{\"alg\":\"ES256\",\"kid\":\"%s\",\"nonce\":\"%s\",\"url\":\"%s\"}",
				s->kid, s->nonce, url);
		}
		s->nonce[0] = '\0';

		char *jws = lumen_acme_sign_jws_alloc(s->acct_key, prot, payload_or_null);
		if (!jws) return -1;

		lumen_http_req_t req = { .method = "POST", .url = url, .headers = jose_hdr, .header_count = 1, .body = jws, .timeout_sec = 30 };
		lumen_http_perform(&req, resp);
		free(jws);

		if (resp->replay_nonce[0])
			snprintf(s->nonce, sizeof(s->nonce), "%s", resp->replay_nonce);

		if (resp->status == 400 && resp->body && strstr(resp->body, "badNonce") != NULL && attempt == 0) {
			lumen_http_resp_free(resp);
			memset(resp, 0, sizeof(*resp));
			continue;
		}
		return 0;
	}
	return -1;
}

/*
 * 退避重试包装：LE 在短时间内多次 newOrder/finalize 时常返回 429 或 5xx，
 * 且 order 的证书异步生成也可能短暂未就绪。badNonce 已由 acme_signed_post 内部处理。
 * 返回 0 表示拿到了"值得解读"的响应（含 4xx），-1 表示重试耗尽。
 */
static int acme_post_retry(acme_sess_t *s, const char *url, const char *payload_or_null,
                           bool use_jwk, lumen_http_resp_t *resp, int tries)
{
	if (tries < 1) tries = 1;
	for (int i = 0; i < tries; i++) {
		long st = 0;
		memset(resp, 0, sizeof(*resp));
		if (acme_signed_post(s, url, payload_or_null, use_jwk, resp) == 0) {
			st = resp->status;
			if ((st >= 200 && st < 300) || (st != 429 && st < 500))
				return 0;
			lumen_log("WARN", "ACME HTTP %ld from %.80s (try %d/%d), retrying", st, url, i + 1, tries);
		} else {
			lumen_log("WARN", "ACME request failed for %.80s (try %d/%d), retrying", url, i + 1, tries);
		}
		lumen_http_resp_free(resp);
		if (i + 1 < tries)
			sleep(3 + 5 * i);
	}
	return -1;
}

typedef struct {
	bool active;
	char fqdn[256];
	char root[128];
	char rr[128];
	char val[128];
	char http01_file[320];
} acme_cleanup_t;

static void cleanup_one_challenge(acme_cleanup_t *cl, const char *prov, const char *aid, const char *asec, const char *ext)
{
	if (!cl || !cl->active)
		return;
	if (cl->http01_file[0]) {
		unlink(cl->http01_file);
	} else if (cl->fqdn[0]) {
		char derr[128];
		lumen_dns_record_op(true, prov, aid, asec, ext, cl->root, cl->rr,
		                    cl->fqdn, "TXT", cl->val, 60, derr, sizeof(derr));
	}
	cl->active = false;
}

static int issue_one_cert_once(struct uci_context *ctx, struct uci_package *pkg, struct uci_section *s,
                               bool force, bool track_job, bool *did_renew, char *err, size_t err_sz)
{
	const char *cid = s->e.name;
	if (did_renew) *did_renew = false;

	if (!lumen_safe_id(cid)) {
		if (err && err_sz)
			snprintf(err, err_sz, "invalid certificate id");
		return -1;
	}

	char cdir[256], cert_pem[280], key_pem[280];
	snprintf(cdir, sizeof(cdir), "%s/certs/%s", LUMEN_ETC_DIR, cid);
	snprintf(cert_pem, sizeof(cert_pem), "%s/fullchain.pem", cdir);
	snprintf(key_pem, sizeof(key_pem), "%s/privkey.pem", cdir);

	if (!force && access(cert_pem, R_OK) == 0) {
		int cycle_days = 60;
		struct uci_section *ms = uci_lookup_section(ctx, pkg, "config");
		if (ms) {
			int c = atoi(uci_str(ctx, ms, "acme_renew_cycle", "60"));
			if (c >= 7 && c <= 83)
				cycle_days = c;
		}
		/* 标准 90 天证书：使用满 cycle_days 天 ≈ 剩余 90-cycle_days 天 */
		int rdays = 90 - cycle_days;
		if (rdays < 7) rdays = 7;
		if (rdays > 83) rdays = 83;
		struct json_object *ci = lumen_cert_info_json(cert_pem);
		struct json_object *dl_o = NULL, *de_o = NULL, *nb_o = NULL, *na_o = NULL;
		long days_left = (json_object_object_get_ex(ci, "days_left", &dl_o) && dl_o) ? (long)json_object_get_int64(dl_o) : -1;
		long days_elapsed = (json_object_object_get_ex(ci, "days_elapsed", &de_o) && de_o) ? (long)json_object_get_int64(de_o) : 0;
		time_t nb = (json_object_object_get_ex(ci, "not_before", &nb_o) && nb_o) ? (time_t)json_object_get_int64(nb_o) : 0;
		time_t na = (json_object_object_get_ex(ci, "not_after", &na_o) && na_o) ? (time_t)json_object_get_int64(na_o) : 0;
		json_object_put(ci);

		bool due_by_expiry = (days_left <= rdays);
		bool due_by_cycle = (nb > 0 && na > nb &&
			(na - nb) >= (time_t)(cycle_days + 5) * 86400 &&
			days_elapsed >= cycle_days);
		if (!due_by_expiry && !due_by_cycle)
			return 0;
	}

	char dom_csv[768];
	uci_normalized_dom_csv(ctx, s, "domain", dom_csv, sizeof(dom_csv));
	if (!dom_csv[0]) {
		snprintf(err, err_sz, "certificate domain list is empty");
		return -1;
	}

	const char *ca = uci_str(ctx, s, "ca", "letsencrypt");
	const char *chal_mode = uci_str(ctx, s, "challenge", "dns01");
	const char *prov = uci_str(ctx, s, "dns_provider", "cloudflare");
	const char *aid = uci_str(ctx, s, "api_id", "");
	const char *asec = uci_str(ctx, s, "api_secret", "");
	const char *ext = uci_str(ctx, s, "ext_param", "");
	int dns_wait = atoi(uci_str(ctx, s, "dns_wait", "120"));
	if (dns_wait < 5) dns_wait = 5;
	if (dns_wait > 120) dns_wait = 120;

	const char *email = uci_str(ctx, s, "email", "");
	if (!email[0]) {
		struct uci_section *ms = uci_lookup_section(ctx, pkg, "config");
		if (ms) email = uci_str(ctx, ms, "acme_email", "");
	}

	mkdir(LUMEN_ETC_DIR, 0700);
	mkdir(LUMEN_ETC_DIR "/certs", 0700);
	mkdir(LUMEN_ETC_DIR "/accounts", 0700);
	mkdir(LUMEN_ETC_DIR "/state", 0700);
	mkdir(LUMEN_ACME_HTTP01_DIR, 0755);
	mkdir(cdir, 0700);

	if (track_job)
		write_acme_job_progress(cid, true, false, "正在连接 Let's Encrypt ACME 目录并初始化账户...", NULL, -1);

	acme_sess_t sess;
	memset(&sess, 0, sizeof(sess));
	bool staging = (strcasecmp(ca, "letsencrypt_staging") == 0 || strcasecmp(ca, "staging") == 0);
	snprintf(sess.dir_url, sizeof(sess.dir_url), "%s%s%s.%s/directory",
		"https", "://",
		staging ? "acme-staging-v02.api.letsencrypt" : "acme-v02.api.letsencrypt", "org");
	snprintf(sess.acct_key, sizeof(sess.acct_key), "%s/accounts/%s.key",
		LUMEN_ETC_DIR, staging ? "le_staging" : "le_prod");
	char kid_file[280];
	snprintf(kid_file, sizeof(kid_file), "%s/accounts/%s.kid",
		LUMEN_ETC_DIR, staging ? "le_staging" : "le_prod");

	if (access(sess.acct_key, R_OK) != 0 && lumen_acme_keygen_file(sess.acct_key) != 0) {
		snprintf(err, err_sz, "failed to generate ACME EC P-256 account key");
		return -1;
	}

	/* 1. Discover ACME directory */
	lumen_http_req_t dreq = { .method = "GET", .url = sess.dir_url, .timeout_sec = 20 };
	lumen_http_resp_t dresp;
	memset(&dresp, 0, sizeof(dresp));
	for (int dt = 0; dt < 3; dt++) {
		if (dt > 0) {
			lumen_log("WARN", "ACME directory retry %d/3: %s", dt + 1, dresp.err[0] ? dresp.err : "HTTP error");
			lumen_http_resp_free(&dresp);
			memset(&dresp, 0, sizeof(dresp));
			sleep(5 + 10 * dt);
		}
		lumen_http_perform(&dreq, &dresp);
		if (dresp.ok && dresp.json)
			break;
	}
	if (!dresp.ok || !dresp.json) {
		snprintf(err, err_sz, "ACME directory unreachable: %s", dresp.err[0] ? dresp.err : "HTTP error");
		lumen_http_resp_free(&dresp);
		return -1;
	}
	snprintf(sess.new_nonce, sizeof(sess.new_nonce), "%s", jget_str(dresp.json, "newNonce"));
	snprintf(sess.new_account, sizeof(sess.new_account), "%s", jget_str(dresp.json, "newAccount"));
	snprintf(sess.new_order, sizeof(sess.new_order), "%s", jget_str(dresp.json, "newOrder"));
	lumen_http_resp_free(&dresp);

	/* 2. Register / Lookup Account KID */
	char acct_pay[384];
	if (email[0])
		snprintf(acct_pay, sizeof(acct_pay), "{\"termsOfServiceAgreed\":true,\"contact\":[\"mailto:%s\"]}", email);
	else
		snprintf(acct_pay, sizeof(acct_pay), "{\"termsOfServiceAgreed\":true}");
	lumen_http_resp_t aresp = {0};
	acme_signed_post(&sess, sess.new_account, acct_pay, true, &aresp);
	if (aresp.location[0]) {
		snprintf(sess.kid, sizeof(sess.kid), "%s", aresp.location);
		FILE *kf = fopen(kid_file, "w");
		if (kf) { fprintf(kf, "%s", sess.kid); fclose(kf); }
	} else {
		FILE *kf = fopen(kid_file, "r");
		if (kf) {
			if (fgets(sess.kid, sizeof(sess.kid), kf) == NULL)
				sess.kid[0] = '\0';
			fclose(kf);
		}
	}
	if (!sess.kid[0]) {
		snprintf(err, err_sz, "ACME newAccount failed (HTTP %ld): %.140s", aresp.status, aresp.body ? aresp.body : aresp.err);
		lumen_http_resp_free(&aresp);
		return -1;
	}
	lumen_http_resp_free(&aresp);

	/* 3. Create New Order */
	if (track_job)
		write_acme_job_progress(cid, true, false, "正在创建证书签发订单...", NULL, -1);

	struct json_object *ord_req = json_object_new_object();
	struct json_object *idents = json_object_new_array();
	char dcopy[768];
	snprintf(dcopy, sizeof(dcopy), "%s", dom_csv);
	char *save = NULL;
	for (char *tok = strtok_r(dcopy, ",", &save); tok; tok = strtok_r(NULL, ",", &save)) {
		if (!tok[0]) continue;
		if (tok[0] == '*' && strcmp(chal_mode, "http01") == 0) {
			json_object_put(ord_req);
			snprintf(err, err_sz, "Wildcard domain %s requires DNS-01 challenge", tok);
			return -1;
		}
		struct json_object *id_obj = json_object_new_object();
		json_object_object_add(id_obj, "type", json_object_new_string("dns"));
		json_object_object_add(id_obj, "value", json_object_new_string(tok));
		json_object_array_add(idents, id_obj);
	}
	json_object_object_add(ord_req, "identifiers", idents);

	lumen_http_resp_t oresp;
	acme_post_retry(&sess, sess.new_order, json_object_to_json_string_ext(ord_req, JSON_C_TO_STRING_PLAIN), false, &oresp, 3);
	json_object_put(ord_req);
	if (!oresp.ok || !oresp.json) {
		snprintf(err, err_sz, "ACME newOrder failed (HTTP %ld): %.150s", oresp.status, oresp.body ? oresp.body : oresp.err);
		lumen_http_resp_free(&oresp);
		return -1;
	}

	char order_url[512], finalize_url[384];
	snprintf(order_url, sizeof(order_url), "%s", oresp.location);
	snprintf(finalize_url, sizeof(finalize_url), "%s", jget_str(oresp.json, "finalize"));

	struct json_object *authz_arr = NULL;
	json_object_object_get_ex(oresp.json, "authorizations", &authz_arr);
	int n_authz = authz_arr ? (int)json_object_array_length(authz_arr) : 0;
	char authz_urls[LUMEN_MAX_CERT_DOMAINS][384];
	if (n_authz > LUMEN_MAX_CERT_DOMAINS) n_authz = LUMEN_MAX_CERT_DOMAINS;
	for (int i = 0; i < n_authz; i++)
		snprintf(authz_urls[i], sizeof(authz_urls[i]), "%s", json_object_get_string(json_object_array_get_idx(authz_arr, i)));
	lumen_http_resp_free(&oresp);

	/*
	 * 4 & 5. Sequential per-authorization provisioning + validation + immediate cleanup:
	 * Guarantees `*.example.com` + `example.com` (sharing `_acme-challenge.example.com`)
	 * NEVER overwrite each other's TXT records on single-RRset DNS APIs (HuaweiCloud, GoDaddy, deSEC, etc.)!
	 */
	const char *want_type = (strcmp(chal_mode, "http01") == 0) ? "http-01" : "dns-01";
	acme_cleanup_t cur_cl;
	memset(&cur_cl, 0, sizeof(cur_cl));
	int rc = -1;

	for (int i = 0; i < n_authz; i++) {
		lumen_http_resp_t zresp;
		acme_post_retry(&sess, authz_urls[i], NULL, false, &zresp, 3);
		if (!zresp.ok || !zresp.json) {
			snprintf(err, err_sz, "ACME authz fetch failed");
			lumen_http_resp_free(&zresp);
			goto cleanup;
		}
		if (strcmp(jget_str(zresp.json, "status"), "valid") == 0) {
			lumen_http_resp_free(&zresp);
			continue;
		}

		struct json_object *id_obj = NULL, *chals = NULL;
		json_object_object_get_ex(zresp.json, "identifier", &id_obj);
		json_object_object_get_ex(zresp.json, "challenges", &chals);
		char ident_dom[192] = {0};
		snprintf(ident_dom, sizeof(ident_dom), "%s", jget_str(id_obj, "value"));

		char tok_str[192] = {0}, chal_url[384] = {0};
		if (chals && json_object_is_type(chals, json_type_array)) {
			for (size_t k = 0; k < json_object_array_length(chals); k++) {
				struct json_object *co = json_object_array_get_idx(chals, k);
				if (strcmp(jget_str(co, "type"), want_type) == 0) {
					snprintf(tok_str, sizeof(tok_str), "%s", jget_str(co, "token"));
					snprintf(chal_url, sizeof(chal_url), "%s", jget_str(co, "url"));
					break;
				}
			}
		}
		lumen_http_resp_free(&zresp);

		if (!tok_str[0] || !chal_url[0]) {
			snprintf(err, err_sz, "ACME challenge %s not offered for %s", want_type, ident_dom);
			goto cleanup;
		}

		char key_auth[512] = {0}, dns01_val[128] = {0};
		lumen_acme_jwk_info(sess.acct_key, tok_str, NULL, 0, key_auth, sizeof(key_auth), dns01_val, sizeof(dns01_val));

		memset(&cur_cl, 0, sizeof(cur_cl));
		if (strcmp(want_type, "http-01") == 0) {
			if (track_job) {
				char stg[320];
				snprintf(stg, sizeof(stg), "正在准备 HTTP-01 验证文件 (%d/%d: %s)...", i + 1, n_authz, ident_dom);
				write_acme_job_progress(cid, true, false, stg, NULL, -1);
			}
			snprintf(cur_cl.http01_file, sizeof(cur_cl.http01_file), "%s/%s", LUMEN_ACME_HTTP01_DIR, tok_str);
			FILE *tf = fopen(cur_cl.http01_file, "w");
			if (!tf) {
				snprintf(err, err_sz, "cannot write HTTP-01 token file");
				goto cleanup;
			}
			fprintf(tf, "%s", key_auth);
			fclose(tf);
			chmod(cur_cl.http01_file, 0644);
			cur_cl.active = true;
		} else {
			if (track_job) {
				char stg[320];
				snprintf(stg, sizeof(stg), "正在通过云 API 写入 DNS TXT 记录 (%d/%d: %s)...", i + 1, n_authz, ident_dom);
				write_acme_job_progress(cid, true, false, stg, NULL, -1);
			}
			const char *base_dom = (strncmp(ident_dom, "*.", 2) == 0) ? ident_dom + 2 : ident_dom;
			snprintf(cur_cl.fqdn, sizeof(cur_cl.fqdn), "_acme-challenge.%s", base_dom);
			lumen_split_fqdn(pkg, cur_cl.fqdn, cur_cl.rr, sizeof(cur_cl.rr), cur_cl.root, sizeof(cur_cl.root));
			snprintf(cur_cl.val, sizeof(cur_cl.val), "%s", dns01_val);
			char derr[200];
			if (lumen_dns_record_op(false, prov, aid, asec, ext, cur_cl.root, cur_cl.rr,
			                        cur_cl.fqdn, "TXT", dns01_val, 60, derr, sizeof(derr)) != 0) {
				snprintf(err, err_sz, "DNS-01 TXT set failed: %s", derr);
				goto cleanup;
			}
			cur_cl.active = true;

			lumen_log("INFO", "ACME [%s] (%d/%d) waiting %ds for DNS-01 TXT propagation", cid, i + 1, n_authz, dns_wait);
			if (track_job) {
				char stg[320];
				snprintf(stg, sizeof(stg), "等待 DNS TXT 记录生效 (%d/%d: %s，等待 %d 秒)...", i + 1, n_authz, ident_dom, dns_wait);
				write_acme_job_progress(cid, true, false, stg, NULL, -1);
			}
			sleep((unsigned int)dns_wait);
		}

		if (track_job) {
			char stg[320];
			snprintf(stg, sizeof(stg), "正在向 CA 提交并轮询验证结果 (%d/%d: %s)...", i + 1, n_authz, ident_dom);
			write_acme_job_progress(cid, true, false, stg, NULL, -1);
		}

		lumen_http_resp_t tresp;
		acme_post_retry(&sess, chal_url, "{}", false, &tresp, 3);
		lumen_http_resp_free(&tresp);

		bool valid = false;
		for (int poll = 0; poll < 20; poll++) {
			sleep(3);
			lumen_http_resp_t presp = {0};
			acme_signed_post(&sess, authz_urls[i], NULL, false, &presp);
			const char *st = presp.json ? jget_str(presp.json, "status") : "";
			if (strcmp(st, "valid") == 0) {
				valid = true;
				lumen_http_resp_free(&presp);
				break;
			}
			if (strcmp(st, "invalid") == 0) {
				snprintf(err, err_sz, "ACME validation rejected for %.80s: %.120s", ident_dom, presp.body ? presp.body : "invalid");
				lumen_http_resp_free(&presp);
				goto cleanup;
			}
			lumen_http_resp_free(&presp);
		}
		if (!valid) {
			snprintf(err, err_sz, "ACME validation timed out for %s", ident_dom);
			goto cleanup;
		}

		cleanup_one_challenge(&cur_cl, prov, aid, asec, ext);
	}

	/* 6. Generate domain EC P-256 key, CSR & Finalize Order */
	if (track_job)
		write_acme_job_progress(cid, true, false, "验证已通过，正在生成 EC P-256 密钥并下载证书链...", NULL, -1);

	char next_key[300], next_cert[300];
	snprintf(next_key, sizeof(next_key), "%s.next", key_pem);
	snprintf(next_cert, sizeof(next_cert), "%s.next", cert_pem);
	if (lumen_acme_keygen_file(next_key) != 0) {
		snprintf(err, err_sz, "failed to generate domain EC P-256 key");
		goto cleanup;
	}
	char *csr_b64 = lumen_acme_make_csr_alloc(next_key, dom_csv);
	if (!csr_b64) {
		unlink(next_key);
		snprintf(err, err_sz, "failed to build X.509 SAN CSR");
		goto cleanup;
	}
	size_t fpay_sz = strlen(csr_b64) + 32;
	char *fpay = malloc(fpay_sz);
	snprintf(fpay, fpay_sz, "{\"csr\":\"%s\"}", csr_b64);
	free(csr_b64);

	lumen_http_resp_t fresp;
	int fret = acme_post_retry(&sess, finalize_url, fpay, false, &fresp, 3);
	free(fpay);
	char cert_dl_url[384] = {0};
	if (fret == 0 && fresp.json && jget_str(fresp.json, "certificate")[0])
		snprintf(cert_dl_url, sizeof(cert_dl_url), "%s", jget_str(fresp.json, "certificate"));
	lumen_http_resp_free(&fresp);

	char last_order_status[64] = {0};
	for (int poll = 0; !cert_dl_url[0] && poll < 30 && order_url[0]; poll++) {
		sleep(2);
		lumen_http_resp_t presp;
		if (acme_post_retry(&sess, order_url, NULL, false, &presp, 2) != 0) {
			lumen_http_resp_free(&presp);
			continue;
		}
		if (presp.json && jget_str(presp.json, "certificate")[0]) {
			snprintf(cert_dl_url, sizeof(cert_dl_url), "%s", jget_str(presp.json, "certificate"));
		} else if (presp.json) {
			snprintf(last_order_status, sizeof(last_order_status), "%s", jget_str(presp.json, "status"));
			if (strcmp(last_order_status, "invalid") == 0) {
				lumen_http_resp_free(&presp);
				break;
			}
		}
		lumen_http_resp_free(&presp);
	}
	if (!cert_dl_url[0]) {
		unlink(next_key);
		snprintf(err, err_sz, "ACME order finalize did not yield certificate URL (order status: %s)",
		         last_order_status[0] ? last_order_status : "unknown");
		goto cleanup;
	}

	/* 7. Download PEM fullchain & atomically install */
	lumen_http_resp_t cresp;
	acme_post_retry(&sess, cert_dl_url, NULL, false, &cresp, 3);
	if (!cresp.ok || !cresp.body || !strstr(cresp.body, "BEGIN CERTIFICATE")) {
		unlink(next_key);
		snprintf(err, err_sz, "ACME certificate download failed (HTTP %ld)", cresp.status);
		lumen_http_resp_free(&cresp);
		goto cleanup;
	}
	umask(0077);
	FILE *cf = fopen(next_cert, "wb");
	if (!cf) {
		unlink(next_key);
		lumen_http_resp_free(&cresp);
		snprintf(err, err_sz, "cannot write %.180s", next_cert);
		goto cleanup;
	}
	fwrite(cresp.body, 1, cresp.body_len, cf);
	fclose(cf);
	chmod(next_cert, 0600);
	lumen_http_resp_free(&cresp);

	rename(next_key, key_pem);
	rename(next_cert, cert_pem);
	if (did_renew) *did_renew = true;
	lumen_log("INFO", "ACME [%s] issued EC P-256 certificate for %s", cid, dom_csv);
	rc = 0;

cleanup:
	cleanup_one_challenge(&cur_cl, prov, aid, asec, ext);
	return rc;
}

/*
 * 整流程重试：实测首个订单经常在 finalize 阶段失败、第二次即成（见 issue #87）。
 * 这里对瞬时失败再试一次（间隔 5s），配置类错误不重试。
 */
static int issue_one_cert(struct uci_context *ctx, struct uci_package *pkg, struct uci_section *s,
                          bool force, bool track_job, bool *did_renew, char *err, size_t err_sz)
{
	int rc = -1;
	const int max_attempts = 3;
	for (int attempt = 0; attempt < max_attempts; attempt++) {
		if (attempt > 0) {
			lumen_log("WARN", "ACME [%s] retrying issuance (%d/%d) after: %s",
			          s->e.name, attempt + 1, max_attempts, err);
			/* 首次失败多为 LE/Cloudflare 侧短时限流，第二次重试前多等一会儿 */
			sleep(attempt == 1 ? 10 : 60);
		}
		err[0] = '\0';
		if (did_renew) *did_renew = false;
		rc = issue_one_cert_once(ctx, pkg, s, force, track_job, did_renew, err, err_sz);
		if (rc == 0)
			return 0;
		if (strstr(err, "domain list is empty") || strstr(err, "requires DNS-01") ||
		    strstr(err, "failed to generate") || strstr(err, "not offered") ||
		    strstr(err, "Wildcard domain"))
			return rc;
	}
	return rc;
}

int lumen_cmd_acme_issue(const char *cert_id, bool force)
{
	struct uci_context *ctx = uci_alloc_context();
	struct uci_package *pkg = NULL;
	if (!ctx || !cert_id || !cert_id[0] || uci_load(ctx, "lumen", &pkg) != UCI_OK || !pkg) {
		if (ctx) uci_free_context(ctx);
		write_acme_job_progress(cert_id, false, false, "读取配置失败", "cannot load UCI lumen config", -1);
		puts("{\"ok\":false,\"error\":\"cannot load UCI lumen config\"}");
		return 1;
	}
	struct uci_section *s = uci_lookup_section(ctx, pkg, cert_id);
	if (!s || strcmp(s->type, "cert") != 0) {
		uci_free_context(ctx);
		write_acme_job_progress(cert_id, false, false, "未找到对应证书配置节", "certificate section not found", -1);
		puts("{\"ok\":false,\"error\":\"certificate section not found\"}");
		return 1;
	}

	char err[256] = {0};
	bool did_renew = false;
	int rc = issue_one_cert(ctx, pkg, s, force, true, &did_renew, err, sizeof(err));
	uci_free_context(ctx);

	char cpath[280];
	snprintf(cpath, sizeof(cpath), "%s/certs/%s/fullchain.pem", LUMEN_ETC_DIR, cert_id);
	struct json_object *cstate = lumen_load_json_file_obj(LUMEN_CERT_STATE);
	struct json_object *res = (rc == 0 && access(cpath, R_OK) == 0) ? lumen_cert_info_json(cpath) : json_object_new_object();
	json_object_object_add(res, "ok", json_object_new_boolean(rc == 0));
	json_object_object_add(res, "renewed", json_object_new_boolean(did_renew));

	int dleft = -1;
	struct json_object *dl_obj = NULL;
	if (json_object_object_get_ex(res, "days_left", &dl_obj) && dl_obj)
		dleft = json_object_get_int(dl_obj);

	if (rc != 0) {
		json_object_object_add(res, "error", json_object_new_string(err));
		struct json_object *ce = json_object_new_object();
		json_object_object_add(ce, "ok", json_object_new_boolean(0));
		json_object_object_add(ce, "last_error", json_object_new_string(err));
		json_object_object_add(ce, "updated_at", json_object_new_int64((int64_t)time(NULL)));
		json_object_object_add(cstate, cert_id, ce);
		write_acme_job_progress(cert_id, false, false, "证书签发失败", err, -1);
	} else {
		struct json_object *ce = json_object_get(res);
		json_object_object_add(ce, "mode", json_object_new_string("acme"));
		json_object_object_add(ce, "updated_at", json_object_new_int64((int64_t)time(NULL)));
		json_object_object_add(cstate, cert_id, ce);
		write_acme_job_progress(cert_id, false, true, "证书签发成功并已热加载生效", NULL, dleft);
	}
	lumen_save_json_file_obj(LUMEN_CERT_STATE, cstate);
	json_object_put(cstate);

	puts(json_object_to_json_string_ext(res, JSON_C_TO_STRING_PLAIN));
	json_object_put(res);
	return rc == 0 ? 0 : 1;
}

int lumen_cmd_acme_renew_all(bool is_cron)
{
	struct uci_context *ctx = uci_alloc_context();
	struct uci_package *pkg = NULL;
	if (!ctx || uci_load(ctx, "lumen", &pkg) != UCI_OK || !pkg) {
		if (ctx) uci_free_context(ctx);
		puts("{\"ok\":false,\"renewed_any\":false}");
		return 1;
	}

	if (is_cron) {
		struct uci_section *ms = uci_lookup_section(ctx, pkg, "config");
		if (ms && !uci_bool(ctx, ms, "acme_auto_renew", true)) {
			uci_free_context(ctx);
			puts("{\"ok\":true,\"checked\":0,\"renewed\":0,\"skipped\":0,\"failed\":0,\"renewed_any\":false,\"auto_renew\":false}");
			return 0;
		}
	}

	struct json_object *cstate = lumen_load_json_file_obj(LUMEN_CERT_STATE);
	bool state_dirty = false;
	bool renewed_any = false;
	int checked = 0, renewed = 0, skipped = 0, failed = 0;
	struct uci_element *e;
	uci_foreach_element(&pkg->sections, e) {
		struct uci_section *s = uci_to_section(e);
		if (strcmp(s->type, "cert") != 0 || !uci_bool(ctx, s, "enabled", true))
			continue;
		if (strcmp(uci_str(ctx, s, "mode", "acme"), "acme") != 0)
			continue;
		checked++;
		char err[256] = {0};
		bool r = false;
		int rc = issue_one_cert(ctx, pkg, s, false, false, &r, err, sizeof(err));
		if (rc != 0) {
			failed++;
			struct json_object *ce = json_object_new_object();
			json_object_object_add(ce, "ok", json_object_new_boolean(0));
			json_object_object_add(ce, "last_error", json_object_new_string(err));
			json_object_object_add(ce, "updated_at", json_object_new_int64((int64_t)time(NULL)));
			json_object_object_add(cstate, s->e.name, ce);
			state_dirty = true;
		} else if (r) {
			renewed++;
			renewed_any = true;
			char cpath[280];
			snprintf(cpath, sizeof(cpath), "%s/certs/%s/fullchain.pem", LUMEN_ETC_DIR, s->e.name);
			struct json_object *ce = lumen_cert_info_json(cpath);
			json_object_object_add(ce, "mode", json_object_new_string("acme"));
			json_object_object_add(ce, "updated_at", json_object_new_int64((int64_t)time(NULL)));
			json_object_object_add(cstate, s->e.name, ce);
			state_dirty = true;
		} else {
			skipped++;
		}
	}
	if (state_dirty)
		lumen_save_json_file_obj(LUMEN_CERT_STATE, cstate);
	json_object_put(cstate);
	uci_free_context(ctx);
	printf("{\"ok\":%s,\"checked\":%d,\"renewed\":%d,\"skipped\":%d,\"failed\":%d,\"renewed_any\":%s}\n",
		failed == 0 ? "true" : "false", checked, renewed, skipped, failed, renewed_any ? "true" : "false");
	return failed == 0 ? 0 : 1;
}

int lumen_ctl_dispatch(const char *subcmd, int argc, char **argv)
{
	if (strcmp(subcmd, "compile") == 0)
		return lumen_cmd_compile();
	if (strcmp(subcmd, "status") == 0)
		return lumen_cmd_status();
	if (strcmp(subcmd, "ddns-sync") == 0) {
		const char *only_id = NULL;
		bool force = false;
		for (int i = 1; i < argc; i++) {
			if (strcmp(argv[i], "--force") == 0 || strcmp(argv[i], "-f") == 0)
				force = true;
			else if (!only_id)
				only_id = argv[i];
		}
		return lumen_cmd_ddns_sync(only_id, force);
	}
	if (strcmp(subcmd, "acme-issue") == 0) {
		const char *cid = argc >= 2 ? argv[1] : "";
		bool force = (argc >= 3 && (strcmp(argv[2], "1") == 0 || strcmp(argv[2], "--force") == 0));
		return lumen_cmd_acme_issue(cid, force);
	}
	if (strcmp(subcmd, "acme-renew-all") == 0) {
		bool is_cron = (argc >= 2 && strcmp(argv[1], "--cron") == 0);
		return lumen_cmd_acme_renew_all(is_cron);
	}
	if (strcmp(subcmd, "save-manual-cert") == 0) {
		if (argc < 4) {
			puts("{\"ok\":false,\"error\":\"usage: lumend save-manual-cert <id> <cert> <key>\"}");
			return 1;
		}
		return lumen_cmd_save_manual_cert(argv[1], argv[2], argv[3]);
	}
	return 1;
}
