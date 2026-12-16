/* SPDX-License-Identifier: MIT */
/*
 * lumend.c - Main event loop, config loader, CIDR ACLs, telemetry & CLI entry
 */
#include "lumend.h"
#include "sched.h"

#include <stdio.h>
#include <stdlib.h>
#include <stdarg.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <signal.h>
#include <syslog.h>
#include <arpa/inet.h>
#include <netdb.h>
#include <sys/stat.h>
#include <sys/epoll.h>
#include <openssl/evp.h>

lumen_metrics_t g_metrics;

static volatile sig_atomic_t g_stop_flag = 0;
static volatile sig_atomic_t g_reload_flag = 0;
static char g_log_path[256] = LUMEN_DEFAULT_LOG;

/* fd 耗尽（EMFILE/ENFILE）时的预留位：先释放它接受一个连接再关闭，
 * 让 level-triggered epoll 不会因监听 fd 持续可读而 100% CPU 空转 */
static int g_reserve_fd = -1;

void lumen_fd_pressure_relief(int listen_fd)
{
	if (g_reserve_fd >= 0) {
		close(g_reserve_fd);
		g_reserve_fd = -1;
	}
	int tmp = accept(listen_fd, NULL, NULL);
	if (tmp >= 0)
		close(tmp);
	g_reserve_fd = open("/dev/null", O_RDONLY | O_CLOEXEC);
}

typedef struct defer_node {
	void *ptr;
	void (*dtor)(void *);
	struct defer_node *next;
} defer_node_t;

static defer_node_t *g_defer_head = NULL;

void lumen_defer_free(void *ptr, void (*dtor)(void *))
{
	if (!ptr) return;
	defer_node_t *n = malloc(sizeof(*n));
	if (!n) {
		dtor(ptr);
		return;
	}
	n->ptr = ptr;
	n->dtor = dtor;
	n->next = g_defer_head;
	g_defer_head = n;
}

static void flush_deferred_frees(void)
{
	defer_node_t *cur = g_defer_head;
	g_defer_head = NULL;
	while (cur) {
		defer_node_t *nxt = cur->next;
		cur->dtor(cur->ptr);
		free(cur);
		cur = nxt;
	}
}

void lumen_log(const char *level, const char *fmt, ...)
{
	char msg[1024];
	va_list ap;
	va_start(ap, fmt);
	vsnprintf(msg, sizeof(msg), fmt, ap);
	va_end(ap);

	int prio = LOG_INFO;
	if (strcmp(level, "ERR") == 0) prio = LOG_ERR;
	else if (strcmp(level, "WARN") == 0) prio = LOG_WARNING;
	syslog(prio, "[%s] %s", level, msg);

	if (g_log_path[0]) {
		struct stat st;
		if (stat(g_log_path, &st) == 0 && st.st_size > 131072) {
			char bak[280];
			snprintf(bak, sizeof(bak), "%s.1", g_log_path);
			rename(g_log_path, bak);
		}
		FILE *fp = fopen(g_log_path, "a");
		if (fp) {
			time_t now = time(NULL);
			struct tm tm_loc;
			localtime_r(&now, &tm_loc);
			fprintf(fp, "%04d-%02d-%02d %02d:%02d:%02d [%s] %s\n",
				tm_loc.tm_year + 1900, tm_loc.tm_mon + 1, tm_loc.tm_mday,
				tm_loc.tm_hour, tm_loc.tm_min, tm_loc.tm_sec, level, msg);
			fclose(fp);
		}
	}
}

int lumen_set_nonblock_cloexec(int fd)
{
	int fl = fcntl(fd, F_GETFL, 0);
	if (fl >= 0)
		fcntl(fd, F_SETFL, fl | O_NONBLOCK);
	int fdfl = fcntl(fd, F_GETFD, 0);
	if (fdfl >= 0)
		fcntl(fd, F_SETFD, fdfl | FD_CLOEXEC);
	return 0;
}

bool lumen_parse_cidr(const char *str, lumen_cidr_t *out)
{
	if (!str || !*str) return false;
	while (*str && isspace((unsigned char)*str)) str++;
	char buf[128];
	snprintf(buf, sizeof(buf), "%s", str);
	size_t blen = strlen(buf);
	while (blen > 0 && isspace((unsigned char)buf[blen - 1]))
		buf[--blen] = '\0';
	if (blen == 0) return false;

	char *slash = strchr(buf, '/');
	int plen = -1;
	if (slash) {
		*slash = '\0';
		char *endp = NULL;
		long pv = strtol(slash + 1, &endp, 10);
		if (endp == slash + 1 || *endp != '\0' || pv < 0 || pv > 128)
			return false;
		plen = (int)pv;
	}

	char *ip_part = buf;
	if (ip_part[0] == '[') {
		ip_part++;
		char *rb = strchr(ip_part, ']');
		if (rb) *rb = '\0';
	}

	memset(out, 0, sizeof(*out));
	if (inet_pton(AF_INET, ip_part, out->addr) == 1) {
		if (plen > 32) return false;
		out->family = AF_INET;
		out->prefix_len = (uint8_t)((plen >= 0) ? plen : 32);
		return true;
	}
	if (inet_pton(AF_INET6, ip_part, out->addr) == 1) {
		out->family = AF_INET6;
		out->prefix_len = (uint8_t)((plen >= 0) ? plen : 128);
		return true;
	}
	return false;
}

