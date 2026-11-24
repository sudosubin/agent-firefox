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
function recordNetwork(event: NetworkEvent, state?: string): void {
  if (flags.paused) return;
  for (const session of trackers(event.tabId))
    if (!session.held) {
      const log = networkFor(session);
      if (state) log.finish(event, state);
      else log.start(event);
    }
}
const networkFilter = {urls: ["http://*/*", "https://*/*"]};
browser.webRequest.onBeforeRequest.addListener((event) => {
  recordNetwork(event);
}, networkFilter);
browser.webRequest.onCompleted.addListener((event) => {
  recordNetwork(event, "complete");
}, networkFilter);
browser.webRequest.onErrorOccurred.addListener((event) => {
  recordNetwork(event, "failed");
}, networkFilter);
browser.webRequest.onBeforeRedirect.addListener((event) => {
  recordNetwork(event, "redirected");
}, networkFilter);
const encoder = new TextEncoder();
/** Requests whose body a route replaces; their length/encoding headers are dropped. */
const fulfilled = new Set<string>();
function shape(
  event: browser.webRequest._OnBeforeRequestDetails,
): browser.webRequest.BlockingResponse {
  const decision = verdict(sessions.values(), event.tabId, event.url, event.type);
  // Cancelled requests are recorded as failed by the metadata listeners.
  if (decision.kind === "cancel") return {cancel: true};
  if (decision.kind === "pass") {
    const logs = capturing(event.tabId);
    if (logs.length) captureBody(event.requestId, logs);
    return {};
  }
  if (decision.kind === "fulfill") {
    // The request still reaches the server; only the body the page sees changes.
    const filter = browser.webRequest.filterResponseData(event.requestId);
    filter.onstart = () => {
      filter.write(encoder.encode(decision.route.body ?? ""));
      filter.close();
    };
    fulfilled.add(event.requestId);
  }
  return {};
}
/** Logs of unheld sessions tracking the tab that keep bodies. */
function capturing(tabId: number): NetworkLog[] {
  if (tabId < 0 || flags.paused) return [];
  return trackers(tabId)
    .filter((session) => !session.held)
    .map((session) => networkLogs.get(session.nonce))
    .filter((log): log is NetworkLog => Boolean(log?.bodies));
}
/** Copies the response stream into the logs while passing it through unchanged. */
function captureBody(requestId: string, logs: NetworkLog[]): void {
  const filter = browser.webRequest.filterResponseData(requestId);
  const chunks: Uint8Array[] = [];
  let size = 0;
  filter.ondata = (event) => {
    const bytes = new Uint8Array(event.data);
    if (size < BODY_LIMIT) chunks.push(bytes.slice(0, BODY_LIMIT - size));
    size += bytes.length;
    filter.write(event.data);
  };
  filter.onstop = () => {
    filter.close();
    for (const log of logs) log.body(requestId, chunks, size, size > BODY_LIMIT);
  };
  filter.onerror = () => {};
}
function recordHeaders(event: {
  requestId: string;
  tabId: number;
  requestHeaders?: browser.webRequest.HttpHeaders;
  responseHeaders?: browser.webRequest.HttpHeaders;
}): void {
  for (const log of capturing(event.tabId)) {
    if (event.requestHeaders) log.headers(event.requestId, "request", event.requestHeaders);
    if (event.responseHeaders) log.headers(event.requestId, "response", event.responseHeaders);
  }
}
function fulfillHeaders(
  event: browser.webRequest._OnHeadersReceivedDetails,
): browser.webRequest.BlockingResponse {
  if (!fulfilled.delete(event.requestId)) return {};
  // The replaced body no longer matches the server's length or encoding.
  const drop = ["content-length", "content-encoding"];
  return {
    responseHeaders: (event.responseHeaders || []).filter(
      (h) => !drop.includes(h.name.toLowerCase()),
    ),
  };
}
function addHeaders(
  event: browser.webRequest._OnBeforeSendHeadersDetails,
): browser.webRequest.BlockingResponse {
  const extra = extraHeaders(sessions.values(), event.tabId);
  if (!extra) return {};
  const names = new Set(Object.keys(extra).map((name) => name.toLowerCase()));
  return {
    requestHeaders: [
      ...(event.requestHeaders || []).filter((h) => !names.has(h.name.toLowerCase())),
      ...Object.entries(extra).map(([name, value]) => ({name, value})),
    ],
  };
}
export function updatePolicyListener(): void {
  const needed = needsShaping(sessions.values());
  const bodies = networkLogs.values().some((log) => log.bodies);
  needed.requests ||= bodies;
  const recording = browser.webRequest.onSendHeaders.hasListener(recordHeaders);
  if (bodies && !recording) {
    browser.webRequest.onSendHeaders.addListener(recordHeaders, {urls: ["<all_urls>"]}, [
      "requestHeaders",
    ]);
    browser.webRequest.onHeadersReceived.addListener(recordHeaders, {urls: ["<all_urls>"]}, [
      "responseHeaders",
    ]);
  } else if (!bodies && recording) {
    browser.webRequest.onSendHeaders.removeListener(recordHeaders);
    browser.webRequest.onHeadersReceived.removeListener(recordHeaders);
  }
  const all = {urls: ["<all_urls>"]};
  const requests = browser.webRequest.onBeforeRequest.hasListener(shape);
  if (needed.requests && !requests) {
    browser.webRequest.onBeforeRequest.addListener(shape, all, ["blocking"]);
    browser.webRequest.onHeadersReceived.addListener(fulfillHeaders, all, [
      "blocking",
      "responseHeaders",
    ]);
  } else if (!needed.requests && requests) {
    browser.webRequest.onBeforeRequest.removeListener(shape);
    browser.webRequest.onHeadersReceived.removeListener(fulfillHeaders);
  }
  const headers = browser.webRequest.onBeforeSendHeaders.hasListener(addHeaders);
  if (needed.headers && !headers)
    browser.webRequest.onBeforeSendHeaders.addListener(addHeaders, all, [
      "blocking",
      "requestHeaders",
    ]);
  else if (!needed.headers && headers)
    browser.webRequest.onBeforeSendHeaders.removeListener(addHeaders);
}
