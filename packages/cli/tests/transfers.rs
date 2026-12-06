//! File transfers through a fake native host: terminal states, ordering and private output.
mod common;

use agent_firefox::protocol::CHUNK;
use base64::{Engine, engine::general_purpose::STANDARD};
use common::*;
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt};

fn ok(data: Value) -> Value {
    json!({"success": true, "data": data})
}
fn failed() -> Value {
    json!({"success": false, "error": {
        "code": "fixture_failure", "message": "original failure", "effect_state": "unknown",
    }})
}

#[test]
fn upload_staging_has_one_terminal_attempt_and_one_abort_including_uncertain_failures() {
    for failure in [
        Some("missing-token"),
        Some("upload.chunk"),
        Some("upload.commit"),
        Some("upload.abort"),
        None,
    ] {
        let fixture = Broker::new(move |request| {
            if request["command"] == "upload.begin" {
                ok(if failure == Some("missing-token") {
                    json!({})
                } else {
                    json!({"token": "bound-token"})
                })
            } else if failure.is_some_and(|f| request["command"] == f) {
                failed()
            } else {
                ok(json!({"uploaded": true}))
            }
        });
        let input = fixture.home.path().join("source.txt");
        fs::write(&input, "payload").unwrap();
        let result = fixture
            .run(&["--json", "upload", "#file", input.to_str().unwrap()])
            .value;
        let expected: &[&str] = match failure {
            Some("missing-token") => &["upload.begin"],
            Some("upload.chunk") => &["upload.begin", "upload.chunk", "upload.abort"],
            _ => &[
                "upload.begin",
                "upload.chunk",
                "upload.commit",
                "upload.abort",
            ],
        };
        assert_eq!(fixture.commands(), expected, "{failure:?}");
        match failure {
            Some("missing-token") => assert_eq!(result["error"]["code"], "invalid_transfer"),
            Some("upload.chunk" | "upload.commit") => assert_eq!(result, failed()),
            _ => assert_eq!(result, ok(json!({"uploaded": true})), "{failure:?}"),
        }
        for call in &fixture.calls()[1..] {
            assert_eq!(call["args"]["token"], "bound-token");
        }
    }
}

#[test]
fn upload_retains_chunk_and_file_ordering_empty_file_behavior_and_original_metadata() {
    let fixture = Broker::new(|request| {
        if request["command"] == "upload.begin" {
            ok(json!({"token": "bound-token"}))
        } else {
            ok(json!({"uploaded": true}))
        }
    });
    let first = fixture.home.path().join("first.bin");
    let empty = fixture.home.path().join("empty.txt");
    let bytes = vec![0xab; CHUNK + 7];
    fs::write(&first, &bytes).unwrap();
    fs::write(&empty, "").unwrap();
    let result = fixture.run(&[
        "--json",
        "upload",
        "#file",
        first.to_str().unwrap(),
        empty.to_str().unwrap(),
    ]);
    assert_eq!(result.value["success"], true, "{:?}", result);
    assert_eq!(
        fixture.commands(),
        [
            "upload.begin",
            "upload.chunk",
            "upload.chunk",
            "upload.commit",
            "upload.abort"
        ]
    );
    let calls = fixture.calls();
    assert_eq!(
        calls[0]["args"]["files"],
        json!([
            {"name": "first.bin", "size": bytes.len(), "type": "application/octet-stream"},
            {"name": "empty.txt", "size": 0, "type": "text/plain"},
        ])
    );
    let chunks: Vec<_> = calls
        .iter()
        .filter(|c| c["command"] == "upload.chunk")
        .collect();
    let positions: Vec<_> = chunks
        .iter()
        .map(|c| (c["args"]["indexFile"].clone(), c["args"]["offset"].clone()))
        .collect();
    assert_eq!(positions, [(json!(0), json!(0)), (json!(0), json!(CHUNK))]);
    let uploaded: Vec<u8> = chunks
        .iter()
        .flat_map(|c| {
            STANDARD
                .decode(c["args"]["data"].as_str().unwrap())
                .unwrap()
        })
        .collect();
    assert_eq!(uploaded, bytes);
}

/// Names in DIRECTORY that look like the CLI's private partial downloads.
fn partials(directory: &std::path::Path) -> Vec<String> {
    fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(".af-"))
        .collect()
}

