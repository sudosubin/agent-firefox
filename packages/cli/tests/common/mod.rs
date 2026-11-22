//! Shared test helpers: run the built CLI and fake the native host (socket) or Firefox (stdio).
#![allow(dead_code)] // each test crate uses a different subset
use serde_json::{Value, json};
use std::{
    ffi::OsStr,
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::{
        fs::{DirBuilderExt, PermissionsExt},
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

pub const BINARY: &str = env!("CARGO_BIN_EXE_agent-firefox");
/// The profile a fake native host serves in CLI-only tests.
pub const FIXTURE_PROFILE: &str = "00000000-0000-4000-8000-00000000f1f0";
/// The largest native/socket message the tests accept (the host's limit is lower).
const MAX_FRAME: usize = 16 * 1024 * 1024;

pub fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// A private (0700) temporary directory, removed on drop.
pub fn temp_dir() -> TempDir {
    private_temp("af-unit-").tempdir().unwrap()
}
fn private_temp(prefix: &str) -> tempfile::Builder<'_, '_> {
    let mut builder = tempfile::Builder::new();
    builder
        .prefix(prefix)
        .permissions(fs::Permissions::from_mode(0o700));
    builder
}

/// Socket directories' parent: macOS's /var/folders/…/T/ leaves too little of sun_path's 104 bytes.
pub const SOCKET_ROOT: &str = "/tmp";

/// A private (0700) directory under [`SOCKET_ROOT`], short enough for socket paths.
pub fn socket_temp_dir() -> TempDir {
    private_temp("af-").tempdir_in(SOCKET_ROOT).unwrap()
}

/// Where a profile's native host listens. Mirrors `ipc::profile_socket`; keep them in sync.
pub fn host_socket(home: &Path, profile: &str) -> PathBuf {
    let key: String = profile.chars().filter(|c| *c != '-').take(12).collect();
    home.join("hosts")
        .join(format!("{}.sock", key.to_ascii_lowercase()))
}

pub fn private_dir(path: &Path) {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
        .unwrap();
}

/// The CLI with ARGS, minus any ambient profile/session choice.
pub fn cli<I, S>(args: I) -> Command
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    command(BINARY, args)
}

/// EXECUTABLE (a CLI) with ARGS, minus any ambient profile/session choice.
pub fn command<I, S>(executable: impl AsRef<OsStr>, args: I) -> Command
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut command = Command::new(executable);
    command
        .args(args)
        .env("AGENT_FIREFOX_PROFILE", "")
        .env("AGENT_FIREFOX_SESSION", "");
    command
}

#[derive(Debug)]
pub struct Output {
    pub status: i32,
    pub stdout: String,
    pub stderr: String,
    /// stdout parsed as JSON, or null when it is not JSON.
    pub value: Value,
}

/// Runs COMMAND with no stdin; a nonzero exit is a result, a timeout, signal or spawn failure panics.
pub fn run(command: &mut Command, timeout: Duration) -> Output {
    let deadline = Instant::now() + timeout;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap_or_else(|e| panic!("spawn {command:?}: {e}"));
    // Pipes drain on threads and report over channels, so a descendant holding a pipe cannot hang the test.
    let drain = |stream: Box<dyn Read + Send>| {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = BufReader::new(stream).read_to_end(&mut bytes);
            let _ = sender.send(String::from_utf8_lossy(&bytes).into_owned());
        });
        receiver
    };
    let stdout = drain(Box::new(child.stdout.take().unwrap()));
    let stderr = drain(Box::new(child.stderr.take().unwrap()));
    let status = wait(&mut child, timeout)
        .unwrap_or_else(|| panic!("{command:?} timed out after {timeout:?}"));
    let collect = |receiver: Receiver<String>, name: &str| {
        // Output still open once the child exited is a leaked descendant; allow a short grace.
        let left = deadline.saturating_duration_since(Instant::now()) + Duration::from_secs(1);
        receiver
            .recv_timeout(left)
            .unwrap_or_else(|_| panic!("{command:?}: {name} stayed open after exit"))
    };
    let (stdout, stderr) = (collect(stdout, "stdout"), collect(stderr, "stderr"));
    let status = status
        .code()
        .unwrap_or_else(|| panic!("{command:?} was killed: {status:?}\n{stderr}"));
    let value = serde_json::from_str(&stdout).unwrap_or(Value::Null);
    Output {
        status,
        stdout,
        stderr,
        value,
    }
}

