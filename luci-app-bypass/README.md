# luci-app-bypass

Gateway-level transparent traffic splitting for OpenWrt. This LuCI application combines two specialized components:

| Component | Role |
|---|---|
| **[BypassCore](https://github.com/kinmeic/BypassCore)** | Required transparent routing core with native WireGuard client outbound |
| **naiveproxy** | Naive HTTPS transport adapter and local SOCKS upstream |

The data plane uses **nftables/fw4** only. The LuCI frontend uses modern JavaScript views and does not require a Lua runtime.

> **BypassCore is mandatory.** It is the equivalent of Xray or sing-box in Passwall: it owns the transparent listener, rule matching, DNS behavior, observatory, and outbound decisions. NaiveProxy only provides the HTTPS transport and SOCKS upstream. If BypassCore is unavailable or fails to listen, the service fails closed; it never falls back to NaiveProxy.
>
> Source and releases: [kinmeic/BypassCore](https://github.com/kinmeic/BypassCore). The project can be built with `make build`; OpenWrt prebuilt archives are available from its releases.

## How it works

```text
LAN client
   │
nftables TPROXY/REDIRECT
   │
BypassCore (0.0.0.0:<REDIR_PORT>)
   ├── direct / block
   ├── NaiveProxy node → naiveproxy (127.0.0.1:<node_socks_port>) → Naive HTTPS server
   └── WireGuard node → in-process userspace WireGuard tunnel → WireGuard peer

DNS: dnsmasq :53 → BypassCore DNS :<dns_port>
       domestic/direct DNS → direct outbound
       remote DNS          → selected Naive SOCKS (TCP/DoT/DoH)
       Direct/node domains  → tagged domestic DNS
                            → native netlink writer → timed NFTSet elements
```

Each NaiveProxy or WireGuard node can use its own OpenWrt logical egress interface. The runtime resolves `wan`, `wan1`, `usbwan`, and similar interfaces through netifd, then installs destination-specific policy routes for the node endpoint addresses without overwriting mwan3/PBR packet marks. A blank WireGuard interface uses the system route; a blank NaiveProxy interface inherits Default Naive Interface.

## Direct IP List

Other Settings provides a Passwall2-style **Direct IP List**, stored in `/usr/share/bypass/direct_ip`. IPv4/IPv6 addresses, CIDR ranges, `geoip:CODE` entries, and `#` comments are supported. Entries are loaded into nftables sets before REDIRECT/TPROXY, so matching traffic does not enter BypassCore. The default list covers private, loopback, link-local, multicast, and reserved ranges.

## Dependencies

This application supports fw4/nftables only.

- Required: `ca-bundle curl ip-full resolveip libubox nftables kmod-nft-nat kmod-nft-tproxy kmod-nft-socket`
- `INCLUDE_NaiveProxy` → `naiveproxy`
- `INCLUDE_Geoview` → `geoview`
- `INCLUDE_V2ray_Geo` → `v2ray-geoip` and `v2ray-geosite`

BypassCore is intentionally not an automatic package dependency because it is maintained as an independent project and is not available in the official OpenWrt feeds. Install the matching package from the [BypassCore releases](https://github.com/kinmeic/BypassCore/releases), or place the Linux executable at `/usr/bin/bypasscore`.

This source revision requires a BypassCore build with configuration schema 5 and the advertised integration capabilities. Startup verifies the machine-readable capability contract rather than relying only on the version string. The integration uses explicit DNS server outbounds, the native final routing outbound, structured readiness, the local Unix-socket control plane, BypassCore's native DNS-result NFTSet writer, outbound-aware TCP/URL probes, and native WireGuard client outbound. Node latency tests need no `tcping` package. WireGuard tests reuse the active core outbound; NaiveProxy URL tests retain their isolated short-lived adapter.

ChinaDNS-NG is no longer required or started. BypassCore applies exact/full/substring/regexp/Geosite DNS policies itself, then writes accepted tagged A/AAAA results directly through netlink. The target sets are validated for family, address type, and timeout support before dnsmasq is handed over; new elements expire with their DNS TTL.

## Build and install

Place this directory in an OpenWrt source tree, for example under `feeds/luci/applications/luci-app-bypass`, then run:

```sh
make menuconfig
make package/feeds/luci/luci-app-bypass/compile V=s
opkg install luci-app-bypass_*.ipk
```

After installation:

1. Install a compatible BypassCore build for the router architecture from its [releases](https://github.com/kinmeic/BypassCore/releases).
2. Install NaiveProxy when using NaiveProxy nodes; WireGuard nodes do not need an external protocol process.
3. Install `v2ray-geoip`/`v2ray-geosite`, or place `geoip.dat` and `geosite.dat` under `/usr/share/v2ray/`.
4. Open LuCI → Services → Bypass, configure nodes and egress interfaces, then enable the service.

## Configuration highlights

- **Node Config**: supports NaiveProxy HTTPS and native WireGuard client nodes. Each WireGuard node has one remote peer (its outbound server); private keys and preshared keys can be generated from the form.
- **Shunt Rule**: choose Close, Default Node, Direct Connection, Blackhole, or a specific NaiveProxy/WireGuard node. Drag order is persisted explicitly; the virtual Default row remains the final catch-all and is stored in `global_rules.default_node`.
- **Other Settings**: configure TCP redirection, UDP No Redir Ports, IPv6 TProxy, ICMP handling, and Direct IP List.
- **Rule Manage**: maintain the ordered shunt-rule list and optional GeoIP/Geosite update schedule. Domain and IP/CIDR lists may coexist in one section; they are emitted as adjacent independent matchers with the same outbound.
- **Built-in rule priority**: fresh configurations start with `AdBlock`, `Anthropic`, `China`, `AI`, `DirectGame`, `GFW`, and `Microsoft`, in that highest-to-lowest priority order. Anthropic, AI, GFW, and Microsoft inherit the virtual Default outbound; AdBlock blocks, while China and DirectGame connect directly.
- **Runtime upgrades**: the always-on lightweight watcher fingerprints the installed BypassCore and NaiveProxy executables and compares them with each running native process image. It waits for APK's package transaction to finish before restarting and retries a failed full restart up to three times. Disabling process-health supervision does not disable upgrade detection.
- **Large clock corrections**: when Bypass is already ready, an NTP step of at least 120 seconds restarts the service so TLS-based node connections can establish fresh handshakes against the corrected system time.
- **Geo View**: query domain/IP matches against installed GeoIP and Geosite data.

When no WireGuard node is active, forwarded external UDP remains blocked because NaiveProxy does not support SOCKS5 UDP association. With a WireGuard node active, UDP is transparently captured by a dedicated BypassCore TProxy inbound; rules sent to NaiveProxy still fail closed. Explicit UDP No Redir Ports are always sent directly and may expose the real egress IP.

## Runtime architecture

BypassCore is the required transparent routing core; there is no legacy NaiveProxy core mode or automatic fallback. The service does not install transparent OUTPUT rules for router-local applications, avoiding recursive interception of direct outbound sockets.

The generated schema-5 configuration assigns every emitted matcher a stable `ruleTag` (dual-list sections use `<section>:domain` and `<section>:ip`), expresses the virtual Default row through `routing.finalOutboundTag`, routes each DNS server through its own `outboundTag`, and maps selected server tags to IPv4/IPv6 NFTSets. Each WireGuard node's single remote peer runs inside BypassCore and participates in the same transactional snapshot lifecycle. Status, route explanation, DNS resolution, NFTSet health, Observatory data, and readiness are read from the running core over a mode-0600 Unix socket, avoiding duplicate GeoData and DNS initialization for diagnostics.

Reload classifies configuration changes by ownership. Routing, DNS policies, and DNS-result NFTSet mappings are sent through BypassCore's transactional snapshot reload; candidate sets are probed before the core swaps snapshots. A standalone fw4 reload and the NFTSet-clear action also reprobe the current sets, refreshing kernel metadata and writer deduplication state. Changes requiring NaiveProxy, policy routes, nftables, dnsmasq, or listener reconstruction automatically fall back to a full restart. GeoData file updates still restart because an unchanged config hash intentionally short-circuits snapshot rebuilding. Diagnostics require the running control plane and never launch temporary BypassCore processes.

GeoIP and Geosite update independently with HTTPS conditional requests, per-file validation, and rollback. A failure in one does not discard a successful update of the other, while ETag/Last-Modified responses avoid downloading an unchanged body. The safety ceilings are 34,966,120 bytes for GeoIP and 21,105,968 bytes for Geosite, exactly twice the upstream sizes observed on 2026-08-05.

Per-node NaiveProxy instances are started only for nodes referenced by shunt rules or the virtual Default row. Direct traffic can use a global default interface or a per-rule override. A NaiveProxy node with no explicit egress interface inherits Default Naive Interface; a WireGuard node with no explicit interface uses the system route. Selected node endpoint destinations receive dedicated policy routes based on the effective interface, while existing mwan3/PBR marks remain untouched.

## Known limitations

- NaiveProxy cannot proxy general UDP. UDP proxying is available through WireGuard nodes; a rule that selects NaiveProxy for UDP fails closed.
- IPv6 transparent proxying is available when IPv6 TProxy is enabled and the selected outbound supports IPv6. When disabled, forwarded IPv6 TCP in the configured transparent-proxy port set is blocked unless explicitly exempted by Direct/No-Redir policy, preventing real-egress leakage.
- Remote DNS is handled natively by BypassCore. TCP, DoT, and DoH can use either node type; UDP can use Direct or WireGuard, while NaiveProxy UDP is rejected.
- DNS Redirect uses a single checked BypassCore UDP/TCP listener. Domain-specific direct DNS and node-server DNS use native tagged policies; matching A/AAAA results are asynchronously batched into TTL-based NFTSet elements without a helper process or helper port.
- Router-local applications are not transparently intercepted by nftables OUTPUT rules.
- Subscription parsing, ACL subscriptions, HAProxy load balancing, and automatic SOCKS switching are not implemented.

## License

MIT. See [LICENSE](LICENSE).
