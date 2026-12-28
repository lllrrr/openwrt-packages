// SPDX-License-Identifier: Dual BSD/GPL
// zora_tcx.bpf.c — Read-only TCX observation for Zora v4 (L2 Ethernet/VLAN + L3 WG/TUN)
//
// CRITICAL INVARIANTS:
//   1. Every entrypoint MUST unconditionally return TCX_NEXT (-1) so downstream
//      TCX programs (including honk) ALWAYS execute. NEVER return TCX_PASS (0).
//   2. L2 entrypoints parse ethhdr (+ up to 2 802.1Q/802.1ad tags); L3 entrypoints
//      inspect the raw IP version nibble at offset 0 and NEVER touch ethhdr.
//   3. All packet reads use bpf_skb_load_bytes() for read-only, paged-skb safety.

#include <linux/bpf.h>
#include <linux/if_ether.h>
#include <linux/in.h>
#include <linux/ip.h>
#include <linux/ipv6.h>
#include <linux/udp.h>
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_endian.h>

#ifndef TCX_NEXT
#define TCX_NEXT (-1)
#endif

#ifndef ETH_P_IP
#define ETH_P_IP 0x0800
#endif

#ifndef ETH_P_IPV6
#define ETH_P_IPV6 0x86DD
#endif

#ifndef ETH_P_8021Q
#define ETH_P_8021Q 0x8100
#endif

#ifndef ETH_P_8021AD
#define ETH_P_8021AD 0x88A8
#endif

#ifndef IPPROTO_UDP
#define IPPROTO_UDP 17
#endif

#define DNS_PORT 53
#define DNS_MIN_HEADER 12
#define DNS_MAX_PAYLOAD 512

#ifndef barrier_var
#define barrier_var(var) asm volatile("" : "+r"(var))
#endif

enum global_stat_idx {
	STAT_L2_PACKETS = 0,
	STAT_L3_PACKETS = 1,
	STAT_DNS_EVENTS_SENT = 2,
	STAT_DNS_EVENTS_DROPPED = 3,
	STAT_V4_PACKETS = 4,
	STAT_V6_PACKETS = 5,
};

struct vlan_tag {
	__be16 tci;
	__be16 encap_proto;
};

struct ip_key {
	__u8 family;   /* 4 = IPv4, 6 = IPv6 */
	__u8 pad[3];
	__u8 addr[16]; /* IPv4 in addr[0..4] (NBO), remaining 12 bytes zeroed; IPv6 in addr[0..16] */
};

struct ip_counters {
	__u64 rx_bytes;
	__u64 tx_bytes;
	__u64 rx_pkts;
	__u64 tx_pkts;
};

struct dns_event {
	__u32 ifindex;                  /* offset 0 */
	__u32 src_ip;                   /* offset 4 (IPv4 network byte order, 0 for v6) */
	__u32 dst_ip;                   /* offset 8 (IPv4 network byte order, 0 for v6) */
	__u16 payload_len;              /* offset 12 */
	__u8  ip_ver;                   /* offset 14 (4 or 6) */
	__u8  pad;                      /* offset 15 */
	__u8  src_ip6[16];              /* offset 16 (IPv6 bytes, 0 for v4) */
	__u8  dst_ip6[16];              /* offset 32 (IPv6 bytes, 0 for v4) */
	__u8  payload[DNS_MAX_PAYLOAD]; /* offset 48 (512 bytes -> total 560 bytes) */
};

_Static_assert(sizeof(struct dns_event) == 48 + DNS_MAX_PAYLOAD,
	       "dns_event size must match Rust DNS_EVENT_HEADER_LEN + DNS_MAX_PAYLOAD");
_Static_assert(__builtin_offsetof(struct dns_event, payload) == 48,
	       "dns_event payload offset must be 48");

struct {
	__uint(type, BPF_MAP_TYPE_PERCPU_HASH);
	__uint(max_entries, 4096);
	__type(key, struct ip_key);
	__type(value, struct ip_counters);
} IP_STATS SEC(".maps");

struct {
	__uint(type, BPF_MAP_TYPE_PERCPU_ARRAY);
	__uint(max_entries, 6);
	__type(key, __u32);
	__type(value, __u64);
} GLOBAL_STATS SEC(".maps");

struct {
	__uint(type, BPF_MAP_TYPE_RINGBUF);
	__uint(max_entries, 256 * 1024);
} DNS_EVENTS SEC(".maps");

static __always_inline void bump_global(__u32 idx)
{
	__u64 *v = bpf_map_lookup_elem(&GLOBAL_STATS, &idx);
	if (v)
		*v += 1;
}

