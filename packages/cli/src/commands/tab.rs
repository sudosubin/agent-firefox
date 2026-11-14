use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, some},
        require,
    },
};
use clap::{Args as Options, Subcommand, ValueEnum};

#[derive(Options, Debug)]
#[command(args_conflicts_with_subcommands = true)]
pub struct TabOptions {
    #[command(subcommand)]
    op: Option<TabOp>,
    /// Select a tab: N, tN or label
    target: Option<String>,
}

#[derive(Subcommand, Debug)]
pub enum TabOp {
    /// All normal tabs in the profile
    List {
        /// URL/title substring
        #[arg(long)]
        filter: Option<String>,
    },
    /// Open a background tab in this session's tab group
    ///
    /// A tab moved out of the group stays reachable but is kept when the task closes.
    New {
        url: Option<String>,
        /// Session-scoped alias for the tab ID
        ///
        /// a-z first, then a-z, 0-9, _ or -; at most 32 characters.
        #[arg(long)]
        label: Option<String>,
        /// Open in a new background agent window instead of the current window
        #[arg(long)]
        window: bool,
    },
    /// Close a tab of this session
    ///
    /// Only tabs this task opened or borrowed; tab_locked while another session holds it.
    Close { target: Option<String> },
}

