import {
  AgentError,
  type Args,
  type ContentMessage,
  type ContentResponse,
  type Rpc,
} from "@extension/protocol/index";

/** Every frame of the tab, as Firefox lists them. */
export async function framesOf(
  tabId: number,
): Promise<browser.webNavigation._GetAllFramesReturnDetails[]> {
  return (await browser.webNavigation.getAllFrames({tabId})) || [];
}
/** A frame left out of a multi-frame result, and why. */
export function frameGap(frameId: number, cause: unknown): {frameId: number; reason: string} {
  return {frameId, reason: cause instanceof AgentError ? cause.code : "frame_unavailable"};
}

export class ContentBridge {
  private async ensure(tab: number, frame: number, rpc: Rpc): Promise<void> {
    const actual = await browser.tabs.get(tab);
    if (actual.discarded)
      throw new AgentError("tab_discarded", "Reload explicitly; discarded tabs have no live DOM");
    try {
      const result = await browser.tabs.sendMessage(
        tab,
        {type: "af:command", command: "ping", deadline: rpc.deadline} satisfies ContentMessage,
        {frameId: frame},
      );
      if (result.ok) return;
    } catch {}
    try {
      await browser.scripting.executeScript({
        target: {tabId: tab, frameIds: [frame]},
        files: ["content.js"],
      });
    } catch {
      throw new AgentError(
        "permission_required",
        "Cannot inject this frame. Check host permission and Firefox restricted-page rules.",
        "none",
      );
    }
  }
  async grant(tab: number, frame: number, rpc: Rpc, canAct: () => void): Promise<void> {
    await this.ensure(tab, frame, rpc);
    canAct();
    await browser.tabs.sendMessage(tab, {type: "af:grant"} satisfies ContentMessage, {
      frameId: frame,
    });
  }
  /** READY skips the tab check and injection, for a frame just granted or probed. */
  async send<T = Record<string, unknown>>(
    tab: number,
    frame: number,
    command: string,
    args: Args,
    rpc: Rpc,
    ready = false,
  ): Promise<T> {
    if (!ready) await this.ensure(tab, frame, rpc);
    try {
      if (Date.now() > rpc.deadline)
        throw new AgentError("deadline_expired", "Expired before content dispatch", "none");
      const response: ContentResponse<T> = await browser.tabs.sendMessage(
        tab,
        {type: "af:command", command, args, deadline: rpc.deadline} satisfies ContentMessage,
        {frameId: frame},
      );
      if (!response.ok)
        throw new AgentError(
          response.error.code,
          response.error.message,
          response.error.effect_state,
        );
      return response.data;
    } catch (cause) {
      if (cause instanceof AgentError) throw cause;
      // Dispatch may have submitted/navigated before the connection disappeared.
      throw new AgentError(
        "document_unavailable",
        "Document changed or stopped responding; inspect before retrying an action",
        "unknown",
      );
    }
  }
}
