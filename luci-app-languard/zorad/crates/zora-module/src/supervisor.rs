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
        }
    }

    pub fn policy(&self) -> &SupervisorPolicy {
        &self.policy
    }

    pub fn is_tripped(&self) -> bool {
        self.tripped
    }

    pub fn consecutive_crashes(&self) -> u32 {
        self.consecutive_crashes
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
        // until an operator explicitly calls reset().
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
        SupervisorDecision::RestartAfter {
            delay_secs,
            crashes_in_window,
        }
    }

    /// Record a successful start/stable run: reset the exponential backoff while
    /// preserving the rolling crash history for the circuit breaker window.
    pub fn record_healthy(&mut self) {
        self.consecutive_crashes = 0;
    }

    /// Clear circuit breaker state and all failure history (manual operator reset).
    pub fn reset(&mut self) {
        self.consecutive_crashes = 0;
        self.crash_times.clear();
        self.tripped = false;
    }
}
