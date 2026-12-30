//! Runtime bridge wiring `zora-ctnetlink` as Linux primary flow counter source
//! with graceful fallback to `/proc/net/nf_conntrack` and flow-offload detection.

use std::fs;
use std::path::Path;

use tracing::debug;
use zora_ctnetlink::{
    detect_flow_offload, CtEntry, CtNetlinkClient, FlowOffloadInfo, IpAddr as CtIpAddr, AF_INET,
    FLOW_OFFLOAD_ACCOUNTING_NOTE,
};

use crate::state::{read_conntrack_entries, ConntrackEntry};

pub(crate) const DEFAULT_FIREWALL_UCI_PATH: &str = "/etc/config/firewall";

pub(crate) struct CtNetlinkBridge {
    live_linux: bool,
    client: Option<CtNetlinkClient>,
    source: &'static str,
}

impl CtNetlinkBridge {
    /// Initialize the ctnetlink collector. When `live_linux` is true on Linux,
    /// attempts to open a `NETLINK_NETFILTER` dump socket; falls back cleanly to
    /// procfs when running off-Linux, without `CAP_NET_ADMIN`, or in tests.
    pub(crate) fn new(live_linux: bool) -> Self {
        let client = if live_linux {
            match CtNetlinkClient::open_dump() {
                Ok(c) => Some(c),
                Err(e) => {
                    debug!(error = %e, "ctnetlink unavailable; falling back to /proc/net/nf_conntrack");
                    None
                }
            }
        } else {
            None
        };
        let source = if client.is_some() {
            "ctnetlink"
        } else {
            "procfs"
        };
        Self {
            live_linux,
            client,
            source,
        }
    }

    pub(crate) fn active_source(&self) -> &'static str {
        self.source
    }

    fn reopen_client(&mut self) {
        if !self.live_linux {
            self.client = None;
            return;
        }
        self.client = None;
        match CtNetlinkClient::open_dump() {
            Ok(c) => self.client = Some(c),
            Err(e) => {
                debug!(error = %e, "ctnetlink reopen failed; keeping procfs fallback");
            }
        }
    }

    /// Read conntrack entries via Linux `ctnetlink` when available on the live router
    /// path (`/proc/net/nf_conntrack`), falling back seamlessly to procfs parsing on
    /// non-Linux, test fixture paths, permission denial, or transient netlink ENOBUFS/INTR.
    ///
    /// Returned `ConntrackEntry` tuples preserve exact 4-tuples so `honk_poll`'s
    /// `seen_4t` filter continues to exclude Honk eBPF TPROXY flows with zero 2x
    /// double-counting.
    pub(crate) fn read_entries(&mut self, proc_path: &Path) -> (Vec<ConntrackEntry>, &'static str) {
        if proc_path == Path::new("/proc/net/nf_conntrack") && self.live_linux {
            if self.client.is_none() {
                self.reopen_client();
            }
            if let Some(client) = self.client.as_mut() {
                match client.dump_conntrack() {
                    Ok(dump) if dump.is_usable_for_apply() => {
                        let entries = dump
                            .entries
                            .iter()
                            .filter_map(ct_entry_to_conntrack_entry)
                            .collect();
                        self.source = "ctnetlink";
                        return (entries, "ctnetlink");
                    }
                    Ok(dump) => {
                        debug!(
                            enobufs = dump.enobufs,
                            dump_intr = dump.dump_intr,
                            "ctnetlink dump interrupted/ENOBUFS; using procfs fallback for tick"
                        );
                        if dump.enobufs {
                            self.reopen_client();
                        }
                    }
                    Err(e) => {
                        debug!(error = %e, "ctnetlink dump failed; reopening socket and using procfs fallback");
                        self.reopen_client();
                    }
                }
            }
        }
        self.source = "procfs";
        (read_conntrack_entries(proc_path), "procfs")
    }
}

/// Convert a wire `zora_ctnetlink::CtEntry` into `zora_core`'s IPv4 `ConntrackEntry`
/// format while preserving exact orig/reply 4-tuples and byte counters.
pub(crate) fn ct_entry_to_conntrack_entry(e: &CtEntry) -> Option<ConntrackEntry> {
    if e.family != AF_INET || e.tuple_orig.l3proto != AF_INET {
        return None;
    }
    let orig_src = format_v4(e.tuple_orig.src)?;
    let orig_dst = format_v4(e.tuple_orig.dst)?;
    let rep_src = e
        .tuple_reply
        .as_ref()
        .and_then(|r| format_v4(r.src))
        .unwrap_or_else(|| orig_dst.clone());
    let proto = match e.tuple_orig.l4proto {
        6 => "tcp".to_string(),
        17 => "udp".to_string(),
        1 => "icmp".to_string(),
        other => format!("proto{other}"),
    };
    Some(ConntrackEntry {
        proto,
        orig_src,
        orig_dst,
        rep_src,
        orig_sport: e.tuple_orig.src_port,
        orig_dport: e.tuple_orig.dst_port,
        orig_bytes: e.counters_orig.map(|c| c.bytes).unwrap_or(0),
        rep_bytes: e.counters_reply.map(|c| c.bytes).unwrap_or(0),
    })
}

