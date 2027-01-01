/* Fast per-client traffic fallback for Lusion (v2, hash-keyed binary state).
 * Reads /proc/net/nf_conntrack (or /proc/net/ip_conntrack), keeps flow byte
 * counters in a state file to derive per-IP rates and totals, and emits the
 * same JSON shape as the former awk helper.
 *
 * Build example (OpenWrt musl aarch64 toolchain):
 *   aarch64-openwrt-linux-musl-gcc -O3 -mcpu=cortex-a53 -s -static \
 *     -o root/usr/libexec/lusion-client-traffic-aarch64 \
 *     scripts/lusion-client-traffic.c
 */
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <time.h>
#include <unistd.h>
#include <errno.h>
#include <ctype.h>
#include <ifaddrs.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <net/if.h>

#define FLOW_HSIZE 131072u
#define FLOW_MASK (FLOW_HSIZE - 1u)
#define IP_HSIZE 4096u
#define MAX_IP 96
#define MAX_V6_NEIGH 512
#define MAX_V6_PREFIX 128
#define MAX_MAC_IP 512

typedef struct { uint64_t h1, bytes; } Flow;
typedef struct IPRec {
    char ip[MAX_IP];
    uint64_t tup, tdn, dup, ddn;
    int absolute; /* dup/ddn hold bytes/sec from kernel flowtable */
    uint64_t loc_tup, loc_tdn, loc_dup, loc_ddn;
    uint64_t loc_rup, loc_rdn; /* local-router proxy rates from last scan */
    int has_local; /* local router <-> LAN client conntrack traffic seen */
    struct IPRec *next;
} IPRec;
typedef struct IPName { char ip[MAX_IP]; struct IPName *next; } IPName;
typedef struct { uint8_t addr[16]; char ip[MAX_IP]; } V6Neigh;
typedef struct { uint8_t net[16]; int plen; char ip[MAX_IP]; } V6Prefix;
typedef struct { char mac[18]; char ip[MAX_IP]; } MacIp;
typedef struct {
    char mac[18];
    uint64_t up, dn, tup, tdn;
} FlowMacRec;
typedef struct {
    char ip[MAX_IP];
    char mac[18];
    uint64_t up, dn, tup, tdn;
} FlowIpRec;

static Flow flow_prev[FLOW_HSIZE];
static Flow flow_cur[FLOW_HSIZE];
static uint32_t cur_slots[FLOW_HSIZE];
static uint32_t cur_n = 0;
static IPRec *ip_ht[IP_HSIZE];
static IPName *known_ht[IP_HSIZE];
static IPRec *ip_list[4096];
static unsigned ip_count = 0, known_count = 0;
static V6Neigh v6_neigh[MAX_V6_NEIGH];
static unsigned v6_neigh_n = 0;
static V6Prefix v6_prefix[MAX_V6_PREFIX];
static unsigned v6_prefix_n = 0;
static MacIp mac_ip[MAX_MAC_IP];
static unsigned mac_ip_n = 0;
static FlowMacRec ft_mac[MAX_MAC_IP];
static unsigned ft_mac_n = 0;
static FlowIpRec ft_ip[1024];
static unsigned ft_ip_n = 0;
static char local_ips[64][MAX_IP];
static unsigned local_ip_n = 0;
static int local_mode = 0;
static int64_t local_dt = 1;

static inline uint64_t hash_update(uint64_t h, const char *s) {
    while (*s) { h ^= (unsigned char)*s++; h *= 1099511628211ULL; }
    return h;
}

static inline uint32_t str_hash(const char *s) {
    uint32_t h = 2166136261u;
    while (*s) { h ^= (unsigned char)*s++; h *= 16777619u; }
    return h;
}

static int is_ipv4(const char *s) {
    int parts = 0, digits = 0, val = 0;
    for (const char *p = s; *p; p++) {
        if (*p >= '0' && *p <= '9') {
            val = val * 10 + (*p - '0'); digits++;
            if (val > 255 || digits > 3) return 0;
        } else if (*p == '.') {
            if (!digits || parts >= 3) return 0;
            parts++; digits = 0; val = 0;
        } else return 0;
    }
    return digits && parts == 3;
}

static void add_known(const char *ip) {
    if (!is_ipv4(ip)) return;
    uint32_t b = str_hash(ip) % IP_HSIZE;
    for (IPName *n = known_ht[b]; n; n = n->next)
        if (!strcmp(n->ip, ip)) return;
    IPName *n = malloc(sizeof(*n));
    if (!n) return;
    strncpy(n->ip, ip, MAX_IP - 1); n->ip[MAX_IP - 1] = 0;
    n->next = known_ht[b]; known_ht[b] = n; known_count++;
}

static int in_known(const char *ip) {
    uint32_t b = str_hash(ip) % IP_HSIZE;
    for (IPName *n = known_ht[b]; n; n = n->next)
        if (!strcmp(n->ip, ip)) return 1;
    return 0;
}

static inline int is_client_ip(const char *ip) {
    if (known_count > 0) return in_known(ip);
    if (!strncmp(ip, "192.168.", 8)) return 1;
    if (!strncmp(ip, "10.", 3)) return 1;
    if (!strncmp(ip, "172.", 4)) {
        int o2 = 0; const char *p = ip + 4;
        while (*p >= '0' && *p <= '9') { o2 = o2 * 10 + (*p - '0'); p++; }
        if (*p == '.' && o2 >= 16 && o2 <= 31) return 1;
    }
    return 0;
}

