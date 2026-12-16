/* SPDX-License-Identifier: MIT */
/*
 * lumend.h - Lightweight Pure-C11 Edge Gateway for OpenWrt (Lumen)
 * Modules:
 *   1. Zero-copy splice(2) IPv6<->IPv4 TCP & stateful UDP port relay (relay.c)
 *   2. Non-blocking epoll + OpenSSL 3 SNI / HTTP / WebSocket reverse proxy (proxy.c)
 *   3. Native OpenSSL 3 cryptographic primitives for ACME v2 & Cloud HMAC (crypto_util.c)
 *   4. Zero-libcurl OpenSSL 3 HTTPS client (http_client.c)
 *   5. 22+1 Provider DNS API driver (dns_cloud_a.c, dns_cloud_b.c, dns_rest.c)
 *   6. UCI -> nftables/lumend compiler, DDNS & RFC 8555 ACME v2 engine (cfg_compile.c, acme_ddns.c)
 */
#ifndef LUMEND_H
#define LUMEND_H

#define _GNU_SOURCE
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <time.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <openssl/ssl.h>
#include <json-c/json.h>

#define LUMEN_VERSION            "1.2.1"
#define LUMEN_RUNTIME_DIR        "/var/run/lumen"
#define LUMEN_ETC_DIR            "/etc/lumen"
#define LUMEN_DEFAULT_CONF       "/var/run/lumen/lumend.conf"
#define LUMEN_DEFAULT_STATS      "/var/run/lumen/stats.json"
#define LUMEN_DEFAULT_PID        "/var/run/lumen/lumend.pid"
#define LUMEN_DEFAULT_LOG        "/var/run/lumen/lumen.log"
#define LUMEN_ACME_HTTP01_DIR    "/var/run/lumen/acme-http01"
#define LUMEN_ACME_JOB_STATE     "/var/run/lumen/acme_job.json"
#define LUMEN_NFT_MAIN           "/var/run/lumen/nftables.nft"
#define LUMEN_NFT_FW4_IN         "/var/run/lumen/fw4-input.nft"
#define LUMEN_NFT_FW4_FWD        "/var/run/lumen/fw4-forward.nft"
#define LUMEN_DDNS_STATE         "/etc/lumen/state/ddns.json"
#define LUMEN_CERT_STATE         "/etc/lumen/state/certs.json"

#define LUMEN_MAX_ACL            64
#define LUMEN_MAX_RELAYS         128
#define LUMEN_MAX_CERTS          64
#define LUMEN_MAX_CERT_DOMAINS   32
#define LUMEN_MAX_PROXY_RULES    128
#define LUMEN_MAX_PROXY_PORTS    32
#define LUMEN_MAX_CONNS          1024
#define LUMEN_MAX_UDP_SESSIONS   512

#define LUMEN_HDR_BUF_SIZE       16384
#define LUMEN_IO_BUF_SIZE        32768
#define LUMEN_SPLICE_CHUNK       65536
#define LUMEN_MAX_BASIC_AUTH_RAW 160
#define LUMEN_MAX_BASIC_AUTH_B64 256
#define LUMEN_MAX_IP_CMD_LEN     256

typedef enum {
	LUMEN_FAM_DUAL = 0,
	LUMEN_FAM_IPV6 = 1,
	LUMEN_FAM_IPV4 = 2,
} lumen_family_t;

typedef enum {
	LUMEN_ACL_NONE = 0,
	LUMEN_ACL_ALLOW = 1,
	LUMEN_ACL_DENY = 2,
} lumen_acl_mode_t;

typedef enum {
	EV_RELAY_TCP_LISTEN = 1,
	EV_RELAY_UDP_LISTEN = 2,
	EV_RELAY_TCP_CLIENT = 3,
	EV_RELAY_TCP_TARGET = 4,
	EV_RELAY_UDP_TARGET = 5,
	EV_PROXY_LISTEN     = 10,
	EV_PROXY_CLIENT     = 11,
	EV_PROXY_BACKEND    = 12,
} lumen_ev_kind_t;

