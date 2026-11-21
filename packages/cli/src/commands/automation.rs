//! Multi-step work: batch, flow, auth vault.
mod auth;
pub(crate) mod flow;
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
pub enum Cmd {
    /// Run up to 20 commands: "cmd args" strings, JSON argv arrays, or stdin lines
    ///
    /// Failures continue unless --bail; human intervention, a pause or the deadline always stops.
    Batch {
        /// Command strings ("open x" "click @e1"), one JSON argv array list, or "-" for stdin
        commands: Vec<String>,
        /// Stop at the first failure (batch_failed)
        #[arg(long)]
        bail: bool,
    },
    /// Saved flows: record a session's steps, save and replay them
    ///
    /// Steps are recorded only with --capture flow.
    Flow {
        #[command(subcommand)]
        op: FlowOp,
    },
    /// Encrypted credential vault (passwords never reach the model)
    ///
    /// AES-256-GCM in ~/.agent-firefox/auth/; passwords are never printed.
    Auth {
        #[command(subcommand)]
        op: AuthOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum FlowOp {
    /// Steps recorded so far in this session
    Steps,
    /// Save the steps since the last open as a flow
    ///
    /// --param KEY=VALUE turns VALUE into {{KEY}}; --from/--to pick other steps.
    Save {
        name: String,
        #[arg(long)]
        from: Option<u64>,
        #[arg(long)]
        to: Option<u64>,
        #[arg(long = "param", value_name = "KEY=VALUE")]
        params: Vec<String>,
        #[arg(long)]
        description: Option<String>,
    },
    /// Replay a saved flow
    ///
    /// Stops at the first failure; steps that ran are never resent.
    Run {
        name: String,
        /// Value for a {{KEY}} parameter
        #[arg(long = "param", value_name = "KEY=VALUE")]
        params: Vec<String>,
    },
    /// Saved flows with their parameters
    List {
        /// Only flows that start on this host
        #[arg(long)]
        origin: Option<String>,
    },
}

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

pub fn wire(command: Cmd) -> Result<Wire> {
    Ok(match command {
        Cmd::Batch { commands, bail } => {
            let text = match commands.as_slice() {
                [] => batch_stdin()?,
                [only] if only == "-" => batch_stdin()?,
                [only] if only.trim_start().starts_with('[') => only.clone(),
                lines => serde_json::to_string(
                    &lines.iter().map(|l| words(l)).collect::<Result<Vec<_>>>()?,
                )?,
            };
            let mut w = batch(&text)?;
            w.args.bail = bail.then_some(true).into();
            w
        }
        Cmd::Flow { op } => match op {
            FlowOp::Steps => Wire::new(name::FLOW_STEPS, Args::default()).runs(flow::steps),
            FlowOp::Save {
                name,
                from,
                to,
                params,
                description,
            } => {
                let params = params_of(params)?;
                Wire::new(
                    name::FLOW_SAVE,
                    args(|a| {
                        a.from = from.map(SafeInteger).into();
                        a.to = to.map(SafeInteger).into();
                        a.values = (!params.is_empty()).then_some(params).into();
                        a.text = description.into();
                    }),
                )
                .named(name)
                .runs(flow::save)
            }
            FlowOp::Run { name, params } => {
                let params = params_of(params)?;
                Wire::new(name::FLOW_RUN, args(|a| a.values = some(params)))
                    .named(name)
                    .runs(flow::run)
            }
            FlowOp::List { origin } => {
                Wire::new(name::FLOW_LIST, args(|a| a.filter = origin.into())).runs(flow::list)
            }
        },
        Cmd::Auth { op } => match op {
            AuthOp::Save {
                name,
                url,
                username,
                password_stdin,
                password,
                username_selector,
                password_selector,
            } => {
                require(
                    password_stdin || password.is_some(),
                    "auth save needs --password-stdin or --password",
                )?;
                Wire::new(
                    name::AUTH_SAVE,
                    args(|a| {
                        a.url = some(url);
                        a.username = some(username);
                        a.password = password.into();
                        a.username_selector = username_selector.into();
                        a.password_selector = password_selector.into();
                    }),
                )
                .named(name)
                .runs(auth::save)
            }
            AuthOp::Login { name, no_navigate } => Wire::new(
                name::AUTH_LOGIN,
                args(|a| a.no_navigate = no_navigate.then_some(true).into()),
            )
            .named(name)
            .runs(auth::login),
            AuthOp::List => {
                Wire::new(name::AUTH_LIST, Args::default()).runs(|_| listing("auth", "json"))
            }
            AuthOp::Show { name } => Wire::new(name::AUTH_SHOW, Args::default())
                .named(name)
                .runs(auth::show),
            AuthOp::Delete { name } => Wire::new(name::AUTH_DELETE, Args::default())
                .named(name)
                .runs(|p| clear("auth", p.name.as_deref())),
        },
    })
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
