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
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::netlink;
use crate::rpc::ZoraDispatcher;
use crate::state::{
    is_private_or_special_ip, normalize_mac, now_unix_secs, parse_wg_ini, parse_wg_uapi_get,
    read_arp_entries, read_ifindex_name_map, read_string_bounded, WgUapiState,
};

const INGRESS_CACHE_TTL: Duration = Duration::from_secs(15);
const UAPI_TIMEOUT: Duration = Duration::from_millis(60);
const MAX_UAPI_BYTES: usize = 256 * 1024;
const WG_ONLINE_WINDOW_SECS: u64 = 180;
const LOCAL_API_TIMEOUT: Duration = Duration::from_millis(120);
const MAX_LOCAL_API_BYTES: usize = 1024 * 1024;
const TAILSCALE_SOCK_PATHS: &[&str] = &[
    "/var/run/tailscale/tailscaled.sock",
    "/run/tailscale/tailscaled.sock",
];
const TAILSCALE_SMALL_NET_LIMIT: usize = 16;
const TAILSCALE_LARGE_NET_CAP: usize = 64;
const ZEROTIER_AUTH_PATHS: &[&str] = &[
    "/var/lib/zerotier-one/authtoken.secret",
    "/etc/zerotier-one/authtoken.secret",
];
const ZEROTIER_ACTIVE_MS: u64 = 180_000;

/// Canonical presence/device key for a tunnel peer (`ing_<ingress>_<ip_underscored>`).
pub(crate) fn tunnel_presence_key(ingress: &str, ip: &str) -> String {
    format!("ing_{}_{}", ingress, ip.replace('.', "_"))
}

/// Returns true when a presence key refers to a tunnel peer (`ing_*`).
pub(crate) fn is_tunnel_presence_key(k: &str) -> bool {
    k.starts_with("ing_")
}

/// Normalize a presence map key: returns canonical lowercase MAC for LAN devices,
/// or a validated `ing_*` tunnel key (`[a-z0-9_]`, len `<= 64`), otherwise `None`.
pub(crate) fn normalize_presence_key(raw: &str) -> Option<String> {
    if let Some(mac) = normalize_mac(raw) {
        return Some(mac);
    }
    if is_tunnel_presence_key(raw)
        && raw.len() > 4
        && raw.len() <= 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    {
        return Some(raw.to_string());
    }
    None
}

pub(crate) fn ingress_tag_for(ingress: &str) -> &'static str {
    match ingress {
        "wg" => "WG",
        "tailscale" => "TS",
        "zerotier" => "ZT",
        _ => "",
    }
}

/// Parse a canonical `ing_<ingress>_<ip_underscored>` key back into `(ingress, tag, ip)`.
pub(crate) fn parse_tunnel_presence_key(k: &str) -> Option<(&'static str, &'static str, String)> {
    let rest = k.strip_prefix("ing_")?;
    let (ing, ip_part) = if let Some(r) = rest.strip_prefix("wg_") {
        ("wg", r)
    } else if let Some(r) = rest.strip_prefix("tailscale_") {
        ("tailscale", r)
    } else {
        let r = rest.strip_prefix("zerotier_")?;
        ("zerotier", r)
    };
    let ip = ip_part.replace('_', ".");
    if ip.parse::<Ipv4Addr>().is_err() {
        return None;
    }
    Some((ing, ingress_tag_for(ing), ip))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ZeroTierPeerInfo {
    #[allow(dead_code)]
    pub(crate) address: String,
    pub(crate) online: bool,
    #[allow(dead_code)]
    pub(crate) latency: i64,
    pub(crate) endpoint: String,
}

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

/// Read an HTTP/1.0 (or simple HTTP/1.1) response body up to `max_bytes`, returning `None`
/// on non-2xx status or malformed response.
fn read_http_body_bounded<R: Read>(stream: &mut R, max_bytes: usize) -> Option<String> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let take = n.min(max_bytes.saturating_sub(buf.len()));
                buf.extend_from_slice(&chunk[..take]);
                if buf.len() >= max_bytes {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if buf.is_empty() {
        return None;
    }
    let raw = String::from_utf8_lossy(&buf);
    let (hdr, body) = raw
        .split_once("\r\n\r\n")
        .or_else(|| raw.split_once("\n\n"))?;
    let status_line = hdr.lines().next()?;
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|c| c.parse::<u16>().ok())?;
    if !(200..300).contains(&code) {
        return None;
    }
    let is_chunked = hdr.lines().any(|l| {
        let low = l.to_ascii_lowercase();
        low.starts_with("transfer-encoding:") && low.contains("chunked")
    });
    if is_chunked {
        return decode_http_chunked(body);
    }
    Some(body.to_string())
}

