// Request shaping (allowed domains, offline, routes, headers) and capture for task tabs.
// Held sessions never shape traffic; blocking listeners exist only while some session needs them.
import {BODY_LIMIT, type NetworkEvent, NetworkLog} from "@extension/runtime/network/log";
import type {Session} from "@extension/runtime/session/index";
import {flags, perSession, sessions, trackers} from "@extension/runtime/state";
import {extraHeaders, needsShaping, verdict} from "@extension/runtime/network/traffic";
const networkLogs = perSession<NetworkLog>();
/** The session's network log, started on first use. */
export function networkFor(session: Session): NetworkLog {
  let log = networkLogs.get(session.nonce);
  if (!log) {
    log = new NetworkLog();
    networkLogs.set(session.nonce, log);
  }
  return log;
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
  fulfilled.delete(event.requestId);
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
  // Paused, the human browses as if every task were held: nothing is blocked or rewritten.
  if (flags.paused) return {};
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
  const extra = flags.paused ? undefined : extraHeaders(sessions.values(), event.tabId);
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
    fulfilled.clear();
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
