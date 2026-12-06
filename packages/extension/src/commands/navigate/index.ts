/** open, back, forward, reload, pushstate, frame, wait (duration, URL, --handback). */
import type {Handlers, TabContext} from "@extension/commands/registry";
import {waitHandback} from "@extension/commands/session/index";
import {AgentError, type Rpc} from "@extension/protocol/index";
import {normalizeUrl} from "@extension/runtime/navigation";
import {globMatches} from "@extension/runtime/network/traffic";
import {agentNavigate, newTab} from "@extension/runtime/lifecycle";
import {inPage} from "@extension/runtime/page/world";
import {assertAllowed} from "@extension/runtime/session/policy";
import type {Session} from "@extension/runtime/session/index";
import {assertControl, bridge, content, refs, save} from "@extension/runtime/state";
import {deadlineOf, sleep} from "@extension/runtime/time";
import {pushedState} from "@extension/runtime/attribution";
async function waitFor(ms: number, rpc: Rpc): Promise<Record<string, unknown>> {
  if (ms > rpc.timeout)
    throw new AgentError("invalid_arguments", "Wait duration exceeds --timeout");
  await sleep(ms);
  return {satisfied: true};
}
async function waitForUrl(tabId: number, glob: string, rpc: Rpc): Promise<Record<string, unknown>> {
  const deadline = deadlineOf(rpc);
  do {
    if (globMatches(glob, (await browser.tabs.get(tabId)).url || "")) return {satisfied: true};
    await sleep(50);
  } while (Date.now() < deadline);
  throw new AgentError("wait_timeout", "URL condition was not satisfied");
}
/** Client-side navigation as a SPA router would do it; same origin only. */
async function pushState(tabId: number, url: string): Promise<Record<string, unknown>> {
  const result = await inPage<{ok: boolean; url?: string; error?: string}>(
    tabId,
    (target: string) => {
      const next = new URL(target, location.href);
      if (next.origin !== location.origin)
        return {ok: false, error: "pushstate stays on the current origin; use open"};
      history.pushState(history.state, "", next.href);
      dispatchEvent(new PopStateEvent("popstate", {state: history.state}));
      return {ok: true, url: location.href};
    },
    [url],
  );
  if (!result?.ok)
    throw new AgentError("invalid_arguments", result?.error || "pushstate failed", "none");
  return {url: result.url, navigation: "history.pushState + popstate"};
}
/** frame TARGET|main: later CSS selectors in this tab run inside that iframe. */
async function selectFrame(
  session: Session,
  tab: browser.tabs.Tab,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  const target = rpc.args.selector || "main";
  if (target === "main") {
    session.frameTarget = undefined;
    await save();
    return {frame: "main"};
  }
  const directed = refs.target(session.nonce, tab.id!, {selector: target});
  const {frameId} = await bridge.send<{frameId: number}>(
    tab.id!,
    directed.frame,
    "frame.of",
    directed.args,
    rpc,
  );
  session.frameTarget = {tab: tab.id!, frame: frameId};
  await save();
  return {frame: frameId, next: "CSS selectors now run in this frame; frame main to leave"};
}
/** History moves: page refs and the frame target end with the document. */
async function move({session, tabId, rpc}: TabContext, verb: string, url?: string) {
  if (session.frameTarget?.tab === tabId) session.frameTarget = undefined;
  content.clear(tabId);
  return agentNavigate(tabId, verb, url, rpc);
}
export const handlers: Handlers = {
  open: {
    startsSession: true,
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
  pushstate: {
    tab: ({tabId, args}) => {
      pushedState(tabId);
      return pushState(tabId, args.url!);
    },
  },
  frame: {tab: ({session, tab, rpc}) => selectFrame(session, tab, rpc)},
  wait: {
    policyExempt: (args) => Boolean(args.handback),
    session: ({session, args, rpc}) => (args.handback ? waitHandback(session, rpc) : undefined),
    // A duration or URL pattern; element and load conditions go to the page.
    tab: ({args, rpc, tabId}) => {
      if (args.target && /^\d+$/.test(args.target)) return waitFor(Number(args.target), rpc);
      if (args.url !== undefined) return waitForUrl(tabId, args.url, rpc);
      return undefined;
    },
  },
};