fn decode_http_chunked(mut rest: &str) -> Option<String> {
    let mut out = String::with_capacity(rest.len());
    loop {
        let (size_line, after_size) = rest
            .split_once("\r\n")
            .or_else(|| rest.split_once('\n'))?;
        let hex = size_line.split(';').next()?.trim();
        let sz = usize::from_str_radix(hex, 16).ok()?;
        if sz == 0 {
            break;
        }
        if after_size.len() < sz || !after_size.is_char_boundary(sz) {
            return None;
        }
        out.push_str(&after_size[..sz]);
        rest = &after_size[sz..];
        if let Some(r) = rest.strip_prefix("\r\n") {
            rest = r;
        } else if let Some(r) = rest.strip_prefix('\n') {
            rest = r;
        }
    }
    Some(out)
}

/// Query `tailscaled` local API over its Unix socket with a strict 120ms timeout (zero fork).
fn read_tailscale_status_sync() -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::net::UnixStream;
        let sock = TAILSCALE_SOCK_PATHS
            .iter()
            .map(Path::new)
            .find(|p| p.exists())?;
        let mut stream = UnixStream::connect(sock).ok()?;
        let _ = stream.set_read_timeout(Some(LOCAL_API_TIMEOUT));
        let _ = stream.set_write_timeout(Some(LOCAL_API_TIMEOUT));
        stream
            .write_all(b"GET /localapi/v0/status HTTP/1.0\r\nHost: local-tailscaled.sock\r\n\r\n")
            .ok()?;
        read_http_body_bounded(&mut stream, MAX_LOCAL_API_BYTES)
    }
    #[cfg(not(unix))]
    {
        None
    }
}

/// Parse Tailscale `/localapi/v0/status` JSON into `(self_ipv4s, remote_peers)`.
///
/// - Extracts `Self.TailscaleIPs` IPv4s so the router itself is registered as `self_ip`
///   and excluded from peer rows.
/// - Guards large corporate Tailnets: includes all peers when total `<= 16`; when `> 16`,
///   retains only `online || rx_bytes > 0 || tx_bytes > 0` capped at `64`.
pub(crate) fn parse_tailscale_status_json(body: &str) -> (Vec<String>, Vec<TunnelPeer>) {
    let Ok(doc) = serde_json::from_str::<Value>(body) else {
        return (Vec::new(), Vec::new());
    };
    let mut self_ips: Vec<String> = Vec::new();
    let mut self_set: HashSet<String> = HashSet::new();
    if let Some(arr) = doc
        .get("Self")
        .and_then(|s| s.get("TailscaleIPs"))
        .and_then(Value::as_array)
    {
        for v in arr {
            if let Some(ip) = v.as_str().map(str::trim) {
                if ip.parse::<Ipv4Addr>().is_ok() && self_set.insert(ip.to_string()) {
                    self_ips.push(ip.to_string());
                }
            }
        }
    }
    let primary_self = self_ips.first().cloned().unwrap_or_default();

    let mut all_peers: Vec<TunnelPeer> = Vec::new();
    let mut seen_ips: HashSet<String> = HashSet::new();
    if let Some(pmap) = doc.get("Peer").and_then(Value::as_object) {
        for peer in pmap.values() {
            let Some(ip) = peer
                .get("TailscaleIPs")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .find(|s| s.parse::<Ipv4Addr>().is_ok())
                })
            else {
                continue;
            };
            if self_set.contains(ip) || !seen_ips.insert(ip.to_string()) {
                continue;
            }
            let host_name = peer
                .get("HostName")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let dns_label = peer
                .get("DNSName")
                .and_then(Value::as_str)
                .and_then(|s| s.trim().split('.').next())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let name = host_name.or(dns_label).unwrap_or(ip).to_string();
            let online = peer.get("Online").and_then(Value::as_bool).unwrap_or(false)
                || peer.get("Active").and_then(Value::as_bool).unwrap_or(false);
            let endpoint = peer
                .get("CurAddr")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let rx_bytes = peer.get("RxBytes").and_then(Value::as_u64).unwrap_or(0);
            let tx_bytes = peer.get("TxBytes").and_then(Value::as_u64).unwrap_or(0);
            let is_local_ep = endpoint_is_local(&endpoint);

            all_peers.push(TunnelPeer {
                ingress: "tailscale",
                tag: "TS",
                ip: ip.to_string(),
                name,
                online,
                self_ip: primary_self.clone(),
                is_local_endpoint: is_local_ep,
                endpoint,
                endpoint_geo: String::new(),
                last_handshake: 0,
                rx_bytes,
                tx_bytes,
            });
        }
    }

    // Deterministic ordering: online first, highest traffic next, then IP ascending.
    all_peers.sort_by(|a, b| {
        b.online
            .cmp(&a.online)
            .then_with(|| {
                b.rx_bytes
                    .saturating_add(b.tx_bytes)
                    .cmp(&a.rx_bytes.saturating_add(a.tx_bytes))
            })
            .then_with(|| a.ip.cmp(&b.ip))
    });

    if all_peers.len() > TAILSCALE_SMALL_NET_LIMIT {
        all_peers.retain(|p| p.online || p.rx_bytes > 0 || p.tx_bytes > 0);
        all_peers.truncate(TAILSCALE_LARGE_NET_CAP);
    }

    (self_ips, all_peers)
}

