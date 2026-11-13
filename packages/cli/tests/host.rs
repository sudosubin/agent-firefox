//! Native host safety and resource checks; each test plays Firefox (stdio) and the CLI (socket).
mod common;

use agent_firefox::protocol::{PROTOCOL, VERSION};
use common::*;
use rustix::process::{Pid, Signal, kill_process};
use serde_json::{Value, json};
use std::{
    fs, io,
    io::Write,
    net::Shutdown,
    os::unix::{fs::PermissionsExt, net::UnixStream, process::ExitStatusExt},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ExitStatus, Stdio},
    sync::{
        OnceLock,
        mpsc::{Receiver, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tempfile::TempDir;

const REPLY: Duration = Duration::from_secs(8);

/// The host's fixed budgets (`--internal-host-limits`), read once per test binary.
fn limits() -> &'static Value {
    static LIMITS: OnceLock<Value> = OnceLock::new();
    LIMITS.get_or_init(|| {
        let output = run(
            &mut cli(["--internal-host-limits"]),
            Duration::from_secs(10),
        );
        serde_json::from_str(&output.stdout).unwrap()
    })
}
/// A limit in milliseconds, as a duration.
fn budget(name: &str) -> Duration {
    Duration::from_millis(limits()[name].as_u64().unwrap())
}

fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// The extension side of one native host process.
struct Host {
    profile: String,
    child: Child,
    stdin: Option<ChildStdin>,
    frames: Receiver<Value>,
}
impl Host {
    fn launch(home: &Path, profile: &str, sessions: &[&str], protocol: u64) -> Self {
        let mut child = cli(["--internal-native"])
            .env("AGENT_FIREFOX_HOME", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let frames = native_frames(child.stdout.take().unwrap());
        let mut host = Self {
            profile: profile.to_owned(),
            stdin: child.stdin.take(),
            child,
            frames,
        };
        host.send(&json!({
            "type": "hello",
            "protocol": protocol,
            "profile": {"id": profile, "name": "Host fixture", "version": VERSION, "origin": "fixture://owned"},
            "sessions": sessions,
        }));
        host
    }
    /// A host that completed its handshake.
    fn started(home: &Path, profile: &str, sessions: &[&str]) -> Self {
        let host = Self::launch(home, profile, sessions, PROTOCOL);
        assert_eq!(host.next(), json!({"type": "ready", "protocol": PROTOCOL}));
        host
    }
    fn send(&mut self, value: &Value) {
        // A host that already exited has closed its stdin; the caller checks the exit.
        let _ = self.stdin.as_mut().unwrap().write_all(&native_frame(value));
    }
    fn next(&self) -> Value {
        next(&self.frames, REPLY, "a host frame")
    }
    /// Answers RPC successfully with PAYLOAD.
    fn answer(&mut self, rpc: &Value, payload: &str) {
        self.send(&json!({
            "type": "result", "id": rpc["id"],
            "response": {"success": true, "data": {"value": payload}},
        }));
    }
    /// Firefox closing the native port.
    fn close_stdin(&mut self) {
        drop(self.stdin.take());
    }
    fn signal(&self, signal: Signal) {
        kill_process(Pid::from_raw(self.child.id() as i32).unwrap(), signal).unwrap();
    }
    fn exited(&mut self) -> ExitStatus {
        wait(&mut self.child, Duration::from_secs(5)).expect("Owned host did not exit")
    }
}
impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn clean_exit(status: ExitStatus) {
    assert_eq!((status.code(), status.signal()), (Some(0), None));
}

/// A newline-JSON CLI connection to one host.
struct Lines {
    stream: UnixStream,
    replies: Receiver<Value>,
}
impl Lines {
    fn open(home: &Path, profile: &str) -> Self {
        let stream = UnixStream::connect(host_socket(home, profile)).unwrap();
        let replies = json_lines(stream.try_clone().unwrap());
        Self { stream, replies }
    }
    fn send(&mut self, value: &Value) {
        write_json_line(&mut self.stream, value).unwrap();
    }
    /// The next reply within TIMEOUT, or why there is none.
    fn try_next_within(&self, timeout: Duration) -> Result<Value, &'static str> {
        match self.replies.recv_timeout(timeout) {
            Ok(value) => Ok(value),
            Err(RecvTimeoutError::Timeout) => Err("Timed out waiting for a reply"),
            Err(RecvTimeoutError::Disconnected) => Err("Peer closed before reply"),
        }
    }
    fn try_next(&self) -> Result<Value, &'static str> {
        self.try_next_within(REPLY)
    }
    fn next(&self) -> Value {
        self.try_next().unwrap()
    }
    /// Waits for the host to close this connection (after its one reply).
    fn closed(&self) {
        assert_eq!(self.try_next(), Err("Peer closed before reply"));
    }
}
impl Drop for Lines {
    fn drop(&mut self) {
        // The reader thread holds a clone; shutting down closes the connection for both.
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

fn packet(command: &str, session: &str) -> Value {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    json!({
        "role": "client", "protocol": PROTOCOL, "command": command,
        "args": {"field": "title"}, "session": session, "timeout": 100,
        "deadline": now.as_millis() as u64 + 10_000,
    })
}

/// One runtime home with its hosts.
struct Fixture {
    home: TempDir,
}
impl Fixture {
    fn new() -> Self {
        Self {
            home: socket_temp_dir(),
        }
    }
    fn path(&self) -> &Path {
        self.home.path()
    }
    fn socket(&self, profile: &str) -> PathBuf {
        host_socket(self.path(), profile)
    }
    fn open(&self, profile: &str) -> Lines {
        Lines::open(self.path(), profile)
    }
    fn send(&self, profile: &str, command: &str, session: &str) -> Lines {
        let mut lines = self.open(profile);
        lines.send(&packet(command, session));
        lines
    }
    fn request(&self, profile: &str, command: &str, session: &str) -> Value {
        self.send(profile, command, session).next()
    }
    /// Waits up to five seconds for PREDICATE.
    fn until(&self, mut predicate: impl FnMut() -> bool) {
        poll(Duration::from_secs(5), || predicate().then_some(()))
            .expect("Fixture condition did not settle");
    }
    fn gone(&self, profile: &str) {
        let error = fs::symlink_metadata(self.socket(profile)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::NotFound);
    }
    /// The real CLI with its runtime here, on a thread so a host can answer meanwhile.
    fn cli(&self, args: &[&str]) -> thread::JoinHandle<Value> {
        let mut command = cli(["--json"].iter().chain(args));
        command.env("AGENT_FIREFOX_HOME", self.path());
        thread::spawn(move || run(&mut command, Duration::from_secs(10)).value)
    }
}

#[test]
fn hello_gets_a_private_per_profile_socket_and_an_old_protocol_gets_none() {
    let fixture = Fixture::new();
    let mut old = Host::launch(fixture.path(), &uuid(), &[], PROTOCOL - 1);
    assert_eq!(old.next()["error"]["code"], "protocol_mismatch");
    clean_exit(old.exited());
    fixture.gone(&old.profile);
    let a = uuid();
    let _host = Host::started(fixture.path(), &a, &[]);
    let mode = fs::metadata(fixture.socket(&a))
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(mode, 0o600);
}

#[test]
fn an_incomplete_request_expires_rather_than_occupying_admission_forever() {
    let fixture = Fixture::new();
    let a = uuid();
    let _host = Host::started(fixture.path(), &a, &[]);
    // The host's own budget sets this test's length.
    let expiry = budget("partialFrameMs").min(budget("handshakeMs"));
    let started = Instant::now();
    let mut partial = fixture.open(&a);
    partial.stream.write_all(b"{").unwrap();
    let reply = partial.try_next_within(expiry + REPLY).unwrap();
    let code = reply["error"]["code"].clone();
    assert!(
        code == "frame_timeout" || code == "handshake_timeout",
        "{code}"
    );
    // It expired on the budget, not early on some other error path.
    let elapsed = started.elapsed();
    assert!(elapsed + Duration::from_millis(50) >= expiry, "{elapsed:?}");
}

#[test]
fn sigint_uses_the_same_graceful_cleanup_path() {
    let fixture = Fixture::new();
    let a = uuid();
    let mut host = Host::started(fixture.path(), &a, &[]);
    host.signal(Signal::INT);
    clean_exit(host.exited());
    fixture.gone(&a);
}

