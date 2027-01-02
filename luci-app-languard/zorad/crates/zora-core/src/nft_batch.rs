//! Strictly validated atomic `nftables` (`nft -f -`) batch builder and
//! single-shot stdin transaction runner.
//!
//! Guarantees:
//! - Every interpolated identifier, interface, MAC, IPv4/IPv6 CIDR, port,
//!   comment, and numeric bound is validated before entering an `nft` script
//!   (zero syntax injection).
//! - Derived sets and tables are always reconciled from scratch (`flush set` /
//!   idempotent `table` + `delete table` + rebuild), never appended.
//! - Dry-run validation (`nft -c -f -`) and kernel application (`nft -f -`)
//!   pipe directly over stdin with `.kill_on_drop(true)` and zero temp files.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::process::Stdio;

use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::time::{timeout, Duration};

use crate::state::normalize_mac;
use crate::write_util::{
    coalesce_v4_ranges, coalesce_v6_ranges, parse_v4_cidr_range, parse_v6_cidr_range,
    write_text_atomic,
};

/// Maximum nftables identifier length accepted by our strict validator.
pub const MAX_NFT_IDENT_LEN: usize = 64;
/// Maximum Linux interface name length (`IFNAMSIZ - 1`).
pub const MAX_NFT_IFACE_LEN: usize = 15;
/// Maximum nftables `comment "..."` payload length (`NFT_USERDATA` bound).
pub const MAX_NFT_COMMENT_BYTES: usize = 128;
/// Maximum `limit rate over <N> kbytes/second` value (100 Gbps in KiB/s, safely within u32).
pub const MAX_NFT_RATE_KBYTES: u32 = 12_500_000;
/// Minimum `limit rate over <N> kbytes/second` value.
pub const MIN_NFT_RATE_KBYTES: u32 = 16;
/// Maximum `limit rate over <N> bytes/second` value (100 Gbps in decimal bytes/s).
pub const MAX_NFT_RATE_BYTES: u64 = 12_500_000_000;
/// Minimum `limit rate over <N> bytes/second` value.
pub const MIN_NFT_RATE_BYTES: u64 = 16_000;
/// Minimum burst bytes for `nftables` `limit rate` (32 KiB for GSO safety).
pub const MIN_NFT_BURST_BYTES: u64 = 32_768;
/// Maximum burst bytes for `nftables` `limit rate` (2 MiB).
pub const MAX_NFT_BURST_BYTES: u64 = 2_097_152;

/// Supported `nftables` table address families.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NftFamily {
    Inet,
    Ip,
    Ip6,
}

impl NftFamily {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Inet => "inet",
            Self::Ip => "ip",
            Self::Ip6 => "ip6",
        }
    }
}

/// Validate a table, chain, or set identifier:
/// `1..=64` ASCII bytes, starting with `[A-Za-z_]`, remaining `[A-Za-z0-9_-]`.
pub fn validate_nft_ident(raw: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > MAX_NFT_IDENT_LEN {
        return Err(format!("invalid nft identifier length: {raw:?}"));
    }
    let bytes = s.as_bytes();
    if !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_') {
        return Err(format!("invalid nft identifier start: {raw:?}"));
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
    {
        return Err(format!("invalid nft identifier chars: {raw:?}"));
    }
    Ok(s.to_string())
}

/// Validate a Linux network interface name (`1..=15` ASCII `[A-Za-z0-9._-]`).
pub fn validate_nft_iface(raw: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > MAX_NFT_IFACE_LEN {
        return Err(format!("invalid nft interface length: {raw:?}"));
    }
    if !s
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(format!("invalid nft interface chars: {raw:?}"));
    }
    Ok(s.to_string())
}

/// Validate and canonicalize a non-zero Ethernet MAC address (`xx:xx:xx:xx:xx:xx`).
pub fn validate_nft_mac(raw: &str) -> Result<String, String> {
    let mac = normalize_mac(raw).ok_or_else(|| format!("invalid nft MAC: {raw:?}"))?;
    if mac == "00:00:00:00:00:00" || mac == "ff:ff:ff:ff:ff:ff" {
        return Err(format!("disallowed nft MAC: {raw:?}"));
    }
    Ok(mac)
}

/// Validate a TCP/UDP port number (`1..=65535`).
pub fn validate_nft_port(port: u16) -> Result<u16, String> {
    if port == 0 {
        return Err("invalid nft port 0".to_string());
    }
    Ok(port)
}

