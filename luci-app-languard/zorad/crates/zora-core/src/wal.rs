//! Crash-safe append-only Delta WAL with dirty-only flushing, atomic compaction,
//! and torn-tail recovery.
//!
//! Layout inside `WalConfig::dir`:
//! - `snapshot.bin` — single `Checkpoint` frame written atomically via `snapshot.bin.tmp`
//! - `delta.wal`    — sequence of framed `IpDelta` and `DnsEntry` records appended on dirty flush
//!
//! Binary frame format (24-byte little-endian header + compact JSON payload):
//! - `0..4`   `magic: u32`       (`0x5A57_414C`, `"ZWAL"`)
//! - `4`      `version: u8`      (`1`)
//! - `5`      `kind: u8`         (`1 = IpDelta`, `2 = DnsEntry`, `3 = Checkpoint`)
//! - `6..8`   `flags: u16`       (`0`)
//! - `8..16`  `ts_sec: u64`      (Unix timestamp seconds)
//! - `16..20` `payload_len: u32` (capped at `MAX_FRAME_PAYLOAD`)
//! - `20..24` `crc32: u32`       (IEEE 802.3 CRC-32 over header bytes `4..20` || payload)
//! - `24..`   `payload`          (`payload_len` bytes of compact UTF-8 JSON)

use std::collections::HashMap;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tracing::{debug, info, warn};

/// Frame magic (`"ZWAL"` in big-endian ASCII, stored little-endian on disk).
pub const WAL_MAGIC: u32 = 0x5A57_414C;
/// Current on-disk frame format version.
pub const WAL_VERSION: u8 = 1;
/// Default `delta.wal` compaction threshold (256 KiB).
pub const WAL_COMPACT_BYTES: u64 = 256 * 1024;
/// Upper bound on a single frame payload during replay (1 MiB).
pub const MAX_FRAME_PAYLOAD: usize = 1024 * 1024;
/// Fixed binary header size in bytes.
pub const FRAME_HEADER_LEN: usize = 24;
/// Maximum number of DNS entries retained in `last_flushed_dns` and compacted `snapshot.bin`,
/// aligned with `zora-ebpf`'s `DEFAULT_DNS_CACHE_MAX`.
pub const WAL_DNS_CACHE_MAX: usize = 4096;
/// Replay batch allowance before trimming `dns_map` back to `WAL_DNS_CACHE_MAX`.
const WAL_REPLAY_DNS_EVICT_BATCH: usize = 256;

/// Frame kind: incremental per-IP byte/packet counter delta.
pub const FRAME_KIND_IP_DELTA: u8 = 1;
/// Frame kind: passive DNS IP->host mapping entry.
pub const FRAME_KIND_DNS_ENTRY: u8 = 2;
/// Frame kind: full compacted state checkpoint.
pub const FRAME_KIND_CHECKPOINT: u8 = 3;

const SNAPSHOT_FILE: &str = "snapshot.bin";
const SNAPSHOT_TMP_FILE: &str = "snapshot.bin.tmp";
const DELTA_WAL_FILE: &str = "delta.wal";
const DELTA_WAL_TMP_FILE: &str = "delta.wal.tmp";

// ---------------------------------------------------------------------------
// Pure-Rust IEEE 802.3 CRC-32 (polynomial 0xEDB88320)
// ---------------------------------------------------------------------------

const fn build_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut c = i as u32;
        let mut j = 0;
        while j < 8 {
            if c & 1 != 0 {
                c = 0xEDB8_8320 ^ (c >> 1);
            } else {
                c >>= 1;
            }
            j += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
}

static CRC32_TABLE: [u32; 256] = build_crc32_table();

fn crc32_update(mut state: u32, data: &[u8]) -> u32 {
    for &b in data {
        let idx = ((state ^ u32::from(b)) & 0xFF) as usize;
        state = CRC32_TABLE[idx] ^ (state >> 8);
    }
    state
}

/// Computes standard IEEE 802.3 CRC-32 checksum.
pub fn crc32(data: &[u8]) -> u32 {
    !crc32_update(!0u32, data)
}

fn frame_crc32(header_body: &[u8], payload: &[u8]) -> u32 {
    let state = crc32_update(!0u32, header_body);
    !crc32_update(state, payload)
}

// ---------------------------------------------------------------------------
// Public Samples, Records, Config, and Status Types
// ---------------------------------------------------------------------------

/// Decoupled input snapshot for a single kernel IP byte/packet counter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalIpSample {
    pub ip: String,
    pub family: u8,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_pkts: u64,
    pub tx_pkts: u64,
}

/// Decoupled input snapshot for a single passive DNS entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalDnsSample {
    pub ip: String,
    pub host: String,
    pub cnames: Vec<String>,
    pub ts: u64,
    pub ifindex: u32,
}

/// Durable IP counter delta (in `delta.wal`) or accumulated total (in `snapshot.bin`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IpDeltaRecord {
    pub ip: String,
    pub family: u8,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_pkts: u64,
    pub tx_pkts: u64,
}

/// Durable DNS entry record stored in WAL and snapshot frames.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnsWalRecord {
    pub ip: String,
    pub host: String,
    pub cnames: Vec<String>,
    pub ts: u64,
    pub ifindex: u32,
}

impl From<&WalDnsSample> for DnsWalRecord {
    fn from(s: &WalDnsSample) -> Self {
        Self {
            ip: s.ip.clone(),
            host: s.host.clone(),
            cnames: s.cnames.clone(),
            ts: s.ts,
            ifindex: s.ifindex,
        }
    }
}

/// Compacted state persisted inside `snapshot.bin`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointRecord {
    pub ip_totals: Vec<IpDeltaRecord>,
    pub dns_entries: Vec<DnsWalRecord>,
}

#[derive(Serialize)]
struct CheckpointRef<'a> {
    ip_totals: &'a [IpDeltaRecord],
    dns_entries: &'a [DnsWalRecord],
}

fn encode_checkpoint_payload(
    ip_totals: &[IpDeltaRecord],
    dns_entries: &[DnsWalRecord],
) -> io::Result<Vec<u8>> {
    serde_json::to_vec(&CheckpointRef {
        ip_totals,
        dns_entries,
    })
    .map_err(|e| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("encode Checkpoint: {e}"),
        )
    })
}

/// Parsed 24-byte WAL frame header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameHeader {
    pub magic: u32,
    pub version: u8,
    pub kind: u8,
    pub flags: u16,
    pub ts_sec: u64,
    pub payload_len: u32,
    pub crc32: u32,
}

/// Reason a binary WAL frame could not be decoded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameDecodeError {
    TruncatedHeader { available: usize },
    TruncatedPayload { expected: usize, available: usize },
    BadMagic(u32),
    UnsupportedVersion(u8),
    UnknownKind(u8),
    PayloadTooLarge(usize),
    CrcMismatch { expected: u32, actual: u32 },
}

impl fmt::Display for FrameDecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TruncatedHeader { available } => {
                write!(
                    f,
                    "truncated frame header ({available} < {FRAME_HEADER_LEN})"
                )
            }
            Self::TruncatedPayload {
                expected,
                available,
            } => {
                write!(f, "truncated frame payload ({available} < {expected})")
            }
            Self::BadMagic(m) => write!(f, "invalid frame magic 0x{m:08x}"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported frame version {v}"),
            Self::UnknownKind(k) => write!(f, "unknown frame kind {k}"),
            Self::PayloadTooLarge(n) => {
                write!(f, "frame payload too large ({n} > {MAX_FRAME_PAYLOAD})")
            }
            Self::CrcMismatch { expected, actual } => {
                write!(
                    f,
                    "frame CRC mismatch (expected 0x{expected:08x}, got 0x{actual:08x})"
                )
            }
        }
    }
}

