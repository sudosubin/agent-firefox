//! Private files under ~/.agent-firefox (0700 dirs, 0600 files): saved states, flows, credentials.
pub(crate) use crate::runtime::private_dir as dir;
use crate::{files::AtomicFile, protocol::*};
use serde_json::{Value, json};
use std::{fs, path::Path};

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
    let mut file = AtomicFile::new(path, true)?;
    file.write(bytes)?;
    file.commit()?;
    Ok(())
}
pub(crate) fn read_json(path: &Path, what: &str) -> Result<Value> {
    let text = fs::read_to_string(path)
        .map_err(|_| Error::new("not_found", format!("No {what} at {}", path.display())))?;
    serde_json::from_str(&text).map_err(|_| Error::new("invalid_file", format!("Corrupt {what}")))
}
pub(crate) fn origin(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or((url, ""));
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    format!("{scheme}://{host}")
}
/// The saved names of a kind (`<name>.json` files).
pub(crate) fn listing(kind: &str) -> Result<Value> {
    let mut names: Vec<String> = fs::read_dir(dir(kind)?)?
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| !n.starts_with('.'))
        .filter_map(|n| n.strip_suffix(".json").map(str::to_owned))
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
