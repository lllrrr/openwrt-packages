/* SPDX-License-Identifier: MIT */
/*
 * relay.c - Zero-copy splice(2) TCP & stateful UDP cross-stack port relay
 * Primarily serves Public IPv6 -> LAN IPv4 (and IPv4 <-> IPv6) port forwarding.
 */
#include "lumend.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <sys/epoll.h>
#include <netinet/tcp.h>

typedef struct relay_listener {
	lumen_relay_cfg_t cfg;
	int tcp_fd;
	int udp_fd;
	lumen_ev_tag_t tcp_tag;
	lumen_ev_tag_t udp_tag;
	struct relay_listener *next;
} relay_listener_t;

typedef struct tcp_relay_conn {
	lumen_ev_tag_t c_tag;
	lumen_ev_tag_t t_tag;
	int c_fd;
	int t_fd;
	int p_c2t[2]; /* pipe client -> target */
	int p_t2c[2]; /* pipe target -> client */
	size_t pipe_c2t_bytes;
	size_t pipe_t2c_bytes;
	bool t_connected;
	bool c_eof;
	bool t_eof;
	bool closing;
	time_t created_at;
	time_t last_active;
	char rule_name[64];
	struct tcp_relay_conn *prev;
	struct tcp_relay_conn *next;
} tcp_relay_conn_t;

typedef struct udp_relay_sess {
	lumen_ev_tag_t t_tag;
	int t_fd;
	int listener_udp_fd;
	struct sockaddr_storage client_addr;
	socklen_t client_len;
	time_t last_active;
	bool closing;
	struct udp_relay_sess *prev;
	struct udp_relay_sess *next;
} udp_relay_sess_t;

static relay_listener_t *g_listeners = NULL;
static tcp_relay_conn_t *g_tcp_conns = NULL;
static udp_relay_sess_t *g_udp_sessions = NULL;

static void free_listener_cb(void *p) { free(p); }
static void free_tcp_conn_cb(void *p) { free(p); }
static void free_udp_sess_cb(void *p) { free(p); }

static void close_fd_safe(int *fd)
{
	if (*fd >= 0) {
		close(*fd);
		*fd = -1;
	}
}

static void tcp_relay_close(int epfd, tcp_relay_conn_t *c)
{
	if (!c || c->closing)
		return;
	c->closing = true;
	c->c_tag.dead = true;
	c->t_tag.dead = true;

	if (c->c_fd >= 0)
		epoll_ctl(epfd, EPOLL_CTL_DEL, c->c_fd, NULL);
	if (c->t_fd >= 0)
		epoll_ctl(epfd, EPOLL_CTL_DEL, c->t_fd, NULL);

	close_fd_safe(&c->c_fd);
	close_fd_safe(&c->t_fd);
	close_fd_safe(&c->p_c2t[0]);
	close_fd_safe(&c->p_c2t[1]);
	close_fd_safe(&c->p_t2c[0]);
	close_fd_safe(&c->p_t2c[1]);

	if (c->prev) c->prev->next = c->next;
	else g_tcp_conns = c->next;
	if (c->next) c->next->prev = c->prev;

	if (g_metrics.relay_tcp_active > 0)
		g_metrics.relay_tcp_active--;

	lumen_defer_free(c, free_tcp_conn_cb);
}

static void udp_sess_close(int epfd, udp_relay_sess_t *s)
{
	if (!s || s->closing)
		return;
	s->closing = true;
	s->t_tag.dead = true;

	if (s->t_fd >= 0)
		epoll_ctl(epfd, EPOLL_CTL_DEL, s->t_fd, NULL);
	close_fd_safe(&s->t_fd);

	if (s->prev) s->prev->next = s->next;
	else g_udp_sessions = s->next;
	if (s->next) s->next->prev = s->prev;

	if (g_metrics.relay_udp_active > 0)
		g_metrics.relay_udp_active--;

	lumen_defer_free(s, free_udp_sess_cb);
}

