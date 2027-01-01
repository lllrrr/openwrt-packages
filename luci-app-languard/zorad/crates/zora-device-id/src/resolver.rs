//! Dual-stack device resolver and reversible merge engine.
//!
//! All observations use monotonic `std::time::Instant` timestamps with clamped
//! max(prev, now) updates. Device IDs are opaque hashes; merge aliases are
//! reversible links so historical byte keys are never rewritten destructively.
//! Base observations remain immutable across merges, canonical records are
//! recomputed from active links, and shared-MAC reconciliation mutates records
//! in place / remaps without deleting merge edges.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::time::{Duration, Instant};

use crate::error::DeviceError;
use crate::model::{
    is_client_ipv4, is_client_ipv6, DeviceId, DeviceRecord, IdentityMode, MacAddr,
    SharedMacDetector, DEFAULT_MAX_DEVICES, DEFAULT_MAX_TRACKED_MACS, IDLE_DEVICE_PRUNE_AGE,
    MAX_IPV4S_PER_DEVICE, MAX_IPV6S_PER_DEVICE, SHARED_MAC_ACTIVE_TTL_DEFAULT,
    SHARED_MAC_GRACE_DEFAULT,
};

#[derive(Debug, Clone)]
pub struct ResolverConfig {
    pub shared_mac_grace: Duration,
    pub shared_mac_active_ttl: Duration,
}