/// Calls CHECK until it yields a value or TIMEOUT passes, backing off from 1 ms to 16 ms.
pub fn poll<T>(timeout: Duration, mut check: impl FnMut() -> Option<T>) -> Option<T> {
    let deadline = Instant::now() + timeout;
    let mut pause = Duration::from_millis(1);
    loop {
        if let Some(value) = check() {
            return Some(value);
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return None;
        }
        thread::sleep(pause.min(left));
        pause = (pause * 2).min(Duration::from_millis(16));
    }
}

/// Waits up to TIMEOUT for CHILD; on timeout kills it and returns None.
pub fn wait(child: &mut Child, timeout: Duration) -> Option<std::process::ExitStatus> {
    let status = poll(timeout, || child.try_wait().unwrap());
    if status.is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
    status
}

/// A child process killed and reaped when dropped, so a failing assertion never leaks it.
pub struct ChildGuard(pub Child);
impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Runs the CLI with its runtime in HOME, with the default 20-second limit.
pub fn run_cli<I, S>(args: I, home: &Path) -> Output
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    run(
        cli(args).env("AGENT_FIREFOX_HOME", home),
        Duration::from_secs(20),
    )
}

/// Reads one newline-delimited JSON value; None at end of stream.
pub fn read_json_line(reader: &mut impl BufRead) -> io::Result<Option<Value>> {
    let mut line = String::new();
    if reader
        .by_ref()
        .take(MAX_FRAME as u64)
        .read_line(&mut line)?
        == 0
    {
        return Ok(None);
    }
    if !line.ends_with('\n') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Oversized or unterminated newline-JSON message",
        ));
    }
    Ok(Some(serde_json::from_str(&line)?))
}

/// Writes VALUE as one line of newline-delimited JSON.
pub fn write_json_line(writer: &mut impl Write, value: &Value) -> io::Result<()> {
    writer.write_all(format!("{value}\n").as_bytes())
}

/// Each value of a newline-delimited JSON stream, read on a thread; the channel disconnects at its end.
pub fn json_lines(stream: impl Read + Send + 'static) -> Receiver<Value> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || forward(BufReader::new(stream), read_json_line, &sender));
    receiver
}

/// Forwards each value until the stream ends or the receiver hangs up; a malformed message ends it, reported.
fn forward<R>(
    mut reader: R,
    read: impl Fn(&mut R) -> io::Result<Option<Value>>,
    sender: &mpsc::Sender<Value>,
) {
    loop {
        match read(&mut reader) {
            Ok(Some(value)) => {
                if sender.send(value).is_err() {
                    return;
                }
            }
            Ok(None) => return,
            // A reset or a shutdown by our own side is just the end of the stream.
            Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                eprintln!("Malformed message from peer: {e}");
                return;
            }
            Err(_) => return,
        }
    }
}

/// A native messaging frame: a little-endian u32 length, then JSON.
pub fn native_frame(value: &Value) -> Vec<u8> {
    let data = value.to_string().into_bytes();
    let mut frame = u32::try_from(data.len()).unwrap().to_le_bytes().to_vec();
    frame.extend(data);
    frame
}

/// Reads one native messaging frame; None at end of stream.
pub fn read_native_frame(reader: &mut impl Read) -> io::Result<Option<Value>> {
    let mut header = [0; 4];
    match reader.read_exact(&mut header) {
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        result => result?,
    }
    let length = u32::from_le_bytes(header) as usize;
    if length == 0 || length > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid native frame",
        ));
    }
    let mut data = vec![0; length];
    reader.read_exact(&mut data)?;
    Ok(Some(serde_json::from_slice(&data)?))
}

/// Each native messaging frame of STREAM (a native host's stdout), read on a thread.
pub fn native_frames(stream: impl Read + Send + 'static) -> Receiver<Value> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || forward(BufReader::new(stream), read_native_frame, &sender));
    receiver
}

/// The next value from RECEIVER, panicking after TIMEOUT or when the peer has closed.
pub fn next(receiver: &Receiver<Value>, timeout: Duration, what: &str) -> Value {
    match receiver.recv_timeout(timeout) {
        Ok(value) => value,
        Err(RecvTimeoutError::Timeout) => panic!("Timed out waiting for {what}"),
        Err(RecvTimeoutError::Disconnected) => panic!("Peer closed before {what}"),
    }
}

