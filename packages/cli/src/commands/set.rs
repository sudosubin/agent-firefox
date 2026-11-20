use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, some},
        invalid, require,
    },
};
use clap::{Subcommand, ValueEnum};

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Emulation for task tabs
    ///
    /// Per session; not applied while the human has taken over.
    Set {
        #[command(subcommand)]
        op: SetOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum SetOp {
    /// Resize an agent window (tab new --window) to about W x H CSS pixels
    ///
    /// Never resizes the human's windows.
    Viewport {
        #[arg(value_parser = clap::value_parser!(u64).range(200..=8000))]
        width: u64,
        #[arg(value_parser = clap::value_parser!(u64).range(200..=8000))]
        height: u64,
    },
    /// Device preset: user agent, touch, and viewport in an agent window
    ///
    /// Sets the User-Agent header; the viewport only in an agent window.
    Device {
        #[arg(value_parser = ["iphone-15", "pixel-8", "ipad", "desktop", "clear"])]
        name: String,
    },
    /// HTTP authentication answered for this session's tabs, or "clear"
    ///
    /// Answers one challenge; memory only.
    Credentials {
        username: String,
        password: Option<String>,
    },
    /// Colour scheme (profile-wide) and reduced motion (task tabs)
    ///
    /// dark/light is profile-wide until set media clear or close; reduced motion is emulated in
    /// task tabs' stylesheets and matchMedia.
    Media {
        /// dark, light, or clear (also clears reduced motion)
        scheme: Option<Scheme>,
        #[arg(long, value_parser = ["reduce", "no-preference"])]
        reduced_motion: Option<String>,
    },
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
pub enum Scheme {
    Dark,
    Light,
    Clear,
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
pub enum Toggle {
    On,
    Off,
}

/// A finite number within `range` (accuracy is a non-negative radius).
fn coordinate(value: &str, range: std::ops::RangeInclusive<f64>, name: &str) -> Result<String> {
    let number: f64 = value
        .parse()
        .map_err(|_| invalid(format!("{name} must be a number")))?;
    // NaN fails `contains`; infinities are outside every finite range.
    if !range.contains(&number) {
        return Err(invalid(format!("{name} out of range")));
    }
    Ok(number.to_string())
}

