//! state save/load/list/clear: cookies and storage of one origin.
use crate::commands::spec::name;
use crate::{
    cli::Parsed,
    commands::store::*,
    protocol::{
        dto::{Args, CookieInput, some},
        *,
    },
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::path::PathBuf;

/// KEY of an untrusted reply, moved out (Null when absent or not an object).
fn take(mut reply: Value, key: &str) -> Value {
    reply.get_mut(key).map(Value::take).unwrap_or_default()
}
