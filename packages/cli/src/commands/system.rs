//! Setup and operations: profiles, doctor, install, pair, mcp, skills, upgrade.
mod install;
mod maintenance;
mod pair;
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
    /// Connected Firefox profiles
    Profiles,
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

}

