//! Generated parts of docs/COMMANDS.md: the command list (clap) and limits (PAGE_LIMITS).
//! `pnpm contracts:generate` sets AGENT_FIREFOX_UPDATE_DOCS to rewrite them.
use super::GROUPS;
use crate::protocol::constants::{CHUNK, MAX_TRANSFER, PAGE_LIMITS};
use serde_json::{Value, json};

const DOCS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/COMMANDS.md");
const COMMANDS: (&str, &str) = (
    "<!-- commands:start (pnpm contracts:generate) -->",
    "<!-- commands:end -->",
);
const GLOBALS: (&str, &str) = (
    "<!-- globals:start (pnpm contracts:generate) -->",
    "<!-- globals:end -->",
);
const LIMITS: (&str, &str) = (
    "<!-- limits:start (pnpm contracts:generate) -->",
    "<!-- limits:end -->",
);

/// Commands and options that come from BrowserSkill; `containers` from neither tool; the rest from agent-browser.
const BROWSERSKILL: &[&str] = &[
    "blur",
    "extract",
    "network replay",
    "pair",
    "request-help",
    "resume",
    "tab borrow",
    "tab return",
    "unpair",
    "wait --handback",
];
const OWN: &[&str] = &["containers"];
/// The origin icon in front of a command or option (docs/assets), empty for agent-firefox's own.
fn badge(path: &str) -> &'static str {
    let within = |list: &[&str]| {
        list.iter()
            .any(|c| path == *c || path.starts_with(&format!("{c} ")))
    };
    if within(OWN) {
        ""
    } else if within(BROWSERSKILL) {
        r#"<img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> "#
    } else {
        r#"<img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> "#
    }
}

/// The text after the one-line summary, as paragraphs.
fn notes(long: Option<&clap::builder::StyledStr>, short: &str) -> Vec<String> {
    let long = long.map(|l| l.to_string()).unwrap_or_default();
    let rest = long.strip_prefix(short).unwrap_or(&long);
    rest.split("\n\n")
        .map(|p| p.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|p| !p.is_empty())
        .collect()
}

