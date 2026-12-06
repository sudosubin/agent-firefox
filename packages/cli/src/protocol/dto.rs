//! Canonical wire DTOs. Results are forwarded as raw JSON, so result-side shapes are schema-only.
use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Optional<T>(pub Option<T>);
impl<T> Default for Optional<T> {
    fn default() -> Self {
        Self(None)
    }
}
impl<T> Optional<T> {
    pub fn is_none(&self) -> bool {
        self.0.is_none()
    }
    pub fn get(&self) -> Option<&T> {
        self.0.as_ref()
    }
}
impl<T> From<Option<T>> for Optional<T> {
    fn from(value: Option<T>) -> Self {
        Self(value)
    }
}
/// Present wire value; `Optional::default()` is omission.
pub fn some<T>(value: impl Into<T>) -> Optional<T> {
    Optional(Some(value.into()))
}
impl<'de, T: Deserialize<'de>> Deserialize<'de> for Optional<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        // Missing fields use Default. Present null is not the same as omission.
        T::deserialize(d).map(|value| Self(Some(value)))
    }
}
impl<T: JsonSchema> JsonSchema for Optional<T> {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        T::schema_name()
    }
    fn inline_schema() -> bool {
        true
    }
    fn json_schema(g: &mut schemars::SchemaGenerator) -> schemars::Schema {
        T::json_schema(g)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "u64", into = "u64")]
pub struct SafeInteger(pub u64);
impl SafeInteger {
    pub const MAX: u64 = 9_007_199_254_740_991;
}
impl TryFrom<u64> for SafeInteger {
    type Error = &'static str;
    fn try_from(value: u64) -> std::result::Result<Self, Self::Error> {
        if value <= Self::MAX {
            Ok(Self(value))
        } else {
            Err("integer exceeds JavaScript safe range")
        }
    }
}
impl From<SafeInteger> for u64 {
    fn from(value: SafeInteger) -> Self {
        value.0
    }
}
impl JsonSchema for SafeInteger {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "SafeInteger".into()
    }
    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({"type":"integer","minimum":0,"maximum":Self::MAX})
    }
}

// Serialized and checked as the plain value.
macro_rules! literal {
    ($(#[$meta:meta])* $name:ident, $expected:expr, $owned:ty) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq)]
        pub struct $name;
        impl Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
                $expected.serialize(s)
            }
        }
        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
                match <$owned>::deserialize(d) {
                    Ok(value) if value == $expected => Ok(Self),
                    _ => Err(serde::de::Error::custom("incorrect wire discriminant")),
                }
            }
        }
        impl JsonSchema for $name {
            fn schema_name() -> std::borrow::Cow<'static, str> { stringify!($name).into() }
            fn inline_schema() -> bool { true }
            fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
                schemars::json_schema!({"const": $expected})
            }
        }
    };
}
literal!(Yes, true, bool);
literal!(No, false, bool);
literal!(Client, "client", String);
literal!(RpcTag, "rpc", String);
literal!(HelloTag, "hello", String);
literal!(ResultTag, "result", String);

