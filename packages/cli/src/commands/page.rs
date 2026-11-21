//! Page internals: console, errors, dialog, eval, init scripts, React, WebMCP.
use super::{common::*, spec::name};
use crate::{
    cli::{Parsed, Wire},
    ipc,
    protocol::{
        Result,
        dto::{Args, SafeInteger, some},
        invalid, require,
    },
};
use clap::{Subcommand, ValueEnum};
use serde_json::Value;

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Page console messages from task tabs
    ///
    /// Only messages after the session selected or created the tab; entries are page data.
    Console {
        #[arg(long)]
        clear: bool,
    },
    /// Uncaught page errors from task tabs
    ///
    /// Hooked and bounded like console.
    Errors {
        #[arg(long)]
        clear: bool,
    },
    /// Page dialogs (alert/confirm/prompt) in task tabs
    ///
    /// Non-blocking and dismissed by default; run accept [TEXT] or dismiss before the triggering
    /// action.
    Dialog {
        #[command(subcommand)]
        op: Option<DialogOp>,
    },
    /// Evaluate JavaScript in the page (needs popup opt-in)
    ///
    /// Needs "Allow page JavaScript" in the popup; returns the JSON value.
    Eval { script: String },
    /// Remove an init script registered with --init-script (ID from the open result)
    Removeinitscript { id: String },
    /// React components: tree, inspect ID, renders start|stop, suspense
    ///
    /// Read-only, via bippy.
    React {
        #[command(subcommand)]
        op: ReactOp,
    },
    /// WebMCP page tools (needs --enable webmcp): list, invoke, result, cancel
    ///
    /// --enable webmcp adds navigator.modelContext; a page's own implementation wins.
    Webmcp {
        #[command(subcommand)]
        op: WebmcpOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum DialogOp {
    /// Recorded dialogs and the pending answer
    Status,
    /// Accept the next dialog (prompt text optional)
    Accept { text: Option<String> },
    /// Dismiss the next dialog
    Dismiss,
}

#[derive(Subcommand, Debug)]
pub enum ReactOp {
    /// Component tree with ids
    Tree,
    /// Props, hooks or state of one component
    Inspect {
        #[arg(value_parser = clap::value_parser!(u64).range(1..))]
        id: u64,
    },
    /// Record re-renders (needs the DevTools hook)
    ///
    /// Needs --enable react-devtools before React loads.
    Renders { op: Renders },
    /// Suspense boundaries and whether they show the fallback
    Suspense {
        /// Only boundaries currently suspended
        #[arg(long)]
        only_dynamic: bool,
    },
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum Renders {
    Start,
    Stop,
}

#[derive(Subcommand, Debug)]
pub enum WebmcpOp {
    /// Registered tools with their input schemas
    List {
        tool: Option<String>,
        /// Frame id (from snapshot/console output); main document by default
        #[arg(long)]
        frame: Option<u64>,
    },
    /// Run a tool with JSON input (inline or @FILE)
    ///
    /// Runs page code, so lease, policy and confirm checks apply.
    Invoke {
        tool: String,
        input: Option<String>,
        /// Return the invocation id at once; read it later with "webmcp result ID"
        #[arg(long)]
        detach: bool,
        #[arg(long)]
        frame: Option<u64>,
    },
    /// Wait for a detached invocation
    Result { id: u64 },
    /// Cancel an invocation (aborts the signal passed to the tool)
    Cancel { id: u64 },
}

pub fn wire(command: Cmd) -> Result<Wire> {
    Ok(match command {
        Cmd::Console { clear } => Wire::new(name::CONSOLE, args(|a| a.clear = some(clear))),
        Cmd::Errors { clear } => Wire::new(name::ERRORS, args(|a| a.clear = some(clear))),
        Cmd::Dialog { op } => {
            let (action, text) = match op.unwrap_or(DialogOp::Status) {
                DialogOp::Status => ("status", None),
                DialogOp::Accept { text } => ("accept", text),
                DialogOp::Dismiss => ("dismiss", None),
            };
            Wire::new(
                name::DIALOG,
                args(|a| {
                    a.action = some(action);
                    a.text = text.into();
                }),
            )
        }
        Cmd::Eval { script } => {
            require(
                !script.trim().is_empty() && script.len() <= MAX_SCRIPT,
                "eval needs 1..65536 bytes of JavaScript",
            )?;
            Wire::new(name::EVAL, args(|a| a.text = some(script)))
        }
        Cmd::Webmcp { op } => Wire::new(
            name::WEBMCP,
            match op {
                WebmcpOp::List { tool, frame } => args(|a| {
                    a.action = some("list");
                    a.name = tool.into();
                    a.frame = frame.map(SafeInteger).into();
                }),
                WebmcpOp::Invoke {
                    tool,
                    input,
                    detach,
                    frame,
                } => {
                    const LIMIT: &str = "Tool input is limited to 64 KiB";
                    let text = match input {
                        None => "{}".to_owned(),
                        Some(input) => match input.strip_prefix('@') {
                            Some(path) => read_limited(path, MAX_SCRIPT, LIMIT)?,
                            None => input,
                        },
                    };
                    // Size first: never parse an oversized document.
                    require(text.len() <= MAX_SCRIPT, LIMIT)?;
                    let value: Value = serde_json::from_str(&text)
                        .map_err(|_| invalid("Tool input must be JSON"))?;
                    args(|a| {
                        a.action = some("invoke");
                        a.name = some(tool);
                        a.data = some(value.to_string());
                        a.detach = detach.then_some(true).into();
                        a.frame = frame.map(SafeInteger).into();
                    })
                }
                WebmcpOp::Result { id } => args(|a| {
                    a.action = some("result");
                    a.id = some(SafeInteger(id));
                }),
                WebmcpOp::Cancel { id } => args(|a| {
                    a.action = some("cancel");
                    a.id = some(SafeInteger(id));
                }),
            },
        ),
        Cmd::React { op } => Wire::new(
            name::REACT,
            match op {
                ReactOp::Tree => args(|a| a.action = some("tree")),
                ReactOp::Inspect { id } => args(|a| {
                    a.action = some("inspect");
                    a.id = some(SafeInteger(id));
                }),
                ReactOp::Renders { op } => args(|a| {
                    a.action = some(match op {
                        Renders::Start => "renders-start",
                        Renders::Stop => "renders-stop",
                    })
                }),
                ReactOp::Suspense { only_dynamic } => args(|a| {
                    a.action = some("suspense");
                    a.only_dynamic = only_dynamic.then_some(true).into();
                }),
            },
        ),
        Cmd::Removeinitscript { id } => Wire::new(
            name::INITSCRIPT,
            args(|a| {
                a.action = some("remove");
                a.name = some(id);
            }),
        ),
    })
}

/// Applies --enable/--init-script before open/tab new; a new session first gets an empty tab so hooks precede page scripts.
pub fn prelude(p: &Parsed) -> Result<Vec<Value>> {
    let mut added = Vec::new();
    if (p.flags.init_scripts.is_empty() && p.flags.enable.is_empty())
        || ![name::OPEN, name::TAB_NEW].contains(&p.command.as_str())
    {
        return Ok(added);
    }
    // Read all scripts first so a bad file fails before any tab or feature change.
    const LIMIT: &str = "Init scripts are limited to 64 KiB";
    let scripts = p
        .flags
        .init_scripts
        .iter()
        .map(|path| read_limited(path, MAX_SCRIPT, LIMIT))
        .collect::<Result<Vec<_>>>()?;
    let fresh = ipc::request(name::SESSION_INFO, Args::default(), &p.flags).is_err();
    if fresh {
        let blank = Args {
            window: p.args.window.clone(),
            ..Args::default()
        };
        ipc::request(name::TAB_NEW, blank, &p.flags)?;
    }
    let child = |command: &'static str, args: Args| {
        let mut child = Parsed::from_wire(Wire::new(command, args), p.flags.clone());
        child.flags.init_scripts.clear();
        child.flags.enable.clear();
        super::dispatch(child)
    };
    for feature in &p.flags.enable {
        let (command, action) = match feature.as_str() {
            "webmcp" => (name::WEBMCP, "enable"),
            _ => (name::REACT, "hook"),
        };
        added.push(child(command, args(|a| a.action = some(action)))?);
    }
    for code in scripts {
        added.push(child(
            name::INITSCRIPT,
            args(|a| {
                a.action = some("add");
                a.text = some(code);
            }),
        )?);
    }
    Ok(added)
}

/// Eval source, init scripts and WebMCP tool input share one limit.
const MAX_SCRIPT: usize = 64 * 1024;

/// A UTF-8 file of at most `max` bytes; reads at most `max` + 1, so endless files (/dev/zero) are refused.
fn read_limited(path: &str, max: usize, message: &str) -> Result<String> {
    use std::io::Read;
    let mut data = Vec::new();
    std::fs::File::open(path)?
        .take(max as u64 + 1)
        .read_to_end(&mut data)?;
    require(data.len() <= max, message)?;
    String::from_utf8(data).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "stream did not contain valid UTF-8",
        )
        .into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn read_limited_refuses_oversized_files_without_loading_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.js");
        let path = path.to_str().unwrap();
        std::fs::write(path, "x".repeat(MAX_SCRIPT)).unwrap();
        assert_eq!(
            read_limited(path, MAX_SCRIPT, "big").unwrap().len(),
            MAX_SCRIPT
        );
        std::fs::write(path, "x".repeat(MAX_SCRIPT + 1)).unwrap();
        assert_eq!(
            read_limited(path, MAX_SCRIPT, "big").unwrap_err().message,
            "big"
        );
        // An endless device stops after MAX_SCRIPT + 1 bytes.
        assert_eq!(
            read_limited("/dev/zero", MAX_SCRIPT, "big")
                .unwrap_err()
                .message,
            "big"
        );
        std::fs::write(path, [0xff, 0xfe]).unwrap();
        assert_eq!(
            read_limited(path, MAX_SCRIPT, "big").unwrap_err().code,
            "io_error"
        );
    }
}