static void collect_local_ips(void) {
    local_ip_n = 0;
    const char *override = getenv("LUSION_LOCAL_IPS");
    if (override && *override) {
        char buf[1024];
        snprintf(buf, sizeof(buf), "%s", override);
        char *save = NULL;
        for (char *tok = strtok_r(buf, ", \t", &save); tok; tok = strtok_r(NULL, ", \t", &save)) {
            if (!is_ipv4(tok)) continue;
            int dup = 0;
            for (unsigned i = 0; i < local_ip_n; i++)
                if (!strcmp(local_ips[i], tok)) { dup = 1; break; }
            if (dup || local_ip_n >= 64) continue;
            strncpy(local_ips[local_ip_n], tok, MAX_IP - 1);
            local_ips[local_ip_n][MAX_IP - 1] = 0;
            local_ip_n++;
        }
        return;
    }
    struct ifaddrs *ifap = NULL;
    if (getifaddrs(&ifap) != 0) return;
    for (struct ifaddrs *ifa = ifap; ifa; ifa = ifa->ifa_next) {
        if (!ifa->ifa_addr || ifa->ifa_addr->sa_family != AF_INET) continue;
        if (ifa->ifa_flags & IFF_LOOPBACK) continue;
        char buf[64];
        struct sockaddr_in *sin = (struct sockaddr_in *)ifa->ifa_addr;
        if (!inet_ntop(AF_INET, &sin->sin_addr, buf, sizeof(buf))) continue;
        if (!strncmp(buf, "127.", 4)) continue;
        int dup = 0;
        for (unsigned i = 0; i < local_ip_n; i++)
            if (!strcmp(local_ips[i], buf)) { dup = 1; break; }
        if (dup || local_ip_n >= 64) continue;
        strncpy(local_ips[local_ip_n], buf, MAX_IP - 1);
        local_ips[local_ip_n][MAX_IP - 1] = 0;
        local_ip_n++;
    }
    freeifaddrs(ifap);
}

static int is_local_ip(const char *ip) {
    for (unsigned i = 0; i < local_ip_n; i++)
        if (!strcmp(local_ips[i], ip)) return 1;
    return 0;
}

static int hexval(int c) {
    if (c >= '0' && c <= '9') return c - '0';
    c = tolower((unsigned char)c);
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}

static int parse_ipv6(const char *s, uint8_t out[16]) {
    uint16_t w[8];
    int nw = 0, gap = -1;
    const char *p = s;
    if (!p || !*p) return 0;
    if (p[0] == ':') {
        if (p[1] != ':') return 0;
        gap = 0; p += 2;
        if (!*p) { memset(out, 0, 16); return 1; }
    }
    while (*p) {
        unsigned v = 0;
        int digits = 0;
        while (*p) {
            int d = hexval((unsigned char)*p);
            if (d < 0) break;
            v = (v << 4) | (unsigned)d;
            digits++; p++;
            if (digits > 4) return 0;
        }
        if (!digits || nw >= 8) return 0;
        w[nw++] = (uint16_t)v;
        if (!*p) break;
        if (*p != ':') return 0;
        p++;
        if (*p == ':') {
            if (gap >= 0) return 0;
            gap = nw; p++;
            if (!*p) break;
        } else if (!*p) {
            return 0;
        }
    }
    if (gap < 0) {
        if (nw != 8) return 0;
    } else {
        int zeros = 8 - nw;
        if (zeros < 1) return 0;
        for (int i = nw - 1; i >= gap; i--) w[i + zeros] = w[i];
        for (int i = 0; i < zeros; i++) w[gap + i] = 0;
    }
    for (int i = 0; i < 8; i++) {
        out[i * 2] = (uint8_t)(w[i] >> 8);
        out[i * 2 + 1] = (uint8_t)(w[i] & 0xff);
    }
    return 1;
}

static int parse_hex16(const char *h, uint8_t out[16]) {
    memset(out, 0, 16);
    for (int i = 0; i < 32; i++) {
        int d = hexval((unsigned char)h[i]);
        if (d < 0) return 0;
        out[i / 2] = (uint8_t)((out[i / 2] << 4) | d);
    }
    return 1;
}

static void norm_mac(const char *in, char out[18]) {
    char hex[13];
    int n = 0;
    for (const char *p = in; p && *p && n < 12; p++) {
        if (hexval((unsigned char)*p) >= 0) {
            hex[n++] = (char)toupper((unsigned char)*p);
        }
    }
    hex[n] = 0;
    if (n != 12) { out[0] = 0; return; }
    snprintf(out, 18, "%c%c:%c%c:%c%c:%c%c:%c%c:%c%c",
             hex[0], hex[1], hex[2], hex[3], hex[4], hex[5],
             hex[6], hex[7], hex[8], hex[9], hex[10], hex[11]);
}

static void add_mac_ip(const char *mac, const char *ip) {
    char nm[18];
    if (!is_ipv4(ip)) return;
    norm_mac(mac, nm);
    if (!nm[0] || !strcmp(nm, "00:00:00:00:00:00")) return;
    for (unsigned i = 0; i < mac_ip_n; i++) {
        if (!strcmp(mac_ip[i].mac, nm)) return;
    }
    if (mac_ip_n >= MAX_MAC_IP) return;
    memcpy(mac_ip[mac_ip_n].mac, nm, 18);
    strncpy(mac_ip[mac_ip_n].ip, ip, MAX_IP - 1);
    mac_ip[mac_ip_n].ip[MAX_IP - 1] = 0;
    mac_ip_n++;
}

static const char *mac_to_ip(const char *mac) {
    char nm[18];
    norm_mac(mac, nm);
    if (!nm[0]) return NULL;
    for (unsigned i = 0; i < mac_ip_n; i++) {
        if (!strcmp(mac_ip[i].mac, nm)) return mac_ip[i].ip;
    }
    return NULL;
}

static void add_v6_neigh(const uint8_t addr[16], const char *ip) {
    for (unsigned i = 0; i < v6_neigh_n; i++) {
        if (!memcmp(v6_neigh[i].addr, addr, 16)) return;
    }
    if (v6_neigh_n >= MAX_V6_NEIGH) return;
    memcpy(v6_neigh[v6_neigh_n].addr, addr, 16);
    strncpy(v6_neigh[v6_neigh_n].ip, ip, MAX_IP - 1);
    v6_neigh[v6_neigh_n].ip[MAX_IP - 1] = 0;
    v6_neigh_n++;
}