/// A JSON-RPC client for `agent-firefox mcp` over stdio. Dropping it ends the server.
pub struct Mcp {
    child: Child,
    stdin: Option<ChildStdin>,
    replies: Receiver<Value>,
    id: u64,
    timeout: Duration,
}
impl Mcp {
    /// `mcp ARGS` with its runtime in HOME.
    pub fn spawn(args: &[&str], home: &Path) -> Self {
        let mut child = cli(["mcp"].iter().chain(args))
            .env("AGENT_FIREFOX_HOME", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let replies = json_lines(child.stdout.take().unwrap());
        Self {
            stdin: child.stdin.take(),
            child,
            replies,
            id: 0,
            timeout: Duration::from_secs(10),
        }
    }
    fn write(&mut self, mut message: Value) {
        message["jsonrpc"] = json!("2.0");
        write_json_line(self.stdin.as_mut().unwrap(), &message).unwrap();
    }
    /// Sends a request and returns its whole response (result or error).
    pub fn request(&mut self, method: &str, params: Option<Value>) -> Value {
        self.id += 1;
        let id = self.id;
        let mut message = json!({"id": id, "method": method});
        if let Some(params) = params {
            message["params"] = params;
        }
        self.write(message);
        let deadline = Instant::now() + self.timeout;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let reply = next(&self.replies, left, &format!("mcp {method}"));
            if reply["id"] == id {
                return reply;
            }
        }
    }
    pub fn notify(&mut self, method: &str, params: Option<Value>) {
        let mut message = json!({"method": method});
        if let Some(params) = params {
            message["params"] = params;
        }
        self.write(message);
    }
}
impl Drop for Mcp {
    fn drop(&mut self) {
        drop(self.stdin.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

type Handler = dyn Fn(&Value) -> Option<Value> + Send + Sync;

/// A fake native host: records one JSON-line request per connection, answers with the handler's reply or closes on None.
pub struct HostSocket {
    address: PathBuf,
    packets: Arc<Mutex<Vec<Value>>>,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}
impl HostSocket {
    pub fn listen(
        address: PathBuf,
        handler: impl Fn(&Value) -> Option<Value> + Send + Sync + 'static,
    ) -> Self {
        let listener = UnixListener::bind(&address).unwrap();
        fs::set_permissions(&address, fs::Permissions::from_mode(0o600)).unwrap();
        let (packets, stop) = (Arc::default(), Arc::new(AtomicBool::new(false)));
        let handler: Arc<Handler> = Arc::new(handler);
        let thread = thread::spawn({
            let (packets, stop): (Arc<Mutex<Vec<Value>>>, _) = (Arc::clone(&packets), stop.clone());
            move || {
                for stream in listener.incoming() {
                    if stop.load(Ordering::SeqCst) {
                        break;
                    }
                    let Ok(stream) = stream else { continue };
                    let (packets, handler) = (packets.clone(), handler.clone());
                    thread::spawn(move || serve(stream, &packets, &*handler));
                }
            }
        });
        Self {
            address,
            packets,
            stop,
            thread: Some(thread),
        }
    }
    pub fn packets(&self) -> Vec<Value> {
        self.packets.lock().unwrap().clone()
    }
    /// The `command` of every request received so far.
    pub fn commands(&self) -> Vec<String> {
        self.packets()
            .iter()
            .map(|packet| packet["command"].as_str().unwrap_or_default().to_owned())
            .collect()
    }
}
fn serve(stream: UnixStream, packets: &Mutex<Vec<Value>>, handler: &Handler) {
    // A client that connects and stalls must not pin this thread past the test.
    let budget = Some(Duration::from_secs(20));
    let _ = stream.set_read_timeout(budget);
    let _ = stream.set_write_timeout(budget);
    let mut reader = BufReader::new(&stream);
    let Ok(Some(packet)) = read_json_line(&mut reader) else {
        return;
    };
    packets.lock().unwrap().push(packet.clone());
    if let Some(reply) = handler(&packet) {
        let _ = write_json_line(&mut &stream, &reply);
    }
    // Dropping the stream closes it, as the real host does after its one reply.
}
impl Drop for HostSocket {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wake the accept loop to see the stop flag; if that fails, leave it detached rather than hang on join.
        let woke = UnixStream::connect(&self.address).is_ok();
        if let Some(thread) = self.thread.take()
            && woke
        {
            let _ = thread.join();
        }
        let _ = fs::remove_file(&self.address);
    }
}

/// A fake host for [`FIXTURE_PROFILE`] with its own runtime home; answers discovery itself, all else with `reply`.
pub struct Broker {
    // Declared first so the socket closes before its directory is removed.
    socket: HostSocket,
    pub home: TempDir,
}
impl Broker {
    pub fn new(reply: impl Fn(&Value) -> Value + Send + Sync + 'static) -> Self {
        let home = socket_temp_dir();
        private_dir(&home.path().join("hosts"));
        let socket = HostSocket::listen(host_socket(home.path(), FIXTURE_PROFILE), move |packet| {
            // Profile discovery is how the CLI finds this host; it is not a command.
            Some(if packet["command"] == "profiles" {
                json!({"success": true, "data": {"profiles": [{
                    "id": FIXTURE_PROFILE, "name": "Fixture",
                    "version": agent_firefox::protocol::VERSION, "origin": "fixture://",
                }]}})
            } else {
                reply(packet)
            })
        });
        Self { socket, home }
    }
    pub fn run(&self, args: &[&str]) -> Output {
        run_cli(args, self.home.path())
    }
    /// Commands received, discovery excluded; every packet sent must be a client packet.
    pub fn calls(&self) -> Vec<Value> {
        let packets = self.socket.packets();
        for packet in &packets {
            assert_eq!(packet["role"], "client", "{packet}");
        }
        packets
            .into_iter()
            .filter(|packet| packet["command"] != "profiles")
            .collect()
    }
    pub fn commands(&self) -> Vec<String> {
        self.calls()
            .iter()
            .map(|call| call["command"].as_str().unwrap().to_owned())
            .collect()
    }
}

/// Threads and resident memory of a process.
#[derive(Debug)]
pub struct Usage {
    pub threads: u64,
    pub rss_bytes: u64,
}

/// Reads PID's thread count and resident size (proc_pidinfo on macOS, /proc on Linux).
#[cfg(target_os = "macos")]
pub fn process_info(pid: u32) -> Usage {
    // struct proc_taskinfo from <sys/proc_info.h>, field for field (96 bytes, no padding).
    #[repr(C)]
    #[derive(Default)]
    struct TaskInfo {
        virtual_size: u64,
        resident_size: u64,
        total_user: u64,
        total_system: u64,
        threads_user: u64,
        threads_system: u64,
        policy: i32,
        faults: i32,
        pageins: i32,
        cow_faults: i32,
        messages_sent: i32,
        messages_received: i32,
        syscalls_mach: i32,
        syscalls_unix: i32,
        csw: i32,
        threadnum: i32,
        numrunning: i32,
        priority: i32,
    }
    const _: () = assert!(std::mem::size_of::<TaskInfo>() == 96);
    const PROC_PIDTASKINFO: i32 = 4;
    #[link(name = "proc")]
    unsafe extern "C" {
        fn proc_pidinfo(
            pid: i32,
            flavor: i32,
            arg: u64,
            buffer: *mut std::ffi::c_void,
            size: i32,
        ) -> i32;
    }
    let mut task = TaskInfo::default();
    let size = std::mem::size_of::<TaskInfo>() as i32;
    let pid = i32::try_from(pid).expect("pid fits pid_t");
    // SAFETY: the buffer is a live, writable, exclusively borrowed proc_taskinfo of `size`
    // bytes; the kernel writes at most `size` bytes and returns how many it wrote.
    let read = unsafe { proc_pidinfo(pid, PROC_PIDTASKINFO, 0, (&raw mut task).cast(), size) };
    // 0 with errno on failure; a short count would leave fields unwritten.
    assert_eq!(read, size, "proc_pidinfo: {}", io::Error::last_os_error());
    Usage {
        threads: u64::try_from(task.threadnum).expect("non-negative thread count"),
        rss_bytes: task.resident_size,
    }
}
#[cfg(target_os = "linux")]
pub fn process_info(pid: u32) -> Usage {
    let status = fs::read_to_string(format!("/proc/{pid}/status")).unwrap();
    let field = |name: &str| -> u64 {
        status
            .lines()
            .find_map(|line| line.strip_prefix(name))
            .and_then(|rest| rest.split_whitespace().next())
            .and_then(|n| n.parse().ok())
            .unwrap_or_else(|| panic!("{name} missing from /proc/{pid}/status"))
    };
    Usage {
        threads: field("Threads:"),
        rss_bytes: field("VmRSS:") * 1024,
    }
}
