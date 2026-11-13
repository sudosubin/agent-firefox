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
