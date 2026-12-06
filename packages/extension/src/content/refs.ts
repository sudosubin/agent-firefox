/** Elements by CSS or xpath= selector, and the refs this document hands out. */
import {AgentError, LIMITS, type Args} from "@extension/protocol/index";
import {shadow} from "@extension/content/dom";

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
      throw new AgentError("lookup_too_large", `XPath exceeds ${LIMITS.domNodes} nodes`);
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