impl std::error::Error for FrameDecodeError {}

/// Runtime configuration for [`WalStore`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalConfig {
    pub dir: PathBuf,
    pub flush_secs: u64,
    pub compact_bytes: u64,
}

impl Default for WalConfig {
    fn default() -> Self {
        Self {
            dir: PathBuf::from("/tmp/zora-v4-wal"),
            flush_secs: 120,
            compact_bytes: WAL_COMPACT_BYTES,
        }
    }
}

/// Read-only operational metrics for diagnostics and RPC status reporting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalStatus {
    pub enabled: bool,
    pub dir: String,
    pub wal_bytes: u64,
    pub pending_deltas: u64,
    pub last_flush_ts: u64,
    pub total_flushes: u64,
    pub total_compactions: u64,
    pub recovered_records: u64,
    pub truncated_tail_bytes: u64,
    pub last_error: Option<String>,
}

/// Recovered durable state produced by [`WalStore::open`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WalReplayResult {
    pub ip_totals: HashMap<String, IpDeltaRecord>,
    pub dns_entries: Vec<DnsWalRecord>,
    pub recovered_records: u64,
    pub truncated_tail_bytes: u64,
}

// ---------------------------------------------------------------------------
// Frame Encoding / Decoding
// ---------------------------------------------------------------------------

/// Encodes a single binary WAL frame with IEEE 802.3 CRC-32 protection.
pub fn encode_frame(kind: u8, ts_sec: u64, payload: &[u8]) -> io::Result<Vec<u8>> {
    if !matches!(
        kind,
        FRAME_KIND_IP_DELTA | FRAME_KIND_DNS_ENTRY | FRAME_KIND_CHECKPOINT
    ) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("invalid WAL frame kind {kind}"),
        ));
    }
    if payload.len() > MAX_FRAME_PAYLOAD {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "WAL frame payload length {} exceeds max {}",
                payload.len(),
                MAX_FRAME_PAYLOAD
            ),
        ));
    }
    let payload_len = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "WAL payload exceeds u32"))?;

    let mut out = Vec::with_capacity(FRAME_HEADER_LEN + payload.len());
    out.extend_from_slice(&WAL_MAGIC.to_le_bytes());
    out.push(WAL_VERSION);
    out.push(kind);
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&ts_sec.to_le_bytes());
    out.extend_from_slice(&payload_len.to_le_bytes());
    // CRC covers version || kind || flags || ts_sec || payload_len || payload.
    let crc = frame_crc32(&out[4..20], payload);
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(payload);
    Ok(out)
}

fn parse_header(raw: &[u8; FRAME_HEADER_LEN]) -> Result<FrameHeader, FrameDecodeError> {
    let magic = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
    if magic != WAL_MAGIC {
        return Err(FrameDecodeError::BadMagic(magic));
    }
    let version = raw[4];
    if version != WAL_VERSION {
        return Err(FrameDecodeError::UnsupportedVersion(version));
    }
    let kind = raw[5];
    if !matches!(
        kind,
        FRAME_KIND_IP_DELTA | FRAME_KIND_DNS_ENTRY | FRAME_KIND_CHECKPOINT
    ) {
        return Err(FrameDecodeError::UnknownKind(kind));
    }
    let flags = u16::from_le_bytes([raw[6], raw[7]]);
    let ts_sec = u64::from_le_bytes([
        raw[8], raw[9], raw[10], raw[11], raw[12], raw[13], raw[14], raw[15],
    ]);
    let payload_len = u32::from_le_bytes([raw[16], raw[17], raw[18], raw[19]]);
    if (payload_len as usize) > MAX_FRAME_PAYLOAD {
        return Err(FrameDecodeError::PayloadTooLarge(payload_len as usize));
    }
    let crc32 = u32::from_le_bytes([raw[20], raw[21], raw[22], raw[23]]);

    Ok(FrameHeader {
        magic,
        version,
        kind,
        flags,
        ts_sec,
        payload_len,
        crc32,
    })
}

/// Decodes and validates a single frame from the start of `buf`.
///
/// Returns `(header, payload_slice, total_bytes_consumed)` on success.
pub fn decode_frame(buf: &[u8]) -> Result<(FrameHeader, &[u8], usize), FrameDecodeError> {
    if buf.len() < FRAME_HEADER_LEN {
        return Err(FrameDecodeError::TruncatedHeader {
            available: buf.len(),
        });
    }
    let raw_hdr: &[u8; FRAME_HEADER_LEN] = buf[..FRAME_HEADER_LEN]
        .try_into()
        .expect("slice length verified above");
    let hdr = parse_header(raw_hdr)?;
    let plen = hdr.payload_len as usize;
    let total = FRAME_HEADER_LEN + plen;
    if buf.len() < total {
        return Err(FrameDecodeError::TruncatedPayload {
            expected: plen,
            available: buf.len() - FRAME_HEADER_LEN,
        });
    }
    let payload = &buf[FRAME_HEADER_LEN..total];
    let actual_crc = frame_crc32(&raw_hdr[4..20], payload);
    if actual_crc != hdr.crc32 {
        return Err(FrameDecodeError::CrcMismatch {
            expected: hdr.crc32,
            actual: actual_crc,
        });
    }
    Ok((hdr, payload, total))
}

// ---------------------------------------------------------------------------
// WalStore Implementation
// ---------------------------------------------------------------------------

struct WalInner {
    cfg: WalConfig,
    enabled: bool,
    read_only: bool,
    /// Durable accumulated totals across restarts and all flushed deltas.
    accumulated_ip_totals: HashMap<String, IpDeltaRecord>,
    /// Last flushed kernel counter snapshot (starts empty on fresh boot).
    last_flushed_kernel_ip: HashMap<String, WalIpSample>,
    /// Last flushed / recovered DNS records keyed by IP.
    last_flushed_dns: HashMap<String, DnsWalRecord>,
    wal_bytes: u64,
    pending_deltas: u64,
    last_flush_ts: u64,
    total_flushes: u64,
    total_compactions: u64,
    recovered_records: u64,
    truncated_tail_bytes: u64,
    last_error: Option<String>,
}

/// Thread-safe append-only Delta WAL backed by `snapshot.bin` + `delta.wal`.
pub struct WalStore {
    inner: Mutex<WalInner>,
}

impl WalStore {
    /// Opens or initializes the WAL directory, replays `snapshot.bin` and `delta.wal`,
    /// and safely truncates any torn or corrupt tail bytes from `delta.wal`.
    pub fn open(cfg: WalConfig) -> (Self, WalReplayResult) {
        Self::open_with_mode(cfg, false)
    }

    /// Passively opens an existing WAL directory in `--read-only` mode: never creates
    /// directories, never truncates torn tails, and makes all `flush_if_dirty` calls no-ops.
    pub fn open_read_only(cfg: WalConfig) -> (Self, WalReplayResult) {
        Self::open_with_mode(cfg, true)
    }

