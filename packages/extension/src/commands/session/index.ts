import {AgentError, type Rpc} from "@extension/protocol/index";
import {deadlineOf, sleep} from "@extension/runtime/time";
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
  "close.all": {
    profile: async () => {
      const closed: Record<string, unknown> = {};
      for (const session of sessions.values()) closed[session.name] = await closeTask(session);
      return {sessions: closed};
    },
  },
  close: {session: ({session}) => closeTask(session)},
};
