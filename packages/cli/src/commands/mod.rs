//! The command surface: one module per group, owning its clap definition and wire mapping.
pub mod act;
pub mod common;
pub mod data;
#[cfg(test)]
mod docs;
pub mod navigate;
pub mod observe;
pub mod page;
pub mod session;
pub mod spec;
pub mod system;
pub mod tab;

use crate::{
    cli::{Parsed, Wire},
    ipc, output,
    protocol::Result,
};
use clap::Subcommand;
use serde_json::{Value, json};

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
        name: "page",
        about: "Page internals: console, errors, dialogs, eval, init scripts, React, WebMCP.",
        tool: "af_page",
        commands: group::<page::Cmd>,
    },
];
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
