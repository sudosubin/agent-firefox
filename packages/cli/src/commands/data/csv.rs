//! extract --format csv.
use crate::{cli::Parsed, commands::spec::name, protocol::*};
use serde_json::{Value, json};
use std::fmt::Write;

fn render(data: &Value) -> String {
    let mut rows: Vec<&[Value]> = Vec::new();
    if data["kind"] == "table" {
        if let Some(h) = data["headers"].as_array().filter(|h| !h.is_empty()) {
            rows.push(h.as_slice());
        }
        rows.extend(
            data["rows"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_array)
                .map(Vec::as_slice),
        );
    } else if let Some(items) = data["items"].as_array() {
        rows.extend(items.iter().map(std::slice::from_ref));
    }
    let mut writer = csv::WriterBuilder::new()
        .quote_style(csv::QuoteStyle::Always)
        .terminator(csv::Terminator::CRLF)
        .flexible(true)
        .from_writer(Vec::new());
    let mut scratch = String::new();
    for row in rows {
        // Writing to memory cannot fail.
        let _ = row.iter().try_for_each(|cell| match cell {
            Value::String(text) => write_cell(&mut writer, text),
            _ => {
                scratch.clear();
                // Writing a Value to a String cannot fail.
                let _ = write!(scratch, "{cell}");
                write_cell(&mut writer, &scratch)
            }
        });
        let _ = writer.write_record(None::<&[u8]>);
    }
    let mut bytes = writer.into_inner().unwrap_or_default();
    while bytes.ends_with(b"\r\n") {
        bytes.truncate(bytes.len() - 2);
    }
    String::from_utf8(bytes).unwrap_or_default()
}
/// One field, with a formula prefix neutralised.
fn write_cell(writer: &mut csv::Writer<Vec<u8>>, text: &str) -> csv::Result<()> {
    if is_formula(text) {
        // QuoteStyle::Always quotes the field, so "'" plus text is one field.
        let mut field = String::with_capacity(text.len() + 1);
        field.push('\'');
        field.push_str(text);
        writer.write_field(field)
    } else {
        writer.write_field(text)
    }
}
/// Spreadsheet formula prefixes become literal text.
fn is_formula(text: &str) -> bool {
    text.starts_with(['=', '+', '@', '-', '\t', '\r'])
}
/// extract --format csv: the extracted rows, also as CSV.
pub(crate) fn extract(p: &Parsed) -> Result<Value> {
    let mut data = p.request(name::EXTRACT, p.args.clone())?;
    let csv = render(&data);
    if data.is_null() {
        data = json!({});
    }
    // IndexMut panics on other non-objects; the reply is untrusted.
    data.as_object_mut()
        .ok_or_else(|| Error::new("invalid_protocol", "Invalid extract response"))?
        .insert("csv".into(), Value::String(csv));
    Ok(data)
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn csv_quotes_and_neutralizes_formula_cells() {
        let table = json!({"kind":"table","headers":["a,b","title"],"rows":[["=formula","a\"b"],["@cmd","line\nbreak"]]});
        assert_eq!(
            render(&table),
            "\"a,b\",\"title\"\r\n\"'=formula\",\"a\"\"b\"\r\n\"'@cmd\",\"line\nbreak\""
        );
        assert_eq!(
            render(&json!({"kind":"list","items":["-1","+SUM(A1)","safe"]})),
            "\"'-1\"\r\n\"'+SUM(A1)\"\r\n\"safe\""
        );
    }
}
