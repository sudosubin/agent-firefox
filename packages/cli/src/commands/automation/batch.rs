//! batch: up to 20 commands in one extension request.
use crate::{
    cli::{Global, Invocation, Wire, parse_with_globals},
    commands::spec::{batch_allowed, name},
    files,
    protocol::{
        Result,
        dto::{Args, BatchCommand, some},
        invalid, require,
    },
};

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
pub(super) fn stdin() -> Result<String> {
    // Refused past 1 MiB: a silent cut could turn the last line into another command.
    let text = files::read_limited(std::io::stdin(), 1024 * 1024, "Batch input exceeds 1 MiB")?;
    if text.trim_start().starts_with('[') {
        return Ok(text);
    }
    let rows = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| words(l.strip_prefix("agent-firefox ").unwrap_or(l)))
        .collect::<Result<Vec<_>>>()?;
    Ok(serde_json::to_string(&rows)?)
}
pub(super) fn batch(text: &str) -> Result<Wire> {
    let rows: Vec<Vec<String>> =
        serde_json::from_str(text).map_err(|_| invalid("Batch requires JSON argv arrays"))?;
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
        let (global, Invocation::Run(child)) = parse_with_globals(&row)? else {
            return Err(invalid("Unsupported batch command"));
        };
        require(batch_allowed(child.command), "Unsupported batch command")?;
        require(
            global == Global::default() && child.run.is_none(),
            "Batch items cannot set global options or run in the CLI",
        )?;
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
