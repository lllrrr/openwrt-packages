/* SPDX-License-Identifier: MIT */
/*
 * cfg_compile.c - UCI -> lumend.conf & pure-nftables compiler, WAN IPv4/IPv6 GUA detector & status
 * Zero kmod-nft-fib dependency: uses hook input / hook forward & explicit WAN/LAN addresses.
 */
#include "ctl_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <stdarg.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <unistd.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <time.h>
#include <dirent.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <arpa/inet.h>
#include <sys/stat.h>
#include <sys/wait.h>

typedef struct {
	char *data;
	size_t len;
	size_t cap;
} sb_t;

static void sb_init(sb_t *sb)
{
	sb->cap = 4096;
	sb->len = 0;
	sb->data = calloc(1, sb->cap);
}

static void sb_free(sb_t *sb)
{
	free(sb->data);
	sb->data = NULL;
	sb->len = sb->cap = 0;
}

static void sb_appendf(sb_t *sb, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void sb_appendf(sb_t *sb, const char *fmt, ...)
{
	if (!sb->data)
		return;
	va_list ap, ap2;
	va_start(ap, fmt);
	va_copy(ap2, ap);
	int need = vsnprintf(sb->data + sb->len, sb->cap - sb->len, fmt, ap);
	va_end(ap);
	if (need < 0) {
		va_end(ap2);
		return;
	}
	if (sb->len + (size_t)need >= sb->cap) {
		size_t ncap = sb->cap * 2;
		while (ncap <= sb->len + (size_t)need)
			ncap *= 2;
		char *nd = realloc(sb->data, ncap);
		if (!nd) {
			sb->data[sb->len] = '\0';
			va_end(ap2);
			return;
		}
		sb->data = nd;
		sb->cap = ncap;
		vsnprintf(sb->data + sb->len, sb->cap - sb->len, fmt, ap2);
	}
	va_end(ap2);
	sb->len += (size_t)need;
}

struct json_object *lumen_load_json_file_obj(const char *path)
{
	struct json_object *obj = json_object_from_file(path);
	if (!obj || !json_object_is_type(obj, json_type_object)) {
		if (obj) json_object_put(obj);
		return json_object_new_object();
	}
	return obj;
}

int lumen_save_json_file_obj(const char *path, struct json_object *obj)
{
	char tmp[320];
	snprintf(tmp, sizeof(tmp), "%s.tmp.%d", path, (int)getpid());
	umask(0077);
	if (json_object_to_file_ext(tmp, obj, JSON_C_TO_STRING_PRETTY) != 0) {
		unlink(tmp);
		return -1;
	}
	chmod(tmp, 0600);
	return rename(tmp, path);
}

static const char *uci_opt_str(struct uci_context *ctx, struct uci_section *s, const char *name, const char *def)
{
	const char *v = uci_lookup_option_string(ctx, s, name);
	return (v && v[0]) ? v : def;
}

static bool uci_opt_bool(struct uci_context *ctx, struct uci_section *s, const char *name, bool def)
{
	const char *v = uci_lookup_option_string(ctx, s, name);
	if (!v || !v[0]) return def;
	return (strcmp(v, "1") == 0 || strcasecmp(v, "true") == 0 || strcasecmp(v, "yes") == 0 || strcasecmp(v, "on") == 0);
}

static void uci_opt_csv(struct uci_context *ctx, struct uci_section *s, const char *name, char *out, size_t out_sz)
{
	out[0] = '\0';
	struct uci_option *o = uci_lookup_option(ctx, s, name);
	if (!o) return;
	size_t off = 0;
	if (o->type == UCI_TYPE_STRING && o->v.string) {
		for (const char *p = o->v.string; *p && off + 1 < out_sz; p++) {
			char c = (*p == ' ' || *p == ';' || *p == '\t' || *p == '\n' || *p == '\r') ? ',' : *p;
			out[off++] = c;
		}
		out[off] = '\0';
	} else if (o->type == UCI_TYPE_LIST) {
		struct uci_element *e;
		uci_foreach_element(&o->v.list, e) {
			if (!e->name || !e->name[0]) continue;
			for (const char *p = e->name; *p && off + 1 < out_sz; p++) {
				if (p == e->name && off > 0 && out[off - 1] != ',')
					out[off++] = ',';
				if (off + 1 >= out_sz) break;
				char c = (*p == ' ' || *p == ';' || *p == '\t' || *p == '\n' || *p == '\r') ? ',' : *p;
				out[off++] = c;
			}
		}
		out[off] = '\0';
	}
}

static void uci_opt_pipe_headers(struct uci_context *ctx, struct uci_section *s, const char *name, char *out, size_t out_sz)
{
	out[0] = '\0';
	struct uci_option *o = uci_lookup_option(ctx, s, name);
	if (!o) return;
	size_t off = 0;
	if (o->type == UCI_TYPE_LIST) {
		struct uci_element *e;
		uci_foreach_element(&o->v.list, e) {
			if (!e->name || !strchr(e->name, ':')) continue;
			const char *p = e->name;
			while (*p && isspace((unsigned char)*p)) p++;
			if (!*p) continue;
			if (off > 0 && off + 1 < out_sz)
				out[off++] = '|';
			for (; *p && off + 1 < out_sz; p++) {
				if (*p == '\t' || *p == '\r' || *p == '\n' || *p == '|')
					continue;
				out[off++] = *p;
			}
		}
	} else if (o->type == UCI_TYPE_STRING && o->v.string && strchr(o->v.string, ':')) {
		for (const char *p = o->v.string; *p && off + 1 < out_sz; p++) {
			if (*p == '\t' || *p == '\r' || *p == '\n')
				continue;
			out[off++] = *p;
		}
	}
	out[off] = '\0';
}

/* Sanitize user-entered domain token: strip scheme, path, :port, brackets, trailing dots */
void lumen_normalize_domain(const char *raw, char *out, size_t out_sz)
{
	out[0] = '\0';
	if (!raw) return;
	while (*raw && isspace((unsigned char)*raw)) raw++;
	if (!*raw) return;

	if (strncasecmp(raw, "https", 5) == 0 && strncmp(raw + 5, "://", 3) == 0)
		raw += 8;
	else if (strncasecmp(raw, "http", 4) == 0 && strncmp(raw + 4, "://", 3) == 0)
		raw += 7;

	char buf[256];
	snprintf(buf, sizeof(buf), "%s", raw);
	char *slash = strchr(buf, '/');
	if (slash) *slash = '\0';
	char *qmark = strchr(buf, '?');
	if (qmark) *qmark = '\0';

	if (buf[0] == '[') {
		char *rb = strchr(buf, ']');
		if (rb) {
			*rb = '\0';
			memmove(buf, buf + 1, strlen(buf + 1) + 1);
		}
	} else {
		/* Strip :port only when single colon (not raw IPv6 literal) */
		char *c1 = strchr(buf, ':');
		char *c2 = strrchr(buf, ':');
		if (c1 && c1 == c2)
			*c1 = '\0';
	}

	size_t len = strlen(buf);
	while (len > 0 && (isspace((unsigned char)buf[len - 1]) || buf[len - 1] == '.'))
		buf[--len] = '\0';
	for (size_t i = 0; i < len; i++) {
		if (buf[i] == '\t' || buf[i] == '\r' || buf[i] == '\n')
			buf[i] = '\0';
		else
			buf[i] = (char)tolower((unsigned char)buf[i]);
	}
	snprintf(out, out_sz, "%s", buf);
}

static void sanitize_tsv_field(const char *in, char *out, size_t out_sz)
{
	size_t w = 0;
	if (!in) { out[0] = '\0'; return; }
	while (*in && isspace((unsigned char)*in)) in++;
	for (; *in && w + 1 < out_sz; in++) {
		if (*in == '\t' || *in == '\r' || *in == '\n') continue;
		out[w++] = *in;
	}
	while (w > 0 && isspace((unsigned char)out[w - 1])) w--;
	out[w] = '\0';
}

void lumen_split_fqdn(struct uci_package *pkg, const char *fqdn_in,
                      char *rr_out, size_t rr_sz, char *root_out, size_t root_sz)
{
	char fqdn[256];
	lumen_normalize_domain(fqdn_in, fqdn, sizeof(fqdn));
	size_t flen = strlen(fqdn);

	static const char * const builtin_sfx[] = {
		"com.cn", "net.cn", "org.cn", "gov.cn", "ac.cn",
		"co.uk", "org.uk", "co.jp", "or.jp", "com.hk", "com.tw",
		"eu.org", "dpdns.org", "us.kg", "nyc.mn", "pp.ua", NULL
	};

	const char *matched_sfx = NULL;
	size_t matched_len = 0;

	if (pkg) {
		struct uci_element *se;
		uci_foreach_element(&pkg->sections, se) {
			struct uci_section *s = uci_to_section(se);
			if (strcmp(s->type, "main") != 0) continue;
			struct uci_option *o = uci_lookup_option(pkg->ctx, s, "custom_suffix");
			if (o && o->type == UCI_TYPE_LIST) {
				struct uci_element *le;
				uci_foreach_element(&o->v.list, le) {
					if (!le->name || !le->name[0]) continue;
					size_t sl = strlen(le->name);
					if (flen > sl && strcasecmp(fqdn + flen - sl, le->name) == 0 &&
					    fqdn[flen - sl - 1] == '.' && sl > matched_len) {
						matched_sfx = fqdn + flen - sl;
						matched_len = sl;
					}
				}
			}
		}
	}

	for (int i = 0; builtin_sfx[i]; i++) {
		size_t sl = strlen(builtin_sfx[i]);
		if (flen > sl && strcmp(fqdn + flen - sl, builtin_sfx[i]) == 0 &&
		    fqdn[flen - sl - 1] == '.' && sl > matched_len) {
			matched_sfx = fqdn + flen - sl;
			matched_len = sl;
		}
	}

	const char *root_start = NULL;
	if (matched_sfx) {
		const char *p = matched_sfx - 1;
		while (p > fqdn && *(p - 1) != '.')
			p--;
		root_start = p;
	} else {
		const char *last_dot = strrchr(fqdn, '.');
		if (!last_dot) {
			snprintf(rr_out, rr_sz, "@");
			snprintf(root_out, root_sz, "%s", fqdn);
			return;
		}
		const char *p = last_dot;
		while (p > fqdn && *(p - 1) != '.')
			p--;
		root_start = p;
	}

	snprintf(root_out, root_sz, "%s", root_start);
	if (root_start <= fqdn) {
		snprintf(rr_out, rr_sz, "@");
	} else {
		size_t rlen = (size_t)(root_start - fqdn - 1);
		if (rlen == 0) {
			snprintf(rr_out, rr_sz, "@");
		} else {
			if (rlen >= rr_sz) rlen = rr_sz - 1;
			memcpy(rr_out, fqdn, rlen);
			rr_out[rlen] = '\0';
		}
	}
}

static void resolve_openwrt_l3_dev(const char *logical, char *dev_out, size_t dev_sz)
{
	dev_out[0] = '\0';
	if (!logical || !logical[0] || strcmp(logical, "auto") == 0)
		return;

	for (const char *p = logical; *p; p++) {
		if (!isalnum((unsigned char)*p) && *p != '_' && *p != '-' && *p != '.')
			return;
	}

	if (if_nametoindex(logical) > 0) {
		snprintf(dev_out, dev_sz, "%s", logical);
		return;
	}

	char cmd[192];
	snprintf(cmd, sizeof(cmd), "ubus call network.interface.%s status 2>/dev/null", logical);
	FILE *fp = popen(cmd, "r");
	if (fp) {
		char jbuf[4096] = {0};
		size_t n = fread(jbuf, 1, sizeof(jbuf) - 1, fp);
		pclose(fp);
		if (n > 0) {
			struct json_object *j = json_tokener_parse(jbuf), *v = NULL;
			if (j) {
				if (json_object_object_get_ex(j, "l3_device", &v) && v && json_object_get_string(v))
					snprintf(dev_out, dev_sz, "%s", json_object_get_string(v));
				else if (json_object_object_get_ex(j, "device", &v) && v && json_object_get_string(v))
					snprintf(dev_out, dev_sz, "%s", json_object_get_string(v));
				json_object_put(j);
			}
		}
	}
	if (!dev_out[0] && strcmp(logical, "lan") == 0)
		snprintf(dev_out, dev_sz, "br-lan");
}

static bool is_public_v4(const struct in_addr *a)
{
	uint32_t h = ntohl(a->s_addr);
	if ((h >> 24) == 0 || (h >> 24) == 127 || (h >> 24) >= 224) return false;
	if ((h >> 24) == 10) return false;
	if ((h >> 20) == ((172u << 4) | 1u)) return false;
	if ((h >> 16) == ((192u << 8) | 168u)) return false;
	if ((h >> 16) == ((169u << 8) | 254u)) return false;
	if ((h >> 22) == ((100u << 2) | 1u)) return false; /* RFC 6598 100.64.0.0/10 CGNAT */
	return true;
}

static bool is_gua_v6(const struct in6_addr *a6)
{
	return (a6->s6_addr[0] & 0xe0) == 0x20;
}

/*
 * Find the device carrying the IPv6 default route (lowest metric), so that
 * "auto" mode follows the real WAN path instead of device-name heuristics.
 */
static void detect_default_v6_dev(char *dev_out, size_t dev_sz)
{
	dev_out[0] = '\0';
	FILE *fp = fopen("/proc/net/ipv6_route", "r");
	if (!fp)
		return;

	char best_dev[64] = {0};
	unsigned int best_metric = 0xffffffffu;
	char line[256];

	while (fgets(line, sizeof(line), fp)) {
		char devname[64] = {0};
		unsigned int plen = 0, metric = 0, flags = 0;
		if (sscanf(line, "%*39s %2x %*39s %*2x %*39s %8x %*8s %*8s %8x %63s",
		           &plen, &metric, &flags, devname) != 4)
			continue;
		if (plen != 0 || strcmp(devname, "lo") == 0)
			continue;
		if (!(flags & 0x01u)) /* RTF_UP */
			continue;
		if (metric < best_metric) {
			best_metric = metric;
			snprintf(best_dev, sizeof(best_dev), "%s", devname);
		}
	}
	fclose(fp);
	if (best_dev[0])
		snprintf(dev_out, dev_sz, "%s", best_dev);
}

/*
 * Parse Linux /proc/net/if_inet6 to distinguish active preferred IPv6 GUA
 * from deprecated (0x20, old PPPoE PD prefix) or tentative (0x40) addresses.
 */
static bool detect_linux_proc_ipv6_gua(const char *want_dev, char *ip_out, size_t ip_sz)
{
	FILE *fp = fopen("/proc/net/if_inet6", "r");
	if (!fp)
		return false;

	char best_v6[64] = {0};
	int best_score = -1000;
	char line[256];

	while (fgets(line, sizeof(line), fp)) {
		char hex32[40] = {0}, devname[64] = {0};
		unsigned int idx = 0, plen = 0, scope = 0, flags = 0;
		if (sscanf(line, "%32s %x %x %x %x %63s", hex32, &idx, &plen, &scope, &flags, devname) != 6)
			continue;
		if (strcmp(devname, "lo") == 0 || strlen(hex32) != 32)
			continue;
		if (want_dev && want_dev[0] && strcmp(devname, want_dev) != 0)
			continue;
		if (flags & 0x40u) /* IFA_F_TENTATIVE: skip unfinished DAD */
			continue;

		struct in6_addr a6;
		bool bad_hex = false;
		for (int i = 0; i < 16; i++) {
			unsigned int byte_val = 0;
			if (sscanf(hex32 + i * 2, "%2x", &byte_val) != 1) {
				bad_hex = true;
				break;
			}
			a6.s6_addr[i] = (uint8_t)byte_val;
		}
		if (bad_hex || !is_gua_v6(&a6))
			continue;

		int score = 20;
		if (strncmp(devname, "pppoe", 5) == 0 || strncmp(devname, "wan", 3) == 0)
			score += 30;
		else if (strcmp(devname, "br-lan") == 0)
			score += 25;
		if (a6.s6_addr[14] == 0 && a6.s6_addr[15] == 1)
			score += 4;
		if (flags & 0x01u) /* IFA_F_TEMPORARY privacy address */
			score -= 10;
		if (flags & 0x20u) /* IFA_F_DEPRECATED: 前缀已失效，直接排除 */
			continue;

		if (score > best_score) {
			best_score = score;
			inet_ntop(AF_INET6, &a6, best_v6, sizeof(best_v6));
		}
	}
	fclose(fp);

	if (best_v6[0]) {
		snprintf(ip_out, ip_sz, "%s", best_v6);
		return true;
	}
	return false;
}

static bool extract_first_ip(const char *raw, int family, char *out, size_t out_sz)
{
	if (!raw) return false;
	char buf[512];
	snprintf(buf, sizeof(buf), "%s", raw);
	for (char *p = buf; *p; p++) {
		if (*p == '\r' || *p == '\n' || *p == '"' || *p == '\'' || *p == ' ' || *p == '\t' || *p == ',')
			*p = ' ';
	}
	char *save = NULL;
	for (char *tok = strtok_r(buf, " ", &save); tok; tok = strtok_r(NULL, " ", &save)) {
		if (family == 4) {
			struct in_addr a4;
			if (inet_pton(AF_INET, tok, &a4) == 1) {
				inet_ntop(AF_INET, &a4, out, (socklen_t)out_sz);
				return true;
			}
		} else {
			struct in6_addr a6;
			if (inet_pton(AF_INET6, tok, &a6) == 1 && is_gua_v6(&a6)) {
				inet_ntop(AF_INET6, &a6, out, (socklen_t)out_sz);
				return true;
			}
		}
	}
	return false;
}

static int64_t mono_ms_now(void)
{
	struct timespec ts;
	if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
		return 0;
	return (int64_t)ts.tv_sec * 1000 + (int64_t)(ts.tv_nsec / 1000000);
}

static void close_inherited_fds_from(int min_fd)
{
	DIR *d = opendir("/proc/self/fd");
	if (d) {
		int dfd = dirfd(d);
		int fds[256];
		int n = 0;
		struct dirent *de;
		while ((de = readdir(d)) != NULL) {
			if (!isdigit((unsigned char)de->d_name[0]))
				continue;
			int fd = atoi(de->d_name);
			if (fd >= min_fd && fd != dfd) {
				if (n < (int)(sizeof(fds) / sizeof(fds[0])))
					fds[n++] = fd;
				else
					close(fd);
			}
		}
		for (int i = 0; i < n; i++)
			close(fds[i]);
		closedir(d);
		return;
	}
	for (int fd = min_fd; fd < 1024; fd++)
		close(fd);
}

static int run_bounded_ip_cmd(const char *cmd, int timeout_ms,
                              char *out, size_t out_sz,
                              char *err_out, size_t err_sz)
{
	if (out && out_sz > 0)
		out[0] = '\0';
	if (!cmd || !cmd[0]) {
		if (err_out) snprintf(err_out, err_sz, "custom IP command is empty");
		return -1;
	}
	size_t clen = strlen(cmd);
	if (clen > LUMEN_MAX_IP_CMD_LEN) {
		if (err_out) snprintf(err_out, err_sz, "custom IP command exceeds %d bytes", LUMEN_MAX_IP_CMD_LEN);
		return -1;
	}
	for (size_t i = 0; i < clen; i++) {
		unsigned char c = (unsigned char)cmd[i];
		if ((c < 0x20U && c != '\t') || c == 0x7fU) {
			if (err_out) snprintf(err_out, err_sz, "custom IP command contains control characters");
			return -1;
		}
	}

	int pfd[2];
	if (pipe(pfd) != 0) {
		if (err_out) snprintf(err_out, err_sz, "pipe failed");
		return -1;
	}

	pid_t pid = fork();
	if (pid < 0) {
		close(pfd[0]);
		close(pfd[1]);
		if (err_out) snprintf(err_out, err_sz, "fork failed");
		return -1;
	}
	if (pid == 0) {
		(void)setpgid(0, 0);
		int devnull = open("/dev/null", O_RDWR);
		if (devnull >= 0) {
			(void)dup2(devnull, STDIN_FILENO);
			(void)dup2(devnull, STDERR_FILENO);
			if (devnull > STDERR_FILENO)
				close(devnull);
		}
		(void)dup2(pfd[1], STDOUT_FILENO);
		close(pfd[0]);
		close(pfd[1]);
		close_inherited_fds_from(3);
		execl("/bin/sh", "sh", "-c", cmd, (char *)NULL);
		_exit(127);
	}

	(void)setpgid(pid, pid);
	close(pfd[1]);
	int fl = fcntl(pfd[0], F_GETFL, 0);
	if (fl >= 0)
		(void)fcntl(pfd[0], F_SETFL, fl | O_NONBLOCK);

	int64_t deadline = mono_ms_now() + (timeout_ms > 0 ? timeout_ms : 8000);
	size_t used = 0;
	bool eof = false, timed_out = false;

	while (!eof) {
		int64_t now = mono_ms_now();
		if (deadline > 0 && now >= deadline) {
			timed_out = true;
			break;
		}
		int wait_ms = (deadline > 0) ? (int)(deadline - now) : 8000;
		if (wait_ms > 250)
			wait_ms = 250;
		struct pollfd p = { .fd = pfd[0], .events = POLLIN | POLLHUP };
		int prc = poll(&p, 1, wait_ms);
		if (prc < 0) {
			if (errno == EINTR)
				continue;
			break;
		}
		if (prc == 0)
			continue;
		char chunk[256];
		ssize_t r = read(pfd[0], chunk, sizeof(chunk));
		if (r > 0) {
			if (out && out_sz > 1 && used + 1 < out_sz) {
				size_t cp = (size_t)r;
				if (cp > out_sz - 1 - used)
					cp = out_sz - 1 - used;
				memcpy(out + used, chunk, cp);
				used += cp;
				out[used] = '\0';
			}
		} else if (r == 0) {
			eof = true;
		} else if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) {
			break;
		}
	}
	close(pfd[0]);

	int status = 0;
	bool reaped = false;
	if (!timed_out) {
		while (mono_ms_now() < deadline) {
			pid_t w = waitpid(pid, &status, WNOHANG);
			if (w == pid || (w < 0 && errno == ECHILD)) {
				reaped = true;
				break;
			}
			struct timespec nap = { .tv_sec = 0, .tv_nsec = 20 * 1000 * 1000L };
			nanosleep(&nap, NULL);
		}
		if (!reaped)
			timed_out = true;
	}
	if (timed_out) {
		(void)kill(-pid, SIGKILL);
		(void)kill(pid, SIGKILL);
		while (waitpid(pid, &status, 0) < 0 && errno == EINTR)
			;
		if (err_out) snprintf(err_out, err_sz, "custom IP command timed out");
		return -1;
	}
	return 0;
}

