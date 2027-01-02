//! Scheme B: True `tc` Queue Shaping (`HTB + fq_codel` on LAN egress + `ifb-zora-up` on LAN
//! ingress) for per-device bandwidth limits, with automatic non-invasive fallback to `nftables`.
//!
//! Safety invariants:
//! - NEVER touches `pppoe-wan` or `ifb-pppoe-wan` (`qosmate` owns them).
//! - NEVER touches `skb->mark` / `fwmark` (`honk` owns marks `128/168/0xc0000000`); uses `u32`
//!   IPv4/IPv6 matching exclusively.
//! - NEVER clobbers a foreign shaping root qdisc (`htb 1:`, `cake`, `hfsc`, `tbf`, etc.) on LAN.
//! - 100% passive (zero `tc` / `ip` subprocesses) when `enabled == false` (`--read-only` or tests).

use std::collections::BTreeSet;
use std::fs;
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

use tracing::warn;

use crate::rpc::LanInfo;
use crate::state::is_excluded_lan_dev;

pub const ZORA_HTB_HANDLE: &str = "70:";
pub const ZORA_IFB_DEV: &str = "ifb-zora-up";
pub const ZORA_BYPASS_CLASS: &str = "70:10";

pub const ZORA_INGRESS_PRIO_V4_EXEMPT: u16 = 700;
pub const ZORA_INGRESS_PRIO_V6_EXEMPT: u16 = 701;
pub const ZORA_INGRESS_PRIO_V4_REDIR: u16 = 710;
pub const ZORA_INGRESS_PRIO_V6_REDIR: u16 = 711;

const ZORA_INGRESS_PRIOS: [u16; 4] = [
    ZORA_INGRESS_PRIO_V4_EXEMPT,
    ZORA_INGRESS_PRIO_V6_EXEMPT,
    ZORA_INGRESS_PRIO_V4_REDIR,
    ZORA_INGRESS_PRIO_V6_REDIR,
];

const RFC1918_CIDRS: [&str; 3] = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceLimitSpec {
    pub ip: String,
    pub ipv6_addrs: Vec<String>,
    pub up_kbps: u64,
    pub down_kbps: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TcApplyOutcome {
    pub uplink_active: bool,
    pub downlink_active: bool,
    pub mode: &'static str,
    pub reason: Option<String>,
    pub lan_devs: Vec<String>,
}

#[derive(Debug, Default)]
struct AppliedTcState {
    downlink_batches: Option<Vec<(String, String)>>,
    uplink_ifb_batch: Option<String>,
    uplink_ingress_batches: Option<Vec<(String, String)>>,
}

fn applied_tc_state() -> &'static Mutex<AppliedTcState> {
    static STATE: OnceLock<Mutex<AppliedTcState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(AppliedTcState::default()))
}

/// Convert positive finite Mbps to decimal kbps (`kbit`), clamped to `64..=10_000_000`.
pub fn mbps_to_kbps(mbps: f64) -> u64 {
    if !mbps.is_finite() || mbps <= 0.0 {
        return 0;
    }
    let raw = mbps * 1000.0;
    if !raw.is_finite() || raw >= 10_000_000.0 {
        10_000_000
    } else {
        raw.round().clamp(64.0, 10_000_000.0) as u64
    }
}

/// Compute HTB burst/cburst bytes (~125ms at `kbps`, clamped to `16 KiB..=256 KiB` for GSO/GRO).
pub fn htb_burst_bytes(kbps: u64) -> u64 {
    (kbps.saturating_mul(125) / 8).clamp(16_384, 262_144)
}

/// Check whether `tc qdisc show dev <d>` has Zora's root `htb 70:` qdisc installed.
pub fn qdisc_has_zora_htb(qdisc_show: &str) -> bool {
    qdisc_show.lines().any(|line| {
        let toks: Vec<&str> = line.split_whitespace().collect();
        toks.first() == Some(&"qdisc")
            && toks.get(1) == Some(&"htb")
            && toks.get(2) == Some(&ZORA_HTB_HANDLE)
            && toks.iter().skip(3).any(|&t| t == "root")
    })
}

/// Check whether `tc qdisc show dev <d>` allows Zora to install/replace root `htb 70:`.
/// Returns `false` if a foreign shaping qdisc (`htb 1:`, `cake`, `hfsc`, `tbf`, etc.) is present.
pub fn qdisc_allows_zora_htb(qdisc_show: &str) -> bool {
    if qdisc_show.trim().is_empty() {
        return true;
    }
    for line in qdisc_show.lines() {
        let toks: Vec<&str> = line.split_whitespace().collect();
        if toks.first() != Some(&"qdisc") || !toks.iter().skip(3).any(|&t| t == "root") {
            continue;
        }
        let kind = toks.get(1).copied().unwrap_or("");
        let handle = toks.get(2).copied().unwrap_or("");
        let allowed = matches!(
            kind,
            "noqueue" | "fq_codel" | "pfifo_fast" | "mq" | "fifo_fast"
        ) || (kind == "htb" && handle == ZORA_HTB_HANDLE);
        if !allowed {
            return false;
        }
    }
    true
}

/// Check whether `tc qdisc show dev <d>` includes an `ingress` qdisc at `ffff:`.
pub fn qdisc_has_ingress(qdisc_show: &str) -> bool {
    qdisc_show.lines().any(|line| {
        let toks: Vec<&str> = line.split_whitespace().collect();
        toks.first() == Some(&"qdisc")
            && toks.get(1) == Some(&"ingress")
            && toks.get(2) == Some(&"ffff:")
    })
}

/// Check whether `tc filter show dev <d> ingress` contains Zora's redirect filters (prio 710/711).
pub fn ingress_has_zora_redirect(filter_show: &str) -> bool {
    filter_show.lines().any(|line| {
        line.contains("pref 710")
            || line.contains("pref 711")
            || line.contains("prio 710")
            || line.contains("prio 711")
    })
}

/// Parse OpenWrt `/etc/config/network` UCI text and return all PPPoE parent NICs
/// (e.g. `eth1` under `config interface 'wan'` with `option proto 'pppoe'`).
pub fn parse_uci_pppoe_parent_devs(uci_network_content: &str) -> BTreeSet<String> {
    zora_ebpf::parse_uci_pppoe_devices(uci_network_content)
        .into_iter()
        .collect()
}

fn read_uci_pppoe_parent_devs(network_uci_path: &Path) -> BTreeSet<String> {
    fs::read_to_string(network_uci_path)
        .map(|s| parse_uci_pppoe_parent_devs(&s))
        .unwrap_or_default()
}

fn sanitize_tc_lan_dev(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 15 {
        return None;
    }
    if !s
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    if is_excluded_lan_dev(&lower)
        || zora_ebpf::is_forbidden_interface(&lower)
        || lower.starts_with("ppp")
    {
        return None;
    }
    Some(s.to_string())
}

