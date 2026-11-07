use crate::runtime::{self, private};
use crate::{
    cli::Flags,
    protocol::{
        dto::{Args, Client, Request, SafeInteger},
        *,
    },
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::unix::{fs::FileTypeExt, net::UnixStream},
    path::{Path, PathBuf},
    time::Duration,
};

/// Native host sockets (a host may have died since).
fn hosts() -> Result<Vec<PathBuf>> {
    let mut found: Vec<PathBuf> = fs::read_dir(runtime::private_dir("hosts")?)?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            name.strip_suffix(".sock")?;
            let m = entry.metadata().ok()?;
            (m.file_type().is_socket() && private(&m)).then(|| entry.path())
        })
        .collect();
    found.sort();
    Ok(found)
}
/// One newline-terminated JSON line of at most `max` bytes, ready to write.
fn encode(value: &impl Serialize, max: usize) -> Result<Vec<u8>> {
    let mut data = serde_json::to_vec(value)?;
    data.push(b'\n');
    if data.len() > max {
        return Err(Error::new("message_too_large", "RPC exceeds size limit"));
    }
    Ok(data)
}
/// Serialized size without materializing the bytes.
fn encoded_len(value: &impl Serialize) -> Result<usize> {
    struct Count(usize);
    impl Write for Count {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut count = Count(0);
    serde_json::to_writer(&mut count, value)?;
    Ok(count.0)
}
/// One newline-terminated JSON value of at most `max` bytes.
pub fn read_json(reader: &mut impl BufRead, max: usize) -> Result<Value> {
    let mut data = Vec::with_capacity(4096.min(max));
    reader
        .take(u64::try_from(max).unwrap_or(u64::MAX))
        .read_until(b'\n', &mut data)?;
    if data.last() != Some(&b'\n') {
        return Err(if data.len() >= max {
            Error::new("message_too_large", "Oversized RPC")
        } else {
            Error::new(
                "connection_lost",
                "Connection closed before a complete reply",
            )
        });
    }
    serde_json::from_slice(&data).map_err(|_| Error::new("invalid_protocol", "Invalid RPC"))
}
fn too_large() -> Error {
    Error::new("message_too_large", "Command exceeds 256 KiB")
}
/// The request line, size-checked before any socket is touched, so a refusal means nothing was sent.
fn encode_request(value: &Request) -> Result<Vec<u8>> {
    encode(value, MAX_REQUEST).map_err(|e| {
        if e.code == "message_too_large" {
            too_large()
        } else {
            e
        }
    })
}
/// One request line, one reply envelope; no reconnect or replay once writing starts.
fn send(socket: &Path, line: &[u8], timeout: u64) -> Result<Value> {
    let mut stream = connect(socket)?;
    stream.set_read_timeout(Some(Duration::from_millis(timeout + 8000)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    stream.write_all(line).map_err(|_| {
        Error::unknown(
            "connection_lost",
            "Request send failed; inspect before retrying",
        )
    })?;
    read_json(&mut BufReader::with_capacity(CHUNK, stream), MAX_MESSAGE).map_err(|e| {
        Error::unknown(
            if e.code == "connection_lost" {
                "connection_lost"
            } else {
                "transport_timeout"
            },
            "Outcome unknown; inspect before retrying",
        )
    })
}
/// The payload of a reply envelope, or its error.
fn checked(mut reply: Value) -> Result<Value> {
    if reply["success"] == true {
        Ok(reply["data"].take())
    } else {
        Err(Error::from_response(&reply))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    #[test]
    fn fragmented_utf8_and_first_reply() {
        let mut b = BufReader::with_capacity(1, Cursor::new("{\"text\":\"한글\"}\n{}\n"));
        assert_eq!(read_json(&mut b, 100).unwrap()["text"], "한글");
        assert_eq!(read_json(&mut b, 100).unwrap(), json!({}));
    }
    #[test]
    fn bounds_malformed_eof() {
        for (raw, code) in [
            (b"{}".as_slice(), "connection_lost"),
            (b"bad\n", "invalid_protocol"),
            (b"123456789\n", "message_too_large"),
        ] {
            assert_eq!(read_json(&mut Cursor::new(raw), 8).unwrap_err().code, code);
        }
    }
    #[test]
    fn checked_moves_the_success_payload_without_cloning() {
        let response = json!({"success":true,"data":{"text":"x".repeat(256*1024)}});
        let pointer = response["data"]["text"].as_str().unwrap().as_ptr();
        let data = checked(response).unwrap();
        assert_eq!(data["text"].as_str().unwrap().as_ptr(), pointer);
    }
    #[test]
    fn checked_preserves_missing_data_scalars_and_error_metadata() {
        assert_eq!(checked(json!({"success":true})).unwrap(), Value::Null);
        assert_eq!(checked(json!({"success":true,"data":17})).unwrap(), 17);
        let response = json!({"success":false,"error":{"code":"fixture","message":"unchanged","effect_state":"unknown","details":{"completed":1}}});
        assert_eq!(checked(response.clone()).unwrap_err().response(), response);
    }
}
