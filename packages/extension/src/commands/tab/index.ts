/** Tabs: list, new, select, close, borrow, return, keep. */
import type {Handlers} from "@extension/commands/registry";
import {AgentError, type Rpc} from "@extension/protocol/index";
import {
  attach,
  forgetTab,
  invalidateTab,
  newTab,
  selectTab,
  syncHooks,
} from "@extension/runtime/lifecycle";
import {normalizeUrl} from "@extension/runtime/navigation";
import {assertAllowed} from "@extension/runtime/session/policy";
import {type Session, containerId} from "@extension/runtime/session/index";
import {
  assertTabContainer,
  getTab,
  leaseHolder,
  ownedTab,
  recordOf,
  selected,
  tabHandle,
  tabInfo,
  tabListing,
  untrack,
} from "@extension/runtime/session/tabs";
import {assertControl, badges, flags, logError, save, sessions} from "@extension/runtime/state";
import {deadlineOf, sleep} from "@extension/runtime/time";
import {NOTICE, askHuman, dismiss} from "@extension/runtime/notifications";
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
  if (!flags.autoBorrow) {
    await waitForApproval(session, tab, rpc);
    // The tab may have navigated or moved while the human decided.
    tab = await getTab(tab.id!);
    assertControl(session);
    assertTabContainer(session, tab);
    assertAllowed(session, tab.url);
  }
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
      id: crypto.randomUUID(),
      tabId: tab.id!,
      title: (tab.title || "").slice(0, 120),
      requestedAt: Date.now(),
    };
    await save();
    await askHuman(
      NOTICE.borrow(session.name),
      `agent-firefox: "${session.name}" asks to use a tab`,
      `"${session.borrow.title}" — approve or deny in the extension popup`,
    );
  }
  const deadline = deadlineOf(rpc),
    {id} = session.borrow!,
    // A borrow of another tab replaces this request, which then stays undecided.
    request = () => (session.borrow?.id === id ? session.borrow : undefined);
  // Allowing borrowing without asking also settles a pending request.
  while (request()?.decision === undefined && !flags.autoBorrow) {
    if (Date.now() >= deadline || sessions.get(session.name) !== session || !request())
      throw new AgentError(
        "borrow_pending",
        "The human has not decided yet; run tab borrow again to keep waiting",
        "none",
      );
    await sleep(200);
  }
  const approved = flags.autoBorrow || request()?.decision === true;
  if (request()) session.borrow = undefined;
  await dismiss(NOTICE.borrow(session.name));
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
  untrack(session, record);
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
async function listTabs(rpc: Rpc): Promise<Record<string, unknown>> {
  const session = sessions.get(rpc.session);
  const container = rpc.container ? await containerId(rpc.container) : undefined;
  if (session && container && container !== session.container)
    throw new AgentError("container_mismatch", "Session is bound to a different container", "none");
  const tabs = await browser.tabs.query(container ? {cookieStoreId: container} : {});
  return tabListing(tabs, sessions.values(), session, rpc.args.filter);
}
export const handlers: Handlers = {
  "tab.list": {profile: listTabs},
  "tab.new": {
    startsSession: true,
    prepare: ({args}) => {
      if (args.url) normalizeUrl(args.url);
    },
    session: ({session, args, rpc}) => {
      assertControl(session);
      const url = args.url ? normalizeUrl(args.url) : undefined;
      if (url) assertAllowed(session, url);
      return newTab(session, url, args.label, rpc);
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
    ownedTarget: true,
    session: async ({session, target}) => returnTab(session, target || (await selected(session))),
  },
  "tab.keep": {
    targetsTab: true,
    ownedTarget: true,
    session: async ({session, target, args}) => {
      assertControl(session);
      return keepTab(target || (await selected(session)), args.action || "default");
    },
  },
};