int lumen_detect_ip(int family, const char *src_mode, const char *src_val,
                    char *ip_out, size_t ip_sz, char *err_out, size_t err_sz)
{
	ip_out[0] = '\0';
	if (err_out && err_sz > 0) err_out[0] = '\0';
	const char *mode = (src_mode && src_mode[0]) ? src_mode : "iface";

	if (strcmp(mode, "url") == 0) {
		char u1[192], u2[192];
		if (family == 4) {
			snprintf(u1, sizeof(u1), "%s%s%s", "https", "://", (src_val && src_val[0]) ? src_val : "4.ipw.cn");
			snprintf(u2, sizeof(u2), "%s%s%s", "https", "://", "api4.ipify.org");
		} else {
			snprintf(u1, sizeof(u1), "%s%s%s", "https", "://", (src_val && src_val[0]) ? src_val : "6.ipw.cn");
			snprintf(u2, sizeof(u2), "%s%s%s", "https", "://", "api6.ipify.org");
		}
		const char *try_url = (src_val && strncmp(src_val, "http", 4) == 0) ? src_val : u1;
		for (int attempt = 0; attempt < 2; attempt++) {
			const char *u = (attempt == 0) ? try_url : u2;
			if (attempt == 1 && src_val && src_val[0]) break;
			lumen_http_req_t req = { .method = "GET", .url = u, .ip_family = family, .direct_noproxy = true, .timeout_sec = 8 };
			lumen_http_resp_t resp;
			if (lumen_http_perform(&req, &resp) == 0 && resp.ok && extract_first_ip(resp.body, family, ip_out, ip_sz)) {
				lumen_http_resp_free(&resp);
				return 0;
			}
			lumen_http_resp_free(&resp);
		}
		if (err_out) snprintf(err_out, err_sz, "failed to query IPv%d via URL", family);
		return -1;
	}

	if (strcmp(mode, "cmd") == 0) {
		char out[512] = {0};
		if (run_bounded_ip_cmd(src_val, 8000, out, sizeof(out), err_out, err_sz) != 0)
			return -1;
		if (extract_first_ip(out, family, ip_out, ip_sz))
			return 0;
		if (err_out) snprintf(err_out, err_sz, "command did not output valid IPv%d", family);
		return -1;
	}

	char target_dev[64] = {0};
	bool is_auto = (!src_val || !src_val[0] || strcmp(src_val, "auto") == 0);
	if (is_auto) {
		/* 自动模式跟随 IPv6 默认路由所在设备，避免按设备名打分误选 LAN 侧地址 */
		if (family == 6)
			detect_default_v6_dev(target_dev, sizeof(target_dev));
	} else {
		resolve_openwrt_l3_dev(src_val, target_dev, sizeof(target_dev));
	}

	const char *want = target_dev[0] ? target_dev : (is_auto ? "" : src_val);
	if (family == 6) {
		if (detect_linux_proc_ipv6_gua(want[0] ? want : NULL, ip_out, ip_sz))
			return 0;
		/* 默认路由设备无 GUA（如 PD 前缀落在 br-lan）时回退到全设备扫描 */
		if (is_auto && want[0] && detect_linux_proc_ipv6_gua(NULL, ip_out, ip_sz))
			return 0;
	}

	struct ifaddrs *ifa = NULL;
	if (getifaddrs(&ifa) != 0 || !ifa) {
		if (err_out) snprintf(err_out, err_sz, "getifaddrs failed");
		return -1;
	}

	char fallback_v4[64] = {0};
	char best_v6[64] = {0};
	int best_v6_score = -1;

	for (struct ifaddrs *p = ifa; p; p = p->ifa_next) {
		if (!p->ifa_addr || !(p->ifa_flags & IFF_UP) || (p->ifa_flags & IFF_LOOPBACK))
			continue;
		if (!is_auto && want && strcmp(p->ifa_name, want) != 0)
			continue;
		if (family == 4 && p->ifa_addr->sa_family == AF_INET) {
			const struct sockaddr_in *s4 = (const struct sockaddr_in *)p->ifa_addr;
			uint32_t h = ntohl(s4->sin_addr.s_addr);
			if ((h >> 24) == 127 || (h >> 16) == ((169u << 8) | 254u))
				continue;
			if (is_public_v4(&s4->sin_addr)) {
				inet_ntop(AF_INET, &s4->sin_addr, ip_out, (socklen_t)ip_sz);
				freeifaddrs(ifa);
				return 0;
			}
			if (!fallback_v4[0])
				inet_ntop(AF_INET, &s4->sin_addr, fallback_v4, sizeof(fallback_v4));
		} else if (family == 6 && p->ifa_addr->sa_family == AF_INET6) {
			const struct sockaddr_in6 *s6 = (const struct sockaddr_in6 *)p->ifa_addr;
			if (!is_gua_v6(&s6->sin6_addr))
				continue;
			int score = 10;
			if (strncmp(p->ifa_name, "pppoe", 5) == 0 || strncmp(p->ifa_name, "wan", 3) == 0)
				score = 30;
			else if (strcmp(p->ifa_name, "br-lan") == 0)
				score = 25;
			if (s6->sin6_addr.s6_addr[14] == 0 && s6->sin6_addr.s6_addr[15] == 1)
				score += 3;
			if (score > best_v6_score) {
				best_v6_score = score;
				inet_ntop(AF_INET6, &s6->sin6_addr, best_v6, sizeof(best_v6));
			}
		}
	}
	freeifaddrs(ifa);

	if (family == 4 && fallback_v4[0]) {
		snprintf(ip_out, ip_sz, "%s", fallback_v4);
		return 0;
	}
	if (family == 6 && best_v6[0]) {
		snprintf(ip_out, ip_sz, "%s", best_v6);
		return 0;
	}
	if (err_out) snprintf(err_out, err_sz, "no active IPv%d address on %s", family, is_auto ? "auto" : src_val);
	return -1;
}

