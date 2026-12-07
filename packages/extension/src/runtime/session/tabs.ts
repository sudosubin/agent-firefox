/** The tabs a session holds: tracking, ownership (opened or borrowed), labels, lease, listings. */
import {AgentError} from "@extension/protocol/index";
import type {Session, TaskTab} from "@extension/runtime/session/index";

const TAB_ID = /^[tT]\d+$/;
/** A native tab ID as the CLI writes it: tN. */
export function tabHandle(id: number): string {
  return "t" + id;
}
export function parseTabId(value: string): number {
  const id = TAB_ID.test(value) ? Number(value.slice(1)) : NaN;
  if (!Number.isSafeInteger(id))
    throw new AgentError("invalid_arguments", "Expected a Firefox tab ID like t42");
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
/** The sessions tracking the tab. */
export function trackersOf(sessions: Iterable<Session>, tabId: number): Session[] {
  return Iterator.from(sessions)
    .filter((session) => recordOf(session, tabId))
    .toArray();
}
/** SESSION stops tracking RECORD; its selection and frame target there go with it. */
export function untrack(session: Session, record: TaskTab): void {
  session.tabs = session.tabs.filter((tab) => tab !== record);
  if (session.selected === record.nativeTabId) session.selected = undefined;
  if (session.frameTarget?.tab === record.nativeTabId) session.frameTarget = undefined;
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
/** Resolves tN or a label of `session`. A bare number is refused: it reads like a position. */
export function resolveTabTarget(session: Session | undefined, target: string): number {
  if (TAB_ID.test(target)) return parseTabId(target);
  if (/^\d+$/.test(target))
    throw new AgentError("invalid_arguments", `Use t${target} for a tab ID`, "none");
  const record = session?.tabs.find((tab) => tab.label === target);
  if (!record)
    throw new AgentError("tab_not_found", `No tab labelled "${target}" in this session`, "none");
  return record.nativeTabId;
}
/** Throws unless LABEL can name RECORD (or a tab not opened yet). */
export function checkLabel(session: Session, label: string, record?: TaskTab): void {
  if (TAB_ID.test(label))
    throw new AgentError("invalid_arguments", `Label "${label}" looks like a tab ID`, "none");
  const owner = session.tabs.find((tab) => tab.label === label);
  if (owner && owner !== record)
    throw new AgentError("label_in_use", `Label "${label}" already names another tab`, "none");
}
export function assignLabel(session: Session, record: TaskTab, label: string): void {
  checkLabel(session, label, record);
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
