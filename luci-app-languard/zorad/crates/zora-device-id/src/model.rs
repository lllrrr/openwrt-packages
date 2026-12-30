//! Opaque device IDs, strict client-address parsers, identity modes and
//! shared-MAC (AP/repeater) detection with sticky shared state and caps.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::str::FromStr;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use crate::error::DeviceError;

pub const SHARED_MAC_GRACE_DEFAULT: Duration = Duration::from_secs(30);
pub const SHARED_MAC_ACTIVE_TTL_DEFAULT: Duration = Duration::from_secs(300);
pub const DEFAULT_MAX_TRACKED_MACS: usize = 4096;
pub const DEFAULT_MAX_DEVICES: usize = 4096;
pub const MAX_IPV4S_PER_DEVICE: usize = 8;
pub const MAX_IPV6S_PER_DEVICE: usize = 16;
pub const IDLE_DEVICE_PRUNE_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IdentityMode {
    Mac,
    Ip,
}

impl IdentityMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Mac => "mac",
            Self::Ip => "ip",
        }
    }
}

impl fmt::Display for IdentityMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for IdentityMode {
    type Err = DeviceError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "mac" => Ok(Self::Mac),
            "ip" => Ok(Self::Ip),
            other => Err(DeviceError::InvalidDeviceId(format!(
                "invalid identity mode '{other}'"
            ))),
        }
    }
}

/// Stable opaque device identifier (`dev_<32 lowercase hex>`). Never derived
/// directly from a raw MAC/IP string as a foreign key; SHA-256 canonical seed
/// hashing keeps it opaque and fixed-width.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DeviceId(String);

impl DeviceId {
    fn from_seed(seed: &str) -> Self {
        let digest = Sha256::digest(seed.as_bytes());
        let mut out = String::from("dev_");
        const HEX: &[u8; 16] = b"0123456789abcdef";
        for b in digest.iter().take(16) {
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
        Self(out)
    }

    pub fn for_mac(mac: MacAddr) -> Self {
        Self::from_seed(&format!("mac:{}", mac.as_canonical()))
    }

    pub fn for_ipv4(ip: Ipv4Addr) -> Self {
        Self::from_seed(&format!("ipv4:{ip}"))
    }

    pub fn for_ipv6(ip: Ipv6Addr) -> Self {
        Self::from_seed(&format!("ipv6:{ip}"))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn parse(raw: &str) -> Result<Self, DeviceError> {
        let v = raw;
        if v.len() != 36 || !v.starts_with("dev_") {
            return Err(DeviceError::InvalidDeviceId(raw.to_string()));
        }
        if !v[4..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(DeviceError::InvalidDeviceId(raw.to_string()));
        }
        Ok(Self(v.to_string()))
    }
}

impl fmt::Display for DeviceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl FromStr for DeviceId {
    type Err = DeviceError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        DeviceId::parse(s)
    }
}

/// Strict 48-bit unicast client MAC address parser/normalizer. Rejects
/// multicast/broadcast, all-zero wildcard and malformed inputs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct MacAddr([u8; 6]);

impl MacAddr {
    pub fn new(octets: [u8; 6]) -> Self {
        Self(octets)
    }

    pub fn octets(&self) -> [u8; 6] {
        self.0
    }

    pub fn parse(raw: &str) -> Result<Self, DeviceError> {
        let s = raw;
        if s.len() != 17 || s.chars().any(char::is_whitespace) {
            return Err(DeviceError::InvalidMac(raw.to_string()));
        }
        let sep = s.as_bytes()[2];
        if sep != b':' && sep != b'-' {
            return Err(DeviceError::InvalidMac(raw.to_string()));
        }
        let mut octets = [0u8; 6];
        for (i, chunk) in s.split(sep as char).enumerate() {
            if i >= 6 || chunk.len() != 2 {
                return Err(DeviceError::InvalidMac(raw.to_string()));
            }
            if !chunk.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(DeviceError::InvalidMac(raw.to_string()));
            }
            octets[i] = u8::from_str_radix(chunk, 16)
                .map_err(|_| DeviceError::InvalidMac(raw.to_string()))?;
        }
        if s.matches(sep as char).count() != 5 {
            return Err(DeviceError::InvalidMac(raw.to_string()));
        }
        let mac = Self(octets);
        if !mac.is_client() {
            return Err(DeviceError::InvalidMac(format!(
                "special/non-client MAC address: {mac}"
            )));
        }
        Ok(mac)
    }

    /// Locally administered address bit (`(mac[0] & 0x02) != 0`).
    pub fn is_laa(&self) -> bool {
        (self.0[0] & 0x02) != 0
    }

