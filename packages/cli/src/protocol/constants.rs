pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const HOST_NAME: &str = "agent_firefox";
pub const ADDON_ID: &str = "agent-firefox@sudosubin.com";
pub const RUNTIME_HOME: &str = ".agent-firefox";
pub const PROTOCOL: u64 = 7;
pub const MAX_REQUEST: usize = 256 * 1024;
pub const MAX_MESSAGE: usize = 16 * 1024 * 1024;
pub const MAX_NATIVE: usize = 1024 * 1024;
pub const MAX_TRANSFER: usize = 16 * 1024 * 1024;
pub const CHUNK: usize = 64 * 1024;
/// Accepted command timeouts in milliseconds (CLI, MCP and native host).
/// The largest screenshot the extension captures and the CLI decodes.
pub const SCREENSHOT_PIXELS: usize = 16_000_000;
pub const TIMEOUT_MS: std::ops::RangeInclusive<u64> = 100..=60000;
/// The host waits this long past a command's timeout before reporting `command_timeout`.
pub const HOST_GRACE_MS: u64 = 5000;
/// Longer than HOST_GRACE_MS, so the CLI reads the host's timeout instead of timing out first.
pub const CLIENT_GRACE_MS: u64 = 8000;

// Exported to the extension, which enforces them; they do not bound total process RSS.
pub const PAGE_LIMITS: &[(&str, usize)] = &[
    ("readBytes", 256 * 1024),
    ("batchCommands", 20),
    ("batchBytes", 2 * 1024 * 1024),
    ("networkEntries", 200),
    ("transferFiles", 16),
    ("transferSlots", 2),
    ("transferLifetime", 120000),
    ("screenshotPixels", SCREENSHOT_PIXELS),
    ("screenshotBase64", 12 * 1024 * 1024),
    ("refs", 10000),
    ("domNodes", 20000),
    ("snapshotEntries", 1000),
    ("snapshotRows", 2000),
    ("snapshotBaselines", 16),
    ("snapshotHistoryBytes", 4 * 1024 * 1024),
    ("annotations", 200),
    ("frames", 32),
    ("extractRows", 500),
    ("extractColumns", 50),
    ("consoleEntries", 500),
    ("errorEntries", 100),
    ("dialogEntries", 50),
    ("pageEntryBytes", 4096),
    ("typeCharacters", 4096),
    ("allowedDomains", 64),
];