/// Filter `LanInfo` candidate devices to safe LAN interfaces, strictly excluding
/// PPPoE/WAN parent NICs (such as `eth1` carrying a modem management IP) and forbidden devices.
pub(crate) fn resolve_tc_lan_devs_with_excluded(
    lan: &LanInfo,
    excluded_devs: &BTreeSet<String>,
) -> Vec<String> {
    let is_excluded = |dev: &str| -> bool {
        excluded_devs.contains(dev)
            || excluded_devs
                .iter()
                .any(|ex| ex.eq_ignore_ascii_case(dev))
    };
    let mut devs: Vec<String> = lan
        .devs
        .iter()
        .filter_map(|d| sanitize_tc_lan_dev(d))
        .filter(|d| !is_excluded(d))
        .collect();
    if devs.is_empty() {
        if let Some(primary) = sanitize_tc_lan_dev(&lan.primary_dev) {
            if !is_excluded(&primary) {
                devs.push(primary);
            }
        }
    }
    if devs.is_empty() {
        devs.push("br-lan".to_string());
    }
    devs.sort();
    devs.dedup();
    devs
}

fn resolve_tc_lan_devs(lan: &LanInfo, network_uci_path: &Path) -> Vec<String> {
    let pppoe_parents = read_uci_pppoe_parent_devs(network_uci_path);
    resolve_tc_lan_devs_with_excluded(lan, &pppoe_parents)
}

/// Pure decision helper for foreign TCX ingress detection.
/// On Linux 6.6+, any TCX ingress program returning `TC_ACT_OK` (`0`, e.g. `honk-core`)
/// causes `sch_handle_ingress()` to return immediately and skip classic `qdisc ingress ffff:`.
pub fn foreign_tcx_ingress_reason(
    lan_dev: &str,
    prog_cnt: u32,
    zora_ebpf_on_dev: bool,
) -> Option<String> {
    let expected_own = usize::from(zora_ebpf_on_dev);
    if (prog_cnt as usize) > expected_own {
        Some(format!(
            "foreign TCX ingress ({prog_cnt} progs) on {lan_dev} shadows tc ingress"
        ))
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
fn query_tcx_ingress_prog_cnt(lan_dev: &str) -> Option<u32> {
    use std::ffi::CString;

    // Linux uapi/linux/bpf.h permanent ABI constants verified against kernel 6.12 headers.
    const BPF_PROG_QUERY: libc::c_int = 16;
    const BPF_TCX_INGRESS: u32 = 46;

    #[repr(C)]
    #[derive(Default)]
    struct BpfProgQueryAttr {
        target_ifindex: u32,
        attach_type: u32,
        query_flags: u32,
        attach_flags: u32,
        prog_ids: u64,
        prog_cnt: u32,
        _pad: u32,
        prog_attach_flags: u64,
        link_ids: u64,
        link_attach_flags: u64,
        revision: u64,
    }
    const _: () = assert!(std::mem::size_of::<BpfProgQueryAttr>() == 64);

    let c_dev = CString::new(lan_dev).ok()?;
    let ifindex = unsafe { libc::if_nametoindex(c_dev.as_ptr()) };
    if ifindex == 0 {
        return None;
    }

    let mut attr = BpfProgQueryAttr {
        target_ifindex: ifindex,
        attach_type: BPF_TCX_INGRESS,
        ..Default::default()
    };
    let ret = unsafe {
        libc::syscall(
            libc::SYS_bpf,
            BPF_PROG_QUERY,
            &mut attr as *mut BpfProgQueryAttr,
            std::mem::size_of::<BpfProgQueryAttr>() as libc::c_uint,
        )
    };
    if ret == 0 {
        return Some(attr.prog_cnt);
    }
    if std::io::Error::last_os_error().raw_os_error() == Some(libc::ENOSPC) {
        return Some(attr.prog_cnt);
    }
    None
}

/// Query Linux `bpf(BPF_PROG_QUERY, BPF_TCX_INGRESS)` for `lan_dev` to detect whether any
/// non-Zora TCX ingress program is attached (which can short-circuit classic `qdisc ingress ffff:`).
pub fn detect_foreign_tcx_ingress(lan_dev: &str, zora_ebpf_on_dev: bool) -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        let prog_cnt = query_tcx_ingress_prog_cnt(lan_dev)?;
        foreign_tcx_ingress_reason(lan_dev, prog_cnt, zora_ebpf_on_dev)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (lan_dev, zora_ebpf_on_dev);
        None
    }
}

fn mask_ipv6_prefix(addr: Ipv6Addr, plen: u8) -> Ipv6Addr {
    if plen >= 128 {
        return addr;
    }
    if plen == 0 {
        return Ipv6Addr::UNSPECIFIED;
    }
    let mask = !0u128 << (128 - u32::from(plen));
    Ipv6Addr::from(u128::from(addr) & mask)
}

fn normalize_v6_prefix(raw: &str) -> Option<String> {
    let (addr_s, plen_s) = raw.trim().split_once('/')?;
    let addr: Ipv6Addr = addr_s.trim().parse().ok()?;
    let plen: u8 = plen_s.trim().parse().ok()?;
    if !(1..=128).contains(&plen) || addr.is_multicast() || addr.is_loopback() || addr.is_unspecified()
    {
        return None;
    }
    let masked = mask_ipv6_prefix(addr, plen);
    Some(format!("{masked}/{plen}"))
}

fn parse_spec_ips(spec: &DeviceLimitSpec) -> (Option<Ipv4Addr>, Vec<Ipv6Addr>) {
    let mut v4 = None;
    let mut v6s = Vec::new();
    match spec.ip.trim().parse::<IpAddr>() {
        Ok(IpAddr::V4(a)) if !a.is_unspecified() && !a.is_loopback() && !a.is_multicast() => {
            v4 = Some(a);
        }
        Ok(IpAddr::V6(a)) if !a.is_unspecified() && !a.is_loopback() && !a.is_multicast() => {
            v6s.push(a);
        }
        _ => {}
    }
    for raw in &spec.ipv6_addrs {
        if let Ok(a) = raw.trim().parse::<Ipv6Addr>() {
            if !a.is_unspecified()
                && !a.is_loopback()
                && !a.is_multicast()
                && !v6s.contains(&a)
            {
                v6s.push(a);
            }
        }
    }
    (v4, v6s)
}