static void read_v6_neighbors(void) {
    FILE *f = NULL;
    int piped = 0;
    const char *override = getenv("LUSION_V6_NEIGH_FILE");
    if (override && *override) {
        f = fopen(override, "r");
    } else {
        f = popen("ip -6 neigh show 2>/dev/null", "r");
        piped = 1;
    }
    if (!f) return;
    char line[1024];
    while (fgets(line, sizeof(line), f)) {
        char addr[128], mac[64];
        if (sscanf(line, "%127s", addr) != 1) continue;
        char *ll = strstr(line, "lladdr ");
        if (!ll || sscanf(ll + 7, "%63s", mac) != 1) continue;
        uint8_t a6[16];
        if (!parse_ipv6(addr, a6)) continue;
        const char *ip = mac_to_ip(mac);
        if (!ip) continue;
        add_v6_neigh(a6, ip);
    }
    if (piped) pclose(f); else fclose(f);
}

static const char *v6_neigh_lookup(const uint8_t addr[16]) {
    for (unsigned i = 0; i < v6_neigh_n; i++) {
        if (!memcmp(v6_neigh[i].addr, addr, 16)) return v6_neigh[i].ip;
    }
    return NULL;
}

static void add_v6_prefix(const uint8_t net[16], int plen, const char *ip) {
    for (unsigned i = 0; i < v6_prefix_n; i++) {
        if (v6_prefix[i].plen == plen && !memcmp(v6_prefix[i].net, net, 16)) return;
    }
    if (v6_prefix_n >= MAX_V6_PREFIX) return;
    memcpy(v6_prefix[v6_prefix_n].net, net, 16);
    v6_prefix[v6_prefix_n].plen = plen;
    strncpy(v6_prefix[v6_prefix_n].ip, ip, MAX_IP - 1);
    v6_prefix[v6_prefix_n].ip[MAX_IP - 1] = 0;
    v6_prefix_n++;
}

static void read_v6_routes(void) {
    const char *override = getenv("LUSION_V6_ROUTE_FILE");
    const char *path = (override && *override) ? override : "/proc/net/ipv6_route";
    FILE *f = fopen(path, "r");
    if (!f) return;
    char line[1024];
    while (fgets(line, sizeof(line), f)) {
        char desth[40], plenh[16], srch[40], srcplenh[16], nhh[40];
        char metric[24], refcnt[24], use[24], flags[24], ifname[64];
        if (sscanf(line, "%39s %15s %39s %15s %39s %23s %23s %23s %23s %63s",
                   desth, plenh, srch, srcplenh, nhh, metric, refcnt, use, flags, ifname) != 10)
            continue;
        if (strncmp(ifname, "br-", 3)) continue;
        int plen = (int)strtol(plenh, NULL, 16);
        if (plen <= 0 || plen >= 128) continue;
        int all_zero = 1;
        for (int i = 0; i < 32; i++) if (nhh[i] != '0') { all_zero = 0; break; }
        if (all_zero) continue;
        uint8_t net[16], nh[16];
        if (!parse_hex16(desth, net) || !parse_hex16(nhh, nh)) continue;
        const char *ip = v6_neigh_lookup(nh);
        if (ip) add_v6_prefix(net, plen, ip);
    }
    fclose(f);
}

static const char *v6_client_key(const char *ip) {
    uint8_t addr[16];
    if (!parse_ipv6(ip, addr)) return NULL;
    const char *exact = v6_neigh_lookup(addr);
    if (exact) return exact;
    const char *best = NULL;
    int best_len = -1;
    for (unsigned i = 0; i < v6_prefix_n; i++) {
        int plen = v6_prefix[i].plen;
        if (plen <= best_len) continue;
        int full = plen / 8, rem = plen % 8;
        if (full && memcmp(addr, v6_prefix[i].net, (size_t)full)) continue;
        if (rem) {
            uint8_t mask = (uint8_t)(0xffu << (8 - rem));
            if ((addr[full] & mask) != (v6_prefix[i].net[full] & mask)) continue;
        }
        best = v6_prefix[i].ip; best_len = plen;
    }
    return best;
}

static const char *client_key(const char *ip, int is_v6) {
    if (!ip || !*ip) return NULL;
    if (is_v6) return v6_client_key(ip);
    return is_client_ip(ip) ? ip : NULL;
}

static IPRec *get_ip(const char *ip) {
    uint32_t b = str_hash(ip) % IP_HSIZE;
    for (IPRec *r = ip_ht[b]; r; r = r->next)
        if (!strcmp(r->ip, ip)) return r;
    IPRec *r = calloc(1, sizeof(*r));
    if (!r) return NULL;
    strncpy(r->ip, ip, MAX_IP - 1); r->ip[MAX_IP - 1] = 0;
    r->next = ip_ht[b]; ip_ht[b] = r;
    if (ip_count < sizeof(ip_list) / sizeof(ip_list[0])) ip_list[ip_count++] = r;
    return r;
}

static inline void key_begin(uint64_t *h1) {
    *h1 = 1469598103934665603ULL;
}
static inline void key_part(uint64_t *h1, const char *s, int sep) {
    *h1 = hash_update(*h1, s);
    if (sep) { *h1 ^= '|'; *h1 *= 1099511628211ULL; }
}
static inline void key_finish(uint64_t *h1) {
    if (*h1 == 0) *h1 = 1;
}

