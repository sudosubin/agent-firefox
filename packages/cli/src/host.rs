//! Native host, one per profile: native frames with the extension on stdio, JSON lines with CLIs on `hosts/<key>.sock`.
mod lease;
mod limits;
mod router;
mod transport;

use crate::{commands::spec::name, native, protocol::*};
use lease::Lease;
use limits::Limits;
use router::{Dispatch, Files, Router};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    io::{self, Write},
    rc::Rc,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, BufReader},
    net::{UnixListener, UnixStream},
    runtime::{Builder, Handle},
    signal::unix::{SignalKind, signal},
    sync::{Semaphore, mpsc, oneshot},
    task::{JoinSet, LocalSet},
    time::{Instant, sleep, timeout_at},
};
use transport::{Frame, Reply};

struct Context {
    router: RefCell<Router>,
    connections: Arc<Semaphore>,
    responses: Arc<Semaphore>,
    limits: Limits,
}
pub fn limits() -> Value {
    Limits::default().json()
}
/// Before the runtime exists: a refused handshake is one native frame, then exit.
fn refuse(error: &Error) -> Result<()> {
    let mut stdout = io::stdout().lock();
    stdout.write_all(&native::frame(&error.response())?)?;
    stdout.flush()?;
    Ok(())
}

async fn json_reply(stream: &mut UnixStream, value: &Value, limits: Limits) -> Result<()> {
    transport::write(
        stream,
        &transport::encode(value, MAX_MESSAGE)?,
        limits.write_ms,
    )
    .await
}
async fn wait(
    reader: &mut BufReader<UnixStream>,
    receiver: &mut oneshot::Receiver<Reply>,
    milliseconds: u64,
) -> Result<Option<Reply>> {
    let mut extra = [0u8; 1];
    tokio::select! {
        response=receiver=>response.map(Some).map_err(|_|Error::unknown("profile_disconnected","The extension disconnected; no fallback")),
        _=sleep(Duration::from_millis(milliseconds))=>Err(Error::unknown("command_timeout","Outcome unknown; the session stays busy until the real result")),
        // Cancel only the caller's wait, never its dispatched browser operation.
        _=reader.read(&mut extra)=>Ok(None),
    }
}
async fn client(reader: &mut BufReader<UnixStream>, context: &Rc<Context>) -> Result<()> {
    let deadline = Instant::now() + Duration::from_millis(context.limits.handshake_ms);
    let line = timeout_at(
        deadline,
        transport::read_frame(reader, MAX_REQUEST, context.limits.frame_ms),
    )
    .await
    .map_err(|_| Error::new("handshake_timeout", "Request did not finish"))??;
    let request: dto::Request = serde_json::from_slice(&line)
        .map_err(|e| Error::new("invalid_request", format!("Malformed request: {e}")))?;
    if request.protocol.0 == PROTOCOL && request.command == name::HOST_STATS {
        let value = success(context.stats());
        return json_reply(reader.get_mut(), &value, context.limits).await;
    }
    let dispatch = context.router.borrow_mut().prepare(request)?;
    match dispatch {
        Dispatch::Immediate(value) => json_reply(reader.get_mut(), &value, context.limits).await,
        Dispatch::Wait(mut waiter) => {
            if let Some(reply) = wait(reader, &mut waiter.receiver, waiter.timeout + 5000).await? {
                context.router.borrow_mut().finish_close(&waiter, &reply);
                // Reply owns its response permit through the complete write.
                transport::write(reader.get_mut(), reply.bytes(), context.limits.write_ms).await?;
            }
            Ok(())
        }
    }
}
async fn connection(stream: UnixStream, context: Rc<Context>) -> Result<()> {
    let mut reader = BufReader::new(stream);
    let result = client(&mut reader, &context).await;
    if let Err(e) = &result
        && e.code != "connection_lost"
    {
        let _ = json_reply(reader.get_mut(), &e.response(), context.limits).await;
    }
    result
}
/// Writes requests to stdout on a dedicated thread, so a slow Firefox reader never blocks the event loop.
fn write_requests(outgoing: &mut mpsc::Receiver<Vec<u8>>) -> Result<()> {
    let mut stdout = io::stdout().lock();
    stdout.write_all(&native::frame(
        &json!({"type":"ready","protocol":PROTOCOL}),
    )?)?;
    stdout.flush()?;
    while let Some(frame) = outgoing.blocking_recv() {
        stdout.write_all(&frame)?;
        stdout.flush()?;
    }
    Ok(())
}
/// accept(2) failures of one connection or a momentary shortage, which the host must outlive.
fn transient(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::ConnectionAborted
            | io::ErrorKind::ConnectionReset
            | io::ErrorKind::Interrupted
            | io::ErrorKind::WouldBlock
            | io::ErrorKind::OutOfMemory
    ) || error.raw_os_error().is_some_and(|code| {
        use rustix::io::Errno;
        [Errno::MFILE, Errno::NFILE, Errno::NOBUFS, Errno::NOMEM]
            .contains(&Errno::from_raw_os_error(code))
    })
}
async fn serve(listener: UnixListener, hello: dto::Hello, limits: Limits) -> Result<()> {
    let (writer, mut outgoing) = mpsc::channel::<Vec<u8>>(limits.queue);
    let context = Rc::new(Context {
        router: RefCell::new(Router::new(hello, writer, Files, limits)?),
        connections: Arc::new(Semaphore::new(limits.connections)),
        responses: Arc::new(Semaphore::new(limits.responses)),
        limits,
    });
    let (results_tx, mut results) = mpsc::channel::<Frame>(1);
    let slots = context.responses.clone();
    let handle = Handle::current();
    std::thread::spawn(move || read_results(handle, slots, results_tx));
    let (stopped_tx, mut stopped) = oneshot::channel::<()>();
    std::thread::spawn(move || {
        if let Err(e) = write_requests(&mut outgoing) {
            eprintln!("agent-firefox native host: {e}");
        }
        let _ = stopped_tx.send(());
    });
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let mut tasks = JoinSet::new();
    // Encoded once, so refusing a connection flood allocates nothing.
    let busy = transport::encode(
        &Error::new(
            "host_busy",
            "Connection budget is occupied; nothing was dispatched",
        )
        .response(),
        MAX_REQUEST,
    )?;
    let result = loop {
        tokio::select! {
            biased;
            _=terminate.recv()=>break Ok(()),
            _=interrupt.recv()=>break Ok(()),
            frame=results.recv()=>match frame {
                // stdin closed: Firefox disconnected the extension.
                None=>break Ok(()),
                Some(frame)=>{
                    // The RefMut ends with this statement, never held into a branch.
                    let completed=context.router.borrow_mut().complete(frame);
                    if let Err(e)=completed { break Err(e); }
                },
            },
            // stdout failed: Firefox stopped reading.
            _=&mut stopped=>break Ok(()),
            _=tasks.join_next(),if !tasks.is_empty()=>{},
            accepted=listener.accept()=>{
                let stream=match accepted {
                    Ok((stream,_))=>stream,
                    Err(e) if transient(&e)=>{
                        // Out of fds or an aborted handshake: keep serving, without spinning.
                        eprintln!("agent-firefox native host: accept: {e}");
                        sleep(Duration::from_millis(50)).await;
                        continue;
                    }
                    Err(e)=>break Err(e.into()),
                };
                let Ok(permit)=context.connections.clone().try_acquire_owned() else {
                    // No task/queue allocation after admission is exhausted.
                    let _=stream.try_write(&busy);continue;
                };
                let context=context.clone();
                tasks.spawn_local(async move{let _permit=permit;let _=connection(stream,context).await;});
            }
        }
    };
    context.responses.close();
    tasks.abort_all();
    while tasks.join_next().await.is_some() {}
    result
}
pub fn run() -> Result<()> {
    rustix::process::umask(rustix::fs::Mode::from_bits_truncate(0o077));
    let first = native::read_frame(&mut io::stdin().lock())?
        .ok_or_else(|| Error::new("invalid_protocol", "Extension sent no handshake"))?;
    let hello = match router::handshake(first) {
        Ok(hello) => hello,
        Err(e) => return refuse(&e),
    };
    let lease = match Lease::acquire(&hello.profile.id) {
        Ok(lease) => lease,
        Err(e) => return refuse(&e),
    };
    let Some(mut lease) = lease else {
        return refuse(&Error::new(
            "duplicate_profile",
            "Profile UUID already connected; do not clone a live profile",
        ));
    };
    let runtime = Builder::new_current_thread()
        .enable_io()
        .enable_time()
        .build()?;
    let local = LocalSet::new();
    local.block_on(&runtime, async {
        let listener = UnixListener::bind(&lease.location)?;
        lease.bound()?;
        serve(listener, hello, Limits::default()).await
    })?;
    // The stdin reader may still be blocked on a read; it must not keep us alive.
    drop(lease);
    std::process::exit(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncWriteExt, BufReader};
    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn timeout_or_caller_disconnect_never_synthesizes_a_result() {
        let (server, _client) = UnixStream::pair().unwrap();
        let mut reader = BufReader::new(server);
        let (_tx, mut rx) = oneshot::channel::<Reply>();
        assert_eq!(
            wait(&mut reader, &mut rx, 5).await.err().unwrap().code,
            "command_timeout"
        );
        assert!(matches!(
            rx.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
    }
    #[test]
    fn default_limits_are_explicit_and_finite() {
        let v = limits();
        assert_eq!(v["queue"], 8);
        assert_eq!(v["connections"], 128);
        assert_eq!(v["responseSlots"], 4);
        assert_eq!(v["bindings"], 4096);
    }
}
pub(super) struct Frame {
    pub bytes: Vec<u8>,
    pub slot: Option<OwnedSemaphorePermit>,
}
pub(super) struct Reply {
    bytes: Vec<u8>,
    range: Range<usize>,
    pub success: bool,
    _slot: Option<OwnedSemaphorePermit>,
}
impl Reply {
    pub fn new(mut frame: Frame, start: usize, end: usize, success: bool) -> Self {
        // The envelope's closing-brace slot after RawValue becomes the newline.
        frame.bytes[end] = b'\n';
        Self {
            bytes: frame.bytes,
            range: start..end + 1,
            success,
            _slot: frame.slot,
        }
    }
    pub fn bytes(&self) -> &[u8] {
        &self.bytes[self.range.clone()]
    }
}
pub(super) fn encode(value: &impl serde::Serialize, max: usize) -> Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    if bytes.len() > max {
        return Err(Error::new("message_too_large", "RPC exceeds size limit"));
    }
    Ok(bytes)
}
/// One newline-terminated line of at most `max` bytes.
async fn bounded_line(reader: &mut (impl AsyncBufRead + Unpin), max: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(4096.min(max));
    reader
        .take(max as u64)
        .read_until(b'\n', &mut bytes)
        .await?;
    match bytes.last() {
        Some(b'\n') => Ok(bytes),
        _ if bytes.len() >= max => Err(Error::new("message_too_large", "Oversized RPC")),
        _ => Err(Error::new("connection_lost", "Incomplete RPC")),
    }
}
/// One request line; an idle connection has no timer, a started line must finish within `milliseconds`.
pub(super) async fn read_frame(
    reader: &mut (impl AsyncBufRead + Unpin),
    max: usize,
    milliseconds: u64,
) -> Result<Vec<u8>> {
    if reader.fill_buf().await?.is_empty() {
        return Err(Error::new("connection_lost", "Peer disconnected"));
    }
    timeout(
        Duration::from_millis(milliseconds),
        bounded_line(reader, max),
    )
    .await
    .map_err(|_| Error::new("frame_timeout", "Partial RPC did not finish"))?
}
pub(super) async fn write(
    writer: &mut (impl AsyncWrite + Unpin),
    bytes: &[u8],
    milliseconds: u64,
) -> Result<()> {
    timeout(Duration::from_millis(milliseconds), writer.write_all(bytes))
        .await
        .map_err(|_| Error::new("write_timeout", "Peer did not drain its reply"))??;
    Ok(())
}

