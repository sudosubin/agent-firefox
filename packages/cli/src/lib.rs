//! A CLI, MCP server and native messaging host that drive a real Firefox profile via its extension.
#![forbid(unsafe_code)]
mod cli;
mod commands;
/// Development only: the wire DTO registry and published contract.
#[doc(hidden)]
pub mod contracts;
mod files;
mod host;
mod ipc;
mod mcp;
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
fn print(result: Result<Value>, json_mode: bool) {
    match result {
        Ok(data) if json_mode => out(format_args!("{}\n", success(data))),
        Err(e) if json_mode => out(format_args!("{}\n", e.response())),
        Ok(data) => {
            out(format_args!("{}", output::render(&data, true)));
            if let Some(warning) = output::warning(&data) {
                err(format_args!("{warning}\n"));
            }
        }
        Err(e) => {
            // Messages can quote the page (eval errors, titles).
            err(format_args!("{}\n", output::printable(&e.to_string())));
            if let Some(d) = &e.details {
                err(format_args!("{d:#}\n"));
            }
        }
    }
}
/// Modes Firefox and the CLI itself start this executable in.
fn internal(argv: &[String]) -> Option<Result<()>> {
    match argv.first().map(String::as_str)? {
        "--internal-native" => Some(host::run()),
        _ => None,
    }
}
/// Parse, run one command, print, and exit 0 (success), 2 (usage error) or 1 (other failure).
pub fn main() {
    // `env::args` panics on a non-UTF-8 argument; report it as a usage error instead.
    let argv: Vec<String> = match std::env::args_os()
        .skip(1)
        .map(OsString::into_string)
        .collect()
    {
        Ok(argv) => argv,
        Err(_) => {
            let argv: Vec<OsString> = std::env::args_os().skip(1).collect();
            print(
                Err(invalid("Arguments must be valid UTF-8")),
                cli::json_requested(&argv),
            );
            std::process::exit(2);
        }
    };
    if let Some(result) = internal(&argv) {
        if let Err(e) = result {
            eprintln!("{e}");
            std::process::exit(1);
        }
        return;
    }
    let mut json_mode = cli::json_requested(&argv);
    let result = (|| -> Result<Option<Value>> {
        match cli::parse(&argv)? {
            cli::Invocation::Version => out(format_args!("{VERSION}\n")),
            cli::Invocation::Help(help) => out(format_args!("{help}")),
            cli::Invocation::Run(p) => {
                json_mode = p.flags.json;
                if p.command == spec::name::MCP {
                    mcp::serve(&p.flags)?;
                } else {
                    return commands::execute(*p).map(Some);
                }
            }
        }
        Ok(None)
    })();
    match result {
        Ok(Some(data)) => {
            print(Ok(data), json_mode);
            std::process::exit(0);
        }
        Ok(None) => {}
        Err(e) => {
            let status = if e.code == "invalid_arguments" { 2 } else { 1 };
            print(Err(e), json_mode);
            std::process::exit(status);
        }
    }
}
