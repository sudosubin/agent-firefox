//! Setup and operations: profiles, doctor, install, pair, mcp, skills, upgrade.
mod install;
mod maintenance;
mod pair;
mod skills;
use super::{common::*, spec::name};
use crate::{
    cli::Wire,
    protocol::{Result, dto::Args, require},
};
use clap::Subcommand;

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Connected Firefox profiles
    Profiles,
    /// Connection diagnostics
    Doctor {
        /// Also remove stale runtime files
        ///
        /// Removes step logs and capture markers older than 7 days.
        #[arg(long)]
        fix: bool,
    },
    /// Serve MCP over stdio
    ///
    /// One tool per command group, through the CLI parser; close --all, auth save/delete and skills
    /// are CLI only.
    Mcp,
    /// Pair this client; the human approves the code in the Firefox popup
    ///
    /// Needed when "Require paired clients" is on; the token is saved to
    /// ~/.agent-firefox/client.token.
    Pair {
        /// Name shown to the human
        #[arg(long)]
        name: Option<String>,
    },
    /// Revoke and delete this client's pairing token
    Unpair,
    /// Register the native messaging host (Firefox connects to the CLI through it)
    Install {
        #[arg(long, value_name = "PATH")]
        manifest_dir: Option<String>,
        #[arg(long, value_name = "NAME")]
        host_name: Option<String>,
    },

    /// Bundled skills: list, get NAME, path
    ///
    /// Always matches the installed CLI.
    Skills {
        #[command(subcommand)]
        op: Option<SkillsOp>,
    },
    /// Check whether this source checkout is behind its upstream (runs nothing)
    Upgrade,
}

#[derive(Subcommand, Debug)]
pub enum SkillsOp {
    /// Bundled skills (default)
    List,
    /// Print a skill: core is the usage guide
    Get {
        names: Vec<String>,
        /// Print only this reference (repeatable): input, tabs, data, more
        #[arg(long = "ref", value_name = "NAME")]
        refs: Vec<String>,
        /// Include every reference
        #[arg(long)]
        full: bool,
        /// Print every skill
        #[arg(long)]
        all: bool,
    },
    /// Write a skill to ~/.agent-firefox/skills and print its directory
    Path { name: Option<String> },
}

pub fn wire(command: Cmd) -> Result<Wire> {
    let plain = |command| Wire::new(command, Args::default());
    Ok(match command {
        Cmd::Profiles => plain(name::PROFILES),
        Cmd::Doctor { fix: false } => plain(name::DOCTOR),
        Cmd::Doctor { fix: true } => plain(name::DOCTOR_FIX).runs(maintenance::doctor_fix),
        Cmd::Mcp => plain(name::MCP),
        Cmd::Unpair => plain(name::UNPAIR).runs(pair::unpair),
        Cmd::Pair { name } => {
            if let Some(name) = &name {
                require(
                    !name.trim().is_empty() && name.chars().count() <= 80,
                    "Pairing name must be 1..80 characters",
                )?;
            }
            Wire::new(name::PAIR, args(|a| a.name = name.into())).runs(pair::pair)
        }
        Cmd::Install {
            manifest_dir,
            host_name,
        } => plain(name::INSTALL)
            .runs(move |_| install::install(manifest_dir.as_deref(), host_name.as_deref())),
        Cmd::Upgrade => plain(name::UPGRADE).runs(maintenance::upgrade),
        Cmd::Skills { op } => match op {
            None | Some(SkillsOp::List) => plain(name::SKILLS_LIST).runs(skills::list),
            Some(SkillsOp::Get {
                names,
                refs,
                full,
                all,
            }) => plain(name::SKILLS_GET).runs(move |_| skills::get(&names, &refs, full, all)),
            Some(SkillsOp::Path { name }) => {
                plain(name::SKILLS_PATH).runs(move |_| skills::path(name.as_deref()))
            }
        },
    })
}
