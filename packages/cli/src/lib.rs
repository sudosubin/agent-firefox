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

/// The core usage guide (`skills get core`): setup, the snapshot loop, tabs, hand-offs, safety.
const SKILL: &str = include_str!("../../../skill-data/core/SKILL.md");
/// Details loaded with `skills get core --ref NAME`.
const SKILL_REFERENCES: &[(&str, &str)] = &[
    (
        "input",
        include_str!("../../../skill-data/core/references/input.md"),
    ),
    (
        "tabs",
        include_str!("../../../skill-data/core/references/tabs.md"),
    ),
    (
        "data",
        include_str!("../../../skill-data/core/references/data.md"),
    ),
    (
        "more",
        include_str!("../../../skill-data/core/references/more.md"),
    ),
];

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
            let json_mode = std::env::args_os()
                .skip(1)
                .take_while(|a| a != "--")
                .any(|a| a == "--json");
            print(
                &invalid("Arguments must be valid UTF-8").response(),
                json_mode,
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
        let p = cli::parse(&argv)?;
        json_mode = p.flags.json;
        match p.command.as_str() {
            "version" => out(format_args!("{VERSION}\n")),
            "help" => out(format_args!("{}", p.local.help.as_deref().unwrap_or(""))),
            spec::name::MCP => mcp::serve(&p.flags)?,
            _ => return commands::execute(p).map(|data| Some(success(data))),
        }
        Ok(None)
    })();
    match result {
        Ok(Some(value)) => {
            print(&value, json_mode);
            std::process::exit(0);
        }
        Ok(None) => {}
        Err(e) => {
            print(&e.response(), json_mode);
            std::process::exit(if e.code == "invalid_arguments" { 2 } else { 1 });
        }
    }
}