    fn open_with_mode(cfg: WalConfig, read_only: bool) -> (Self, WalReplayResult) {
        let mut ip_totals: HashMap<String, IpDeltaRecord> = HashMap::new();
        let mut dns_map: HashMap<String, DnsWalRecord> = HashMap::new();
        let mut recovered_records: u64 = 0;
        let mut truncated_tail_bytes: u64 = 0;
        let mut wal_bytes: u64 = 0;
        let mut last_error: Option<String> = None;
        let mut enabled = !read_only;

        let can_replay = if read_only {
            cfg.dir.is_dir()
        } else {
            match fs::create_dir_all(&cfg.dir) {
                Ok(()) => true,
                Err(err) => {
                    warn!(dir = %cfg.dir.display(), error = %err, "failed to create WAL directory");
                    last_error = Some(format!("create_dir_all failed: {err}"));
                    enabled = false;
                    false
                }
            }
        };

        if can_replay {
            let snap_path = cfg.dir.join(SNAPSHOT_FILE);
            if let Err(err) =
                replay_snapshot(&snap_path, &mut ip_totals, &mut dns_map, &mut recovered_records)
            {
                warn!(path = %snap_path.display(), error = %err, "ignoring unreadable or corrupt WAL snapshot");
                last_error = Some(format!("snapshot replay warning: {err}"));
            }
            evict_oldest_dns_entries(&mut dns_map, WAL_DNS_CACHE_MAX);

            let wal_path = cfg.dir.join(DELTA_WAL_FILE);
            match replay_delta_wal(
                &wal_path,
                &mut ip_totals,
                &mut dns_map,
                &mut recovered_records,
                !read_only,
            ) {
                Ok(stats) => {
                    wal_bytes = stats.valid_bytes;
                    truncated_tail_bytes = stats.truncated_tail_bytes;
                }
                Err(err) => {
                    warn!(path = %wal_path.display(), error = %err, "delta.wal replay failed");
                    last_error = Some(format!("delta.wal replay failed: {err}"));
                }
            }
        }

        let evicted_replay_dns = evict_oldest_dns_entries(&mut dns_map, WAL_DNS_CACHE_MAX);
        if evicted_replay_dns > 0 {
            debug!(
                evicted = evicted_replay_dns,
                cap = WAL_DNS_CACHE_MAX,
                "trimmed replayed WAL DNS cache to cap"
            );
        }

        let mut dns_entries: Vec<DnsWalRecord> = dns_map.values().cloned().collect();
        dns_entries.sort_by(|a, b| a.ip.cmp(&b.ip));

        let replay = WalReplayResult {
            ip_totals: ip_totals.clone(),
            dns_entries,
            recovered_records,
            truncated_tail_bytes,
        };

        let inner = WalInner {
            cfg,
            enabled,
            read_only,
            accumulated_ip_totals: ip_totals,
            // Kernel eBPF maps start at zero on fresh boot, so baseline starts empty.
            last_flushed_kernel_ip: HashMap::new(),
            // Seed from replayed DNS records so unchanged entries are not re-written.
            last_flushed_dns: dns_map,
            wal_bytes,
            pending_deltas: 0,
            last_flush_ts: 0,
            total_flushes: 0,
            total_compactions: 0,
            recovered_records,
            truncated_tail_bytes,
            last_error,
        };

        (
            Self {
                inner: Mutex::new(inner),
            },
            replay,
        )
    }

    /// Computes how many IP counters and DNS entries are dirty relative to the last
    /// flush, updating `status().pending_deltas` without performing any disk I/O.
    pub fn compute_pending_deltas(
        &self,
        kernel_ips: &[WalIpSample],
        dns_samples: &[WalDnsSample],
    ) -> u64 {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let dirty_ips = collect_dirty_ips(&inner.last_flushed_kernel_ip, kernel_ips).len() as u64;
        let dirty_dns = collect_dirty_dns(&inner.last_flushed_dns, dns_samples).len() as u64;
        let total = dirty_ips.saturating_add(dirty_dns);
        inner.pending_deltas = total;
        total
    }

    /// Flushes dirty IP deltas and DNS entries to `delta.wal`, compacting into
    /// `snapshot.bin` when `delta.wal` reaches `compact_bytes`.
    ///
    /// Returns `Ok(0)` immediately with zero filesystem operations when nothing is dirty.
    pub fn flush_if_dirty(
        &self,
        kernel_ips: &[WalIpSample],
        dns_samples: &[WalDnsSample],
        reason: &str,
    ) -> io::Result<usize> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.read_only {
            return Ok(0);
        }

        let dirty_ips = collect_dirty_ips(&inner.last_flushed_kernel_ip, kernel_ips);
        let dirty_dns = collect_dirty_dns(&inner.last_flushed_dns, dns_samples);
        let dirty_count = dirty_ips.len() + dirty_dns.len();

        if dirty_count == 0 {
            inner.pending_deltas = 0;
            return Ok(0);
        }

        if !inner.enabled {
            let err = io::Error::other("WAL store is disabled after initialization failure");
            inner.last_error = Some(err.to_string());
            return Err(err);
        }

        let now = now_unix_secs();
        let mut batch = Vec::with_capacity(dirty_count * 128);

        for (delta, _) in &dirty_ips {
            let payload = serde_json::to_vec(delta).map_err(|e| {
                io::Error::new(io::ErrorKind::InvalidData, format!("encode IpDelta: {e}"))
            })?;
            let frame = encode_frame(FRAME_KIND_IP_DELTA, now, &payload)?;
            batch.extend_from_slice(&frame);
        }

        for rec in &dirty_dns {
            let payload = serde_json::to_vec(rec).map_err(|e| {
                io::Error::new(io::ErrorKind::InvalidData, format!("encode DnsEntry: {e}"))
            })?;
            let frame = encode_frame(FRAME_KIND_DNS_ENTRY, now, &payload)?;
            batch.extend_from_slice(&frame);
        }

        let wal_path = inner.cfg.dir.join(DELTA_WAL_FILE);
        let new_wal_bytes = match append_wal_batch(&wal_path, &batch, inner.wal_bytes) {
            Ok(sz) => sz,
            Err(err) => {
                inner.last_error = Some(format!("delta.wal flush failed: {err}"));
                return Err(err);
            }
        };

        // Commit in-memory tracking only after data is synced on disk.
        for (delta, sample) in dirty_ips {
            merge_ip_delta(&mut inner.accumulated_ip_totals, &delta);
            inner
                .last_flushed_kernel_ip
                .insert(sample.ip.clone(), sample);
        }
        for rec in dirty_dns {
            inner.last_flushed_dns.insert(rec.ip.clone(), rec);
        }
        evict_oldest_dns_entries(&mut inner.last_flushed_dns, WAL_DNS_CACHE_MAX);

        inner.wal_bytes = new_wal_bytes;
        inner.last_flush_ts = now;
        inner.pending_deltas = 0;
        inner.total_flushes = inner.total_flushes.saturating_add(1);
        inner.last_error = None;

        debug!(
            reason,
            records = dirty_count,
            batch_bytes = batch.len(),
            wal_bytes = new_wal_bytes,
            "flushed dirty WAL deltas"
        );

