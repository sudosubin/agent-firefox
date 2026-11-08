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
