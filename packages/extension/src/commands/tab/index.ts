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
import {assertControl, badges, flags, logError, save, sessions} from "@extension/runtime/state";
import {deadlineOf, sleep} from "@extension/runtime/time";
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
};
