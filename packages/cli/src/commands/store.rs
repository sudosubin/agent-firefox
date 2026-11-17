//! Private files under ~/.agent-firefox (0700 dirs, 0600 files) and the browser round trip.
use crate::{
    cli::Parsed,
    files::AtomicFile,
    ipc,
    protocol::{dto::Args, *},
    runtime,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// A private directory under the runtime home; symlinks and dirs others can enter are refused.
pub(crate) fn dir(name: &str) -> Result<PathBuf> {
    runtime::private_dir(name)
}
pub(crate) fn valid_name(name: &str) -> Result<()> {
    require(
        !name.is_empty()
            && name.len() <= 64
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
        "Names: 1..64 letters, digits, - or _",
    )
}
pub(crate) fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = AtomicFile::new(
        path.to_str()
            .ok_or_else(|| Error::new("invalid_output", "Non-UTF8 path"))?,
        true,
    )?;
    file.set_mode(0o600)?;
    file.write(bytes)?;
    file.commit()
}
pub(crate) fn read_json(path: &Path, what: &str) -> Result<Value> {
    let text = fs::read_to_string(path)
        .map_err(|_| Error::new("not_found", format!("No {what} at {}", path.display())))?;
    serde_json::from_str(&text).map_err(|_| Error::new("invalid_file", format!("Corrupt {what}")))
}
/// One browser command with this command's routing flags.
pub(crate) fn send(p: &Parsed, command: &str, args: Args) -> Result<Value> {
    ipc::request(command, args, &p.flags)
}
pub(crate) fn origin(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or((url, ""));
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    format!("{scheme}://{host}")
}
pub(crate) fn listing(kind: &str, extension: &str) -> Result<Value> {
    let suffix = format!(".{extension}");
    let mut names: Vec<String> = fs::read_dir(dir(kind)?)?
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| !n.starts_with('.'))
        .filter_map(|n| n.strip_suffix(&suffix).map(str::to_owned))
        .collect();
    names.sort();
    Ok(json!({ kind: names }))
}
pub(crate) fn clear(kind: &str, name: Option<&str>) -> Result<Value> {
    let base = dir(kind)?;
    let mut removed = 0;
    for entry in fs::read_dir(&base)?.filter_map(|e| e.ok()) {
        let file = entry.file_name().into_string().unwrap_or_default();
        let Some(stem) = file.strip_suffix(".json") else {
            continue;
        };
        if !file.starts_with('.') && name.is_none_or(|n| n == stem) {
            fs::remove_file(entry.path())?;
            removed += 1;
        }
    }
    Ok(json!({"removed": removed}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn origin_keeps_scheme_host_and_port() {
        assert_eq!(origin("https://a.test:8443/x?y"), "https://a.test:8443");
        assert_eq!(origin("about:blank"), "about:blank://");
    }
}
