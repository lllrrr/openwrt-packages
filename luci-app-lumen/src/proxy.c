/* SPDX-License-Identifier: MIT */
/*
 * proxy.c - Non-blocking epoll + OpenSSL 3 SNI / HTTP / WebSocket Reverse Proxy
 * Supports:
 *   - Public IPv6 / IPv4 / Dual-stack listeners (with automatic IPv6 fallback)
 *   - Same-port HTTP & HTTPS multiplexing (plain HTTP on TLS port auto-redirects to HTTPS)
 *   - Multi-domain SNI TLS 1.2/1.3 certificate selection (RFC 6125 single-label wildcard SANs)
 *   - Built-in ACME HTTP-01 responder (/.well-known/acme-challenge/<token>)
 *   - HTTP/1.1 & WebSocket Upgrade bidirectional streaming with decoupled TLS R/W state
 *   - Anti-RST lingering half-close drain for reliable high-RTT WAN IPv6 delivery
 *   - HTTP & HTTPS LAN backends + $backend Host/Origin/Referer CSRF rewrite + RFC 7239 Forwarded
 *   - Sub-path boundary matching, optional path-prefix stripping & custom request headers
 *   - IP/CIDR Whitelist & Blacklist (403 or silent drop) + HTTP Basic Auth
 */
#include "lumend.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <sys/epoll.h>
#include <netinet/tcp.h>
#include <openssl/crypto.h>
#include <openssl/err.h>

typedef struct proxy_listener {
	uint16_t port;
	lumen_family_t family;
	bool tls;
	int fd;
	lumen_ev_tag_t tag;
	struct proxy_listener *next;
} proxy_listener_t;

typedef enum {
	PX_TLS_ACCEPT = 0,
	PX_READ_REQ_HDR = 1,
	PX_CONNECT_BACKEND = 2,
	PX_TLS_CONNECT_BACKEND = 3,
	PX_STREAMING = 4,
	PX_FLUSH_DIRECT_RESP = 5,
	PX_LINGER_DRAIN = 6,
} px_state_t;

typedef struct proxy_conn {
	lumen_ev_tag_t c_tag;
	lumen_ev_tag_t b_tag;
	int c_fd;
	int b_fd;
	uint16_t listen_port;
	bool c_tls;
	bool b_tls;
	SSL *c_ssl;
	SSL *b_ssl;
	px_state_t state;

	struct sockaddr_storage peer_addr;
	char peer_ip[64];

	uint8_t *c2b_buf;
	size_t c2b_len;
	size_t c2b_off;
	size_t c2b_cap;

	uint8_t *b2c_buf;
	size_t b2c_len;
	size_t b2c_off;
	size_t b2c_cap;

	bool c_eof;
	bool b_eof;

	/* Independent directional OpenSSL non-blocking want flags */
	bool c_rd_want_r;
	bool c_rd_want_w;
	bool c_wr_want_r;
	bool c_wr_want_w;

	bool b_rd_want_r;
	bool b_rd_want_w;
	bool b_wr_want_r;
	bool b_wr_want_w;

	bool b_shut_wr;
	bool closing;
	time_t last_active;
	time_t linger_since;

	struct proxy_conn *prev;
	struct proxy_conn *next;
} proxy_conn_t;

static proxy_listener_t *g_px_listeners = NULL;
static proxy_conn_t *g_px_conns = NULL;

static SSL_CTX *g_fallback_srv_ctx = NULL;
static SSL_CTX *g_client_ctx_verify = NULL;
static SSL_CTX *g_client_ctx_insecure = NULL;

static int g_cert_count = 0;
static lumen_cert_entry_t *g_certs = NULL;
static int g_rule_count = 0;
static lumen_proxy_rule_t *g_rules = NULL;
static char g_acme_dir[256] = LUMEN_ACME_HTTP01_DIR;

static int sni_servername_cb(SSL *s, int *al, void *arg);

static SSL_CTX *ensure_fallback_srv_ctx(void)
{
	if (!g_fallback_srv_ctx) {
		g_fallback_srv_ctx = lumen_create_fallback_ssl_ctx();
		if (g_fallback_srv_ctx)
			SSL_CTX_set_tlsext_servername_callback(g_fallback_srv_ctx, sni_servername_cb);
	}
	return g_fallback_srv_ctx;
}

static SSL_CTX *ensure_client_ssl_ctx(bool insecure)
{
	if (insecure) {
		if (!g_client_ctx_insecure)
			g_client_ctx_insecure = lumen_create_client_ssl_ctx(true);
		return g_client_ctx_insecure;
	}
	if (!g_client_ctx_verify)
		g_client_ctx_verify = lumen_create_client_ssl_ctx(false);
	return g_client_ctx_verify;
}

static void free_px_listener_cb(void *p) { free(p); }
static void free_px_conn_cb(void *p) { free(p); }

static void strip_brackets_copy(const char *in, char *out, size_t out_sz)
{
	if (!in || !in[0]) {
		out[0] = '\0';
		return;
	}
	while (*in && isspace((unsigned char)*in)) in++;
	if (in[0] == '[') {
		in++;
		snprintf(out, out_sz, "%s", in);
		char *rb = strchr(out, ']');
		if (rb) *rb = '\0';
	} else {
		snprintf(out, out_sz, "%s", in);
	}
	size_t n = strlen(out);
	while (n > 0 && (out[n - 1] == '.' || isspace((unsigned char)out[n - 1])))
		out[--n] = '\0';
}

/* Flexible route host matching: *.example.com matches subdomains and apex convenience */
static bool domain_matches_pattern(const char *host, const char *pattern)
{
	if (!pattern || pattern[0] == '\0' || strcmp(pattern, "*") == 0)
		return true;

	char hclean[192], pclean[192];
	strip_brackets_copy(host, hclean, sizeof(hclean));
	strip_brackets_copy(pattern, pclean, sizeof(pclean));

	if (pclean[0] == '\0' || strcmp(pclean, "*") == 0)
		return true;
	if (hclean[0] == '\0')
		return false;
	if (strcasecmp(hclean, pclean) == 0)
		return true;

	if (pclean[0] == '*' && pclean[1] == '.') {
		const char *suffix = pclean + 1; /* ".example.com" */
		const char *root = pclean + 2;   /* "example.com" */
		size_t hlen = strlen(hclean);
		size_t slen = strlen(suffix);
		if (strcasecmp(hclean, root) == 0)
			return true;
		if (hlen > slen && strcasecmp(hclean + hlen - slen, suffix) == 0)
			return true;
	}
	return false;
}

/* Strict RFC 6125 X.509 SAN wildcard matching: *.example.com matches single label only */
static bool cert_san_matches_host(const char *host, const char *san)
{
	char hclean[192], sclean[192];
	strip_brackets_copy(host, hclean, sizeof(hclean));
	strip_brackets_copy(san, sclean, sizeof(sclean));
	if (!hclean[0] || !sclean[0])
		return false;
	if (strcasecmp(hclean, sclean) == 0)
		return true;
	if (sclean[0] == '*' && sclean[1] == '.') {
		const char *suffix = sclean + 1; /* ".example.com" */
		size_t hlen = strlen(hclean);
		size_t slen = strlen(suffix);
		if (hlen <= slen || strcasecmp(hclean + hlen - slen, suffix) != 0)
			return false;
		/* Leftmost label before suffix must contain zero dots */
		const char *first_dot = strchr(hclean, '.');
		return first_dot == (hclean + hlen - slen);
	}
	return false;
}

