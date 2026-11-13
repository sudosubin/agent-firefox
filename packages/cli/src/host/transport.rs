use crate::protocol::*;
use std::{ops::Range, time::Duration};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::OwnedSemaphorePermit,
    time::timeout,
};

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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use tokio::io::{BufReader, duplex};
    #[tokio::test(flavor = "current_thread")]
    async fn buffered_frames_and_fragmented_utf8() {
        let (mut writer, reader) = duplex(64);
        let mut reader = BufReader::with_capacity(1, reader);
        writer
            .write_all("{\"text\":\"한글\"}\n{}\n".as_bytes())
            .await
            .unwrap();
        let first = read_frame(&mut reader, 100, 100).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&first).unwrap()["text"],
            "한글"
        );
        assert_eq!(read_frame(&mut reader, 100, 100).await.unwrap(), b"{}\n");
    }
    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn partial_frame_expires_without_waiting_for_eof() {
        let (mut writer, reader) = duplex(64);
        let mut reader = BufReader::new(reader);
        writer.write_all(b"{").await.unwrap();
        assert_eq!(
            read_frame(&mut reader, 100, 5).await.err().unwrap().code,
            "frame_timeout"
        );
    }
    #[tokio::test(flavor = "current_thread")]
    async fn line_budget_rejects_before_unbounded_allocation() {
        let (mut writer, reader) = duplex(64);
        let mut reader = BufReader::new(reader);
        writer.write_all(b"123456789\n").await.unwrap();
        assert_eq!(
            read_frame(&mut reader, 8, 100).await.err().unwrap().code,
            "message_too_large"
        );
    }
    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn slow_writer_has_a_deadline() {
        let (mut writer, _reader) = duplex(1);
        assert_eq!(
            write(&mut writer, b"too large", 5).await.unwrap_err().code,
            "write_timeout"
        );
    }
}
