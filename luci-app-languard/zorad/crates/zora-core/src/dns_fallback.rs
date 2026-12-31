//! Pure-Rust non-eBPF passive DNS fallback (replaces legacy Lua `zora-dnslearn`).
//!
//! Linux 6.6+ routers use `zora-ebpf` TCX ringbuf passive DNS capture. On older
//! kernels (e.g. Linux 5.15 without TCX) or when `--no-ebpf` is requested, this
//! module provides two zero-dependency pure-Rust fallbacks that feed the exact
//! same bounded `EbpfRuntime::record_dns_sample` cache:
//!
//! 1. **Linux `AF_PACKET` + kernel cBPF (`SO_ATTACH_FILTER`)**: captures only
//!    IPv4/IPv6 UDP source port 53 responses directly from the kernel without
//!    `tcpdump` or shell forks, parsing answers via `zora_ebpf::parse_dns_response`.
//! 2. **Dnsmasq `logread -f` `reply`/`cached` line parser**: cross-platform
//!    fallback when `CAP_NET_RAW` is unavailable and dnsmasq `logqueries` is on.

use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tokio::sync::watch;
use tokio::task::JoinHandle;
use zora_ebpf::{parse_dns_response, DnsParsed, EbpfRuntime};

/// Extract the UDP payload of a DNS response (`sport == 53`) from a cooked L3
/// IPv4 or IPv6 packet (as delivered by `AF_PACKET` + `SOCK_DGRAM`).
pub fn extract_udp53_dns_payload(ip_pkt: &[u8]) -> Option<&[u8]> {
    let first = *ip_pkt.first()?;
    match first >> 4 {
        4 => {
            if ip_pkt.len() < 20 {
                return None;
            }
            let ihl = usize::from(first & 0x0f) * 4;
            if ihl < 20 || ip_pkt.len() < ihl + 8 {
                return None;
            }
            // IPv4 protocol must be UDP (17) and non-fragmented (frag offset == 0).
            if ip_pkt[9] != 17 {
                return None;
            }
            let frag_off = u16::from_be_bytes([ip_pkt[6], ip_pkt[7]]) & 0x3fff;
            if frag_off != 0 {
                return None;
            }
            let sport = u16::from_be_bytes([ip_pkt[ihl], ip_pkt[ihl + 1]]);
            if sport != 53 {
                return None;
            }
            let udp_len = usize::from(u16::from_be_bytes([ip_pkt[ihl + 4], ip_pkt[ihl + 5]]));
            if udp_len < 8 {
                return None;
            }
            let end = ihl.saturating_add(udp_len).min(ip_pkt.len());
            let start = ihl + 8;
            if end <= start {
                return None;
            }
            Some(&ip_pkt[start..end])
        }
        6 => {
            // Fixed 40-byte IPv6 header + 8-byte UDP header.
            if ip_pkt.len() < 48 || ip_pkt[6] != 17 {
                return None;
            }
            let sport = u16::from_be_bytes([ip_pkt[40], ip_pkt[41]]);
            if sport != 53 {
                return None;
            }
            let udp_len = usize::from(u16::from_be_bytes([ip_pkt[44], ip_pkt[45]]));
            if udp_len < 8 {
                return None;
            }
            let end = 40usize.saturating_add(udp_len).min(ip_pkt.len());
            if end <= 48 {
                return None;
            }
            Some(&ip_pkt[48..end])
        }
        _ => None,
    }
}

/// Parse a cooked L3 packet carrying a UDP/53 DNS response and insert any
/// resolved A/AAAA records into `ebpf`'s bounded DNS cache.
pub fn ingest_ip_packet(ebpf: &EbpfRuntime, ip_pkt: &[u8]) -> bool {
    let Some(payload) = extract_udp53_dns_payload(ip_pkt) else {
        return false;
    };
    let Ok(mut parsed) = parse_dns_response(payload) else {
        return false;
    };
    // Adblock sinkholes (0.0.0.0 / ::) and RFC 2544 Fake-IPs (198.18.0.0/15) must never pollute the DNS cache.
    parsed
        .ipv4
        .retain(|ip| !ip.is_unspecified() && !crate::state::is_fake_ip_v4(ip));
    parsed.ipv6.retain(|ip| !ip.is_unspecified());
    if parsed.qname.is_empty() || (parsed.ipv4.is_empty() && parsed.ipv6.is_empty()) {
        return false;
    }
    ebpf.record_dns_sample(0, &parsed);
    true
}