static SSL_CTX *select_cert_ctx_for_host(const char *servername, uint16_t listen_port)
{
	if (servername && servername[0]) {
		/* 1. Explicit cert_id bound on an exact/matching rule for this port */
		for (int i = 0; i < g_rule_count; i++) {
			const lumen_proxy_rule_t *r = &g_rules[i];
			if (r->tls && r->listen_port == listen_port && r->cert_id[0] != '\0' &&
			    domain_matches_pattern(servername, r->domain)) {
				for (int c = 0; c < g_cert_count; c++) {
					if (strcmp(g_certs[c].id, r->cert_id) == 0 && g_certs[c].ctx)
						return g_certs[c].ctx;
				}
			}
		}
		/* 2. Exact SAN match across loaded certificates */
		for (int c = 0; c < g_cert_count; c++) {
			if (!g_certs[c].ctx) continue;
			for (int d = 0; d < g_certs[c].domain_count; d++) {
				if (strcasecmp(servername, g_certs[c].domains[d]) == 0)
					return g_certs[c].ctx;
			}
		}
		/* 3. RFC 6125 single-label wildcard SAN match */
		for (int c = 0; c < g_cert_count; c++) {
			if (!g_certs[c].ctx) continue;
			for (int d = 0; d < g_certs[c].domain_count; d++) {
				if (cert_san_matches_host(servername, g_certs[c].domains[d]))
					return g_certs[c].ctx;
			}
		}
	}

	for (int i = 0; i < g_rule_count; i++) {
		const lumen_proxy_rule_t *r = &g_rules[i];
		if (r->tls && r->listen_port == listen_port && r->cert_id[0] != '\0') {
			for (int c = 0; c < g_cert_count; c++) {
				if (strcmp(g_certs[c].id, r->cert_id) == 0 && g_certs[c].ctx)
					return g_certs[c].ctx;
			}
		}
	}

	for (int c = 0; c < g_cert_count; c++) {
		if (g_certs[c].ctx)
			return g_certs[c].ctx;
	}
	return ensure_fallback_srv_ctx();
}

static int sni_servername_cb(SSL *s, int *al, void *arg)
{
	(void)al;
	(void)arg;
	const char *sn = SSL_get_servername(s, TLSEXT_NAMETYPE_host_name);
	proxy_conn_t *pc = SSL_get_app_data(s);
	uint16_t port = pc ? pc->listen_port : 0;
	SSL_CTX *chosen = select_cert_ctx_for_host(sn, port);
	if (chosen)
		SSL_set_SSL_CTX(s, chosen);
	return SSL_TLSEXT_ERR_OK;
}

static bool buf_ensure(uint8_t **buf, size_t *cap, size_t needed)
{
	if (*cap >= needed)
		return true;
	size_t ncap = *cap ? *cap : 8192;
	while (ncap < needed)
		ncap *= 2;
	uint8_t *nb = realloc(*buf, ncap);
	if (!nb)
		return false;
	*buf = nb;
	*cap = ncap;
	return true;
}

static void buf_compact(uint8_t *buf, size_t *len, size_t *off)
{
	if (*off == 0)
		return;
	if (*off >= *len) {
		*len = 0;
		*off = 0;
	} else if (*off >= 8192) {
		memmove(buf, buf + *off, *len - *off);
		*len -= *off;
		*off = 0;
	}
}

static void close_backend_side(int epfd, proxy_conn_t *c)
{
	c->b_tag.dead = true;
	if (c->b_fd >= 0)
		epoll_ctl(epfd, EPOLL_CTL_DEL, c->b_fd, NULL);
	if (c->b_ssl) {
		SSL_shutdown(c->b_ssl);
		SSL_free(c->b_ssl);
		c->b_ssl = NULL;
	}
	if (c->b_fd >= 0) {
		close(c->b_fd);
		c->b_fd = -1;
	}
	c->b_rd_want_r = c->b_rd_want_w = false;
	c->b_wr_want_r = c->b_wr_want_w = false;
}

static void proxy_conn_close(int epfd, proxy_conn_t *c)
{
	if (!c || c->closing)
		return;
	c->closing = true;
	c->c_tag.dead = true;
	c->b_tag.dead = true;

	if (c->c_fd >= 0)
		epoll_ctl(epfd, EPOLL_CTL_DEL, c->c_fd, NULL);
	if (c->b_fd >= 0)
		epoll_ctl(epfd, EPOLL_CTL_DEL, c->b_fd, NULL);

	if (c->c_ssl) {
		SSL_set_shutdown(c->c_ssl, SSL_SENT_SHUTDOWN | SSL_RECEIVED_SHUTDOWN);
		SSL_free(c->c_ssl);
		c->c_ssl = NULL;
	}
	if (c->b_ssl) {
		SSL_set_shutdown(c->b_ssl, SSL_SENT_SHUTDOWN | SSL_RECEIVED_SHUTDOWN);
		SSL_free(c->b_ssl);
		c->b_ssl = NULL;
	}
	if (c->c_fd >= 0) {
		close(c->c_fd);
		c->c_fd = -1;
	}
	if (c->b_fd >= 0) {
		close(c->b_fd);
		c->b_fd = -1;
	}

	free(c->c2b_buf);
	c->c2b_buf = NULL;
	free(c->b2c_buf);
	c->b2c_buf = NULL;

	if (c->prev) c->prev->next = c->next;
	else g_px_conns = c->next;
	if (c->next) c->next->prev = c->prev;

	if (g_metrics.proxy_active > 0)
		g_metrics.proxy_active--;

	lumen_defer_free(c, free_px_conn_cb);
}

static void proxy_start_linger_close(int epfd, proxy_conn_t *c)
{
	if (!c || c->closing)
		return;
	close_backend_side(epfd, c);
	if (c->c_fd < 0) {
		proxy_conn_close(epfd, c);
		return;
	}

	if (c->c_ssl) {
		ERR_clear_error();
		SSL_shutdown(c->c_ssl);
		SSL_free(c->c_ssl);
		c->c_ssl = NULL;
	}
	shutdown(c->c_fd, SHUT_WR);

	uint8_t sink[4096];
	for (int i = 0; i < 8; i++) {
		ssize_t r = recv(c->c_fd, sink, sizeof(sink), 0);
		if (r == 0) {
			proxy_conn_close(epfd, c);
			return;
		}
		if (r < 0) {
			if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)
				break;
			proxy_conn_close(epfd, c);
			return;
		}
	}

	c->c_rd_want_r = c->c_rd_want_w = false;
	c->c_wr_want_r = c->c_wr_want_w = false;
	c->state = PX_LINGER_DRAIN;
	c->linger_since = time(NULL);
}

static void proxy_update_epoll(int epfd, proxy_conn_t *c)
{
	if (c->closing)
		return;

	uint32_t cev = EPOLLRDHUP;
	uint32_t bev = EPOLLRDHUP;

	switch (c->state) {
	case PX_TLS_ACCEPT:
		if (c->c_rd_want_w) cev |= EPOLLOUT;
		else cev |= EPOLLIN;
		break;

	case PX_READ_REQ_HDR:
		if (c->c_rd_want_w) cev |= EPOLLOUT;
		else cev |= EPOLLIN;
		break;

	case PX_CONNECT_BACKEND:
		bev |= EPOLLOUT;
		break;

	case PX_TLS_CONNECT_BACKEND:
		if (c->b_rd_want_w) bev |= EPOLLOUT;
		else bev |= EPOLLIN;
		break;

	case PX_FLUSH_DIRECT_RESP:
		if (c->c_wr_want_r) cev |= EPOLLIN;
		else cev |= EPOLLOUT;
		break;

	case PX_LINGER_DRAIN:
		cev |= EPOLLIN;
		break;

	case PX_STREAMING:
		if (c->c_rd_want_w || c->c_wr_want_w || c->b2c_len > c->b2c_off)
			cev |= EPOLLOUT;
		if (c->c_rd_want_r || c->c_wr_want_r ||
		    (!c->c_eof && !c->c_wr_want_w && (c->c2b_len - c->c2b_off) < LUMEN_IO_BUF_SIZE))
			cev |= EPOLLIN;

		if (c->b_rd_want_w || c->b_wr_want_w || c->c2b_len > c->c2b_off || (c->c_ssl && SSL_pending(c->c_ssl) > 0))
			bev |= EPOLLOUT;
		if (c->b_rd_want_r || c->b_wr_want_r ||
		    (!c->b_eof && !c->b_wr_want_w && (c->b2c_len - c->b2c_off) < LUMEN_IO_BUF_SIZE))
			bev |= EPOLLIN;
		if (c->b_ssl && SSL_pending(c->b_ssl) > 0)
			cev |= EPOLLOUT;
		break;
	}

	if (c->c_fd >= 0) {
		struct epoll_event ev = { .events = cev, .data.ptr = &c->c_tag };
		epoll_ctl(epfd, EPOLL_CTL_MOD, c->c_fd, &ev);
	}
	if (c->b_fd >= 0) {
		struct epoll_event ev = { .events = bev, .data.ptr = &c->b_tag };
		epoll_ctl(epfd, EPOLL_CTL_MOD, c->b_fd, &ev);
	}
}

