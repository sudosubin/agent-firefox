use serde::Serialize;
use serde_json::Value;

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