/// Parse a dnsmasq `reply <domain> is <ip>` or `cached <domain> is <ip>` line
/// from `logread -f` into a [`DnsParsed`] sample.
///
/// Ignores `<CNAME>`, `NODATA-*`, `NXDOMAIN`, and sinkhole/unspecified IPs
/// (`0.0.0.0`, `::`).
pub fn parse_dnsmasq_reply_line(line: &str) -> Option<DnsParsed> {
    if !line.contains("dnsmasq") {
        return None;
    }
    let rest = line
        .split_once(" reply ")
        .or_else(|| line.split_once(" cached "))?
        .1;

    let mut parts = rest.split_whitespace();
    let dom_raw = parts.next()?;
    let is_kw = parts.next()?;
    if is_kw != "is" {
        return None;
    }
    let addr_raw = parts.next()?.trim_end_matches([',', ';', ')', '>']);
    let ip: IpAddr = addr_raw.parse().ok()?;
    if ip.is_unspecified()
        || matches!(ip, IpAddr::V4(v4) if crate::state::is_fake_ip_v4(&v4))
    {
        return None;
    }

    let domain = dom_raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if domain.is_empty()
        || domain.len() > 255
        || !domain.contains('.')
        || !domain
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return None;
    }

    let (ipv4, ipv6) = match ip {
        IpAddr::V4(v4) => (vec![v4], Vec::new()),
        IpAddr::V6(v6) => (Vec::new(), vec![v6]),
    };

    Some(DnsParsed {
        txid: 0,
        qname: domain,
        cnames: Vec::new(),
        ipv4,
        ipv6,
    })
}

/// Predicate checked periodically by the AF_PACKET passive DNS fallback loop.
pub type CapturePredicate = Arc<dyn Fn() -> bool + Send + Sync>;

/// Spawn a kernel-filtered `AF_PACKET` (`SOCK_DGRAM`) passive DNS listener on Linux
/// when `zora-ebpf` TCX is not active. Returns `None` on non-Linux hosts.
///
/// Sets `active_flag` to `true` while capturing and clears it on shutdown or error.
/// Degrades silently (returning `active_flag = false`) if `CAP_NET_RAW` is missing.
#[cfg(target_os = "linux")]
pub fn spawn_af_packet_dns_fallback(
    ebpf: Arc<EbpfRuntime>,
    active_flag: Arc<AtomicBool>,
    shutdown: watch::Receiver<bool>,
) -> Option<JoinHandle<()>> {
    spawn_af_packet_dns_fallback_checked(ebpf, active_flag, shutdown, None)
}

