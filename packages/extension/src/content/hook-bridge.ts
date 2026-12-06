import {AgentError, LIMITS, type Args} from "@extension/protocol/index";
import {HOOK_CONTROL, HOOK_RECORD} from "@extension/content/hook-events";

type Entry = Record<string, unknown> & {kind: string; time: number};
/** A buffered entry: its buffer already says its kind. */
type Buffered = Omit<Entry, "kind">;

/** Bounded per-document buffers fed by the MAIN-world page hook. */
export class HookBridge {
  private console: Buffered[] = [];
  private errors: Buffered[] = [];
  private dialogs: Buffered[] = [];
  private dropped = {console: 0, errors: 0, dialogs: 0};
  private next: {action: string; text?: string} | undefined;
  hooked = false;

  constructor() {
    document.addEventListener(
      HOOK_RECORD,
      (event) => this.receive((event as CustomEvent).detail),
      true,
    );
  }
  private receive(detail: unknown): void {
    let entry: Entry;
    try {
      entry = JSON.parse(String(detail).slice(0, LIMITS.pageEntryBytes * 4));
    } catch {
      return;
    }
    if (!entry || typeof entry !== "object") return;
    if (entry.kind === "ready") {
      this.hooked = true;
      return;
    }
    for (const key of ["text", "message", "stack", "source"])
      if (typeof entry[key] === "string")
        entry[key] = (entry[key] as string).slice(0, LIMITS.pageEntryBytes);
    if (typeof entry.time !== "number") entry.time = Date.now();
    if (entry.kind === "console") this.push("console", entry, LIMITS.consoleEntries);
    else if (entry.kind === "error") this.push("errors", entry, LIMITS.errorEntries);
    else if (entry.kind === "dialog") {
      this.next = undefined;
      this.push("dialogs", entry, LIMITS.dialogEntries);
    }
  }
  private push(kind: "console" | "errors" | "dialogs", entry: Entry, limit: number): void {
    const list = this[kind];
    const {kind: _, ...rest} = entry;
    list.push(rest);
    while (list.length > limit) {
      list.shift();
      this.dropped[kind]++;
    }
  }
  /** Fixed geolocation for the page hook, or null to restore the real API. */
  geolocation(geo: Record<string, number> | null): void {
    this.control({geo});
  }
  /** Emulated media features for the page's matchMedia. */
  media(features: Record<string, string>): void {
    this.control({media: features});
  }
  /** Arms or disarms non-blocking dialogs in the page hook. */
  arm(armed: boolean): void {
    this.control({armed});
  }
  private control(value: Record<string, unknown>): void {
    document.dispatchEvent(new CustomEvent(HOOK_CONTROL, {detail: JSON.stringify(value)}));
  }
  /** The buffered entries of KIND, emptied when CLEAR. */
  read(kind: "console" | "errors", clear: boolean): Record<string, unknown> {
    const result = {entries: [...this[kind]], dropped: this.dropped[kind], hooked: this.hooked};
    if (clear) {
      this[kind] = [];
      this.dropped[kind] = 0;
    }
    return result;
  }
  /** dialog status, or the answer for the next confirm/prompt. */
  dialog(args: Args): Record<string, unknown> {
    if (args.action === "status")
      return {dialogs: [...this.dialogs], pending: this.next ?? null, hooked: this.hooked};
    if (!this.hooked)
      throw new AgentError(
        "hook_unavailable",
        "Dialog handling is not attached to this document; select the tab first",
        "none",
      );
    this.next = {action: args.action!, ...(args.text === undefined ? {} : {text: args.text})};
    this.control({next: this.next});
    return {pending: this.next, appliesTo: "next confirm/prompt in this document"};
  }
}