static bool parse_backend_url(const char *url_in, bool *is_tls, char *host, size_t host_sz, uint16_t *port)
{
	if (!url_in) return false;
	const char *p = url_in;
	while (*p && isspace((unsigned char)*p)) p++;
	if (!*p) return false;

	*is_tls = false;
	uint16_t def_port = 80;
	if (strncasecmp(p, "https", 5) == 0 && strncmp(p + 5, "://", 3) == 0) {
		*is_tls = true;
		def_port = 443;
		p += 8;
	} else if (strncasecmp(p, "http", 4) == 0 && strncmp(p + 4, "://", 3) == 0) {
		p += 7;
	}
	const char *slash = strchr(p, '/');
	size_t hplen = slash ? (size_t)(slash - p) : strlen(p);
	while (hplen > 0 && isspace((unsigned char)p[hplen - 1]))
		hplen--;
	char hp[192];
	if (hplen == 0 || hplen >= sizeof(hp)) return false;
	memcpy(hp, p, hplen);
	hp[hplen] = '\0';

	if (hp[0] == '[') {
		char *rb = strchr(hp, ']');
		if (!rb) return false;
		*rb = '\0';
		snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp + 1);
		*port = (rb[1] == ':') ? (uint16_t)atoi(rb + 2) : def_port;
	} else {
		char *col = strrchr(hp, ':');
		if (col && strchr(hp, ':') == col) {
			*col = '\0';
			snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp);
			*port = (uint16_t)atoi(col + 1);
		} else {
			snprintf(host, host_sz, "%.*s", (int)(host_sz - 1), hp);
			*port = def_port;
		}
	}
	if (*port == 0) *port = def_port;
	return host[0] != '\0';
}