        if inner.cfg.compact_bytes > 0 && inner.wal_bytes >= inner.cfg.compact_bytes {
            if let Err(err) = compact_locked(&mut inner, now) {
                warn!(error = %err, "WAL atomic compaction failed; retaining delta.wal");
                inner.last_error = Some(format!("compaction failed: {err}"));
            }
        }

        Ok(dirty_count)
    }

    /// Returns a snapshot of current WAL status and counters.
    pub fn status(&self) -> WalStatus {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        WalStatus {
            enabled: inner.enabled,
            dir: inner.cfg.dir.to_string_lossy().into_owned(),
            wal_bytes: inner.wal_bytes,
            pending_deltas: inner.pending_deltas,
            last_flush_ts: inner.last_flush_ts,
            total_flushes: inner.total_flushes,
            total_compactions: inner.total_compactions,
            recovered_records: inner.recovered_records,
            truncated_tail_bytes: inner.truncated_tail_bytes,
            last_error: inner.last_error.clone(),
        }
    }

    /// Returns accumulated durable IP totals across restarts and all flushed deltas.
    pub fn durable_ip_totals(&self) -> Vec<IpDeltaRecord> {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut totals: Vec<IpDeltaRecord> = inner.accumulated_ip_totals.values().cloned().collect();
        totals.sort_by(|a, b| a.ip.cmp(&b.ip));
        totals
    }
}

// ---------------------------------------------------------------------------
// Internal Helpers: Delta Computation, Replay, and Atomic Compaction
// ---------------------------------------------------------------------------

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn counter_delta(curr: u64, prev: u64) -> u64 {
    if curr >= prev {
        curr - prev
    } else {
        // Kernel map reset or counter wrap: treat current value as fresh delta.
        curr
    }
}

fn merge_ip_delta(map: &mut HashMap<String, IpDeltaRecord>, delta: &IpDeltaRecord) {
    if let Some(existing) = map.get_mut(&delta.ip) {
        if delta.family != 0 {
            existing.family = delta.family;
        }
        existing.rx_bytes = existing.rx_bytes.saturating_add(delta.rx_bytes);
        existing.tx_bytes = existing.tx_bytes.saturating_add(delta.tx_bytes);
        existing.rx_pkts = existing.rx_pkts.saturating_add(delta.rx_pkts);
        existing.tx_pkts = existing.tx_pkts.saturating_add(delta.tx_pkts);
    } else {
        map.insert(delta.ip.clone(), delta.clone());
    }
}

fn merge_dns_record(map: &mut HashMap<String, DnsWalRecord>, rec: DnsWalRecord) {
    match map.get(&rec.ip) {
        Some(prev) if rec.ts < prev.ts => {}
        _ => {
            map.insert(rec.ip.clone(), rec);
        }
    }
}

/// Evict the oldest DNS records (by `ts`, tie-broken by IP) until `map.len() <= max_entries`.
fn evict_oldest_dns_entries(map: &mut HashMap<String, DnsWalRecord>, max_entries: usize) -> usize {
    if map.len() <= max_entries {
        return 0;
    }
    if max_entries == 0 {
        let n = map.len();
        map.clear();
        return n;
    }
    let excess = map.len() - max_entries;
    let mut by_age: Vec<(u64, String)> = map.iter().map(|(k, v)| (v.ts, k.clone())).collect();
    by_age.select_nth_unstable_by(excess, |a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    for (_, key) in by_age.into_iter().take(excess) {
        map.remove(&key);
    }
    excess
}

fn collect_dirty_ips(
    last_flushed: &HashMap<String, WalIpSample>,
    kernel_ips: &[WalIpSample],
) -> Vec<(IpDeltaRecord, WalIpSample)> {
    // Deduplicate by IP within a single call, keeping the latest sample.
    let mut latest: HashMap<&str, &WalIpSample> = HashMap::with_capacity(kernel_ips.len());
    for sample in kernel_ips {
        latest.insert(sample.ip.as_str(), sample);
    }

    let mut dirty = Vec::new();
    for sample in latest.into_values() {
        let (rx_bytes, tx_bytes, rx_pkts, tx_pkts) = match last_flushed.get(&sample.ip) {
            Some(prev) => (
                counter_delta(sample.rx_bytes, prev.rx_bytes),
                counter_delta(sample.tx_bytes, prev.tx_bytes),
                counter_delta(sample.rx_pkts, prev.rx_pkts),
                counter_delta(sample.tx_pkts, prev.tx_pkts),
            ),
            None => (
                sample.rx_bytes,
                sample.tx_bytes,
                sample.rx_pkts,
                sample.tx_pkts,
            ),
        };

        if rx_bytes > 0 || tx_bytes > 0 || rx_pkts > 0 || tx_pkts > 0 {
            dirty.push((
                IpDeltaRecord {
                    ip: sample.ip.clone(),
                    family: sample.family,
                    rx_bytes,
                    tx_bytes,
                    rx_pkts,
                    tx_pkts,
                },
                sample.clone(),
            ));
        }
    }
    dirty.sort_by(|a, b| a.0.ip.cmp(&b.0.ip));
    dirty
}

fn collect_dirty_dns(
    last_flushed: &HashMap<String, DnsWalRecord>,
    dns_samples: &[WalDnsSample],
) -> Vec<DnsWalRecord> {
    // Deduplicate by IP within a single call, keeping the entry with newest ts.
    let mut latest: HashMap<&str, &WalDnsSample> = HashMap::with_capacity(dns_samples.len());
    for sample in dns_samples {
        match latest.get(sample.ip.as_str()) {
            Some(existing) if sample.ts < existing.ts => {}
            _ => {
                latest.insert(sample.ip.as_str(), sample);
            }
        }
    }

    let mut dirty = Vec::new();
    for sample in latest.into_values() {
        let is_dirty = match last_flushed.get(&sample.ip) {
            None => true,
            Some(prev) => {
                sample.ts > prev.ts
                    || (sample.ts == prev.ts
                        && (sample.host != prev.host
                            || sample.cnames != prev.cnames
                            || sample.ifindex != prev.ifindex))
            }
        };
        if is_dirty {
            dirty.push(DnsWalRecord::from(sample));
        }
    }
    dirty.sort_by(|a, b| a.ip.cmp(&b.ip));
    dirty
}

fn append_wal_batch(wal_path: &Path, batch: &[u8], fallback_base: u64) -> io::Result<u64> {
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(wal_path)?;
    file.write_all(batch)?;
    file.sync_data()?;
    Ok(file
        .metadata()
        .map(|m| m.len())
        .unwrap_or_else(|_| fallback_base.saturating_add(batch.len() as u64)))
}

fn replay_snapshot(
    path: &Path,
    ip_totals: &mut HashMap<String, IpDeltaRecord>,
    dns_map: &mut HashMap<String, DnsWalRecord>,
    recovered_records: &mut u64,
) -> io::Result<()> {
    let data = match fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    if data.is_empty() {
        return Ok(());
    }

    let (hdr, payload, consumed) = decode_frame(&data)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    if consumed != data.len() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "snapshot has unexpected trailing bytes ({} != {})",
                consumed,
                data.len()
            ),
        ));
    }
    if hdr.kind != FRAME_KIND_CHECKPOINT {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("unexpected snapshot frame kind {}", hdr.kind),
        ));
    }

    let ckpt: CheckpointRecord = serde_json::from_slice(payload).map_err(|e| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid checkpoint JSON: {e}"),
        )
    })?;

    for rec in ckpt.ip_totals {
        merge_ip_delta(ip_totals, &rec);
        *recovered_records = recovered_records.saturating_add(1);
    }
    for rec in ckpt.dns_entries {
        merge_dns_record(dns_map, rec);
        *recovered_records = recovered_records.saturating_add(1);
        if dns_map.len() > WAL_DNS_CACHE_MAX.saturating_add(WAL_REPLAY_DNS_EVICT_BATCH) {
            evict_oldest_dns_entries(dns_map, WAL_DNS_CACHE_MAX);
        }
    }
    evict_oldest_dns_entries(dns_map, WAL_DNS_CACHE_MAX);

    Ok(())
}

