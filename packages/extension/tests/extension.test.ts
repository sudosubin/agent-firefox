import {test, vi} from "vite-plus/test";
import assert from "node:assert/strict";
import {
  AgentError,
  DOM_COMMANDS,
  PAGE_HOOK_COMMANDS,
  UNBOUND,
  LIMITS,
  PROTOCOL,
  allowedWhilePaused,
  isBatchCommand,
  isReadOnly,
  type Args,
  type Rpc,
} from "@extension/protocol/index";
import {runBatch} from "@extension/commands/automation/batch";
import {DomControl, asAgent, changesPage} from "@extension/content/control";
import {NetworkLog, safeUrl} from "@extension/runtime/network/log";
import {COMMANDS} from "@extension/protocol/generated/constants";
import {References} from "@extension/runtime/page/references";
import {canAct, type Session} from "@extension/runtime/session/index";
import {parseTabId, shouldCleanup, trackTab} from "@extension/runtime/session/tabs";
import {errorCode, throwsCode} from "@extension-tests/helpers";

test("the generated command table is consistent", () => {
  for (const [name, spec] of Object.entries(COMMANDS)) {
    if (spec.scope === "profile") assert(UNBOUND.has(name), name);
  }
  assert.deepEqual([...UNBOUND].sort(), [
    "containers.create",
    "containers.list",
    "pair.request",
    "pair.revoke",
    "pair.status",
    "session.list",
    "tab.list",
  ]);
  assert.deepEqual(PAGE_HOOK_COMMANDS, ["console", "errors", "dialog"]);
});
test("command policies share batch membership and fail closed for unknown commands", () => {
  // Internal content steps, the clipboard and replay are not user batch commands.
  const internal = ["clipboard", "auth.fill", "frame.of", "network.replay"];
  for (const command of [
    ...DOM_COMMANDS.filter((c) => !internal.includes(c)),
    "open",
    "snapshot",
    "cookies",
    "network.har.start",
  ])
    assert(isBatchCommand(command), command);
  for (const command of internal) assert(!isBatchCommand(command), command);
  for (const command of ["batch", "screenshot", "upload.begin", "mcp", "unknown.abort"])
    assert(!isBatchCommand(command), command);
  assert(!isReadOnly("unknown.abort", {}));
  assert(isReadOnly("find", {action: "text"}));
  assert(isReadOnly("storage", {action: "get"}));
  assert(isReadOnly("upload.abort", {}));
  assert(allowedWhilePaused("close", {}));
  for (const [command, args] of [
    ["find", {action: "fill"}],
    ["cookies", {action: "set"}],
    ["storage", {action: "clear"}],
    ["upload.commit", {}],
    ["network.har.start", {}],
  ] as [string, Args][])
    assert(!allowedWhilePaused(command, args));
});
test("DOM control generations cannot be revived by a later grant", () => {
  const control = new DomControl(),
    generation = control.capture();
  control.revoke();
  throwsCode(() => control.capture(), "human_intervention");
  control.grant();
  throwsCode(() => control.assert(generation), "human_intervention");
  control.assert(control.capture());
});
test("trusted default-action events are suppressed only inside an agent click", () => {
  const control = new DomControl(),
    event = {isTrusted: true};
  assert(control.isHuman(event));
  assert.throws(() =>
    control.click({
      click: () => {
        assert(!control.isHuman(event));
        throw new Error("page handler");
      },
    }),
  );
  assert(control.isHuman(event));
  assert(!control.isHuman({isTrusted: false}));
});
test("trusted editor input stays agent input only while the agent edits", () => {
  const control = new DomControl(),
    event = {isTrusted: true};
  assert.equal(
    asAgent(() => asAgent(() => control.isHuman(event))),
    false,
  );
  assert(control.isHuman(event));
});
test("looking around is not human intervention, editing and acting on controls are", () => {
  const page = {closest: () => null},
    control = {closest: () => ({})};
  const key = (key: string, target: unknown, extra = {}) =>
    changesPage({type: "keydown", key, target: target as EventTarget, ...extra});
  const click = (target: unknown) =>
    changesPage({type: "pointerdown", target: target as EventTarget});
  for (const reading of ["ArrowDown", "PageDown", "End", "Home", " ", "Shift", "Meta", "Tab"])
    assert(!key(reading, page), reading);
  assert(!key("c", page, {metaKey: true}) && !key("F", page, {ctrlKey: true}));
  assert(!click(page) && !click(null));
  // The same keys act on a focused control, and typing or unknown input always counts.
  for (const acting of ["ArrowDown", " "]) assert(key(acting, control), acting);
  for (const typing of ["x", "Enter", "Backspace", "Delete", "Escape"]) assert(key(typing, page));
  assert(key("v", page, {metaKey: true}) && key("x", page, {ctrlKey: true}));
  assert(click(control));
  assert(click({closest: () => null, composedPath: () => []}) === false);
  assert(
    changesPage({
      type: "pointerdown",
      target: page as unknown as EventTarget,
      composedPath: () => [control as unknown as EventTarget],
    }),
  );
  assert(changesPage({type: "input", target: page as unknown as EventTarget}));
});
test("references enforce session/tab/frame/document identity and bounded eviction", () => {
  const refs = new References(0, 2);
  const first = {nonce: "task", tab: 1, frame: 0, documentId: "doc", localRef: "l1"};
  const one = refs.add(first),
    two = refs.add({...first, frame: 2});
  assert.equal(refs.add(first), one);
  assert.deepEqual(refs.target("task", 1, {selector: "@" + two}), {
    frame: 2,
    args: {selector: undefined, localRef: "l1", documentId: "doc"},
  });
  throwsCode(() => refs.target("other", 1, {selector: "@" + one}), "stale_ref");
  throwsCode(() => refs.target("task", 2, {selector: "@" + one}), "stale_ref");
  refs.clear(1, 2);
  throwsCode(() => refs.target("task", 1, {selector: "@" + two}), "stale_ref");
  refs.target("task", 1, {selector: "@" + one});
  refs.add({...first, localRef: "l2"});
  refs.add({...first, localRef: "l3"});
  throwsCode(() => refs.target("task", 1, {selector: "@" + one}), "stale_ref");
  assert.notEqual(refs.add(first), one);
  const newest = refs.add({...first, documentId: "new-document"});
  refs.clear(1);
  throwsCode(() => refs.target("task", 1, {selector: "@" + newest}), "stale_ref");
});
test("existing tabs attach without approval/exclusivity and cleanup only uses creation history", () => {
  const session = (name: string): Session => ({
    name,
    nonce: name,
    container: "firefox-default",
    tabs: [],
    held: false,
  });
  const first = session("first"),
    second = session("second"),
    actual = {id: 42, cookieStoreId: "firefox-default"};
  const existing = trackTab(first, actual);
  assert.equal(existing.id, "t42");
  assert.equal(existing.created, false);
  assert.equal(trackTab(second, actual).nativeTabId, 42);
  assert.equal(shouldCleanup(first, existing, [first, second]), false);
  const created = trackTab(first, {id: 43, cookieStoreId: "firefox-default"}, true);
  assert(shouldCleanup(first, created, [first, second]));
  trackTab(second, {id: 43, cookieStoreId: "firefox-default"});
  assert(!shouldCleanup(first, created, [first, second]));
  assert(shouldCleanup(first, created, [first]));
  created.touched = true;
  assert(!shouldCleanup(first, created, [first]));
  throwsCode(
    () => trackTab(first, {id: 44, cookieStoreId: "other-container"}),
    "container_mismatch",
  );
  throwsCode(() => trackTab(first, {id: 45}), "containers_unavailable");
  first.held = true;
  throwsCode(() => canAct(first, false), "human_intervention");
  assert.equal(parseTabId("42"), 42);
  assert.equal(parseTabId("t42"), 42);
});
test("ending a session does not invalidate another session's refs to the same tab", () => {
  const refs = new References();
  const reference = {tab: 42, frame: 0, documentId: "doc", localRef: "l1"};
  const first = refs.add({...reference, nonce: "first"}),
    second = refs.add({...reference, nonce: "second"});
  refs.clearSession("first");
  throwsCode(() => refs.target("first", 42, {selector: "@" + first}), "stale_ref");
  assert.equal(refs.target("second", 42, {selector: "@" + second}).args.localRef, "l1");
});
const batchRpc = (commands: NonNullable<Args["commands"]>, bail = false): Rpc => ({
  type: "rpc",
  protocol: PROTOCOL,
  id: "test",
  command: "batch",
  args: {commands, ...(bail ? {bail} : {})},
  session: "task",
  timeout: 100,
  deadline: Date.now() + 100,
});
test("batch validates all items before executing and never copies per-item routing fields", async () => {
  let calls = 0;
  await assert.rejects(
    runBatch(
      batchRpc([
        {command: "click", args: {}},
        {command: "mcp", args: {}},
      ]),
      async () => {
        calls++;
        return {};
      },
    ),
    errorCode("invalid_arguments"),
  );
  assert.equal(calls, 0);
  const item = {
    command: "get",
    args: {field: "title"},
    session: "other",
    container: "other",
    protocol: -1,
  };
  await runBatch(batchRpc([item]), async (rpc) => {
    assert.equal(rpc.session, "task");
    assert.equal(rpc.container, undefined);
    assert.equal(rpc.protocol, PROTOCOL);
    return {};
  });
});
test("batch continues past a failure, or with --bail stops and never replays actions", async () => {
  const commands = [
    {command: "fill", args: {}},
    {command: "click", args: {}},
    {command: "get", args: {}},
  ];
  const calls: string[] = [];
  const run = async (rpc: Rpc) => {
    calls.push(rpc.command);
    if (rpc.command === "click") throw new AgentError("target_gone", "gone", "unknown");
    return {applied: true};
  };
  const all = (await runBatch(batchRpc(commands), run)) as {completed: number; failed: number};
  assert.deepEqual([all.completed, all.failed], [2, 1]);
  assert.deepEqual(calls, ["fill", "click", "get"]);
  calls.length = 0;
  await assert.rejects(runBatch(batchRpc(commands, true), run), (cause: unknown) => {
    assert(cause instanceof AgentError);
    assert.equal(cause.code, "batch_failed");
    assert.equal(cause.effect_state, "unknown");
    assert.equal(cause.details?.completed, 1);
    assert.equal(cause.details?.failedIndex, 1);
    return true;
  });
  assert.deepEqual(calls, ["fill", "click"]);
});
test("batch respects one deadline and bounds accumulated results", async (t) => {
  vi.useFakeTimers({toFake: ["Date"], now: 1000});
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let calls = 0;
  await assert.rejects(
    runBatch(
      batchRpc([
        {command: "get", args: {}},
        {command: "get", args: {}},
      ]),
      async () => {
        calls++;
        vi.advanceTimersByTime(101);
        return {};
      },
    ),
    errorCode("batch_failed"),
  );
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(
    runBatch(batchRpc([{command: "fill", args: {}}]), async () => {
      calls++;
      return {value: "x".repeat(LIMITS.batchBytes + 1)};
    }),
    errorCode("batch_failed"),
  );
  assert.equal(calls, 1);
});
test("network redaction snapshots keys before removing duplicate sensitive parameters", () => {
  const url = new URL(
    safeUrl("https://example.test/?token=one&token=two&auth=secret&key=hidden&plain=ok"),
  );
  for (const key of ["token", "auth", "key"])
    assert.deepEqual(url.searchParams.getAll(key), ["[REDACTED]"]);
  assert.equal(url.searchParams.get("plain"), "ok");
});
test("network metadata ring: redaction, completion, filtering, clear/stop and bound", () => {
  const safe = safeUrl("https://user:password@example.test/api?token=secret&plain=ok#private");
  for (const secret of ["password", "secret", "private"]) assert(!safe.includes(secret));
  assert(safe.includes("plain=ok"));
  const log = new NetworkLog(),
    event = {
      requestId: "r",
      tabId: 1,
      url: safe,
      method: "GET",
      type: "xmlhttprequest",
      timeStamp: 10,
    };
  log.start(event);
  log.finish({...event, statusCode: 201, timeStamp: 30}, "complete");
  assert.equal(log.read("api").requests[0].status, 201);
  assert.equal(log.read("api").requests[0].durationMs, 20);
  assert.equal(log.read("absent").requests.length, 0);
  for (let i = 0; i < LIMITS.networkEntries + 50; i++) log.start({...event, requestId: String(i)});
  assert.equal(log.read().requests.length, LIMITS.networkEntries);
  assert.equal(log.dropped, 51);
  assert.equal(log.entry(LIMITS.networkEntries + 51).body, null);
  assert.throws(() => log.entry(1), /No captured request/);
  log.clear();
  assert.equal(log.read().requests.length, 0);
});
test("cookie input is validated strictly before any cookie write", async () => {
  const {validateCookie} = await import("@extension/protocol/validation");
  assert.deepEqual(validateCookie({name: "a", value: "b", path: "/", sameSite: "lax"}), {
    name: "a",
    value: "b",
    path: "/",
    sameSite: "lax",
  });
  for (const bad of [
    {name: "", value: "x"},
    {name: "a;b", value: "x"},
    {name: "a", value: "x\n"},
    {name: "a", value: "x", path: "relative"},
    {name: "a", value: "x", sameSite: "none"},
    {name: "a", value: "x", expirationDate: -1},
    {name: "a", value: "x", domain: "evil.test"},
    {name: "a", value: "y".repeat(5000)},
    "a=b",
  ])
    assert.throws(() => validateCookie(bad), /Invalid cookie/, JSON.stringify(bad));
});

test("background and content handlers name table commands in the right scope", async () => {
  // Command modules register browser listeners on import; any API call is accepted.
  const anything: unknown = new Proxy(function () {}, {
    get: (_target, key) => (key === "then" ? undefined : anything),
    apply: () => anything,
  });
  vi.stubGlobal("browser", anything);
  vi.stubGlobal("document", anything);
  const {REGISTRY} = await import("@extension/commands/index");
  const {HANDLERS} = await import("@extension/content/commands/index");
  const scopes = COMMANDS as Record<string, {scope: string}>;
  for (const name of Object.keys(REGISTRY))
    assert(
      ["profile", "session", "tab", "document", "transfer"].includes(scopes[name]?.scope),
      "background handler " + name,
    );
  // Tab commands may finish in the content script (snapshot, wait, get count).
  for (const name of Object.keys(HANDLERS))
    assert(
      ["document", "internal", "tab", "hook", "transfer"].includes(scopes[name]?.scope),
      "content handler " + name + " is " + scopes[name]?.scope,
    );
});
