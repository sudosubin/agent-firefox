use super::spec::name;
use crate::{
    cli::{Parsed, Wire},
    files, ipc,
    protocol::{
        Result,
        dto::{Args, SafeInteger, some},
        require,
    },
};
use clap::Subcommand;
use serde_json::Value;

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Session network capture, routes, HAR and replay
    ///
    /// Task tabs only. Metadata is always kept; headers and bodies only during `network har start`.
    Network {
        #[command(subcommand)]
        op: NetworkOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum NetworkOp {
    /// Captured requests
    Requests {
        #[arg(long)]
        filter: Option<String>,
        #[arg(long)]
        clear: bool,
    },
    /// Abort or replace responses for matching URLs in this session's tabs
    ///
    /// Status code and response headers cannot be changed (Firefox MV3 limits).
    Route {
        /// URL glob, * matches any characters
        url: String,
        #[arg(long, conflicts_with = "body")]
        abort: bool,
        /// Replacement response body (the request still reaches the server)
        #[arg(long)]
        body: Option<String>,
        /// Only these request types, e.g. xmlhttprequest,script,image
        #[arg(long, value_delimiter = ',')]
        resource_type: Vec<String>,
    },
    /// Remove one route, or all routes
    Unroute { url: Option<String> },
}

pub fn wire(command: Cmd) -> Result<Wire> {
    let Cmd::Network { op } = command;
    let entry = |command, id| {
        Wire::new(
            command,
            Args {
                index: some(SafeInteger(id)),
                ..Args::default()
            },
        )
    };
    let requests = |command, filter: Option<String>, clear| {
        Wire::new(
            command,
            Args {
                filter: filter.into(),
                clear: some(clear),
                ..Args::default()
            },
        )
    };
    Ok(match op {
        NetworkOp::Requests { filter, clear } => requests(name::NETWORK_REQUESTS, filter, clear),
        NetworkOp::Har { op: HarOp::Start } => Wire::new(name::NETWORK_HAR_START, Args::default()),
        NetworkOp::Request { id } => entry(name::NETWORK_REQUEST, id),
        NetworkOp::Replay { id } => entry(name::NETWORK_REPLAY, id),
        NetworkOp::Route {
            url,
            abort,
            body,
            resource_type,
        } => {
            require(
                abort || body.is_some(),
                "network route needs --abort or --body",
            )?;
            require(
                !url.is_empty() && url.len() <= 2048,
                "Route URL glob must be 1..2048 characters",
            )?;
            require(
                body.as_ref().is_none_or(|b| b.len() <= 1024 * 1024),
                "Route body is limited to 1 MiB",
            )?;
            Wire::new(
                name::NETWORK_ROUTE,
                Args {
                    url: some(url),
                    action: some(if abort { "abort" } else { "fulfill" }),
                    text: body.into(),
                    values: (!resource_type.is_empty()).then_some(resource_type).into(),
                    ..Args::default()
                },
            )
        }
        NetworkOp::Unroute { url } => Wire::new(
            name::NETWORK_UNROUTE,
            Args {
                url: url.into(),
                ..Args::default()
            },
        ),
        NetworkOp::Har {
            op: HarOp::Stop { path, overwrite },
        } => {
            let mut w = Wire::new(name::NETWORK_HAR, Args::default())
                .output(Some(path))
                .runs(har_stop);
            w.local.overwrite = overwrite;
            w
        }
    })
}