fn read_zerotier_auth_token() -> Option<String> {
    for p in ZEROTIER_AUTH_PATHS {
        if let Some(raw) = read_string_bounded(Path::new(p), 4096) {
            let tok = raw.trim();
            if !tok.is_empty() && !tok.contains(['\r', '\n']) {
                return Some(tok.to_string());
            }
        }
    }
    None
}

/// Query ZeroTier One local HTTP API on `127.0.0.1:9993` with a strict 120ms timeout (zero fork).
fn read_zerotier_local_api_sync(token: &str, path: &str) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], 9993));
    let mut stream = TcpStream::connect_timeout(&addr, LOCAL_API_TIMEOUT).ok()?;
    let _ = stream.set_read_timeout(Some(LOCAL_API_TIMEOUT));
    let _ = stream.set_write_timeout(Some(LOCAL_API_TIMEOUT));
    let req = format!(
        "GET {path} HTTP/1.0\r\nHost: 127.0.0.1:9993\r\nX-ZT1-Auth: {token}\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;
    read_http_body_bounded(&mut stream, MAX_LOCAL_API_BYTES)
}

/// Parse ZeroTier `GET /network` JSON into `(self_ip, cidr)` tuples for IPv4 assigned addresses.
pub(crate) fn parse_zerotier_networks_json(body: &str) -> Vec<(String, String)> {
    let Ok(Value::Array(nets)) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for net in nets {
        let Some(addrs) = net.get("assignedAddresses").and_then(Value::as_array) else {
            continue;
        };
        for a in addrs {
            let Some(raw) = a.as_str().map(str::trim) else {
                continue;
            };
            let (ip, mask) = raw.split_once('/').unwrap_or((raw, "32"));
            if ip.parse::<Ipv4Addr>().is_ok()
                && mask.parse::<u8>().is_ok_and(|m| m <= 32)
                && seen.insert(format!("{ip}/{mask}"))
            {
                out.push((ip.to_string(), format!("{ip}/{mask}")));
            }
        }
    }
    out
}