static __always_inline void account_ip(const struct ip_key *key, __u64 bytes, int is_ingress)
{
	struct ip_counters *c = bpf_map_lookup_elem(&IP_STATS, key);

	if (c) {
		if (is_ingress) {
			c->tx_bytes += bytes;
			c->tx_pkts += 1;
		} else {
			c->rx_bytes += bytes;
			c->rx_pkts += 1;
		}
		return;
	}

	struct ip_counters init = {};
	if (is_ingress) {
		init.tx_bytes = bytes;
		init.tx_pkts = 1;
	} else {
		init.rx_bytes = bytes;
		init.rx_pkts = 1;
	}

	if (bpf_map_update_elem(&IP_STATS, key, &init, BPF_NOEXIST) < 0) {
		c = bpf_map_lookup_elem(&IP_STATS, key);
		if (c) {
			if (is_ingress) {
				c->tx_bytes += bytes;
				c->tx_pkts += 1;
			} else {
				c->rx_bytes += bytes;
				c->rx_pkts += 1;
			}
		}
	}
}

static __always_inline void emit_dns_event(struct __sk_buff *skb,
					   __u32 dns_off,
					   __u16 udp_len,
					   __u8 ip_ver,
					   __u32 src_ip,
					   __u32 dst_ip,
					   const void *src_ip6,
					   const void *dst_ip6)
{
	if (udp_len < sizeof(struct udphdr) + DNS_MIN_HEADER)
		return;

	__u32 skb_len = skb->len;
	if (dns_off >= skb_len)
		return;

	__u32 avail = skb_len - dns_off;
	__u32 payload_len = (__u32)udp_len - (__u32)sizeof(struct udphdr);
	if (payload_len > avail)
		payload_len = avail;
	if (payload_len < DNS_MIN_HEADER)
		return;

	__u32 copy_len = payload_len;
	if (copy_len > DNS_MAX_PAYLOAD)
		copy_len = DNS_MAX_PAYLOAD;

	struct dns_event *ev = bpf_ringbuf_reserve(&DNS_EVENTS, sizeof(*ev), 0);
	if (!ev) {
		bump_global(STAT_DNS_EVENTS_DROPPED);
		return;
	}

	ev->ifindex = skb->ifindex;
	ev->payload_len = (__u16)copy_len;
	ev->ip_ver = ip_ver;
	ev->pad = 0;
	if (ip_ver == 6 && src_ip6 && dst_ip6) {
		ev->src_ip = 0;
		ev->dst_ip = 0;
		__builtin_memcpy(ev->src_ip6, src_ip6, 16);
		__builtin_memcpy(ev->dst_ip6, dst_ip6, 16);
	} else {
		ev->src_ip = src_ip;
		ev->dst_ip = dst_ip;
		__builtin_memset(ev->src_ip6, 0, 16);
		__builtin_memset(ev->dst_ip6, 0, 16);
	}

	/*
	 * Use a 64-bit register with an explicit barrier right before
	 * bpf_skb_load_bytes() so the BPF verifier tracks [12, 512] on the
	 * exact same register passed in R4 (no <<=32 / >>=32 register split).
	 */
	__u64 r4_len = copy_len;
	barrier_var(r4_len);
	if (r4_len < DNS_MIN_HEADER || r4_len > DNS_MAX_PAYLOAD) {
		bpf_ringbuf_discard(ev, 0);
		bump_global(STAT_DNS_EVENTS_DROPPED);
		return;
	}

	if (bpf_skb_load_bytes(skb, dns_off, ev->payload, r4_len) < 0) {
		bpf_ringbuf_discard(ev, 0);
		bump_global(STAT_DNS_EVENTS_DROPPED);
		return;
	}

	bpf_ringbuf_submit(ev, 0);
	bump_global(STAT_DNS_EVENTS_SENT);
}

