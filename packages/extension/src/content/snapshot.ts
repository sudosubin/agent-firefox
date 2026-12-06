import {
  LIMITS,
  type Args,
  type DocumentSnapshot,
  type SnapshotEntry,
} from "@extension/protocol/index";
/** The snapshot command: a depth-annotated role/name tree of the rendered document. */
import {
  UNRENDERED,
  children,
  enabled,
  semanticVisible,
  valueOf,
  visible,
} from "@extension/content/dom";
import {CHECKED_ROLES, checkedState, name, role} from "@extension/content/aria";
import {DocumentRefs} from "@extension/content/refs";

const interactiveRoles = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "treeitem",
]);
export function snapshotDocument(args: Args, refs: DocumentRefs): DocumentSnapshot {
  const entries: SnapshotEntry[] = [],
    seen = new Set<Element>();
  let visited = 0,
    truncated = false;
  const root = refs.resolve({selector: args.selector || "body"});
  // The walk stops at hidden elements, so only the root needs its ancestors checked.
  const shown = (element: HTMLElement) =>
    element === root
      ? semanticVisible(element)
      : element.getAttribute("aria-hidden") !== "true" && visible(element);
  function walk(element: HTMLElement, depth: number): void {
    if (!element || seen.has(element)) return;
    seen.add(element);
    if (++visited > LIMITS.domNodes || entries.length >= LIMITS.snapshotEntries) {
      truncated = true;
      return;
    }
    if (UNRENDERED.has(element.localName) || !shown(element)) return;
    const elementRole = role(element),
      include = elementRole && (!args.interactive || interactiveRoles.has(elementRole));
    if (include && depth <= (args.depth ?? 16)) {
      const label = name(element, elementRole);
      if (label || interactiveRoles.has(elementRole) || !args.compact) {
        const input = element as HTMLInputElement,
          states: string[] = [];
        if (!enabled(element)) states.push("disabled");
        if (input.readOnly) states.push("readonly");
        if (CHECKED_ROLES.has(elementRole)) {
          const checked =
            element.hasAttribute("aria-checked") ||
            (element.localName === "input" && ["checkbox", "radio"].includes(input.type))
              ? checkedState(element)
              : undefined;
          if (checked !== undefined)
            states.push(checked === "mixed" ? "mixed" : checked ? "checked" : "unchecked");
          if (input.indeterminate) states.push("mixed");
        }
        for (const state of ["expanded", "selected", "pressed", "required", "invalid", "busy"]) {
          const value = element.getAttribute("aria-" + state);
          if (value !== null && value !== "false")
            states.push(value === "true" ? state : state + "=" + value.slice(0, 64));
        }
        if (/^h[1-6]$/.test(element.localName)) states.push("level=" + element.localName[1]);
        if (element.localName === "input" && input.type === "password") states.push("password");
        else if (["textbox", "searchbox", "spinbutton"].includes(elementRole) && valueOf(element))
          states.push("value=" + JSON.stringify(String(valueOf(element)).slice(0, 120)));
        entries.push({
          localRef: refs.ref(element),
          role: elementRole,
          name: label,
          depth,
          states,
          ...(args.annotate ? {box: element.getBoundingClientRect().toJSON()} : {}),
        });
      }
    }
    if (depth > (args.depth ?? 16)) return;
    for (const child of children(element)) walk(child, depth + (include ? 1 : 0));
  }
  walk(root, 0);
  refs.prune();
  return {documentId: refs.documentId, entries, truncated, visited};
}