static bool match_bits(const uint8_t *a, const uint8_t *b, uint8_t bits)
{
	uint8_t full_bytes = bits / 8;
	uint8_t rem_bits = bits % 8;
	if (full_bytes > 0 && memcmp(a, b, full_bytes) != 0)
		return false;
	if (rem_bits > 0) {
		uint8_t mask = (uint8_t)(0xffu << (8 - rem_bits));
		if ((a[full_bytes] & mask) != (b[full_bytes] & mask))
			return false;
	}
	return true;
}

bool lumen_acl_check(const lumen_acl_t *acl, const struct sockaddr_storage *peer)
{
	if (!acl || acl->mode == LUMEN_ACL_NONE || acl->count <= 0)
		return true;

	int pfam = peer->ss_family;
	uint8_t pbytes[16] = {0};
	if (pfam == AF_INET) {
		const struct sockaddr_in *s4 = (const struct sockaddr_in *)peer;
		memcpy(pbytes, &s4->sin_addr, 4);
	} else if (pfam == AF_INET6) {
		const struct sockaddr_in6 *s6 = (const struct sockaddr_in6 *)peer;
		if (IN6_IS_ADDR_V4MAPPED(&s6->sin6_addr)) {
			pfam = AF_INET;
			memcpy(pbytes, s6->sin6_addr.s6_addr + 12, 4);
		} else {
			memcpy(pbytes, &s6->sin6_addr, 16);
		}
	} else {
		return false;
	}

	bool matched = false;
	for (int i = 0; i < acl->count; i++) {
		if (acl->items[i].family == pfam &&
		    match_bits(pbytes, acl->items[i].addr, acl->items[i].prefix_len)) {
			matched = true;
			break;
		}
	}
	return (acl->mode == LUMEN_ACL_ALLOW) ? matched : !matched;
}

void lumen_format_addr(const struct sockaddr_storage *ss, char *ip_buf, size_t ip_len, uint16_t *port_out)
{
	ip_buf[0] = '\0';
	if (port_out) *port_out = 0;
	if (ss->ss_family == AF_INET) {
		const struct sockaddr_in *s4 = (const struct sockaddr_in *)ss;
		inet_ntop(AF_INET, &s4->sin_addr, ip_buf, (socklen_t)ip_len);
		if (port_out) *port_out = ntohs(s4->sin_port);
	} else if (ss->ss_family == AF_INET6) {
		const struct sockaddr_in6 *s6 = (const struct sockaddr_in6 *)ss;
		if (IN6_IS_ADDR_V4MAPPED(&s6->sin6_addr)) {
			inet_ntop(AF_INET, s6->sin6_addr.s6_addr + 12, ip_buf, (socklen_t)ip_len);
		} else {
			inet_ntop(AF_INET6, &s6->sin6_addr, ip_buf, (socklen_t)ip_len);
		}
		if (port_out) *port_out = ntohs(s6->sin6_port);
	}
}

/* ---- DNS 结果缓存 ----
 * 解析是同步 getaddrinfo，直接在事件循环里做会阻塞所有连接；
 * 用带 TTL 的进程内缓存把稳态下的解析次数降到 0，失败结果做短期负缓存。 */
#define LUMEN_DNS_CACHE_MAX 32
#define LUMEN_DNS_TTL_OK   300
#define LUMEN_DNS_TTL_FAIL 5

typedef struct {
	char host[128];
	int family;
	bool ok;
	time_t expires;
	struct sockaddr_storage addr;
	socklen_t addr_len;
} lumen_dns_entry_t;

static lumen_dns_entry_t g_dns_cache[LUMEN_DNS_CACHE_MAX];
static size_t g_dns_cache_count;

static lumen_dns_entry_t *dns_cache_lookup(const char *host, int family)
{
	for (size_t i = 0; i < g_dns_cache_count; i++) {
		if (g_dns_cache[i].family == family && strcasecmp(g_dns_cache[i].host, host) == 0)
			return &g_dns_cache[i];
	}
	return NULL;
}

