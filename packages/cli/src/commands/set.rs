//! Emulation: viewport, headers, offline, media, geolocation, device, credentials.
use super::{common::name_of, spec::name};
use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, some},
        invalid, require,
    },
};
use clap::{Subcommand, ValueEnum};

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Emulation for task tabs
    ///
    /// Per session; not applied while the human has taken over.
    Set {
        #[command(subcommand)]
        op: SetOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum SetOp {
    /// Resize an agent window (tab new --window) to about W x H CSS pixels
    ///
    /// Never resizes the human's windows.
    Viewport {
        #[arg(value_parser = clap::value_parser!(u64).range(200..=8000))]
        width: u64,
        #[arg(value_parser = clap::value_parser!(u64).range(200..=8000))]
        height: u64,
    },
    /// Extra request headers for this session's tabs: JSON object, or "clear"
    Headers { headers: String },
    /// Cancel all requests from this session's tabs
    ///
    /// navigator.onLine does not change.
    Offline { state: Toggle },
    /// Device preset: user agent, touch, and viewport in an agent window
    ///
    /// Sets the User-Agent header; the viewport only in an agent window.
    Device { name: Device },
    /// HTTP authentication answered for this session's tabs, or "clear"
    ///
    /// Answers one challenge; memory only.
    Credentials {
        username: String,
        password: Option<String>,
    },
    /// Colour scheme (profile-wide) and reduced motion (task tabs)
    ///
    /// dark/light is profile-wide until set media clear or close; reduced motion is emulated in
    /// task tabs' stylesheets and matchMedia.
    Media {
        /// dark, light or clear (also clears reduced motion), and reduced-motion
        #[arg(num_args = 0..=2)]
        values: Vec<MediaValue>,
        #[arg(long)]
        reduced_motion: Option<Motion>,
    },
    /// Geolocation reported to pages in task tabs, or "clear"
    #[command(allow_negative_numbers = true)]
    Geo {
        latitude: String,
        longitude: Option<String>,
        accuracy: Option<String>,
    },
}

/// `set media dark reduced-motion`, as agent-browser writes it.
#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
pub enum MediaValue {
    Dark,
    Light,
    Clear,
    ReducedMotion,
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
pub enum Toggle {
    On,
    Off,
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum Device {
    #[value(name = "iphone-15")]
    Iphone15,
    #[value(name = "pixel-8")]
    Pixel8,
    Ipad,
    Desktop,
    Clear,
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum Motion {
    Reduce,
    NoPreference,
}

pub fn wire(command: Cmd) -> Result<Wire> {
    let Cmd::Set { op } = command;
    let args = match op {
        SetOp::Viewport { width, height } => Args {
            field: some("viewport"),
            values: some(vec![width.to_string(), height.to_string()]),
            ..Args::default()
        },
        SetOp::Headers { headers } => {
            let map = if headers == "clear" {
                Default::default()
            } else {
                let map: std::collections::BTreeMap<String, String> =
                    serde_json::from_str(&headers).map_err(|_| {
                        invalid("set headers takes a JSON object of string values, or clear")
                    })?;
                require(
                    map.len() <= 32
                        && map.iter().all(|(k, v)| {
                            !k.is_empty()
                                && k.len() <= 256
                                && v.len() <= 4096
                                && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                                && !v.contains(['\r', '\n'])
                                && !["host", "cookie", "content-length", "connection"]
                                    .iter()
                                    .any(|refused| k.eq_ignore_ascii_case(refused))
                        }),
                    "Invalid header map (max 32; Host/Cookie/Content-Length/Connection are refused)",
                )?;
                map
            };
            Args {
                field: some("headers"),
                headers: some(map),
                ..Args::default()
            }
        }
        SetOp::Media {
            values,
            reduced_motion,
        } => {
            let scheme = values
                .iter()
                .copied()
                .find(|v| *v != MediaValue::ReducedMotion);
            let reduced_motion = reduced_motion.or(values
                .contains(&MediaValue::ReducedMotion)
                .then_some(Motion::Reduce));
            let features: std::collections::BTreeMap<String, String> = reduced_motion
                .map(|v| ("prefers-reduced-motion".to_owned(), name_of(v)))
                .into_iter()
                .collect();
            require(
                scheme.is_some() || !features.is_empty(),
                "set media needs dark|light|clear or reduced-motion",
            )?;
            Args {
                field: some("media"),
                values: some(scheme.map(name_of).into_iter().collect::<Vec<_>>()),
                features: (!features.is_empty()).then_some(features).into(),
                ..Args::default()
            }
        }
        SetOp::Device { name } => Args {
            field: some("device"),
            values: some(vec![name_of(name)]),
            ..Args::default()
        },
        SetOp::Credentials { username, password } => Args {
            field: some("credentials"),
            values: some(match password {
                Some(password) => vec![username, password],
                None if username == "clear" => vec![],
                None => return Err(invalid("set credentials USER PASS, or clear")),
            }),
            ..Args::default()
        },
        SetOp::Offline { state } => Args {
            field: some("offline"),
            values: some(vec![name_of(state)]),
            ..Args::default()
        },
        SetOp::Geo {
            latitude,
            longitude,
            accuracy,
        } => {
            let values = match longitude {
                None if latitude == "clear" => vec![],
                None => return Err(invalid("set geo needs LATITUDE LONGITUDE")),
                Some(longitude) => {
                    let mut values = vec![
                        coordinate(&latitude, -90.0..=90.0, "latitude")?,
                        coordinate(&longitude, -180.0..=180.0, "longitude")?,
                    ];
                    if let Some(a) = accuracy {
                        values.push(coordinate(&a, 0.0..=1e6, "accuracy")?);
                    }
                    values
                }
            };
            Args {
                field: some("geo"),
                values: some(values),
                ..Args::default()
            }
        }
    };
    Ok(Wire::new(name::SET, args))
}

/// A finite number within `range` (accuracy is a non-negative radius).
fn coordinate(value: &str, range: std::ops::RangeInclusive<f64>, name: &str) -> Result<String> {
    let number: f64 = value
        .parse()
        .map_err(|_| invalid(format!("{name} must be a number")))?;
    // NaN fails `contains`; infinities are outside every finite range.
    if !range.contains(&number) {
        return Err(invalid(format!("{name} out of range")));
    }
    Ok(number.to_string())
}

#[cfg(test)]
mod tests {
    use crate::cli::parse_command as parse;
    #[test]
    fn geo_and_headers_are_validated() {
        let p = parse(&["set", "geo", "-90", "180", "0"]).unwrap();
        assert_eq!(p.args.values.get().unwrap(), &["-90", "180", "0"]);
        for bad in [
            ["91", "0", "1"],
            ["0", "NaN", "1"],
            ["0", "0", "-1"],
            ["0", "inf", "1"],
        ] {
            let argv = [&["set", "geo"][..], &bad[..]].concat();
            assert_eq!(
                parse(&argv).unwrap_err().code,
                "invalid_arguments",
                "{bad:?}"
            );
        }
        assert!(parse(&["set", "headers", r#"{"X-A":"1"}"#]).is_ok());
        for refused in ["HOST", "Cookie", "content-LENGTH", "a b"] {
            let json = format!(r#"{{"{refused}":"1"}}"#);
            assert!(parse(&["set", "headers", &json]).is_err(), "{refused}");
        }
    }
    #[test]
    fn media_takes_agent_browser_positional_reduced_motion() {
        let media = |argv: &[&str]| {
            let p = parse(&[&["set", "media"][..], argv].concat()).unwrap();
            serde_json::json!([p.args.values, p.args.features])
        };
        let expected = serde_json::json!([["light"], {"prefers-reduced-motion": "reduce"}]);
        assert_eq!(media(&["light", "reduced-motion"]), expected);
        assert_eq!(media(&["light", "--reduced-motion", "reduce"]), expected);
        assert_eq!(media(&["reduced-motion"])[0], serde_json::json!([]));
        assert!(parse(&["set", "media"]).is_err());
    }
}
