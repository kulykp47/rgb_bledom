use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Default throttle window matching `js/ble.js` (60–80ms window -> 70ms).
pub const DEFAULT_THROTTLE_MS: u64 = 70;
/// Minimum trailing timer delay matching `js/ble.js` (`Math.max(10, throttleMs - elapsed)`).
pub const MIN_TRAILING_DELAY_MS: u64 = 10;
/// Maximum buffered packets in the serialized write queue before dropping oldest.
pub const MAX_QUEUE_LEN: usize = 12;

/// Deterministic serialized GATT write scheduler with leading + trailing edge throttling.
///
/// Guarantees that:
/// - Leading-edge updates fire immediately when the window has elapsed and the queue is idle.
/// - Rapid updates (dragging the color wheel or slider) coalesce into a single trailing packet
///   so the final value on pointer release is always delivered.
/// - Immediate commands (power ON/OFF, presets, calibration) can cancel stale throttled writes.
#[derive(Debug)]
pub struct WriteScheduler {
    throttle_window: Duration,
    min_trailing_delay: Duration,
    max_queue_len: usize,
    queue: VecDeque<Vec<u8>>,
    pending_throttled: Option<Vec<u8>>,
    trailing_deadline: Option<Instant>,
    last_throttle_send: Option<Instant>,
}

impl Default for WriteScheduler {
    fn default() -> Self {
        Self::new(
            Duration::from_millis(DEFAULT_THROTTLE_MS),
            Duration::from_millis(MIN_TRAILING_DELAY_MS),
            MAX_QUEUE_LEN,
        )
    }
}

impl WriteScheduler {
    pub fn new(
        throttle_window: Duration,
        min_trailing_delay: Duration,
        max_queue_len: usize,
    ) -> Self {
        Self {
            throttle_window,
            min_trailing_delay,
            max_queue_len: max_queue_len.max(1),
            queue: VecDeque::new(),
            pending_throttled: None,
            trailing_deadline: None,
            last_throttle_send: None,
        }
    }

    /// Enqueues an immediate command, optionally cancelling any pending throttled packet.
    pub fn enqueue_immediate(&mut self, bytes: Vec<u8>, cancel_pending: bool) {
        if cancel_pending {
            self.pending_throttled = None;
            self.trailing_deadline = None;
        }
        self.push_bounded(bytes);
    }

    /// Enqueues a streaming update using 70ms leading + trailing edge throttling.
    pub fn enqueue_throttled(&mut self, bytes: Vec<u8>, now: Instant) {
        let elapsed = self
            .last_throttle_send
            .map(|ts| now.saturating_duration_since(ts))
            .unwrap_or(self.throttle_window);

        if elapsed >= self.throttle_window
            && self.trailing_deadline.is_none()
            && self.queue.is_empty()
        {
            self.last_throttle_send = Some(now);
            self.push_bounded(bytes);
            return;
        }

        self.pending_throttled = Some(bytes);
        if self.trailing_deadline.is_none() {
            let remaining = self.throttle_window.saturating_sub(elapsed);
            let delay = remaining.max(self.min_trailing_delay);
            self.trailing_deadline = Some(now + delay);
        }
    }

    /// Moves any due trailing-edge packet into the serialized FIFO queue.
    pub fn flush_due_trailing(&mut self, now: Instant) {
        if let Some(deadline) = self.trailing_deadline
            && now >= deadline
        {
            self.trailing_deadline = None;
            if let Some(bytes) = self.pending_throttled.take() {
                self.last_throttle_send = Some(now);
                self.push_bounded(bytes);
            }
        }
    }

    /// Pops the next packet ready to transmit after flushing any due trailing update.
    pub fn pop_next(&mut self, now: Instant) -> Option<Vec<u8>> {
        self.flush_due_trailing(now);
        self.queue.pop_front()
    }

    /// Returns the next timestamp when a pending trailing packet becomes ready.
    pub fn next_trailing_deadline(&self) -> Option<Instant> {
        self.trailing_deadline
    }

    /// Clears all queued and pending throttled packets (called on disconnect/reconnect).
    pub fn clear(&mut self) {
        self.queue.clear();
        self.pending_throttled = None;
        self.trailing_deadline = None;
    }

    #[cfg(test)]
    pub fn queue_len(&self) -> usize {
        self.queue.len()
    }

    fn push_bounded(&mut self, bytes: Vec<u8>) {
        while self.queue.len() >= self.max_queue_len {
            self.queue.pop_front();
        }
        self.queue.push_back(bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leading_and_trailing_edge_delivers_final_value() {
        let mut sched = WriteScheduler::default();
        let t0 = Instant::now();

        // First call fires immediately (leading edge)
        sched.enqueue_throttled(vec![1], t0);
        assert_eq!(sched.pop_next(t0), Some(vec![1]));
        assert_eq!(sched.next_trailing_deadline(), None);

        // Rapid drag updates within 70ms coalesce into the latest value
        sched.enqueue_throttled(vec![2], t0 + Duration::from_millis(10));
        sched.enqueue_throttled(vec![3], t0 + Duration::from_millis(25));
        sched.enqueue_throttled(vec![4], t0 + Duration::from_millis(45));

        assert_eq!(sched.pop_next(t0 + Duration::from_millis(50)), None);
        let deadline = sched.next_trailing_deadline().expect("trailing timer armed");
        assert!(deadline >= t0 + Duration::from_millis(70));

        // Once trailing deadline arrives, the FINAL value (4) is delivered
        assert_eq!(sched.pop_next(deadline), Some(vec![4]));
        assert_eq!(sched.pop_next(deadline), None);
    }

    #[test]
    fn immediate_command_cancels_stale_pending_throttled() {
        let mut sched = WriteScheduler::default();
        let t0 = Instant::now();

        sched.enqueue_throttled(vec![10], t0);
        assert_eq!(sched.pop_next(t0), Some(vec![10]));

        // Pending drag update
        sched.enqueue_throttled(vec![20], t0 + Duration::from_millis(15));
        assert!(sched.next_trailing_deadline().is_some());

        // User clicks Power OFF -> cancels stale throttled color update
        sched.enqueue_immediate(vec![0xCC, 0x24, 0x33], true);
        assert_eq!(sched.next_trailing_deadline(), None);
        assert_eq!(
            sched.pop_next(t0 + Duration::from_millis(100)),
            Some(vec![0xCC, 0x24, 0x33])
        );
        assert_eq!(sched.pop_next(t0 + Duration::from_millis(200)), None);
    }

    #[test]
    fn bounded_queue_drops_oldest_when_exceeding_cap() {
        let mut sched = WriteScheduler::new(
            Duration::from_millis(70),
            Duration::from_millis(10),
            12,
        );
        let now = Instant::now();

        for i in 0u8..16 {
            sched.enqueue_immediate(vec![i], false);
        }
        assert_eq!(sched.queue_len(), 12);
        // Oldest 4 packets (0..=3) were evicted; next popped is 4
        assert_eq!(sched.pop_next(now), Some(vec![4]));
    }
}