/// Parse ZeroTier `GET /peer` JSON, retaining only `role == "LEAF"` peers and computing
/// online state (`latency >= 0` or an active path with `lastReceive` within `180_000ms`).
pub(crate) fn parse_zerotier_peers_json(body: &str, now_ms: u64) -> Vec<ZeroTierPeerInfo> {
    let Ok(Value::Array(peers)) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for peer in peers {
        let role = peer.get("role").and_then(Value::as_str).unwrap_or("");
        if !role.eq_ignore_ascii_case("LEAF") {
            continue;
        }
        let address = peer
            .get("address")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        if address.is_empty() {
            continue;
        }
        let latency = peer.get("latency").and_then(Value::as_i64).unwrap_or(-1);
        let mut path_active = false;
        let mut best_ep = String::new();
        let mut best_preferred = false;
        if let Some(paths) = peer.get("paths").and_then(Value::as_array) {
            for path in paths {
                let active = path.get("active").and_then(Value::as_bool).unwrap_or(false);
                let preferred = path
                    .get("preferred")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let last_rx = path
                    .get("lastReceive")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let recent = active
                    && last_rx > 0
                    && now_ms.saturating_sub(last_rx) <= ZEROTIER_ACTIVE_MS;
                if recent {
                    path_active = true;
                }
                if let Some(raw_addr) = path
                    .get("address")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let formatted = if let Some((h, p)) = raw_addr.rsplit_once('/') {
                        if h.contains(':') {
                            format!("[{h}]:{p}")
                        } else {
                            format!("{h}:{p}")
                        }
                    } else {
                        raw_addr.to_string()
                    };
                    if best_ep.is_empty() || ((preferred || recent) && !best_preferred) {
                        best_ep = formatted;
                        best_preferred = preferred;
                    }
                }
            }
        }
        let online = latency >= 0 || path_active;
        out.push(ZeroTierPeerInfo {
            address,
            online,
            latency,
            endpoint: best_ep,
        });
    }
    out
}

impl TunnelIngressSnapshot {
    pub(crate) fn is_self_ip(&self, ip: &str) -> bool {
        !ip.is_empty() && self.subnets.iter().any(|s| s.self_ip == ip)
    }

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

        // Tailscale discovery (zero cost when neither `tailscale*` iface nor local socket exists).
        let has_tailscale = snap.subnets.iter().any(|s| s.ingress == "tailscale")
            || TAILSCALE_SOCK_PATHS.iter().any(|p| Path::new(p).exists());
        if has_tailscale {
            if let Some(body) = read_tailscale_status_sync() {
                let (self_ips, ts_peers) = parse_tailscale_status_json(&body);
                for sip in &self_ips {
                    let k_host = format!("tailscale|{sip}/32");
                    if seen_sub.insert(k_host) {
                        snap.subnets.push(TunnelSubnet {
                            ingress: "tailscale",
                            tag: "TS",
                            cidr: format!("{sip}/32"),
                            self_ip: sip.clone(),
                        });
                    }
                    let k_cgnat = "tailscale|100.64.0.0/10".to_string();
                    if seen_sub.insert(k_cgnat) {
                        snap.subnets.push(TunnelSubnet {
                            ingress: "tailscale",
                            tag: "TS",
                            cidr: "100.64.0.0/10".to_string(),
                            self_ip: sip.clone(),
                        });
                    }
                }
                for mut p in ts_peers {
                    if snap.is_self_ip(&p.ip) || snap.peers.contains_key(&p.ip) {
                        continue;
                    }
                    if p.self_ip.is_empty() {
                        p.self_ip = snap.find_self_ip(&p.ip, "tailscale");
                    }
                    let ep_ip = endpoint_ip(&p.endpoint);
                    if !ep_ip.is_empty() && !endpoint_is_local(ep_ip) {
                        p.endpoint_geo = self.geoip.short(ep_ip);
                    }
                    snap.ordered_ips.push(p.ip.clone());
                    snap.peers.insert(p.ip.clone(), p);
                }
            }
        }

