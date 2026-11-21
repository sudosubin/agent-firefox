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

use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, AeadCore, OsRng},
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
fn vault_key() -> Result<Aes256Gcm> {
    let path = dir("auth")?.join(".key");
    let key = match read_key(&path)? {
        Some(key) => key,
        None => {
            let key = Aes256Gcm::generate_key(OsRng).to_vec();
            let target = path
                .to_str()
                .ok_or_else(|| Error::new("invalid_output", "Non-UTF8 path"))?;
            // No clobber: two first-time saves racing must not each keep a different key.
            let create = || -> Result<()> {
                let mut file = AtomicFile::new(target, false)?;
                file.set_mode(0o600)?;
                file.write(&key)?;
                file.commit()
            };
            match create() {
                Ok(()) => key,
                Err(e) if e.code == "output_exists" => read_key(&path)?.ok_or(e)?,
                Err(e) => return Err(e),
            }
        }
    };
    Aes256Gcm::new_from_slice(&key).map_err(|_| Error::new("vault_error", "Invalid vault key"))
}
fn auth_path(name: &str) -> Result<PathBuf> {
    valid_name(name)?;
    Ok(dir("auth")?.join(format!("{name}.json")))
}
pub(crate) fn save(p: &Parsed) -> Result<Value> {
    let name = p.name.clone().unwrap_or_default();
    let password = match p.args.password.get() {
        Some(password) => password.clone(),
        None => {
            let mut line = String::new();
            // Bounded: a password is one short line.
            std::io::stdin()
                .lock()
                .take(64 * 1024)
                .read_line(&mut line)?;
            line.trim_end_matches(['\r', '\n']).to_owned()
        }
    };
    require(!password.is_empty(), "Empty password")?;
    let cipher = vault_key()?;
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let sealed = cipher
        .encrypt(&nonce, password.as_bytes())
        .map_err(|_| Error::new("vault_error", "Encryption failed"))?;
    let url = p.args.url.get().cloned().unwrap_or_default();
    let record = json!({
        "name": name, "url": url, "origin": origin(&url),
        "username": p.args.username.get(),
        "usernameSelector": p.args.username_selector.get(), "passwordSelector": p.args.password_selector.get(),
        "nonce": STANDARD.encode(nonce), "password": STANDARD.encode(sealed), "savedAt": now(),
    });
    write_private(&auth_path(&name)?, &serde_json::to_vec_pretty(&record)?)?;
    Ok(json!({"saved": name, "origin": record["origin"], "encryption": "AES-256-GCM"}))
}
pub(crate) fn show(p: &Parsed) -> Result<Value> {
    let mut record = read_json(&auth_path(p.name.as_deref().unwrap_or(""))?, "auth profile")?;
    if let Some(map) = record.as_object_mut() {
        map.remove("password");
        map.remove("nonce");
    }
    Ok(record)
}
pub(crate) fn login(p: &Parsed) -> Result<Value> {
    let record = read_json(&auth_path(p.name.as_deref().unwrap_or(""))?, "auth profile")?;
    let cipher = vault_key()?;
    let nonce = STANDARD
        .decode(record["nonce"].as_str().unwrap_or(""))
        .ok()
        .filter(|n| n.len() == NONCE_LEN)
        // Nonce::from_slice panics on any other length.
        .ok_or_else(|| Error::new("vault_error", "Corrupt profile"))?;
    let sealed = STANDARD
        .decode(record["password"].as_str().unwrap_or(""))
        .map_err(|_| Error::new("vault_error", "Corrupt profile"))?;
    let password = cipher
        .decrypt(Nonce::from_slice(&nonce), sealed.as_slice())
        .map_err(|_| Error::new("vault_error", "Cannot decrypt with this vault key"))?;
    let url = record["url"].as_str().unwrap_or("").to_owned();
    if p.args.no_navigate.get() != Some(&true) {
        send(
            p,
            name::OPEN,
            Args {
                url: some(url.clone()),
                ..Args::default()
            },
        )?;
    }
    let mut result = send(
        p,
        name::AUTH_FILL,
        Args {
            url: some(url),
            name: record["username"].as_str().map(str::to_owned).into(),
            // Moved, not copied, so only one plaintext copy exists.
            text: some(
                String::from_utf8(password)
                    .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()),
            ),
            selector: record["usernameSelector"]
                .as_str()
                .map(str::to_owned)
                .into(),
            target: record["passwordSelector"]
                .as_str()
                .map(str::to_owned)
                .into(),
            ..Args::default()
        },
    )?;
    result["password"] = json!("[never returned]");
    Ok(result)
}
