//! L2 module supervisor state machine: exponential respawn backoff (1s -> 2s ->
//! 4s -> ... capped at 60s) and a circuit breaker that opens after 5 crashes
//! within a 120-second sliding window.

use std::collections::VecDeque;
use std::time::Instant;

use serde::{Deserialize, Serialize};

/// Monotonic clock source for `Supervisor` timestamps. Callers MUST use a
/// monotonic source such as `Instant`-based `now_secs()` rather than wall clock
/// time so NTP/clock jumps cannot corrupt the crash sliding window.
#[derive(Debug, Clone)]
pub struct MonotonicClock {
    origin: Instant,
}

impl MonotonicClock {
    pub fn new() -> Self {
        Self {
            origin: Instant::now(),
        }
    }

    pub fn now_secs(&self) -> u64 {
        self.origin.elapsed().as_secs()
    }
}

impl Default for MonotonicClock {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SupervisorPolicy {
    pub initial_backoff_secs: u64,
    pub max_backoff_secs: u64,
    pub circuit_breaker_crashes: usize,
    pub circuit_breaker_window_secs: u64,
}

impl Default for SupervisorPolicy {
    fn default() -> Self {
        Self {
            initial_backoff_secs: 1,
            max_backoff_secs: 60,
            circuit_breaker_crashes: 5,
            circuit_breaker_window_secs: 120,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case")]
pub enum SupervisorDecision {
    RestartAfter {
        delay_secs: u64,
        crashes_in_window: usize,
    },
    CircuitOpen {
        crashes_in_window: usize,
        window_secs: u64,
    },
}

#[derive(Debug, Clone)]
pub struct Supervisor {
    policy: SupervisorPolicy,
    consecutive_crashes: u32,
    crash_times: VecDeque<u64>,
    tripped: bool,
    circuit_opened_at: Option<u64>,
    next_restart_at: Option<u64>,
}

impl Default for Supervisor {
    fn default() -> Self {
        Self::new(SupervisorPolicy::default())
    }
}

impl Supervisor {
    pub fn new(policy: SupervisorPolicy) -> Self {
        Self {
            policy,
            consecutive_crashes: 0,
            crash_times: VecDeque::new(),
            tripped: false,
            circuit_opened_at: None,
            next_restart_at: None,
        }
    }

    pub fn policy(&self) -> &SupervisorPolicy {
        &self.policy
    }

    pub fn is_tripped(&self) -> bool {
        self.tripped
    }

    pub fn circuit_opened_at(&self) -> Option<u64> {
        self.circuit_opened_at
    }

    pub fn next_restart_at(&self) -> Option<u64> {
        self.next_restart_at
    }

    pub fn consecutive_crashes(&self) -> u32 {
        self.consecutive_crashes
    }

    /// Returns `true` when the circuit breaker is open and at least
    /// `cooldown_secs` have elapsed since it tripped.
    pub fn circuit_cooldown_elapsed(&self, now_secs: u64, cooldown_secs: u64) -> bool {
        self.tripped
            && self
                .circuit_opened_at
                .is_some_and(|opened| now_secs >= opened.saturating_add(cooldown_secs))
    }

    /// Clear an open circuit breaker and its crash window after cooldown so the
    /// module receives a clean probe restart attempt.
    pub fn reset_circuit_for_probe(&mut self) {
        self.consecutive_crashes = 0;
        self.crash_times.clear();
        self.tripped = false;
        self.circuit_opened_at = None;
        self.next_restart_at = None;
    }

    /// Returns `true` when the module is eligible to restart at `now_secs`
    /// (circuit is closed and any scheduled exponential backoff has elapsed).
    pub fn next_restart_due(&self, now_secs: u64) -> bool {
        if self.tripped {
            return false;
        }
        self.next_restart_at
            .is_none_or(|deadline| now_secs >= deadline)
    }

    pub fn next_backoff_secs(&self) -> u64 {
        let shift = self.consecutive_crashes.min(63);
        let factor = 1u64.checked_shl(shift).unwrap_or(u64::MAX);
        self.policy
            .initial_backoff_secs
            .saturating_mul(factor)
            .min(self.policy.max_backoff_secs)
    }

    fn prune_crashes(&mut self, now_secs: u64) {
        while let Some(&ts) = self.crash_times.front() {
            if now_secs.saturating_sub(ts) > self.policy.circuit_breaker_window_secs {
                self.crash_times.pop_front();
            } else {
                break;
            }
        }
    }

    pub fn crashes_in_window(&mut self, now_secs: u64) -> usize {
        self.prune_crashes(now_secs);
        self.crash_times.len()
    }

    /// Record a crash at `now_secs` and decide whether to restart after a backoff
    /// or keep the circuit open. The first crash yields `initial_backoff_secs`
    /// (1s), then 2s, 4s, ..., capped at `max_backoff_secs` (60s).
    pub fn record_crash(&mut self, now_secs: u64) -> SupervisorDecision {
        // Circuit breaker is sticky once opened; keep returning CircuitOpen
        // until cooldown probe or an operator calls reset().
        if self.tripped {
            let crashes_in_window = self.crashes_in_window(now_secs);
            return SupervisorDecision::CircuitOpen {
                crashes_in_window,
                window_secs: self.policy.circuit_breaker_window_secs,
            };
        }
        self.prune_crashes(now_secs);
        self.crash_times.push_back(now_secs);
        self.consecutive_crashes = self.consecutive_crashes.saturating_add(1);
        let crashes_in_window = self.crash_times.len();
        if self.policy.circuit_breaker_crashes > 0
            && crashes_in_window >= self.policy.circuit_breaker_crashes
        {
            self.tripped = true;
            self.circuit_opened_at = Some(now_secs);
            self.next_restart_at = None;
            return SupervisorDecision::CircuitOpen {
                crashes_in_window,
                window_secs: self.policy.circuit_breaker_window_secs,
            };
        }
        // Backoff for the N-th crash: initial * 2^(N-1), capped at max.
        let shift = self.consecutive_crashes.saturating_sub(1).min(63);
        let factor = 1u64.checked_shl(shift).unwrap_or(u64::MAX);
        let delay_secs = self
            .policy
            .initial_backoff_secs
            .saturating_mul(factor)
            .min(self.policy.max_backoff_secs);
        self.next_restart_at = Some(now_secs.saturating_add(delay_secs));
        SupervisorDecision::RestartAfter {
            delay_secs,
            crashes_in_window,
        }
    }

    /// Record a successful start/stable run: reset the exponential backoff while
    /// preserving the rolling crash history for the circuit breaker window.
    pub fn record_healthy(&mut self) {
        self.consecutive_crashes = 0;
        self.next_restart_at = None;
    }

    /// Clear circuit breaker state and all failure history (manual operator reset).
    pub fn reset(&mut self) {
        self.consecutive_crashes = 0;
        self.crash_times.clear();
        self.tripped = false;
        self.circuit_opened_at = None;
        self.next_restart_at = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_next_restart_due_honors_exponential_backoff() {
        let mut sup = Supervisor::default();
        assert!(sup.next_restart_due(10));

        // 1st crash at t=10 -> 1s backoff (due at t=11).
        assert_eq!(
            sup.record_crash(10),
            SupervisorDecision::RestartAfter {
                delay_secs: 1,
                crashes_in_window: 1,
            }
        );
        assert_eq!(sup.next_restart_at(), Some(11));
        assert!(!sup.next_restart_due(10));
        assert!(sup.next_restart_due(11));

        // 2nd crash at t=11 -> 2s backoff (due at t=13).
        assert_eq!(
            sup.record_crash(11),
            SupervisorDecision::RestartAfter {
                delay_secs: 2,
                crashes_in_window: 2,
            }
        );
        assert_eq!(sup.next_restart_at(), Some(13));
        assert!(!sup.next_restart_due(12));
        assert!(sup.next_restart_due(13));

        // 3rd crash at t=13 -> 4s backoff (due at t=17).
        assert_eq!(
            sup.record_crash(13),
            SupervisorDecision::RestartAfter {
                delay_secs: 4,
                crashes_in_window: 3,
            }
        );
        assert!(!sup.next_restart_due(16));
        assert!(sup.next_restart_due(17));

        // Healthy run clears pending backoff deadline and consecutive counter.
        sup.record_healthy();
        assert_eq!(sup.next_restart_at(), None);
        assert!(sup.next_restart_due(14));
    }

    #[test]
    fn test_circuit_cooldown_elapsed_and_reset_for_probe() {
        let mut sup = Supervisor::default();
        assert!(!sup.circuit_cooldown_elapsed(500, 300));

        for t in [10, 20, 30, 40] {
            assert!(matches!(
                sup.record_crash(t),
                SupervisorDecision::RestartAfter { .. }
            ));
        }
        // 5th crash at t=50 trips circuit breaker.
        assert!(matches!(
            sup.record_crash(50),
            SupervisorDecision::CircuitOpen { .. }
        ));
        assert!(sup.is_tripped());
        assert_eq!(sup.circuit_opened_at(), Some(50));
        assert!(!sup.next_restart_due(500));

        // Extra crash while tripped must NOT push circuit_opened_at forward.
        assert!(matches!(
            sup.record_crash(200),
            SupervisorDecision::CircuitOpen { .. }
        ));
        assert_eq!(sup.circuit_opened_at(), Some(50));

        // Cooldown is 300s from t=50 -> elapses at t=350.
        assert!(!sup.circuit_cooldown_elapsed(49, 300));
        assert!(!sup.circuit_cooldown_elapsed(349, 300));
        assert!(sup.circuit_cooldown_elapsed(350, 300));
        assert!(sup.circuit_cooldown_elapsed(600, 300));

        // Resetting for probe clears tripped state, crash window, and backoff.
        sup.reset_circuit_for_probe();
        assert!(!sup.is_tripped());
        assert_eq!(sup.circuit_opened_at(), None);
        assert_eq!(sup.next_restart_at(), None);
        assert_eq!(sup.consecutive_crashes(), 0);
        assert_eq!(sup.crashes_in_window(350), 0);
        assert!(sup.next_restart_due(350));
        assert!(!sup.circuit_cooldown_elapsed(350, 300));

        // First crash after probe reset starts fresh at 1s backoff.
        assert_eq!(
            sup.record_crash(355),
            SupervisorDecision::RestartAfter {
                delay_secs: 1,
                crashes_in_window: 1,
            }
        );
    }
}
