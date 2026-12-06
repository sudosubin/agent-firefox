/** ARIA roles and accessible names (HTML-AAM and accname), and checked state. */
import {computeAccessibleName, getRole} from "dom-accessibility-api";
import {AgentError} from "@extension/protocol/index";
import {UNRENDERED, associatedControl, normalize, shadow} from "@extension/content/dom";

/** Longest accessible name or label kept. */
const MAX_NAME = 300;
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
/** Valid ARIA role tokens. */
const roles = new Set(
  "alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript suggestion superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem".split(
    " ",
  ),
);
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
function hiddenByStyle(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  return style.display === "none" || ["hidden", "collapse"].includes(style.visibility);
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
      (child.hidden || child.getAttribute("aria-hidden") === "true" || hiddenByStyle(child))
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
