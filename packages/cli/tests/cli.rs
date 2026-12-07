//! The CLI as a black box (parser fixtures run as a unit test in src/cli.rs).
mod common;

use agent_firefox::protocol::{ADDON_ID, VERSION};
use common::*;
use serde_json::{Value, json};
use std::{ffi::OsStr, fs, os::unix::fs::PermissionsExt, path::Path, time::Duration};

#[test]
fn cli_extension_and_package_versions_agree() {
    // The extension manifest takes VERSION from the generated constants at build time.
    for file in ["package.json", "packages/extension/package.json"] {
        let manifest: Value =
            serde_json::from_str(&fs::read_to_string(root().join(file)).unwrap()).unwrap();
        assert_eq!(manifest["version"], VERSION, "{file}");
    }
    let help = run(&mut cli(["--help"]), Duration::from_secs(20));
    assert!(
        help.stdout.starts_with(&format!("agent-firefox {VERSION}")),
        "{}",
        help.stdout
    );
}

#[test]
fn a_host_socket_that_closes_without_replying_is_never_chosen_and_receives_no_command() {
    let home = socket_temp_dir();
    private_dir(&home.path().join("hosts"));
    let server = HostSocket::listen(host_socket(home.path(), FIXTURE_PROFILE), |_| None);
    let result = run_cli(["--json", "click", "#never"], home.path()).value;
    assert_eq!(result["error"]["code"], "profile_required", "{result}");
    assert_eq!(server.commands(), ["profiles"]);
    // A bound session goes straight to its profile and never falls back.
    private_dir(&home.path().join("sessions"));
    let binding = home.path().join("sessions/task");
    fs::write(&binding, "11111111-1111-4111-8111-1111111111aa").unwrap();
    fs::set_permissions(&binding, fs::Permissions::from_mode(0o600)).unwrap();
    let bound = run_cli(
        ["--json", "--session", "task", "click", "#never"],
        home.path(),
    )
    .value;
    assert_eq!(bound["error"]["code"], "profile_not_connected", "{bound}");
    assert_eq!(server.commands(), ["profiles"]);
}

