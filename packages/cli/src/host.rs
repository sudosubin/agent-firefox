mod router;
mod transport;

use crate::{commands::spec::name, native, protocol::*};
use router::{Dispatch, Files, Router};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    io::{self, Write},
    rc::Rc,
    sync::Arc,
    time::Duration,
};
use transport::{Frame, Reply};

async fn wait(
    reader: &mut BufReader<UnixStream>,
    receiver: &mut oneshot::Receiver<Reply>,
    milliseconds: u64,
) -> Result<Option<Reply>> {
    let mut extra = [0u8; 1];
    tokio::select! {
        response=receiver=>response.map(Some).map_err(|_|Error::unknown("profile_disconnected","The extension disconnected; no fallback")),
        _=sleep(Duration::from_millis(milliseconds))=>Err(Error::unknown("command_timeout","Outcome unknown; the session stays busy until the real result")),
        // Cancel only the caller's wait, never its dispatched browser operation.
        _=reader.read(&mut extra)=>Ok(None),
    }
}
async fn connection(stream: UnixStream, context: Rc<Context>) -> Result<()> {
    let mut reader = BufReader::new(stream);
    let result = client(&mut reader, &context).await;
    if let Err(e) = &result
        && e.code != "connection_lost"
    {
        let _ = json_reply(reader.get_mut(), &e.response(), context.limits).await;
    }
    result
}
/// accept(2) failures of one connection or a momentary shortage, which the host must outlive.
fn transient(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::ConnectionAborted
            | io::ErrorKind::ConnectionReset
            | io::ErrorKind::Interrupted
            | io::ErrorKind::WouldBlock
            | io::ErrorKind::OutOfMemory
    ) || error.raw_os_error().is_some_and(|code| {
        use rustix::io::Errno;
        [Errno::MFILE, Errno::NFILE, Errno::NOBUFS, Errno::NOMEM]
            .contains(&Errno::from_raw_os_error(code))
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncWriteExt, BufReader};
}
pub(super) struct Frame {
    pub bytes: Vec<u8>,
    pub slot: Option<OwnedSemaphorePermit>,
}
pub(super) struct Reply {
    bytes: Vec<u8>,
    range: Range<usize>,
    pub success: bool,
    _slot: Option<OwnedSemaphorePermit>,
}
impl Reply {
    pub fn new(mut frame: Frame, start: usize, end: usize, success: bool) -> Self {
        // The envelope's closing-brace slot after RawValue becomes the newline.
        frame.bytes[end] = b'\n';
        Self {
            bytes: frame.bytes,
            range: start..end + 1,
            success,
            _slot: frame.slot,
        }
    }
    pub fn bytes(&self) -> &[u8] {
        &self.bytes[self.range.clone()]
    }
}
pub(super) fn encode(value: &impl serde::Serialize, max: usize) -> Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    if bytes.len() > max {
        return Err(Error::new("message_too_large", "RPC exceeds size limit"));
    }
    Ok(bytes)
}
/// One newline-terminated line of at most `max` bytes.
async fn bounded_line(reader: &mut (impl AsyncBufRead + Unpin), max: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(4096.min(max));
    reader
        .take(max as u64)
        .read_until(b'\n', &mut bytes)
        .await?;
    match bytes.last() {
        Some(b'\n') => Ok(bytes),
        _ if bytes.len() >= max => Err(Error::new("message_too_large", "Oversized RPC")),
        _ => Err(Error::new("connection_lost", "Incomplete RPC")),
    }
}
/// One request line; an idle connection has no timer, a started line must finish within `milliseconds`.
pub(super) async fn read_frame(
    reader: &mut (impl AsyncBufRead + Unpin),
    max: usize,
    milliseconds: u64,
) -> Result<Vec<u8>> {
    if reader.fill_buf().await?.is_empty() {
        return Err(Error::new("connection_lost", "Peer disconnected"));
    }
    timeout(
        Duration::from_millis(milliseconds),
        bounded_line(reader, max),
    )
    .await
    .map_err(|_| Error::new("frame_timeout", "Partial RPC did not finish"))?
}
pub(super) async fn write(
    writer: &mut (impl AsyncWrite + Unpin),
    bytes: &[u8],
    milliseconds: u64,
) -> Result<()> {
    timeout(Duration::from_millis(milliseconds), writer.write_all(bytes))
        .await
        .map_err(|_| Error::new("write_timeout", "Peer did not drain its reply"))??;
    Ok(())
}

