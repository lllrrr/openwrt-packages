# Kernel, nftables, eBPF & Telemetry Traps

Read this before editing nftables rules, `dnsmasq` integration, QoS/DSCP tagging, `zora-ebpf`, `dns_fallback.rs`, `zora-ctnetlink`, or `honk` telemetry.

## Traps that have already bitten

| Trap | Symptom | Rule |
|---|---|---|
| `/etc/nftables.d/*.nft` is included inside the fw4 table | A `table` declaration causes a syntax error and fw4 drops every rule | Put only bare chains and sets in `/etc/nftables.d/*.nft`; standalone tables live elsewhere and are loaded via `nft -f` |
| dnsmasq drops the AD bit | `dnscheck.tools` marks every DNSSEC row as FAIL even when upstream validates | Append `proxy-dnssec` to `/etc/dnsmasq.conf` because UCI `proxy_dnssec` is ignored, then restart dnsmasq |
| dnsmasq ignores mode `600` include files | Blocklist silently not loaded | `zorad` writes dnsmasq-visible files `0644`; verify after any manual deploy |
| honk exits on NFQUEUE netlink errors | `NFQUEUE listener failed: unexpected netfilter netlink message`; procd stops respawning after 5 tries per hour and DNS/proxy stop | Keep `/etc/init.d/honk-watch` polling every 30s to restart honk instead of relying on procd alone |
| eBPF BTF stripped from `.bpf.o` | `aya` cannot load TCX programs or verifier rejects | Compile with `clang -O2 -g -target bpf -mcpu=v3` and never `llvm-strip -g` the BPF object |
| `PACKET_IGNORE_OUTGOING` unsupported | Linux 5.15 AF_PACKET fallback setsockopt fails | Ignore `ENOPROTOOPT` on the optional socket option; keep cBPF filter masks aligned with `extract_udp53_dns_payload` |
| Linux 6.6+ `sch_handle_ingress()` TCX `TC_ACT_OK` short-circuit | Foreign TCX ingress program (`honk-core`) returns `TC_ACT_OK (0)`, causing `sch_handle_ingress()` to return immediately and skip classic `qdisc ingress ffff:` (`ifb-zora-up` sees 0 pkt / 0 B), while `nf_conntrack` still counts pre-drop bytes if `nft` `limit_fwd` polices uploads | Query `bpf(BPF_PROG_QUERY=16, BPF_TCX_INGRESS=46)` in `tc_limit.rs`; when `prog_cnt > usize::from(zora_ebpf_on_dev)`, tear down `ifb-zora-up`/ingress filters and fall back uplink to `inet zora_limit` `limit_fwd` (downlink egress `htb 70:` is unaffected because egress qdisc runs after egress TCX), and subtract `zora-lim:up:<ip>` dropped bytes from conntrack `direct_up` in `honk_poll.rs`. Also exclude UCI `proto 'pppoe'` parent NICs (e.g. `eth1`) from `resolve_tc_lan_devs()` |

## Kernel nftables tables

```
nft table inet zora_block (/usr/share/nftables.d/ruleset-post/90-zora-block.nft)
  user_pre_input / user_pre_forward / user_ip_input / user_ip_forward (O(1) set counters)

nft table inet zora_limit (/usr/share/nftables.d/ruleset-post/92-zora-limit.nft)
  limit_fwd / limit_in / limit_out (per-device rate limit + hysteresis soft conntrack cap)

nft table inet zora_tag   (postrouting -160, pure DSCP tagger before qosmate)
  oifname != "pppoe-wan" return; auto-washes untrusted client DSCP to cs0 before tagging

nft table inet dscptag    (qosmate, postrouting mangle = -150)
  meta priority set ip dscp map @priomap  -> hfsc class
```

