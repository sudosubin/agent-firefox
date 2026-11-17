/** Task tabs and session lifecycle: binding tabs, hooks, navigation, hold and close. */
import {AgentError, type Rpc} from "@extension/protocol/index";
import {navigate} from "@extension/runtime/navigation";
import {updatePolicyListener} from "@extension/runtime/requests";
import {
  activity,
  agentNavigation,
  armed,
  badges,
  content,
  logError,
  networkFor,
  refs,
  save,
  sessionClosed,
  sessions,
  trackers,
  transfers,
} from "@extension/runtime/state";
import {ClosedTabs, stamp} from "@extension/runtime/tab-keys";

export async function syncHooks(tabId: number, frameId?: number): Promise<void> {
  const active = trackers(tabId).filter((session) => !session.held);
  const geo = active.find((session) => session.geo)?.geo ?? null;
  const media = Object.assign({}, ...active.map((session) => session.mediaFeatures || {}));
  const message = {type: "af:hooks", armed: armed(tabId), geo, media};
  const frames =
    frameId === undefined
      ? ((await browser.webNavigation.getAllFrames({tabId}).catch(() => [])) || []).map(
          (frame) => frame.frameId,
        )
      : [frameId];
  await Promise.all(
    frames.map((frame) =>
      browser.tabs.sendMessage(tabId, message, {frameId: frame}).catch(() => {}),
    ),
  );
}
/** Console/error/dialog capture is attached to task tabs only. */
export async function attachHooks(tabId: number, frameId?: number): Promise<void> {
  await browser.scripting
    .executeScript({
      target: frameId === undefined ? {tabId, allFrames: true} : {tabId, frameIds: [frameId]},
      files: ["page.js"],
      world: "MAIN",
      injectImmediately: true,
    })
    .catch(() => {});
  await syncHooks(tabId, frameId);
}
export async function repaint(...affected: Session[]): Promise<void> {
  for (const session of affected) {
    await badges.paint(session);
    for (const tab of session.tabs) await badges.paintTab(sessions.values(), tab.nativeTabId);
  }
}
export function selectTab(session: Session, tab: TaskTab): void {
  if (session.selected !== undefined && session.selected !== tab.nativeTabId) {
    transfers.discard(session.selected, session.nonce);
    content.clear(session.selected, session.nonce);
  }
  session.selected = tab.nativeTabId;
}
export async function attach(
  session: Session,
  tab: browser.tabs.Tab,
  created = false,
): Promise<TaskTab> {
  const known = recordOf(session, tab.id);
  const record = trackTab(session, tab, created);
  if (!known) {
    await stamp(tab.id!, record.key!);
    networkFor(session);
    await attachHooks(tab.id!);
    await badges.paintTab(sessions.values(), tab.id!);
  }
  return record;
}
/** Runs an agent navigation; commits during it and 1s after (late redirects) are the agent's. */
export async function agentNavigate(
  tabId: number,
  verb: string,
  url: string | undefined,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  agentNavigation.set(tabId, Date.now() + rpc.timeout + 1000);
  try {
    return await navigate(tabId, verb, url, rpc, refs);
  } finally {
    agentNavigation.set(tabId, Date.now() + 1000);
  }
}
export function invalidateTab(id: number, frame?: number): void {
  content.clear(id);
  refs.clear(id, frame);
  transfers.discard(id);
}
export const closedTabs = new ClosedTabs();
export function forgetTab(id: number): void {
  invalidateTab(id);
  activity.delete(id);
  agentNavigation.delete(id);
  for (const session of sessions.values()) {
    const record = recordOf(session, id);
    if (!record) continue;
    closedTabs.remember(session, record);
    session.tabs = session.tabs.filter((tab) => tab !== record);
  }
}
export async function hold(tabId: number, reason: HoldReason): Promise<void> {
  if (!holdTab(sessions.values(), tabId, reason)) return;
  invalidateTab(tabId);
  await syncHooks(tabId);
  await repaint(...trackers(tabId));
  await save();
}
export async function handBack(session: Session): Promise<void> {
  release(session);
  content.clear(undefined, session.nonce);
  refs.clearSession(session.nonce);
  for (const tab of session.tabs) await syncHooks(tab.nativeTabId);
  await repaint(session);
  await browser.notifications.clear("af-help:" + session.name).catch(() => {});
  await save();
}
