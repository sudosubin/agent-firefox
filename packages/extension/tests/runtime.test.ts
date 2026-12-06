import {test, vi} from "vite-plus/test";
import assert from "node:assert/strict";
import {resolveSession} from "@extension/runtime/session/index";
import {trackTab} from "@extension/runtime/session/tabs";
import {
  addRoute,
  extraHeaders,
  globMatches,
  needsShaping,
  removeRoute,
  resourceTypes,
  verdict,
} from "@extension/runtime/network/traffic";
import {Pairing, digest} from "@extension/runtime/pairing";
import {ClosedTabs, restore} from "@extension/runtime/session/keys";
import {rewriteQuery} from "@extension/content/media-query";
import {throwsCode} from "@extension-tests/helpers";

const session = (name: string, allowedDomains?: string[]) =>
  resolveSession(undefined, {session: name, allowedDomains}, undefined, undefined, true);
const tab = (id: number) => ({id, cookieStoreId: "firefox-default"}) as browser.tabs.Tab;

test("request shaping applies policy, offline and routes only to unheld task tabs", () => {
  const policy = session("policy", ["a.test"]),
    routed = session("routed");
  trackTab(policy, tab(1));
  trackTab(routed, tab(2));
  assert.deepEqual(verdict([policy], 1, "https://b.test/x"), {kind: "cancel", reason: "policy"});
  assert.deepEqual(verdict([policy], 1, "https://a.test/x"), {kind: "pass"});
  assert.deepEqual(verdict([policy], 9, "https://b.test/x"), {kind: "pass"});
  policy.held = true;
  assert.deepEqual(verdict([policy], 1, "https://b.test/x"), {kind: "pass"});
  addRoute(routed, {
    url: "*/api/*",
    action: "fulfill",
    body: "{}",
  });
  addRoute(routed, {url: "*.png", action: "abort"});
  // --resource-type: a script-only route ignores XHR to the same URL.
  addRoute(routed, {url: "*/only-script", action: "abort", types: resourceTypes(["script"])});
  assert.deepEqual(verdict([routed], 2, "https://a.test/only-script", "xmlhttprequest"), {
    kind: "pass",
  });
  assert.equal(verdict([routed], 2, "https://a.test/only-script", "script").kind, "cancel");
  assert.deepEqual(resourceTypes(["xhr", "fetch", "document"]), ["xmlhttprequest", "main_frame"]);
  assert.throws(() => resourceTypes(["bogus"]), /resource-type/);
  assert.equal(verdict([routed], 2, "https://a.test/api/x").kind, "fulfill");
  assert.deepEqual(verdict([routed], 2, "https://a.test/i.png"), {kind: "cancel", reason: "route"});
  routed.offline = true;
  assert.deepEqual(verdict([routed], 2, "https://a.test/api/x"), {
    kind: "cancel",
    reason: "offline",
  });
  assert.equal(removeRoute(routed), 3);
  assert(globMatches("https://*.test/*", "https://a.test/x"));
  assert(!globMatches("https://a.test/", "https://a.test/x"));
  routed.headers = {"X-Agent": "1"};
  assert.deepEqual(extraHeaders([routed], 2), {"X-Agent": "1"});
  assert.equal(extraHeaders([routed], 1), undefined);
  assert.deepEqual(needsShaping([routed]), {requests: true, headers: true});
  for (let n = 0; n < 32; n++) addRoute(routed, {url: "x" + n, action: "abort"});
  throwsCode(() => addRoute(routed, {url: "x99", action: "abort"}), "route_limit");
});
test("pairing admits only approved token hashes and never stores tokens", async () => {
  const saved: unknown[] = [];
  const pairing = new Pairing(async (state) => {
    saved.push(state);
  });
  const token = "ab".repeat(32);
  assert(await pairing.allows(undefined));
  await pairing.setRequired(true);
  assert(!(await pairing.allows(token)));
  await pairing.request(token, "CLI", "123-456");
  assert.equal((await pairing.status(token)).state, "pending");
  const [pending] = pairing.view().pending as {id: string; code: string}[];
  assert.equal(pending.code, "123-456");
  assert(await pairing.decide(pending.id, true));
  assert.equal((await pairing.status(token)).state, "approved");
  assert(await pairing.allows(token));
  assert(!(await pairing.allows("cd".repeat(32))));
  assert(!JSON.stringify(saved).includes(token));
  assert(JSON.stringify(saved).includes(await digest(token)));
  assert(await pairing.revoke({token}));
  assert(!(await pairing.allows(token)));
  await assert.rejects(pairing.request("short", "CLI", "123-456"));
});
test("restart remapping rebinds tabs by stamped key and reports moved sessions", async () => {
  const current = session("restart");
  const kept = trackTab(current, tab(5)),
    lost = trackTab(current, tab(6));
  current.selected = 5;
  const values = new Map<number, string>([[42, kept.key!]]);
  vi.stubGlobal("browser", {
    tabs: {query: vi.fn(async () => [{id: 42}, {id: 43}])},
    sessions: {getTabValue: vi.fn(async (id: number) => values.get(id))},
  });
  assert.deepEqual(await restore([current]), [current]);
  assert.deepEqual(
    current.tabs.map((record) => [record.nativeTabId, record.id]),
    [[42, "t42"]],
  );
  assert.equal(current.selected, 42);
  assert(!current.tabs.includes(lost));
  const closed = new ClosedTabs();
  closed.remember(current, current.tabs[0]);
  current.tabs = [];
  values.set(77, kept.key!);
  const sessions = new Map([[current.name, current]]);
  assert.equal(await closed.reopened(77, sessions), current);
  assert.equal(current.tabs[0].nativeTabId, 77);
  assert.equal(current.tabs[0].touched, true);
  assert.equal(await closed.reopened(77, sessions), undefined);
});
test("media query rewriting forces emulated reduced motion only", () => {
  const rm = {"prefers-reduced-motion": "reduce"};
  assert.equal(rewriteQuery("(prefers-reduced-motion: reduce)", rm), "(min-width: 0px)");
  assert.equal(rewriteQuery("(prefers-reduced-motion:no-preference)", rm), "(max-width: 0px)");
  assert.equal(rewriteQuery("not (prefers-reduced-motion)", rm), "not (min-width: 0px)");
  assert.equal(
    rewriteQuery("screen and (prefers-reduced-motion: reduce) and (min-width: 600px)", rm),
    "screen and (min-width: 0px) and (min-width: 600px)",
  );
  assert.equal(rewriteQuery("(prefers-color-scheme: dark)", rm), "(prefers-color-scheme: dark)");
  assert.equal(rewriteQuery("print", {}), "print");
});
