//! Artifacts: screenshot, pdf, record, trace, vitals, a11y.
mod image;
mod record;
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
    /// Save the full page as a raster PDF
    ///
    /// A full-page image, so text is not selectable.
    Pdf {
        path: String,
        #[arg(long)]
        overwrite: bool,
    },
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
    /// Core Web Vitals of the page (LCP, FCP, TTFB, INP)
    ///
    /// CLS is null: Firefox has no layout-shift.
    Vitals { url: Option<String> },
    /// axe-core accessibility audit
    A11y {
        url: Option<String>,
        /// Comma-separated axe tags, e.g. wcag2a,wcag2aa
        #[arg(long)]
        tags: Option<String>,
        #[arg(long)]
        selector: Option<String>,
    },
}

#[derive(Subcommand, Debug)]
pub enum RecordOp {
    /// Start recording into PATH (.webm), optionally opening URL first
    Start { path: String, url: Option<String> },
    /// Stop and save the video (to the start PATH unless given)
    Stop { path: Option<String> },
}

#[derive(Subcommand, Debug)]
pub enum TraceOp {
    /// Start the timeline trace
    Start,
    /// Stop and save the trace (under the runtime home unless PATH is given)
    Stop { path: Option<String> },
}

#[derive(Options, Debug)]
pub struct ScreenshotOptions {
    /// [TARGET] [PATH]
    #[arg(num_args = 0..=2, value_name = "ARG")]
    positional: Vec<String>,
    #[arg(short, long, value_name = "TARGET")]
    selector: Option<String>,
    /// Full page (not with an element target)
    #[arg(short, long)]
    full: bool,
    #[arg(long)]
    overwrite: bool,
    #[arg(long, value_enum)]
    format: Option<Format>,
    /// JPEG quality 0..100 (--format jpeg only)
    #[arg(long, value_parser = clap::value_parser!(u64).range(0..=100))]
    quality: Option<u64>,
    /// Number interactive elements
    ///
    /// Bounded; coverage can be incomplete.
    #[arg(long)]
    annotate: bool,
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum Format {
    Png,
    Jpeg,
}

pub fn wire(command: Cmd) -> Result<Wire> {
    Ok(match command {
        Cmd::Screenshot(o) => screenshot(o)?,
        Cmd::Pdf { path, overwrite } => {
            let mut w = Wire::new(name::PDF, Args::default())
                .output(Some(path))
                .runs(pdf);
            w.local.overwrite = overwrite;
            w
        }
        Cmd::Vitals { url } => Wire::new(name::VITALS, args(|a| a.url = url.into())),
        Cmd::A11y {
            url,
            tags,
            selector,
        } => Wire::new(
            name::A11Y,
            args(|a| {
                a.url = url.into();
                a.selector = selector.into();
                a.values = tags
                    .map(|t| t.split(',').map(str::trim).map(str::to_owned).collect())
                    .into();
            }),
        ),
        Cmd::Trace { op: TraceOp::Start } => Wire::new(name::TRACE_START, Args::default()),
        Cmd::Trace {
            op: TraceOp::Stop { path },
        } => Wire::new(name::TRACE_STOP, Args::default())
            .output(path)
            .runs(record::artifact),
        Cmd::Record {
            op: RecordOp::Start { path, url },
        } => Wire::new(name::RECORD_START, args(|a| a.url = url.into()))
            .output(Some(path))
            .runs(record::record_start),
        Cmd::Record {
            op: RecordOp::Stop { path },
        } => Wire::new(name::RECORD_STOP, Args::default())
            .output(path)
            .runs(record::artifact),
    })
}

pub(crate) fn screenshot(mut o: ScreenshotOptions) -> Result<Wire> {
    require(
        !(o.positional.len() == 2 && o.selector.is_some()),
        "Choose one screenshot target",
    )?;
    let selector = if o.positional.len() == 2 {
        Some(o.positional.remove(0))
    } else {
        o.selector
    };
    require(
        !(o.full && selector.is_some()),
        "--full cannot be combined with an element target",
    )?;
    if let Some(s) = &selector {
        require(!s.trim().is_empty(), "Screenshot target cannot be empty")?;
    }
    require(
        o.quality.is_none() || matches!(o.format, Some(Format::Jpeg)),
        "--quality requires --format jpeg",
    )?;
    let mut w = Wire::new(
        name::SCREENSHOT,
        Args {
            selector: selector.into(),
            full: some(o.full),
            format: o
                .format
                .map(|f| match f {
                    Format::Png => ImageFormat::Png,
                    Format::Jpeg => ImageFormat::Jpeg,
                })
                .into(),
            quality: o.quality.map(SafeInteger).into(),
            annotate: o.annotate.then_some(true).into(),
            ..Args::default()
        },
    );
    w.output = o.positional.pop();
    w.local.overwrite = o.overwrite;
    Ok(w.runs(save_screenshot))
}

/// A raster PDF of a full-page capture: extensions cannot print to a path.
fn pdf(p: &Parsed) -> Result<Value> {
    let path = p.output.as_deref().unwrap_or_default();
    files::assert_output(path, p.local.overwrite)?;
    let capture = Args {
        full: some(true),
        format: some(ImageFormat::Jpeg),
        quality: some(SafeInteger(90)),
        ..Args::default()
    };
    let data = ipc::request(name::SCREENSHOT, capture, &p.flags)?;
    image::write_pdf(&data, path, p.local.overwrite)
}
/// The capture, written to PATH or under the runtime home.
fn save_screenshot(p: &Parsed) -> Result<Value> {
    if let Some(output) = &p.output {
        files::assert_output(output, p.local.overwrite)?;
    }
    let data = ipc::request(name::SCREENSHOT, p.args.clone(), &p.flags)?;
    image::screenshot(data, p.output.as_deref(), p.local.overwrite)
}
