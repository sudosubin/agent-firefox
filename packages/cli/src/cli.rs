//! Command-line surface: clap parses, this maps typed commands onto the wire `Args` DTO.
use crate::commands::{Command, common::tab_target, spec, wire};
use crate::protocol::{
    Error, Result, TIMEOUT_MS,
    dto::{ActionPolicy, Args},
    invalid, require,
};
use clap::{Args as Options, CommandFactory, FromArgMatches, Parser, error::ErrorKind};
use serde::Serialize;
use serde_json::Value;
use std::env;

const NOTES: &str = "\
Selectors: CSS, explicit xpath= expressions, or observed @eN refs. No implicit XPath.
Tabs: native IDs (N or tN) or session labels. Agent-created tabs are collected in a
  per-session tab group; ungrouping or moving them never changes ID access.
Input is DOM-synthetic (untrusted events). eval runs only when the human enables it.
Human input or navigation in a task tab holds the task until explicit hand-back.
Task close preserves existing/human-touched/shared tabs.";

#[derive(Parser, Debug)]
#[command(
    name = "agent-firefox",
    version,
    about = "Firefox profile/container automation for AI agents",
    help_template = "{name} {version} — {about}\n\n{usage-heading} {usage}\n\n{all-args}{after-help}",
    after_help = NOTES,
    max_term_width = 100
)]
pub(crate) struct Cli {
    #[command(flatten)]
    global: Global,
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Options, Debug, Default, PartialEq)]
pub(crate) struct Global {
    /// Firefox profile UUID or name (defaults to the only connected profile)
    ///
    /// A name works only when set in the popup and unique. A session never moves to another profile.
    #[arg(long, global = true, value_name = "UUID|NAME")]
    profile: Option<String>,
    /// Task session name [env: AGENT_FIREFOX_SESSION] [default: default]
    #[arg(long, global = true, value_name = "NAME")]
    session: Option<String>,
    /// Firefox container for a new session
    #[arg(long, global = true, value_name = "ID|NAME")]
    container: Option<String>,
    /// Run this command against a tab (N, tN or label) without changing selection
    #[arg(long, global = true, value_name = "TAB")]
    tab: Option<String>,
    /// Command timeout in milliseconds [default: 10000]
    #[arg(long, global = true, value_name = "MS",
          value_parser = clap::value_parser!(u64).range(TIMEOUT_MS))]
    timeout: Option<u64>,
    /// Session domain allow-list, fixed when the session starts (a.com,*.b.com)
    ///
    /// `*.b.com` also matches b.com. Another value on an existing session: policy_mismatch. Requests from session tabs (documents, iframes, XHR, WebSocket) to other hosts are cancelled, except while a human holds every tracking session; worker requests without a tab are not covered.
    #[arg(long, global = true, value_name = "LIST", value_delimiter = ',')]
    allowed_domains: Option<Vec<String>>,
    /// Wrap page-sourced output in nonce markers
    ///
    /// Page-sourced output: snapshot, value/text/html, CSV, console and dialog entries. The CLI makes the nonce after the result leaves the browser, so the page cannot know it.
    #[arg(long, global = true)]
    content_boundaries: bool,
    /// Truncate page-sourced text output to this many characters
    #[arg(long, global = true, value_name = "CHARS",
          value_parser = clap::value_parser!(u64).range(1..=16_777_216))]
    max_output: Option<u64>,
    /// Print the JSON envelope
    #[arg(long, global = true)]
    json: bool,
    /// Hold these commands for "confirm ID" (fixed when the session starts) [env: AGENT_FIREFOX_CONFIRM_ACTIONS]
    ///
    /// A listed command or group (e.g. network) returns confirmation_required with details.id; `confirm ID` runs it, `deny ID` drops it. Holds expire after 5 minutes.
    #[arg(long, global = true, value_name = "LIST", value_delimiter = ',')]
    confirm_actions: Option<Vec<String>>,
    /// Session command policy: JSON {"allow":[...]} or {"deny":[...]}, or a file path [env: AGENT_FIREFOX_ACTION_POLICY]
    ///
    /// Fixed when the session starts. Other commands fail with action_denied and have no effect.
    #[arg(long, global = true, value_name = "JSON|PATH")]
    action_policy: Option<String>,
    /// Register a page init script before the first navigation (repeatable; needs eval enabled)
    ///
    /// A new session gets a blank tab first. Runs in the page world as each document commits, best effort (it may follow page scripts). `initScripts[].added` is the removeinitscript ID.
    #[arg(long = "init-script", global = true, value_name = "PATH")]
    init_scripts: Vec<String>,
    /// Enable a feature before the first navigation: react-devtools, webmcp
    #[arg(long, global = true, value_name = "FEATURE", value_parser = ["react-devtools", "webmcp"])]
    enable: Vec<String>,
    /// Record the session as it runs; only flow is supported [env: AGENT_FIREFOX_CAPTURE]
    ///
    /// Successful browser commands become steps for flow save, until the session closes.
    #[arg(long, global = true, value_name = "LIST", value_delimiter = ',', value_parser = ["flow"])]
    capture: Vec<String>,
}

