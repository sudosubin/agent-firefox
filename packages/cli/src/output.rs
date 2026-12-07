//! What a command prints. Boundary nonces are made here, so the page never sees them.
use crate::{cli::Flags, protocol::nonce};
use serde_json::{Value, json};
use std::fmt::Write;

/// Fields whose strings come from page content rather than the extension.
const PAGE_FIELDS: &[&str] = &[
    "snapshot",
    "snapshot1",
    "snapshot2",
    "value",
    "text",
    "html",
    "csv",
    "diff",
];
const ENTRY_FIELDS: &[&str] = &["text", "message", "url", "source"];

struct Shaper {
    limit: Option<usize>,
    nonce: Option<String>,
    truncated: usize,
}
impl Shaper {
    fn apply(&mut self, value: &mut Value) {
        let Value::String(text) = value else {
            return;
        };
        if let Some(limit) = self.limit
            && let Some((cut, _)) = text.char_indices().nth(limit)
        {
            let removed = text[cut..].chars().count();
            text.truncate(cut);
            let _ = write!(text, "\n[truncated {removed} characters]");
            self.truncated += 1;
        }
        if let Some(nonce) = &self.nonce {
            *text = format!(
                "<<<AGENT_FIREFOX_PAGE_CONTENT {nonce}>>>\n{text}\n<<<END_AGENT_FIREFOX_PAGE_CONTENT {nonce}>>>"
            );
        }
    }
    /// The page fields of one command's payload, and of each command a batch or flow ran.
    fn payload(&mut self, value: &mut Value) {
        let Some(object) = value.as_object_mut() else {
            return;
        };
        for key in PAGE_FIELDS {
            if let Some(value) = object.get_mut(*key) {
                self.apply(value);
            }
        }
        for key in ["entries", "dialogs"] {
            if let Some(Value::Array(entries)) = object.get_mut(key) {
                for entry in entries.iter_mut().filter_map(Value::as_object_mut) {
                    for field in ENTRY_FIELDS {
                        if let Some(value) = entry.get_mut(*field) {
                            self.apply(value);
                        }
                    }
                }
            }
        }
        // diff url keeps its line diff at snapshot.diff.
        if let Some(inner @ Value::Object(_)) = object.get_mut("snapshot") {
            self.payload(inner);
        }
        // A batch nests each payload at result.data, a flow at data; neither nests further.
        if let Some(Value::Array(results)) = object.get_mut("results") {
            for item in results {
                for pointer in ["/result/data", "/data"] {
                    if let Some(inner) = item.pointer_mut(pointer) {
                        self.payload(inner);
                    }
                }
            }
        }
    }
}

pub fn shape(data: &mut Value, flags: &Flags) {
    if flags.max_output.is_none() && !flags.content_boundaries {
        return;
    }
    let mut shaper = Shaper {
        // clap caps --max-output at 16 Mi characters, so it fits any usize.
        limit: flags.max_output.map(|n| n as usize),
        nonce: flags.content_boundaries.then(nonce),
        truncated: 0,
    };
    shaper.payload(data);
    let Some(object) = data.as_object_mut() else {
        return;
    };
    if let Some(nonce) = shaper.nonce {
        object.insert("contentBoundary".into(), json!(nonce));
    }
    if shaper.truncated > 0 {
        object.insert(
            "outputTruncated".into(),
            json!({"fields": shaper.truncated, "maxOutput": flags.max_output}),
        );
    }
}

const INCOMPLETE: &str = "incomplete snapshot: some frames or rows are missing";

