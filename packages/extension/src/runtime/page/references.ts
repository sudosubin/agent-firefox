import {AgentError, LIMITS, type Args} from "@extension/protocol/index";

interface Reference {
  nonce: string;
  tab: number;
  frame: number;
  documentId: string;
  localRef: string;
}
const identity = (ref: Reference) =>
  `${ref.nonce}:${ref.tab}:${ref.frame}:${ref.documentId}:${ref.localRef}`;

export class References {
  private refs = new Map<string, Reference>();
  private ids = new Map<string, string>();
  constructor(
    public next = 0,
    private limit: number = LIMITS.refs,
  ) {}

  add(ref: Reference): string {
    const key = identity(ref),
      existing = this.ids.get(key);
    if (existing) return existing;
    const id = "e" + ++this.next;
    this.refs.set(id, ref);
    this.ids.set(key, id);
    while (this.refs.size > this.limit) this.remove(this.refs.keys().next().value!);
    return id;
  }
  clear(tab: number, frame?: number): void {
    for (const [id, ref] of this.refs)
      if (ref.tab === tab && (frame === undefined || ref.frame === frame)) this.remove(id);
  }
  clearSession(nonce: string): void {
    for (const [id, ref] of this.refs) if (ref.nonce === nonce) this.remove(id);
  }
  target(nonce: string, tab: number, args: Args): {frame: number; args: Args} {
    if (!args.selector?.startsWith("@")) return {frame: 0, args};
    const ref = this.refs.get(args.selector.slice(1));
    if (!ref || ref.nonce !== nonce || ref.tab !== tab)
      throw new AgentError(
        "stale_ref",
        "Ref does not belong to this session/tab; take a fresh snapshot",
        "none",
      );
    return {
      frame: ref.frame,
      args: {...args, selector: undefined, localRef: ref.localRef, documentId: ref.documentId},
    };
  }
  private remove(id: string): void {
    const ref = this.refs.get(id)!;
    this.ids.delete(identity(ref));
    this.refs.delete(id);
  }
}