/// Validate, reject `/0`, and coalesce IPv4 addresses/CIDRs for `flags interval` sets.
pub fn validate_nft_v4_elements<S: AsRef<str>>(raws: &[S]) -> Result<Vec<String>, String> {
    let mut ranges = Vec::with_capacity(raws.len());
    for raw in raws {
        let s = raw.as_ref().trim();
        let range =
            parse_v4_cidr_range(s).ok_or_else(|| format!("invalid nft IPv4/CIDR: {s:?}"))?;
        ranges.push(range);
    }
    Ok(coalesce_v4_ranges(ranges))
}

/// Validate, reject `/0`, and coalesce IPv6 addresses/CIDRs for `flags interval` sets.
pub fn validate_nft_v6_elements<S: AsRef<str>>(raws: &[S]) -> Result<Vec<String>, String> {
    let mut ranges = Vec::with_capacity(raws.len());
    for raw in raws {
        let s = raw.as_ref().trim();
        let range =
            parse_v6_cidr_range(s).ok_or_else(|| format!("invalid nft IPv6/CIDR: {s:?}"))?;
        ranges.push(range);
    }
    Ok(coalesce_v6_ranges(ranges))
}

/// Sanitize a string for safe inclusion inside an nftables double-quoted `comment "..."`
/// and truncate on a valid UTF-8 boundary to `<= 128` bytes.
pub fn sanitize_nft_comment_bounded(raw: &str) -> String {
    let filtered: String = raw
        .chars()
        .filter(|&c| {
            !c.is_control() && !matches!(c, '\\' | '"' | ';' | '{' | '}' | '$' | '`' | '#')
        })
        .collect();
    let trimmed = filtered.trim();
    if trimmed.len() <= MAX_NFT_COMMENT_BYTES {
        return trimmed.to_string();
    }
    let mut end = MAX_NFT_COMMENT_BYTES;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    trimmed[..end].trim_end().to_string()
}

/// Strip line breaks and NUL bytes so a `# ...` header comment cannot break out of a line.
pub fn sanitize_nft_line_comment(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !matches!(c, '\r' | '\n' | '\0'))
        .collect()
}

/// Convert a positive finite Mbps rate into clamped `(kbytes_per_sec, burst_kbytes)`
/// values guaranteed to fit within `nftables` `limit rate` 32-bit bounds.
pub fn clamp_nft_rate_kbytes(mbps: f64) -> Option<(u32, u32)> {
    if !mbps.is_finite() || mbps <= 0.0 {
        return None;
    }
    let raw_kb = (mbps * 125.0).floor();
    let kb = if raw_kb >= f64::from(MAX_NFT_RATE_KBYTES) {
        MAX_NFT_RATE_KBYTES
    } else {
        (raw_kb as u32).max(MIN_NFT_RATE_KBYTES)
    };
    let burst = (kb / 2).clamp(64, MAX_NFT_RATE_KBYTES / 2);
    Some((kb, burst))
}

/// Convert a positive finite Mbps rate into exact decimal `(bytes_per_sec, burst_bytes)`
/// values (`~150ms` burst, `32 KiB..=2 MiB`) for `nftables` `limit rate over ... bytes/second`.
pub fn clamp_nft_rate_bytes(mbps: f64) -> Option<(u64, u64)> {
    if !mbps.is_finite() || mbps <= 0.0 {
        return None;
    }
    let raw = mbps * 125_000.0;
    let bps = if !raw.is_finite() || raw >= MAX_NFT_RATE_BYTES as f64 {
        MAX_NFT_RATE_BYTES
    } else {
        (raw.round() as u64).max(MIN_NFT_RATE_BYTES)
    };
    let burst = (bps.saturating_mul(15) / 100).clamp(MIN_NFT_BURST_BYTES, MAX_NFT_BURST_BYTES);
    Some((bps, burst))
}

/// Clamp a `meta length` bound into valid Ethernet packet length range (`1..=1500`).
pub fn clamp_nft_meta_length(raw: u64) -> u16 {
    raw.clamp(1, 1500) as u16
}

/// Declarative single-shot `nft -f -` batch builder.
#[derive(Debug, Default, Clone)]
pub struct NftBatch {
    lines: Vec<String>,
}

