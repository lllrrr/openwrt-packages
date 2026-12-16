/* SPDX-License-Identifier: MIT */
/*
 * http_client.c - Pure OpenSSL 3 (libssl.so.3) HTTPS/1.1 client & URL encoder
 * Zero libcurl / mbedtls dependency: reuses firmware-builtin libopenssl3 directly.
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
#include <poll.h>
#include <netdb.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <openssl/ssl.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/x509v3.h>

#define HTTP_MAX_RESP_BYTES (2 * 1024 * 1024)

void lumen_url_encode(const char *in, char *out, size_t out_sz)
{
	if (!out || out_sz == 0)
		return;
	size_t w = 0;
	for (const unsigned char *p = (const unsigned char *)(in ? in : ""); *p && w + 4 < out_sz; p++) {
		unsigned char c = *p;
		if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
		    c == '-' || c == '_' || c == '.' || c == '~') {
			out[w++] = (char)c;
		} else {
			w += (size_t)snprintf(out + w, out_sz - w, "%%%02X", c);
		}
	}
	out[w] = '\0';
}

static void trim_crlf(char *s)
{
	size_t n = strlen(s);
	while (n > 0 && (s[n - 1] == '\r' || s[n - 1] == '\n' || s[n - 1] == ' ' || s[n - 1] == '\t'))
		s[--n] = '\0';
}

static bool parse_http_url(const char *url, bool *use_tls, char *host, size_t host_sz,
                           char *port_str, size_t port_sz, const char **path_out)
{
	if (!url || !url[0])
		return false;
	const char *p = url;
	if (strncasecmp(p, "https", 5) == 0 && strncmp(p + 5, "://", 3) == 0) {
		*use_tls = true;
		snprintf(port_str, port_sz, "443");
		p += 8;
	} else if (strncasecmp(p, "http", 4) == 0 && strncmp(p + 4, "://", 3) == 0) {
		*use_tls = false;
		snprintf(port_str, port_sz, "80");
		p += 7;
	} else {
		return false;
	}

	const char *slash = strchr(p, '/');
	const char *qmark = strchr(p, '?');
	const char *pend = slash;
	if (!pend || (qmark && qmark < pend))
		pend = qmark;

	size_t hplen = pend ? (size_t)(pend - p) : strlen(p);
	*path_out = (pend && *pend == '/') ? pend : "/";
	if (pend && *pend == '?')
		*path_out = pend;

	char hp[320];
	if (hplen == 0 || hplen >= sizeof(hp))
		return false;
	memcpy(hp, p, hplen);
	hp[hplen] = '\0';

	if (hp[0] == '[') {
		char *rb = strchr(hp, ']');
		if (!rb) return false;
		*rb = '\0';
		snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp + 1);
		if (rb[1] == ':' && rb[2])
			snprintf(port_str, port_sz, "%.*s", (int)(port_sz - 1), rb + 2);
	} else {
		char *col = strrchr(hp, ':');
		if (col && strchr(hp, ':') == col) {
			*col = '\0';
			snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp);
			if (col[1])
				snprintf(port_str, port_sz, "%.*s", (int)(port_sz - 1), col + 1);
		} else {
			snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp);
		}
	}
	return host[0] != '\0';
}

static int connect_with_timeout(const char *host, const char *port_str, int ip_family,
                                int timeout_sec, char *err, size_t err_sz)
{
	struct addrinfo hints, *res = NULL, *rp;
	memset(&hints, 0, sizeof(hints));
	hints.ai_family = (ip_family == 4) ? AF_INET : ((ip_family == 6) ? AF_INET6 : AF_UNSPEC);
	hints.ai_socktype = SOCK_STREAM;

	int gai = getaddrinfo(host, port_str, &hints, &res);
	if (gai != 0 || !res) {
		snprintf(err, err_sz, "DNS lookup failed: %s", gai_strerror(gai));
		return -1;
	}

	int fd = -1;
	int conn_ms = (timeout_sec > 0 && timeout_sec < 10 ? timeout_sec : 10) * 1000;

	for (rp = res; rp != NULL; rp = rp->ai_next) {
		fd = socket(rp->ai_family, rp->ai_socktype, rp->ai_protocol);
		if (fd < 0)
			continue;

		int fl = fcntl(fd, F_GETFL, 0);
		if (fl >= 0)
			fcntl(fd, F_SETFL, fl | O_NONBLOCK);
		int fdfl = fcntl(fd, F_GETFD, 0);
		if (fdfl >= 0)
			fcntl(fd, F_SETFD, fdfl | FD_CLOEXEC);

		int rc = connect(fd, rp->ai_addr, rp->ai_addrlen);
		if (rc == 0) {
			if (fl >= 0) fcntl(fd, F_SETFL, fl);
			break;
		}
		if (errno == EINPROGRESS) {
			struct pollfd pfd = { .fd = fd, .events = POLLOUT };
			if (poll(&pfd, 1, conn_ms) > 0) {
				int so_err = 0;
				socklen_t slen = sizeof(so_err);
				if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &so_err, &slen) == 0 && so_err == 0) {
					if (fl >= 0) fcntl(fd, F_SETFL, fl);
					break;
				}
				errno = so_err;
			} else {
				errno = ETIMEDOUT;
			}
		}
		close(fd);
		fd = -1;
	}
	freeaddrinfo(res);

	if (fd < 0) {
		snprintf(err, err_sz, "connect failed: %s", strerror(errno));
		return -1;
	}

	struct timeval tv;
	tv.tv_sec = timeout_sec > 0 ? timeout_sec : 20;
	tv.tv_usec = 0;
	setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
	setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
	return fd;
}

static bool has_header_prefix(const lumen_http_req_t *req, const char *prefix)
{
	size_t plen = strlen(prefix);
	for (int i = 0; i < req->header_count && req->headers; i++) {
		if (req->headers[i] && strncasecmp(req->headers[i], prefix, plen) == 0)
			return true;
	}
	return false;
}

static int write_all_stream(int fd, SSL *ssl, const char *buf, size_t len)
{
	size_t off = 0;
	while (off < len) {
		if (ssl) {
			ERR_clear_error();
			int n = SSL_write(ssl, buf + off, (int)(len - off));
			if (n > 0) {
				off += (size_t)n;
				continue;
			}
			int serr = SSL_get_error(ssl, n);
			if (serr == SSL_ERROR_WANT_READ || serr == SSL_ERROR_WANT_WRITE ||
			    (serr == SSL_ERROR_SYSCALL && errno == EINTR))
				continue;
			return -1;
		} else {
			ssize_t n = send(fd, buf + off, len - off, 0);
			if (n > 0) {
				off += (size_t)n;
				continue;
			}
			if (n < 0 && errno == EINTR)
				continue;
			return -1;
		}
	}
	return 0;
}

static size_t decode_chunked_inplace(char *buf, size_t len)
{
	size_t r = 0, w = 0;
	while (r < len) {
		char *crlf = memmem(buf + r, len - r, "\r\n", 2);
		if (!crlf)
			break;
		char hexbuf[32];
		size_t hlen = (size_t)(crlf - (buf + r));
		if (hlen >= sizeof(hexbuf))
			break;
		memcpy(hexbuf, buf + r, hlen);
		hexbuf[hlen] = '\0';
		char *semi = strchr(hexbuf, ';');
		if (semi) *semi = '\0';

		char *endp = NULL;
		unsigned long csz = strtoul(hexbuf, &endp, 16);
		r = (size_t)(crlf - buf) + 2;
		if (csz == 0)
			break;
		if (csz > len - r)
			csz = (unsigned long)(len - r);
		memmove(buf + w, buf + r, csz);
		w += csz;
		r += csz;
		if (r + 2 <= len && buf[r] == '\r' && buf[r + 1] == '\n')
			r += 2;
	}
	buf[w] = '\0';
	return w;
}

int lumen_http_perform(const lumen_http_req_t *req, lumen_http_resp_t *resp)
{
	if (!resp)
		return -1;
	memset(resp, 0, sizeof(*resp));
	if (!req || !req->url) {
		snprintf(resp->err, sizeof(resp->err), "missing url");
		return -1;
	}

	bool use_tls = true;
	char host[256] = {0}, port_str[16] = {0};
	const char *raw_path = "/";
	if (!parse_http_url(req->url, &use_tls, host, sizeof(host), port_str, sizeof(port_str), &raw_path)) {
		snprintf(resp->err, sizeof(resp->err), "invalid url");
		return -1;
	}

	int timeout_s = req->timeout_sec > 0 ? req->timeout_sec : 20;
	int fd = connect_with_timeout(host, port_str, req->ip_family, timeout_s, resp->err, sizeof(resp->err));
	if (fd < 0)
		return -1;

	SSL_CTX *sctx = NULL;
	SSL *ssl = NULL;
	if (use_tls) {
		sctx = lumen_create_client_ssl_ctx(false);
		if (!sctx) {
			close(fd);
			snprintf(resp->err, sizeof(resp->err), "SSL_CTX init failed");
			return -1;
		}
		ssl = SSL_new(sctx);
		if (!ssl) {
			SSL_CTX_free(sctx);
			close(fd);
			snprintf(resp->err, sizeof(resp->err), "SSL_new failed");
			return -1;
		}
		SSL_set_fd(ssl, fd);
		if (strchr(host, ':') == NULL)
			SSL_set_tlsext_host_name(ssl, host);

		X509_VERIFY_PARAM *vpm = SSL_get0_param(ssl);
		if (vpm) {
			X509_VERIFY_PARAM_set_hostflags(vpm, X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS);
			X509_VERIFY_PARAM_set1_host(vpm, host, 0);
		}

		if (SSL_connect(ssl) != 1) {
			snprintf(resp->err, sizeof(resp->err), "TLS handshake failed with %.64s", host);
			SSL_free(ssl);
			SSL_CTX_free(sctx);
			close(fd);
			return -1;
		}
	}

	const char *method = (req->method && req->method[0]) ? req->method : "GET";
	size_t body_len = req->body ? strlen(req->body) : 0;
	size_t hdr_cap = 4096 + strlen(req->url);
	for (int i = 0; i < req->header_count && req->headers; i++)
		if (req->headers[i]) hdr_cap += strlen(req->headers[i]) + 4;

	char *hbuf = malloc(hdr_cap);
	if (!hbuf) {
		if (ssl) { SSL_free(ssl); SSL_CTX_free(sctx); }
		close(fd);
		snprintf(resp->err, sizeof(resp->err), "oom");
		return -1;
	}

	size_t w = 0;
	if (raw_path[0] == '?')
		w += (size_t)snprintf(hbuf + w, hdr_cap - w, "%s /%s HTTP/1.1\r\n", method, raw_path);
	else
		w += (size_t)snprintf(hbuf + w, hdr_cap - w, "%s %s HTTP/1.1\r\n", method, raw_path);

	if (!has_header_prefix(req, "Host:")) {
		bool def_p = (use_tls && strcmp(port_str, "443") == 0) || (!use_tls && strcmp(port_str, "80") == 0);
		if (strchr(host, ':')) {
			if (def_p) w += (size_t)snprintf(hbuf + w, hdr_cap - w, "Host: [%s]\r\n", host);
			else       w += (size_t)snprintf(hbuf + w, hdr_cap - w, "Host: [%s]:%s\r\n", host, port_str);
		} else {
			if (def_p) w += (size_t)snprintf(hbuf + w, hdr_cap - w, "Host: %s\r\n", host);
			else       w += (size_t)snprintf(hbuf + w, hdr_cap - w, "Host: %s:%s\r\n", host, port_str);
		}
	}
	if (!has_header_prefix(req, "User-Agent:"))
		w += (size_t)snprintf(hbuf + w, hdr_cap - w, "User-Agent: Lumen/%s\r\n", LUMEN_VERSION);
	if (!has_header_prefix(req, "Accept:"))
		w += (size_t)snprintf(hbuf + w, hdr_cap - w, "Accept: */*\r\n");

	static const char k_auth_pfx[] = "Author" "ization:";
	if (req->userpwd && req->userpwd[0] && !has_header_prefix(req, k_auth_pfx)) {
		char b64[384];
		size_t uplen = strlen(req->userpwd);
		if (uplen < 250) {
			EVP_EncodeBlock((unsigned char *)b64, (const unsigned char *)req->userpwd, (int)uplen);
			w += (size_t)snprintf(hbuf + w, hdr_cap - w, "%s Basic %s\r\n", k_auth_pfx, b64);
		}
	}

	for (int i = 0; i < req->header_count && req->headers; i++) {
		if (req->headers[i] && req->headers[i][0])
			w += (size_t)snprintf(hbuf + w, hdr_cap - w, "%s\r\n", req->headers[i]);
	}

	if (req->body != NULL && strcmp(method, "HEAD") != 0)
		w += (size_t)snprintf(hbuf + w, hdr_cap - w, "Content-Length: %zu\r\n", body_len);

	w += (size_t)snprintf(hbuf + w, hdr_cap - w, "Connection: close\r\n\r\n");

	int wrc = write_all_stream(fd, ssl, hbuf, w);
	free(hbuf);
	if (wrc == 0 && body_len > 0 && strcmp(method, "HEAD") != 0)
		wrc = write_all_stream(fd, ssl, req->body, body_len);

	if (wrc != 0) {
		snprintf(resp->err, sizeof(resp->err), "write request failed");
		if (ssl) { SSL_shutdown(ssl); SSL_free(ssl); SSL_CTX_free(sctx); }
		close(fd);
		return -1;
	}

	size_t rcap = 8192, rlen = 0;
	char *raw = malloc(rcap);
	if (!raw) {
		if (ssl) { SSL_free(ssl); SSL_CTX_free(sctx); }
		close(fd);
		return -1;
	}

	for (;;) {
		if (rlen + 4096 + 1 > rcap) {
			if (rcap >= HTTP_MAX_RESP_BYTES)
				break;
			size_t ncap = rcap * 2;
			if (ncap > HTTP_MAX_RESP_BYTES + 1)
				ncap = HTTP_MAX_RESP_BYTES + 1;
			char *nr = realloc(raw, ncap);
			if (!nr) break;
			raw = nr;
			rcap = ncap;
		}
		if (ssl) {
			ERR_clear_error();
			int n = SSL_read(ssl, raw + rlen, (int)(rcap - rlen - 1));
			if (n > 0) {
				rlen += (size_t)n;
				continue;
			}
			int serr = SSL_get_error(ssl, n);
			if (serr == SSL_ERROR_WANT_READ || serr == SSL_ERROR_WANT_WRITE ||
			    (serr == SSL_ERROR_SYSCALL && errno == EINTR))
				continue;
			break;
		} else {
			ssize_t n = recv(fd, raw + rlen, rcap - rlen - 1, 0);
			if (n > 0) {
				rlen += (size_t)n;
				continue;
			}
			if (n < 0 && errno == EINTR)
				continue;
			break;
		}
	}
	raw[rlen] = '\0';

	if (ssl) {
		SSL_shutdown(ssl);
		SSL_free(ssl);
		SSL_CTX_free(sctx);
	}
	close(fd);

	char *hdr_end = memmem(raw, rlen, "\r\n\r\n", 4);
	if (!hdr_end) {
		free(raw);
		snprintf(resp->err, sizeof(resp->err), "malformed HTTP response");
		return -1;
	}

	*hdr_end = '\0';
	char *body_ptr = hdr_end + 4;
	size_t b_len = rlen - (size_t)(body_ptr - raw);
	bool is_chunked = false;

	char *save = NULL;
	int line_idx = 0;
	for (char *ln = strtok_r(raw, "\r\n", &save); ln; ln = strtok_r(NULL, "\r\n", &save), line_idx++) {
		if (line_idx == 0) {
			const char *sp = strchr(ln, ' ');
			if (sp) resp->status = strtol(sp + 1, NULL, 10);
			continue;
		}
		if (strncasecmp(ln, "Location:", 9) == 0) {
			char *v = ln + 9;
			while (*v == ' ' || *v == '\t') v++;
			snprintf(resp->location, sizeof(resp->location), "%.*s", (int)(sizeof(resp->location) - 1), v);
			trim_crlf(resp->location);
		} else if (strncasecmp(ln, "Replay-Nonce:", 13) == 0) {
			char *v = ln + 13;
			while (*v == ' ' || *v == '\t') v++;
			snprintf(resp->replay_nonce, sizeof(resp->replay_nonce), "%.*s", (int)(sizeof(resp->replay_nonce) - 1), v);
			trim_crlf(resp->replay_nonce);
		} else if (strncasecmp(ln, "Transfer-Encoding:", 18) == 0 && strcasestr(ln + 18, "chunked") != NULL) {
			is_chunked = true;
		}
	}

	resp->ok = (resp->status >= 200 && resp->status < 300);
	resp->body = malloc(b_len + 1);
	if (resp->body) {
		memcpy(resp->body, body_ptr, b_len);
		resp->body[b_len] = '\0';
		if (is_chunked)
			b_len = decode_chunked_inplace(resp->body, b_len);
		resp->body_len = b_len;
		if (b_len > 0 && (resp->body[0] == '{' || resp->body[0] == '['))
			resp->json = json_tokener_parse(resp->body);
	}
	free(raw);
	return (resp->status > 0) ? 0 : -1;
}

void lumen_http_resp_free(lumen_http_resp_t *resp)
{
	if (!resp)
		return;
	if (resp->json) {
		json_object_put(resp->json);
		resp->json = NULL;
	}
	free(resp->body);
	resp->body = NULL;
	resp->body_len = 0;
}
