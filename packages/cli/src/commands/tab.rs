//! Tabs: list, new, select, close, borrow, return, keep.
use super::{common::*, spec::name};
use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, some},
        require,
    },
};
use clap::{Args as Options, Subcommand, ValueEnum};

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// List, create, select or close tabs
    ///
    /// Native Firefox tab IDs; only tabs this task opened or borrowed (else tab_not_owned).
    Tab(TabOptions),
}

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
    /// Select a tab this task opened or borrowed
    Select { target: String },
    /// Close a tab of this session
    ///
    /// Only tabs this task opened or borrowed; tab_locked while another session holds it.
    Close { target: Option<String> },
    /// Borrow an existing tab (the human approves in the popup)
    ///
    /// The only way to use a tab this task did not open. Waits up to --timeout for approval unless
    /// "Borrow tabs without asking" is on.
    Borrow { target: String },
    /// Give a borrowed tab back to the human
    Return { target: String },
    /// Set a tab's discarding: live, default or frozen
    ///
    /// live never discards, default restores Firefox's behaviour, frozen discards while hidden.
    Keep { mode: Keep, target: Option<String> },
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
pub enum Keep {
    Live,
    #[value(alias = "default")]
    Throttled,
    Frozen,
}

pub fn wire(command: Cmd) -> Result<Wire> {
    let Cmd::Tab(o) = command;
    let target = |command, target: &str| -> Result<Wire> {
        let target = tab_target(target)?;
        Ok(Wire::new(command, args(|a| a.target = some(target))))
    };
    let optional = |command, target: Option<String>| -> Result<Wire> {
        let target = target.as_deref().map(tab_target).transpose()?;
        Ok(Wire::new(command, args(|a| a.target = target.into())))
    };
    Ok(match (o.op, o.target) {
        (None, None) => Wire::new(name::TAB_LIST, Args::default()),
        (Some(TabOp::List { filter }), _) => {
            Wire::new(name::TAB_LIST, args(|a| a.filter = filter.into()))
        }
        (None, Some(t)) | (Some(TabOp::Select { target: t }), _) => target(name::TAB_SELECT, &t)?,
        (Some(TabOp::Borrow { target: t }), _) => target(name::TAB_BORROW, &t)?,
        (Some(TabOp::Return { target: t }), _) => target(name::TAB_RETURN, &t)?,
        (Some(TabOp::Close { target: t }), _) => optional(name::TAB_CLOSE, t)?,
        (Some(TabOp::Keep { mode, target: t }), _) => {
            let mut w = optional(name::TAB_KEEP, t)?;
            w.args.action = some(name_of(mode));
            w
        }
        (Some(TabOp::New { url, label, window }), _) => {
            if let Some(label) = &label {
                require(
                    valid_label(label),
                    "Tab labels: a letter first, then letters/digits/_/-, max 32, not a tab ID or subcommand",
                )?;
            }
            Wire::new(
                name::TAB_NEW,
                Args {
                    url: url.into(),
                    label: label.into(),
                    window: window.then_some(true).into(),
                    ..Args::default()
                },
            )
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reserved_labels_are_the_tab_subcommands() {
        let tab = TabOp::augment_subcommands(clap::Command::new("tab"));
        let names: Vec<&str> = tab.get_subcommands().map(|c| c.get_name()).collect();
        assert_eq!(names, RESERVED_LABELS);
    }
}
