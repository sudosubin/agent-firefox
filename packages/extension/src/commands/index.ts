/** The command registry and the dispatch pipeline. */
import type {
  CommandName,
  Handler,
  Handlers,
  Output,
  SessionContext,
} from "@extension/commands/registry";
import {
  AgentError,
  PROTOCOL,
  type Args,
  type Rpc,
  allowedWhilePaused,
  commandsRun,
  isReadOnly,
} from "@extension/protocol/index";
import {agentNavigate, commandTab, sessionFor} from "@extension/runtime/lifecycle";
import {normalizeUrl} from "@extension/runtime/navigation";
import {assertAllowed, checkPolicy} from "@extension/runtime/session/policy";
import {acquireLease, getTab, ownedTab, resolveTabTarget} from "@extension/runtime/session/tabs";
import {
  assertControl,
  confirmations,
  content,
  flags,
  pairing,
  save,
  sessions,
} from "@extension/runtime/state";
import {handlers as act} from "@extension/commands/act/index";
import {handlers as automation} from "@extension/commands/automation/index";
import {handlers as capture} from "@extension/commands/capture/index";
import {handlers as data} from "@extension/commands/data/index";
import {handlers as navigate} from "@extension/commands/navigate/index";
import {handlers as network} from "@extension/commands/network/index";
import {handlers as observe} from "@extension/commands/observe/index";
import {handlers as pageCommands} from "@extension/commands/page/index";
import {handlers as sessionCommands} from "@extension/commands/session/index";
import {handlers as set} from "@extension/commands/set/index";
import {handlers as system} from "@extension/commands/system/index";
import {handlers as tabCommands} from "@extension/commands/tab/index";
import {commandEnded, commandStarted} from "@extension/runtime/attribution";

/** Built from the command groups (named as the CLI groups). */
export const REGISTRY: Handlers = {
  ...system,
  ...sessionCommands,
  ...automation,
  ...tabCommands,
  ...navigate,
  ...observe,
  ...act,
  ...pageCommands,
  ...network,
  ...set,
  ...capture,
  ...data,
};
const mutates = (command: string, args: Args) =>
  !isReadOnly(command, args) && command !== "screenshot";

export async function dispatch(rpc: Rpc): Promise<Output> {
  const {command, args} = rpc;
  if (rpc.protocol !== PROTOCOL)
    throw new AgentError(
      "protocol_mismatch",
      "Request protocol differs from the extension's",
      "none",
    );
  if (Date.now() > rpc.deadline)
    throw new AgentError("deadline_expired", "Expired request", "none");
  const handler: Handler | undefined = REGISTRY[command as CommandName];
  if (handler?.unpaired) return handler.unpaired(rpc);
  await pairing.assert(rpc.clientToken);
  if (flags.paused && !allowedWhilePaused(command, args))
    throw new AgentError(
      "automation_paused",
      "Resume automation in the Firefox extension UI",
      "none",
    );
  handler?.prepare?.(rpc);
  if (handler?.profile) return handler.profile(rpc, dispatch);
  const existing = sessions.get(rpc.session);
  // A tab command acts on its operand, else on --tab, else (in the handler) the selected tab.
  const named = handler?.targetsTab ? (args.target ?? rpc.tab) : undefined;
  const target = named !== undefined ? await getTab(resolveTabTarget(existing, named)) : undefined;
  // Checked before binding, so a refused tab never starts a session.
  if (handler?.ownedTarget && target) ownedTab(existing, target.id!);
  if (rpc.tab !== undefined) ownedTab(existing, resolveTabTarget(existing, rpc.tab));
  const session = await sessionFor(rpc, target, handler?.startsSession === true);
  const context: SessionContext = {rpc, args, session, target, dispatch};
  if (handler?.beforePolicy) return handler.beforePolicy(context);
  const exempt = handler?.policyExempt;
  const runs = commandsRun(command, args);
  if (!(exempt === true || exempt?.(args))) for (const name of runs) checkPolicy(session, name);
  if (confirmations.needs(session, rpc, runs)) confirmations.hold(session, rpc);
  if (handler?.session) {
    // Undefined means "not handled here": continue to the tab stage.
    const result = await handler.session(context);
    if (result !== undefined) return result;
  }
  const tab = await commandTab(session, rpc);
  const tabId = tab.id!;
  // Navigation may leave an error page showing a blocked URL; request blocking polices the target.
  const visit = handler?.visit === true && Boolean(args.url);
  if (handler?.checkUrl === "argument" || visit) assertAllowed(session, normalizeUrl(args.url!));
  else if (handler?.checkUrl !== "none") assertAllowed(session, tab.url);
  const mutating = mutates(command, args) || visit;
  if (mutating) {
    assertControl(session);
    acquireLease(sessions.values(), session, tabId);
    commandStarted(tabId, rpc.timeout);
  }
  try {
    if (visit) {
      content.clear(tabId);
      await agentNavigate(tabId, "open", normalizeUrl(args.url!), rpc);
    }
    // Undefined from a tab handler means "not handled here": the page runs it.
    const result =
      (await handler?.tab?.({...context, tab, tabId})) ??
      (await content.execute(session, rpc, tab));
    if (handler?.persist?.(args)) await save();
    return result;
  } finally {
    if (mutating) commandEnded(tabId);
  }
}