    /// Multicast/broadcast bit.
    pub fn is_multicast(&self) -> bool {
        (self.0[0] & 0x01) != 0
    }

    pub fn is_zero(&self) -> bool {
        self.0 == [0u8; 6]
    }

    pub fn is_broadcast(&self) -> bool {
        self.0 == [0xffu8; 6]
    }

    /// Valid unicast client MAC (rejects zero, broadcast/multicast). Local LAA
    /// is valid: Private Wi-Fi MACs stay Mac-keyed unless detected shared.
    pub fn is_client(&self) -> bool {
        !self.is_zero() && !self.is_multicast() && !self.is_broadcast()
    }

    /// Docker bridge default `02:42:*` locally-administered address family.
    pub fn is_docker(&self) -> bool {
        self.0[0] == 0x02 && self.0[1] == 0x42
    }

    pub fn as_canonical(&self) -> String {
        format!(
            "{:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
            self.0[0], self.0[1], self.0[2], self.0[3], self.0[4], self.0[5]
        )
    }
}

impl fmt::Display for MacAddr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.as_canonical())
    }
}

impl FromStr for MacAddr {
    type Err = DeviceError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

pub fn parse_mac(raw: &str) -> Result<MacAddr, DeviceError> {
    MacAddr::parse(raw)
}

pub fn is_client_ipv4(ip: &Ipv4Addr) -> bool {
    let o = ip.octets();
    !ip.is_unspecified()
        && !ip.is_loopback()
        && !ip.is_multicast()
        && *ip != Ipv4Addr::new(255, 255, 255, 255)
        && !(o[0] == 169 && o[1] == 254) // link-local non-client
}

pub fn is_client_ipv6(ip: &Ipv6Addr) -> bool {
    !ip.is_unspecified()
        && !ip.is_loopback()
        && !ip.is_multicast()
        && !ip.is_unicast_link_local()
        && ip.to_ipv4_mapped().is_none()
}

pub fn parse_ipv4(raw: &str) -> Result<Ipv4Addr, DeviceError> {
    let s = raw;
    if s.is_empty() || s.chars().any(char::is_whitespace) {
        return Err(DeviceError::InvalidIpv4(raw.to_string()));
    }
    let ip = s
        .parse::<Ipv4Addr>()
        .map_err(|_| DeviceError::InvalidIpv4(raw.to_string()))?;
    if !is_client_ipv4(&ip) {
        return Err(DeviceError::InvalidIpv4(format!(
            "special/non-client IPv4 address: {ip}"
        )));
    }
    Ok(ip)
}

pub fn parse_ipv6(raw: &str) -> Result<Ipv6Addr, DeviceError> {
    let s = raw;
    if s.is_empty() || s.chars().any(char::is_whitespace) || s.contains('%') {
        return Err(DeviceError::InvalidIpv6(raw.to_string()));
    }
    let ip = s
        .parse::<Ipv6Addr>()
        .map_err(|_| DeviceError::InvalidIpv6(raw.to_string()))?;
    if !is_client_ipv6(&ip) {
        return Err(DeviceError::InvalidIpv6(format!(
            "special/non-client IPv6 address: {ip}"
        )));
    }
    Ok(ip)
}

/// One resolved device record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceRecord {
    pub device_id: DeviceId,
    pub primary_mac: MacAddr,
    pub alias_macs: Vec<MacAddr>,
    pub ipv4s: Vec<Ipv4Addr>,
    pub ipv6s: Vec<Ipv6Addr>,
    pub identity_mode: IdentityMode,
    pub pinned_mode: Option<IdentityMode>,
    pub first_seen: Instant,
    pub last_seen: Instant,
}

impl DeviceRecord {
    pub fn has_laa_primary(&self) -> bool {
        self.primary_mac.is_laa()
    }

    pub fn is_docker(&self) -> bool {
        self.primary_mac.is_docker() || self.alias_macs.iter().any(MacAddr::is_docker)
    }

    /// Effective mode from explicit pin + shared/Docker defaults. Normal LAA
    /// Private Wi-Fi MACs remain Mac-keyed unless detected shared (Decision #8).
    pub fn effective_mode(&self, shared_mac: bool) -> IdentityMode {
        if let Some(pinned) = self.pinned_mode {
            return pinned;
        }
        if shared_mac || self.is_docker() {
            IdentityMode::Ip
        } else {
            IdentityMode::Mac
        }
    }

    pub fn sort_dedup(&mut self) {
        self.alias_macs.sort();
        self.alias_macs.dedup();
        self.ipv4s.sort();
        self.ipv4s.dedup();
        self.ipv6s.sort();
        self.ipv6s.dedup();
    }
}