/// Build an atomic `tc -batch -` script for LAN egress downlink shaping (`HTB 70: + fq_codel`).
pub fn build_downlink_tc_batch(
    lan_dev: &str,
    specs: &[DeviceLimitSpec],
    router_ips: &[String],
    lan_v6_prefixes: &[String],
) -> String {
    let Some(dev) = sanitize_tc_lan_dev(lan_dev) else {
        return String::new();
    };
    let mut lines = Vec::new();
    lines.push(format!(
        "qdisc replace dev {dev} root handle {ZORA_HTB_HANDLE} htb default 10 r2q 100"
    ));
    lines.push(format!(
        "class add dev {dev} parent {ZORA_HTB_HANDLE} classid 70:1 htb rate 10gbit ceil 10gbit"
    ));
    lines.push(format!(
        "class add dev {dev} parent 70:1 classid {ZORA_BYPASS_CLASS} htb rate 10gbit ceil 10gbit"
    ));

    // Prio 100: IPv4 LAN-to-LAN (3x3 RFC1918), router local IPs, multicast, broadcast -> 70:10.
    // Note: honk transparent proxy replies carry spoofed remote public `src`, so they are NOT
    // matched by router_ips and ARE shaped by the per-device prio 200 class below.
    for src in RFC1918_CIDRS {
        for dst in RFC1918_CIDRS {
            lines.push(format!(
                "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ip prio 100 u32 match ip src {src} match ip dst {dst} flowid {ZORA_BYPASS_CLASS}"
            ));
        }
    }
    let mut uniq_rips = BTreeSet::new();
    for raw in router_ips {
        if let Ok(ip) = raw.trim().parse::<Ipv4Addr>() {
            if !ip.is_unspecified() && uniq_rips.insert(ip) {
                lines.push(format!(
                    "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ip prio 100 u32 match ip src {ip}/32 flowid {ZORA_BYPASS_CLASS}"
                ));
            }
        }
    }
    lines.push(format!(
        "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ip prio 100 u32 match ip dst 224.0.0.0/4 flowid {ZORA_BYPASS_CLASS}"
    ));
    lines.push(format!(
        "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ip prio 100 u32 match ip dst 255.255.255.255/32 flowid {ZORA_BYPASS_CLASS}"
    ));

    // Prio 101: IPv6 link-local, multicast, loopback, and intra-LAN prefix -> 70:10.
    lines.push(format!(
        "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ipv6 prio 101 u32 match ip6 src fe80::/10 flowid {ZORA_BYPASS_CLASS}"
    ));
    lines.push(format!(
        "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ipv6 prio 101 u32 match ip6 dst fe80::/10 flowid {ZORA_BYPASS_CLASS}"
    ));
    lines.push(format!(
        "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ipv6 prio 101 u32 match ip6 dst ff00::/8 flowid {ZORA_BYPASS_CLASS}"
    ));
    lines.push(format!(
        "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ipv6 prio 101 u32 match ip6 dst ::1/128 flowid {ZORA_BYPASS_CLASS}"
    ));
    let mut uniq_v6_pfx = BTreeSet::new();
    for raw in lan_v6_prefixes {
        if let Some(pfx) = normalize_v6_prefix(raw) {
            if uniq_v6_pfx.insert(pfx.clone()) {
                lines.push(format!(
                    "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ipv6 prio 101 u32 match ip6 src {pfx} match ip6 dst {pfx} flowid {ZORA_BYPASS_CLASS}"
                ));
            }
        }
    }

    // Per-device classes (0x100 + idx); all IPv4 + IPv6 addresses of a device share ONE class.
    let mut class_idx: usize = 0;
    for spec in specs {
        if spec.down_kbps == 0 {
            continue;
        }
        let (v4, v6s) = parse_spec_ips(spec);
        if v4.is_none() && v6s.is_empty() {
            continue;
        }
        let minor = 0x100usize.saturating_add(class_idx);
        if minor > 0xfeff {
            break;
        }
        class_idx += 1;
        let k = spec.down_kbps;
        let b = htb_burst_bytes(k);
        lines.push(format!(
            "class add dev {dev} parent 70:1 classid 70:{minor:x} htb rate {k}kbit ceil {k}kbit burst {b} cburst {b}"
        ));
        lines.push(format!(
            "qdisc add dev {dev} parent 70:{minor:x} handle {minor:x}: fq_codel quantum 300 target 5ms interval 100ms"
        ));
        if let Some(ip4) = v4 {
            lines.push(format!(
                "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ip prio 200 u32 match ip dst {ip4}/32 flowid 70:{minor:x}"
            ));
        }
        for ip6 in v6s {
            lines.push(format!(
                "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ipv6 prio 201 u32 match ip6 dst {ip6}/128 flowid 70:{minor:x}"
            ));
        }
    }

    let mut out = lines.join("\n");
    out.push('\n');
    out
}

/// Build an atomic `tc -batch -` script for `ifb-zora-up` uplink shaping (`HTB 70: + fq_codel`).
pub fn build_uplink_ifb_tc_batch(specs: &[DeviceLimitSpec]) -> String {
    let dev = ZORA_IFB_DEV;
    let mut lines = Vec::new();
    lines.push(format!(
        "qdisc replace dev {dev} root handle {ZORA_HTB_HANDLE} htb default 10 r2q 100"
    ));
    lines.push(format!(
        "class add dev {dev} parent {ZORA_HTB_HANDLE} classid 70:1 htb rate 10gbit ceil 10gbit"
    ));
    lines.push(format!(
        "class add dev {dev} parent 70:1 classid {ZORA_BYPASS_CLASS} htb rate 10gbit ceil 10gbit"
    ));

    let mut class_idx: usize = 0;
    for spec in specs {
        if spec.up_kbps == 0 {
            continue;
        }
        let (v4, v6s) = parse_spec_ips(spec);
        if v4.is_none() && v6s.is_empty() {
            continue;
        }
        let minor = 0x100usize.saturating_add(class_idx);
        if minor > 0xfeff {
            break;
        }
        class_idx += 1;
        let k = spec.up_kbps;
        let b = htb_burst_bytes(k);
        lines.push(format!(
            "class add dev {dev} parent 70:1 classid 70:{minor:x} htb rate {k}kbit ceil {k}kbit burst {b} cburst {b}"
        ));
        lines.push(format!(
            "qdisc add dev {dev} parent 70:{minor:x} handle {minor:x}: fq_codel quantum 300 target 5ms interval 100ms"
        ));
        if let Some(ip4) = v4 {
            lines.push(format!(
                "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ip prio 200 u32 match ip src {ip4}/32 flowid 70:{minor:x}"
            ));
        }
        for ip6 in v6s {
            lines.push(format!(
                "filter add dev {dev} parent {ZORA_HTB_HANDLE} protocol ipv6 prio 201 u32 match ip6 src {ip6}/128 flowid 70:{minor:x}"
            ));
        }
    }

    let mut out = lines.join("\n");
    out.push('\n');
    out
}

