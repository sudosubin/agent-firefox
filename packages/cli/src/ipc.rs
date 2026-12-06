//! CLI → native host: choose the profile, then one JSON-line request per command over its socket.
use crate::commands::spec::name;
use crate::runtime::{self, private};
use crate::{
    cli::Flags,
    protocol::{
        dto::{Args, Client, Request, SafeInteger},
        *,
    },
};
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::unix::{fs::FileTypeExt, net::UnixStream},
    path::{Path, PathBuf},
    time::Duration,
};

/// `hosts/<key>.sock`, key = the UUID's first 12 hex digits (fits sun_path); a colliding key is refused.
pub fn profile_socket(profile: &str) -> Result<PathBuf> {
    require(runtime::uuid_like(profile), "Profile IDs are UUIDs")?;
    let key: String = profile.chars().filter(|c| *c != '-').take(12).collect();
    let p = runtime::private_dir("hosts")?.join(format!("{}.sock", key.to_ascii_lowercase()));
    // sun_path is 104 bytes on macOS (108 on Linux), including the NUL.
    if p.as_os_str().len() > 103 {
        return Err(Error::new(
            "home_too_long",
            "Use a shorter AGENT_FIREFOX_HOME",
        ));
    }
    Ok(p)
}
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
fn connect(p: &Path) -> Result<UnixStream> {
    let missing = || {
        Error::new(
            "profile_not_connected",
            "That profile's Firefox is not running or the extension is not connected",
        )
    };
    let m = fs::symlink_metadata(p).map_err(|_| missing())?;
    if !m.file_type().is_socket() || !private(&m) {
        return Err(Error::new(
            "unsafe_socket",
            "Refusing non-private or unowned socket",
        ));
    }
    UnixStream::connect(p).map_err(|e| {
        if matches!(
            e.kind(),
            std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
        ) {
            missing()
        } else {
            e.into()
        }
    })
}
/// One newline-terminated JSON value of at most `max` bytes.
fn read_json(reader: &mut impl BufRead, max: usize) -> Result<Value> {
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
fn envelope(command: &str, args: Args, flags: &Flags, client_token: Option<String>) -> Request {
    Request {
        role: Client,
        protocol: SafeInteger(PROTOCOL),
        command: command.into(),
        args,
        session: flags.session.clone(),
        profile: flags.profile.clone().into(),
        container: flags.container.clone().into(),
        tab: flags.tab.clone().into(),
        allowed_domains: flags.allowed_domains.clone().into(),
        client_token: client_token.into(),
        confirm_actions: flags.confirm_actions.clone().into(),
        action_policy: flags.action_policy.clone().into(),
        timeout: SafeInteger(flags.timeout),
        deadline: SafeInteger(now() + flags.timeout + HOST_GRACE_MS),
    }
}
/// The request line, size-checked before any socket is touched, so a refusal means nothing was sent.
fn encode_request(value: &Request) -> Result<Vec<u8>> {
    let mut line = serde_json::to_vec(value)?;
    line.push(b'\n');
    if line.len() > MAX_REQUEST {
        return Err(Error::new("message_too_large", "Command exceeds 256 KiB"));
    }
    Ok(line)
}
/// One request line, one reply envelope; no reconnect or replay once writing starts.
fn send(socket: &Path, line: &[u8], timeout: u64) -> Result<Value> {
    let mut stream = connect(socket)?;
    stream.set_read_timeout(Some(Duration::from_millis(timeout + CLIENT_GRACE_MS)))?;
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
/// Connected profiles, probed concurrently in socket order; dead hosts' sockets are skipped.
fn profiles(flags: &Flags) -> Result<Vec<Value>> {
    const PROBE_MS: u64 = 2000;
    // The host answers this itself: no token or session policy goes to every socket.
    let probe = Flags {
        session: flags.session.clone(),
        timeout: PROBE_MS,
        ..Flags::default()
    };
    let line = encode_request(&envelope(name::PROFILES, Args::default(), &probe, None))?;
    let sockets = hosts()?;
    let replies: Vec<Option<Value>> = std::thread::scope(|scope| {
        let probes: Vec<_> = sockets
            .iter()
            .map(|socket| scope.spawn(|| send(socket, &line, PROBE_MS).ok()))
            .collect();
        probes
            .into_iter()
            .map(|probe| probe.join().ok().flatten())
            .collect()
    });
    Ok(replies
        .into_iter()
        .flatten()
        // A malformed reply (non-object `data`) yields nothing.
        .flat_map(
            |mut reply| match reply.pointer_mut("/data/profiles").map(Value::take) {
                Some(Value::Array(profiles)) => profiles,
                _ => Vec::new(),
            },
        )
        .collect())
}
/// --profile (UUID or unique name), else the session's binding, else the only connected profile; never a fallback.
fn choose(flags: &Flags, bound: Option<&str>) -> Result<String> {
    if let Some(selector) = flags.profile.as_deref() {
        // A UUID names its socket directly; probing every host per chunk of an upload is waste.
        let id = if runtime::uuid_like(selector) {
            selector.to_owned()
        } else {
            by_name(flags, selector)?
        };
        if bound.is_some_and(|b| b != id) {
            return Err(Error::new(
                "profile_mismatch",
                "Session is bound to another profile",
            ));
        }
        return Ok(id);
    }
    if let Some(id) = bound {
        return Ok(id.to_owned());
    }
    let infos = profiles(flags)?;
    match infos.as_slice() {
        [only] => Ok(only["id"].as_str().unwrap_or_default().to_owned()),
        [] => Err(Error::new(
            "profile_required",
            "No extension connected. Install the native host and matching extension.",
        )),
        _ => Err(Error::new(
            "profile_required",
            "Several profiles are connected; choose --profile",
        )),
    }
}
/// The connected profile with this unique name.
fn by_name(flags: &Flags, name: &str) -> Result<String> {
    let infos = profiles(flags)?;
    let mut matches = infos.iter().filter(|p| p["name"] == name);
    let selected = matches.next();
    if matches.next().is_some() {
        return Err(Error::new(
            "ambiguous_profile",
            "Use the UUID; profile name is not unique",
        ));
    }
    Ok(selected
        .and_then(|p| p["id"].as_str())
        .ok_or_else(|| {
            Error::new(
                "profile_not_connected",
                "Requested profile is not connected",
            )
        })?
        .to_owned())
}
/// Runs one command in the browser; a failure is the `Err` with the extension's code, effect and details.
pub fn request(command: &str, args: Args, flags: &Flags) -> Result<Value> {
    if command == name::PROFILES {
        return Ok(json!({ "profiles": profiles(flags)? }));
    }
    let mut value = envelope(command, args, flags, runtime::client_token()?);
    // An oversized command fails before any profile is probed.
    encode_request(&value)?;
    let bound = runtime::binding(&flags.session)?;
    let profile = choose(flags, bound.as_deref())?;
    // The host refuses a request for another profile (e.g. a colliding socket key).
    value.profile = Some(profile.clone()).into();
    // Re-checked with the chosen profile: past the limit is "too large", never a send failure.
    let line = encode_request(&value)?;
    let reply = send(&profile_socket(&profile)?, &line, flags.timeout).map_err(|e| {
        if e.code == "profile_not_connected" && bound.is_some() {
            Error::new(
                "profile_not_connected",
                "Original profile disconnected; no fallback",
            )
        } else {
            e
        }
    })?;
    checked(reply)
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
