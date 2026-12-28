# AGENTS.md

Working notes for anyone changing this repository. Read this before editing code; most of it was learned from breaking a live router.

## What this is

`zora` (`zora-core` and `luci-theme-zora`) is a decoupled OpenWrt console for access control, 4-way telemetry, passive AppID and QoS, WireGuard management, and SHA-256 verified hot updates. Repository: `https://github.com/rheatin/zora`.

## Branches

| Branch | Meaning |
|---|---|
| `main` | Stable `v3.10.x` production branch with a 14-card dashboard, 19 Lua 5.1 modules, and capability-adaptive `zora-core` + `luci-theme-zora` |
| `v4/rust-ebpf-core` | Next-generation `v4.0` pure-Rust + CO-RE eBPF (`zorad`) development branch — **M3 code-complete (`162/162` RPCs + Tokio background schedulers + `--read-only` shadow mode)**: single static musl binary, dual transport (`zora-ubus` + `axum 0.8` `:9530` External Panel API), passive TCX L2/L3 eBPF (`aya`) coexisting with `honk`. See `docs/v4-architecture.md` |

## The router this runs on

```
OpenWrt 25.12.6 · kernel 6.12.112 · x86_64 · 2 GB RAM (keep at 2 GB)
package manager: apk (not opkg) · nftables 1.1.6 · iproute2 6.18 + libbpf
lucky (reverse proxy) on :1443 · honk (eBPF TPROXY) · wg-home (sing-box)
qosmate: hfsc + cake on pppoe-wan / ifb-pppoe-wan (do not modify upstream scripts)
```

Persistent state lives in `/etc/zora/*.json`, and `/etc/zora/version` holds the single version string `3.1.0`. High-frequency samples live in `/tmp/zora-*` on tmpfs to prevent flash wear. Direct router SSH runs on port `8622`; verify file permissions and LF line endings when deploying manually via `scp` or `ssh`. Neither `zora-core` nor `luci-theme-zora` has a build step.

## Non-negotiable constraints

1. Never interrupt the LAN. Do not run `fw4 reload`, `dnsmasq restart`, or any service restart on a scheduled path. A scheduled feed refresh once reloaded the firewall and broke LAN connectivity.
2. Never block a trusted proxy. Every reverse-proxied service sits behind the address in `trusted_proxies.json`.
3. Reconcile derived artifacts instead of appending. Recompute QoS nft sets and the honk bypass include from scratch on every apply so deleting a rule deletes its entries.
4. Keep every state and kernel mismatch fixable from the UI rather than requiring SSH.

## Environment traps that have already bitten

| Trap | Symptom | Rule |
|---|---|---|
| Lua 5.1 has no bitwise operators | `unexpected symbol near '<'` | Use arithmetic such as `math.floor(a / size)` |
| `gmatch("[^;]*")` double-matches consecutive separators | Fields shift by one | Split with `(s .. ";"):gmatch("([^;]*);")` |
| `""` is truthy in Lua | Device-only rule renders as `ip daddr 0.0.0.0` | Test `x ~= ""` explicitly |
| `find("%.", 1, true)` searches for literal `%.` | Domain validation always fails | Use `find(".", 1, true)` |
| rpcd runs with a restrictive umask | Written files get mode `600` and dnsmasq ignores them | Run `chmod 644` on any file dnsmasq must read |
| Python on Windows writes CRLF | `#!/usr/bin/env lua\r` breaks the rpcd plugin | Normalize every edited file to LF |
| rpcd plugin has a CRLF shebang | `ubus list zora.core` returns nothing and calls return `Not found` with no log line | Strip `\r\n` before `scp` and verify with `head -1 \| hexdump -C` |
| Running the plugin with plain `lua` | Process hangs forever reading stdin | Always pass `< /dev/null` when invoking directly |
| dnsmasq drops the AD bit | `dnscheck.tools` marks every DNSSEC row as FAIL even when upstream validates | Append `proxy-dnssec` to `/etc/dnsmasq.conf` because UCI `proxy_dnssec` is ignored, then restart dnsmasq |
| honk exits on NFQUEUE netlink errors | `NFQUEUE listener failed: unexpected netfilter netlink message`; procd stops respawning after 5 tries per hour and DNS and proxy stop | Keep `/etc/init.d/honk-watch` polling every 30s to restart honk instead of relying on procd alone |
| tar deploy from the workspace | Static web assets return `403 Forbidden` and LuCI breaks | Run `chmod 644` on web assets and `755` on directories after every deploy because uhttpd runs as non-root |
| `git reset --hard` moves the working tree | The next `scp` deploys stale code to the router | Check `git status` before deploying |
| `/etc/nftables.d/*.nft` is included inside the fw4 table | A `table` declaration causes a syntax error and fw4 drops every rule | Put only bare chains and sets in `/etc/nftables.d/*.nft` and put standalone tables elsewhere |
| Lua 5.1 allows 200 locals per chunk | `main function has more than 200 local variables` and the app disappears | Store new state on an existing table such as `IDX.*` instead of adding locals |
| Local functions must be declared before use | Calls bind to a nil global and fail with `No response` | Forward-declare local functions at the top of the file |

