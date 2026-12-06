/** Network: requests, capture, routes, replay. */
import type {Handler, Handlers} from "@extension/commands/registry";
import {AgentError, type Args} from "@extension/protocol/index";
import {updatePolicyListener} from "@extension/runtime/requests";
import {assertAllowed} from "@extension/runtime/policy";
import type {Session} from "@extension/runtime/session";
import {networkFor} from "@extension/runtime/requests";
import {assertControl, content, save} from "@extension/runtime/state";
import {addRoute, removeRoute, resourceTypes} from "@extension/runtime/traffic";
function networkCommand(session: Session, command: string, args: Args): Record<string, unknown> {
  if (command === "network.route" || command === "network.unroute") {
    assertControl(session);
    const result =
      command === "network.route"
        ? {
            routes: addRoute(session, {
              url: args.url!,
              action: args.action as "abort" | "fulfill",
              ...(args.text === undefined ? {} : {body: args.text}),
              ...(resourceTypes(args.values) ? {types: resourceTypes(args.values)} : {}),
            }),
          }
        : {removed: removeRoute(session, args.url), routes: session.routes || []};
    updatePolicyListener();
    return {...result, scope: "this session's tabs", bodyReplacement: "request still sent"};
  }
  const log = networkFor(session);
  if (command === "network.request") return log.entry(Number(args.index));
  if (command === "network.har.start" || command === "network.har.stop") {
    if (command === "network.har.start") assertControl(session);
    log.bodies = command === "network.har.start";
    updatePolicyListener();
    return {capturing: log.bodies};
  }
  if (command !== "network.requests")
    throw new AgentError("unsupported_capability", "Unknown network command");
  const result = log.read(args.filter, args.full === true);
  if (args.clear) log.clear();
  return result;
}
const session: Handler = {
  session: async ({session, rpc}) => {
    const result = networkCommand(session, rpc.command, rpc.args);
    if (rpc.command === "network.route" || rpc.command === "network.unroute") await save();
    return result;
  },
};
export const handlers: Handlers = {
  "network.requests": session,
  "network.request": session,
  "network.har.start": session,
  "network.har.stop": session,
  "network.route": session,
  "network.unroute": session,
  "network.replay": {
    tab: ({session, rpc, tab, args}) => {
      const request = networkFor(session).replayable(Number(args.index));
      assertAllowed(session, request.url);
      return content.execute(
        session,
        {...rpc, args: {url: request.url, action: request.method}},
        tab,
      );
    },
  },
};