impl NftBatch {
    pub fn new() -> Self {
        Self { lines: Vec::new() }
    }

    pub fn header_comment(&mut self, text: &str) -> &mut Self {
        let clean = sanitize_nft_line_comment(text);
        self.lines.push(format!("# {clean}"));
        self
    }

    pub fn blank(&mut self) -> &mut Self {
        self.lines.push(String::new());
        self
    }

    /// Emit idempotent atomic table removal (`table <fam> <name>\ndelete table <fam> <name>`).
    /// Succeeds cleanly whether or not the table already exists in the kernel.
    pub fn delete_table_idempotent(
        &mut self,
        family: NftFamily,
        table: &str,
    ) -> Result<&mut Self, String> {
        let tbl = validate_nft_ident(table)?;
        let fam = family.as_str();
        self.lines.push(format!("table {fam} {tbl}"));
        self.lines.push(format!("delete table {fam} {tbl}"));
        Ok(self)
    }

    /// Reconcile an existing IPv4 set inside one atomic transaction:
    /// `flush set` followed by coalesced `add element` (never appends stale entries).
    pub fn reconcile_set_v4<S: AsRef<str>>(
        &mut self,
        family: NftFamily,
        table: &str,
        set: &str,
        elements: &[S],
    ) -> Result<&mut Self, String> {
        let tbl = validate_nft_ident(table)?;
        let set_id = validate_nft_ident(set)?;
        let coalesced = validate_nft_v4_elements(elements)?;
        let fam = family.as_str();
        self.lines.push(format!("flush set {fam} {tbl} {set_id}"));
        if !coalesced.is_empty() {
            self.lines.push(format!(
                "add element {fam} {tbl} {set_id} {{ {} }}",
                coalesced.join(", ")
            ));
        }
        Ok(self)
    }

    /// Reconcile an existing IPv6 set inside one atomic transaction:
    /// `flush set` followed by coalesced `add element`.
    pub fn reconcile_set_v6<S: AsRef<str>>(
        &mut self,
        family: NftFamily,
        table: &str,
        set: &str,
        elements: &[S],
    ) -> Result<&mut Self, String> {
        let tbl = validate_nft_ident(table)?;
        let set_id = validate_nft_ident(set)?;
        let coalesced = validate_nft_v6_elements(elements)?;
        let fam = family.as_str();
        self.lines.push(format!("flush set {fam} {tbl} {set_id}"));
        if !coalesced.is_empty() {
            self.lines.push(format!(
                "add element {fam} {tbl} {set_id} {{ {} }}",
                coalesced.join(", ")
            ));
        }
        Ok(self)
    }

    /// Reconcile an existing Ethernet MAC set inside one atomic transaction:
    /// `flush set` followed by deduplicated, sorted `add element`.
    pub fn reconcile_set_mac<S: AsRef<str>>(
        &mut self,
        family: NftFamily,
        table: &str,
        set: &str,
        macs: &[S],
    ) -> Result<&mut Self, String> {
        let tbl = validate_nft_ident(table)?;
        let set_id = validate_nft_ident(set)?;
        let mut uniq = BTreeSet::new();
        for raw in macs {
            uniq.insert(validate_nft_mac(raw.as_ref())?);
        }
        let fam = family.as_str();
        self.lines.push(format!("flush set {fam} {tbl} {set_id}"));
        if !uniq.is_empty() {
            let joined: Vec<String> = uniq.into_iter().collect();
            self.lines.push(format!(
                "add element {fam} {tbl} {set_id} {{ {} }}",
                joined.join(", ")
            ));
        }
        Ok(self)
    }

    /// Reconcile an existing chain inside one atomic transaction:
    /// `flush chain` followed by single-line validated `add rule` statements.
    pub fn reconcile_chain_rules<S: AsRef<str>>(
        &mut self,
        family: NftFamily,
        table: &str,
        chain: &str,
        rules: &[S],
    ) -> Result<&mut Self, String> {
        let tbl = validate_nft_ident(table)?;
        let ch = validate_nft_ident(chain)?;
        let fam = family.as_str();
        self.lines.push(format!("flush chain {fam} {tbl} {ch}"));
        for raw in rules {
            let rule = raw.as_ref().trim();
            if rule.is_empty() {
                continue;
            }
            if rule
                .chars()
                .any(|c| matches!(c, '\r' | '\n' | '\0' | ';'))
            {
                return Err(format!("invalid nft rule delimiter chars: {rule:?}"));
            }
            self.lines.push(format!("add rule {fam} {tbl} {ch} {rule}"));
        }
        Ok(self)
    }