static inline uint32_t flow_slot(uint64_t h1) {
    return (uint32_t)((h1 ^ (h1 >> 32)) & FLOW_MASK);
}
static inline Flow *flow_prev_find(uint64_t h1) {
    uint32_t i = flow_slot(h1);
    for (unsigned n = 0; n < FLOW_HSIZE; n++) {
        Flow *f = &flow_prev[i];
        if (!f->h1) return NULL;
        if (f->h1 == h1) return f;
        i = (i + 1) & FLOW_MASK;
    }
    return NULL;
}
static inline Flow *flow_prev_set(uint64_t h1, uint64_t bytes) {
    uint32_t i = flow_slot(h1);
    for (unsigned n = 0; n < FLOW_HSIZE; n++) {
        Flow *f = &flow_prev[i];
        if (!f->h1) { f->h1 = h1; f->bytes = bytes; return f; }
        if (f->h1 == h1) { f->bytes = bytes; return f; }
        i = (i + 1) & FLOW_MASK;
    }
    return NULL;
}
static inline Flow *flow_cur_set(uint64_t h1, uint64_t bytes) {
    uint32_t i = flow_slot(h1);
    for (unsigned n = 0; n < FLOW_HSIZE; n++) {
        Flow *f = &flow_cur[i];
        if (!f->h1) {
            f->h1 = h1; f->bytes = bytes;
            cur_slots[cur_n++] = i;
            return f;
        }
        if (f->h1 == h1) { f->bytes = bytes; return f; }
        i = (i + 1) & FLOW_MASK;
    }
    return NULL;
}

static void read_known(void) {
    const char *arp_path = getenv("LUSION_ARP_FILE");
    if (!arp_path || !*arp_path) arp_path = "/proc/net/arp";
    FILE *f = fopen(arp_path, "r");
    if (f) {
        char line[1024]; int first = 1;
        while (fgets(line, sizeof(line), f)) {
            if (first) { first = 0; continue; }
            char ip[64], flags[16], mac[64];
            unsigned long fl;
            /* /proc/net/arp keeps old/incomplete entries (flags 0x0) after a
             * device's IP changes; only complete entries (ATF_COMPLETE 0x2)
             * should override the DHCP lease mapping. */
            if (sscanf(line, "%63s %*s %15s %63s", ip, flags, mac) == 3) {
                fl = strtoul(flags, NULL, 16);
                if (!(fl & 0x2)) continue;
                add_known(ip);
                add_mac_ip(mac, ip);
            }
        }
        fclose(f);
    }
    const char *leases_path = getenv("LUSION_DHCP_LEASES");
    if (!leases_path || !*leases_path) leases_path = "/tmp/dhcp.leases";
    f = fopen(leases_path, "r");
    if (f) {
        char line[1024];
        while (fgets(line, sizeof(line), f)) {
            char a[64], b[64], ip[64], d[64];
            if (sscanf(line, "%63s %63s %63s %63s", a, b, ip, d) == 4) {
                add_known(ip);
                add_mac_ip(b, ip);
            }
        }
        fclose(f);
    }
}

static FlowMacRec *ft_mac_find(const char *mac) {
    for (unsigned i = 0; i < ft_mac_n; i++)
        if (!strcmp(ft_mac[i].mac, mac)) return &ft_mac[i];
    return NULL;
}

/* Read the kernel flowtable per-client counters. Unlike conntrack, these
 * figures are sampled continuously by the kernel (every interval_ms) and keep
 * cumulative byte totals even while the LuCI page is closed. Returns the
 * number of client entries prepared for output; 0 means the proc file is
 * missing/not ready and the caller should fall back to conntrack. */
static int read_flowtable(const char *path) {
    FILE *f = fopen(path, "r");
    if (!f) return 0;
    char line[4096];
    int header_ok = 0;
    while (fgets(line, sizeof(line), f)) {
        if (!header_ok) {
            char *save = NULL;
            char *tok = strtok_r(line, " \t\r\n", &save);
            int ver = 0, src = 0, st = 0;
            if (!tok) continue;
            while (tok) {
                if (!strcmp(tok, "version=1")) ver = 1;
                else if (!strcmp(tok, "source=flowtable")) src = 1;
                else if (!strcmp(tok, "status=ok")) st = 1;
                tok = strtok_r(NULL, " \t\r\n", &save);
            }
            if (!(ver && src && st)) { fclose(f); return 0; }
            header_ok = 1;
            continue;
        }
        char mac[18] = "", ip[MAX_IP] = "", rec[16] = "";
        uint64_t up = 0, dn = 0, tup = 0, tdn = 0;
        char *save = NULL;
        char *tok = strtok_r(line, " \t\r\n", &save);
        while (tok) {
            if (!strncmp(tok, "client_mac=", 11)) {
                norm_mac(tok + 11, mac);
            } else if (!strncmp(tok, "client_ip=", 10)) {
                snprintf(ip, sizeof(ip), "%s", tok + 10);
            } else if (!strncmp(tok, "upload_bytes_per_sec=", 21)) {
                up = strtoull(tok + 21, NULL, 10);
            } else if (!strncmp(tok, "download_bytes_per_sec=", 23)) {
                dn = strtoull(tok + 23, NULL, 10);
            } else if (!strncmp(tok, "total_upload_bytes=", 19)) {
                tup = strtoull(tok + 19, NULL, 10);
            } else if (!strncmp(tok, "total_download_bytes=", 21)) {
                tdn = strtoull(tok + 21, NULL, 10);
            } else if (!strncmp(tok, "record=", 7)) {
                strncpy(rec, tok + 7, sizeof(rec) - 1);
                rec[sizeof(rec) - 1] = 0;
            }
            tok = strtok_r(NULL, " \t\r\n", &save);
        }
        if (!mac[0]) continue;
        if (!strcmp(rec, "mac")) {
            FlowMacRec *m = ft_mac_find(mac);
            if (!m) {
                if (ft_mac_n >= MAX_MAC_IP) continue;
                m = &ft_mac[ft_mac_n++];
                memcpy(m->mac, mac, 18);
            }
            m->up = up; m->dn = dn; m->tup = tup; m->tdn = tdn;
        } else if (!strcmp(rec, "ip")) {
            if (!ip[0] || ft_ip_n >= sizeof(ft_ip) / sizeof(ft_ip[0])) continue;
            FlowIpRec *r = &ft_ip[ft_ip_n++];
            memset(r, 0, sizeof(*r));
            snprintf(r->ip, sizeof(r->ip), "%s", ip);
            memcpy(r->mac, mac, 18);
            r->up = up; r->dn = dn; r->tup = tup; r->tdn = tdn;
        }
    }
    fclose(f);
    if (!header_ok) return 0;

    unsigned out_n = 0;
    /* Prefer the kernel's per-MAC totals (they include all IPv4/IPv6
     * addresses of the client). Emit under the client's active IPv4 key so
     * the existing Lusion client list lookup works unchanged. */
    for (unsigned i = 0; i < ft_mac_n; i++) {
        const char *mip = mac_to_ip(ft_mac[i].mac);
        if (!mip) continue;
        IPRec *r = get_ip(mip);
        if (!r) continue;
        r->tup = ft_mac[i].tup; r->tdn = ft_mac[i].tdn;
        r->dup = ft_mac[i].up; r->ddn = ft_mac[i].dn;
        r->absolute = 1;
        out_n++;
    }
    for (unsigned i = 0; i < ft_ip_n; i++) {
        if (ft_mac_find(ft_ip[i].mac) && mac_to_ip(ft_ip[i].mac)) continue;
        IPRec *r = get_ip(ft_ip[i].ip);
        if (!r) continue;
        r->tup = ft_ip[i].tup; r->tdn = ft_ip[i].tdn;
        r->dup = ft_ip[i].up; r->ddn = ft_ip[i].dn;
        r->absolute = 1;
        out_n++;
    }
    return (int)out_n;
}

