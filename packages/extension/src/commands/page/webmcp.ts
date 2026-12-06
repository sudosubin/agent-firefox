import {inPage} from "@extension/runtime/page-world";
import {AgentError, type Args} from "@extension/protocol/index";

/** A tool a page registers; tools are page code, so their results are page data. */
type Tool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: unknown;
  execute: Function;
};
/** The page-world registry; only types are shared, since both functions below run via executeScript. */
type Registry = {
  tools: Map<string, Tool>;
  calls: Map<number, {state: string; result?: unknown; error?: string; abort: AbortController}>;
  seq: number;
};

/** A minimal navigator.modelContext (or the page's own) so WebMCP pages register tools. */
export function installWebMcp(): void {
  const KEY = Symbol.for("agent-firefox.webmcp") as unknown as string;
  const scope = window as unknown as Record<string, unknown>;
  if (scope[KEY]) return;
  const tools = new Map<string, Tool>();
  Object.defineProperty(scope, KEY, {value: {tools, calls: new Map(), seq: 0} satisfies Registry});
  const record = (tool: Tool) => {
    if (tool && typeof tool.name === "string" && typeof tool.execute === "function")
      tools.set(tool.name, tool);
  };
  const replaceAll = (context: {tools?: Tool[]} | undefined) => {
    tools.clear();
    for (const tool of context?.tools || []) record(tool);
  };
  const native = (navigator as unknown as {modelContext?: Record<string, Function>}).modelContext;
  if (native) {
    for (const method of ["registerTool", "provideContext"] as const) {
      const original = native[method];
      if (typeof original !== "function") continue;
      native[method] = function (this: unknown, ...args: unknown[]) {
        if (method === "registerTool") record(args[0] as Tool);
        else replaceAll(args[0] as {tools?: Tool[]});
        return original.apply(this, args);
      };
    }
    return;
  }
  const modelContext = {
    registerTool(tool: Tool) {
      record(tool);
      return {unregister: () => tools.delete(tool.name)};
    },
    unregisterTool(name: string) {
      tools.delete(name);
    },
    provideContext: replaceAll,
    clearContext() {
      tools.clear();
    },
  };
  Object.defineProperty(Navigator.prototype, "modelContext", {
    get: () => modelContext,
    configurable: true,
  });
}

/** Page-world operations on the registry; self-contained for executeScript. */
async function operate(action: string, name: string, input: unknown, id: number, waitMs: number) {
  const KEY = Symbol.for("agent-firefox.webmcp") as unknown as string;
  const registry = (window as unknown as Record<string, unknown>)[KEY] as Registry | undefined;
  if (!registry) return {error: "WebMCP is not enabled in this page: open it with --enable webmcp"};
  const safe = (value: unknown) => {
    try {
      const text = JSON.stringify(value ?? null);
      return text.length > 256 * 1024
        ? {truncated: true, text: text.slice(0, 256 * 1024)}
        : JSON.parse(text);
    } catch {
      return String(value);
    }
  };
  const settle = async (callId: number, ms: number) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const call = registry.calls.get(callId);
      if (!call) return {error: "No invocation with this id"};
      if (call.state !== "pending" || Date.now() >= deadline)
        return {id: callId, state: call.state, result: call.result, error: call.error};
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  if (action === "list") {
    const tools = [...registry.tools.values()]
      .filter((tool) => !name || tool.name === name)
      .map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: safe(tool.inputSchema ?? {}),
        annotations: safe(tool.annotations ?? {}),
      }));
    return {tools};
  }
  if (action === "invoke") {
    const tool = registry.tools.get(name);
    if (!tool) return {error: `No WebMCP tool "${name}"`};
    const callId = ++registry.seq;
    const abort = new AbortController();
    const call = {state: "pending", abort} as {
      state: string;
      result?: unknown;
      error?: string;
      abort: AbortController;
    };
    registry.calls.set(callId, call);
    while (registry.calls.size > 32) registry.calls.delete(registry.calls.keys().next().value!);
    const client = {
      signal: abort.signal,
      requestUserInteraction: async () => {
        throw new Error("This tool asks for user interaction; ask the human (request-help)");
      },
    };
    Promise.resolve()
      .then(() => tool.execute(input, client))
      .then(
        (result) => {
          if (call.state === "pending") Object.assign(call, {state: "done", result: safe(result)});
        },
        (error) => {
          if (call.state === "pending")
            Object.assign(call, {state: "error", error: String(error).slice(0, 2000)});
        },
      );
    return settle(callId, waitMs);
  }
  if (action === "result") return settle(id, waitMs);
  if (action === "cancel") {
    const call = registry.calls.get(id);
    if (!call) return {error: "No invocation with this id"};
    if (call.state === "pending") {
      call.abort.abort();
      call.state = "cancelled";
    }
    return {id, state: call.state};
  }
  return {error: "Unknown webmcp action"};
}

export async function webmcp(tabId: number, args: Args, timeout: number) {
  const action = args.action || "list";
  let input: unknown = {};
  try {
    if (args.data !== undefined) input = JSON.parse(args.data);
  } catch {
    throw new AgentError("invalid_arguments", "Tool input must be JSON", "none");
  }
  // A detached invocation returns at once; otherwise wait within the command timeout.
  const waitMs = args.detach === true ? 0 : Math.max(0, timeout - 500);
  const data = await inPage<({error?: string} & Record<string, unknown>) | undefined>(
    tabId,
    operate,
    [action, args.name || "", input, args.id ?? 0, waitMs],
    {frame: args.frame ?? 0},
  );
  if (!data || data.error)
    throw new AgentError(
      "webmcp_unavailable",
      data?.error || "WebMCP call failed",
      action === "invoke" ? "unknown" : "none",
    );
  return data;
}