static void dns_cache_store(const char *host, int family, const struct sockaddr *addr,
                            socklen_t len, bool ok)
{
	lumen_dns_entry_t *e = dns_cache_lookup(host, family);
	if (!e) {
		if (g_dns_cache_count < LUMEN_DNS_CACHE_MAX) {
			e = &g_dns_cache[g_dns_cache_count++];
		} else {
			/* 缓存满时替换最早到期的一条 */
			e = &g_dns_cache[0];
			for (size_t i = 1; i < g_dns_cache_count; i++) {
				if (g_dns_cache[i].expires < e->expires)
					e = &g_dns_cache[i];
			}
		}
	}
	snprintf(e->host, sizeof(e->host), "%s", host);
	e->family = family;
	e->ok = ok;
	e->expires = time(NULL) + (ok ? LUMEN_DNS_TTL_OK : LUMEN_DNS_TTL_FAIL);
	if (ok && addr && len > 0 && len <= (socklen_t)sizeof(e->addr)) {
		memcpy(&e->addr, addr, len);
		e->addr_len = len;
	} else {
		e->addr_len = 0;
	}
}

void lumen_dns_cache_flush(void)
{
	g_dns_cache_count = 0;
	memset(g_dns_cache, 0, sizeof(g_dns_cache));
}

int lumen_resolve_target(const char *host, uint16_t port, int pref_family, struct sockaddr_storage *out, socklen_t *out_len)
{
	memset(out, 0, sizeof(*out));
	char clean_host[128];
	while (host && *host && isspace((unsigned char)*host)) host++;
	if (!host || !*host) return -1;
	if (host[0] == '[') {
		snprintf(clean_host, sizeof(clean_host), "%s", host + 1);
		char *rb = strchr(clean_host, ']');
		if (rb) *rb = '\0';
	} else {
		snprintf(clean_host, sizeof(clean_host), "%s", host);
	}
	size_t clen = strlen(clean_host);
	while (clen > 0 && isspace((unsigned char)clean_host[clen - 1]))
		clean_host[--clen] = '\0';

	/* Fast path for numeric IPv4 / IPv6 (zero DNS blocking!) */
	struct sockaddr_in *s4 = (struct sockaddr_in *)out;
	if (inet_pton(AF_INET, clean_host, &s4->sin_addr) == 1) {
		s4->sin_family = AF_INET;
		s4->sin_port = htons(port);
		*out_len = sizeof(*s4);
		return 0;
	}
	struct sockaddr_in6 *s6 = (struct sockaddr_in6 *)out;
	if (inet_pton(AF_INET6, clean_host, &s6->sin6_addr) == 1) {
		s6->sin6_family = AF_INET6;
		s6->sin6_port = htons(port);
		*out_len = sizeof(*s6);
		return 0;
	}

	/* 命中缓存直接返回，避免同步解析阻塞事件循环 */
	lumen_dns_entry_t *ce = dns_cache_lookup(clean_host, pref_family);
	if (ce && ce->expires > time(NULL)) {
		if (!ce->ok || ce->addr_len == 0)
			return -1;
		memcpy(out, &ce->addr, ce->addr_len);
		if (out->ss_family == AF_INET)
			((struct sockaddr_in *)out)->sin_port = htons(port);
		else if (out->ss_family == AF_INET6)
			((struct sockaddr_in6 *)out)->sin6_port = htons(port);
		*out_len = ce->addr_len;
		return 0;
	}

	char pstr[16];
	snprintf(pstr, sizeof(pstr), "%u", port);
	struct addrinfo hints, *res = NULL;
	memset(&hints, 0, sizeof(hints));
	hints.ai_family = pref_family;
	hints.ai_socktype = SOCK_STREAM;
	if (getaddrinfo(clean_host, pstr, &hints, &res) != 0 || !res) {
		dns_cache_store(clean_host, pref_family, NULL, 0, false);
		return -1;
	}
	memcpy(out, res->ai_addr, res->ai_addrlen);
	*out_len = (socklen_t)res->ai_addrlen;
	dns_cache_store(clean_host, pref_family, res->ai_addr, res->ai_addrlen, true);
	freeaddrinfo(res);
	return 0;
}

