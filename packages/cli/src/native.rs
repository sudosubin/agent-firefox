//! Native messaging frames: a 4-byte little-endian length, then UTF-8 JSON.
use crate::protocol::*;
use serde::Serialize;
use serde_json::Value;
use std::io::{ErrorKind, Read};

/// Host → Firefox frames are capped at 1 MiB by Firefox.
pub fn encode_value(value: &impl Serialize) -> Result<Vec<u8>> {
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
pub fn frame(value: &Value) -> Result<Vec<u8>> {
    encode_value(value)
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
    let size = u32::from_le_bytes(header) as usize;
    if size == 0 || size > MAX_MESSAGE {
        return Err(Error::new(
            "message_too_large",
            "Invalid native message size",
        ));
    }
    Ok(Some(size))
}
pub fn read_body(reader: &mut impl Read, size: usize) -> Result<Vec<u8>> {
    let mut body = vec![0u8; size];
    reader
        .read_exact(&mut body)
        .map_err(|_| Error::new("invalid_protocol", "Truncated native message"))?;
    Ok(body)
}
pub fn read_frame(reader: &mut impl Read) -> Result<Option<Value>> {
    read_length(reader)?
        .map(|size| read_body(reader, size))
        .transpose()?
        .map(|body| {
            serde_json::from_slice(&body)
                .map_err(|_| Error::new("invalid_protocol", "Invalid native JSON"))
        })
        .transpose()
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
    }
}
