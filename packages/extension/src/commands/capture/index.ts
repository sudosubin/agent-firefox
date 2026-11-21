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
}
const traces = new Traces(),
  recorder = new Recorder();
sessionClosed.push((session) => recorder.discard(session));
