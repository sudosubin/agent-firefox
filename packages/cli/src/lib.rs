mod commands;
/// Development only: the wire DTO registry and published contract.
#[doc(hidden)]
pub mod contracts;
mod files;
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
