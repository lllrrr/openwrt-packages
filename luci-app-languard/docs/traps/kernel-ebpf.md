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
