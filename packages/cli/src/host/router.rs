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
    reply: oneshot::Sender<Reply>,
}
pub(super) enum Dispatch {
    Immediate(Value),
    Wait(Waiter),
}
/// Where session bindings live: private files the CLI reads to pick a profile.
pub(super) trait Bindings {
    fn get(&self, session: &str) -> Option<String>;
    fn set(&mut self, session: &str, profile: &str) -> Result<()>;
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
    fn remove(&mut self, session: &str, profile: &str) {
        let _ = runtime::unbind(session, profile);
    }
    fn owned(&self, profile: &str) -> Vec<String> {
        runtime::bound_to(profile).unwrap_or_default()
    }
}
#[derive(Deserialize)]
struct Status {
    success: bool,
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
    pub fn finish_close(&mut self, waiter: &Waiter, reply: &Reply) {
        if reply.success
            && let Some(session) = &waiter.close
            && self.owned.remove(session)
        {
            self.bindings.remove(session, &self.info.id);
        }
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
    fn waiting(d: Dispatch) -> Waiter {
        match d {
            Dispatch::Wait(w) => w,
            _ => panic!("expected dispatch"),
        }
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
}
