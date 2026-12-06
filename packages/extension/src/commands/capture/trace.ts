/** trace start/stop: the page's performance timeline since start, as Trace Event JSON. */
import {AgentError} from "@extension/protocol/index";
import {inPage} from "@extension/runtime/page/world";
import type {Session} from "@extension/runtime/session/index";
import {tabHandle} from "@extension/runtime/session/tabs";
import {perSession} from "@extension/runtime/state";

/** Where and when each session's trace started. */
const started = perSession<{tab: number; at: number}>();
export function startTrace(session: Session, tabId: number): Record<string, unknown> {
  started.set(session.nonce, {tab: tabId, at: Date.now()});
  return {tracing: true, tab: tabHandle(tabId), source: "performance timeline"};
}
export async function stopTrace(session: Session): Promise<Record<string, unknown>> {
  const trace = started.get(session.nonce);
  if (!trace) throw new AgentError("trace_not_started", "Run trace start first", "none");
  started.delete(session.nonce);
  const page = await inPage<{origin: number; url: string; entries: Record<string, unknown>[]}>(
    trace.tab,
    (since: number) => ({
      origin: performance.timeOrigin,
      url: location.href,
      entries: performance
        .getEntries()
        .filter((entry) => performance.timeOrigin + entry.startTime >= since - 1)
        .slice(0, 20000)
        .map((entry) => ({
          name: entry.name.slice(0, 300),
          type: entry.entryType,
          start: entry.startTime,
          duration: entry.duration,
        })),
    }),
    [trace.at],
  );
  const traceEvents = page.entries.map((entry) => ({
    name: entry.name,
    cat: entry.type,
    ph: Number(entry.duration) > 0 ? "X" : "i",
    ts: Math.round((page.origin + Number(entry.start)) * 1000),
    ...(Number(entry.duration) > 0 ? {dur: Math.round(Number(entry.duration) * 1000)} : {s: "t"}),
    pid: 1,
    tid: 1,
  }));
  return {
    events: traceEvents.length,
    durationMs: Date.now() - trace.at,
    extension: "json",
    data: {traceEvents, metadata: {url: page.url, source: "agent-firefox performance timeline"}},
  };
}
