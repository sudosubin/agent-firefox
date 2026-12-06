//! Atomic private file output shared by commands that write files.
use crate::protocol::*;
use std::{
    fs,
    io::{Read, Write},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub fn absolute(p: impl AsRef<Path>) -> Result<PathBuf> {
    let p = p.as_ref();
    Ok(if p.is_absolute() {
        p.to_owned()
    } else {
        std::env::current_dir()?.join(p)
    })
}
pub fn assert_output(p: impl AsRef<Path>, overwrite: bool) -> Result<PathBuf> {
    let p = absolute(p)?;
    if fs::symlink_metadata(&p).is_ok() && !overwrite {
        return Err(Error::new(
            "output_exists",
            "Output exists; use --overwrite",
        ));
    }
    Ok(p)
}
/// UTF-8 text of at most `max` bytes; reads at most `max` + 1, so an endless source is refused.
pub fn read_limited(reader: impl Read, max: usize, message: &str) -> Result<String> {
    let mut data = Vec::new();
    reader.take(max as u64 + 1).read_to_end(&mut data)?;
    require(data.len() <= max, message)?;
    String::from_utf8(data).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "stream did not contain valid UTF-8",
        )
        .into()
    })
}
/// A private (0600) temp file beside the destination: replaces it on commit, removes itself if dropped.
pub struct AtomicFile {
    file: NamedTempFile,
    destination: PathBuf,
    overwrite: bool,
}
impl AtomicFile {
    pub fn new(p: impl AsRef<Path>, overwrite: bool) -> Result<Self> {
        let destination = assert_output(p, overwrite)?;
        let parent = destination
            .parent()
            .ok_or_else(|| Error::new("invalid_output", "Missing parent"))?;
        let file = tempfile::Builder::new()
            .prefix(".af-")
            .tempfile_in(parent)?;
        Ok(Self {
            file,
            destination,
            overwrite,
        })
    }
    pub fn set_mode(&mut self, mode: u32) -> Result<()> {
        self.file
            .as_file()
            .set_permissions(fs::Permissions::from_mode(mode))?;
        Ok(())
    }
    pub fn write(&mut self, data: &[u8]) -> Result<()> {
        self.file.write_all(data)?;
        Ok(())
    }
    /// Publishes the file and returns where it went.
    pub fn commit(self) -> Result<PathBuf> {
        self.file.as_file().sync_all()?;
        if self.overwrite {
            self.file.persist(&self.destination).map_err(|e| e.error)?;
        } else {
            // Fails instead of replacing a file that appeared meanwhile.
            self.file
                .persist_noclobber(&self.destination)
                .map_err(|e| {
                    if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                        Error::new("output_exists", "Output exists; use --overwrite")
                    } else {
                        e.error.into()
                    }
                })?;
        }
        Ok(self.destination)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;
    #[test]
    fn atomic_abandon_removes_only_its_private_temporary_file() {
        let dir = std::env::temp_dir().join(id());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("target");
        fs::write(&path, b"original").unwrap();
        {
            let mut file = AtomicFile::new(&path, true).unwrap();
            file.write(b"partial").unwrap();
            assert_eq!(
                file.file.as_file().metadata().unwrap().mode() & 0o777,
                0o600
            );
        }
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn atomic_competing_writer() {
        let dir = std::env::temp_dir().join(id());
        fs::create_dir(&dir).unwrap();
        let out = dir.join("a");
        let mut f = AtomicFile::new(&out, false).unwrap();
        f.write(b"new").unwrap();
        fs::write(&out, b"winner").unwrap();
        assert_eq!(f.commit().unwrap_err().code, "output_exists");
        assert_eq!(fs::read(&out).unwrap(), b"winner");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
