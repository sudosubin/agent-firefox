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
  /** The default tab path: page-hook buffers, or a DOM command in the content script. */
  async execute(
    session: Session,
    rpc: Rpc,
    tab: browser.tabs.Tab,
  ): Promise<Record<string, unknown>> {
    const {command, args} = rpc;
    const tabId = tab.id!;
    if (PAGE_HOOK_COMMANDS.includes(command)) return this.pageHook(session, rpc, tabId);
    if (!DOM_COMMANDS.includes(command))
      throw new AgentError("unsupported_capability", "Unsupported command");
    // The pipeline checked control just before; grant re-checks it after its await.
    const readonly = isReadOnly(command, args);
    const directed = this.refs.target(session.nonce, tabId, {
      ...args,
      ...(command === "wait" && args.target ? {selector: args.target} : {}),
      timeout: rpc.timeout,
    });
    // frame TARGET: CSS selectors (not refs, which know their frame) go to that frame.
    if (
      session.frameTarget?.tab === tabId &&
      !args.selector?.startsWith("@") &&
      !["read", "network.replay", "clipboard"].includes(command)
    )
      directed.frame = session.frameTarget.frame;
    if (command === "drag") directed.args = this.dropTarget(session, tabId, directed, args);
    if (!readonly) await this.bridge.grant(tabId, directed.frame, rpc, () => this.canAct(session));
    return this.bridge.send(tabId, directed.frame, command, directed.args, rpc);
  }
  /** A drop target ref must live in the same document as the drag source. */
  private dropTarget(
    session: Session,
    tabId: number,
    source: {frame: number; args: Args},
    args: Args,
  ): Args {
    if (!args.target?.startsWith("@")) {
      if (source.frame !== 0)
        throw new AgentError("invalid_arguments", "Use a ref for a drop target inside an iframe");
      return source.args;
    }
    const target = this.refs.target(session.nonce, tabId, {selector: args.target});
    if (
      target.frame !== source.frame ||
      (source.args.documentId && target.args.documentId !== source.args.documentId)
    )
      throw new AgentError(
        "invalid_arguments",
        "Drag source and drop target must be in the same document",
        "none",
      );
    return {
      ...source.args,
      target: undefined,
      targetLocalRef: target.args.localRef,
      documentId: target.args.documentId,
    };
  }
  /** Console/errors read every frame; dialog answers apply to the main document. */
  private async pageHook(
    session: Session,
    rpc: Rpc,
    tabId: number,
  ): Promise<Record<string, unknown>> {
    const {command, args} = rpc;
    if (command === "dialog" && args.action !== "status") {
      this.canAct(session);
      await this.bridge.grant(tabId, 0, rpc, () => this.canAct(session));
      return this.bridge.send(tabId, 0, command, args, rpc);
    }
    const frames = ((await browser.webNavigation.getAllFrames({tabId})) || []).slice(
      0,
      LIMITS.frames,
    );
    const key = command === "dialog" ? "dialogs" : "entries";
    const merged: Record<string, unknown>[] = [];
    const gaps: {frameId: number; reason: string}[] = [];
    let dropped = 0,
      hooked = false,
      pending: unknown = null;
    for (const frame of frames) {
      try {
        const data = await this.bridge.send<Record<string, unknown>>(
          tabId,
          frame.frameId,
          command,
          args,
          rpc,
        );
        for (const entry of (data[key] as Record<string, unknown>[]) || [])
          merged.push({...entry, frameId: frame.frameId});
        dropped += Number(data.dropped || 0);
        hooked ||= data.hooked === true;
        if (frame.frameId === 0) pending = data.pending ?? null;
      } catch (cause) {
        gaps.push({
          frameId: frame.frameId,
          reason: cause instanceof AgentError ? cause.code : "frame_unavailable",
        });
      }
    }
    merged.sort((a, b) => Number(a.time) - Number(b.time));
    return {
      [key]: merged,
      ...(command === "dialog" ? {pending} : {dropped}),
      hooked,
      source: "page-hook",
      coverage: {frames: frames.length, gaps},
    };
  }
}
