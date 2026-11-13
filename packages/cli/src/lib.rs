mod host;
mod ipc;
mod native;
mod output;
pub mod protocol;
mod runtime;

/// The command table, exported to the extension by the contracts tool.
pub use commands::spec;
use protocol::*;
use serde_json::Value;
use std::{ffi::OsString, io::Write};

/// Writes to stdout without `println!`'s panic: a closed reader (`| head`) is ignored, other failures exit 1.
fn out(text: std::fmt::Arguments) {
    if let Err(e) = std::io::stdout().lock().write_fmt(text)
        && e.kind() != std::io::ErrorKind::BrokenPipe
    {
        err(format_args!("stdout: {e}\n"));
        std::process::exit(1);
    }
}
fn err(text: std::fmt::Arguments) {
    let _ = std::io::stderr().lock().write_fmt(text);
}
fn print(value: &Value, json_mode: bool) {
    if json_mode {
        out(format_args!("{value}\n"));
    } else if value["success"] != true {
        err(format_args!(
            "{}: {}\n",
            value["error"]["code"].as_str().unwrap_or("error"),
            value["error"]["message"].as_str().unwrap_or("")
        ));
        if let Some(d) = value["error"].get("details") {
            err(format_args!("{d:#}\n"));
        }
    } else {
        out(format_args!("{}", output::render(&value["data"], true)));
        if let Some(warning) = output::warning(&value["data"]) {
            err(format_args!("{warning}\n"));
        }
    }
}
/// Modes Firefox and the CLI itself start this executable in.
fn internal(argv: &[String]) -> Option<Result<()>> {
    match argv.first().map(String::as_str)? {
        "--internal-native" => Some(host::run()),
        "--internal-host-limits" => {
            println!("{}", host::limits());
            Some(Ok(()))
        }
        _ => None,
    }
}
#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Connected Firefox profiles
    Profiles,
    /// Register the native messaging host (Firefox connects to the CLI through it)
    Install {
        #[arg(long, value_name = "PATH")]
        manifest_dir: Option<String>,
        #[arg(long, value_name = "NAME")]
        host_name: Option<String>,
    },

}

fn valid_host(name: &str) -> bool {
    !name.is_empty()
        && name.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        })
}
fn manifest_directory(p: &Parsed) -> Result<PathBuf> {
    if let Some(v) = &p.local.manifest_dir {
        return absolute(v);
    }
    let home = runtime::user_home()?;
    Ok(if cfg!(target_os = "macos") {
        home.join("Library/Application Support/Mozilla/NativeMessagingHosts")
    } else {
        home.join(".mozilla/native-messaging-hosts")
    })
}
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
/// Refuses to replace a registration that is not this exact host.
fn assert_replaceable(destination: &Path, manifest: &Value) -> Result<()> {
    let Ok(m) = fs::symlink_metadata(destination) else {
        return Ok(());
    };
    // Size first: our manifest is well under 64 KiB, so a larger file is not ours and is never read.
    let same = m.is_file()
        && m.uid() == uid()
        && m.len() <= 64 * 1024
        && serde_json::from_slice::<Value>(&fs::read(destination)?)
            .ok()
            .as_ref()
            == Some(manifest);
    if same {
        Ok(())
    } else {
        Err(Error::new(
            "host_conflict",
            "Refusing to replace another native host registration",
        ))
    }
}
fn publish(path: &Path, text: &str, mode: u32) -> Result<()> {
    if let Ok(metadata) = fs::symlink_metadata(path)
        && (!metadata.is_file() || metadata.uid() != uid())
    {
        return Err(Error::new(
            "host_conflict",
            "Refusing unsafe native registration output",
        ));
    }
    let path = path
        .to_str()
        .ok_or_else(|| Error::new("invalid_output", "Non-UTF8 registration path"))?;
    let mut file = AtomicFile::new(path, true)?;
    file.set_mode(mode)?;
    file.write(text.as_bytes())?;
    file.commit()
}
pub fn install(p: &Parsed) -> Result<Value> {
    let name = p.local.host_name.as_deref().unwrap_or(HOST_NAME);
    if !valid_host(name) {
        return Err(Error::new("invalid_host", "Invalid native host name"));
    }
    let runtime = runtime::home()?;
    let directory = manifest_directory(p)?;
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&directory)?;
    let wrapper = runtime.join(format!("{name}-native"));
    let destination = directory.join(format!("{name}.json"));
    let manifest = json!({
        "name": name,
        "description": "agent-firefox local CLI bridge",
        "path": wrapper,
        "type": "stdio",
        "allowed_extensions": [ADDON_ID],
    });
    assert_replaceable(&destination, &manifest)?;
    let utf8 = |p: &Path| {
        p.to_str()
            .map(str::to_owned)
            .ok_or_else(|| Error::new("invalid_output", "Non-UTF8 path"))
    };
    let script = format!(
        "#!/bin/sh\nexport AGENT_FIREFOX_HOME={}\nexec {} --internal-native \"$@\"\n",
        shell_quote(&utf8(&runtime)?),
        shell_quote(&utf8(&std::env::current_exe()?)?)
    );
    publish(&wrapper, &script, 0o700)?;
    publish(
        &destination,
        &serde_json::to_string_pretty(&manifest)?,
        0o600,
    )?;
    Ok(json!({"manifest":destination,"wrapper":wrapper,"addonId":ADDON_ID}))
}
/// Removes one file; false when it is already gone (another process won the race).
fn remove(path: &std::path::Path) -> Result<bool> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}
