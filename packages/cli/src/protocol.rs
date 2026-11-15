use serde_json::{Value, json};
use std::{
    fmt,
    time::{SystemTime, UNIX_EPOCH},
};

pub mod constants;
pub use constants::*;
// Requests are built and decoded through these DTOs; result payloads are forwarded as raw bytes.
pub mod dto;
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone)]
pub struct Error {
    pub code: String,
    pub message: String,
    pub effect: Option<&'static str>,
    pub details: Option<Box<Value>>,
}
impl Error {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            effect: None,
            details: None,
        }
    }
    pub fn unknown(code: &str, message: &str) -> Self {
        Self {
            effect: Some("unknown"),
            ..Self::new(code, message)
        }
    }
    pub fn response(&self) -> Value {
        let mut e = json!({"code": self.code, "message": self.message});
        if let Some(v) = self.effect {
            e["effect_state"] = json!(v);
        }
        if let Some(v) = &self.details {
            e["details"] = v.as_ref().clone();
        }
        json!({"success": false, "error": e})
    }
    pub fn from_response(response: &Value) -> Self {
        let v = &response["error"];
        Self {
            code: v["code"].as_str().unwrap_or("invalid_protocol").into(),
            message: v["message"]
                .as_str()
                .unwrap_or("Invalid error response")
                .into(),
            effect: match v["effect_state"].as_str() {
                Some("unknown") => Some("unknown"),
                Some("none") => Some("none"),
                _ => None,
            },
            details: v.get("details").cloned().map(Box::new),
        }
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self::new("io_error", e.to_string())
    }
}
impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        invalid(e.to_string())
    }
}
/// A usage error: the CLI exits 2 and nothing was sent.
pub fn invalid(message: impl Into<String>) -> Error {
    Error::new("invalid_arguments", message)
}
pub fn require(ok: bool, message: &str) -> Result<()> {
    if ok { Ok(()) } else { Err(invalid(message)) }
}
pub fn uid() -> u32 {
    rustix::process::getuid().as_raw()
}
/// Milliseconds since the Unix epoch; a clock set before 1970 reads 0 instead of panicking.
pub fn now() -> u64 {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    u64::try_from(millis).unwrap_or(u64::MAX)
}
/// A random hyphenated UUID v4.
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
/// A UUID v4 as 32 hex digits, for boundary nonces and secret tokens.
pub fn nonce() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
pub fn success(value: Value) -> Value {
    json!({"success": true, "data": value})
}