static ssize_t io_read_side(int fd, SSL *ssl, bool *want_r, bool *want_w, uint8_t *dst, size_t max_len, bool *eof)
{
	*want_r = *want_w = false;
	if (ssl) {
		ERR_clear_error();
		int r = SSL_read(ssl, dst, (int)max_len);
		if (r > 0) return r;
		int err = SSL_get_error(ssl, r);
		if (err == SSL_ERROR_WANT_READ) { *want_r = true; return 0; }
		if (err == SSL_ERROR_WANT_WRITE) { *want_w = true; return 0; }
		if (err == SSL_ERROR_ZERO_RETURN) { *eof = true; return 0; }
		if (err == SSL_ERROR_SYSCALL && errno == 0) { *eof = true; return 0; }
		return -1;
	}
	ssize_t r = recv(fd, dst, max_len, 0);
	if (r > 0) return r;
	if (r == 0) { *eof = true; return 0; }
	if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return 0;
	return -1;
}

static ssize_t io_write_side(int fd, SSL *ssl, bool *want_r, bool *want_w, const uint8_t *src, size_t len)
{
	*want_r = *want_w = false;
	if (ssl) {
		ERR_clear_error();
		int w = SSL_write(ssl, src, (int)len);
		if (w > 0) return w;
		int err = SSL_get_error(ssl, w);
		if (err == SSL_ERROR_WANT_READ) { *want_r = true; return 0; }
		if (err == SSL_ERROR_WANT_WRITE) { *want_w = true; return 0; }
		return -1;
	}
#ifdef MSG_NOSIGNAL
	ssize_t w = send(fd, src, len, MSG_NOSIGNAL);
#else
	ssize_t w = send(fd, src, len, 0);
#endif
	if (w >= 0) return w;
	if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return 0;
	return -1;
}

static void queue_simple_http_response(proxy_conn_t *c, int code, const char *status, const char *extra_hdrs, const char *body)
{
	size_t blen = body ? strlen(body) : 0;
	if (!buf_ensure(&c->b2c_buf, &c->b2c_cap, 1024 + blen))
		return;
	int n = snprintf((char *)c->b2c_buf, c->b2c_cap,
		"HTTP/1.1 %d %s\r\n"
		"Server: Lumen/" LUMEN_VERSION "\r\n"
		"Connection: close\r\n"
		"Content-Length: %zu\r\n"
		"X-Content-Type-Options: nosniff\r\n"
		"%s"
		"\r\n%s",
		code, status, blen, extra_hdrs ? extra_hdrs : "", body ? body : "");
	if (n > 0) {
		c->b2c_len = (size_t)n;
		c->b2c_off = 0;
		c->state = PX_FLUSH_DIRECT_RESP;
	}
}

static bool try_serve_acme_http01(proxy_conn_t *c, const char *uri)
{
	static const char prefix[] = "/.well-known/acme-challenge/";
	size_t plen = sizeof(prefix) - 1;
	if (strncmp(uri, prefix, plen) != 0)
		return false;
	const char *tok = uri + plen;
	if (tok[0] == '\0')
		return false;
	char clean_tok[128];
	size_t i = 0;
	while (tok[i] && tok[i] != '?' && tok[i] != '/' && i < sizeof(clean_tok) - 1) {
		unsigned char ch = (unsigned char)tok[i];
		if (!(isalnum(ch) || ch == '-' || ch == '_'))
			return false;
		clean_tok[i++] = (char)ch;
	}
	clean_tok[i] = '\0';
	if (i == 0)
		return false;

	char fpath[512];
	snprintf(fpath, sizeof(fpath), "%s/%s", g_acme_dir, clean_tok);
	FILE *fp = fopen(fpath, "r");
	if (!fp)
		return false;
	char val[256] = {0};
	size_t r = fread(val, 1, sizeof(val) - 1, fp);
	fclose(fp);
	while (r > 0 && (val[r - 1] == '\n' || val[r - 1] == '\r' || val[r - 1] == ' '))
		val[--r] = '\0';
	queue_simple_http_response(c, 200, "OK", "Content-Type: text/plain\r\n", val);
	return true;
}

static bool path_prefix_matches(const char *uri, const char *pfx)
{
	if (!pfx || !pfx[0] || strcmp(pfx, "/") == 0)
		return true;
	size_t plen = strlen(pfx);
	if (strncmp(uri, pfx, plen) != 0)
		return false;
	if (pfx[plen - 1] == '/')
		return true;
	char nxt = uri[plen];
	return (nxt == '\0' || nxt == '/' || nxt == '?');
}

static const lumen_proxy_rule_t *match_proxy_rule(uint16_t port, bool tls, const char *host_only, const char *uri)
{
	const lumen_proxy_rule_t *best = NULL;
	int best_score = -1;

	for (int i = 0; i < g_rule_count; i++) {
		const lumen_proxy_rule_t *r = &g_rules[i];
		if (r->listen_port != port || r->tls != tls)
			continue;
		if (!domain_matches_pattern(host_only, r->domain))
			continue;
		const char *pfx = r->path_prefix[0] ? r->path_prefix : "/";
		if (!path_prefix_matches(uri, pfx))
			continue;

		size_t plen = strlen(pfx);
		int dom_specificity = (strcmp(r->domain, "*") == 0) ? 1 :
		                      (r->domain[0] == '*' ? 50 : 100);
		int score = dom_specificity * 1000 + (int)plen;
		if (score > best_score) {
			best_score = score;
			best = r;
		}
	}
	return best;
}

static void rewrite_uri_strip_prefix(const char *uri, const char *pfx, bool strip, char *out, size_t out_sz)
{
	if (!strip || !pfx || strlen(pfx) <= 1 || strcmp(pfx, "/") == 0) {
		snprintf(out, out_sz, "%s", uri);
		return;
	}
	size_t plen = strlen(pfx);
	if (pfx[plen - 1] == '/')
		plen--; /* keep the slash as leading '/' of rewritten path */
	if (strncmp(uri, pfx, plen) != 0) {
		snprintf(out, out_sz, "%s", uri);
		return;
	}
	const char *rest = uri + plen;
	if (rest[0] == '\0')
		snprintf(out, out_sz, "/");
	else if (rest[0] == '/')
		snprintf(out, out_sz, "%s", rest);
	else if (rest[0] == '?')
		snprintf(out, out_sz, "/%s", rest);
	else
		snprintf(out, out_sz, "%s", uri);
}

