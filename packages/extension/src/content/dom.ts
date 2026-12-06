/** DOM traversal across shadow roots and slots, visibility and enabled state. */
import {LIMITS} from "@extension/protocol/index";

export const normalize = (text: string | null | undefined) =>
  (text ?? "").replace(/\s+/g, " ").trim();
/** Elements whose content is never rendered text. */
export const UNRENDERED = new Set(["script", "style", "template", "noscript"]);
export function shadow(element: Element): ShadowRoot | null {
  return (
    (element as Element & {openOrClosedShadowRoot?: ShadowRoot}).openOrClosedShadowRoot ||
    element.shadowRoot
  );
}
export function* ancestors(element: Element): Generator<Element> {
  for (
    let node: Element | null = element;
    node;
    node =
      node.assignedSlot || node.parentElement || (node.getRootNode() as ShadowRoot).host || null
  )
    yield node;
}
export function children(element: HTMLElement): HTMLElement[] {
  const assigned =
    element.localName === "slot"
      ? (element as HTMLSlotElement).assignedElements({flatten: true})
      : [];
  return [...(assigned.length ? assigned : (shadow(element) || element).children)] as HTMLElement[];
}
/** ROOT and what it renders, in document order, up to LIMITS.domNodes. */
export function descendants(root: HTMLElement): HTMLElement[] {
  const output: HTMLElement[] = [],
    seen = new Set<Element>(),
    stack = [root];
  while (stack.length && output.length < LIMITS.domNodes) {
    const node = stack.pop()!;
    if (!node || seen.has(node)) continue;
    seen.add(node);
    output.push(node);
    const next = children(node);
    for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]);
  }
  return output;
}
/** Rendered with a box, not transparent, and not visibility: hidden itself. */
export function visible(element: HTMLElement | null): boolean {
  return Boolean(
    element?.isConnected &&
    element.getClientRects().length &&
    element.checkVisibility({opacityProperty: true, visibilityProperty: true}),
  );
}
export function associatedControl(element: HTMLElement): HTMLElement | null {
  const label = ancestors(element).find((node) => node.localName === "label") as
    | HTMLLabelElement
    | undefined;
  return label?.control ?? null;
}
export function enabled(element: HTMLElement): boolean {
  return [element, associatedControl(element)].every(
    (target) =>
      !target ||
      (!target.matches(":disabled") &&
        !ancestors(target).some(
          (node) => node.hasAttribute("inert") || node.getAttribute("aria-disabled") === "true",
        )),
  );
}
export function semanticVisible(element: HTMLElement): boolean {
  return (
    visible(element) &&
    !ancestors(element).some((node) => node.getAttribute("aria-hidden") === "true")
  );
}
export function valueOf(element: HTMLElement): unknown {
  return "value" in element ? element.value : undefined;
}

/** Re-runs `check` every `interval` ms until it returns a value or `timeout` ms pass; checks at least once. */
export async function poll<T>(
  timeout: number,
  interval: number,
  check: () => T | undefined,
): Promise<T | undefined> {
  const deadline = Date.now() + timeout;
  do {
    const value = check();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, interval));
  } while (Date.now() < deadline);
  return undefined;
}
