use crate::{
    cli::Parsed,
    ipc,
    protocol::{dto::Args, *},
    runtime,
};
use serde_json::{Value, json};
use std::fs::{self};

/// Removes one file; false when it is already gone (another process won the race).
fn remove(path: &std::path::Path) -> Result<bool> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}
