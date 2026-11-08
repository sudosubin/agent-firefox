/** open, back, forward, reload, pushstate, frame, wait (duration, URL, --handback). */
import type {Handlers, TabContext} from "@extension/commands/registry";
import {waitHandback} from "@extension/commands/session/index";
import {AgentError, type Rpc} from "@extension/protocol/index";
import {normalizeUrl} from "@extension/runtime/navigation";
import {agentNavigate, newTab} from "@extension/runtime/lifecycle";
import type {Session} from "@extension/runtime/session";
import {
  agentNavigation,
  assertControl,
  bridge,
  content,
  refs,
  save,
} from "@extension/runtime/state";
import {sleep} from "@extension/runtime/time";
export const handlers: Handlers = {
  open: {
    checkUrl: "argument",
    // Without a selected tab, open creates the session's first task tab.
    session: ({session, args, rpc}) => {
      if (rpc.tab !== undefined || session.selected !== undefined) return undefined;
      assertControl(session);
      const url = normalizeUrl(args.url!);
      assertAllowed(session, url);
      return newTab(session, url, undefined, rpc);
    },
    tab: (ctx) => move(ctx, "open", normalizeUrl(ctx.args.url!)),
  },
  back: {checkUrl: "none", tab: (ctx) => move(ctx, "back")},
  forward: {checkUrl: "none", tab: (ctx) => move(ctx, "forward")},
  reload: {checkUrl: "none", tab: (ctx) => move(ctx, "reload")},
  wait: {
    session: ({session, args, rpc}) => (args.handback ? waitHandback(session, rpc) : undefined),
    // A duration or URL pattern; element and load conditions go to the page.
    tab: ({args, rpc, tabId}) => {
      if (args.target && /^\d+$/.test(args.target)) return waitFor(Number(args.target), rpc);
      if (args.url !== undefined) return waitForUrl(tabId, args.url, rpc);
      return undefined;
    },
  },
};
