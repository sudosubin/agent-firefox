//! skills list/get/path: the bundled guide, which always matches this CLI.
use crate::{
    cli::Parsed,
    commands::store::{dir, write_private},
    protocol::*,
};
use serde_json::{Value, json};

/// The core usage guide: setup, the snapshot loop, tabs, hand-offs, safety.
const SKILL: &str = include_str!("../../../skill/SKILL.md");
/// Details loaded with `skills get core --ref NAME`.
const SKILL_REFERENCES: &[(&str, &str)] = &[
    ("input", include_str!("../../../skill/references/input.md")),
    ("tabs", include_str!("../../../skill/references/tabs.md")),
    ("data", include_str!("../../../skill/references/data.md")),
    ("more", include_str!("../../../skill/references/more.md")),
];

const NAME: &str = "core";

fn references() -> Vec<&'static str> {
    SKILL_REFERENCES.iter().map(|(name, _)| *name).collect()
}
pub(crate) fn list(_: &Parsed) -> Result<Value> {
    Ok(json!({"skills": [{
        "name": NAME,
        "description": "Usage guide: setup, the snapshot loop, tabs, hand-offs, safety",
        "references": references(),
    }]}))
}
/// `get core`: the guide; `--ref NAME`: only those references; `--full`: the guide and every reference.
pub(crate) fn get(p: &Parsed) -> Result<Value> {
    let names = p.args.values.get().cloned().unwrap_or_default();
    let (refs, full) = (&p.local.refs, p.local.full);
    require(
        p.local.all || !names.is_empty(),
        "skills get needs a name or --all",
    )?;
    require(names.iter().all(|n| n == NAME), "Available skills: core")?;
    if let Some(unknown) = refs.iter().find(|r| !references().contains(&r.as_str())) {
        return Err(invalid(format!(
            "Unknown reference {unknown:?}; available: {}",
            references().join(", ")
        )));
    }
    let mut parts = Vec::new();
    if refs.is_empty() {
        parts.push(SKILL);
    }
    let mut loaded = Vec::new();
    for (reference, text) in SKILL_REFERENCES {
        if full || refs.iter().any(|r| r == reference) {
            parts.push(text);
            loaded.push(*reference);
        }
    }
    Ok(json!({"name": NAME, "references": loaded, "skill": parts.join("\n")}))
}
/// Writes the bundled skill to `~/.agent-firefox/skills/core` and prints that directory.
pub(crate) fn path(p: &Parsed) -> Result<Value> {
    require(
        p.name.as_deref().is_none_or(|n| n == NAME),
        "Available skills: core",
    )?;
    let root = dir("skills/core")?;
    write_private(&root.join("SKILL.md"), SKILL.as_bytes())?;
    let refs = dir("skills/core/references")?;
    for (reference, text) in SKILL_REFERENCES {
        write_private(&refs.join(format!("{reference}.md")), text.as_bytes())?;
    }
    Ok(json!({"path": root}))
}
