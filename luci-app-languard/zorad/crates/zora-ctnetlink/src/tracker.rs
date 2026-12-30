//! Delta and conservation engine for conntrack observations.
//!
//! The tracker keys entries by `(ct_id, tuple_orig)`, keeps reusable buffers,
//! uses `std::time::Instant` for staleness/rates (immune to NTP wall-clock
//! jumps), and handles counter resets/CT ID reuse and full-dump pruning.
//!
//! ## Caller ordering & CTA_ID caveats
//! - Prefer applying one complete, non-interrupted initial dump before processing
//!   events, so event-only startup cannot transiently count pre-existing flows as
//!   new transfers. Never feed a `DumpResult` with `enobufs`, `dump_intr`, or
//!   `done == false` into `apply_dump`; retry the dump first.
//! - Process observations in kernel/monotonic order. NEW/UPDATE events on an
//!   existing key are idempotent deltas; DESTROY removes the tracked key after
//!   accounting any final counter delta. A partial event with
//!   `counters_orig`/`counters_reply == None` preserves the previous counters
//!   (zero delta, no false counter reset).
//! - `CTA_ID == 0` (or kernel-assigned IDs that are reused after conntrack table
//!   churn) is tolerated because keys include `(ct_id, tuple_orig)`: same ID on a
//!   different tuple is a distinct flow. Callers should not assume CTA_ID alone
//!   is globally unique over time; DESTROY + NEW on the same key is treated as a
//!   new baseline after removal.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::proto::{CtCounters, CtEntry, CtEventKind, CtTuple};

/// Stable identity for a tracked conntrack entry: `(ct_id, orig tuple)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FlowKey {
    pub ct_id: u32,
    pub tuple_orig: CtTuple,
}

impl FlowKey {
    pub fn from_entry(entry: &CtEntry) -> Self {
        Self {
            ct_id: entry.id,
            tuple_orig: entry.tuple_orig,
        }
    }
}

#[derive(Debug, Clone)]
struct TrackedEntry {
    counters_orig: CtCounters,
    counters_reply: CtCounters,
    tuple_reply: Option<CtTuple>,
    mark: u32,
    status: u32,
    timeout: u32,
    tcp_state: Option<u8>,
    first_seen: Instant,
    last_seen: Instant,
    last_dump_generation: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlowDelta {
    pub key: FlowKey,
    pub ct_id: u32,
    pub tuple_orig: CtTuple,
    pub tuple_reply: Option<CtTuple>,
    pub mark: u32,
    pub event: CtEventKind,
    pub delta_packets: u64,
    pub delta_bytes: u64,
    /// True when the counter decreased (reset/CT reuse) and delta was taken from zero.
    pub counter_reset: bool,
    pub observed_at: Instant,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TrackerBufferStats {
    pub active_entries: usize,
    pub entries_capacity: usize,
    pub deltas_capacity: usize,
    pub removed_capacity: usize,
}

/// Batch view backed by the tracker's reusable buffers. Valid until the next
/// mutable tracker call.
#[derive(Debug)]
pub struct TrackerBatch<'a> {
    pub deltas: &'a [FlowDelta],
    pub removed: &'a [FlowKey],
    pub active_entries: usize,
}

impl TrackerBatch<'_> {
    pub fn delta_bytes_sum(&self) -> u64 {
        self.deltas
            .iter()
            .fold(0u64, |acc, d| acc.saturating_add(d.delta_bytes))
    }

    pub fn delta_packets_sum(&self) -> u64 {
        self.deltas
            .iter()
            .fold(0u64, |acc, d| acc.saturating_add(d.delta_packets))
    }
}

#[derive(Debug, Default)]
pub struct Tracker {
    entries: HashMap<FlowKey, TrackedEntry>,
    deltas: Vec<FlowDelta>,
    removed: Vec<FlowKey>,
    dump_generation: u64,
}