static int try_bind_one(int domain, int v6only, uint16_t port, int socktype)
{
	int fd = socket(domain, socktype, 0);
	if (fd < 0)
		return -1;

	lumen_set_nonblock_cloexec(fd);
	int one = 1;
	setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));

	if (domain == AF_INET6) {
		setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &v6only, sizeof(v6only));
		struct sockaddr_in6 sa6;
		memset(&sa6, 0, sizeof(sa6));
		sa6.sin6_family = AF_INET6;
		sa6.sin6_addr = in6addr_any;
		sa6.sin6_port = htons(port);
		if (bind(fd, (struct sockaddr *)&sa6, sizeof(sa6)) != 0) {
			int err = errno;
			close(fd);
			errno = err;
			return -1;
		}
	} else {
		struct sockaddr_in sa4;
		memset(&sa4, 0, sizeof(sa4));
		sa4.sin_family = AF_INET;
		sa4.sin_addr.s_addr = htonl(INADDR_ANY);
		sa4.sin_port = htons(port);
		if (bind(fd, (struct sockaddr *)&sa4, sizeof(sa4)) != 0) {
			int err = errno;
			close(fd);
			errno = err;
			return -1;
		}
	}

	if (socktype == SOCK_STREAM && listen(fd, 256) != 0) {
		int err = errno;
		close(fd);
		errno = err;
		return -1;
	}
	return fd;
}

int lumen_bind_listener_ex(lumen_family_t fam, uint16_t port, int socktype, bool *v6_fallback_out)
{
	if (v6_fallback_out) *v6_fallback_out = false;

	if (fam == LUMEN_FAM_IPV4)
		return try_bind_one(AF_INET, 0, port, socktype);

	if (fam == LUMEN_FAM_IPV6)
		return try_bind_one(AF_INET6, 1, port, socktype);

	int fd = try_bind_one(AF_INET6, 0, port, socktype);
	if (fd >= 0)
		return fd;

	int saved_err = errno;
	if (saved_err == EADDRINUSE) {
		fd = try_bind_one(AF_INET6, 1, port, socktype);
		if (fd >= 0) {
			if (v6_fallback_out) *v6_fallback_out = true;
			return fd;
		}
	} else if (saved_err == EAFNOSUPPORT || saved_err == EPROTONOSUPPORT) {
		fd = try_bind_one(AF_INET, 0, port, socktype);
		if (fd >= 0)
			return fd;
	}
	errno = saved_err;
	return -1;
}

int lumen_bind_listener(lumen_family_t fam, uint16_t port, int socktype)
{
	return lumen_bind_listener_ex(fam, port, socktype, NULL);
}

void lumen_clear_bind_status(const char *kind)
{
	int w = 0;
	for (int i = 0; i < g_metrics.bind_count; i++) {
		if (kind && strcmp(g_metrics.binds[i].kind, kind) == 0)
			continue;
		if (w != i)
			g_metrics.binds[w] = g_metrics.binds[i];
		w++;
	}
	g_metrics.bind_count = w;
}

void lumen_record_bind_status(const char *kind, const char *proto, uint16_t port, bool ok, bool v6_fb, const char *err)
{
	for (int i = 0; i < g_metrics.bind_count; i++) {
		lumen_bind_info_t *b = &g_metrics.binds[i];
		if (b->port == port && strcmp(b->kind, kind) == 0 && strcmp(b->proto, proto) == 0) {
			b->ok = ok;
			b->v6_fallback_only = v6_fb;
			snprintf(b->error, sizeof(b->error), "%s", err ? err : "");
			return;
		}
	}
	if (g_metrics.bind_count >= LUMEN_MAX_BIND_STATUS)
		return;
	lumen_bind_info_t *b = &g_metrics.binds[g_metrics.bind_count++];
	memset(b, 0, sizeof(*b));
	b->port = port;
	snprintf(b->kind, sizeof(b->kind), "%s", kind ? kind : "proxy");
	snprintf(b->proto, sizeof(b->proto), "%s", proto ? proto : "tcp");
	b->ok = ok;
	b->v6_fallback_only = v6_fb;
	snprintf(b->error, sizeof(b->error), "%s", err ? err : "");
}

static lumen_family_t parse_family(const char *s)
{
	if (!s) return LUMEN_FAM_DUAL;
	if (strcasecmp(s, "ipv6") == 0 || strcasecmp(s, "v6") == 0) return LUMEN_FAM_IPV6;
	if (strcasecmp(s, "ipv4") == 0 || strcasecmp(s, "v4") == 0) return LUMEN_FAM_IPV4;
	return LUMEN_FAM_DUAL;
}

static void parse_acl_fields(const char *mode_str, const char *cidr_csv, lumen_acl_t *acl)
{
	memset(acl, 0, sizeof(*acl));
	if (!mode_str || !cidr_csv || cidr_csv[0] == '\0' || strcmp(cidr_csv, "-") == 0)
		return;
	if (strcasecmp(mode_str, "allow") == 0 || strcasecmp(mode_str, "whitelist") == 0)
		acl->mode = LUMEN_ACL_ALLOW;
	else if (strcasecmp(mode_str, "deny") == 0 || strcasecmp(mode_str, "blacklist") == 0)
		acl->mode = LUMEN_ACL_DENY;
	else
		return;

	char buf[2048];
	snprintf(buf, sizeof(buf), "%s", cidr_csv);
	char *save = NULL;
	for (char *tok = strtok_r(buf, ",; ", &save); tok && acl->count < LUMEN_MAX_ACL; tok = strtok_r(NULL, ",; ", &save)) {
		if (lumen_parse_cidr(tok, &acl->items[acl->count]))
			acl->count++;
	}
	if (acl->count == 0)
		acl->mode = LUMEN_ACL_NONE;
}

