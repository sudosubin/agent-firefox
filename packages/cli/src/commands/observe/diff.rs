//! diff url / diff screenshot: page and pixel comparisons.
use crate::commands::spec::name;
use crate::{
    cli::Parsed,
    commands::{capture::image::decode_capture, store::write_private},
    protocol::{
        dto::{Args, ImageFormat, SafeInteger, some},
        *,
    },
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Seek},
};

/// Line diff by longest common subsequence (bounded inputs).
fn line_diff<'a>(a: &'a [String], b: &'a [String]) -> Vec<String> {
    // Equal heads are always matched first, so a common prefix cannot change the result.
    let prefix = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[prefix..], &b[prefix..]);
    // Compare small integers, not strings, in the quadratic part.
    let mut ids: HashMap<&str, u32> = HashMap::with_capacity(a.len() + b.len());
    let mut intern = |line: &'a String| {
        let next = ids.len() as u32;
        *ids.entry(line.as_str()).or_insert(next)
    };
    let x: Vec<u32> = a.iter().map(&mut intern).collect();
    let y: Vec<u32> = b.iter().map(&mut intern).collect();
    let (n, m) = (x.len(), y.len());
    // table[i * w + j] = LCS length of x[i..] and y[j..].
    let w = m + 1;
    let mut table = vec![0u32; (n + 1) * w];
    for i in (0..n).rev() {
        let (row, below) = table[i * w..(i + 2) * w].split_at_mut(w);
        for j in (0..m).rev() {
            row[j] = if x[i] == y[j] {
                below[j + 1] + 1
            } else {
                below[j].max(row[j + 1])
            };
        }
    }
    let (mut i, mut j, mut out) = (0, 0, Vec::new());
    while i < n || j < m {
        if i < n && j < m && x[i] == y[j] {
            i += 1;
            j += 1;
        } else if i < n && (j == m || table[(i + 1) * w + j] >= table[i * w + j + 1]) {
            out.push(format!("- {}", a[i]));
            i += 1;
        } else {
            out.push(format!("+ {}", b[j]));
            j += 1;
        }
    }
    out
}
/// The page's snapshot, and its lines without refs for comparing.
fn snapshot_lines(p: &Parsed, url: &str) -> Result<(String, Vec<String>)> {
    p.request(
        name::OPEN,
        Args {
            url: some(url),
            ..Args::default()
        },
    )?;
    let data = p.request(
        name::SNAPSHOT,
        Args {
            interactive: some(false),
            compact: some(true),
            depth: some(SafeInteger(super::SNAPSHOT_DEPTH)),
            ..Args::default()
        },
    )?;
    let snapshot = data["snapshot"].as_str().unwrap_or("").to_owned();
    let lines = snapshot
        .lines()
        .take(2000)
        .map(|line| {
            // Refs differ between pages; compare roles, names and states.
            let trimmed = line.trim_start();
            let indent = &line[..line.len() - trimmed.len()];
            let rest = trimmed
                .split_once(' ')
                .filter(|(r, _)| r.starts_with('@'))
                .map_or(trimmed, |(_, r)| r);
            format!("{indent}{rest}")
        })
        .collect();
    Ok((snapshot, lines))
}
/// agent-browser's `diff url` result: counts under `diff`, the line diff under `snapshot`.
pub(crate) fn diff_url(p: &Parsed, url1: &str, url2: &str) -> Result<Value> {
    let (snapshot1, first) = snapshot_lines(p, url1)?;
    let (snapshot2, second) = snapshot_lines(p, url2)?;
    let diff = line_diff(&first, &second);
    let additions = diff.iter().filter(|l| l.starts_with('+')).count();
    let removals = diff.len() - additions;
    let unchanged = first.len() - removals;
    let changed = !diff.is_empty();
    Ok(json!({
        "diff": {
            "identical": !changed, "additions": additions, "removals": removals,
            "deletions": removals, "unchanged": unchanged, "changed": changed,
        },
        "snapshot": {
            "diff": diff.join("\n"), "additions": additions, "removals": removals,
            "unchanged": unchanged, "changed": changed,
        },
        "url1": url1, "url2": url2, "snapshot1": snapshot1, "snapshot2": snapshot2,
    }))
}
fn invalid_image(_: png::DecodingError) -> Error {
    Error::new("invalid_image", "Expected a PNG image")
}
/// Reads only the PNG header; pixels are decoded later by `rgba`.
fn png_reader<R: BufRead + Seek>(source: R) -> Result<png::Reader<R>> {
    let mut decoder = png::Decoder::new(source);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    decoder.read_info().map_err(invalid_image)
}
/// Decodes the first frame as 8-bit RGBA, expanding in place.
fn rgba<R: BufRead + Seek>(mut reader: png::Reader<R>) -> Result<Vec<u8>> {
    let (width, height) = reader.info().size();
    if u64::from(width) * u64::from(height) > SCREENSHOT_PIXELS as u64 {
        return Err(too_large());
    }
    let size = reader.output_buffer_size().ok_or_else(too_large)?;
    let mut buffer = vec![0; size];
    let info = reader.next_frame(&mut buffer).map_err(invalid_image)?;
    buffer.truncate(info.buffer_size());
    let channels = match info.color_type {
        png::ColorType::Rgba => return Ok(buffer),
        png::ColorType::Rgb => 3,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Grayscale => 1,
        png::ColorType::Indexed => {
            return Err(Error::new("invalid_image", "Unsupported PNG palette"));
        }
    };
    let pixels = buffer.len() / channels;
    buffer.resize(pixels * 4, 0);
    // Back to front: pixel i is read from i * channels before any write reaches it.
    for i in (0..pixels).rev() {
        let s = i * channels;
        let pixel = match channels {
            3 => [buffer[s], buffer[s + 1], buffer[s + 2], 255],
            2 => [buffer[s], buffer[s], buffer[s], buffer[s + 1]],
            _ => [buffer[s], buffer[s], buffer[s], 255],
        };
        buffer[i * 4..i * 4 + 4].copy_from_slice(&pixel);
    }
    Ok(buffer)
}
fn too_large() -> Error {
    Error::new(
        "invalid_image",
        format!("Images are limited to {SCREENSHOT_PIXELS} pixels"),
    )
}
fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let fail = |e: png::EncodingError| Error::new("invalid_image", e.to_string());
    encoder
        .write_header()
        .map_err(fail)?
        .write_image_data(rgba)
        .map_err(fail)?;
    Ok(out)
}
fn differs(x: &[u8; 4], y: &[u8; 4], threshold: u8) -> bool {
    x.iter().zip(y).any(|(p, q)| p.abs_diff(*q) > threshold)
}
fn pixels(rgba: &[u8]) -> &[[u8; 4]] {
    rgba.as_chunks().0
}
/// Turns A into the highlight image of its difference from B (red where they differ, faded
/// gray elsewhere) and returns the mismatched count; no third full-size buffer is made.
fn highlight(a: &mut [u8], b: &[u8], threshold: u8) -> u64 {
    let mut mismatched = 0;
    for (x, y) in a.as_chunks_mut::<4>().0.iter_mut().zip(pixels(b)) {
        *x = if differs(x, y, threshold) {
            mismatched += 1;
            [255, 0, 0, 255]
        } else {
            let gray = ((x[0] as u16 + x[1] as u16 + x[2] as u16) / 3 / 3 + 170) as u8;
            [gray, gray, gray, 255]
        };
    }
    mismatched
}
/// The mismatched count alone, without building the highlight image.
fn mismatched_pixels(a: &[u8], b: &[u8], threshold: u8) -> u64 {
    pixels(a)
        .iter()
        .zip(pixels(b))
        .filter(|(x, y)| differs(x, y, threshold))
        .count() as u64
}
pub(crate) fn diff_screenshot(
    p: &Parsed,
    baseline: &str,
    output: Option<&str>,
    threshold: u8,
) -> Result<Value> {
    let baseline = fs::File::open(baseline)?;
    let baseline = png_reader(BufReader::new(baseline))?;
    let (bw, bh) = baseline.info().size();
    let shot = p.request(
        name::SCREENSHOT,
        Args {
            full: some(false),
            format: some(ImageFormat::Png),
            ..Args::default()
        },
    )?;
    let png = decode_capture(shot["base64"].as_str())?;
    // The base64 reply is up to 12 MiB; only the decoded PNG is needed now.
    drop(shot);
    let current = png_reader(std::io::Cursor::new(png.as_slice()))?;
    let (w, h) = current.info().size();
    // Headers decide a size change; neither image's pixels are decoded for it.
    if (w, h) != (bw, bh) {
        return Ok(
            json!({"match": false, "reason": "size_changed", "baseline": [bw, bh], "current": [w, h]}),
        );
    }
    let mut before = rgba(baseline)?;
    let after = rgba(current)?;
    drop(png);
    let total = u64::from(w) * u64::from(h);
    let mismatched = match output {
        Some(_) => highlight(&mut before, &after, threshold),
        None => mismatched_pixels(&before, &after, threshold),
    };
    drop(after);
    let mut result = json!({
        "match": mismatched == 0, "mismatched": mismatched, "total": total,
        "ratio": mismatched as f64 / total.max(1) as f64, "width": w, "height": h,
    });
    if let Some(output) = output {
        let path = crate::files::absolute(output)?;
        write_private(&path, &encode_png(w, h, &before)?)?;
        result["output"] = json!(path);
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn decode_png(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>)> {
        let reader = png_reader(std::io::Cursor::new(bytes))?;
        let (width, height) = reader.info().size();
        Ok((width, height, rgba(reader)?))
    }
    #[test]
    fn line_diff_reports_changes_only() {
        let a: Vec<String> = ["a", "b", "c"].map(String::from).to_vec();
        let b: Vec<String> = ["a", "x", "c", "d"].map(String::from).to_vec();
        assert_eq!(line_diff(&a, &b), ["- b", "+ x", "+ d"]);
        assert!(line_diff(&a, &a).is_empty());
    }
    #[test]
    fn pixel_diff_counts_beyond_threshold() {
        let mut a = [10, 10, 10, 255, 0, 0, 0, 255];
        let b = [12, 10, 10, 255, 200, 0, 0, 255];
        assert_eq!(mismatched_pixels(&a, &b, 16), 1);
        assert_eq!(highlight(&mut a, &b, 16), 1);
        assert_eq!(a, [173, 173, 173, 255, 255, 0, 0, 255]);
    }
    #[test]
    fn png_round_trip() {
        let rgba = vec![1, 2, 3, 255, 4, 5, 6, 255];
        let (w, h, back) = decode_png(&encode_png(2, 1, &rgba).unwrap()).unwrap();
        assert_eq!((w, h, back), (2, 1, rgba));
    }
    fn encode(w: u32, h: u32, color: png::ColorType, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, w, h);
        encoder.set_color(color);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(data)
            .unwrap();
        out
    }
    #[test]
    fn decode_expands_to_rgba_in_place() {
        use png::ColorType::*;
        let rgb = encode(2, 1, Rgb, &[1, 2, 3, 4, 5, 6]);
        assert_eq!(decode_png(&rgb).unwrap().2, [1, 2, 3, 255, 4, 5, 6, 255]);
        let gray_alpha = encode(2, 1, GrayscaleAlpha, &[7, 8, 9, 10]);
        assert_eq!(
            decode_png(&gray_alpha).unwrap().2,
            [7, 7, 7, 8, 9, 9, 9, 10]
        );
        let gray = encode(2, 1, Grayscale, &[11, 12]);
        assert_eq!(
            decode_png(&gray).unwrap().2,
            [11, 11, 11, 255, 12, 12, 12, 255]
        );
    }
    #[test]
    fn decode_refuses_huge_headers_before_allocating() {
        // A valid 1x1 PNG whose IHDR claims 100000x100000 (40 GB of RGBA).
        let mut png = encode(1, 1, png::ColorType::Rgba, &[0; 4]);
        png[16..24].copy_from_slice(&[0, 1, 0x86, 0xa0, 0, 1, 0x86, 0xa0]);
        let mut crc = !0u32;
        for &byte in &png[12..29] {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    0xedb8_8320 ^ (crc >> 1)
                } else {
                    crc >> 1
                };
            }
        }
        png[29..33].copy_from_slice(&(!crc).to_be_bytes());
        let error = decode_png(&png).unwrap_err();
        assert_eq!(error.code, "invalid_image");
        assert!(error.message.contains("limited"), "{}", error.message);
    }
    #[test]
    fn mismatch_count_matches_highlight_diff() {
        let mut a = [10, 10, 10, 255, 0, 0, 0, 255, 5, 5, 5, 5];
        let b = [12, 10, 10, 255, 200, 0, 0, 255, 5, 5, 5, 99];
        let count = mismatched_pixels(&a, &b, 16);
        assert_eq!(count, highlight(&mut a, &b, 16));
    }
}
