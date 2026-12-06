//! The private runtime home (`~/.agent-firefox`, 0700): directories, files, session bindings, the pairing token.
use crate::protocol::*;
use rustix::{fs::OFlags, io::Errno};
use std::{
    env,
    fs::{self, DirBuilder, Metadata, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

pub fn uid() -> u32 {
    rustix::process::getuid().as_raw()
}
/// Owned by this user, closed to group/others. Pass `symlink_metadata` so a symlink is judged as itself.
pub fn private(m: &Metadata) -> bool {
    m.uid() == uid() && m.mode() & 0o077 == 0
}
/// `O_NOFOLLOW | O_NONBLOCK`: a final symlink fails (ELOOP) and a planted FIFO cannot block the open.
fn no_follow() -> i32 {
    OFlags::NOFOLLOW
        .union(OFlags::NONBLOCK)
        .bits()
        .cast_signed()
}
pub fn home() -> Result<PathBuf> {
    let location = match env::var_os("AGENT_FIREFOX_HOME") {
        Some(location) => PathBuf::from(location),
        None => user_home()?.join(RUNTIME_HOME),
    };
    if fs::symlink_metadata(&location).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(Error::new("unsafe_home", "Runtime must not be a symlink"));
    }
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&location)?;
    // lstat: a symlink swapped in after the check above is refused, not followed.
    let m = fs::symlink_metadata(&location)?;
    if !m.is_dir() || !private(&m) {
        return Err(Error::new(
            "unsafe_home",
            "Runtime must be owned by this user and chmod 700",
        ));
    }
    Ok(fs::canonicalize(location)?)
}
pub fn user_home() -> Result<PathBuf> {
    env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| Error::new("invalid_home", "HOME missing"))
}
/// Private runtime subdirectory (0700), created on demand.
pub fn private_dir(name: &str) -> Result<PathBuf> {
    let dir = home()?.join(name);
    DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
    let m = fs::symlink_metadata(&dir)?;
    if !m.is_dir() || !private(&m) {
        return Err(Error::new(
            "unsafe_home",
            format!("{name} must be a private directory owned by this user"),
        ));
    }
    Ok(dir)
}
/// Opens for appending, creating it 0600; an existing file must be private and regular (checked once opened).
pub fn append_private(path: &Path) -> Result<fs::File> {
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .custom_flags(no_follow())
        .mode(0o600)
        .open(path)?;
    let m = file.metadata()?;
    if !m.is_file() || !private(&m) {
        return Err(Error::new(
            "unsafe_home",
            "Runtime files must be private regular files owned by this user",
        ));
    }
    Ok(file)
}
/// A private file's text (None if absent), checked on the opened fd; a symlink, FIFO or shared file is `refuse()`.
fn read_private(path: &Path, refuse: fn() -> Error) -> Result<Option<String>> {
    let mut file = match OpenOptions::new()
        .read(true)
        .custom_flags(no_follow())
        .open(path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) if Errno::from_io_error(&e) == Some(Errno::LOOP) => return Err(refuse()),
        Err(e) => return Err(e.into()),
    };
    let m = file.metadata()?;
    if !m.is_file() || !private(&m) {
        return Err(refuse());
    }
    let mut text = String::new();
    file.read_to_string(&mut text)?;
    Ok(Some(text))
}
/// AGENT_FIREFOX_TOKEN, else the token file written by `agent-firefox pair`; None if never paired.
pub fn client_token() -> Result<Option<String>> {
    if let Some(token) = env::var("AGENT_FIREFOX_TOKEN")
        .ok()
        .filter(|t| !t.is_empty())
    {
        return Ok(Some(token));
    }
    let refuse = || {
        Error::new(
            "unsafe_token",
            "client.token must be a private regular file owned by this user",
        )
    };
    Ok(read_private(&home()?.join("client.token"), refuse)?
        .map(|text| text.trim().to_owned())
        .filter(|token| !token.is_empty()))
}