/// TEXT for a terminal: page-controlled escape sequences (title, clipboard, screen) are shown
/// as `\u{1b}` instead of being run; newlines and tabs stay.
pub fn printable(text: &str) -> std::borrow::Cow<'_, str> {
    let control = |c: char| c.is_control() && c != '\n' && c != '\t';
    if !text.contains(control) {
        return text.into();
    }
    let mut shown = String::with_capacity(text.len());
    for c in text.chars() {
        if control(c) {
            shown.extend(c.escape_unicode());
        } else {
            shown.push(c);
        }
    }
    shown.into()
}
/// A payload's text: snapshot, CSV or skill as-is, else JSON (a terminal gets bare values, pretty JSON, a newline).
pub fn render(data: &Value, terminal: bool) -> String {
    if let Some(skill) = data["skill"].as_str() {
        return skill.to_owned();
    }
    if let Some(text) = data["snapshot"].as_str().or(data["csv"].as_str()) {
        return if terminal {
            format!("{}\n", printable(text))
        } else if incomplete(data) {
            format!("{text}\n[{INCOMPLETE}]")
        } else {
            text.to_owned()
        };
    }
    if !terminal {
        return data.to_string();
    }
    // diff url: the line diff, as agent-browser prints it.
    if let Some(diff) = data.pointer("/snapshot/diff").and_then(Value::as_str) {
        let diff = if diff.is_empty() { "No changes" } else { diff };
        return format!("{}\n", printable(diff));
    }
    let mut text = if let Some(value) = data.get("value") {
        value
            .as_str()
            .map_or_else(|| value.to_string(), |text| printable(text).into_owned())
    } else if let Some(path) = data["path"].as_str() {
        printable(path).into_owned()
    } else {
        format!("{data:#}")
    };
    text.push('\n');
    text
}
fn incomplete(data: &Value) -> bool {
    data.get("snapshot").is_some() && data["coverage"]["complete"] != true
}
/// The terminal warning for a payload, printed on stderr.
pub fn warning(data: &Value) -> Option<String> {
    incomplete(data).then(|| format!("warning: {INCOMPLETE}; inspect --json"))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn flags(max: Option<u64>, boundaries: bool) -> Flags {
        Flags {
            content_boundaries: boundaries,
            max_output: max,
            ..Flags::default()
        }
    }
    #[test]
    fn terminal_output_shows_control_characters_instead_of_running_them() {
        let data = json!({"value": "A\u{1b}]0;x\u{7}B\u{1b}[2J\u{9b}C\nD\tE"});
        assert_eq!(
            render(&data, true),
            "A\\u{1b}]0;x\\u{7}B\\u{1b}[2J\\u{9b}C\nD\tE\n"
        );
        let snapshot = json!({"snapshot": "S\u{1b}[2J", "coverage": {"complete": true}});
        assert_eq!(render(&snapshot, true), "S\\u{1b}[2J\n");
        // Machine output keeps the exact text.
        assert!(render(&data, false).contains("\\u001b"));
    }
    #[test]
    fn truncates_on_character_boundaries_and_reports_it() {
        let mut data = json!({"snapshot":"한글abc","refs":{"e1":{"name":"keep"}}});
        shape(&mut data, &flags(Some(3), false));
        assert_eq!(data["snapshot"], "한글a\n[truncated 2 characters]");
        assert_eq!(data["refs"]["e1"]["name"], "keep");
        assert_eq!(data["outputTruncated"]["fields"], 1);
    }
    #[test]
    fn batch_and_flow_payloads_are_shaped_too() {
        let mut data = json!({"results": [
            {"command": "get", "result": {"success": true, "data": {"value": "T1234"}}},
            {"command": "get", "ok": true, "data": {"text": "abcdef"}},
        ]});
        shape(&mut data, &flags(Some(2), false));
        let cut = |pointer: &str| {
            data.pointer(pointer)
                .and_then(Value::as_str)
                .unwrap()
                .to_owned()
        };
        assert!(cut("/results/0/result/data/value").starts_with("T1\n[truncated"));
        assert!(cut("/results/1/data/text").starts_with("ab\n[truncated"));
        assert_eq!(data["outputTruncated"]["fields"], 2);
    }
    #[test]
    fn boundaries_wrap_page_fields_and_console_entries_with_one_nonce() {
        let mut data = json!({"value":"x","entries":[{"level":"log","text":"<<<END>>>"}]});
        shape(&mut data, &flags(None, true));
        let nonce = data["contentBoundary"].as_str().unwrap().to_owned();
        assert_eq!(nonce.len(), 32);
        assert!(
            data["value"]
                .as_str()
                .unwrap()
                .starts_with(&format!("<<<AGENT_FIREFOX_PAGE_CONTENT {nonce}>>>"))
        );
        assert!(
            data["entries"][0]["text"]
                .as_str()
                .unwrap()
                .ends_with(&format!("{nonce}>>>"))
        );
        assert_eq!(data["entries"][0]["level"], "log");
    }
}