static void tcp_relay_update_epoll(int epfd, tcp_relay_conn_t *c)
{
	if (c->closing)
		return;

	uint32_t c_ev = EPOLLRDHUP;
	uint32_t t_ev = EPOLLRDHUP;

	if (!c->t_connected) {
		t_ev |= EPOLLOUT;
	} else {
		if (!c->c_eof && c->pipe_c2t_bytes < LUMEN_SPLICE_CHUNK)
			c_ev |= EPOLLIN;
		if (c->pipe_c2t_bytes > 0)
			t_ev |= EPOLLOUT;

		if (!c->t_eof && c->pipe_t2c_bytes < LUMEN_SPLICE_CHUNK)
			t_ev |= EPOLLIN;
		if (c->pipe_t2c_bytes > 0)
			c_ev |= EPOLLOUT;
	}

	if (c->c_fd >= 0) {
		struct epoll_event ev = { .events = c_ev, .data.ptr = &c->c_tag };
		epoll_ctl(epfd, EPOLL_CTL_MOD, c->c_fd, &ev);
	}
	if (c->t_fd >= 0) {
		struct epoll_event ev = { .events = t_ev, .data.ptr = &c->t_tag };
		epoll_ctl(epfd, EPOLL_CTL_MOD, c->t_fd, &ev);
	}
}

#ifdef __linux__
static int splice_pump(int fd_in, int fd_out, int pipe_fd[2], size_t *buffered, bool *in_eof)
{
	for (int iter = 0; iter < 8; iter++) {
		if (!(*in_eof) && *buffered < LUMEN_SPLICE_CHUNK) {
			ssize_t r = splice(fd_in, NULL, pipe_fd[1], NULL,
				LUMEN_SPLICE_CHUNK - *buffered, SPLICE_F_MOVE | SPLICE_F_NONBLOCK);
			if (r > 0) {
				*buffered += (size_t)r;
			} else if (r == 0) {
				*in_eof = true;
			} else if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) {
				return -1;
			}
		}

		if (*buffered > 0) {
			ssize_t w = splice(pipe_fd[0], NULL, fd_out, NULL,
				*buffered, SPLICE_F_MOVE | SPLICE_F_NONBLOCK);
			if (w > 0) {
				*buffered -= (size_t)w;
				g_metrics.relay_bytes += (uint64_t)w;
				if (*buffered == 0 && !(*in_eof))
					continue;
			} else if (w < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) {
				return -1;
			}
		}

		if (*buffered == 0 && *in_eof) {
			shutdown(fd_out, SHUT_WR);
			return 0;
		}
		break;
	}
	return 0;
}
#else
static int splice_pump(int fd_in, int fd_out, int pipe_fd[2], size_t *buffered, bool *in_eof)
{
	if (!(*in_eof) && *buffered < LUMEN_IO_BUF_SIZE) {
		uint8_t tmp[4096];
		ssize_t r = read(fd_in, tmp, sizeof(tmp));
		if (r > 0) {
			ssize_t pw = write(pipe_fd[1], tmp, (size_t)r);
			if (pw > 0) *buffered += (size_t)pw;
		} else if (r == 0) {
			*in_eof = true;
		} else if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) {
			return -1;
		}
	}
	if (*buffered > 0) {
		uint8_t tmp[4096];
		size_t want = *buffered < sizeof(tmp) ? *buffered : sizeof(tmp);
		ssize_t pr = read(pipe_fd[0], tmp, want);
		if (pr > 0) {
			ssize_t w = write(fd_out, tmp, (size_t)pr);
			if (w > 0) {
				*buffered -= (size_t)w;
				g_metrics.relay_bytes += (uint64_t)w;
			} else if (w < 0 && errno != EAGAIN && errno != EWOULDBLOCK) {
				return -1;
			}
		}
	}
	if (*buffered == 0 && *in_eof)
		shutdown(fd_out, SHUT_WR);
	return 0;
}
#endif

static int open_nonblock_pipe(int p[2])
{
#ifdef __linux__
	return pipe2(p, O_NONBLOCK | O_CLOEXEC);
#else
	if (pipe(p) != 0) return -1;
	lumen_set_nonblock_cloexec(p[0]);
	lumen_set_nonblock_cloexec(p[1]);
	return 0;
#endif
}

