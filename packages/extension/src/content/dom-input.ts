/** Synthetic pointer, select and drag input (keyboard input is in keyboard.ts). */
import {AgentError} from "@extension/protocol/index";
import {DomControl} from "@extension/content/control";
import {enabled, normalize, visible} from "@extension/content/dom";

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
export function changed(element: HTMLElement): void {
  element.dispatchEvent(new Event("input", {bubbles: true}));
  element.dispatchEvent(new Event("change", {bubbles: true}));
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
