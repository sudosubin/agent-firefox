//! The command surface: one module per group, owning its clap definition and wire mapping.
pub mod act;
pub mod automation;
pub mod capture;
pub mod common;
pub mod data;
#[cfg(test)]
mod docs;
pub mod navigate;
pub mod network;
pub mod observe;
pub mod page;
pub mod session;
pub mod set;
pub mod spec;
pub mod store;
pub mod system;
pub mod tab;

use crate::{
    cli::{Parsed, Wire},
    ipc, output,
    protocol::Result,
};
use clap::Subcommand;
use serde_json::{Value, json};

/// One command group: its CLI subcommands, and the MCP tool that exposes them.
pub struct Group {
    /// The group heading in the docs command list (a test generates it).
    #[cfg_attr(not(test), allow(dead_code))]
    pub name: &'static str,
    pub about: &'static str,
    pub tool: &'static str,
    commands: fn() -> clap::Command,
}
impl Group {
    /// (name, one-line help) of each top-level command in the group, from clap.
    pub fn members(&self) -> Vec<(String, String)> {
        (self.commands)()
            .get_subcommands()
            .map(|c| {
                let about = c.get_about().map(|a| a.to_string()).unwrap_or_default();
                (c.get_name().to_owned(), about)
            })
            .collect()
    }
}
fn group<C: Subcommand>() -> clap::Command {
    C::augment_subcommands(clap::Command::new("group"))
}
pub const GROUPS: &[Group] = &[
    Group {
        name: "navigate",
        about: "Navigate the selected tab and wait for conditions.",
        tool: "af_navigate",
        commands: group::<navigate::Cmd>,
    },
    Group {
        name: "observe",
        about: "Read the page without acting.",
        tool: "af_observe",
        commands: group::<observe::Cmd>,
    },
    Group {
        name: "act",
        about: "Act on elements with synthetic DOM input.",
        tool: "af_act",
        commands: group::<act::Cmd>,
    },
    Group {
        name: "tab",
        about: "Tabs by native ID or label; new tabs join this session's tab group.",
        tool: "af_tab",
        commands: group::<tab::Cmd>,
    },
    Group {
        name: "page",
        about: "Page internals: console, errors, dialogs, eval, init scripts, React, WebMCP.",
        tool: "af_page",
        commands: group::<page::Cmd>,
    },
    Group {
        name: "network",
        about: "Network capture, routes, HAR and replay.",
        tool: "af_network",
        commands: group::<network::Cmd>,
    },
    Group {
        name: "set",
        about: "Emulation for this session's tabs.",
        tool: "af_set",
        commands: group::<set::Cmd>,
    },
    Group {
        name: "data",
        about: "Cookies, storage, extraction, saved state and file transfers.",
        tool: "af_data",
        commands: group::<data::Cmd>,
    },
    Group {
        name: "capture",
        about: "Screenshots, PDF, recordings, traces, vitals and accessibility audits.",
        tool: "af_capture",
        commands: group::<capture::Cmd>,
    },
    Group {
        name: "automation",
        about: "Batches, saved flows and the credential vault.",
        tool: "af_automation",
        commands: group::<automation::Cmd>,
    },
    Group {
        name: "session",
        about: "Task lifecycle and human control.",
        tool: "af_session",
        commands: group::<session::Cmd>,
    },
    Group {
        name: "system",
        about: "Profiles and diagnostics.",
        tool: "af_system",
        commands: group::<system::Cmd>,
    },
];
#[derive(Subcommand, Debug)]
pub enum Command {
    #[command(flatten)]
    Navigate(navigate::Cmd),
    #[command(flatten)]
    Observe(observe::Cmd),
    #[command(flatten)]
    Act(act::Cmd),
    #[command(flatten)]
    Tab(tab::Cmd),
    #[command(flatten)]
    Page(page::Cmd),
    #[command(flatten)]
    Network(network::Cmd),
    #[command(flatten)]
    Set(set::Cmd),
    #[command(flatten)]
    Data(data::Cmd),
    #[command(flatten)]
    Capture(capture::Cmd),
    #[command(flatten)]
    Automation(automation::Cmd),
    #[command(flatten)]
    Session(session::Cmd),
    #[command(flatten)]
    System(system::Cmd),
}

pub fn wire(command: Command) -> Result<Wire> {
    match command {
        Command::Navigate(c) => navigate::wire(c),
        Command::Observe(c) => observe::wire(c),
        Command::Act(c) => act::wire(c),
        Command::Tab(c) => tab::wire(c),
        Command::Page(c) => page::wire(c),
        Command::Network(c) => network::wire(c),
        Command::Set(c) => set::wire(c),
        Command::Data(c) => data::wire(c),
        Command::Capture(c) => capture::wire(c),
        Command::Automation(c) => automation::wire(c),
        Command::Session(c) => session::wire(c),
        Command::System(c) => system::wire(c),
    }
}

/// Runs a parsed command, recording its step when the session captures flows.
pub fn execute(p: Parsed) -> Result<Value> {
    use automation::flow;
    let (command, session) = (p.command.clone(), p.flags.session.clone());
    if p.flags.capture_flow {
        flow::start_capture(&session)?;
    }
    // Only flow-recordable commands need their arguments after dispatch consumes them.
    let args = spec::batch_allowed(&command).then(|| p.args.clone());
    let result = dispatch(p);
    if result.is_ok() {
        if let Some(args) = &args {
            flow::record_step(&session, &command, args);
        }
        if command == spec::name::CLOSE {
            flow::end_capture(Some(&session));
        } else if command == spec::name::CLOSE_ALL {
            flow::end_capture(None);
        }
    }
    result
}
/// Prelude hooks, then the CLI handler or one extension request, then output shaping.
pub(crate) fn dispatch(mut p: Parsed) -> Result<Value> {
    let registered = page::prelude(&p)?;
    let mut data = match p.run {
        Some(run) => run(&p)?,
        None => ipc::request(&p.command, std::mem::take(&mut p.args), &p.flags)?,
    };
    if data.is_null() {
        data = json!({});
    }
    // Indexing a non-object Value by key panics; only objects carry the extra field.
    if !registered.is_empty()
        && let Some(object) = data.as_object_mut()
    {
        object.insert("initScripts".into(), json!(registered));
    }
    output::shape(&mut data, &p.flags);
    Ok(data)
}
