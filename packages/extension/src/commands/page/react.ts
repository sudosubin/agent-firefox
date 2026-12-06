import {AgentError, type Args} from "@extension/protocol/index";
import {inPage, loadScript} from "@extension/runtime/page/world";
import type {Session} from "@extension/runtime/session/index";

// page-react.ts is injected at each commit while react-devtools or render recording is on (the
// hook must exist before React loads), else on demand.
export async function react(session: Session, tabId: number, args: Args) {
  const action = args.action || "tree";
  if (action === "hook" || action === "renders-start") session.reactHook = true;
  await loadScript(tabId, "react.js");
  if (action === "hook") return {enabled: "react-devtools", appliesTo: "documents loaded from now"};
  const result = await inPage<{error?: string} & Record<string, unknown>>(
    tabId,
    (action: string, id: number | null, onlyDynamic: boolean) =>
      (
        (globalThis as unknown as Record<symbol, {inspect: Function} | undefined>)[
          Symbol.for("agent-firefox.react")
        ]?.inspect ?? (() => ({error: "React tools did not load"}))
      )(action, id, onlyDynamic),
    [action, args.id ?? null, args.onlyDynamic === true],
  );
  if (!result || typeof result.error === "string")
    throw new AgentError("react_unavailable", result?.error || "No React root found", "none");
  if (action === "tree" && !result.roots)
    throw new AgentError("react_not_found", "No React root in this page", "none");
  if (result.needsReload)
    return {
      ...result,
      next: "React loaded before the hook; reload (or open with --enable react-devtools), then react renders start",
    };
  return result;
}
