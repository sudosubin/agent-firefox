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

pub(crate) fn state_path(name: &str) -> Result<PathBuf> {
    if name.contains('/') || name.ends_with(".json") {
        return crate::files::absolute(name);
    }
    valid_name(name)?;
    Ok(dir("states")?.join(format!("{name}.json")))
}
pub(crate) fn save(p: &Parsed) -> Result<Value> {
    let path = state_path(p.name.as_deref().unwrap_or(""))?;
    let url = send(
        p,
        name::GET,
        Args {
            field: some("url"),
            ..Args::default()
        },
    )?["value"]
        .as_str()
        .unwrap_or("")
        .to_owned();
    let cookies = take(
        send(
            p,
            name::COOKIES,
            Args {
                action: some("get"),
                ..Args::default()
            },
        )?,
        "cookies",
    );
    let storage = |area: &str| {
        send(
            p,
            name::STORAGE,
            Args {
                storage: some(area),
                action: some("get"),
                ..Args::default()
            },
        )
        .map(|v| take(v, "value"))
    };
    let count = cookies.as_array().map_or(0, Vec::len);
    let origin = origin(&url);
    let mut state = Map::new();
    state.insert("version".into(), json!(1));
    state.insert("url".into(), Value::String(url));
    state.insert("origin".into(), json!(origin));
    state.insert("savedAt".into(), json!(now()));
    state.insert("cookies".into(), cookies);
    state.insert("localStorage".into(), storage("local")?);
    state.insert("sessionStorage".into(), storage("session")?);
    write_private(&path, &serde_json::to_vec_pretty(&state)?)?;
    Ok(json!({"path": path, "origin": origin, "cookies": count}))
}
/// KEY of an untrusted reply, moved out (Null when absent or not an object).
fn take(mut reply: Value, key: &str) -> Value {
    reply.get_mut(key).map(Value::take).unwrap_or_default()
}
