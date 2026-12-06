//! HAR 1.2 export, serialised from the borrowed capture reply straight into the private file.
use crate::{
    cli::Parsed,
    commands::spec::name,
    files::{self, AtomicFile},
    protocol::{
        dto::{Args, some},
        *,
    },
};
use serde::{Serialize, Serializer};
use serde_json::{Value, json};
use std::io::{self, BufWriter, Write};

/// RFC 3339 UTC timestamp for epoch milliseconds (proleptic Gregorian).
pub(crate) fn iso8601(ms: f64) -> String {
    // Saturating cast; NaN and negatives clamp to the epoch.
    let total = ms.max(0.0) as i64;
    let (days, rem) = (total.div_euclid(86_400_000), total.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        rem / 60_000 % 60,
        rem / 1000 % 60,
        rem % 1000
    )
}

/// Missing header lists export as `[]`.
static NO_HEADERS: Value = Value::Array(Vec::new());
const COMMENT: &str = "Captured by agent-firefox: no timing breakdown; credential headers and secret-looking query values redacted.";

// Field order is the HAR output order (serde_json `preserve_order`).
#[derive(Serialize)]
struct Har<'a> {
    log: Log<'a>,
}
#[derive(Serialize)]
struct Log<'a> {
    version: &'static str,
    creator: Creator,
    pages: [(); 0],
    entries: Entries<'a>,
    comment: &'static str,
}
#[derive(Serialize)]
struct Creator {
    name: &'static str,
    version: &'static str,
}
/// Entries converted one at a time while serialising.
struct Entries<'a>(&'a [Value]);
impl Serialize for Entries<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.collect_seq(self.0.iter().map(Entry::new))
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    started_date_time: String,
    time: f64,
    request: Request<'a>,
    response: Response<'a>,
    cache: Empty,
    timings: Timings,
    #[serde(rename = "_resourceType")]
    resource_type: &'a Value,
    #[serde(rename = "_state")]
    state: &'a Value,
    #[serde(rename = "_error")]
    error: &'a Value,
    #[serde(rename = "_fromCache")]
    from_cache: &'a Value,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a> {
    method: &'a Value,
    url: &'a Value,
    http_version: &'static str,
    cookies: [(); 0],
    headers: &'a Value,
    query_string: [(); 0],
    headers_size: i8,
    body_size: i8,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Response<'a> {
    status: u64,
    status_text: &'static str,
    http_version: &'static str,
    cookies: [(); 0],
    headers: &'a Value,
    content: Content<'a>,
    #[serde(rename = "redirectURL")]
    redirect_url: &'static str,
    headers_size: i8,
    body_size: i8,
}
#[derive(Serialize)]
struct Empty {}
#[derive(Serialize)]
struct Timings {
    send: u8,
    wait: f64,
    receive: u8,
}
#[derive(Serialize)]
#[serde(untagged)]
enum Content<'a> {
    #[serde(rename_all = "camelCase")]
    Missing { size: i8, mime_type: &'static str },
    #[serde(rename_all = "camelCase")]
    Captured {
        size: &'a Value,
        mime_type: &'a Value,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        encoding: Option<&'static str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        comment: Option<&'static str>,
    },
}

impl<'a> Content<'a> {
    fn new(body: &'a Value) -> Self {
        if body.is_null() {
            return Self::Missing {
                size: -1,
                mime_type: "",
            };
        }
        let (text, encoding) = match (body["text"].as_str(), body["base64"].as_str()) {
            (Some(text), _) => (Some(text), None),
            (None, Some(data)) => (Some(data), Some("base64")),
            (None, None) => (None, None),
        };
        Self::Captured {
            size: &body["size"],
            mime_type: &body["mimeType"],
            text,
            encoding,
            comment: (body["truncated"] == true).then_some("truncated at 256 KiB"),
        }
    }
}
impl<'a> Entry<'a> {
    fn new(entry: &'a Value) -> Self {
        let time = entry["durationMs"].as_f64().unwrap_or(0.0);
        let headers = |key| entry.get(key).unwrap_or(&NO_HEADERS);
        Self {
            started_date_time: iso8601(entry["startedAt"].as_f64().unwrap_or(0.0)),
            time,
            request: Request {
                method: &entry["method"],
                url: &entry["url"],
                http_version: "",
                cookies: [],
                headers: headers("requestHeaders"),
                query_string: [],
                headers_size: -1,
                body_size: -1,
            },
            response: Response {
                status: entry["status"].as_u64().unwrap_or(0),
                status_text: "",
                http_version: "",
                cookies: [],
                headers: headers("responseHeaders"),
                content: Content::new(&entry["body"]),
                redirect_url: "",
                headers_size: -1,
                body_size: -1,
            },
            cache: Empty {},
            timings: Timings {
                send: 0,
                wait: time,
                receive: 0,
            },
            resource_type: &entry["type"],
            state: &entry["state"],
            error: &entry["error"],
            from_cache: &entry["fromCache"],
        }
    }
}

/// HAR 1.2 log; headers and bodies only if captured (network har start), credentials redacted.
fn har(requests: &[Value]) -> Har<'_> {
    Har {
        log: Log {
            version: "1.2",
            creator: Creator {
                name: "agent-firefox",
                version: VERSION,
            },
            pages: [],
            entries: Entries(requests),
            comment: COMMENT,
        },
    }
}

