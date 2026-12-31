//! Hardened pure-Rust RFC 1035 DNS wire response parser.
//!
//! Designed for untrusted kernel ringbuf payloads: strictly bounds-checked,
//! zero panics, rejects cyclic/self/forward compression pointers and excessive
//! jump chains.

use std::net::{Ipv4Addr, Ipv6Addr};

use serde::{Deserialize, Serialize};
use thiserror::Error;

const DNS_HEADER_LEN: usize = 12;
const MAX_POINTER_JUMPS: usize = 16;
const MAX_LABEL_LEN: usize = 63;
const MAX_DOMAIN_LEN: usize = 255;

const CLASS_IN: u16 = 1;
const TYPE_A: u16 = 1;
const TYPE_CNAME: u16 = 5;
const TYPE_AAAA: u16 = 28;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum DnsError {
    #[error("DNS packet shorter than 12-byte header")]
    TruncatedHeader,
    #[error("DNS packet is a query (QR=0), not a response")]
    NotAResponse,
    #[error("DNS response has non-zero RCODE ({0})")]
    NonZeroRcode(u16),
    #[error("DNS name truncated before root terminator")]
    TruncatedName,
    #[error("DNS label length exceeds remaining packet")]
    TruncatedLabel,
    #[error("DNS label uses invalid or reserved length byte 0x{0:02x}")]
    InvalidLabelLength(u8),
    #[error("DNS label contains invalid UTF-8")]
    InvalidLabelEncoding,
    #[error("DNS domain name exceeds 255 bytes")]
    DomainTooLong,
    #[error("DNS compression pointer truncated")]
    TruncatedPointer,
    #[error("DNS compression pointer offset {0} out of bounds")]
    PointerOutOfBounds(usize),
    #[error("DNS compression pointer loop detected")]
    PointerLoop,
    #[error("DNS forward compression pointer to offset {0} rejected")]
    ForwardPointer(usize),
    #[error("DNS compression pointer chain exceeds maximum of 16 jumps")]
    TooManyPointerJumps,
    #[error("DNS question section truncated")]
    TruncatedQuestion,
    #[error("DNS answer header truncated")]
    TruncatedAnswer,
    #[error("DNS answer RDATA truncated past packet end")]
    TruncatedRdata,
    #[error("DNS answer RDATA length {rdlength} invalid for type {rtype}")]
    InvalidRdataLength { rtype: u16, rdlength: usize },
}

