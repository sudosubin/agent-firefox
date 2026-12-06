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
    io::{self, Read, Write},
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
impl Context {
    /// host.stats: the router's queue and bindings, and the admission budgets here.
    fn stats(&self) -> Value {
        let mut stats = self.router.borrow().stats();
        stats["connections"] =
            json!(self.limits.connections - self.connections.available_permits());
        stats["responsesHeld"] = json!(self.limits.responses - self.responses.available_permits());
        stats
    }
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
        response = receiver => response.map(Some).map_err(|_| {
            Error::unknown("profile_disconnected", "The extension disconnected; no fallback")
        }),
        _ = sleep(Duration::from_millis(milliseconds)) => Err(Error::unknown(
            "command_timeout",
            "Outcome unknown; the session stays busy until the real result",
        )),
        // Cancel only the caller's wait, never its dispatched browser operation.
        _ = reader.read(&mut extra) => Ok(None),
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
            if let Some(reply) =
                wait(reader, &mut waiter.receiver, waiter.timeout + HOST_GRACE_MS).await?
            {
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
/// Reads extension results; a response slot is taken as a frame starts, so stalled clients bound the buffering.
fn read_results(handle: Handle, slots: Arc<Semaphore>, results: mpsc::Sender<Frame>) {
    let mut stdin = io::stdin().lock();
    loop {
        let size = match native::read_length(&mut stdin) {
            Ok(Some(size)) => size,
            Ok(None) => return,
            Err(e) => {
                eprintln!("agent-firefox native host: {e}");
                return;
            }
        };
        if size > MAX_MESSAGE {
            // Its RPC times out; the other sessions keep the connection.
            eprintln!("agent-firefox native host: skipped a {size}-byte result");
            if io::copy(&mut (&mut stdin).take(size as u64), &mut io::sink()).is_err() {
                return;
            }
            continue;
        }
        let Ok(slot) = handle.block_on(slots.clone().acquire_owned()) else {
            return;
        };
        match native::read_body(&mut stdin, size) {
            Ok(bytes) => {
                let frame = Frame {
                    bytes,
                    slot: Some(slot),
                };
                if results.blocking_send(frame).is_err() {
                    return;
                }
            }
            Err(e) => {
                eprintln!("agent-firefox native host: {e}");
                return;
            }
        }
    }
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
/// Serves STREAM within the connection budget, or refuses it with the pre-encoded BUSY reply.
fn admit(stream: UnixStream, context: &Rc<Context>, tasks: &mut JoinSet<()>, busy: &[u8]) {
    let Ok(permit) = context.connections.clone().try_acquire_owned() else {
        // No task/queue allocation after admission is exhausted.
        let _ = stream.try_write(busy);
        return;
    };
    let context = context.clone();
    tasks.spawn_local(async move {
        let _permit = permit;
        let _ = connection(stream, context).await;
    });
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
            _ = terminate.recv() => break Ok(()),
            _ = interrupt.recv() => break Ok(()),
            frame = results.recv() => {
                // stdin closed: Firefox disconnected the extension.
                let Some(frame) = frame else { break Ok(()) };
                // The RefMut ends with this statement, never held into a branch.
                let completed = context.router.borrow_mut().complete(frame);
                if let Err(e) = completed {
                    break Err(e);
                }
            }
            // stdout failed: Firefox stopped reading.
            _ = &mut stopped => break Ok(()),
            _ = tasks.join_next(), if !tasks.is_empty() => {}
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => admit(stream, &context, &mut tasks, &busy),
                Err(e) if transient(&e) => {
                    // Out of fds or an aborted handshake: keep serving, without spinning.
                    eprintln!("agent-firefox native host: accept: {e}");
                    sleep(Duration::from_millis(50)).await;
                }
                Err(e) => break Err(e.into()),
            },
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
    #[tokio::test(flavor = "current_thread")]
    async fn client_eof_drops_only_its_wait() {
        let (server, mut client) = UnixStream::pair().unwrap();
        let mut reader = BufReader::new(server);
        let (tx, mut rx) = oneshot::channel::<Reply>();
        client.shutdown().await.unwrap();
        assert!(wait(&mut reader, &mut rx, 100).await.unwrap().is_none());
        assert!(!tx.is_closed());
        drop(rx);
        assert!(tx.is_closed());
    }
}
