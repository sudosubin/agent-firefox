//! auth vault: AES-256-GCM credentials that never return to the model.
use crate::commands::spec::name;
use crate::{
    cli::Parsed,
    commands::store::*,
    protocol::{
        dto::{Args, some},
        *,
    },
};
use crate::{files::AtomicFile, runtime};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs::{self},
    io::{BufRead, Read},
    path::{Path, PathBuf},
};

const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 12;
/// The existing key, or None; a bad key file errors, since replacing it would orphan every saved profile.
fn read_key(path: &Path) -> Result<Option<Vec<u8>>> {
    let corrupt = || {
        Error::new(
            "vault_error",
            "Vault key is unsafe or corrupt; not replacing it",
        )
    };
    let m = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    if !m.is_file() || !runtime::private(&m) || m.len() != KEY_LEN as u64 {
        return Err(corrupt());
    }
    let bytes = fs::read(path)?;
    if bytes.len() != KEY_LEN {
        return Err(corrupt());
    }
    Ok(Some(bytes))
}
fn auth_path(name: &str) -> Result<PathBuf> {
    valid_name(name)?;
    Ok(dir("auth")?.join(format!("{name}.json")))
}
pub(crate) fn show(p: &Parsed) -> Result<Value> {
    let mut record = read_json(&auth_path(p.name.as_deref().unwrap_or(""))?, "auth profile")?;
    if let Some(map) = record.as_object_mut() {
        map.remove("password");
        map.remove("nonce");
    }
    Ok(record)
}