## Architecture and module layout

### Backend (`root/usr/lib/lua/zora/`, 17 Lua 5.1 modules)

- `apps.lua` and `app_presets.lua` manage passive AppID signatures, seeding, and presets.
- `devices.lua` and `presence.lua` manage device discovery, alias merging, and 15-second transition-only presence sampling (`devicetimeline`), which stores hot state in `/tmp/zora-presence.json` and checkpoints every 900 seconds to `/etc/zora/presence.json`.
- `dnslearn.lua` and `domains.lua` parse passive UDP/53 responses and maintain the Dnsmasq domain blocklist.
- `feeds.lua` downloads external blocklist feeds and reconciles nftables sets without reloading fw4.
- `json.lua`, `net.lua`, and `system.lua` handle atomic JSON persistence, IP/MAC/CIDR normalization, `ip2region` GeoIP lookups, and system probes.
- `modules.lua` handles capability discovery (`capabilities`), batched dashboard snapshots (`modules_snapshot`), and backend data builders (`proxymap`, `proxyledger`, `wanpulse`, `liveflows`, `ingressradar`, `dnsradar`, `autodirectview`).
- `nft.lua` syncs standalone nftables tables (`inet zora_block`, `inet zora_limit`, `inet zora_tag`).
- `notify.lua` dispatches Bark, Telegram, and Webhook alerts with per-rule cooldowns.
- `proxy.lua` adapts `honk`, `openclash`, `singbox`, and direct-only `none` modes.
- `traffic.lua` tracks 4-way traffic, a 90-point 2-second ring in `/tmp/zora-traffic-live.json`, hourly and daily trends, per-device rate limits, and soft conntrack hysteresis limits.
- `version.lua` reads `/etc/zora/version` (`3.1.0`) and manages update manifest and SHA-256 verification metadata for `/usr/sbin/zora-update` (`updatecheck`, `updateapply`, `updatestatus`).
- `wg.lua` manages the `wg-home` (`sing-box`) WireGuard endpoint and peers.

### Frontend (`luci-theme-zora/`)

- Zero-build theme shell in `ucode/template/themes/zora/{header,footer,sysauth}.ut` and flat Light and Dark token CSS in `htdocs/luci-static/zora/{cascade.css,logo.svg}`.
- Vanilla JS LuCI `baseclass` modules under `htdocs/luci-static/resources/`: `menu-zora.js`, `view/zora/overview.js` (14 cards across 6 rows, 13 visible by default), and `zora/{rpc,i18n,widgets,live_chart,proxy_map,device_timeline,settings,qrcode}.js`.
- Card titles use short 1-word English labels (`Clients`, `Gateway`, `Real-Time`, `Topology`, `Activity`, `History`, `Latency`, `Apps`, `Flows`, `Direct`, `Security`, `Domains`, `Curfew`, `QoS`) and concise Chinese labels switched live by `zora/i18n.js`, persisted in `localStorage` and `/etc/zora/ui_prefs.json`.
- `luci-theme-bootstrap` remains installed as the Theme Fallback.

