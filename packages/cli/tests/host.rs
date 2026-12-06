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
    sync::mpsc::{Receiver, RecvTimeoutError},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tempfile::TempDir;

const REPLY: Duration = Duration::from_secs(8);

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
    fn stats(&self, profile: &str) -> Value {
        let result = self.request(profile, "host.stats", "guard");
        assert_eq!(result["success"], true, "{result}");
        result["data"].clone()
    }
    /// One of the host's fixed budgets, from host.stats.
    fn limit(&self, profile: &str, name: &str) -> u64 {
        self.stats(profile)["limits"][name].as_u64().unwrap()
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
fn a_duplicate_host_is_refused_closing_stdin_removes_the_socket_and_bound_sessions_fail_closed() {
    let fixture = Fixture::new();
    let (a, b) = (uuid(), uuid());
    let mut ha = Host::started(fixture.path(), &a, &[]);
    let mut hb = Host::started(fixture.path(), &b, &[]);
    let binding = fixture.send(&a, "click", "bound");
    let rpc = ha.next();
    ha.answer(&rpc, "ok");
    assert_eq!(binding.next()["success"], true);

    let mut duplicate = Host::launch(fixture.path(), &a, &[], PROTOCOL);
    assert_eq!(duplicate.next()["error"]["code"], "duplicate_profile");
    clean_exit(duplicate.exited());
    assert_eq!(fixture.stats(&a)["profile"], a.as_str());
    // With a gone, "bound" must not fall back to b.
    ha.close_stdin();
    clean_exit(ha.exited());
    fixture.gone(&a);
    let unbound = fixture
        .cli(&["--session", "bound", "get", "title"])
        .join()
        .unwrap();
    assert_eq!(
        unbound["error"]["code"], "profile_not_connected",
        "{unbound}"
    );
    let mismatch = fixture
        .cli(&["--session", "bound", "--profile", &b, "get", "title"])
        .join()
        .unwrap();
    assert_eq!(mismatch["error"]["code"], "profile_mismatch", "{mismatch}");
    let mut reconnected = Host::started(fixture.path(), &a, &["bound"]);
    let routed = fixture.cli(&["--session", "bound", "get", "title"]);
    let rpc = reconnected.next();
    reconnected.answer(&rpc, "ok");
    assert_eq!(routed.join().unwrap()["success"], true);
    hb.close_stdin();
    clean_exit(hb.exited());
}

#[test]
fn response_slots_stay_charged_through_stalled_client_writes_and_an_excess_result_waits() {
    let fixture = Fixture::new();
    let a = uuid();
    let mut host = Host::started(fixture.path(), &a, &[]);
    let slots = fixture.limit(&a, "responseSlots");
    let big = "x".repeat(4 * 1024 * 1024);
    // Clients that never read: each held 4 MiB result fills its socket buffer.
    let mut stalled = Vec::new();
    for i in 0..slots {
        let mut peer = UnixStream::connect(fixture.socket(&a)).unwrap();
        write_json_line(&mut peer, &packet("get", &format!("slow{i}"))).unwrap();
        stalled.push(peer);
        let rpc = host.next();
        host.answer(&rpc, &big);
        fixture.until(|| fixture.stats(&a)["pending"] == 0);
    }
    assert_eq!(fixture.stats(&a)["responsesHeld"], slots);
    let fifth = fixture.send(&a, "get", "fifth");
    let rpc = host.next();
    host.answer(&rpc, "ok");
    // Negative check: nothing signals the answer was parked, so allow time for a wrong delivery to clear `pending`.
    thread::sleep(Duration::from_millis(30));
    assert_eq!(fixture.stats(&a)["pending"], 1);
    drop(stalled);
    assert_eq!(fifth.next()["success"], true);
    fixture.until(|| fixture.stats(&a)["responsesHeld"] == 0);
}

#[test]
fn an_oversized_result_is_skipped_without_dropping_the_profile() {
    let fixture = Fixture::new();
    let a = uuid();
    let mut host = Host::started(fixture.path(), &a, &[]);
    let waiting = fixture.send(&a, "get", "large");
    let rpc = host.next();
    host.answer(&rpc, &"x".repeat(17 * 1024 * 1024));
    host.answer(&rpc, "ok");
    assert_eq!(waiting.next()["data"]["value"], "ok");
}

#[test]
fn an_incomplete_request_expires_rather_than_occupying_admission_forever() {
    let fixture = Fixture::new();
    let a = uuid();
    let _host = Host::started(fixture.path(), &a, &[]);
    // The host's own budget sets this test's length.
    let expiry = Duration::from_millis(
        fixture
            .limit(&a, "partialFrameMs")
            .min(fixture.limit(&a, "handshakeMs")),
    );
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
fn a_connection_flood_stays_at_three_host_threads_and_sigterm_still_removes_the_socket() {
    let fixture = Fixture::new();
    let a = uuid();
    let mut host = Host::started(fixture.path(), &a, &[]);
    let connections = fixture.limit(&a, "connections");
    // Only the stats request's own connection is left before the flood starts.
    fixture.until(|| fixture.stats(&a)["connections"] == 1);
    // Accepts are in order on one thread: a probe served after all but one of the flood proves them admitted;
    // its freed slot then takes the last flood connection, so the next must be refused.
    let mut flood: Vec<Lines> = (1..connections).map(|_| fixture.open(&a)).collect();
    let probe = fixture.send(&a, "host.stats", "guard");
    assert_eq!(probe.next()["data"]["connections"], connections);
    probe.closed();
    flood.push(fixture.open(&a));
    let mut rejected = fixture.open(&a);
    // A host at capacity may answer host_busy or close first; closing first can fail the write.
    match write_json_line(&mut rejected.stream, &packet("host.stats", "guard")) {
        Err(error) => assert_eq!(error.kind(), io::ErrorKind::BrokenPipe, "{error}"),
        Ok(()) => match rejected.try_next() {
            Ok(reply) => assert_eq!(reply["error"]["code"], "host_busy", "{reply}"),
            Err(why) => assert_eq!(why, "Peer closed before reply"),
        },
    }
    drop(rejected);
    // The event loop, the stdin reader and the stdout writer: fixed, not per connection.
    let usage = process_info(host.child.id());
    assert_eq!(usage.threads, 3, "{usage:?}");
    host.signal(Signal::TERM);
    clean_exit(host.exited());
    fixture.gone(&a);
    drop(flood);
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

#[test]
fn eight_concurrent_hosts_after_a_sigkill_replace_the_stale_socket_with_exactly_one_owner() {
    let fixture = Fixture::new();
    let a = uuid();
    let mut killed = Host::started(fixture.path(), &a, &[]);
    killed.signal(Signal::KILL);
    let status = killed.exited();
    assert_eq!((status.code(), status.signal()), (None, Some(9)));
    assert!(fixture.socket(&a).exists(), "SIGKILL leaves the socket");
    let racers: Vec<Host> = (0..8)
        .map(|_| Host::launch(fixture.path(), &a, &[], PROTOCOL))
        .collect();
    let frames: Vec<Value> = racers.iter().map(Host::next).collect();
    let mut owners: Vec<Host> = Vec::new();
    for (racer, frame) in racers.into_iter().zip(&frames) {
        if frame["type"] == "ready" {
            owners.push(racer);
        } else {
            assert_eq!(frame["error"]["code"], "duplicate_profile", "{frame}");
        }
    }
    assert_eq!(owners.len(), 1, "{frames:?}");
    assert_eq!(fixture.stats(&a)["pid"], owners[0].child.id());
    owners[0].close_stdin();
    clean_exit(owners[0].exited());
    fixture.gone(&a);
}
