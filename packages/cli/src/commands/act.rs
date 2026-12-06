//! Input: click, fill, type, select, drag, keys, scroll, mouse, tap, swipe, clipboard.
use super::{common::*, spec::name};
use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, some},
        require,
    },
};
use clap::{Args as Options, Subcommand, ValueEnum};

#[derive(Options, Debug)]
pub struct Target {
    /// CSS selector, xpath=EXPR or @eN ref
    pub selector: String,
}

#[derive(Options, Debug)]
pub struct Edit {
    /// CSS selector, xpath=EXPR or @eN ref
    pub selector: String,
    /// Text (use -- before literal flag-like text)
    pub text: String,
}

#[derive(Options, Debug)]
pub struct Key {
    /// Key or combination, e.g. Enter, ArrowDown, Control+a, Shift+Tab, a
    pub key: String,
    /// Target instead of the focused element
    #[arg(short, long, value_name = "TARGET")]
    pub selector: Option<String>,
}

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Click an element
    Click(Target),
    /// Double-click an element
    Dblclick(Target),
    /// Dispatch pointer hover events (CSS :hover is not applied)
    Hover(Target),
    /// Focus an element
    Focus(Target),
    /// Blur an element
    Blur(Target),
    /// Check a checkbox/radio/switch
    ///
    /// Verifies the resulting state; never forces ARIA attributes.
    Check(Target),
    /// Uncheck a checkbox/switch
    Uncheck(Target),
    /// Scroll an element into view
    #[command(visible_alias = "scrollinto")]
    Scrollintoview(Target),
    /// Replace a text control's value
    ///
    /// Uses Firefox's editor for trusted input events where it can, else synthetic events; never
    /// retried.
    Fill(Edit),
    /// Insert text at the caret/selection
    ///
    /// Input events and failures as for fill.
    Type(Edit),
    /// Select option values or labels
    ///
    /// Matches option values or unique labels; disabled options are refused.
    Select {
        /// CSS selector, xpath=EXPR or @eN ref
        selector: String,
        #[arg(required = true, num_args = 1..=99)]
        values: Vec<String>,
    },
    /// Drag one element onto another
    ///
    /// HTML drag-and-drop if the source is draggable, else pointer events; same document only.
    Drag {
        /// Source element
        source: String,
        /// Drop target element
        target: String,
    },
    /// Press a key or combination
    ///
    /// Named keys (Enter, Tab, Arrow*, F1-F12, …) or one character, with Control/Shift/Alt/Meta+
    /// modifiers. Synthetic events with emulated default actions.
    #[command(visible_alias = "key")]
    Press(Key),
    /// Dispatch keydown only
    Keydown(Key),
    /// Dispatch keyup only
    Keyup(Key),
    /// Type into the focused element
    ///
    /// At most 4096 characters.
    Keyboard {
        #[command(subcommand)]
        op: KeyboardOp,
    },
    /// Scroll the page or an element
    Scroll {
        direction: Direction,
        /// Pixels [default: 600]
        #[arg(value_parser = clap::value_parser!(u64).range(0..=100000))]
        pixels: Option<u64>,
        #[arg(short, long, value_name = "TARGET")]
        selector: Option<String>,
    },
    /// Mouse input at viewport coordinates (DOM-synthetic events)
    Mouse {
        #[command(subcommand)]
        op: MouseOp,
    },
    /// Touch tap on an element
    Tap { selector: String },
    /// Swipe gesture (touch-style scroll) on the page
    Swipe {
        direction: Direction,
        #[arg(value_parser = clap::value_parser!(u64).range(1..=10000))]
        pixels: Option<u64>,
    },
    /// Clipboard: read, write TEXT, copy (selection), paste (into focus)
    ///
    /// read and paste need "Allow clipboard reading" in the popup.
    Clipboard {
        #[command(subcommand)]
        op: ClipboardOp,
    },
}

#[derive(Subcommand, Debug)]
pub enum ClipboardOp {
    /// Read the clipboard text
    Read,
    /// Put TEXT on the clipboard
    Write { text: String },
    /// Copy the page selection
    Copy,
    /// Paste into the focused element
    Paste,
}

#[derive(Subcommand, Debug)]
pub enum KeyboardOp {
    /// Type text into the focused element
    Type { text: String },
    /// Insert text without key events
    Inserttext { text: String },
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Subcommand, Debug)]
pub enum MouseOp {
    /// Move the pointer to viewport coordinates
    Move {
        #[arg(value_parser = finite)]
        x: f64,
        #[arg(value_parser = finite)]
        y: f64,
    },
    /// Press a mouse button
    Down {
        #[arg(value_enum, default_value_t = Button::Left)]
        button: Button,
    },
    /// Release a mouse button
    Up {
        #[arg(value_enum, default_value_t = Button::Left)]
        button: Button,
    },
    /// Scroll by wheel deltas
    Wheel {
        #[arg(allow_hyphen_values = true, value_parser = finite)]
        dy: f64,
        #[arg(allow_hyphen_values = true, value_parser = finite)]
        dx: Option<f64>,
    },
}

#[derive(ValueEnum, Clone, Copy, Debug)]
pub enum Button {
    Left,
    Middle,
    Right,
}