fn mode(path: impl AsRef<Path>) -> u32 {
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[test]
fn installer_updates_a_matching_identity_atomically_and_refuses_conflicting_or_symlink_registrations()
 {
    let home = socket_temp_dir();
    let directory = home.path().join("manifests");
    let args: [&OsStr; 4] = [
        "--json".as_ref(),
        "install".as_ref(),
        "--manifest-dir".as_ref(),
        directory.as_os_str(),
    ];
    let install = || run_cli(args, home.path()).value;
    let first = install();
    assert_eq!(first["success"], true, "{first}");
    assert_eq!(first["data"]["addonId"], ADDON_ID);
    let (manifest_path, wrapper) = (
        first["data"]["manifest"].as_str().unwrap(),
        first["data"]["wrapper"].as_str().unwrap(),
    );
    let mut manifest: Value =
        serde_json::from_str(&fs::read_to_string(manifest_path).unwrap()).unwrap();
    assert_eq!(manifest["name"], "agent_firefox");
    assert_eq!(manifest["allowed_extensions"], json!([ADDON_ID]));
    assert_eq!(manifest["description"], "agent-firefox local CLI bridge");
    assert_eq!(install()["success"], true);
    assert_eq!(mode(wrapper), 0o700);
    assert_eq!(mode(manifest_path), 0o600);
    let original = fs::read(wrapper).unwrap();
    manifest["description"] = json!("another program");
    fs::write(manifest_path, manifest.to_string()).unwrap();
    assert_eq!(install()["error"]["code"], "host_conflict");
    assert_eq!(fs::read(wrapper).unwrap(), original);
    fs::remove_file(manifest_path).unwrap();
    let foreign = home.path().join("foreign");
    fs::write(&foreign, "untouched").unwrap();
    std::os::unix::fs::symlink(&foreign, manifest_path).unwrap();
    assert_eq!(install()["error"]["code"], "host_conflict");
    assert_eq!(fs::read_to_string(&foreign).unwrap(), "untouched");
}

/// One JSON-RPC message; the client numbers requests itself.
enum Message<'a> {
    Request(&'a str, Option<Value>),
    Notify(&'a str, Option<Value>),
}
use Message::{Notify, Request};
/// Sends each message to a fresh `agent-firefox mcp`; returns the responses in order.
fn mcp(messages: &[Message], home: &Path) -> Vec<Value> {
    let mut client = Mcp::spawn(&[], home);
    let mut responses = Vec::new();
    for message in messages {
        match message {
            Notify(method, params) => client.notify(method, params.clone()),
            Request(method, params) => responses.push(client.request(method, params.clone())),
        }
    }
    responses
}

#[test]
fn mcp_serves_both_2025_11_25_initialize_and_2026_07_28_stateless_clients() {
    let home = temp_dir();
    let legacy = mcp(
        &[
            Request(
                "initialize",
                Some(json!({
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "t", "version": "1"},
                })),
            ),
            Notify("notifications/initialized", None),
            Request("tools/list", None),
            Request("tools/call", Some(json!({"name": "nope", "arguments": {}}))),
        ],
        home.path(),
    );
    assert_eq!(legacy[0]["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(legacy[1]["result"]["tools"].as_array().unwrap().len(), 12);
    // The legacy wire shape has no 2026-07-28 fields.
    assert!(legacy[1]["result"].get("resultType").is_none());
    assert_eq!(legacy[2]["result"]["isError"], true);
    assert!(legacy[2]["result"].get("resultType").is_none());

    let meta = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
    });
    let mut future = meta.clone();
    future["io.modelcontextprotocol/protocolVersion"] = json!("2099-01-01");
    let modern = mcp(
        &[
            Request("server/discover", Some(json!({"_meta": meta}))),
            Request("tools/list", Some(json!({"_meta": meta}))),
            Request(
                "tools/call",
                Some(json!({"name": "nope", "arguments": {}, "_meta": meta})),
            ),
            Request("tools/list", Some(json!({"_meta": future}))),
        ],
        home.path(),
    );
    let discovered = &modern[0]["result"];
    let versions = discovered["supportedVersions"].as_array().unwrap();
    assert!(versions.contains(&json!("2025-11-25")), "{discovered}");
    assert!(versions.contains(&json!("2026-07-28")), "{discovered}");
    assert_eq!(
        discovered["capabilities"]["tools"],
        json!({"listChanged": false})
    );
    let list = &modern[1]["result"];
    assert_eq!(list["resultType"], "complete");
    assert_eq!(list["tools"].as_array().unwrap().len(), 12);
    assert!(list["ttlMs"].is_number(), "{list}");
    assert!(list["cacheScope"].is_string(), "{list}");
    assert_eq!(modern[2]["result"]["resultType"], "complete");
    assert_eq!(modern[2]["result"]["isError"], true);
    assert_eq!(modern[3]["error"]["code"], -32022);
}

#[test]
fn diff_url_reports_agent_browser_fields() {
    let pages = std::sync::atomic::AtomicUsize::new(0);
    let broker = Broker::new(move |packet| {
        let data = if packet["command"] == "snapshot" {
            let n = pages.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            json!({"snapshot": format!("@e{n} heading \"Same\"\n@e9 link \"Page {n}\"")})
        } else {
            json!({})
        };
        json!({"success": true, "data": data})
    });
    let result = broker.run(&[
        "--json",
        "diff",
        "url",
        "https://a.test/",
        "https://b.test/",
    ]);
    let data = &result.value["data"];
    assert_eq!(
        data["diff"],
        json!({"identical": false, "additions": 1, "removals": 1, "deletions": 1, "unchanged": 1, "changed": true})
    );
    assert_eq!(
        data["snapshot"]["diff"],
        "- link \"Page 0\"\n+ link \"Page 1\""
    );
    assert_eq!(
        (data["url1"].as_str(), data["url2"].as_str()),
        (Some("https://a.test/"), Some("https://b.test/"))
    );
    assert!(data["snapshot2"].as_str().unwrap().contains("Page 1"));
}
