use super::{common::*, spec::name};
use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, SafeInteger, some},
        require,
    },
};
use clap::{Args as Options, Subcommand, ValueEnum};

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// DOM/ARIA snapshot with @eN refs
    ///
    /// Roles and names follow HTML-AAM/accname, not Firefox's accessibility tree.
    Snapshot(SnapshotOptions),
    /// Read page or element data
    Get {
        #[command(subcommand)]
        field: GetField,
    },
    /// Check an element state
    ///
    /// visible is rendered visibility; aria-hidden does not matter.
    Is { state: IsState, selector: String },
    /// Semantic locators with an action
    ///
    /// Actions (default click): click, dblclick, hover, focus, blur, fill, type, select, check,
    /// uncheck, text, count.
    Find {
        #[command(subcommand)]
        locator: Locator,
    },
    /// Agent-readable text of the page (or open URL first)
    ///
    /// Readability (Reader View) text, falling back to main/article or body.
    Read { url: Option<String> },
    /// Outline an element on the page for a few seconds
    Highlight { selector: String },
}

#[derive(Options, Debug)]
pub struct SnapshotOptions {
    /// Interactive roles only
    #[arg(short, long)]
    interactive: bool,
    /// Omit unnamed structural rows
    #[arg(short, long)]
    compact: bool,
    /// Maximum depth [default: 16]
    #[arg(short, long, value_name = "N", value_parser = clap::value_parser!(u64).range(1..=100))]
    depth: Option<u64>,
    /// Scope to a CSS/xpath= root
    #[arg(short, long, value_name = "CSS")]
    selector: Option<String>,
    /// Emit +/-/~ changes against the last snapshot
    ///
    /// Changes since the last complete snapshot of the same tab and options; full output when there
    /// is none.
    #[arg(long)]
    delta: bool,
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum IsState {
    Visible,
    Enabled,
    Checked,
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
pub enum FindAction {
    Click,
    Dblclick,
    Hover,
    Focus,
    Blur,
    Fill,
    Type,
    Select,
    Check,
    Uncheck,
    Text,
    Count,
}

#[derive(Options, Debug)]
pub struct Semantic {
    value: String,
    action: Option<FindAction>,
    values: Vec<String>,
    #[arg(long)]
    exact: bool,
}

#[derive(Options, Debug)]
pub struct Indexed {
    selector: String,
    action: Option<FindAction>,
    values: Vec<String>,
}

#[derive(Subcommand, Debug)]
pub enum Locator {
    /// By ARIA role and optional accessible name
    Role {
        role: String,
        action: Option<FindAction>,
        values: Vec<String>,
        /// Accessible name filter (role only)
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        exact: bool,
    },
    /// By visible text
    Text(Semantic),
    /// By label text
    Label(Semantic),
    /// By placeholder text
    Placeholder(Semantic),
    /// By alt text
    Alt(Semantic),
    /// By title attribute
    Title(Semantic),
    /// By data-testid
    Testid(Semantic),
    /// First element matching a selector
    First(Indexed),
    /// Last element matching a selector
    Last(Indexed),
    /// Nth element (0-based) matching a selector
    Nth {
        index: u64,
        #[command(flatten)]
        rest: Indexed,
    },
}

pub(crate) fn find(locator: Locator) -> Result<Wire> {
    let (kind, text, index, action, values, name, exact) = match locator {
        Locator::Role {
            role,
            action,
            values,
            name,
            exact,
        } => ("role", role, None, action, values, name, exact),
        Locator::Text(s) => ("text", s.value, None, s.action, s.values, None, s.exact),
        Locator::Label(s) => ("label", s.value, None, s.action, s.values, None, s.exact),
        Locator::Placeholder(s) => (
            "placeholder",
            s.value,
            None,
            s.action,
            s.values,
            None,
            s.exact,
        ),
        Locator::Alt(s) => ("alt", s.value, None, s.action, s.values, None, s.exact),
        Locator::Title(s) => ("title", s.value, None, s.action, s.values, None, s.exact),
        Locator::Testid(s) => ("testid", s.value, None, s.action, s.values, None, s.exact),
        Locator::First(i) => ("first", i.selector, None, i.action, i.values, None, false),
        Locator::Last(i) => ("last", i.selector, None, i.action, i.values, None, false),
        Locator::Nth { index, rest } => (
            "nth",
            rest.selector,
            Some(index),
            rest.action,
            rest.values,
            None,
            false,
        ),
    };
    require(!text.trim().is_empty(), "Find value cannot be empty")?;
    require(
        index.is_none_or(|i| i <= 1_000_000),
        "Expected an integer in 0..1000000",
    )?;
    let action = action.unwrap_or(FindAction::Click);
    find_values(action, &values)?;
    Ok(Wire::new(
        name::FIND,
        Args {
            locator: some(kind),
            text: some(text),
            index: index.map(SafeInteger).into(),
            action: some(name_of(action)),
            values: some(values),
            name: name.into(),
            exact: some(exact),
            ..Args::default()
        },
    ))
}

fn find_values(action: FindAction, values: &[String]) -> Result<()> {
    require(
        match action {
            FindAction::Fill | FindAction::Type => values.len() == 1,
            FindAction::Select => !values.is_empty(),
            _ => values.is_empty(),
        },
        "Invalid find action operands",
    )
}
