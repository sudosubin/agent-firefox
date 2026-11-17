/** Data: cookies of the selected tab, and staged file transfers. */
import {cookies} from "@extension/commands/data/cookies";
import type {Handler, Handlers} from "@extension/commands/registry";
import {AgentError, isReadOnly} from "@extension/protocol/index";
import {assertControl, transfers} from "@extension/runtime/state";
const transfer: Handler = {tab: ({session, rpc, tab}) => transfers.dispatch(session, rpc, tab)};
export const handlers: Handlers = {
  cookies: {
    tab: async ({session, args, tab}) => {
      const readonly = isReadOnly("cookies", args);
      try {
        return await cookies(tab.url!, session.container, args, () => assertControl(session));
      } catch (cause) {
        if (cause instanceof AgentError) throw cause;
        throw new AgentError(
          "cookie_error",
          cause instanceof Error ? cause.message : String(cause),
          readonly ? "none" : "unknown",
        );
      }
    },
  },
  "upload.begin": transfer,
  "upload.chunk": transfer,
  "upload.commit": transfer,
  "upload.abort": transfer,
  "download.begin": transfer,
  "download.chunk": transfer,
  "download.abort": transfer,
};
