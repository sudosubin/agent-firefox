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
    /// Client-side SPA navigation (history.pushState + popstate)
    ///
    /// Same origin only.
    Pushstate { url: String },
    /// Run later CSS selectors inside an iframe, or back in the main document
    ///
    /// `frame main` returns to the main document; @eN refs keep their own frame.
    Frame { target: String },
    /// New background agent window
    Window {
        #[command(subcommand)]
        op: WindowOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum WindowOp {
    /// New background agent window
    New { url: Option<String> },
}

#[derive(Options, Debug)]
pub struct WaitOptions {
    /// Selector/ref, or milliseconds
    target: Option<String>,
    #[arg(long)]
    text: Option<String>,
    #[arg(long, value_name = "GLOB")]
    url: Option<String>,
    #[arg(long, value_enum)]
    load: Option<LoadState>,
    #[arg(long, value_enum)]
    state: Option<WaitState>,
    /// Until the human hands the session back
    ///
    /// Use after request-help or while the session is held.
    #[arg(long)]
    handback: bool,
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
        Cmd::Window {
            op: WindowOp::New { url },
        } => Wire::new(
            name::TAB_NEW,
            args(|a| {
                a.url = url.into();
                a.window = some(true);
            }),
        ),
    })
}

pub(crate) fn wait(o: WaitOptions) -> Result<Wire> {
    let conditions = [
        o.target.is_some(),
        o.text.is_some(),
        o.url.is_some(),
        o.load.is_some(),
        o.handback,
    ];
    require(
        conditions.iter().filter(|c| **c).count() == 1,
        "wait needs exactly one selector/ms, --text, --url, --load or --handback",
    )?;
    if o.state.is_some() {
        require(
            o.target
                .as_deref()
                .is_some_and(|t| !t.is_empty() && !t.bytes().all(|b| b.is_ascii_digit())),
            "--state requires a selector/ref",
        )?;
    }
    Ok(Wire::new(
        name::WAIT,
        Args {
            target: o.target.into(),
            text: o.text.into(),
            url: o.url.into(),
            load: o.load.map(name_of).into(),
            handback: o.handback.then_some(true).into(),
            state: some(o.state.map(name_of).unwrap_or_else(|| "visible".into())),
            ..Args::default()
        },
    ))
}
