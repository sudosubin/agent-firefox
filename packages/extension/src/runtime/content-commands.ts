import {
  AgentError,
  DOM_COMMANDS,
  LIMITS,
  PAGE_HOOK_COMMANDS,
  isReadOnly,
  type Args,
  type Rpc,
} from "@extension/protocol/index";
import {SnapshotHistory, snapshot} from "@extension/runtime/snapshot";
import type {Session} from "@extension/runtime/session";
import type {ContentBridge} from "@extension/runtime/content-bridge";
import type {References} from "@extension/runtime/references";

/** Content-script commands for a tab: element resolution, frames, grants, page hooks. */
export class ContentCommands {
  private snapshots = new SnapshotHistory();
  clear(tab?: number, nonce?: string): void {
    this.snapshots.clear(tab, nonce);
  }

  constructor(
    private bridge: ContentBridge,
    private refs: References,
    private canAct: (session: Session) => void,
  ) {}

  /** Snapshots keep a per-tab baseline for --diff, cleared on navigation. */
  async snapshot(session: Session, rpc: Rpc, tabId: number): Promise<Record<string, unknown>> {
    const generation = this.snapshots.generation;
    const observed = await snapshot(session.nonce, tabId, rpc, this.bridge, this.refs);
    return this.snapshots.render(session.nonce, tabId, rpc.args, observed, generation);
  }
}
