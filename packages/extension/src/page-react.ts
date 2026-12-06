// Read-only React inspection via bippy; this file only shapes results. Injected at commit, it
// precedes React, so render recording sees every commit.
import {
  _fiberRoots,
  didFiberRender,
  getDisplayName,
  getFiberId,
  instrument,
  isCompositeFiber,
  isInstrumentationActive,
  traverseRenderedFibers,
  type Fiber,
  type FiberRoot,
} from "bippy";

const KEY = Symbol.for("agent-firefox.react");
const SUSPENSE = 13;
type State = {
  /** Set between react renders start and stop. */
  recording?: {renders: Map<string, number>; commits: number; started: number};
  inspect: (action: string, id: number | null, onlyDynamic: boolean) => Record<string, unknown>;
};
const scope = globalThis as unknown as Record<symbol, State | undefined>;

if (!scope[KEY]) {
  const state: State = {inspect};
  Object.defineProperty(scope, KEY, {value: state});
  instrument({
    name: "agent-firefox",
    onCommitFiberRoot(_renderer, root) {
      const recording = state.recording;
      if (!recording) return;
      recording.commits++;
      traverseRenderedFibers(root, (fiber, phase) => {
        if (
          fiber.tag !== SUSPENSE &&
          isCompositeFiber(fiber) &&
          (phase !== "update" || didFiberRender(fiber))
        ) {
          const label = name(fiber);
          recording.renders.set(label, (recording.renders.get(label) || 0) + 1);
        }
      });
    },
  });
}

function component(fiber: Fiber): boolean {
  return fiber.tag === SUSPENSE || isCompositeFiber(fiber);
}
function name(fiber: Fiber): string {
  if (fiber.tag === SUSPENSE) return "Suspense";
  return getDisplayName(fiber.type) || "Anonymous";
}
/** Roots bippy saw commit, else the containers React marks in the DOM (React loaded first). */
function roots(): Fiber[] {
  const found = [..._fiberRoots].map((root: FiberRoot) => root.current as Fiber);
  if (found.length) return found;
  for (const element of document.querySelectorAll("*")) {
    const record = element as unknown as Record<string, unknown>;
    for (const key of Object.keys(record))
      if (key.startsWith("__reactContainer$")) {
        const host = record[key] as Fiber;
        // The container keeps the first HostRoot fiber; the FiberRoot knows the current one.
        found.push(((host?.stateNode as {current?: Fiber})?.current ?? host) as Fiber);
      }
    const legacy = (record._reactRootContainer as {_internalRoot?: {current: Fiber}})?._internalRoot
      ?.current;
    if (legacy) found.push(legacy);
    if (found.length >= 8) break;
  }
  return found;
}
/** Depth-first over every root, depth counting components only; false stops. */
function walk(visit: (fiber: Fiber, depth: number) => boolean | void, from = roots()): void {
  let count = 0;
  const step = (fiber: Fiber | null, depth: number): boolean => {
    for (let node = fiber; node && count < 20000; node = node.sibling) {
      count++;
      if (visit(node, depth) === false) return true;
      if (step(node.child, depth + (component(node) ? 1 : 0))) return true;
    }
    return false;
  };
  for (const root of from) if (step(root.child, 0)) break;
}
/** A bounded, JSON-safe copy of props, state or hook values. */
function value(input: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (input === null || typeof input === "boolean" || typeof input === "number") return input;
  if (typeof input === "string") return input.length > 200 ? input.slice(0, 200) + "…" : input;
  if (typeof input === "undefined") return "[undefined]";
  if (typeof input === "function") return `[function ${input.name || "anonymous"}]`;
  if (typeof input === "symbol") return input.toString();
  if (typeof input === "bigint") return input.toString() + "n";
  if (input instanceof Node) return `<${input.nodeName.toLowerCase()}>`;
  const element = input as {$$typeof?: symbol; type?: {name?: string} | string};
  if (typeof element.$$typeof === "symbol")
    return `<${typeof element.type === "string" ? element.type : element.type?.name || "Component"} />`;
  if (seen.has(input) || depth > 3) return "[…]";
  seen.add(input);
  if (Array.isArray(input)) return input.slice(0, 50).map((item) => value(item, depth + 1, seen));
  return Object.fromEntries(
    Object.entries(input)
      .slice(0, 50)
      .map(([key, item]) => [key, value(item, depth + 1, seen)]),
  );
}

function inspect(action: string, id: number | null, onlyDynamic: boolean): Record<string, unknown> {
  const state = scope[KEY]!;
  if (action === "tree") {
    const lines: string[] = [],
      found = roots();
    walk((fiber, depth) => {
      if (!component(fiber)) return;
      const key = fiber.key === null ? "" : ` key=${JSON.stringify(fiber.key)}`;
      lines.push(`${"  ".repeat(depth)}<${name(fiber)}> #${getFiberId(fiber)}${key}`);
      if (lines.length >= 3000) return false;
    }, found);
    return {roots: found.length, components: lines.length, tree: lines.join("\n")};
  }
  if (action === "inspect") {
    let target: Fiber | null = null;
    walk((fiber) => {
      if (component(fiber) && getFiberId(fiber) === id) {
        target = fiber;
        return false;
      }
    });
    const fiber = target as Fiber | null;
    if (!fiber) return {error: "No component with this id; run react tree first"};
    const hooks: unknown[] = [];
    const isClass = fiber.tag === 1;
    if (!isClass)
      for (
        let hook = fiber.memoizedState as {memoizedState: unknown; next: unknown} | null;
        hook && typeof hook === "object" && "next" in hook && hooks.length < 30;
        hook = hook.next as typeof hook
      )
        hooks.push(value(hook.memoizedState));
    return {
      id,
      name: name(fiber),
      key: fiber.key,
      props: value(fiber.memoizedProps),
      ...(isClass ? {state: value(fiber.memoizedState)} : {hooks}),
    };
  }
  if (action === "suspense") {
    const boundaries: Record<string, unknown>[] = [];
    // The nearest component above the boundary, not the last one the walk passed.
    const ownerOf = (fiber: Fiber): string => {
      for (let node = fiber.return; node; node = node.return)
        if (isCompositeFiber(node)) return name(node);
      return "root";
    };
    walk((fiber) => {
      if (fiber.tag !== SUSPENSE) return;
      const owner = ownerOf(fiber);
      const suspended = fiber.memoizedState !== null;
      if (!onlyDynamic || suspended)
        boundaries.push({
          id: getFiberId(fiber),
          owner,
          suspended,
          showing: suspended ? "fallback" : "content",
        });
    });
    return {boundaries};
  }
  if (action === "renders-start") {
    // React registers with the hook only if the hook existed before React loaded.
    if (!isInstrumentationActive())
      return {recording: false, needsReload: true, hookInstalled: true};
    // bippy diffs against the last tree it saw: without the current trees, all would be mounts.
    for (const root of _fiberRoots) traverseRenderedFibers(root, () => {});
    state.recording = {renders: new Map(), commits: 0, started: Date.now()};
    return {recording: true};
  }
  if (action === "renders-stop") {
    const recording = state.recording;
    if (!recording) return {error: "Run react renders start first"};
    const renders = [...recording.renders.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([component, count]) => ({component, count}));
    const result = {
      commits: recording.commits,
      durationMs: Date.now() - recording.started,
      renders,
    };
    state.recording = undefined;
    return result;
  }
  return {error: "Unknown react action"};
}
