//! Argument shapes and helpers shared by several command groups.
use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, SafeInteger, some},
        require,
    },
};
use clap::{Args as Options, ValueEnum};

#[derive(Options, Debug)]
pub struct Target {
    /// CSS selector, xpath=EXPR or @eN ref
    pub selector: String,
}

#[derive(Options, Debug)]
pub struct Edit {
    /// CSS selector, xpath=EXPR or @eN ref
    pub selector: String,
    /// Text (use -- before literal flag-like text)
    pub text: String,
}

#[derive(Options, Debug)]
pub struct Key {
    /// Key or combination, e.g. Enter, ArrowDown, Control+a, Shift+Tab, a
    pub key: String,
    /// Target instead of the focused element
    #[arg(short, long, value_name = "TARGET")]
    pub selector: Option<String>,
}

pub(crate) fn is_tab_id(value: &str) -> bool {
    let digits = value.strip_prefix('t').unwrap_or(value);
    !digits.is_empty()
        && digits.len() <= 16
        && digits.bytes().all(|b| b.is_ascii_digit())
        && digits.parse::<u64>().is_ok_and(|n| n <= SafeInteger::MAX)
}

pub(crate) fn valid_label(value: &str) -> bool {
    let mut chars = value.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && value.len() <= 32
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        && !RESERVED_LABELS.contains(&value)
}

pub(crate) fn tab_target(value: &str) -> Result<String> {
    require(
        is_tab_id(value) || valid_label(value),
        "Expected a Firefox tab ID (N or tN) or a session tab label",
    )?;
    Ok(value.to_owned())
}

pub(crate) fn name_of<T: ValueEnum>(value: T) -> String {
    value
        .to_possible_value()
        .map(|v| v.get_name().to_owned())
        .unwrap_or_default()
}

pub(crate) fn target(selector: String) -> Args {
    Args {
        selector: some(selector),
        ..Args::default()
    }
}

pub(crate) fn key(options: Key) -> Result<Args> {
    require(
        !options.key.is_empty() && options.key.len() <= 64,
        "Expected a key name",
    )?;
    Ok(Args {
        key: some(options.key),
        selector: options.selector.into(),
        ..Args::default()
    })
}

pub(crate) fn edit(command: &'static str, e: Edit) -> Result<Wire> {
    Ok(Wire::new(
        command,
        Args {
            text: some(e.text),
            ..target(e.selector)
        },
    ))
}

pub(crate) fn args(f: impl FnOnce(&mut Args)) -> Args {
    let mut a = Args::default();
    f(&mut a);
    a
}

/// The single-use token of a pairing or transfer step.
pub(crate) fn token(token: &str) -> Args {
    Args {
        token: some(token),
        ..Args::default()
    }
}

pub(crate) const RESERVED_LABELS: &[&str] =
    &["list", "new", "select", "close", "borrow", "return", "keep"];
