//! upload and download: chunked, single-use transfers bound to the original target.
use crate::commands::{common::token, spec::name};
use crate::protocol::dto::FileSpec;
use crate::{
    cli::Parsed,
    commands::store::*,
    files::AtomicFile,
    ipc,
    protocol::{
        dto::{Args, SafeInteger, some},
        *,
    },
};
use base64::{Engine, engine::general_purpose::STANDARD};
use rustix::fs::OFlags;
use serde_json::{Value, json};
use std::fs::{File, OpenOptions};
use std::{
    fs::{self},
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

pub(crate) fn transfer(
    p: &Parsed,
    begin_command: &str,
    abort_command: &str,
    args: Args,
    run: impl FnOnce(&str, &Value) -> Result<Value>,
) -> Result<Value> {
    let begin = send(p, begin_command, args)?;
    let id = begin["token"]
        .as_str()
        .ok_or_else(|| Error::new("invalid_transfer", format!("Missing {begin_command} token")))?;
    let result = run(id, &begin);
    // One cleanup attempt after staging, never retry an uncertain operation.
    let _ = ipc::request(abort_command, token(id), &p.flags);
    result
}
pub(crate) fn mime(p: &str) -> String {
    mime_guess::from_path(p)
        .first_raw()
        .unwrap_or("application/octet-stream")
        .to_owned()
}
pub fn download(p: &Parsed) -> Result<Value> {
    let output = p
        .output
        .as_deref()
        .ok_or_else(|| Error::new("invalid_output", "Missing download path"))?;
    let mut file = AtomicFile::new(output, p.local.overwrite)?;
    let begin = Args {
        selector: p.args.selector.clone(),
        ..Args::default()
    };
    transfer(
        p,
        name::DOWNLOAD_BEGIN,
        name::DOWNLOAD_ABORT,
        begin,
        |id, begin| {
            let size = begin["size"]
                .as_u64()
                .filter(|n| *n <= MAX_TRANSFER as u64)
                .ok_or_else(|| Error::new("invalid_transfer", "Invalid download size"))?;
            let mut offset = 0;
            let mut bytes = Vec::with_capacity(CHUNK.min(size as usize));
            while offset < size {
                let reply = send(
                    p,
                    name::DOWNLOAD_CHUNK,
                    Args {
                        offset: some(SafeInteger(offset)),
                        ..token(id)
                    },
                )?;
                let s = reply["data"]
                    .as_str()
                    .filter(|s| s.len() <= CHUNK.div_ceil(3) * 4)
                    .ok_or_else(|| Error::new("invalid_chunk", "Oversized download chunk"))?;
                // STANDARD accepts only canonical base64, so no re-encoding check is needed.
                bytes.clear();
                STANDARD
                    .decode_vec(s, &mut bytes)
                    .map_err(|_| Error::new("invalid_chunk", "Malformed download encoding"))?;
                if reply["offset"] != offset
                    || reply["size"] != size
                    || bytes.is_empty()
                    || bytes.len() > CHUNK
                    || offset + bytes.len() as u64 > size
                {
                    return Err(Error::new("invalid_chunk", "Invalid download chunk"));
                }
                file.write(&bytes)?;
                offset += bytes.len() as u64;
            }
            file.commit()?;
            Ok(json!({
                "path": file.destination,
                "bytes": offset,
                "type": begin["type"],
                "backend": "same-origin-anchor-fetch",
                "businessSuccess": "not-verified",
            }))
        },
    )
}
