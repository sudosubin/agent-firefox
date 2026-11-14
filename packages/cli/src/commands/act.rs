//! Input: click, fill, type, select, drag, keys, scroll, mouse, tap, swipe, clipboard.
use super::{common::*, spec::name};
use crate::{
    cli::Wire,
    protocol::{
        Result,
        dto::{Args, some},
    },
};
use clap::{Subcommand, ValueEnum};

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
        #[arg(default_value = "left", value_parser = ["left", "middle", "right"])]
        button: String,
    },
    /// Release a mouse button
    Up {
        #[arg(default_value = "left", value_parser = ["left", "middle", "right"])]
        button: String,
    },
    /// Scroll by wheel deltas
    Wheel {
        #[arg(allow_hyphen_values = true, value_parser = finite)]
        dy: f64,
        #[arg(allow_hyphen_values = true, value_parser = finite)]
        dx: Option<f64>,
    },
}

/// Rejects NaN/inf/1e999: the page makes them NaN, which breaks elementFromPoint and the virtual mouse.
fn finite(value: &str) -> std::result::Result<f64, String> {
    value
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("expected a finite number, got {value:?}"))
}

fn targeted(command: &'static str, t: Target) -> Result<Wire> {
    Ok(Wire::new(command, target(t.selector)))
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