typedef struct {
    char magic[8];
    uint64_t ts;
    uint32_t ntot;
    uint32_t nflow;
} StateHdr;

static void load_state(const char *path, int64_t *pts) {
    FILE *f = fopen(path, "rb");
    if (!f) return;
    StateHdr hdr;
    size_t got_hdr = fread(&hdr, sizeof(hdr), 1, f);
    if (got_hdr == 1 && !memcmp(hdr.magic, "LCTv4\0\0\0", 8)) {
        *pts = (int64_t)hdr.ts;
        for (uint32_t i = 0; i < hdr.ntot; i++) {
            uint16_t len = 0; char ip[MAX_IP];
            uint64_t up, dn;
            if (fread(&len, sizeof(len), 1, f) != 1 || len >= MAX_IP) break;
            if (fread(ip, 1, len, f) != len) break;
            ip[len] = 0;
            if (fread(&up, sizeof(up), 1, f) != 1) break;
            if (fread(&dn, sizeof(dn), 1, f) != 1) break;
            IPRec *r = get_ip(ip);
            if (r) { r->tup = up; r->tdn = dn; }
        }
        if (hdr.nflow > 0 && hdr.nflow < 2000000) {
            Flow *arr = malloc((size_t)hdr.nflow * sizeof(Flow));
            if (arr) {
                size_t got = fread(arr, sizeof(Flow), hdr.nflow, f);
                for (size_t i = 0; i < got; i++)
                    flow_prev_set(arr[i].h1, arr[i].bytes);
                free(arr);
            }
        }
        fclose(f);
        return;
    }
    if (got_hdr == 1 && !memcmp(hdr.magic, "LCTv3\0\0\0", 8)) {
        /* v3 state has no IPv6 flow history. Keep historical totals but
         * drop the old flow snapshot and timestamp so the first run after
         * upgrade only establishes a fresh baseline (no one-shot spike). */
        for (uint32_t i = 0; i < hdr.ntot; i++) {
            uint16_t len = 0; char ip[MAX_IP];
            uint64_t up, dn;
            if (fread(&len, sizeof(len), 1, f) != 1 || len >= MAX_IP) break;
            if (fread(ip, 1, len, f) != len) break;
            ip[len] = 0;
            if (fread(&up, sizeof(up), 1, f) != 1) break;
            if (fread(&dn, sizeof(dn), 1, f) != 1) break;
            IPRec *r = get_ip(ip);
            if (r) { r->tup = up; r->tdn = dn; }
        }
        fclose(f);
        return;
    }
    /* migrate legacy text state */
    rewind(f);
    char line[2048];
    while (fgets(line, sizeof(line), f)) {
        char kind[32], key[1024];
        long long a, b;
        if (sscanf(line, "%31s", kind) != 1) continue;
        if (!strcmp(kind, "ts") && sscanf(line, "%*s %lld", &a) == 1) {
            *pts = a;
        } else if (!strcmp(kind, "total") && sscanf(line, "%*s %1023s %lld %lld", key, &a, &b) == 3) {
            IPRec *r = get_ip(key);
            if (r) { r->tup = (uint64_t)a; r->tdn = (uint64_t)b; }
        } else if (!strcmp(kind, "flow") && sscanf(line, "%*s %1023s %lld", key, &a) == 2) {
            uint64_t h1 = 1469598103934665603ULL;
            const char *p = key;
            while (*p) { h1 ^= (unsigned char)*p; h1 *= 1099511628211ULL; p++; }
            key_finish(&h1);
            flow_prev_set(h1, (uint64_t)a);
        }
    }
    fclose(f);
}