#[cfg(target_os = "linux")]
pub fn spawn_af_packet_dns_fallback_checked(
    ebpf: Arc<EbpfRuntime>,
    active_flag: Arc<AtomicBool>,
    shutdown: watch::Receiver<bool>,
    should_capture: Option<CapturePredicate>,
) -> Option<JoinHandle<()>> {
    use tracing::{debug, info};

    const ETH_P_ALL: u16 = 0x0003;
    // Standard Linux cBPF opcodes (include/uapi/linux/bpf_common.h):
    const BPF_LD_B_ABS: u16 = 0x30; // BPF_LD | BPF_B | BPF_ABS
    const BPF_LD_H_ABS: u16 = 0x28; // BPF_LD | BPF_H | BPF_ABS
    const BPF_LD_H_IND: u16 = 0x48; // BPF_LD | BPF_H | BPF_IND
    const BPF_LDX_B_MSH: u16 = 0xb1; // BPF_LDX | BPF_B | BPF_MSH
    const BPF_ALU_AND_K: u16 = 0x54; // BPF_ALU | BPF_AND | BPF_K
    const BPF_JMP_JEQ_K: u16 = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
    const BPF_JMP_JSET_K: u16 = 0x45; // BPF_JMP | BPF_JSET | BPF_K
    const BPF_RET_K: u16 = 0x06; // BPF_RET | BPF_K

    #[allow(dead_code)]
    #[repr(C)]
    struct SockFilter {
        code: u16,
        jt: u8,
        jf: u8,
        k: u32,
    }

    #[allow(dead_code)]
    #[repr(C)]
    struct SockFprog {
        len: libc::c_ushort,
        filter: *const SockFilter,
    }

    struct OwnedFd(libc::c_int);
    impl Drop for OwnedFd {
        fn drop(&mut self) {
            if self.0 >= 0 {
                // SAFETY: `self.0` is an owned socket descriptor opened by `libc::socket`.
                unsafe {
                    libc::close(self.0);
                }
            }
        }
    }

    struct ActiveGuard(Arc<AtomicBool>);
    impl Drop for ActiveGuard {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    // Kernel cBPF program for `SOCK_DGRAM` (offset 0 = IPv4/IPv6 header):
    // accept non-fragmented IPv4 UDP sport=53 or IPv6 UDP sport=53 (up to 1600B), drop all else.
    const UDP53_FILTER: [SockFilter; 17] = [
        // 0: A = pkt[0]
        SockFilter { code: BPF_LD_B_ABS, jt: 0, jf: 0, k: 0 },
        // 1: A = A & 0xf0
        SockFilter { code: BPF_ALU_AND_K, jt: 0, jf: 0, k: 0xf0 },
        // 2: if IPv4 (0x40) -> 3, else -> 10 (IPv6 check)
        SockFilter { code: BPF_JMP_JEQ_K, jt: 0, jf: 7, k: 0x40 },
        // 3: A = ipv4.proto (pkt[9])
        SockFilter { code: BPF_LD_B_ABS, jt: 0, jf: 0, k: 9 },
        // 4: if UDP (17) -> 5, else -> 16 (drop)
        SockFilter { code: BPF_JMP_JEQ_K, jt: 0, jf: 11, k: 17 },
        // 5: A = ipv4.frag_off (pkt[6..8])
        SockFilter { code: BPF_LD_H_ABS, jt: 0, jf: 0, k: 6 },
        // 6: if any fragment (MF=1 or offset>0) -> 16 (drop), else -> 7
        SockFilter { code: BPF_JMP_JSET_K, jt: 9, jf: 0, k: 0x3fff },
        // 7: X = ipv4 IHL ((pkt[0] & 0x0f) * 4)
        SockFilter { code: BPF_LDX_B_MSH, jt: 0, jf: 0, k: 0 },
        // 8: A = udp.sport (pkt[X + 0..2])
        SockFilter { code: BPF_LD_H_IND, jt: 0, jf: 0, k: 0 },
        // 9: if sport == 53 -> 15 (accept), else -> 16 (drop)
        SockFilter { code: BPF_JMP_JEQ_K, jt: 5, jf: 6, k: 53 },
        // 10: if IPv6 (0x60) -> 11, else -> 16 (drop)
        SockFilter { code: BPF_JMP_JEQ_K, jt: 0, jf: 5, k: 0x60 },
        // 11: A = ipv6.next_header (pkt[6])
        SockFilter { code: BPF_LD_B_ABS, jt: 0, jf: 0, k: 6 },
        // 12: if UDP (17) -> 13, else -> 16 (drop)
        SockFilter { code: BPF_JMP_JEQ_K, jt: 0, jf: 3, k: 17 },
        // 13: A = udp.sport (pkt[40..42])
        SockFilter { code: BPF_LD_H_ABS, jt: 0, jf: 0, k: 40 },
        // 14: if sport == 53 -> 15 (accept), else -> 16 (drop)
        SockFilter { code: BPF_JMP_JEQ_K, jt: 0, jf: 1, k: 53 },
        // 15: accept up to 1600 bytes (EDNS0-safe)
        SockFilter { code: BPF_RET_K, jt: 0, jf: 0, k: 1600 },
        // 16: drop
        SockFilter { code: BPF_RET_K, jt: 0, jf: 0, k: 0 },
    ];

    Some(tokio::task::spawn_blocking(move || {
        active_flag.store(false, Ordering::Release);
        let _guard = ActiveGuard(Arc::clone(&active_flag));

        // SAFETY: Standard Linux AF_PACKET cooked L3 socket with CLOEXEC.
        let raw_fd = unsafe {
            libc::socket(
                libc::AF_PACKET,
                libc::SOCK_DGRAM | libc::SOCK_CLOEXEC,
                libc::c_int::from(ETH_P_ALL.to_be()),
            )
        };
        if raw_fd < 0 {
            debug!(
                error = %std::io::Error::last_os_error(),
                "AF_PACKET passive DNS fallback unavailable (likely no CAP_NET_RAW); using logread fallback"
            );
            return;
        }
        let sock = OwnedFd(raw_fd);

        // Cap socket receive buffer to keep passive capture memory bounded.
        let rcvbuf: libc::c_int = 256 * 1024;
        // SAFETY: `rcvbuf` is a valid c_int for SO_RCVBUF.
        let rcv_rc = unsafe {
            libc::setsockopt(
                sock.0,
                libc::SOL_SOCKET,
                libc::SO_RCVBUF,
                std::ptr::from_ref(&rcvbuf).cast::<libc::c_void>(),
                std::mem::size_of::<libc::c_int>() as libc::socklen_t,
            )
        };
        if rcv_rc < 0 {
            debug!(
                error = %std::io::Error::last_os_error(),
                "SO_RCVBUF cap failed on AF_PACKET passive DNS socket"
            );
        }

        // Suppress outgoing copies on ETH_P_ALL; older kernels return ENOPROTOOPT.
        // Linux uapi/linux/if_packet.h: PACKET_IGNORE_OUTGOING = 23 (portable across libc versions).
        const PACKET_IGNORE_OUTGOING: libc::c_int = 23;
        let ignore_outgoing: libc::c_int = 1;
        // SAFETY: `ignore_outgoing` is a valid c_int for PACKET_IGNORE_OUTGOING.
        let ign_rc = unsafe {
            libc::setsockopt(
                sock.0,
                libc::SOL_PACKET,
                PACKET_IGNORE_OUTGOING,
                std::ptr::from_ref(&ignore_outgoing).cast::<libc::c_void>(),
                std::mem::size_of::<libc::c_int>() as libc::socklen_t,
            )
        };
        if ign_rc < 0 {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() != Some(libc::ENOPROTOOPT) {
                debug!(
                    error = %err,
                    "PACKET_IGNORE_OUTGOING unsupported on AF_PACKET passive DNS socket"
                );
            }
        }

        let fprog = SockFprog {
            len: UDP53_FILTER.len() as libc::c_ushort,
            filter: UDP53_FILTER.as_ptr(),
        };
        // SAFETY: `fprog` points to the static 17-instruction `UDP53_FILTER` array.
        let bpf_rc = unsafe {
            libc::setsockopt(
                sock.0,
                libc::SOL_SOCKET,
                libc::SO_ATTACH_FILTER,
                std::ptr::from_ref(&fprog).cast::<libc::c_void>(),
                std::mem::size_of::<SockFprog>() as libc::socklen_t,
            )
        };
        if bpf_rc < 0 {
            debug!(
                error = %std::io::Error::last_os_error(),
                "SO_ATTACH_FILTER failed on AF_PACKET passive DNS socket; disabling socket fallback"
            );
            return;
        }

        // 50ms receive timeout so shutdown completes well within zorad's exit budget.
        let tv = libc::timeval {
            tv_sec: 0,
            tv_usec: 50_000,
        };
        // SAFETY: `tv` is a valid `libc::timeval` for `SO_RCVTIMEO`.
        let to_rc = unsafe {
            libc::setsockopt(
                sock.0,
                libc::SOL_SOCKET,
                libc::SO_RCVTIMEO,
                std::ptr::from_ref(&tv).cast::<libc::c_void>(),
                std::mem::size_of::<libc::timeval>() as libc::socklen_t,
            )
        };
        if to_rc < 0 {
            debug!(
                error = %std::io::Error::last_os_error(),
                "SO_RCVTIMEO failed on AF_PACKET passive DNS socket"
            );
            return;
        }

        active_flag.store(true, Ordering::Release);
        info!("started pure-Rust AF_PACKET passive DNS fallback (UDP/53 cBPF)");

        let mut buf = [0u8; 1600];
        let mut iteration: u32 = 0;
        while !*shutdown.borrow() {
            if iteration.is_multiple_of(10) && should_capture.as_ref().is_some_and(|check| !check()) {
                debug!("dns_learn feature disabled; stopping AF_PACKET passive DNS fallback");
                break;
            }
            iteration = iteration.wrapping_add(1);
            // SAFETY: `buf` is a valid writable byte slice of length `buf.len()`.
            let n = unsafe {
                libc::recv(
                    sock.0,
                    buf.as_mut_ptr().cast::<libc::c_void>(),
                    buf.len(),
                    0,
                )
            };
            match n.cmp(&0) {
                std::cmp::Ordering::Greater => {
                    let len = (n as usize).min(buf.len());
                    let _ = ingest_ip_packet(&ebpf, &buf[..len]);
                }
                std::cmp::Ordering::Less => {
                    let err = std::io::Error::last_os_error();
                    if matches!(
                        err.kind(),
                        std::io::ErrorKind::WouldBlock
                            | std::io::ErrorKind::TimedOut
                            | std::io::ErrorKind::Interrupted
                    ) {
                        continue;
                    }
                    debug!(error = %err, "AF_PACKET passive DNS recv error; stopping");
                    break;
                }
                std::cmp::Ordering::Equal => {}
            }
        }
        debug!("AF_PACKET passive DNS fallback stopped cleanly");
    }))
}

#[cfg(not(target_os = "linux"))]
pub fn spawn_af_packet_dns_fallback(
    ebpf: Arc<EbpfRuntime>,
    active_flag: Arc<AtomicBool>,
    shutdown: watch::Receiver<bool>,
) -> Option<JoinHandle<()>> {
    spawn_af_packet_dns_fallback_checked(ebpf, active_flag, shutdown, None)
}

#[cfg(not(target_os = "linux"))]
pub fn spawn_af_packet_dns_fallback_checked(
    ebpf: Arc<EbpfRuntime>,
    active_flag: Arc<AtomicBool>,
    shutdown: watch::Receiver<bool>,
    should_capture: Option<CapturePredicate>,
) -> Option<JoinHandle<()>> {
    active_flag.store(false, Ordering::Release);
    let _ = (ebpf, shutdown, should_capture);
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};
    use zora_ebpf::EbpfConfig;

    /// Build a minimal valid DNS A-record response for `example.com` -> `ip`.
    fn sample_dns_response_ipv4(ip: [u8; 4]) -> Vec<u8> {
        let mut p = Vec::new();
        // Header: txid=0x1234, flags=0x8180 (QR=1, NOERROR), qd=1, an=1, ns=0, ar=0
        p.extend_from_slice(&[0x12, 0x34, 0x81, 0x80, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
        // Question: example.com IN A
        p.extend_from_slice(&[7]);
        p.extend_from_slice(b"example");
        p.extend_from_slice(&[3]);
        p.extend_from_slice(b"com");
        p.extend_from_slice(&[0x00, 0x00, 0x01, 0x00, 0x01]);
        // Answer: ptr to offset 12 (0xc00c), A, IN, TTL=60, rdlen=4, ip
        p.extend_from_slice(&[0xc0, 0x0c, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3c, 0x00, 0x04]);
        p.extend_from_slice(&ip);
        p
    }

    fn sample_dns_response() -> Vec<u8> {
        sample_dns_response_ipv4([93, 184, 216, 34])
    }

    fn sample_dns_response_ipv6(ip: Ipv6Addr) -> Vec<u8> {
        let mut p = Vec::new();
        p.extend_from_slice(&[0x12, 0x34, 0x81, 0x80, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
        p.extend_from_slice(&[7]);
        p.extend_from_slice(b"example");
        p.extend_from_slice(&[3]);
        p.extend_from_slice(b"com");
        p.extend_from_slice(&[0x00, 0x00, 0x1c, 0x00, 0x01]); // AAAA
        p.extend_from_slice(&[0xc0, 0x0c, 0x00, 0x1c, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3c, 0x00, 0x10]);
        p.extend_from_slice(&ip.octets());
        p
    }

    fn wrap_ipv4_udp(sport: u16, dport: u16, payload: &[u8], ihl_words: u8, frag: u16) -> Vec<u8> {
        let ihl = usize::from(ihl_words) * 4;
        let udp_len = (8 + payload.len()) as u16;
        let total_len = (ihl + usize::from(udp_len)) as u16;
        let mut pkt = vec![0u8; ihl + 8 + payload.len()];
        pkt[0] = 0x40 | (ihl_words & 0x0f);
        pkt[2..4].copy_from_slice(&total_len.to_be_bytes());
        pkt[6..8].copy_from_slice(&frag.to_be_bytes());
        pkt[9] = 17; // UDP
        pkt[ihl..ihl + 2].copy_from_slice(&sport.to_be_bytes());
        pkt[ihl + 2..ihl + 4].copy_from_slice(&dport.to_be_bytes());
        pkt[ihl + 4..ihl + 6].copy_from_slice(&udp_len.to_be_bytes());
        pkt[ihl + 8..].copy_from_slice(payload);
        pkt
    }

    fn wrap_ipv6_udp(sport: u16, dport: u16, payload: &[u8]) -> Vec<u8> {
        let udp_len = (8 + payload.len()) as u16;
        let mut pkt = vec![0u8; 40 + 8 + payload.len()];
        pkt[0] = 0x60;
        pkt[4..6].copy_from_slice(&udp_len.to_be_bytes());
        pkt[6] = 17; // Next header = UDP
        pkt[40..42].copy_from_slice(&sport.to_be_bytes());
        pkt[42..44].copy_from_slice(&dport.to_be_bytes());
        pkt[44..46].copy_from_slice(&udp_len.to_be_bytes());
        pkt[48..].copy_from_slice(payload);
        pkt
    }

    #[test]
    fn test_extract_udp53_ipv4_ipv6_and_reject_invalid() {
        let dns = sample_dns_response();

        // Standard 20-byte IPv4 header
        let v4 = wrap_ipv4_udp(53, 53001, &dns, 5, 0);
        assert_eq!(extract_udp53_dns_payload(&v4), Some(dns.as_slice()));

        // IPv4 with options (IHL = 6 words = 24 bytes)
        let v4_opt = wrap_ipv4_udp(53, 53001, &dns, 6, 0);
        assert_eq!(extract_udp53_dns_payload(&v4_opt), Some(dns.as_slice()));

        // IPv6 UDP/53
        let v6 = wrap_ipv6_udp(53, 53001, &dns);
        assert_eq!(extract_udp53_dns_payload(&v6), Some(dns.as_slice()));

        // Reject non-53 sport, fragmented IPv4, truncated packets, non-UDP
        assert_eq!(extract_udp53_dns_payload(&wrap_ipv4_udp(5353, 53, &dns, 5, 0)), None);
        assert_eq!(extract_udp53_dns_payload(&wrap_ipv4_udp(53, 53001, &dns, 5, 1)), None);
        assert_eq!(extract_udp53_dns_payload(&[]), None);
        assert_eq!(extract_udp53_dns_payload(&v4[..19]), None);

        let mut tcp = v4.clone();
        tcp[9] = 6;
        assert_eq!(extract_udp53_dns_payload(&tcp), None);
    }

    #[tokio::test]
    async fn test_ingest_ip_packet_populates_ebpf_dns_cache() {
        let (_tx, rx) = watch::channel(false);
        let rt = EbpfRuntime::start(
            EbpfConfig {
                enabled: false,
                ..EbpfConfig::default()
            },
            rx,
        )
        .await;
        let v4 = wrap_ipv4_udp(53, 41234, &sample_dns_response(), 5, 0);
        assert!(ingest_ip_packet(&rt, &v4));
        let sample = rt.dns_lookup("93.184.216.34").expect("cached DNS sample");
        assert_eq!(sample.host, "example.com");
    }

    #[tokio::test]
    async fn test_ingest_ip_packet_filters_unspecified_sinkholes() {
        let (_tx, rx) = watch::channel(false);
        let rt = EbpfRuntime::start(
            EbpfConfig {
                enabled: false,
                ..EbpfConfig::default()
            },
            rx,
        )
        .await;

        let v4_zero = wrap_ipv4_udp(
            53,
            41234,
            &sample_dns_response_ipv4([0, 0, 0, 0]),
            5,
            0,
        );
        assert!(!ingest_ip_packet(&rt, &v4_zero));
        assert!(rt.dns_lookup("0.0.0.0").is_none());

        let v6_zero = wrap_ipv6_udp(
            53,
            41235,
            &sample_dns_response_ipv6("::".parse::<Ipv6Addr>().unwrap()),
        );
        assert!(!ingest_ip_packet(&rt, &v6_zero));
        assert!(rt.dns_lookup("::").is_none());

        // A mixed answer with one sinkhole + one real IP caches only the real IP.
        let normal = wrap_ipv4_udp(
            53,
            41236,
            &sample_dns_response_ipv4([93, 184, 216, 34]),
            5,
            0,
        );
        assert!(ingest_ip_packet(&rt, &normal));
        assert!(rt.dns_lookup("93.184.216.34").is_some());

        // RFC 2544 Fake-IPv4 (198.18.0.0/15) must never enter passive DNS cache.
        let fake_v4 = wrap_ipv4_udp(
            53,
            41237,
            &sample_dns_response_ipv4([198, 18, 0, 42]),
            5,
            0,
        );
        assert!(!ingest_ip_packet(&rt, &fake_v4));
        assert!(rt.dns_lookup("198.18.0.42").is_none());
    }

    #[test]
    fn test_parse_dnsmasq_reply_line() {
        let v4 = parse_dnsmasq_reply_line(
            "Tue Dec 29 12:00:01 2026 daemon.info dnsmasq[1234]: reply api.github.com is 140.82.121.6",
        )
        .expect("v4 reply");
        assert_eq!(v4.qname, "api.github.com");
        assert_eq!(v4.ipv4, vec![Ipv4Addr::new(140, 82, 121, 6)]);
        assert!(v4.ipv6.is_empty());

        let v6 = parse_dnsmasq_reply_line(
            "Tue Dec 29 12:00:02 2026 daemon.info dnsmasq[1234]: cached WWW.Example.COM. is 2606:2800:220:1:248:1893:25c8:1946",
        )
        .expect("v6 cached");
        assert_eq!(v6.qname, "www.example.com");
        assert!(v6.ipv4.is_empty());
        assert_eq!(
            v6.ipv6,
            vec!["2606:2800:220:1:248:1893:25c8:1946".parse::<Ipv6Addr>().unwrap()]
        );

        // Sinkhole, Fake-IP (198.18.0.0/15), CNAME, NODATA, NXDOMAIN, and non-dnsmasq lines must be ignored.
        for ignored in [
            "daemon.info dnsmasq[1]: reply ads.example.com is 0.0.0.0",
            "daemon.info dnsmasq[1]: reply ads.example.com is ::",
            "daemon.info dnsmasq[1]: reply google.com is 198.18.0.12",
            "daemon.info dnsmasq[1]: cached youtube.com is 198.19.4.8",
            "daemon.info dnsmasq[1]: reply cdn.example.com is <CNAME>",
            "daemon.info dnsmasq[1]: reply foo.example.com is NODATA-IPv4",
            "daemon.info dnsmasq[1]: reply nx.example.com is NXDOMAIN",
            "daemon.info dropbear[1]: reply example.com is 1.2.3.4",
            "daemon.info dnsmasq[1]: query[A] example.com from 192.168.1.10",
        ] {
            assert!(
                parse_dnsmasq_reply_line(ignored).is_none(),
                "expected None for: {ignored}"
            );
        }
    }
}
