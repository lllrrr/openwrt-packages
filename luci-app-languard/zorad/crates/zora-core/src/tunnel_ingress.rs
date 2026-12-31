//! Unified Tunnel Ingress discovery & attribution for WireGuard, Tailscale, and ZeroTier.
//!
//! Pure-Rust, zero-fork fast path (15s monotonic TTL cache):
//! - Reads WireGuard peers from `wg0.conf` / sing-box `wg-config.json` + `wg-peers.json`
//!   and enriches online/endpoint/byte state directly over the UAPI Unix socket.
//! - Discovers active `wg*`, `tailscale*`, and `zt*` subnets for L3 matching.
//! - Preserves Scheme A WAN-exit polarity (`b236958`) and local-endpoint hairpin guard
//!   (`0b069a0`) so remote 5G WG peers accessing home LAN servers are counted accurately
//!   without double-counting LAN-to-LAN test connections.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::rpc::ZoraDispatcher;
use crate::state::{
    is_private_or_special_ip, now_unix_secs, parse_wg_ini, parse_wg_uapi_get, read_string_bounded,
    WgUapiState,
};

const INGRESS_CACHE_TTL: Duration = Duration::from_secs(15);
const UAPI_TIMEOUT: Duration = Duration::from_millis(60);
const MAX_UAPI_BYTES: usize = 256 * 1024;
const WG_ONLINE_WINDOW_SECS: u64 = 180;

#[derive(Debug, Clone)]
pub(crate) struct TunnelSubnet {
    pub(crate) ingress: &'static str,
    pub(crate) tag: &'static str,
    pub(crate) cidr: String,
    pub(crate) self_ip: String,
}