static void load_local_state(const char *path, int64_t *pts) {
    FILE *f = fopen(path, "rb");
    if (!f) return;
    StateHdr hdr;
    if (fread(&hdr, sizeof(hdr), 1, f) != 1) {
        fclose(f);
        return;
    }
    int v1 = !memcmp(hdr.magic, "LCLv1\0\0\0", 8);
    int v2 = !memcmp(hdr.magic, "LCLv2\0\0\0", 8);
    if (!v1 && !v2) {
        fclose(f);
        return;
    }
    *pts = (int64_t)hdr.ts;
    for (uint32_t i = 0; i < hdr.ntot; i++) {
        uint16_t len = 0;
        char ip[MAX_IP];
        uint64_t up = 0, dn = 0, rup = 0, rdn = 0;
        if (fread(&len, sizeof(len), 1, f) != 1 || len >= MAX_IP) break;
        if (fread(ip, 1, len, f) != len) break;
        ip[len] = 0;
        if (fread(&up, sizeof(up), 1, f) != 1) break;
        if (fread(&dn, sizeof(dn), 1, f) != 1) break;
        if (v2) {
            if (fread(&rup, sizeof(rup), 1, f) != 1) break;
            if (fread(&rdn, sizeof(rdn), 1, f) != 1) break;
        }
        IPRec *r = get_ip(ip);
        if (r) {
            r->loc_tup = up;
            r->loc_tdn = dn;
            r->loc_rup = rup;
            r->loc_rdn = rdn;
            if (up > 0 || dn > 0 || rup > 0 || rdn > 0) r->has_local = 1;
        }
    }
    if (hdr.nflow > 0 && hdr.nflow < 2000000) {
        Flow *arr = malloc((size_t)hdr.nflow * sizeof(Flow));
        if (arr) {
            size_t got = fread(arr, sizeof(Flow), hdr.nflow, f);
            for (size_t i = 0; i < got; i++)
                flow_prev_set(arr[i].h1, arr[i].bytes);
            free(arr);
        }
    }
    fclose(f);
}

static void save_local_state(const char *path, int64_t now, int first) {
    if (!first) {
        for (unsigned i = 0; i < ip_count; i++) {
            IPRec *r = ip_list[i];
            if (!r->has_local) continue;
            r->loc_tup += r->loc_dup;
            r->loc_tdn += r->loc_ddn;
        }
    }
    char tmp[1024];
    snprintf(tmp, sizeof(tmp), "%s.tmp.%ld", path, (long)getpid());
    FILE *sf = fopen(tmp, "wb");
    if (!sf) return;
    StateHdr hdr;
    memset(&hdr, 0, sizeof(hdr));
    memcpy(hdr.magic, "LCLv2\0\0\0", 8);
    hdr.ts = (uint64_t)now;
    fwrite(&hdr, sizeof(hdr), 1, sf);
    uint32_t ntot = 0;
    for (unsigned i = 0; i < ip_count; i++) {
        IPRec *r = ip_list[i];
        if (r->loc_tup < 1 && r->loc_tdn < 1 && r->loc_rup < 1 && r->loc_rdn < 1) continue;
        uint16_t len = (uint16_t)strlen(r->ip);
        fwrite(&len, sizeof(len), 1, sf);
        fwrite(r->ip, 1, len, sf);
        fwrite(&r->loc_tup, sizeof(r->loc_tup), 1, sf);
        fwrite(&r->loc_tdn, sizeof(r->loc_tdn), 1, sf);
        fwrite(&r->loc_rup, sizeof(r->loc_rup), 1, sf);
        fwrite(&r->loc_rdn, sizeof(r->loc_rdn), 1, sf);
        ntot++;
    }
    uint32_t nflow = cur_n;
    Flow *out = malloc((size_t)(nflow ? nflow : 1) * sizeof(Flow));
    if (out) {
        for (uint32_t k = 0; k < nflow; k++) out[k] = flow_cur[cur_slots[k]];
        if (nflow) fwrite(out, sizeof(Flow), nflow, sf);
        free(out);
    }
    hdr.ntot = ntot;
    hdr.nflow = nflow;
    fseek(sf, 0, SEEK_SET);
    fwrite(&hdr, sizeof(hdr), 1, sf);
    fclose(sf);
    rename(tmp, path);
}

static void parse_line(char *line, int64_t pts);

static void add_local_traffic(int64_t now) {
    local_dt = 1;
    const char *lstate = getenv("LUSION_CLIENT_TRAFFIC_LOCAL_STATE");
    if (!lstate || !*lstate) lstate = "/tmp/lusion-client-traffic.local.state";
    long long min_interval = 12;
    const char *interval_env = getenv("LUSION_LOCAL_MIN_INTERVAL");
    if (interval_env && *interval_env) {
        long long v = atoll(interval_env);
        if (v >= 0) min_interval = v;
    }
    int64_t pts = 0;
    load_local_state(lstate, &pts);
    /* The flowtable path is cheap; the router-local proxy scan parses the
     * whole conntrack table. Reuse the last local totals/rates until the
     * next interval so an ordinary 6 s poll only scans every 12 s. */
    if (min_interval > 0 && pts > 0 && now - pts < min_interval)
        return;
    collect_local_ips();
    if (local_ip_n == 0) return;
    const char *ct = getenv("LUSION_CT_FILE");
    if (!ct || !*ct) ct = "/proc/net/nf_conntrack";
    FILE *ctf = fopen(ct, "r");
    if (!ctf) {
        ct = "/proc/net/ip_conntrack";
        ctf = fopen(ct, "r");
    }
    if (!ctf) return;
    cur_n = 0;
    local_mode = 1;
    char line[2048];
    while (fgets(line, sizeof(line), ctf)) parse_line(line, pts);
    fclose(ctf);
    local_mode = 0;
    int first = (pts <= 0);
    int64_t dt = now - pts;
    if (dt < 1) dt = 1;
    local_dt = dt;
    for (unsigned i = 0; i < ip_count; i++) {
        IPRec *r = ip_list[i];
        if (!r->has_local) continue;
        r->loc_rup = first ? 0 : r->loc_dup / (uint64_t)dt;
        r->loc_rdn = first ? 0 : r->loc_ddn / (uint64_t)dt;
    }
    save_local_state(lstate, now, first);
}

typedef struct {
    const char *src, *dst, *sport, *dport, *type, *code, *id;
    uint64_t bytes;
    int has_src;
} Tuple;

