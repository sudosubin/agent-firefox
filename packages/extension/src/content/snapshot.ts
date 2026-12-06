/** The snapshot command: a depth-annotated role/name tree of the rendered document. */
import {
  LIMITS,
  type Args,
  type DocumentSnapshot,
  type SnapshotEntry,
} from "@extension/protocol/index";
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
  const root = refs.resolve({selector: args.selector});
  const maxDepth = args.depth ?? 16;
  // The walk stops at hidden subtrees, so only the root needs its ancestors checked.
  // Boxless wrappers (display: contents, slots) and visibility: hidden elements are skipped
  // themselves, but their descendants can still render.
  const shown = (element: HTMLElement): boolean | "descend" => {
    if (element === root) return semanticVisible(element);
    if (element.getAttribute("aria-hidden") === "true") return false;
    if (visible(element)) return true;
    const style = getComputedStyle(element);
    return style.display === "contents" || style.visibility === "hidden" ? "descend" : false;
  };
  // Depth-first in document order with an explicit stack: page nesting cannot exhaust ours.
  const stack: [HTMLElement, number][] = [[root, 0]];
  while (stack.length) {
    const [element, depth] = stack.pop()!;
    if (seen.has(element)) continue;
    seen.add(element);
    if (++visited > LIMITS.domNodes || entries.length >= LIMITS.snapshotEntries) {
      truncated = true;
      break;
    }
    const state = !UNRENDERED.has(element.localName) && shown(element);
    if (!state) continue;
    const elementRole = state === true && role(element),
      include = elementRole && (!args.interactive || interactiveRoles.has(elementRole));
    if (include && depth <= maxDepth) {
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
    if (depth > maxDepth) continue;
    const below = depth + (include ? 1 : 0),
      next = children(element);
    for (let i = next.length - 1; i >= 0; i--) stack.push([next[i], below]);
  }
  refs.prune();
  return {documentId: refs.documentId, entries, truncated, visited};
}