impl Tracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn buffer_stats(&self) -> TrackerBufferStats {
        TrackerBufferStats {
            active_entries: self.entries.len(),
            entries_capacity: self.entries.capacity(),
            deltas_capacity: self.deltas.capacity(),
            removed_capacity: self.removed.capacity(),
        }
    }

    pub fn active_entries(&self) -> usize {
        self.entries.len()
    }

    pub fn active_keys(&self) -> impl Iterator<Item = FlowKey> + '_ {
        self.entries.keys().copied()
    }

    pub fn last_deltas(&self) -> &[FlowDelta] {
        &self.deltas
    }

    pub fn last_removed(&self) -> &[FlowKey] {
        &self.removed
    }

    pub fn entry_age(&self, key: &FlowKey, now: Instant) -> Option<Duration> {
        self.entries
            .get(key)
            .map(|entry| now.saturating_duration_since(entry.last_seen))
    }

    pub fn entry_first_seen(&self, key: &FlowKey) -> Option<Instant> {
        self.entries.get(key).map(|e| e.first_seen)
    }

    pub fn entry_last_seen(&self, key: &FlowKey) -> Option<Instant> {
        self.entries.get(key).map(|e| e.last_seen)
    }

    pub fn entry_counters(&self, key: &FlowKey) -> Option<CtCounters> {
        self.entries.get(key).map(|e| e.counters_orig)
    }

    pub fn entry_reply_counters(&self, key: &FlowKey) -> Option<CtCounters> {
        self.entries.get(key).map(|e| e.counters_reply)
    }

    /// Clear active entries and retained buffers (capacities remain allocated).
    pub fn clear(&mut self) {
        self.entries.clear();
        self.deltas.clear();
        self.removed.clear();
        self.dump_generation = 0;
    }

    /// Reconcile against a full conntrack dump: apply new/updated counters and
    /// prune entries absent from the dump. No extra delta is emitted for pruned
    /// entries (their last observed bytes were already accounted for).
    pub fn apply_dump(&mut self, entries: &[CtEntry], now: Instant) -> TrackerBatch<'_> {
        self.apply_dump_with_filter(entries, now, |_| true)
    }

    pub fn apply_dump_with_filter<F: Fn(&CtEntry) -> bool>(
        &mut self,
        entries: &[CtEntry],
        now: Instant,
        filter: F,
    ) -> TrackerBatch<'_> {
        self.deltas.clear();
        self.removed.clear();
        self.dump_generation = self.dump_generation.wrapping_add(1);
        let generation = self.dump_generation;
        for entry in entries {
            if !filter(entry) {
                continue;
            }
            let key = FlowKey::from_entry(entry);
            self.apply_upsert(entry, key, now, Some(generation));
        }
        // Any previously tracked key absent from this filtered full dump is pruned.
        let removed = &mut self.removed;
        self.entries.retain(|key, entry| {
            if entry.last_dump_generation == generation {
                true
            } else {
                removed.push(*key);
                false
            }
        });
        TrackerBatch {
            deltas: &self.deltas,
            removed: &self.removed,
            active_entries: self.entries.len(),
        }
    }

    /// Apply one NFCT new/update/destroy event. New/Update events infer actual
    /// event kind from whether the key already exists; Destroy removes the entry
    /// after accounting any final counter delta (zero when already up to date).
    pub fn apply_event(
        &mut self,
        event: CtEventKind,
        entry: Option<&CtEntry>,
        now: Instant,
    ) -> crate::Result<TrackerBatch<'_>> {
        self.apply_event_with_filter(event, entry, now, |_| true)
    }

    pub fn apply_event_with_filter<F: Fn(&CtEntry) -> bool>(
        &mut self,
        event: CtEventKind,
        entry: Option<&CtEntry>,
        now: Instant,
        filter: F,
    ) -> crate::Result<TrackerBatch<'_>> {
        self.deltas.clear();
        self.removed.clear();
        let Some(entry) = entry else {
            return Err(crate::Error::InvalidMessage(
                "conntrack event missing entry payload",
            ));
        };
        let key = FlowKey::from_entry(entry);
        match event {
            CtEventKind::New | CtEventKind::Update => {
                if filter(entry) {
                    self.apply_upsert(entry, key, now, None);
                }
            }
            CtEventKind::Destroy => {
                if let Some(prev) = self.entries.remove(&key) {
                    let (op, ob, o_reset) = match entry.counters_orig {
                        Some(cur) => counter_diff(prev.counters_orig, cur),
                        None => (0, 0, false),
                    };
                    let (rp, rb, r_reset) = match entry.counters_reply {
                        Some(cur) => counter_diff(prev.counters_reply, cur),
                        None => (0, 0, false),
                    };
                    let delta_packets = op.saturating_add(rp);
                    let delta_bytes = ob.saturating_add(rb);
                    let reset = o_reset || r_reset;
                    self.deltas.push(FlowDelta {
                        key,
                        ct_id: key.ct_id,
                        tuple_orig: entry.tuple_orig,
                        tuple_reply: entry.tuple_reply,
                        mark: entry.mark,
                        event: CtEventKind::Destroy,
                        delta_packets,
                        delta_bytes,
                        counter_reset: reset,
                        observed_at: now,
                    });
                    self.removed.push(key);
                }
            }
        }
        Ok(TrackerBatch {
            deltas: &self.deltas,
            removed: &self.removed,
            active_entries: self.entries.len(),
        })
    }

    fn apply_upsert(
        &mut self,
        entry: &CtEntry,
        key: FlowKey,
        now: Instant,
        dump_generation: Option<u64>,
    ) {
        if let Some(prev) = self.entries.get_mut(&key) {
            let (op, ob, o_reset) = match entry.counters_orig {
                Some(cur) => {
                    let d = counter_diff(prev.counters_orig, cur);
                    prev.counters_orig = cur;
                    d
                }
                None => (0, 0, false),
            };
            let (rp, rb, r_reset) = match entry.counters_reply {
                Some(cur) => {
                    let d = counter_diff(prev.counters_reply, cur);
                    prev.counters_reply = cur;
                    d
                }
                None => (0, 0, false),
            };
            let delta_packets = op.saturating_add(rp);
            let delta_bytes = ob.saturating_add(rb);
            let reset = o_reset || r_reset;
            prev.tuple_reply = entry.tuple_reply;
            prev.mark = entry.mark;
            prev.status = entry.status;
            prev.timeout = entry.timeout;
            prev.tcp_state = entry.tcp_state;
            prev.last_seen = now;
            if let Some(generation) = dump_generation {
                prev.last_dump_generation = generation;
            }
            if delta_packets > 0 || delta_bytes > 0 || reset {
                self.deltas.push(FlowDelta {
                    key,
                    ct_id: key.ct_id,
                    tuple_orig: entry.tuple_orig,
                    tuple_reply: entry.tuple_reply,
                    mark: entry.mark,
                    event: CtEventKind::Update,
                    delta_packets,
                    delta_bytes,
                    counter_reset: reset,
                    observed_at: now,
                });
            }
        } else {
            let orig = entry.counters_orig.unwrap_or_default();
            let reply = entry.counters_reply.unwrap_or_default();
            self.entries.insert(
                key,
                TrackedEntry {
                    counters_orig: orig,
                    counters_reply: reply,
                    tuple_reply: entry.tuple_reply,
                    mark: entry.mark,
                    status: entry.status,
                    timeout: entry.timeout,
                    tcp_state: entry.tcp_state,
                    first_seen: now,
                    last_seen: now,
                    last_dump_generation: dump_generation.unwrap_or(0),
                },
            );
            self.deltas.push(FlowDelta {
                key,
                ct_id: key.ct_id,
                tuple_orig: entry.tuple_orig,
                tuple_reply: entry.tuple_reply,
                mark: entry.mark,
                event: CtEventKind::New,
                delta_packets: orig.packets.saturating_add(reply.packets),
                delta_bytes: orig.bytes.saturating_add(reply.bytes),
                counter_reset: false,
                observed_at: now,
            });
        }
    }

    /// Remove entries idle longer than `max_age` without adding byte deltas.
    pub fn prune_stale(&mut self, now: Instant, max_age: Duration) -> TrackerBatch<'_> {
        self.deltas.clear();
        self.removed.clear();
        for (key, entry) in &self.entries {
            if now.saturating_duration_since(entry.last_seen) > max_age {
                self.removed.push(*key);
            }
        }
        for key in &self.removed {
            self.entries.remove(key);
        }
        TrackerBatch {
            deltas: &self.deltas,
            removed: &self.removed,
            active_entries: self.entries.len(),
        }
    }
}

