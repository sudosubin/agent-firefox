//! Command-line surface: clap parses, this maps typed commands onto the wire `Args` DTO.
use crate::commands::{Command, common::tab_target, spec, wire};
use clap::{Args as Options, CommandFactory, FromArgMatches, Parser, error::ErrorKind};
use serde::Serialize;
use serde_json::Value;
use std::env;

const NOTES: &str = "\
Selectors: CSS, explicit xpath= expressions, or observed @eN refs. No implicit XPath.
Tabs: native IDs (N or tN) or session labels. Agent-created tabs are collected in a
  per-session tab group; ungrouping or moving them never changes ID access.
Human input or navigation in a task tab holds the task until explicit hand-back.
Task close preserves existing/human-touched/shared tabs.";

#[derive(Options, Debug, Default, PartialEq)]
pub(crate) struct Global {
    /// Task session name [env: AGENT_FIREFOX_SESSION] [default: default]
    #[arg(long, global = true, value_name = "NAME")]
    session: Option<String>,
    /// Run this command against a tab (N, tN or label) without changing selection
    #[arg(long, global = true, value_name = "TAB")]
    tab: Option<String>,
    /// Command timeout in milliseconds [default: 10000]
    #[arg(long, global = true, value_name = "MS",
          value_parser = clap::value_parser!(u64).range(TIMEOUT_MS))]
    timeout: Option<u64>,
    /// Print the JSON envelope
    #[arg(long, global = true)]
    json: bool,
}

/// Runs a command in the CLI (local files, composed browser commands) instead of one extension request.
pub type Handler = fn(&Parsed) -> Result<Value>;
fn nonempty(value: Option<String>) -> Option<String> {
    value.filter(|s| !s.is_empty())
}
/// Reads a non-empty environment variable (tests pass one that reads none).
type Env = fn(&str) -> Option<String>;
fn env_value(name: &str) -> Option<String> {
    nonempty(env::var(name).ok())
}
/// --json before any "--": known before parsing, so even a usage error prints JSON.
pub fn json_requested(argv: &[String]) -> bool {
    argv.iter()
        .take_while(|s| s.as_str() != "--")
        .any(|s| s == "--json")
}
/// First paragraph of clap's message on one line, e.g. the missing argument names.
fn usage_error(error: clap::Error) -> Error {
    let text = error.to_string();
    let message = text
        .lines()
        .take_while(|line| !line.trim().is_empty())
        .map(str::trim)
        .collect::<Vec<_>>()
        .join(" ");
    invalid(message.trim_start_matches("error: "))
}
/// Session names become CLI file names, so check them first, exactly as the native host does.
pub(crate) fn session_name(session: &str) -> Result<()> {
    if crate::runtime::valid_session(session) {
        Ok(())
    } else {
        Err(Error::new(
            "invalid_session",
            "Session names: letters/numbers/_/- only, max 64",
        ))
    }
}
/// A typed command: one table command with its wire arguments, plus what the CLI needs to run it.
pub(crate) struct Wire {
    pub command: &'static str,
    pub args: Args,
    pub output: Option<String>,
    pub name: Option<String>,
    pub files: Vec<String>,
    pub local: Local,
    pub run: Option<Handler>,
}
impl Wire {
    pub(crate) fn new(command: &'static str, args: Args) -> Self {
        debug_assert!(spec::find(command).is_some(), "{command} is not in spec.rs");
        Self {
            command,
            args,
            output: None,
            name: None,
            files: Vec::new(),
            local: Local::default(),
            run: None,
        }
    }
    pub(crate) fn runs(self, run: Handler) -> Self {
        Self {
            run: Some(run),
            ..self
        }
    }
    pub(crate) fn named(self, name: impl Into<String>) -> Self {
        Self {
            name: Some(name.into()),
            ..self
        }
    }
    pub(crate) fn output(self, output: Option<String>) -> Self {
        Self { output, ..self }
    }
}