impl Default for ResolverConfig {
    fn default() -> Self {
        Self {
            shared_mac_grace: SHARED_MAC_GRACE_DEFAULT,
            shared_mac_active_ttl: SHARED_MAC_ACTIVE_TTL_DEFAULT,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeUndoSnapshot {
    pub src_record: DeviceRecord,
    pub dst_record: DeviceRecord,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeRecord {
    pub alias_key: String,
    pub src_id: DeviceId,
    pub dst_id: DeviceId,
    pub undo_snapshot: MergeUndoSnapshot,
    pub merged_at: Instant,
}

pub struct DeviceResolver {
    config: ResolverConfig,
    max_devices: usize,
    /// Immutable pre-merge observations keyed by opaque DeviceId.
    base_records: BTreeMap<DeviceId, DeviceRecord>,
    /// Effective view: raw base records for aliases + recomputed merged roots.
    records: BTreeMap<DeviceId, DeviceRecord>,
    /// Active merge edges: src -> dst (canonical resolution follows to root).
    parents: HashMap<DeviceId, DeviceId>,
    merges: HashMap<String, MergeRecord>,
    detector: SharedMacDetector,
    ipv4_mru: HashMap<DeviceId, VecDeque<Ipv4Addr>>,
    ipv6_mru: HashMap<DeviceId, VecDeque<Ipv6Addr>>,
}

impl Default for DeviceResolver {
    fn default() -> Self {
        Self::new()
    }
}

impl DeviceResolver {
    pub fn new() -> Self {
        Self::with_config(ResolverConfig::default())
    }

    pub fn with_config(config: ResolverConfig) -> Self {
        Self::with_config_and_caps(config, DEFAULT_MAX_TRACKED_MACS, DEFAULT_MAX_DEVICES)
    }

    /// Construct with explicit OOM-safety caps for tracked MACs and devices.
    pub fn with_config_and_caps(
        config: ResolverConfig,
        max_tracked_macs: usize,
        max_devices: usize,
    ) -> Self {
        let detector = SharedMacDetector::with_max_tracked_macs(
            config.shared_mac_grace,
            config.shared_mac_active_ttl,
            max_tracked_macs,
        );
        Self {
            config,
            max_devices: max_devices.max(1),
            base_records: BTreeMap::new(),
            records: BTreeMap::new(),
            parents: HashMap::new(),
            merges: HashMap::new(),
            detector,
            ipv4_mru: HashMap::new(),
            ipv6_mru: HashMap::new(),
        }
    }

    pub fn config(&self) -> &ResolverConfig {
        &self.config
    }

    pub fn record(&self, id: &DeviceId) -> Option<&DeviceRecord> {
        self.records.get(id)
    }

    /// Resolve `id` to its canonical merge root, then return that record.
    pub fn resolve_record(&self, id: &DeviceId) -> Option<&DeviceRecord> {
        let root = self.canonical_id(id);
        self.records.get(&root)
    }

    pub fn canonical_records(&self) -> Vec<&DeviceRecord> {
        self.records
            .iter()
            .filter(|(id, _)| self.canonical_id(id) == **id)
            .map(|(_, rec)| rec)
            .collect()
    }

    pub fn all_records(&self) -> impl Iterator<Item = &DeviceRecord> {
        self.records.values()
    }

    pub fn len(&self) -> usize {
        self.canonical_records().len()
    }

    pub fn is_empty(&self) -> bool {
        self.canonical_records().is_empty()
    }

    pub fn tracked_mac_count(&self) -> usize {
        self.detector.tracked_mac_count()
    }

    pub fn known_shared_count(&self) -> usize {
        self.detector.known_shared_count()
    }

    pub fn is_mac_known_shared(&self, mac: &MacAddr) -> bool {
        self.detector.is_known_shared(mac)
    }

    pub fn records_for_mac(&self, mac: &MacAddr) -> Vec<&DeviceRecord> {
        let mut out: Vec<&DeviceRecord> = self
            .records
            .iter()
            .filter(|(id, _)| self.canonical_id(id) == **id)
            .map(|(_, rec)| rec)
            .filter(|r| r.primary_mac == *mac || r.alias_macs.contains(mac))
            .collect();
        out.sort_by(|a, b| a.device_id.cmp(&b.device_id));
        out
    }

    pub fn record_by_ipv4(&self, ip: Ipv4Addr) -> Option<&DeviceRecord> {
        self.canonical_records()
            .into_iter()
            .find(|r| r.ipv4s.contains(&ip))
    }

    pub fn record_by_ipv6(&self, ip: Ipv6Addr) -> Option<&DeviceRecord> {
        self.canonical_records()
            .into_iter()
            .find(|r| r.ipv6s.contains(&ip))
    }

    /// Follow merge links to the current canonical root (cycle-safe, no rewrite).
    pub fn canonical_id(&self, id: &DeviceId) -> DeviceId {
        let mut cur = id.clone();
        let mut seen = HashSet::new();
        while let Some(parent) = self.parents.get(&cur) {
            if !seen.insert(cur.clone()) {
                break;
            }
            cur = parent.clone();
        }
        cur
    }

    /// Observe an IPv4 lease/neighbor for a MAC at monotonic time `now`.
    pub fn observe_ipv4(&mut self, mac: MacAddr, ip: Ipv4Addr, now: Instant) -> DeviceId {
        if !mac.is_client() || !is_client_ipv4(&ip) {
            return DeviceId::for_ipv4(ip);
        }
        self.detector.observe_ipv4(mac, ip, now);
        let active_ips = self.detector.active_ipv4s(&mac, now);
        let shared = self.effective_shared(&mac, now);

        if shared {
            self.apply_ip_split(mac, &active_ips, now);
            if let Some(rec) = self.base_records.values().find(|r| {
                r.ipv4s.contains(&ip) && (r.primary_mac == mac || r.alias_macs.contains(&mac))
            }) {
                return rec.device_id.clone();
            }
        }

        // Preserve existing IdentityMode::Ip records owning this IP so re-observing
        // the IP (e.g. from traffic telemetry or another MAC) never creates a competing
        // Mac-mode record or clobbers an active devicemerge alias.
        if let Some(ip_rec_id) = self
            .base_records
            .values()
            .find(|r| r.identity_mode == IdentityMode::Ip && r.ipv4s.contains(&ip))
            .map(|r| r.device_id.clone())
        {
            if let Some(mut rec) = self.base_records.get(&ip_rec_id).cloned() {
                self.touch_ipv4_mru(&ip_rec_id, ip, &mut rec);
                rec.last_seen = rec.last_seen.max(now);
                rec.sort_dedup();
                self.write_base_record(rec);
                return ip_rec_id;
            }
        }

        // Normal Mac-keyed path: includes normal iOS/Android/macOS Private
        // Wi-Fi LAA MACs (Decision #8); Docker/shared take the Ip split path.
        if let Some(id) = self.find_id_by_mac(mac) {
            if let Some(mut rec) = self.base_records.get(&id).cloned() {
                self.touch_ipv4_mru(&id, ip, &mut rec);
                rec.last_seen = rec.last_seen.max(now);
                rec.identity_mode = rec
                    .pinned_mode
                    .unwrap_or_else(|| self.auto_mode_for_record_unpinned(&rec, false));
                rec.sort_dedup();
                self.write_base_record(rec);
                return id;
            }
        }

        let id = DeviceId::for_mac(mac);
        let mut record = DeviceRecord {
            device_id: id.clone(),
            primary_mac: mac,
            alias_macs: Vec::new(),
            ipv4s: vec![ip],
            ipv6s: Vec::new(),
            identity_mode: IdentityMode::Mac,
            pinned_mode: None,
            first_seen: now,
            last_seen: now,
        };
        self.touch_ipv4_mru(&id, ip, &mut record);
        self.write_base_record(record);
        id
    }

    /// Observe an IPv6 SLAAC/privacy address for a MAC at monotonic time `now`.
    pub fn observe_ipv6(&mut self, mac: MacAddr, ip: Ipv6Addr, now: Instant) -> DeviceId {
        if !mac.is_client() || !is_client_ipv6(&ip) {
            return DeviceId::for_ipv6(ip);
        }
        let shared = self.effective_shared(&mac, now);
        if shared {
            if let Some(rec) = self.base_records.values().find(|r| r.ipv6s.contains(&ip)) {
                let id = rec.device_id.clone();
                let mut updated = rec.clone();
                updated.last_seen = updated.last_seen.max(now);
                self.write_base_record(updated);
                return id;
            }
            // Only a single pinned-to-Mac device on a non-shared MAC may
            // receive its IPv6; pinning one client on a shared repeater must
            // never absorb every other client's IPv6 addresses.
            let mac_shared_state = self.is_mac_shared_state(&mac);
            let pinned_ids: Vec<DeviceId> = self
                .base_records
                .values()
                .filter(|r| {
                    r.pinned_mode == Some(IdentityMode::Mac)
                        && !mac_shared_state
                        && (r.primary_mac == mac || r.alias_macs.contains(&mac))
                })
                .map(|r| r.device_id.clone())
                .collect();
            if pinned_ids.len() == 1 {
                if let Some(mut rec) = self.base_records.get(&pinned_ids[0]).cloned() {
                    self.touch_ipv6_mru(&pinned_ids[0], ip, &mut rec);
                    rec.last_seen = rec.last_seen.max(now);
                    rec.sort_dedup();
                    self.write_base_record(rec);
                    return pinned_ids[0].clone();
                }
            }
            // Shared/Docker IPv6 is keyed by IP (isolated from the shared MAC
            // and from other clients) unless explicitly pinned above.
            let id = DeviceId::for_ipv6(ip);
            if let Some(mut rec) = self.base_records.get(&id).cloned() {
                self.touch_ipv6_mru(&id, ip, &mut rec);
                rec.last_seen = rec.last_seen.max(now);
                self.write_base_record(rec);
                return id;
            }
            let mut record = DeviceRecord {
                device_id: id.clone(),
                primary_mac: mac,
                alias_macs: Vec::new(),
                ipv4s: Vec::new(),
                ipv6s: vec![ip],
                identity_mode: IdentityMode::Ip,
                pinned_mode: None,
                first_seen: now,
                last_seen: now,
            };
            self.touch_ipv6_mru(&id, ip, &mut record);
            self.write_base_record(record);
            return id;
        }

        // Non-shared Mac path (including normal private LAA): all rotating
        // RFC 4941 privacy addresses share the same link-layer MAC into ONE ID.
        if let Some(id) = self.find_id_by_mac(mac) {
            if let Some(mut rec) = self.base_records.get(&id).cloned() {
                self.touch_ipv6_mru(&id, ip, &mut rec);
                rec.last_seen = rec.last_seen.max(now);
                rec.identity_mode = rec
                    .pinned_mode
                    .unwrap_or_else(|| self.auto_mode_for_record_unpinned(&rec, false));
                rec.sort_dedup();
                self.write_base_record(rec);
                return id;
            }
        }
        let id = DeviceId::for_mac(mac);
        let mut record = DeviceRecord {
            device_id: id.clone(),
            primary_mac: mac,
            alias_macs: Vec::new(),
            ipv4s: Vec::new(),
            ipv6s: vec![ip],
            identity_mode: IdentityMode::Mac,
            pinned_mode: None,
            first_seen: now,
            last_seen: now,
        };
        self.touch_ipv6_mru(&id, ip, &mut record);
        self.write_base_record(record);
        id
    }

    /// Observe optional IPv4 + IPv6 at once. IPv6 is explicitly associated with
    /// the matching IPv4 record even for shared/Docker MACs.
    pub fn observe_dual(
        &mut self,
        mac: MacAddr,
        ipv4: Option<Ipv4Addr>,
        ipv6: Option<Ipv6Addr>,
        now: Instant,
    ) -> Option<DeviceId> {
        if !mac.is_client() {
            return None;
        }
        if ipv4.is_some_and(|ip| !is_client_ipv4(&ip))
            || ipv6.is_some_and(|ip| !is_client_ipv6(&ip))
        {
            return None;
        }
        match (ipv4, ipv6) {
            (Some(v4), v6_opt) => {
                let id = self.observe_ipv4(mac, v4, now);
                if let Some(v6) = v6_opt {
                    if is_client_ipv6(&v6) {
                        if let Some(mut rec) = self.base_records.get(&id).cloned() {
                            self.touch_ipv6_mru(&id, v6, &mut rec);
                            rec.last_seen = rec.last_seen.max(now);
                            rec.sort_dedup();
                            self.write_base_record(rec);
                        }
                    }
                }
                Some(id)
            }
            (None, Some(v6)) => Some(self.observe_ipv6(mac, v6, now)),
            (None, None) => None,
        }
    }

    /// Remove one IPv4 observation/lease (DHCP RELEASE / NUD FAILED). Preserves
    /// merge edges and sticky known-shared state.
    pub fn remove_ipv4(&mut self, mac: MacAddr, ip: Ipv4Addr) -> bool {
        if !mac.is_client() || !is_client_ipv4(&ip) {
            return false;
        }
        let det_removed = self.detector.remove_ipv4(mac, ip);
        let ids: Vec<DeviceId> = self
            .base_records
            .values()
            .filter(|r| {
                (r.primary_mac == mac || r.alias_macs.contains(&mac)) && r.ipv4s.contains(&ip)
            })
            .map(|r| r.device_id.clone())
            .collect();
        let mut removed = false;
        for id in ids {
            let Some(mut rec) = self.base_records.get(&id).cloned() else {
                continue;
            };
            let before = rec.ipv4s.len();
            rec.ipv4s.retain(|x| *x != ip);
            if rec.ipv4s.len() == before {
                continue;
            }
            if let Some(q) = self.ipv4_mru.get_mut(&id) {
                q.retain(|x| *x != ip);
            }
            removed = true;
            if rec.ipv4s.is_empty() && rec.ipv6s.is_empty() && !self.is_merged_id(&id) {
                self.remove_base_record_clean(&id);
            } else {
                rec.sort_dedup();
                self.write_base_record(rec);
            }
        }
        removed || det_removed
    }

    /// Thoroughly forget all unmerged base records and shared-MAC observations
    /// associated with `mac` (used by `deviceforget`).
    pub fn forget_mac(&mut self, mac: MacAddr) -> usize {
        if !mac.is_client() {
            return 0;
        }
        self.detector.forget_mac(&mac);
        let ids: Vec<DeviceId> = self
            .base_records
            .values()
            .filter(|r| {
                (r.primary_mac == mac || r.alias_macs.contains(&mac))
                    && !self.is_merged_id(&r.device_id)
            })
            .map(|r| r.device_id.clone())
            .collect();
        let count = ids.len();
        for id in &ids {
            self.remove_base_record_clean(id);
        }
        count
    }

    /// Re-evaluate shared-MAC grace timers at monotonic `now`, splitting any
    /// MAC whose >1 active IPv4 observation has crossed the grace threshold,
    /// and pruning idle unpinned/unmerged devices older than 30 days.
    pub fn refresh_modes(&mut self, now: Instant) {
        let macs = self.detector.candidate_shared_macs(now);
        for mac in macs {
            let shared = self.detector.is_shared(&mac, now)
                || self.detector.is_known_shared(&mac)
                || self.existing_ipv4_record_count(&mac) > 1
                || mac.is_docker();
            if shared {
                let ips = self.detector.active_ipv4s(&mac, now);
                if !ips.is_empty() {
                    self.apply_ip_split(mac, &ips, now);
                }
            }
        }
        let stale_ids: Vec<DeviceId> = self
            .base_records
            .values()
            .filter(|r| {
                r.pinned_mode.is_none()
                    && !self.is_merged_id(&r.device_id)
                    && now.saturating_duration_since(r.last_seen) > IDLE_DEVICE_PRUNE_AGE
            })
            .map(|r| r.device_id.clone())
            .collect();
        for id in stale_ids {
            self.remove_base_record_clean(&id);
        }
    }

    /// Pin or unpin one device's own base record (never a merged sibling's).
    /// Explicit per-device pins override auto Docker/shared mode.
    pub fn set_pinned_mode(
        &mut self,
        id: &DeviceId,
        pinned: Option<IdentityMode>,
        now: Instant,
    ) -> Result<(), DeviceError> {
        let Some(mut rec) = self.base_records.get(id).cloned() else {
            return Err(DeviceError::DeviceNotFound(id.to_string()));
        };
        let mac = rec.primary_mac;
        let shared_hint = self.effective_shared(&mac, now);
        rec.pinned_mode = pinned;
        rec.identity_mode = match pinned {
            Some(p) => p,
            None => {
                if shared_hint
                    || rec.is_docker()
                    || self.detector.is_known_shared(&mac)
                    || self.existing_ipv4_record_count(&mac) > 1
                {
                    IdentityMode::Ip
                } else {
                    IdentityMode::Mac
                }
            }
        };
        rec.sort_dedup();
        self.write_base_record(rec);
        Ok(())
    }

    pub fn pin_mode(
        &mut self,
        id: &DeviceId,
        mode: IdentityMode,
        now: Instant,
    ) -> Result<(), DeviceError> {
        self.set_pinned_mode(id, Some(mode), now)
    }

    pub fn unpin_mode(&mut self, id: &DeviceId, now: Instant) -> Result<(), DeviceError> {
        self.set_pinned_mode(id, None, now)
    }

    /// Reversible merge `src_id -> dst_id`. Base observations are never
    /// rewritten; callers resolve historical keys through [`Self::canonical_id`]
    /// and `undo_merge` restores the exact original split in any order.
    pub fn merge(
        &mut self,
        src_id: &DeviceId,
        dst_id: &DeviceId,
        merged_at: Instant,
    ) -> Result<MergeRecord, DeviceError> {
        if src_id == dst_id {
            return Err(DeviceError::SelfMerge);
        }
        if !self.base_records.contains_key(src_id) {
            return Err(DeviceError::DeviceNotFound(src_id.to_string()));
        }
        if !self.base_records.contains_key(dst_id) {
            return Err(DeviceError::DeviceNotFound(dst_id.to_string()));
        }
        let src_root = self.canonical_id(src_id);
        let dst_root = self.canonical_id(dst_id);
        if src_root == dst_root {
            return Err(DeviceError::MergeCycle);
        }
        self.recompute_root(&src_root);
        self.recompute_root(&dst_root);
        let Some(src_record) = self.records.get(&src_root).cloned() else {
            return Err(DeviceError::DeviceNotFound(src_root.to_string()));
        };
        let Some(dst_record) = self.records.get(&dst_root).cloned() else {
            return Err(DeviceError::DeviceNotFound(dst_root.to_string()));
        };

        let alias_key = format!("merge:{}->{}", src_root.as_str(), dst_root.as_str());
        if self.merges.contains_key(&alias_key) {
            return Err(DeviceError::MergeCycle);
        }

        let snapshot = MergeUndoSnapshot {
            src_record,
            dst_record,
        };
        self.parents.insert(src_root.clone(), dst_root.clone());
        self.recompute_root(&dst_root);
        let record = MergeRecord {
            alias_key: alias_key.clone(),
            src_id: src_root,
            dst_id: dst_root,
            undo_snapshot: snapshot,
            merged_at,
        };
        self.merges.insert(alias_key, record.clone());
        Ok(record)
    }

    /// Undo a merge by alias key. Base records are untouched, so canonical
    /// views are recomputed and exact original splits are restored.
    pub fn undo_merge(&mut self, alias_key: &str) -> Result<(), DeviceError> {
        let Some(record) = self.merges.get(alias_key).cloned() else {
            return Err(DeviceError::UndoNotFound(alias_key.to_string()));
        };
        self.parents.remove(&record.src_id);
        self.merges.remove(alias_key);
        self.recompute_root(&record.src_id);
        let dst_root = self.canonical_id(&record.dst_id);
        self.recompute_root(&dst_root);
        Ok(())
    }

    pub fn merge_record(&self, alias_key: &str) -> Option<&MergeRecord> {
        self.merges.get(alias_key)
    }

    pub fn active_merges(&self) -> impl Iterator<Item = &MergeRecord> {
        self.merges.values()
    }

    pub fn active_merge_count(&self) -> usize {
        self.merges.len()
    }

    fn find_id_by_mac(&self, mac: MacAddr) -> Option<DeviceId> {
        self.base_records
            .values()
            .find(|r| r.primary_mac == mac || r.alias_macs.contains(&mac))
            .map(|r| r.device_id.clone())
    }

    fn existing_ipv4_record_count(&self, mac: &MacAddr) -> usize {
        self.base_records
            .values()
            .filter(|r| {
                !r.ipv4s.is_empty() && (r.primary_mac == *mac || r.alias_macs.contains(mac))
            })
            .count()
    }

    fn is_mac_shared_state(&self, mac: &MacAddr) -> bool {
        self.detector.is_known_shared(mac) || self.existing_ipv4_record_count(mac) > 1
    }

    fn record_is_shared_or_docker(&self, rec: &DeviceRecord) -> bool {
        rec.is_docker()
            || self.is_mac_shared_state(&rec.primary_mac)
            || rec
                .alias_macs
                .iter()
                .any(|mac| self.is_mac_shared_state(mac))
    }

    fn auto_mode_for_record_unpinned(&self, rec: &DeviceRecord, shared_hint: bool) -> IdentityMode {
        if shared_hint
            || self.record_is_shared_or_docker(rec)
            || (rec.pinned_mode.is_none() && rec.identity_mode == IdentityMode::Ip)
        {
            IdentityMode::Ip
        } else {
            IdentityMode::Mac
        }
    }

    fn effective_shared(&mut self, mac: &MacAddr, now: Instant) -> bool {
        let shared = self.detector.is_shared(mac, now)
            || self.detector.is_known_shared(mac)
            || self.existing_ipv4_record_count(mac) > 1
            || mac.is_docker();
        if shared && !mac.is_docker() {
            self.detector.mark_known_shared(*mac);
        }
        shared
    }

    fn is_merged_id(&self, id: &DeviceId) -> bool {
        self.parents.contains_key(id)
            || self.parents.values().any(|v| v == id)
            || self
                .merges
                .values()
                .any(|m| m.src_id == *id || m.dst_id == *id)
    }

    fn touch_ipv4_mru(&mut self, id: &DeviceId, ip: Ipv4Addr, rec: &mut DeviceRecord) {
        let q = self.ipv4_mru.entry(id.clone()).or_default();
        if q.is_empty() && !rec.ipv4s.is_empty() {
            for &existing in &rec.ipv4s {
                q.push_back(existing);
            }
        }
        q.retain(|x| *x != ip);
        q.push_back(ip);
        if !rec.ipv4s.contains(&ip) {
            rec.ipv4s.push(ip);
        }
        while q.len() > MAX_IPV4S_PER_DEVICE {
            if let Some(evicted) = q.pop_front() {
                rec.ipv4s.retain(|x| *x != evicted);
            }
        }
        if rec.ipv4s.len() > MAX_IPV4S_PER_DEVICE {
            let keep: HashSet<Ipv4Addr> = q.iter().copied().collect();
            rec.ipv4s.retain(|x| keep.contains(x));
        }
    }

    fn touch_ipv6_mru(&mut self, id: &DeviceId, ip: Ipv6Addr, rec: &mut DeviceRecord) {
        let q = self.ipv6_mru.entry(id.clone()).or_default();
        if q.is_empty() && !rec.ipv6s.is_empty() {
            for &existing in &rec.ipv6s {
                q.push_back(existing);
            }
        }
        q.retain(|x| *x != ip);
        q.push_back(ip);
        if !rec.ipv6s.contains(&ip) {
            rec.ipv6s.push(ip);
        }
        while q.len() > MAX_IPV6S_PER_DEVICE {
            if let Some(evicted) = q.pop_front() {
                rec.ipv6s.retain(|x| *x != evicted);
            }
        }
        if rec.ipv6s.len() > MAX_IPV6S_PER_DEVICE {
            let keep: HashSet<Ipv6Addr> = q.iter().copied().collect();
            rec.ipv6s.retain(|x| keep.contains(x));
        }
    }

    fn remove_base_record_clean(&mut self, id: &DeviceId) {
        let removed_macs: Vec<MacAddr> = self
            .base_records
            .remove(id)
            .map(|rec| {
                let mut macs = vec![rec.primary_mac];
                macs.extend(rec.alias_macs.iter().copied());
                macs
            })
            .unwrap_or_default();
        self.records.remove(id);
        self.ipv4_mru.remove(id);
        self.ipv6_mru.remove(id);
        self.clear_live_base_macs_if_unused(&removed_macs);
    }

    fn choose_eviction_victim(&self) -> Option<DeviceId> {
        // Prefer unmerged, non-pinned devices first, then unpinned, then
        // unmerged, and only finally any remaining oldest device.
        let unpinned = |r: &&DeviceRecord| r.pinned_mode.is_none();
        let unmerged = |r: &&DeviceRecord| !self.is_merged_id(&r.device_id);
        self.base_records
            .values()
            .filter(|r| unpinned(r) && unmerged(r))
            .min_by_key(|r| r.last_seen)
            .or_else(|| {
                self.base_records
                    .values()
                    .filter(unpinned)
                    .min_by_key(|r| r.last_seen)
            })
            .or_else(|| {
                self.base_records
                    .values()
                    .filter(unmerged)
                    .min_by_key(|r| r.last_seen)
            })
            .or_else(|| self.base_records.values().min_by_key(|r| r.last_seen))
            .map(|r| r.device_id.clone())
    }

    fn evict_if_needed(&mut self) {
        let limit = self.max_devices;
        while self.base_records.len() >= limit {
            let Some(victim) = self.choose_eviction_victim() else {
                break;
            };
            self.remove_base_record_forced(&victim);
        }
    }

    fn remove_base_record_forced(&mut self, id: &DeviceId) {
        let removed_macs: Vec<MacAddr> = self
            .base_records
            .remove(id)
            .map(|rec| {
                let mut macs = vec![rec.primary_mac];
                macs.extend(rec.alias_macs.iter().copied());
                macs
            })
            .unwrap_or_default();
        self.records.remove(id);
        self.ipv4_mru.remove(id);
        self.ipv6_mru.remove(id);
        let mut affected: BTreeSet<DeviceId> = BTreeSet::new();
        self.parents.retain(|src, dst| {
            if src == id {
                affected.insert(dst.clone());
                false
            } else if dst == id {
                affected.insert(src.clone());
                false
            } else {
                true
            }
        });
        self.merges.retain(|_, m| {
            if m.src_id == *id || m.dst_id == *id {
                if m.src_id != *id {
                    affected.insert(m.src_id.clone());
                }
                if m.dst_id != *id {
                    affected.insert(m.dst_id.clone());
                }
                false
            } else {
                true
            }
        });
        for a in affected {
            if self.base_records.contains_key(&a) {
                let root = self.canonical_id(&a);
                self.recompute_root(&root);
            }
        }
        self.clear_live_base_macs_if_unused(&removed_macs);
    }

    fn note_live_base_macs(&mut self, record: &DeviceRecord) {
        let mut macs = Vec::with_capacity(1 + record.alias_macs.len());
        macs.push(record.primary_mac);
        macs.extend(record.alias_macs.iter().copied());
        for mac in macs {
            self.detector.mark_live_base_mac(mac);
        }
    }

    fn clear_live_base_macs_if_unused(&mut self, macs: &[MacAddr]) {
        let mut unique: Vec<MacAddr> = macs.to_vec();
        unique.sort();
        unique.dedup();
        for mac in unique {
            let still_live = self
                .base_records
                .values()
                .any(|r| r.primary_mac == mac || r.alias_macs.contains(&mac));
            if !still_live {
                self.detector.remove_live_base_mac(mac);
            }
        }
    }

    fn write_base_record(&mut self, record: DeviceRecord) {
        let id = record.device_id.clone();
        if !self.base_records.contains_key(&id) {
            self.evict_if_needed();
        }
        self.note_live_base_macs(&record);
        self.base_records.insert(id.clone(), record);
        let root = self.canonical_id(&id);
        self.recompute_root(&root);
    }

    fn recompute_root(&mut self, root: &DeviceId) {
        let member_ids: Vec<DeviceId> = self
            .base_records
            .keys()
            .filter(|id| self.canonical_id(id) == *root)
            .cloned()
            .collect();
        if member_ids.is_empty() {
            self.records.remove(root);
            return;
        }
        let Some(root_base) = self.base_records.get(root).cloned() else {
            return;
        };
        let member_records: Vec<(DeviceId, DeviceRecord)> = member_ids
            .iter()
            .filter_map(|id| {
                self.base_records
                    .get(id)
                    .cloned()
                    .map(|rec| (id.clone(), rec))
            })
            .collect();

        let mut merged = root_base.clone();
        merged.device_id = root.clone();
        let mut alias_set: BTreeSet<MacAddr> = root_base.alias_macs.iter().copied().collect();
        let mut v4: BTreeSet<Ipv4Addr> = root_base.ipv4s.iter().copied().collect();
        let mut v6: BTreeSet<Ipv6Addr> = root_base.ipv6s.iter().copied().collect();
        let mut first_seen = root_base.first_seen;
        let mut last_seen = root_base.last_seen;
        let mut any_shared_or_docker = self.record_is_shared_or_docker(&root_base);
        let mut any_pinned_ip = root_base.pinned_mode == Some(IdentityMode::Ip);
        let mut any_auto_ip = any_shared_or_docker
            || (root_base.pinned_mode.is_none() && root_base.identity_mode == IdentityMode::Ip);

        for (id, rec) in &member_records {
            if id == root {
                continue;
            }
            alias_set.extend(rec.alias_macs.iter().copied());
            alias_set.insert(rec.primary_mac);
            v4.extend(rec.ipv4s.iter().copied());
            v6.extend(rec.ipv6s.iter().copied());
            let is_sd = self.record_is_shared_or_docker(rec);
            any_shared_or_docker |= is_sd;
            any_pinned_ip |= rec.pinned_mode == Some(IdentityMode::Ip);
            any_auto_ip |=
                is_sd || (rec.pinned_mode.is_none() && rec.identity_mode == IdentityMode::Ip);
            first_seen = first_seen.min(rec.first_seen);
            last_seen = last_seen.max(rec.last_seen);
        }
        alias_set.remove(&root_base.primary_mac);
        merged.alias_macs = alias_set.into_iter().collect();
        merged.ipv4s = v4.into_iter().collect();
        merged.ipv6s = v6.into_iter().collect();
        let root_pin = root_base.pinned_mode;
        merged.pinned_mode = root_pin;
        merged.identity_mode = match root_pin {
            Some(p) if member_records.len() == 1 => p,
            Some(IdentityMode::Ip) => IdentityMode::Ip,
            Some(IdentityMode::Mac) if any_shared_or_docker || any_pinned_ip => IdentityMode::Ip,
            Some(p) => p,
            None if any_shared_or_docker || any_auto_ip => IdentityMode::Ip,
            None => IdentityMode::Mac,
        };
        merged.first_seen = first_seen;
        merged.last_seen = last_seen;
        merged.sort_dedup();

        for (id, rec) in member_records {
            if id != *root {
                self.records.insert(id, rec);
            }
        }
        self.records.insert(root.clone(), merged);
    }

    fn apply_ip_split(&mut self, mac: MacAddr, ips: &[Ipv4Addr], now: Instant) {
        if ips.is_empty() {
            return;
        }
        let active_set: HashSet<Ipv4Addr> = ips.iter().copied().collect();
        let shared_hint = mac.is_docker()
            || self.detector.is_known_shared(&mac)
            || self.existing_ipv4_record_count(&mac) > 1
            || self.detector.is_shared(&mac, now);

        // Include IPv4-bearing records only; IPv6-only Ip-mode (and other
        // IPv6-only) records are isolated and must never be destroyed here.
        let relevant: Vec<DeviceRecord> = self
            .base_records
            .values()
            .filter(|r| {
                (r.primary_mac == mac || r.alias_macs.contains(&mac)) && !r.ipv4s.is_empty()
            })
            .cloned()
            .collect();

        // P0-2 fast path: single matching IP update on an already-single-IP
        // record set is a pure in-place timestamp/mode update.
        if ips.len() == 1 {
            let ip = ips[0];
            if relevant.iter().all(|r| r.ipv4s.len() <= 1) {
                if let Some(matching) = relevant
                    .iter()
                    .find(|r| r.ipv4s.len() == 1 && r.ipv4s[0] == ip)
                {
                    let mut rec = matching.clone();
                    rec.last_seen = rec.last_seen.max(now);
                    rec.identity_mode = rec.pinned_mode.unwrap_or_else(|| {
                        if shared_hint || rec.is_docker() || rec.identity_mode == IdentityMode::Ip {
                            IdentityMode::Ip
                        } else {
                            IdentityMode::Mac
                        }
                    });
                    rec.sort_dedup();
                    self.write_base_record(rec);
                    return;
                }
            }
        }

        let mut existing_single: HashMap<Ipv4Addr, DeviceRecord> = HashMap::new();
        let mut legacy_records: Vec<DeviceRecord> = Vec::new();
        let mut all_ips: BTreeSet<Ipv4Addr> = ips.iter().copied().collect();
        for rec in relevant {
            for ip in &rec.ipv4s {
                all_ips.insert(*ip);
            }
            if rec.ipv4s.len() == 1 {
                existing_single.entry(rec.ipv4s[0]).or_insert(rec);
            } else {
                legacy_records.push(rec);
            }
        }
        let existing_single_ips: BTreeSet<Ipv4Addr> = existing_single.keys().copied().collect();

        // Preserve legacy multi-IP record IDs in place (and therefore any
        // active merge edges on those IDs) for one selected IP; sibling IPs
        // get fresh per-IP records. Pins stay per IP and are never smeared.
        let mut legacy_choice: HashMap<Ipv4Addr, DeviceRecord> = HashMap::new();
        for legacy in legacy_records {
            let mut legacy_ips = legacy.ipv4s.clone();
            legacy_ips.sort();
            legacy_ips.dedup();
            if let Some(first) = legacy_ips
                .iter()
                .copied()
                .find(|ip| !existing_single_ips.contains(ip) && !legacy_choice.contains_key(ip))
            {
                let mut rec = legacy.clone();
                rec.ipv4s = vec![first];
                rec.identity_mode = rec.pinned_mode.unwrap_or_else(|| {
                    if shared_hint || rec.is_docker() || rec.identity_mode == IdentityMode::Ip {
                        IdentityMode::Ip
                    } else {
                        IdentityMode::Mac
                    }
                });
                if active_set.contains(&first) {
                    rec.last_seen = rec.last_seen.max(now);
                }
                rec.sort_dedup();
                legacy_choice.insert(first, rec);
            }
        }
        let legacy_choice_ips: BTreeSet<Ipv4Addr> = legacy_choice.keys().copied().collect();

        // Update existing single-IP records in place, preserving each IP's own
        // pinned_mode, merge links and IPv6 associations.
        for (ip, mut rec) in existing_single {
            if active_set.contains(&ip) {
                rec.last_seen = rec.last_seen.max(now);
            }
            rec.identity_mode = rec.pinned_mode.unwrap_or_else(|| {
                if shared_hint || rec.is_docker() || rec.identity_mode == IdentityMode::Ip {
                    IdentityMode::Ip
                } else {
                    IdentityMode::Mac
                }
            });
            rec.sort_dedup();
            self.write_base_record(rec);
        }

        for rec in legacy_choice.into_values() {
            self.write_base_record(rec);
        }

        for ip in all_ips {
            if existing_single_ips.contains(&ip) || legacy_choice_ips.contains(&ip) {
                continue;
            }
            let id = DeviceId::for_ipv4(ip);
            if let Some(mut existing) = self.base_records.get(&id).cloned() {
                self.touch_ipv4_mru(&id, ip, &mut existing);
                if active_set.contains(&ip) {
                    existing.last_seen = existing.last_seen.max(now);
                }
                existing.identity_mode = existing.pinned_mode.unwrap_or_else(|| {
                    if shared_hint
                        || existing.is_docker()
                        || existing.identity_mode == IdentityMode::Ip
                    {
                        IdentityMode::Ip
                    } else {
                        IdentityMode::Mac
                    }
                });
                existing.sort_dedup();
                self.write_base_record(existing);
            } else {
                let record = DeviceRecord {
                    device_id: id.clone(),
                    primary_mac: mac,
                    alias_macs: Vec::new(),
                    ipv4s: vec![ip],
                    ipv6s: Vec::new(),
                    identity_mode: IdentityMode::Ip,
                    pinned_mode: None,
                    first_seen: now,
                    last_seen: now,
                };
                self.write_base_record(record);
            }
        }
    }
}
