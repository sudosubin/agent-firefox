//! Task lifecycle and human control: session, close, resume, request-help, confirm, deny, containers.
use super::{common::*, spec::name};
use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, some},
        require,
    },
};
use clap::Subcommand;

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// This session's tabs and policy; "session list" for all sessions
    Session {
        #[command(subcommand)]
        op: Option<SessionOp>,
    },
    /// Firefox containers
    Containers {
        #[command(subcommand)]
        op: Option<ContainersOp>,
    },
    /// Ask the human for help; the task stays held until hand-back
    ///
    /// Only the human's hand-back in the popup releases it; wait with wait --handback.
    RequestHelp { message: String },
    /// End the task (Firefox keeps running)
    ///
    /// Closes the task's own tabs; borrowed and human-touched tabs stay open.
    #[command(visible_aliases = ["quit", "exit"])]
    Close {
        /// End every task session in the profile
        ///
        /// Also ends other sessions; CLI only.
        #[arg(long)]
        all: bool,
    },
    /// Resume after reconciling human input
    ///
    /// Releases this session's hold (after browser_restart, check tab list first); a global pause
    /// is released only in the popup.
    Resume,
    /// Approve an action held by --confirm-actions
    ///
    /// Held actions expire after 5 minutes.
    Confirm { id: String },
    /// Deny an action held by --confirm-actions
    Deny { id: String },
}

#[derive(Subcommand, Debug)]
pub enum SessionOp {
    /// All sessions in the profile
    List,
}

#[derive(Subcommand, Debug)]
pub enum ContainersOp {
    /// Firefox containers
    List,
    /// Create a container
    Create { name: String },
}

pub fn wire(command: Cmd) -> Result<Wire> {
    let plain = |command| Wire::new(command, Args::default());
    Ok(match command {
        Cmd::Close { all: true } => plain(name::CLOSE_ALL),
        Cmd::Close { all: false } => plain(name::CLOSE),
        Cmd::Resume => plain(name::RESUME),
        Cmd::Session { op: None } => plain(name::SESSION_INFO),
        Cmd::Session {
            op: Some(SessionOp::List),
        } => plain(name::SESSION_LIST),
        Cmd::Containers { op } => match op.unwrap_or(ContainersOp::List) {
            ContainersOp::List => plain(name::CONTAINERS_LIST),
            ContainersOp::Create { name } => {
                Wire::new(name::CONTAINERS_CREATE, args(|a| a.name = some(name)))
            }
        },
        Cmd::RequestHelp { message } => {
            require(
                !message.trim().is_empty() && message.chars().count() <= 500,
                "request-help needs a 1..500 character message",
            )?;
            Wire::new(name::REQUEST_HELP, args(|a| a.text = some(message)))
        }
        Cmd::Confirm { id } => Wire::new(name::CONFIRM, token(&id)),
        Cmd::Deny { id } => Wire::new(name::DENY, token(&id)),
    })
}
