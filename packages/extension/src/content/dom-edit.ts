import {AgentError} from "@extension/protocol/index";
import {asAgent} from "@extension/content/control";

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
  if (textControl(element)) {
    if (append) {
      start = element.selectionStart ?? before.length;
      end = element.selectionEnd ?? start;
    }
  } else {
    const selection = element.ownerDocument.getSelection();
    if (append && selection?.rangeCount) {
      const selected = selection.getRangeAt(0);
      if (element.contains(selected.startContainer) && element.contains(selected.endContainer))
        range = selected.cloneRange();
    }
    if (!range) {
      range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      if (append) range.collapse(false);
    }
    const prefix = element.ownerDocument.createRange();
    prefix.selectNodeContents(element);
    prefix.setEnd(range.startContainer, range.startOffset);
    start = prefix.toString().length;
    end = start + range.toString().length;
  }
  const expected = before.slice(0, start) + text + before.slice(end);
  const selectionBefore = textControl(element)
    ? [element.selectionStart, element.selectionEnd]
    : undefined;
  const rangeBefore = range
    ? [range.startContainer, range.startOffset, range.endContainer, range.endOffset]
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
  if (
    !element.isConnected ||
    value() !== before ||
    (append &&
      textControl(element) &&
      selectionBefore &&
      (element.selectionStart !== selectionBefore[0] ||
        element.selectionEnd !== selectionBefore[1])) ||
    (range &&
      rangeBefore &&
      (range.startContainer !== rangeBefore[0] ||
        range.startOffset !== rangeBefore[1] ||
        range.endContainer !== rangeBefore[2] ||
        range.endOffset !== rangeBefore[3] ||
        !element.contains(range.startContainer) ||
        !element.contains(range.endContainer)))
  )
    throw new AgentError(
      "edit_not_applied",
      "Page changed the edit target during beforeinput; inspect before retrying",
      "unknown",
    );
  const native = editorEdit(element, text, start, end, before.length, range, inputType);
  if (!native) synthetic(element, text, start, expected, range, inputType);
  element.dispatchEvent(new Event("change", {bubbles: true}));
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (!element.isConnected || plain(value()) !== plain(expected))
    throw new AgentError(
      "edit_not_applied",
      "DOM value did not retain the requested edit; app may require native input",
      "unknown",
    );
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

function synthetic(
  element: HTMLElement,
  text: string,
  start: number,
  expected: string,
  range: Range | undefined,
  inputType: string,
): void {
  if (textControl(element)) {
    const view = element.ownerDocument.defaultView!;
    const prototype =
      element.localName === "textarea"
        ? view.HTMLTextAreaElement.prototype
        : view.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, expected);
    if (element.selectionStart !== null)
      element.setSelectionRange(start + text.length, start + text.length);
  } else {
    range!.deleteContents();
    const node = element.ownerDocument.createTextNode(text);
    range!.insertNode(node);
    range!.setStartAfter(node);
    range!.collapse(true);
    const selection = element.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range!);
  }
  element.dispatchEvent(new InputEvent("input", {bubbles: true, inputType, data: text || null}));
}
