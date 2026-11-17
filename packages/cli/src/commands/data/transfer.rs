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
pub fn upload(p: &Parsed) -> Result<Value> {
    struct Input {
        file: File,
        spec: FileSpec,
        stamp: (u64, i64, i64, i64, i64),
    }
    pub(crate) fn stamp(m: &fs::Metadata) -> (u64, i64, i64, i64, i64) {
        (
            m.len(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec(),
        )
    }
    if p.files.is_empty() || p.files.len() > 16 {
        return Err(Error::new(
            "invalid_files",
            "Upload accepts 1..16 regular files",
        ));
    }
    let mut inputs = Vec::new();
    let mut total = 0;
    for path in &p.files {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(OFlags::NONBLOCK.bits() as i32)
            .open(path)?;
        let m = file.metadata()?;
        if !m.is_file() || m.len() > MAX_TRANSFER as u64 {
            return Err(Error::new(
                "invalid_files",
                "Upload requires regular files of at most 16 MiB",
            ));
        }
        let name = Path::new(path)
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| Error::new("invalid_files", "Invalid upload filename"))?;
        if name.encode_utf16().count() > 255 || name.contains(['\\', '\0']) {
            return Err(Error::new("invalid_files", "Invalid upload filename"));
        }
        total += m.len();
        inputs.push(Input {
            file,
            spec: FileSpec {
                name: name.into(),
                size: SafeInteger(m.len()),
                r#type: mime(path),
            },
            stamp: stamp(&m),
        });
    }
    if total > MAX_TRANSFER as u64 {
        return Err(Error::new("file_too_large", "Total upload exceeds 16 MiB"));
    }
    let begin = Args {
        selector: p.args.selector.clone(),
        files: some(inputs.iter().map(|f| f.spec.clone()).collect::<Vec<_>>()),
        ..Args::default()
    };
    transfer(p, name::UPLOAD_BEGIN, name::UPLOAD_ABORT, begin, |id, _| {
        let mut buffer = vec![0u8; CHUNK];
        for (index, file) in inputs.iter_mut().enumerate() {
            let mut offset = 0;
            while offset < file.stamp.0 {
                // At most CHUNK, so the narrowing cast cannot truncate.
                let b = &mut buffer[..(file.stamp.0 - offset).min(CHUNK as u64) as usize];
                file.file
                    .read_exact(b)
                    .map_err(|_| Error::new("file_changed", "Local file shrank during upload"))?;
                send(
                    p,
                    name::UPLOAD_CHUNK,
                    Args {
                        index_file: some(SafeInteger(index as u64)),
                        offset: some(SafeInteger(offset)),
                        data: some(STANDARD.encode(&*b)),
                        ..token(id)
                    },
                )?;
                offset += b.len() as u64;
            }
        }
        for file in &inputs {
            if stamp(&file.file.metadata()?) != file.stamp {
                return Err(Error::new(
                    "file_changed",
                    "Local file changed during upload",
                ));
            }
        }
        send(p, name::UPLOAD_COMMIT, token(id))
    })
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
