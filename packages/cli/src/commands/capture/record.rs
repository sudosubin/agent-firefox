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
use std::fs::{self};

pub(crate) fn record_start(p: &Parsed) -> Result<Value> {
    let path = crate::files::absolute(p.output.as_deref().unwrap_or(""))?;
    let text = path
        .to_str()
        .ok_or_else(|| Error::new("invalid_output", "Non-UTF8 output"))?;
    crate::files::assert_output(text, false)?;
    if let Some(url) = p.args.url.get() {
        p.request(
            name::OPEN,
            Args {
                url: some(url.clone()),
                ..Args::default()
            },
        )?;
    }
    let started = p.request(name::RECORD_START, Args::default())?;
    write_private(
        &dir("recordings")?.join(format!("{}.path", p.flags.session)),
        text.as_bytes(),
    )?;
    Ok(json!({"recording": true, "path": path, "fps": started["fps"]}))
}
/// trace/record stop: fetch the artifact and write it privately.
pub(crate) fn artifact(p: &Parsed) -> Result<Value> {
    let mut data = p.request(&p.command, Args::default())?;
    let default = match p.command.as_str() {
        name::RECORD_STOP => {
            fs::read_to_string(dir("recordings")?.join(format!("{}.path", p.flags.session))).ok()
        }
        _ => None,
    };
    let path = match p.output.clone().or(default) {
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
            dir("artifacts")?.join(format!(
                "{}-{}.{extension}",
                p.command.split('.').next().unwrap_or("artifact"),
                now(),
            ))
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