typedef struct {
	lumen_ev_kind_t kind;
	bool dead;
	void *owner;
} lumen_ev_tag_t;

typedef struct {
	uint8_t family;
	uint8_t prefix_len;
	uint8_t addr[16];
} lumen_cidr_t;

typedef struct {
	lumen_acl_mode_t mode;
	int count;
	lumen_cidr_t items[LUMEN_MAX_ACL];
} lumen_acl_t;

typedef struct {
	char name[64];
	lumen_family_t listen_family;
	uint16_t listen_port;
	bool enable_tcp;
	bool enable_udp;
	char target_host[128];
	uint16_t target_port;
	lumen_acl_t acl;
} lumen_relay_cfg_t;

typedef struct {
	char id[64];
	char cert_path[256];
	char key_path[256];
	SSL_CTX *ctx;
	char domains[LUMEN_MAX_CERT_DOMAINS][128];
	int domain_count;
} lumen_cert_entry_t;

typedef enum {
	LUMEN_PROXY_PASS = 0,
	LUMEN_PROXY_REDIRECT = 1,
} lumen_proxy_mode_t;

typedef struct {
	char name[64];
	uint16_t listen_port;
	lumen_family_t listen_family;
	bool tls;
	char cert_id[64];
	char domain[128];
	char path_prefix[128];
	bool strip_prefix;
	lumen_proxy_mode_t mode;
	bool backend_tls;
	bool tls_insecure;
	char backend_host[128];
	uint16_t backend_port;
	char redirect_target[256];
	int redirect_code;
	char host_override[128];
	char basic_auth_b64[LUMEN_MAX_BASIC_AUTH_B64];
	lumen_acl_t acl;
	bool acl_reject_close;
	char custom_headers[512]; /* '|'-delimited "Header-Name: value" entries */
} lumen_proxy_rule_t;

typedef struct {
	char log_file[256];
	char stats_file[256];
	char acme_http01_dir[256];
	int tcp_idle_sec;
	int udp_idle_sec;

	int relay_count;
	lumen_relay_cfg_t *relays;

	int cert_count;
	lumen_cert_entry_t *certs;

	int proxy_count;
	lumen_proxy_rule_t *proxies;
} lumen_config_t;

typedef struct {
	char log_file[256];
	char stats_file[256];
	int tcp_idle_sec;
	int udp_idle_sec;
	int relay_count;
	int cert_count;
	int proxy_count;
} lumen_runtime_meta_t;

#define LUMEN_MAX_BIND_STATUS 64

typedef struct {
	uint16_t port;
	char kind[12];   /* "proxy" | "relay" */
	char proto[8];   /* "tcp" | "udp" */
	bool ok;
	bool v6_fallback_only;
	char error[64];
} lumen_bind_info_t;

typedef struct {
	uint64_t relay_tcp_total;
	uint64_t relay_tcp_active;
	uint64_t relay_udp_active;
	uint64_t relay_bytes;
	uint64_t proxy_total;
	uint64_t proxy_active;
	uint64_t proxy_bytes;
	uint64_t acl_drops;
	time_t start_time;

	int bind_count;
	lumen_bind_info_t binds[LUMEN_MAX_BIND_STATUS];
} lumen_metrics_t;

typedef struct {
	const char *method;
	const char *url;
	const char *const *headers;
	int header_count;
	const char *body;
	const char *userpwd;
	int ip_family; /* 0=any, 4=v4, 6=v6 */
	bool direct_noproxy;
	int timeout_sec;
} lumen_http_req_t;

typedef struct {
	bool ok;
	long status;
	char *body;
	size_t body_len;
	struct json_object *json;
	char location[512];
	char replay_nonce[256];
	char err[128];
} lumen_http_resp_t;

extern lumen_metrics_t g_metrics;

