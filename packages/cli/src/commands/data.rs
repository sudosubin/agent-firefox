use clap::{Subcommand, ValueEnum};
use serde_json::{Value, json};

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Extract a loaded table or list
    ///
    /// Loaded DOM only; CSV output neutralises formula prefixes.
    Extract {
        kind: ExtractKind,
        selector: String,
        #[arg(long, value_enum)]
        format: Option<ExtractFormat>,
    },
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
