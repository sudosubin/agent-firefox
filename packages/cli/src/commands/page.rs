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
    /// React components: tree, inspect ID, renders start|stop, suspense
    ///
    /// Read-only, via bippy.
    React {
        #[command(subcommand)]
        op: ReactOp,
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