/// Build an atomic `tc -batch -` script for LAN `ingress` (`parent ffff:`) selective redirect to
/// `ifb-zora-up`. Caller deletes Zora prios `700/701/710/711` best-effort before applying.
pub fn build_uplink_ingress_tc_batch(
    lan_dev: &str,
    specs: &[DeviceLimitSpec],
    lan_v6_prefixes: &[String],
) -> String {
    let Some(dev) = sanitize_tc_lan_dev(lan_dev) else {
        return String::new();
    };
    let mut lines = Vec::new();

    // Prio 700: IPv4 LAN/multicast/broadcast exemptions (`action ok` short-circuits redirect).
    for cidr in RFC1918_CIDRS {
        lines.push(format!(
            "filter add dev {dev} parent ffff: protocol ip prio {ZORA_INGRESS_PRIO_V4_EXEMPT} u32 match ip dst {cidr} action ok"
        ));
    }
    lines.push(format!(
        "filter add dev {dev} parent ffff: protocol ip prio {ZORA_INGRESS_PRIO_V4_EXEMPT} u32 match ip dst 224.0.0.0/4 action ok"
    ));
    lines.push(format!(
        "filter add dev {dev} parent ffff: protocol ip prio {ZORA_INGRESS_PRIO_V4_EXEMPT} u32 match ip dst 255.255.255.255/32 action ok"
    ));

    // Prio 701: IPv6 link-local, multicast, loopback, and LAN prefix exemptions.
    lines.push(format!(
        "filter add dev {dev} parent ffff: protocol ipv6 prio {ZORA_INGRESS_PRIO_V6_EXEMPT} u32 match ip6 dst fe80::/10 action ok"
    ));
    lines.push(format!(
        "filter add dev {dev} parent ffff: protocol ipv6 prio {ZORA_INGRESS_PRIO_V6_EXEMPT} u32 match ip6 dst ff00::/8 action ok"
    ));
    lines.push(format!(
        "filter add dev {dev} parent ffff: protocol ipv6 prio {ZORA_INGRESS_PRIO_V6_EXEMPT} u32 match ip6 dst ::1/128 action ok"
    ));
    let mut uniq_v6_pfx = BTreeSet::new();
    for raw in lan_v6_prefixes {
        if let Some(pfx) = normalize_v6_prefix(raw) {
            if uniq_v6_pfx.insert(pfx.clone()) {
                lines.push(format!(
                    "filter add dev {dev} parent ffff: protocol ipv6 prio {ZORA_INGRESS_PRIO_V6_EXEMPT} u32 match ip6 dst {pfx} action ok"
                ));
            }
        }
    }

    // Prio 710/711: selectively redirect ONLY uplink-limited devices into `ifb-zora-up`.
    let mut seen_v4 = BTreeSet::new();
    let mut seen_v6 = BTreeSet::new();
    for spec in specs {
        if spec.up_kbps == 0 {
            continue;
        }
        let (v4, v6s) = parse_spec_ips(spec);
        if let Some(ip4) = v4 {
            if seen_v4.insert(ip4) {
                lines.push(format!(
                    "filter add dev {dev} parent ffff: protocol ip prio {ZORA_INGRESS_PRIO_V4_REDIR} u32 match ip src {ip4}/32 action mirred egress redirect dev {ZORA_IFB_DEV}"
                ));
            }
        }
        for ip6 in v6s {
            if seen_v6.insert(ip6) {
                lines.push(format!(
                    "filter add dev {dev} parent ffff: protocol ipv6 prio {ZORA_INGRESS_PRIO_V6_REDIR} u32 match ip6 src {ip6}/128 action mirred egress redirect dev {ZORA_IFB_DEV}"
                ));
            }
        }
    }

    let mut out = lines.join("\n");
    out.push('\n');
    out
}

fn run_cmd(bin: &str, args: &[&str]) -> Result<(i32, String, String), String> {
    let out = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("spawn '{bin}' failed: {e}"))?;
    Ok((
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    ))
}

