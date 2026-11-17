//! Browser state and files: cookies, storage, extract, state, upload, download.
mod csv;
mod state;
mod transfer;
use super::{
    common::*,
    spec::name,
    store::{clear, listing},
};
use crate::{
    cli::{Parsed, Wire},
    ipc,
    protocol::{
        Error, Result,
        dto::{Args, CookieInput, some},
        invalid, require,
    },
};
use clap::{Subcommand, ValueEnum};
use serde_json::{Value, json};

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Cookies of the selected URL and container
    ///
    /// Non-partitioned cookies only; HttpOnly values can be sensitive.
    Cookies {
        #[command(subcommand)]
        op: Option<CookiesOp>,
    },
    /// localStorage/sessionStorage of the selected document
    ///
    /// clear without a key wipes the whole area.
    Storage {
        #[command(subcommand)]
        area: StorageArea,
    },
    /// Extract a loaded table or list
    ///
    /// Loaded DOM only; CSV output neutralises formula prefixes.
    Extract {
        kind: ExtractKind,
        selector: String,
        #[arg(long, value_enum)]
        format: Option<ExtractFormat>,
    },
    /// Set files on a file input (1..16 files, <=16 MiB)
    ///
    /// A synthetic FileList: success does not mean the server received the files.
    Upload {
        selector: String,
        #[arg(required = true, num_args = 1..=16)]
        files: Vec<String>,
    },
    /// Save a same-origin anchor target (not a click)
    ///
    /// Same-origin HTTP(S) GET with the page's cookies; an existing PATH needs --overwrite.
    Download {
        selector: String,
        path: String,
        #[arg(long)]
        overwrite: bool,
    },
    /// Cookies and storage of the current origin to/from a private file
    State {
        #[command(subcommand)]
        op: StateOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum CookiesOp {
    /// Cookies of the selected tab's site, or one by name
    Get { name: Option<String> },
    /// NAME VALUE, or one JSON object
    Set {
        cookie: String,
        value: Option<String>,
    },
    /// Delete one cookie, or all for the site
    Clear { name: Option<String> },
}

#[derive(Subcommand, Debug)]
pub enum StorageArea {
    Local {
        #[command(subcommand)]
        op: Option<StorageOp>,
    },
    Session {
        #[command(subcommand)]
        op: Option<StorageOp>,
    },
}

#[derive(Subcommand, Debug)]
pub enum StorageOp {
    /// All entries, or one key
    Get { key: Option<String> },
    /// Set one key
    Set { key: String, value: String },
    /// Remove one key, or all
    Clear { key: Option<String> },
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum ExtractKind {
    Table,
    List,
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
pub enum ExtractFormat {
    Json,
    Csv,
}

#[derive(Subcommand, Debug)]
pub enum StateOp {
    /// Save cookies and storage of the selected site
    ///
    /// Written to ~/.agent-firefox/states/NAME.json (0600).
    Save { name: String },
    /// Restore a saved state
    ///
    /// Only on a page of the saved origin; reload to apply.
    Load { name: String },
    /// Saved states
    List,
    /// Delete one saved state, or all
    Clear { name: Option<String> },
}

pub fn wire(command: Cmd) -> Result<Wire> {
    Ok(match command {
        Cmd::Upload { selector, files } => {
            let mut w = Wire::new(name::UPLOAD, args(|a| a.selector = some(selector)))
                .runs(transfer::upload);
            w.files = files;
            w
        }
        Cmd::Download {
            selector,
            path,
            overwrite,
        } => {
            let mut w = Wire::new(name::DOWNLOAD, args(|a| a.selector = some(selector)))
                .output(Some(path))
                .runs(transfer::download);
            w.local.overwrite = overwrite;
            w
        }
        Cmd::Cookies { op } => {
            let args = match op.unwrap_or(CookiesOp::Get { name: None }) {
                CookiesOp::Get { name } => Args {
                    action: some("get"),
                    name: name.into(),
                    ..Args::default()
                },
                CookiesOp::Clear { name } => Args {
                    action: some("clear"),
                    name: name.into(),
                    ..Args::default()
                },
                CookiesOp::Set { cookie, value } => {
                    let cookie = match value {
                        Some(value) => CookieInput {
                            name: cookie,
                            value,
                            path: Default::default(),
                            secure: Default::default(),
                            http_only: Default::default(),
                            same_site: Default::default(),
                            expiration_date: Default::default(),
                        },
                        None => serde_json::from_str(&cookie).map_err(|_| {
                            invalid(
                                "Cookie JSON accepts only name/value/path/secure/httpOnly/sameSite/expirationDate",
                            )
                        })?,
                    };
                    validate_cookie(&cookie)?;
                    Args {
                        action: some("set"),
                        cookie: some(cookie),
                        ..Args::default()
                    }
                }
            };
            Wire::new(name::COOKIES, args)
        }
        Cmd::Storage { area } => {
            let (storage, op) = match area {
                StorageArea::Local { op } => ("local", op),
                StorageArea::Session { op } => ("session", op),
            };
            let (action, name, text) = match op.unwrap_or(StorageOp::Get { key: None }) {
                StorageOp::Get { key } => ("get", key, None),
                StorageOp::Set { key, value } => ("set", Some(key), Some(value)),
                StorageOp::Clear { key } => ("clear", key, None),
            };
            Wire::new(
                name::STORAGE,
                Args {
                    storage: some(storage),
                    action: some(action),
                    name: name.into(),
                    text: text.into(),
                    ..Args::default()
                },
            )
        }
        Cmd::Extract {
            kind,
            selector,
            format,
        } => {
            let w = Wire::new(
                name::EXTRACT,
                Args {
                    field: some(name_of(kind)),
                    selector: some(selector),
                    ..Args::default()
                },
            );
            match format {
                Some(ExtractFormat::Csv) => w.runs(extract_csv),
                _ => w,
            }
        }
        Cmd::State { op } => match op {
            StateOp::Save { name } => Wire::new(name::STATE_SAVE, Args::default())
                .named(name)
                .runs(state::save),
            StateOp::Load { name } => Wire::new(name::STATE_LOAD, Args::default())
                .named(name)
                .runs(state::load),
            StateOp::List => {
                Wire::new(name::STATE_LIST, Args::default()).runs(|_| listing("states", "json"))
            }
            StateOp::Clear { name } => {
                let mut w = Wire::new(name::STATE_CLEAR, Args::default())
                    .runs(|p| clear("states", p.name.as_deref()));
                w.name = name;
                w
            }
        },
    })
}

pub fn validate_cookie(cookie: &CookieInput) -> Result<()> {
    require(
        !cookie.name.is_empty()
            && cookie.name.len() + cookie.value.len() <= 4096
            && !cookie
                .name
                .chars()
                .chain(cookie.value.chars())
                .any(|c| c <= '\u{1f}' || c == '\u{7f}' || c == ';'),
        "Invalid cookie name/value",
    )?;
    if let Some(path) = cookie.path.get() {
        require(
            path.starts_with('/') && path.encode_utf16().count() <= 2048,
            "Invalid cookie path",
        )?;
    }
    if let Some(date) = cookie.expiration_date.get() {
        require(date.is_finite() && *date > 0.0, "Invalid expirationDate")?;
    }
    Ok(())
}

/// extract --format csv: the extracted rows, also as CSV.
fn extract_csv(p: &Parsed) -> Result<Value> {
    let mut data = ipc::request(name::EXTRACT, p.args.clone(), &p.flags)?;
    let csv = csv::csv(&data);
    if data.is_null() {
        data = json!({});
    }
    // IndexMut panics on other non-objects; the reply is untrusted.
    data.as_object_mut()
        .ok_or_else(|| Error::new("invalid_protocol", "Invalid extract response"))?
        .insert("csv".into(), Value::String(csv));
    Ok(data)
}