Per-device bandwidth shaping (`tc_limit.rs`, Scheme B):
- Downlink: `htb 70:` (`default 10` bypass class `70:10`, per-device `70:100+` + `fq_codel`) on LAN egress (`br-lan`), matching `u32` IPv4/IPv6 `dst` only (never touches `skb->mark`/`fwmark` or `pppoe-wan`/`ifb-pppoe-wan`). Refuses to replace any foreign root shaper (`htb 1:`, `cake`, `hfsc`, `tbf`). Unaffected by foreign TCX egress because egress qdisc enqueue runs after TCX.
- Uplink: selective `tc ingress` prio `710`/`711` `mirred egress redirect` (with prio `700`/`701` `action ok` LAN exemptions) onto `ifb-zora-up` (`htb 70:` + `fq_codel`) on non-PPPoE-parent LAN devices. `rpc/system.rs` excludes `ifb-zora*` from `qosmate` detection and `zora-ebpf` excludes all `ifb-*`.
- Automatic `nft_fallback` / `tc_partial`: if `tc`/`ifb` is unavailable, a foreign LAN qdisc exists, or `bpf(BPF_PROG_QUERY, BPF_TCX_INGRESS)` detects a foreign TCX ingress program (e.g. `honk-core` returning `TC_ACT_OK` on `br-lan`), falls back per-direction to `inet zora_limit` exact decimal `bytes/second` policing (resulting in `tc_partial` when downlink uses `tc HTB` and uplink uses `nft` `limit_fwd`), and `honk_poll.rs` subtracts `zora-lim:up:<ip>` dropped bytes from conntrack `direct_up` so UI speeds match true WAN egress; when `tc` uplink is active, `limit_in` still retains `zora-lim:up:*` as a guard for TPROXY uploads, and `zora-ctcap:*` always stays in `inet zora_limit`.

DSCP → HFSC classes:
- `ef` / `cs5` → `1:11`
- `cs4` / `af41` → `1:12`
- `cs0` → `1:13`
- `af11` / `cs2` → `1:14`
- `cs1` → `1:15`

## Proxied traffic shaping limit

honk terminates every intercepted TCP connection and opens its own outbound socket. Any DSCP value marked on a client packet never reaches the WAN because honk generates a fresh outbound skb.

Per-app DSCP therefore applies only to traffic that bypasses honk, such as game UDP and flows resolved to a real address. Testing under OpenClash measured 930 marked packets on the LAN leg and zero `tos 0x80` packets on `pppoe-wan`; honk shares this kernel behavior.

Do not promise per-app shaping for proxied apps. The only viable choices are assigning a separate honk outbound per app or accepting the limit.

## Application identification & live telemetry

- The native honk API (`/api/v1/connections`, `127.0.0.1:9527`) reports the real client address, domain, outbound group, and byte counters. Because `dial_mode: domain++` preserves real destination addresses, no fake-IP reversal or conntrack join is needed.
- Proxied flows bypass conntrack. honk intercepts with eBPF TPROXY, so `/proc/net/nf_conntrack` records direct traffic only. Accounting built solely on conntrack silently drops every proxied byte.
- Short connections live roughly ten seconds. The in-process scheduler runs `honkpoll` every 1s while a live 1s viewer is active and every 2s idle, `qosrefresh` every 10s, `wanpulsesample` + presence every 15s, and `tick` every 55s.
- The two honk APIs do not share connection IDs. Node names appear only in the Clash-compatible `/connections` endpoint (`chains[1]` is the leaf and `chains[#]` is the group), while the native API leaves `chain` empty. Join both feeds on the four-tuple `srcIP:srcPort|dstIP:dstPort` rather than `id`.
- Match applications by hostname or address only. Port-only guesses create false positives; `tcp/6000-9000` carries Home Assistant, access points, and torrent clients, which once misattributed 8 MB of Home Assistant traffic to King of Glory.
- Passive DNS uses eBPF TCX ringbuf capture on Linux 6.6+; on Linux 5.15 or `--no-ebpf`, `dns_fallback.rs` uses pure-Rust Linux `AF_PACKET` + cBPF UDP/53 capture (no `tcpdump` fork), falling back to dnsmasq `logread` lines when `CAP_NET_RAW` is unavailable.
