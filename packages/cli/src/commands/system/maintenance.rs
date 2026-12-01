//! doctor --fix and upgrade.
use crate::commands::spec::name;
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
/// upgrade: report how far a source checkout is behind; other installs use their package manager.
pub(crate) fn upgrade(_: &Parsed) -> Result<Value> {
    let exe = std::env::current_exe()?;
    let Some(root) = exe
        .ancestors()
        .find(|dir| dir.join(".git").exists() && dir.join("packages/cli").is_dir())
    else {
        return Ok(
            json!({"checkout": null, "note": "Not running from a source checkout; upgrade the way you installed it, e.g. brew upgrade agent-firefox"}),
        );
    };
    let git = |args: &[&str]| -> Option<String> {
        let out = std::process::Command::new("git")
            // Never block on a credential prompt during fetch.
            .env("GIT_TERMINAL_PROMPT", "0")
            .arg("-C")
            .arg(root)
            .args(args)
            .output()
            .ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
    };
    let fetched = git(&["fetch", "--quiet"]).is_some();
    let behind = git(&["rev-list", "--count", "HEAD..@{u}"]).and_then(|n| n.parse::<u64>().ok());
    Ok(json!({
        "checkout": root,
        "fetched": fetched,
        "behind": behind,
        "current": git(&["rev-parse", "--short", "HEAD"]),
        "steps": ["git pull --ff-only", "pnpm build", "reload the extension (about:debugging)"],
        "note": "Nothing was changed; run the steps yourself",
    }))
}