impl DnsError {
    fn is_answer_truncation(&self) -> bool {
        matches!(
            self,
            DnsError::TruncatedName
                | DnsError::TruncatedLabel
                | DnsError::TruncatedPointer
                | DnsError::TruncatedAnswer
                | DnsError::TruncatedRdata
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnsParsed {
    pub txid: u16,
    pub qname: String,
    pub cnames: Vec<String>,
    pub ipv4: Vec<Ipv4Addr>,
    pub ipv6: Vec<Ipv6Addr>,
}

const MAX_QUERY_EVENT_ANSWERS: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnsQueryEvent {
    pub ts: u64,
    pub client_ip: String,
    pub domain: String,
    pub qtype: String,
    pub rcode: u8,
    pub status: String,       // "allowed" | "blocked" | "nxdomain" | "error"
    pub answers: Vec<String>, // up to 4 answer strings (IPs or CNAME target)
    pub ifindex: u32,
}

/// Fast visited-offset tracker: inline 512-bit bitset covers standard UDP/ringbuf
/// packets without allocation, with a fallback vector for oversized EDNS0 frames.
struct OffsetVisited {
    bits: [u64; 8],
    extra: Vec<usize>,
}

impl OffsetVisited {
    fn new() -> Self {
        Self {
            bits: [0u64; 8],
            extra: Vec::new(),
        }
    }

    fn is_set(&self, off: usize) -> bool {
        if off < 512 {
            let word = off / 64;
            let bit = off % 64;
            (self.bits[word] & (1u64 << bit)) != 0
        } else {
            self.extra.contains(&off)
        }
    }

    fn set(&mut self, off: usize) {
        if off < 512 {
            let word = off / 64;
            let bit = off % 64;
            self.bits[word] |= 1u64 << bit;
        } else if !self.extra.contains(&off) {
            self.extra.push(off);
        }
    }
}

fn read_u16_be(pkt: &[u8], off: usize) -> Option<u16> {
    let b0 = *pkt.get(off)?;
    let b1 = *pkt.get(off + 1)?;
    Some(u16::from_be_bytes([b0, b1]))
}

/// Decode an RFC 1035 domain name starting at `start_off`.
/// Returns `(lowercased_domain, next_offset_after_name_field)`.
fn read_name(pkt: &[u8], start_off: usize) -> Result<(String, usize), DnsError> {
    if start_off >= pkt.len() {
        return Err(DnsError::TruncatedName);
    }

    let mut pos = start_off;
    let mut end_off: Option<usize> = None;
    let mut jumps: usize = 0;
    let mut visited = OffsetVisited::new();
    let mut name = String::new();

    loop {
        if pos >= pkt.len() {
            return Err(DnsError::TruncatedName);
        }
        if visited.is_set(pos) {
            return Err(DnsError::PointerLoop);
        }
        visited.set(pos);

        let b = pkt[pos];
        if b == 0 {
            let next = end_off.unwrap_or(pos + 1);
            return Ok((name, next));
        }

        match b & 0xC0 {
            0xC0 => {
                if pos + 1 >= pkt.len() {
                    return Err(DnsError::TruncatedPointer);
                }
                let target = (((b & 0x3F) as usize) << 8) | (pkt[pos + 1] as usize);
                if target >= pkt.len() {
                    return Err(DnsError::PointerOutOfBounds(target));
                }
                if target == pos || visited.is_set(target) {
                    return Err(DnsError::PointerLoop);
                }
                if target > pos {
                    return Err(DnsError::ForwardPointer(target));
                }
                jumps += 1;
                if jumps > MAX_POINTER_JUMPS {
                    return Err(DnsError::TooManyPointerJumps);
                }
                if end_off.is_none() {
                    end_off = Some(pos + 2);
                }
                pos = target;
            }
            0x00 => {
                let label_len = b as usize;
                if label_len > MAX_LABEL_LEN {
                    return Err(DnsError::InvalidLabelLength(b));
                }
                let label_start = pos + 1;
                let label_end = label_start
                    .checked_add(label_len)
                    .ok_or(DnsError::TruncatedLabel)?;
                if label_end > pkt.len() {
                    return Err(DnsError::TruncatedLabel);
                }
                let added = if name.is_empty() {
                    label_len
                } else {
                    label_len + 1
                };
                if name.len() + added > MAX_DOMAIN_LEN {
                    return Err(DnsError::DomainTooLong);
                }
                let label = std::str::from_utf8(&pkt[label_start..label_end])
                    .map_err(|_| DnsError::InvalidLabelEncoding)?;
                if !name.is_empty() {
                    name.push('.');
                }
                name.push_str(&label.to_ascii_lowercase());
                pos = label_end;
            }
            _ => {
                // Reserved 01xxxxxx / 10xxxxxx label length prefix (> 63 bytes).
                return Err(DnsError::InvalidLabelLength(b));
            }
        }
    }
}

/// Parse an RFC 1035 DNS wire response, extracting `qname`, `CNAME`, `A`, and `AAAA` records.
pub fn parse_dns_response(payload: &[u8]) -> Result<DnsParsed, DnsError> {
    if payload.len() < DNS_HEADER_LEN {
        return Err(DnsError::TruncatedHeader);
    }

    let txid = read_u16_be(payload, 0).ok_or(DnsError::TruncatedHeader)?;
    let flags = read_u16_be(payload, 2).ok_or(DnsError::TruncatedHeader)?;
    let qr = (flags >> 15) & 1;
    if qr != 1 {
        return Err(DnsError::NotAResponse);
    }
    let rcode = flags & 0x000F;
    if rcode != 0 {
        return Err(DnsError::NonZeroRcode(rcode));
    }

    let qdcount = read_u16_be(payload, 4).ok_or(DnsError::TruncatedHeader)? as usize;
    let ancount = read_u16_be(payload, 6).ok_or(DnsError::TruncatedHeader)? as usize;

    let mut pos = DNS_HEADER_LEN;
    let mut qname = String::new();

    for idx in 0..qdcount {
        let (name, next_pos) = read_name(payload, pos)?;
        let qend = next_pos
            .checked_add(4)
            .ok_or(DnsError::TruncatedQuestion)?;
        if qend > payload.len() {
            return Err(DnsError::TruncatedQuestion);
        }
        if idx == 0 {
            qname = name;
        }
        pos = qend;
    }

    let mut cnames: Vec<String> = Vec::new();
    let mut ipv4: Vec<Ipv4Addr> = Vec::new();
    let mut ipv6: Vec<Ipv6Addr> = Vec::new();

    for _ in 0..ancount {
        let has_valid_records = !cnames.is_empty() || !ipv4.is_empty() || !ipv6.is_empty();

        let next_pos = match read_name(payload, pos) {
            Ok((_aname, next_pos)) => next_pos,
            Err(e) if has_valid_records && e.is_answer_truncation() => break,
            Err(e) => return Err(e),
        };

        let rdata_start = match next_pos.checked_add(10) {
            Some(end) if end <= payload.len() => end,
            _ if has_valid_records => break,
            _ => return Err(DnsError::TruncatedAnswer),
        };

        let rtype = read_u16_be(payload, next_pos).ok_or(DnsError::TruncatedAnswer)?;
        let rclass = read_u16_be(payload, next_pos + 2).ok_or(DnsError::TruncatedAnswer)?;
        let rdlength = read_u16_be(payload, next_pos + 8).ok_or(DnsError::TruncatedAnswer)? as usize;

        let rdata_end = match rdata_start.checked_add(rdlength) {
            Some(end) if end <= payload.len() => end,
            _ if has_valid_records => break,
            _ => return Err(DnsError::TruncatedRdata),
        };

        if rclass == CLASS_IN {
            match rtype {
                TYPE_A => {
                    if rdlength != 4 {
                        return Err(DnsError::InvalidRdataLength { rtype, rdlength });
                    }
                    let ip = Ipv4Addr::new(
                        payload[rdata_start],
                        payload[rdata_start + 1],
                        payload[rdata_start + 2],
                        payload[rdata_start + 3],
                    );
                    if !ipv4.contains(&ip) {
                        ipv4.push(ip);
                    }
                }
                TYPE_AAAA => {
                    if rdlength != 16 {
                        return Err(DnsError::InvalidRdataLength { rtype, rdlength });
                    }
                    let mut octets = [0u8; 16];
                    octets.copy_from_slice(&payload[rdata_start..rdata_end]);
                    let ip = Ipv6Addr::from(octets);
                    if !ipv6.contains(&ip) {
                        ipv6.push(ip);
                    }
                }
                TYPE_CNAME => {
                    let (cname, cname_end) = match read_name(payload, rdata_start) {
                        Ok(res) => res,
                        Err(e) if has_valid_records && e.is_answer_truncation() => break,
                        Err(e) => return Err(e),
                    };
                    if cname_end > rdata_end {
                        if has_valid_records {
                            break;
                        }
                        return Err(DnsError::TruncatedRdata);
                    }
                    if !cname.is_empty() && !cnames.contains(&cname) {
                        cnames.push(cname);
                    }
                }
                _ => {}
            }
        }

        pos = rdata_end;
    }

    Ok(DnsParsed {
        txid,
        qname,
        cnames,
        ipv4,
        ipv6,
    })
}

fn qtype_name(qtype: u16) -> String {
    match qtype {
        1 => "A".to_string(),
        2 => "NS".to_string(),
        5 => "CNAME".to_string(),
        6 => "SOA".to_string(),
        12 => "PTR".to_string(),
        15 => "MX".to_string(),
        16 => "TXT".to_string(),
        28 => "AAAA".to_string(),
        33 => "SRV".to_string(),
        64 => "SVCB".to_string(),
        65 => "HTTPS".to_string(),
        other => format!("TYPE{other}"),
    }
}

/// Parse an RFC 1035 DNS wire response into an AdGuard-style query-response event.
///
/// Unlike `parse_dns_response` (which only succeeds on `NOERROR` responses for IP->host
/// caching), this accepts non-zero RCODEs (`NXDOMAIN`, `REFUSED`, `SERVFAIL`, etc.) and
/// detects zero-IP sinkholes (`0.0.0.0` / `::`) used by dnsmasq/AdBlock filters.
pub fn parse_dns_query_event(
    payload: &[u8],
    client_ip: String,
    ts: u64,
    ifindex: u32,
) -> Option<DnsQueryEvent> {
    if payload.len() < DNS_HEADER_LEN {
        return None;
    }

    let flags = read_u16_be(payload, 2)?;
    if (flags & 0x8000) == 0 {
        return None;
    }

    let qdcount = read_u16_be(payload, 4)? as usize;
    if qdcount < 1 {
        return None;
    }
    let ancount = read_u16_be(payload, 6)? as usize;
    let rcode = (flags & 0x000F) as u8;

    let mut pos = DNS_HEADER_LEN;
    let mut domain = String::new();
    let mut qtype_raw: u16 = 0;

    for idx in 0..qdcount {
        let (name, next_pos) = read_name(payload, pos).ok()?;
        let qend = next_pos.checked_add(4)?;
        if qend > payload.len() {
            return None;
        }
        if idx == 0 {
            let normalized = name.trim_end_matches('.').to_ascii_lowercase();
            if normalized.is_empty() {
                return None;
            }
            domain = normalized;
            qtype_raw = read_u16_be(payload, next_pos)?;
        }
        pos = qend;
    }

    let mut answers: Vec<String> = Vec::new();
    let mut has_sinkhole = false;

    if rcode == 0 {
        for _ in 0..ancount {
            let Ok((_aname, next_pos)) = read_name(payload, pos) else {
                break;
            };
            let Some(rdata_start) = next_pos.checked_add(10) else {
                break;
            };
            if rdata_start > payload.len() {
                break;
            }

            let Some(rtype) = read_u16_be(payload, next_pos) else {
                break;
            };
            let Some(rclass) = read_u16_be(payload, next_pos + 2) else {
                break;
            };
            let Some(rdlength) = read_u16_be(payload, next_pos + 8).map(|v| v as usize) else {
                break;
            };

            let Some(rdata_end) = rdata_start.checked_add(rdlength) else {
                break;
            };
            if rdata_end > payload.len() {
                break;
            }

            if rclass == CLASS_IN {
                match rtype {
                    TYPE_A if rdlength == 4 => {
                        let ip = Ipv4Addr::new(
                            payload[rdata_start],
                            payload[rdata_start + 1],
                            payload[rdata_start + 2],
                            payload[rdata_start + 3],
                        );
                        if ip.is_unspecified() {
                            has_sinkhole = true;
                        }
                        // Exclude RFC 2544 / Clash & sing-box Fake-IPv4 (198.18.0.0/15)
                        // so synthetic proxy answers never pollute dns_log / logs.db.
                        let octets = ip.octets();
                        let is_fake_ip = octets[0] == 198 && (octets[1] & 0xfe) == 18;
                        if !is_fake_ip {
                            let s = ip.to_string();
                            if answers.len() < MAX_QUERY_EVENT_ANSWERS && !answers.contains(&s) {
                                answers.push(s);
                            }
                        }
                    }
                    TYPE_AAAA if rdlength == 16 => {
                        let mut octets = [0u8; 16];
                        octets.copy_from_slice(&payload[rdata_start..rdata_end]);
                        let ip = Ipv6Addr::from(octets);
                        if ip.is_unspecified() {
                            has_sinkhole = true;
                        }
                        let s = ip.to_string();
                        if answers.len() < MAX_QUERY_EVENT_ANSWERS && !answers.contains(&s) {
                            answers.push(s);
                        }
                    }
                    TYPE_CNAME => {
                        if let Ok((cname, cname_end)) = read_name(payload, rdata_start) {
                            if cname_end <= rdata_end {
                                let cname = cname.trim_end_matches('.').to_ascii_lowercase();
                                if !cname.is_empty()
                                    && answers.len() < MAX_QUERY_EVENT_ANSWERS
                                    && !answers.contains(&cname)
                                {
                                    answers.push(cname);
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }

            pos = rdata_end;
        }
    }

    let status = if rcode == 0 {
        if has_sinkhole {
            "blocked"
        } else {
            "allowed"
        }
    } else if rcode == 3 {
        "nxdomain"
    } else if rcode == 5 {
        "blocked"
    } else {
        "error"
    }
    .to_string();

    Some(DnsQueryEvent {
        ts,
        client_ip,
        domain,
        qtype: qtype_name(qtype_raw),
        rcode,
        status,
        answers,
        ifindex,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_header(buf: &mut Vec<u8>, txid: u16, flags: u16, qd: u16, an: u16) {
        buf.extend_from_slice(&txid.to_be_bytes());
        buf.extend_from_slice(&flags.to_be_bytes());
        buf.extend_from_slice(&qd.to_be_bytes());
        buf.extend_from_slice(&an.to_be_bytes());
        buf.extend_from_slice(&0u16.to_be_bytes()); // nscount
        buf.extend_from_slice(&0u16.to_be_bytes()); // arcount
    }

    fn push_labels(buf: &mut Vec<u8>, domain: &str) {
        for label in domain.split('.') {
            buf.push(label.len() as u8);
            buf.extend_from_slice(label.as_bytes());
        }
        buf.push(0);
    }

    fn push_rr_header(buf: &mut Vec<u8>, name_ptr: u16, rtype: u16, rdlen: u16) {
        buf.extend_from_slice(&(0xC000u16 | name_ptr).to_be_bytes());
        buf.extend_from_slice(&rtype.to_be_bytes());
        buf.extend_from_slice(&1u16.to_be_bytes()); // IN
        buf.extend_from_slice(&300u32.to_be_bytes()); // TTL
        buf.extend_from_slice(&rdlen.to_be_bytes());
    }

    #[test]
    fn valid_response_qname_cname_a_aaaa_with_compression() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x1234, 0x8180, 1, 3);

        // Offset 12: www.Example.COM
        let qname_off = pkt.len() as u16;
        assert_eq!(qname_off, 12);
        push_labels(&mut pkt, "www.Example.COM");
        // Offset 16 is "Example.COM"
        let domain_suffix_off: u16 = 16;
        pkt.extend_from_slice(&1u16.to_be_bytes()); // QTYPE=A
        pkt.extend_from_slice(&1u16.to_be_bytes()); // QCLASS=IN

        // Answer 1: CNAME -> cdn.<ptr to Example.COM>
        push_rr_header(&mut pkt, qname_off, TYPE_CNAME, 6);
        let cname_rdata_off = pkt.len() as u16;
        pkt.push(3);
        pkt.extend_from_slice(b"cdn");
        pkt.extend_from_slice(&(0xC000u16 | domain_suffix_off).to_be_bytes());

        // Answer 2: A for cdn.example.com (via pointer to CNAME RDATA)
        push_rr_header(&mut pkt, cname_rdata_off, TYPE_A, 4);
        pkt.extend_from_slice(&[93, 184, 216, 34]);

        // Answer 3: AAAA for cdn.example.com
        let v6: Ipv6Addr = "2606:2800:220:1:248:1893:25c8:1946".parse().unwrap();
        push_rr_header(&mut pkt, cname_rdata_off, TYPE_AAAA, 16);
        pkt.extend_from_slice(&v6.octets());

        let parsed = parse_dns_response(&pkt).expect("valid DNS response must parse");
        assert_eq!(parsed.txid, 0x1234);
        assert_eq!(parsed.qname, "www.example.com");
        assert_eq!(parsed.cnames, vec!["cdn.example.com".to_string()]);
        assert_eq!(parsed.ipv4, vec![Ipv4Addr::new(93, 184, 216, 34)]);
        assert_eq!(parsed.ipv6, vec![v6]);
    }

    #[test]
    fn rejects_empty_and_truncated_header() {
        assert_eq!(parse_dns_response(&[]), Err(DnsError::TruncatedHeader));
        assert_eq!(
            parse_dns_response(&[0u8; 11]),
            Err(DnsError::TruncatedHeader)
        );
    }

    #[test]
    fn rejects_query_packet_qr_zero() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x0001, 0x0100, 1, 0); // QR=0
        push_labels(&mut pkt, "example.com");
        pkt.extend_from_slice(&[0, 1, 0, 1]);
        assert_eq!(parse_dns_response(&pkt), Err(DnsError::NotAResponse));
    }

    #[test]
    fn rejects_truncated_label_beyond_buffer() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x0002, 0x8180, 1, 0);
        pkt.push(10); // claims 10 bytes
        pkt.extend_from_slice(b"abc"); // only 3 bytes present
        assert_eq!(parse_dns_response(&pkt), Err(DnsError::TruncatedLabel));
    }

    #[test]
    fn rejects_label_length_over_63_bytes() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x0003, 0x8180, 1, 0);
        pkt.push(64); // 0x40 reserved / > 63
        pkt.extend_from_slice(&[b'a'; 64]);
        pkt.push(0);
        pkt.extend_from_slice(&[0, 1, 0, 1]);
        assert_eq!(
            parse_dns_response(&pkt),
            Err(DnsError::InvalidLabelLength(64))
        );
    }

    #[test]
    fn rejects_direct_self_referencing_pointer_loop() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x0004, 0x8180, 1, 0);
        // Offset 12 points directly to offset 12 (0xC0 0x0C)
        pkt.extend_from_slice(&[0xC0, 0x0C, 0, 1, 0, 1]);
        assert_eq!(parse_dns_response(&pkt), Err(DnsError::PointerLoop));
    }

