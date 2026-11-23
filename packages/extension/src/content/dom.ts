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
export function descendants(root: HTMLElement): HTMLElement[] {
  const output: HTMLElement[] = [],
    seen = new Set<Element>();
  function walk(node: HTMLElement): void {
    if (!node || seen.has(node) || output.length >= LIMITS.domNodes) return;
    seen.add(node);
    output.push(node);
    for (const child of children(node)) walk(child);
  }
  walk(root);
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
function associatedControl(element: HTMLElement): HTMLElement | null {
  const label = ancestors(element).find((node) => node.localName === "label") as
    | HTMLLabelElement
    | undefined;
  return (label?.control as HTMLElement | null) || null;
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
/**
 * First valid ARIA token, else the HTML-AAM implicit role, else pseudo-roles for editable,
 * clickable and text-bearing elements so their content stays observable.
 */
export function role(element: HTMLElement): string | null {
  const explicit = element
    .getAttribute("role")
    ?.trim()
    .split(/\s+/)
    .find((token) => roles.has(token));
  if (explicit && !["none", "presentation"].includes(explicit)) return explicit;
  if (
    explicit &&
    element.tabIndex < 0 &&
    !element.hasAttribute("aria-label") &&
    !element.hasAttribute("aria-labelledby")
  )
    return null;
  const tag = element.localName;
  if (tag === "input") {
    const type = (element as HTMLInputElement).type;
    if (type === "hidden") return null;
    const implicit = getRole(element);
    // Password, date and other text-like inputs have no ARIA role but are typed into.
    return implicit && roles.has(implicit) ? implicit : "textbox";
  }
  if (tag === "th" && element.getAttribute("scope") === "row") return "rowheader";
  if (tag === "p") return "paragraph";
  if (["pre", "blockquote"].includes(tag)) return "text";
  const implicit = element.hasAttribute("role") ? null : getRole(element);
  if (implicit && roles.has(implicit) && !["presentation", "none", "document"].includes(implicit))
    // Sections and forms are landmarks only when named (HTML-AAM).
    return ["region", "form"].includes(implicit) && !labelName(element) ? null : implicit;
  if (implicit === "presentation") return null;
  if (element.isContentEditable) return "textbox";
  if (element.hasAttribute("onclick")) return "button";
  return [...element.childNodes].some(
    (node) => node.nodeType === Node.TEXT_NODE && normalize(node.textContent),
  )
    ? "text"
    : null;
}
const roles = new Set(
  "alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript suggestion superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem".split(
    " ",
  ),
);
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
function contentName(element: HTMLElement, hidden = false): string {
  let visited = 0;
  function text(node: Node): string {
    if (++visited > 1000) return "";
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const child = node as HTMLElement;
    if (UNRENDERED.has(child.localName)) return "";
    if (
      !hidden &&
      (child.hidden ||
        child.getAttribute("aria-hidden") === "true" ||
        ["none"].includes(getComputedStyle(child).display) ||
        ["hidden", "collapse"].includes(getComputedStyle(child).visibility))
    )
      return "";
    if (child !== element) {
      const label =
        child.getAttribute("aria-label") ||
        (child.localName === "img" ? child.getAttribute("alt") : null);
      if (label !== null) return label;
      if (["input", "textarea", "select"].includes(child.localName)) return "";
    }
    const assigned =
      child.localName === "slot" ? (child as HTMLSlotElement).assignedNodes({flatten: true}) : [];
    const nodes = assigned.length ? assigned : (shadow(child) || child).childNodes;
    return [...nodes].map(text).join("");
  }
  return normalize(text(element)).slice(0, MAX_NAME);
}
/** Containers and fields: never named from their (possibly huge) content. */
const NO_CONTENT = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "main",
  "navigation",
  "complementary",
  "article",
  "list",
  "table",
  "rowgroup",
  "group",
  "region",
  "form",
  "dialog",
  "banner",
  "contentinfo",
  "figure",
]);
/**
 * Accessible name per accname, else visible text for non-container roles: the library misses
 * closed shadow roots, ARIA fallback roles ("unknown switch") and paragraph or list item text.
 */
export function name(element: HTMLElement, elementRole: string): string {
  if (elementRole === "text")
    return normalize(
      [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join(" "),
    ).slice(0, MAX_NAME);
  let label = "";
  try {
    label = normalize(computeAccessibleName(element)).slice(0, MAX_NAME);
  } catch {}
  if (!label && !NO_CONTENT.has(elementRole)) label = contentName(element);
  if (
    !label &&
    element.localName === "input" &&
    ["button", "submit", "reset"].includes((element as HTMLInputElement).type)
  )
    label = (element as HTMLInputElement).value;
  return (
    label ||
    normalize(element.getAttribute("title")) ||
    normalize(element.getAttribute("placeholder"))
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
  prune(): void {
    for (const [id, node] of this.nodes) if (!node.isConnected) this.nodes.delete(id);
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
