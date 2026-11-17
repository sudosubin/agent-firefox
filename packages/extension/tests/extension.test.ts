import {test, vi} from "vite-plus/test";
import assert from "node:assert/strict";
import {DomControl, asAgent} from "@extension/content/control";
import {NetworkLog, safeUrl} from "@extension/runtime/network-log";
import {COMMANDS} from "@extension/protocol/generated/constants";
import {References} from "@extension/runtime/references";
import {canAct, type Session} from "@extension/runtime/session";
import {parseTabId, shouldCleanup, trackTab} from "@extension/runtime/session-tabs";
import {errorCode, throwsCode} from "@extension-tests/helpers";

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
test("ending a session does not invalidate another session's refs to the same tab", () => {
  const refs = new References();
  const reference = {tab: 42, frame: 0, documentId: "doc", localRef: "l1"};
  const first = refs.add({...reference, nonce: "first"}),
    second = refs.add({...reference, nonce: "second"});
  refs.clearSession("first");
  throwsCode(() => refs.target("first", 42, {selector: "@" + first}), "stale_ref");
  assert.equal(refs.target("second", 42, {selector: "@" + second}).args.localRef, "l1");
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
  const {CONTENT} = await import("@extension/content/commands/index");
  const scopes = COMMANDS as Record<string, {scope: string}>;
  for (const name of Object.keys(REGISTRY))
    assert(
      ["profile", "session", "tab", "document", "transfer"].includes(scopes[name]?.scope),
      "background handler " + name,
    );
  // Tab commands may finish in the content script (snapshot, wait, get count).
  for (const name of Object.keys(CONTENT))
    assert(
      ["document", "internal", "tab"].includes(scopes[name]?.scope),
      "content handler " + name + " is " + scopes[name]?.scope,
    );
});