        // ZeroTier discovery (only when `scan_tunnel_ifaces()` found a `zt*` interface).
        let has_zerotier = snap.subnets.iter().any(|s| s.ingress == "zerotier");
        if has_zerotier {
            let mut zt_leaf_peers: Vec<ZeroTierPeerInfo> = Vec::new();
            if let Some(token) = read_zerotier_auth_token() {
                if let Some(net_body) = read_zerotier_local_api_sync(&token, "/network") {
                    for (sip, cidr) in parse_zerotier_networks_json(&net_body) {
                        let k = format!("zerotier|{cidr}");
                        if seen_sub.insert(k) {
                            snap.subnets.push(TunnelSubnet {
                                ingress: "zerotier",
                                tag: "ZT",
                                cidr,
                                self_ip: sip,
                            });
                        }
                    }
                }
                if let Some(peer_body) = read_zerotier_local_api_sync(&token, "/peer") {
                    zt_leaf_peers = parse_zerotier_peers_json(&peer_body, now.saturating_mul(1000));
                }
            }
            let zt_neighbors = self.collect_zerotier_neighbors();
            let online_leafs: Vec<&ZeroTierPeerInfo> =
                zt_leaf_peers.iter().filter(|p| p.online).collect();
            let single_leaf_ep = if online_leafs.len() == 1 && zt_neighbors.len() == 1 {
                online_leafs[0].endpoint.as_str()
            } else {
                ""
            };
            for (ip, neigh_online) in zt_neighbors {
                if snap.is_self_ip(&ip) || snap.peers.contains_key(&ip) {
                    continue;
                }
                let self_ip = snap.find_self_ip(&ip, "zerotier");
                let ep_str = single_leaf_ep.to_string();
                let ep_ip = endpoint_ip(&ep_str);
                let ep_geo = if !ep_ip.is_empty() && !endpoint_is_local(ep_ip) {
                    self.geoip.short(ep_ip)
                } else {
                    String::new()
                };
                let is_local_ep = endpoint_is_local(&ep_str);
                snap.ordered_ips.push(ip.clone());
                snap.peers.insert(
                    ip.clone(),
                    TunnelPeer {
                        ingress: "zerotier",
                        tag: "ZT",
                        ip,
                        name: String::new(),
                        online: neigh_online,
                        self_ip,
                        is_local_endpoint: is_local_ep,
                        endpoint: ep_str,
                        endpoint_geo: ep_geo,
                        last_handshake: 0,
                        rx_bytes: 0,
                        tx_bytes: 0,
                    },
                );
            }
        }

