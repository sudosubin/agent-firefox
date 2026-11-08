use serde_json::{Value, json};
use std::{
    fmt,
    time::{SystemTime, UNIX_EPOCH},
};

pub mod constants;
pub use constants::*;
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
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Optional<T>(pub Option<T>);
impl<T> Default for Optional<T> {
    fn default() -> Self {
        Self(None)
    }
}
impl<T> Optional<T> {
    pub fn is_none(&self) -> bool {
        self.0.is_none()
    }
    pub fn get(&self) -> Option<&T> {
        self.0.as_ref()
    }
}
impl<T> From<Option<T>> for Optional<T> {
    fn from(value: Option<T>) -> Self {
        Self(value)
    }
}
/// Present wire value; `Optional::default()` is omission.
pub fn some<T>(value: impl Into<T>) -> Optional<T> {
    Optional(Some(value.into()))
}
impl<'de, T: Deserialize<'de>> Deserialize<'de> for Optional<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        // Missing fields use Default. Present null is not the same as omission.
        T::deserialize(d).map(|value| Self(Some(value)))
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct SafeInteger(pub u64);
impl SafeInteger {
    pub const MAX: u64 = 9_007_199_254_740_991;
}
impl TryFrom<u64> for SafeInteger {
    type Error = &'static str;
    fn try_from(value: u64) -> std::result::Result<Self, Self::Error> {
        if value <= Self::MAX {
            Ok(Self(value))
        } else {
            Err("integer exceeds JavaScript safe range")
        }
    }
}
impl From<SafeInteger> for u64 {
    fn from(value: SafeInteger) -> Self {
        value.0
    }
}
literal!(Yes, true, bool);
literal!(No, false, bool);
literal!(Client, "client", String);
literal!(RpcTag, "rpc", String);
literal!(HelloTag, "hello", String);
literal!(ResultTag, "result", String);

/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DocumentSnapshot {
    pub document_id: String,
    pub entries: Vec<SnapshotEntry>,
    pub truncated: bool,
    pub visited: SafeInteger,
}