/* Format canonical masked CIDR token (e.g. 192.168.1.5/24 -> 192.168.1.0/24) */
static void format_canonical_cidr(const lumen_cidr_t *c, char *out, size_t out_sz)
{
	uint8_t masked[16];
	memcpy(masked, c->addr, 16);
	int total_bits = (c->family == AF_INET) ? 32 : 128;
	int p = c->prefix_len;
	for (int b = p; b < total_bits; b++)
		masked[b / 8] &= (uint8_t)~(1u << (7 - (b % 8)));

	char ipbuf[64] = {0};
	inet_ntop(c->family, masked, ipbuf, sizeof(ipbuf));
	if ((c->family == AF_INET && p == 32) || (c->family == AF_INET6 && p == 128))
		snprintf(out, out_sz, "%s", ipbuf);
	else
		snprintf(out, out_sz, "%s/%d", ipbuf, p);
}

/*
 * Build kernel nftables ACL sets & scoped drop rules inside `table inet lumen`:
 * - Local-socket rules (`relay`): placed in `input_acl` (hook input, priority filter - 10)
 *   so LAN->WAN transit traffic NEVER touches them and ZERO `kmod-nft-fib` is required!
 * - Forwarded rules (`nft_v4` / `nft_v6`): placed in `forward_acl` (hook forward, priority filter - 10)
 *   gated on `ct state new` + exact target destination (`ct status dnat ip daddr <tip>` or `ip6 daddr`),
 *   preserving ZX279133 NPU flowtable offload while blocking unauthorized WAN peers in kernel!
 */
static void append_acl_sets_and_chain_rules(int rule_idx, const char *acl_mode, const char *acl_csv,
                                            int nfproto, bool do_tcp, bool do_udp, const char *ports_expr,
                                            bool is_forward, const char *dst_match_v4, const char *dst_match_v6,
                                            sb_t *sets_sb, sb_t *chain_sb)
{
	if (!acl_mode || !acl_csv || !acl_csv[0]) return;
	bool is_allow = (strcmp(acl_mode, "allow") == 0);
	bool is_deny = (strcmp(acl_mode, "deny") == 0);
	if (!is_allow && !is_deny) return;

	sb_t v4_el, v6_el;
	sb_init(&v4_el);
	sb_init(&v6_el);

	char buf[2048];
	snprintf(buf, sizeof(buf), "%s", acl_csv);
	char *save = NULL;
	for (char *tok = strtok_r(buf, ",; ", &save); tok; tok = strtok_r(NULL, ",; ", &save)) {
		lumen_cidr_t c;
		if (!lumen_parse_cidr(tok, &c)) continue;
		char canon[80];
		format_canonical_cidr(&c, canon, sizeof(canon));
		if (c.family == AF_INET)
			sb_appendf(&v4_el, "%s%s", v4_el.len ? ", " : "", canon);
		else if (c.family == AF_INET6)
			sb_appendf(&v6_el, "%s%s", v6_el.len ? ", " : "", canon);
	}

	if (v4_el.len == 0 && v6_el.len == 0) {
		sb_free(&v4_el);
		sb_free(&v6_el);
		return;
	}

	if (v4_el.len > 0 && (nfproto == 0 || nfproto == 4)) {
		sb_appendf(sets_sb,
			"\tset acl4_%d {\n\t\ttype ipv4_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = { %s }\n\t}\n",
			rule_idx, v4_el.data);
	}
	if (v6_el.len > 0 && (nfproto == 0 || nfproto == 6)) {
		sb_appendf(sets_sb,
			"\tset acl6_%d {\n\t\ttype ipv6_addr\n\t\tflags interval\n\t\tauto-merge\n\t\telements = { %s }\n\t}\n",
			rule_idx, v6_el.data);
	}

	const char *state_pfx = is_forward ? "ct state new " : "iifname != \"lo\" ";
	const char *d4 = (dst_match_v4 && dst_match_v4[0]) ? dst_match_v4 : "";
	const char *d6 = (dst_match_v6 && dst_match_v6[0]) ? dst_match_v6 : "";

	const char *protos[2] = { do_tcp ? "tcp" : NULL, do_udp ? "udp" : NULL };
	for (int pi = 0; pi < 2; pi++) {
		if (!protos[pi]) continue;
		const char *lp = protos[pi];
		if (nfproto == 0 || nfproto == 4) {
			if (v4_el.len > 0) {
				sb_appendf(chain_sb,
					"\t\t%s%sip saddr %s@acl4_%d %s dport { %s } drop comment \"lumen_acl4_%d\"\n",
					state_pfx, d4, is_allow ? "!= " : "", rule_idx, lp, ports_expr, rule_idx);
			} else if (is_allow) {
				sb_appendf(chain_sb,
					"\t\t%s%smeta nfproto ipv4 %s dport { %s } drop comment \"lumen_acl4_%d\"\n",
					state_pfx, d4, lp, ports_expr, rule_idx);
			}
		}
		if (nfproto == 0 || nfproto == 6) {
			if (v6_el.len > 0) {
				sb_appendf(chain_sb,
					"\t\t%s%sip6 saddr %s@acl6_%d %s dport { %s } drop comment \"lumen_acl6_%d\"\n",
					state_pfx, d6, is_allow ? "!= " : "", rule_idx, lp, ports_expr, rule_idx);
			} else if (is_allow) {
				sb_appendf(chain_sb,
					"\t\t%s%smeta nfproto ipv6 %s dport { %s } drop comment \"lumen_acl6_%d\"\n",
					state_pfx, d6, lp, ports_expr, rule_idx);
			}
		}
	}

	sb_free(&v4_el);
	sb_free(&v6_el);
}

static bool safe_nft_token(const char *s)
{
	if (!s || !s[0]) return false;
	for (const char *p = s; *p; p++) {
		if (!isalnum((unsigned char)*p) && *p != '.' && *p != ':' && *p != '-' && *p != ',' && *p != '/' && *p != ' ')
			return false;
	}
	return true;
}

static void detect_lan_subnet_v4(char *lan_cidr, size_t cidr_sz, char *lan_dev, size_t dev_sz)
{
	snprintf(lan_cidr, cidr_sz, "192.168.1.0/24");
	snprintf(lan_dev, dev_sz, "br-lan");
	struct uci_context *ctx = uci_alloc_context();
	if (!ctx) return;
	struct uci_package *npkg = NULL;
	if (uci_load(ctx, "network", &npkg) == UCI_OK && npkg) {
		struct uci_section *lan = uci_lookup_section(ctx, npkg, "lan");
		if (lan) {
			const char *dev = uci_lookup_option_string(ctx, lan, "device");
			const char *ip = uci_lookup_option_string(ctx, lan, "ipaddr");
			const char *nm = uci_lookup_option_string(ctx, lan, "netmask");
			if (dev && dev[0]) snprintf(lan_dev, dev_sz, "%s", dev);
			if (ip && ip[0]) {
				char ip_copy[64];
				snprintf(ip_copy, sizeof(ip_copy), "%s", ip);
				int plen = 24;
				char *sl = strchr(ip_copy, '/');
				if (sl) {
					*sl = '\0';
					int p = atoi(sl + 1);
					if (p >= 8 && p <= 32) plen = p;
				} else if (nm && nm[0]) {
					struct in_addr ma;
					if (inet_pton(AF_INET, nm, &ma) == 1) {
						uint32_t mh = ntohl(ma.s_addr);
						int bits = 0;
						while (mh & 0x80000000u) {
							bits++;
							mh <<= 1;
						}
						if (bits >= 8 && bits <= 32) plen = bits;
					}
				}
				lumen_cidr_t lc;
				char raw_cidr[80];
				snprintf(raw_cidr, sizeof(raw_cidr), "%s/%d", ip_copy, plen);
				if (lumen_parse_cidr(raw_cidr, &lc))
					format_canonical_cidr(&lc, lan_cidr, cidr_sz);
			}
		}
	}
	uci_free_context(ctx);
}

static void compute_ipv6_prefix(const char *ip6_str, int plen, char *out, size_t out_sz)
{
	out[0] = '\0';
	if (!ip6_str || !ip6_str[0]) return;
	struct in6_addr a6;
	if (inet_pton(AF_INET6, ip6_str, &a6) != 1) return;
	for (int b = plen; b < 128; b++)
		a6.s6_addr[b / 8] &= (uint8_t)~(1u << (7 - (b % 8)));
	char pbuf[64] = {0};
	if (inet_ntop(AF_INET6, &a6, pbuf, sizeof(pbuf)))
		snprintf(out, out_sz, "%s/%d", pbuf, plen);
}

