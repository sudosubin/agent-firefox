//! Writes or checks `contracts/` from the Rust DTOs (development only, not distributed).
use agent_firefox::contracts;
use std::path::PathBuf;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let check = match args.first().map(String::as_str) {
        Some("--write") => false,
        Some("--check") => true,
        _ => {
            eprintln!("usage: af-contracts --write [ROOT] | --check [ROOT]");
            std::process::exit(2);
        }
    };
    let root = args
        .get(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."));
    let files = contracts::contract();
    let stale = contracts::publish(&root, check, &files);
    if check && !stale.is_empty() {
        eprintln!(
            "Stale contract; run pnpm contracts:generate:\n{}",
            stale.join("\n")
        );
        std::process::exit(1);
    }
    println!(
        "{} {} contract files",
        if check { "Verified" } else { "Wrote" },
        files.len()
    );
}
