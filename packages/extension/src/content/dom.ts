import {computeAccessibleName, getRole} from "dom-accessibility-api";
import {AgentError, LIMITS, type Args} from "@extension/protocol/index";

export const normalize = (text: string | null | undefined) =>
  (text ?? "").replace(/\s+/g, " ").trim();
/** Longest accessible name or label kept. */
const MAX_NAME = 300;
/** Elements whose content is never rendered text. */
export const UNRENDERED = new Set(["script", "style", "template", "noscript"]);
/** Roles whose checked state comes from aria-checked. */
export const CHECKED_ROLES = new Set([
  "checkbox",
  "radio",
  "switch",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "treeitem",
]);
function shadow(element: Element): ShadowRoot | null {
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
export function checkedTarget(element: HTMLElement): HTMLElement | null {
  if (element instanceof HTMLInputElement && ["checkbox", "radio"].includes(element.type))
    return element;
  if (CHECKED_ROLES.has(role(element) || "") && element.hasAttribute("aria-checked"))
    return element;
  const control = associatedControl(element);
  if (control instanceof HTMLInputElement && ["checkbox", "radio"].includes(control.type))
    return control;
  const nested = element.querySelectorAll<HTMLInputElement>(
    'input[type="checkbox"],input[type="radio"]',
  );
  if (nested.length > 1)
    throw new AgentError(
      "ambiguous_target",
      "Multiple nested checked controls; choose a unique target",
    );
  return nested[0] || null;
}
export function checkedState(element: HTMLElement): boolean | "mixed" | undefined {
  const target = checkedTarget(element);
  if (!target) return undefined;
  if (target instanceof HTMLInputElement) return target.checked;
  const value = target.getAttribute("aria-checked");
  return value === "mixed" ? "mixed" : value === "true";
}
export function query(selector: string): HTMLElement[] {
  try {
    if (!selector.startsWith("xpath="))
      return [...document.querySelectorAll<HTMLElement>(selector)];
    const result = document.evaluate(
      selector.slice(6),
      document,
      null,
      XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      null,
    );
    if (result.snapshotLength > LIMITS.domNodes)
      throw new AgentError("lookup_too_large", "XPath exceeds 20,000 nodes");
    return Array.from({length: result.snapshotLength}, (_, index) => {
      const node = result.snapshotItem(index)!;
      if (node.nodeType !== Node.ELEMENT_NODE)
        throw new AgentError("invalid_selector", "XPath must select elements");
      return node as HTMLElement;
    });
  } catch (cause) {
    if (cause instanceof AgentError) throw cause;
    throw new AgentError("invalid_selector", "Invalid CSS or xpath= selector");
  }
}
export function valueOf(element: HTMLElement): unknown {
  return "value" in element ? element.value : undefined;
}
export function labelName(element: HTMLElement): string {
  return explicitName(element, new Set());
}
function explicitName(element: HTMLElement, seen: Set<Element>): string {
  if (seen.has(element) || seen.size >= 32) return "";
  seen.add(element);
  const ids = element.getAttribute("aria-labelledby"),
    root = element.getRootNode() as Document | ShadowRoot;
  if (ids) {
    const label = [...new Set(ids.trim().split(/\s+/))]
      .map((id) => {
        const target = root.getElementById(id) as HTMLElement | null;
        return target ? explicitName(target, seen) || normalize(target.textContent) : "";
      })
      .join(" ");
    if (normalize(label)) return normalize(label).slice(0, MAX_NAME);
  }
  const label = element.getAttribute("aria-label");
  if (normalize(label)) return normalize(label).slice(0, MAX_NAME);
  return normalize(
    [...((element as HTMLInputElement).labels || [])]
      .map((node) => contentName(node, true))
      .join(" "),
  ).slice(0, MAX_NAME);
}
export class DocumentRefs {
  readonly documentId = crypto.randomUUID();
  private nodes = new Map<string, HTMLElement>();
  private ids = new WeakMap<Element, string>();
  private sequence = 0;

  ref(element: HTMLElement): string {
    let id = this.ids.get(element);
    if (!id) {
      id = "l" + ++this.sequence;
      this.ids.set(element, id);
    }
    this.nodes.set(id, element);
    while (this.nodes.size > LIMITS.refs) this.nodes.delete(this.nodes.keys().next().value!);
    return id;
  }
  resolve(args: Args, options?: {missing?: false; active?: boolean}): HTMLElement;
  resolve(args: Args, options: {missing: true; active?: boolean}): HTMLElement | null;
  resolve(args: Args, {missing = false, active = false} = {}): HTMLElement | null {
    if (args.localRef) {
      if (args.documentId !== this.documentId || !this.nodes.has(args.localRef))
        throw new AgentError(
          "stale_ref",
          "Ref belongs to a different document or was not observed",
        );
      const element = this.nodes.get(args.localRef)!;
      if (element.isConnected) return element;
      if (missing) return null;
      throw new AgentError("stale_ref", "Observed node was removed; take a new snapshot");
    }
    if (!args.selector && active) {
      let element = document.activeElement;
      while (element && shadow(element)?.activeElement) element = shadow(element)!.activeElement;
      if (!element || element === document.body)
        throw new AgentError("no_focused_element", "Focus a form control first");
      return element as HTMLElement;
    }
    const matches = query(args.selector || "body");
    if (matches.length > 1)
      throw new AgentError(
        "ambiguous_target",
        "Selector matches multiple elements; choose a unique selector or ref",
      );
    if (!matches.length && !missing)
      throw new AgentError("target_not_found", "No element matches the selector");
    return matches[0] || null;
  }
}