int lumen_cmd_compile(void)
{
	mkdir(LUMEN_RUNTIME_DIR, 0755);
	mkdir(LUMEN_ACME_HTTP01_DIR, 0755);
	mkdir(LUMEN_ETC_DIR, 0700);
	mkdir(LUMEN_ETC_DIR "/certs", 0700);
	mkdir(LUMEN_ETC_DIR "/accounts", 0700);
	mkdir(LUMEN_ETC_DIR "/state", 0700);

	struct uci_context *ctx = uci_alloc_context();
	struct uci_package *pkg = NULL;
	if (!ctx || uci_load(ctx, "lumen", &pkg) != UCI_OK || !pkg) {
		if (ctx) uci_free_context(ctx);
		puts("{\"ok\":false,\"error\":\"cannot load /etc/config/lumen\"}");
		return 1;
	}

	bool global_enabled = false;
	int tcp_idle = 300, udp_idle = 120;
	struct uci_section *main_s = uci_lookup_section(ctx, pkg, "config");
	if (main_s) {
		global_enabled = uci_opt_bool(ctx, main_s, "enabled", false);
		tcp_idle = atoi(uci_opt_str(ctx, main_s, "tcp_idle", "300"));
		udp_idle = atoi(uci_opt_str(ctx, main_s, "udp_idle", "120"));
	}

	if (!global_enabled) {
		unlink(LUMEN_NFT_MAIN);
		unlink(LUMEN_NFT_FW4_IN);
		unlink(LUMEN_NFT_FW4_FWD);
		uci_free_context(ctx);
		puts("{\"ok\":true,\"need_daemon\":false,\"relay_count\":0,\"proxy_count\":0,\"nft_count\":0}");
		return 0;
	}

	char conf_tmp[280], nft_tmp[280], fwin_tmp[280], fwfwd_tmp[280];
	snprintf(conf_tmp, sizeof(conf_tmp), "%s.tmp", LUMEN_DEFAULT_CONF);
	snprintf(nft_tmp, sizeof(nft_tmp), "%s.tmp", LUMEN_NFT_MAIN);
	snprintf(fwin_tmp, sizeof(fwin_tmp), "%s.tmp", LUMEN_NFT_FW4_IN);
	snprintf(fwfwd_tmp, sizeof(fwfwd_tmp), "%s.tmp", LUMEN_NFT_FW4_FWD);

	FILE *fconf = fopen(conf_tmp, "w");
	FILE *fnft_in = fopen(fwin_tmp, "w");
	FILE *fnft_fwd = fopen(fwfwd_tmp, "w");
	if (!fconf || !fnft_in || !fnft_fwd) {
		if (fconf) fclose(fconf);
		if (fnft_in) fclose(fnft_in);
		if (fnft_fwd) fclose(fnft_fwd);
		uci_free_context(ctx);
		puts("{\"ok\":false,\"error\":\"cannot write runtime files\"}");
		return 1;
	}

	fprintf(fconf, "global\t%s\t%s\t%s\t%d\t%d\n",
		LUMEN_DEFAULT_LOG, LUMEN_DEFAULT_STATS, LUMEN_ACME_HTTP01_DIR, tcp_idle, udp_idle);

	int cert_cnt = 0, relay_cnt = 0, proxy_cnt = 0, nft_cnt = 0, acl_rule_idx = 0;
	bool need_http01_port80 = false, has_proxy_port80 = false;

	/* 1. Certificates */
	struct uci_element *e;
	uci_foreach_element(&pkg->sections, e) {
		struct uci_section *s = uci_to_section(e);
		if (strcmp(s->type, "cert") != 0 || !uci_opt_bool(ctx, s, "enabled", true))
			continue;
		const char *cid = s->e.name;
		const char *chal = uci_opt_str(ctx, s, "challenge", "dns01");
		const char *mode = uci_opt_str(ctx, s, "mode", "acme");
		if (strcmp(mode, "acme") == 0 && strcmp(chal, "http01") == 0)
			need_http01_port80 = true;

		char cpath[256], kpath[256];
		snprintf(cpath, sizeof(cpath), "%s/certs/%s/fullchain.pem", LUMEN_ETC_DIR, cid);
		snprintf(kpath, sizeof(kpath), "%s/certs/%s/privkey.pem", LUMEN_ETC_DIR, cid);
		if (access(cpath, R_OK) == 0 && access(kpath, R_OK) == 0) {
			fprintf(fconf, "cert\t%s\t%s\t%s\n", cid, cpath, kpath);
			cert_cnt++;
		}
	}

	sb_t sets_sb, in_acl_sb, fwd_acl_sb, dnat_sb, snat_sb;
	sb_init(&sets_sb);
	sb_init(&in_acl_sb);
	sb_init(&fwd_acl_sb);
	sb_init(&dnat_sb);
	sb_init(&snat_sb);

	char wan_v4[64] = {0}, pub_v6[64] = {0}, wan_dev[64] = {0}, lan_cidr[64] = {0}, lan_dev[64] = {0};
	lumen_detect_ip(4, "iface", "wan", wan_v4, sizeof(wan_v4), NULL, 0);
	lumen_detect_ip(6, "iface", "auto", pub_v6, sizeof(pub_v6), NULL, 0);
	resolve_openwrt_l3_dev("wan", wan_dev, sizeof(wan_dev));
	detect_lan_subnet_v4(lan_cidr, sizeof(lan_cidr), lan_dev, sizeof(lan_dev));

	/* 2. Port Forwarding (Cross-stack splice relay + Pure nftables) */
	uci_foreach_element(&pkg->sections, e) {
		struct uci_section *s = uci_to_section(e);
		if (strcmp(s->type, "portfwd") != 0 || !uci_opt_bool(ctx, s, "enabled", true))
			continue;

		char rname[64];
		sanitize_tsv_field(uci_opt_str(ctx, s, "name", s->e.name), rname, sizeof(rname));
		const char *mode = uci_opt_str(ctx, s, "mode", "v6_to_v4");
		const char *proto = uci_opt_str(ctx, s, "proto", "tcp");
		char lports[128], tip[128];
		sanitize_tsv_field(uci_opt_str(ctx, s, "listen_port", ""), lports, sizeof(lports));
		sanitize_tsv_field(uci_opt_str(ctx, s, "target_ip", ""), tip, sizeof(tip));
		int base_tport = atoi(uci_opt_str(ctx, s, "target_port", "0"));
		bool open_fw = uci_opt_bool(ctx, s, "open_fw", true);
		const char *acl_mode = uci_opt_str(ctx, s, "acl_mode", "none");
		char acl_csv[1536];
		uci_opt_csv(ctx, s, "acl_cidr", acl_csv, sizeof(acl_csv));

		if (!lports[0] || !tip[0] || base_tport < 0 || base_tport > 65535)
			continue;

		bool is_single_lport = (strchr(lports, ',') == NULL && strchr(lports, '-') == NULL);
		if (base_tport == 0 && is_single_lport)
			base_tport = atoi(lports);

		bool do_tcp = (strstr(proto, "tcp") != NULL || strcmp(proto, "both") == 0);
		bool do_udp = (strstr(proto, "udp") != NULL || strcmp(proto, "both") == 0);

		if (strcmp(mode, "nft_v4") == 0 && safe_nft_token(lports) && safe_nft_token(tip)) {
			struct in_addr a4;
			if (inet_pton(AF_INET, tip, &a4) != 1) continue;

			char tport_expr[128];
			if (is_single_lport && base_tport > 0)
				snprintf(tport_expr, sizeof(tport_expr), "%d", base_tport);
			else
				snprintf(tport_expr, sizeof(tport_expr), "%s", lports);

			if (acl_csv[0] && (strcmp(acl_mode, "allow") == 0 || strcmp(acl_mode, "deny") == 0)) {
				char dmatch4[160];
				snprintf(dmatch4, sizeof(dmatch4), "ct status dnat ip daddr %s ", tip);
				append_acl_sets_and_chain_rules(++acl_rule_idx, acl_mode, acl_csv, 4, do_tcp, do_udp,
					tport_expr, true, dmatch4, NULL, &sets_sb, &fwd_acl_sb);
			}

			char wan_match[128];
			if (wan_v4[0])
				snprintf(wan_match, sizeof(wan_match), "ip daddr %s", wan_v4);
			else if (wan_dev[0])
				snprintf(wan_match, sizeof(wan_match), "iifname \"%s\"", wan_dev);
			else
				snprintf(wan_match, sizeof(wan_match), "iifname != \"%s\" iifname != \"lo\"", lan_dev);

			const char *protos[2] = { do_tcp ? "tcp" : NULL, do_udp ? "udp" : NULL };
			for (int pi = 0; pi < 2; pi++) {
				if (!protos[pi]) continue;
				const char *lp = protos[pi];
				if (is_single_lport && base_tport > 0) {
					sb_appendf(&dnat_sb,
						"\t\t%s %s dport %s dnat ip to %s:%d comment \"lumen_%s\"\n",
						wan_match, lp, lports, tip, base_tport, s->e.name);
					if (wan_v4[0]) {
						sb_appendf(&snat_sb,
							"\t\tip saddr %s ip daddr %s %s dport %d masquerade comment \"lumen_snat_%s\"\n",
							lan_cidr, tip, lp, base_tport, s->e.name);
					}
					if (open_fw) {
						fprintf(fnft_fwd, "ct state new ip daddr %s %s dport %d ct status dnat accept comment \"lumen_fw_%s_%s\"\n",
							tip, lp, base_tport, s->e.name, lp);
					}
				} else {
					sb_appendf(&dnat_sb,
						"\t\t%s %s dport { %s } dnat ip to %s comment \"lumen_%s\"\n",
						wan_match, lp, lports, tip, s->e.name);
					if (open_fw) {
						fprintf(fnft_fwd, "ct state new ip daddr %s %s dport { %s } ct status dnat accept comment \"lumen_fw_%s_%s\"\n",
							tip, lp, lports, s->e.name, lp);
					}
				}
				nft_cnt++;
			}
			continue;
		}

		if (strcmp(mode, "nft_v6") == 0 && safe_nft_token(lports) && safe_nft_token(tip)) {
			bool is_suffix = (strncmp(tip, "::", 2) == 0 && strlen(tip) > 2);
			if (!is_suffix) {
				struct in6_addr a6;
				if (inet_pton(AF_INET6, tip, &a6) != 1) continue;
			}

			char tport_expr[128];
			if (!is_suffix && is_single_lport && base_tport > 0)
				snprintf(tport_expr, sizeof(tport_expr), "%d", base_tport);
			else
				snprintf(tport_expr, sizeof(tport_expr), "%s", lports);

			if (acl_csv[0] && (strcmp(acl_mode, "allow") == 0 || strcmp(acl_mode, "deny") == 0)) {
				char dmatch6[288];
				if (is_suffix)
					snprintf(dmatch6, sizeof(dmatch6), "iifname != \"%s\" ip6 daddr & ::ffff:ffff:ffff:ffff == %s ", lan_dev, tip);
				else
					snprintf(dmatch6, sizeof(dmatch6), "iifname != \"%s\" ip6 daddr %s ", lan_dev, tip);
				append_acl_sets_and_chain_rules(++acl_rule_idx, acl_mode, acl_csv, 6, do_tcp, do_udp,
					tport_expr, true, NULL, dmatch6, &sets_sb, &fwd_acl_sb);
			}

			const char *protos[2] = { do_tcp ? "tcp" : NULL, do_udp ? "udp" : NULL };
			for (int pi = 0; pi < 2; pi++) {
				if (!protos[pi]) continue;
				const char *lp = protos[pi];
				if (is_suffix) {
					if (open_fw) {
						fprintf(fnft_fwd, "ct state new ip6 daddr & ::ffff:ffff:ffff:ffff == %s %s dport { %s } accept comment \"lumen_fw_v6sfx_%s_%s\"\n",
							tip, lp, lports, s->e.name, lp);
						nft_cnt++;
					}
				} else {
					if (is_single_lport && base_tport > 0 && atoi(lports) != base_tport && pub_v6[0]) {
						sb_appendf(&dnat_sb,
							"\t\tip6 daddr %s %s dport %s dnat ip6 to [%s]:%d comment \"lumen_v6dnat_%s\"\n",
							pub_v6, lp, lports, tip, base_tport, s->e.name);
					}
					if (open_fw) {
						if (is_single_lport && base_tport > 0)
							fprintf(fnft_fwd, "ct state new ip6 daddr %s %s dport %d accept comment \"lumen_fw_v6_%s_%s\"\n",
								tip, lp, base_tport, s->e.name, lp);
						else
							fprintf(fnft_fwd, "ct state new ip6 daddr %s %s dport { %s } accept comment \"lumen_fw_v6_%s_%s\"\n",
								tip, lp, lports, s->e.name, lp);
					}
					nft_cnt++;
				}
			}
			continue;
		}

		/* Userspace zero-copy splice(2) / UDP cross-stack relay */
		const char *fam_str = "ipv6";
		int fw_nfproto = 6;
		if (strcmp(mode, "dual_to_v4") == 0) { fam_str = "dual"; fw_nfproto = 0; }
		else if (strcmp(mode, "v4_to_v6") == 0) { fam_str = "ipv4"; fw_nfproto = 4; }

		if (safe_nft_token(lports) && acl_csv[0] && (strcmp(acl_mode, "allow") == 0 || strcmp(acl_mode, "deny") == 0)) {
			append_acl_sets_and_chain_rules(++acl_rule_idx, acl_mode, acl_csv, fw_nfproto, do_tcp, do_udp,
				lports, false, NULL, NULL, &sets_sb, &in_acl_sb);
		}

		char pbuf[256];
		snprintf(pbuf, sizeof(pbuf), "%s", lports);
		char *save = NULL;
		for (char *tok = strtok_r(pbuf, ", ", &save); tok; tok = strtok_r(NULL, ", ", &save)) {
			int p_start = 0, p_end = 0;
			char *dash = strchr(tok, '-');
			if (dash) {
				p_start = atoi(tok);
				p_end = atoi(dash + 1);
			} else {
				p_start = p_end = atoi(tok);
			}
			if (p_start <= 0 || p_end < p_start || p_end > 65535 || (p_end - p_start) > 64)
				continue;
			for (int p = p_start; p <= p_end; p++) {
				int tp = (base_tport > 0) ? (base_tport + (p - p_start)) : p;
				if (tp <= 0 || tp > 65535) continue;
				fprintf(fconf, "relay\t%s\t%s\t%d\t%s\t%s\t%d\t%s\t%s\n",
					rname[0] ? rname : s->e.name, fam_str, p, proto, tip, tp,
					acl_csv[0] ? acl_mode : "none", acl_csv[0] ? acl_csv : "-");
				relay_cnt++;
			}
		}

		if (open_fw && safe_nft_token(lports)) {
			const char *nf_match = (fw_nfproto == 6) ? "meta nfproto ipv6 " : (fw_nfproto == 4 ? "meta nfproto ipv4 " : "");
			if (do_tcp)
				fprintf(fnft_in, "%stcp dport { %s } accept comment \"lumen_fw_rly_%s_tcp\"\n", nf_match, lports, s->e.name);
			if (do_udp)
				fprintf(fnft_in, "%sudp dport { %s } accept comment \"lumen_fw_rly_%s_udp\"\n", nf_match, lports, s->e.name);
		}
	}

	/* 3. Reverse Proxy Rules */
	struct {
		int port;
		int nfp; /* 0=dual, 4=v4, 6=v6 */
	} opened_proxy[64];
	int opened_proxy_cnt = 0;

	uci_foreach_element(&pkg->sections, e) {
		struct uci_section *s = uci_to_section(e);
		if (strcmp(s->type, "proxy") != 0 || !uci_opt_bool(ctx, s, "enabled", true))
			continue;

		char pname[64], cid[64], path_pfx[128], rtarget[256], hover[128], bauth[LUMEN_MAX_BASIC_AUTH_RAW + 2], chdrs[512];
		sanitize_tsv_field(uci_opt_str(ctx, s, "name", s->e.name), pname, sizeof(pname));
		const char *lfam = uci_opt_str(ctx, s, "listen_family", "dual");
		int lport = atoi(uci_opt_str(ctx, s, "listen_port", "0"));
		bool tls = uci_opt_bool(ctx, s, "tls", true);
		sanitize_tsv_field(uci_opt_str(ctx, s, "cert_id", "-"), cid, sizeof(cid));
		sanitize_tsv_field(uci_opt_str(ctx, s, "path_prefix", "/"), path_pfx, sizeof(path_pfx));
		bool strip_pfx = uci_opt_bool(ctx, s, "strip_prefix", false);
		const char *pmode = uci_opt_str(ctx, s, "mode", "proxy");
		const char *burl = uci_opt_str(ctx, s, "backend_url", "");
		bool tls_insec = uci_opt_bool(ctx, s, "tls_insecure", false);
		sanitize_tsv_field(uci_opt_str(ctx, s, "redirect_target", "-"), rtarget, sizeof(rtarget));
		int rcode = atoi(uci_opt_str(ctx, s, "redirect_code", "301"));
		sanitize_tsv_field(uci_opt_str(ctx, s, "host_override", "-"), hover, sizeof(hover));
		sanitize_tsv_field(uci_opt_str(ctx, s, "basic_auth", "-"), bauth, sizeof(bauth));
		if (bauth[0] != '\0' && strcmp(bauth, "-") != 0) {
			const char *bcol = strchr(bauth, ':');
			if (strlen(bauth) > LUMEN_MAX_BASIC_AUTH_RAW || !bcol || bcol == bauth)
				continue;
		}
		uci_opt_pipe_headers(ctx, s, "custom_header", chdrs, sizeof(chdrs));
		bool open_fw = uci_opt_bool(ctx, s, "open_fw", true);
		const char *acl_mode = uci_opt_str(ctx, s, "acl_mode", "none");
		const char *acl_action = uci_opt_str(ctx, s, "acl_action", "403");
		char acl_csv[1536], dom_csv[1024];
		uci_opt_csv(ctx, s, "acl_cidr", acl_csv, sizeof(acl_csv));
		uci_opt_csv(ctx, s, "domain", dom_csv, sizeof(dom_csv));

		if (lport <= 0 || lport > 65535) continue;
		if (lport == 80) has_proxy_port80 = true;

		bool btls = uci_opt_bool(ctx, s, "backend_tls", false);
		char bhost[128] = "-";
		uint16_t bport = (uint16_t)atoi(uci_opt_str(ctx, s, "backend_port", "80"));
		const char *bh_opt = uci_opt_str(ctx, s, "backend_host", "");
		if (burl[0]) {
			if (!parse_backend_url(burl, &btls, bhost, sizeof(bhost), &bport) && strcmp(pmode, "proxy") == 0)
				continue;
		} else if (bh_opt[0]) {
			sanitize_tsv_field(bh_opt, bhost, sizeof(bhost));
		} else if (strcmp(pmode, "proxy") == 0) {
			continue;
		}

		if (path_pfx[0] != '/')
			snprintf(path_pfx, sizeof(path_pfx), "/");

		int emitted_for_rule = 0;
		char *save = NULL;
		for (char *dtok = strtok_r(dom_csv, ",;", &save); dtok; dtok = strtok_r(NULL, ",;", &save)) {
			char clean_dom[128];
			lumen_normalize_domain(dtok, clean_dom, sizeof(clean_dom));
			if (!clean_dom[0]) continue;
			fprintf(fconf, "proxy\t%s\t%s\t%d\t%d\t%s\t%s\t%s\t%s\t%d\t%d\t%s\t%u\t%s\t%d\t%s\t%s\t%s\t%s\t%s\t%d\t%s\n",
				pname[0] ? pname : s->e.name, lfam, lport, tls ? 1 : 0,
				cid[0] ? cid : "-", clean_dom, path_pfx,
				pmode, btls ? 1 : 0, tls_insec ? 1 : 0,
				bhost, (unsigned)bport,
				rtarget[0] ? rtarget : "-", rcode == 302 ? 302 : 301,
				hover[0] ? hover : "-", bauth[0] ? bauth : "-",
				acl_csv[0] ? acl_mode : "none", acl_csv[0] ? acl_csv : "-",
				acl_action[0] ? acl_action : "403",
				strip_pfx ? 1 : 0, chdrs[0] ? chdrs : "-");
			proxy_cnt++;
			emitted_for_rule++;
		}

		if (emitted_for_rule == 0) {
			fprintf(fconf, "proxy\t%s\t%s\t%d\t%d\t%s\t*\t%s\t%s\t%d\t%d\t%s\t%u\t%s\t%d\t%s\t%s\t%s\t%s\t%s\t%d\t%s\n",
				pname[0] ? pname : s->e.name, lfam, lport, tls ? 1 : 0,
				cid[0] ? cid : "-", path_pfx,
				pmode, btls ? 1 : 0, tls_insec ? 1 : 0,
				bhost, (unsigned)bport,
				rtarget[0] ? rtarget : "-", rcode == 302 ? 302 : 301,
				hover[0] ? hover : "-", bauth[0] ? bauth : "-",
				acl_csv[0] ? acl_mode : "none", acl_csv[0] ? acl_csv : "-",
				acl_action[0] ? acl_action : "403",
				strip_pfx ? 1 : 0, chdrs[0] ? chdrs : "-");
			proxy_cnt++;
		}

		if (open_fw) {
			int nfp = (strcmp(lfam, "ipv6") == 0) ? 6 : (strcmp(lfam, "ipv4") == 0 ? 4 : 0);
			int found_idx = -1;
			for (int k = 0; k < opened_proxy_cnt; k++) {
				if (opened_proxy[k].port == lport) {
					found_idx = k;
					break;
				}
			}
			if (found_idx >= 0) {
				if (opened_proxy[found_idx].nfp != nfp)
					opened_proxy[found_idx].nfp = 0;
			} else if (opened_proxy_cnt < 64) {
				opened_proxy[opened_proxy_cnt].port = lport;
				opened_proxy[opened_proxy_cnt].nfp = nfp;
				opened_proxy_cnt++;
			}
		}
	}

	for (int k = 0; k < opened_proxy_cnt; k++) {
		int nfp = opened_proxy[k].nfp;
		const char *nfm = (nfp == 6) ? "meta nfproto ipv6 " : (nfp == 4 ? "meta nfproto ipv4 " : "");
		fprintf(fnft_in, "%stcp dport %d accept comment \"lumen_fw_pxy_%d\"\n", nfm, opened_proxy[k].port, opened_proxy[k].port);
	}

	if (need_http01_port80 && !has_proxy_port80) {
		fprintf(fconf, "proxy\tacme_http01\tdual\t80\t0\t-\t*\t/\tredirect\t0\t0\t-\t80\t%s%s{host}{uri}\t301\t-\t-\tnone\t-\t403\t0\t-\n",
			"https", "://");
		fprintf(fnft_in, "tcp dport 80 accept comment \"lumen_fw_acme_http01\"\n");
		proxy_cnt++;
	}

	fclose(fconf);
	fclose(fnft_in);
	fclose(fnft_fwd);
	/* lumend.conf 可能含 Basic Auth 凭据与自定义头，仅 root 可读 */
	chmod(conf_tmp, 0600);
	rename(conf_tmp, LUMEN_DEFAULT_CONF);
	rename(fwin_tmp, LUMEN_NFT_FW4_IN);
	rename(fwfwd_tmp, LUMEN_NFT_FW4_FWD);

	if (sets_sb.len > 0 || in_acl_sb.len > 0 || fwd_acl_sb.len > 0 || dnat_sb.len > 0 || snat_sb.len > 0) {
		FILE *fnft = fopen(nft_tmp, "w");
		if (fnft) {
			fprintf(fnft, "table inet lumen {\n");
			if (sets_sb.len > 0)
				fprintf(fnft, "%s", sets_sb.data);
			if (in_acl_sb.len > 0) {
				fprintf(fnft, "\tchain input_acl {\n\t\ttype filter hook input priority filter - 10; policy accept;\n%s\t}\n",
					in_acl_sb.data);
			}
			if (fwd_acl_sb.len > 0) {
				fprintf(fnft, "\tchain forward_acl {\n\t\ttype filter hook forward priority filter - 10; policy accept;\n%s\t}\n",
					fwd_acl_sb.data);
			}
			if (dnat_sb.len > 0) {
				fprintf(fnft, "\tchain dstnat {\n\t\ttype nat hook prerouting priority dstnat - 5; policy accept;\n%s\t}\n",
					dnat_sb.data);
			}
			if (snat_sb.len > 0) {
				fprintf(fnft, "\tchain srcnat {\n\t\ttype nat hook postrouting priority srcnat; policy accept;\n%s\t}\n",
					snat_sb.data);
			}
			fprintf(fnft, "}\n");
			fclose(fnft);
			rename(nft_tmp, LUMEN_NFT_MAIN);
		}
	} else {
		unlink(LUMEN_NFT_MAIN);
	}

	sb_free(&sets_sb);
	sb_free(&in_acl_sb);
	sb_free(&fwd_acl_sb);
	sb_free(&dnat_sb);
	sb_free(&snat_sb);
	uci_free_context(ctx);

	bool need_daemon = (relay_cnt > 0 || proxy_cnt > 0);
	printf("{\"ok\":true,\"need_daemon\":%s,\"relay_count\":%d,\"proxy_count\":%d,\"cert_count\":%d,\"nft_count\":%d}\n",
		need_daemon ? "true" : "false", relay_cnt, proxy_cnt, cert_cnt, nft_cnt);
	return 0;
}

