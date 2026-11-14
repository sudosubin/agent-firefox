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
import type {Session} from "@extension/runtime/session";
import {deadlineOf, sleep} from "@extension/runtime/time";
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
