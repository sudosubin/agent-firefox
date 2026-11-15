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
    /// Ask the human for help; the task stays held until hand-back
    ///
    /// Only the human's hand-back in the popup releases it; wait with wait --handback.
    RequestHelp { message: String },
    /// Resume after reconciling human input
    ///
    /// Releases this session's hold (after browser_restart, check tab list first); a global pause
    /// is released only in the popup.
    Resume,
}

#[derive(Subcommand, Debug)]
pub enum SessionOp {
    /// All sessions in the profile
    List,
}

