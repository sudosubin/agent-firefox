import {AgentError} from "@extension/protocol/index";

/** Agent actions Firefox makes trusted (click(), editor commands): input detection skips them. */
let agentInput = 0;
export function asAgent<T>(action: () => T): T {
  agentInput++;
  try {
    return action();
  } finally {
    agentInput--;
  }
}

/** Elements a person acts on; clicking anything else only looks around. */
const INTERACTIVE = [
  "a[href],button,input,select,textarea,summary,label,option,video,audio,[onclick]",
  "[contenteditable]:not([contenteditable=false])",
  "[role]:not([role=presentation],[role=none],[role=generic],[role=document])",
].join(",");
/** Keys that scroll or move focus, unless a control has the focus (then they change it). */
const LOOKING_KEYS = new Set([
  " ",
  ..."ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown Home End".split(" "),
]);
/** Keys that never change a page. */
const IDLE_KEYS = new Set("Shift Control Alt Meta AltGraph CapsLock Tab".split(" "));

export type IntentEvent = Pick<Event, "type" | "target"> &
  Partial<Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "composedPath">>;

/**
 * Whether human input may change what the agent relies on. Scrolling, copying, finding and
 * clicking page background do not; typing and acting on controls do. Unknown input counts.
 */
export function changesPage(event: IntentEvent): boolean {
  if (event.type !== "keydown" && event.type !== "pointerdown") return true;
  const key = event.key ?? "";
  if (event.type === "keydown") {
    if (IDLE_KEYS.has(key)) return false;
    if ((event.ctrlKey || event.metaKey) && /^[cfa]$/i.test(key)) return false;
    if (!LOOKING_KEYS.has(key)) return true;
  }
  const target = event.composedPath?.()[0] ?? event.target;
  return Boolean((target as Partial<Element> | null)?.closest?.(INTERACTIVE));
}

export class DomControl {
  private generation = 0;
  private blocked = false;

  capture(): number {
    if (this.blocked)
      throw new AgentError("human_intervention", "Control was revoked before DOM input");
    return this.generation;
  }
  assert(generation: number): void {
    if (this.capture() !== generation)
      throw new AgentError("human_intervention", "Control changed during input preparation");
  }
  get revoked(): boolean {
    return this.blocked;
  }
  grant(): void {
    this.blocked = false;
  }
  revoke(): void {
    this.blocked = true;
    this.generation++;
  }
  isHuman(event: Pick<Event, "isTrusted">): boolean {
    return event.isTrusted && agentInput === 0;
  }
  click(element: Pick<HTMLElement, "click">): void {
    // Checkbox default actions may emit trusted input; suppress only this click stack.
    asAgent(() => element.click());
  }
}
