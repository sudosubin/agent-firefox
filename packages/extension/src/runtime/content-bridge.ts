import {AgentError, type Args, type ContentResponse, type Rpc} from "@extension/protocol/index";

export class ContentBridge {
  private async ensure(tab: number, frame: number, rpc: Rpc): Promise<void> {
    const actual = await browser.tabs.get(tab);
    if (actual.discarded)
      throw new AgentError("tab_discarded", "Reload explicitly; discarded tabs have no live DOM");
    try {
      const result = await browser.tabs.sendMessage(
        tab,
        {type: "af:command", command: "ping", deadline: rpc.deadline},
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
    await browser.tabs.sendMessage(tab, {type: "af:grant"}, {frameId: frame});
  }
}