struct WalReplayStats {
    valid_bytes: u64,
    truncated_tail_bytes: u64,
}

fn replay_delta_wal(
    path: &Path,
    ip_totals: &mut HashMap<String, IpDeltaRecord>,
    dns_map: &mut HashMap<String, DnsWalRecord>,
    recovered_records: &mut u64,
    truncate_on_torn: bool,
) -> io::Result<WalReplayStats> {
    let mut open_opts = OpenOptions::new();
    open_opts.read(true);
    if truncate_on_torn {
        open_opts.write(true);
    }
    let mut file = match open_opts.open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(WalReplayStats {
                valid_bytes: 0,
                truncated_tail_bytes: 0,
            });
        }
        Err(e) => return Err(e),
    };

    let file_len = file.metadata()?.len();
    let mut offset: u64 = 0;
    let mut raw_hdr = [0u8; FRAME_HEADER_LEN];
    let mut payload_buf = Vec::new();
    let mut torn_reason: Option<String> = None;

    while offset < file_len {
        let remaining = file_len - offset;
        if remaining < FRAME_HEADER_LEN as u64 {
            torn_reason = Some(format!(
                "truncated header at tail ({remaining} < {FRAME_HEADER_LEN} bytes)"
            ));
            break;
        }

        if let Err(err) = file.read_exact(&mut raw_hdr) {
            torn_reason = Some(format!("header read error at offset {offset}: {err}"));
            break;
        }

        let hdr = match parse_header(&raw_hdr) {
            Ok(h) => h,
            Err(err) => {
                torn_reason = Some(format!("invalid header at offset {offset}: {err}"));
                break;
            }
        };

        let plen = hdr.payload_len as usize;
        let frame_total = (FRAME_HEADER_LEN as u64) + (plen as u64);
        if remaining < frame_total {
            torn_reason = Some(format!(
                "truncated payload at offset {offset} ({} < {plen} bytes)",
                remaining - FRAME_HEADER_LEN as u64
            ));
            break;
        }

        payload_buf.resize(plen, 0);
        if let Err(err) = file.read_exact(&mut payload_buf) {
            torn_reason = Some(format!("payload read error at offset {offset}: {err}"));
            break;
        }

        let actual_crc = frame_crc32(&raw_hdr[4..20], &payload_buf);
        if actual_crc != hdr.crc32 {
            torn_reason = Some(format!(
                "CRC mismatch at offset {offset} (expected 0x{:08x}, got 0x{actual_crc:08x})",
                hdr.crc32
            ));
            break;
        }

        match hdr.kind {
            FRAME_KIND_IP_DELTA => {
                match serde_json::from_slice::<IpDeltaRecord>(&payload_buf) {
                    Ok(rec) => {
                        merge_ip_delta(ip_totals, &rec);
                        *recovered_records = recovered_records.saturating_add(1);
                    }
                    Err(err) => {
                        torn_reason = Some(format!("corrupt IpDelta JSON at offset {offset}: {err}"));
                        break;
                    }
                }
            }
            FRAME_KIND_DNS_ENTRY => {
                match serde_json::from_slice::<DnsWalRecord>(&payload_buf) {
                    Ok(rec) => {
                        merge_dns_record(dns_map, rec);
                        *recovered_records = recovered_records.saturating_add(1);
                        if dns_map.len() > WAL_DNS_CACHE_MAX.saturating_add(WAL_REPLAY_DNS_EVICT_BATCH) {
                            evict_oldest_dns_entries(dns_map, WAL_DNS_CACHE_MAX);
                        }
                    }
                    Err(err) => {
                        torn_reason =
                            Some(format!("corrupt DnsEntry JSON at offset {offset}: {err}"));
                        break;
                    }
                }
            }
            FRAME_KIND_CHECKPOINT => {
                match serde_json::from_slice::<CheckpointRecord>(&payload_buf) {
                    Ok(ckpt) => {
                        ip_totals.clear();
                        dns_map.clear();
                        for rec in ckpt.ip_totals {
                            merge_ip_delta(ip_totals, &rec);
                            *recovered_records = recovered_records.saturating_add(1);
                        }
                        for rec in ckpt.dns_entries {
                            merge_dns_record(dns_map, rec);
                            *recovered_records = recovered_records.saturating_add(1);
                            if dns_map.len() > WAL_DNS_CACHE_MAX.saturating_add(WAL_REPLAY_DNS_EVICT_BATCH) {
                                evict_oldest_dns_entries(dns_map, WAL_DNS_CACHE_MAX);
                            }
                        }
                        evict_oldest_dns_entries(dns_map, WAL_DNS_CACHE_MAX);
                    }
                    Err(err) => {
                        torn_reason =
                            Some(format!("corrupt Checkpoint JSON at offset {offset}: {err}"));
                        break;
                    }
                }
            }
            other => {
                torn_reason = Some(format!("unknown frame kind {other} at offset {offset}"));
                break;
            }
        }

        offset = offset.saturating_add(frame_total);
    }

    evict_oldest_dns_entries(dns_map, WAL_DNS_CACHE_MAX);

    let mut truncated_tail_bytes = 0;
    if let Some(reason) = torn_reason {
        if truncate_on_torn {
            truncated_tail_bytes = file_len.saturating_sub(offset);
            file.set_len(offset)?;
            file.sync_data()?;
            warn!(
                path = %path.display(),
                valid_offset = offset,
                original_len = file_len,
                truncated_tail_bytes,
                reason = %reason,
                "truncated torn or corrupt WAL tail"
            );
        } else {
            debug!(
                path = %path.display(),
                valid_offset = offset,
                original_len = file_len,
                reason = %reason,
                "skipping WAL tail truncation in read-only mode"
            );
        }
    }

    Ok(WalReplayStats {
        valid_bytes: offset,
        truncated_tail_bytes,
    })
}

