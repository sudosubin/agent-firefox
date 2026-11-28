//! The release binary runs standalone, stripped and linked to system libraries only (`pnpm test:release`).
mod common;

use agent_firefox::protocol::{PROTOCOL, VERSION};
use common::*;
use serde_json::{Value, json};
use std::{
    ffi::OsStr,
    fs, io,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

/// The references the skill ships, in the order `--full` joins them.
const REFERENCES: [&str; 4] = ["input", "tabs", "data", "more"];

fn skill(name: &str) -> String {
    fs::read_to_string(root().join("packages/cli/skill").join(name)).unwrap()
}

/// Runs a system program and returns its stdout; fails on a nonzero exit or after 30 seconds.
fn tool(program: &str, args: &[&OsStr]) -> String {
    let output = common::run(Command::new(program).args(args), Duration::from_secs(30));
    assert_eq!(output.status, 0, "{program} {args:?}: {}", output.stderr);
    output.stdout
}

/// No local symbols or debug info; on macOS, only system libraries and a valid signature.
fn assert_stripped(binary: &Path) {
    let path = binary.as_os_str();
    if cfg!(target_os = "macos") {
        let libraries = tool("/usr/bin/otool", &["-L".as_ref(), path]);
        assert!(
            !libraries
                .lines()
                .skip(1)
                .any(|line| line.contains("/nix/store/")),
            "{libraries}"
        );
        tool(
            "/usr/bin/codesign",
            &["--verify".as_ref(), "--strict".as_ref(), path],
        );
        let commands = tool("/usr/bin/otool", &["-l".as_ref(), path]);
        let locals: Vec<&str> = commands
            .lines()
            .filter_map(|line| line.trim().strip_prefix("nlocalsym"))
            .map(str::trim)
            .collect();
        assert!(
            !locals.is_empty() && locals.iter().all(|n| *n == "0"),
            "Published Mach-O must not retain local symbols: nlocalsym {locals:?}"
        );
    } else if cfg!(target_os = "linux") {
        let sections = tool("readelf", &["--sections".as_ref(), "--wide".as_ref(), path]);
        let names: Vec<&str> = sections.split_whitespace().collect();
        assert!(
            !names.contains(&".symtab"),
            "Published ELF must not retain a static symbol table"
        );
        assert!(
            !names.contains(&".debug_info"),
            "Published ELF must not retain debug info"
        );
    }
}

/// Whether SKILL.md's reference table has a row for NAME (`| \`NAME\` |`).
fn listed(skill: &str, name: &str) -> bool {
    skill.lines().any(|line| {
        line.strip_prefix('|')
            .map(str::trim_start)
            .and_then(|rest| rest.strip_prefix(&format!("`{name}`")))
            .is_some_and(|rest| rest.trim_start().starts_with('|'))
    })
}

#[test]
#[ignore = "release artifact: run with cargo test --release --test release -- --ignored"]
fn the_copied_executable_runs_cli_skill_and_native_host_without_node_or_sources() {
    if cfg!(debug_assertions) {
        panic!("Test the release artifact: cargo test --release --test release -- --ignored");
    }
    // The runtime home below holds the host socket, so it needs a short path.
    let directory = socket_temp_dir();
    let directory = directory.path();
    // Away from the repository.
    let binary = directory.join("agent-firefox");
    fs::copy(BINARY, &binary).unwrap();
    fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
    let no_node = directory.join("no-node");
    let runtime = directory.join("runtime");
    let environment = |command: &mut Command| {
        command
            .env("PATH", &no_node)
            .env("AGENT_FIREFOX_HOME", &runtime)
            .current_dir(directory);
    };
    let run = |args: &[&str]| -> String {
        let mut command = command(&binary, args);
        environment(&mut command);
        let output = common::run(&mut command, Duration::from_secs(10));
        assert_eq!(output.status, 0, "{args:?}: {}", output.stderr);
        output.stdout
    };
    let json = |args: &[&str]| -> Value { serde_json::from_str(&run(args)).unwrap() };

    let mut node = Command::new("node");
    node.arg("--version");
    environment(&mut node);
    assert_eq!(
        node.output().unwrap_err().kind(),
        io::ErrorKind::NotFound,
        "node must not be reachable"
    );
    assert_eq!(run(&["--version"]).trim(), VERSION);
    assert_stripped(&binary);
    assert!(run(&["--help"]).contains("Agent-created tabs are collected"));

    let main = skill("SKILL.md");
    assert_eq!(run(&["skills", "get", "core"]), main);
    let full = json(&["skills", "get", "core", "--full", "--json"]);
    assert_eq!(full["data"]["references"], json!(REFERENCES));
    let joined: Vec<String> = std::iter::once(main.clone())
        .chain(REFERENCES.map(|name| skill(&format!("references/{name}.md"))))
        .collect();
    assert_eq!(full["data"]["skill"], joined.join("\n"));
    let tabs = json(&["skills", "get", "core", "--ref", "tabs", "--json"]);
    assert_eq!(tabs["data"]["skill"], skill("references/tabs.md"));
    for name in REFERENCES {
        assert!(listed(&main, name), "SKILL.md does not list {name}");
    }
    let mut files: Vec<String> = fs::read_dir(root().join("packages/cli/skill/references"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    files.sort();
    let mut expected = REFERENCES.map(|name| format!("{name}.md"));
    expected.sort();
    assert_eq!(files, expected);

    assert_eq!(json(&["profiles", "--json"])["data"]["profiles"], json!([]));
    let manifests = directory.join("manifests");
    let installed = json(&[
        "install",
        "--manifest-dir",
        manifests.to_str().unwrap(),
        "--host-name",
        "af_native_test",
        "--json",
    ]);
    let wrapper_path = installed["data"]["wrapper"].as_str().unwrap();
    let wrapper = fs::read_to_string(wrapper_path).unwrap();
    assert!(wrapper.contains(binary.to_str().unwrap()), "{wrapper}");
    assert!(wrapper.contains("--internal-native"), "{wrapper}");
    assert!(!wrapper.contains(".mjs"), "{wrapper}");

    let mut host = Command::new(wrapper_path);
    environment(&mut host);
    // Killed and reaped even when an assertion below fails.
    let mut host = ChildGuard(
        host.env("AGENT_FIREFOX_PROFILE", "")
            .env("AGENT_FIREFOX_SESSION", "")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let frames = native_frames(host.0.stdout.take().unwrap());
    let mut stdin = host.0.stdin.take().unwrap();
    stdin
        .write_all(&native_frame(&json!({
            "type": "hello",
            "protocol": PROTOCOL,
            "profile": {
                "id": uuid::Uuid::new_v4().to_string(),
                "name": "Native test",
                "origin": "moz-extension://native-test/",
                "version": VERSION,
            },
            "sessions": [],
        })))
        .unwrap();
    let ready = next(&frames, Duration::from_secs(5), "the native host handshake");
    assert_eq!(ready, json!({"type": "ready", "protocol": PROTOCOL}));
    let connected = json(&["profiles", "--json"]);
    assert_eq!(connected["data"]["profiles"].as_array().unwrap().len(), 1);
    drop(stdin);
    let status = wait(&mut host.0, Duration::from_secs(5)).expect("native host did not exit");
    assert!(status.success(), "{status:?}");
    assert_eq!(json(&["profiles", "--json"])["data"]["profiles"], json!([]));
}
