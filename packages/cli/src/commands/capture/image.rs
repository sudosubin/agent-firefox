//! screenshot files and raster PDF.
use crate::{
    cli::Parsed,
    commands::{spec::name, store},
    files::{self, AtomicFile},
    protocol::{
        dto::{Args, ImageFormat, SafeInteger, some},
        *,
    },
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

pub fn dimensions(b: &[u8]) -> Result<(&'static str, u32, u32)> {
    let unsupported = || {
        Error::new(
            "invalid_image",
            "Extension did not return a supported PNG/JPEG",
        )
    };
    let format = match imagesize::image_type(b).map_err(|_| unsupported())? {
        imagesize::ImageType::Png => "png",
        // A complete JPEG ends with EOI; a truncated capture is not an image.
        imagesize::ImageType::Jpeg if b.ends_with(&[255, 217]) => "jpeg",
        _ => return Err(unsupported()),
    };
    let size = imagesize::blob_size(b).map_err(|_| unsupported())?;
    let invalid = || Error::new("invalid_image", "Invalid or oversized dimensions");
    let (w, h) = (
        u32::try_from(size.width).map_err(|_| invalid())?,
        u32::try_from(size.height).map_err(|_| invalid())?,
    );
    if w == 0 || h == 0 || u64::from(w) * u64::from(h) > SCREENSHOT_PIXELS as u64 {
        return Err(invalid());
    }
    Ok((format, w, h))
}
/// The image bytes of a capture's base64 field.
pub(crate) fn decode_capture(base64: Option<&str>) -> Result<Vec<u8>> {
    STANDARD
        .decode(base64.unwrap_or(""))
        .map_err(|_| Error::new("invalid_image", "Malformed image encoding"))
}
pub fn screenshot(mut data: Value, output: Option<&str>, overwrite: bool) -> Result<Value> {
    let map = data
        .as_object_mut()
        .ok_or_else(|| Error::new("invalid_protocol", "Invalid image response"))?;
    // Removed first, so the encoded copy is freed before the file is written.
    let raw = decode_capture(map.remove("base64").as_ref().and_then(Value::as_str))?;
    let (format, width, height) = dimensions(&raw)?;
    if map.get("format").is_some_and(|f| f != format) {
        return Err(Error::new(
            "invalid_image",
            "Image format does not match response",
        ));
    }
    let destination = if let Some(p) = output {
        files::absolute(p)?
    } else {
        store::dir("screenshots")?.join(format!(
            "{}.{}",
            now(),
            if format == "jpeg" { "jpg" } else { "png" }
        ))
    };
    let mut file = AtomicFile::new(destination, overwrite)?;
    file.write(&raw)?;
    data["path"] = json!(file.commit()?);
    data["width"] = json!(width);
    data["height"] = json!(height);
    data["bytes"] = json!(raw.len());
    Ok(data)
}
/// One-page raster PDF wrapping a JPEG (DCTDecode) at 96 dpi, capped to the 14400 pt page limit.
pub fn jpeg_pdf(jpeg: &[u8], width: u32, height: u32) -> Vec<u8> {
    let scale = (14_400.0 / (height.max(width) as f64 * 0.75)).min(1.0) * 0.75;
    let (w, h) = (width as f64 * scale, height as f64 * scale);
    let content = format!("q {w:.2} 0 0 {h:.2} 0 0 cm /Im0 Do Q\n");
    let mut out = Vec::with_capacity(jpeg.len() + 1024);
    out.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    let mut offsets = Vec::new();
    let mut object = |out: &mut Vec<u8>, head: String, stream: Option<&[u8]>| {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n{head}", offsets.len()).as_bytes());
        if let Some(bytes) = stream {
            out.extend_from_slice(b"\nstream\n");
            out.extend_from_slice(bytes);
            out.extend_from_slice(b"\nendstream");
        }
        out.extend_from_slice(b"\nendobj\n");
    };
    object(&mut out, "<< /Type /Catalog /Pages 2 0 R >>".into(), None);
    object(
        &mut out,
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        None,
    );
    object(
        &mut out,
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w:.2} {h:.2}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>"
        ),
        None,
    );
    object(
        &mut out,
        format!(
            "<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>",
            jpeg.len()
        ),
        Some(jpeg),
    );
    object(
        &mut out,
        format!("<< /Length {} >>", content.len()),
        Some(content.as_bytes()),
    );
    let xref = out.len();
    out.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len() + 1).as_bytes(),
    );
    for offset in &offsets {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len() + 1
        )
        .as_bytes(),
    );
    out
}
pub fn write_pdf(data: &Value, path: &str, overwrite: bool) -> Result<Value> {
    let raw = decode_capture(data["base64"].as_str())?;
    let (format, width, height) = dimensions(&raw)?;
    if format != "jpeg" {
        return Err(Error::new(
            "invalid_image",
            "PDF rendering expects a JPEG capture",
        ));
    }
    let pdf = jpeg_pdf(&raw, width, height);
    let mut file = AtomicFile::new(path, overwrite)?;
    file.write(&pdf)?;
    Ok(json!({
        "path": file.commit()?, "bytes": pdf.len(), "pages": 1,
        "width": width, "height": height, "kind": "raster-full-page",
    }))
}
/// A raster PDF of a full-page capture: extensions cannot print to a path.
pub(crate) fn pdf(p: &Parsed, path: &str, overwrite: bool) -> Result<Value> {
    files::assert_output(path, overwrite)?;
    let capture = Args {
        full: some(true),
        format: some(ImageFormat::Jpeg),
        quality: some(SafeInteger(90)),
        ..Args::default()
    };
    let data = p.request(name::SCREENSHOT, capture)?;
    write_pdf(&data, path, overwrite)
}
/// The capture, written to PATH or under the runtime home.
pub(crate) fn save(p: &Parsed, output: Option<&str>, overwrite: bool) -> Result<Value> {
    if let Some(output) = output {
        files::assert_output(output, overwrite)?;
    }
    let data = p.request(name::SCREENSHOT, p.args.clone())?;
    screenshot(data, output, overwrite)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn png_dimensions() {
        let mut b = vec![0u8; 24];
        b[..8].copy_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
        b[16..20].copy_from_slice(&12u32.to_be_bytes());
        b[20..24].copy_from_slice(&34u32.to_be_bytes());
        assert_eq!(dimensions(&b).unwrap(), ("png", 12, 34));
        b[20..24].copy_from_slice(&0u32.to_be_bytes());
        assert!(dimensions(&b).is_err());
    }
    #[test]
    fn jpeg_validation_rejects_truncated_invalid_and_oversized_dimensions() {
        let jpeg = vec![
            0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 6, 0, 12, 1, 1, 0x11, 0, 0xff, 0xd9,
        ];
        assert_eq!(dimensions(&jpeg).unwrap(), ("jpeg", 12, 6));
        let mut oversized = jpeg.clone();
        oversized[7..9].copy_from_slice(&65535u16.to_be_bytes());
        oversized[9..11].copy_from_slice(&65535u16.to_be_bytes());
        // imagesize ignores an over-long SOF length; the dimensions are still real bytes, so it passes.
        let mut zero = jpeg.clone();
        zero[7..9].copy_from_slice(&0u16.to_be_bytes());
        for bytes in [
            &jpeg[..10],
            &jpeg[..jpeg.len() - 2],
            &oversized,
            &zero,
            b"not an image",
        ] {
            assert_eq!(
                dimensions(bytes).map_err(|e| e.code).err(),
                Some("invalid_image".into()),
                "{bytes:?}"
            );
        }
    }
    #[test]
    fn image_format_mismatch_never_publishes_a_file() {
        let jpeg = vec![
            0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 6, 0, 12, 1, 1, 0x11, 0, 0xff, 0xd9,
        ];
        assert_eq!(
            screenshot(
                json!({"base64":STANDARD.encode(jpeg),"format":"png"}),
                Some("unused-output"),
                false
            )
            .unwrap_err()
            .code,
            "invalid_image"
        );
    }
    #[test]
    fn raster_pdf_has_a_valid_cross_reference_table() {
        let jpeg = vec![
            0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 6, 0, 12, 1, 1, 0x11, 0, 0xff, 0xd9,
        ];
        let pdf = jpeg_pdf(&jpeg, 12, 6);
        let at = |needle: &[u8]| {
            pdf.windows(needle.len())
                .rposition(|w| w == needle)
                .unwrap()
        };
        assert!(pdf.starts_with(b"%PDF-1.4") && pdf.ends_with(b"%%EOF\n"));
        let tail = String::from_utf8(pdf[at(b"startxref\n") + 10..].to_vec()).unwrap();
        let start: usize = tail.lines().next().unwrap().parse().unwrap();
        assert!(pdf[start..].starts_with(b"xref\n0 6\n"));
        let table = String::from_utf8(pdf[start..].to_vec()).unwrap();
        for (n, line) in table.lines().skip(3).take(5).enumerate() {
            let offset: usize = line[..10].parse().unwrap();
            assert!(pdf[offset..].starts_with(format!("{} 0 obj", n + 1).as_bytes()));
        }
        assert!(at(b"/Filter /DCTDecode /Length 17") > 0);
    }
}
