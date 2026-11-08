import {AgentError, type Rpc} from "@extension/protocol/index";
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
