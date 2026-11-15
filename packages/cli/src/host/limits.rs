use serde::Serialize;
use serde_json::Value;

/// Fixed budgets of one native host (one Firefox profile).
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Limits {
    /// Concurrent CLI connections.
    pub connections: usize,
    /// Sessions bound to this profile.
    pub bindings: usize,
    /// Extension results held while their CLI caller drains them.
    #[serde(rename = "responseSlots")]
    pub responses: usize,
    /// Outbound frames and in-flight operations (one per session).
    pub queue: usize,
    pub handshake_ms: u64,
    #[serde(rename = "partialFrameMs")]
    pub frame_ms: u64,
    pub write_ms: u64,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            connections: 128,
            bindings: 4096,
            responses: 4,
            queue: 8,
            handshake_ms: 5000,
            frame_ms: 5000,
            write_ms: 5000,
        }
    }
}
impl Limits {
    pub fn json(self) -> Value {
        serde_json::to_value(self).expect("limits serialize")
    }
}