#[derive(Debug, Clone)]
pub(crate) struct TunnelPeer {
    pub(crate) ingress: &'static str,
    pub(crate) tag: &'static str,
    pub(crate) ip: String,
    pub(crate) name: String,
    pub(crate) online: bool,
    pub(crate) self_ip: String,
    pub(crate) is_local_endpoint: bool,
    pub(crate) endpoint: String,
    pub(crate) endpoint_geo: String,
    pub(crate) last_handshake: u64,
    pub(crate) rx_bytes: u64,
    pub(crate) tx_bytes: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct IngressMatch {
    pub(crate) ingress: &'static str,
    pub(crate) tag: &'static str,
    pub(crate) name: String,
    pub(crate) online: bool,
    pub(crate) self_ip: String,
    pub(crate) is_local_endpoint: bool,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct TunnelIngressSnapshot {
    pub(crate) subnets: Vec<TunnelSubnet>,
    pub(crate) peers: HashMap<String, TunnelPeer>,
    pub(crate) ordered_ips: Vec<String>,
}

fn ipv4_in_cidr(ip: &str, cidr: &str) -> bool {
    let Ok(addr) = ip.parse::<Ipv4Addr>() else {
        return false;
    };
    let (net_s, bits_s) = cidr.split_once('/').unwrap_or((cidr, "32"));
    let Ok(net) = net_s.parse::<Ipv4Addr>() else {
        return false;
    };
    let Ok(bits) = bits_s.parse::<u32>() else {
        return false;
    };
    if bits == 0 {
        return true;
    }
    if bits > 32 {
        return false;
    }
    let mask = !0u32 << (32 - bits);
    (u32::from(addr) & mask) == (u32::from(net) & mask)
}

/// Returns true when a peer's underlay endpoint address sits on local/private/CGNAT space
/// (matching `0b069a0`: skips WG→LAN hairpin accounting that never crosses the WAN).
pub(crate) fn endpoint_is_local(ep: &str) -> bool {
    let raw = ep.trim();
    if raw.is_empty() {
        return false;
    }
    let host = if let Some(rest) = raw.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else if let Some((h, port)) = raw.rsplit_once(':') {
        if port.bytes().all(|b| b.is_ascii_digit()) && !h.contains(':') {
            h
        } else {
            raw
        }
    } else {
        raw
    };
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        let o = v4.octets();
        return o[0] == 10
            || o[0] == 127
            || (o[0] == 192 && o[1] == 168)
            || (o[0] == 172 && (16..=31).contains(&o[1]))
            || (o[0] == 100 && (64..=127).contains(&o[1]))
            || (o[0] == 169 && o[1] == 254);
    }
    let clean_v6 = host.split('%').next().unwrap_or("");
    if let Ok(v6) = clean_v6.parse::<Ipv6Addr>() {
        let seg0 = v6.segments()[0];
        return v6.is_loopback()
            || (seg0 & 0xffc0) == 0xfe80
            || (seg0 & 0xfe00) == 0xfc00;
    }
    false
}

/// Extract bare host IP from `ip:port` or `[ipv6]:port`.
fn endpoint_ip(ep: &str) -> &str {
    let raw = ep.trim();
    if let Some(rest) = raw.strip_prefix('[') {
        return rest.split(']').next().unwrap_or("");
    }
    if let Some((h, port)) = raw.rsplit_once(':') {
        if port.bytes().all(|b| b.is_ascii_digit()) && !h.contains(':') {
            return h;
        }
    }
    raw
}

/// Reject unspecified, broadcast, loopback, link-local, and multicast peers.
/// Router-self (`router_ip` / `self_ip`) is controlled by `allow_router_self` so remote
/// public WG peers (whose outer UDP crosses `pppoe-wan`) can account router panel/SSH traffic
/// while LAN-resident hairpin peers still skip it.
pub(crate) fn valid_ingress_peer(
    remote_ip: &str,
    router_ip: &str,
    self_ip: &str,
    allow_router_self: bool,
) -> bool {
    if remote_ip.is_empty() {
        return false;
    }
    if !allow_router_self
        && (remote_ip == router_ip || (!self_ip.is_empty() && remote_ip == self_ip))
    {
        return false;
    }
    let Ok(v4) = remote_ip.parse::<Ipv4Addr>() else {
        return false;
    };
    let o = v4.octets();
    !(v4.is_unspecified()
        || v4.is_broadcast()
        || v4.is_loopback()
        || v4.is_multicast()
        || v4.is_link_local()
        || o[0] >= 240)
}

/// Read WireGuard UAPI socket synchronously with a short 60ms timeout (zero fork).
fn read_wg_uapi_sync(sock_path: &Path) -> Option<WgUapiState> {
    #[cfg(unix)]
    {
        if !sock_path.exists() {
            return None;
        }
        use std::os::unix::net::UnixStream;
        let mut stream = UnixStream::connect(sock_path).ok()?;
        let _ = stream.set_read_timeout(Some(UAPI_TIMEOUT));
        let _ = stream.set_write_timeout(Some(UAPI_TIMEOUT));
        stream.write_all(b"get=1\n\n").ok()?;
        let mut buf = Vec::with_capacity(4096);
        let mut chunk = [0u8; 4096];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    if buf.len() >= MAX_UAPI_BYTES || buf.ends_with(b"\n\n") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        if buf.is_empty() {
            return None;
        }
        Some(parse_wg_uapi_get(&String::from_utf8_lossy(&buf)))
    }
    #[cfg(not(unix))]
    {
        let _ = sock_path;
        None
    }
}

/// Query active `wg*`, `tailscale*`, and `zt*` IPv4 interface addresses only when such an
/// interface actually exists under `/sys/class/net` (zero fork on routers without tunnels).
fn scan_tunnel_ifaces() -> Vec<TunnelSubnet> {
    let Ok(rd) = std::fs::read_dir("/sys/class/net") else {
        return Vec::new();
    };
    let has_tunnel_dev = rd.filter_map(Result::ok).any(|e| {
        let name = e.file_name();
        let s = name.to_string_lossy();
        is_tunnel_iface_name(&s)
    });
    if !has_tunnel_dev {
        return Vec::new();
    }
    let Ok(out) = std::process::Command::new("ip")
        .args(["-o", "-4", "addr", "show"])
        .output()
    else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    parse_ip_addr_tunnels(&String::from_utf8_lossy(&out.stdout))
}

fn is_tunnel_iface_name(dev: &str) -> bool {
    let is_wg = dev == "wg"
        || dev
            .strip_prefix("wg")
            .is_some_and(|r| r.bytes().all(|b| b.is_ascii_digit()));
    let is_ts = dev == "tailscale"
        || dev
            .strip_prefix("tailscale")
            .is_some_and(|r| r.bytes().all(|b| b.is_ascii_digit()));
    let is_zt = dev.starts_with("zt");
    is_wg || is_ts || is_zt
}

fn parse_ip_addr_tunnels(raw: &str) -> Vec<TunnelSubnet> {
    let mut subnets = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push_sub = |ingress: &'static str, tag: &'static str, cidr: String, ip: &str| {
        let k = format!("{ingress}|{cidr}");
        if seen.insert(k) {
            subnets.push(TunnelSubnet {
                ingress,
                tag,
                cidr,
                self_ip: ip.to_string(),
            });
        }
    };
    for line in raw.lines() {
        let mut toks = line.split_whitespace();
        let _idx = toks.next();
        let Some(raw_dev) = toks.next() else {
            continue;
        };
        let dev = raw_dev.split('@').next().unwrap_or(raw_dev);
        if toks.next() != Some("inet") {
            continue;
        }
        let Some(addr_tok) = toks.next() else {
            continue;
        };
        let (ip, mask) = addr_tok.split_once('/').unwrap_or((addr_tok, "32"));
        if ip.parse::<Ipv4Addr>().is_err() {
            continue;
        }
        let (ingress, tag) = if dev == "wg"
            || dev
                .strip_prefix("wg")
                .is_some_and(|r| r.bytes().all(|b| b.is_ascii_digit()))
        {
            ("wg", "WG")
        } else if dev == "tailscale"
            || dev
                .strip_prefix("tailscale")
                .is_some_and(|r| r.bytes().all(|b| b.is_ascii_digit()))
        {
            ("tailscale", "TS")
        } else if dev.starts_with("zt") {
            ("zerotier", "ZT")
        } else {
            continue;
        };
        push_sub(ingress, tag, format!("{ip}/{mask}"), ip);
        // tailscale0 typically has a /32 host address; cover CGNAT Tailnet peers.
        if ingress == "tailscale" && mask == "32" {
            push_sub("tailscale", "TS", "100.64.0.0/10".to_string(), ip);
        }
    }
    subnets
}

impl TunnelIngressSnapshot {
    fn find_self_ip(&self, ip: &str, ingress: &str) -> String {
        let mut fallback = String::new();
        for sub in &self.subnets {
            if sub.self_ip.is_empty() {
                continue;
            }
            if ipv4_in_cidr(ip, &sub.cidr) {
                return sub.self_ip.clone();
            }
            if fallback.is_empty() && sub.ingress == ingress {
                fallback = sub.self_ip.clone();
            }
        }
        fallback
    }

