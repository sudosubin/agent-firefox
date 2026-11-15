//! One native host per profile, owned by a flock the kernel releases on death (even SIGKILL).
use crate::{ipc, protocol::*, runtime::private};
use rustix::fs::OFlags;
use std::{
    fs::{self, OpenOptions, TryLockError},
    os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::PathBuf,
};

pub(super) struct Lease {
    pub location: PathBuf,
    socket_inode: Option<u64>,
    _guard: fs::File,
}
impl Lease {
    /// None when another live host already serves this profile.
    pub fn acquire(profile: &str) -> Result<Option<Self>> {
        let location = ipc::profile_socket(profile)?;
        // Never unlink the lock file: a new inode would let two owners hold the lock.
        let guard = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags((OFlags::NOFOLLOW | OFlags::CLOEXEC).bits() as i32)
            .open(location.with_extension("lock"))?;
        let metadata = guard.metadata()?;
        if !metadata.is_file() || !private(&metadata) {
            return Err(Error::new("unsafe_lock", "Refusing unsafe profile lock"));
        }
        match guard.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Ok(None),
            Err(TryLockError::Error(error)) => return Err(error.into()),
        }
        if let Ok(m) = fs::symlink_metadata(&location) {
            if !m.file_type().is_socket() || !private(&m) {
                return Err(Error::new(
                    "unsafe_socket",
                    "Refusing to replace unsafe socket",
                ));
            }
            // We hold the lock, so this socket belongs to a dead host.
            fs::remove_file(&location)?;
        }
        Ok(Some(Self {
            location,
            socket_inode: None,
            _guard: guard,
        }))
    }
    pub fn bound(&mut self) -> Result<()> {
        self.socket_inode = Some(fs::symlink_metadata(&self.location)?.ino());
        fs::set_permissions(&self.location, fs::Permissions::from_mode(0o600))?;
        Ok(())
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Some(inode) = self.socket_inode
            && fs::symlink_metadata(&self.location)
                .is_ok_and(|m| m.file_type().is_socket() && m.ino() == inode)
        {
            let _ = fs::remove_file(&self.location);
        }
    }
}
