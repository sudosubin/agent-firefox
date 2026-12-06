/** Network: requests, capture, routes, replay. */
import type {Handlers} from "@extension/commands/registry";
import {updatePolicyListener} from "@extension/runtime/network/requests";
import {assertAllowed} from "@extension/runtime/session/policy";
import type {Session} from "@extension/runtime/session/index";
import {networkFor} from "@extension/runtime/network/requests";
import {safeUrl} from "@extension/runtime/network/log";
import {assertControl, content, save} from "@extension/runtime/state";
import {addRoute, removeRoute, resourceTypes} from "@extension/runtime/network/traffic";
/** har start/stop: response bodies are kept only while capturing. */
function capture(session: Session, on: boolean): Record<string, unknown> {
  networkFor(session).bodies = on;
  updatePolicyListener();
  return {capturing: on};
}
/** After a route change: request shaping follows the session's routes at once. */
async function routed(result: Record<string, unknown>): Promise<Record<string, unknown>> {
  updatePolicyListener();
  await save();
  return {...result, scope: "this session's tabs", bodyReplacement: "request still sent"};
}
export const handlers: Handlers = {
  "network.requests": {
    session: ({session, args}) => {
      const log = networkFor(session);
      const result = log.read(args.filter, args.full === true);
      if (args.clear) log.clear();
      return result;
    },
  },
  "network.request": {session: ({session, args}) => networkFor(session).entry(Number(args.index))},
  "network.har.start": {
    session: ({session}) => {
      assertControl(session);
      return capture(session, true);
    },
  },
  "network.har.stop": {session: ({session}) => capture(session, false)},
  "network.route": {
    session: ({session, args}) => {
      assertControl(session);
      const types = resourceTypes(args.values);
      const route = {
        url: args.url!,
        action: args.action as "abort" | "fulfill",
        ...(args.text === undefined ? {} : {body: args.text}),
        ...(types ? {types} : {}),
      };
      return routed({routes: addRoute(session, route)});
    },
  },
  "network.unroute": {
    session: ({session, args}) => {
      assertControl(session);
      return routed({removed: removeRoute(session, args.url), routes: session.routes || []});
    },
  },
  "network.replay": {
    tab: async ({session, rpc, tab, args}) => {
      const request = networkFor(session).replayable(Number(args.index));
      assertAllowed(session, request.url);
      const result = await content.execute(
        session,
        {...rpc, args: {url: request.url, action: request.method}},
        tab,
      );
      // Redacted like the log: the raw URL is only for sending the request again.
      return {...result, url: safeUrl(String(result.url))};
    },
  },
};
