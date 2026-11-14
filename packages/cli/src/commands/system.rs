//! Setup and operations: profiles, doctor, install, pair, mcp, skills, upgrade.
mod install;
mod maintenance;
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
    /// Register the native messaging host (Firefox connects to the CLI through it)
    Install {
        #[arg(long, value_name = "PATH")]
        manifest_dir: Option<String>,
        #[arg(long, value_name = "NAME")]
        host_name: Option<String>,
    },

}

