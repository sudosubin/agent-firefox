//! fixtures/wire.json agrees with the Serde DTOs and JSON Schema; CLI requests conform; `contracts/` is current.
mod common;

use agent_firefox::contracts;
use common::*;
use jsonschema::{Draft, Registry, Validator};
use serde_json::{Map, Value, json};
use std::{collections::HashMap, fs, sync::OnceLock};

fn read_json(relative: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(root().join(relative)).unwrap()).unwrap()
}

/// Every keyword draft-07 defines (validation, applicators, annotations, core).
const DRAFT7_KEYWORDS: &[&str] = &[
    "$id",
    "$schema",
    "$ref",
    "$comment",
    "title",
    "description",
    "default",
    "readOnly",
    "writeOnly",
    "examples",
    "multipleOf",
    "maximum",
    "exclusiveMaximum",
    "minimum",
    "exclusiveMinimum",
    "maxLength",
    "minLength",
    "pattern",
    "additionalItems",
    "items",
    "maxItems",
    "minItems",
    "uniqueItems",
    "contains",
    "maxProperties",
    "minProperties",
    "required",
    "additionalProperties",
    "definitions",
    "properties",
    "patternProperties",
    "dependencies",
    "propertyNames",
    "const",
    "enum",
    "type",
    "format",
    "contentMediaType",
    "contentEncoding",
    "if",
    "then",
    "else",
    "allOf",
    "anyOf",
    "oneOf",
    "not",
];
/// Formats the schema may use: draft-07's, plus schemars' "double".
const FORMATS: &[&str] = &["double", "date-time", "uri", "email"];

/// Fails on what Ajv strict mode rejects: unknown keywords/formats, `additionalItems` without tuple `items`.
fn assert_strict(schema: &Value, at: &str) {
    match schema {
        Value::Object(map) => {
            for (key, value) in map {
                let path = format!("{at}/{key}");
                assert!(
                    DRAFT7_KEYWORDS.contains(&key.as_str()),
                    "Unknown keyword {path}"
                );
                match key.as_str() {
                    "properties" | "definitions" | "patternProperties" | "dependencies" => {
                        for (name, child) in value.as_object().unwrap() {
                            assert_strict(child, &format!("{path}/{name}"));
                        }
                    }
                    "format" => assert!(
                        FORMATS.contains(&value.as_str().unwrap()),
                        "Unknown format {path}: {value}"
                    ),
                    "additionalItems" => {
                        assert!(map["items"].is_array(), "Ignored additionalItems at {path}")
                    }
                    "enum" | "const" | "required" | "examples" | "default" => {}
                    _ if value.is_object() || value.is_array() => assert_strict(value, &path),
                    _ => {}
                }
            }
        }
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                assert_strict(item, &format!("{at}/{index}"));
            }
        }
        _ => {}
    }
}

/// A validator for each DTO (`#/definitions/NAME`) and for the `WireContract` root.
struct Schemas {
    validators: HashMap<String, Validator>,
}
impl Schemas {
    /// Built once per test binary.
    fn get() -> &'static (Self, Value) {
        static SCHEMAS: OnceLock<(Schemas, Value)> = OnceLock::new();
        SCHEMAS.get_or_init(Self::load)
    }
    fn load() -> (Self, Value) {
        let schema = read_json("contracts/schema/wire.schema.json");
        assert_strict(&schema, "#");
        let id = schema["$id"].as_str().unwrap().to_owned();
        let registry = Registry::new()
            .add(id.as_str(), schema.clone())
            .unwrap()
            .prepare()
            .unwrap();
        let mut names: Vec<String> = schema["definitions"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        names.push("WireContract".into());
        let validators = names
            .into_iter()
            .map(|name| {
                let target = if name == "WireContract" {
                    id.clone()
                } else {
                    format!("{id}#/definitions/{name}")
                };
                let validator = jsonschema::options()
                    .with_draft(Draft::Draft7)
                    .with_registry(&registry)
                    // Parsed JSON numbers are always finite, so Ajv's double check always holds.
                    .with_format("double", |_: &str| true)
                    .should_validate_formats(true)
                    .should_ignore_unknown_formats(false)
                    .build(&json!({"$ref": target}))
                    .unwrap_or_else(|e| panic!("Schema {name}: {e}"));
                (name, validator)
            })
            .collect();
        (Self { validators }, schema)
    }
    fn names(&self) -> Vec<String> {
        let mut names: Vec<_> = self.validators.keys().cloned().collect();
        names.sort();
        names
    }
    fn valid(&self, name: &str, value: &Value) -> bool {
        self.validators
            .get(name)
            .unwrap_or_else(|| panic!("Missing schema: {name}"))
            .is_valid(value)
    }
}