#[test]
fn download_failures_abort_once_preserve_old_output_and_remove_private_partial_files() {
    for failure in [
        "missing-token",
        "invalid-size",
        "bad-offset",
        "bad-base64",
        "download.chunk",
    ] {
        let fixture = Broker::new(move |request| match request["command"].as_str() {
            Some("download.begin") => ok(match failure {
                "missing-token" => json!({}),
                "invalid-size" => json!({"token": "bound-token", "size": -1, "type": "text/plain"}),
                _ => json!({"token": "bound-token", "size": 3, "type": "text/plain"}),
            }),
            Some("download.chunk") if failure == "download.chunk" => failed(),
            Some("download.chunk") => ok(json!({
                "offset": if failure == "bad-offset" { 1 } else { 0 },
                "size": 3,
                "data": if failure == "bad-base64" { "@@@" } else { "YWJj" },
            })),
            _ => ok(json!({"aborted": true})),
        });
        let output = fixture.home.path().join("result.txt");
        fs::write(&output, "existing").unwrap();
        let result = fixture
            .run(&[
                "--json",
                "download",
                "#link",
                output.to_str().unwrap(),
                "--overwrite",
            ])
            .value;
        assert_eq!(result["success"], false, "{failure}: {result}");
        assert_eq!(fs::read_to_string(&output).unwrap(), "existing");
        assert_eq!(partials(fixture.home.path()), Vec::<String>::new());
        let expected: &[&str] = match failure {
            "missing-token" => &["download.begin"],
            "invalid-size" => &["download.begin", "download.abort"],
            _ => &["download.begin", "download.chunk", "download.abort"],
        };
        assert_eq!(fixture.commands(), expected, "{failure}");
        if failure == "download.chunk" {
            assert_eq!(result, failed());
        }
    }
}

#[test]
fn download_publishes_exact_private_bytes_and_abort_failure_never_replaces_a_successful_result() {
    let bytes = vec![0x41u8; CHUNK + 3];
    let fixture = Broker::new({
        let bytes = bytes.clone();
        move |request| match request["command"].as_str() {
            Some("download.begin") => {
                ok(json!({"token": "bound-token", "size": bytes.len(), "type": "text/plain"}))
            }
            Some("download.abort") => failed(),
            _ => {
                let offset = request["args"]["offset"].as_u64().unwrap() as usize;
                let end = (offset + CHUNK).min(bytes.len());
                ok(json!({
                    "offset": offset,
                    "size": bytes.len(),
                    "data": STANDARD.encode(&bytes[offset..end]),
                }))
            }
        }
    });
    let output = fixture.home.path().join("result.txt");
    let output = output.to_str().unwrap();
    let result = fixture.run(&["--json", "download", "#link", output]).value;
    assert_eq!(result["success"], true, "{result}");
    assert_eq!(fs::read(output).unwrap(), bytes);
    assert_eq!(
        fs::metadata(output).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(result["data"]["bytes"], bytes.len());
    assert_eq!(
        fixture.commands(),
        [
            "download.begin",
            "download.chunk",
            "download.chunk",
            "download.abort"
        ]
    );
    let count = fixture.calls().len();
    let again = fixture.run(&["--json", "download", "#link", output]).value;
    assert_eq!(again["error"]["code"], "output_exists");
    assert_eq!(fixture.calls().len(), count);
}

#[test]
fn an_unwritable_artifact_path_fails_before_the_capture_is_stopped() {
    let fixture = Broker::new(|_| ok(json!({"extension": "webm", "base64": "YWJj"})));
    let missing = fixture.home.path().join("missing/record.webm");
    let refused = fixture.run(&["--json", "record", "stop", missing.to_str().unwrap()]);
    assert_eq!(refused.value["success"], false, "{}", refused.value);
    assert!(fixture.commands().is_empty());
    let output = fixture.home.path().join("record.webm");
    let saved = fixture.run(&["--json", "record", "stop", output.to_str().unwrap()]);
    assert_eq!(saved.value["data"]["bytes"], 3, "{}", saved.value);
    assert_eq!(fs::read(&output).unwrap(), b"abc");
    assert_eq!(fixture.commands(), ["record.stop"]);
}
