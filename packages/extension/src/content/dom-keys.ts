import {AgentError} from "@extension/protocol/index";

const segmenter = new Intl.Segmenter(undefined, {granularity: "grapheme"});
/** User-perceived characters, so emoji and combining marks stay whole. */
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}
export interface Chord {
  key: string;
  code: string;
  keyCode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** Produces a character when no command modifier is held. */
  printable: boolean;
}
const ALIASES: Record<string, string> = {
  Esc: "Escape",
  Del: "Delete",
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
  Return: "Enter",
  Space: " ",
  Spacebar: " ",
};
const CODES: Record<string, [string, number]> = {
  Enter: ["Enter", 13],
  Tab: ["Tab", 9],
  Escape: ["Escape", 27],
  Backspace: ["Backspace", 8],
  Delete: ["Delete", 46],
  Insert: ["Insert", 45],
  ArrowUp: ["ArrowUp", 38],
  ArrowDown: ["ArrowDown", 40],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowRight: ["ArrowRight", 39],
  Home: ["Home", 36],
  End: ["End", 35],
  PageUp: ["PageUp", 33],
  PageDown: ["PageDown", 34],
  ContextMenu: ["ContextMenu", 93],
  " ": ["Space", 32],
};
for (let n = 1; n <= 12; n++) CODES["F" + n] = ["F" + n, 111 + n];
const MODIFIERS: Record<string, "ctrlKey" | "shiftKey" | "altKey" | "metaKey"> = {
  Control: "ctrlKey",
  Ctrl: "ctrlKey",
  Shift: "shiftKey",
  Alt: "altKey",
  Option: "altKey",
  Meta: "metaKey",
  Cmd: "metaKey",
  Command: "metaKey",
};

/** Parses `Key`, `Modifier+Key`; `+` itself is written as `Control++`. */
export function parseChord(text: string): Chord {
  const parts = text.endsWith("++") ? [...text.slice(0, -2).split("+"), "+"] : text.split("+");
  const raw = parts.pop() || "";
  const key = ALIASES[raw] ?? raw;
  const chord: Chord = {
    key,
    code: "",
    keyCode: 0,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    printable: false,
  };
  for (const part of parts) {
    const flag = MODIFIERS[part];
    if (!flag) throw new AgentError("unsupported_key", `Unknown modifier "${part}"`, "none");
    chord[flag] = true;
  }
  if (CODES[key]) [chord.code, chord.keyCode] = CODES[key];
  else if (graphemes(key).length === 1) {
    const upper = key.toUpperCase();
    chord.code = /^[A-Z]$/.test(upper) ? "Key" + upper : /^\d$/.test(key) ? "Digit" + key : "";
    chord.keyCode = /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0;
  } else
    throw new AgentError(
      "unsupported_key",
      "Use a named key (Enter, Tab, Escape, Backspace, Delete, Arrow*, Home, End, PageUp, PageDown, F1-F12, Space) or one character",
      "none",
    );
  chord.printable = graphemes(key).length === 1 && !chord.ctrlKey && !chord.metaKey;
  return chord;
}
export function keyboardInit(chord: Chord): KeyboardEventInit & {keyCode: number} {
  return {
    key: chord.key,
    code: chord.code,
    keyCode: chord.keyCode,
    ctrlKey: chord.ctrlKey,
    shiftKey: chord.shiftKey,
    altKey: chord.altKey,
    metaKey: chord.metaKey,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
}
