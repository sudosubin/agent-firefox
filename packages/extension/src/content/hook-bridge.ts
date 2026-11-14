import {AgentError, LIMITS, type Args} from "@extension/protocol/index";
import {HOOK_CONTROL, HOOK_RECORD} from "@extension/content/hook-events";

type Entry = Record<string, unknown> & {kind: string; time: number};

/** Bounded per-document buffers fed by the MAIN-world page hook. */
export class HookBridge {
  private next: {action: string; text?: string} | undefined;
  hooked = false;

  constructor(private target: Document = document) {
    target.addEventListener(
      HOOK_RECORD,
      (event) => this.receive((event as CustomEvent).detail),
      true,
    );
  }
  /** Fixed geolocation for the page hook, or null to restore the real API. */
  geolocation(geo: Record<string, number> | null): void {
    this.control({geo});
  }
  private control(value: Record<string, unknown>): void {
    this.target.dispatchEvent(new CustomEvent(HOOK_CONTROL, {detail: JSON.stringify(value)}));
  }
}
