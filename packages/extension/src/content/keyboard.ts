/** Synthetic keyboard input: key chords, default actions and typing. */
import {AgentError, LIMITS} from "@extension/protocol/index";
import type {DomControl} from "@extension/content/control";
import {descendants, enabled, visible} from "@extension/content/dom";
import {role} from "@extension/content/aria";
import {edit, textControl} from "@extension/content/dom-edit";
import {SYNTHETIC, changed} from "@extension/content/dom-input";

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
  return keyChord(ALIASES[raw] ?? raw, parts);
}
/** One typed character: literal text, never a chord, so `+` stays `+`; a newline is Enter. */
export function characterChord(character: string): Chord {
  return keyChord(character === "\n" ? "Enter" : character, []);
}
function keyChord(key: string, modifiers: string[]): Chord {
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
  for (const part of modifiers) {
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
function editable(element: HTMLElement): boolean {
  return (
    (textControl(element) && !element.readOnly && !element.disabled) || element.isContentEditable
  );
}
function focusable(): HTMLElement[] {
  return descendants(document.body).filter(
    (node) =>
      visible(node) &&
      enabled(node) &&
      node.tabIndex >= 0 &&
      !["body", "iframe"].includes(node.localName),
  );
}
function scrollPage(chord: Chord): string | undefined {
  const page = innerHeight * 0.875;
  const step: Record<string, number> = {
    ArrowDown: 40,
    ArrowUp: -40,
    PageDown: page,
    PageUp: -page,
    " ": chord.shiftKey ? -page : page,
  };
  if (chord.key === "Home") window.scrollTo({top: 0, behavior: "instant"});
  else if (chord.key === "End")
    window.scrollTo({top: document.documentElement.scrollHeight, behavior: "instant"});
  else if (step[chord.key] !== undefined)
    window.scrollBy({top: step[chord.key], behavior: "instant"});
  else return undefined;
  return "scroll";
}
/** Emulates the browser default action of an unprevented key. */
async function defaultAction(
  element: HTMLElement,
  chord: Chord,
  control: DomControl,
  generation: number,
  submitted: () => boolean,
): Promise<string> {
  const assert = () => control.assert(generation);
  const {key} = chord;
  const command = chord.ctrlKey || chord.metaKey;
  if (command && key.toLowerCase() === "a") {
    if (textControl(element)) element.select();
    else if (element.isContentEditable)
      element.ownerDocument.getSelection()?.selectAllChildren(element);
    else throw new AgentError("unsupported_target", "Select-all requires a text input or editable");
    return "select-all";
  }
  if (key === "Tab") {
    const candidates = focusable();
    if (!candidates.length)
      throw new AgentError("unsupported_target", "No focusable element in this document");
    candidates[
      (candidates.indexOf(element) + (chord.shiftKey ? -1 : 1) + candidates.length) %
        candidates.length
    ].focus();
    return "focus-move";
  }
  if (key === "Enter") {
    if (element instanceof HTMLTextAreaElement && editable(element)) {
      await edit(element, "\n", true, assert);
      return "newline";
    }
    if (!submitted() && element instanceof HTMLInputElement && element.form) {
      const submitter = [...element.form.elements].find(
        (node): node is HTMLInputElement | HTMLButtonElement =>
          (node instanceof HTMLInputElement || node instanceof HTMLButtonElement) &&
          node.type === "submit" &&
          !node.disabled,
      );
      element.form.requestSubmit(submitter);
      return "submit";
    }
    if (!submitted() && ["button", "a", "summary"].includes(element.localName)) {
      control.click(element);
      return "activate";
    }
    return "none";
  }
  if (key === " " && !editable(element)) {
    const toggles =
      ["button", "summary"].includes(element.localName) ||
      (element instanceof HTMLInputElement &&
        ["checkbox", "radio", "button", "submit", "reset"].includes(element.type)) ||
      ["button", "checkbox", "switch", "radio"].includes(role(element) || "");
    if (toggles) {
      control.click(element);
      return "activate";
    }
  }
  if (textControl(element) && editable(element)) {
    const length = element.value.length;
    const start = element.selectionStart ?? length,
      end = element.selectionEnd ?? start;
    if (key === "Backspace" || key === "Delete") {
      const backward = key === "Backspace";
      if (element.selectionStart === null) {
        // No selection API (email, number): the caret is at the end.
        if (!backward || !length) return "none";
        const kept = graphemes(element.value).slice(0, -1).join("");
        await edit(element, kept, false, assert, "deleteContentBackward");
        return "delete";
      }
      if (start === end) {
        // A whole grapheme, so an emoji or combining mark never splits.
        const at = backward ? start - 1 : start;
        if (at < 0 || at >= length) return "none";
        const {index, segment} = segmenter.segment(element.value).containing(at)!;
        element.setSelectionRange(index, index + segment.length);
      }
      await edit(
        element,
        "",
        true,
        assert,
        backward ? "deleteContentBackward" : "deleteContentForward",
      );
      return "delete";
    }
    const caret: Record<string, number> = {
      ArrowLeft: Math.max(0, (start === end || chord.shiftKey ? start : start + 1) - 1),
      ArrowRight: Math.min(length, (start === end || chord.shiftKey ? end : end - 1) + 1),
      Home: 0,
      End: length,
    };
    if (caret[key] !== undefined && element.selectionStart !== null) {
      const to = caret[key];
      if (chord.shiftKey) element.setSelectionRange(Math.min(start, to), Math.max(end, to));
      else element.setSelectionRange(to, to);
      return "caret";
    }
  }
  if (element instanceof HTMLSelectElement && ["ArrowUp", "ArrowDown"].includes(key)) {
    const options = [...element.options];
    let index = element.selectedIndex;
    do index += key === "ArrowDown" ? 1 : -1;
    while (index >= 0 && index < options.length && options[index].disabled);
    if (index < 0 || index >= options.length) return "none";
    element.selectedIndex = index;
    changed(element);
    return "select-option";
  }
  if (chord.printable && editable(element)) {
    await edit(element, chord.key, true, assert);
    return "insert-text";
  }
  if (!editable(element)) return scrollPage(chord) || "none";
  return "none";
}
export async function press(
  element: HTMLElement,
  key: string,
  control: DomControl,
  phase: "press" | "keydown" | "keyup",
): Promise<object> {
  const chord = parseChord(key);
  const generation = control.capture();
  const init = keyboardInit(chord);
  if (phase === "keyup") {
    const proceed = element.dispatchEvent(new KeyboardEvent("keyup", init));
    return {applied: true, ...SYNTHETIC, key: chord.key, defaultPrevented: !proceed};
  }
  let submitted = false;
  const listener = () => {
    submitted = true;
  };
  document.addEventListener("submit", listener, true);
  try {
    let proceed = element.dispatchEvent(new KeyboardEvent("keydown", init));
    if (phase === "keydown")
      return {applied: true, ...SYNTHETIC, key: chord.key, defaultPrevented: !proceed};
    if (proceed && (chord.printable || chord.key === "Enter"))
      proceed = element.dispatchEvent(
        new KeyboardEvent("keypress", {
          ...init,
          charCode: chord.key === "Enter" ? 13 : chord.key.codePointAt(0),
        }),
      );
    let action = "prevented";
    if (proceed) {
      control.assert(generation);
      action = await defaultAction(element, chord, control, generation, () => submitted);
    }
    element.dispatchEvent(new KeyboardEvent("keyup", init));
    return {applied: true, ...SYNTHETIC, key: chord.key, defaultAction: action};
  } finally {
    document.removeEventListener("submit", listener, true);
  }
}
export async function typeText(
  element: HTMLElement,
  text: string,
  control: DomControl,
  keys: boolean,
): Promise<object> {
  const characters = graphemes(text);
  if (characters.length > LIMITS.typeCharacters)
    throw new AgentError(
      "invalid_arguments",
      `keyboard text exceeds ${LIMITS.typeCharacters} characters`,
    );
  if (!editable(element))
    throw new AgentError("unsupported_target", "Focus a text input or editable element first");
  const generation = control.capture();
  const assert = () => control.assert(generation);
  if (!keys) {
    await edit(element, text, true, assert);
    return {applied: true, ...SYNTHETIC, characters: characters.length, keyEvents: false};
  }
  for (const character of characters) {
    const init = keyboardInit(characterChord(character));
    const proceed =
      element.dispatchEvent(new KeyboardEvent("keydown", init)) &&
      element.dispatchEvent(
        new KeyboardEvent("keypress", {...init, charCode: character.codePointAt(0)}),
      );
    assert();
    if (proceed) await edit(element, character, true, assert);
    element.dispatchEvent(new KeyboardEvent("keyup", init));
  }
  return {applied: true, ...SYNTHETIC, characters: characters.length, keyEvents: true};
}