/* Common Helpers (lumend.c) */
void lumen_log(const char *level, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
void lumen_defer_free(void *ptr, void (*dtor)(void *));
bool lumen_parse_cidr(const char *str, lumen_cidr_t *out);
bool lumen_acl_check(const lumen_acl_t *acl, const struct sockaddr_storage *peer);
/* 证书 id 白名单校验（该 id 会拼进 /etc/lumen/certs/<id>/ 路径） */
bool lumen_safe_id(const char *s);
/* fd 耗尽时的缓解：接受并丢弃一个待处理连接，避免 epoll 空转 */
void lumen_fd_pressure_relief(int listen_fd);
/* 清空 DNS 解析缓存（配置热加载时调用） */
void lumen_dns_cache_flush(void);
void lumen_format_addr(const struct sockaddr_storage *ss, char *ip_buf, size_t ip_len, uint16_t *port_out);
int lumen_resolve_target(const char *host, uint16_t port, int pref_family, struct sockaddr_storage *out, socklen_t *out_len);
int lumen_bind_listener(lumen_family_t fam, uint16_t port, int socktype);
int lumen_bind_listener_ex(lumen_family_t fam, uint16_t port, int socktype, bool *v6_fallback_out);
void lumen_record_bind_status(const char *kind, const char *proto, uint16_t port, bool ok, bool v6_fb, const char *err);
void lumen_clear_bind_status(const char *kind);
int lumen_set_nonblock_cloexec(int fd);

/* HTTP Client (http_client.c) */
int lumen_http_perform(const lumen_http_req_t *req, lumen_http_resp_t *resp);
void lumen_http_resp_free(lumen_http_resp_t *resp);
void lumen_url_encode(const char *in, char *out, size_t out_sz);

/* Crypto & TLS Helpers (crypto_util.c) */
void lumen_sha256_hex_buf(const void *data, size_t len, char out_hex[65]);
void lumen_hmac_sha256_hex_buf(const void *key, size_t klen, const void *msg, size_t mlen, char out_hex[65]);
int lumen_hmac_sha256_hexkey_buf(const char *hex_key, const void *msg, size_t mlen, char out_hex[65]);
void lumen_hmac_sha1_b64_buf(const char *key, const char *msg, char out_b64[64]);
int lumen_acme_keygen_file(const char *key_pem);
int lumen_acme_jwk_info(const char *key_pem, const char *token_opt, char *jwk_out, size_t jwk_sz,
                        char *key_auth_out, size_t ka_sz, char *dns01_out, size_t d01_sz);
char *lumen_acme_sign_jws_alloc(const char *key_pem, const char *prot_json, const char *payload_or_null);
char *lumen_acme_make_csr_alloc(const char *key_pem, const char *domains_csv);
struct json_object *lumen_cert_info_json(const char *cert_pem);
int lumen_crypto_cli(int argc, char **argv);
SSL_CTX *lumen_create_fallback_ssl_ctx(void);
SSL_CTX *lumen_create_cert_ssl_ctx(const char *cert_path, const char *key_path, char domains[][128], int *domain_cnt, int max_domains);
SSL_CTX *lumen_create_client_ssl_ctx(bool insecure);

/* 22+1 Provider DNS Driver */
int lumen_dns_record_op(bool is_delete, const char *prov, const char *id, const char *secret,
                        const char *ext_param, const char *root, const char *rr, const char *fqdn,
                        const char *rtype, const char *value, int ttl, char *err_buf, size_t err_sz);

/* Control Plane Subcommands: compile, status, ddns-sync, acme-issue, acme-renew-all, save-manual-cert */
int lumen_ctl_dispatch(const char *subcmd, int argc, char **argv);

/* Relay & Proxy Engines (relay.c, proxy.c) */
int lumen_relay_reload(int epfd, const lumen_config_t *cfg);
void lumen_relay_shutdown(int epfd);
bool lumen_relay_handle_event(int epfd, lumen_ev_tag_t *tag, uint32_t events);
void lumen_relay_sweep(int epfd, time_t now, int tcp_idle, int udp_idle);

int lumen_proxy_reload(int epfd, lumen_config_t *cfg);
void lumen_proxy_shutdown(int epfd);
bool lumen_proxy_handle_event(int epfd, lumen_ev_tag_t *tag, uint32_t events);
void lumen_proxy_sweep(int epfd, time_t now, int idle_sec);

#endif /* LUMEND_H */
