/** Artifacts: screenshot, trace, record, vitals, a11y. */
import {capture} from "@extension/commands/capture/screenshot";
import type {Handlers} from "@extension/commands/registry";
import {AgentError, type Args} from "@extension/protocol/index";
import {inPage, loadScript} from "@extension/runtime/page-world";
import type {Session} from "@extension/runtime/session";
import {bridge, perSession, refs, sessionClosed} from "@extension/runtime/state";
/** web-vitals (page-vitals.ts), read once its observers have reported. */
async function vitals(tabId: number): Promise<Record<string, unknown>> {
  await loadScript(tabId, "vitals.js");
  return inPage<Record<string, unknown>>(tabId, async () => {
    // Observers report the buffered timeline asynchronously; wait in the page.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const vitals = (globalThis as unknown as Record<symbol, {snapshot(): unknown} | undefined>)[
      Symbol.for("agent-firefox.vitals")
    ];
    return vitals?.snapshot() ?? {error: "web-vitals did not load"};
  });
}
/** The page's performance timeline since trace start, as Trace Event JSON. */
class Traces {
  private started = perSession<{tab: number; at: number}>();
  start(session: Session, tabId: number): Record<string, unknown> {
    this.started.set(session.nonce, {tab: tabId, at: Date.now()});
    return {tracing: true, tab: "t" + tabId, source: "performance timeline"};
  }
  async stop(session: Session): Promise<Record<string, unknown>> {
    const trace = this.started.get(session.nonce);
    if (!trace) throw new AgentError("trace_not_started", "Run trace start first", "none");
    this.started.delete(session.nonce);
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
}
/** axe-core audit; axe.js is injected into the isolated world on demand. */
async function audit(tabId: number, args: Args): Promise<Record<string, unknown>> {
  await loadScript(tabId, "axe.js", {world: "ISOLATED"});
  const data = await inPage<({error?: string} & Record<string, unknown>) | undefined>(
    tabId,
    async (tags: string[] | null, selector: string | null) => {
      const axe = (globalThis as unknown as {axe: {run: Function}}).axe;
      const context = selector ? document.querySelector(selector) : document;
      if (!context) return {error: "No element matches --selector"};
      const report = await axe.run(context, {
        ...(tags ? {runOnly: {type: "tag", values: tags}} : {}),
        resultTypes: ["violations"],
      });
      return {
        violations: report.violations.map(
          (rule: {
            id: string;
            impact: string;
            help: string;
            helpUrl: string;
            nodes: {target: unknown[]}[];
          }) => ({
            id: rule.id,
            impact: rule.impact,
            help: rule.help,
            helpUrl: rule.helpUrl,
            count: rule.nodes.length,
            targets: rule.nodes.slice(0, 5).map((node) => node.target.join(" ")),
          }),
        ),
        passes: report.passes.length,
        incomplete: report.incomplete.length,
        engine: "axe-core " + report.testEngine.version,
      };
    },
    [args.values || null, args.selector || null],
    {world: "ISOLATED"},
  );
  if (!data || data.error)
    throw new AgentError("a11y_failed", data?.error || "axe-core did not run", "none");
  return {url: (await browser.tabs.get(tabId)).url, ...data};
}
const ARTIFACT_LIMIT = 10 * 1024 * 1024;
/** WebM from periodic tab captures drawn into a canvas stream. */
class Recorder {
  private active?: {
    session: string;
    recorder: MediaRecorder;
    chunks: Blob[];
    size: number;
    timer: ReturnType<typeof setInterval>;
    started: number;
    truncated: boolean;
    done: Promise<void>;
  };
  async start(session: Session, tabId: number, fps = 5): Promise<Record<string, unknown>> {
    if (this.active)
      throw new AgentError("recording_active", "Another recording is running", "none");
    const frame = async () =>
      createImageBitmap(
        await (
          await fetch(await browser.tabs.captureTab(tabId, {format: "jpeg", quality: 70}))
        ).blob(),
      );
    const first = await frame();
    const canvas = document.createElement("canvas");
    canvas.width = first.width - (first.width % 2);
    canvas.height = first.height - (first.height % 2);
    const context = canvas.getContext("2d")!;
    context.drawImage(first, 0, 0);
    const recorder = new MediaRecorder(canvas.captureStream(fps), {
      mimeType: "video/webm",
      videoBitsPerSecond: 1_000_000,
    });
    const chunks: Blob[] = [];
    let drawing = false;
    const stopped = Promise.withResolvers<void>();
    recorder.onstop = () => stopped.resolve();
    const state = {
      session: session.nonce,
      recorder,
      chunks,
      size: 0,
      started: Date.now(),
      truncated: false,
      done: stopped.promise,
      timer: setInterval(async () => {
        if (drawing) return;
        drawing = true;
        try {
          context.drawImage(await frame(), 0, 0, canvas.width, canvas.height);
        } catch {
          // Tab closed or not capturable right now; keep the last frame.
        } finally {
          drawing = false;
        }
      }, 1000 / fps),
    };
    recorder.ondataavailable = (event) => {
      chunks.push(event.data);
      state.size += event.data.size;
      if (state.size > ARTIFACT_LIMIT && recorder.state === "recording") {
        state.truncated = true;
        recorder.stop();
        clearInterval(state.timer);
      }
    };
    recorder.start(1000);
    this.active = state;
    return {fps, width: canvas.width, height: canvas.height, limitBytes: ARTIFACT_LIMIT};
  }
  async stop(session: Session): Promise<Record<string, unknown>> {
    const active = this.active;
    if (!active || active.session !== session.nonce)
      throw new AgentError("recording_not_started", "No recording in this session", "none");
    this.active = undefined;
    clearInterval(active.timer);
    if (active.recorder.state === "recording") active.recorder.stop();
    await active.done;
    const blob = new Blob(active.chunks, {type: "video/webm"});
    return {
      mimeType: "video/webm",
      extension: "webm",
      durationMs: Date.now() - active.started,
      truncated: active.truncated,
      base64: new Uint8Array(await blob.arrayBuffer()).toBase64(),
    };
  }
  discard(session: Session): void {
    if (this.active?.session !== session.nonce) return;
    clearInterval(this.active.timer);
    if (this.active.recorder.state === "recording") this.active.recorder.stop();
    this.active = undefined;
  }
}
const traces = new Traces(),
  recorder = new Recorder();
sessionClosed.push((session) => recorder.discard(session));
export const handlers: Handlers = {
  "trace.start": {tab: ({session, tabId}) => traces.start(session, tabId)},
  "trace.stop": {session: ({session}) => traces.stop(session)},
  "record.start": {tab: ({session, tabId}) => recorder.start(session, tabId)},
  "record.stop": {session: ({session}) => recorder.stop(session)},
  vitals: {visit: true, tab: ({tabId}) => vitals(tabId)},
  a11y: {visit: true, tab: ({tabId, args}) => audit(tabId, args)},
  screenshot: {
    persist: (args) => args.annotate === true,
    tab: ({session, rpc, tabId}) => capture(session.nonce, tabId, rpc, bridge, refs),
  },
};