    /// Render the batch as an LF-only string ending with `\n`.
    pub fn render(self) -> String {
        if self.lines.is_empty() {
            return String::new();
        }
        let mut out = self.lines.join("\n");
        out.push('\n');
        out
    }
}

/// Pipe `stdin_text` into `nft <args>` with a strict timeout and `.kill_on_drop(true)`.
pub async fn run_nft_stdin(
    args: &[&str],
    stdin_text: &str,
    timeout_secs: u64,
) -> Result<(i32, String, String), String> {
    let fut = async {
        let mut child = Command::new("nft")
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("spawn 'nft' failed: {e}"))?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(stdin_text.as_bytes())
                .await
                .map_err(|e| format!("write nft stdin failed: {e}"))?;
            stdin
                .shutdown()
                .await
                .map_err(|e| format!("close nft stdin failed: {e}"))?;
        }

        let out = child
            .wait_with_output()
            .await
            .map_err(|e| format!("wait 'nft' failed: {e}"))?;
        Ok((
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
        ))
    };

    match timeout(Duration::from_secs(timeout_secs.max(1)), fut).await {
        Ok(res) => res,
        Err(_) => Err(format!("nft timed out after {timeout_secs}s")),
    }
}

/// Dry-run syntax validation of an nftables batch via `nft -c -f -` (zero temp files).
pub async fn check_nft_script(script: &str, timeout_secs: u64) -> Result<(), String> {
    let (rc, out, err) = run_nft_stdin(&["-c", "-f", "-"], script, timeout_secs).await?;
    if rc == 0 {
        return Ok(());
    }
    let detail = if !err.trim().is_empty() {
        err.trim()
    } else {
        out.trim()
    };
    Err(format!("nft syntax check failed (rc={rc}): {detail}"))
}

/// Validate, optionally persist (`0o644` LF-only, skipping redundant flash writes when
/// unchanged), and atomically apply an nftables batch via `nft -f -`.
pub async fn apply_nft_script(
    script: &str,
    persist_path: Option<&Path>,
    run_kernel: bool,
    timeout_secs: u64,
) -> Result<bool, String> {
    if run_kernel {
        // Dry-run validate via stdin FIRST so a syntax error never overwrites flash
        // or disturbs the active kernel ruleset.
        check_nft_script(script, timeout_secs).await?;
    }

    if let Some(path) = persist_path {
        let same = fs::read_to_string(path).ok().as_deref() == Some(script);
        if !same {
            write_text_atomic(path, script, 0o644)?;
        }
    }

    if !run_kernel {
        return Ok(false);
    }

    let (rc, out, err) = run_nft_stdin(&["-f", "-"], script, timeout_secs).await?;
    if rc != 0 {
        let detail = if !err.trim().is_empty() {
            err.trim()
        } else {
            out.trim()
        };
        return Err(format!("nft atomic apply failed (rc={rc}): {detail}"));
    }
    Ok(true)
}