static int split_tabs(char *line, char **cols, int max_cols)
{
	int n = 0;
	char *p = line;
	while (n < max_cols) {
		cols[n++] = p;
		char *tab = strchr(p, '\t');
		if (!tab) break;
		*tab = '\0';
		p = tab + 1;
	}
	return n;
}

static const char *dash_empty(const char *s)
{
	if (!s || strcmp(s, "-") == 0)
		return "";
	return s;
}

static void free_config_contents(lumen_config_t *cfg)
{
	if (!cfg)
		return;
	free(cfg->relays);
	cfg->relays = NULL;
	cfg->relay_count = 0;
	free(cfg->certs);
	cfg->certs = NULL;
	cfg->cert_count = 0;
	free(cfg->proxies);
	cfg->proxies = NULL;
	cfg->proxy_count = 0;
}

static void sync_runtime_meta(lumen_runtime_meta_t *rt, const lumen_config_t *cfg)
{
	memset(rt, 0, sizeof(*rt));
	snprintf(rt->log_file, sizeof(rt->log_file), "%s", cfg->log_file);
	snprintf(rt->stats_file, sizeof(rt->stats_file), "%s", cfg->stats_file);
	rt->tcp_idle_sec = cfg->tcp_idle_sec;
	rt->udp_idle_sec = cfg->udp_idle_sec;
	rt->relay_count = cfg->relay_count;
	rt->cert_count = cfg->cert_count;
	rt->proxy_count = cfg->proxy_count;
}

