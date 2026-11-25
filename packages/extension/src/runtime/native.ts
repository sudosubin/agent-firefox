/** The native messaging connection: the native host serves this profile to the CLI. */
import {
  AgentError,
  PROTOCOL,
  type Result,
  type Rpc,
  UNBOUND,
  failure,
} from "@extension/protocol/index";
import {ready} from "@extension/runtime/boot";
import {busy, flags, host, logError, sessions} from "@extension/runtime/state";
declare const __NATIVE_HOST__: string;

/** The command pipeline (commands/index.ts), passed in by background.ts. */
let dispatch: ((rpc: Rpc) => Promise<Record<string, unknown>>) | undefined;
export function startNative(pipeline: NonNullable<typeof dispatch>): void {
  dispatch = pipeline;
  connectNative();
}
/** Connects unless already connected; a no-op before startNative. */
export function connectNative(): void {
  if (host.native || !dispatch) return;
  const run = dispatch;
  const port = browser.runtime.connectNative(__NATIVE_HOST__);
  host.native = port;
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
        await ready;
        response = {success: true, data: await run(rpc)};
      } catch (cause) {
        response = failure(cause);
      } finally {
        if (gated) busy.delete(rpc.session);
      }
    }
    if (host.native === port) {
      try {
        port.postMessage({type: "result", id: rpc.id, response});
      } catch {}
    }
  });
  port.onDisconnect.addListener(() => {
    if (host.native === port) {
      host.native = undefined;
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
  const port = host.native;
  host.native = undefined;
  flags.connected = false;
  port?.disconnect();
  connectNative();
}