    pub(crate) fn match_ip(&self, ip: &str) -> Option<IngressMatch> {
        if ip.is_empty() {
            return None;
        }
        if let Some(p) = self.peers.get(ip) {
            let self_ip = if !p.self_ip.is_empty() {
                p.self_ip.clone()
            } else {
                self.find_self_ip(ip, p.ingress)
            };
            return Some(IngressMatch {
                ingress: p.ingress,
                tag: p.tag,
                name: p.name.clone(),
                online: p.online,
                self_ip,
                is_local_endpoint: p.is_local_endpoint,
            });
        }
        for sub in &self.subnets {
            if ip != sub.self_ip && ipv4_in_cidr(ip, &sub.cidr) {
                return Some(IngressMatch {
                    ingress: sub.ingress,
                    tag: sub.tag,
                    name: String::new(),
                    online: false,
                    self_ip: sub.self_ip.clone(),
                    is_local_endpoint: false,
                });
            }
        }
        None
    }

    /// Classify a conntrack entry when one side is a tunnel peer.
    /// Returns `(client_ip, rem_ip, dir_in, wan_flip, outbound_label)`.
    pub(crate) fn classify_conntrack(
        &self,
        orig_src: &str,
        orig_dst: &str,
        rep_src: &str,
        router_ip: &str,
    ) -> Option<(String, String, bool, bool, &'static str)> {
        if let Some(ing) = self.match_ip(orig_src) {
            if valid_ingress_peer(orig_dst, router_ip, &ing.self_ip, !ing.is_local_endpoint) {
                let rem_priv = is_private_or_special_ip(orig_dst);
                // Hairpin guard (`0b069a0`): LAN-resident WG peer accessing LAN crosses zero WAN bytes.
                if !(ing.is_local_endpoint && rem_priv) {
                    return Some((
                        orig_src.to_string(),
                        orig_dst.to_string(),
                        false,
                        rem_priv,
                        if rem_priv { "LAN" } else { "direct" },
                    ));
                }
            }
        }
        if let Some(ing) = self.match_ip(rep_src) {
            if valid_ingress_peer(orig_src, router_ip, &ing.self_ip, !ing.is_local_endpoint) {
                let rem_priv = is_private_or_special_ip(orig_src);
                if !(ing.is_local_endpoint && rem_priv) {
                    return Some((
                        rep_src.to_string(),
                        orig_src.to_string(),
                        true,
                        rem_priv,
                        if rem_priv { "LAN" } else { "direct" },
                    ));
                }
            }
        }
        None
    }
}

impl ZoraDispatcher {
    /// Drop cached tunnel ingress snapshot (call after `wgadd` / `wgdel` / `wgrename` / `wgset`).
    pub(crate) fn invalidate_tunnel_ingress(&self) {
        if let Ok(mut guard) = self.tunnel_ingress_cache.lock() {
            *guard = None;
        }
    }