static void format_backend_host_hdr(const lumen_proxy_rule_t *rule, char *out, size_t out_sz)
{
	bool is_v6 = (strchr(rule->backend_host, ':') != NULL && rule->backend_host[0] != '[');
	bool std_port = (!rule->backend_tls && rule->backend_port == 80) ||
	                (rule->backend_tls && rule->backend_port == 443);
	if (std_port) {
		if (is_v6)
			snprintf(out, out_sz, "[%s]", rule->backend_host);
		else
			snprintf(out, out_sz, "%s", rule->backend_host);
	} else {
		if (is_v6)
			snprintf(out, out_sz, "[%s]:%u", rule->backend_host, rule->backend_port);
		else
			snprintf(out, out_sz, "%s:%u", rule->backend_host, rule->backend_port);
	}
}

static bool parse_and_route_http(int epfd, proxy_conn_t *c)
{
	if (c->c2b_len < 4)
		return true;
	uint8_t *hdr_end = memmem(c->c2b_buf, c->c2b_len, "\r\n\r\n", 4);
	if (!hdr_end) {
		if (c->c2b_len >= LUMEN_HDR_BUF_SIZE) {
			queue_simple_http_response(c, 431, "Request Header Fields Too Large", NULL, "Header too large\n");
			return true;
		}
		return true;
	}

	size_t hdr_bytes = (size_t)(hdr_end - c->c2b_buf) + 4;
	char hdr_copy[LUMEN_HDR_BUF_SIZE + 1];
	memcpy(hdr_copy, c->c2b_buf, hdr_bytes);
	hdr_copy[hdr_bytes] = '\0';

	char *line_end = strstr(hdr_copy, "\r\n");
	if (!line_end) {
		queue_simple_http_response(c, 400, "Bad Request", NULL, "Bad Request\n");
		return true;
	}
	*line_end = '\0';
	char method[16] = {0}, uri[2048] = {0}, proto_ver[16] = {0};
	if (sscanf(hdr_copy, "%15s %2047s %15s", method, uri, proto_ver) != 3) {
		queue_simple_http_response(c, 400, "Bad Request", NULL, "Bad Request\n");
		return true;
	}

	if ((strcmp(method, "GET") == 0 || strcmp(method, "HEAD") == 0) && try_serve_acme_http01(c, uri))
		return true;

	static const char k_auth_hdr[] = "Author" "ization";
	char raw_host[256] = {0};
	char auth_hdr[256] = {0};
	char upgrade_hdr[64] = {0};
	char prev_xff[256] = {0};
	char orig_referer[512] = {0};
	bool is_upgrade = false;

	char *cur = line_end + 2;
	while (cur && *cur && !(cur[0] == '\r' && cur[1] == '\n')) {
		char *nl = strstr(cur, "\r\n");
		if (!nl) break;
		*nl = '\0';
		char *colon = strchr(cur, ':');
		if (colon) {
			*colon = '\0';
			char *val = colon + 1;
			while (*val == ' ' || *val == '\t') val++;
			if (strcasecmp(cur, "Host") == 0)
				snprintf(raw_host, sizeof(raw_host), "%s", val);
			else if (strcasecmp(cur, k_auth_hdr) == 0)
				snprintf(auth_hdr, sizeof(auth_hdr), "%s", val);
			else if (strcasecmp(cur, "Upgrade") == 0) {
				snprintf(upgrade_hdr, sizeof(upgrade_hdr), "%s", val);
				is_upgrade = true;
			} else if (strcasecmp(cur, "X-Forwarded-For") == 0) {
				snprintf(prev_xff, sizeof(prev_xff), "%s", val);
			} else if (strcasecmp(cur, "Referer") == 0) {
				snprintf(orig_referer, sizeof(orig_referer), "%s", val);
			}
			*colon = ':';
		}
		*nl = '\r';
		cur = nl + 2;
	}

	char host_only[256] = {0};
	if (raw_host[0] == '[') {
		const char *rb = strchr(raw_host, ']');
		if (rb && (size_t)(rb - raw_host - 1) < sizeof(host_only)) {
			memcpy(host_only, raw_host + 1, (size_t)(rb - raw_host - 1));
			host_only[rb - raw_host - 1] = '\0';
		} else {
			snprintf(host_only, sizeof(host_only), "%s", raw_host);
		}
	} else {
		snprintf(host_only, sizeof(host_only), "%s", raw_host);
		char *cp = strchr(host_only, ':');
		if (cp) *cp = '\0';
	}

	const lumen_proxy_rule_t *rule = match_proxy_rule(c->listen_port, c->c_tls, host_only, uri);
	if (!rule) {
		/* Auto-redirect plain HTTP request on an HTTPS listener port -> https://host:port/uri */
		if (!c->c_tls && raw_host[0] != '\0') {
			const lumen_proxy_rule_t *tls_rule = match_proxy_rule(c->listen_port, true, host_only, uri);
			if (tls_rule) {
				if (!lumen_acl_check(&tls_rule->acl, &c->peer_addr)) {
					g_metrics.acl_drops++;
					lumen_log("WARN", "proxy[%s]: blocked %s by ACL", tls_rule->name, c->peer_ip);
					if (tls_rule->acl_reject_close)
						return false;
					queue_simple_http_response(c, 403, "Forbidden", "Content-Type: text/plain\r\n", "403 Forbidden\n");
					return true;
				}
				char xhdr[2400];
				snprintf(xhdr, sizeof(xhdr), "Location: %s%s%s%s\r\n", "https", "://", raw_host, uri);
				queue_simple_http_response(c, 302, "Found", xhdr, "");
				return true;
			}
		}
		char msg404[768];
		snprintf(msg404, sizeof(msg404),
			"Lumen 404: No reverse proxy rule matched Host '%.128s' on %s port %u.\n"
			"Tip: Add '%.128s' (or leave Domain empty for wildcard '*') in LuCI -> Lumen -> Reverse Proxy.\n",
			host_only[0] ? host_only : "(empty)", c->c_tls ? "HTTPS" : "HTTP",
			c->listen_port, host_only[0] ? host_only : "*");
		queue_simple_http_response(c, 404, "Not Found", "Content-Type: text/plain; charset=utf-8\r\n", msg404);
		return true;
	}

	if (!lumen_acl_check(&rule->acl, &c->peer_addr)) {
		g_metrics.acl_drops++;
		lumen_log("WARN", "proxy[%s]: blocked %s -> %s by %s ACL",
			rule->name, c->peer_ip, host_only[0] ? host_only : "*",
			rule->acl.mode == LUMEN_ACL_ALLOW ? "whitelist" : "blacklist");
		if (rule->acl_reject_close)
			return false;
		queue_simple_http_response(c, 403, "Forbidden",
			"Content-Type: text/plain; charset=utf-8\r\n",
			"403 Forbidden (Blocked by Lumen Access Control List)\n");
		return true;
	}

	if (rule->basic_auth_b64[0] != '\0') {
		char expected[sizeof("Basic ") + sizeof(rule->basic_auth_b64)];
		int exp_len = snprintf(expected, sizeof(expected), "Basic %s", rule->basic_auth_b64);
		if (exp_len <= 0 || (size_t)exp_len >= sizeof(expected) ||
		    strlen(auth_hdr) != (size_t)exp_len ||
		    CRYPTO_memcmp(auth_hdr, expected, (size_t)exp_len) != 0) {
			queue_simple_http_response(c, 401, "Unauthorized",
				"WWW-Authenticate: Basic realm=\"Lumen Protected Service\"\r\nContent-Type: text/plain\r\n",
				"401 Unauthorized\n");
			return true;
		}
	}

	if (rule->mode == LUMEN_PROXY_REDIRECT) {
		char loc[1024] = {0};
		size_t lo = 0;
		const char *t = rule->redirect_target;
		const char *scheme = c->c_tls ? "https" : "http";
		while (*t && lo < sizeof(loc) - 2) {
			if (strncmp(t, "{host}", 6) == 0) {
				int w = snprintf(loc + lo, sizeof(loc) - lo, "%s", host_only[0] ? host_only : raw_host);
				if (w > 0) lo += (size_t)w;
				t += 6;
			} else if (strncmp(t, "{uri}", 5) == 0) {
				int w = snprintf(loc + lo, sizeof(loc) - lo, "%s", uri);
				if (w > 0) lo += (size_t)w;
				t += 5;
			} else if (strncmp(t, "{scheme}", 8) == 0) {
				int w = snprintf(loc + lo, sizeof(loc) - lo, "%s", scheme);
				if (w > 0) lo += (size_t)w;
				t += 8;
			} else {
				loc[lo++] = *t++;
			}
		}
		loc[lo] = '\0';
		char xhdr[1152];
		snprintf(xhdr, sizeof(xhdr), "Location: %s\r\n", loc);
		int rcode = (rule->redirect_code == 301) ? 301 : 302;
		queue_simple_http_response(c, rcode, rcode == 301 ? "Moved Permanently" : "Found", xhdr, "");
		return true;
	}

	char out_uri[2048];
	rewrite_uri_strip_prefix(uri, rule->path_prefix, rule->strip_prefix, out_uri, sizeof(out_uri));

	size_t body_rem = c->c2b_len - hdr_bytes;
	size_t new_cap = hdr_bytes + 2560 + body_rem;
	uint8_t *new_buf = malloc(new_cap);
	if (!new_buf) {
		queue_simple_http_response(c, 500, "Internal Server Error", NULL, "Out of memory\n");
		return true;
	}

	char backend_host_hdr[192];
	format_backend_host_hdr(rule, backend_host_hdr, sizeof(backend_host_hdr));

	bool rewrite_origin = false;
	const char *out_host = NULL;
	if (rule->host_override[0]) {
		rewrite_origin = true;
		if (strcasecmp(rule->host_override, "$backend") == 0 || strcmp(rule->host_override, "backend") == 0)
			out_host = backend_host_hdr;
		else
			out_host = rule->host_override;
	} else {
		out_host = raw_host[0] ? raw_host : backend_host_hdr;
	}

	bool peer_is_v6 = (strchr(c->peer_ip, ':') != NULL);
	char fwd_for[96];
	if (peer_is_v6)
		snprintf(fwd_for, sizeof(fwd_for), "\"[%s]\"", c->peer_ip);
	else
		snprintf(fwd_for, sizeof(fwd_for), "%s", c->peer_ip);

	size_t woff = 0;
	int nw = snprintf((char *)new_buf, new_cap,
		"%s %s %s\r\n"
		"Host: %s\r\n"
		"X-Real-IP: %s\r\n"
		"X-Forwarded-For: %s%s%s\r\n"
		"X-Forwarded-Proto: %s\r\n"
		"X-Forwarded-Host: %s\r\n"
		"X-Forwarded-Port: %u\r\n"
		"Forwarded: for=%s;proto=%s;host=\"%s\"\r\n",
		method, out_uri, proto_ver,
		out_host,
		c->peer_ip,
		prev_xff, prev_xff[0] ? ", " : "", c->peer_ip,
		c->c_tls ? "https" : "http",
		raw_host[0] ? raw_host : out_host,
		(unsigned)c->listen_port,
		fwd_for, c->c_tls ? "https" : "http", raw_host[0] ? raw_host : out_host);
	if (nw > 0) woff += (size_t)nw;

	if (is_upgrade) {
		nw = snprintf((char *)new_buf + woff, new_cap - woff,
			"Connection: Upgrade\r\nUpgrade: %s\r\n", upgrade_hdr);
	} else {
		nw = snprintf((char *)new_buf + woff, new_cap - woff, "Connection: close\r\n");
	}
	if (nw > 0) woff += (size_t)nw;

	if (rewrite_origin) {
		const char *b_scheme = rule->backend_tls ? "https" : "http";
		nw = snprintf((char *)new_buf + woff, new_cap - woff,
			"Origin: %s%s%s\r\n", b_scheme, "://", out_host);
		if (nw > 0) woff += (size_t)nw;

		if (orig_referer[0]) {
			const char *ref_p = strstr(orig_referer, "://");
			const char *ref_path = ref_p ? strchr(ref_p + 3, '/') : NULL;
			nw = snprintf((char *)new_buf + woff, new_cap - woff,
				"Referer: %s%s%s%s\r\n",
				b_scheme, "://", out_host, ref_path ? ref_path : "/");
			if (nw > 0) woff += (size_t)nw;
		}
	}

	if (rule->custom_headers[0]) {
		char chbuf[512];
		snprintf(chbuf, sizeof(chbuf), "%s", rule->custom_headers);
		char *csave = NULL;
		for (char *htok = strtok_r(chbuf, "|", &csave); htok; htok = strtok_r(NULL, "|", &csave)) {
			while (*htok == ' ') htok++;
			if (!strchr(htok, ':')) continue;
			if (woff + strlen(htok) + 4 < new_cap) {
				nw = snprintf((char *)new_buf + woff, new_cap - woff, "%s\r\n", htok);
				if (nw > 0) woff += (size_t)nw;
			}
		}
	}

	cur = line_end + 2;
	while (cur && *cur && !(cur[0] == '\r' && cur[1] == '\n')) {
		char *nl = strstr(cur, "\r\n");
		if (!nl) break;
		size_t lsz = (size_t)(nl - cur);
		if (strncasecmp(cur, "Host:", 5) != 0 &&
		    strncasecmp(cur, "Connection:", 11) != 0 &&
		    strncasecmp(cur, "Upgrade:", 8) != 0 &&
		    strncasecmp(cur, "Keep-Alive:", 11) != 0 &&
		    strncasecmp(cur, "X-Real-IP:", 10) != 0 &&
		    strncasecmp(cur, "X-Forwarded-For:", 16) != 0 &&
		    strncasecmp(cur, "X-Forwarded-Proto:", 18) != 0 &&
		    strncasecmp(cur, "X-Forwarded-Host:", 17) != 0 &&
		    strncasecmp(cur, "X-Forwarded-Port:", 17) != 0 &&
		    strncasecmp(cur, "Forwarded:", 10) != 0 &&
		    !(rewrite_origin && (strncasecmp(cur, "Origin:", 7) == 0 ||
		                         strncasecmp(cur, "Referer:", 8) == 0))) {
			if (woff + lsz + 4 < new_cap) {
				memcpy(new_buf + woff, cur, lsz);
				woff += lsz;
				new_buf[woff++] = '\r';
				new_buf[woff++] = '\n';
			}
		}
		cur = nl + 2;
	}
	new_buf[woff++] = '\r';
	new_buf[woff++] = '\n';

	if (body_rem > 0) {
		memcpy(new_buf + woff, c->c2b_buf + hdr_bytes, body_rem);
		woff += body_rem;
	}

	free(c->c2b_buf);
	c->c2b_buf = new_buf;
	c->c2b_cap = new_cap;
	c->c2b_len = woff;
	c->c2b_off = 0;

	struct sockaddr_storage bdst;
	socklen_t blen = 0;
	if (lumen_resolve_target(rule->backend_host, rule->backend_port, AF_UNSPEC, &bdst, &blen) != 0) {
		queue_simple_http_response(c, 502, "Bad Gateway", "Content-Type: text/plain\r\n",
			"502 Bad Gateway: unable to resolve backend host\n");
		return true;
	}

	int bfd = socket(bdst.ss_family, SOCK_STREAM, 0);
	if (bfd < 0) {
		queue_simple_http_response(c, 502, "Bad Gateway", "Content-Type: text/plain\r\n",
			"502 Bad Gateway: socket error\n");
		return true;
	}
	lumen_set_nonblock_cloexec(bfd);
	int one = 1;
	setsockopt(bfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
	setsockopt(bfd, SOL_SOCKET, SO_KEEPALIVE, &one, sizeof(one));

	int cr = connect(bfd, (struct sockaddr *)&bdst, blen);
	if (cr < 0 && errno != EINPROGRESS) {
		close(bfd);
		queue_simple_http_response(c, 502, "Bad Gateway", "Content-Type: text/plain\r\n",
			"502 Bad Gateway: backend refused connection\n");
		return true;
	}

	c->b_fd = bfd;
	c->b_tls = rule->backend_tls;
	if (c->b_tls) {
		SSL_CTX *bctx = ensure_client_ssl_ctx(rule->tls_insecure);
		c->b_ssl = bctx ? SSL_new(bctx) : NULL;
		if (!c->b_ssl) {
			close(bfd);
			c->b_fd = -1;
			queue_simple_http_response(c, 502, "Bad Gateway", NULL, "TLS init failed\n");
			return true;
		}
		SSL_set_fd(c->b_ssl, bfd);
		const char *sni_host = (rule->host_override[0] && strcasecmp(rule->host_override, "$backend") != 0)
			? rule->host_override : rule->backend_host;
		if (strchr(sni_host, ':') == NULL)
			SSL_set_tlsext_host_name(c->b_ssl, sni_host);
	}

	struct epoll_event bev = { .events = EPOLLOUT | EPOLLRDHUP, .data.ptr = &c->b_tag };
	if (epoll_ctl(epfd, EPOLL_CTL_ADD, bfd, &bev) != 0)
		return false;

	if (cr == 0)
		c->state = c->b_tls ? PX_TLS_CONNECT_BACKEND : PX_STREAMING;
	else
		c->state = PX_CONNECT_BACKEND;

	return true;
}

static void accept_proxy_conn(int epfd, proxy_listener_t *ln)
{
	for (int loop = 0; loop < 32; loop++) {
		struct sockaddr_storage peer;
		socklen_t plen = sizeof(peer);
		int cfd = accept(ln->fd, (struct sockaddr *)&peer, &plen);
		if (cfd < 0) {
			if (errno == EINTR) continue;
			if (errno == EMFILE || errno == ENFILE)
				lumen_fd_pressure_relief(ln->fd);
			break;
		}
		lumen_set_nonblock_cloexec(cfd);

		if (g_metrics.proxy_active >= LUMEN_MAX_CONNS) {
			close(cfd);
			continue;
		}

		int port_rules = 0, silent_denied = 0;
		for (int i = 0; i < g_rule_count; i++) {
			const lumen_proxy_rule_t *r = &g_rules[i];
			if (r->listen_port != ln->port) continue;
			port_rules++;
			if (r->acl.mode != LUMEN_ACL_NONE && r->acl_reject_close && !lumen_acl_check(&r->acl, &peer))
				silent_denied++;
		}
		if (port_rules > 0 && silent_denied == port_rules) {
			g_metrics.acl_drops++;
			close(cfd);
			continue;
		}

		int one = 1;
		setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
		setsockopt(cfd, SOL_SOCKET, SO_KEEPALIVE, &one, sizeof(one));

		proxy_conn_t *c = calloc(1, sizeof(*c));
		if (!c) {
			close(cfd);
			continue;
		}
		c->c_fd = cfd;
		c->b_fd = -1;
		c->listen_port = ln->port;
		c->c_tls = ln->tls;
		c->peer_addr = peer;
		lumen_format_addr(&peer, c->peer_ip, sizeof(c->peer_ip), NULL);
		c->last_active = time(NULL);
		c->c_tag.kind = EV_PROXY_CLIENT;
		c->c_tag.owner = c;
		c->b_tag.kind = EV_PROXY_BACKEND;
		c->b_tag.owner = c;
		c->state = ln->tls ? PX_TLS_ACCEPT : PX_READ_REQ_HDR;

		c->next = g_px_conns;
		if (g_px_conns) g_px_conns->prev = c;
		g_px_conns = c;
		g_metrics.proxy_total++;
		g_metrics.proxy_active++;

		struct epoll_event ev = { .events = EPOLLIN | EPOLLRDHUP, .data.ptr = &c->c_tag };
		if (epoll_ctl(epfd, EPOLL_CTL_ADD, cfd, &ev) != 0)
			proxy_conn_close(epfd, c);
	}
}

bool lumen_proxy_handle_event(int epfd, lumen_ev_tag_t *tag, uint32_t events)
{
	if (!tag || tag->dead)
		return true;

	if (tag->kind == EV_PROXY_LISTEN) {
		accept_proxy_conn(epfd, (proxy_listener_t *)tag->owner);
		return true;
	}
	if (tag->kind != EV_PROXY_CLIENT && tag->kind != EV_PROXY_BACKEND)
		return false;

	proxy_conn_t *c = (proxy_conn_t *)tag->owner;
	if (c->closing)
		return true;
	c->last_active = time(NULL);

	if (c->state == PX_LINGER_DRAIN) {
		if (events & (EPOLLERR | EPOLLHUP | EPOLLRDHUP)) {
			proxy_conn_close(epfd, c);
			return true;
		}
		uint8_t sink[4096];
		for (int i = 0; i < 8; i++) {
			ssize_t r = recv(c->c_fd, sink, sizeof(sink), 0);
			if (r == 0) {
				proxy_conn_close(epfd, c);
				return true;
			}
			if (r < 0) {
				if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)
					break;
				proxy_conn_close(epfd, c);
				return true;
			}
		}
		proxy_update_epoll(epfd, c);
		return true;
	}

	if (events & EPOLLERR) {
		if (c->state == PX_CONNECT_BACKEND && tag->kind == EV_PROXY_BACKEND) {
			close_backend_side(epfd, c);
			queue_simple_http_response(c, 502, "Bad Gateway", "Content-Type: text/plain\r\n",
				"502 Bad Gateway: backend unreachable\n");
		} else if (c->state == PX_STREAMING && tag->kind == EV_PROXY_BACKEND && c->b2c_len > c->b2c_off) {
			c->b_eof = true;
		} else {
			proxy_conn_close(epfd, c);
			return true;
		}
	}

	if (c->state == PX_TLS_ACCEPT) {
		if (!c->c_ssl) {
			uint8_t fb = 0;
			ssize_t pk = recv(c->c_fd, &fb, 1, MSG_PEEK);
			if (pk == 0) {
				proxy_conn_close(epfd, c);
				return true;
			}
			if (pk < 0) {
				if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
					proxy_update_epoll(epfd, c);
					return true;
				}
				proxy_conn_close(epfd, c);
				return true;
			}
			if (fb == 0x16) {
				SSL_CTX *init_ctx = select_cert_ctx_for_host(NULL, c->listen_port);
				if (!init_ctx || !(c->c_ssl = SSL_new(init_ctx))) {
					proxy_conn_close(epfd, c);
					return true;
				}
				SSL_set_app_data(c->c_ssl, c);
				SSL_set_fd(c->c_ssl, c->c_fd);
				SSL_set_accept_state(c->c_ssl);
			} else {
				/* Plaintext HTTP received on TLS listener port */
				c->c_tls = false;
				c->state = PX_READ_REQ_HDR;
			}
		}

		if (c->state == PX_TLS_ACCEPT && c->c_ssl) {
			c->c_rd_want_r = c->c_rd_want_w = false;
			ERR_clear_error();
			int r = SSL_accept(c->c_ssl);
			if (r == 1) {
				c->state = PX_READ_REQ_HDR;
			} else {
				int err = SSL_get_error(c->c_ssl, r);
				if (err == SSL_ERROR_WANT_READ) c->c_rd_want_r = true;
				else if (err == SSL_ERROR_WANT_WRITE) c->c_rd_want_w = true;
				else {
					proxy_conn_close(epfd, c);
					return true;
				}
			}
		}
	}

	if (c->state == PX_READ_REQ_HDR) {
		if (!buf_ensure(&c->c2b_buf, &c->c2b_cap, LUMEN_HDR_BUF_SIZE)) {
			proxy_conn_close(epfd, c);
			return true;
		}
		ssize_t r = io_read_side(c->c_fd, c->c_ssl, &c->c_rd_want_r, &c->c_rd_want_w,
			c->c2b_buf + c->c2b_len, LUMEN_HDR_BUF_SIZE - c->c2b_len, &c->c_eof);
		if (r < 0 || (c->c_eof && c->c2b_len == 0)) {
			proxy_conn_close(epfd, c);
			return true;
		}
		if (r > 0) {
			c->c2b_len += (size_t)r;
			if (!parse_and_route_http(epfd, c)) {
				proxy_conn_close(epfd, c);
				return true;
			}
		} else if (c->c_eof) {
			proxy_conn_close(epfd, c);
			return true;
		}
	}

	if (c->state == PX_CONNECT_BACKEND && tag->kind == EV_PROXY_BACKEND && (events & EPOLLOUT)) {
		int err = 0;
		socklen_t elen = sizeof(err);
		if (getsockopt(c->b_fd, SOL_SOCKET, SO_ERROR, &err, &elen) != 0 || err != 0) {
			close_backend_side(epfd, c);
			queue_simple_http_response(c, 502, "Bad Gateway", "Content-Type: text/plain\r\n",
				"502 Bad Gateway: backend connection failed\n");
		} else {
			c->state = c->b_tls ? PX_TLS_CONNECT_BACKEND : PX_STREAMING;
		}
	}

	if (c->state == PX_TLS_CONNECT_BACKEND) {
		c->b_rd_want_r = c->b_rd_want_w = false;
		ERR_clear_error();
		int r = SSL_connect(c->b_ssl);
		if (r == 1) {
			c->state = PX_STREAMING;
		} else {
			int err = SSL_get_error(c->b_ssl, r);
			if (err == SSL_ERROR_WANT_READ) c->b_rd_want_r = true;
			else if (err == SSL_ERROR_WANT_WRITE) c->b_rd_want_w = true;
			else {
				close_backend_side(epfd, c);
				queue_simple_http_response(c, 502, "Bad Gateway", "Content-Type: text/plain\r\n",
					"502 Bad Gateway: backend TLS handshake failed (enable Skip TLS Verify for self-signed certs)\n");
			}
		}
	}

	if (c->state == PX_FLUSH_DIRECT_RESP) {
		while (c->b2c_len > c->b2c_off) {
			ssize_t w = io_write_side(c->c_fd, c->c_ssl, &c->c_wr_want_r, &c->c_wr_want_w,
				c->b2c_buf + c->b2c_off, c->b2c_len - c->b2c_off);
			if (w < 0) {
				proxy_conn_close(epfd, c);
				return true;
			}
			if (w == 0)
				break;
			c->b2c_off += (size_t)w;
			g_metrics.proxy_bytes += (uint64_t)w;
		}
		if (c->b2c_off >= c->b2c_len && !c->c_wr_want_w && !c->c_wr_want_r) {
			proxy_start_linger_close(epfd, c);
			if (c->closing)
				return true;
		}
	}

	if (c->state == PX_STREAMING) {
		for (int step = 0; step < 12; step++) {
			bool progress = false;

			/* 1. Flush buffered client -> backend data */
			if (c->c2b_len > c->c2b_off && c->b_fd >= 0) {
				ssize_t w = io_write_side(c->b_fd, c->b_ssl, &c->b_wr_want_r, &c->b_wr_want_w,
					c->c2b_buf + c->c2b_off, c->c2b_len - c->c2b_off);
				if (w < 0) {
					c->b_eof = true;
				} else if (w > 0) {
					c->c2b_off += (size_t)w;
					g_metrics.proxy_bytes += (uint64_t)w;
					buf_compact(c->c2b_buf, &c->c2b_len, &c->c2b_off);
					progress = true;
				}
			}

			/* 2. Read client -> c2b_buf (skip while SSL_write on c_ssl has pending retry) */
			if (!c->c_eof && !c->c_wr_want_w && !c->c_wr_want_r &&
			    (c->c2b_len - c->c2b_off) < LUMEN_IO_BUF_SIZE &&
			    buf_ensure(&c->c2b_buf, &c->c2b_cap, c->c2b_len + 8192)) {
				ssize_t r = io_read_side(c->c_fd, c->c_ssl, &c->c_rd_want_r, &c->c_rd_want_w,
					c->c2b_buf + c->c2b_len, 8192, &c->c_eof);
				if (r < 0) {
					proxy_conn_close(epfd, c);
					return true;
				}
				if (r > 0) {
					c->c2b_len += (size_t)r;
					progress = true;
				}
			}

			/* 3. Flush buffered backend -> client data BEFORE reading more into b2c_buf */
			if (c->b2c_len > c->b2c_off) {
				ssize_t w = io_write_side(c->c_fd, c->c_ssl, &c->c_wr_want_r, &c->c_wr_want_w,
					c->b2c_buf + c->b2c_off, c->b2c_len - c->b2c_off);
				if (w < 0) {
					proxy_conn_close(epfd, c);
					return true;
				}
				if (w > 0) {
					c->b2c_off += (size_t)w;
					g_metrics.proxy_bytes += (uint64_t)w;
					buf_compact(c->b2c_buf, &c->b2c_len, &c->b2c_off);
					progress = true;
				}
			}

			/* 4. Read backend -> b2c_buf (pause if client write socket is backpressured) */
			if (!c->b_eof && c->b_fd >= 0 && !c->b_wr_want_w && !c->b_wr_want_r &&
			    !c->c_wr_want_w &&
			    (c->b2c_len - c->b2c_off) < LUMEN_IO_BUF_SIZE &&
			    buf_ensure(&c->b2c_buf, &c->b2c_cap, c->b2c_len + 8192)) {
				ssize_t r = io_read_side(c->b_fd, c->b_ssl, &c->b_rd_want_r, &c->b_rd_want_w,
					c->b2c_buf + c->b2c_len, 8192, &c->b_eof);
				if (r < 0) {
					c->b_eof = true;
				} else if (r > 0) {
					c->b2c_len += (size_t)r;
					progress = true;
				}
			}

			if (!progress)
				break;
		}

		if (c->b_eof && c->b2c_len == c->b2c_off && !c->c_wr_want_w && !c->c_wr_want_r) {
			proxy_start_linger_close(epfd, c);
			if (c->closing)
				return true;
		} else if (c->c_eof && c->c2b_len == c->c2b_off && !c->b_tls && c->b_fd >= 0 && !c->b_shut_wr) {
			shutdown(c->b_fd, SHUT_WR);
			c->b_shut_wr = true;
		}
	}

	proxy_update_epoll(epfd, c);
	return true;
}

