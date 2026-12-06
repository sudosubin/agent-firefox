/** Page internals: eval, init scripts, React, WebMCP, DevTools. */
import {react} from "@extension/commands/page/react";
import {installWebMcp, webmcp} from "@extension/commands/page/webmcp";
import type {Handlers} from "@extension/commands/registry";
import {AgentError, LIMITS, type Args} from "@extension/protocol/index";
import {atCommit, inPage, loadScript} from "@extension/runtime/page/world";
import type {Session} from "@extension/runtime/session/index";
import {commitHooks, flags} from "@extension/runtime/state";
/** Only after the human enabled it in the popup. */
async function evaluate(tabId: number, code: string): Promise<Record<string, unknown>> {
  if (!flags.allowEval)
    throw new AgentError(
      "eval_disabled",
      "eval is off for this profile; the human can enable it in the extension popup",
      "none",
    );
  let results: Awaited<ReturnType<typeof browser.scripting.executeScript>>;
  try {
    results = await browser.scripting.executeScript({
      target: {tabId, frameIds: [0]},
      world: "MAIN",
      args: [code],
      func: async (source: string) => {
        try {
          // Compiled without running, so the source runs exactly once in the form chosen.
          const compileError = (compile: () => unknown): SyntaxError | undefined => {
            try {
              compile();
            } catch (cause) {
              if (cause instanceof SyntaxError) return cause;
              throw cause;
            }
          };
          const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
          let code = source;
          // Top-level await: an async expression, else an async block.
          // oxlint-disable-next-line no-implied-eval -- compiled to check syntax, never called.
          if (/await/.test(compileError(() => new Function(source))?.message ?? ""))
            code = compileError(() => new AsyncFunction("return (" + source + "\n)"))
              ? "(async () => {" + source + "\n})()"
              : "(async () => (" + source + "\n))()";
          // oxlint-disable-next-line no-eval -- the human-enabled eval command, in the page's world.
          const value: unknown = await (0, eval)(code);
          const json = JSON.stringify(value) as string | undefined;
          return {ok: true, json: json ?? null, type: typeof value};
        } catch (cause) {
          return {ok: false, error: String(cause).slice(0, 1024)};
        }
      },
    });
  } catch (cause) {
    throw new AgentError("eval_failed", String(cause), "unknown");
  }
  const result = results[0]?.result as
    | {ok: true; json: string | null; type: string}
    | {ok: false; error: string}
    | undefined;
  if (!result) throw new AgentError("eval_failed", "No result from the page", "unknown");
  if (!result.ok) throw new AgentError("eval_error", result.error, "unknown");
  if ((result.json?.length || 0) > LIMITS.readBytes)
    throw new AgentError("result_too_large", "eval result exceeds 256 KiB", "unknown");
  return {value: result.json === null ? null : JSON.parse(result.json), type: result.type};
}
/** At each task-tab commit: unheld init scripts (eval-gated), then the React hook and WebMCP. */
commitHooks.push((details, owners) => {
  if (!/^https?:|^file:/.test(details.url)) return;
  const codes =
    flags.allowEval && !flags.paused
      ? owners.flatMap((session) =>
          session.held ? [] : (session.initScripts ?? []).map((script) => script.code),
        )
      : [];
  if (codes.length)
    atCommit(
      details,
      (sources: string[]) => {
        for (const source of sources)
          try {
            // oxlint-disable-next-line no-eval -- human-enabled init scripts, in the page's world.
            (0, eval)(source);
          } catch (cause) {
            console.error("agent-firefox initscript:", cause);
          }
      },
      [codes],
    );
  if (owners.some((session) => session.reactHook))
    loadScript(details.tabId, "react.js", {frame: details.frameId, immediately: true}).catch(
      () => {},
    );
  if (owners.some((session) => session.webmcp)) atCommit(details, installWebMcp);
});
function initScript(session: Session, args: Args, allowEval: boolean) {
  if (args.action !== "list" && !allowEval)
    throw new AgentError(
      "eval_disabled",
      "Init scripts run page JavaScript; the human can enable eval in the extension popup",
      "none",
    );
  const scripts = session.initScripts || [];
  if (args.action === "add") {
    if (scripts.length >= 16)
      throw new AgentError("initscript_limit", "At most 16 init scripts per session", "none");
    const id = "i" + crypto.randomUUID().slice(0, 8);
    session.initScripts = [...scripts, {id, code: args.text || ""}];
    return {
      added: id,
      appliesTo: "documents committed after now in this session's tabs",
      timing: "at commit, best effort",
    };
  }
  if (args.action === "remove") {
    session.initScripts = scripts.filter((script) => script.id !== args.name);
    if (session.initScripts.length === scripts.length)
      throw new AgentError("initscript_not_found", "No init script with this ID", "none");
    if (!session.initScripts.length) session.initScripts = undefined;
    return {removed: args.name};
  }
  return {
    scripts: scripts.map(({id, code}) => ({id, bytes: code.length, preview: code.slice(0, 80)})),
  };
}
export const handlers: Handlers = {
  eval: {tab: ({tabId, args}) => evaluate(tabId, args.text || "")},
  initscript: {
    tab: ({session, args}) => initScript(session, args, flags.allowEval),
    persist: (args) => args.action === "add" || args.action === "remove",
  },
  react: {
    tab: ({session, tabId, args}) => react(session, tabId, args),
    persist: (args) => args.action === "hook" || args.action === "renders-start",
  },
  webmcp: {
    tab: async ({session, tabId, args, rpc}) => {
      if (args.action !== "enable") return webmcp(tabId, args, rpc.timeout);
      session.webmcp = true;
      await inPage(tabId, installWebMcp).catch(() => {});
      return {enabled: "webmcp", appliesTo: "documents loaded from now"};
    },
    persist: (args) => args.action === "enable",
  },
};
