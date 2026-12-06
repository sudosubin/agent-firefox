/** The native messaging connection: the native host serves this profile to the CLI. */
import {
  AgentError,
  MAX_MESSAGE,
  PROTOCOL,
  type Result,
  type Rpc,
  UNBOUND,
  encodedSize,
  failure,
} from "@extension/protocol/index";
import {flags, host, logError, sessions} from "@extension/runtime/state";
declare const __NATIVE_HOST__: string;

/** Sessions with a command in flight; other sessions run concurrently. */
const busy = new Set<string>();
/** The connected native host, if any. */
let native: browser.runtime.Port | undefined;
/** The command pipeline (commands/index.ts), passed in by background.ts once boot is ready. */
let dispatch: ((rpc: Rpc) => Promise<Record<string, unknown>>) | undefined;
/** A result past the host's frame limit becomes a small error on the same RPC. */
function deliverable(response: Result): Result {
  if (!response.success) return response;
  const json = JSON.stringify(response);
  // UTF-8 takes at most 3 bytes per UTF-16 unit, so most results need no byte count.
  if (json.length * 3 <= MAX_MESSAGE || encodedSize(json) <= MAX_MESSAGE) return response;
  return new AgentError(
    "result_too_large",
    "The result exceeds the 16 MiB native message limit",
    "unknown",
  ).response();
}
export function startNative(pipeline: NonNullable<typeof dispatch>): void {
  dispatch = pipeline;
  connectNative();
}
/** Connects unless already connected; a no-op before startNative. */
export function connectNative(): void {
  if (native || !dispatch) return;
  const run = dispatch;
  const port = browser.runtime.connectNative(__NATIVE_HOST__);
  native = port;
  port.onMessage.addListener(async (incoming: object) => {
    const message = incoming as Rpc | {type: string};
    if (message.type === "ready") {
      flags.connected = true;
      return;
    }
    if (message.type !== "rpc") return;
    const rpc = message as Rpc;
    const gated = !UNBOUND.has(rpc.command);
    let response: Result;
    if (gated && busy.has(rpc.session))
      response = new AgentError(
        "session_busy",
        "This session's previous browser operation is still running",
        "none",
      ).response();
    else {
      if (gated) busy.add(rpc.session);
      try {
        response = {success: true, data: await run(rpc)};
      } catch (cause) {
        response = failure(cause);
      } finally {
        if (gated) busy.delete(rpc.session);
      }
    }
    if (native === port) {
      try {
        port.postMessage({type: "result", id: rpc.id, response: deliverable(response)});
      } catch {}
    }
  });
  port.onDisconnect.addListener(() => {
    if (native === port) {
      native = undefined;
      flags.connected = false;
      setTimeout(connectNative, 1000);
      browser.alarms.create("reconnect", {delayInMinutes: 1}).catch(logError);
    }
  });
  port.postMessage({
    type: "hello",
    protocol: PROTOCOL,
    profile: host.profile,
    sessions: [...sessions.keys()],
  });
}
export function reconnect(): void {
  const port = native;
  native = undefined;
  flags.connected = false;
  port?.disconnect();
  connectNative();
}
