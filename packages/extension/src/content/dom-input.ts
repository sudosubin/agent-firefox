/** Shared building blocks of synthetic DOM input (commands/act.ts wires them to commands). */
import {AgentError, LIMITS} from "@extension/protocol/index";
import {descendants, enabled, normalize, role, visible} from "@extension/content/dom";
import {edit, textControl} from "@extension/content/dom-edit";
import {graphemes, keyboardInit, parseChord, type Chord} from "@extension/content/dom-keys";

/** Marks results produced by synthetic DOM events, not trusted input. */
export const SYNTHETIC = {input: "dom-synthetic"} as const;
export interface Point {
  x: number;
  y: number;
}
function center(element: HTMLElement): Point {
  const rect = element.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2)),
    y: Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2)),
  };
}
export function select(element: HTMLElement, values: string[]): object {
  if (!(element instanceof HTMLSelectElement))
    throw new AgentError("unsupported_target", "Expected a native select");
  if (!element.multiple && values.length !== 1)
    throw new AgentError("unsupported_target", "Select takes one option unless multiple");
  const choices = values.map((value) => {
    const byValue = [...element.options].filter((option) => option.value === value);
    const matches = byValue.length
      ? byValue
      : [...element.options].filter((option) => normalize(option.label) === normalize(value));
    if (matches.length !== 1 || matches[0].matches(":disabled"))
      throw new AgentError("option_not_found", "Option must resolve uniquely and be enabled");
    return matches[0];
  });
  for (const option of element.options) option.selected = choices.includes(option);
  changed(element);
  return {
    applied: true,
    values: [...element.selectedOptions].map((option) => option.value),
    ...SYNTHETIC,
  };
}
function changed(element: HTMLElement): void {
  element.dispatchEvent(new Event("input", {bubbles: true}));
  element.dispatchEvent(new Event("change", {bubbles: true}));
}
function editable(element: HTMLElement): boolean {
  return (
    (textControl(element) && !element.readOnly && !element.disabled) || element.isContentEditable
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
      if (start === end) {
        const from = key === "Backspace" ? Math.max(0, start - 1) : start;
        const to = key === "Backspace" ? start : Math.min(length, start + 1);
        if (from === to) return "none";
        element.setSelectionRange(from, to);
      }
      await edit(
        element,
        "",
        true,
        assert,
        key === "Backspace" ? "deleteContentBackward" : "deleteContentForward",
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
    throw new AgentError("invalid_arguments", "keyboard text exceeds 4096 characters");
  if (!editable(element))
    throw new AgentError("unsupported_target", "Focus a text input or editable element first");
  const generation = control.capture();
  const assert = () => control.assert(generation);
  if (!keys) {
    await edit(element, text, true, assert);
    return {applied: true, ...SYNTHETIC, characters: characters.length, keyEvents: false};
  }
  let typed = 0;
  for (const character of characters) {
    const chord = parseChord(character === "\n" ? "Enter" : character);
    const init = keyboardInit(chord);
    const proceed =
      element.dispatchEvent(new KeyboardEvent("keydown", init)) &&
      element.dispatchEvent(
        new KeyboardEvent("keypress", {...init, charCode: character.codePointAt(0)}),
      );
    assert();
    if (proceed) await edit(element, character, true, assert);
    element.dispatchEvent(new KeyboardEvent("keyup", init));
    typed++;
  }
  return {applied: true, ...SYNTHETIC, characters: typed, keyEvents: true};
}
function draggable(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement)
    if (node.draggable && node.getAttribute("draggable") !== "false") return true;
  return false;
}
const textTypes = new Set([
  "text",
  "password",
  "email",
  "search",
  "url",
  "tel",
  "number",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
]);
export function textControl(
  element: HTMLElement,
): element is HTMLInputElement | HTMLTextAreaElement {
  return (
    element.localName === "textarea" ||
    (element.localName === "input" && textTypes.has((element as HTMLInputElement).type))
  );
}

/** Synthetic DOM editing, not a keyboard or business-success guarantee. */
export async function edit(
  element: HTMLElement,
  text: string,
  append: boolean,
  assertControl: () => void,
  inputType = "insertText",
): Promise<Record<string, unknown>> {
  if (!textControl(element) && !element.isContentEditable)
    throw new AgentError(
      "unsupported_target",
      "fill/type requires a text input, textarea, or contenteditable root",
    );
  const value = () => (textControl(element) ? element.value : element.textContent || "");
  const before = value();
  let range: Range | undefined;
  let start = 0,
    end = before.length;
  const expected = before.slice(0, start) + text + before.slice(end);
  const selectionBefore = textControl(element)
    ? [element.selectionStart, element.selectionEnd]
    : undefined;
  if (
    !element.dispatchEvent(
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType,
        data: text || null,
      }),
    )
  )
    throw new AgentError("page_cancelled", "Page cancelled the edit");
  assertControl();
  const native = editorEdit(element, text, start, end, before.length, range, inputType);
  if (!native) synthetic(element, text, start, expected, range, inputType);
  element.dispatchEvent(new Event("change", {bubbles: true}));
  return {
    applied: true,
    input: native ? "editor" : "dom-synthetic",
    inputTrusted: native,
    verified: "dom-value-only",
  };
}

/** The editor writes no-break spaces where a typed space would collapse. */
function plain(text: string): string {
  return text.replaceAll(" ", " ");
}

const EDITOR_COMMANDS: Record<string, string> = {
  insertText: "insertText",
  insertFromPaste: "insertText",
  deleteContentBackward: "delete",
  deleteContentForward: "forwardDelete",
};

/** Edits like typing via Firefox's editor (trusted input, undo); false, unchanged, if it cannot. */
function editorEdit(
  element: HTMLElement,
  text: string,
  start: number,
  end: number,
  length: number,
  range: Range | undefined,
  inputType: string,
): boolean {
  const command = EDITOR_COMMANDS[inputType];
  if (!command || (!text && start === end)) return false;
  const document = element.ownerDocument;
  if (textControl(element)) {
    if (document.activeElement !== element) element.focus();
    if (document.activeElement !== element) return false;
    // email, number and date inputs have no selection API; whole-value edits still work.
    if (element.selectionStart !== null) element.setSelectionRange(start, end);
    else if (start === 0 && end === length) element.select();
    else return false;
  } else {
    // The editor turns line breaks into blocks, which DOM text verification would reject.
    if (text.includes("\n") || !range) return false;
    let host = element;
    while (host.parentElement?.isContentEditable) host = host.parentElement;
    if (document.activeElement !== host) host.focus();
    const selection = document.getSelection();
    if (document.activeElement !== host || !selection) return false;
    selection.removeAllRanges();
    selection.addRange(range);
  }
  try {
    return asAgent(() => document.execCommand(command, false, text));
  } catch {
    return false;
  }
}

