//! record (WebM) and trace.
use crate::commands::spec::name;
use crate::{
    cli::Parsed,
    commands::store::{dir, write_private},
    files::AtomicFile,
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
    let marker = recording_marker(&p.flags.session)?;
    // The PATH record start checked is still never overwritten.
    let output = match path {
        Some(path) => Some((path.to_owned(), true)),
        None => fs::read_to_string(&marker).ok().map(|path| (path, false)),
    };
    let saved = save_artifact(p, "record", output)?;
    let _ = fs::remove_file(marker);
    Ok(saved)
}
pub(crate) fn trace_stop(p: &Parsed, path: Option<&str>) -> Result<Value> {
    save_artifact(p, "trace", path.map(|path| (path.to_owned(), true)))
}
/// Fetches the stopped artifact and writes it privately, to PATH or under `artifacts/`.
fn save_artifact(p: &Parsed, prefix: &str, output: Option<(String, bool)>) -> Result<Value> {
    // Opened before stopping: the extension keeps no copy once it hands the artifact over.
    let file = output
        .map(|(path, overwrite)| AtomicFile::new(crate::files::absolute(&path)?, overwrite))
        .transpose()?;
    let artifacts = dir("artifacts")?;
    let mut data = p.request(p.command, Args::default())?;
    let mut file = match file {
        Some(file) => file,
        None => {
            // The extension names the suffix: never let it leave the directory.
            let extension = data["extension"].as_str().unwrap_or("json");
            if extension.is_empty()
                || extension.len() > 16
                || !extension.bytes().all(|b| b.is_ascii_alphanumeric())
            {
                return Err(Error::new("invalid_artifact", "Invalid artifact extension"));
            }
            AtomicFile::new(
                artifacts.join(format!("{prefix}-{}.{extension}", now())),
                false,
            )?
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
    file.write(&bytes)?;
    let path = file.commit()?;
    summary.insert("path".into(), json!(path));
    summary.insert("bytes".into(), json!(bytes.len()));
    Ok(Value::Object(summary))
}
