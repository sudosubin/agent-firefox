//! batch: up to 20 commands in one extension request.
use crate::{
    cli::{Flags, Invocation, Wire, parse_operands},
    commands::spec::{batch_allowed, name},
    files,
    protocol::{
        Result,
        dto::{Args, BatchCommand, some},
        invalid, require,
    },
};

const REFUSED: &str = "Batch items cannot set global options or run in the CLI";
/// Shell-like word splitting for one stdin batch line (quotes and backslashes).
pub(super) fn words(line: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    let mut word = String::new();
    let (mut quote, mut started, mut chars) = (None, false, line.chars());
    while let Some(c) = chars.next() {
        match (quote, c) {
            (None, '\\') | (Some('"'), '\\') => {
                word.extend(chars.next());
                started = true;
            }
            (None, '\'' | '"') => {
                quote = Some(c);
                started = true;
            }
            (Some(q), c) if c == q => quote = None,
            (None, c) if c.is_whitespace() => {
                if started {
                    out.push(std::mem::take(&mut word));
                    started = false;
                }
            }
            (_, c) => {
                word.push(c);
                started = true;
            }
        }
    }
    require(quote.is_none(), "Unterminated quote in batch line")?;
    if started {
        out.push(word);
    }
    Ok(out)
}
pub(super) fn stdin() -> Result<Vec<Vec<String>>> {
    // Refused past 1 MiB: a silent cut could turn the last line into another command.
    let text = files::read_limited(std::io::stdin(), 1024 * 1024, "Batch input exceeds 1 MiB")?;
    if text.trim_start().starts_with('[') {
        return json(&text);
    }
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| words(l.strip_prefix("agent-firefox ").unwrap_or(l)))
        .collect()
}
/// `[["open","URL"],["click","@e1"]]`.
pub(super) fn json(text: &str) -> Result<Vec<Vec<String>>> {
    serde_json::from_str(text).map_err(|_| invalid("Batch requires JSON argv arrays"))
}
pub(super) fn batch(rows: Vec<Vec<String>>) -> Result<Wire> {
    require(
        !rows.is_empty() && rows.len() <= 20,
        "Batch accepts 1..20 argv arrays",
    )?;
    let mut commands = Vec::with_capacity(rows.len());
    for row in rows {
        require(
            !row.is_empty() && row[0] != "batch",
            "Unsupported batch command",
        )?;
        let Invocation::Run(child) = parse_operands(&row, &Flags::default(), REFUSED)? else {
            return Err(invalid("Unsupported batch command"));
        };
        require(batch_allowed(child.command), "Unsupported batch command")?;
        require(child.run.is_none(), REFUSED)?;
        commands.push(BatchCommand {
            command: child.command.into(),
            args: child.args,
        });
    }
    Ok(Wire::new(
        name::BATCH,
        Args {
            commands: some(commands),
            ..Args::default()
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stdin_batch_lines_split_like_a_shell() {
        assert_eq!(
            words(r##"fill "#q" "a b" it\'s 'x y'"##).unwrap(),
            ["fill", "#q", "a b", "it's", "x y"]
        );
        assert!(words("click \"open").is_err());
    }
}
