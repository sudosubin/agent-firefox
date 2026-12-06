import type {Session, TaskTab} from "@extension/runtime/session/index";
import {tabHandle} from "@extension/runtime/session/tabs";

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