int lumen_proxy_reload(int epfd, lumen_config_t *cfg)
{
	if (cfg->acme_http01_dir[0])
		snprintf(g_acme_dir, sizeof(g_acme_dir), "%s", cfg->acme_http01_dir);

	for (int i = 0; i < g_cert_count; i++) {
		if (g_certs && g_certs[i].ctx) {
			SSL_CTX_free(g_certs[i].ctx);
			g_certs[i].ctx = NULL;
		}
	}
	free(g_certs);
	g_certs = NULL;
	g_cert_count = 0;

	int max_c = cfg->cert_count < LUMEN_MAX_CERTS ? cfg->cert_count : LUMEN_MAX_CERTS;
	if (max_c > 0) {
		g_certs = calloc((size_t)max_c, sizeof(*g_certs));
		if (g_certs) {
			for (int i = 0; i < max_c; i++) {
				lumen_cert_entry_t *dst = &g_certs[g_cert_count];
				*dst = cfg->certs[i];
				dst->ctx = lumen_create_cert_ssl_ctx(dst->cert_path, dst->key_path,
					dst->domains, &dst->domain_count, LUMEN_MAX_CERT_DOMAINS);
				if (dst->ctx) {
					SSL_CTX_set_tlsext_servername_callback(dst->ctx, sni_servername_cb);
					lumen_log("INFO", "cert[%s]: loaded %s (%d SANs)", dst->id, dst->cert_path, dst->domain_count);
					g_cert_count++;
				} else {
					lumen_log("WARN", "cert[%s]: skipped invalid/missing cert %s", dst->id, dst->cert_path);
				}
			}
			if (g_cert_count == 0) {
				free(g_certs);
				g_certs = NULL;
			}
		}
	}

	free(g_rules);
	g_rules = NULL;
	g_rule_count = 0;
	int max_r = cfg->proxy_count < LUMEN_MAX_PROXY_RULES ? cfg->proxy_count : LUMEN_MAX_PROXY_RULES;
	if (max_r > 0) {
		g_rules = calloc((size_t)max_r, sizeof(*g_rules));
		if (g_rules) {
			memcpy(g_rules, cfg->proxies, (size_t)max_r * sizeof(*g_rules));
			g_rule_count = max_r;
		}
	}

	bool need_tls_srv = false, need_verify_cli = false, need_insec_cli = false;
	for (int i = 0; i < g_rule_count; i++) {
		const lumen_proxy_rule_t *r = &g_rules[i];
		if (r->tls)
			need_tls_srv = true;
		if (r->mode == LUMEN_PROXY_PASS && r->backend_tls) {
			if (r->tls_insecure) need_insec_cli = true;
			else need_verify_cli = true;
		}
	}
	if ((!need_tls_srv || g_cert_count > 0) && g_fallback_srv_ctx) {
		SSL_CTX_free(g_fallback_srv_ctx);
		g_fallback_srv_ctx = NULL;
	}
	if (!need_verify_cli && g_client_ctx_verify) {
		SSL_CTX_free(g_client_ctx_verify);
		g_client_ctx_verify = NULL;
	} else if (need_verify_cli) {
		(void)ensure_client_ssl_ctx(false);
	}
	if (!need_insec_cli && g_client_ctx_insecure) {
		SSL_CTX_free(g_client_ctx_insecure);
		g_client_ctx_insecure = NULL;
	} else if (need_insec_cli) {
		(void)ensure_client_ssl_ctx(true);
	}

	lumen_clear_bind_status("proxy");

	proxy_listener_t *ln = g_px_listeners;
	g_px_listeners = NULL;
	while (ln) {
		proxy_listener_t *nxt = ln->next;
		ln->tag.dead = true;
		if (ln->fd >= 0) {
			epoll_ctl(epfd, EPOLL_CTL_DEL, ln->fd, NULL);
			close(ln->fd);
		}
		lumen_defer_free(ln, free_px_listener_cb);
		ln = nxt;
	}

	struct {
		uint16_t port;
		lumen_family_t family;
		bool tls;
	} ports[LUMEN_MAX_PROXY_PORTS];
	int pcnt = 0;

	for (int i = 0; i < g_rule_count; i++) {
		const lumen_proxy_rule_t *r = &g_rules[i];
		bool found = false;
		for (int p = 0; p < pcnt; p++) {
			if (ports[p].port == r->listen_port) {
				if (ports[p].family != r->listen_family)
					ports[p].family = LUMEN_FAM_DUAL;
				if (r->tls)
					ports[p].tls = true;
				found = true;
				break;
			}
		}
		if (!found && pcnt < LUMEN_MAX_PROXY_PORTS) {
			ports[pcnt].port = r->listen_port;
			ports[pcnt].family = r->listen_family;
			ports[pcnt].tls = r->tls;
			pcnt++;
		}
	}

	int bound = 0;
	for (int p = 0; p < pcnt; p++) {
		bool v6_fb = false;
		int fd = lumen_bind_listener_ex(ports[p].family, ports[p].port, SOCK_STREAM, &v6_fb);
		if (fd < 0) {
			const char *emsg = strerror(errno);
			lumen_record_bind_status("proxy", "tcp", ports[p].port, false, false, emsg);
			lumen_log("ERR", "proxy: failed to bind %s :%u (%s)",
				ports[p].tls ? "HTTPS" : "HTTP", ports[p].port, emsg);
			continue;
		}
		proxy_listener_t *nl = calloc(1, sizeof(*nl));
		if (!nl) {
			close(fd);
			continue;
		}
		nl->port = ports[p].port;
		nl->family = ports[p].family;
		nl->tls = ports[p].tls;
		nl->fd = fd;
		nl->tag.kind = EV_PROXY_LISTEN;
		nl->tag.owner = nl;

		struct epoll_event ev = { .events = EPOLLIN, .data.ptr = &nl->tag };
		if (epoll_ctl(epfd, EPOLL_CTL_ADD, fd, &ev) == 0) {
			nl->next = g_px_listeners;
			g_px_listeners = nl;
			bound++;
			lumen_record_bind_status("proxy", "tcp", nl->port, true, v6_fb, "");
			if (v6_fb) {
				lumen_log("WARN", "proxy: IPv4 :%u occupied by local service; bound public IPv6 [::]:%u (%s) successfully",
					nl->port, nl->port, nl->tls ? "HTTPS" : "HTTP");
			} else {
				lumen_log("INFO", "proxy: listening %s :%u (family=%d)",
					nl->tls ? "HTTPS" : "HTTP", nl->port, (int)nl->family);
			}
		} else {
			lumen_record_bind_status("proxy", "tcp", nl->port, false, false, "epoll_ctl failed");
			close(fd);
			free(nl);
		}
	}
	return bound;
}

