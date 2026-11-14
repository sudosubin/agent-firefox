use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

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
