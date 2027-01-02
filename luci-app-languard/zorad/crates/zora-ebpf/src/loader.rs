//! Pure-Rust Aya TCX loader, interface safety filter, and in-memory DNS cache.
//!
//! Safety guarantees:
//! - Hard-rejects `lo`, `pppoe-wan`, `pppoe-*`, `ifb-*`, `dae*`, `sit*`, `teql*`,
//!   and any bridge slave port (`/sys/class/net/<iface>/master` exists).
//! - Classifies `ARPHRD_ETHER` (type=1) as L2 and `ARPHRD_NONE` (type=65534) as L3.
//! - Uses TCX `LinkOrder::first()` (`BPF_F_BEFORE`) on Linux 6.6+ without ever
//!   creating a `clsact` qdisc.
//! - Gracefully degrades (`active: false`, `degraded_reason: Some(...)`) when
//!   disabled, missing BTF, missing `.bpf.o`, or lacking kernel/permission support.
//! - Keeps DNS samples strictly in memory in M1 (never writes `/tmp/zora-dns-ips.json`).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tracing::warn;

use crate::dns::{parse_dns_query_event, parse_dns_response, DnsParsed, DnsQueryEvent};

const ARPHRD_ETHER: u16 = 1;
const ARPHRD_NONE: u16 = 65534;

const DEFAULT_DNS_CACHE_MAX: usize = 4096;
const DEFAULT_DNS_TTL_SECS: u64 = 86_400;

/// Byte length of `struct dns_event` header preceding `payload[512]` in `zora_tcx.bpf.c`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const DNS_EVENT_HEADER_LEN: usize = 48;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const DNS_EVENT_MAX_PAYLOAD: usize = 512;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const DNS_QUERY_QUEUE_MAX: usize = 512;

/// Maximum number of dual-stack IP entries in the kernel `IP_STATS` per-CPU hash map.
pub const IP_MAP_CAPACITY: usize = 4096;

#[cfg(zora_has_ebpf_obj)]
mod embedded {
    #[repr(C, align(32))]
    struct Aligned<T: ?Sized>(T);

    static DATA: &Aligned<[u8]> = &Aligned(*include_bytes!(concat!(
        env!("OUT_DIR"),
        "/zora_tcx.bpf.o"
    )));

    pub fn bytes() -> &'static [u8] {
        &DATA.0
    }
}

