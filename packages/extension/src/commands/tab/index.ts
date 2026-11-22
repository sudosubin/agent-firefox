/** Tabs: list, new, select, close, borrow, return, keep. */
import type {Handlers} from "@extension/commands/registry";
import {AgentError, type Rpc} from "@extension/protocol/index";
import {
  attach,
  forgetTab,
  invalidateTab,
  listTabs,
  newTab,
  selectTab,
  syncHooks,
} from "@extension/runtime/lifecycle";
import {normalizeUrl} from "@extension/runtime/navigation";
import {assertAllowed} from "@extension/runtime/policy";
import type {Session} from "@extension/runtime/session";
import {
  assertTabContainer,
  leaseHolder,
  ownedTab,
  recordOf,
  selected,
  tabHandle,
  tabInfo,
} from "@extension/runtime/session-tabs";
import {assertControl, badges, flags, logError, save, sessions} from "@extension/runtime/state";
import {deadlineOf, sleep} from "@extension/runtime/time";
/** The human approves a borrow in the popup first, unless borrowing without asking is on. */
async function borrowTab(
  session: Session,
  tab: browser.tabs.Tab,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  assertControl(session);
  assertTabContainer(session, tab);
  assertAllowed(session, tab.url);
  const known = recordOf(session, tab.id);
  if (known) return {...tabInfo(tab, known, session), borrowed: known.borrowed === true};
  // Another task may hold the tab's lease; reads stay shared, mutations still fail.
  if (!flags.autoBorrow) await waitForApproval(session, tab, rpc);
  const record = await attach(session, tab);
  record.borrowed = true;
  selectTab(session, record);
  await save();
  return {
    ...tabInfo(tab, record, session),
    borrowed: true,
    approval: flags.autoBorrow ? "automatic" : "human",
  };
}
async function waitForApproval(session: Session, tab: browser.tabs.Tab, rpc: Rpc): Promise<void> {
  if (session.borrow?.tabId !== tab.id) {
    session.borrow = {
      tabId: tab.id!,
      title: (tab.title || "").slice(0, 120),
      requestedAt: Date.now(),
    };
    await save();
    await browser.notifications
      .create("af-borrow:" + session.name, {
        type: "basic",
        title: `agent-firefox: "${session.name}" asks to use a tab`,
        message: `"${session.borrow.title}" — approve or deny in the extension popup`,
      })
      .catch(logError);
  }
  const deadline = deadlineOf(rpc);
  // Allowing borrowing without asking also settles a pending request.
  while (session.borrow?.decision === undefined && !flags.autoBorrow) {
    if (Date.now() >= deadline || sessions.get(session.name) !== session || !session.borrow)
      throw new AgentError(
        "borrow_pending",
        "The human has not decided yet; run tab borrow again to keep waiting",
        "none",
      );
    await sleep(200);
  }
  const approved = flags.autoBorrow || session.borrow?.decision === true;
  session.borrow = undefined;
  await browser.notifications.clear("af-borrow:" + session.name).catch(() => {});
  if (!approved) {
    await save();
    throw new AgentError("borrow_denied", "The human declined the tab borrow", "none");
  }
}
/** The session stops tracking the tab; the tab stays open. */
async function returnTab(
  session: Session,
  tab: browser.tabs.Tab,
): Promise<Record<string, unknown>> {
  const record = recordOf(session, tab.id);
  if (!record)
    throw new AgentError("tab_not_tracked", "This session does not track the tab", "none");
  invalidateTab(tab.id!);
  session.tabs = session.tabs.filter((item) => item !== record);
  if (session.selected === tab.id) session.selected = undefined;
  if (session.frameTarget?.tab === tab.id) session.frameTarget = undefined;
  if (session.groupId !== undefined && tab.groupId === session.groupId)
    await browser.tabs.ungroup([tab.id!]).catch(logError);
  await syncHooks(tab.id!);
  await badges.paintTab(sessions.values(), tab.id!);
  await save();
  return {returned: tabHandle(tab.id!), nativeTabId: tab.id, closed: false};
}
async function keepTab(tab: browser.tabs.Tab, mode: string): Promise<Record<string, unknown>> {
  try {
    await browser.tabs.update(tab.id!, {autoDiscardable: mode !== "live"});
  } catch (cause) {
    throw new AgentError("unsupported_capability", "autoDiscardable: " + String(cause), "none");
  }
  if (mode === "frozen") {
    if (tab.active)
      throw new AgentError(
        "tab_active",
        "The visible tab cannot be frozen; select another",
        "none",
      );
    await browser.tabs.discard(tab.id!);
    invalidateTab(tab.id!);
  }
  return {tab: tabHandle(tab.id!), keep: mode, discarded: mode === "frozen"};
}
export const handlers: Handlers = {
  "tab.list": {profile: (rpc) => listTabs(rpc)},
  "tab.new": {
    prepare: ({args}) => {
      if (args.url) normalizeUrl(args.url);
    },
    session: ({session, args, rpc}) => {
      assertControl(session);
      if (args.url) assertAllowed(session, normalizeUrl(args.url));
      return newTab(session, args.url ? normalizeUrl(args.url) : undefined, args.label, rpc);
    },
  },
  "tab.select": {
    targetsTab: true,
    // Existing tabs of the human go through tab borrow.
    ownedTarget: true,
    session: async ({session, target}) => {
      assertControl(session);
      if (!target)
        throw new AgentError("invalid_arguments", "tab select requires a tab ID", "none");
      assertTabContainer(session, target);
      assertAllowed(session, target.url);
      const record = ownedTab(session, target.id!);
      selectTab(session, record);
      await save();
      return tabInfo(target, record, session);
    },
  },
  "tab.close": {
    targetsTab: true,
    // Opened or borrowed tabs only; a borrowed one really closes.
    ownedTarget: true,
    session: async ({session, target}) => {
      assertControl(session);
      const tab = target || (await selected(session));
      assertTabContainer(session, tab);
      const holder = leaseHolder(sessions.values(), tab.id!);
      if (holder && holder !== session)
        throw new AgentError(
          "tab_locked",
          `Session "${holder.name}" is acting in this tab`,
          "none",
        );
      await browser.tabs.remove(tab.id!);
      forgetTab(tab.id!);
      if (session.selected === tab.id) session.selected = undefined;
      await save();
      return {closed: tabHandle(tab.id!), nativeTabId: tab.id};
    },
  },
  "tab.borrow": {
    targetsTab: true,
    session: ({session, target, rpc}) => {
      if (!target)
        throw new AgentError("invalid_arguments", "tab borrow requires a tab ID", "none");
      return borrowTab(session, target, rpc);
    },
  },
  "tab.return": {
    targetsTab: true,
    session: async ({session, target}) => returnTab(session, target || (await selected(session))),
  },
  "tab.keep": {
    targetsTab: true,
    session: async ({session, target, args}) => {
      const tab = target || (await selected(session));
      assertTabContainer(session, tab);
      return keepTab(tab, args.action || "default");
    },
  },
};