fn run_tc_batch(script: &str) -> Result<(), String> {
    let mut child = Command::new("tc")
        .args(["-batch", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("spawn 'tc -batch -' failed: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(script.as_bytes())
            .map_err(|e| format!("write tc batch stdin failed: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("wait 'tc -batch -' failed: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    let stdout = String::from_utf8_lossy(&out.stdout);
    let detail = if !err.trim().is_empty() {
        err.trim().to_string()
    } else {
        stdout.trim().to_string()
    };
    Err(format!(
        "tc -batch failed (rc={}): {detail}",
        out.status.code().unwrap_or(-1)
    ))
}

fn teardown_zora_htb_if_owned(dev: &str) {
    if let Ok((0, out, _)) = run_cmd("tc", &["qdisc", "show", "dev", dev]) {
        if qdisc_has_zora_htb(&out) {
            let _ = run_cmd("tc", &["qdisc", "del", "dev", dev, "root"]);
        }
    }
}

fn delete_zora_ingress_prios(dev: &str) {
    for prio in ZORA_INGRESS_PRIOS {
        let p = prio.to_string();
        let _ = run_cmd("tc", &["filter", "del", "dev", dev, "parent", "ffff:", "prio", &p]);
    }
}

fn teardown_zora_uplink(lan_devs: &[String]) {
    for dev in lan_devs {
        delete_zora_ingress_prios(dev);
        // Delete the `ingress` qdisc ONLY if no non-Zora ingress filters remain.
        if let Ok((0, qout, _)) = run_cmd("tc", &["qdisc", "show", "dev", dev]) {
            if qdisc_has_ingress(&qout) {
                if let Ok((0, fout, _)) = run_cmd("tc", &["filter", "show", "dev", dev, "ingress"]) {
                    if fout.trim().is_empty() {
                        let _ = run_cmd("tc", &["qdisc", "del", "dev", dev, "ingress"]);
                    }
                }
            }
        }
    }
    if Path::new("/sys/class/net").join(ZORA_IFB_DEV).exists() {
        let _ = run_cmd("ip", &["link", "del", "dev", ZORA_IFB_DEV]);
    }
}

fn apply_uplink_runtime(
    ifb_batch: &str,
    ingress_batches: &[(String, String)],
) -> Result<(), String> {
    let ifb_exists = run_cmd("ip", &["link", "show", "dev", ZORA_IFB_DEV])
        .map(|(rc, _, _)| rc == 0)
        .unwrap_or(false);
    if !ifb_exists {
        let _ = run_cmd("modprobe", &["-q", "ifb", "numifbs=0"]);
        let (rc, out, err) = run_cmd("ip", &["link", "add", "name", ZORA_IFB_DEV, "type", "ifb"])?;
        if rc != 0 {
            let detail = if !err.trim().is_empty() { err.trim() } else { out.trim() };
            return Err(format!("ip link add {ZORA_IFB_DEV} failed (rc={rc}): {detail}"));
        }
    }

    let (rc, out, err) = run_cmd(
        "ip",
        &["link", "set", "dev", ZORA_IFB_DEV, "up", "txqueuelen", "1000"],
    )?;
    if rc != 0 {
        let detail = if !err.trim().is_empty() { err.trim() } else { out.trim() };
        return Err(format!("ip link set {ZORA_IFB_DEV} up failed (rc={rc}): {detail}"));
    }

    // Clear existing Zora HTB 70: on ifb-zora-up first so `class add` never hits EEXIST.
    teardown_zora_htb_if_owned(ZORA_IFB_DEV);
    run_tc_batch(ifb_batch)?;

    for (dev, ing_batch) in ingress_batches {
        let (rc, qout, err) = run_cmd("tc", &["qdisc", "show", "dev", dev])?;
        if rc != 0 {
            return Err(format!("tc qdisc show dev {dev} failed: {}", err.trim()));
        }
        if !qdisc_has_ingress(&qout) {
            let (arc, aout, aerr) = run_cmd("tc", &["qdisc", "add", "dev", dev, "handle", "ffff:", "ingress"])?;
            if arc != 0 {
                let detail = if !aerr.trim().is_empty() { aerr.trim() } else { aout.trim() };
                return Err(format!("tc qdisc add ingress on {dev} failed (rc={arc}): {detail}"));
            }
        }
        delete_zora_ingress_prios(dev);
        run_tc_batch(ing_batch)?;
    }

    Ok(())
}

/// Reconcile Scheme B `tc` shaping (`br-lan` downlink HTB + `ifb-zora-up` uplink HTB) against
/// active device specs. Strictly passive (0 subprocesses) when `enabled == false`.
pub(crate) fn reconcile_tc_limits(
    specs: &[DeviceLimitSpec],
    lan: &LanInfo,
    enabled: bool,
    ebpf_attached_ifaces: &BTreeSet<String>,
    network_uci_path: &Path,
) -> TcApplyOutcome {
    let lan_devs = resolve_tc_lan_devs(lan, network_uci_path);
    if !enabled {
        return TcApplyOutcome {
            uplink_active: false,
            downlink_active: false,
            mode: "nft_fallback",
            reason: None,
            lan_devs,
        };
    }

    let has_down = specs.iter().any(|s| {
        if s.down_kbps == 0 {
            return false;
        }
        let (v4, v6s) = parse_spec_ips(s);
        v4.is_some() || !v6s.is_empty()
    });
    let has_up = specs.iter().any(|s| {
        if s.up_kbps == 0 {
            return false;
        }
        let (v4, v6s) = parse_spec_ips(s);
        v4.is_some() || !v6s.is_empty()
    });

    if !has_down {
        for dev in &lan_devs {
            teardown_zora_htb_if_owned(dev);
        }
        applied_tc_state()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .downlink_batches = None;
    }

    if !has_up {
        teardown_zora_uplink(&lan_devs);
        let mut st = applied_tc_state().lock().unwrap_or_else(|e| e.into_inner());
        st.uplink_ifb_batch = None;
        st.uplink_ingress_batches = None;
    }

    if !has_up && !has_down {
        return TcApplyOutcome {
            uplink_active: false,
            downlink_active: false,
            mode: "idle",
            reason: None,
            lan_devs,
        };
    }

    let mut router_ips = Vec::new();
    if let Ok(rip) = lan.primary_ip.trim().parse::<Ipv4Addr>() {
        if !rip.is_unspecified() {
            router_ips.push(rip.to_string());
        }
    }
    if router_ips.is_empty() {
        router_ips.push("192.168.1.1".to_string());
    }
    let lan_v6_prefixes: Vec<String> = lan
        .ipv6_prefixes
        .iter()
        .filter(|(net, plen)| {
            (1..=128).contains(plen)
                && !net.is_multicast()
                && !net.is_loopback()
                && !net.is_unspecified()
        })
        .map(|&(net, plen)| format!("{}/{plen}", mask_ipv6_prefix(net, plen)))
        .collect();

    let mut downlink_active = false;
    let mut down_reason: Option<String> = None;

    if has_down {
        let mut cur_qdiscs: Vec<(String, String)> = Vec::with_capacity(lan_devs.len());
        let mut precheck_err: Option<String> = None;
        for dev in &lan_devs {
            match run_cmd("tc", &["qdisc", "show", "dev", dev]) {
                Ok((0, out, _)) => {
                    if !qdisc_allows_zora_htb(&out) {
                        precheck_err = Some(format!(
                            "foreign root qdisc on {dev}; preserving existing shaper"
                        ));
                        break;
                    }
                    cur_qdiscs.push((dev.clone(), out));
                }
                Ok((rc, _, err)) => {
                    precheck_err = Some(format!(
                        "tc qdisc show dev {dev} failed (rc={rc}): {}",
                        err.trim()
                    ));
                    break;
                }
                Err(e) => {
                    precheck_err = Some(e);
                    break;
                }
            }
        }

        if let Some(reason) = precheck_err {
            warn!(reason = %reason, "downlink tc precheck failed; falling back to nftables");
            down_reason = Some(reason);
            applied_tc_state()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .downlink_batches = None;
        } else {
            let batches: Vec<(String, String)> = lan_devs
                .iter()
                .map(|dev| {
                    (
                        dev.clone(),
                        build_downlink_tc_batch(dev, specs, &router_ips, &lan_v6_prefixes),
                    )
                })
                .collect();

            let already_synced = cur_qdiscs.iter().all(|(_, out)| qdisc_has_zora_htb(out))
                && applied_tc_state()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .downlink_batches
                    .as_ref()
                    == Some(&batches);

            if already_synced {
                downlink_active = true;
            } else {
                let mut applied_devs: Vec<&str> = Vec::new();
                let mut apply_err: Option<String> = None;
                for ((dev, batch), (_, cur_out)) in batches.iter().zip(cur_qdiscs.iter()) {
                    if qdisc_has_zora_htb(cur_out) {
                        let _ = run_cmd("tc", &["qdisc", "del", "dev", dev, "root"]);
                    }
                    match run_tc_batch(batch) {
                        Ok(()) => applied_devs.push(dev.as_str()),
                        Err(e) => {
                            teardown_zora_htb_if_owned(dev);
                            for prev in &applied_devs {
                                teardown_zora_htb_if_owned(prev);
                            }
                            apply_err = Some(format!("downlink tc failed on {dev}: {e}"));
                            break;
                        }
                    }
                }
                if let Some(reason) = apply_err {
                    warn!(reason = %reason, "downlink tc apply failed; rolled back to nftables");
                    down_reason = Some(reason);
                    applied_tc_state()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .downlink_batches = None;
                } else {
                    applied_tc_state()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .downlink_batches = Some(batches);
                    downlink_active = true;
                }
            }
        }
    }

    let mut uplink_active = false;
    let mut up_reason: Option<String> = None;

    if has_up {
        let foreign_tcx = lan_devs.iter().find_map(|dev| {
            detect_foreign_tcx_ingress(dev, ebpf_attached_ifaces.contains(dev))
        });
        if let Some(reason) = foreign_tcx {
            warn!(
                reason = %reason,
                "foreign TCX ingress detected on LAN; tearing down Zora tc ingress/IFB and falling back uplink to nftables"
            );
            teardown_zora_uplink(&lan_devs);
            let mut st = applied_tc_state().lock().unwrap_or_else(|e| e.into_inner());
            st.uplink_ifb_batch = None;
            st.uplink_ingress_batches = None;
            up_reason = Some(reason);
        } else {
            let ifb_batch = build_uplink_ifb_tc_batch(specs);
            let ingress_batches: Vec<(String, String)> = lan_devs
                .iter()
                .map(|dev| {
                    (
                        dev.clone(),
                        build_uplink_ingress_tc_batch(dev, specs, &lan_v6_prefixes),
                    )
                })
                .collect();

            let cache_matches = {
                let st = applied_tc_state().lock().unwrap_or_else(|e| e.into_inner());
                st.uplink_ifb_batch.as_deref() == Some(ifb_batch.as_str())
                    && st.uplink_ingress_batches.as_ref() == Some(&ingress_batches)
            };
            let kernel_healthy = cache_matches
                && Path::new("/sys/class/net").join(ZORA_IFB_DEV).exists()
                && run_cmd("tc", &["qdisc", "show", "dev", ZORA_IFB_DEV])
                    .map(|(rc, out, _)| rc == 0 && qdisc_has_zora_htb(&out))
                    .unwrap_or(false)
                && lan_devs.iter().all(|dev| {
                    run_cmd("tc", &["filter", "show", "dev", dev, "ingress"])
                        .map(|(rc, out, _)| rc == 0 && ingress_has_zora_redirect(&out))
                        .unwrap_or(false)
                });

            if kernel_healthy {
                uplink_active = true;
            } else {
                match apply_uplink_runtime(&ifb_batch, &ingress_batches) {
                    Ok(()) => {
                        let mut st = applied_tc_state().lock().unwrap_or_else(|e| e.into_inner());
                        st.uplink_ifb_batch = Some(ifb_batch);
                        st.uplink_ingress_batches = Some(ingress_batches);
                        uplink_active = true;
                    }
                    Err(reason) => {
                        warn!(reason = %reason, "uplink tc apply failed; cleaning up and falling back to nftables");
                        teardown_zora_uplink(&lan_devs);
                        let mut st = applied_tc_state().lock().unwrap_or_else(|e| e.into_inner());
                        st.uplink_ifb_batch = None;
                        st.uplink_ingress_batches = None;
                        up_reason = Some(reason);
                    }
                }
            }
        }
    }

    let mode = match (has_up, has_down, uplink_active, downlink_active) {
        (false, false, _, _) => "idle",
        (true, false, true, _) | (false, true, _, true) | (true, true, true, true) => "tc_htb",
        (true, true, true, false) | (true, true, false, true) => "tc_partial",
        _ => "nft_fallback",
    };
    let reason = match (down_reason, up_reason) {
        (Some(d), Some(u)) => Some(format!("{d}; {u}")),
        (Some(d), None) => Some(d),
        (None, Some(u)) => Some(u),
        (None, None) => None,
    };

    TcApplyOutcome {
        uplink_active,
        downlink_active,
        mode,
        reason,
        lan_devs,
    }
}

/// Fast read-only self-heal probe used by the 55s maintenance tick.
/// Returns `true` if active bandwidth limits exist and Zora's `tc` qdisc / IFB / ingress redirect
/// state has drifted (e.g. after `network reload` or manual `tc` wipe).
pub fn tc_needs_self_heal(
    has_active_up: bool,
    has_active_down: bool,
    lan_devs: &[String],
    ebpf_attached_ifaces: &BTreeSet<String>,
    network_uci_path: &Path,
) -> bool {
    if !has_active_up && !has_active_down {
        return false;
    }
    let pppoe_parents = read_uci_pppoe_parent_devs(network_uci_path);
    let mut devs: Vec<String> = lan_devs
        .iter()
        .filter_map(|d| sanitize_tc_lan_dev(d))
        .filter(|d| !pppoe_parents.iter().any(|ex| ex.eq_ignore_ascii_case(d)))
        .collect();
    if devs.is_empty() {
        devs.push("br-lan".to_string());
    }
    devs.sort();
    devs.dedup();

    if has_active_down {
        for dev in &devs {
            let ok = run_cmd("tc", &["qdisc", "show", "dev", dev])
                .map(|(rc, out, _)| rc == 0 && qdisc_has_zora_htb(&out))
                .unwrap_or(false);
            if !ok {
                return true;
            }
        }
    }

    if has_active_up {
        let has_foreign_tcx = devs.iter().any(|dev| {
            detect_foreign_tcx_ingress(dev, ebpf_attached_ifaces.contains(dev)).is_some()
        });
        if has_foreign_tcx {
            // Foreign TCX shadows tc ingress; only flag drift if a stale IFB still needs cleanup.
            return Path::new("/sys/class/net").join(ZORA_IFB_DEV).exists();
        }
        if !Path::new("/sys/class/net").join(ZORA_IFB_DEV).exists() {
            return true;
        }
        let ifb_ok = run_cmd("tc", &["qdisc", "show", "dev", ZORA_IFB_DEV])
            .map(|(rc, out, _)| rc == 0 && qdisc_has_zora_htb(&out))
            .unwrap_or(false);
        if !ifb_ok {
            return true;
        }
        for dev in &devs {
            let ing_ok = run_cmd("tc", &["filter", "show", "dev", dev, "ingress"])
                .map(|(rc, out, _)| rc == 0 && ingress_has_zora_redirect(&out))
                .unwrap_or(false);
            if !ing_ok {
                return true;
            }
        }
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mbps_to_kbps_and_htb_burst_bytes() {
        assert_eq!(mbps_to_kbps(0.0), 0);
        assert_eq!(mbps_to_kbps(-1.0), 0);
        assert_eq!(mbps_to_kbps(f64::NAN), 0);
        assert_eq!(mbps_to_kbps(f64::INFINITY), 0);
        assert_eq!(mbps_to_kbps(0.01), 64);
        assert_eq!(mbps_to_kbps(2.0), 2000);
        assert_eq!(mbps_to_kbps(10.5), 10_500);
        assert_eq!(mbps_to_kbps(100_000.0), 10_000_000);

        assert_eq!(htb_burst_bytes(64), 16_384);
        assert_eq!(htb_burst_bytes(2000), 31_250);
        assert_eq!(htb_burst_bytes(10_000), 156_250);
        assert_eq!(htb_burst_bytes(100_000), 262_144);
    }

    #[test]
    fn test_qdisc_ownership_parsers() {
        assert!(qdisc_allows_zora_htb(""));
        assert!(qdisc_allows_zora_htb("qdisc noqueue 0: root refcnt 2\n"));
        assert!(qdisc_allows_zora_htb(
            "qdisc fq_codel 0: root refcnt 2 limit 10240p flows 1024\n"
        ));
        assert!(qdisc_allows_zora_htb(
            "qdisc pfifo_fast 0: root refcnt 2 bands 3\n"
        ));
        assert!(qdisc_allows_zora_htb("qdisc mq 0: root\n"));
        assert!(qdisc_allows_zora_htb("qdisc fifo_fast 0: root\n"));
        assert!(qdisc_allows_zora_htb(
            "qdisc htb 70: root refcnt 2 r2q 100 default 0x10\n\
             qdisc fq_codel 100: parent 70:100 limit 10240p\n\
             qdisc ingress ffff: parent ffff:fff1 ----------------\n"
        ));
        assert!(qdisc_has_zora_htb(
            "qdisc htb 70: root refcnt 2 r2q 100 default 0x10\n"
        ));
        assert!(!qdisc_has_zora_htb("qdisc noqueue 0: root refcnt 2\n"));
        assert!(!qdisc_has_zora_htb("qdisc htb 1: root refcnt 2 r2q 10\n"));

        // Foreign shapers must NEVER be clobbered.
        assert!(!qdisc_allows_zora_htb(
            "qdisc htb 1: root refcnt 2 r2q 10 default 0x10\n"
        ));
        assert!(!qdisc_allows_zora_htb(
            "qdisc cake 8001: root refcnt 2 bandwidth 100Mbit\n"
        ));
        assert!(!qdisc_allows_zora_htb(
            "qdisc hfsc 1: root refcnt 2 default 13\n"
        ));
        assert!(!qdisc_allows_zora_htb("qdisc tbf 1: root refcnt 2\n"));

        assert!(qdisc_has_ingress(
            "qdisc htb 70: root\nqdisc ingress ffff: parent ffff:fff1\n"
        ));
        assert!(!qdisc_has_ingress("qdisc noqueue 0: root\n"));

        assert!(ingress_has_zora_redirect(
            "filter parent ffff: protocol ip pref 710 u32 chain 0\n"
        ));
        assert!(ingress_has_zora_redirect(
            "filter parent ffff: protocol ipv6 pref 711 u32 chain 0\n"
        ));
        assert!(!ingress_has_zora_redirect(
            "filter parent ffff: protocol ip pref 700 u32 chain 0\n"
        ));
    }

    #[test]
    fn test_build_downlink_tc_batch_dual_stack_and_exemptions() {
        let specs = vec![
            DeviceLimitSpec {
                ip: "192.168.1.50".to_string(),
                ipv6_addrs: vec![
                    "2001:db8:1::50".to_string(),
                    "fd00:1::50".to_string(),
                ],
                up_kbps: 10_000,
                down_kbps: 20_000,
            },
            DeviceLimitSpec {
                ip: "192.168.1.60".to_string(),
                ipv6_addrs: vec![],
                up_kbps: 5_000,
                down_kbps: 0, // uplink-only: must not emit downlink class
            },
            DeviceLimitSpec {
                ip: "fd12:3456:789a::99".to_string(),
                ipv6_addrs: vec![],
                up_kbps: 0,
                down_kbps: 2_000,
            },
        ];

        let batch = build_downlink_tc_batch(
            "br-lan",
            &specs,
            &["192.168.1.1".to_string()],
            &["2001:db8:1::1/64".to_string()],
        );

        assert!(!batch.contains('\r'));
        assert!(!batch.contains("fwmark"));
        assert!(!batch.contains("pppoe-wan"));
        assert!(batch.contains("qdisc replace dev br-lan root handle 70: htb default 10 r2q 100"));
        assert!(batch.contains("class add dev br-lan parent 70: classid 70:1 htb rate 10gbit ceil 10gbit"));
        assert!(batch.contains("class add dev br-lan parent 70:1 classid 70:10 htb rate 10gbit ceil 10gbit"));

        // RFC1918 cross-pairs + router IP + multicast/broadcast exemptions.
        assert!(batch.contains("match ip src 192.168.0.0/16 match ip dst 10.0.0.0/8 flowid 70:10"));
        assert!(batch.contains("match ip src 10.0.0.0/8 match ip dst 172.16.0.0/12 flowid 70:10"));
        assert!(batch.contains("match ip src 192.168.1.1/32 flowid 70:10"));
        assert!(batch.contains("match ip dst 224.0.0.0/4 flowid 70:10"));
        assert!(batch.contains("match ip dst 255.255.255.255/32 flowid 70:10"));

        // IPv6 exemptions with canonical masked prefix.
        assert!(batch.contains("match ip6 src fe80::/10 flowid 70:10"));
        assert!(batch.contains("match ip6 dst fe80::/10 flowid 70:10"));
        assert!(batch.contains("match ip6 dst ff00::/8 flowid 70:10"));
        assert!(batch.contains("match ip6 dst ::1/128 flowid 70:10"));
        assert!(batch.contains("match ip6 src 2001:db8:1::/64 match ip6 dst 2001:db8:1::/64 flowid 70:10"));

        // Device 1 (dual-stack): IPv4 + 2 IPv6s share ONE class 70:100.
        assert!(batch.contains("class add dev br-lan parent 70:1 classid 70:100 htb rate 20000kbit ceil 20000kbit burst 262144 cburst 262144"));
        assert!(batch.contains("qdisc add dev br-lan parent 70:100 handle 100: fq_codel quantum 300 target 5ms interval 100ms"));
        assert!(batch.contains("protocol ip prio 200 u32 match ip dst 192.168.1.50/32 flowid 70:100"));
        assert!(batch.contains("protocol ipv6 prio 201 u32 match ip6 dst 2001:db8:1::50/128 flowid 70:100"));
        assert!(batch.contains("protocol ipv6 prio 201 u32 match ip6 dst fd00:1::50/128 flowid 70:100"));

        // Device 2 (down_kbps == 0) skipped.
        assert!(!batch.contains("192.168.1.60"));

        // Device 3 (IPv6-only) gets class 70:101.
        assert!(batch.contains("class add dev br-lan parent 70:1 classid 70:101 htb rate 2000kbit ceil 2000kbit burst 31250 cburst 31250"));
        assert!(batch.contains("protocol ipv6 prio 201 u32 match ip6 dst fd12:3456:789a::99/128 flowid 70:101"));

        // Excluded WAN/IFB devices rejected.
        assert!(build_downlink_tc_batch("pppoe-wan", &specs, &[], &[]).is_empty());
        assert!(build_downlink_tc_batch("ifb-pppoe-wan", &specs, &[], &[]).is_empty());
    }

    #[test]
    fn test_build_uplink_ifb_and_ingress_batches() {
        let specs = vec![
            DeviceLimitSpec {
                ip: "192.168.1.50".to_string(),
                ipv6_addrs: vec!["2001:db8:1::50".to_string()],
                up_kbps: 2_000,
                down_kbps: 10_000,
            },
            DeviceLimitSpec {
                ip: "192.168.1.70".to_string(),
                ipv6_addrs: vec![],
                up_kbps: 0, // downlink-only: must NOT be redirected on ingress
                down_kbps: 5_000,
            },
        ];

        let ifb = build_uplink_ifb_tc_batch(&specs);
        assert!(!ifb.contains('\r'));
        assert!(!ifb.contains("fwmark"));
        assert!(ifb.contains("qdisc replace dev ifb-zora-up root handle 70: htb default 10 r2q 100"));
        assert!(ifb.contains("class add dev ifb-zora-up parent 70:1 classid 70:100 htb rate 2000kbit ceil 2000kbit burst 31250 cburst 31250"));
        assert!(ifb.contains("qdisc add dev ifb-zora-up parent 70:100 handle 100: fq_codel quantum 300 target 5ms interval 100ms"));
        assert!(ifb.contains("protocol ip prio 200 u32 match ip src 192.168.1.50/32 flowid 70:100"));
        assert!(ifb.contains("protocol ipv6 prio 201 u32 match ip6 src 2001:db8:1::50/128 flowid 70:100"));
        assert!(!ifb.contains("192.168.1.70"));

        let ing = build_uplink_ingress_tc_batch(
            "br-lan",
            &specs,
            &["2001:db8:1::/64".to_string()],
        );
        assert!(!ing.contains('\r'));
        assert!(!ing.contains("fwmark"));
        assert!(ing.contains("parent ffff: protocol ip prio 700 u32 match ip dst 10.0.0.0/8 action ok"));
        assert!(ing.contains("parent ffff: protocol ip prio 700 u32 match ip dst 172.16.0.0/12 action ok"));
        assert!(ing.contains("parent ffff: protocol ip prio 700 u32 match ip dst 192.168.0.0/16 action ok"));
        assert!(ing.contains("parent ffff: protocol ip prio 700 u32 match ip dst 224.0.0.0/4 action ok"));
        assert!(ing.contains("parent ffff: protocol ip prio 700 u32 match ip dst 255.255.255.255/32 action ok"));
        assert!(ing.contains("parent ffff: protocol ipv6 prio 701 u32 match ip6 dst fe80::/10 action ok"));
        assert!(ing.contains("parent ffff: protocol ipv6 prio 701 u32 match ip6 dst ff00::/8 action ok"));
        assert!(ing.contains("parent ffff: protocol ipv6 prio 701 u32 match ip6 dst ::1/128 action ok"));
        assert!(ing.contains("parent ffff: protocol ipv6 prio 701 u32 match ip6 dst 2001:db8:1::/64 action ok"));
        assert!(ing.contains("parent ffff: protocol ip prio 710 u32 match ip src 192.168.1.50/32 action mirred egress redirect dev ifb-zora-up"));
        assert!(ing.contains("parent ffff: protocol ipv6 prio 711 u32 match ip6 src 2001:db8:1::50/128 action mirred egress redirect dev ifb-zora-up"));
        assert!(!ing.contains("192.168.1.70"));
    }

    #[test]
    fn test_passive_mode_runs_zero_subprocesses_and_filters_lan_devs() {
        let lan = LanInfo::new(
            "br-lan".to_string(),
            "192.168.1.1".to_string(),
            vec![
                "br-lan".to_string(),
                "pppoe-wan".to_string(),
                "ifb-pppoe-wan".to_string(),
                "ifb-zora-up".to_string(),
                "wg0".to_string(),
                "dae0".to_string(),
                "lo".to_string(),
            ],
            vec!["192.168.1.0/24".to_string()],
        );
        let specs = vec![DeviceLimitSpec {
            ip: "192.168.1.50".to_string(),
            ipv6_addrs: vec![],
            up_kbps: 2_000,
            down_kbps: 4_000,
        }];
        let empty_ebpf = BTreeSet::new();
        let missing_uci = Path::new("/nonexistent/zora-uci-network");
        let out = reconcile_tc_limits(&specs, &lan, false, &empty_ebpf, missing_uci);
        assert_eq!(out.mode, "nft_fallback");
        assert!(!out.uplink_active);
        assert!(!out.downlink_active);
        assert_eq!(out.lan_devs, vec!["br-lan".to_string()]);
        assert!(!tc_needs_self_heal(
            false,
            false,
            &out.lan_devs,
            &empty_ebpf,
            missing_uci
        ));
    }

    #[test]
    fn test_resolve_tc_lan_devs_excludes_pppoe_parent_and_forbidden() {
        let uci = r#"
config interface 'loopback'
	option device 'lo'
	option proto 'static'

config interface 'lan'
	option device 'br-lan'
	option proto 'static'
	option ipaddr '192.168.1.5'

config interface 'wan'
	option device 'eth1'
	option proto 'pppoe'

config interface 'wan2'
	option ifname 'eth2.10'
	option proto 'pppoe'

config interface 'modem'
	option proto 'static'
	option device 'eth1'
	option ipaddr '192.168.1.253'
"#;
        let pppoe_parents = parse_uci_pppoe_parent_devs(uci);
        assert!(pppoe_parents.contains("eth1"));
        assert!(pppoe_parents.contains("eth2.10"));
        assert!(!pppoe_parents.contains("br-lan"));

        let lan = LanInfo::new(
            "br-lan".to_string(),
            "192.168.1.5".to_string(),
            vec![
                "br-lan".to_string(),
                "eth1".to_string(),
                "eth2.10".to_string(),
                "pppoe-wan".to_string(),
                "ifb-pppoe-wan".to_string(),
                "dae0".to_string(),
                "wg0".to_string(),
                "lo".to_string(),
                "br-lan.20".to_string(),
            ],
            vec!["192.168.1.0/24".to_string()],
        );
        let devs = resolve_tc_lan_devs_with_excluded(&lan, &pppoe_parents);
        assert_eq!(devs, vec!["br-lan".to_string(), "br-lan.20".to_string()]);
    }

    #[test]
    fn test_foreign_tcx_ingress_reason_threshold() {
        // When Zora eBPF is attached to br-lan, prog_cnt <= 1 is Zora-only (no foreign TCX).
        assert_eq!(foreign_tcx_ingress_reason("br-lan", 0, true), None);
        assert_eq!(foreign_tcx_ingress_reason("br-lan", 1, true), None);
        let r2 = foreign_tcx_ingress_reason("br-lan", 2, true)
            .expect("2 progs with Zora attached must detect foreign TCX");
        assert!(r2.contains("2 progs"));
        assert!(r2.contains("br-lan"));

        // When Zora eBPF is NOT attached to br-lan, prog_cnt >= 1 means foreign TCX is present.
        assert_eq!(foreign_tcx_ingress_reason("br-lan", 0, false), None);
        let r1 = foreign_tcx_ingress_reason("br-lan", 1, false)
            .expect("1 prog without Zora attached must detect foreign TCX");
        assert!(r1.contains("1 progs"));
        assert!(r1.contains("br-lan"));
    }
}
