//! Internal RPC handlers (10 methods, never exposed on `:9530`) and the
//! in-process Tokio background scheduler.
//!
//! NON-NEGOTIABLE INVARIANTS:
//! - NEVER run `fw4 reload` or `dnsmasq restart` on any scheduled path.
//! - NEVER block a trusted proxy (`trusted_proxies.json`) in `rpc_logevent` auto-ban.
//! - Stay 100% passive when `dispatcher.cfg.read_only` (`--read-only` shadow mode).
//! - Keep every tmpfs/flash file and in-memory buffer strictly bounded.

mod appstats;
mod honk_poll;
mod maintenance;
mod parsers;
mod presence;
mod runner;

#[cfg(test)]
mod tests;

use std::net::{IpAddr, Ipv4Addr};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub(crate) use appstats::appstats_memory_ledger;
#[cfg(test)]
pub(crate) use appstats::{set_appstats_memory_ledger_for_test, FlowDeltaEvent};
pub(crate) use presence::ApBandSnapshot;
pub use runner::spawn_background_schedulers;

pub(super) const FLASH_CHECKPOINT_SEC: u64 = 900;
pub(super) const PRESENCE_MAX_EVENTS: usize = 300;
pub(super) const RINGLOG_TMP_FLUSH_SEC: u64 = 10;

/// RAII drop guard that unconditionally clears an `AtomicBool` flag on exit, panic, or task abort.
pub(super) struct AtomicFlagReset(pub(super) Arc<AtomicBool>);

impl Drop for AtomicFlagReset {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub(super) fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub(super) fn parse_canonical_ip(raw: &str) -> Option<IpAddr> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let addr = IpAddr::from_str(trimmed).ok()?;
    match addr {
        IpAddr::V6(v6) => Some(v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(IpAddr::V6(v6))),
        IpAddr::V4(v4) => Some(IpAddr::V4(v4)),
    }
}

pub(super) fn is_valid_ipv4_str(s: &str) -> bool {
    Ipv4Addr::from_str(s).is_ok()
}