pub(crate) fn parse_with_globals(argv: &[String]) -> Result<(Global, Parsed)> {
    parse_in(argv, env_value)
}
fn parse_in(argv: &[String], env: Env) -> Result<(Global, Parsed)> {
    let input = std::iter::once("agent-firefox").chain(argv.iter().map(String::as_str));
    let matches = match with_command(|command| command.try_get_matches_from_mut(input)) {
        Ok(m) => m,
        Err(e) => {
            return match e.kind() {
                ErrorKind::DisplayHelp | ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand => {
                    Ok((
                        Global::default(),
                        local_only("help", Some(e.to_string()), argv)?,
                    ))
                }
                ErrorKind::DisplayVersion => {
                    Ok((Global::default(), local_only("version", None, argv)?))
                }
                _ => Err(usage_error(e)),
            };
        }
    };
    let cli = Cli::from_arg_matches(&matches).map_err(usage_error)?;
    let resolved = flags(&cli.global, env)?;
    let Some(command) = cli.command else {
        let help = with_command(|command| command.render_help().to_string());
        let mut parsed = local_only("help", Some(help), argv)?;
        parsed.flags = resolved;
        return Ok((cli.global, parsed));
    };
    let w = wire(command)?;
    Ok((cli.global, Parsed::from_wire(w, resolved)))
}
impl Parsed {
    pub(crate) fn from_wire(w: Wire, flags: Flags) -> Self {
        Parsed {
            command: w.command.into(),
            args: w.args,
            flags,
            output: w.output,
            name: w.name,
            files: w.files,
            local: w.local,
            run: w.run,
        }
    }
}
pub fn parse(argv: &[String]) -> Result<Parsed> {
    parse_with_globals(argv).map(|(_, parsed)| parsed)
}
/// Parses tool operands; routing and policy come from the caller, so an MCP model cannot widen them.
pub fn parse_operands(argv: &[String], flags: &Flags) -> Result<Parsed> {
    let (global, mut parsed) = parse_with_globals(argv)?;
    require(
        global == Global::default(),
        "Pass session/tab/timeout as tool fields; global options are not accepted in args",
    )?;
    parsed.flags = flags.clone();
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        commands::automation::words,
        protocol::{dto::SafeInteger, success},
    };
    use serde_json::json;
    fn p(args: &[&str]) -> Result<Parsed> {
        parse_in(
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            |_| None,
        )
        .map(|(_, parsed)| parsed)
    }
    /// Whole floats as integers, as JavaScript (and the extension) reads them.
    fn js_numbers(value: &mut Value) {
        match value {
            Value::Number(n) if n.as_f64().is_some_and(|f| f.fract() == 0.0 && !n.is_i64()) => {
                *value = json!(n.as_f64().unwrap() as i64);
            }
            Value::Array(items) => items.iter_mut().for_each(js_numbers),
            Value::Object(map) => map.values_mut().for_each(js_numbers),
            _ => {}
        }
    }
    #[test]
    fn reused_clap_tree_matches_a_fresh_one() {
        let fresh = |argv: &[&str]| {
            let input = std::iter::once("agent-firefox").chain(argv.iter().copied());
            match Cli::command().try_get_matches_from(input) {
                Err(e) if e.kind() == ErrorKind::DisplayHelp => e.to_string(),
                Err(e) => usage_error(e).message,
                Ok(_) => Cli::command().render_help().to_string(),
            }
        };
        let reused = |argv: &[&str]| match p(argv) {
            Ok(parsed) => parsed.local.help.unwrap(),
            Err(e) => e.message,
        };
        for _ in 0..3 {
            for argv in [
                &[][..],
                &["--help"],
                &["tab", "--help"],
                &["batch", "--help"],
                &["click"],
                &["tab", "nope", "extra", "x"],
                &["--timeout", "0", "open", "a.test"],
            ] {
                assert_eq!(reused(argv), fresh(argv), "{argv:?}");
            }
            p(&["batch", r##"[["click","#a"],["fill","#q","x"]]"##]).unwrap();
        }
    }
    #[test]
    fn session_names_are_checked_before_use() {
        let argv = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        for bad in ["../x", "a/b", ".", &"x".repeat(65)] {
            let e = p(&["--session", bad, "get", "title"]).unwrap_err();
            assert_eq!(e.code, "invalid_session", "{bad:?}");
        }
        let e = parse_in(&argv(&["get", "title"]), |name| {
            (name == "AGENT_FIREFOX_SESSION").then(|| "../x".into())
        })
        .unwrap_err();
        assert_eq!(e.code, "invalid_session");
        assert_eq!(p(&["get", "title"]).unwrap().flags.session, "default");
        assert_eq!(
            p(&["--session", "", "get", "title"]).unwrap().flags.session,
            "default"
        );
        assert_eq!(
            p(&["--session", "태스크_1-a", "get", "title"])
                .unwrap()
                .flags
                .session,
            "태스크_1-a"
        );
        // help and version never read the environment (here a bad session and a missing policy file).
        let broken = |_: &str| Some("../x".into());
        assert_eq!(
            parse_in(&argv(&["--help"]), broken).unwrap().1.command,
            "help"
        );
        assert_eq!(
            parse_in(&argv(&["--version"]), broken).unwrap().1.command,
            "version"
        );
    }
    #[test]
    fn clap_definition_is_consistent() {
        Cli::command().debug_assert();
    }
    #[test]
    fn core() {
        assert_eq!(
            p(&["fill", "#q", "--", "--json"]).unwrap().args.text.get(),
            Some(&"--json".to_string())
        );
        assert_eq!(
            p(&["snapshot", "-icd5", "--delta"])
                .unwrap()
                .args
                .depth
                .get(),
            Some(&SafeInteger(5))
        );
        assert_eq!(p(&["tab", "t42"]).unwrap().command, "tab.select");
        assert_eq!(
            p(&["tab", "docs"]).unwrap().args.target.get().unwrap(),
            "docs"
        );
        assert_eq!(p(&["goto", "x.test"]).unwrap().command, "open");
        assert_eq!(p(&["--help"]).unwrap().command, "help");
        assert_eq!(p(&["click", "--help"]).unwrap().command, "help");
        assert_eq!(p(&[]).unwrap().command, "help");
    }
    #[test]
    fn stdin_batch_lines_split_like_a_shell() {
        assert_eq!(
            words(r##"fill "#q" "a b" it\'s 'x y'"##).unwrap(),
            ["fill", "#q", "a b", "it's", "x y"]
        );
        assert!(words("click \"open").is_err());
    }
    #[test]
    fn agent_browser_surface() {
        let drag = p(&["drag", "@e1", "@e2"]).unwrap();
        assert_eq!(drag.args.target.get().unwrap(), "@e2");
        let set = p(&["cookies", "set", "a", "b"]).unwrap();
        assert_eq!(set.args.cookie.get().unwrap().value, "b");
        let d = p(&["--allowed-domains", "A.test,*.b.test", "open", "a.test"]).unwrap();
        assert_eq!(
            d.flags.allowed_domains.unwrap(),
            vec!["a.test".to_string(), "*.b.test".to_string()]
        );
        assert_eq!(p(&["key", "Escape"]).unwrap().command, "press");
        assert_eq!(p(&["keyboard", "type", "hi"]).unwrap().command, "keyboard");
        assert_eq!(p(&["dialog"]).unwrap().args.action.get().unwrap(), "status");
        assert_eq!(
            p(&["--tab", "t3", "get", "title"])
                .unwrap()
                .flags
                .tab
                .unwrap(),
            "t3"
        );
    }
}
#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Navigate the selected tab (or a new background tab)
    ///
    /// HTTP(S) only. Without a selected tab, opens a background tab.
    #[command(visible_aliases = ["goto", "navigate"])]
    Open { url: String },
    /// Go back in history
    Back,
    /// Go forward in history
    Forward,
    /// Reload the page
    Reload,
    /// Wait for an element, milliseconds, text, URL, load state or hand-back
    Wait(WaitOptions),
    /// Run later CSS selectors inside an iframe, or back in the main document
    ///
    /// `frame main` returns to the main document; @eN refs keep their own frame.
    Frame { target: String },
    /// New background agent window
    Window {
        #[arg(value_parser = ["new"])]
        op: String,
        url: Option<String>,
    },
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum LoadState {
    Load,
    Domcontentloaded,
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum WaitState {
    Visible,
    Hidden,
    Attached,
    Detached,
}

pub fn wire(command: Cmd) -> Result<Wire> {
    Ok(match command {
        Cmd::Open { url } => Wire::new(name::OPEN, args(|a| a.url = some(url))),
        Cmd::Back => Wire::new(name::BACK, Args::default()),
        Cmd::Forward => Wire::new(name::FORWARD, Args::default()),
        Cmd::Reload => Wire::new(name::RELOAD, Args::default()),
        Cmd::Wait(o) => wait(o)?,
        Cmd::Pushstate { url } => Wire::new(name::PUSHSTATE, args(|a| a.url = some(url))),
        Cmd::Frame { target } => Wire::new(name::FRAME, args(|a| a.selector = some(target))),
        Cmd::Window { op: _, url } => Wire::new(
            name::TAB_NEW,
            args(|a| {
                a.url = url.into();
                a.window = some(true);
            }),
        ),
    })
}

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
#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Click an element
    Click(Target),
    /// Double-click an element
    Dblclick(Target),
    /// Dispatch pointer hover events (CSS :hover is not applied)
    Hover(Target),
    /// Focus an element
    Focus(Target),
    /// Blur an element
    Blur(Target),
    /// Check a checkbox/radio/switch
    ///
    /// Verifies the resulting state; never forces ARIA attributes.
    Check(Target),
    /// Uncheck a checkbox/switch
    Uncheck(Target),
    /// Scroll an element into view
    #[command(visible_alias = "scrollinto")]
    Scrollintoview(Target),
    /// Replace a text control's value
    ///
    /// Uses Firefox's editor for trusted input events where it can, else synthetic events; never
    /// retried.
    Fill(Edit),
    /// Insert text at the caret/selection
    ///
    /// Input events and failures as for fill.
    Type(Edit),
    /// Select option values or labels
    ///
    /// Matches option values or unique labels; disabled options are refused.
    Select {
        /// CSS selector, xpath=EXPR or @eN ref
        selector: String,
        #[arg(required = true, num_args = 1..=99)]
        values: Vec<String>,
    },
    /// Drag one element onto another
    ///
    /// HTML drag-and-drop if the source is draggable, else pointer events; same document only.
    Drag {
        /// Source element
        source: String,
        /// Drop target element
        target: String,
    },
    /// Press a key or combination
    ///
    /// Named keys (Enter, Tab, Arrow*, F1-F12, …) or one character, with Control/Shift/Alt/Meta+
    /// modifiers. Synthetic events with emulated default actions.
    #[command(visible_alias = "key")]
    Press(Key),
    /// Dispatch keydown only
    Keydown(Key),
    /// Dispatch keyup only
    Keyup(Key),
    /// Type into the focused element
    ///
    /// At most 4096 characters.
    Keyboard {
        #[command(subcommand)]
        op: KeyboardOp,
    },
    /// Scroll the page or an element
    Scroll {
        direction: Direction,
        /// Pixels [default: 600]
        #[arg(value_parser = clap::value_parser!(u64).range(0..=100000))]
        pixels: Option<u64>,
        #[arg(short, long, value_name = "TARGET")]
        selector: Option<String>,
    },
    /// Mouse input at viewport coordinates (DOM-synthetic events)
    Mouse {
        #[command(subcommand)]
        op: MouseOp,
    },
    /// Touch tap on an element
    Tap { selector: String },
    /// Swipe gesture (touch-style scroll) on the page
    Swipe {
        direction: Direction,
        #[arg(value_parser = clap::value_parser!(u64).range(1..=10000))]
        pixels: Option<u64>,
    },
}

#[derive(Subcommand, Debug)]
pub enum KeyboardOp {
    /// Type text into the focused element
    Type { text: String },
    /// Insert text without key events
    Inserttext { text: String },
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Subcommand, Debug)]
pub enum MouseOp {
    /// Move the pointer to viewport coordinates
    Move {
        #[arg(value_parser = finite)]
        x: f64,
        #[arg(value_parser = finite)]
        y: f64,
    },
    /// Press a mouse button
    Down {
        #[arg(default_value = "left", value_parser = ["left", "middle", "right"])]
        button: String,
    },
    /// Release a mouse button
    Up {
        #[arg(default_value = "left", value_parser = ["left", "middle", "right"])]
        button: String,
    },
    /// Scroll by wheel deltas
    Wheel {
        #[arg(allow_hyphen_values = true, value_parser = finite)]
        dy: f64,
        #[arg(allow_hyphen_values = true, value_parser = finite)]
        dx: Option<f64>,
    },
}

/// Rejects NaN/inf/1e999: the page makes them NaN, which breaks elementFromPoint and the virtual mouse.
fn finite(value: &str) -> std::result::Result<f64, String> {
    value
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("expected a finite number, got {value:?}"))
}

