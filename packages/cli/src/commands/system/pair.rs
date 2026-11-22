//! Client pairing: the human approves a code in the popup; the token never leaves this machine.
use crate::commands::{common::token, spec::name, store::write_private};
use crate::{
    cli::Parsed,
    ipc,
    protocol::{
        dto::{Args, some},
        *,
    },
    runtime,
};
use serde_json::{Value, json};
use std::{
    thread,
    time::{Duration, Instant},
};

const WINDOW: Duration = Duration::from_secs(120);

/// A 6-digit code ("123-456") from a v4 UUID's 48 random low bits (bias ~1e6 / 2^48).
fn code(random: u128) -> String {
    let n = random % 1_000_000;
    format!("{:03}-{:03}", n / 1000, n % 1000)
}
pub fn pair(p: &Parsed) -> Result<Value> {
    let secret = format!("{}{}", nonce(), nonce());
    let code = code(uuid::Uuid::new_v4().as_u128());
    let name = p
        .args
        .name
        .get()
        .cloned()
        .unwrap_or_else(|| "agent-firefox CLI".into());
    let request = Args {
        name: some(name.clone()),
        text: some(code.clone()),
        ..token(&secret)
    };
    ipc::request(name::PAIR_REQUEST, request, &p.flags)?;
    eprintln!("Approve pairing code {code} for \"{name}\" in the agent-firefox popup (2 minutes).");
    let deadline = Instant::now() + WINDOW;
    loop {
        thread::sleep(Duration::from_secs(1));
        let status = ipc::request(name::PAIR_STATUS, token(&secret), &p.flags)?;
        match status["state"].as_str() {
            Some("approved") => break,
            Some("pending") if Instant::now() < deadline => continue,
            Some("denied") => return Err(Error::new("pairing_denied", "The human denied pairing")),
            _ => {
                return Err(Error::new(
                    "pairing_expired",
                    "Pairing was not approved in time",
                ));
            }
        }
    }
    let path = runtime::home()?.join("client.token");
    write_private(&path, secret.as_bytes())?;
    Ok(json!({"paired": true, "name": name, "tokenFile": path}))
}
pub fn unpair(p: &Parsed) -> Result<Value> {
    let path = runtime::home()?.join("client.token");
    let revoked = match runtime::client_token()? {
        Some(secret) => {
            ipc::request(name::PAIR_REVOKE, token(&secret), &p.flags)?;
            true
        }
        None => false,
    };
    // No exists() probe: it follows symlinks and races the removal.
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    Ok(json!({"revoked": revoked}))
}
#[cfg(test)]
mod tests {
    #[test]
    fn codes_are_six_digits() {
        for random in [0, 7, 999_999, 1_000_000 + 42, u128::MAX] {
            let code = super::code(random);
            assert_eq!(code.len(), 7);
            assert_eq!(code.as_bytes()[3], b'-');
            assert!(code.chars().all(|c| c.is_ascii_digit() || c == '-'));
        }
        assert_eq!(super::code(42), "000-042");
    }
}
