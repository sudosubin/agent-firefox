/** session, request-help, resume, close, confirm, deny, containers. */
import type {Handlers} from "@extension/commands/registry";
import {AgentError, type Rpc} from "@extension/protocol/index";
import {closeTask, handBack, repaint, syncHooks} from "@extension/runtime/lifecycle";
import {type Session, sessionInfo} from "@extension/runtime/session";
import {confirmations, logError, save, sessions} from "@extension/runtime/state";
import {deadlineOf, sleep} from "@extension/runtime/time";
async function requestHelp(session: Session, message: string): Promise<Record<string, unknown>> {
  session.held = true;
  session.holdReason = "help_requested";
  session.help = {message: message.slice(0, 500), requestedAt: Date.now()};
  for (const tab of session.tabs) await syncHooks(tab.nativeTabId);
  await repaint(session);
  await save();
  await browser.notifications
    .create("af-help:" + session.name, {
      type: "basic",
      title: `agent-firefox: "${session.name}" needs help`,
      message: session.help.message,
    })
    .catch(logError);
  return {requested: true, status: "pending", next: "wait --handback"};
}
export async function waitHandback(session: Session, rpc: Rpc): Promise<Record<string, unknown>> {
  const deadline = deadlineOf(rpc);
  while (session.held) {
    if (Date.now() >= deadline || sessions.get(session.name) !== session)
      throw new AgentError("wait_timeout", "The human has not handed the session back yet", "none");
    await sleep(200);
  }
  return {satisfied: true, next: "Take a fresh snapshot before acting"};
}
export const handlers: Handlers = {
  "containers.list": {
    profile: async () => ({
      containers: [
        {name: "Default", cookieStoreId: "firefox-default"},
        ...(await browser.contextualIdentities.query({})),
      ],
    }),
  },
  "containers.create": {
    profile: async ({args}) => {
      if (!args.name?.trim() || args.name.length > 80)
        throw new AgentError("invalid_arguments", "Container name must be 1..80 characters");
      return {
        container: await browser.contextualIdentities.create({
          name: args.name,
          color: "blue",
          icon: "briefcase",
        }),
      };
    },
  },
  "session.list": {profile: () => ({sessions: [...sessions.values()].map(sessionInfo)})},
  "close.all": {
    profile: async () => {
      const closed: Record<string, unknown> = {};
      for (const session of sessions.values()) closed[session.name] = await closeTask(session);
      return {sessions: closed};
    },
  },
  confirm: {beforePolicy: ({session, rpc, dispatch}) => dispatch(confirmations.take(session, rpc))},
  deny: {beforePolicy: ({session, args}) => confirmations.drop(session, args.token || "")},
  "session.info": {session: ({session}) => sessionInfo(session)},
  "request-help": {session: ({session, args}) => requestHelp(session, args.text || "")},
  resume: {
    session: async ({session}) => {
      if (session.holdReason === "help_requested")
        throw new AgentError(
          "help_pending",
          "Only the human can hand back a help request (extension popup)",
          "none",
        );
      await handBack(session);
      return {resumed: true, next: "Take a fresh snapshot before acting"};
    },
  },
  close: {session: ({session}) => closeTask(session)},
};
