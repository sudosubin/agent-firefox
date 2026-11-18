use super::{common::*, spec::name};
use crate::{
    cli::{Parsed, Wire},
    files, ipc,
    protocol::{
        Result,
        dto::{Args, ImageFormat, SafeInteger, some},
        require,
    },
};
use clap::{Args as Options, Subcommand, ValueEnum};
use serde_json::Value;

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Capture a PNG/JPEG screenshot: [TARGET] [PATH]
    ///
    /// A single positional is PATH; use --selector for a target alone. PNG by default.
    Screenshot(ScreenshotOptions),
    /// Record the tab as a WebM video
    ///
    /// 5 fps, 1 Mbps, at most 10 MiB.
    Record {
        #[command(subcommand)]
        op: RecordOp,
    },
    /// Performance timeline trace (Trace Event JSON for Perfetto/Chrome tracing)
    ///
    /// Navigation, resource, paint, mark and measure entries; not a DevTools trace.
    Trace {
        #[command(subcommand)]
        op: TraceOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum TraceOp {
    /// Start the timeline trace
    Start,
    /// Stop and save the trace (under the runtime home unless PATH is given)
    Stop { path: Option<String> },
}

/// The capture, written to PATH or under the runtime home.
fn save_screenshot(p: &Parsed) -> Result<Value> {
    if let Some(output) = &p.output {
        files::assert_output(output, p.local.overwrite)?;
    }
    let data = ipc::request(name::SCREENSHOT, p.args.clone(), &p.flags)?;
    image::screenshot(data, p.output.as_deref(), p.local.overwrite)
}