fn compact_locked(inner: &mut WalInner, now: u64) -> io::Result<()> {
    if inner.read_only {
        return Ok(());
    }
    let mut ip_totals: Vec<IpDeltaRecord> = inner.accumulated_ip_totals.values().cloned().collect();
    ip_totals.sort_by(|a, b| a.ip.cmp(&b.ip));

    evict_oldest_dns_entries(&mut inner.last_flushed_dns, WAL_DNS_CACHE_MAX);
    let mut dns_entries: Vec<DnsWalRecord> = inner.last_flushed_dns.values().cloned().collect();
    dns_entries.sort_by(|a, b| a.ip.cmp(&b.ip));

    // Ensure the checkpoint frame payload fits MAX_FRAME_PAYLOAD. Preserve IP totals unless
    // they alone exceed the limit; otherwise trim the oldest DNS entries first.
    let mut payload = encode_checkpoint_payload(&ip_totals, &dns_entries)?;
    if payload.len() > MAX_FRAME_PAYLOAD {
        let ip_only = encode_checkpoint_payload(&ip_totals, &[])?;
        if ip_only.len() > MAX_FRAME_PAYLOAD {
            let mut lo = 0usize;
            let mut hi = ip_totals.len();
            let mut best = 0usize;
            while lo <= hi {
                let mid = lo + (hi - lo) / 2;
                let candidate = encode_checkpoint_payload(&ip_totals[..mid], &[])?;
                if candidate.len() <= MAX_FRAME_PAYLOAD {
                    best = mid;
                    lo = mid + 1;
                } else if mid == 0 {
                    break;
                } else {
                    hi = mid - 1;
                }
            }
            ip_totals.truncate(best);
            let kept_ip_totals: HashMap<String, IpDeltaRecord> = ip_totals
                .iter()
                .cloned()
                .map(|rec| (rec.ip.clone(), rec))
                .collect();
            inner.accumulated_ip_totals = kept_ip_totals;
        }

        // Newest-first so the oldest DNS records are trimmed first.
        dns_entries.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| b.ip.cmp(&a.ip)));
        let mut lo = 0usize;
        let mut hi = dns_entries.len();
        let mut best = 0usize;
        while lo <= hi {
            let mid = lo + (hi - lo) / 2;
            let candidate = encode_checkpoint_payload(&ip_totals, &dns_entries[..mid])?;
            if candidate.len() <= MAX_FRAME_PAYLOAD {
                best = mid;
                lo = mid + 1;
            } else if mid == 0 {
                break;
            } else {
                hi = mid - 1;
            }
        }
        dns_entries.truncate(best);
        dns_entries.sort_by(|a, b| a.ip.cmp(&b.ip));
        let kept_dns: HashMap<String, DnsWalRecord> = dns_entries
            .iter()
            .cloned()
            .map(|rec| (rec.ip.clone(), rec))
            .collect();
        inner.last_flushed_dns = kept_dns;
        payload = encode_checkpoint_payload(&ip_totals, &dns_entries)?;
    }
    let frame = encode_frame(FRAME_KIND_CHECKPOINT, now, &payload)?;

    let snap_tmp = inner.cfg.dir.join(SNAPSHOT_TMP_FILE);
    let snap_final = inner.cfg.dir.join(SNAPSHOT_FILE);
    {
        let mut f = File::create(&snap_tmp)?;
        f.write_all(&frame)?;
        f.sync_all()?;
    }
    fs::rename(snap_tmp, snap_final)?;
    sync_dir(&inner.cfg.dir)?;

    let wal_tmp = inner.cfg.dir.join(DELTA_WAL_TMP_FILE);
    let wal_final = inner.cfg.dir.join(DELTA_WAL_FILE);
    {
        let f = File::create(&wal_tmp)?;
        f.sync_all()?;
    }
    fs::rename(wal_tmp, wal_final)?;
    sync_dir(&inner.cfg.dir)?;

    let prev_wal_bytes = inner.wal_bytes;
    inner.wal_bytes = 0;
    inner.total_compactions = inner.total_compactions.saturating_add(1);

    info!(
        dir = %inner.cfg.dir.display(),
        prev_wal_bytes,
        snapshot_bytes = frame.len(),
        compactions = inner.total_compactions,
        "compacted delta.wal into atomic snapshot.bin"
    );
    Ok(())
}

#[cfg(unix)]
fn sync_dir(dir: &Path) -> io::Result<()> {
    let d = File::open(dir)?;
    d.sync_all()
}

