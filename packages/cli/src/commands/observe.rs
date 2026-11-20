//! Reading the page: snapshot, get, is, find, read, diff, highlight.
mod diff;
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
    /// Compare pages, snapshots or screenshots
    Diff {
        #[command(subcommand)]
        op: DiffOp,
    },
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

#[derive(Subcommand, Debug)]
pub enum GetField {
    /// Rendered text of the element
    Text { selector: String },
    /// Inner HTML of the element
    Html { selector: String },
    /// Form value (never a password)
    Value { selector: String },
    /// One attribute of the element
    Attr { selector: String, attribute: String },
    /// Number of matching elements
    Count { selector: String },
    /// Bounding box in CSS pixels
    ///
    /// Viewport coordinates of the element's own frame.
    Box { selector: String },
    /// Computed styles, or one property
    Styles {
        selector: String,
        property: Option<String>,
    },
    /// Title of the selected tab
    Title,
    /// URL of the selected tab
    Url,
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

#[derive(Subcommand, Debug)]
pub enum DiffOp {
    /// Changes since the last snapshot (snapshot --delta)
    Snapshot,
    /// Text diff of two pages' snapshots
    ///
    /// Compares roles, names and states, not refs.
    Url { first: String, second: String },
    /// Pixel diff against a baseline PNG
    ///
    /// Compares the current viewport; --output marks differing pixels in red.
    Screenshot {
        #[arg(long)]
        baseline: String,
        /// Write the highlighted difference image here
        #[arg(long)]
        output: Option<String>,
        /// Per-channel tolerance 0..255
        #[arg(long, default_value_t = 16, value_parser = clap::value_parser!(u64).range(0..=255))]
        threshold: u64,
    },
}

pub fn wire(command: Cmd) -> Result<Wire> {
    Ok(match command {
        Cmd::Snapshot(o) => Wire::new(
            name::SNAPSHOT,
            Args {
                interactive: some(o.interactive),
                compact: some(o.compact),
                depth: some(SafeInteger(o.depth.unwrap_or(16))),
                selector: o.selector.into(),
                delta: o.delta.then_some(true).into(),
                ..Args::default()
            },
        ),
        Cmd::Get { field } => {
            let (name, selector, attribute) = match field {
                GetField::Text { selector } => ("text", Some(selector), None),
                GetField::Html { selector } => ("html", Some(selector), None),
                GetField::Value { selector } => ("value", Some(selector), None),
                GetField::Attr {
                    selector,
                    attribute,
                } => ("attr", Some(selector), Some(attribute)),
                GetField::Count { selector } => ("count", Some(selector), None),
                GetField::Box { selector } => ("box", Some(selector), None),
                GetField::Styles { selector, property } => ("styles", Some(selector), property),
                GetField::Title => ("title", None, None),
                GetField::Url => ("url", None, None),
            };
            Wire::new(
                name::GET,
                Args {
                    field: some(name),
                    selector: selector.into(),
                    attribute: attribute.into(),
                    ..Args::default()
                },
            )
        }
        Cmd::Is { state, selector } => Wire::new(
            name::IS,
            Args {
                state: some(name_of(state)),
                selector: some(selector),
                ..Args::default()
            },
        ),
        Cmd::Find { locator } => find(locator)?,
        Cmd::Read { url } => Wire::new(name::READ, args(|a| a.url = url.into())),
        Cmd::Highlight { selector } => {
            Wire::new(name::HIGHLIGHT, args(|a| a.selector = some(selector)))
        }
        Cmd::Diff { op } => match op {
            DiffOp::Snapshot => Wire::new(
                name::SNAPSHOT,
                args(|a| {
                    a.interactive = some(false);
                    a.compact = some(false);
                    a.depth = some(SafeInteger(16));
                    a.delta = some(true);
                }),
            ),
            DiffOp::Url { first, second } => Wire::new(
                name::DIFF_URL,
                args(|a| a.values = some(vec![first, second])),
            )
            .runs(diff::diff_url),
            DiffOp::Screenshot {
                baseline,
                output,
                threshold,
            } => Wire::new(
                name::DIFF_SCREENSHOT,
                args(|a| {
                    a.baseline = some(baseline);
                    a.threshold = some(SafeInteger(threshold));
                }),
            )
            .output(output)
            .runs(diff::diff_screenshot),
        },
    })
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