static bool load_config_file(const char *path, lumen_config_t *cfg)
{
	memset(cfg, 0, sizeof(*cfg));
	snprintf(cfg->log_file, sizeof(cfg->log_file), "%s", LUMEN_DEFAULT_LOG);
	snprintf(cfg->stats_file, sizeof(cfg->stats_file), "%s", LUMEN_DEFAULT_STATS);
	snprintf(cfg->acme_http01_dir, sizeof(cfg->acme_http01_dir), "%s", LUMEN_ACME_HTTP01_DIR);
	cfg->tcp_idle_sec = 300;
	cfg->udp_idle_sec = 120;

	FILE *fp = fopen(path, "r");
	if (!fp)
		return false;

	char line[3584];
	while (fgets(line, sizeof(line), fp)) {
		size_t l = strlen(line);
		while (l > 0 && (line[l - 1] == '\n' || line[l - 1] == '\r'))
			line[--l] = '\0';
		if (l == 0 || line[0] == '#')
			continue;

		char *cols[28] = {0};
		int nc = split_tabs(line, cols, 28);
		if (nc < 2) continue;

		if (strcmp(cols[0], "global") == 0 && nc >= 6) {
			if (dash_empty(cols[1])[0]) snprintf(cfg->log_file, sizeof(cfg->log_file), "%s", cols[1]);
			if (dash_empty(cols[2])[0]) snprintf(cfg->stats_file, sizeof(cfg->stats_file), "%s", cols[2]);
			if (dash_empty(cols[3])[0]) snprintf(cfg->acme_http01_dir, sizeof(cfg->acme_http01_dir), "%s", cols[3]);
			int ti = atoi(cols[4]);
			int ui = atoi(cols[5]);
			if (ti >= 15) cfg->tcp_idle_sec = ti;
			if (ui >= 15) cfg->udp_idle_sec = ui;
		} else if (strcmp(cols[0], "cert") == 0 && nc >= 4 && cfg->cert_count < LUMEN_MAX_CERTS) {
			lumen_cert_entry_t *narr = realloc(cfg->certs, (size_t)(cfg->cert_count + 1) * sizeof(*narr));
			if (!narr) {
				free_config_contents(cfg);
				fclose(fp);
				return false;
			}
			cfg->certs = narr;
			lumen_cert_entry_t *ce = &cfg->certs[cfg->cert_count++];
			memset(ce, 0, sizeof(*ce));
			snprintf(ce->id, sizeof(ce->id), "%s", cols[1]);
			snprintf(ce->cert_path, sizeof(ce->cert_path), "%s", cols[2]);
			snprintf(ce->key_path, sizeof(ce->key_path), "%s", cols[3]);
		} else if (strcmp(cols[0], "relay") == 0 && nc >= 9 && cfg->relay_count < LUMEN_MAX_RELAYS) {
			int lport = atoi(cols[3]);
			int tport = atoi(cols[6]);
			if (lport <= 0 || lport > 65535 || tport <= 0 || tport > 65535)
				continue;
			lumen_relay_cfg_t *narr = realloc(cfg->relays, (size_t)(cfg->relay_count + 1) * sizeof(*narr));
			if (!narr) {
				free_config_contents(cfg);
				fclose(fp);
				return false;
			}
			cfg->relays = narr;
			lumen_relay_cfg_t *rc = &cfg->relays[cfg->relay_count++];
			memset(rc, 0, sizeof(*rc));
			snprintf(rc->name, sizeof(rc->name), "%s", cols[1]);
			rc->listen_family = parse_family(cols[2]);
			rc->listen_port = (uint16_t)lport;
			rc->enable_tcp = (strstr(cols[4], "tcp") != NULL || strcmp(cols[4], "both") == 0);
			rc->enable_udp = (strstr(cols[4], "udp") != NULL || strcmp(cols[4], "both") == 0);
			snprintf(rc->target_host, sizeof(rc->target_host), "%s", cols[5]);
			rc->target_port = (uint16_t)tport;
			parse_acl_fields(cols[7], cols[8], &rc->acl);
		} else if (strcmp(cols[0], "proxy") == 0 && nc >= 19 && cfg->proxy_count < LUMEN_MAX_PROXY_RULES) {
			int lport = atoi(cols[3]);
			if (lport <= 0 || lport > 65535)
				continue;
			lumen_proxy_rule_t *narr = realloc(cfg->proxies, (size_t)(cfg->proxy_count + 1) * sizeof(*narr));
			if (!narr) {
				free_config_contents(cfg);
				fclose(fp);
				return false;
			}
			cfg->proxies = narr;
			lumen_proxy_rule_t *pr = &cfg->proxies[cfg->proxy_count++];
			memset(pr, 0, sizeof(*pr));
			snprintf(pr->name, sizeof(pr->name), "%s", cols[1]);
			pr->listen_family = parse_family(cols[2]);
			pr->listen_port = (uint16_t)lport;
			pr->tls = (atoi(cols[4]) == 1);
			snprintf(pr->cert_id, sizeof(pr->cert_id), "%s", dash_empty(cols[5]));
			snprintf(pr->domain, sizeof(pr->domain), "%s", dash_empty(cols[6])[0] ? cols[6] : "*");
			snprintf(pr->path_prefix, sizeof(pr->path_prefix), "%s", dash_empty(cols[7])[0] ? cols[7] : "/");
			pr->mode = (strcmp(cols[8], "redirect") == 0) ? LUMEN_PROXY_REDIRECT : LUMEN_PROXY_PASS;
			pr->backend_tls = (atoi(cols[9]) == 1);
			pr->tls_insecure = (atoi(cols[10]) == 1);
			snprintf(pr->backend_host, sizeof(pr->backend_host), "%s", dash_empty(cols[11]));
			pr->backend_port = (uint16_t)atoi(cols[12]);
			snprintf(pr->redirect_target, sizeof(pr->redirect_target), "%s", dash_empty(cols[13]));
			pr->redirect_code = atoi(cols[14]) == 301 ? 301 : 302;
			snprintf(pr->host_override, sizeof(pr->host_override), "%s", dash_empty(cols[15]));
			const char *up = dash_empty(cols[16]);
			if (up[0]) {
				size_t up_len = strlen(up);
				const char *colon = strchr(up, ':');
				if (up_len > LUMEN_MAX_BASIC_AUTH_RAW || !colon || colon == up) {
					lumen_log("ERROR",
						"proxy[%s]: rejected invalid or overlong basic_auth (%zu bytes, max %d, format user:pass)",
						pr->name, up_len, LUMEN_MAX_BASIC_AUTH_RAW);
					cfg->proxy_count--;
					continue;
				}
				EVP_EncodeBlock((unsigned char *)pr->basic_auth_b64,
					(const unsigned char *)up, (int)up_len);
			}
			parse_acl_fields(cols[17], cols[18], &pr->acl);
			if (nc >= 20 && strcasecmp(dash_empty(cols[19]), "close") == 0)
				pr->acl_reject_close = true;
			if (nc >= 21 && atoi(cols[20]) == 1)
				pr->strip_prefix = true;
			if (nc >= 22 && dash_empty(cols[21])[0])
				snprintf(pr->custom_headers, sizeof(pr->custom_headers), "%s", cols[21]);
		}
	}
	fclose(fp);
	return true;
}