#[cfg(not(unix))]
fn sync_dir(_dir: &Path) -> io::Result<()> {
    Ok(())
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempWalDir(PathBuf);

    impl TempWalDir {
        fn new(label: &str) -> Self {
            let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let pid = std::process::id();
            let dir = std::env::temp_dir().join(format!("zora-wal-test-{label}-{pid}-{seq}"));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("create temp wal dir");
            Self(dir)
        }

        fn path(&self) -> PathBuf {
            self.0.clone()
        }
    }

    impl Drop for TempWalDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample_ip(ip: &str, rx: u64, tx: u64, rx_p: u64, tx_p: u64) -> WalIpSample {
        WalIpSample {
            ip: ip.to_string(),
            family: 4,
            rx_bytes: rx,
            tx_bytes: tx,
            rx_pkts: rx_p,
            tx_pkts: tx_p,
        }
    }

    fn sample_dns(ip: &str, host: &str, ts: u64) -> WalDnsSample {
        WalDnsSample {
            ip: ip.to_string(),
            host: host.to_string(),
            cnames: vec!["edge.example.net".to_string()],
            ts,
            ifindex: 3,
        }
    }

    #[test]
    fn crc32_standard_vector_and_frame_roundtrip() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<WalStore>();

        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0x0000_0000);

        let rec = IpDeltaRecord {
            ip: "192.168.1.42".to_string(),
            family: 4,
            rx_bytes: 12_345,
            tx_bytes: 67_890,
            rx_pkts: 100,
            tx_pkts: 200,
        };
        let payload = serde_json::to_vec(&rec).expect("serialize");
        let encoded = encode_frame(FRAME_KIND_IP_DELTA, 1_700_000_000, &payload).expect("encode");

        let (hdr, decoded_payload, consumed) = decode_frame(&encoded).expect("decode");
        assert_eq!(consumed, encoded.len());
        assert_eq!(hdr.magic, WAL_MAGIC);
        assert_eq!(hdr.version, WAL_VERSION);
        assert_eq!(hdr.kind, FRAME_KIND_IP_DELTA);
        assert_eq!(hdr.flags, 0);
        assert_eq!(hdr.ts_sec, 1_700_000_000);
        assert_eq!(hdr.payload_len as usize, payload.len());
        assert_eq!(decoded_payload, payload.as_slice());

        let parsed: IpDeltaRecord = serde_json::from_slice(decoded_payload).expect("deserialize");
        assert_eq!(parsed, rec);

        // Flip a payload bit and confirm CRC rejects it.
        let mut corrupted = encoded;
        let last = corrupted.len() - 1;
        corrupted[last] ^= 0x01;
        assert!(matches!(
            decode_frame(&corrupted),
            Err(FrameDecodeError::CrcMismatch { .. })
        ));
    }

    #[test]
    fn dirty_only_flush_writes_zero_bytes_when_unchanged() {
        let tmp = TempWalDir::new("dirty-only");
        let cfg = WalConfig {
            dir: tmp.path(),
            flush_secs: 120,
            compact_bytes: WAL_COMPACT_BYTES,
        };
        let (store, replay) = WalStore::open(cfg);
        assert_eq!(replay.recovered_records, 0);

        let ips = [sample_ip("10.0.0.2", 1024, 512, 10, 5)];
        let dns = [sample_dns("1.1.1.1", "one.one.one.one", 100)];

        assert_eq!(store.compute_pending_deltas(&ips, &dns), 2);
        assert_eq!(store.status().pending_deltas, 2);

        // First flush writes both records.
        let written = store.flush_if_dirty(&ips, &dns, "test-first").expect("flush 1");
        assert_eq!(written, 2);
        let wal_path = tmp.path().join(DELTA_WAL_FILE);
        let size_after_first = fs::metadata(&wal_path).expect("wal exists").len();
        assert!(size_after_first > 0);
        let st1 = store.status();
        assert_eq!(st1.total_flushes, 1);
        assert_eq!(st1.pending_deltas, 0);
        assert_eq!(st1.wal_bytes, size_after_first);

        // Second flush with identical inputs must do zero disk writes.
        assert_eq!(store.compute_pending_deltas(&ips, &dns), 0);
        let written2 = store
            .flush_if_dirty(&ips, &dns, "test-noop")
            .expect("flush 2");
        assert_eq!(written2, 0);
        let size_after_second = fs::metadata(wal_path).expect("wal exists").len();
        assert_eq!(size_after_second, size_after_first);
        assert_eq!(store.status().total_flushes, 1);

        // Counter wrap / eBPF reload (curr < prev) treats curr as a fresh delta.
        let wrapped_ips = [sample_ip("10.0.0.2", 300, 100, 3, 1)];
        let written3 = store
            .flush_if_dirty(&wrapped_ips, &dns, "test-wrap")
            .expect("flush 3");
        assert_eq!(written3, 1);
        let totals = store.durable_ip_totals();
        assert_eq!(totals.len(), 1);
        assert_eq!(totals[0].rx_bytes, 1324);
        assert_eq!(totals[0].tx_bytes, 612);
    }

    #[test]
    fn restart_replay_recovers_ip_totals_and_dns_without_rewriting_unchanged_dns() {
        let tmp = TempWalDir::new("restart-replay");
        let cfg = WalConfig {
            dir: tmp.path(),
            flush_secs: 120,
            compact_bytes: WAL_COMPACT_BYTES,
        };

        {
            let (store, _) = WalStore::open(cfg.clone());
            let ips1 = [
                sample_ip("192.168.1.10", 500, 250, 5, 2),
                sample_ip("192.168.1.20", 1000, 2000, 10, 20),
            ];
            let dns1 = [sample_dns("8.8.8.8", "dns.google", 500)];
            assert_eq!(store.flush_if_dirty(&ips1, &dns1, "f1").expect("f1"), 3);

            // Second flush adds incremental delta for .10 and newer ts for DNS.
            let ips2 = [
                sample_ip("192.168.1.10", 900, 450, 9, 4),
                sample_ip("192.168.1.20", 1000, 2000, 10, 20),
            ];
            let dns2 = [sample_dns("8.8.8.8", "dns.google", 600)];
            assert_eq!(store.flush_if_dirty(&ips2, &dns2, "f2").expect("f2"), 2);
        }

        // Reopen simulates daemon restart: kernel maps start at 0, durable totals preserved.
        let (store, replay) = WalStore::open(cfg);
        assert_eq!(replay.truncated_tail_bytes, 0);
        assert_eq!(replay.recovered_records, 5);
        assert_eq!(replay.ip_totals.len(), 2);
        let ip10 = replay.ip_totals.get("192.168.1.10").expect("ip10");
        assert_eq!(ip10.rx_bytes, 900);
        assert_eq!(ip10.tx_bytes, 450);
        assert_eq!(ip10.rx_pkts, 9);
        assert_eq!(ip10.tx_pkts, 4);
        let ip20 = replay.ip_totals.get("192.168.1.20").expect("ip20");
        assert_eq!(ip20.rx_bytes, 1000);
        assert_eq!(ip20.tx_bytes, 2000);

        assert_eq!(replay.dns_entries.len(), 1);
        assert_eq!(replay.dns_entries[0].host, "dns.google");
        assert_eq!(replay.dns_entries[0].ts, 600);

        // Unchanged replayed DNS entry must not trigger a flush after restart.
        let unchanged_dns = [sample_dns("8.8.8.8", "dns.google", 600)];
        assert_eq!(store.compute_pending_deltas(&[], &unchanged_dns), 0);
        assert_eq!(
            store
                .flush_if_dirty(&[], &unchanged_dns, "post-restart")
                .expect("post-restart"),
            0
        );

        // Fresh post-restart kernel traffic accumulates on top of replayed durable baseline.
        let fresh_ips = [sample_ip("192.168.1.10", 100, 50, 1, 1)];
        assert_eq!(
            store
                .flush_if_dirty(&fresh_ips, &unchanged_dns, "post-restart-traffic")
                .expect("post-restart-traffic"),
            1
        );
        let totals = store.durable_ip_totals();
        let merged_ip10 = totals.iter().find(|r| r.ip == "192.168.1.10").expect("ip10");
        assert_eq!(merged_ip10.rx_bytes, 1000);
        assert_eq!(merged_ip10.tx_bytes, 500);
    }

    #[test]
    fn torn_tail_recovery_truncates_corrupt_suffix_and_allows_clean_appends() {
        let tmp = TempWalDir::new("torn-tail");
        let cfg = WalConfig {
            dir: tmp.path(),
            flush_secs: 120,
            compact_bytes: WAL_COMPACT_BYTES,
        };
        let wal_path = tmp.path().join(DELTA_WAL_FILE);

        {
            let (store, _) = WalStore::open(cfg.clone());
            let ips = [sample_ip("192.168.1.50", 2048, 1024, 20, 10)];
            assert_eq!(store.flush_if_dirty(&ips, &[], "valid").expect("valid"), 1);
        }

        let valid_len = fs::metadata(&wal_path).expect("wal meta").len();

        // Append simulated torn frame (valid magic prefix + truncated header bytes).
        let garbage = b"\x4c\x41\x57\x5a\x01\x01\x00\x00\x99\x88\x77\x66\x55\x44\x33";
        {
            let mut f = OpenOptions::new().append(true).open(&wal_path).expect("open");
            f.write_all(garbage).expect("write garbage");
            f.sync_data().expect("sync");
        }
        assert_eq!(
            fs::metadata(&wal_path).expect("meta").len(),
            valid_len + garbage.len() as u64
        );

        // Reopen recovers the valid prefix and cleanly truncates the torn tail.
        let (store, replay) = WalStore::open(cfg.clone());
        assert_eq!(replay.truncated_tail_bytes, garbage.len() as u64);
        assert_eq!(replay.recovered_records, 1);
        assert_eq!(replay.ip_totals["192.168.1.50"].rx_bytes, 2048);
        assert_eq!(fs::metadata(&wal_path).expect("meta").len(), valid_len);
        assert_eq!(store.status().truncated_tail_bytes, garbage.len() as u64);

        // Subsequent flush appends cleanly, then corrupt the tail with a bad-CRC full frame.
        let more_ips = [sample_ip("192.168.1.50", 512, 256, 5, 2)];
        assert_eq!(
            store
                .flush_if_dirty(&more_ips, &[], "after-recovery")
                .expect("append"),
            1
        );
        drop(store);

        let good_len_2 = fs::metadata(&wal_path).expect("meta 2").len();
        let mut bad_frame = encode_frame(FRAME_KIND_IP_DELTA, 1_700_000_001, b"{}").expect("frame");
        let last = bad_frame.len() - 1;
        bad_frame[last] ^= 0xFF;
        {
            let mut f = OpenOptions::new().append(true).open(&wal_path).expect("open");
            f.write_all(&bad_frame).expect("write bad frame");
            f.sync_data().expect("sync");
        }

        let (_store2, replay2) = WalStore::open(cfg);
        assert_eq!(replay2.truncated_tail_bytes, bad_frame.len() as u64);
        assert_eq!(fs::metadata(wal_path).expect("meta 3").len(), good_len_2);
        assert_eq!(replay2.ip_totals["192.168.1.50"].rx_bytes, 2560);
        assert_eq!(replay2.ip_totals["192.168.1.50"].tx_bytes, 1280);
    }

    #[test]
    fn atomic_compaction_creates_snapshot_resets_wal_and_replays_100_percent() {
        let tmp = TempWalDir::new("compact");
        let cfg = WalConfig {
            dir: tmp.path(),
            flush_secs: 120,
            compact_bytes: 256,
        };

        let snap_path = tmp.path().join(SNAPSHOT_FILE);
        let wal_path = tmp.path().join(DELTA_WAL_FILE);

        {
            let (store, _) = WalStore::open(cfg.clone());
            let ips = [
                sample_ip("192.168.1.101", 10_000, 20_000, 100, 200),
                sample_ip("192.168.1.102", 30_000, 40_000, 300, 400),
                sample_ip("192.168.1.103", 50_000, 60_000, 500, 600),
            ];
            let dns = [
                sample_dns("9.9.9.9", "dns.quad9.net", 1_000),
                sample_dns("1.0.0.1", "cloudflare-dns.com", 1_001),
            ];
            let n = store.flush_if_dirty(&ips, &dns, "exceed-compact").expect("flush");
            assert_eq!(n, 5);

            let st = store.status();
            assert!(st.total_compactions >= 1);
            assert_eq!(st.wal_bytes, 0);
            assert!(snap_path.exists());
            assert!(fs::metadata(snap_path).expect("snap meta").len() > 0);
            assert_eq!(fs::metadata(wal_path).expect("wal meta").len(), 0);

            // Append one more post-compaction delta so replay exercises snapshot + delta.wal together.
            let ips2 = [sample_ip("192.168.1.101", 12_500, 21_000, 125, 210)];
            assert_eq!(
                store
                    .flush_if_dirty(&ips2, &dns, "post-compact-delta")
                    .expect("flush 2"),
                1
            );
        }

        let (_store, replay) = WalStore::open(cfg);
        assert_eq!(replay.truncated_tail_bytes, 0);
        assert_eq!(replay.ip_totals.len(), 3);
        assert_eq!(replay.ip_totals["192.168.1.101"].rx_bytes, 12_500);
        assert_eq!(replay.ip_totals["192.168.1.101"].tx_bytes, 21_000);
        assert_eq!(replay.ip_totals["192.168.1.102"].rx_bytes, 30_000);
        assert_eq!(replay.ip_totals["192.168.1.103"].rx_bytes, 50_000);
        assert_eq!(replay.dns_entries.len(), 2);
        assert_eq!(replay.dns_entries[0].ip, "1.0.0.1");
        assert_eq!(replay.dns_entries[1].ip, "9.9.9.9");
    }

    #[test]
    fn dns_cache_enforces_4096_cap_evicting_oldest_ts_and_bounds_compact_snapshot() {
        let tmp = TempWalDir::new("dns-cap-4096");
        let cfg = WalConfig {
            dir: tmp.path(),
            flush_secs: 120,
            compact_bytes: 256,
        };

        let total = WAL_DNS_CACHE_MAX + 104; // 4200 unique IPs
        let samples: Vec<WalDnsSample> = (1..=total)
            .map(|i| {
                let a = (i / 256) % 256;
                let b = i % 256;
                sample_dns(
                    &format!("10.20.{a}.{b}"),
                    &format!("host-{i}.example.net"),
                    10_000 + i as u64,
                )
            })
            .collect();

        {
            let (store, _) = WalStore::open(cfg.clone());
            let written = store.flush_if_dirty(&[], &samples, "dns-cap-test").expect("flush");
            assert_eq!(written, total);
            let st = store.status();
            assert!(st.total_compactions >= 1, "expected compaction into snapshot.bin");
            let inner = store.inner.lock().unwrap();
            assert_eq!(inner.last_flushed_dns.len(), WAL_DNS_CACHE_MAX);
            assert!(!inner.last_flushed_dns.contains_key("10.20.0.1"));
            assert!(!inner.last_flushed_dns.contains_key("10.20.0.104"));
            assert!(inner.last_flushed_dns.contains_key("10.20.0.105"));
        }

        // Reopen from compacted snapshot.bin and verify strict 4096 cap & oldest-ts eviction.
        let (_store2, replay) = WalStore::open(cfg);
        assert_eq!(replay.dns_entries.len(), WAL_DNS_CACHE_MAX);
        let min_ts = replay.dns_entries.iter().map(|r| r.ts).min().unwrap();
        let max_ts = replay.dns_entries.iter().map(|r| r.ts).max().unwrap();
        assert_eq!(min_ts, 10_105);
        assert_eq!(max_ts, 10_000 + total as u64);
    }

    #[test]
    fn open_read_only_never_creates_dir_truncates_tail_or_writes() {
        // 1. Missing directory must not be created.
        let tmp = TempWalDir::new("ro-wal");
        let missing_dir = tmp.path().join("does-not-exist");
        let cfg_missing = WalConfig {
            dir: missing_dir.clone(),
            flush_secs: 120,
            compact_bytes: WAL_COMPACT_BYTES,
        };
        let (ro_empty, replay_empty) = WalStore::open_read_only(cfg_missing);
        assert!(!missing_dir.exists(), "open_read_only must never create wal dir");
        assert!(!ro_empty.status().enabled);
        assert_eq!(replay_empty.recovered_records, 0);
        let ips = [sample_ip("10.0.0.9", 500, 250, 5, 2)];
        assert_eq!(ro_empty.flush_if_dirty(&ips, &[], "ro-noop").unwrap(), 0);
        assert!(!missing_dir.exists());

        // 2. Existing WAL with torn tail is replayed without truncating or mutating bytes.
        let cfg = WalConfig {
            dir: tmp.path(),
            flush_secs: 120,
            compact_bytes: WAL_COMPACT_BYTES,
        };
        {
            let (rw, _) = WalStore::open(cfg.clone());
            assert_eq!(rw.flush_if_dirty(&ips, &[], "seed").unwrap(), 1);
        }
        let wal_path = tmp.path().join(DELTA_WAL_FILE);
        let garbage = b"\x4c\x41\x57\x5a\x01\x01\x00\x00";
        {
            let mut f = OpenOptions::new().append(true).open(&wal_path).unwrap();
            f.write_all(garbage).unwrap();
        }
        let raw_before = fs::read(&wal_path).unwrap();
        let (ro, replay) = WalStore::open_read_only(cfg);
        assert!(!ro.status().enabled);
        assert_eq!(replay.recovered_records, 1);
        assert_eq!(replay.truncated_tail_bytes, 0);
        assert_eq!(replay.ip_totals["10.0.0.9"].rx_bytes, 500);
        assert_eq!(
            fs::read(&wal_path).unwrap(),
            raw_before,
            "open_read_only must never truncate or modify delta.wal"
        );
        let ips2 = [sample_ip("10.0.0.10", 999, 888, 9, 8)];
        assert_eq!(ro.flush_if_dirty(&ips2, &[], "ro-noop-2").unwrap(), 0);
        assert_eq!(fs::read(&wal_path).unwrap(), raw_before);
    }
}