int lumen_cmd_save_manual_cert(const char *id, const char *cert_tmp, const char *key_tmp)
{
	if (!id || !id[0] || !cert_tmp || !key_tmp) {
		puts("{\"ok\":false,\"error\":\"invalid arguments\"}");
		return 1;
	}
	if (!lumen_safe_id(id)) {
		unlink(cert_tmp);
		unlink(key_tmp);
		puts("{\"ok\":false,\"error\":\"invalid certificate id\"}");
		return 1;
	}
	char domains[LUMEN_MAX_CERT_DOMAINS][128];
	int dcnt = 0;
	SSL_CTX *tctx = lumen_create_cert_ssl_ctx(cert_tmp, key_tmp, domains, &dcnt, LUMEN_MAX_CERT_DOMAINS);
	if (!tctx) {
		unlink(cert_tmp);
		unlink(key_tmp);
		puts("{\"ok\":false,\"error\":\"certificate and private key do not match or invalid PEM\"}");
		return 1;
	}
	SSL_CTX_free(tctx);

	char cdir[256], cpath[280], kpath[280];
	snprintf(cdir, sizeof(cdir), "%s/certs/%s", LUMEN_ETC_DIR, id);
	mkdir(LUMEN_ETC_DIR, 0700);
	mkdir(LUMEN_ETC_DIR "/certs", 0700);
	mkdir(LUMEN_ETC_DIR "/state", 0700);
	mkdir(cdir, 0700);
	snprintf(cpath, sizeof(cpath), "%s/fullchain.pem", cdir);
	snprintf(kpath, sizeof(kpath), "%s/privkey.pem", cdir);

	const char *srcs[2] = { cert_tmp, key_tmp };
	const char *dsts[2] = { cpath, kpath };
	for (int i = 0; i < 2; i++) {
		FILE *in = fopen(srcs[i], "rb");
		FILE *out = fopen(dsts[i], "wb");
		if (!in || !out) {
			if (in) fclose(in);
			if (out) fclose(out);
			unlink(cert_tmp);
			unlink(key_tmp);
			puts("{\"ok\":false,\"error\":\"failed to write certificate files\"}");
			return 1;
		}
		char buf[4096];
		size_t n;
		while ((n = fread(buf, 1, sizeof(buf), in)) > 0)
			fwrite(buf, 1, n, out);
		fclose(in);
		fclose(out);
		chmod(dsts[i], 0600);
		unlink(srcs[i]);
	}

	struct json_object *cinfo = lumen_cert_info_json(cpath);
	struct json_object *cstate = lumen_load_json_file_obj(LUMEN_CERT_STATE);
	struct json_object *entry = json_object_get(cinfo);
	json_object_object_add(entry, "mode", json_object_new_string("manual"));
	json_object_object_add(entry, "updated_at", json_object_new_int64((int64_t)time(NULL)));
	json_object_object_add(cstate, id, entry);
	lumen_save_json_file_obj(LUMEN_CERT_STATE, cstate);
	json_object_put(cstate);

	puts(json_object_to_json_string_ext(cinfo, JSON_C_TO_STRING_PLAIN));
	json_object_put(cinfo);
	return 0;
}

