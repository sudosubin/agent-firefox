//! Per-profile request correlation: per-session busy, a finite queue, results matched to operations.
use super::{
    limits::Limits,
    transport::{Frame, Reply},
};
use crate::commands::spec::{self, name};
use crate::native;
use crate::protocol::{
    dto::{Hello, Profile, Request, Rpc},
    *,
};
use crate::runtime::{self, uuid_like, valid_session};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use std::collections::{HashMap, HashSet};
use tokio::sync::{mpsc, oneshot};

struct Pending {
    session: Option<String>,
    /// A `close` of this session: its binding ends with a successful result.
    close: bool,
    reply: oneshot::Sender<Reply>,
}
pub(super) struct Waiter {
    pub receiver: oneshot::Receiver<Reply>,
    pub timeout: u64,
}
pub(super) enum Dispatch {
    Immediate(Value),
    Wait(Waiter),
}
/// Where session bindings live: private files the CLI reads to pick a profile.
pub(super) trait Bindings {
    fn get(&self, session: &str) -> Option<String>;
    fn set(&mut self, session: &str, profile: &str) -> Result<()>;
    /// Like `set`, but refuses a session another profile holds.
    fn claim(&mut self, session: &str, profile: &str) -> Result<()>;
    fn remove(&mut self, session: &str, profile: &str);
    fn owned(&self, profile: &str) -> Vec<String>;
}
pub(super) struct Files;
impl Bindings for Files {
    fn get(&self, session: &str) -> Option<String> {
        runtime::binding(session).ok().flatten()
    }
    fn set(&mut self, session: &str, profile: &str) -> Result<()> {
        runtime::bind(session, profile)
    }
    fn claim(&mut self, session: &str, profile: &str) -> Result<()> {
        runtime::claim(session, profile)
    }
    fn remove(&mut self, session: &str, profile: &str) {
        let _ = runtime::unbind(session, profile);
    }
    fn owned(&self, profile: &str) -> Vec<String> {
        runtime::bound_to(profile).unwrap_or_default()
    }
}
pub(super) struct Router<B: Bindings = Files> {
    pub info: Profile,
    writer: mpsc::Sender<Vec<u8>>,
    bindings: B,
    /// Sessions bound here, mirrored from the binding files for the budget.
    owned: HashSet<String>,
    /// Sessions with a dispatched operation that has not produced a result.
    busy: HashSet<String>,
    pending: HashMap<String, Pending>,
    nonce: String,
    sequence: u64,
    limits: Limits,
}
#[derive(Deserialize)]
struct Envelope<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    id: Option<&'a str>,
    #[serde(borrow)]
    response: Option<&'a RawValue>,
}
#[derive(Deserialize)]
struct Status {
    success: bool,
}
/// The extension's first message: who it is and which sessions it restored.
pub(super) fn handshake(hello: Value) -> Result<Hello> {
    let invalid = || Error::new("protocol_mismatch", "Invalid extension handshake");
    let mut hello: Hello = serde_json::from_value(hello).map_err(|_| invalid())?;
    let info = &mut hello.profile;
    if hello.protocol.0 != PROTOCOL
        || !uuid_like(&info.id)
        || info.version.len() > 80
        || info.origin.len() > 2048
    {
        return Err(invalid());
    }
    info.name = info.name.chars().take(80).collect();
    Ok(hello)
}
impl<B: Bindings> Router<B> {
    /// The extension is authoritative: bindings it lacks are dropped, its restored sessions bound unless owned elsewhere.
    pub fn new(
        hello: Hello,
        writer: mpsc::Sender<Vec<u8>>,
        mut bindings: B,
        limits: Limits,
    ) -> Result<Self> {
        let profile = hello.profile.id.clone();
        if hello.sessions.len() > limits.bindings
            || !hello.sessions.iter().all(|s| valid_session(s))
        {
            return Err(Error::new(
                "session_limit",
                "Invalid or excessive session registrations",
            ));
        }
        let restored: HashSet<&str> = hello.sessions.iter().map(String::as_str).collect();
        for session in bindings.owned(&profile) {
            if !restored.contains(session.as_str()) {
                bindings.remove(&session, &profile);
            }
        }
        for session in &hello.sessions {
            if bindings.get(session).is_none() {
                bindings.set(session, &profile)?;
            }
        }
        let owned = bindings.owned(&profile).into_iter().collect();
        Ok(Self {
            info: hello.profile,
            writer,
            bindings,
            owned,
            busy: HashSet::new(),
            pending: HashMap::new(),
            nonce: id(),
            sequence: 0,
            limits,
        })
    }
    fn rpc_id(&mut self) -> Result<String> {
        self.sequence = self.sequence.checked_add(1).ok_or_else(|| {
            Error::new(
                "host_exhausted",
                "Reload the extension before issuing more commands",
            )
        })?;
        Ok(format!("{}-{:x}", self.nonce, self.sequence))
    }
    pub fn stats(&self) -> Value {
        json!({
            "profile": self.info.id,
            "pid": std::process::id(),
            "bindings": self.owned.len(),
            "pending": self.pending.len(),
            "busySessions": self.busy.len(),
            "queued": self.writer.max_capacity() - self.writer.capacity(),
            "limits": self.limits.json(),
        })
    }
    pub fn prepare(&mut self, request: Request) -> Result<Dispatch> {
        if request.protocol.0 != PROTOCOL {
            return Err(Error::new(
                "protocol_mismatch",
                "CLI and extension protocols differ; update both",
            ));
        }
        let command = request.command.as_str();
        if command == name::PROFILES {
            return Ok(Dispatch::Immediate(success(
                json!({ "profiles": [&self.info] }),
            )));
        }
        let session = request.session.as_str();
        runtime::check_session(session)?;
        // Even on the CLI's chosen socket, refuse another profile's request or session.
        if let Some(selector) = request.profile.get().filter(|s| !s.is_empty())
            && selector != &self.info.id
            && selector != &self.info.name
        {
            return Err(Error::new(
                "profile_mismatch",
                "Request names another profile",
            ));
        }
        if self
            .bindings
            .get(session)
            .is_some_and(|owner| owner != self.info.id)
        {
            return Err(Error::new(
                "profile_mismatch",
                "Session is bound to another profile",
            ));
        }
        if command == name::DOCTOR {
            return Ok(Dispatch::Immediate(success(json!({
                "connected": true,
                "profile": self.info.id,
                "name": self.info.name,
                "protocol": PROTOCOL,
                "extensionVersion": self.info.version,
                "hostPid": std::process::id(),
            }))));
        }
        let timeout = request.timeout.0;
        if !TIMEOUT_MS.contains(&timeout) || request.deadline.0 < now() {
            return Err(Error::new(
                "deadline_expired",
                "Invalid timeout or expired command",
            ));
        }
        let bind = !spec::unbound(command);
        if bind && self.busy.contains(session) {
            return Err(Error::new(
                "session_busy",
                "This session's previous command is still running. Do not repeat a timed-out action.",
            ));
        }
        if self.pending.len() >= self.limits.queue {
            return Err(Error::new(
                "profile_busy",
                "Too many commands are running in this profile; nothing was dispatched",
            ));
        }
        let new_binding = bind && !self.owned.contains(session);
        if new_binding && self.owned.len() >= self.limits.bindings {
            return Err(Error::new(
                "session_limit",
                "Session binding budget is occupied",
            ));
        }
        let close = command == name::CLOSE;
        let rpc = Rpc::from_request(request, self.rpc_id()?);
        let bytes = native::frame(&rpc)?;
        let Rpc { id, session, .. } = rpc;
        // Claimed before dispatch: another profile's host may be claiming it right now.
        if new_binding {
            self.bindings.claim(&session, &self.info.id)?;
        }
        if let Err(e) = self.writer.try_send(bytes) {
            if new_binding {
                self.bindings.remove(&session, &self.info.id);
            }
            return Err(match e {
                mpsc::error::TrySendError::Full(_) => Error::new(
                    "profile_busy",
                    "Outbound queue is occupied; nothing was dispatched",
                ),
                mpsc::error::TrySendError::Closed(_) => Error::new(
                    "profile_not_connected",
                    "Extension disconnected before dispatch",
                ),
            });
        }
        if bind {
            self.busy.insert(session.clone());
            if new_binding {
                self.owned.insert(session.clone());
            }
        }
        let (reply, receiver) = oneshot::channel();
        self.pending.insert(
            id,
            Pending {
                session: bind.then_some(session),
                close,
                reply,
            },
        );
        Ok(Dispatch::Wait(Waiter { receiver, timeout }))
    }
    pub fn complete(&mut self, frame: Frame) -> Result<()> {
        // A malformed result ends the host, so taking the pending entry before validating is unobservable.
        let (pending, start, end) = {
            let envelope: Envelope<'_> = serde_json::from_slice(&frame.bytes)
                .map_err(|_| Error::new("invalid_protocol", "Invalid extension result envelope"))?;
            if envelope.kind != "result" {
                return Ok(());
            }
            let id = envelope
                .id
                .ok_or_else(|| Error::new("invalid_protocol", "Missing result ID"))?;
            let Some(pending) = self.pending.remove(id) else {
                return Ok(());
            };
            let raw = envelope
                .response
                .ok_or_else(|| Error::new("invalid_protocol", "Missing result response"))?
                .get();
            let status: Status = serde_json::from_str(raw)
                .map_err(|_| Error::new("invalid_protocol", "Invalid result status"))?;
            // Check RawValue lies in the frame with a byte after it (at least `}`) for Reply's newline.
            let start = (raw.as_ptr() as usize)
                .checked_sub(frame.bytes.as_ptr() as usize)
                .filter(|start| start + raw.len() < frame.bytes.len())
                .ok_or_else(|| Error::new("invalid_protocol", "Invalid result response"))?;
            let end = start + raw.len();
            if let Some(session) = &pending.session {
                self.busy.remove(session);
                // Even when its caller stopped waiting, a closed session is unbound.
                if pending.close && status.success && self.owned.remove(session) {
                    self.bindings.remove(session, &self.info.id);
                }
            }
            (pending, start, end)
        };
        let _ = pending.reply.send(Reply::new(frame, start, end));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::dto::{Args, Client, SafeInteger};
    const A: &str = "00000000-0000-4000-8000-000000000001";
    const B: &str = "00000000-0000-4000-8000-000000000002";
    #[derive(Default)]
    struct Memory(HashMap<String, String>);
    impl Bindings for Memory {
        fn get(&self, session: &str) -> Option<String> {
            self.0.get(session).cloned()
        }
        fn set(&mut self, session: &str, profile: &str) -> Result<()> {
            self.0.insert(session.into(), profile.into());
            Ok(())
        }
        fn claim(&mut self, session: &str, profile: &str) -> Result<()> {
            match self.0.get(session) {
                Some(owner) if owner != profile => Err(Error::new("profile_mismatch", "taken")),
                _ => self.set(session, profile),
            }
        }
        fn remove(&mut self, session: &str, profile: &str) {
            if self.0.get(session).is_some_and(|p| p == profile) {
                self.0.remove(session);
            }
        }
        fn owned(&self, profile: &str) -> Vec<String> {
            self.0
                .iter()
                .filter(|(_, p)| *p == profile)
                .map(|(s, _)| s.clone())
                .collect()
        }
    }
    fn hello(id: &str, sessions: &[&str]) -> Hello {
        handshake(json!({"type":"hello","protocol":PROTOCOL,"profile":{"id":id,"name":"Fixture","version":crate::protocol::VERSION,"origin":"test://fixture"},"sessions":sessions})).unwrap()
    }
    fn request(command: &str, session: &str) -> Request {
        Request {
            role: Client,
            protocol: SafeInteger(PROTOCOL),
            command: command.into(),
            args: Args::default(),
            session: session.into(),
            profile: Default::default(),
            container: Default::default(),
            tab: Default::default(),
            allowed_domains: Default::default(),
            client_token: Default::default(),
            confirm_actions: Default::default(),
            action_policy: Default::default(),
            timeout: SafeInteger(100),
            deadline: SafeInteger(now() + 10000),
        }
    }
    fn waiting(d: Dispatch) -> Waiter {
        match d {
            Dispatch::Wait(w) => w,
            _ => panic!("expected dispatch"),
        }
    }
    fn frame(id: &str) -> Frame {
        Frame{bytes:format!("{{\"type\":\"result\",\"id\":\"{id}\",\"response\": {{ \"success\": true, \"data\": {{\"value\":\"한글\"}} }} }}").into_bytes(),slot:None}
    }
    fn setup_with(
        limits: Limits,
        capacity: usize,
        bindings: Memory,
    ) -> (Router<Memory>, mpsc::Receiver<Vec<u8>>) {
        let (tx, rx) = mpsc::channel(capacity);
        (
            Router::new(hello(A, &[]), tx, bindings, limits).unwrap(),
            rx,
        )
    }
    fn setup(limits: Limits) -> (Router<Memory>, mpsc::Receiver<Vec<u8>>) {
        setup_with(limits, 8, Memory::default())
    }
    fn rpc_id(rx: &mut mpsc::Receiver<Vec<u8>>) -> String {
        let bytes = rx.try_recv().unwrap();
        let size = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        assert_eq!(size, bytes.len() - 4, "a complete native frame");
        let rpc: Value = serde_json::from_slice(&bytes[4..]).unwrap();
        assert_eq!(rpc["type"], "rpc");
        assert!(
            rpc.get("role").is_none(),
            "client-only metadata is not forwarded"
        );
        rpc["id"].as_str().unwrap().to_owned()
    }
    #[test]
    fn a_session_owned_by_another_profile_is_refused() {
        let mut taken = Memory::default();
        taken.set("task", B).unwrap();
        let (mut r, mut rx) = setup_with(Limits::default(), 8, taken);
        assert_eq!(
            r.prepare(request("click", "task")).err().unwrap().code,
            "profile_mismatch"
        );
        let mut named = request("click", "mine");
        named.profile = Some(B.to_owned()).into();
        assert_eq!(r.prepare(named).err().unwrap().code, "profile_mismatch");
        assert!(r.pending.is_empty() && rx.try_recv().is_err());
    }
    #[test]
    fn hello_reconciles_bindings_without_stealing_a_peer_session() {
        let mut files = Memory::default();
        files.set("gone", A).unwrap();
        files.set("peer", B).unwrap();
        let (tx, _) = mpsc::channel(1);
        let r = Router::new(
            hello(A, &["restored", "peer"]),
            tx,
            files,
            Limits::default(),
        )
        .unwrap();
        assert_eq!(r.bindings.get("restored").as_deref(), Some(A));
        assert_eq!(r.bindings.get("peer").as_deref(), Some(B));
        assert!(r.bindings.get("gone").is_none());
        assert_eq!(r.owned.len(), 1);
    }
    #[test]
    fn cancellation_preserves_session_busy_until_matching_real_reply() {
        let (mut r, mut rx) = setup(Limits::default());
        let w = waiting(r.prepare(request("click", "a")).unwrap());
        let id = rpc_id(&mut rx);
        drop(w);
        assert_eq!(
            r.prepare(request("click", "a")).err().unwrap().code,
            "session_busy"
        );
        r.complete(frame("other-id")).unwrap();
        assert_eq!(r.pending.len(), 1);
        r.complete(frame(&id)).unwrap();
        assert!(r.pending.is_empty());
        assert!(r.prepare(request("get", "a")).is_ok());
    }
    #[test]
    fn a_duplicate_old_result_never_releases_a_later_operation() {
        let (mut router, mut incoming) = setup(Limits::default());
        let _first = waiting(router.prepare(request("get", "a")).unwrap());
        let first = rpc_id(&mut incoming);
        router.complete(frame(&first)).unwrap();
        let _second = waiting(router.prepare(request("click", "a")).unwrap());
        let second = rpc_id(&mut incoming);
        router.complete(frame(&first)).unwrap();
        assert_eq!(
            router.prepare(request("get", "a")).err().unwrap().code,
            "session_busy"
        );
        assert_eq!(router.pending.len(), 1);
        router.complete(frame(&second)).unwrap();
        assert!(router.prepare(request("get", "a")).is_ok());
    }
    #[tokio::test(flavor = "current_thread")]
    async fn raw_response_preserves_bytes_without_json_clone() {
        let (mut r, mut rx) = setup(Limits::default());
        let w = waiting(r.prepare(request("get", "a")).unwrap());
        let frame = frame(&rpc_id(&mut rx));
        let pointer = frame.bytes.as_ptr();
        r.complete(frame).unwrap();
        let reply = w.receiver.await.unwrap();
        assert_eq!(
            reply.bytes(),
            "{ \"success\": true, \"data\": {\"value\":\"한글\"} }\n".as_bytes()
        );
        assert!(reply.bytes().as_ptr() >= pointer);
    }
    #[test]
    fn sessions_run_in_parallel_but_one_session_never_queues_two_operations() {
        let (mut r, mut a) = setup(Limits::default());
        let _wa = waiting(r.prepare(request("click", "a")).unwrap());
        let _wb = waiting(r.prepare(request("click", "second")).unwrap());
        assert_eq!(
            r.prepare(request("click", "second")).err().unwrap().code,
            "session_busy"
        );
        // Unbound reads are not hidden behind a busy session.
        let _list = waiting(r.prepare(request("tab.list", "a")).unwrap());
        assert!(a.try_recv().is_ok() && a.try_recv().is_ok() && a.try_recv().is_ok());
        assert!(a.try_recv().is_err());
    }
    #[test]
    fn queue_budget_is_finite_and_binds_nothing_extra() {
        let (mut r, _rx) = setup(Limits {
            queue: 2,
            ..Limits::default()
        });
        let _a = waiting(r.prepare(request("click", "a")).unwrap());
        let _b = waiting(r.prepare(request("click", "b")).unwrap());
        assert_eq!(
            r.prepare(request("click", "c")).err().unwrap().code,
            "profile_busy"
        );
        assert!(r.bindings.get("c").is_none());
    }
    #[test]
    fn queue_full_or_closed_does_not_bind_or_dispatch() {
        let (mut r, mut rx) = setup_with(Limits::default(), 1, Memory::default());
        r.writer.try_send(vec![1]).unwrap();
        assert_eq!(
            r.prepare(request("click", "a")).err().unwrap().code,
            "profile_busy"
        );
        assert!(r.pending.is_empty() && r.bindings.0.is_empty());
        rx.try_recv().unwrap();
        drop(rx);
        assert_eq!(
            r.prepare(request("click", "a")).err().unwrap().code,
            "profile_not_connected"
        );
        assert!(r.pending.is_empty() && r.bindings.0.is_empty());
    }
    #[test]
    fn binding_budget_rejects_new_sessions_only() {
        let mut files = Memory::default();
        files.set("already", A).unwrap();
        let (mut r, _rx) = setup_with(
            Limits {
                bindings: 1,
                ..Limits::default()
            },
            8,
            files,
        );
        // Reconciled away: the extension did not restore "already".
        assert!(r.owned.is_empty());
        let _first = waiting(r.prepare(request("click", "first")).unwrap());
        assert_eq!(
            r.prepare(request("click", "new")).err().unwrap().code,
            "session_limit"
        );
        assert_eq!(r.pending.len(), 1);
    }
    #[test]
    fn malformed_or_extra_handshake_fields_are_rejected() {
        let mut extra = json!({"type":"hello","protocol":PROTOCOL,"profile":{"id":A,"name":"F","version":"1","origin":"o"},"sessions":[]});
        extra["profile"]["secret"] = json!("x");
        let mut bad = extra.clone();
        bad["profile"].as_object_mut().unwrap().remove("secret");
        bad["profile"]["id"] = json!("not-a-uuid");
        for h in [extra, bad, json!({"type":"hello"})] {
            assert_eq!(handshake(h).unwrap_err().code, "protocol_mismatch");
        }
    }
    #[test]
    fn ids_are_unique_and_scoped_to_host_start() {
        let (a, _) = setup(Limits::default());
        let (mut b, _) = setup(Limits::default());
        assert_ne!(a.nonce, b.nonce);
        let ids: HashSet<_> = (0..10000).map(|_| b.rpc_id().unwrap()).collect();
        assert_eq!(ids.len(), 10000);
    }
    #[test]
    fn protocol_and_deadline_fail_before_any_forwarding() {
        let (mut r, mut rx) = setup(Limits::default());
        let mut v = request("click", "a");
        v.protocol = SafeInteger(0);
        assert_eq!(r.prepare(v).err().unwrap().code, "protocol_mismatch");
        let mut v = request("click", "a");
        v.deadline = SafeInteger(0);
        assert_eq!(r.prepare(v).err().unwrap().code, "deadline_expired");
        assert!(r.pending.is_empty() && r.bindings.0.is_empty());
        assert!(rx.try_recv().is_err());
    }
    #[test]
    fn a_successful_close_unbinds_even_without_its_caller() {
        let (mut r, mut rx) = setup(Limits::default());
        drop(waiting(r.prepare(request("close", "a")).unwrap()));
        assert_eq!(r.bindings.get("a").as_deref(), Some(A));
        r.complete(frame(&rpc_id(&mut rx))).unwrap();
        assert!(r.bindings.get("a").is_none() && r.owned.is_empty());
    }
}