    /// Cached (15s monotonic TTL) snapshot of WireGuard / Tailscale / ZeroTier subnets and peers.
    pub(crate) fn tunnel_ingress_snapshot(&self) -> TunnelIngressSnapshot {
        let now_inst = Instant::now();
        if let Ok(guard) = self.tunnel_ingress_cache.lock() {
            if let Some((ts, ref snap)) = *guard {
                if now_inst.duration_since(ts) < INGRESS_CACHE_TTL {
                    return snap.clone();
                }
            }
        }
        let snap = self.build_tunnel_ingress_snapshot(now_unix_secs());
        if let Ok(mut guard) = self.tunnel_ingress_cache.lock() {
            *guard = Some((now_inst, snap.clone()));
        }
        snap
    }

    pub(crate) fn build_tunnel_ingress_snapshot(&self, now: u64) -> TunnelIngressSnapshot {
        let mut snap = TunnelIngressSnapshot::default();
        let mut seen_sub: HashSet<String> = HashSet::new();
        for sub in scan_tunnel_ifaces() {
            let k = format!("{}|{}", sub.ingress, sub.cidr);
            if seen_sub.insert(k) {
                snap.subnets.push(sub);
            }
        }

        // Load WireGuard config peers (wg0.conf first, sing-box wg-config.json fallback)
        // + metadata names (`wg-peers.json`) + zero-fork UAPI live state.
        let meta = self.cache.load_object_or_empty(&self.state_path("wg-peers.json"));
        let meta_peers = meta.get("peers").and_then(Value::as_object);
        let mut conf_addrs: Vec<String> = Vec::new();
        let mut conf_peers: Vec<(String, Vec<String>, String, String)> = Vec::new();

        if let Some(raw) = read_string_bounded(&self.cfg.wg_conf_path, 256 * 1024) {
            let conf = parse_wg_ini(&raw);
            conf_addrs = conf.addresses;
            for p in conf.peers {
                conf_peers.push((p.public_key, p.allowed_ips, p.endpoint, p.description));
            }
        } else if let Some(sb) = self.cache.load(&self.cfg.wg_sb_conf_path) {
            if let Some(eps) = sb.get("endpoints").and_then(Value::as_array) {
                if let Some(ep) = eps
                    .iter()
                    .find(|e| e.get("type").and_then(Value::as_str) == Some("wireguard"))
                {
                    if let Some(addrs) = ep.get("address").and_then(Value::as_array) {
                        for a in addrs {
                            if let Some(s) = a.as_str() {
                                conf_addrs.push(s.to_string());
                            }
                        }
                    }
                    if let Some(peers) = ep.get("peers").and_then(Value::as_array) {
                        for p in peers {
                            let pk = p
                                .get("public_key")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            if pk.is_empty() {
                                continue;
                            }
                            let aips = p
                                .get("allowed_ips")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|x| x.as_str().map(str::to_string))
                                        .collect()
                                })
                                .unwrap_or_default();
                            conf_peers.push((pk, aips, String::new(), String::new()));
                        }
                    }
                }
            }
        }

        // Register WireGuard subnet(s) from config or wg-peers.json metadata.
        for addr in &conf_addrs {
            if let Some((ip, mask)) = addr.split_once('/') {
                if ip.parse::<Ipv4Addr>().is_ok() {
                    let k = format!("wg|{ip}/{mask}");
                    if seen_sub.insert(k) {
                        snap.subnets.push(TunnelSubnet {
                            ingress: "wg",
                            tag: "WG",
                            cidr: format!("{ip}/{mask}"),
                            self_ip: ip.to_string(),
                        });
                    }
                }
            }
        }
        if !conf_peers.is_empty() {
            let uapi = read_wg_uapi_sync(&self.cfg.wg_sock_path);
            for (pk, allowed_ips, conf_ep, desc) in conf_peers {
                let live = uapi.as_ref().and_then(|u| u.peers.get(&pk));
                let hs = live.map(|l| l.last_handshake).unwrap_or(0);
                let is_on = hs > 0 && now.saturating_sub(hs) <= WG_ONLINE_WINDOW_SECS;
                let mname = meta_peers
                    .and_then(|m| m.get(&pk))
                    .and_then(|v| v.get("name"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let name = mname.unwrap_or(desc.trim()).to_string();
                let ep_str = live
                    .map(|l| l.endpoint.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(conf_ep.as_str())
                    .to_string();
                let ep_ip = endpoint_ip(&ep_str);
                let ep_geo = if !ep_ip.is_empty() && !endpoint_is_local(ep_ip) {
                    self.geoip.short(ep_ip)
                } else {
                    String::new()
                };
                let is_local_ep = endpoint_is_local(&ep_str);
                let rx_bytes = live.map(|l| l.rx_bytes).unwrap_or(0);
                let tx_bytes = live.map(|l| l.tx_bytes).unwrap_or(0);

                for a in &allowed_ips {
                    let ip_only = a.split('/').next().unwrap_or("").trim();
                    let is_host = !a.contains('/') || a.ends_with("/32");
                    if !is_host || ip_only.parse::<Ipv4Addr>().is_err() {
                        continue;
                    }
                    if snap.peers.contains_key(ip_only) {
                        continue;
                    }
                    let self_ip = snap.find_self_ip(ip_only, "wg");
                    snap.ordered_ips.push(ip_only.to_string());
                    snap.peers.insert(
                        ip_only.to_string(),
                        TunnelPeer {
                            ingress: "wg",
                            tag: "WG",
                            ip: ip_only.to_string(),
                            name: name.clone(),
                            online: is_on,
                            self_ip,
                            is_local_endpoint: is_local_ep,
                            endpoint: ep_str.clone(),
                            endpoint_geo: ep_geo.clone(),
                            last_handshake: hs,
                            rx_bytes,
                            tx_bytes,
                        },
                    );
                }
            }
        }

        snap
    }

    /// Build `list` RPC inventory rows for configured WireGuard / tunnel peers.
    /// Kept separate from `collect_devices_readonly()` so MAC-keyed `devicetimeline`
    /// and alias merge logic never collide on `mac: ""`.
    pub(crate) fn collect_tunnel_list_rows(&self) -> Vec<Value> {
        let snap = self.tunnel_ingress_snapshot();
        snap.ordered_ips
            .iter()
            .filter_map(|ip| snap.peers.get(ip))
            .map(|p| {
                let disp = if !p.name.is_empty() {
                    p.name.clone()
                } else {
                    p.ip.clone()
                };
                json!({
                    "mac": "",
                    "ip": p.ip,
                    "ipv6": [],
                    "host": disp,
                    "name": p.name,
                    "online": p.online,
                    "blocked": false,
                    "vendor": "",
                    "device_type": "unknown",
                    "icon": "",
                    "first_seen": p.last_handshake,
                    "first_assumed": p.last_handshake == 0,
                    "is_new": false,
                    "aliases": [],
                    "drop_packets": 0,
                    "drop_bytes": 0,
                    "ingress": p.ingress,
                    "ingress_tag": p.tag,
                    "endpoint": p.endpoint,
                    "endpoint_geo": p.endpoint_geo,
                    "last_handshake": p.last_handshake,
                    "rx_bytes": p.rx_bytes,
                    "tx_bytes": p.tx_bytes,
                    "identity_mode": "ip",
                    "device_id": format!("ing_{}_{}", p.ingress, p.ip.replace('.', "_")),
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_endpoint_is_local_and_valid_ingress_peer() {
        assert!(endpoint_is_local("192.168.1.113:52333"));
        assert!(endpoint_is_local("10.0.0.5:51820"));
        assert!(endpoint_is_local("172.16.0.1:443"));
        assert!(endpoint_is_local("100.64.0.9:1234"));
        assert!(endpoint_is_local("127.0.0.1:51820"));
        assert!(endpoint_is_local("[fe80::1]:51820"));
        assert!(endpoint_is_local("[fd00::2]:51820"));
        assert!(!endpoint_is_local("112.81.77.8:53188"));
        assert!(!endpoint_is_local(""));

        assert!(valid_ingress_peer("192.168.1.80", "192.168.1.1", "10.66.0.1", false));
        assert!(valid_ingress_peer("1.1.1.1", "192.168.1.1", "10.66.0.1", false));
        assert!(!valid_ingress_peer("192.168.1.1", "192.168.1.1", "10.66.0.1", false));
        assert!(!valid_ingress_peer("10.66.0.1", "192.168.1.1", "10.66.0.1", false));
        // Remote public WG peers (`allow_router_self = true`) count router panel/SSH traffic.
        assert!(valid_ingress_peer("192.168.1.1", "192.168.1.1", "10.66.0.1", true));
        assert!(valid_ingress_peer("10.66.0.1", "192.168.1.1", "10.66.0.1", true));
        assert!(!valid_ingress_peer("224.0.0.1", "192.168.1.1", "10.66.0.1", true));
        assert!(!valid_ingress_peer("127.0.0.1", "192.168.1.1", "10.66.0.1", true));
    }

    #[test]
    fn test_parse_ip_addr_tunnels_and_hairpin_scheme_a() {
        let raw = "\
2: eth0    inet 192.168.1.1/24 brd 192.168.1.255 scope global eth0
5: wg0    inet 10.66.0.1/24 scope global wg0
6: tailscale0    inet 100.80.1.2/32 scope global tailscale0
7: zt123abc    inet 172.25.0.2/16 brd 172.25.255.255 scope global zt123abc
";
        let subs = parse_ip_addr_tunnels(raw);
        assert_eq!(subs.len(), 4);
        assert_eq!(subs[0].ingress, "wg");
        assert_eq!(subs[1].cidr, "100.80.1.2/32");
        assert_eq!(subs[2].cidr, "100.64.0.0/10");
        assert_eq!(subs[3].ingress, "zerotier");

        let mut snap = TunnelIngressSnapshot {
            subnets: subs,
            peers: HashMap::new(),
            ordered_ips: Vec::new(),
        };
        snap.peers.insert(
            "10.66.0.4".to_string(),
            TunnelPeer {
                ingress: "wg",
                tag: "WG",
                ip: "10.66.0.4".to_string(),
                name: "iPhone".to_string(),
                online: true,
                self_ip: "10.66.0.1".to_string(),
                is_local_endpoint: false,
                endpoint: "112.81.77.8:53188".to_string(),
                endpoint_geo: String::new(),
                last_handshake: 100,
                rx_bytes: 0,
                tx_bytes: 0,
            },
        );
        snap.peers.insert(
            "10.66.0.2".to_string(),
            TunnelPeer {
                ingress: "wg",
                tag: "WG",
                ip: "10.66.0.2".to_string(),
                name: "MacBook Pro".to_string(),
                online: true,
                self_ip: "10.66.0.1".to_string(),
                is_local_endpoint: true,
                endpoint: "192.168.1.113:52333".to_string(),
                endpoint_geo: String::new(),
                last_handshake: 100,
                rx_bytes: 0,
                tx_bytes: 0,
            },
        );

        // Remote 5G WG peer -> home NAS: Scheme A flips direction & labels outbound "LAN".
        let r = snap
            .classify_conntrack("10.66.0.4", "192.168.1.80", "192.168.1.80", "192.168.1.1")
            .expect("remote WG->LAN should be counted");
        assert_eq!(r.0, "10.66.0.4");
        assert_eq!(r.1, "192.168.1.80");
        assert!(!r.2);
        assert!(r.3);
        assert_eq!(r.4, "LAN");

        // Remote 5G WG peer -> public Internet: normal polarity & outbound "direct".
        let p = snap
            .classify_conntrack("10.66.0.4", "1.1.1.1", "1.1.1.1", "192.168.1.1")
            .expect("remote WG->WAN should be counted");
        assert!(!p.3);
        assert_eq!(p.4, "direct");

        // Remote 5G WG peer -> router self (`192.168.1.1`): Scheme A flips direction & labels "LAN".
        let rs = snap
            .classify_conntrack("10.66.0.4", "192.168.1.1", "192.168.1.1", "192.168.1.1")
            .expect("remote WG->router-self should be counted");
        assert!(rs.3);
        assert_eq!(rs.4, "LAN");

        // LAN-resident WG peer -> router self / home LAN: skipped (0b069a0 hairpin guard).
        assert!(snap
            .classify_conntrack("10.66.0.2", "192.168.1.1", "192.168.1.1", "192.168.1.1")
            .is_none());
        assert!(snap
            .classify_conntrack("10.66.0.2", "192.168.1.80", "192.168.1.80", "192.168.1.1")
            .is_none());
        // LAN-resident WG peer -> public Internet: still counted!
        assert!(snap
            .classify_conntrack("10.66.0.2", "1.1.1.1", "1.1.1.1", "192.168.1.1")
            .is_some());
    }

    #[tokio::test]
    async fn test_tunnel_peers_surface_in_list_trafficlive_and_liveflows() {
        use crate::rpc::ZoraConfig;
        use std::sync::Arc;
        use zora_api::RpcDispatcher;
        use zora_ebpf::{EbpfConfig, EbpfRuntime};

        let base = std::env::temp_dir().join(format!(
            "zora-tunnel-ing-test-{}-{}",
            std::process::id(),
            now_unix_secs()
        ));
        let state = base.join("state");
        let tmp = base.join("tmp");
        std::fs::create_dir_all(&state).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();

        let wg_conf = state.join("wg0.conf");
        std::fs::write(
            &wg_conf,
            "[Interface]\nAddress = 10.66.0.1/24\nListenPort = 443\n\n\
             [Peer]\n# iPhone\nPublicKey = AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHHIIIIJJJJKKK=\nAllowedIPs = 10.66.0.4/32\nEndpoint = 112.81.77.8:53188\n\n\
             [Peer]\n# MacBook\nPublicKey = LLLLMMMMNNNNOOOOPPPPQQQQRRRRSSSSTTTTUUUUVVV=\nAllowedIPs = 10.66.0.2/32\nEndpoint = 192.168.1.113:52333\n",
        )
        .unwrap();
        std::fs::write(
            state.join("wg-peers.json"),
            r#"{"peers":{"AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHHIIIIJJJJKKK=":{"name":"iPhone"},"LLLLMMMMNNNNOOOOPPPPQQQQRRRRSSSSTTTTUUUUVVV=":{"name":"MacBook Pro"}}}"#,
        )
        .unwrap();
        let ct_path = tmp.join("nf_conntrack");
        std::fs::write(
            &ct_path,
            "ipv4 2 tcp 6 300 ESTABLISHED src=10.66.0.4 dst=192.168.1.80 sport=50001 dport=8096 packets=5 bytes=500 src=192.168.1.80 dst=10.66.0.4 sport=8096 dport=50001 packets=100 bytes=90000 [ASSURED]\n\
             ipv4 2 tcp 6 300 ESTABLISHED src=10.66.0.2 dst=192.168.1.80 sport=50002 dport=8096 packets=5 bytes=500 src=192.168.1.80 dst=10.66.0.2 sport=8096 dport=50002 packets=10 bytes=1000 [ASSURED]\n",
        )
        .unwrap();

        let cfg = ZoraConfig {
            state_dir: state.clone(),
            tmp_dir: tmp.clone(),
            wal_dir: tmp.join("wal"),
            leases_path: tmp.join("dhcp.leases"),
            dhcp_uci_path: tmp.join("dhcp"),
            arp_path: tmp.join("arp"),
            conntrack_path: ct_path,
            wg_conf_path: wg_conf,
            wg_sb_conf_path: state.join("wg-config.json"),
            wg_sock_path: tmp.join("wg0.sock"),
            rule_file: state.join("blocked.json"),
            uci_dir: tmp.join("uci"),
            run_nft_selfcheck: false,
            ..ZoraConfig::default()
        };
        let geoip = Arc::new(zora_geoip::GeoIpManager::new(zora_geoip::GeoIpConfig {
            cfg_file: state.join("geoip.json"),
            managed_dir: state.join("ipdb"),
            dl_status_file: tmp.join("zora-geoip-dl.json"),
            v4_candidates: vec![],
            v6_candidates: vec![],
            overlay_path: state.clone(),
        }));
        let (_tx, rx) = tokio::sync::watch::channel(false);
        let ebpf = Arc::new(
            EbpfRuntime::start(
                EbpfConfig {
                    enabled: false,
                    ..EbpfConfig::default()
                },
                rx,
            )
            .await,
        );
        let disp = ZoraDispatcher::new(cfg, geoip, ebpf);

        // 1. `list` includes both configured WG peers with mac: "" and ingress_tag: "WG".
        let list = disp.dispatch("list", json!({"limit": "0"})).await.unwrap();
        let devs = list["devices"].as_array().unwrap();
        assert_eq!(devs.len(), 2);
        let iphone = devs.iter().find(|d| d["ip"] == "10.66.0.4").unwrap();
        assert_eq!(iphone["mac"], "");
        assert_eq!(iphone["name"], "iPhone");
        assert_eq!(iphone["ingress"], "wg");
        assert_eq!(iphone["ingress_tag"], "WG");
        assert_eq!(iphone["identity_mode"], "ip");

        // 2. `liveflows` counts remote WG->LAN with Scheme A flip + outbound="LAN",
        //    and skips LAN-resident WG->LAN hairpin (`10.66.0.2 -> 192.168.1.80`).
        let flows = disp.dispatch("liveflows", json!({})).await.unwrap();
        let farr = flows["flows"].as_array().unwrap();
        assert_eq!(farr.len(), 1);
        assert_eq!(farr[0]["src_ip"], "10.66.0.4");
        assert_eq!(farr[0]["dev_name"], "iPhone");
        assert_eq!(farr[0]["ingress"], "wg");
        assert_eq!(farr[0]["ingress_tag"], "WG");
        assert_eq!(farr[0]["outbound"], "LAN");
        // Scheme A: LAN server reply (90000 B) is home WAN upload; peer request (500 B) is download.
        assert_eq!(farr[0]["up"], 90000);
        assert_eq!(farr[0]["dn"], 500);

        // 3. `trafficlive` surfaces online WG peer even at 0 B with real ingress metadata.
        let mut live_snap = disp.tunnel_ingress_snapshot();
        if let Some(p) = live_snap.peers.get_mut("10.66.0.4") {
            p.online = true;
        }
        *disp.tunnel_ingress_cache.lock().unwrap() = Some((Instant::now(), live_snap));
        let tl = disp
            .dispatch("trafficlive", json!({"range": "today"}))
            .await
            .unwrap();
        let tl_devs = tl["devices"].as_array().unwrap();
        let tl_iphone = tl_devs
            .iter()
            .find(|d| d["ip"] == "10.66.0.4")
            .expect("online WG peer must appear in trafficlive even at 0 B");
        assert_eq!(tl_iphone["name"], "iPhone");
        assert_eq!(tl_iphone["online"], true);
        assert_eq!(tl_iphone["ingress"], "wg");
        assert_eq!(tl_iphone["ingress_tag"], "WG");
        let _ = std::fs::remove_dir_all(&base);
    }
}
