//! What a command prints. Boundary nonces are made here, so the page never sees them.
use crate::{cli::Flags, protocol::nonce};
use serde_json::{Value, json};
use std::fmt::Write;

/// Fields whose strings come from page content rather than the extension.
const PAGE_FIELDS: &[&str] = &["snapshot", "value", "text", "html", "csv", "diff"];
const ENTRY_FIELDS: &[&str] = &["text", "message", "url", "source"];

struct Shaper {
    limit: Option<usize>,
    nonce: Option<String>,
    truncated: usize,
}
impl Shaper {
    fn apply(&mut self, text: &mut String) {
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
    fn field(&mut self, value: &mut Value) {
        if let Value::String(text) = value {
            self.apply(text);
        }
    }
}

pub fn shape(data: &mut Value, flags: &Flags) {
    if flags.max_output.is_none() && !flags.content_boundaries {
        return;
    }
    let mut shaper = Shaper {
        // Saturating: a limit past usize::MAX (32-bit) means no cut, never a wrapped one.
        limit: flags
            .max_output
            .map(|n| usize::try_from(n).unwrap_or(usize::MAX)),
        nonce: flags.content_boundaries.then(nonce),
        truncated: 0,
    };
    let Some(object) = data.as_object_mut() else {
        return;
    };
    for key in PAGE_FIELDS {
        if let Some(value) = object.get_mut(*key) {
            shaper.field(value);
        }
    }
    for key in ["entries", "dialogs"] {
        if let Some(Value::Array(entries)) = object.get_mut(key) {
            for entry in entries.iter_mut().filter_map(Value::as_object_mut) {
                for field in ENTRY_FIELDS {
                    if let Some(value) = entry.get_mut(*field) {
                        shaper.field(value);
                    }
                }
            }
        }
    }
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

/// A payload's text: snapshot, CSV or skill as-is, else JSON (a terminal gets bare values, pretty JSON, a newline).
pub fn render(data: &Value, terminal: bool) -> String {
    if let Some(skill) = data["skill"].as_str() {
        return skill.to_owned();
    }
    let page = |parts: &[&str]| {
        let newline = if terminal { "\n" } else { "" };
        let len = parts.iter().map(|p| p.len()).sum::<usize>() + newline.len();
        let mut out = String::with_capacity(len);
        parts.iter().for_each(|p| out.push_str(p));
        out.push_str(newline);
        out
    };
    if let Some(snapshot) = data["snapshot"].as_str() {
        return if !terminal && incomplete(data) {
            page(&[snapshot, "\n[", INCOMPLETE, "]"])
        } else {
            page(&[snapshot])
        };
    }
    if let Some(csv) = data["csv"].as_str() {
        return page(&[csv]);
    }
    if !terminal {
        return data.to_string();
    }
    let mut text = if let Some(value) = data.get("value") {
        value
            .as_str()
            .map_or_else(|| value.to_string(), str::to_owned)
    } else if let Some(path) = data["path"].as_str() {
        path.to_owned()
    } else {
        serde_json::to_string_pretty(data).unwrap_or_else(|_| data.to_string())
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
            json: true,
            session: "default".into(),
            timeout: 10000,
            profile: None,
            container: None,
            tab: None,
            allowed_domains: None,
            content_boundaries: boundaries,
            max_output: max,
            confirm_actions: None,
            action_policy: None,
            init_scripts: vec![],
            enable: vec![],
            capture_flow: false,
        }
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
