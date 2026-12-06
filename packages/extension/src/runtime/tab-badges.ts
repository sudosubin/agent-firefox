import type {Session} from "@extension/runtime/session";
import {recordOf} from "@extension/runtime/session-tabs";

// Per-session tab group and toolbar badge. Group membership never finds or authorizes a tab;
// a tab the human moves out stays addressable and survives close.
const STATE = {
  active: {suffix: "", color: "cyan", badge: "AI", background: "#0b7285"},
  held: {suffix: " · held", color: "orange", badge: "||", background: "#d9480f"},
  help: {suffix: " · needs help", color: "red", badge: "?", background: "#c92a2a"},
} as const;
type State = keyof typeof STATE;
function state(session: Session): State {
  if (session.holdReason === "help_requested") return "help";
  return session.held ? "held" : "active";
}
export function groupTitle(session: Session): string {
  return `agent · ${session.name}${STATE[state(session)].suffix}`;
}

export class TabBadges {
  /** Tabs whose grouping the extension itself is changing right now. */
  private grouping = new Set<number>();

  constructor(private log: (cause: unknown) => void) {}

  /** Opens a background tab in the session group; `window` opens an unfocused agent window. */
  async openTab(
    session: Session,
    window = false,
  ): Promise<{tab: browser.tabs.Tab; grouped: boolean}> {
    if (window) {
      const created = await browser.windows
        .create({url: "about:blank", focused: false, cookieStoreId: session.container})
        .catch(() =>
          browser.windows.create({url: "about:blank", cookieStoreId: session.container}),
        );
      const tab = created.tabs![0];
      session.windowId = created.id;
      session.groupId = undefined;
      return {tab, grouped: await this.group(session, tab)};
    }
    let windowId: number | undefined;
    if (session.groupId !== undefined) {
      try {
        windowId = (await browser.tabGroups.get(session.groupId)).windowId;
      } catch {
        session.groupId = undefined;
      }
    }
    const tab = await browser.tabs.create({
      url: "about:blank",
      active: false,
      cookieStoreId: session.container,
      ...(windowId === undefined ? {} : {windowId}),
    });
    return {tab, grouped: await this.group(session, tab)};
  }
  private async group(session: Session, tab: browser.tabs.Tab): Promise<boolean> {
    this.grouping.add(tab.id!);
    try {
      const groupId = await browser.tabs.group(
        session.groupId === undefined
          ? {tabIds: [tab.id!], createProperties: {windowId: tab.windowId}}
          : {tabIds: [tab.id!], groupId: session.groupId},
      );
      if (session.groupId !== groupId) {
        session.groupId = groupId;
        await this.paint(session);
      }
      return true;
    } catch (cause) {
      // Cosmetic: pinned tabs, odd windows or a missing API leave the tab ungrouped but usable.
      this.log(cause);
      return false;
    } finally {
      this.grouping.delete(tab.id!);
    }
  }
  /** A created tab the human moved out of the group is kept on close; true if state changed. */
  onGroupChanged(sessions: Iterable<Session>, tabId: number, groupId: number): boolean {
    if (this.grouping.has(tabId)) return false;
    let changed = false;
    for (const session of sessions) {
      const record = recordOf(session, tabId);
      if (record?.created && !record.touched && groupId !== session.groupId) {
        record.touched = true;
        changed = true;
      }
    }
    return changed;
  }
  onGroupRemoved(sessions: Iterable<Session>, groupId: number): boolean {
    let changed = false;
    for (const session of sessions)
      if (session.groupId === groupId) {
        session.groupId = undefined;
        changed = true;
      }
    return changed;
  }
  async paint(session: Session): Promise<void> {
    if (session.groupId === undefined) return;
    await browser.tabGroups
      .update(session.groupId, {
        title: groupTitle(session),
        color: STATE[state(session)].color,
        collapsed: false,
      })
      .catch(this.log);
  }
  /** A tab shared by several sessions shows the most urgent state. */
  async paintTab(sessions: Iterable<Session>, tabId: number): Promise<void> {
    const owners = Iterator.from(sessions)
      .filter((session) => recordOf(session, tabId))
      .toArray();
    if (!owners.length) return this.clear(tabId);
    const worst = owners.map(state).sort((a, b) => rank(b) - rank(a))[0];
    await this.badge(tabId, STATE[worst]);
  }
  async clear(tabId: number): Promise<void> {
    await browser.action.setBadgeText({tabId, text: ""}).catch(() => {});
    await browser.action.setTitle({tabId, title: "Agent Tabs"}).catch(() => {});
  }
  private async badge(tabId: number, look: (typeof STATE)[State]): Promise<void> {
    await browser.action.setBadgeText({tabId, text: look.badge}).catch(() => {});
    await browser.action.setBadgeBackgroundColor({tabId, color: look.background}).catch(() => {});
    await browser.action
      .setTitle({tabId, title: "Agent Tabs: an agent task uses this tab"})
      .catch(() => {});
  }
}
function rank(value: State): number {
  return {active: 0, held: 1, help: 2}[value];
}