static void add_lan_host_unique(struct json_object *arr, const char *ip, const char *name)
{
	if (!ip || !ip[0]) return;
	struct in_addr a4;
	if (inet_pton(AF_INET, ip, &a4) != 1) return;
	size_t n = json_object_array_length(arr);
	if (n >= 64) return;
	for (size_t i = 0; i < n; i++) {
		struct json_object *it = json_object_array_get_idx(arr, i), *iv = NULL;
		if (json_object_object_get_ex(it, "ip", &iv) && iv &&
		    strcmp(json_object_get_string(iv), ip) == 0)
			return;
	}
	struct json_object *ho = json_object_new_object();
	json_object_object_add(ho, "ip", json_object_new_string(ip));
	json_object_object_add(ho, "name", json_object_new_string((name && name[0] && strcmp(name, "*") != 0) ? name : ""));
	json_object_array_add(arr, ho);
}

static struct json_object *collect_lan_hosts_json(void)
{
	struct json_object *arr = json_object_new_array();

	/* 1. Static DHCP reservations in /etc/config/dhcp */
	struct uci_context *dctx = uci_alloc_context();
	struct uci_package *dpkg = NULL;
	if (dctx && uci_load(dctx, "dhcp", &dpkg) == UCI_OK && dpkg) {
		struct uci_element *e;
		uci_foreach_element(&dpkg->sections, e) {
			struct uci_section *s = uci_to_section(e);
			if (strcmp(s->type, "host") != 0) continue;
			const char *ip = uci_lookup_option_string(dctx, s, "ip");
			const char *nm = uci_lookup_option_string(dctx, s, "name");
			if (ip && ip[0])
				add_lan_host_unique(arr, ip, nm);
		}
	}
	if (dctx) uci_free_context(dctx);

