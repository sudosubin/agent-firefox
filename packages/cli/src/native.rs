//! Native messaging frames: a 4-byte little-endian length, then UTF-8 JSON.
use crate::protocol::*;
use serde::Serialize;
use serde_json::Value;
use std::io::{ErrorKind, Read};

/// Host → Firefox frames are capped at 1 MiB by Firefox.
pub fn frame(value: &impl Serialize) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(256);
    out.extend_from_slice(&[0; 4]);
    serde_json::to_writer(&mut out, value)?;
    let size = out.len() - 4;
    if size > MAX_NATIVE {
        return Err(Error::new(
            "message_too_large",
            "Native host output exceeds 1 MiB",
        ));
    }
    // MAX_NATIVE < u32::MAX, so the cast is exact.
    out[..4].copy_from_slice(&(size as u32).to_le_bytes());
    Ok(out)
}
/// The next frame's length, or None at a clean EOF; blocks until the peer starts a frame.
pub fn read_length(reader: &mut impl Read) -> Result<Option<usize>> {
    let mut header = [0u8; 4];
    let first = loop {
        match reader.read(&mut header[..1]) {
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            other => break other?,
        }
    };
    if first == 0 {
        return Ok(None);
    }
    reader
        .read_exact(&mut header[1..])
        .map_err(|_| Error::new("invalid_protocol", "Truncated native message"))?;
    match u32::from_le_bytes(header) as usize {
        0 => Err(Error::new("invalid_protocol", "Empty native message")),
        size => Ok(Some(size)),
    }
}
/// A frame body of at most MAX_MESSAGE bytes; a larger one is left unread.
pub fn read_body(reader: &mut impl Read, size: usize) -> Result<Vec<u8>> {
    if size > MAX_MESSAGE {
        return Err(Error::new(
            "message_too_large",
            "Native message exceeds 16 MiB",
        ));
    }
    let mut body = vec![0u8; size];
    reader
        .read_exact(&mut body)
        .map_err(|_| Error::new("invalid_protocol", "Truncated native message"))?;
    Ok(body)
}
pub fn read_frame(reader: &mut impl Read) -> Result<Option<Value>> {
    let Some(size) = read_length(reader)? else {
        return Ok(None);
    };
    let body = read_body(reader, size)?;
    serde_json::from_slice(&body)
        .map(Some)
        .map_err(|_| Error::new("invalid_protocol", "Invalid native JSON"))
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;
    #[test]
    fn native_bounds_and_truncation() {
        let value = json!({"text":"한글"});
        let data = frame(&value).unwrap();
        let body = serde_json::to_vec(&value).unwrap();
        assert_eq!(data[..4], (body.len() as u32).to_le_bytes());
        assert_eq!(data[4..], body);
        assert_eq!(
            read_frame(&mut Cursor::new(data)).unwrap().unwrap()["text"],
            "한글"
        );
        for b in [
            vec![1, 0],
            vec![0, 0, 0, 0],
            vec![255, 255, 255, 127],
            vec![5, 0, 0, 0, b'{'],
        ] {
            assert!(read_frame(&mut Cursor::new(b)).is_err());
        }
        // An oversized frame is sized without being read, so the host can skip it.
        let mut huge = Cursor::new((MAX_MESSAGE as u32 + 1).to_le_bytes());
        let size = read_length(&mut huge).unwrap().unwrap();
        assert_eq!(
            read_body(&mut huge, size).unwrap_err().code,
            "message_too_large"
        );
    }
}
