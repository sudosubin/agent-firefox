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