fn counter_diff(prev: CtCounters, cur: CtCounters) -> (u64, u64, bool) {
    let reset_packets = cur.packets < prev.packets;
    let reset_bytes = cur.bytes < prev.bytes;
    let delta_packets = if reset_packets {
        cur.packets
    } else {
        cur.packets - prev.packets
    };
    let delta_bytes = if reset_bytes {
        cur.bytes
    } else {
        cur.bytes - prev.bytes
    };
    (delta_packets, delta_bytes, reset_packets || reset_bytes)
}

/// Flow-offload detection from a flag string or an nftables ruleset fragment.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FlowOffloadInfo {
    pub software_offload: bool,
    pub hardware_offload: bool,
    pub offload_active: bool,
}

/// Detect software/hardware flow offload from an nftables ruleset fragment or
/// a UCI/flag input. Accepted flag forms include:
/// - bare `1`/`true`/`on`/`yes`/`enabled` (software) or `0`/`false`/`off`/`no`/`disabled`
/// - UCI lines such as `firewall.@defaults[0].flow_offloading='1'`,
///   `flow_offloading="1"`, `flow_offloading = 1`, `option flow_offloading '1'`
///   (software), and `option flow_offloading_hw '1'` / `hw_offload=1` (hardware)
/// - nftables snippets with `flow add @...` / `flow offload @...` (software)
///   and `flags offload` inside a `flowtable { ... }` block (hardware).
///
/// Single/double quotes and whitespace around `=` are normalized; `#` comments
/// are stripped before matching, and a bare `flowtable` declaration without
/// `flow add @...` or `flags offload` stays inactive.
pub fn detect_flow_offload(nft_ruleset_or_flag: &str) -> FlowOffloadInfo {
    let cleaned = strip_hash_comments(nft_ruleset_or_flag);
    let normalized = normalize_offload_text(&cleaned);
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return FlowOffloadInfo::default();
    }

    // Bare boolean flag shorthand.
    if let Some(flag) = parse_bool_token(trimmed) {
        return FlowOffloadInfo {
            software_offload: flag,
            hardware_offload: false,
            offload_active: flag,
        };
    }

    let (uci_sw, uci_hw) = parse_uci_offload_flags(trimmed);
    let software_from_nft = trimmed.contains("flow add @") || trimmed.contains("flow offload @");
    let hardware_from_nft = flowtable_has_hw_offload(trimmed);

    let software_offload = uci_sw.unwrap_or(software_from_nft);
    let hardware_offload = uci_hw.unwrap_or(hardware_from_nft);
    FlowOffloadInfo {
        software_offload,
        hardware_offload,
        offload_active: software_offload || hardware_offload,
    }
}

