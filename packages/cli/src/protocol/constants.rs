pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const HOST_NAME: &str = "agent_firefox";
pub const ADDON_ID: &str = "agent-firefox@sudosubin.com";
pub const RUNTIME_HOME: &str = ".agent-firefox";
pub const MAX_REQUEST: usize = 256 * 1024;
pub const MAX_MESSAGE: usize = 16 * 1024 * 1024;
pub const MAX_NATIVE: usize = 1024 * 1024;
pub const CHUNK: usize = 64 * 1024;
