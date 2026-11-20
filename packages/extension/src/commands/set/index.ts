import {AgentError, type Args, type Rpc} from "@extension/protocol/index";
import {syncHooks} from "@extension/runtime/lifecycle";
import {updatePolicyListener} from "@extension/runtime/requests";
import type {Session} from "@extension/runtime/session";
import {assertControl, bridge, perSession, save, trackers} from "@extension/runtime/state";
import {sleep} from "@extension/runtime/time";
const MOBILE_SAFARI =
  "AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/140.0 Mobile/15E148 Safari/605.1.15";
/** HTTP authentication answers per session; in memory only, never persisted. */
class Credentials {
  private bySession = perSession<{username: string; password: string}>(() => this.sync());
  private answered = new Set<string>();
  private sync(): void {
    const listening = browser.webRequest.onAuthRequired.hasListener(this.listener);
    if (this.bySession.size && !listening)
      browser.webRequest.onAuthRequired.addListener(this.listener, {urls: ["<all_urls>"]}, [
        "blocking",
      ]);
    else if (!this.bySession.size && listening)
      browser.webRequest.onAuthRequired.removeListener(this.listener);
  }
}
/** Sizes the agent window, then measures, to approximate a CSS viewport. */
async function resize(
  session: Session,
  tab: browser.tabs.Tab,
  args: Args,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  if (session.windowId === undefined || tab.windowId !== session.windowId)
    throw new AgentError(
      "agent_window_required",
      "set viewport only resizes an agent window: use tab new --window",
      "none",
    );
  const [width, height] = (args.values || []).map(Number);
  let outer = {width, height};
  let measured = {viewportWidth: 0, viewportHeight: 0};
  for (let attempt = 0; attempt < 3; attempt++) {
    await browser.windows.update(session.windowId, outer);
    await sleep(150);
    measured = await bridge.send<{viewportWidth: number; viewportHeight: number}>(
      tab.id!,
      0,
      "measure",
      {},
      rpc,
    );
    if (measured.viewportWidth === width && measured.viewportHeight === height) break;
    outer = {
      width: outer.width + width - measured.viewportWidth,
      height: outer.height + height - measured.viewportHeight,
    };
  }
  return {
    requested: {width, height},
    viewport: {width: measured.viewportWidth, height: measured.viewportHeight},
  };
}
