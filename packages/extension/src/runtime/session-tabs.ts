/** The tabs a session holds: tracking, ownership (opened or borrowed), labels, lease, listings. */
import {AgentError} from "@extension/protocol/index";
import type {Session, TaskTab} from "@extension/runtime/session";

const TAB_ID = /^t?\d+$/;
/** A native tab ID as the CLI writes it: tN. */
export function tabHandle(id: number): string {
  return "t" + id;
}
export function parseTabId(value: string): number {
  const id = TAB_ID.test(value) ? Number(value.replace(/^t/, "")) : NaN;
  if (!Number.isSafeInteger(id))
    throw new AgentError("invalid_arguments", "Expected a Firefox tab ID: N or tN");
  return id;
}
export type TabLike = Pick<browser.tabs.Tab, "id" | "cookieStoreId">;
export function tabContainer(tab: TabLike): string {
  if (!tab.cookieStoreId)
    throw new AgentError(
      "containers_unavailable",
      "Cannot determine the tab's container; no fallback",
      "none",
    );
  return tab.cookieStoreId;
}
export function assertTabContainer(session: Session, tab: TabLike): void {
  if (tabContainer(tab) !== session.container)
    throw new AgentError(
      "container_mismatch",
      "Tab is in another container; use a separate session",
      "none",
    );
}
export function recordOf(
  session: Session | undefined,
  id: number | undefined,
): TaskTab | undefined {
  return session?.tabs.find((tab) => tab.nativeTabId === id);
}
export function trackTab(session: Session, tab: TabLike, created = false): TaskTab {
  assertTabContainer(session, tab);
  let record = recordOf(session, tab.id);
  if (!record) {
    record = {nativeTabId: tab.id!, id: tabHandle(tab.id!), created, key: crypto.randomUUID()};
    session.tabs.push(record);
  }
  return record;
}
/** A tab this task opened or borrowed. Anything else must go through tab borrow. */
export function ownedTab(session: Session | undefined, id: number): TaskTab {
  const record = recordOf(session, id);
  if (!record)
    throw new AgentError(
      "tab_not_owned",
      `t${id} is not a tab of this task; borrow it first with "tab borrow t${id}"`,
      "none",
    );
  return record;
}
/** Resolves N, tN or a label of `session`. Positions are never used. */
export function resolveTabTarget(session: Session | undefined, target: string): number {
  if (TAB_ID.test(target)) return parseTabId(target);
  const record = session?.tabs.find((tab) => tab.label === target);
  if (!record)
    throw new AgentError("tab_not_found", `No tab labelled "${target}" in this session`, "none");
  return record.nativeTabId;
}
export function assignLabel(session: Session, record: TaskTab, label: string): void {
  const owner = session.tabs.find((tab) => tab.label === label);
  if (owner && owner !== record)
    throw new AgentError("label_in_use", `Label "${label}" already names another tab`, "none");
  record.label = label;
}
export function leaseHolder(sessions: Iterable<Session>, id: number): Session | undefined {
  for (const session of sessions) if (recordOf(session, id)?.leased) return session;
  return undefined;
}
/** One session at a time may mutate a tab; reads stay shared. */
export function acquireLease(sessions: Iterable<Session>, session: Session, id: number): void {
  const holder = leaseHolder(sessions, id);
  if (holder && holder !== session)
    throw new AgentError(
      "tab_locked",
      `Session "${holder.name}" is acting in this tab; wait for it to close or use another tab`,
      "none",
    );
  const record = recordOf(session, id);
  if (record) record.leased = true;
}
export function shouldCleanup(
  session: Session,
  tab: TaskTab,
  sessions: Iterable<Session>,
): boolean {
  return (
    tab.created &&
    !tab.touched &&
    !Iterator.from(sessions).some((other) => other !== session && recordOf(other, tab.nativeTabId))
  );
}
export async function getTab(id: number): Promise<browser.tabs.Tab> {
  try {
    return await browser.tabs.get(id);
  } catch {
    throw new AgentError(
      "tab_gone",
      "Requested tab was closed or does not exist; no active-tab fallback",
      "none",
    );
  }
}
export async function selected(session: Session): Promise<browser.tabs.Tab> {
  const record = recordOf(session, session.selected);
  if (!record)
    throw new AgentError(
      "tab_gone",
      "No tab selected; use tab N, tab select N, or tab new",
      "none",
    );
  const tab = await getTab(record.nativeTabId);
  assertTabContainer(session, tab);
  return tab;
}
function groupOf(tab: browser.tabs.Tab): number | undefined {
  return tab.groupId === undefined || tab.groupId < 0 ? undefined : tab.groupId;
}
export function tabListing(
  tabs: browser.tabs.Tab[],
  sessions: Iterable<Session>,
  current?: Session,
  filter?: string,
): Record<string, unknown> {
  const all = [...sessions];
  const selectedBy = new Map<number, string[]>(),
    createdBy = new Map<number, string>(),
    lockedBy = new Map<number, string>();
  for (const session of all) {
    if (session.selected !== undefined) {
      const names = selectedBy.get(session.selected) || [];
      names.push(session.name);
      selectedBy.set(session.selected, names);
    }
    for (const tab of session.tabs) {
      if (tab.created && !createdBy.has(tab.nativeTabId))
        createdBy.set(tab.nativeTabId, session.name);
      if (tab.leased) lockedBy.set(tab.nativeTabId, session.name);
    }
  }
  const needle = filter?.toLowerCase();
  const shown = needle
    ? tabs.filter((tab) =>
        [tab.url, tab.title].some((text) => text?.toLowerCase().includes(needle)),
      )
    : tabs;
  return {
    tabs: shown.map((tab) => ({
      ...tabInfo(tab, recordOf(current, tab.id), current),
      selectedBy: selectedBy.get(tab.id!) || [],
      createdBy: createdBy.get(tab.id!) || null,
      lockedBy: lockedBy.get(tab.id!) || null,
    })),
    selected: current?.selected === undefined ? undefined : tabHandle(current.selected),
    ...(needle ? {filter, total: tabs.length} : {}),
  };
}
export function tabInfo(
  tab: browser.tabs.Tab,
  record?: TaskTab,
  session?: Session,
): Record<string, unknown> {
  const groupId = groupOf(tab);
  return {
    id: tabHandle(tab.id!),
    nativeTabId: tab.id!,
    ...(record?.label ? {label: record.label} : {}),
    created: record?.created ?? false,
    touched: record?.touched ?? false,
    url: tab.url,
    title: tab.title,
    container: tab.cookieStoreId,
    windowId: tab.windowId,
    groupId: groupId ?? null,
    inSessionGroup: groupId !== undefined && groupId === session?.groupId,
    active: tab.active,
    discarded: tab.discarded,
  };
}
// Native tab IDs change across restarts and reopening; a persistent key (sessions.setTabValue,
// kept by session restore) rebinds task state to the new ID.
const KEY = "agentFirefoxTab";
export async function stamp(tabId: number, key: string): Promise<void> {
  await browser.sessions.setTabValue(tabId, KEY, key).catch(() => {});
}
async function keyOf(tabId: number): Promise<string | undefined> {
  try {
    const value = await browser.sessions.getTabValue(tabId, KEY);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}
function rebind(session: Session, record: TaskTab, id: number): void {
  if (session.selected === record.nativeTabId) session.selected = id;
  record.nativeTabId = id;
  record.id = tabHandle(id);
}
/** Rebinds records by key; returns sessions whose tabs moved or vanished (IDs may be reused). */
export async function restore(sessions: Iterable<Session>): Promise<Session[]> {
  const byKey = new Map<string, number>();
  for (const tab of await browser.tabs.query({})) {
    const key = await keyOf(tab.id!);
    if (key) byKey.set(key, tab.id!);
  }
  const moved: Session[] = [];
  for (const session of sessions) {
    let changed = false;
    session.tabs = session.tabs.filter((record) => {
      const id = record.key ? byKey.get(record.key) : undefined;
      if (id === undefined) {
        changed = true;
        if (session.selected === record.nativeTabId) session.selected = undefined;
        return false;
      }
      if (id !== record.nativeTabId) {
        rebind(session, record, id);
        changed = true;
      }
      return true;
    });
    if (changed) moved.push(session);
  }
  return moved;
}
/** Recently closed task tabs, so a human "reopen closed tab" rebinds them to their session. */
export class ClosedTabs {
  /** By tab key; `nonce` keeps a later session of the same name from inheriting the tab. */
  private closed = new Map<string, {nonce: string; record: TaskTab; at: number}>();
  remember(session: Session, record: TaskTab): void {
    if (!record.key) return;
    this.closed.set(record.key, {nonce: session.nonce, record: {...record}, at: Date.now()});
    for (const [key, entry] of this.closed)
      if (Date.now() - entry.at > 600_000 || this.closed.size > 64) this.closed.delete(key);
  }
  async reopened(tabId: number, sessions: Map<string, Session>): Promise<Session | undefined> {
    const key = await keyOf(tabId);
    const entry = key ? this.closed.get(key) : undefined;
    const session = entry && sessions.values().find((item) => item.nonce === entry.nonce);
    if (!entry || !session || session.tabs.some((tab) => tab.key === key)) return undefined;
    this.closed.delete(key!);
    session.tabs.push({
      ...entry.record,
      nativeTabId: tabId,
      id: tabHandle(tabId),
      touched: true,
      leased: false,
    });
    return session;
  }
}
browser.alarms.onAlarm.addListener(() => {
  ready.then(connectNative).catch(logError);
});
// A human reopening a closed task tab gets the task back on the new ID.
browser.tabs.onCreated.addListener((tab) => {
  setTimeout(() => {
    ready
      .then(async () => {
        const session = await closedTabs.reopened(tab.id!, sessions);
        if (!session) return;
        await attachHooks(tab.id!);
        await badges.paintTab(sessions.values(), tab.id!);
        await save();
      })
      .catch(logError);
  }, 1000);
});
browser.tabs.onRemoved.addListener((id) => {
  ready
    .then(async () => {
      forgetTab(id);
      await save();
    })
    .catch(logError);
});
browser.tabs.onUpdated.addListener(
  (tabId, change) => {
    // Firefox reports groupId here; the bundled webextension types lack it.
    const groupId = (change as {groupId?: number}).groupId;
    if (groupId === undefined) return;
    ready
      .then(async () => {
        if (badges.onGroupChanged(sessions.values(), tabId, groupId)) await save();
      })
      .catch(logError);
  },
  {properties: ["groupId"]},
);
browser.tabGroups.onRemoved.addListener((group) => {
  ready
    .then(async () => {
      if (badges.onGroupRemoved(sessions.values(), group.id)) await save();
    })
    .catch(logError);
});
browser.webNavigation.onCommitted.addListener((details) => {
  invalidateTab(details.tabId, details.frameId === 0 ? undefined : details.frameId);
  // Injections run now, synchronously, so they come before most page scripts.
  const owners = trackers(details.tabId);
  if (owners.length) for (const inject of commitHooks) inject(details, owners);
  // Classify at event time: a later agent command must not reclassify it.
  const human =
    details.frameId === 0 &&
    humanNavigation(
      details,
      Date.now(),
      agentNavigation.get(details.tabId),
      activity.get(details.tabId),
    );
  ready
    .then(async () => {
      if (!trackers(details.tabId).length) return;
      if (human) await hold(details.tabId, "human_navigation");
      await attachHooks(details.tabId, details.frameId);
      // Firefox resets per-tab badges when a tab navigates.
      if (details.frameId === 0) await badges.paintTab(sessions.values(), details.tabId);
    })
    .catch(logError);
});
