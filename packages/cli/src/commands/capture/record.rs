//! record (WebM) and trace.
use crate::commands::spec::name;
use crate::{
    cli::Parsed,
    commands::store::{dir, write_private},
    protocol::{
        dto::{Args, some},
        *,
    },
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Map, Value, json};
use std::{fs, path::PathBuf};

pub(crate) fn record_start(p: &Parsed, path: &str, url: Option<&str>) -> Result<Value> {
    let path = crate::files::absolute(path)?;
    let text = path
        .to_str()
        .ok_or_else(|| Error::new("invalid_output", "Non-UTF8 output"))?;
    crate::files::assert_output(text, false)?;
    if let Some(url) = url {
        p.request(
            name::OPEN,
            Args {
                url: some(url),
                ..Args::default()
            },
        )?;
    }
    let started = p.request(name::RECORD_START, Args::default())?;
    write_private(&recording_marker(&p.flags.session)?, text.as_bytes())?;
    Ok(json!({"recording": true, "path": path, "fps": started["fps"]}))
}
/// Where record start leaves its PATH for record stop.
fn recording_marker(session: &str) -> Result<PathBuf> {
    Ok(dir("recordings")?.join(format!("{session}.path")))
}
/// A recording's PATH marker, which `doctor --fix` removes once stale.
pub(crate) fn is_recording_marker(name: &str) -> bool {
    name.ends_with(".path")
}
pub(crate) fn record_stop(p: &Parsed, path: Option<&str>) -> Result<Value> {
    let started = fs::read_to_string(recording_marker(&p.flags.session)?).ok();
    save_artifact(p, "record", path.map(str::to_owned).or(started))
}
pub(crate) fn trace_stop(p: &Parsed, path: Option<&str>) -> Result<Value> {
    save_artifact(p, "trace", path.map(str::to_owned))
}
/// Fetches the stopped artifact and writes it privately, to PATH or under `artifacts/`.
fn save_artifact(p: &Parsed, prefix: &str, path: Option<String>) -> Result<Value> {
    let mut data = p.request(p.command, Args::default())?;
    let path = match path {
        Some(path) => crate::files::absolute(&path)?,
        None => {
            // The extension names the suffix: never let it leave the directory.
            let extension = data["extension"].as_str().unwrap_or("json");
            if extension.is_empty()
                || extension.len() > 16
                || !extension.bytes().all(|b| b.is_ascii_alphanumeric())
            {
                return Err(Error::new("invalid_artifact", "Invalid artifact extension"));
            }
            dir("artifacts")?.join(format!("{prefix}-{}.{extension}", now()))
        }
    };
    // Strip the payload instead of cloning: it is the whole base64 recording (~14 MB).
    let mut summary = match data.as_object_mut() {
        Some(map) => std::mem::take(map),
        None => Map::new(),
    };
    let bytes = match summary.remove("base64") {
        Some(Value::String(b64)) => STANDARD
            .decode(b64)
            .map_err(|_| Error::new("invalid_artifact", "Malformed artifact"))?,
        _ => serde_json::to_vec(summary.get("data").unwrap_or(&Value::Null))?,
    };
    summary.remove("data");
    write_private(&path, &bytes)?;
    summary.insert("path".into(), json!(path));
    summary.insert("bytes".into(), json!(bytes.len()));
    Ok(Value::Object(summary))
}