### Kernel nftables tables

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

DSCP values map to HFSC classes as follows:

- `ef` and `cs5` map to `1:11`
- `cs4` and `af41` map to `1:12`
- `cs0` maps to `1:13`
- `af11` and `cs2` map to `1:14`
- `cs1` maps to `1:15`

## Proxied traffic shaping limit

honk terminates every intercepted TCP connection and opens its own outbound socket. Any DSCP value marked on a client packet never reaches the WAN because honk generates a fresh outbound skb.

Per-app DSCP therefore applies only to traffic that bypasses honk, such as game UDP and flows resolved to a real address. Testing under OpenClash measured 930 marked packets on the LAN leg and zero `tos 0x80` packets on `pppoe-wan`; honk shares this kernel behavior.

Do not promise per-app shaping for proxied apps. The only viable choices are assigning a separate honk outbound per app or accepting the limit.

## Application identification

honk replaces OpenClash on this router and changes the telemetry source:

- The native API (`/api/v1/connections`, `127.0.0.1:9527`) reports the real client address, domain, outbound group, and byte counters. Because `dial_mode: domain++` preserves real destination addresses, no fake-IP reversal or conntrack join is needed.
- Proxied flows bypass conntrack. honk intercepts with eBPF TPROXY, so `/proc/net/nf_conntrack` records direct traffic only. Accounting built solely on conntrack silently drops every proxied byte.
- Short connections live roughly ten seconds. A 55-second poll misses most of them, so `zora-watch` runs `honkpoll` every 2 seconds and accumulates deltas in `/tmp/zora-honk-pending.json`, `qosrefresh` flushes every 10 seconds, `wanpulsesample` and `presence.sample` run every 15 seconds, and `tick` runs periodic maintenance every 55 seconds.
- The two honk APIs do not share connection IDs. Node names appear only in the Clash-compatible `/connections` endpoint (`chains[1]` is the leaf and `chains[#]` is the group), while the native API leaves `chain` empty. Join both feeds on the four-tuple `srcIP:srcPort|dstIP:dstPort` rather than `id`.
- Match applications by hostname or address only. Port-only guesses create false positives; `tcp/6000-9000` carries Home Assistant, access points, and torrent clients, which once misattributed 8 MB of Home Assistant traffic to King of Glory.
- Payload fingerprints (`00:33|1:66|02:00|03:0a`) run every 5 minutes via tcpdump on candidate ports only and capture 96 bytes for at most 250 packets. A match promotes a port candidate to a learned address.

## Verification recipes

```sh
# health and QoSmate 5-tier read-only summary
ubus call zora.core selfcheck
ubus call zora.core syshealth

# capability discovery and dashboard snapshot
ubus call zora.core capabilities
ubus call zora.core modules_snapshot '{"wants":"live_chart,proxy_map,device_timeline"}'
ubus call zora.core proxymap
ubus call zora.core devicetimeline

# state vs kernel (standalone table)
ubus call zora.core iplist '{"limit":"0"}'
nft list set inet zora_block blocked_ip4

# verify the pure DSCP tagger fired
nft list table inet zora_tag | grep 'ip dscp'

# dual-source 4-way traffic (direct/proxy x in/out)
ubus call zora.core trafficlive '{"range":"today"}'

# feed refresh must not rebuild the ruleset
nft -a list set inet zora_block blocked_ip4 | grep -o 'handle [0-9]*'   # before/after

# verify the honk poller is alive and seeing flows
ubus call zora.core honkpoll
ls -lh /tmp/zora-traffic-* /tmp/zora-presence.json

# version and hot update check
cat /etc/zora/version
ubus call zora.core updatecheck
```

## Style

Write terse code with comments that explain why. Do not add new dependencies without asking. Delete dead code instead of keeping it behind a flag.
