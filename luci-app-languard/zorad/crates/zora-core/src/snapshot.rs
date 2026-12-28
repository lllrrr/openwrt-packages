//! Strict-freshness `arc-swap` Snapshot Hub for heavy read-only telemetry RPCs.
//!
//! Fast path is completely lock-free (`ArcSwapOption::load_full`). When a slot is
//! empty or older than `SNAPSHOT_TTL` (1 second), a single-flight `tokio::sync::Mutex`
//! serializes callers and synchronously awaits fresh computation BEFORE returning —
//! guaranteeing zero stale first frames and zero multi-second idle backoff.
//!
//! Only the 4 heavy telemetry RPCs (`proxymap`, `liveflows`, `trafficlive`,
//! `modules_snapshot`) use `SnapshotHub`. All strong-consistency RPCs bypass it.

use std::future::Future;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use arc_swap::ArcSwapOption;
use serde_json::Value;
use tokio::sync::Mutex as AsyncMutex;

/// Maximum age of a cached telemetry snapshot before synchronous recomputation.
pub const SNAPSHOT_TTL: Duration = Duration::from_secs(1);

/// Hard upper bound on distinct parameter keys per keyed telemetry RPC.
const MAX_KEYED_SLOTS: usize = 4;

#[derive(Debug)]
struct TimedSnapshot {
    payload: Arc<Value>,
    fetched_at: Instant,
}

/// Lock-free read slot with single-flight synchronous refresh on TTL expiry.
#[derive(Debug)]
pub struct SnapshotSlot {
    slot: ArcSwapOption<TimedSnapshot>,
    refresh_lock: Arc<AsyncMutex<()>>,
}

impl Default for SnapshotSlot {
    fn default() -> Self {
        Self::new()
    }
}

impl SnapshotSlot {
    pub fn new() -> Self {
        Self {
            slot: ArcSwapOption::from(None),
            refresh_lock: Arc::new(AsyncMutex::new(())),
        }
    }

    /// Returns a fresh snapshot (`age <= SNAPSHOT_TTL`) lock-free, or synchronously
    /// computes and stores a new snapshot under single-flight serialization.
    pub async fn get_or_refresh<F, Fut>(&self, compute: F) -> Value
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Value>,
    {
        if let Some(snap) = self.slot.load_full() {
            if snap.fetched_at.elapsed() <= SNAPSHOT_TTL {
                return (*snap.payload).clone();
            }
        }

        let _guard = self.refresh_lock.lock().await;

        // Re-check freshness after acquiring the single-flight lock.
        if let Some(snap) = self.slot.load_full() {
            if snap.fetched_at.elapsed() <= SNAPSHOT_TTL {
                return (*snap.payload).clone();
            }
        }

        // Box the slow-path future so nested heavy RPC state machines never blow small
        // worker-thread stacks (e.g. musl OpenWrt or debug test threads).
        let payload = Box::pin(compute()).await;
        let fresh = Arc::new(TimedSnapshot {
            payload: Arc::new(payload.clone()),
            fetched_at: Instant::now(),
        });
        self.slot.store(Some(fresh));
        payload
    }

    /// Immediately invalidates the cached snapshot.
    pub fn clear(&self) {
        self.slot.store(None);
    }
}

/// Bounded (max 4 keys) LRU collection of `SnapshotSlot`s for parameterized RPCs.
#[derive(Debug, Default)]
pub struct KeyedSnapshotSlots {
    entries: StdMutex<Vec<(String, Arc<SnapshotSlot>)>>,
}

impl KeyedSnapshotSlots {
    pub fn new() -> Self {
        Self::default()
    }

    fn slot_for(&self, key: &str) -> Arc<SnapshotSlot> {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(pos) = guard.iter().position(|(k, _)| k == key) {
            let entry = guard.remove(pos);
            let slot = Arc::clone(&entry.1);
            guard.push(entry);
            return slot;
        }
        if guard.len() >= MAX_KEYED_SLOTS {
            guard.remove(0);
        }
        let slot = Arc::new(SnapshotSlot::new());
        guard.push((key.to_string(), Arc::clone(&slot)));
        slot
    }

    pub async fn get_or_refresh<F, Fut>(&self, key: &str, compute: F) -> Value
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Value>,
    {
        let slot = self.slot_for(key);
        slot.get_or_refresh(compute).await
    }

    pub fn clear(&self) {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        for (_, slot) in guard.iter() {
            slot.clear();
        }
        guard.clear();
    }

    pub fn len(&self) -> usize {
        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Telemetry snapshot cache restricted exclusively to the 4 heavy read-only RPCs.
#[derive(Debug, Default)]
pub struct SnapshotHub {
    pub proxymap: SnapshotSlot,
    pub liveflows: KeyedSnapshotSlots,
    pub trafficlive: KeyedSnapshotSlots,
    pub modules_snapshot: KeyedSnapshotSlots,
}

impl SnapshotHub {
    pub fn new() -> Self {
        Self::default()
    }

    /// Immediately clears all cached telemetry slots (used on memory pressure).
    pub fn clear(&self) {
        self.proxymap.clear();
        self.liveflows.clear();
        self.trafficlive.clear();
        self.modules_snapshot.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn snapshot_hub_hits_within_ttl_refreshes_synchronously_after_ttl_and_clears() {
        let hub = SnapshotHub::new();
        let calls = Arc::new(AtomicUsize::new(0));

        let compute = || {
            let calls = Arc::clone(&calls);
            async move {
                let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
                json!({ "seq": n })
            }
        };

        // Cold miss computes synchronously (never returns stale/empty first frame).
        let v1 = hub.proxymap.get_or_refresh(compute).await;
        assert_eq!(v1["seq"], 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Immediate second call within 1s hits lock-free cache.
        let v2 = hub.proxymap.get_or_refresh(compute).await;
        assert_eq!(v2["seq"], 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // After > 1s TTL, next call MUST synchronously recompute BEFORE returning.
        tokio::time::sleep(SNAPSHOT_TTL + Duration::from_millis(60)).await;
        let v3 = hub.proxymap.get_or_refresh(compute).await;
        assert_eq!(v3["seq"], 2);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        // clear() immediately invalidates even within TTL.
        hub.clear();
        let v4 = hub.proxymap.get_or_refresh(compute).await;
        assert_eq!(v4["seq"], 3);
        assert_eq!(calls.load(Ordering::SeqCst), 3);

        // KeyedSnapshotSlots enforces bounded max 4 keys.
        for i in 0..6 {
            let key = format!("k{i}");
            let v = hub
                .liveflows
                .get_or_refresh(&key, || async move { json!({ "k": i }) })
                .await;
            assert_eq!(v["k"], i);
        }
        assert_eq!(hub.liveflows.len(), MAX_KEYED_SLOTS);
        hub.clear();
        assert!(hub.liveflows.is_empty());
    }
}