static void read_proc_mem_kb(long *rss_kb, long *anon_kb)
{
	*rss_kb = 0;
	*anon_kb = 0;
	FILE *fp = fopen("/proc/self/status", "r");
	if (!fp) return;
	char line[256];
	while (fgets(line, sizeof(line), fp)) {
		if (strncmp(line, "VmRSS:", 6) == 0)
			*rss_kb = atol(line + 6);
		else if (strncmp(line, "RssAnon:", 8) == 0)
			*anon_kb = atol(line + 8);
	}
	fclose(fp);
}

static void write_stats_snapshot(const lumen_runtime_meta_t *rt)
{
	if (!rt || !rt->stats_file[0])
		return;
	char tmp[280];
	snprintf(tmp, sizeof(tmp), "%s.tmp", rt->stats_file);

	long rss_kb = 0, anon_kb = 0;
	read_proc_mem_kb(&rss_kb, &anon_kb);
	time_t now = time(NULL);

	struct json_object *root = json_object_new_object();
	json_object_object_add(root, "version", json_object_new_string(LUMEN_VERSION));
	json_object_object_add(root, "pid", json_object_new_int((int)getpid()));
	json_object_object_add(root, "uptime_sec", json_object_new_int64((int64_t)(now - g_metrics.start_time)));
	json_object_object_add(root, "rss_kb", json_object_new_int64(rss_kb));
	json_object_object_add(root, "rss_anon_kb", json_object_new_int64(anon_kb));
	json_object_object_add(root, "relay_rules", json_object_new_int(rt->relay_count));
	json_object_object_add(root, "proxy_rules", json_object_new_int(rt->proxy_count));
	json_object_object_add(root, "certs_loaded", json_object_new_int(rt->cert_count));
	json_object_object_add(root, "relay_tcp_active", json_object_new_int64((int64_t)g_metrics.relay_tcp_active));
	json_object_object_add(root, "relay_udp_active", json_object_new_int64((int64_t)g_metrics.relay_udp_active));
	json_object_object_add(root, "relay_tcp_total", json_object_new_int64((int64_t)g_metrics.relay_tcp_total));
	json_object_object_add(root, "relay_bytes", json_object_new_int64((int64_t)g_metrics.relay_bytes));
	json_object_object_add(root, "proxy_active", json_object_new_int64((int64_t)g_metrics.proxy_active));
	json_object_object_add(root, "proxy_total", json_object_new_int64((int64_t)g_metrics.proxy_total));
	json_object_object_add(root, "proxy_bytes", json_object_new_int64((int64_t)g_metrics.proxy_bytes));
	json_object_object_add(root, "acl_drops", json_object_new_int64((int64_t)g_metrics.acl_drops));

	struct json_object *barr = json_object_new_array();
	for (int i = 0; i < g_metrics.bind_count; i++) {
		const lumen_bind_info_t *b = &g_metrics.binds[i];
		struct json_object *bo = json_object_new_object();
		json_object_object_add(bo, "port", json_object_new_int(b->port));
		json_object_object_add(bo, "kind", json_object_new_string(b->kind));
		json_object_object_add(bo, "proto", json_object_new_string(b->proto));
		json_object_object_add(bo, "ok", json_object_new_boolean(b->ok));
		json_object_object_add(bo, "v6_only_fallback", json_object_new_boolean(b->v6_fallback_only));
		if (b->error[0])
			json_object_object_add(bo, "error", json_object_new_string(b->error));
		json_object_array_add(barr, bo);
	}
	json_object_object_add(root, "binds", barr);

	if (json_object_to_file_ext(tmp, root, JSON_C_TO_STRING_PRETTY) == 0) {
		chmod(tmp, 0644);
		rename(tmp, rt->stats_file);
	} else {
		unlink(tmp);
	}
	json_object_put(root);
}

static void sig_handler(int sig)
{
	if (sig == SIGHUP)
		g_reload_flag = 1;
	else
		g_stop_flag = 1;
}