fn targeted(command: &'static str, t: Target) -> Result<Wire> {
    Ok(Wire::new(command, target(t.selector)))
}

#[derive(Options, Debug)]
#[command(args_conflicts_with_subcommands = true)]
pub struct TabOptions {
    #[command(subcommand)]
    op: Option<TabOp>,
    /// Select a tab: N, tN or label
    target: Option<String>,
}

#[derive(Subcommand, Debug)]
pub enum TabOp {
    /// All normal tabs in the profile
    List {
        /// URL/title substring
        #[arg(long)]
        filter: Option<String>,
    },
    /// Open a background tab in this session's tab group
    ///
    /// A tab moved out of the group stays reachable but is kept when the task closes.
    New {
        url: Option<String>,
        /// Session-scoped alias for the tab ID
        ///
        /// a-z first, then a-z, 0-9, _ or -; at most 32 characters.
        #[arg(long)]
        label: Option<String>,
        /// Open in a new background agent window instead of the current window
        #[arg(long)]
        window: bool,
    },
    /// Close a tab of this session
    ///
    /// Only tabs this task opened or borrowed; tab_locked while another session holds it.
    Close { target: Option<String> },
}

#[derive(Subcommand, Debug)]
pub enum SessionOp {
    /// All sessions in the profile
    List,
}