/// `io::Write` over the atomic file, for buffered streaming serialisation.
struct Sink<'a>(&'a mut AtomicFile);
impl Write for Sink<'_> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.0
            .write(data)
            .map_err(|e| io::Error::other(e.message))?;
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub fn write_har(data: &Value, path: &str, overwrite: bool) -> Result<Value> {
    let requests = data["requests"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut file = AtomicFile::new(path, overwrite)?;
    let mut out = BufWriter::with_capacity(64 * 1024, Sink(&mut file));
    serde_json::to_writer_pretty(&mut out, &har(requests)).map_err(|e| {
        // A write failure is an I/O error, not a usage error.
        if e.is_io() {
            Error::from(io::Error::from(e))
        } else {
            e.into()
        }
    })?;
    out.flush()?;
    drop(out);
    Ok(json!({"path": file.commit()?, "entries": requests.len(), "coverage": data["coverage"]}))
}
/// `network har stop PATH`: export the capture, then stop it.
pub(crate) fn stop(p: &Parsed, path: &str, overwrite: bool) -> Result<Value> {
    files::assert_output(path, overwrite)?;
    let all = Args {
        full: some(true),
        ..Args::default()
    };
    let data = p.request(name::NETWORK_REQUESTS, all)?;
    let written = write_har(&data, path, overwrite)?;
    p.request(name::NETWORK_HAR_STOP, Args::default())?;
    Ok(written)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn log(data: Value) -> Value {
        let requests = data["requests"].as_array().cloned().unwrap_or_default();
        serde_json::to_value(har(&requests)).unwrap()
    }
    #[test]
    fn har_is_well_formed_metadata() {
        assert_eq!(iso8601(0.0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso8601(1_763_545_200_123.0), "2025-11-19T09:40:00.123Z");
        assert_eq!(iso8601(f64::NAN), "1970-01-01T00:00:00.000Z");
        let log = log(
            json!({"requests":[{"url":"https://a.test/","method":"GET","type":"main_frame","startedAt":0.0,"durationMs":12.5,"status":200,"state":"complete"}]}),
        );
        assert_eq!(log["log"]["version"], "1.2");
        assert_eq!(log["log"]["entries"][0]["response"]["status"], 200);
        assert_eq!(log["log"]["entries"][0]["time"], 12.5);
        let full = self::log(
            json!({"requests":[{"url":"u","method":"GET","startedAt":0.0,"requestHeaders":[{"name":"Accept","value":"*/*"}],"body":{"size":2,"mimeType":"application/json","text":"{}","truncated":false}}]}),
        );
        let entry = &full["log"]["entries"][0];
        assert_eq!(entry["request"]["headers"][0]["name"], "Accept");
        assert_eq!(entry["response"]["content"]["text"], "{}");
    }
    /// Pins the byte-for-byte output layout.
    #[test]
    fn har_layout_is_stable() {
        let requests = json!([
            {"url":"u","method":"GET","startedAt":1.0,"durationMs":3,"status":200,"type":"xhr","fromCache":false},
            {"url":"v","method":"POST","responseHeaders":null,"body":{"size":3,"mimeType":"image/png","base64":"AAA","truncated":true}}
        ]);
        let text = serde_json::to_string(&har(requests.as_array().unwrap())).unwrap();
        let expected = concat!(
            r#"{"log":{"version":"1.2","creator":{"name":"agent-firefox","version":""#,
            env!("CARGO_PKG_VERSION"),
            r#""},"pages":[],"entries":["#,
            r#"{"startedDateTime":"1970-01-01T00:00:00.001Z","time":3.0,"request":{"method":"GET","url":"u","httpVersion":"","cookies":[],"headers":[],"queryString":[],"headersSize":-1,"bodySize":-1},"response":{"status":200,"statusText":"","httpVersion":"","cookies":[],"headers":[],"content":{"size":-1,"mimeType":""},"redirectURL":"","headersSize":-1,"bodySize":-1},"cache":{},"timings":{"send":0,"wait":3.0,"receive":0},"_resourceType":"xhr","_state":null,"_error":null,"_fromCache":false},"#,
            r#"{"startedDateTime":"1970-01-01T00:00:00.000Z","time":0.0,"request":{"method":"POST","url":"v","httpVersion":"","cookies":[],"headers":[],"queryString":[],"headersSize":-1,"bodySize":-1},"response":{"status":0,"statusText":"","httpVersion":"","cookies":[],"headers":null,"content":{"size":3,"mimeType":"image/png","text":"AAA","encoding":"base64","comment":"truncated at 256 KiB"},"redirectURL":"","headersSize":-1,"bodySize":-1},"cache":{},"timings":{"send":0,"wait":0.0,"receive":0},"_resourceType":null,"_state":null,"_error":null,"_fromCache":null}"#,
            r#"],"comment":"Captured by agent-firefox: no timing breakdown; credential headers and secret-looking query values redacted."}}"#,
        );
        assert_eq!(text, expected);
    }
    #[test]
    fn write_har_streams_pretty_json_to_a_private_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("out.har");
        let data = json!({"requests":[{"url":"u","method":"GET"}],"coverage":"all"});
        let written = write_har(&data, path.to_str().unwrap(), false).unwrap();
        assert_eq!(written["entries"], 1);
        assert_eq!(written["coverage"], "all");
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("{\n  \"log\": {\n"));
        let parsed: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed["log"]["entries"][0]["request"]["url"], "u");
        assert_eq!(
            write_har(&data, path.to_str().unwrap(), false)
                .unwrap_err()
                .code,
            "output_exists"
        );
    }
}