const DEFAULT_SESSION: &str = "default";
const DEFAULT_TIMEOUT_MS: u64 = 10_000;

/// Resolved globals. Only routing/policy fields reach the native host.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Flags {
    pub json: bool,
    pub session: String,
    pub timeout: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_domains: Option<Vec<String>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub content_boundaries: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirm_actions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_policy: Option<ActionPolicy>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub init_scripts: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub enable: Vec<String>,
    /// CLI-only: record flow steps for this session.
    #[serde(skip)]
    pub capture_flow: bool,
}
impl Default for Flags {
    fn default() -> Self {
        Self {
            json: false,
            session: DEFAULT_SESSION.into(),
            timeout: DEFAULT_TIMEOUT_MS,
            profile: None,
            container: None,
            tab: None,
            allowed_domains: None,
            content_boundaries: false,
            max_output: None,
            confirm_actions: None,
            action_policy: None,
            init_scripts: Vec::new(),
            enable: Vec::new(),
            capture_flow: false,
        }
    }
}
/// CLI-local behavior that never goes over the wire.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Local {
    pub overwrite: bool,
    pub manifest_dir: Option<String>,
    pub host_name: Option<String>,
    pub help: Option<String>,
    /// skills get core --ref NAME (repeatable)
    pub refs: Vec<String>,
    /// skills get core --full
    pub full: bool,
    /// skills get --all
    pub all: bool,
}
/// Runs a command in the CLI (local files, composed browser commands) instead of one extension request.
pub type Handler = fn(&Parsed) -> Result<Value>;
#[derive(Serialize, Debug, Clone)]
pub struct Parsed {
    pub command: String,
    pub args: Args,
    pub flags: Flags,
    /// A path the command writes or reads.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// A saved item the command names: a flow, state, credential or skill.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    #[serde(skip)]
    pub local: Local,
    #[serde(skip)]
    pub run: Option<Handler>,
}

