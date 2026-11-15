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