/// Session names: 1..64 letters, digits, `_` or `-` (any script).
pub fn valid_session(session: &str) -> bool {
    !session.is_empty()
        && session.chars().count() <= 64
        && session
            .chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
}
/// The shape of a profile UUID; its content is the extension's business.
pub fn uuid_like(s: &str) -> bool {
    s.len() == 36 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

// sessions/<name> holds the profile UUID; a bound session never moves, even while its profile is disconnected.
fn binding_path(session: &str) -> Result<Option<PathBuf>> {
    Ok(valid_session(session)
        .then(|| private_dir("sessions"))
        .transpose()?
        .map(|d| d.join(session)))
}
fn read_binding(path: &Path) -> Result<Option<String>> {
    let refuse = || Error::new("unsafe_binding", "Refusing unsafe session binding");
    Ok(read_private(path, refuse)?
        .map(|text| text.trim().to_owned())
        .filter(|t| !t.is_empty()))
}
pub fn binding(session: &str) -> Result<Option<String>> {
    match binding_path(session)? {
        Some(path) => read_binding(&path),
        None => Ok(None),
    }
}
pub fn bind(session: &str, profile: &str) -> Result<()> {
    if !valid_session(session) {
        return Err(Error::new("invalid_session", "Invalid session name"));
    }
    let dir = private_dir("sessions")?;
    // Random 0600 O_EXCL name, removed on failure; the leading dot keeps it out of `bound_to`.
    let mut file = tempfile::Builder::new()
        .prefix(&format!(".{session}."))
        .suffix(".tmp")
        .tempfile_in(&dir)?;
    file.write_all(profile.as_bytes())?;
    file.persist(dir.join(session)).map_err(|e| e.error)?;
    Ok(())
}
/// Removes the binding only if it still names `profile`.
pub fn unbind(session: &str, profile: &str) -> Result<()> {
    if let Some(path) = binding_path(session)?
        && read_binding(&path)?.as_deref() == Some(profile)
    {
        fs::remove_file(path)?;
    }
    Ok(())
}
pub fn bound_to(profile: &str) -> Result<Vec<String>> {
    let dir = private_dir("sessions")?;
    Ok(fs::read_dir(&dir)?
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        // Temporaries (leading dot) and other stray names are never valid sessions.
        .filter(|session| valid_session(session))
        .filter(|session| {
            read_binding(&dir.join(session)).ok().flatten().as_deref() == Some(profile)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::process::Command;
    fn refuse() -> Error {
        Error::new("refused", "refused")
    }
    #[test]
    fn read_private_judges_the_opened_file() {
        let dir = env::temp_dir().join(id());
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let file = dir.join("file");
        assert_eq!(read_private(&file, refuse).unwrap(), None);
        fs::write(&file, "secret").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(
            read_private(&file, refuse).unwrap().as_deref(),
            Some("secret")
        );
        // A symlink to a private file, even a dangling one, is refused, not followed.
        symlink(&file, dir.join("link")).unwrap();
        symlink(dir.join("gone"), dir.join("dangling")).unwrap();
        for name in ["link", "dangling"] {
            assert_eq!(
                read_private(&dir.join(name), refuse).unwrap_err().code,
                "refused"
            );
        }
        // A FIFO is refused without blocking on a writer.
        let made = Command::new("mkfifo").arg(dir.join("fifo")).status();
        assert!(made.unwrap().success());
        assert_eq!(
            read_private(&dir.join("fifo"), refuse).unwrap_err().code,
            "refused"
        );
        assert_eq!(
            append_private(&dir.join("fifo")).unwrap_err().code,
            "io_error"
        );
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(read_private(&file, refuse).unwrap_err().code, "refused");
        assert_eq!(append_private(&file).unwrap_err().code, "unsafe_home");
        fs::remove_dir_all(dir).unwrap();
    }
}