/// The clap command tree by group: names, help, usage, options and long help.
fn tree() -> Value {
    fn node(command: &mut clap::Command, path: &str) -> Value {
        let path = format!("{path} {}", command.get_name());
        let usage = command.clone().bin_name(&path).render_usage().to_string();
        let arguments = || {
            command
                .get_arguments()
                .filter(|arg| !arg.is_global_set() && arg.get_id() != "help")
        };
        let options: Vec<Value> = arguments()
            .filter(|arg| !arg.is_positional() && !arg.is_required_set())
            .map(|arg| {
                let flag = arg.get_long().map(|l| format!("--{l}")).unwrap_or_default();
                let value = if arg.get_action().takes_values() {
                    arg.get_value_names()
                        .map(|v| v.iter().map(|n| format!(" <{n}>")).collect::<String>())
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                json!(flag + &value)
            })
            .collect();
        let mut details = notes(
            command.get_long_about(),
            &command
                .get_about()
                .map(|a| a.to_string())
                .unwrap_or_default(),
        );
        for arg in arguments() {
            let help = arg.get_help().map(|h| h.to_string()).unwrap_or_default();
            let name = match arg.get_long() {
                Some(long) => format!("--{long}"),
                None => format!("<{}>", arg.get_id().as_str().to_uppercase()),
            };
            let own = path.strip_prefix("agent-firefox ").unwrap_or(&path);
            let option = format!("{own} {name}");
            let origin = if BROWSERSKILL.contains(&option.as_str()) {
                badge(&option)
            } else {
                ""
            };
            for (i, note) in notes(arg.get_long_help(), &help).into_iter().enumerate() {
                details.push(if i == 0 {
                    format!("{origin}`{name}`: {note}")
                } else {
                    note
                });
            }
        }
        let runnable = !command.is_subcommand_required_set();
        let children: Vec<Value> = command
            .get_subcommands_mut()
            .filter(|c| c.get_name() != "help")
            .map(|c| node(c, &path))
            .collect();
        json!({
            "about": command.get_about().map(|a| a.to_string()).unwrap_or_default(),
            "usage": usage.trim_start_matches("Usage: ").to_owned(),
            "path": path.strip_prefix("agent-firefox ").unwrap_or(&path),
            "options": options,
            "details": details,
            "runnable": runnable,
            "commands": children,
        })
    }
    json!(
        GROUPS
            .iter()
            .map(|group| {
                let mut command = (group.commands)();
                let commands: Vec<Value> = command
                    .get_subcommands_mut()
                    .map(|c| node(c, "agent-firefox"))
                    .collect();
                json!({"name": group.name, "about": group.about, "tool": group.tool, "commands": commands})
            })
            .collect::<Vec<_>>()
    )
}
/// One line per command (usage with its own options, and the summary), its
/// long help as sub-items, then its subcommands. Parents that need a
/// subcommand and have no long help are skipped.
fn lines(node: &Value, out: &mut Vec<String>) {
    let children = node["commands"].as_array().unwrap();
    let details = node["details"].as_array().unwrap();
    if children.is_empty() || node["runnable"] == true || !details.is_empty() {
        let options: Vec<&str> = node["options"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| o.as_str().unwrap())
            .collect();
        let options = options
            .iter()
            .map(|o| format!("[{o}]"))
            .collect::<Vec<_>>()
            .join(" ");
        let first = node["usage"].as_str().unwrap().lines().next().unwrap_or("");
        let usage = first
            .strip_prefix("agent-firefox ")
            .unwrap_or(first)
            .replacen("[OPTIONS]", &options, 1);
        let usage = usage.split_whitespace().collect::<Vec<_>>().join(" ");
        let about = node["about"].as_str().unwrap_or("");
        let origin = badge(node["path"].as_str().unwrap_or(""));
        out.push(if about.is_empty() {
            format!("- {origin}`{usage}`")
        } else {
            format!("- {origin}`{usage}`: {about}")
        });
        for detail in details {
            out.push(format!("  - {}", detail.as_str().unwrap()));
        }
    }
    for child in children {
        lines(child, out);
    }
}
/// The global options: flag, value, summary, then long help as sub-items.
fn globals() -> String {
    use clap::CommandFactory;
    let command = crate::cli::Cli::command();
    let mut out = Vec::new();
    for arg in command.get_arguments().filter(|a| a.is_global_set()) {
        let mut flag = format!("--{}", arg.get_long().unwrap());
        if arg.get_action().takes_values() {
            for name in arg.get_value_names().unwrap_or_default() {
                flag += &format!(" {name}");
            }
        }
        let help = arg.get_help().map(|h| h.to_string()).unwrap_or_default();
        out.push(format!("- `{flag}`: {help}"));
        for note in notes(arg.get_long_help(), &help) {
            out.push(format!("  - {note}"));
        }
    }
    out.join("\n")
}
fn reference() -> String {
    tree()
        .as_array()
        .unwrap()
        .iter()
        .map(|group| {
            let mut out = Vec::new();
            for command in group["commands"].as_array().unwrap() {
                lines(command, &mut out);
            }
            format!(
                "### {}\n\n{} MCP: `{}`.\n\n{}",
                group["name"].as_str().unwrap(),
                group["about"].as_str().unwrap(),
                group["tool"].as_str().unwrap(),
                out.join("\n")
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// How a limit reads in the docs, with an optional trailing noun.
#[derive(Clone, Copy)]
enum Unit {
    Bytes(&'static str),
    Seconds,
    Pixels,
    Count(&'static str),
}
fn show(value: usize, unit: Unit) -> String {
    const KIB: usize = 1024;
    let text = match unit {
        Unit::Bytes(noun) if value.is_multiple_of(KIB * KIB) => {
            format!("{} MiB {noun}", value / KIB / KIB)
        }
        Unit::Bytes(noun) if value.is_multiple_of(KIB) => format!("{} KiB {noun}", value / KIB),
        Unit::Bytes(noun) => format!("{value} bytes {noun}"),
        Unit::Seconds => format!("{} s", value / 1000),
        Unit::Pixels if value.is_multiple_of(1_000_000) => format!("{} MP", value / 1_000_000),
        Unit::Pixels => format!("{value} pixels"),
        Unit::Count(noun) => format!("{value} {noun}"),
    };
    text.trim_end().to_owned()
}
/// One line per limit group; every PAGE_LIMITS entry appears exactly once.
fn limits() -> String {
    use Unit::*;
    let rows: &[(&str, &[(&str, Unit)])] = &[
        ("DOM string reads", &[("readBytes", Bytes(""))]),
        (
            "Batch",
            &[
                ("batchCommands", Count("commands")),
                ("batchBytes", Bytes("aggregate output")),
            ],
        ),
        (
            "Network log",
            &[("networkEntries", Count("metadata entries"))],
        ),
        (
            "Console / errors (per document)",
            &[
                ("consoleEntries", Count("")),
                ("errorEntries", Count("entries")),
                ("pageEntryBytes", Count("chars per entry")),
            ],
        ),
        (
            "Dialog log (per document)",
            &[("dialogEntries", Count("entries"))],
        ),
        ("Keyboard input", &[("typeCharacters", Count("chars"))]),
        ("Allowed domains", &[("allowedDomains", Count("patterns"))]),
        ("Upload", &[("transferFiles", Count("files"))]),
        (
            "Staged transfers",
            &[("transferSlots", Count("")), ("transferLifetime", Seconds)],
        ),
        (
            "Screenshot",
            &[
                ("screenshotPixels", Pixels),
                ("screenshotBase64", Bytes("base64")),
            ],
        ),
        (
            "Snapshot",
            &[
                ("refs", Count("refs")),
                ("domNodes", Count("nodes")),
                ("snapshotEntries", Count("entries per document")),
                ("snapshotRows", Count("rows")),
                ("frames", Count("frames")),
            ],
        ),
        (
            "Delta history",
            &[
                ("snapshotBaselines", Count("baselines")),
                ("snapshotHistoryBytes", Bytes("")),
            ],
        ),
        ("Annotations", &[("annotations", Count("targets"))]),
        (
            "Extract",
            &[
                ("extractRows", Count("rows/items")),
                ("extractColumns", Count("columns")),
            ],
        ),
    ];
    let mut used = Vec::new();
    let mut out: Vec<String> = rows
        .iter()
        .map(|(label, parts)| {
            let parts: Vec<String> = parts
                .iter()
                .map(|&(key, unit)| {
                    let (_, value) = PAGE_LIMITS
                        .iter()
                        .find(|(k, _)| *k == key)
                        .unwrap_or_else(|| panic!("no PAGE_LIMITS entry {key}"));
                    used.push(key);
                    show(*value, unit)
                })
                .collect();
            format!("- {label}: {}", parts.join(" / "))
        })
        .collect();
    out.push(format!(
        "- Upload/download transfer: {} total / {}",
        show(MAX_TRANSFER, Bytes("")),
        show(CHUNK, Bytes("chunks"))
    ));
    for (key, _) in PAGE_LIMITS {
        assert!(
            used.contains(key),
            "PAGE_LIMITS entry {key} is not in the docs"
        );
    }
    out.join("\n")
}

fn replace(docs: &str, (start, end): (&str, &str), body: &str) -> String {
    let (before, rest) = docs
        .split_once(start)
        .unwrap_or_else(|| panic!("docs lack {start}"));
    let (_, after) = rest
        .split_once(end)
        .unwrap_or_else(|| panic!("docs lack {end}"));
    format!("{before}{start}\n\n{body}\n\n{end}{after}")
}

#[test]
fn command_reference_is_current() {
    let docs = std::fs::read_to_string(DOCS).unwrap();
    let expected = replace(&docs, COMMANDS, &reference());
    let expected = replace(&expected, GLOBALS, &globals());
    let expected = replace(&expected, LIMITS, &limits());
    let update = std::env::var_os("AGENT_FIREFOX_UPDATE_DOCS").is_some();
    if update {
        std::fs::write(DOCS, &expected).unwrap();
    }
    assert!(
        docs == expected || update,
        "docs/COMMANDS.md is out of date; run pnpm contracts:generate"
    );
}