fn format_v4(ip: CtIpAddr) -> Option<String> {
    match ip {
        CtIpAddr::V4(b) => Some(format!("{}.{}.{}.{}", b[0], b[1], b[2], b[3])),
        CtIpAddr::V6(_) => None,
    }
}

/// Inspect OpenWrt firewall config (`/etc/config/firewall`) for software/hardware
/// flow offloading, returning structured status + accounting note.
pub(crate) fn detect_router_flow_offload(firewall_path: &Path) -> FlowOffloadInfo {
    let Ok(meta) = fs::metadata(firewall_path) else {
        return FlowOffloadInfo::default();
    };
    if !meta.is_file() || meta.len() > 256 * 1024 {
        return FlowOffloadInfo::default();
    }
    let Ok(raw) = fs::read_to_string(firewall_path) else {
        return FlowOffloadInfo::default();
    };
    detect_flow_offload(&raw)
}

pub(crate) fn flow_offload_json(info: &FlowOffloadInfo) -> serde_json::Value {
    serde_json::json!({
        "software_offload": info.software_offload,
        "hardware_offload": info.hardware_offload,
        "offload_active": info.offload_active,
        "note": if info.offload_active { FLOW_OFFLOAD_ACCOUNTING_NOTE } else { "" },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use zora_ctnetlink::{CtCounters, CtTuple};

    #[test]
    fn test_ct_entry_conversion_preserves_4tuple_and_counters() {
        let entry = CtEntry {
            id: 42,
            family: AF_INET,
            tuple_orig: CtTuple {
                l3proto: AF_INET,
                l4proto: 6,
                src: CtIpAddr::V4([192, 168, 1, 20]),
                dst: CtIpAddr::V4([93, 184, 216, 34]),
                src_port: 54321,
                dst_port: 443,
                icmp_id: None,
                icmp_type: None,
                icmp_code: None,
                zone: 0,
            },
            tuple_reply: Some(CtTuple {
                l3proto: AF_INET,
                l4proto: 6,
                src: CtIpAddr::V4([93, 184, 216, 34]),
                dst: CtIpAddr::V4([203, 0, 113, 5]),
                src_port: 443,
                dst_port: 54321,
                icmp_id: None,
                icmp_type: None,
                icmp_code: None,
                zone: 0,
            }),
            counters_orig: Some(CtCounters::new(10, 1500)),
            counters_reply: Some(CtCounters::new(20, 9000)),
            mark: 0,
            status: 0,
            timeout: 120,
            tcp_state: Some(3),
            zone: 0,
        };
        let converted = ct_entry_to_conntrack_entry(&entry).expect("v4 converts");
        assert_eq!(converted.proto, "tcp");
        assert_eq!(converted.orig_src, "192.168.1.20");
        assert_eq!(converted.orig_dst, "93.184.216.34");
        assert_eq!(converted.rep_src, "93.184.216.34");
        assert_eq!(converted.orig_sport, 54321);
        assert_eq!(converted.orig_dport, 443);
        assert_eq!(converted.orig_bytes, 1500);
        assert_eq!(converted.rep_bytes, 9000);
    }

    #[test]
    fn test_bridge_falls_back_to_procfs_fixture_and_detects_offload() {
        let dir = std::env::temp_dir().join(format!("zora-ct-bridge-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let ct = dir.join("nf_conntrack");
        fs::write(
            &ct,
            "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.15 dst=1.1.1.1 sport=40000 dport=443 packets=3 bytes=300 src=1.1.1.1 dst=203.0.113.1 sport=443 dport=40000 packets=4 bytes=800 [ASSURED]\n",
        )
        .unwrap();
        let fw = dir.join("firewall");
        fs::write(
            &fw,
            "config defaults\n\toption flow_offloading '1'\n\toption flow_offloading_hw '0'\n",
        )
        .unwrap();

        let mut bridge = CtNetlinkBridge::new(false);
        let (rows, src) = bridge.read_entries(&ct);
        assert_eq!(src, "procfs");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].orig_bytes, 300);
        assert_eq!(rows[0].rep_bytes, 800);

        let offload = detect_router_flow_offload(&fw);
        assert!(offload.software_offload);
        assert!(!offload.hardware_offload);
        assert!(offload.offload_active);
        let j = flow_offload_json(&offload);
        assert_eq!(j["offload_active"], serde_json::json!(true));
        assert!(!j["note"].as_str().unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
