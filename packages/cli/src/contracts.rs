//! Development only (unused by the CLI): the wire DTO registry and the contract in `contracts/`.
use crate::{protocol::constants::*, protocol::dto::*, spec};
use schemars::generate::SchemaSettings;
use serde_json::{Value, json};
use std::{fs, path::Path};

// One registry drives schema coverage (af-contracts) and Serde fixture decoding (tests/contracts.rs).
macro_rules! registry {
    ($($ty:ty),* $(,)?) => {
        /// Every wire DTO, by its schema name.
        pub fn names() -> Vec<&'static str> { vec![$(stringify!($ty)),*] }
        /// Decodes `value` as the DTO `name` and encodes it again, as the wire would.
        pub fn roundtrip(name: &str, value: Value) -> Result<Value, String> {
            $(if name == stringify!($ty) {
                return serde_json::from_value::<$ty>(value)
                    .and_then(serde_json::to_value).map_err(|e| e.to_string());
            })*
            Err(format!("Unregistered DTO: {name}"))
        }
    };
}
registry!(
    Args,
    BatchCommand,
    FileSpec,
    CookieInput,
    ActionPolicy,
    Failure,
    Request,
    Rpc,
    Profile,
    Hello,
    NativeResult,
    Success,
    FailureEnvelope,
    ResultEnvelope,
    Rect,
    SnapshotEntry,
    DocumentSnapshot,
    Measurement,
    FrameGeometry,
    ContentSuccess,
    ContentFailure,
    SameSite,
    ImageFormat,
    EffectState,
    SafeInteger,
    WireContract
);

/// The directories the contract owns; any other file in them is obsolete.
const DIRECTORIES: [&str; 2] = ["contracts", "contracts/schema"];

/// Writes `files` under `root`, removing obsolete ones (`check` writes nothing); returns changed paths.
pub fn publish(root: &Path, check: bool, files: &[(&str, String)]) -> Vec<String> {
    let mut stale = Vec::new();
    for directory in DIRECTORIES {
        for entry in fs::read_dir(root.join(directory))
            .into_iter()
            .flatten()
            .flatten()
        {
            let relative = format!("{directory}/{}", entry.file_name().to_string_lossy());
            if entry.path().is_file() && !files.iter().any(|(path, _)| *path == relative) {
                if !check {
                    fs::remove_file(entry.path()).unwrap();
                }
                stale.push(relative);
            }
        }
    }
    for (relative, content) in files {
        let path = root.join(relative);
        if fs::read_to_string(&path).ok().as_deref() == Some(content.as_str()) {
            continue;
        }
        stale.push((*relative).to_owned());
        if !check {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, content).unwrap();
        }
    }
    stale
}

/// The public URL of the schema, which is also its `$id`.
const SCHEMA_ID: &str = "https://github.com/sudosubin/agent-firefox/raw/refs/heads/main/contracts/schema/wire.schema.json";

/// The JSON Schema of every wire DTO plus shared values; the extension generates TypeScript from them.
pub fn contract() -> Vec<(&'static str, String)> {
    let schema = SchemaSettings::draft07()
        .into_generator()
        .into_root_schema_for::<WireContract>();
    let mut published = serde_json::Map::new();
    // $id first, so readers see which schema this is.
    published.insert("$id".into(), json!(SCHEMA_ID));
    if let Value::Object(fields) = serde_json::to_value(&schema).unwrap() {
        published.extend(fields);
    }
    let mut covered: Vec<String> = published["definitions"]
        .as_object()
        .map(|d| d.keys().cloned().collect())
        .unwrap_or_default();
    covered.push("WireContract".into());
    let mut registered = names();
    registered.sort();
    covered.sort();
    assert_eq!(
        registered, covered,
        "Rust DTO registry and schema coverage differ"
    );
    let constants = json!({
        "VERSION":VERSION,"PROTOCOL":PROTOCOL,"HOST_NAME":HOST_NAME,"ADDON_ID":ADDON_ID,
        "MAX_MESSAGE":MAX_MESSAGE,"MAX_TRANSFER":MAX_TRANSFER,"TRANSFER_CHUNK":CHUNK,
        "LIMITS":PAGE_LIMITS.iter().map(|(k,v)| ((*k).to_owned(),json!(v))).collect::<serde_json::Map<_,_>>(),
        "READ_ONLY_ACTIONS":spec::READ_ONLY_ACTIONS.iter().map(|(n,a)| ((*n).to_owned(), json!(a))).collect::<serde_json::Map<_,_>>(),
        "COMMANDS":spec::COMMANDS.iter().map(|s| (s.name.to_owned(), json!({
            "scope": s.scope.name(), "readOnly": s.read_only, "batch": s.batch,
            "pausable": s.pausable,
        }))).collect::<serde_json::Map<_,_>>()
    });
    let pretty = |value: &Value| serde_json::to_string_pretty(value).unwrap() + "\n";
    vec![
        (
            "contracts/schema/wire.schema.json",
            pretty(&Value::Object(published)),
        ),
        ("contracts/constants.json", layout(&constants, 0, 2) + "\n"),
    ]
}

/// JSON indented `levels` deep, then compact (one line per command row), as extension scripts/contracts.ts does.
fn layout(value: &Value, indent: usize, levels: usize) -> String {
    match value {
        Value::Object(map) if levels > 0 && !map.is_empty() => {
            let pad = "  ".repeat(indent + 1);
            let entries: Vec<String> = map
                .iter()
                .map(|(key, value)| {
                    format!(
                        "{pad}{}: {}",
                        json!(key),
                        layout(value, indent + 1, levels - 1)
                    )
                })
                .collect();
            format!("{{\n{}\n{}}}", entries.join(",\n"), "  ".repeat(indent))
        }
        _ => value.to_string(),
    }
}
