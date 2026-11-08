/** Shared building blocks of synthetic DOM input (commands/act.ts wires them to commands). */
import {AgentError, LIMITS} from "@extension/protocol/index";
import {descendants, enabled, normalize, role, visible} from "@extension/content/dom";
import {edit, textControl} from "@extension/content/dom-edit";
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

/** The editor writes no-break spaces where a typed space would collapse. */
function plain(text: string): string {
  return text.replaceAll(" ", " ");
}