/// Configurable shared-MAC / AP-repeater detector using monotonic `Instant`.
/// Once a MAC crosses the shared threshold it stays in `known_shared` so idle
/// repeaters (>active TTL) never revert to Mac mode. Both containers are
/// bounded to prevent unbounded growth from spoofed observations.
#[derive(Debug, Clone)]
pub struct SharedMacDetector {
    grace: Duration,
    active_ttl: Duration,
    max_tracked_macs: usize,
    by_mac: HashMap<MacAddr, MacShareState>,
    known_shared: HashSet<MacAddr>,
    known_shared_order: VecDeque<MacAddr>,
    live_base_macs: HashSet<MacAddr>,
}

#[derive(Debug, Clone)]
struct MacShareState {
    active_ips: HashMap<Ipv4Addr, Instant>,
    shared_since: Option<Instant>,
    last_touched: Instant,
}

impl MacShareState {
    fn new(now: Instant) -> Self {
        Self {
            active_ips: HashMap::new(),
            shared_since: None,
            last_touched: now,
        }
    }
}

impl Default for SharedMacDetector {
    fn default() -> Self {
        Self::new(SHARED_MAC_GRACE_DEFAULT, SHARED_MAC_ACTIVE_TTL_DEFAULT)
    }
}

impl SharedMacDetector {
    pub fn new(grace: Duration, active_ttl: Duration) -> Self {
        Self::with_max_tracked_macs(grace, active_ttl, DEFAULT_MAX_TRACKED_MACS)
    }

    pub fn with_max_tracked_macs(
        grace: Duration,
        active_ttl: Duration,
        max_tracked_macs: usize,
    ) -> Self {
        Self {
            grace,
            active_ttl,
            max_tracked_macs: max_tracked_macs.max(1),
            by_mac: HashMap::new(),
            known_shared: HashSet::new(),
            known_shared_order: VecDeque::new(),
            live_base_macs: HashSet::new(),
        }
    }

    pub fn grace(&self) -> Duration {
        self.grace
    }

    pub fn active_ttl(&self) -> Duration {
        self.active_ttl
    }

    pub fn max_tracked_macs(&self) -> usize {
        self.max_tracked_macs
    }

    pub fn tracked_mac_count(&self) -> usize {
        self.by_mac.len()
    }

    pub fn known_shared_count(&self) -> usize {
        self.known_shared.len()
    }

    pub fn is_known_shared(&self, mac: &MacAddr) -> bool {
        self.known_shared.contains(mac)
    }

    pub fn mark_known_shared(&mut self, mac: MacAddr) {
        if self.known_shared.contains(&mac) {
            self.refresh_known_order(mac);
            self.trim_known_shared();
            return;
        }
        self.known_shared.insert(mac);
        self.known_shared_order.push_back(mac);
        self.trim_known_shared();
    }

    /// Mark a MAC that currently has live DeviceResolver base record(s) so
    /// known_shared LRU eviction never drops it.
    pub fn mark_live_base_mac(&mut self, mac: MacAddr) {
        self.live_base_macs.insert(mac);
        if self.known_shared.contains(&mac) {
            self.refresh_known_order(mac);
        }
    }

    pub fn remove_live_base_mac(&mut self, mac: MacAddr) {
        self.live_base_macs.remove(&mac);
        self.trim_known_shared();
    }

    fn refresh_known_order(&mut self, mac: MacAddr) {
        if !self.known_shared.contains(&mac) {
            return;
        }
        self.known_shared_order.retain(|m| *m != mac);
        self.known_shared_order.push_back(mac);
    }

    fn is_known_protected(&self, mac: &MacAddr) -> bool {
        self.live_base_macs.contains(mac)
            || self
                .by_mac
                .get(mac)
                .map(|state| !state.active_ips.is_empty())
                .unwrap_or(false)
    }

    fn trim_known_shared(&mut self) {
        while self.known_shared_order.len() > self.max_tracked_macs {
            let victim_pos = self
                .known_shared_order
                .iter()
                .position(|mac| !self.is_known_protected(mac));
            let Some(pos) = victim_pos else {
                // All entries are live/active; do not evict live identity.
                break;
            };
            if let Some(old) = self.known_shared_order.remove(pos) {
                self.known_shared.remove(&old);
            }
        }
    }

    fn prune_state(state: &mut MacShareState, now: Instant, ttl: Duration) {
        state
            .active_ips
            .retain(|_, last| now.saturating_duration_since(*last) <= ttl);
        if state.active_ips.len() <= 1 {
            state.shared_since = None;
        }
    }