/// Equal JSON, with numbers compared by value (1 == 1.0), as JavaScript compares them.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn one_corpus_agrees_across_rust_serde_and_the_json_schema_with_every_dto_covered() {
    let (schemas, schema) = Schemas::get();
    let mut registered: Vec<String> = contracts::names().into_iter().map(Into::into).collect();
    registered.sort();
    assert_eq!(
        registered,
        schemas.names(),
        "DTO registry and schema differ"
    );
    let mut cases: Vec<Value> =
        serde_json::from_value(read_json("packages/cli/tests/fixtures/wire.json")).unwrap();
    let first_valid = |name: &str| {
        cases
            .iter()
            .find(|c| c["type"] == name && c["valid"] == true)
            .map(|c| c["value"].clone())
            .unwrap_or_else(|| panic!("Missing valid fixture {name}"))
    };
    let inventory: Map<String, Value> = schema["properties"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(key, property)| {
            let name = property["$ref"]
                .as_str()
                .unwrap()
                .rsplit('/')
                .next()
                .unwrap();
            (key.clone(), first_valid(name))
        })
        .collect();
    cases.push(json!({"type": "WireContract", "valid": true, "value": inventory}));
    for name in schemas.names() {
        assert!(
            cases
                .iter()
                .any(|c| c["type"] == name && c["valid"] == true),
            "No valid fixture for {name}"
        );
    }
    for case in &cases {
        let (name, expected) = (case["type"].as_str().unwrap(), case["valid"] == true);
        assert_eq!(
            schemas.valid(name, &case["value"]),
            expected,
            "JSON Schema: {case}"
        );
        let decoded = contracts::roundtrip(name, case["value"].clone());
        assert_eq!(decoded.is_ok(), expected, "Serde: {case} → {decoded:?}");
        if let Ok(value) = decoded {
            assert!(
                same(&value, &case["value"]),
                "Serde wire rename/optional-field drift: {case} → {value}"
            );
            assert!(
                schemas.valid(name, &value),
                "Rust serialization rejected by the schema: {value}"
            );
        }
    }
}

#[test]
fn real_cli_producer_requests_conform_to_the_dto_schemas_without_a_browser_or_mutation_replay() {
    let (schemas, _) = Schemas::get();
    let broker = Broker::new(|_| json!({"success": true, "data": {"value": "fixture"}}));
    let commands: &[&[&str]] = &[
        &["get", "title"],
        &["click", "@e1"],
        &["type", "#field", "hello"],
        &["snapshot", "--delta"],
        &[
            "--profile",
            "Fixture",
            "--container",
            "work",
            "--session",
            "task",
            "get",
            "url",
        ],
        &[
            "--tab",
            "docs",
            "--allowed-domains",
            "a.test,*.b.test",
            "drag",
            "@e1",
            "@e2",
        ],
        &["click", "#save"],
        &["cookies", "set", "name", "value"],
    ];
    for argv in commands {
        let args: Vec<&str> = ["--json"].iter().chain(argv.iter()).copied().collect();
        let result = broker.run(&args);
        assert_eq!(result.status, 0, "{argv:?}: {result:?}");
    }
    let calls = broker.calls();
    assert_eq!(calls.len(), commands.len());
    for (index, call) in calls.iter().enumerate() {
        assert!(schemas.valid("Request", call), "Request: {call}");
        assert!(contracts::roundtrip("Request", call.clone()).is_ok());
        // Router::prepare drops client-only metadata and adds these two fields.
        let mut rpc = call.clone();
        rpc.as_object_mut().unwrap().remove("role");
        rpc["type"] = json!("rpc");
        rpc["id"] = json!(format!("owned:{index}"));
        assert!(schemas.valid("Rpc", &rpc), "Rpc: {rpc}");
        let decoded = contracts::roundtrip("Rpc", rpc.clone());
        assert!(decoded.is_ok(), "Rpc: {rpc} → {decoded:?}");
    }
}

#[test]
fn generating_the_contract_twice_yields_identical_files_equal_to_the_committed_ones() {
    let (first, second) = (temp_dir(), temp_dir());
    let files = contracts::contract();
    contracts::publish(first.path(), false, &files);
    contracts::publish(second.path(), false, &contracts::contract());
    for (relative, _) in &files {
        assert_eq!(
            fs::read(first.path().join(relative)).unwrap(),
            fs::read(second.path().join(relative)).unwrap(),
            "{relative}"
        );
    }
    let stale = contracts::publish(&root(), true, &files);
    assert!(
        stale.is_empty(),
        "Stale contract; run pnpm contracts:generate: {stale:?}"
    );
}

#[test]
fn publishing_detects_stale_and_obsolete_files_without_editing_them_and_repairs_only_its_tree() {
    let directory = temp_dir();
    let root = directory.path();
    let files = contracts::contract();
    assert_eq!(
        contracts::publish(root, false, &files),
        [
            "contracts/schema/wire.schema.json",
            "contracts/constants.json"
        ]
    );
    assert!(contracts::publish(root, true, &files).is_empty());
    assert!(contracts::publish(root, false, &files).is_empty());
    let constants = root.join("contracts/constants.json");
    fs::write(&constants, "{}\n").unwrap();
    assert_eq!(
        contracts::publish(root, true, &files),
        ["contracts/constants.json"]
    );
    assert_eq!(fs::read_to_string(&constants).unwrap(), "{}\n");
    contracts::publish(root, false, &files);
    assert_eq!(fs::read_to_string(&constants).unwrap(), files[1].1);
    let obsolete = root.join("contracts/schema/obsolete.json");
    fs::write(&obsolete, "{}").unwrap();
    assert_eq!(
        contracts::publish(root, true, &files),
        ["contracts/schema/obsolete.json"]
    );
    assert!(obsolete.exists());
    contracts::publish(root, false, &files);
    assert!(!obsolete.exists());
    let outside = root.join("packages/other.json");
    fs::create_dir_all(outside.parent().unwrap()).unwrap();
    fs::write(&outside, "{}").unwrap();
    assert!(contracts::publish(root, true, &files).is_empty());
    assert!(outside.exists());
}
