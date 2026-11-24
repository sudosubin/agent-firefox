//! Wire command table, shared with the extension via `pnpm contracts:generate` so the rules cannot drift.

/// Where the extension handles a command.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    /// Before any session: no session binding, no per-session gate.
    Profile,
    /// Session bookkeeping that needs no tab.
    Session,
    /// The background acts on the session's tab (navigation, emulation, scripts).
    Tab,
    /// Sent to the content script of the target document.
    Document,
    /// Served from the page hook buffers of every frame.
    Hook,
    /// Single-use upload/download transfer steps.
    Transfer,
    /// Internal steps the CLI sends while running another command.
    Internal,
    /// Runs in the CLI: local files, or composed from other commands.
    Cli,
    /// Answered by the native host itself (profiles, diagnostics).
    Host,
}
impl Scope {
    pub const fn name(self) -> &'static str {
        match self {
            Scope::Profile => "profile",
            Scope::Session => "session",
            Scope::Tab => "tab",
            Scope::Document => "document",
            Scope::Hook => "hook",
            Scope::Transfer => "transfer",
            Scope::Internal => "internal",
            Scope::Cli => "cli",
            Scope::Host => "host",
        }
    }
}
/// Fields the CLI does not read are exported to the extension by contracts.
#[derive(Clone, Copy, Debug)]
pub struct Spec {
    pub name: &'static str,
    pub scope: Scope,
    /// Never mutates; READ_ONLY_ACTIONS covers commands read-only only for some actions.
    pub read_only: bool,
    /// Allowed inside `batch` and flows.
    pub batch: bool,
    /// Allowed while automation is paused or the session is held.
    pub pausable: bool,
}
const fn has(flags: &str, flag: u8) -> bool {
    let bytes = flags.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == flag {
            return true;
        }
        i += 1;
    }
    false
}
const fn spec(name: &'static str, scope: Scope, flags: &str) -> Spec {
    Spec {
        name,
        scope,
        read_only: has(flags, b'r'),
        batch: has(flags, b'b'),
        pausable: has(flags, b'p'),
    }
}
/// One row per command. Flags: r = read-only, b = batch, p = allowed while paused.
macro_rules! commands {
    ($($constant:ident = $name:literal, $scope:ident, $flags:literal;)*) => {
        pub mod name {
            $(pub const $constant: &str = $name;)*
        }
        pub const COMMANDS: &[Spec] = &[$(spec(name::$constant, Scope::$scope, $flags)),*];
    };
}
commands! {
    CONTAINERS_LIST = "containers.list", Profile, "r";
    CONTAINERS_CREATE = "containers.create", Profile, "";
    SESSION_LIST = "session.list", Profile, "r";
    TAB_LIST = "tab.list", Profile, "rp";
    PAIR_REQUEST = "pair.request", Profile, "";
    PAIR_STATUS = "pair.status", Profile, "r";
    PAIR_REVOKE = "pair.revoke", Profile, "";
    BATCH = "batch", Session, "";
    SESSION_INFO = "session.info", Session, "rp";
    REQUEST_HELP = "request-help", Session, "p";
    RESUME = "resume", Session, "";
    CLOSE = "close", Session, "p";
    CLOSE_ALL = "close.all", Session, "p";
    CONFIRM = "confirm", Session, "";
    DENY = "deny", Session, "p";
    TAB_NEW = "tab.new", Session, "";
    TAB_SELECT = "tab.select", Session, "";
    TAB_CLOSE = "tab.close", Session, "";
    TAB_BORROW = "tab.borrow", Session, "";
    TAB_RETURN = "tab.return", Session, "p";
    TAB_KEEP = "tab.keep", Session, "";
    NETWORK_REQUESTS = "network.requests", Session, "rb";
    NETWORK_REQUEST = "network.request", Session, "rb";
    NETWORK_HAR_START = "network.har.start", Session, "b";
    NETWORK_HAR_STOP = "network.har.stop", Session, "r";
    NETWORK_ROUTE = "network.route", Session, "b";
    NETWORK_UNROUTE = "network.unroute", Session, "b";
    SET = "set", Session, "b";
    TRACE_STOP = "trace.stop", Session, "r";
    RECORD_STOP = "record.stop", Session, "r";
    OPEN = "open", Tab, "b";
    BACK = "back", Tab, "b";
    FORWARD = "forward", Tab, "b";
    RELOAD = "reload", Tab, "b";
    SNAPSHOT = "snapshot", Tab, "rb";
    SCREENSHOT = "screenshot", Tab, "p";
    COOKIES = "cookies", Tab, "b";
    EVAL = "eval", Tab, "";
    PUSHSTATE = "pushstate", Tab, "b";
    FRAME = "frame", Tab, "rb";
    VITALS = "vitals", Tab, "rb";
    A11Y = "a11y", Tab, "rb";
    REACT = "react", Tab, "rb";
    WEBMCP = "webmcp", Tab, "";
    INITSCRIPT = "initscript", Tab, "";
    TRACE_START = "trace.start", Tab, "r";
    RECORD_START = "record.start", Tab, "r";
    NETWORK_REPLAY = "network.replay", Document, "";
    GET = "get", Document, "rb";
    IS = "is", Document, "rb";
    WAIT = "wait", Document, "rb";
    CLICK = "click", Document, "b";
    DBLCLICK = "dblclick", Document, "b";
    HOVER = "hover", Document, "b";
    FOCUS = "focus", Document, "b";
    BLUR = "blur", Document, "b";
    FILL = "fill", Document, "b";
    TYPE = "type", Document, "b";
    SELECT = "select", Document, "b";
    CHECK = "check", Document, "b";
    UNCHECK = "uncheck", Document, "b";
    DRAG = "drag", Document, "b";
    PRESS = "press", Document, "b";
    KEYDOWN = "keydown", Document, "b";
    KEYUP = "keyup", Document, "b";
    KEYBOARD = "keyboard", Document, "b";
    SCROLL = "scroll", Document, "b";
    SCROLLINTOVIEW = "scrollintoview", Document, "b";
    FIND = "find", Document, "b";
    EXTRACT = "extract", Document, "rb";
    STORAGE = "storage", Document, "b";
    READ = "read", Document, "rb";
    MOUSE = "mouse", Document, "b";
    TAP = "tap", Document, "b";
    SWIPE = "swipe", Document, "b";
    HIGHLIGHT = "highlight", Document, "rb";
    CLIPBOARD = "clipboard", Document, "";
    AUTH_FILL = "auth.fill", Document, "";
    FRAME_OF = "frame.of", Document, "r";
    CONSOLE = "console", Hook, "rb";
    ERRORS = "errors", Hook, "rb";
    DIALOG = "dialog", Hook, "b";
    UPLOAD_BEGIN = "upload.begin", Transfer, "";
    UPLOAD_CHUNK = "upload.chunk", Transfer, "";
    UPLOAD_COMMIT = "upload.commit", Transfer, "";
    UPLOAD_ABORT = "upload.abort", Transfer, "r";
    DOWNLOAD_BEGIN = "download.begin", Transfer, "";
    DOWNLOAD_CHUNK = "download.chunk", Transfer, "";
    DOWNLOAD_ABORT = "download.abort", Transfer, "r";
    PING = "ping", Internal, "r";
    MEASURE = "measure", Internal, "r";
    MEASUREMANY = "measureMany", Internal, "r";
    FRAMEGEOMETRY = "frameGeometry", Internal, "r";
    MEDIA_REPORT = "media.report", Internal, "";
    INSTALL = "install", Cli, "";
    PAIR = "pair", Cli, "";
    UNPAIR = "unpair", Cli, "";
    MCP = "mcp", Cli, "";
    UPLOAD = "upload", Cli, "";
    DOWNLOAD = "download", Cli, "";
    NETWORK_HAR = "network.har", Cli, "";
    PDF = "pdf", Cli, "";
    DIFF_URL = "diff.url", Cli, "r";
    DIFF_SCREENSHOT = "diff.screenshot", Cli, "r";
    STATE_SAVE = "state.save", Cli, "";
    STATE_LOAD = "state.load", Cli, "";
    STATE_LIST = "state.list", Cli, "r";
    STATE_CLEAR = "state.clear", Cli, "";
    FLOW_STEPS = "flow.steps", Cli, "r";
    FLOW_SAVE = "flow.save", Cli, "";
    FLOW_RUN = "flow.run", Cli, "";
    FLOW_LIST = "flow.list", Cli, "r";
    AUTH_SAVE = "auth.save", Cli, "";
    AUTH_LOGIN = "auth.login", Cli, "";
    AUTH_LIST = "auth.list", Cli, "r";
    AUTH_SHOW = "auth.show", Cli, "r";
    AUTH_DELETE = "auth.delete", Cli, "";
    SKILLS_LIST = "skills.list", Cli, "r";
    SKILLS_GET = "skills.get", Cli, "r";
    SKILLS_PATH = "skills.path", Cli, "r";
    DOCTOR_FIX = "doctor.fix", Cli, "";
    UPGRADE = "upgrade", Cli, "";
    PROFILES = "profiles", Host, "r";
    DOCTOR = "doctor", Host, "r";
    HOST_STATS = "host.stats", Host, "r";
}
/// Commands that are read-only only for some actions. "" stands for no action.
pub const READ_ONLY_ACTIONS: &[(&str, &[&str])] = &[
    (name::FIND, &["text", "count"]),
    (name::STORAGE, &["get"]),
    (name::COOKIES, &["get"]),
    (name::DIALOG, &["status"]),
    (name::CLIPBOARD, &["read", "copy"]),
    (name::INITSCRIPT, &["list"]),
    (name::WEBMCP, &["list", "result", "enable", ""]),
];
pub fn find(name: &str) -> Option<&'static Spec> {
    COMMANDS.iter().find(|spec| spec.name == name)
}
/// Allowed inside `batch` and flows.
pub fn batch_allowed(name: &str) -> bool {
    find(name).is_some_and(|spec| spec.batch)
}
/// The native host runs these without binding a session.
pub fn unbound(name: &str) -> bool {
    find(name).is_some_and(|spec| spec.scope == Scope::Profile)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn table_has_unique_names_and_consistent_flags() {
        for (i, spec) in COMMANDS.iter().enumerate() {
            assert!(
                COMMANDS[..i].iter().all(|other| other.name != spec.name),
                "{} twice",
                spec.name
            );
            if spec.batch {
                assert!(
                    matches!(
                        spec.scope,
                        Scope::Session | Scope::Tab | Scope::Document | Scope::Hook
                    ),
                    "{} is batch but runs in {}",
                    spec.name,
                    spec.scope.name()
                );
            }
        }
        assert!(batch_allowed("click") && !batch_allowed("batch") && !batch_allowed("eval"));
        assert!(unbound("tab.list") && !unbound("open"));
        for (name, _) in READ_ONLY_ACTIONS {
            assert!(find(name).is_some_and(|spec| !spec.read_only), "{name}");
        }
    }
}