    #[test]
    fn rejects_two_hop_cyclic_pointer_loop() {
        // Test backward-then-cyclic loop: Answer NAME at offset 20 -> offset 12 -> offset 20
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x0005, 0x8180, 0, 1);
        // Padding/bytes at offset 12..14: pointer to offset 14 (forward)
        // Put pointer to 16 at offset 12, and start answer at offset 16 pointing to 12.
        // Wait: qdcount=0, so answer starts at 12. Use qdcount=1 with a valid question first,
        // then corrupt a 2-hop loop in answer? Even cleaner: test read_name directly AND
        // full packet where offset 12 -> 14 -> 12!
        pkt.extend_from_slice(&[0xC0, 0x0E, 0xC0, 0x0C]);
        // Forward hop 12 -> 14 is immediately rejected as ForwardPointer
        assert!(parse_dns_response(&pkt).is_err());

        // Also explicitly verify backward-then-visited cycle A(16) -> B(12) -> A(16):
        let mut pkt2 = vec![0u8; 18];
        pkt2[12] = 0xC0;
        pkt2[13] = 0x10; // 12 -> 16
        pkt2[16] = 0xC0;
        pkt2[17] = 0x0C; // 16 -> 12
        assert_eq!(read_name(&pkt2, 16), Err(DnsError::PointerLoop));
    }

    #[test]
    fn rejects_excessive_jump_chain_over_16() {
        // Build a strictly-backward 17-hop chain ending in root label 0x00 at offset 12:
        // offset 12: 0x00
        // offset 13: ptr -> 12
        // offset 15: ptr -> 13
        // ... 17 hops -> start at offset 13 + 16*2 = 45
        let mut pkt = vec![0u8; 12];
        pkt.push(0x00); // offset 12 = root
        let mut prev_off: u16 = 12;
        for _ in 0..17 {
            let cur_off = pkt.len() as u16;
            pkt.extend_from_slice(&(0xC000u16 | prev_off).to_be_bytes());
            prev_off = cur_off;
        }
        assert_eq!(
            read_name(&pkt, prev_off as usize),
            Err(DnsError::TooManyPointerJumps)
        );
    }

    #[test]
    fn rejects_truncated_rdata_past_packet_end() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x0006, 0x8180, 1, 1);
        push_labels(&mut pkt, "example.com");
        pkt.extend_from_slice(&[0, 1, 0, 1]); // QTYPE=A, QCLASS=IN
        // Answer claims rdlength=4, but only 2 bytes follow
        push_rr_header(&mut pkt, 12, TYPE_A, 4);
        pkt.extend_from_slice(&[1, 2]);
        assert_eq!(parse_dns_response(&pkt), Err(DnsError::TruncatedRdata));
    }

    #[test]
    fn rejects_domain_exceeding_255_bytes() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x0007, 0x8180, 1, 0);
        // 5 labels of 60 bytes each = 304 bytes > 255
        for _ in 0..5 {
            pkt.push(60);
            pkt.extend_from_slice(&[b'a'; 60]);
        }
        pkt.push(0);
        pkt.extend_from_slice(&[0, 1, 0, 1]);
        assert_eq!(parse_dns_response(&pkt), Err(DnsError::DomainTooLong));
    }

    #[test]
    fn partial_ok_on_truncated_multi_rr_cdn_response() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x2026, 0x8180, 1, 3);

        let qname_off = pkt.len() as u16;
        assert_eq!(qname_off, 12);
        push_labels(&mut pkt, "www.example.com");
        let domain_suffix_off: u16 = 16; // "example.com"
        pkt.extend_from_slice(&1u16.to_be_bytes()); // QTYPE=A
        pkt.extend_from_slice(&1u16.to_be_bytes()); // QCLASS=IN

        // Answer 1: valid CNAME -> cdn.example.com
        push_rr_header(&mut pkt, qname_off, TYPE_CNAME, 6);
        let cname_rdata_off = pkt.len() as u16;
        pkt.push(3);
        pkt.extend_from_slice(b"cdn");
        pkt.extend_from_slice(&(0xC000u16 | domain_suffix_off).to_be_bytes());

        // Answer 2: valid A -> 93.184.216.34
        push_rr_header(&mut pkt, cname_rdata_off, TYPE_A, 4);
        pkt.extend_from_slice(&[93, 184, 216, 34]);
        let before_rr3 = pkt.len();

        // Answer 3: truncated A RR (claims rdlength=4, only 2 bytes present)
        push_rr_header(&mut pkt, cname_rdata_off, TYPE_A, 4);
        pkt.extend_from_slice(&[198, 51]);

        for slice in [
            pkt.as_slice(),
            &pkt[..before_rr3],     // cut off right before RR3 (TruncatedName)
            &pkt[..before_rr3 + 6], // cut off mid-RR3 header (TruncatedAnswer)
        ] {
            let parsed =
                parse_dns_response(slice).expect("partial multi-RR response should return Ok");
            assert_eq!(parsed.txid, 0x2026);
            assert_eq!(parsed.qname, "www.example.com");
            assert_eq!(parsed.cnames, vec!["cdn.example.com".to_string()]);
            assert_eq!(parsed.ipv4, vec![Ipv4Addr::new(93, 184, 216, 34)]);
            assert!(parsed.ipv6.is_empty());
        }

        // A 1-RR truncated response with 0 valid records must still return Err.
        let mut single_trunc = Vec::new();
        push_header(&mut single_trunc, 0x2027, 0x8180, 1, 1);
        push_labels(&mut single_trunc, "example.com");
        single_trunc.extend_from_slice(&[0, 1, 0, 1]);
        push_rr_header(&mut single_trunc, 12, TYPE_A, 4);
        single_trunc.extend_from_slice(&[198, 51]);
        assert_eq!(
            parse_dns_response(&single_trunc),
            Err(DnsError::TruncatedRdata)
        );

        // Compression pointer loops after a valid record must NEVER be ignored.
        let mut loop_pkt = Vec::new();
        push_header(&mut loop_pkt, 0x2028, 0x8180, 1, 2);
        push_labels(&mut loop_pkt, "www.example.com");
        loop_pkt.extend_from_slice(&[0, 1, 0, 1]);
        push_rr_header(&mut loop_pkt, 12, TYPE_A, 4);
        loop_pkt.extend_from_slice(&[93, 184, 216, 34]);
        let rr2_off = loop_pkt.len() as u16;
        loop_pkt.extend_from_slice(&(0xC000u16 | rr2_off).to_be_bytes());
        assert_eq!(parse_dns_response(&loop_pkt), Err(DnsError::PointerLoop));
    }

    #[test]
    fn query_event_normal_a_response() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x3001, 0x8180, 1, 1);
        push_labels(&mut pkt, "API.Example.COM");
        pkt.extend_from_slice(&TYPE_A.to_be_bytes());
        pkt.extend_from_slice(&CLASS_IN.to_be_bytes());
        push_rr_header(&mut pkt, 12, TYPE_A, 4);
        pkt.extend_from_slice(&[93, 184, 216, 34]);

        let ev = parse_dns_query_event(&pkt, "192.168.1.50".to_string(), 1_700_000_001, 3)
            .expect("normal A response must parse");
        assert_eq!(ev.ts, 1_700_000_001);
        assert_eq!(ev.client_ip, "192.168.1.50");
        assert_eq!(ev.domain, "api.example.com");
        assert_eq!(ev.qtype, "A");
        assert_eq!(ev.rcode, 0);
        assert_eq!(ev.status, "allowed");
        assert_eq!(ev.answers, vec!["93.184.216.34".to_string()]);
        assert_eq!(ev.ifindex, 3);
    }

    #[test]
    fn query_event_zero_ip_sinkhole_v4_and_v6_blocked() {
        // IPv4 0.0.0.0 sinkhole
        let mut pkt_v4 = Vec::new();
        push_header(&mut pkt_v4, 0x3002, 0x8180, 1, 1);
        push_labels(&mut pkt_v4, "ads.tracker.example");
        pkt_v4.extend_from_slice(&TYPE_A.to_be_bytes());
        pkt_v4.extend_from_slice(&CLASS_IN.to_be_bytes());
        push_rr_header(&mut pkt_v4, 12, TYPE_A, 4);
        pkt_v4.extend_from_slice(&[0, 0, 0, 0]);

        let ev_v4 = parse_dns_query_event(&pkt_v4, "192.168.1.60".to_string(), 1_700_000_002, 3)
            .expect("0.0.0.0 sinkhole must parse");
        assert_eq!(ev_v4.domain, "ads.tracker.example");
        assert_eq!(ev_v4.qtype, "A");
        assert_eq!(ev_v4.rcode, 0);
        assert_eq!(ev_v4.status, "blocked");
        assert_eq!(ev_v4.answers, vec!["0.0.0.0".to_string()]);

        // IPv6 :: sinkhole
        let mut pkt_v6 = Vec::new();
        push_header(&mut pkt_v6, 0x3003, 0x8180, 1, 1);
        push_labels(&mut pkt_v6, "ads.tracker.example");
        pkt_v6.extend_from_slice(&TYPE_AAAA.to_be_bytes());
        pkt_v6.extend_from_slice(&CLASS_IN.to_be_bytes());
        push_rr_header(&mut pkt_v6, 12, TYPE_AAAA, 16);
        pkt_v6.extend_from_slice(&[0u8; 16]);

        let ev_v6 = parse_dns_query_event(&pkt_v6, "fd00::10".to_string(), 1_700_000_003, 4)
            .expect(":: sinkhole must parse");
        assert_eq!(ev_v6.qtype, "AAAA");
        assert_eq!(ev_v6.rcode, 0);
        assert_eq!(ev_v6.status, "blocked");
        assert_eq!(ev_v6.answers, vec!["::".to_string()]);
    }

    #[test]
    fn query_event_nxdomain_refused_and_servfail() {
        // NXDOMAIN (RCODE=3)
        let mut nx = Vec::new();
        push_header(&mut nx, 0x3004, 0x8183, 1, 0);
        push_labels(&mut nx, "missing.example.invalid");
        nx.extend_from_slice(&TYPE_A.to_be_bytes());
        nx.extend_from_slice(&CLASS_IN.to_be_bytes());

        let ev_nx = parse_dns_query_event(&nx, "192.168.1.70".to_string(), 1_700_000_004, 3)
            .expect("NXDOMAIN response must parse");
        assert_eq!(ev_nx.domain, "missing.example.invalid");
        assert_eq!(ev_nx.qtype, "A");
        assert_eq!(ev_nx.rcode, 3);
        assert_eq!(ev_nx.status, "nxdomain");
        assert!(ev_nx.answers.is_empty());

        // REFUSED (RCODE=5) -> blocked
        let mut refused = Vec::new();
        push_header(&mut refused, 0x3005, 0x8185, 1, 0);
        push_labels(&mut refused, "blocked.example.com");
        refused.extend_from_slice(&TYPE_A.to_be_bytes());
        refused.extend_from_slice(&CLASS_IN.to_be_bytes());
        let ev_ref = parse_dns_query_event(&refused, "192.168.1.70".to_string(), 1_700_000_005, 3)
            .expect("REFUSED response must parse");
        assert_eq!(ev_ref.rcode, 5);
        assert_eq!(ev_ref.status, "blocked");

        // SERVFAIL (RCODE=2) -> error
        let mut servfail = Vec::new();
        push_header(&mut servfail, 0x3006, 0x8182, 1, 0);
        push_labels(&mut servfail, "broken.example.com");
        servfail.extend_from_slice(&TYPE_A.to_be_bytes());
        servfail.extend_from_slice(&CLASS_IN.to_be_bytes());
        let ev_sf = parse_dns_query_event(&servfail, "192.168.1.70".to_string(), 1_700_000_006, 3)
            .expect("SERVFAIL response must parse");
        assert_eq!(ev_sf.rcode, 2);
        assert_eq!(ev_sf.status, "error");
    }

    #[test]
    fn query_event_https_type65_noerror() {
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x3007, 0x8180, 1, 0);
        push_labels(&mut pkt, "cloudflare.com");
        pkt.extend_from_slice(&65u16.to_be_bytes()); // QTYPE=HTTPS
        pkt.extend_from_slice(&CLASS_IN.to_be_bytes());

        let ev = parse_dns_query_event(&pkt, "192.168.1.80".to_string(), 1_700_000_007, 3)
            .expect("HTTPS NOERROR response must parse");
        assert_eq!(ev.domain, "cloudflare.com");
        assert_eq!(ev.qtype, "HTTPS");
        assert_eq!(ev.rcode, 0);
        assert_eq!(ev.status, "allowed");
        assert!(ev.answers.is_empty());

        // Query packet (QR=0) must return None.
        let mut query = Vec::new();
        push_header(&mut query, 0x3008, 0x0100, 1, 0);
        push_labels(&mut query, "cloudflare.com");
        query.extend_from_slice(&65u16.to_be_bytes());
        query.extend_from_slice(&CLASS_IN.to_be_bytes());
        assert!(parse_dns_query_event(&query, "192.168.1.80".to_string(), 1_700_000_008, 3).is_none());
    }

    #[test]
    fn query_event_filters_fake_ip_v4_answers_only() {
        // Response mixing Fake-IPv4 (198.18.0.0/15) with real IPv4 answers.
        let mut pkt = Vec::new();
        push_header(&mut pkt, 0x3009, 0x8180, 1, 5);
        push_labels(&mut pkt, "mixed.example.com");
        pkt.extend_from_slice(&TYPE_A.to_be_bytes());
        pkt.extend_from_slice(&CLASS_IN.to_be_bytes());
        // 198.18.0.1 -> Fake-IP (filtered)
        push_rr_header(&mut pkt, 12, TYPE_A, 4);
        pkt.extend_from_slice(&[198, 18, 0, 1]);
        // 198.19.255.254 -> Fake-IP (filtered)
        push_rr_header(&mut pkt, 12, TYPE_A, 4);
        pkt.extend_from_slice(&[198, 19, 255, 254]);
        // 198.17.0.1 -> non-Fake-IP (kept)
        push_rr_header(&mut pkt, 12, TYPE_A, 4);
        pkt.extend_from_slice(&[198, 17, 0, 1]);
        // 198.20.0.1 -> non-Fake-IP (kept)
        push_rr_header(&mut pkt, 12, TYPE_A, 4);
        pkt.extend_from_slice(&[198, 20, 0, 1]);
        // 93.184.216.34 -> public IP (kept)
        push_rr_header(&mut pkt, 12, TYPE_A, 4);
        pkt.extend_from_slice(&[93, 184, 216, 34]);

        let ev = parse_dns_query_event(&pkt, "192.168.1.90".to_string(), 1_700_000_009, 3)
            .expect("mixed response must parse");
        assert_eq!(ev.status, "allowed");
        assert_eq!(
            ev.answers,
            vec![
                "198.17.0.1".to_string(),
                "198.20.0.1".to_string(),
                "93.184.216.34".to_string(),
            ]
        );

        // Pure Fake-IP response keeps query event metadata with empty answers.
        let mut fake_only = Vec::new();
        push_header(&mut fake_only, 0x300a, 0x8180, 1, 1);
        push_labels(&mut fake_only, "proxy.example.com");
        fake_only.extend_from_slice(&TYPE_A.to_be_bytes());
        fake_only.extend_from_slice(&CLASS_IN.to_be_bytes());
        push_rr_header(&mut fake_only, 12, TYPE_A, 4);
        fake_only.extend_from_slice(&[198, 18, 12, 34]);

        let ev_fake =
            parse_dns_query_event(&fake_only, "192.168.1.90".to_string(), 1_700_000_010, 3)
                .expect("pure Fake-IP response must still parse");
        assert_eq!(ev_fake.domain, "proxy.example.com");
        assert_eq!(ev_fake.status, "allowed");
        assert!(ev_fake.answers.is_empty());
    }
}