	/* 2. Active dnsmasq / odhcpd leases in /tmp/dhcp.leases */
	FILE *fp = fopen("/tmp/dhcp.leases", "r");
	if (fp) {
		char line[256];
		while (fgets(line, sizeof(line), fp)) {
			char exp[32], mac[32], ip[64], host[96];
			if (sscanf(line, "%31s %31s %63s %95s", exp, mac, ip, host) >= 4)
				add_lan_host_unique(arr, ip, host);
		}
		fclose(fp);
	}
	return arr;
}

static struct json_object *collect_active_ifaces_json(void)
{
	struct json_object *arr = json_object_new_array();
	struct ifaddrs *ifa = NULL;
	if (getifaddrs(&ifa) != 0 || !ifa)
		return arr;
	for (struct ifaddrs *p = ifa; p; p = p->ifa_next) {
		if (!p->ifa_name || !(p->ifa_flags & IFF_UP) || (p->ifa_flags & IFF_LOOPBACK))
			continue;
		if (strncmp(p->ifa_name, "veth", 4) == 0 || strncmp(p->ifa_name, "ifb", 3) == 0)
			continue;
		bool dup = false;
		for (size_t i = 0; i < json_object_array_length(arr); i++) {
			if (strcmp(json_object_get_string(json_object_array_get_idx(arr, i)), p->ifa_name) == 0) {
				dup = true;
				break;
			}
		}
		if (!dup && json_object_array_length(arr) < 32)
			json_object_array_add(arr, json_object_new_string(p->ifa_name));
	}
	freeifaddrs(ifa);
	return arr;
}

int lumen_cmd_status(void)
{
	struct json_object *root = json_object_new_object();
	bool enabled = false;
	int pf_total = 0, pf_nft = 0, pf_relay = 0, pxy_total = 0, ddns_total = 0, cert_total = 0;

	struct uci_context *ctx = uci_alloc_context();
	struct uci_package *pkg = NULL;
	struct json_object *cert_map = lumen_load_json_file_obj(LUMEN_CERT_STATE);

	if (ctx && uci_load(ctx, "lumen", &pkg) == UCI_OK && pkg) {
		struct uci_section *ms = uci_lookup_section(ctx, pkg, "config");
		if (ms) enabled = uci_opt_bool(ctx, ms, "enabled", false);

		struct uci_element *e;
		uci_foreach_element(&pkg->sections, e) {
			struct uci_section *s = uci_to_section(e);
			if (!uci_opt_bool(ctx, s, "enabled", true)) continue;
			if (strcmp(s->type, "portfwd") == 0) {
				pf_total++;
				const char *m = uci_opt_str(ctx, s, "mode", "v6_to_v4");
				if (strncmp(m, "nft_", 4) == 0) pf_nft++;
				else pf_relay++;
			} else if (strcmp(s->type, "proxy") == 0) {
				pxy_total++;
			} else if (strcmp(s->type, "ddns") == 0) {
				ddns_total++;
			} else if (strcmp(s->type, "cert") == 0) {
				cert_total++;
				char cpath[256];
				snprintf(cpath, sizeof(cpath), "%s/certs/%s/fullchain.pem", LUMEN_ETC_DIR, s->e.name);
				if (access(cpath, R_OK) == 0) {
					struct json_object *live = lumen_cert_info_json(cpath);
					struct json_object *prev = NULL;
					if (json_object_object_get_ex(cert_map, s->e.name, &prev) && prev) {
						struct json_object *le = NULL;
						if (json_object_object_get_ex(prev, "last_error", &le) && le)
							json_object_object_add(live, "last_error", json_object_get(le));
					}
					json_object_object_add(cert_map, s->e.name, live);
				}
			}
		}
	}
	if (ctx) uci_free_context(ctx);

	int pid = 0;
	bool running = false;
	long rss_kb = 0, anon_kb = 0;
	FILE *pf = fopen(LUMEN_DEFAULT_PID, "r");
	if (pf) {
		if (fscanf(pf, "%d", &pid) == 1 && pid > 0) {
			char pstat[64];
			snprintf(pstat, sizeof(pstat), "/proc/%d/status", pid);
			FILE *sf = fopen(pstat, "r");
			if (sf) {
				running = true;
				char line[256];
				while (fgets(line, sizeof(line), sf)) {
					if (strncmp(line, "VmRSS:", 6) == 0) rss_kb = atol(line + 6);
					else if (strncmp(line, "RssAnon:", 8) == 0) anon_kb = atol(line + 8);
				}
				fclose(sf);
			}
		}
		fclose(pf);
	}

	char wan4[64] = {0}, pub6[64] = {0}, pfx64[80] = {0}, pfx48[80] = {0}, lan_cidr[64] = {0}, lan_dev[64] = {0};
	lumen_detect_ip(4, "iface", "wan", wan4, sizeof(wan4), NULL, 0);
	lumen_detect_ip(6, "iface", "auto", pub6, sizeof(pub6), NULL, 0);
	compute_ipv6_prefix(pub6, 64, pfx64, sizeof(pfx64));
	compute_ipv6_prefix(pub6, 48, pfx48, sizeof(pfx48));
	detect_lan_subnet_v4(lan_cidr, sizeof(lan_cidr), lan_dev, sizeof(lan_dev));

	struct stat st_in, st_fwd;
	bool has_fw4_rules = (stat(LUMEN_NFT_FW4_IN, &st_in) == 0 && st_in.st_size > 0) ||
	                     (stat(LUMEN_NFT_FW4_FWD, &st_fwd) == 0 && st_fwd.st_size > 0);
	bool nft_active = has_fw4_rules || (system("nft list table inet lumen >/dev/null 2>&1") == 0);

	json_object_object_add(root, "ok", json_object_new_boolean(1));
	json_object_object_add(root, "version", json_object_new_string(LUMEN_VERSION));
	json_object_object_add(root, "enabled", json_object_new_boolean(enabled));
	json_object_object_add(root, "running", json_object_new_boolean(running));
	json_object_object_add(root, "on_demand_idle", json_object_new_boolean(enabled && !running && pf_relay == 0 && pxy_total == 0));
	json_object_object_add(root, "pid", json_object_new_int(running ? pid : 0));
	json_object_object_add(root, "rss_kb", json_object_new_int64(rss_kb));
	json_object_object_add(root, "rss_anon_kb", json_object_new_int64(anon_kb));
	json_object_object_add(root, "wan_ipv4", json_object_new_string(wan4));
	json_object_object_add(root, "public_ipv6", json_object_new_string(pub6));
	json_object_object_add(root, "ipv6_prefix64", json_object_new_string(pfx64));
	json_object_object_add(root, "ipv6_prefix48", json_object_new_string(pfx48));
	json_object_object_add(root, "lan_cidr", json_object_new_string(lan_cidr));
	json_object_object_add(root, "nft_active", json_object_new_boolean(nft_active));
	json_object_object_add(root, "portfwd_total", json_object_new_int(pf_total));
	json_object_object_add(root, "portfwd_nft", json_object_new_int(pf_nft));
	json_object_object_add(root, "portfwd_relay", json_object_new_int(pf_relay));
	json_object_object_add(root, "proxy_total", json_object_new_int(pxy_total));
	json_object_object_add(root, "ddns_total", json_object_new_int(ddns_total));
	json_object_object_add(root, "cert_total", json_object_new_int(cert_total));

	json_object_object_add(root, "stats", running ? lumen_load_json_file_obj(LUMEN_DEFAULT_STATS) : json_object_new_object());
	json_object_object_add(root, "ddns", lumen_load_json_file_obj(LUMEN_DDNS_STATE));
	json_object_object_add(root, "certs", cert_map);
	json_object_object_add(root, "acme_job", lumen_load_json_file_obj(LUMEN_ACME_JOB_STATE));
	json_object_object_add(root, "lan_hosts", collect_lan_hosts_json());
	json_object_object_add(root, "ifaces", collect_active_ifaces_json());

	puts(json_object_to_json_string_ext(root, JSON_C_TO_STRING_PLAIN));
	json_object_put(root);
	return 0;
}
