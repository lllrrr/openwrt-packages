//! Persistent tmpfs + flash-checkpointed JSONL ring buffers for DNS Query Log
//! (`dnslog`) and Flow History Log (`flowlog`).
//!
//! Hot appends flush to `/tmp/zora-*-log.jsonl` (tmpfs) on a short interval to
//! eliminate flash wear, while dirty snapshots checkpoint atomically to
//! `/etc/zora/*-log.jsonl` every ~900s and on graceful daemon shutdown so logs
//! survive router reboots.

use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::write_util::write_stream_atomic;

/// Default retention capacity matching `StoragePolicy` (`dns_log_max_rows` / `flow_log_max_rows`).
pub const DEFAULT_RING_MAX_ROWS: usize = 2000;
/// Lower bound accepted by [`PersistentRingLog::open`].
pub const MIN_OPEN_ROWS: usize = 100;
/// Lower bound enforced by [`PersistentRingLog::resize`] and `StoragePolicy`.
pub const MIN_POLICY_ROWS: usize = 500;
/// Upper bound enforced across open, resize, and `StoragePolicy`.
pub const MAX_RING_ROWS: usize = 20_000;
/// Hard byte cap when hydrating plain JSONL from disk to protect 2 GB routers against corrupt files.
const MAX_LOAD_BYTES: u64 = 32 * 1024 * 1024;
/// Hard decompressed byte cap when hydrating gzip-compressed JSONL flash checkpoints.
const MAX_GZIP_LOAD_BYTES: u64 = 64 * 1024 * 1024;
/// Default page size when `limit == 0`.
const DEFAULT_QUERY_LIMIT: usize = 50;
/// Maximum rows returned per RPC page.
const MAX_QUERY_LIMIT: usize = 200;

/// Single AdGuard-style DNS query log entry.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DnsLogEntry {
    pub ts: u64,
    pub client_ip: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub client_name: String,
    pub domain: String,
    pub qtype: String,
    pub status: String, // "allowed" | "blocked" | "nxdomain" | "error"
    #[serde(default)]
    pub rcode: u8,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub answers: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String, // "ebpf" | "dnsmasq"
}

/// Single completed/recorded flow history entry.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FlowLogEntry {
    pub ts: u64,       // end / recorded unix timestamp
    pub start_ts: u64, // first-seen unix timestamp
    pub client_ip: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub client_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub domain: String,
    pub dst_ip: String,
    pub dst_port: u16,
    pub proto: String, // "tcp" | "udp"
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub app: String,
    pub outbound: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub node: String,
    pub mode: String, // "direct" | "proxy"
    pub up: u64,
    pub dn: u64,
    pub bytes: u64,
}

/// Bounded in-memory JSONL ring backed by a hot tmpfs file and a cold flash checkpoint.
#[derive(Debug)]
pub struct PersistentRingLog<T> {
    tmp_path: PathBuf,
    flash_path: PathBuf,
    max_rows: usize,
    entries: VecDeque<T>,
    dirty_tmp: bool,
    dirty_flash: bool,
    last_tmp_flush: u64,
    last_flash_flush: u64,
}

/// Return the gzip-compressed companion path `<path>.gz` (e.g. `dns-log.jsonl` -> `dns-log.jsonl.gz`).
pub fn gz_path_for(path: &Path) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(".gz");
    PathBuf::from(os)
}

/// Atomically stream-compress `entries` as gzip JSONL (`0o644`) via [`write_stream_atomic`].
pub fn write_jsonl_gz_atomic<T: Serialize>(
    path: &Path,
    entries: &VecDeque<T>,
) -> std::io::Result<()> {
    write_stream_atomic(path, 0o644, |bw| {
        let mut enc = flate2::write::GzEncoder::new(bw, flate2::Compression::fast());
        for entry in entries {
            serde_json::to_writer(&mut enc, entry)
                .map_err(|e| format!("ringlog gz jsonl serialize failed: {e}"))?;
            enc.write_all(b"\n")
                .map_err(|e| format!("ringlog gz jsonl write failed: {e}"))?;
        }
        enc.finish()
            .map_err(|e| format!("ringlog gz finish failed: {e}"))?;
        Ok(())
    })
    .map_err(std::io::Error::other)
}

fn read_jsonl_entries<T: DeserializeOwned, R: BufRead>(
    mut reader: R,
    max_rows: usize,
) -> VecDeque<T> {
    let mut entries = VecDeque::with_capacity(max_rows.min(2048));
    let mut buf = Vec::with_capacity(512);
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) => break,
            Ok(_) => {
                let Ok(line) = std::str::from_utf8(&buf) else {
                    continue;
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(item) = serde_json::from_str::<T>(trimmed) {
                    entries.push_back(item);
                    while entries.len() > max_rows {
                        entries.pop_front();
                    }
                }
            }
            Err(_) => break,
        }
    }
    entries
}

fn load_jsonl_file<T: DeserializeOwned>(path: &Path, max_rows: usize) -> Option<VecDeque<T>> {
    let mut file = File::open(path).ok()?;
    let mut magic = [0u8; 2];
    let is_gzip = file.read_exact(&mut magic).is_ok() && &magic == b"\x1f\x8b";
    file.seek(SeekFrom::Start(0)).ok()?;
    let entries = if is_gzip {
        let reader = BufReader::new(
            flate2::read::MultiGzDecoder::new(file).take(MAX_GZIP_LOAD_BYTES),
        );
        read_jsonl_entries(reader, max_rows)
    } else {
        let reader = BufReader::new(file.take(MAX_LOAD_BYTES));
        read_jsonl_entries(reader, max_rows)
    };
    Some(entries)
}