    fn confirmed_count(state: &MacShareState) -> usize {
        let Some(since) = state.shared_since else {
            return 0;
        };
        // An IP first observed before multiple-ness was established must be
        // re-observed at/after shared_since to confirm it; this prevents a
        // transient DHCP renewal overlap (old+new) from permanently splitting
        // a single client.
        state
            .active_ips
            .values()
            .filter(|last| **last >= since)
            .count()
    }

    fn evict_oldest_mac(&mut self) {
        let victim = self
            .by_mac
            .iter()
            .min_by_key(|(_, state)| state.last_touched)
            .map(|(mac, _)| *mac);
        if let Some(victim) = victim {
            self.by_mac.remove(&victim);
        }
    }

    fn compute_shared(&mut self, mac: &MacAddr, now: Instant) -> bool {
        let state_shared = if let Some(state) = self.by_mac.get_mut(mac) {
            Self::prune_state(state, now, self.active_ttl);
            if Self::confirmed_count(state) >= 2 {
                state
                    .shared_since
                    .map(|since| now.saturating_duration_since(since) > self.grace)
                    .unwrap_or(false)
            } else {
                false
            }
        } else {
            false
        };
        let shared = state_shared || self.known_shared.contains(mac);
        if shared {
            self.mark_known_shared(*mac);
        }
        shared
    }

    /// Record an active IPv4 lease/neighbor observation for `mac`.
    pub fn observe_ipv4(&mut self, mac: MacAddr, ip: Ipv4Addr, now: Instant) -> bool {
        if !self.by_mac.contains_key(&mac) && self.by_mac.len() >= self.max_tracked_macs {
            self.evict_oldest_mac();
        }
        let state = self
            .by_mac
            .entry(mac)
            .or_insert_with(|| MacShareState::new(now));
        let last = state.active_ips.entry(ip).or_insert(now);
        // Clamp: timestamp updates never move backwards.
        if now > *last {
            *last = now;
        }
        if now > state.last_touched {
            state.last_touched = now;
        }
        Self::prune_state(state, now, self.active_ttl);
        if state.active_ips.len() > 1 {
            if state.shared_since.is_none() {
                // Clamp shared_since to the newest active timestamp so an
                // out-of-order older observation cannot move it backwards.
                let since = state.active_ips.values().copied().max().unwrap_or(now);
                state.shared_since = Some(since);
            }
        } else {
            state.shared_since = None;
        }
        self.compute_shared(&mac, now)
    }

    /// Remove one IPv4 observation (DHCP RELEASE / NUD FAILED). Sticky
    /// known-shared state is intentionally preserved.
    pub fn remove_ipv4(&mut self, mac: MacAddr, ip: Ipv4Addr) -> bool {
        let Some(state) = self.by_mac.get_mut(&mac) else {
            return false;
        };
        let removed = state.active_ips.remove(&ip).is_some();
        if state.active_ips.len() <= 1 {
            state.shared_since = None;
        }
        if state.active_ips.is_empty() {
            self.by_mac.remove(&mac);
        }
        removed
    }

    /// Whether `mac` is currently/stickily shared beyond the grace threshold.
    pub fn is_shared(&mut self, mac: &MacAddr, now: Instant) -> bool {
        self.compute_shared(mac, now)
    }

    /// Active IPv4 set for `mac` after pruning stale observations.
    pub fn active_ipv4s(&mut self, mac: &MacAddr, now: Instant) -> Vec<Ipv4Addr> {
        let Some(state) = self.by_mac.get_mut(mac) else {
            return Vec::new();
        };
        Self::prune_state(state, now, self.active_ttl);
        let mut ips: Vec<Ipv4Addr> = state.active_ips.keys().copied().collect();
        ips.sort();
        if ips.is_empty() {
            self.by_mac.remove(mac);
        }
        ips
    }

    /// Macs currently tracked (after pruning) whose active IPv4 count is >1
    /// or that are stickily known shared with active state.
    pub fn candidate_shared_macs(&mut self, now: Instant) -> Vec<MacAddr> {
        let ttl = self.active_ttl;
        let known: HashSet<MacAddr> = self.known_shared.clone();
        let mut empty = Vec::new();
        let mut macs = Vec::new();
        for (mac, state) in self.by_mac.iter_mut() {
            Self::prune_state(state, now, ttl);
            if state.active_ips.is_empty() {
                empty.push(*mac);
            } else if state.active_ips.len() > 1 || known.contains(mac) {
                macs.push(*mac);
            }
        }
        for mac in empty {
            self.by_mac.remove(&mac);
        }
        macs.sort();
        macs
    }

    pub fn forget_mac(&mut self, mac: &MacAddr) {
        self.by_mac.remove(mac);
        self.known_shared.remove(mac);
        self.known_shared_order.retain(|m| m != mac);
        self.live_base_macs.remove(mac);
    }
}
