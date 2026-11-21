use crate::{
    cli::Parsed,
    ipc,
    protocol::{dto::Args, *},
    runtime,
};
use serde_json::{Value, json};
use std::fs::{self};

/// doctor --fix: removes leftovers no live process owns (the next host reclaims crashed sockets).
pub(crate) fn doctor_fix(p: &Parsed) -> Result<Value> {
    let report = ipc::request(name::DOCTOR, Args::default(), &p.flags)
        .unwrap_or_else(|e| json!({"connected": false, "error": e.code}));
    let home = runtime::home()?;
    let mut removed = Vec::new();
    let week = std::time::Duration::from_secs(7 * 24 * 3600);
    for folder in ["recordings", "flows"] {
        let base = home.join(folder);
        // Only a real directory of ours: never follow a symlinked folder elsewhere.
        if !fs::symlink_metadata(&base).is_ok_and(|m| m.is_dir() && runtime::private(&m)) {
            continue;
        }
        for entry in fs::read_dir(&base).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let ours = if folder == "recordings" {
                name.ends_with(".path")
            } else {
                (name.starts_with(".steps-") && name.ends_with(".jsonl"))
                    || name.starts_with(".capture-")
            };
            if !ours {
                continue;
            }
            // DirEntry::metadata does not follow symlinks, so a link is judged and removed as itself.
            let Ok(m) = entry.metadata() else { continue };
            let old = m
                .modified()
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > week);
            // A path marker is live until record stop reads it, hence the same 7-day rule.
            if (m.is_file() || m.file_type().is_symlink()) && old && remove(&entry.path())? {
                removed.push(format!("{folder}/{name}"));
            }
        }
    }
    Ok(
        json!({"doctor": report, "removed": removed, "note": "A crashed native host's socket is reclaimed when Firefox starts that profile's host again"}),
    )
}
/// Removes one file; false when it is already gone (another process won the race).
fn remove(path: &std::path::Path) -> Result<bool> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}
