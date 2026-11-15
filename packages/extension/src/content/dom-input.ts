/** Shared building blocks of synthetic DOM input (commands/act.ts wires them to commands). */
import {AgentError, LIMITS} from "@extension/protocol/index";
import {DomControl} from "@extension/content/control";
import {descendants, enabled, normalize, role, visible} from "@extension/content/dom";
import {edit, textControl} from "@extension/content/dom-edit";
import {graphemes, keyboardInit, parseChord, type Chord} from "@extension/content/dom-keys";

/** Marks results produced by synthetic DOM events, not trusted input. */
export const SYNTHETIC = {input: "dom-synthetic"} as const;
const delay = () => new Promise((resolve) => setTimeout(resolve, 0));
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
export async function actionable(
  element: HTMLElement,
  {editing = false, needsEnabled = true} = {},
): Promise<Point> {
  if (!visible(element)) throw new AgentError("target_hidden", "Target is not visible");
  if (needsEnabled && !enabled(element))
    throw new AgentError("target_disabled", "Target is disabled or inert");
  if (editing && (element as HTMLInputElement).readOnly)
    throw new AgentError("target_readonly", "Target is read-only");
  element.scrollIntoView({block: "center", inline: "center", behavior: "instant"});
  await delay();
  if (!element.isConnected || !visible(element))
    throw new AgentError("stale_ref", "Target disappeared during preparation");
  const point = center(element);
  const root = element.getRootNode() as Document | ShadowRoot;
  const hit =
    root.elementFromPoint?.(point.x, point.y) || document.elementFromPoint(point.x, point.y);
  if (!hit || (hit !== element && !element.contains(hit) && hit !== (root as ShadowRoot).host))
    throw new AgentError("target_covered", "Another element covers the target's action point");
  return point;
}
/** Dispatches a pointer or mouse event at a point; pointer events default to the primary mouse. */
export function pointer(
  target: Element,
  type: string,
  point: Point,
  extra: PointerEventInit = {},
): boolean {
  const init = {
    bubbles: !["pointerenter", "pointerleave", "mouseenter", "mouseleave"].includes(type),
    cancelable: true,
    composed: true,
    clientX: point.x,
    clientY: point.y,
    view: window,
    ...extra,
  };
  const event = type.startsWith("pointer")
    ? new PointerEvent(type, {pointerId: 1, pointerType: "mouse", isPrimary: true, ...init})
    : new MouseEvent(type, init);
  return target.dispatchEvent(event);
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
export async function drag(
  source: HTMLElement,
  target: HTMLElement,
  control: DomControl,
): Promise<object> {
  const generation = control.capture();
  const from = await actionable(source);
  const to = await actionable(target, {needsEnabled: false});
  control.assert(generation);
  if (!draggable(source)) {
    // Pointer-driven libraries listen for down/move/up on the document.
    pointer(source, "pointerdown", from, {buttons: 1});
    pointer(source, "mousedown", from, {buttons: 1});
    for (let step = 1; step <= 4; step++) {
      const point = {
        x: from.x + ((to.x - from.x) * step) / 4,
        y: from.y + ((to.y - from.y) * step) / 4,
      };
      const over = document.elementFromPoint(point.x, point.y) || target;
      pointer(over, "pointermove", point, {buttons: 1});
      pointer(over, "mousemove", point, {buttons: 1});
    }
    control.assert(generation);
    pointer(target, "pointerup", to);
    pointer(target, "mouseup", to);
    return {applied: true, ...SYNTHETIC, method: "pointer"};
  }
  const data = new DataTransfer();
  const fire = (element: HTMLElement, type: string, point: Point) =>
    element.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: !["dragleave", "dragend"].includes(type),
        composed: true,
        clientX: point.x,
        clientY: point.y,
        dataTransfer: data,
      }),
    );
  pointer(source, "pointerdown", from, {buttons: 1});
  pointer(source, "mousedown", from, {buttons: 1});
  if (!fire(source, "dragstart", from))
    return {
      applied: true,
      ...SYNTHETIC,
      method: "html5",
      dropped: false,
      reason: "dragstart-cancelled",
    };
  fire(source, "drag", from);
  control.assert(generation);
  fire(target, "dragenter", to);
  const refused = fire(target, "dragover", to);
  let dropped = false;
  if (refused) fire(target, "dragleave", to);
  else {
    fire(target, "drop", to);
    dropped = true;
  }
  fire(source, "dragend", to);
  pointer(target, "pointerup", to);
  pointer(target, "mouseup", to);
  return {applied: true, ...SYNTHETIC, method: "html5", dropped};
}