static uint64_t build_flow_key(const char *proto1, const char *proto2, int d, const Tuple *tp) {
    uint64_t h1;
    key_begin(&h1);
    char dstr[2] = { (char)('0' + d), 0 };
    key_part(&h1, proto1, 1);
    key_part(&h1, proto2, 1);
    key_part(&h1, dstr, 1);
    key_part(&h1, tp->src, 1);
    key_part(&h1, tp->dst, 1);
    key_part(&h1, tp->sport ? tp->sport : "", 1);
    key_part(&h1, tp->dport ? tp->dport : "", 1);
    key_part(&h1, tp->type ? tp->type : "", 1);
    key_part(&h1, tp->code ? tp->code : "", 1);
    key_part(&h1, tp->id ? tp->id : "", 0);
    key_finish(&h1);
    return h1;
}

static uint64_t flow_delta_and_record(uint64_t h1, uint64_t b, int64_t pts) {
    uint64_t delta = 0;
    Flow *pf = flow_prev_find(h1);
    if (pf) {
        if (b >= pf->bytes) delta = b - pf->bytes;
        else delta = b;
    } else if (pts > 0) {
        delta = b;
    }
    flow_cur_set(h1, b);
    return delta;
}

static void parse_line(char *line, int64_t pts) {
    int is_v6 = !strncmp(line, "ipv6 ", 5);
    char *p = line;
    const char *proto1 = NULL, *proto2 = NULL;
    int tokidx = 0;
    Tuple t[2];
    memset(t, 0, sizeof(t));
    int dir = 0;
    while (*p) {
        while ((unsigned char)*p && (unsigned char)*p <= ' ') p++;
        if (!*p) break;
        char *start = p;
        while ((unsigned char)*p > ' ') p++;
        char *next = *p ? p + 1 : p;
        *p = 0;
        int stop_after = 0;
        if (tokidx == 0) {
            proto1 = start;
        } else if (tokidx == 2) {
            proto2 = start;
        } else if (tokidx > 2) {
            char c = start[0];
            if (c == 's') {
                if (start[1] == 'r' && start[2] == 'c' && start[3] == '=') {
                    if (t[dir].has_src) dir = 1;
                    t[dir].src = start + 4;
                    t[dir].has_src = 1;
                } else if (start[1] == 'p' && start[2] == 'o' && start[3] == 'r' && start[4] == 't' && start[5] == '=') {
                    t[dir].sport = start + 6;
                }
            } else if (c == 'd') {
                if (start[1] == 's' && start[2] == 't' && start[3] == '=') {
                    t[dir].dst = start + 4;
                } else if (start[1] == 'p' && start[2] == 'o' && start[3] == 'r' && start[4] == 't' && start[5] == '=') {
                    t[dir].dport = start + 6;
                }
            } else if (c == 'b' && start[1] == 'y' && start[2] == 't' && start[3] == 'e' && start[4] == 's' && start[5] == '=') {
                uint64_t v = 0; const char *q = start + 6;
                while (*q >= '0' && *q <= '9') { v = v * 10 + (uint64_t)(*q - '0'); q++; }
                t[dir].bytes = v;
                if (dir == 1) stop_after = 1;
            } else if (c == 't' && start[1] == 'y' && start[2] == 'p' && start[3] == 'e' && start[4] == '=') {
                t[dir].type = start + 5;
            } else if (c == 'c' && start[1] == 'o' && start[2] == 'd' && start[3] == 'e' && start[4] == '=') {
                t[dir].code = start + 5;
            } else if (c == 'i' && start[1] == 'd' && start[2] == '=') {
                t[dir].id = start + 3;
            }
        }
        tokidx++;
        if (stop_after) break;
        p = next;
    }
    if (!proto1 || !proto2) return;
    if (local_mode) {
        if (is_v6) return;
        for (int d = 0; d <= 1; d++) {
            if (!t[d].src || !t[d].dst || !t[d].src[0] || !t[d].dst[0]) continue;
            const char *up_ip = NULL, *dn_ip = NULL;
            if (is_client_ip(t[d].src) && is_local_ip(t[d].dst)) up_ip = t[d].src;
            else if (is_client_ip(t[d].dst) && is_local_ip(t[d].src)) dn_ip = t[d].dst;
            if (!up_ip && !dn_ip) continue;
            uint64_t h1 = build_flow_key(proto1, proto2, d, &t[d]);
            uint64_t delta = flow_delta_and_record(h1, t[d].bytes, pts);
            if (up_ip) {
                IPRec *r = get_ip(up_ip);
                if (r) {
                    r->has_local = 1;
                    if (delta > 0) r->loc_dup += delta;
                }
            }
            if (dn_ip) {
                IPRec *r = get_ip(dn_ip);
                if (r) {
                    r->has_local = 1;
                    if (delta > 0) r->loc_ddn += delta;
                }
            }
        }
        return;
    }
    int valid[2] = {0, 0};
    const char *src_key[2] = {NULL, NULL}, *dst_key[2] = {NULL, NULL};
    int any_client = 0;
    for (int d = 0; d <= 1; d++) {
        valid[d] = t[d].src && t[d].dst && t[d].src[0] && t[d].dst[0];
        if (!valid[d]) continue;
        src_key[d] = client_key(t[d].src, is_v6);
        dst_key[d] = client_key(t[d].dst, is_v6);
        if (src_key[d] || dst_key[d]) any_client = 1;
    }
    if (!any_client) return;
    for (int d = 0; d <= 1; d++) {
        if (!valid[d]) continue;
        const char *up_ip = src_key[d];
        const char *dn_ip = dst_key[d];
        if (!up_ip && !dn_ip) {
            /* Hardware offload/NAT can replace the reply tuple's LAN endpoint
             * with the WAN address. Attribute that reply direction to the LAN
             * client found in the opposite tuple. */
            int o = 1 - d;
            if (valid[o]) {
                if (src_key[o] && !dst_key[o])
                    dn_ip = src_key[o];
                else if (dst_key[o] && !src_key[o])
                    up_ip = dst_key[o];
            }
        }
        if (!up_ip && !dn_ip) continue;
        uint64_t h1 = build_flow_key(proto1, proto2, d, &t[d]);
        uint64_t delta = flow_delta_and_record(h1, t[d].bytes, pts);
        if (delta > 0) {
            if (up_ip) {
                IPRec *rs = get_ip(up_ip);
                if (rs) rs->dup += delta;
            }
            if (dn_ip) {
                IPRec *rd = get_ip(dn_ip);
                if (rd) rd->ddn += delta;
            }
        }
    }
}
int main(void) {
    const char *state = getenv("LUSION_CLIENT_TRAFFIC_STATE");
    if (!state || !*state) state = "/tmp/lusion-client-traffic.state";
    int64_t now = (int64_t)time(NULL);
    const char *fake_now = getenv("LUSION_CLIENT_TRAFFIC_NOW");
    if (fake_now && *fake_now) now = (int64_t)atoll(fake_now);

    read_known();

    /* Preferred source: kernel flowtable per-client accounting, the same data
     * behind the stock Online Hosts overview. It is sampled continuously by
     * the kernel and retains totals while no LuCI page is polling. */
    const char *ft_path = getenv("LUSION_FLOWTABLE_CLIENTS_FILE");
    if (!ft_path || !*ft_path) ft_path = "/proc/net/nf_flowtable_clients";
    if (read_flowtable(ft_path) > 0) {
        add_local_traffic(now);
        printf("{\"available\":true,\"source\":\"flowtable\",\"ts\":%lld,\"ips\":{", (long long)now);
        int c = 0;
        for (unsigned i = 0; i < ip_count; i++) {
            IPRec *r = ip_list[i];
            if (!r->absolute && !r->has_local) continue;
            double up = (r->absolute ? (double)r->dup : 0.0) +
                        (double)r->loc_rup;
            double dn = (r->absolute ? (double)r->ddn : 0.0) +
                        (double)r->loc_rdn;
            uint64_t tu = (r->absolute ? r->tup : 0) + r->loc_tup;
            uint64_t td = (r->absolute ? r->tdn : 0) + r->loc_tdn;
            if (up < 1 && dn < 1 && tu < 1 && td < 1) continue;
            printf("%s\"%s\":{\"download_bytes_per_sec\":%.0f,\"upload_bytes_per_sec\":%.0f,\"total_download\":%.0f,\"total_upload\":%.0f}",
                   c++ ? "," : "", r->ip, dn, up, (double)td, (double)tu);
        }
        printf("}}\n");
        return 0;
    }

    const char *ct = getenv("LUSION_CT_FILE");
    if (!ct || !*ct) ct = "/proc/net/nf_conntrack";
    FILE *ctf = fopen(ct, "r");
    if (!ctf) {
        ct = "/proc/net/ip_conntrack";
        ctf = fopen(ct, "r");
    }
    if (!ctf) {
        fputs("{\"available\":false,\"ips\":{}}\n", stdout);
        return 0;
    }
    read_v6_neighbors();
    read_v6_routes();
    int64_t pts = 0;
    load_state(state, &pts);

    char line[2048];
    while (fgets(line, sizeof(line), ctf)) parse_line(line, pts);
    fclose(ctf);

    int first = (pts <= 0);
    int64_t dt = now - pts;
    if (dt < 1) dt = 1;

    /* update totals and build binary state atomically */
    uint32_t ntot = 0;
    char tmpstate[1024];
    snprintf(tmpstate, sizeof(tmpstate), "%s.tmp.%ld", state, (long)getpid());
    FILE *sf = fopen(tmpstate, "wb");
    if (sf) {
        StateHdr hdr;
        memset(&hdr, 0, sizeof(hdr));
        memcpy(hdr.magic, "LCTv4\0\0\0", 8);
        hdr.ts = (uint64_t)now;
        /* reserve header, write totals and flows, then seek back to patch counts */
        fwrite(&hdr, sizeof(hdr), 1, sf);
        for (unsigned i = 0; i < ip_count; i++) {
            IPRec *r = ip_list[i];
            if (!first) { r->tup += r->dup; r->tdn += r->ddn; }
            if (r->tup > 0 || r->tdn > 0) {
                uint16_t len = (uint16_t)strlen(r->ip);
                fwrite(&len, sizeof(len), 1, sf);
                fwrite(r->ip, 1, len, sf);
                fwrite(&r->tup, sizeof(r->tup), 1, sf);
                fwrite(&r->tdn, sizeof(r->tdn), 1, sf);
                ntot++;
            }
        }
        uint32_t nflow = cur_n;
        Flow *out = malloc((size_t)(nflow ? nflow : 1) * sizeof(Flow));
        if (out) {
            for (uint32_t k = 0; k < nflow; k++) out[k] = flow_cur[cur_slots[k]];
            if (nflow) fwrite(out, sizeof(Flow), nflow, sf);
            free(out);
        }
        hdr.ntot = ntot; hdr.nflow = nflow;
        fseek(sf, 0, SEEK_SET);
        fwrite(&hdr, sizeof(hdr), 1, sf);
        fclose(sf);
        rename(tmpstate, state);
    }

    printf("{\"available\":true,\"source\":\"conntrack\",\"ts\":%lld,\"ips\":{", (long long)now);
    int c = 0;
    for (unsigned i = 0; i < ip_count; i++) {
        IPRec *r = ip_list[i];
        double rup = first ? 0 : (double)r->dup / (double)dt;
        double rdn = first ? 0 : (double)r->ddn / (double)dt;
        uint64_t tu = r->tup, td = r->tdn;
        if (rup < 1 && rdn < 1 && tu < 1 && td < 1) continue;
        printf("%s\"%s\":{\"download_bytes_per_sec\":%.0f,\"upload_bytes_per_sec\":%.0f,\"total_download\":%.0f,\"total_upload\":%.0f}",
               c++ ? "," : "", r->ip, rdn, rup, (double)td, (double)tu);
    }
    printf("}}\n");
    return 0;
}