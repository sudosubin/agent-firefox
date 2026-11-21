use super::common::*;
use super::spec::{batch_allowed, name};
use super::store::{clear, listing};
use crate::{
    cli::{Global, Local, Wire, parse_with_globals},
    protocol::{
        Result,
        dto::{Args, BatchCommand, SafeInteger, some},
        invalid, require,
    },
};
use clap::Subcommand;

#[derive(Subcommand, Debug)]
pub enum AuthOp {
    /// Encrypt and store credentials for a site
    Save {
        name: String,
        #[arg(long)]
        url: String,
        #[arg(long)]
        username: String,
        /// Read the password from stdin (preferred)
        #[arg(long, conflicts_with = "password")]
        password_stdin: bool,
        #[arg(long)]
        password: Option<String>,
        #[arg(long)]
        username_selector: Option<String>,
        #[arg(long)]
        password_selector: Option<String>,
    },
    /// Fill and submit a saved login
    ///
    /// Fills and submits only on the saved origin (else auth_origin_mismatch).
    Login {
        name: String,
        /// Use the current page instead of opening the saved URL
        #[arg(long)]
        no_navigate: bool,
    },
    /// Saved credentials (no passwords)
    List,
    /// One saved credential (no password)
    Show { name: String },
    /// Delete saved credentials
    Delete { name: String },
}

/// KEY=VALUE pairs with a non-empty, name-like KEY.
fn params_of(params: Vec<String>) -> Result<Vec<String>> {
    for p in &params {
        let key = p.split_once('=').map_or("", |(k, _)| k);
        require(
            !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
            "--param takes KEY=VALUE (KEY: letters, digits, _)",
        )?;
    }
    Ok(params)
}

/// Shell-like word splitting for one stdin batch line (quotes and backslashes).
pub(crate) fn words(line: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    let mut word = String::new();
    let (mut quote, mut started, mut chars) = (None, false, line.chars());
    while let Some(c) = chars.next() {
        match (quote, c) {
            (None, '\\') | (Some('"'), '\\') => {
                word.extend(chars.next());
                started = true;
            }
            (None, '\'' | '"') => {
                quote = Some(c);
                started = true;
            }
            (Some(q), c) if c == q => quote = None,
            (None, c) if c.is_whitespace() => {
                if started {
                    out.push(std::mem::take(&mut word));
                    started = false;
                }
            }
            (_, c) => {
                word.push(c);
                started = true;
            }
        }
    }
    require(quote.is_none(), "Unterminated quote in batch line")?;
    if started {
        out.push(word);
    }
    Ok(out)
}

pub(crate) fn batch_stdin() -> Result<String> {
    use std::io::Read;
    const MAX: u64 = 1024 * 1024;
    let mut text = String::new();
    // Read one byte past MAX: a silent cut could turn the last line into another command.
    let read = std::io::stdin().take(MAX + 1).read_to_string(&mut text)?;
    require(read as u64 <= MAX, "Batch input exceeds 1 MiB")?;
    if text.trim_start().starts_with('[') {
        return Ok(text);
    }
    let rows = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| words(l.strip_prefix("agent-firefox ").unwrap_or(l)))
        .collect::<Result<Vec<_>>>()?;
    Ok(serde_json::to_string(&rows)?)
}

pub(crate) fn batch(text: &str) -> Result<Wire> {
    let rows: Vec<Vec<String>> =
        serde_json::from_str(text).map_err(|_| invalid("Batch requires JSON argv arrays"))?;
    require(
        !rows.is_empty() && rows.len() <= 20,
        "Batch accepts 1..20 argv arrays",
    )?;
    let mut commands = Vec::with_capacity(rows.len());
    for row in rows {
        require(
            !row.is_empty() && row[0] != "batch",
            "Unsupported batch command",
        )?;
        let (global, child) = parse_with_globals(&row)?;
        require(batch_allowed(&child.command), "Unsupported batch command")?;
        require(
            global == Global::default() && child.local == Local::default() && child.run.is_none(),
            "Batch items cannot override globals or use local output formatting",
        )?;
        commands.push(BatchCommand {
            command: child.command,
            args: child.args,
        });
    }
    Ok(Wire::new(
        name::BATCH,
        Args {
            commands: some(commands),
            ..Args::default()
        },
    ))
}