fn nonempty(value: Option<String>) -> Option<String> {
    value.filter(|s| !s.is_empty())
}
/// Reads a non-empty environment variable (tests pass one that reads none).
type Env = fn(&str) -> Option<String>;
fn env_value(name: &str) -> Option<String> {
    nonempty(env::var(name).ok())
}
/// --json before any "--": known before parsing, so even a usage error prints JSON.
pub fn json_requested<T: PartialEq<str>>(argv: &[T]) -> bool {
    argv.iter()
        .take_while(|s| **s != *"--")
        .any(|s| *s == *"--json")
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
fn domain_pattern(value: &str) -> Result<String> {
    let pattern = value.trim().to_ascii_lowercase();
    let host = pattern.strip_prefix("*.").unwrap_or(&pattern);
    require(
        !host.is_empty()
            && host.len() <= 253
            && host.split('.').all(|part| {
                !part.is_empty()
                    && part.len() <= 63
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            }),
        "--allowed-domains expects host patterns such as example.com or *.example.com",
    )?;
    Ok(pattern)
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
fn flags(global: &Global, env_value: Env) -> Result<Flags> {
    let allowed_domains = match &global.allowed_domains {
        Some(list) => {
            require(
                !list.is_empty() && list.len() <= 64,
                "--allowed-domains takes 1..64 patterns",
            )?;
            Some(
                list.iter()
                    .map(|d| domain_pattern(d))
                    .collect::<Result<Vec<_>>>()?,
            )
        }
        None => None,
    };
    let session = nonempty(global.session.clone())
        .or_else(|| env_value("AGENT_FIREFOX_SESSION"))
        .unwrap_or_else(|| DEFAULT_SESSION.into());
    session_name(&session)?;
    Ok(Flags {
        json: global.json,
        session,
        timeout: global.timeout.unwrap_or(DEFAULT_TIMEOUT_MS),
        profile: nonempty(global.profile.clone()).or_else(|| env_value("AGENT_FIREFOX_PROFILE")),
        container: global.container.clone(),
        tab: global.tab.as_deref().map(tab_target).transpose()?,
        allowed_domains,
        content_boundaries: global.content_boundaries,
        max_output: global.max_output,
        confirm_actions: global.confirm_actions.clone().or_else(|| {
            env_value("AGENT_FIREFOX_CONFIRM_ACTIONS")
                .map(|list| list.split(',').map(|s| s.trim().to_owned()).collect())
        }),
        init_scripts: global.init_scripts.clone(),
        enable: global.enable.clone(),
        capture_flow: global.capture.iter().any(|c| c == "flow")
            || env_value("AGENT_FIREFOX_CAPTURE")
                .is_some_and(|v| v.split(',').any(|c| c.trim() == "flow")),
        action_policy: nonempty(global.action_policy.clone())
            .or_else(|| env_value("AGENT_FIREFOX_ACTION_POLICY"))
            .as_deref()
            .map(|text| -> Result<ActionPolicy> {
                // Inline JSON, or a file path ("@" prefix optional).
                let json = if text.trim_start().starts_with('{') {
                    text.to_owned()
                } else {
                    std::fs::read_to_string(text.strip_prefix('@').unwrap_or(text))?
                };
                let policy: ActionPolicy = serde_json::from_str(&json).map_err(|_| {
                    invalid(r#"--action-policy takes {"allow":[...]} or {"deny":[...]}"#)
                })?;
                require(
                    policy.allow.is_none() != policy.deny.is_none(),
                    "--action-policy needs exactly one of allow or deny",
                )?;
                Ok(policy)
            })
            .transpose()?,
    })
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

/// `help`/`version` read no environment or policy file, so a broken AGENT_FIREFOX_ACTION_POLICY cannot hide help.
fn local_only(command: &str, help: Option<String>, argv: &[String]) -> Parsed {
    Parsed {
        command: command.into(),
        args: Args::default(),
        flags: Flags {
            json: json_requested(argv),
            ..Flags::default()
        },
        output: None,
        name: None,
        files: Vec::new(),
        local: Local {
            help,
            ..Local::default()
        },
        run: None,
    }
}
pub(crate) fn parse_with_globals(argv: &[String]) -> Result<(Global, Parsed)> {
    parse_in(argv, env_value)
}
thread_local! {
    /// The clap tree, built once per thread since batches and MCP calls parse repeatedly.
    static COMMAND: std::cell::RefCell<Option<clap::Command>> = const { std::cell::RefCell::new(None) };
}
/// Runs `f` on this thread's clap tree. Not reentrant: `f` must not parse.
fn with_command<R>(f: impl FnOnce(&mut clap::Command) -> R) -> R {
    COMMAND.with_borrow_mut(|command| f(command.get_or_insert_with(Cli::command)))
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
                        local_only("help", Some(e.to_string()), argv),
                    ))
                }
                ErrorKind::DisplayVersion => {
                    Ok((Global::default(), local_only("version", None, argv)))
                }
                _ => Err(usage_error(e)),
            };
        }
    };
    let cli = Cli::from_arg_matches(&matches).map_err(usage_error)?;
    let resolved = flags(&cli.global, env)?;
    let Some(command) = cli.command else {
        let help = with_command(|command| command.render_help().to_string());
        let mut parsed = local_only("help", Some(help), argv);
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
    fn parser_matches_regression_fixtures() {
        let fixture: Value =
            serde_json::from_str(include_str!("../tests/fixtures/parser.json")).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let argv: Vec<String> = serde_json::from_value(case["argv"].clone()).unwrap();
            let expected = &case["expected"];
            let mut actual = parse_in(&argv, |_| None)
                .map(|(_, parsed)| success(json!(parsed)))
                .unwrap_or_else(|error| error.response());
            js_numbers(&mut actual);
            if expected["success"] == true {
                assert_eq!(&actual, expected, "{argv:?}");
                let command = actual["data"]["command"].as_str().unwrap();
                assert!(
                    ["help", "version"].contains(&command) || spec::find(command).is_some(),
                    "missing from commands/spec.rs: {command}"
                );
            } else {
                assert_eq!(actual["success"], false, "{argv:?}");
                assert_eq!(
                    actual["error"]["code"], expected["error"]["code"],
                    "{argv:?}"
                );
            }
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
    fn parity_surface() {
        for (argv, command) in [
            (vec!["read"], "read"),
            (vec!["mouse", "wheel", "-120"], "mouse"),
            (vec!["tap", "#a"], "tap"),
            (vec!["swipe", "up"], "swipe"),
            (vec!["clipboard", "read"], "clipboard"),
            (vec!["a11y", "--tags", "wcag2a,wcag2aa"], "a11y"),
            (vec!["pushstate", "/next"], "pushstate"),
            (vec!["removeinitscript", "i1"], "initscript"),
            (vec!["install", "--host-name", "test_host"], "install"),
            (vec!["frame", "main"], "frame"),
            (vec!["window", "new"], "tab.new"),
            (vec!["diff", "url", "a", "b"], "diff.url"),
            (vec!["trace", "start"], "trace.start"),
            (vec!["record", "start", "v.webm"], "record.start"),
            (vec!["state", "save", "s"], "state.save"),
            (vec!["flow", "run", "f", "--param", "k=v"], "flow.run"),
            (vec!["auth", "login", "site"], "auth.login"),
            (vec!["confirm", "c1"], "confirm"),
            (vec!["skills"], "skills.list"),
            (vec!["close", "--all"], "close.all"),
            (vec!["set", "device", "iphone-15"], "set"),
            (vec!["set", "credentials", "clear"], "set"),
            (vec!["network", "har", "start"], "network.har.start"),
            (vec!["network", "request", "3"], "network.request"),
            (vec!["flow", "list"], "flow.list"),
            (vec!["network", "replay", "3"], "network.replay"),
            (vec!["tab", "keep", "live"], "tab.keep"),
        ] {
            assert_eq!(p(&argv).unwrap().command, command, "{argv:?}");
        }
        let policy = p(&["--action-policy", r#"{"deny":["eval"]}"#, "open", "x.test"]).unwrap();
        assert_eq!(
            policy.flags.action_policy.unwrap().deny.get().unwrap(),
            &["eval"]
        );
        for bad in [
            vec![
                "--action-policy",
                r#"{"allow":[],"deny":[]}"#,
                "open",
                "x.test",
            ],
            vec!["clipboard", "write"],
            vec!["record", "start"],
            vec!["flow", "run", "f", "--param", "novalue"],
            vec!["auth", "save", "s", "--url", "u", "--username", "n"],
            vec!["set", "credentials", "user"],
        ] {
            assert!(p(&bad).is_err(), "{bad:?}");
        }
    }
    #[test]
    fn preflight() {
        for a in [
            vec!["tab", "borrow"],
            vec!["tab", "new", "--label", "list"],
            vec!["tab", "Bad Label"],
            vec!["screenshot", "--quality", "80"],
            vec!["batch", r##"[["click","#x"],["eval","bad"]]"##],
            vec!["batch", r#"[["get","title","--session","other"]]"#],
            vec!["batch", r##"[["extract","table","#t","--format","csv"]]"##],
            vec![
                "cookies",
                "set",
                r#"{"name":"a","value":"b","domain":"evil"}"#,
            ],
            vec!["--allowed-domains", "https://a.test", "open", "a.test"],
            vec!["wait", "100", "--state", "hidden"],
            vec!["find", "role", "button", "fill"],
        ] {
            assert!(p(&a).is_err(), "{a:?}");
        }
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
    #[test]
    fn screenshot() {
        let v = p(&[
            "screenshot",
            "@e1",
            "x.jpg",
            "--format",
            "jpeg",
            "--quality",
            "80",
        ])
        .unwrap();
        assert_eq!(v.output.as_deref(), Some("x.jpg"));
        assert_eq!(v.args.selector.get().unwrap(), "@e1");
    }
}