void lumen_proxy_sweep(int epfd, time_t now, int idle_sec)
{
	proxy_conn_t *pc = g_px_conns;
	while (pc) {
		proxy_conn_t *nxt = pc->next;
		if (pc->state == PX_LINGER_DRAIN) {
			if (now - pc->linger_since >= 2)
				proxy_conn_close(epfd, pc);
		} else {
			int lim = (pc->state == PX_STREAMING) ? idle_sec : 25;
			if (now - pc->last_active > lim)
				proxy_conn_close(epfd, pc);
		}
		pc = nxt;
	}
}

void lumen_proxy_shutdown(int epfd)
{
	proxy_conn_t *pc = g_px_conns;
	while (pc) {
		proxy_conn_t *nxt = pc->next;
		proxy_conn_close(epfd, pc);
		pc = nxt;
	}
	lumen_config_t empty;
	memset(&empty, 0, sizeof(empty));
	lumen_proxy_reload(epfd, &empty);
	if (g_fallback_srv_ctx) { SSL_CTX_free(g_fallback_srv_ctx); g_fallback_srv_ctx = NULL; }
	if (g_client_ctx_verify) { SSL_CTX_free(g_client_ctx_verify); g_client_ctx_verify = NULL; }
	if (g_client_ctx_insecure) { SSL_CTX_free(g_client_ctx_insecure); g_client_ctx_insecure = NULL; }
}