#[cfg(not(zora_has_ebpf_obj))]
mod embedded {
    pub fn bytes() -> &'static [u8] {
        &[]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IfaceMode {
    L2,
    L3,
}

fn default_network_uci_path() -> PathBuf {
    PathBuf::from("/etc/config/network")
}

fn default_proc_route_path() -> Option<PathBuf> {
    Some(PathBuf::from("/proc/net/route"))
}

fn default_family_v4() -> u8 {
    4
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EbpfConfig {
    pub enabled: bool,
    /// Explicit interface names to inspect. Empty = auto-discover safe L2/L3 interfaces.
    pub interfaces: Vec<String>,
    pub attach_ingress: bool,
    pub attach_egress: bool,
    pub dns_cache_max: usize,
    pub dns_ttl_secs: u64,
    pub sys_net_dir: PathBuf,
    pub btf_path: PathBuf,
    #[serde(default = "default_network_uci_path")]
    pub network_uci_path: PathBuf,
    #[serde(default = "default_proc_route_path")]
    pub proc_route_path: Option<PathBuf>,
}

impl Default for EbpfConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            interfaces: Vec::new(),
            attach_ingress: true,
            attach_egress: true,
            dns_cache_max: DEFAULT_DNS_CACHE_MAX,
            dns_ttl_secs: DEFAULT_DNS_TTL_SECS,
            sys_net_dir: PathBuf::from("/sys/class/net"),
            btf_path: PathBuf::from("/sys/kernel/btf/vmlinux"),
            network_uci_path: default_network_uci_path(),
            proc_route_path: default_proc_route_path(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachedIface {
    pub name: String,
    pub mode: IfaceMode,
    pub ingress: bool,
    pub egress: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IpByteCounter {
    pub ip: String,
    #[serde(default = "default_family_v4")]
    pub family: u8,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_pkts: u64,
    pub tx_pkts: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnsSample {
    pub ip: String,
    pub host: String,
    pub cnames: Vec<String>,
    pub ts: u64,
    pub ifindex: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EbpfStatsSnapshot {
    pub active: bool,
    pub degraded_reason: Option<String>,
    pub attached: Vec<AttachedIface>,
    pub l2_packets: u64,
    pub l3_packets: u64,
    pub v4_packets: u64,
    pub v6_packets: u64,
    pub dns_events_sent: u64,
    pub dns_events_dropped: u64,
    pub dns_cache_entries: usize,
    pub ip_map_entries: usize,
    pub ip_map_capacity: usize,
    pub ip_map_truncated: bool,
    pub ip_counters: Vec<IpByteCounter>,
}

/// Hard safety filter: interfaces that must NEVER receive a Zora TCX attachment.
pub fn is_forbidden_interface(iface: &str) -> bool {
    let name = iface.trim();
    if name.is_empty() || name.contains('/') || name.contains("..") {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    lower == "lo"
        || lower == "pppoe-wan"
        || lower.starts_with("pppoe-")
        || lower.starts_with("ifb-")
        || lower.starts_with("dae")
        || lower.starts_with("sit")
        || lower.starts_with("teql")
        || lower.starts_with("utun")
        || lower.starts_with("meta")
        || lower.starts_with("mihomo")
        || lower.starts_with("clash")
        || lower.starts_with("tun")
        || lower.starts_with("singtun")
        || lower.starts_with("openclash")
}

/// Inspect `<sys_net_dir>/<iface>` to enforce the hard safety filter, bridge-slave
/// exclusion, and L2 (`ARPHRD_ETHER=1`) vs L3 (`ARPHRD_NONE=65534`) classification.
pub fn classify_interface(sys_net_dir: &Path, iface: &str) -> Option<IfaceMode> {
    if is_forbidden_interface(iface) {
        return None;
    }

    let iface_dir = sys_net_dir.join(iface);
    if !iface_dir.exists() {
        return None;
    }

    // Never attach to a bridge slave port (e.g. eth0 mastered by br-lan).
    if iface_dir.join("master").exists() {
        return None;
    }

    let raw_type = fs::read_to_string(iface_dir.join("type")).ok()?;
    let arp_type: u16 = raw_type.trim().parse().ok()?;
    match arp_type {
        ARPHRD_ETHER => Some(IfaceMode::L2),
        ARPHRD_NONE => Some(IfaceMode::L3),
        _ => None,
    }
}

fn split_uci_tokens(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut in_token = false;

    for ch in line.chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                cur.push(ch);
            }
            continue;
        }
        match ch {
            '#' => break,
            '\'' | '"' => {
                quote = Some(ch);
                in_token = true;
            }
            c if c.is_ascii_whitespace() => {
                if in_token {
                    tokens.push(std::mem::take(&mut cur));
                    in_token = false;
                }
            }
            c => {
                cur.push(c);
                in_token = true;
            }
        }
    }
    if in_token {
        tokens.push(cur);
    }
    tokens
}

/// Parse OpenWrt `/etc/config/network` UCI text and extract all parent NIC names
/// (`option device` / `option ifname`) belonging to `config interface` blocks
/// with `option proto 'pppoe'`.
pub fn parse_uci_pppoe_devices(content: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut in_interface = false;
    let mut proto_is_pppoe = false;
    let mut section_devices: Vec<String> = Vec::new();

    let flush = |is_iface: bool,
                 is_pppoe: bool,
                 devs: &mut Vec<String>,
                 dst: &mut HashSet<String>| {
        if is_iface && is_pppoe {
            for dev in devs.drain(..) {
                if !dev.is_empty() && !dev.starts_with('@') {
                    dst.insert(dev);
                }
            }
        } else {
            devs.clear();
        }
    };

    for line in content.lines() {
        let tokens = split_uci_tokens(line);
        if tokens.is_empty() {
            continue;
        }
        match tokens[0].as_str() {
            "config" => {
                flush(in_interface, proto_is_pppoe, &mut section_devices, &mut out);
                in_interface = tokens.get(1).is_some_and(|t| t == "interface");
                proto_is_pppoe = false;
            }
            "option" | "list" if in_interface && tokens.len() >= 3 => match tokens[1].as_str() {
                "proto" => {
                    proto_is_pppoe = tokens[2].eq_ignore_ascii_case("pppoe");
                }
                "device" | "ifname" => {
                    for dev in tokens[2].split_ascii_whitespace() {
                        if !dev.is_empty() {
                            section_devices.push(dev.to_string());
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    flush(in_interface, proto_is_pppoe, &mut section_devices, &mut out);
    out
}

/// Inspect Linux `/proc/net/route` text and return `true` if `iface` has at least
/// one active (`RTF_UP`) non-default route targeting an RFC1918 or RFC6598 CGNAT subnet.
pub fn has_private_lan_route(route_content: &str, iface: &str) -> bool {
    for line in route_content.lines().skip(1) {
        let mut cols = line.split_ascii_whitespace();
        let Some(name) = cols.next() else {
            continue;
        };
        if name != iface {
            continue;
        }
        let Some(dest_hex) = cols.next() else {
            continue;
        };
        let _gw = cols.next();
        let Some(flags_hex) = cols.next() else {
            continue;
        };
        let _refcnt = cols.next();
        let _use_cnt = cols.next();
        let _metric = cols.next();
        let Some(mask_hex) = cols.next() else {
            continue;
        };

        let Ok(dest) = u32::from_str_radix(dest_hex, 16) else {
            continue;
        };
        let Ok(flags) = u32::from_str_radix(flags_hex, 16) else {
            continue;
        };
        let Ok(mask) = u32::from_str_radix(mask_hex, 16) else {
            continue;
        };

        // Ignore inactive routes and default route (0.0.0.0/0).
        if (flags & 0x0001) == 0 || dest == 0 || mask == 0 {
            continue;
        }

        let ip = Ipv4Addr::from(dest.to_ne_bytes());
        let o = ip.octets();
        if ip.is_private() || (o[0] == 100 && (64..=127).contains(&o[1])) {
            return true;
        }
    }
    false
}

pub fn discover_interfaces(cfg: &EbpfConfig) -> Vec<(String, IfaceMode)> {
    let auto_discover = cfg.interfaces.is_empty();
    let mut sys_names = Vec::new();
    if let Ok(rd) = fs::read_dir(&cfg.sys_net_dir) {
        for entry in rd.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                sys_names.push(name.to_string());
            }
        }
    }
    let has_pppoe_iface = sys_names.iter().any(|n| n.starts_with("pppoe-"));

    let uci_pppoe_devices: HashSet<String> = fs::read_to_string(&cfg.network_uci_path)
        .map(|s| parse_uci_pppoe_devices(&s))
        .unwrap_or_default();

    let route_text: Option<String> = if auto_discover && has_pppoe_iface {
        cfg.proc_route_path
            .as_ref()
            .and_then(|p| fs::read_to_string(p).ok())
    } else {
        None
    };

    let names: Vec<String> = if auto_discover {
        sys_names.sort();
        sys_names
    } else {
        cfg.interfaces.clone()
    };

    let mut result = Vec::new();
    for name in names {
        // Never attach to a physical/VLAN WAN carrier NIC declared under UCI proto 'pppoe'.
        if uci_pppoe_devices.contains(&name) {
            continue;
        }
        let Some(mode) = classify_interface(&cfg.sys_net_dir, &name) else {
            continue;
        };
        // When a PPPoE interface is present during auto-discovery, skip raw non-bridge
        // Ethernet NICs that carry no RFC1918/CGNAT LAN subnet route (typical PPPoE parent).
        if auto_discover
            && has_pppoe_iface
            && mode == IfaceMode::L2
            && !cfg.sys_net_dir.join(&name).join("bridge").exists()
            && route_text
                .as_deref()
                .is_some_and(|rt| !has_private_lan_route(rt, &name))
        {
            continue;
        }
        result.push((name, mode));
    }
    result
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Debug)]
struct DnsCache {
    max_entries: usize,
    ttl_secs: u64,
    entries: HashMap<String, DnsSample>,
}

/// Returns true for RFC 2544 benchmark / Clash & sing-box Fake-IPv4 range (`198.18.0.0/15`).
fn is_fake_ip_v4(ip: &Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 198 && (b == 18 || b == 19)
}

impl DnsCache {
    fn new(max_entries: usize, ttl_secs: u64) -> Self {
        Self {
            max_entries: max_entries.max(1),
            ttl_secs: ttl_secs.max(1),
            entries: HashMap::new(),
        }
    }

    fn purge_expired(&mut self, now: u64) {
        let ttl = self.ttl_secs;
        self.entries
            .retain(|_, v| now.saturating_sub(v.ts) <= ttl);
    }

    fn insert_parsed(&mut self, ifindex: u32, parsed: &DnsParsed, now: u64) {
        if parsed.qname.is_empty() {
            return;
        }
        let host = parsed.qname.clone();
        let cnames = parsed.cnames.clone();

        for ip in parsed
            .ipv4
            .iter()
            .filter(|ip| !ip.is_unspecified() && !is_fake_ip_v4(ip))
            .map(ToString::to_string)
            .chain(
                parsed
                    .ipv6
                    .iter()
                    .filter(|ip| !ip.is_unspecified())
                    .map(ToString::to_string),
            )
        {
            if !self.entries.contains_key(&ip) && self.entries.len() >= self.max_entries {
                self.purge_expired(now);
                if self.entries.len() >= self.max_entries {
                    if let Some(oldest_key) = self
                        .entries
                        .iter()
                        .min_by_key(|(_, v)| v.ts)
                        .map(|(k, _)| k.clone())
                    {
                        self.entries.remove(&oldest_key);
                    }
                }
            }
            self.entries.insert(
                ip.clone(),
                DnsSample {
                    ip,
                    host: host.clone(),
                    cnames: cnames.clone(),
                    ts: now,
                    ifindex,
                },
            );
        }
    }

    fn insert_sample(&mut self, sample: DnsSample, now: u64) {
        if sample.ip.is_empty() || sample.host.is_empty() {
            return;
        }
        if sample.ip.parse::<std::net::IpAddr>().is_ok_and(|ip| match ip {
            std::net::IpAddr::V4(v4) => v4.is_unspecified() || is_fake_ip_v4(&v4),
            std::net::IpAddr::V6(v6) => v6.is_unspecified(),
        }) {
            return;
        }
        if now.saturating_sub(sample.ts) > self.ttl_secs {
            return;
        }
        if self
            .entries
            .get(&sample.ip)
            .is_some_and(|existing| existing.ts > sample.ts)
        {
            return;
        }
        if !self.entries.contains_key(&sample.ip) && self.entries.len() >= self.max_entries {
            self.purge_expired(now);
            if self.entries.len() >= self.max_entries {
                if let Some(oldest_key) = self
                    .entries
                    .iter()
                    .min_by_key(|(_, v)| v.ts)
                    .map(|(k, _)| k.clone())
                {
                    self.entries.remove(&oldest_key);
                }
            }
        }
        self.entries.insert(sample.ip.clone(), sample);
    }

    fn lookup(&self, ip: &str, now: u64) -> Option<DnsSample> {
        let sample = self.entries.get(ip)?;
        if now.saturating_sub(sample.ts) > self.ttl_secs {
            return None;
        }
        Some(sample.clone())
    }

    fn snapshot(&self, limit: usize, now: u64) -> Vec<DnsSample> {
        let mut items: Vec<DnsSample> = self
            .entries
            .values()
            .filter(|v| now.saturating_sub(v.ts) <= self.ttl_secs)
            .cloned()
            .collect();
        items.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.ip.cmp(&b.ip)));
        if limit > 0 && items.len() > limit {
            items.truncate(limit);
        }
        items
    }

    fn len_live(&self, now: u64) -> usize {
        self.entries
            .values()
            .filter(|v| now.saturating_sub(v.ts) <= self.ttl_secs)
            .count()
    }
}

pub struct EbpfRuntime {
    active: bool,
    degraded_reason: Option<String>,
    attached: Vec<AttachedIface>,
    dns_cache: Arc<RwLock<DnsCache>>,
    dns_query_queue: Arc<Mutex<VecDeque<DnsQueryEvent>>>,
    #[cfg(target_os = "linux")]
    ebpf: Option<Arc<std::sync::Mutex<aya::Ebpf>>>,
    ringbuf_task: Option<tokio::task::JoinHandle<()>>,
}

impl Drop for EbpfRuntime {
    fn drop(&mut self) {
        if let Some(handle) = self.ringbuf_task.take() {
            handle.abort();
        }
    }
}

const MAX_DEGRADED_REASON_CHARS: usize = 300;

fn truncate_reason(reason: &str, max_chars: usize) -> String {
    if reason.chars().count() <= max_chars {
        return reason.to_string();
    }
    let keep = max_chars.saturating_sub(3);
    let mut out: String = reason.chars().take(keep).collect();
    out.push_str("...");
    out
}

impl EbpfRuntime {
    fn degraded(cfg: &EbpfConfig, reason: impl Into<String>) -> Self {
        let full_reason = reason.into();
        warn!(reason = %full_reason, "zora-ebpf running in degraded mode");
        let capped = truncate_reason(&full_reason, MAX_DEGRADED_REASON_CHARS);
        Self {
            active: false,
            degraded_reason: Some(capped),
            attached: Vec::new(),
            dns_cache: Arc::new(RwLock::new(DnsCache::new(
                cfg.dns_cache_max,
                cfg.dns_ttl_secs,
            ))),
            dns_query_queue: Arc::new(Mutex::new(VecDeque::new())),
            #[cfg(target_os = "linux")]
            ebpf: None,
            ringbuf_task: None,
        }
    }

    /// Start the eBPF TCX runtime. Never panics or crashes the daemon: any missing
    /// capability, embedded object, or load/attach error degrades gracefully.
    pub async fn start(cfg: EbpfConfig, shutdown: watch::Receiver<bool>) -> Self {
        if !cfg.enabled {
            return Self::degraded(&cfg, "disabled by configuration (--no-ebpf)");
        }

        let obj_bytes = embedded::bytes();
        if obj_bytes.is_empty() {
            return Self::degraded(&cfg, "no eBPF object embedded in binary");
        }

        #[cfg(target_os = "linux")]
        {
            linux::start_linux(cfg, obj_bytes, shutdown).await
        }

        #[cfg(not(target_os = "linux"))]
        {
            let _ = shutdown;
            Self::degraded(&cfg, "eBPF TCX is only supported on Linux")
        }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    /// Return the interface names where Zora currently holds an active TCX ingress attachment.
    pub fn attached_ingress_ifaces(&self) -> Vec<String> {
        if !self.active {
            return Vec::new();
        }
        self.attached
            .iter()
            .filter(|a| a.ingress)
            .map(|a| a.name.clone())
            .collect()
    }

    pub fn degraded_reason(&self) -> Option<&str> {
        self.degraded_reason.as_deref()
    }

    pub fn stats(&self) -> EbpfStatsSnapshot {
        let now = now_unix_secs();
        let dns_cache_entries = self
            .dns_cache
            .read()
            .map(|c| c.len_live(now))
            .unwrap_or(0);

        #[cfg(target_os = "linux")]
        if let Some(ref ebpf_lock) = self.ebpf {
            if let Ok(ebpf) = ebpf_lock.lock() {
                let ks = linux::read_kernel_stats(&ebpf);
                let ip_map_truncated = ks.ip_map_entries >= IP_MAP_CAPACITY;
                return EbpfStatsSnapshot {
                    active: self.active,
                    degraded_reason: self.degraded_reason.clone(),
                    attached: self.attached.clone(),
                    l2_packets: ks.l2,
                    l3_packets: ks.l3,
                    v4_packets: ks.v4,
                    v6_packets: ks.v6,
                    dns_events_sent: ks.sent,
                    dns_events_dropped: ks.dropped,
                    dns_cache_entries,
                    ip_map_entries: ks.ip_map_entries,
                    ip_map_capacity: IP_MAP_CAPACITY,
                    ip_map_truncated,
                    ip_counters: ks.ip_counters,
                };
            }
        }

        EbpfStatsSnapshot {
            active: self.active,
            degraded_reason: self.degraded_reason.clone(),
            attached: self.attached.clone(),
            l2_packets: 0,
            l3_packets: 0,
            v4_packets: 0,
            v6_packets: 0,
            dns_events_sent: 0,
            dns_events_dropped: 0,
            dns_cache_entries,
            ip_map_entries: 0,
            ip_map_capacity: IP_MAP_CAPACITY,
            ip_map_truncated: false,
            ip_counters: Vec::new(),
        }
    }

    pub fn dns_lookup(&self, ip: &str) -> Option<DnsSample> {
        let now = now_unix_secs();
        self.dns_cache
            .read()
            .ok()
            .and_then(|c| c.lookup(ip.trim(), now))
    }

    pub fn dns_snapshot(&self, limit: usize) -> Vec<DnsSample> {
        let now = now_unix_secs();
        self.dns_cache
            .read()
            .map(|c| c.snapshot(limit, now))
            .unwrap_or_default()
    }

    /// Record a parsed DNS response into the bounded in-memory cache.
    pub fn record_dns_sample(&self, ifindex: u32, parsed: &DnsParsed) {
        let now = now_unix_secs();
        if let Ok(mut cache) = self.dns_cache.write() {
            cache.insert_parsed(ifindex, parsed, now);
        }
    }

    /// Restore a persisted DNS sample (e.g. during WAL startup replay) into the in-memory cache.
    pub fn restore_dns_sample(&self, sample: DnsSample) {
        let now = now_unix_secs();
        if let Ok(mut cache) = self.dns_cache.write() {
            cache.insert_sample(sample, now);
        }
    }

    /// Drain all buffered AdGuard-style DNS query-response events captured since the last call.
    pub fn drain_dns_query_events(&self) -> Vec<DnsQueryEvent> {
        self.dns_query_queue
            .lock()
            .map(|mut q| q.drain(..).collect())
            .unwrap_or_default()
    }
}

/// Extract the LAN/WG client IP (`dst_ip` / `dst_ip6` on a UDP/53 response) from the 48-byte
/// `struct dns_event` header emitted by `zora_tcx.bpf.c`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn extract_client_ip(buf: &[u8]) -> String {
    match buf[14] {
        4 => {
            let ip = Ipv4Addr::from([buf[8], buf[9], buf[10], buf[11]]);
            if ip.is_unspecified() {
                String::new()
            } else {
                ip.to_string()
            }
        }
        6 => {
            let mut octets = [0u8; 16];
            octets.copy_from_slice(&buf[32..48]);
            let ip = Ipv6Addr::from(octets);
            if ip.is_unspecified() {
                String::new()
            } else {
                ip.to_string()
            }
        }
        _ => String::new(),
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn handle_dns_ringbuf_item(
    buf: &[u8],
    cache: &Arc<RwLock<DnsCache>>,
    query_queue: &Arc<Mutex<VecDeque<DnsQueryEvent>>>,
) {
    if buf.len() < DNS_EVENT_HEADER_LEN {
        return;
    }
    let ifindex = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]);
    let len = u16::from_ne_bytes([buf[12], buf[13]]) as usize;
    let avail = buf.len() - DNS_EVENT_HEADER_LEN;
    let pay_len = len.min(DNS_EVENT_MAX_PAYLOAD).min(avail);
    if pay_len < 12 {
        return;
    }
    let payload = &buf[DNS_EVENT_HEADER_LEN..DNS_EVENT_HEADER_LEN + pay_len];
    let now = now_unix_secs();

    if let Ok(parsed) = parse_dns_response(payload) {
        if !parsed.ipv4.is_empty() || !parsed.ipv6.is_empty() {
            if let Ok(mut guard) = cache.write() {
                guard.insert_parsed(ifindex, &parsed, now);
            }
        }
    }

    let client_ip = extract_client_ip(buf);
    if let Some(ev) = parse_dns_query_event(payload, client_ip, now, ifindex) {
        if let Ok(mut q) = query_queue.lock() {
            while q.len() >= DNS_QUERY_QUEUE_MAX {
                q.pop_front();
            }
            q.push_back(ev);
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::{HashSet, VecDeque};
    use std::ffi::CString;
    use std::net::{Ipv4Addr, Ipv6Addr};
    use std::sync::{Arc, Mutex, RwLock};

    use aya::maps::{MapData, PerCpuArray, PerCpuHashMap, RingBuf};
    use aya::programs::{LinkOrder, SchedClassifier, TcAttach, TcAttachType};
    use aya::{Ebpf, EbpfLoader, Pod};
    use tokio::io::unix::AsyncFd;
    use tokio::io::Interest;
    use tokio::sync::watch;
    use tracing::{debug, info, warn};

    use super::{
        discover_interfaces, handle_dns_ringbuf_item, AttachedIface, DnsCache, EbpfConfig,
        EbpfRuntime, IfaceMode, IpByteCounter,
    };
    use crate::dns::DnsQueryEvent;

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    struct IpKey {
        family: u8,
        _pad: [u8; 3],
        addr: [u8; 16],
    }
    unsafe impl Pod for IpKey {}

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    struct IpCounters {
        rx_bytes: u64,
        tx_bytes: u64,
        rx_pkts: u64,
        tx_pkts: u64,
    }
    unsafe impl Pod for IpCounters {}

    pub struct KernelStats {
        pub l2: u64,
        pub l3: u64,
        pub v4: u64,
        pub v6: u64,
        pub sent: u64,
        pub dropped: u64,
        pub ip_map_entries: usize,
        pub ip_counters: Vec<IpByteCounter>,
    }

    fn attach_prog(
        ebpf: &mut Ebpf,
        loaded: &mut HashSet<&'static str>,
        prog_name: &'static str,
        iface: &str,
        attach_type: TcAttachType,
    ) -> Result<(), String> {
        let prog_ref = ebpf
            .program_mut(prog_name)
            .ok_or_else(|| format!("missing BPF program '{prog_name}'"))?;
        let prog: &mut SchedClassifier = prog_ref
            .try_into()
            .map_err(|e| format!("program '{prog_name}' is not a SchedClassifier: {e}"))?;

        if loaded.insert(prog_name) {
            prog.load()
                .map_err(|e| format!("failed to load '{prog_name}': {e}"))?;
        }

        let iface_cstr = CString::new(iface)
            .map_err(|e| format!("invalid interface name '{iface}': {e}"))?;

        // Attach via TCX BPF_F_BEFORE so Zora observes before honk without clsact.
        prog.attach(
            iface_cstr.as_c_str(),
            TcAttach::Tcx {
                attach_type,
                order: LinkOrder::first(),
            },
        )
        .map_err(|e| format!("TCX attach '{prog_name}' on '{iface}' failed: {e}"))?;
        Ok(())
    }

    pub async fn start_linux(
        cfg: EbpfConfig,
        obj_bytes: &[u8],
        mut shutdown: watch::Receiver<bool>,
    ) -> EbpfRuntime {
        let candidates = discover_interfaces(&cfg);
        if candidates.is_empty() {
            return EbpfRuntime::degraded(&cfg, "no safe L2/L3 network interfaces found");
        }

        // aya 0.16 EbpfLoader::new() uses TargetBtf::System lazily and only opens
        // /sys/kernel/btf/vmlinux if the ELF has CO-RE relocations or typed ksyms.
        let mut ebpf = match EbpfLoader::new().load(obj_bytes) {
            Ok(e) => e,
            Err(e) => {
                return EbpfRuntime::degraded(&cfg, format!("EbpfLoader::load failed: {e}"))
            }
        };

        let mut loaded_progs: HashSet<&'static str> = HashSet::new();
        let mut attached: Vec<AttachedIface> = Vec::new();
        let mut last_err: Option<String> = None;

        for (iface, mode) in candidates {
            let (in_prog, eg_prog) = match mode {
                IfaceMode::L2 => ("tcx_l2_ingress", "tcx_l2_egress"),
                IfaceMode::L3 => ("tcx_l3_ingress", "tcx_l3_egress"),
            };

            let mut did_ingress = false;
            let mut did_egress = false;

            if cfg.attach_ingress {
                match attach_prog(
                    &mut ebpf,
                    &mut loaded_progs,
                    in_prog,
                    &iface,
                    TcAttachType::Ingress,
                ) {
                    Ok(()) => did_ingress = true,
                    Err(e) => {
                        warn!(iface = %iface, error = %e, "TCX ingress attach failed");
                        last_err = Some(e);
                    }
                }
            }

            if cfg.attach_egress {
                match attach_prog(
                    &mut ebpf,
                    &mut loaded_progs,
                    eg_prog,
                    &iface,
                    TcAttachType::Egress,
                ) {
                    Ok(()) => did_egress = true,
                    Err(e) => {
                        warn!(iface = %iface, error = %e, "TCX egress attach failed");
                        last_err = Some(e);
                    }
                }
            }

            if did_ingress || did_egress {
                info!(
                    iface = %iface,
                    mode = ?mode,
                    ingress = did_ingress,
                    egress = did_egress,
                    "attached Zora TCX observer"
                );
                attached.push(AttachedIface {
                    name: iface,
                    mode,
                    ingress: did_ingress,
                    egress: did_egress,
                });
            }
        }

        if attached.is_empty() {
            let reason = last_err.unwrap_or_else(|| "no TCX attachments succeeded".to_string());
            return EbpfRuntime::degraded(&cfg, reason);
        }

        let dns_cache = Arc::new(RwLock::new(DnsCache::new(
            cfg.dns_cache_max,
            cfg.dns_ttl_secs,
        )));
        let dns_query_queue: Arc<Mutex<VecDeque<DnsQueryEvent>>> =
            Arc::new(Mutex::new(VecDeque::new()));

        let ringbuf_task = match ebpf.take_map("DNS_EVENTS") {
            Some(map) => match RingBuf::try_from(map) {
                Ok(rb) => {
                    #[allow(deprecated)]
                    let async_fd_res = AsyncFd::with_interest(rb, Interest::READABLE);
                    match async_fd_res {
                        Ok(mut async_fd) => {
                            let cache_clone = Arc::clone(&dns_cache);
                            let query_queue_clone = Arc::clone(&dns_query_queue);
                            Some(tokio::spawn(async move {
                                loop {
                                    tokio::select! {
                                        changed = shutdown.changed() => {
                                            if changed.is_err() || *shutdown.borrow() {
                                                break;
                                            }
                                        }
                                        ready = async_fd.readable_mut() => {
                                            let mut guard = match ready {
                                                Ok(g) => g,
                                                Err(e) => {
                                                    warn!(error = %e, "DNS_EVENTS AsyncFd error");
                                                    break;
                                                }
                                            };
                                            let rb = guard.get_inner_mut();
                                            while let Some(item) = rb.next() {
                                                handle_dns_ringbuf_item(&item, &cache_clone, &query_queue_clone);
                                            }
                                            guard.clear_ready();
                                        }
                                    }
                                }
                                debug!("DNS_EVENTS ringbuf consumer stopped");
                            }))
                        }
                        Err(e) => {
                            warn!(error = %e, "failed to wrap DNS_EVENTS RingBuf in AsyncFd");
                            None
                        }
                    }
                }
                Err(e) => {
                    warn!(error = %e, "failed to open DNS_EVENTS as RingBuf");
                    None
                }
            },
            None => {
                warn!("DNS_EVENTS map missing from eBPF object");
                None
            }
        };

        EbpfRuntime {
            active: true,
            degraded_reason: None,
            attached,
            dns_cache,
            dns_query_queue,
            ebpf: Some(Arc::new(Mutex::new(ebpf))),
            ringbuf_task,
        }
    }

    fn sum_percpu_u64(arr: &PerCpuArray<&MapData, u64>, idx: u32) -> u64 {
        arr.get(&idx, 0)
            .map(|vals| vals.iter().copied().fold(0u64, u64::saturating_add))
            .unwrap_or(0)
    }

    pub fn read_kernel_stats(ebpf: &Ebpf) -> KernelStats {
        let mut l2 = 0u64;
        let mut l3 = 0u64;
        let mut sent = 0u64;
        let mut dropped = 0u64;
        let mut v4 = 0u64;
        let mut v6 = 0u64;

        if let Some(map) = ebpf.map("GLOBAL_STATS") {
            if let Ok(arr) = PerCpuArray::<&MapData, u64>::try_from(map) {
                l2 = sum_percpu_u64(&arr, 0);
                l3 = sum_percpu_u64(&arr, 1);
                sent = sum_percpu_u64(&arr, 2);
                dropped = sum_percpu_u64(&arr, 3);
                v4 = sum_percpu_u64(&arr, 4);
                v6 = sum_percpu_u64(&arr, 5);
            }
        }

        let mut counters = Vec::new();
        let mut ip_map_entries = 0usize;
        if let Some(map) = ebpf.map("IP_STATS") {
            if let Ok(ip_map) = PerCpuHashMap::<&MapData, IpKey, IpCounters>::try_from(map) {
                for (k, per_cpu) in ip_map.iter().flatten() {
                    ip_map_entries += 1;
                    let (ip, family) = match k.family {
                        4 => {
                            let octets = [k.addr[0], k.addr[1], k.addr[2], k.addr[3]];
                            (Ipv4Addr::from(octets).to_string(), 4u8)
                        }
                        6 => (Ipv6Addr::from(k.addr).to_string(), 6u8),
                        _ => continue,
                    };
                    let mut rx_bytes = 0u64;
                    let mut tx_bytes = 0u64;
                    let mut rx_pkts = 0u64;
                    let mut tx_pkts = 0u64;
                    for cpu in per_cpu.iter() {
                        rx_bytes = rx_bytes.saturating_add(cpu.rx_bytes);
                        tx_bytes = tx_bytes.saturating_add(cpu.tx_bytes);
                        rx_pkts = rx_pkts.saturating_add(cpu.rx_pkts);
                        tx_pkts = tx_pkts.saturating_add(cpu.tx_pkts);
                    }
                    counters.push(IpByteCounter {
                        ip,
                        family,
                        rx_bytes,
                        tx_bytes,
                        rx_pkts,
                        tx_pkts,
                    });
                }
            }
        }
        counters.sort_by(|a, b| a.ip.cmp(&b.ip));

        KernelStats {
            l2,
            l3,
            v4,
            v6,
            sent,
            dropped,
            ip_map_entries,
            ip_counters: counters,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_sys_net(tag: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "zora-ebpf-test-{}-{}",
            std::process::id(),
            tag
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        base
    }

    fn add_fake_iface(root: &Path, name: &str, arp_type: u16, has_master: bool) {
        let dir = root.join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("type"), format!("{arp_type}\n")).unwrap();
        if has_master {
            fs::create_dir_all(dir.join("master")).unwrap();
        }
    }

    fn add_fake_bridge(root: &Path, name: &str) {
        add_fake_iface(root, name, ARPHRD_ETHER, false);
        fs::create_dir_all(root.join(name).join("bridge")).unwrap();
    }

    #[test]
    fn forbidden_interface_safety_filter() {
        assert!(is_forbidden_interface("lo"));
        assert!(is_forbidden_interface("pppoe-wan"));
        assert!(is_forbidden_interface("pppoe-wan2"));
        assert!(is_forbidden_interface("ifb-pppoe-wan"));
        assert!(is_forbidden_interface("dae0"));
        assert!(is_forbidden_interface("daed"));
        assert!(is_forbidden_interface("sit0"));
        assert!(is_forbidden_interface("teql0"));
        assert!(is_forbidden_interface(""));
        assert!(is_forbidden_interface("../etc"));

        // Proxy TUN devices must never receive TCX attachments (case-insensitive).
        for iface in [
            "utun",
            "utun0",
            "Meta",
            "meta",
            "meta0",
            "mihomo",
            "mihomo0",
            "clash0",
            "tun0",
            "singtun0",
            "openclash",
            "openclash0",
        ] {
            assert!(
                is_forbidden_interface(iface),
                "expected proxy TUN interface '{iface}' to be forbidden"
            );
        }

        assert!(!is_forbidden_interface("br-lan"));
        assert!(!is_forbidden_interface("br-lan.1"));
        assert!(!is_forbidden_interface("wg0"));
        assert!(!is_forbidden_interface("wg-home"));
        assert!(!is_forbidden_interface("eth0"));
    }

    #[test]
    fn classifies_l2_l3_and_skips_bridge_slaves_and_forbidden() {
        let root = make_temp_sys_net("classify");
        add_fake_iface(&root, "lo", 772, false);
        add_fake_iface(&root, "pppoe-wan", 512, false);
        add_fake_iface(&root, "ifb-pppoe-wan", 1, false);
        add_fake_iface(&root, "dae0", 1, false);
        add_fake_iface(&root, "eth0", 1, true); // bridge slave -> must skip!
        add_fake_bridge(&root, "br-lan"); // ARPHRD_ETHER bridge -> L2
        add_fake_iface(&root, "wg0", 65534, false); // ARPHRD_NONE -> L3
        add_fake_iface(&root, "gre0", 778, false); // unsupported type -> skip

        assert_eq!(classify_interface(&root, "lo"), None);
        assert_eq!(classify_interface(&root, "pppoe-wan"), None);
        assert_eq!(classify_interface(&root, "ifb-pppoe-wan"), None);
        assert_eq!(classify_interface(&root, "dae0"), None);
        assert_eq!(classify_interface(&root, "eth0"), None);
        assert_eq!(classify_interface(&root, "gre0"), None);
        assert_eq!(classify_interface(&root, "br-lan"), Some(IfaceMode::L2));
        assert_eq!(classify_interface(&root, "wg0"), Some(IfaceMode::L3));

        let cfg = EbpfConfig {
            sys_net_dir: root.clone(),
            network_uci_path: root.join("missing-uci"),
            proc_route_path: None,
            ..EbpfConfig::default()
        };
        let found = discover_interfaces(&cfg);
        assert_eq!(
            found,
            vec![
                ("br-lan".to_string(), IfaceMode::L2),
                ("wg0".to_string(), IfaceMode::L3),
            ]
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parse_uci_pppoe_devices_skips_pppoe_parent_nic() {
        let uci = r#"
config interface 'loopback'
	option device 'lo'
	option proto 'static'

config interface 'lan'
	option device 'br-lan'
	option proto 'static'
	option ipaddr '192.168.1.5'

config interface 'wan'
	option device 'eth1' # physical WAN carrier
	option proto 'pppoe'

config interface 'wan2'
	option proto "pppoe"
	option ifname 'eth1.10'
"#;
        let devs = parse_uci_pppoe_devices(uci);
        assert!(devs.contains("eth1"));
        assert!(devs.contains("eth1.10"));
        assert!(!devs.contains("br-lan"));
        assert!(!devs.contains("lo"));

        let root = make_temp_sys_net("uci-pppoe");
        let sys_net = root.join("sys_net");
        fs::create_dir_all(&sys_net).unwrap();
        let uci_path = root.join("network");
        fs::write(&uci_path, uci).unwrap();

        add_fake_bridge(&sys_net, "br-lan");
        add_fake_iface(&sys_net, "eth1", ARPHRD_ETHER, false);
        add_fake_iface(&sys_net, "eth1.10", ARPHRD_ETHER, false);
        add_fake_iface(&sys_net, "wg0", ARPHRD_NONE, false);

        let cfg = EbpfConfig {
            sys_net_dir: sys_net,
            network_uci_path: uci_path,
            proc_route_path: None,
            ..EbpfConfig::default()
        };
        let found = discover_interfaces(&cfg);
        assert_eq!(
            found,
            vec![
                ("br-lan".to_string(), IfaceMode::L2),
                ("wg0".to_string(), IfaceMode::L3),
            ]
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn pppoe_route_heuristic_skips_parent_nic_keeps_bridge_vlan_and_wg() {
        let root = make_temp_sys_net("pppoe-route");
        let sys_net = root.join("sys_net");
        fs::create_dir_all(&sys_net).unwrap();

        add_fake_iface(&sys_net, "pppoe-wan", 512, false);
        add_fake_bridge(&sys_net, "br-lan");
        add_fake_iface(&sys_net, "eth1", ARPHRD_ETHER, false); // PPPoE parent: no route
        add_fake_iface(&sys_net, "eth0.20", ARPHRD_ETHER, false); // LAN VLAN: has 192.168.20.0/24
        add_fake_iface(&sys_net, "wg0", ARPHRD_NONE, false); // L3 WireGuard

        let lan_dest = u32::from_ne_bytes([192, 168, 1, 0]);
        let vlan_dest = u32::from_ne_bytes([192, 168, 20, 0]);
        let mask24 = u32::from_ne_bytes([255, 255, 255, 0]);
        let route_table = format!(
            "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n\
             pppoe-wan\t00000000\t00000000\t0001\t0\t0\t0\t00000000\t0\t0\t0\n\
             br-lan\t{lan_dest:08X}\t00000000\t0001\t0\t0\t0\t{mask24:08X}\t0\t0\t0\n\
             eth0.20\t{vlan_dest:08X}\t00000000\t0001\t0\t0\t0\t{mask24:08X}\t0\t0\t0\n"
        );
        let route_path = root.join("route");
        fs::write(&route_path, &route_table).unwrap();

        assert!(has_private_lan_route(&route_table, "eth0.20"));
        assert!(!has_private_lan_route(&route_table, "eth1"));
        assert!(!has_private_lan_route(&route_table, "pppoe-wan"));

        let cfg = EbpfConfig {
            sys_net_dir: sys_net,
            network_uci_path: root.join("missing-uci"),
            proc_route_path: Some(route_path),
            ..EbpfConfig::default()
        };
        let found = discover_interfaces(&cfg);
        assert_eq!(
            found,
            vec![
                ("br-lan".to_string(), IfaceMode::L2),
                ("eth0.20".to_string(), IfaceMode::L2),
                ("wg0".to_string(), IfaceMode::L3),
            ]
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn disabled_runtime_degrades_gracefully_and_dns_cache_works() {
        let (_tx, rx) = watch::channel(false);
        let cfg = EbpfConfig {
            enabled: false,
            dns_cache_max: 2,
            dns_ttl_secs: 60,
            ..EbpfConfig::default()
        };
        let rt = EbpfRuntime::start(cfg, rx).await;
        assert!(!rt.is_active());
        assert!(rt.degraded_reason().is_some());

        let parsed = DnsParsed {
            txid: 1,
            qname: "api.example.com".to_string(),
            cnames: vec!["edge.example.com".to_string()],
            ipv4: vec![Ipv4Addr::new(1, 1, 1, 1), Ipv4Addr::new(8, 8, 8, 8)],
            ipv6: vec![],
        };
        rt.record_dns_sample(5, &parsed);

        let s1 = rt.dns_lookup("1.1.1.1").expect("cached ip must exist");
        assert_eq!(s1.host, "api.example.com");
        assert_eq!(s1.ifindex, 5);
        assert_eq!(rt.dns_snapshot(10).len(), 2);

        // Inserting a 3rd IP must respect max_entries = 2.
        let parsed2 = DnsParsed {
            txid: 2,
            qname: "third.example.com".to_string(),
            cnames: vec![],
            ipv4: vec![Ipv4Addr::new(9, 9, 9, 9)],
            ipv6: vec![],
        };
        rt.record_dns_sample(5, &parsed2);
        assert_eq!(rt.dns_snapshot(10).len(), 2);
        assert!(rt.dns_lookup("9.9.9.9").is_some());

        let snap = rt.stats();
        assert!(!snap.active);
        assert_eq!(snap.dns_cache_entries, 2);
        assert_eq!(snap.ip_map_capacity, IP_MAP_CAPACITY);
        assert_eq!(snap.ip_map_capacity, 4096);
        assert!(!snap.ip_map_truncated);
    }

    #[tokio::test]
    async fn restore_dns_sample_and_ip_map_capacity() {
        let (_tx, rx) = watch::channel(false);
        let cfg = EbpfConfig {
            enabled: false,
            dns_cache_max: 4,
            dns_ttl_secs: 300,
            ..EbpfConfig::default()
        };
        let rt = EbpfRuntime::start(cfg, rx).await;
        let now = now_unix_secs();

        rt.restore_dns_sample(DnsSample {
            ip: "2606:4700:4700::1111".to_string(),
            host: "one.one.one.one".to_string(),
            cnames: vec![],
            ts: now,
            ifindex: 7,
        });
        // Expired sample must be ignored.
        rt.restore_dns_sample(DnsSample {
            ip: "198.51.100.1".to_string(),
            host: "stale.example.com".to_string(),
            cnames: vec![],
            ts: now.saturating_sub(600),
            ifindex: 7,
        });

        let restored = rt
            .dns_lookup("2606:4700:4700::1111")
            .expect("restored IPv6 DNS sample must exist");
        assert_eq!(restored.host, "one.one.one.one");
        assert_eq!(restored.ifindex, 7);
        assert!(rt.dns_lookup("198.51.100.1").is_none());

        let snap = rt.stats();
        assert_eq!(snap.v4_packets, 0);
        assert_eq!(snap.v6_packets, 0);
        assert_eq!(snap.ip_map_entries, 0);
        assert_eq!(snap.ip_map_capacity, 4096);
        assert!(!snap.ip_map_truncated);
    }

    fn build_dns_response_pkt(
        domain: &str,
        qtype: u16,
        rcode: u8,
        answer_a: Option<[u8; 4]>,
        answer_aaaa: Option<[u8; 16]>,
    ) -> Vec<u8> {
        let ancount: u16 = u16::from(answer_a.is_some()) + u16::from(answer_aaaa.is_some());
        let flags: u16 = 0x8180 | u16::from(rcode & 0x0F);
        let mut pkt = Vec::new();
        pkt.extend_from_slice(&0x4242u16.to_be_bytes()); // txid
        pkt.extend_from_slice(&flags.to_be_bytes());
        pkt.extend_from_slice(&1u16.to_be_bytes()); // qdcount
        pkt.extend_from_slice(&ancount.to_be_bytes());
        pkt.extend_from_slice(&0u16.to_be_bytes()); // nscount
        pkt.extend_from_slice(&0u16.to_be_bytes()); // arcount

        for label in domain.split('.') {
            pkt.push(label.len() as u8);
            pkt.extend_from_slice(label.as_bytes());
        }
        pkt.push(0);
        pkt.extend_from_slice(&qtype.to_be_bytes());
        pkt.extend_from_slice(&1u16.to_be_bytes()); // QCLASS=IN

        if let Some(ip4) = answer_a {
            pkt.extend_from_slice(&0xC00Cu16.to_be_bytes()); // ptr to offset 12
            pkt.extend_from_slice(&1u16.to_be_bytes()); // TYPE=A
            pkt.extend_from_slice(&1u16.to_be_bytes()); // CLASS=IN
            pkt.extend_from_slice(&60u32.to_be_bytes()); // TTL
            pkt.extend_from_slice(&4u16.to_be_bytes()); // RDLENGTH
            pkt.extend_from_slice(&ip4);
        }
        if let Some(ip6) = answer_aaaa {
            pkt.extend_from_slice(&0xC00Cu16.to_be_bytes()); // ptr to offset 12
            pkt.extend_from_slice(&28u16.to_be_bytes()); // TYPE=AAAA
            pkt.extend_from_slice(&1u16.to_be_bytes()); // CLASS=IN
            pkt.extend_from_slice(&60u32.to_be_bytes()); // TTL
            pkt.extend_from_slice(&16u16.to_be_bytes()); // RDLENGTH
            pkt.extend_from_slice(&ip6);
        }
        pkt
    }

    fn build_dns_ringbuf_event_v4(
        ifindex: u32,
        src_ip: [u8; 4],
        dst_ip: [u8; 4],
        payload: &[u8],
    ) -> Vec<u8> {
        let mut buf = vec![0u8; DNS_EVENT_HEADER_LEN + payload.len()];
        buf[0..4].copy_from_slice(&ifindex.to_ne_bytes());
        buf[4..8].copy_from_slice(&src_ip);
        buf[8..12].copy_from_slice(&dst_ip);
        buf[12..14].copy_from_slice(&(payload.len() as u16).to_ne_bytes());
        buf[14] = 4; // ip_ver
        buf[15] = 0; // pad
        buf[DNS_EVENT_HEADER_LEN..].copy_from_slice(payload);
        buf
    }

    fn build_dns_ringbuf_event_v6(
        ifindex: u32,
        src_ip6: [u8; 16],
        dst_ip6: [u8; 16],
        payload: &[u8],
    ) -> Vec<u8> {
        let mut buf = vec![0u8; DNS_EVENT_HEADER_LEN + payload.len()];
        buf[0..4].copy_from_slice(&ifindex.to_ne_bytes());
        buf[12..14].copy_from_slice(&(payload.len() as u16).to_ne_bytes());
        buf[14] = 6; // ip_ver
        buf[15] = 0; // pad
        buf[16..32].copy_from_slice(&src_ip6);
        buf[32..48].copy_from_slice(&dst_ip6);
        buf[DNS_EVENT_HEADER_LEN..].copy_from_slice(payload);
        buf
    }

    #[tokio::test]
    async fn dns_ringbuf_item_feeds_cache_and_query_event_queue() {
        let (_tx, rx) = watch::channel(false);
        let cfg = EbpfConfig {
            enabled: false,
            dns_cache_max: 64,
            dns_ttl_secs: 300,
            ..EbpfConfig::default()
        };
        let rt = EbpfRuntime::start(cfg, rx).await;
        assert!(rt.drain_dns_query_events().is_empty());

        // 1. IPv4 normal A response -> populates both DnsCache and query-event queue.
        let pkt_a = build_dns_response_pkt("example.com", 1, 0, Some([93, 184, 216, 34]), None);
        let ev_v4 = build_dns_ringbuf_event_v4(3, [192, 168, 1, 1], [192, 168, 1, 50], &pkt_a);
        handle_dns_ringbuf_item(&ev_v4, &rt.dns_cache, &rt.dns_query_queue);

        let cached_v4 = rt
            .dns_lookup("93.184.216.34")
            .expect("IPv4 A record must be cached in DnsCache");
        assert_eq!(cached_v4.host, "example.com");
        assert_eq!(cached_v4.ifindex, 3);

        // 2. IPv6 AAAA response -> populates both DnsCache and query-event queue with IPv6 client IP.
        let v6_ans: Ipv6Addr = "2606:2800:220:1:248:1893:25c8:1946".parse().unwrap();
        let v6_src: Ipv6Addr = "fd00::1".parse().unwrap();
        let v6_cli: Ipv6Addr = "fd00::42".parse().unwrap();
        let pkt_aaaa =
            build_dns_response_pkt("ipv6.example.com", 28, 0, None, Some(v6_ans.octets()));
        let ev_v6 = build_dns_ringbuf_event_v6(4, v6_src.octets(), v6_cli.octets(), &pkt_aaaa);
        handle_dns_ringbuf_item(&ev_v6, &rt.dns_cache, &rt.dns_query_queue);

        let cached_v6 = rt
            .dns_lookup("2606:2800:220:1:248:1893:25c8:1946")
            .expect("IPv6 AAAA record must be cached in DnsCache");
        assert_eq!(cached_v6.host, "ipv6.example.com");
        assert_eq!(cached_v6.ifindex, 4);

        // 3. NXDOMAIN response -> query-event queue only.
        let pkt_nx = build_dns_response_pkt("nope.invalid", 1, 3, None, None);
        let ev_nx = build_dns_ringbuf_event_v4(3, [192, 168, 1, 1], [192, 168, 1, 60], &pkt_nx);
        handle_dns_ringbuf_item(&ev_nx, &rt.dns_cache, &rt.dns_query_queue);

        // 4. 0.0.0.0 sinkhole response -> status == "blocked".
        let pkt_sink = build_dns_response_pkt("ads.example.com", 1, 0, Some([0, 0, 0, 0]), None);
        let ev_sink =
            build_dns_ringbuf_event_v4(3, [192, 168, 1, 1], [192, 168, 1, 70], &pkt_sink);
        handle_dns_ringbuf_item(&ev_sink, &rt.dns_cache, &rt.dns_query_queue);

        let drained = rt.drain_dns_query_events();
        assert_eq!(drained.len(), 4);
        assert!(rt.drain_dns_query_events().is_empty());

        assert_eq!(drained[0].client_ip, "192.168.1.50");
        assert_eq!(drained[0].domain, "example.com");
        assert_eq!(drained[0].qtype, "A");
        assert_eq!(drained[0].rcode, 0);
        assert_eq!(drained[0].status, "allowed");
        assert_eq!(drained[0].answers, vec!["93.184.216.34".to_string()]);
        assert_eq!(drained[0].ifindex, 3);

        assert_eq!(drained[1].client_ip, "fd00::42");
        assert_eq!(drained[1].domain, "ipv6.example.com");
        assert_eq!(drained[1].qtype, "AAAA");
        assert_eq!(drained[1].rcode, 0);
        assert_eq!(drained[1].status, "allowed");
        assert_eq!(
            drained[1].answers,
            vec!["2606:2800:220:1:248:1893:25c8:1946".to_string()]
        );
        assert_eq!(drained[1].ifindex, 4);

        assert_eq!(drained[2].client_ip, "192.168.1.60");
        assert_eq!(drained[2].domain, "nope.invalid");
        assert_eq!(drained[2].qtype, "A");
        assert_eq!(drained[2].rcode, 3);
        assert_eq!(drained[2].status, "nxdomain");
        assert!(drained[2].answers.is_empty());

        assert_eq!(drained[3].client_ip, "192.168.1.70");
        assert_eq!(drained[3].domain, "ads.example.com");
        assert_eq!(drained[3].qtype, "A");
        assert_eq!(drained[3].rcode, 0);
        assert_eq!(drained[3].status, "blocked");
        assert_eq!(drained[3].answers, vec!["0.0.0.0".to_string()]);

        // 5. Verify bounded queue drops oldest on overflow (> DNS_QUERY_QUEUE_MAX).
        for i in 0..(DNS_QUERY_QUEUE_MAX + 8) {
            let dom = format!("q{i}.example.com");
            let pkt = build_dns_response_pkt(&dom, 1, 3, None, None);
            let ev = build_dns_ringbuf_event_v4(3, [192, 168, 1, 1], [192, 168, 1, 80], &pkt);
            handle_dns_ringbuf_item(&ev, &rt.dns_cache, &rt.dns_query_queue);
        }
        let overflow = rt.drain_dns_query_events();
        assert_eq!(overflow.len(), DNS_QUERY_QUEUE_MAX);
        assert_eq!(overflow.first().unwrap().domain, "q8.example.com");
        assert_eq!(
            overflow.last().unwrap().domain,
            format!("q{}.example.com", DNS_QUERY_QUEUE_MAX + 7)
        );
    }

    #[test]
    fn dns_cache_insert_parsed_filters_unspecified_sinkhole_answers() {
        let mut cache = DnsCache::new(16, 60);
        let parsed = DnsParsed {
            txid: 7,
            qname: "ads.example.com".to_string(),
            cnames: vec![],
            ipv4: vec![Ipv4Addr::new(0, 0, 0, 0), Ipv4Addr::new(1, 2, 3, 4)],
            ipv6: vec![
                "::".parse::<Ipv6Addr>().unwrap(),
                "2001:db8::1".parse::<Ipv6Addr>().unwrap(),
            ],
        };
        cache.insert_parsed(9, &parsed, 100);
        assert!(cache.lookup("0.0.0.0", 100).is_none());
        assert!(cache.lookup("::", 100).is_none());
        assert!(cache.lookup("1.2.3.4", 100).is_some());
        assert!(cache.lookup("2001:db8::1", 100).is_some());

        // WAL replay path must also ignore unspecified sinkhole strings.
        cache.insert_sample(
            DnsSample {
                ip: "0.0.0.0".to_string(),
                host: "ads.example.com".to_string(),
                cnames: vec![],
                ts: 101,
                ifindex: 9,
            },
            101,
        );
        assert!(cache.lookup("0.0.0.0", 101).is_none());

        // RFC 2544 Fake-IP range (198.18.0.0/15) must never pollute DNS cache.
        let fake_parsed = DnsParsed {
            txid: 8,
            qname: "www.google.com".to_string(),
            cnames: vec![],
            ipv4: vec![
                Ipv4Addr::new(198, 18, 0, 12),
                Ipv4Addr::new(198, 19, 255, 254),
                Ipv4Addr::new(142, 250, 1, 1),
            ],
            ipv6: vec![],
        };
        cache.insert_parsed(9, &fake_parsed, 102);
        assert!(cache.lookup("198.18.0.12", 102).is_none());
        assert!(cache.lookup("198.19.255.254", 102).is_none());
        assert!(cache.lookup("142.250.1.1", 102).is_some());
        cache.insert_sample(
            DnsSample {
                ip: "198.18.1.5".to_string(),
                host: "fake.example.com".to_string(),
                cnames: vec![],
                ts: 103,
                ifindex: 9,
            },
            103,
        );
        assert!(cache.lookup("198.18.1.5", 103).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn embedded_ebpf_elf_parses_with_aya_obj() {
        use aya_obj::{Object, ProgramSection};

        let bytes = embedded::bytes();
        if bytes.is_empty() {
            return;
        }

        let obj = Object::parse(bytes).expect("aya_obj::Object::parse must accept zora_tcx.bpf.o");

        for prog_name in [
            "tcx_l2_ingress",
            "tcx_l2_egress",
            "tcx_l3_ingress",
            "tcx_l3_egress",
        ] {
            let prog = obj
                .programs
                .get(prog_name)
                .unwrap_or_else(|| panic!("missing BPF program '{prog_name}' in ELF"));
            assert!(
                matches!(prog.section, ProgramSection::SchedClassifier),
                "program '{prog_name}' has unexpected section {:?}",
                prog.section
            );
        }

        for map_name in ["IP_STATS", "GLOBAL_STATS", "DNS_EVENTS"] {
            assert!(
                obj.maps.contains_key(map_name),
                "missing BPF map '{map_name}' in ELF"
            );
        }

        // Guard Optimization #2: aya 0.16 lazily skips /sys/kernel/btf/vmlinux
        // only when the ELF contains neither CO-RE relocations nor typed ksyms.
        assert!(
            !obj.has_btf_relocations(),
            "zora_tcx.bpf.o must have zero CO-RE relocations to avoid vmlinux BTF VmHWM spike"
        );
        assert!(
            !obj.has_typed_ksyms(),
            "zora_tcx.bpf.o must have zero typed ksyms to avoid vmlinux BTF VmHWM spike"
        );
    }
}