static void accept_tcp_relay(int epfd, relay_listener_t *ln)
{
	for (int loop = 0; loop < 32; loop++) {
		struct sockaddr_storage peer;
		socklen_t plen = sizeof(peer);
		int cfd = accept(ln->tcp_fd, (struct sockaddr *)&peer, &plen);
		if (cfd < 0) {
			if (errno == EINTR) continue;
			if (errno == EMFILE || errno == ENFILE)
				lumen_fd_pressure_relief(ln->tcp_fd);
			break;
		}
		lumen_set_nonblock_cloexec(cfd);

		if (g_metrics.relay_tcp_active >= LUMEN_MAX_CONNS) {
			close(cfd);
			continue;
		}
		if (!lumen_acl_check(&ln->cfg.acl, &peer)) {
			g_metrics.acl_drops++;
			close(cfd);
			continue;
		}

		struct sockaddr_storage dst;
		socklen_t dlen = 0;
		if (lumen_resolve_target(ln->cfg.target_host, ln->cfg.target_port, AF_UNSPEC, &dst, &dlen) != 0) {
			lumen_log("ERR", "relay[%s]: failed to resolve target %s:%u",
				ln->cfg.name, ln->cfg.target_host, ln->cfg.target_port);
			close(cfd);
			continue;
		}

		int tfd = socket(dst.ss_family, SOCK_STREAM, 0);
		if (tfd < 0) {
			close(cfd);
			continue;
		}
		lumen_set_nonblock_cloexec(tfd);

		int one = 1;
		setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
		setsockopt(cfd, SOL_SOCKET, SO_KEEPALIVE, &one, sizeof(one));
		setsockopt(tfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
		setsockopt(tfd, SOL_SOCKET, SO_KEEPALIVE, &one, sizeof(one));

		int cr = connect(tfd, (struct sockaddr *)&dst, dlen);
		if (cr < 0 && errno != EINPROGRESS) {
			close(cfd);
			close(tfd);
			continue;
		}

		tcp_relay_conn_t *c = calloc(1, sizeof(*c));
		if (!c) {
			close(cfd);
			close(tfd);
			continue;
		}
		c->c_fd = cfd;
		c->t_fd = tfd;
		c->p_c2t[0] = c->p_c2t[1] = -1;
		c->p_t2c[0] = c->p_t2c[1] = -1;
		if (open_nonblock_pipe(c->p_c2t) != 0 || open_nonblock_pipe(c->p_t2c) != 0) {
			close_fd_safe(&c->p_c2t[0]); close_fd_safe(&c->p_c2t[1]);
			close_fd_safe(&c->p_t2c[0]); close_fd_safe(&c->p_t2c[1]);
			close(cfd);
			close(tfd);
			free(c);
			continue;
		}

		c->t_connected = (cr == 0);
		c->created_at = c->last_active = time(NULL);
		snprintf(c->rule_name, sizeof(c->rule_name), "%s", ln->cfg.name);
		c->c_tag.kind = EV_RELAY_TCP_CLIENT;
		c->c_tag.owner = c;
		c->t_tag.kind = EV_RELAY_TCP_TARGET;
		c->t_tag.owner = c;

		c->next = g_tcp_conns;
		if (g_tcp_conns) g_tcp_conns->prev = c;
		g_tcp_conns = c;

		g_metrics.relay_tcp_total++;
		g_metrics.relay_tcp_active++;

		struct epoll_event evc = { .events = EPOLLRDHUP | (c->t_connected ? EPOLLIN : 0), .data.ptr = &c->c_tag };
		struct epoll_event evt = { .events = EPOLLRDHUP | (c->t_connected ? EPOLLIN : EPOLLOUT), .data.ptr = &c->t_tag };
		if (epoll_ctl(epfd, EPOLL_CTL_ADD, c->c_fd, &evc) != 0 ||
		    epoll_ctl(epfd, EPOLL_CTL_ADD, c->t_fd, &evt) != 0) {
			tcp_relay_close(epfd, c);
		}
	}
}

static bool sockaddr_equal(const struct sockaddr_storage *a, const struct sockaddr_storage *b)
{
	if (a->ss_family != b->ss_family)
		return false;
	if (a->ss_family == AF_INET) {
		const struct sockaddr_in *a4 = (const struct sockaddr_in *)a;
		const struct sockaddr_in *b4 = (const struct sockaddr_in *)b;
		return a4->sin_port == b4->sin_port &&
		       a4->sin_addr.s_addr == b4->sin_addr.s_addr;
	}
	if (a->ss_family == AF_INET6) {
		const struct sockaddr_in6 *a6 = (const struct sockaddr_in6 *)a;
		const struct sockaddr_in6 *b6 = (const struct sockaddr_in6 *)b;
		return a6->sin6_port == b6->sin6_port &&
		       memcmp(&a6->sin6_addr, &b6->sin6_addr, 16) == 0;
	}
	return false;
}

static void handle_udp_listener(int epfd, relay_listener_t *ln)
{
	uint8_t pkt[16384];
	for (int loop = 0; loop < 32; loop++) {
		struct sockaddr_storage peer;
		socklen_t plen = sizeof(peer);
		ssize_t n = recvfrom(ln->udp_fd, pkt, sizeof(pkt), 0, (struct sockaddr *)&peer, &plen);
		if (n < 0) {
			if (errno == EINTR) continue;
			break;
		}
		if (!lumen_acl_check(&ln->cfg.acl, &peer)) {
			g_metrics.acl_drops++;
			continue;
		}

		udp_relay_sess_t *sess = NULL;
		for (udp_relay_sess_t *it = g_udp_sessions; it; it = it->next) {
			if (!it->closing && it->listener_udp_fd == ln->udp_fd && sockaddr_equal(&it->client_addr, &peer)) {
				sess = it;
				break;
			}
		}

		if (!sess) {
			if (g_metrics.relay_udp_active >= LUMEN_MAX_UDP_SESSIONS)
				continue;
			struct sockaddr_storage dst;
			socklen_t dlen = 0;
			if (lumen_resolve_target(ln->cfg.target_host, ln->cfg.target_port, AF_UNSPEC, &dst, &dlen) != 0)
				continue;
			int tfd = socket(dst.ss_family, SOCK_DGRAM, 0);
			if (tfd < 0) continue;
			lumen_set_nonblock_cloexec(tfd);
			if (connect(tfd, (struct sockaddr *)&dst, dlen) != 0) {
				close(tfd);
				continue;
			}

			sess = calloc(1, sizeof(*sess));
			if (!sess) {
				close(tfd);
				continue;
			}
			sess->t_fd = tfd;
			sess->listener_udp_fd = ln->udp_fd;
			sess->client_addr = peer;
			sess->client_len = plen;
			sess->t_tag.kind = EV_RELAY_UDP_TARGET;
			sess->t_tag.owner = sess;

			struct epoll_event ev = { .events = EPOLLIN, .data.ptr = &sess->t_tag };
			if (epoll_ctl(epfd, EPOLL_CTL_ADD, tfd, &ev) != 0) {
				close(tfd);
				free(sess);
				continue;
			}

			sess->next = g_udp_sessions;
			if (g_udp_sessions) g_udp_sessions->prev = sess;
			g_udp_sessions = sess;
			g_metrics.relay_udp_active++;
		}

		sess->last_active = time(NULL);
		ssize_t w = send(sess->t_fd, pkt, (size_t)n, 0);
		if (w > 0)
			g_metrics.relay_bytes += (uint64_t)w;
	}
}

bool lumen_relay_handle_event(int epfd, lumen_ev_tag_t *tag, uint32_t events)
{
	if (!tag || tag->dead)
		return true;

	switch (tag->kind) {
	case EV_RELAY_TCP_LISTEN:
		accept_tcp_relay(epfd, (relay_listener_t *)tag->owner);
		return true;

	case EV_RELAY_UDP_LISTEN:
		handle_udp_listener(epfd, (relay_listener_t *)tag->owner);
		return true;

	case EV_RELAY_TCP_CLIENT:
	case EV_RELAY_TCP_TARGET: {
		tcp_relay_conn_t *c = (tcp_relay_conn_t *)tag->owner;
		if (c->closing)
			return true;
		c->last_active = time(NULL);

		if (events & EPOLLERR) {
			tcp_relay_close(epfd, c);
			return true;
		}

		if (!c->t_connected && tag->kind == EV_RELAY_TCP_TARGET && (events & EPOLLOUT)) {
			int err = 0;
			socklen_t elen = sizeof(err);
			if (getsockopt(c->t_fd, SOL_SOCKET, SO_ERROR, &err, &elen) != 0 || err != 0) {
				tcp_relay_close(epfd, c);
				return true;
			}
			c->t_connected = true;
		}

		if (c->t_connected) {
			if (splice_pump(c->c_fd, c->t_fd, c->p_c2t, &c->pipe_c2t_bytes, &c->c_eof) < 0 ||
			    splice_pump(c->t_fd, c->c_fd, c->p_t2c, &c->pipe_t2c_bytes, &c->t_eof) < 0) {
				tcp_relay_close(epfd, c);
				return true;
			}
			if (c->c_eof && c->t_eof && c->pipe_c2t_bytes == 0 && c->pipe_t2c_bytes == 0) {
				tcp_relay_close(epfd, c);
				return true;
			}
		}

		if ((events & EPOLLHUP) && (!c->t_connected || (c->pipe_c2t_bytes == 0 && c->pipe_t2c_bytes == 0))) {
			tcp_relay_close(epfd, c);
			return true;
		}

		tcp_relay_update_epoll(epfd, c);
		return true;
	}

	case EV_RELAY_UDP_TARGET: {
		udp_relay_sess_t *s = (udp_relay_sess_t *)tag->owner;
		if (s->closing)
			return true;
		if (events & (EPOLLERR | EPOLLHUP)) {
			udp_sess_close(epfd, s);
			return true;
		}
		uint8_t pkt[16384];
		for (int loop = 0; loop < 32; loop++) {
			ssize_t n = recv(s->t_fd, pkt, sizeof(pkt), 0);
			if (n <= 0)
				break;
			s->last_active = time(NULL);
			ssize_t w = sendto(s->listener_udp_fd, pkt, (size_t)n, 0,
				(struct sockaddr *)&s->client_addr, s->client_len);
			if (w > 0)
				g_metrics.relay_bytes += (uint64_t)w;
		}
		return true;
	}

	default:
		return false;
	}
}

int lumen_relay_reload(int epfd, const lumen_config_t *cfg)
{
	udp_relay_sess_t *us = g_udp_sessions;
	while (us) {
		udp_relay_sess_t *nxt = us->next;
		udp_sess_close(epfd, us);
		us = nxt;
	}

	lumen_clear_bind_status("relay");

	relay_listener_t *ln = g_listeners;
	g_listeners = NULL;
	while (ln) {
		relay_listener_t *nxt = ln->next;
		ln->tcp_tag.dead = true;
		ln->udp_tag.dead = true;
		if (ln->tcp_fd >= 0) {
			epoll_ctl(epfd, EPOLL_CTL_DEL, ln->tcp_fd, NULL);
			close(ln->tcp_fd);
		}
		if (ln->udp_fd >= 0) {
			epoll_ctl(epfd, EPOLL_CTL_DEL, ln->udp_fd, NULL);
			close(ln->udp_fd);
		}
		lumen_defer_free(ln, free_listener_cb);
		ln = nxt;
	}

	int bound = 0;
	for (int i = 0; i < cfg->relay_count; i++) {
		const lumen_relay_cfg_t *rc = &cfg->relays[i];
		relay_listener_t *nl = calloc(1, sizeof(*nl));
		if (!nl) continue;
		nl->cfg = *rc;
		nl->tcp_fd = -1;
		nl->udp_fd = -1;
		nl->tcp_tag.kind = EV_RELAY_TCP_LISTEN;
		nl->tcp_tag.owner = nl;
		nl->udp_tag.kind = EV_RELAY_UDP_LISTEN;
		nl->udp_tag.owner = nl;

		bool ok = false;
		if (rc->enable_tcp) {
			bool v6_fb = false;
			nl->tcp_fd = lumen_bind_listener_ex(rc->listen_family, rc->listen_port, SOCK_STREAM, &v6_fb);
			if (nl->tcp_fd >= 0) {
				struct epoll_event ev = { .events = EPOLLIN, .data.ptr = &nl->tcp_tag };
				if (epoll_ctl(epfd, EPOLL_CTL_ADD, nl->tcp_fd, &ev) == 0) {
					ok = true;
					lumen_record_bind_status("relay", "tcp", rc->listen_port, true, v6_fb, "");
				} else {
					lumen_record_bind_status("relay", "tcp", rc->listen_port, false, false, "epoll_ctl failed");
					close(nl->tcp_fd);
					nl->tcp_fd = -1;
				}
			} else {
				const char *emsg = strerror(errno);
				lumen_record_bind_status("relay", "tcp", rc->listen_port, false, false, emsg);
				lumen_log("ERR", "relay[%s]: failed to bind TCP :%u (%s)",
					rc->name, rc->listen_port, emsg);
			}
		}

		if (rc->enable_udp) {
			bool v6_fb = false;
			nl->udp_fd = lumen_bind_listener_ex(rc->listen_family, rc->listen_port, SOCK_DGRAM, &v6_fb);
			if (nl->udp_fd >= 0) {
				struct epoll_event ev = { .events = EPOLLIN, .data.ptr = &nl->udp_tag };
				if (epoll_ctl(epfd, EPOLL_CTL_ADD, nl->udp_fd, &ev) == 0) {
					ok = true;
					lumen_record_bind_status("relay", "udp", rc->listen_port, true, v6_fb, "");
				} else {
					lumen_record_bind_status("relay", "udp", rc->listen_port, false, false, "epoll_ctl failed");
					close(nl->udp_fd);
					nl->udp_fd = -1;
				}
			} else {
				const char *emsg = strerror(errno);
				lumen_record_bind_status("relay", "udp", rc->listen_port, false, false, emsg);
				lumen_log("ERR", "relay[%s]: failed to bind UDP :%u (%s)",
					rc->name, rc->listen_port, emsg);
			}
		}

		if (ok) {
			nl->next = g_listeners;
			g_listeners = nl;
			bound++;
			lumen_log("INFO", "relay[%s]: listening :%u (%s%s) -> %s:%u",
				rc->name, rc->listen_port,
				rc->enable_tcp ? "tcp" : "",
				(rc->enable_tcp && rc->enable_udp) ? "+udp" : (rc->enable_udp ? "udp" : ""),
				rc->target_host, rc->target_port);
		} else {
			free(nl);
		}
	}
	return bound;
}

void lumen_relay_sweep(int epfd, time_t now, int tcp_idle, int udp_idle)
{
	tcp_relay_conn_t *tc = g_tcp_conns;
	while (tc) {
		tcp_relay_conn_t *nxt = tc->next;
		int limit = tc->t_connected ? tcp_idle : 20;
		if (now - tc->last_active > limit)
			tcp_relay_close(epfd, tc);
		tc = nxt;
	}

	udp_relay_sess_t *us = g_udp_sessions;
	while (us) {
		udp_relay_sess_t *nxt = us->next;
		if (now - us->last_active > udp_idle)
			udp_sess_close(epfd, us);
		us = nxt;
	}
}

void lumen_relay_shutdown(int epfd)
{
	tcp_relay_conn_t *tc = g_tcp_conns;
	while (tc) {
		tcp_relay_conn_t *nxt = tc->next;
		tcp_relay_close(epfd, tc);
		tc = nxt;
	}
	lumen_config_t empty;
	memset(&empty, 0, sizeof(empty));
	lumen_relay_reload(epfd, &empty);
}