int main(int argc, char **argv)
{
	if (argc >= 2 && strcmp(argv[1], "crypto") == 0)
		return lumen_crypto_cli(argc - 1, argv + 1);

	if (argc >= 2 && (strcmp(argv[1], "compile") == 0 ||
	    strcmp(argv[1], "status") == 0 ||
	    strcmp(argv[1], "ddns-sync") == 0 ||
	    strcmp(argv[1], "acme-issue") == 0 ||
	    strcmp(argv[1], "acme-renew-all") == 0 ||
	    strcmp(argv[1], "save-manual-cert") == 0))
		return lumen_ctl_dispatch(argv[1], argc - 1, argv + 1);

	if (argc >= 2 && (strcmp(argv[1], "-v") == 0 || strcmp(argv[1], "--version") == 0)) {
		puts("lumend " LUMEN_VERSION " (OpenSSL 3 + epoll/splice)");
		return 0;
	}

	const char *conf_path = LUMEN_DEFAULT_CONF;
	const char *pid_path = LUMEN_DEFAULT_PID;
	for (int i = 1; i < argc; i++) {
		if (strcmp(argv[i], "-c") == 0 && i + 1 < argc)
			conf_path = argv[++i];
		else if (strcmp(argv[i], "-p") == 0 && i + 1 < argc)
			pid_path = argv[++i];
	}

	signal(SIGPIPE, SIG_IGN);
	struct sigaction sa;
	memset(&sa, 0, sizeof(sa));
	sa.sa_handler = sig_handler;
	sigaction(SIGTERM, &sa, NULL);
	sigaction(SIGINT, &sa, NULL);
	sigaction(SIGHUP, &sa, NULL);

	openlog("lumend", LOG_PID | LOG_NDELAY, LOG_DAEMON);
	memset(&g_metrics, 0, sizeof(g_metrics));
	g_metrics.start_time = time(NULL);

	lumen_runtime_meta_t rt;
	lumen_config_t init_cfg;
	if (!load_config_file(conf_path, &init_cfg)) {
		lumen_log("ERR", "cannot load config %s", conf_path);
		free_config_contents(&init_cfg);
		return 1;
	}
	sync_runtime_meta(&rt, &init_cfg);
	snprintf(g_log_path, sizeof(g_log_path), "%s", rt.log_file);

	int epfd = epoll_create1(EPOLL_CLOEXEC);
	if (epfd < 0) {
		lumen_log("ERR", "epoll_create1 failed: %s", strerror(errno));
		free_config_contents(&init_cfg);
		return 1;
	}

	g_reserve_fd = open("/dev/null", O_RDONLY | O_CLOEXEC);

	if (pid_path && pid_path[0]) {
		FILE *pf = fopen(pid_path, "w");
		if (pf) {
			fprintf(pf, "%d\n", (int)getpid());
			fclose(pf);
		}
	}

	lumen_relay_reload(epfd, &init_cfg);
	lumen_proxy_reload(epfd, &init_cfg);
	free_config_contents(&init_cfg);
	flush_deferred_frees();
	write_stats_snapshot(&rt);
	lumen_log("INFO", "lumend %s started (relays=%d, proxy_rules=%d, certs=%d)",
		LUMEN_VERSION, rt.relay_count, rt.proxy_count, rt.cert_count);

	lumen_sched_init();

	struct epoll_event events[128];
	time_t last_tick = time(NULL);

	while (!g_stop_flag) {
		if (g_reload_flag) {
			g_reload_flag = 0;
			lumen_config_t ncfg;
			if (load_config_file(conf_path, &ncfg)) {
				sync_runtime_meta(&rt, &ncfg);
				snprintf(g_log_path, sizeof(g_log_path), "%s", rt.log_file);
				/* 配置变更后丢弃解析缓存，避免沿用旧地址 */
				lumen_dns_cache_flush();
				lumen_relay_reload(epfd, &ncfg);
				lumen_proxy_reload(epfd, &ncfg);
				free_config_contents(&ncfg);
				flush_deferred_frees();
				write_stats_snapshot(&rt);
				lumen_log("INFO", "hot-reloaded configuration & TLS certificates");
				lumen_sched_reload();
			} else {
				free_config_contents(&ncfg);
				lumen_log("ERR", "hot-reload skipped: failed to parse %s", conf_path);
			}
		}

		int nfds = epoll_wait(epfd, events, 128, 1000);
		if (nfds < 0) {
			if (errno == EINTR) continue;
			lumen_log("ERR", "epoll_wait error: %s", strerror(errno));
			break;
		}

		for (int i = 0; i < nfds; i++) {
			lumen_ev_tag_t *tag = (lumen_ev_tag_t *)events[i].data.ptr;
			if (!tag || tag->dead)
				continue;
			if (!lumen_relay_handle_event(epfd, tag, events[i].events))
				lumen_proxy_handle_event(epfd, tag, events[i].events);
		}
		flush_deferred_frees();

		time_t now = time(NULL);
		if (now - last_tick >= 2) {
			last_tick = now;
			lumen_relay_sweep(epfd, now, rt.tcp_idle_sec, rt.udp_idle_sec);
			lumen_proxy_sweep(epfd, now, rt.tcp_idle_sec);
			lumen_sched_tick();
			flush_deferred_frees();
			write_stats_snapshot(&rt);
		}
	}

	lumen_log("INFO", "lumend shutting down");
	lumen_sched_shutdown();
	lumen_relay_shutdown(epfd);
	lumen_proxy_shutdown(epfd);
	flush_deferred_frees();
	close(epfd);
	if (pid_path && pid_path[0])
		unlink(pid_path);
	closelog();
	return 0;
}
