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
/// The groups in docs and MCP order: the `GROUPS` table, the clap `Command` and `wire` from one list.
macro_rules! groups {
    ($($variant:ident $module:ident: $about:literal,)*) => {
        pub const GROUPS: &[Group] = &[$(Group {
            name: stringify!($module),
            about: $about,
            tool: concat!("af_", stringify!($module)),
            commands: group::<$module::Cmd>,
        },)*];
        #[derive(Subcommand, Debug)]
        pub enum Command {
            $(#[command(flatten)] $variant($module::Cmd),)*
        }
        pub fn wire(command: Command) -> Result<Wire> {
            match command {
                $(Command::$variant(c) => $module::wire(c),)*
            }
        }
    };
}
groups! {
    Navigate navigate: "Navigate the selected tab and wait for conditions.",
    Observe observe: "Read the page without acting.",
    Act act: "Act on elements with synthetic DOM input.",
    Tab tab: "Tabs by native ID or label; new tabs join this session's tab group.",
    Page page: "Page internals: console, errors, dialogs, eval, init scripts, React, WebMCP.",
    Network network: "Network capture, routes, HAR and replay.",
    Set set: "Emulation for this session's tabs.",
    Data data: "Cookies, storage, extraction, saved state and file transfers.",
    Capture capture: "Screenshots, PDF, recordings, traces, vitals and accessibility audits.",
    Automation automation: "Batches, saved flows and the credential vault.",
    Session session: "Task lifecycle and human control.",
    System system: "Profiles and diagnostics.",
}

/// Runs a parsed command, recording its step when the session captures flows.
pub fn execute(p: Parsed) -> Result<Value> {
    use automation::flow;
    let (command, session) = (p.command, p.flags.session.clone());
    if p.flags.capture_flow {
        flow::start_capture(&session)?;
    }
    // Only flow-recordable commands need their arguments after dispatch consumes them.
    let args = flow::recordable(command, &p.args).then(|| p.args.clone());
    let result = dispatch(p);
    if let Ok(data) = &result {
        if let Some(args) = &args {
            flow::record_step(&session, command, args);
        }
        if command == spec::name::CLOSE {
            flow::end_capture(&session);
        } else if command == spec::name::CLOSE_ALL
            && let Some(closed) = data["sessions"].as_object()
        {
            // Only this profile's sessions closed; other profiles' captures stay.
            closed
                .keys()
                .filter(|name| crate::runtime::check_session(name).is_ok())
                .for_each(|name| flow::end_capture(name));
        }
    }
    result
}
/// Prelude hooks, then the CLI handler or one extension request, then output shaping.
pub(crate) fn dispatch(mut p: Parsed) -> Result<Value> {
    let registered = page::prelude(&p)?;
    let result = match &p.run {
        Some(run) => run.call(&p),
        None => ipc::request(p.command, std::mem::take(&mut p.args), &p.flags),
    };
    // A stopped batch or flow returns what already ran in its error details.
    let mut data = result.map_err(|mut e| {
        if let Some(details) = e.details.as_deref_mut() {
            output::shape(details, &p.flags);
        }
        e
    })?;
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