macro_rules! optional {
    ($name:ident { $($field:ident: $ty:ty),* $(,)? }) => {
        #[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        pub struct $name {
            $(#[serde(default, skip_serializing_if = "Optional::is_none")]
            pub $field: Optional<$ty>),*
        }
    };
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SameSite {
    NoRestriction,
    Lax,
    Strict,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    Png,
    Jpeg,
}
/// Whether a failed command may still have had an effect.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum EffectState {
    None,
    Unknown,
}
impl EffectState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FileSpec {
    pub name: String,
    pub size: SafeInteger,
    pub r#type: String,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CookieInput {
    pub name: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub path: Optional<String>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub secure: Optional<bool>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub http_only: Optional<bool>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub same_site: Optional<SameSite>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub expiration_date: Optional<f64>,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Failure {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub effect_state: Optional<EffectState>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub details: Optional<Map<String, Value>>,
}
optional!(ActionPolicy {
    allow: Vec<String>,
    deny: Vec<String>,
});
// These are shape DTOs, not a replacement for command-specific semantic checks.
optional!(Args {
    url: String, selector: String, text: String, field: String, attribute: String,
    key: String, values: Vec<String>, state: String, target: String,
    interactive: bool, compact: bool, depth: SafeInteger, full: bool, delta: bool,
    annotate: bool, format: ImageFormat, quality: SafeInteger, frame: SafeInteger,
    name: String, label: String, direction: String, pixels: f64, load: String,
    local_ref: String, local_refs: Vec<String>, document_id: String, timeout: SafeInteger,
    locator: String, action: String, exact: bool, index: SafeInteger, filter: String,
    clear: bool, cookie: CookieInput, storage: String, token: String,
    files: Vec<FileSpec>, index_file: SafeInteger, offset: SafeInteger, data: String,
    commands: Vec<BatchCommand>, handback: bool,
    target_local_ref: String, window: bool,
    headers: BTreeMap<String, String>,
    features: BTreeMap<String, String>, bail: bool,
    // One meaning each; never reuse a field for another command's option.
    id: SafeInteger, port: SafeInteger, from: SafeInteger, to: SafeInteger,
    threshold: SafeInteger, baseline: String, detach: bool, only_dynamic: bool,
    no_navigate: bool, username: String, password: String,
    username_selector: String, password_selector: String,
});
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct BatchCommand {
    pub command: String,
    pub args: Args,
}

// Request and Rpc repeat fields instead of #[serde(flatten)], which breaks deny_unknown_fields.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Request {
    pub role: Client,
    pub protocol: SafeInteger,
    pub command: String,
    pub args: Args,
    pub session: String,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub profile: Optional<String>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub container: Optional<String>,
    /// Command-scoped tab (native ID or session label); selection is unchanged.
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub tab: Optional<String>,
    /// Session navigation/request allow-list; fixed by the first command.
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub allowed_domains: Optional<Vec<String>>,
    /// Paired-client secret; required only when the profile demands pairing.
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub client_token: Optional<String>,
    /// Commands held for confirmation in this session (fixed at start).
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub confirm_actions: Optional<Vec<String>>,
    /// Allow or deny list of commands for this session (fixed at start).
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub action_policy: Optional<ActionPolicy>,
    pub timeout: SafeInteger,
    pub deadline: SafeInteger,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Rpc {
    pub r#type: RpcTag,
    pub id: String,
    pub protocol: SafeInteger,
    pub command: String,
    pub args: Args,
    pub session: String,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub profile: Optional<String>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub container: Optional<String>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub tab: Optional<String>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub allowed_domains: Optional<Vec<String>>,
    /// Paired-client secret; required only when the profile demands pairing.
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub client_token: Optional<String>,
    /// Commands held for confirmation in this session (fixed at start).
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub confirm_actions: Optional<Vec<String>>,
    /// Allow or deny list of commands for this session (fixed at start).
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub action_policy: Optional<ActionPolicy>,
    pub timeout: SafeInteger,
    pub deadline: SafeInteger,
}
impl Rpc {
    pub fn from_request(request: Request, id: String) -> Self {
        Self {
            r#type: RpcTag,
            id,
            protocol: request.protocol,
            command: request.command,
            args: request.args,
            session: request.session,
            profile: request.profile,
            container: request.container,
            tab: request.tab,
            allowed_domains: request.allowed_domains,
            client_token: request.client_token,
            confirm_actions: request.confirm_actions,
            action_policy: request.action_policy,
            timeout: request.timeout,
            deadline: request.deadline,
        }
    }
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub version: String,
    pub origin: String,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Hello {
    pub r#type: HelloTag,
    pub protocol: SafeInteger,
    pub profile: Profile,
    pub sessions: Vec<String>,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Success {
    pub success: Yes,
    pub data: Value,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FailureEnvelope {
    pub success: No,
    pub error: Failure,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum ResultEnvelope {
    Success(Success),
    Failure(FailureEnvelope),
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct NativeResult {
    pub r#type: ResultTag,
    pub id: String,
    pub response: ResultEnvelope,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SnapshotEntry {
    pub local_ref: String,
    pub role: String,
    pub name: String,
    pub depth: SafeInteger,
    pub states: Vec<String>,
    #[serde(default, skip_serializing_if = "Optional::is_none", rename = "box")]
    pub box_: Optional<Rect>,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DocumentSnapshot {
    pub document_id: String,
    pub entries: Vec<SnapshotEntry>,
    pub truncated: bool,
    pub visited: SafeInteger,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Measurement {
    pub document_id: String,
    pub width: f64,
    pub height: f64,
    pub viewport_width: f64,
    pub viewport_height: f64,
    pub scroll_x: f64,
    pub scroll_y: f64,
    #[serde(default, skip_serializing_if = "Optional::is_none", rename = "box")]
    pub box_: Optional<Rect>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub local_ref: Optional<String>,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FrameGeometry {
    pub document_id: String,
    pub width: f64,
    pub height: f64,
    pub viewport_width: f64,
    pub viewport_height: f64,
    pub scroll_x: f64,
    pub scroll_y: f64,
    #[serde(default, skip_serializing_if = "Optional::is_none", rename = "box")]
    pub box_: Optional<Rect>,
    #[serde(default, skip_serializing_if = "Optional::is_none")]
    pub local_ref: Optional<String>,
    pub content: Rect,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ContentSuccess {
    pub ok: Yes,
    pub data: Value,
}
/// Result-side shape: schema export and conformance only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ContentFailure {
    pub ok: No,
    pub error: Failure,
}
// One typed inventory makes every public shape reachable for schema/TS export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct WireContract {
    pub args: Args,
    pub request: Request,
    pub rpc: Rpc,
    pub hello: Hello,
    pub result: NativeResult,
    pub document_snapshot: DocumentSnapshot,
    pub measurement: Measurement,
    pub frame_geometry: FrameGeometry,
    pub content_success: ContentSuccess,
    pub content_failure: ContentFailure,
    pub cookie: CookieInput,
    pub action_policy: ActionPolicy,
    pub same_site: SameSite,
    pub image_format: ImageFormat,
    pub effect_state: EffectState,
}