        snap
    }

    /// Collect IPv4 neighbors on `zt*` interfaces via rtnetlink (or `arp_path` fallback).
    /// `REACHABLE`/`DELAY`/`PROBE`/`PERMANENT` => `online: true`; `STALE` => `online: false`.
    fn collect_zerotier_neighbors(&self) -> Vec<(String, bool)> {
        const NUD_LIVE_MASK: u16 = netlink::NUD_REACHABLE
            | netlink::NUD_DELAY
            | netlink::NUD_PROBE
            | netlink::NUD_PERMANENT;
        const NUD_SKIP_MASK: u16 =
            netlink::NUD_FAILED | netlink::NUD_INCOMPLETE | netlink::NUD_NOARP;

        let mut by_ip: HashMap<String, bool> = HashMap::new();
        let mut used_netlink = false;
        if self.cfg.arp_path == Path::new("/proc/net/arp") {
            if let Ok(neighbors) = netlink::dump_neighbors() {
                used_netlink = true;
                let ifindex_map = read_ifindex_name_map();
                for n in neighbors {
                    if n.family != netlink::LINUX_AF_INET
                        || (n.state & NUD_SKIP_MASK) != 0
                        || (n.state & (NUD_LIVE_MASK | netlink::NUD_STALE)) == 0
                    {
                        continue;
                    }
                    let Some(dev) = ifindex_map.get(&n.ifindex) else {
                        continue;
                    };
                    if !dev.starts_with("zt") || n.ip.parse::<Ipv4Addr>().is_err() {
                        continue;
                    }
                    let is_live = (n.state & NUD_LIVE_MASK) != 0;
                    by_ip
                        .entry(n.ip)
                        .and_modify(|cur| *cur = *cur || is_live)
                        .or_insert(is_live);
                }
            }
        }
        if !used_netlink {
            for a in read_arp_entries(&self.cfg.arp_path) {
                if a.dev.starts_with("zt") && a.ip.parse::<Ipv4Addr>().is_ok() {
                    by_ip.insert(a.ip, true);
                }
            }
        }
        let mut out: Vec<(String, bool)> = by_ip.into_iter().collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    /// Build `list` RPC inventory rows for configured WireGuard / Tailscale / ZeroTier peers.
    /// Kept separate from `collect_devices_readonly()` so MAC-keyed LAN inventory and
    /// alias merge logic never collide on `mac: ""`.
    pub(crate) fn collect_tunnel_list_rows(&self) -> Vec<Value> {
        let snap = self.tunnel_ingress_snapshot();
        snap.ordered_ips
            .iter()
            .filter_map(|ip| snap.peers.get(ip))
            .filter(|p| !snap.is_self_ip(&p.ip))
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
                    "device_id": tunnel_presence_key(p.ingress, &p.ip),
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

    #[test]
    fn test_tunnel_presence_key_helpers() {
        let k = tunnel_presence_key("wg", "10.66.0.4");
        assert_eq!(k, "ing_wg_10_66_0_4");
        assert!(is_tunnel_presence_key(&k));
        assert!(!is_tunnel_presence_key("aa:bb:cc:dd:ee:ff"));

        assert_eq!(
            normalize_presence_key("AA:BB:CC:DD:EE:FF").as_deref(),
            Some("aa:bb:cc:dd:ee:ff")
        );
        assert_eq!(
            normalize_presence_key("ing_tailscale_100_80_1_10").as_deref(),
            Some("ing_tailscale_100_80_1_10")
        );
        assert_eq!(normalize_presence_key("ing_"), None);
        assert_eq!(normalize_presence_key("ing_BAD_CAPS"), None);
        assert_eq!(normalize_presence_key("ing_wg_10.66.0.4"), None);
        assert_eq!(normalize_presence_key(&format!("ing_{}", "a".repeat(61))), None);
        assert_eq!(normalize_presence_key("not-a-key"), None);

        assert_eq!(
            parse_tunnel_presence_key("ing_wg_10_66_0_4"),
            Some(("wg", "WG", "10.66.0.4".to_string()))
        );
        assert_eq!(
            parse_tunnel_presence_key("ing_tailscale_100_80_1_10"),
            Some(("tailscale", "TS", "100.80.1.10".to_string()))
        );
        assert_eq!(
            parse_tunnel_presence_key("ing_zerotier_172_25_0_9"),
            Some(("zerotier", "ZT", "172.25.0.9".to_string()))
        );
        assert_eq!(parse_tunnel_presence_key("ing_unknown_1_2_3_4"), None);
    }

    #[test]
    fn test_parse_tailscale_status_json_online_offline_self_and_cap() {
        let small = json!({
            "Self": {
                "HostName": "openwrt-router",
                "TailscaleIPs": ["100.80.1.2", "fd7a:115c:a1e0::2"],
                "Online": true
            },
            "Peer": {
                "self-dup": {
                    "HostName": "openwrt-router",
                    "TailscaleIPs": ["100.80.1.2"],
                    "Online": true
                },
                "p1": {
                    "HostName": " iPhone-15 ",
                    "DNSName": "iphone-15.tail.ts.net.",
                    "TailscaleIPs": ["100.80.1.10", "fd7a:115c:a1e0::10"],
                    "Online": true,
                    "Active": false,
                    "CurAddr": "203.0.113.5:41641",
                    "RxBytes": 1200,
                    "TxBytes": 3400
                },
                "p2": {
                    "HostName": "",
                    "DNSName": "macbook.tail.ts.net.",
                    "TailscaleIPs": ["100.80.1.11"],
                    "Online": false,
                    "Active": true,
                    "CurAddr": "",
                    "RxBytes": 0,
                    "TxBytes": 0
                },
                "p3": {
                    "HostName": "",
                    "DNSName": "",
                    "TailscaleIPs": ["100.80.1.12"],
                    "Online": false,
                    "Active": false,
                    "CurAddr": "192.168.1.55:41641",
                    "RxBytes": 0,
                    "TxBytes": 0
                }
            }
        });
        let (self_ips, peers) = parse_tailscale_status_json(&small.to_string());
        assert_eq!(self_ips, vec!["100.80.1.2".to_string()]);
        // Self IP excluded; all 3 remote peers retained because total <= 16.
        assert_eq!(peers.len(), 3);
        assert!(peers.iter().all(|p| p.ip != "100.80.1.2"));

        let p1 = peers.iter().find(|p| p.ip == "100.80.1.10").unwrap();
        assert_eq!(p1.ingress, "tailscale");
        assert_eq!(p1.tag, "TS");
        assert_eq!(p1.name, "iPhone-15");
        assert!(p1.online);
        assert_eq!(p1.self_ip, "100.80.1.2");
        assert!(!p1.is_local_endpoint);
        assert_eq!(p1.rx_bytes, 1200);
        assert_eq!(p1.tx_bytes, 3400);

        let p2 = peers.iter().find(|p| p.ip == "100.80.1.11").unwrap();
        assert_eq!(p2.name, "macbook");
        assert!(p2.online, "Active: true must count as online");

        let p3 = peers.iter().find(|p| p.ip == "100.80.1.12").unwrap();
        assert_eq!(p3.name, "100.80.1.12");
        assert!(!p3.online);
        assert!(p3.is_local_endpoint);

        // Large corporate Tailnet (> 16 peers): drops idle offline peers and caps at 64.
        let mut big_peers = serde_json::Map::new();
        for i in 0..80u32 {
            let online = i < 70;
            let bytes = if i == 70 { 500u64 } else { 0u64 };
            big_peers.insert(
                format!("node-{i}"),
                json!({
                    "HostName": format!("host-{i}"),
                    "TailscaleIPs": [format!("100.90.0.{}", i + 1)],
                    "Online": online,
                    "Active": false,
                    "RxBytes": bytes,
                    "TxBytes": 0
                }),
            );
        }
        let big = json!({
            "Self": { "TailscaleIPs": ["100.90.1.1"] },
            "Peer": big_peers,
        });
        let (_, filtered) = parse_tailscale_status_json(&big.to_string());
        assert_eq!(filtered.len(), TAILSCALE_LARGE_NET_CAP);
        assert!(filtered.iter().all(|p| p.online || p.rx_bytes > 0 || p.tx_bytes > 0));
    }

    #[test]
    fn test_parse_zerotier_networks_and_peers_json() {
        let nets = json!([
            {
                "id": "8056c2e21c000001",
                "assignedAddresses": ["172.25.0.2/16", "fd00::2/64", "172.25.0.2/16"]
            }
        ]);
        let parsed_nets = parse_zerotier_networks_json(&nets.to_string());
        assert_eq!(
            parsed_nets,
            vec![("172.25.0.2".to_string(), "172.25.0.2/16".to_string())]
        );

        let now_ms = 1_700_000_000_000u64;
        let peers = json!([
            {
                "address": "planet0001",
                "role": "PLANET",
                "latency": 20,
                "paths": [{ "active": true, "address": "1.2.3.4/9993", "lastReceive": now_ms - 1000 }]
            },
            {
                "address": "moon000001",
                "role": "MOON",
                "latency": 10,
                "paths": [{ "active": true, "address": "5.6.7.8/9993", "lastReceive": now_ms - 1000 }]
            },
            {
                "address": "leaf_lat",
                "role": "LEAF",
                "latency": 15,
                "paths": [{ "active": true, "preferred": true, "address": "203.0.113.10/9993", "lastReceive": now_ms - 500_000 }]
            },
            {
                "address": "leaf_path",
                "role": "LEAF",
                "latency": -1,
                "paths": [{ "active": true, "preferred": false, "address": "198.51.100.7/9993", "lastReceive": now_ms - 60_000 }]
            },
            {
                "address": "leaf_off",
                "role": "LEAF",
                "latency": -1,
                "paths": [{ "active": true, "preferred": false, "address": "198.51.100.8/9993", "lastReceive": now_ms - 250_000 }]
            }
        ]);
        let parsed = parse_zerotier_peers_json(&peers.to_string(), now_ms);
        assert_eq!(parsed.len(), 3, "PLANET and MOON must be excluded");
        let p_lat = parsed.iter().find(|p| p.address == "leaf_lat").unwrap();
        assert!(p_lat.online, "latency >= 0 means online");
        assert_eq!(p_lat.endpoint, "203.0.113.10:9993");

        let p_path = parsed.iter().find(|p| p.address == "leaf_path").unwrap();
        assert!(p_path.online, "active path within 180s means online");
        assert_eq!(p_path.endpoint, "198.51.100.7:9993");

        let p_off = parsed.iter().find(|p| p.address == "leaf_off").unwrap();
        assert!(!p_off.online, "latency < 0 and stale lastReceive means offline");
    }
}