impl<T: Serialize + DeserializeOwned> PersistentRingLog<T> {
    /// Open or hydrate a ring log from `tmp_path` (if present & non-empty), else compressed
    /// `<flash_path>.gz` (if present & non-empty), else fall back to legacy plain `flash_path`.
    /// Blank and malformed JSONL lines are silently skipped, keeping the newest `max_rows`
    /// (clamped to `100..=20_000`).
    pub fn open(tmp_path: PathBuf, flash_path: PathBuf, max_rows: usize) -> Self {
        let clamped_max = max_rows.clamp(MIN_OPEN_ROWS, MAX_RING_ROWS);
        let gz_flash_path = gz_path_for(&flash_path);
        let entries = load_jsonl_file(&tmp_path, clamped_max)
            .filter(|q| !q.is_empty())
            .or_else(|| load_jsonl_file(&gz_flash_path, clamped_max).filter(|q| !q.is_empty()))
            .or_else(|| load_jsonl_file(&flash_path, clamped_max))
            .unwrap_or_else(|| VecDeque::with_capacity(clamped_max.min(2048)));
        Self {
            tmp_path,
            flash_path,
            max_rows: clamped_max,
            entries,
            dirty_tmp: false,
            dirty_flash: false,
            last_tmp_flush: 0,
            last_flash_flush: 0,
        }
    }

    fn write_jsonl_to<W: Write>(&self, writer: &mut W) -> Result<(), String> {
        for entry in &self.entries {
            serde_json::to_writer(&mut *writer, entry)
                .map_err(|e| format!("ringlog jsonl serialize failed: {e}"))?;
            writer
                .write_all(b"\n")
                .map_err(|e| format!("ringlog jsonl write failed: {e}"))?;
        }
        Ok(())
    }

    fn write_jsonl_atomic(&self, path: &Path) -> Result<(), String> {
        write_stream_atomic(path, 0o644, |bw| self.write_jsonl_to(bw))
    }

    /// Atomically flush JSONL (`0o644`) to `tmp_path` when dirty and either `force` is set or
    /// at least `min_interval_sec` seconds have elapsed since the previous tmpfs flush.
    pub fn flush_tmp_if_due(
        &mut self,
        now: u64,
        min_interval_sec: u64,
        force: bool,
        read_only: bool,
    ) -> bool {
        if read_only || !self.dirty_tmp {
            return false;
        }
        if !force && now.saturating_sub(self.last_tmp_flush) < min_interval_sec {
            return false;
        }
        match self.write_jsonl_atomic(&self.tmp_path) {
            Ok(()) => {
                self.dirty_tmp = false;
                self.last_tmp_flush = now;
                true
            }
            Err(e) => {
                tracing::warn!(
                    path = %self.tmp_path.display(),
                    error = %e,
                    "ringlog: tmpfs flush failed"
                );
                false
            }
        }
    }

    /// Atomically checkpoint JSONL (`0o644`) to `flash_path` (and sync `tmp_path` if also dirty)
    /// when dirty and either `force` is set or at least `interval_sec` seconds have elapsed.
    pub fn checkpoint_flash_if_due(
        &mut self,
        now: u64,
        interval_sec: u64,
        force: bool,
        read_only: bool,
    ) -> bool {
        if read_only || !self.dirty_flash {
            return false;
        }
        if !force && now.saturating_sub(self.last_flash_flush) < interval_sec {
            return false;
        }
        if let Err(e) = self.write_jsonl_atomic(&self.flash_path) {
            tracing::warn!(
                path = %self.flash_path.display(),
                error = %e,
                "ringlog: flash checkpoint write failed"
            );
            return false;
        }
        self.dirty_flash = false;
        self.last_flash_flush = now;

        if self.dirty_tmp {
            match self.write_jsonl_atomic(&self.tmp_path) {
                Ok(()) => {
                    self.dirty_tmp = false;
                    self.last_tmp_flush = now;
                }
                Err(e) => {
                    tracing::warn!(
                        path = %self.tmp_path.display(),
                        error = %e,
                        "ringlog: tmpfs sync during flash checkpoint failed"
                    );
                }
            }
        }
        true
    }

    /// Atomically checkpoint gzip-compressed JSONL (`0o644`) to `<flash_path>.gz` (and sync
    /// `tmp_path` if also dirty) when dirty and either `force` is set or at least
    /// `min_interval_secs` seconds have elapsed. Removes any legacy uncompressed `flash_path`
    /// on success.
    pub fn checkpoint_flash_gz_if_due(
        &mut self,
        now: u64,
        min_interval_secs: u64,
        force: bool,
    ) -> std::io::Result<bool> {
        if !self.dirty_flash {
            return Ok(false);
        }
        if !force && now.saturating_sub(self.last_flash_flush) < min_interval_secs {
            return Ok(false);
        }
        let gz_path = gz_path_for(&self.flash_path);
        write_jsonl_gz_atomic(&gz_path, &self.entries)?;
        let _ = fs::remove_file(&self.flash_path);
        self.dirty_flash = false;
        self.last_flash_flush = now;

        if self.dirty_tmp {
            match self.write_jsonl_atomic(&self.tmp_path) {
                Ok(()) => {
                    self.dirty_tmp = false;
                    self.last_tmp_flush = now;
                }
                Err(e) => {
                    tracing::warn!(
                        path = %self.tmp_path.display(),
                        error = %e,
                        "ringlog: tmpfs sync during gz flash checkpoint failed"
                    );
                }
            }
        }
        Ok(true)
    }
}

impl<T> PersistentRingLog<T> {
    /// Append one item, evicting the oldest entries if capacity is exceeded.
    pub fn push(&mut self, item: T) {
        self.entries.push_back(item);
        while self.entries.len() > self.max_rows {
            self.entries.pop_front();
        }
        self.dirty_tmp = true;
        self.dirty_flash = true;
    }

