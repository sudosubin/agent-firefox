//! Argument shapes and helpers shared by several command groups.
use crate::protocol::{
    Result,
    dto::{Args, SafeInteger, some},
    require,
};
use clap::ValueEnum;

/// Tab subcommand names, which a label would shadow (a test keeps them in step with `tab`).
pub(crate) const RESERVED_LABELS: &[&str] =
    &["list", "new", "select", "close", "borrow", "return", "keep"];
fn is_tab_id(value: &str) -> bool {
    let digits = value.strip_prefix('t').unwrap_or(value);
    !digits.is_empty()
        && digits.len() <= 16
        && digits.bytes().all(|b| b.is_ascii_digit())
        && digits.parse::<u64>().is_ok_and(|n| n <= SafeInteger::MAX)
}

/// A label never looks like a tab ID (`t42`), which the extension resolves first.
pub(crate) fn valid_label(value: &str) -> bool {
    let mut chars = value.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && value.len() <= 32
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        && !RESERVED_LABELS.contains(&value)
        && !value
            .strip_prefix('t')
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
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
        .expect("value enums have no skipped variants")
        .get_name()
        .to_owned()
}

pub(crate) fn target(selector: String) -> Args {
    Args {
        selector: some(selector),
        ..Args::default()
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn labels_never_look_like_tab_ids() {
        for label in ["docs", "t", "tab2", "t-1", "a42"] {
            assert!(valid_label(label), "{label}");
        }
        for label in ["t42", "t0", "list", "Docs", "4x"] {
            assert!(!valid_label(label), "{label}");
        }
    }
}