/// Idempotently remove a persisted ruleset file (if any) and delete a standalone table
/// via a single-shot atomic `nft -f -` transaction (`table ...; delete table ...`).
pub async fn unload_nft_table(
    family: NftFamily,
    table: &str,
    persist_path: Option<&Path>,
    run_kernel: bool,
    timeout_secs: u64,
) -> Result<bool, String> {
    if let Some(path) = persist_path {
        match fs::remove_file(path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("failed to remove '{}': {e}", path.display())),
        }
    }

    let mut batch = NftBatch::new();
    batch.delete_table_idempotent(family, table)?;
    let script = batch.render();

    if !run_kernel {
        return Ok(false);
    }

    let (rc, out, err) = run_nft_stdin(&["-f", "-"], &script, timeout_secs).await?;
    if rc != 0 {
        let detail = if !err.trim().is_empty() {
            err.trim()
        } else {
            out.trim()
        };
        return Err(format!(
            "nft unload {} {} failed (rc={rc}): {detail}",
            family.as_str(),
            table
        ));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_batch_reconcile_sets_flushes_and_coalesces_exact_elements() {
        // Initial reconciliation with overlapping CIDRs and duplicates.
        let mut b1 = NftBatch::new();
        b1.header_comment("reconcile test")
            .reconcile_set_v4(
                NftFamily::Inet,
                "zora_block",
                "blocked_ip4",
                &["1.2.3.4", "1.2.3.4", "10.0.0.1", "10.0.0.0/24", "10.0.0.5"],
            )
            .unwrap()
            .reconcile_set_v6(
                NftFamily::Inet,
                "zora_block",
                "blocked_ip6",
                &["2001:db8::1", "2001:db8::/64"],
            )
            .unwrap()
            .reconcile_set_mac(
                NftFamily::Inet,
                "zora_block",
                "blocked_mac",
                &["AA:BB:CC:DD:EE:FF", "aa:bb:cc:dd:ee:ff", "11:22:33:44:55:66"],
            )
            .unwrap();
        let script1 = b1.render();
        assert_eq!(
            script1,
            "# reconcile test\n\
flush set inet zora_block blocked_ip4\n\
add element inet zora_block blocked_ip4 { 1.2.3.4, 10.0.0.0/24 }\n\
flush set inet zora_block blocked_ip6\n\
add element inet zora_block blocked_ip6 { 2001:db8::/64 }\n\
flush set inet zora_block blocked_mac\n\
add element inet zora_block blocked_mac { 11:22:33:44:55:66, aa:bb:cc:dd:ee:ff }\n"
        );
        assert!(!script1.contains('\r'));

        // Deleting all IPv4 rules produces a pure `flush set` with NO `add element` (reconcile, never append).
        let mut b2 = NftBatch::new();
        b2.reconcile_set_v4::<&str>(NftFamily::Inet, "zora_block", "blocked_ip4", &[])
            .unwrap();
        assert_eq!(b2.render(), "flush set inet zora_block blocked_ip4\n");
    }

    #[test]
    fn test_batch_idempotent_table_unload_and_chain_reconcile() {
        let mut unload = NftBatch::new();
        unload
            .delete_table_idempotent(NftFamily::Inet, "zora_limit")
            .unwrap();
        assert_eq!(
            unload.render(),
            "table inet zora_limit\ndelete table inet zora_limit\n"
        );

        let mut chain = NftBatch::new();
        chain
            .reconcile_chain_rules(
                NftFamily::Inet,
                "zora_tag",
                "post",
                &[
                    "oifname != \"pppoe-wan\" return",
                    "ip dscp set cs0",
                ],
            )
            .unwrap();
        assert_eq!(
            chain.render(),
            "flush chain inet zora_tag post\n\
add rule inet zora_tag post oifname != \"pppoe-wan\" return\n\
add rule inet zora_tag post ip dscp set cs0\n"
        );
    }

    #[test]
    fn test_zero_nft_syntax_injection_on_malformed_inputs() {
        // Malicious table / set / chain identifiers.
        for bad in [
            "",
            "1bad",
            "zora_block; delete table inet fw4",
            "zora_block\ndelete table inet fw4",
            "zora{block}",
            "zora block",
            &"a".repeat(65),
        ] {
            assert!(validate_nft_ident(bad).is_err(), "expected ident reject: {bad:?}");
        }

        // Malicious interfaces.
        for bad in [
            "",
            "eth0; drop",
            "br-lan\naccept",
            "br-lan\" }",
            "eth01234567890123",
        ] {
            assert!(validate_nft_iface(bad).is_err(), "expected iface reject: {bad:?}");
        }
        assert_eq!(validate_nft_iface("pppoe-wan").unwrap(), "pppoe-wan");
        assert_eq!(validate_nft_iface("br-lan.10").unwrap(), "br-lan.10");

        // Malicious IPv4 / catch-all `/0` / injection strings.
        for bad in [
            "0.0.0.0/0",
            "1.2.3.4 } ; delete table inet fw4; #",
            "1.2.3.4\ndelete table inet fw4",
            "1.2.3.4, 5.6.7.8",
            "not-an-ip",
            "::0/0",
        ] {
            assert!(
                validate_nft_v4_elements(&[bad]).is_err(),
                "expected v4 reject: {bad:?}"
            );
        }
        for bad in [
            "::/0",
            "2001:db8::1 } ; delete table inet fw4",
            "2001:db8::1\nflush ruleset",
        ] {
            assert!(
                validate_nft_v6_elements(&[bad]).is_err(),
                "expected v6 reject: {bad:?}"
            );
        }

        // Malicious MACs + zero/broadcast rejection.
        for bad in [
            "aa:bb:cc:dd:ee:ff counter accept; delete table inet fw4",
            "00:00:00:00:00:00",
            "ff:ff:ff:ff:ff:ff",
            "aa:bb:cc:dd:ee:zz",
            "",
        ] {
            assert!(validate_nft_mac(bad).is_err(), "expected mac reject: {bad:?}");
        }

        // Malicious chain rule with statement separator or newline.
        let mut b = NftBatch::new();
        assert!(b
            .reconcile_chain_rules(
                NftFamily::Inet,
                "zora_tag",
                "post",
                &["ip dscp set cs0; delete table inet fw4"],
            )
            .is_err());
        assert!(b
            .reconcile_chain_rules(
                NftFamily::Inet,
                "zora_tag",
                "post",
                &["ip dscp set cs0\ndelete table inet fw4"],
            )
            .is_err());

        // Comment sanitization strips control/delimiter chars and caps <= 128 UTF-8 bytes.
        let nasty = "foo\"bar;baz\\qux{1}$(id)`ls`#comment\nnext";
        let clean = sanitize_nft_comment_bounded(nasty);
        assert!(!clean.contains(['"', ';', '\\', '{', '}', '$', '`', '#', '\n', '\r']));
        let long_cjk = "中文应用名称".repeat(40);
        let bounded = sanitize_nft_comment_bounded(&long_cjk);
        assert!(bounded.len() <= MAX_NFT_COMMENT_BYTES);
        assert!(std::str::from_utf8(bounded.as_bytes()).is_ok());

        // Header line comment cannot escape to a new nft statement.
        let hdr = sanitize_nft_line_comment("/tmp/a\ndelete table inet fw4\r\n");
        assert!(!hdr.contains(['\n', '\r', '\0']));
    }

    #[test]
    fn test_rate_limit_and_meta_length_bounds() {
        assert_eq!(clamp_nft_rate_kbytes(0.0), None);
        assert_eq!(clamp_nft_rate_kbytes(-5.0), None);
        assert_eq!(clamp_nft_rate_kbytes(f64::NAN), None);
        assert_eq!(clamp_nft_rate_kbytes(f64::INFINITY), None);
        // Tiny positive rate clamps to >= 16 kbytes/s and >= 64 burst.
        assert_eq!(clamp_nft_rate_kbytes(0.01), Some((16, 64)));
        // Extreme finite rate clamps safely within u32 bounds (never overflows nft).
        assert_eq!(
            clamp_nft_rate_kbytes(1e20),
            Some((MAX_NFT_RATE_KBYTES, MAX_NFT_RATE_KBYTES / 2))
        );
        // Normal 10 Mbps -> 1250 kbytes/s, 625 kbytes burst.
        assert_eq!(clamp_nft_rate_kbytes(10.0), Some((1250, 625)));

        // Exact decimal bytes/second helper for nftables fallback policing.
        assert_eq!(clamp_nft_rate_bytes(0.0), None);
        assert_eq!(clamp_nft_rate_bytes(-5.0), None);
        assert_eq!(clamp_nft_rate_bytes(f64::NAN), None);
        assert_eq!(clamp_nft_rate_bytes(f64::INFINITY), None);
        assert_eq!(
            clamp_nft_rate_bytes(0.01),
            Some((MIN_NFT_RATE_BYTES, MIN_NFT_BURST_BYTES))
        );
        assert_eq!(clamp_nft_rate_bytes(2.0), Some((250_000, 37_500)));
        assert_eq!(clamp_nft_rate_bytes(10.0), Some((1_250_000, 187_500)));
        assert_eq!(
            clamp_nft_rate_bytes(1e20),
            Some((MAX_NFT_RATE_BYTES, MAX_NFT_BURST_BYTES))
        );

        assert_eq!(clamp_nft_meta_length(0), 1);
        assert_eq!(clamp_nft_meta_length(512), 512);
        assert_eq!(clamp_nft_meta_length(999_999), 1500);
        assert!(validate_nft_port(0).is_err());
        assert_eq!(validate_nft_port(443).unwrap(), 443);
    }
}