    /// Append an iterator of items, evicting oldest entries beyond `max_rows`.
    pub fn extend<I: IntoIterator<Item = T>>(&mut self, items: I) {
        let mut added = false;
        for item in items {
            self.entries.push_back(item);
            while self.entries.len() > self.max_rows {
                self.entries.pop_front();
            }
            added = true;
        }
        if added {
            self.dirty_tmp = true;
            self.dirty_flash = true;
        }
    }

    /// Update retention capacity (clamped `500..=20_000`) and evict excess oldest entries.
    pub fn resize(&mut self, new_max_rows: usize) {
        self.max_rows = new_max_rows.clamp(MIN_POLICY_ROWS, MAX_RING_ROWS);
        let mut trimmed = false;
        while self.entries.len() > self.max_rows {
            self.entries.pop_front();
            trimmed = true;
        }
        if trimmed {
            self.dirty_tmp = true;
            self.dirty_flash = true;
        }
    }

    /// Empty all in-memory entries, reset dirty flags, and (when `!read_only`) remove
    /// tmpfs, legacy flash, and gzip flash files, ignoring `NotFound`.
    pub fn clear(&mut self, read_only: bool) {
        self.entries.clear();
        self.dirty_tmp = false;
        self.dirty_flash = false;
        if !read_only {
            let gz_flash = gz_path_for(&self.flash_path);
            for path in [&self.tmp_path, &self.flash_path, &gz_flash] {
                if let Err(e) = fs::remove_file(path) {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        tracing::warn!(
                            path = %path.display(),
                            error = %e,
                            "ringlog: failed to remove file on clear"
                        );
                    }
                }
            }
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn max_rows(&self) -> usize {
        self.max_rows
    }

    pub fn is_dirty_flash(&self) -> bool {
        self.dirty_flash
    }

    /// Byte size on disk (prefers `<flash_path>.gz`, then `flash_path`, then `tmp_path`) for `storagestatus`.
    pub fn disk_bytes(&self) -> u64 {
        let gz_flash = gz_path_for(&self.flash_path);
        fs::metadata(&gz_flash)
            .or_else(|_| fs::metadata(&self.flash_path))
            .or_else(|_| fs::metadata(&self.tmp_path))
            .map(|m| m.len())
            .unwrap_or(0)
    }

    /// Return the oldest retained entry (if any) in O(1).
    pub fn front(&self) -> Option<&T> {
        self.entries.front()
    }

    /// Iterate entries from newest to oldest.
    pub fn iter_newest_first(&self) -> impl Iterator<Item = &T> {
        self.entries.iter().rev()
    }
}

#[inline]
fn normalize_limit(limit: usize) -> usize {
    if limit == 0 {
        DEFAULT_QUERY_LIMIT
    } else {
        limit.clamp(1, MAX_QUERY_LIMIT)
    }
}

#[inline]
fn matches_client(client_ip: &str, client_name: &str, client_raw: &str, client_lc: &str) -> bool {
    if client_raw.is_empty() {
        return true;
    }
    client_ip == client_raw || (!client_name.is_empty() && client_name.to_lowercase().contains(client_lc))
}

/// Match a flow's transport protocol + destination port against a protocol filter token
/// (`""` / `"all"`, `"tcp"`, `"udp"`, `"quic"`, `"icmp"`, `"other"`, or an explicit protocol name).
#[inline]
pub(crate) fn matches_proto_filter(proto: &str, dst_port: u16, filter: &str) -> bool {
    let f = filter.trim().to_ascii_lowercase();
    if f.is_empty() || f == "all" {
        return true;
    }
    let p = proto.trim().to_ascii_lowercase();
    match f.as_str() {
        "tcp" => p == "tcp",
        "udp" => p == "udp",
        "quic" => p == "udp" && dst_port == 443,
        "icmp" => p == "icmp" || p == "icmpv6",
        "other" => !matches!(p.as_str(), "tcp" | "udp" | "icmp" | "icmpv6"),
        other => p == other,
    }
}

/// Server-side search, filter, summary stats, and pagination for the DNS Query Log (`dnslog`).
pub fn query_dns_log(
    log: &PersistentRingLog<DnsLogEntry>,
    q: &str,
    client: &str,
    status: &str,
    qtype: &str,
    offset: usize,
    limit: usize,
) -> Value {
    let q_lc = q.trim().to_lowercase();
    let client_raw = client.trim();
    let client_lc = client_raw.to_lowercase();
    let status_lc = status.trim().to_ascii_lowercase();
    let qtype_trim = qtype.trim();
    let filter_status = !status_lc.is_empty() && status_lc != "all";
    let filter_qtype = !qtype_trim.is_empty() && !qtype_trim.eq_ignore_ascii_case("all");
    let eff_limit = normalize_limit(limit);

    let total = log.len();
    let mut blocked = 0usize;
    let mut allowed = 0usize;
    let mut nxdomain = 0usize;
    let mut error = 0usize;

    let mut matched = 0usize;
    let mut page: Vec<Value> = Vec::with_capacity(eff_limit.min(total));

    for entry in log.iter_newest_first() {
        match entry.status.as_str() {
            "blocked" => blocked += 1,
            "allowed" => allowed += 1,
            "nxdomain" => nxdomain += 1,
            "error" => error += 1,
            _ => {}
        }

        if filter_status && !entry.status.eq_ignore_ascii_case(&status_lc) {
            continue;
        }
        if filter_qtype && !entry.qtype.eq_ignore_ascii_case(qtype_trim) {
            continue;
        }
        if !matches_client(&entry.client_ip, &entry.client_name, client_raw, &client_lc) {
            continue;
        }
        if !q_lc.is_empty() {
            let hit_q = entry.domain.to_lowercase().contains(&q_lc)
                || entry.client_ip.to_lowercase().contains(&q_lc)
                || entry.client_name.to_lowercase().contains(&q_lc)
                || entry
                    .answers
                    .iter()
                    .any(|ans| ans.to_lowercase().contains(&q_lc));
            if !hit_q {
                continue;
            }
        }

        if matched >= offset && page.len() < eff_limit {
            if let Ok(val) = serde_json::to_value(entry) {
                page.push(val);
            }
        }
        matched += 1;
    }

    json!({
        "success": true,
        "running": true,
        "entries": page,
        "total": total,
        "matched": matched,
        "offset": offset,
        "limit": eff_limit,
        "max_rows": log.max_rows(),
        "stats": {
            "total": total,
            "blocked": blocked,
            "allowed": allowed,
            "nxdomain": nxdomain,
            "error": error,
        },
    })
}

/// Server-side search, filter, summary stats, and pagination for the Flow History Log (`flowlog`).
#[allow(clippy::too_many_arguments)]
pub fn query_flow_log(
    log: &PersistentRingLog<FlowLogEntry>,
    q: &str,
    client: &str,
    mode: &str,
    app: &str,
    proto: &str,
    offset: usize,
    limit: usize,
) -> Value {
    let q_lc = q.trim().to_lowercase();
    let client_raw = client.trim();
    let client_lc = client_raw.to_lowercase();
    let mode_lc = mode.trim().to_ascii_lowercase();
    let app_lc = app.trim().to_lowercase();
    let proto_lc = proto.trim().to_ascii_lowercase();
    let filter_mode = !mode_lc.is_empty() && mode_lc != "all";
    let filter_app = !app_lc.is_empty() && app_lc != "all";
    let filter_proto = !proto_lc.is_empty() && proto_lc != "all";
    let eff_limit = normalize_limit(limit);

    let total = log.len();
    let mut proxy = 0usize;
    let mut direct = 0usize;
    let mut total_bytes = 0u64;

    let mut matched = 0usize;
    let mut page: Vec<Value> = Vec::with_capacity(eff_limit.min(total));

    for entry in log.iter_newest_first() {
        match entry.mode.as_str() {
            "proxy" => proxy += 1,
            "direct" => direct += 1,
            _ => {}
        }
        total_bytes = total_bytes.saturating_add(entry.bytes);

        if filter_mode && !entry.mode.eq_ignore_ascii_case(&mode_lc) {
            continue;
        }
        if filter_proto && !matches_proto_filter(&entry.proto, entry.dst_port, &proto_lc) {
            continue;
        }
        if filter_app && !entry.app.to_lowercase().contains(&app_lc) {
            continue;
        }
        if !matches_client(&entry.client_ip, &entry.client_name, client_raw, &client_lc) {
            continue;
        }
        if !q_lc.is_empty() {
            let hit_q = entry.domain.to_lowercase().contains(&q_lc)
                || entry.dst_ip.to_lowercase().contains(&q_lc)
                || entry.client_ip.to_lowercase().contains(&q_lc)
                || entry.client_name.to_lowercase().contains(&q_lc)
                || entry.app.to_lowercase().contains(&q_lc)
                || entry.outbound.to_lowercase().contains(&q_lc)
                || entry.node.to_lowercase().contains(&q_lc)
                || entry.proto.to_ascii_lowercase().contains(&q_lc)
                || (entry.proto.eq_ignore_ascii_case("udp")
                    && entry.dst_port == 443
                    && "quic".contains(&q_lc))
                || entry.dst_port.to_string().contains(&q_lc);
            if !hit_q {
                continue;
            }
        }

        if matched >= offset && page.len() < eff_limit {
            if let Ok(val) = serde_json::to_value(entry) {
                page.push(val);
            }
        }
        matched += 1;
    }

    json!({
        "success": true,
        "running": true,
        "entries": page,
        "total": total,
        "matched": matched,
        "offset": offset,
        "limit": eff_limit,
        "max_rows": log.max_rows(),
        "stats": {
            "total": total,
            "proxy": proxy,
            "direct": direct,
            "total_bytes": total_bytes,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_dir(tag: &str) -> PathBuf {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "zora-ringlog-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_dns(
        ts: u64,
        client_ip: &str,
        client_name: &str,
        domain: &str,
        qtype: &str,
        status: &str,
        answers: &[&str],
    ) -> DnsLogEntry {
        DnsLogEntry {
            ts,
            client_ip: client_ip.to_string(),
            client_name: client_name.to_string(),
            domain: domain.to_string(),
            qtype: qtype.to_string(),
            status: status.to_string(),
            rcode: if status == "nxdomain" { 3 } else { 0 },
            answers: answers.iter().map(|s| (*s).to_string()).collect(),
            source: "ebpf".to_string(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn make_flow(
        ts: u64,
        client_ip: &str,
        client_name: &str,
        domain: &str,
        dst_ip: &str,
        app: &str,
        outbound: &str,
        node: &str,
        mode: &str,
        bytes: u64,
    ) -> FlowLogEntry {
        FlowLogEntry {
            ts,
            start_ts: ts.saturating_sub(5),
            client_ip: client_ip.to_string(),
            client_name: client_name.to_string(),
            domain: domain.to_string(),
            dst_ip: dst_ip.to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: app.to_string(),
            outbound: outbound.to_string(),
            node: node.to_string(),
            mode: mode.to_string(),
            up: bytes / 4,
            dn: bytes - bytes / 4,
            bytes,
        }
    }

    #[test]
    fn test_ring_eviction_resize_and_clear() {
        let dir = temp_dir("evict-resize-clear");
        let tmp = dir.join("tmp-dns.jsonl");
        let flash = dir.join("flash-dns.jsonl");

        // Open clamps below MIN_OPEN_ROWS to 100; push 600 items into a 550-cap ring.
        let mut log: PersistentRingLog<DnsLogEntry> =
            PersistentRingLog::open(tmp.clone(), flash.clone(), 550);
        assert_eq!(log.max_rows(), 550);
        assert!(log.is_empty());

        for i in 1..=600u64 {
            log.push(make_dns(
                i,
                "192.168.1.10",
                "MacBook",
                &format!("host{i}.example.com"),
                "A",
                "allowed",
                &[],
            ));
        }
        assert_eq!(log.len(), 550);
        assert!(log.is_dirty_flash());
        // Newest is 600, oldest retained is 51.
        assert_eq!(log.iter_newest_first().next().unwrap().ts, 600);
        assert_eq!(log.iter_newest_first().last().unwrap().ts, 51);

        // Flush and checkpoint so files exist on disk before resize/clear.
        assert!(log.checkpoint_flash_if_due(1000, 900, true, false));
        assert!(tmp.exists());
        assert!(flash.exists());
        assert!(!log.is_dirty_flash());
        assert!(log.disk_bytes() > 0);

        // Resize below 500 clamps to 500 and evicts oldest 50 entries, marking dirty.
        log.resize(123);
        assert_eq!(log.max_rows(), 500);
        assert_eq!(log.len(), 500);
        assert!(log.is_dirty_flash());
        assert_eq!(log.iter_newest_first().next().unwrap().ts, 600);
        assert_eq!(log.iter_newest_first().last().unwrap().ts, 101);

        // Clear with read_only=true keeps files on disk; read_only=false removes both.
        log.clear(true);
        assert!(log.is_empty());
        assert!(!log.is_dirty_flash());
        assert!(tmp.exists());
        assert!(flash.exists());

        log.clear(false);
        assert!(!tmp.exists());
        assert!(!flash.exists());
        assert_eq!(log.disk_bytes(), 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_tmpfs_flush_flash_checkpoint_and_reboot_recovery() {
        let dir = temp_dir("reboot-recovery");
        let tmp = dir.join("tmp-flow.jsonl");
        let flash = dir.join("flash-flow.jsonl");

        let mut log: PersistentRingLog<FlowLogEntry> =
            PersistentRingLog::open(tmp.clone(), flash.clone(), 100);
        log.extend([
            make_flow(
                10,
                "192.168.1.20",
                "iPhone",
                "api.github.com",
                "140.82.114.6",
                "GitHub",
                "Proxy",
                "HK-01",
                "proxy",
                4096,
            ),
            make_flow(
                20,
                "192.168.1.21",
                "AppleTV",
                "cdn.example.cn",
                "114.114.114.114",
                "Bilibili",
                "DIRECT",
                "",
                "direct",
                8192,
            ),
        ]);

        // Read-only mode must never write.
        assert!(!log.flush_tmp_if_due(100, 10, true, true));
        assert!(!log.checkpoint_flash_if_due(1000, 900, true, true));
        assert!(!tmp.exists());
        assert!(!flash.exists());

        // Flush tmpfs (due at now=100, interval=10).
        assert!(log.flush_tmp_if_due(100, 10, false, false));
        assert!(tmp.exists());
        assert!(!flash.exists());
        assert!(log.is_dirty_flash());

        // Second flush before interval is skipped; flash before 900s is skipped.
        log.push(make_flow(
            30,
            "192.168.1.20",
            "iPhone",
            "openai.com",
            "104.18.1.1",
            "ChatGPT",
            "AI",
            "US-02",
            "proxy",
            16384,
        ));
        assert!(!log.flush_tmp_if_due(105, 10, false, false));
        assert!(!log.checkpoint_flash_if_due(500, 900, false, false));

        // Flash checkpoint at 900s also syncs dirty tmpfs.
        assert!(log.checkpoint_flash_if_due(900, 900, false, false));
        assert!(flash.exists());
        assert!(!log.is_dirty_flash());

        // Simulate router reboot: tmpfs wiped, flash persists (plus inject malformed/blank lines).
        fs::remove_file(&tmp).unwrap();
        let mut raw = fs::read_to_string(&flash).unwrap();
        raw.push_str("\nnot-valid-json\n");
        fs::write(&flash, raw).unwrap();

        let reopened: PersistentRingLog<FlowLogEntry> =
            PersistentRingLog::open(tmp.clone(), flash.clone(), 100);
        assert_eq!(reopened.len(), 3);
        let timestamps: Vec<u64> = reopened.iter_newest_first().map(|e| e.ts).collect();
        assert_eq!(timestamps, vec![30, 20, 10]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_query_dns_log_filtering_and_pagination() {
        let dir = temp_dir("query-dns");
        let mut log: PersistentRingLog<DnsLogEntry> = PersistentRingLog::open(
            dir.join("tmp-dns.jsonl"),
            dir.join("flash-dns.jsonl"),
            500,
        );
        log.extend([
            make_dns(
                100,
                "192.168.1.10",
                "MacBook Pro",
                "ads.tracker.example",
                "A",
                "blocked",
                &[],
            ),
            make_dns(
                200,
                "192.168.1.11",
                "iPhone",
                "api.apple.com",
                "HTTPS",
                "allowed",
                &["17.253.144.10"],
            ),
            make_dns(
                300,
                "192.168.1.10",
                "MacBook Pro",
                "metrics.tracker.example",
                "AAAA",
                "blocked",
                &[],
            ),
            make_dns(
                400,
                "192.168.1.12",
                "NAS",
                "missing.local",
                "A",
                "nxdomain",
                &[],
            ),
            make_dns(
                500,
                "192.168.1.10",
                "MacBook Pro",
                "telemetry.tracker.example",
                "A",
                "blocked",
                &["0.0.0.0"],
            ),
            make_dns(
                600,
                "192.168.1.11",
                "iPhone",
                "broken.dns.test",
                "A",
                "error",
                &[],
            ),
        ]);

        // Filter status=blocked + client substring + pagination
        let p1 = query_dns_log(&log, "tracker", "macbook", "blocked", "all", 0, 2);
        assert_eq!(p1["success"], true);
        assert_eq!(p1["running"], true);
        assert_eq!(p1["total"], 6);
        assert_eq!(p1["matched"], 3);
        assert_eq!(p1["offset"], 0);
        assert_eq!(p1["limit"], 2);
        assert_eq!(p1["stats"]["total"], 6);
        assert_eq!(p1["stats"]["blocked"], 3);
        assert_eq!(p1["stats"]["allowed"], 1);
        assert_eq!(p1["stats"]["nxdomain"], 1);
        assert_eq!(p1["stats"]["error"], 1);
        let rows1 = p1["entries"].as_array().unwrap();
        assert_eq!(rows1.len(), 2);
        assert_eq!(rows1[0]["ts"], 500);
        assert_eq!(rows1[1]["ts"], 300);

        let p2 = query_dns_log(&log, "tracker", "192.168.1.10", "blocked", "", 2, 2);
        let rows2 = p2["entries"].as_array().unwrap();
        assert_eq!(rows2.len(), 1);
        assert_eq!(rows2[0]["ts"], 100);

        // Filter by qtype (case-insensitive) and answer IP in `q`
        let p3 = query_dns_log(&log, "17.253.144", "", "all", "https", 0, 0);
        assert_eq!(p3["limit"], 50); // default when limit=0
        assert_eq!(p3["matched"], 1);
        assert_eq!(p3["entries"][0]["domain"], "api.apple.com");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_query_flow_log_filtering_and_pagination() {
        let dir = temp_dir("query-flow");
        let mut log: PersistentRingLog<FlowLogEntry> = PersistentRingLog::open(
            dir.join("tmp-flow.jsonl"),
            dir.join("flash-flow.jsonl"),
            500,
        );
        log.extend([
            make_flow(
                100,
                "192.168.1.10",
                "MacBook Pro",
                "github.com",
                "140.82.112.4",
                "GitHub",
                "Proxy",
                "JP-01",
                "proxy",
                1000,
            ),
            make_flow(
                200,
                "192.168.1.20",
                "PS5",
                "",
                "103.10.124.5",
                "PlayStation",
                "DIRECT",
                "",
                "direct",
                5000,
            ),
            make_flow(
                300,
                "192.168.1.10",
                "MacBook Pro",
                "raw.githubusercontent.com",
                "185.199.108.133",
                "GitHub",
                "Proxy",
                "SG-02",
                "proxy",
                2000,
            ),
            make_flow(
                400,
                "192.168.1.10",
                "MacBook Pro",
                "api.openai.com",
                "104.18.7.192",
                "ChatGPT",
                "AI",
                "US-01",
                "proxy",
                3000,
            ),
        ]);

        // Filter mode=proxy, app=github, client=MacBook, paginate limit=1
        let p1 = query_flow_log(&log, "github", "macbook", "proxy", "github", "", 0, 1);
        assert_eq!(p1["success"], true);
        assert_eq!(p1["running"], true);
        assert_eq!(p1["total"], 4);
        assert_eq!(p1["matched"], 2);
        assert_eq!(p1["stats"]["total"], 4);
        assert_eq!(p1["stats"]["proxy"], 3);
        assert_eq!(p1["stats"]["direct"], 1);
        assert_eq!(p1["stats"]["total_bytes"], 11_000);
        let rows1 = p1["entries"].as_array().unwrap();
        assert_eq!(rows1.len(), 1);
        assert_eq!(rows1[0]["ts"], 300);

        // Next page
        let p2 = query_flow_log(&log, "github", "192.168.1.10", "proxy", "GitHub", "all", 1, 500);
        assert_eq!(p2["limit"], 200); // clamped to MAX_QUERY_LIMIT
        let rows2 = p2["entries"].as_array().unwrap();
        assert_eq!(rows2.len(), 1);
        assert_eq!(rows2[0]["ts"], 100);

        // Filter mode=direct by dst_ip in `q`
        let p3 = query_flow_log(&log, "103.10.124", "", "direct", "all", "", 0, 50);
        assert_eq!(p3["matched"], 1);
        assert_eq!(p3["entries"][0]["app"], "PlayStation");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_matches_proto_filter_variants() {
        // "" and "all" match everything regardless of case/whitespace.
        for f in ["", "all", " ALL ", "All"] {
            assert!(matches_proto_filter("tcp", 443, f));
            assert!(matches_proto_filter("udp", 53, f));
            assert!(matches_proto_filter("udp", 443, f));
            assert!(matches_proto_filter("icmp", 0, f));
            assert!(matches_proto_filter("gre", 0, f));
        }

        // tcp
        assert!(matches_proto_filter("tcp", 443, "tcp"));
        assert!(matches_proto_filter(" TCP ", 80, "TCP"));
        assert!(!matches_proto_filter("udp", 443, "tcp"));

        // udp (includes QUIC udp:443 as well as udp:53)
        assert!(matches_proto_filter("udp", 53, "udp"));
        assert!(matches_proto_filter("udp", 443, "udp"));
        assert!(matches_proto_filter("UDP", 443, " UDP "));
        assert!(!matches_proto_filter("tcp", 53, "udp"));

        // quic (strictly udp + port 443)
        assert!(matches_proto_filter("udp", 443, "quic"));
        assert!(matches_proto_filter("UDP", 443, " QUIC "));
        assert!(!matches_proto_filter("udp", 53, "quic"));
        assert!(!matches_proto_filter("tcp", 443, "quic"));

        // icmp (v4 and v6)
        assert!(matches_proto_filter("icmp", 0, "icmp"));
        assert!(matches_proto_filter("ICMPv6", 0, "icmp"));
        assert!(!matches_proto_filter("tcp", 0, "icmp"));
        assert!(!matches_proto_filter("udp", 0, "icmp"));

        // other (anything besides tcp/udp/icmp/icmpv6)
        assert!(matches_proto_filter("gre", 0, "other"));
        assert!(matches_proto_filter("esp", 0, "other"));
        assert!(matches_proto_filter("proto47", 0, "other"));
        assert!(!matches_proto_filter("tcp", 443, "other"));
        assert!(!matches_proto_filter("udp", 53, "other"));
        assert!(!matches_proto_filter("icmp", 0, "other"));
        assert!(!matches_proto_filter("icmpv6", 0, "other"));

        // explicit fallback token
        assert!(matches_proto_filter("GRE", 0, "gre"));
        assert!(!matches_proto_filter("esp", 0, "gre"));
    }

    #[test]
    fn test_query_flow_log_proto_filter_and_quic_search() {
        let dir = temp_dir("query-flow-proto");
        let mut log: PersistentRingLog<FlowLogEntry> = PersistentRingLog::open(
            dir.join("tmp-flow.jsonl"),
            dir.join("flash-flow.jsonl"),
            500,
        );

        let mut f_tcp = make_flow(
            100,
            "192.168.1.10",
            "MacBook",
            "github.com",
            "140.82.112.4",
            "GitHub",
            "Proxy",
            "HK-01",
            "proxy",
            1000,
        );
        f_tcp.proto = "tcp".to_string();
        f_tcp.dst_port = 443;

        let mut f_dns_udp = make_flow(
            200,
            "192.168.1.10",
            "MacBook",
            "dns.google",
            "8.8.8.8",
            "DNS",
            "DIRECT",
            "",
            "direct",
            200,
        );
        f_dns_udp.proto = "udp".to_string();
        f_dns_udp.dst_port = 53;

        let mut f_quic = make_flow(
            300,
            "192.168.1.11",
            "iPhone",
            "youtube.com",
            "142.250.1.1",
            "YouTube",
            "Proxy",
            "JP-01",
            "proxy",
            5000,
        );
        f_quic.proto = "udp".to_string();
        f_quic.dst_port = 443;

        let mut f_icmp = make_flow(
            400,
            "192.168.1.12",
            "NAS",
            "",
            "1.1.1.1",
            "",
            "DIRECT",
            "",
            "direct",
            128,
        );
        f_icmp.proto = "icmp".to_string();
        f_icmp.dst_port = 0;

        let mut f_other = make_flow(
            500,
            "192.168.1.12",
            "NAS",
            "",
            "198.51.100.2",
            "",
            "DIRECT",
            "",
            "direct",
            256,
        );
        f_other.proto = "gre".to_string();
        f_other.dst_port = 0;

        log.extend([f_tcp, f_dns_udp, f_quic, f_icmp, f_other]);

        // proto="quic" matches only udp:443 (preserves ring-wide stats)
        let r_quic = query_flow_log(&log, "", "", "", "", "quic", 0, 50);
        assert_eq!(r_quic["total"], 5);
        assert_eq!(r_quic["matched"], 1);
        assert_eq!(r_quic["stats"]["proxy"], 2);
        assert_eq!(r_quic["stats"]["direct"], 3);
        assert_eq!(r_quic["entries"][0]["ts"], 300);

        // proto="udp" matches both udp:443 (QUIC) and udp:53 (DNS)
        let r_udp = query_flow_log(&log, "", "", "", "", "udp", 0, 50);
        assert_eq!(r_udp["matched"], 2);
        let udp_ts: Vec<u64> = r_udp["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["ts"].as_u64().unwrap())
            .collect();
        assert_eq!(udp_ts, vec![300, 200]);

        // proto="icmp" and proto="other"
        let r_icmp = query_flow_log(&log, "", "", "", "", "icmp", 0, 50);
        assert_eq!(r_icmp["matched"], 1);
        assert_eq!(r_icmp["entries"][0]["ts"], 400);

        let r_other = query_flow_log(&log, "", "", "", "", "other", 0, 50);
        assert_eq!(r_other["matched"], 1);
        assert_eq!(r_other["entries"][0]["ts"], 500);

        // q="quic" matches udp:443 only (not tcp:443 or udp:53)
        let r_q_quic = query_flow_log(&log, "quic", "", "", "", "", 0, 50);
        assert_eq!(r_q_quic["matched"], 1);
        assert_eq!(r_q_quic["entries"][0]["ts"], 300);

        // q="53" matches dst_port 53; q="gre" matches proto "gre"
        let r_q_port = query_flow_log(&log, "53", "", "", "", "", 0, 50);
        assert_eq!(r_q_port["matched"], 1);
        assert_eq!(r_q_port["entries"][0]["ts"], 200);

        let r_q_gre = query_flow_log(&log, "gre", "", "", "", "", 0, 50);
        assert_eq!(r_q_gre["matched"], 1);
        assert_eq!(r_q_gre["entries"][0]["ts"], 500);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_streaming_jsonl_atomic_write_matches_expected_format_and_cleans_up_temp() {
        let dir = temp_dir("stream-atomic");
        let tmp = dir.join("tmp-dns.jsonl");
        let flash = dir.join("flash-dns.jsonl");

        let mut log: PersistentRingLog<DnsLogEntry> =
            PersistentRingLog::open(tmp.clone(), flash.clone(), 500);
        let items = [
            make_dns(
                1001,
                "192.168.1.10",
                "MacBook",
                "example.com",
                "A",
                "allowed",
                &["93.184.216.34"],
            ),
            make_dns(
                1002,
                "192.168.1.11",
                "iPhone",
                "ads.example.com",
                "AAAA",
                "blocked",
                &[],
            ),
        ];
        log.extend(items.clone());

        assert!(log.flush_tmp_if_due(2000, 10, false, false));
        let raw = fs::read_to_string(&tmp).unwrap();
        let mut expected = String::new();
        for item in &items {
            expected.push_str(&serde_json::to_string(item).unwrap());
            expected.push('\n');
        }
        assert_eq!(raw, expected);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&tmp).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o644);
        }

        // Verify no stray temp files remain after atomic rename.
        let entries: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["tmp-dns.jsonl".to_string()]);

        // Verify error path removes temp file and leaves existing target intact.
        let res = write_stream_atomic(&tmp, 0o644, |bw| {
            bw.write_all(b"partial-corrupt").unwrap();
            Err("injected failure".to_string())
        });
        assert!(res.is_err());
        assert_eq!(fs::read_to_string(&tmp).unwrap(), expected);
        let entries_after_err: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries_after_err, vec!["tmp-dns.jsonl".to_string()]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_gzip_flash_checkpoint_and_legacy_upgrade() {
        let dir = temp_dir("gz-upgrade");
        let tmp = dir.join("tmp-dns.jsonl");
        let flash = dir.join("dns-log.jsonl");
        let flash_gz = gz_path_for(&flash);
        assert_eq!(flash_gz, dir.join("dns-log.jsonl.gz"));

        // 1. Seed a legacy uncompressed flash checkpoint (no tmp, no .gz).
        let legacy_items = [
            make_dns(
                100,
                "192.168.1.10",
                "MacBook",
                "legacy1.example.com",
                "A",
                "allowed",
                &["93.184.216.34"],
            ),
            make_dns(
                200,
                "192.168.1.11",
                "iPhone",
                "legacy2.example.com",
                "AAAA",
                "blocked",
                &[],
            ),
        ];
        let mut legacy_raw = String::new();
        for item in &legacy_items {
            legacy_raw.push_str(&serde_json::to_string(item).unwrap());
            legacy_raw.push('\n');
        }
        fs::write(&flash, &legacy_raw).unwrap();
        assert!(flash.exists());
        assert!(!flash_gz.exists());

        // 2. Seamless hydration from legacy plain flash file.
        let mut log: PersistentRingLog<DnsLogEntry> =
            PersistentRingLog::open(tmp.clone(), flash.clone(), 200);
        assert_eq!(log.len(), 2);
        assert!(!log.is_dirty_flash());
        assert!(!log.checkpoint_flash_gz_if_due(1000, 900, false).unwrap());

        // 3. Push a new entry and checkpoint to gzip; interval guard respected.
        log.push(make_dns(
            300,
            "192.168.1.12",
            "NAS",
            "upgraded.example.com",
            "HTTPS",
            "allowed",
            &["1.1.1.1"],
        ));
        assert!(!log.checkpoint_flash_gz_if_due(500, 900, false).unwrap());
        assert!(log.checkpoint_flash_gz_if_due(1000, 900, false).unwrap());
        assert!(!log.is_dirty_flash());
        assert!(flash_gz.exists());
        assert!(
            !flash.exists(),
            "legacy uncompressed flash checkpoint should be removed after gz checkpoint"
        );
        assert!(log.disk_bytes() > 0);

        // Verify gzip magic header and 0o644 permissions.
        let gz_bytes = fs::read(&flash_gz).unwrap();
        assert!(gz_bytes.len() > 2);
        assert_eq!(&gz_bytes[..2], b"\x1f\x8b");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&flash_gz).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o644);
        }

        // 4. Push another entry, skip before interval, then force checkpoint.
        log.push(make_dns(
            400,
            "192.168.1.13",
            "TV",
            "forced.example.com",
            "A",
            "nxdomain",
            &[],
        ));
        assert!(!log.checkpoint_flash_gz_if_due(1500, 900, false).unwrap());
        assert!(log.checkpoint_flash_gz_if_due(1500, 900, true).unwrap());

        // 5. Simulate reboot (tmp wiped or empty) and re-hydrate transparently from .jsonl.gz.
        fs::remove_file(&tmp).unwrap();
        let reopened: PersistentRingLog<DnsLogEntry> =
            PersistentRingLog::open(tmp.clone(), flash.clone(), 200);
        assert_eq!(reopened.len(), 4);
        let ts_list: Vec<u64> = reopened.iter_newest_first().map(|e| e.ts).collect();
        assert_eq!(ts_list, vec![400, 300, 200, 100]);

        // Empty tmp file must fall back to non-empty .jsonl.gz.
        fs::write(&tmp, b"").unwrap();
        let mut reopened_empty_tmp: PersistentRingLog<DnsLogEntry> =
            PersistentRingLog::open(tmp.clone(), flash.clone(), 200);
        assert_eq!(reopened_empty_tmp.len(), 4);

        // Clear removes tmp and .jsonl.gz.
        reopened_empty_tmp.clear(false);
        assert!(!tmp.exists());
        assert!(!flash_gz.exists());
        assert_eq!(reopened_empty_tmp.disk_bytes(), 0);

        let _ = fs::remove_dir_all(&dir);
    }
}
