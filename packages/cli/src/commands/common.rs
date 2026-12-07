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
/// `t42` or `T42`; a bare number is refused, as agent-browser does, since it reads like a position.
fn is_tab_id(value: &str) -> bool {
    let Some(digits) = value.strip_prefix(['t', 'T']) else {
        return false;
    };
    !digits.is_empty()
        && digits.len() <= 16
        && digits.bytes().all(|b| b.is_ascii_digit())
        && digits.parse::<u64>().is_ok_and(|n| n <= SafeInteger::MAX)
}

/// agent-browser's labels: a letter, then letters, digits, `-` or `_`; never a tab ID (`t42`).
pub(crate) fn valid_label(value: &str) -> bool {
    let mut chars = value.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && value.len() <= 32
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && !RESERVED_LABELS.contains(&value)
        && !value
            .strip_prefix(['t', 'T'])
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

pub(crate) fn tab_target(value: &str) -> Result<String> {
    require(
        is_tab_id(value) || valid_label(value),
        "Expected a tab ID like t42 or a session tab label; bare numbers are not tab IDs",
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
        for label in ["docs", "Docs", "t", "tab2", "t-1", "a42"] {
            assert!(valid_label(label), "{label}");
        }
        for label in ["t42", "T42", "t0", "list", "4x", "a.b"] {
            assert!(!valid_label(label), "{label}");
        }
    }
}