static __always_inline void handle_l3(struct __sk_buff *skb,
				      __u32 l3_off,
				      __u16 proto,
				      int is_ingress)
{
	if (proto == ETH_P_IP) {
		bump_global(STAT_V4_PACKETS);

		struct iphdr iph;
		if (bpf_skb_load_bytes(skb, l3_off, &iph, sizeof(iph)) < 0)
			return;

		if (iph.version != 4)
			return;

		__u32 ihl = (__u32)iph.ihl * 4;
		if (ihl < sizeof(struct iphdr) || ihl > 60)
			return;

		/* On ingress, client src_ip uploads (tx); on egress, client dst_ip downloads (rx). */
		__u32 client_ip = is_ingress ? iph.saddr : iph.daddr;
		if (client_ip != 0) {
			struct ip_key key = {};
			key.family = 4;
			__builtin_memcpy(key.addr, &client_ip, sizeof(client_ip));
			account_ip(&key, (__u64)skb->len, is_ingress);
		}

		if (iph.protocol != IPPROTO_UDP)
			return;

		/* Skip trailing IPv4 fragments that do not carry a UDP header. */
		if ((bpf_ntohs(iph.frag_off) & 0x1FFF) != 0)
			return;

		__u32 l4_off = l3_off + ihl;
		struct udphdr udph;
		if (bpf_skb_load_bytes(skb, l4_off, &udph, sizeof(udph)) < 0)
			return;

		if (bpf_ntohs(udph.source) != DNS_PORT)
			return;

		emit_dns_event(skb,
			       l4_off + (__u32)sizeof(struct udphdr),
			       bpf_ntohs(udph.len),
			       4,
			       iph.saddr,
			       iph.daddr,
			       (const void *)0,
			       (const void *)0);
		return;
	}

	if (proto == ETH_P_IPV6) {
		bump_global(STAT_V6_PACKETS);

		struct ipv6hdr ip6h;
		if (bpf_skb_load_bytes(skb, l3_off, &ip6h, sizeof(ip6h)) < 0)
			return;

		if (ip6h.version != 6)
			return;

		struct ip_key key = {};
		key.family = 6;
		if (is_ingress)
			__builtin_memcpy(key.addr, &ip6h.saddr, sizeof(key.addr));
		else
			__builtin_memcpy(key.addr, &ip6h.daddr, sizeof(key.addr));

		__u8 any = 0;
#pragma unroll
		for (int i = 0; i < 16; i++)
			any |= key.addr[i];
		if (any != 0)
			account_ip(&key, (__u64)skb->len, is_ingress);

		if (ip6h.nexthdr != IPPROTO_UDP)
			return;

		__u32 l4_off = l3_off + (__u32)sizeof(struct ipv6hdr);
		struct udphdr udph;
		if (bpf_skb_load_bytes(skb, l4_off, &udph, sizeof(udph)) < 0)
			return;

		if (bpf_ntohs(udph.source) != DNS_PORT)
			return;

		emit_dns_event(skb,
			       l4_off + (__u32)sizeof(struct udphdr),
			       bpf_ntohs(udph.len),
			       6,
			       0,
			       0,
			       &ip6h.saddr,
			       &ip6h.daddr);
	}
}

static __always_inline int run_l2(struct __sk_buff *skb, int is_ingress)
{
	bump_global(STAT_L2_PACKETS);

	struct ethhdr eth;
	if (bpf_skb_load_bytes(skb, 0, &eth, sizeof(eth)) < 0)
		return TCX_NEXT;

	__u16 proto = bpf_ntohs(eth.h_proto);
	__u32 l3_off = sizeof(struct ethhdr);

#pragma unroll
	for (int i = 0; i < 2; i++) {
		if (proto == ETH_P_8021Q || proto == ETH_P_8021AD) {
			struct vlan_tag vt;
			if (bpf_skb_load_bytes(skb, l3_off, &vt, sizeof(vt)) < 0)
				return TCX_NEXT;
			proto = bpf_ntohs(vt.encap_proto);
			l3_off += sizeof(vt);
		}
	}

	if (proto == ETH_P_IP || proto == ETH_P_IPV6)
		handle_l3(skb, l3_off, proto, is_ingress);

	return TCX_NEXT;
}

static __always_inline int run_l3(struct __sk_buff *skb, int is_ingress)
{
	bump_global(STAT_L3_PACKETS);

	/* Raw L3 interface (ARPHRD_NONE, e.g. wg0/TUN): NO ethhdr at offset 0. */
	__u8 b0 = 0;
	if (bpf_skb_load_bytes(skb, 0, &b0, sizeof(b0)) < 0)
		return TCX_NEXT;

	__u8 ver = b0 >> 4;
	__u16 proto = 0;
	if (ver == 4)
		proto = ETH_P_IP;
	else if (ver == 6)
		proto = ETH_P_IPV6;
	else
		return TCX_NEXT;

	handle_l3(skb, 0, proto, is_ingress);
	return TCX_NEXT;
}

SEC("classifier/tcx_l2_ingress")
int tcx_l2_ingress(struct __sk_buff *skb)
{
	return run_l2(skb, 1);
}

SEC("classifier/tcx_l2_egress")
int tcx_l2_egress(struct __sk_buff *skb)
{
	return run_l2(skb, 0);
}

SEC("classifier/tcx_l3_ingress")
int tcx_l3_ingress(struct __sk_buff *skb)
{
	return run_l3(skb, 1);
}

SEC("classifier/tcx_l3_egress")
int tcx_l3_egress(struct __sk_buff *skb)
{
	return run_l3(skb, 0);
}

char LICENSE[] SEC("license") = "Dual BSD/GPL";