pub fn wire(command: Cmd) -> Result<Wire> {
    Ok(match command {
        Cmd::Click(t) => Wire::new(name::CLICK, target(t.selector)),
        Cmd::Dblclick(t) => Wire::new(name::DBLCLICK, target(t.selector)),
        Cmd::Hover(t) => Wire::new(name::HOVER, target(t.selector)),
        Cmd::Focus(t) => Wire::new(name::FOCUS, target(t.selector)),
        Cmd::Blur(t) => Wire::new(name::BLUR, target(t.selector)),
        Cmd::Check(t) => Wire::new(name::CHECK, target(t.selector)),
        Cmd::Uncheck(t) => Wire::new(name::UNCHECK, target(t.selector)),
        Cmd::Scrollintoview(t) => Wire::new(name::SCROLLINTOVIEW, target(t.selector)),
        Cmd::Fill(e) => edit(name::FILL, e),
        Cmd::Type(e) => edit(name::TYPE, e),
        Cmd::Select { selector, values } => Wire::new(
            name::SELECT,
            Args {
                values: some(values),
                ..target(selector)
            },
        ),
        Cmd::Drag {
            source,
            target: drop,
        } => Wire::new(
            name::DRAG,
            Args {
                target: some(drop),
                ..target(source)
            },
        ),
        Cmd::Press(k) => Wire::new(name::PRESS, key(k)?),
        Cmd::Keydown(k) => Wire::new(name::KEYDOWN, key(k)?),
        Cmd::Keyup(k) => Wire::new(name::KEYUP, key(k)?),
        Cmd::Keyboard { op } => {
            let (action, text) = match op {
                KeyboardOp::Type { text } => ("type", text),
                KeyboardOp::Inserttext { text } => ("inserttext", text),
            };
            Wire::new(
                name::KEYBOARD,
                Args {
                    action: some(action),
                    text: some(text),
                    ..Args::default()
                },
            )
        }
        Cmd::Scroll {
            direction,
            pixels,
            selector,
        } => Wire::new(
            name::SCROLL,
            Args {
                direction: some(name_of(direction)),
                pixels: some(pixels.unwrap_or(600) as f64),
                selector: selector.into(),
                ..Args::default()
            },
        ),
        Cmd::Mouse { op } => {
            let (action, values) = match op {
                MouseOp::Move { x, y } => ("move", vec![x.to_string(), y.to_string()]),
                MouseOp::Down { button } => ("down", vec![name_of(button)]),
                MouseOp::Up { button } => ("up", vec![name_of(button)]),
                MouseOp::Wheel { dy, dx } => {
                    ("wheel", vec![dy.to_string(), dx.unwrap_or(0.0).to_string()])
                }
            };
            Wire::new(
                name::MOUSE,
                args(|a| {
                    a.action = some(action);
                    a.values = some(values);
                }),
            )
        }
        Cmd::Tap { selector } => Wire::new(name::TAP, target(selector)),
        Cmd::Swipe { direction, pixels } => Wire::new(
            name::SWIPE,
            args(|a| {
                a.direction = some(name_of(direction));
                a.pixels = some(pixels.unwrap_or(600) as f64);
            }),
        ),
        Cmd::Clipboard { op } => {
            let (action, text) = match op {
                ClipboardOp::Read => ("read", None),
                ClipboardOp::Write { text } => ("write", Some(text)),
                ClipboardOp::Copy => ("copy", None),
                ClipboardOp::Paste => ("paste", None),
            };
            Wire::new(
                name::CLIPBOARD,
                args(|a| {
                    a.action = some(action);
                    a.text = text.into();
                }),
            )
        }
    })
}

/// Rejects NaN/inf/1e999: the page makes them NaN, which breaks elementFromPoint and the virtual mouse.
fn finite(value: &str) -> std::result::Result<f64, String> {
    value
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("expected a finite number, got {value:?}"))
}

fn key(options: Key) -> Result<Args> {
    require(
        !options.key.is_empty() && options.key.len() <= 64,
        "Expected a key name",
    )?;
    Ok(Args {
        key: some(options.key),
        selector: options.selector.into(),
        ..Args::default()
    })
}

fn edit(command: &'static str, e: Edit) -> Wire {
    Wire::new(
        command,
        Args {
            text: some(e.text),
            ..target(e.selector)
        },
    )
}

#[cfg(test)]
mod tests {
    fn parse(argv: &[&str]) -> crate::protocol::Result<crate::cli::Parsed> {
        crate::cli::parse(&argv.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }
    #[test]
    fn mouse_coordinates_must_be_finite() {
        let p = parse(&["mouse", "move", "10.5", "3"]).unwrap();
        assert_eq!(p.args.values.get().unwrap(), &["10.5", "3"]);
        assert!(parse(&["mouse", "wheel", "-120", "4"]).is_ok());
        for bad in ["NaN", "inf", "1e999"] {
            assert!(parse(&["mouse", "move", bad, "1"]).is_err(), "{bad}");
            assert!(parse(&["mouse", "wheel", bad]).is_err(), "{bad}");
        }
    }
}
