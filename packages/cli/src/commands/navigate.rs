//! Navigation, waiting and frames: open, back, forward, reload, wait, pushstate, frame, window.
use super::common::*;
use crate::commands::spec::name;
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
    /// Navigate the selected tab (or a new background tab)
    ///
    /// HTTP(S) only. Without a selected tab, opens a background tab.
    #[command(visible_aliases = ["goto", "navigate"])]
    Open { url: String },
    /// Go back in history
    Back,
    /// Go forward in history
    Forward,
    /// Reload the page
    Reload,
    /// Wait for an element, milliseconds, text, URL, load state or hand-back
    Wait(WaitOptions),
    /// Run later CSS selectors inside an iframe, or back in the main document
    ///
    /// `frame main` returns to the main document; @eN refs keep their own frame.
    Frame { target: String },
    /// New background agent window
    Window {
        #[arg(value_parser = ["new"])]
        op: String,
        url: Option<String>,
    },
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum LoadState {
    Load,
    Domcontentloaded,
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum WaitState {
    Visible,
    Hidden,
    Attached,
    Detached,
}

pub fn wire(command: Cmd) -> Result<Wire> {
    Ok(match command {
        Cmd::Open { url } => Wire::new(name::OPEN, args(|a| a.url = some(url))),
        Cmd::Back => Wire::new(name::BACK, Args::default()),
        Cmd::Forward => Wire::new(name::FORWARD, Args::default()),
        Cmd::Reload => Wire::new(name::RELOAD, Args::default()),
        Cmd::Wait(o) => wait(o)?,
        Cmd::Pushstate { url } => Wire::new(name::PUSHSTATE, args(|a| a.url = some(url))),
        Cmd::Frame { target } => Wire::new(name::FRAME, args(|a| a.selector = some(target))),
        Cmd::Window { op: _, url } => Wire::new(
            name::TAB_NEW,
            args(|a| {
                a.url = url.into();
                a.window = some(true);
            }),
        ),
    })
}

