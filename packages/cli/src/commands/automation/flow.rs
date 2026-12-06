//! flow steps/save/run/list, and the step log of sessions started with --capture flow.
use crate::commands::spec::{self, name};
use crate::{
    cli::Parsed,
    commands::store::{dir, read_json, valid_name, write_private},
    output,
    protocol::{dto::Args, *},
    runtime,
};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

/// A capture marker or step log, which `close` and `doctor --fix` remove.
pub(crate) fn is_capture_file(name: &str) -> bool {
    name.starts_with(".capture-") || (name.starts_with(".steps-") && name.ends_with(".jsonl"))
}
fn log(session: &str) -> Result<PathBuf> {
    Ok(dir("flows")?.join(format!(".steps-{session}.jsonl")))
}
fn capture_marker(session: &str) -> Result<PathBuf> {
    Ok(dir("flows")?.join(format!(".capture-{session}")))
}
/// `--capture flow` turns step recording on for the session until `close`.
pub(crate) fn start_capture(session: &str) -> Result<()> {
    let marker = capture_marker(session)?;
    if !marker.exists() {
        write_private(&marker, b"")?;
    }
    Ok(())
}
/// After `close` (one session) or `close --all` (None): recording stops and the steps are forgotten.
pub(crate) fn end_capture(session: Option<&str>) {
    let Ok(flows) = dir("flows") else {
        return;
    };
    let Ok(entries) = fs::read_dir(&flows) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let ours = match session {
            Some(s) => name == format!(".capture-{s}") || name == format!(".steps-{s}.jsonl"),
            None => is_capture_file(&name),
        };
        if ours {
            let _ = fs::remove_file(entry.path());
        }
    }
}
fn recorded(session: &str) -> Result<Vec<Value>> {
    Ok(fs::read_to_string(log(session)?)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect())
}
/// The last `n` lines of a JSONL file, read backwards in chunks; empty if missing or unreadable.
fn tail_lines(path: &Path, n: usize) -> Vec<String> {
    const CHUNK: u64 = 8 * 1024;
    const MAX: usize = 4 * 1024 * 1024;
    let Ok(mut file) = fs::File::open(path) else {
        return Vec::new();
    };
    let Ok(mut pos) = file.seek(SeekFrom::End(0)) else {
        return Vec::new();
    };
    // Chunks are collected newest first; n complete lines need n + 1 newlines.
    let (mut chunks, mut newlines, mut bytes) = (Vec::new(), 0, 0);
    while pos > 0 && newlines <= n && bytes < MAX {
        let start = pos.saturating_sub(CHUNK);
        let mut chunk = vec![0; (pos - start) as usize];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut chunk).is_err() {
            return Vec::new();
        }
        newlines += chunk.iter().filter(|&&b| b == b'\n').count();
        bytes += chunk.len();
        chunks.push(chunk);
        pos = start;
    }
    let tail: Vec<u8> = chunks.into_iter().rev().flatten().collect();
    // Drop a partial first line unless the read reached the start of the file.
    let text = if pos > 0 {
        tail.iter()
            .position(|&b| b == b'\n')
            .map_or(&[][..], |i| &tail[i + 1..])
    } else {
        &tail[..]
    };
    let lines: Vec<&[u8]> = text
        .split(|&b| b == b'\n')
        .filter(|l| !l.is_empty())
        .collect();
    lines[lines.len().saturating_sub(n)..]
        .iter()
        .map(|l| String::from_utf8_lossy(l).into_owned())
        .collect()
}
/// One past the last line's `seq`, read from the tail so a long log is not re-read each time.
fn next_seq(path: &Path) -> u64 {
    let last = tail_lines(path, 1);
    let Some(line) = last.first() else {
        return 1;
    };
    match serde_json::from_str::<Value>(line)
        .ok()
        .and_then(|v| v["seq"].as_u64())
    {
        Some(seq) => seq.saturating_add(1),
        // An unreadable last line: fall back to counting lines.
        None => fs::read_to_string(path).map_or(0, |t| t.lines().count() as u64) + 1,
    }
}
/// Batchable commands are recorded as steps, except those carrying secrets (HTTP credentials,
/// headers that may hold Authorization, cookie values), which the step log would keep on disk.
pub(crate) fn recordable(command: &str, args: &Args) -> bool {
    let secret = match command {
        name::SET => matches!(
            args.field.get().map(String::as_str),
            Some("credentials" | "headers")
        ),
        name::COOKIES => args.action.get().is_some_and(|a| a == "set"),
        _ => false,
    };
    spec::batch_allowed(command) && !secret
}
/// After a successful command in a capturing session: a browser step is logged for "flow save".
pub(crate) fn record_step(session: &str, command: &str, args: &Args) {
    if !capture_marker(session).is_ok_and(|m| m.exists()) {
        return;
    }
    let _ = (|| -> Result<()> {
        let path = log(session)?;
        let seq = next_seq(&path);
        let mut line =
            json!({"seq": seq, "command": command, "args": args, "at": now()}).to_string();
        line.push('\n');
        // One write: concurrent appenders (O_APPEND) never interleave a line.
        runtime::append_private(&path)?.write_all(line.as_bytes())?;
        Ok(())
    })();
}
fn flow_path(name: &str) -> Result<PathBuf> {
    valid_name(name)?;
    Ok(dir("flows")?.join(format!("{name}.json")))
}
pub(crate) fn steps(p: &Parsed) -> Result<Value> {
    let steps = recorded(&p.flags.session)?;
    Ok(
        json!({"steps": steps.iter().map(|s| json!({"seq": s["seq"], "command": s["command"]})).collect::<Vec<_>>()}),
    )
}
pub(crate) fn save(p: &Parsed, name: &str) -> Result<Value> {
    let path = flow_path(name)?;
    let all = recorded(&p.flags.session)?;
    let last_open = all
        .iter()
        .rev()
        .find(|s| s["command"] == name::OPEN)
        .and_then(|s| s["seq"].as_u64())
        .unwrap_or(1);
    let from = p.args.from.get().map_or(last_open, |n| n.0);
    let to = p.args.to.get().map_or(u64::MAX, |n| n.0);
    let pairs = pairs(p);
    // VALUE becomes {{KEY}}, the reverse of what flow run substitutes.
    let params: Vec<(String, String)> = pairs
        .iter()
        .map(|(key, value)| (value.clone(), placeholder(key)))
        .collect();
    let chosen: Vec<Value> = all
        .into_iter()
        .filter(|s| s["seq"].as_u64().is_some_and(|n| n >= from && n <= to))
        .map(|mut s| {
            substitute(&mut s["args"], &params);
            json!({"command": s["command"], "args": s["args"]})
        })
        .collect();
    require(!chosen.is_empty(), "No recorded steps in that range")?;
    let steps = chosen.len();
    let names: Vec<String> = pairs.into_iter().map(|(key, _)| key).collect();
    let flow = json!({
        "name": name, "description": p.args.text.get(), "params": names,
        "steps": chosen, "savedAt": now(),
    });
    write_private(&path, &serde_json::to_vec_pretty(&flow)?)?;
    Ok(json!({"saved": name, "steps": steps}))
}
/// How a flow file marks a parameter: `{{KEY}}`.
fn placeholder(key: &str) -> String {
    format!("{{{{{key}}}}}")
}
/// The --param KEY=VALUE pairs.
fn pairs(p: &Parsed) -> Vec<(String, String)> {
    p.args
        .values
        .get()
        .into_iter()
        .flatten()
        .filter_map(|kv| {
            kv.split_once('=')
                .map(|(k, v)| (k.to_owned(), v.to_owned()))
        })
        .collect()
}
/// Replaces each pattern with its replacement in every string.
fn substitute(value: &mut Value, params: &[(String, String)]) {
    match value {
        Value::String(text) => {
            for (pattern, replacement) in params {
                if text.contains(pattern.as_str()) {
                    *text = text.replace(pattern.as_str(), replacement);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| substitute(v, params)),
        Value::Object(map) => map.values_mut().for_each(|v| substitute(v, params)),
        _ => {}
    }
}
pub(crate) fn run(p: &Parsed, name: &str) -> Result<Value> {
    let path = flow_path(name)?;
    let mut flow = read_json(&path, "flow")?;
    let params: Vec<(String, String)> = pairs(p)
        .into_iter()
        .map(|(key, value)| (placeholder(&key), value))
        .collect();
    for key in flow["params"].as_array().into_iter().flatten() {
        let key = key.as_str().unwrap_or("");
        let wanted = placeholder(key);
        require(
            params.iter().any(|(pattern, _)| *pattern == wanted),
            &format!("flow {name} needs --param {key}=VALUE"),
        )?;
    }
    // get_mut: indexing a non-object flow file mutably would panic.
    let steps = match flow.get_mut("steps").map(Value::take) {
        Some(Value::Array(steps)) => steps,
        _ => Vec::new(),
    };
    let mut results = Vec::with_capacity(steps.len());
    for (index, mut step) in steps.into_iter().enumerate() {
        let command = step["command"].as_str().unwrap_or("").to_owned();
        require(
            spec::batch_allowed(&command),
            "Flow contains an unsupported command",
        )?;
        let mut args = step.get_mut("args").map(Value::take).unwrap_or_default();
        substitute(&mut args, &params);
        let args: Args = serde_json::from_value(args)
            .map_err(|_| Error::new("invalid_file", "Corrupt flow step"))?;
        match p.request(&command, args) {
            Ok(mut data) => {
                // Page text of every step gets --max-output and --content-boundaries.
                output::shape(&mut data, &p.flags);
                results.push(json!({"command": command, "ok": true, "data": data}));
            }
            Err(mut e) => {
                // Like batch: stop, never replay what already ran.
                e.details = Some(Box::new(json!({"completed": index, "results": results})));
                return Err(e);
            }
        }
    }
    Ok(json!({"flow": name, "completed": results.len(), "results": results}))
}
/// The host of a flow's first open, for `flow list --origin`.
fn opened_host(flow: &Value) -> Option<String> {
    let steps = flow["steps"].as_array()?;
    let open = steps.iter().find(|s| s["command"] == name::OPEN)?;
    let url = open["args"]["url"].as_str()?;
    let rest = url.split_once("://")?.1;
    Some(rest.split(['/', '?', '#']).next()?.to_owned())
}
pub(crate) fn list(p: &Parsed) -> Result<Value> {
    let wanted = p.args.filter.get();
    let mut flows = Vec::new();
    for entry in fs::read_dir(dir("flows")?)? {
        let path = entry?.path();
        if path.extension().is_none_or(|e| e != "json") {
            continue;
        }
        let Ok(flow) = read_json(&path, "flow") else {
            continue;
        };
        let host = opened_host(&flow);
        if wanted.is_some_and(|w| host.as_deref() != Some(w.as_str())) {
            continue;
        }
        flows.push(json!({
            "name": flow["name"], "description": flow["description"], "origin": host,
            "params": flow["params"], "steps": flow["steps"].as_array().map_or(0, Vec::len),
        }));
    }
    flows.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(json!({"flows": flows}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn secrets_are_never_recorded() {
        let parsed = |argv: &[&str]| crate::cli::parse_command(argv).unwrap();
        for argv in [
            &["set", "credentials", "user", "pass"][..],
            &["set", "headers", r#"{"Authorization":"Bearer x"}"#],
            &["cookies", "set", "sid", "secret"],
        ] {
            let p = parsed(argv);
            assert!(!recordable(p.command, &p.args), "{argv:?}");
        }
        let p = parsed(&["set", "offline", "on"]);
        assert!(recordable(p.command, &p.args));
    }
    #[test]
    fn flow_parameters_substitute_inside_strings() {
        let mut args = json!({"text": "hello {{name}}", "values": ["{{name}}!"]});
        substitute(&mut args, &[("{{name}}".into(), "Kim".into())]);
        assert_eq!(args, json!({"text": "hello Kim", "values": ["Kim!"]}));
    }
    #[test]
    fn tail_reads_only_the_last_lines() {
        let dir = std::env::temp_dir().join(id());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("t.jsonl");
        assert!(tail_lines(&path, 3).is_empty());
        let text: String = (1..=5000).map(|i| format!("{{\"seq\":{i}}}\n")).collect();
        fs::write(&path, &text).unwrap();
        assert_eq!(tail_lines(&path, 2), ["{\"seq\":4999}", "{\"seq\":5000}"]);
        assert_eq!(tail_lines(&path, 1), ["{\"seq\":5000}"]);
        fs::write(&path, "a\nb").unwrap();
        assert_eq!(tail_lines(&path, 5), ["a", "b"]);
        fs::remove_dir_all(dir).unwrap();
    }
}
