/** Task tabs and session lifecycle: binding tabs, hooks, navigation, hold and close. */
import {AgentError, type Rpc} from "@extension/protocol/index";
import {navigate} from "@extension/runtime/navigation";
import {networkFor, updatePolicyListener} from "@extension/runtime/requests";
import {
  type HoldReason,
  type Session,
  type TaskTab,
  containerId,
  holdSession,
  holdTab,
  release,
  resolveSession,
} from "@extension/runtime/session";
import {
  acquireLease,
  assertTabContainer,
  assignLabel,
  getTab,
  recordOf,
  resolveTabTarget,
  selected,
  shouldCleanup,
  tabListing,
  trackTab,
  untrack,
} from "@extension/runtime/session-tabs";
import {
  armed,
  badges,
  content,
  logError,
  refs,
  save,
  sessionClosed,
  sessions,
  setFlag,
  trackers,
  transfers,
} from "@extension/runtime/state";
import {ClosedTabs, stamp} from "@extension/runtime/tab-keys";
import {
  forgetAttribution,
  navigationEnded,
  navigationStarted,
} from "@extension/runtime/attribution";
import {dismiss} from "@extension/runtime/notifications";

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
export async function sessionFor(
  rpc: Rpc,
  target: browser.tabs.Tab | undefined,
  starts: boolean,
): Promise<Session> {
  const existing = sessions.get(rpc.session);
  const requested = rpc.container ? await containerId(rpc.container) : undefined;
  const session = resolveSession(existing, rpc, requested, target, starts);
  if (!existing) {
    sessions.set(session.name, session);
    updatePolicyListener();
    await save();
  }
  return session;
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
/** The tab a command runs in: an explicit --tab (ownership checked by the pipeline), else the selection. */
export async function commandTab(session: Session, rpc: Rpc): Promise<browser.tabs.Tab> {
  if (rpc.tab === undefined) return selected(session);
  const tab = await getTab(resolveTabTarget(session, rpc.tab));
  assertTabContainer(session, tab);
  return tab;
}
export async function newTab(
  session: Session,
  url: string | undefined,
  label: string | undefined,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  const {tab, grouped} = await badges.create(session, rpc.args.window === true);
  const record = await attach(session, tab, true);
  if (label) assignLabel(session, record, label);
  selectTab(session, record);
  acquireLease(sessions.values(), session, tab.id!);
  await save();
  let loaded: Record<string, unknown> = {url: "about:blank"};
  if (url) loaded = await agentNavigate(tab.id!, "open", url, rpc);
  return {...record, ...loaded, container: session.container, grouped, groupId: session.groupId};
}
/** Runs an agent navigation; commits during it and 1s after (late redirects) are the agent's. */
export async function agentNavigate(
  tabId: number,
  verb: string,
  url: string | undefined,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  navigationStarted(tabId, rpc.timeout);
  try {
    return await navigate(tabId, verb, url, rpc, refs);
  } finally {
    navigationEnded(tabId);
  }
}
export async function listTabs(rpc: Rpc): Promise<Record<string, unknown>> {
  const session = sessions.get(rpc.session);
  const container = rpc.container ? await containerId(rpc.container) : undefined;
  if (session && container && container !== session.container)
    throw new AgentError("container_mismatch", "Session is bound to a different container", "none");
  const tabs = await browser.tabs.query(container ? {cookieStoreId: container} : {});
  return tabListing(tabs, sessions.values(), session, rpc.args.filter);
}
export function invalidateTab(id: number, frame?: number): void {
  content.clear(id);
  refs.clear(id, frame);
  transfers.discard(id);
}
export const closedTabs = new ClosedTabs();
export function forgetTab(id: number): void {
  invalidateTab(id);
  forgetAttribution(id);
  for (const session of sessions.values()) {
    const record = recordOf(session, id);
    if (!record) continue;
    closedTabs.remember(session, record);
    untrack(session, record);
  }
}
export async function hold(tabId: number, reason: HoldReason): Promise<void> {
  if (!holdTab(sessions.values(), tabId, reason)) return;
  invalidateTab(tabId);
  await syncHooks(tabId);
  await repaint(...trackers(tabId));
  await save();
}
/** Re-sends hook state to the session's tabs, repaints its badges and saves. */
export async function refresh(session: Session): Promise<void> {
  for (const tab of session.tabs) await syncHooks(tab.nativeTabId);
  await repaint(session);
  await save();
}
/** The popup holds a task: it waits for hand-back, as after human input. */
export async function holdTask(session: Session): Promise<void> {
  holdSession(session, "human_input");
  for (const tab of session.tabs) invalidateTab(tab.nativeTabId);
  await refresh(session);
}
export async function handBack(session: Session): Promise<void> {
  release(session);
  content.clear(undefined, session.nonce);
  refs.clearSession(session.nonce);
  await dismiss("af-help:" + session.name);
  await refresh(session);
}
/** The global pause: content commands stop at once and every task tab drops agent control. */
export async function setPaused(paused: boolean): Promise<{paused: boolean}> {
  await setFlag("paused", paused);
  if (paused) {
    content.clear();
    transfers.discard();
    for (const session of sessions.values())
      for (const tab of session.tabs)
        browser.tabs.sendMessage(tab.nativeTabId, {type: "af:pause"}).catch(() => {});
  } else
    for (const session of sessions.values())
      for (const tab of session.tabs) await syncHooks(tab.nativeTabId);
  return {paused};
}
/** Ends a session. Per-session state is dropped by the sessionClosed hooks. */
export async function closeTask(session: Session): Promise<Record<string, unknown>> {
  for (const cleanup of sessionClosed) cleanup(session);
  const preserved: number[] = [],
    closed: number[] = [];
  for (const tab of session.tabs) {
    if (shouldCleanup(session, tab, sessions.values())) {
      try {
        await browser.tabs.remove(tab.nativeTabId);
        closed.push(tab.nativeTabId);
      } catch {}
    } else preserved.push(tab.nativeTabId);
  }
  // Return kept tabs to the user's tab strip, out of the task group.
  if (session.groupId !== undefined) {
    const grouped = (await browser.tabs.query({groupId: session.groupId}).catch(() => [])).map(
      (tab) => tab.id!,
    );
    if (grouped.length) await browser.tabs.ungroup(grouped).catch(logError);
  }
  if (session.media)
    await browser.browserSettings.overrideContentColorScheme.clear({}).catch(logError);
  sessions.delete(session.name);
  updatePolicyListener();
  for (const id of preserved) {
    await syncHooks(id);
    await badges.paintTab(sessions.values(), id);
  }
  await dismiss("af-help:" + session.name);
  await save();
  return {closed, preserved};
}