/// Lowercase, strip quotes, collapse whitespace, and remove spaces adjacent to `=`.
fn normalize_offload_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let c = ch.to_ascii_lowercase();
        if c == '\'' || c == '"' {
            continue;
        }
        if c == '=' {
            while out.ends_with(' ') {
                out.pop();
            }
            out.push('=');
        } else if c.is_whitespace() {
            if !out.is_empty() && !out.ends_with(' ') && !out.ends_with('=') {
                out.push(' ');
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_bool_token(raw: &str) -> Option<bool> {
    let token = raw.trim().trim_matches(['\'', '"', ';']).trim();
    match token {
        "1" | "true" | "on" | "yes" | "enabled" => Some(true),
        "0" | "false" | "off" | "no" | "disabled" => Some(false),
        _ => None,
    }
}

fn classify_offload_key(raw_key: &str) -> Option<bool> {
    let key = raw_key
        .trim()
        .trim_matches(['\'', '"'])
        .rsplit('.')
        .next()
        .unwrap_or(raw_key);
    match key {
        "flow_offload" | "flow_offloading" => Some(false),
        "flow_offloading_hw" | "hw_offload" | "hw_offloading" | "flow_offload_hw" => Some(true),
        _ => None,
    }
}

/// Parse `key=value`, `option key value`, and `subsection.key=value` forms.
/// Returns `(software_flag, hardware_flag)` as `Option<bool>` tri-states.
fn parse_uci_offload_flags(normalized: &str) -> (Option<bool>, Option<bool>) {
    let mut sw: Option<bool> = None;
    let mut hw: Option<bool> = None;
    for line in normalized.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        let mut i = 0;
        while i < tokens.len() {
            let token = tokens[i];
            if matches!(token, "option" | "list" | "config") {
                i += 1;
                continue;
            }
            let (key_part, value_part) = match token.split_once('=') {
                Some((k, v)) => (k, Some(v)),
                None => (token, None),
            };
            let key_kind = classify_offload_key(key_part);
            if let Some(is_hw) = key_kind {
                let value = if let Some(v) = value_part {
                    Some(v)
                } else if i + 1 < tokens.len() {
                    i += 1;
                    Some(tokens[i])
                } else {
                    None
                };
                if let Some(v) = value.and_then(parse_bool_token) {
                    if is_hw {
                        hw = Some(v);
                    } else {
                        sw = Some(v);
                    }
                }
            }
            i += 1;
        }
    }
    (sw, hw)
}

fn strip_hash_comments(input: &str) -> String {
    input
        .lines()
        .map(|line| line.split('#').next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n")
}

fn flowtable_has_hw_offload(lower: &str) -> bool {
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find("flowtable") {
        let start = search_from + rel;
        let after = start + "flowtable".len();
        let Some(open_rel) = lower[after..].find('{') else {
            break;
        };
        let open = after + open_rel;
        let bytes = lower.as_bytes();
        let mut depth = 0usize;
        let mut end = None;
        for (idx, &b) in bytes.iter().enumerate().skip(open) {
            match b {
                b'{' => depth += 1,
                b'}' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        end = Some(idx);
                        break;
                    }
                }
                _ => {}
            }
        }
        let Some(close) = end else {
            return false;
        };
        let block = &lower[open..=close];
        if block.contains("flags offload") {
            return true;
        }
        search_from = close + 1;
    }
    false
}

/// Accounting guidance for callers when flow offload or honk TPROXY is active:
/// offloaded flows may bypass conntrack counter updates/destroy events, and honk
/// intercepted flows also bypass conntrack. Reconcile the remainder against WAN
/// interface statistics instead of adding conntrack bytes on top of honk bytes.
pub const FLOW_OFFLOAD_ACCOUNTING_NOTE: &str = "Flow-offloaded or honk TPROXY flows bypass normal conntrack counter updates: use this collector for conntrack-visible flows, exclude honk-proxied tuples from direct accounting, and reconcile the residual against WAN interface statistics to avoid 2x double-counting.";
