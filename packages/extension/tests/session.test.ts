import {test, vi} from "vite-plus/test";
import assert from "node:assert/strict";
import {PROTOCOL, commandsRun, type Args, type Rpc} from "@extension/protocol/index";
import {
  canAct,
  containerId,
  holdSession,
  holdTab,
  release,
  resolveSession,
  sessionInfo,
  type Session,
} from "@extension/runtime/session/index";
import {
  acquireLease,
  assignLabel,
  resolveTabTarget,
  selected,
  tabInfo,
  tabListing,
  trackTab,
} from "@extension/runtime/session/tabs";
import {humanNavigation, normalizeUrl} from "@extension/runtime/navigation";
import {hostAllowed} from "@extension/runtime/session/policy";
import {TabBadges, groupTitle} from "@extension/runtime/tab-badges";
import {ContentCommands} from "@extension/runtime/page/commands";
import {ContentBridge} from "@extension/runtime/page/bridge";
import {References} from "@extension/runtime/page/references";
import {errorCode, throwsCode} from "@extension-tests/helpers";

const session = (name: string) =>
  resolveSession(undefined, {session: name}, undefined, undefined, true);
const tab = (id: number, container = "firefox-default") =>
  ({
    id,
    cookieStoreId: container,
    url: "https://example.test/",
    title: "Page",
    windowId: 1,
    active: false,
    discarded: false,
  }) as browser.tabs.Tab;

test("session resolution infers once, rejects explicit mismatches and never adopts a tab implicitly", () => {
  const request = {session: "existing"},
    actual = tab(42, "blue");
  const bound = resolveSession(undefined, request, undefined, actual);
  assert.equal(bound.container, "blue");
  assert.deepEqual(bound.tabs, []);
  assert.equal(resolveSession(bound, request, undefined, tab(43, "red")), bound);
  assert.equal(bound.container, "blue");
  throwsCode(() => resolveSession(bound, request, "red"), "container_mismatch");
  throwsCode(() => resolveSession(undefined, request, "red", actual), "container_mismatch");
  throwsCode(() => resolveSession(undefined, request), "session_not_found");
  assert.equal(session("new").container, "firefox-default");
  assert(!("nonce" in sessionInfo(bound)));
  assert.equal(typeof bound.nonce, "string");
});
test("tab listing reports every tab with stable creation/selection metadata without mutating sessions", () => {
  const first = session("first"),
    second = session("second"),
    actual = tab(42),
    other = tab(43, "blue");
  trackTab(first, actual, true);
  trackTab(second, actual);
  first.selected = second.selected = 42;
  const before = JSON.stringify([first, second]);
  assert.deepEqual(tabListing([actual, other], [first, second], second), {
    tabs: [
      {
        ...tabInfo(actual, second.tabs[0], second),
        selectedBy: ["first", "second"],
        createdBy: "first",
        lockedBy: null,
      },
      {...tabInfo(other, undefined, second), selectedBy: [], createdBy: null, lockedBy: null},
    ],
    selected: "t42",
  });
  assert.equal(JSON.stringify([first, second]), before);
  assert.equal(tabListing([actual], []).selected, undefined);
});
test("human input holds every attached session but only touches that tab", () => {
  const first = session("first"),
    second = session("second"),
    third = session("third");
  const shared = trackTab(first, tab(42)),
    sibling = trackTab(first, tab(43), true);
  const peer = trackTab(second, tab(42));
  trackTab(third, tab(44));
  assert(holdTab([first, second, third], 42, "human_input"));
  assert(first.held && second.held && shared.touched && peer.touched);
  assert.equal(first.holdReason, "human_input");
  assert(!third.held);
  assert.equal(sibling.touched, undefined);
  assert(!holdTab([first, second, third], 99, "human_input"));
});
test("container lookup accepts unique IDs/names and never falls back on API failure or ambiguity", async () => {
  const query = vi.fn(async () => [
    {cookieStoreId: "blue", name: "Work"},
    {cookieStoreId: "red", name: "Work"},
  ]);
  vi.stubGlobal("browser", {contextualIdentities: {query}});
  assert.equal(await containerId(), "firefox-default");
  assert.equal(query.mock.calls.length, 0);
  assert.equal(await containerId("blue"), "blue");
  await assert.rejects(containerId("Work"), errorCode("ambiguous_container"));
  await assert.rejects(containerId("missing"), errorCode("container_not_found"));
  query.mockRejectedValueOnce(new Error("disabled"));
  await assert.rejects(containerId("blue"), errorCode("containers_unavailable"));
});
test("navigation URL normalization keeps the HTTP(S)-only policy", () => {
  assert.equal(normalizeUrl("example.test/path"), "https://example.test/path");
  assert.equal(normalizeUrl("http://example.test/"), "http://example.test/");
  for (const url of [
    "about:config",
    "file:///tmp/example",
    "javascript:alert(1)",
    "http://example.test:bad",
  ])
    throwsCode(() => normalizeUrl(url), "unsupported_url");
});
test("page commands retain frame/document binding and recheck human hold before granting control", async () => {
  const current: Session = session("page"),
    actual = tab(42);
  trackTab(current, actual);
  current.selected = 42;
  let holdDuringPing = false;
  const sendMessage = vi.fn(
    async (
      _id: number,
      message: {type: string; command?: string; args?: Args},
      options?: {frameId?: number},
    ) => {
      if (message.command === "ping" && holdDuringPing) current.held = true;
      return {ok: true, data: {applied: true, frameId: options?.frameId}};
    },
  );
  vi.stubGlobal("browser", {tabs: {get: vi.fn(async () => actual), sendMessage}});
  const refs = new References(),
    ref = refs.add({nonce: current.nonce, tab: 42, frame: 4, documentId: "doc", localRef: "l1"});
  const page = new ContentCommands(new ContentBridge(), refs, (s) => canAct(s, false));
  const rpc = (command: string, args: Args): Rpc => ({
    type: "rpc",
    protocol: PROTOCOL,
    id: "page",
    session: current.name,
    command,
    args,
    timeout: 100,
    deadline: Date.now() + 1000,
  });
  await page.execute(current, rpc("fill", {selector: "@" + ref, text: "value"}), actual);
  const action = sendMessage.mock.calls.find(([, message]) => message.command === "fill")!;
  assert.equal(action[0], 42);
  assert.equal(action[2]?.frameId, 4);
  assert.deepEqual(action[1].args, {
    selector: undefined,
    text: "value",
    timeout: 100,
    localRef: "l1",
    documentId: "doc",
  });
  sendMessage.mockClear();
  holdDuringPing = true;
  await assert.rejects(
    page.execute(current, rpc("fill", {selector: "@" + ref, text: "blocked"}), actual),
    errorCode("human_intervention"),
  );
  assert(
    !sendMessage.mock.calls.some(
      ([, message]) => message.type === "af:grant" || message.command === "fill",
    ),
  );
  holdDuringPing = false;
  sendMessage.mockClear();
  await page.execute(current, rpc("get", {field: "text", selector: "#field"}), actual);
  assert(!sendMessage.mock.calls.some(([, message]) => message.type === "af:grant"));
  actual.cookieStoreId = "other";
  await assert.rejects(selected(current), errorCode("container_mismatch"));
});
test("tabs resolve by native ID or session label, never by position", () => {
  const current = session("labels");
  const docs = trackTab(current, tab(42)),
    mail = trackTab(current, tab(7));
  assignLabel(current, docs, "docs");
  assert.equal(resolveTabTarget(current, "docs"), 42);
  assert.equal(resolveTabTarget(current, "t7"), 7);
  throwsCode(() => resolveTabTarget(current, "7"), "invalid_arguments");
  throwsCode(() => assignLabel(current, mail, "docs"), "label_in_use");
  throwsCode(() => resolveTabTarget(current, "missing"), "tab_not_found");
  throwsCode(() => resolveTabTarget(undefined, "docs"), "tab_not_found");
});
test("one session holds a tab mutation lease while reads stay shared", () => {
  const first = session("first"),
    second = session("second");
  trackTab(first, tab(42));
  trackTab(second, tab(42));
  acquireLease([first, second], first, 42);
  acquireLease([first, second], first, 42);
  throwsCode(() => acquireLease([first, second], second, 42), "tab_locked");
  const [listed] = tabListing([tab(42)], [first, second]).tabs as {lockedBy: string | null}[];
  assert.equal(listed.lockedBy, "first");
  // Once the holder session is gone, another session may act.
  acquireLease([second], second, 42);
});
test("allowed-domains is fixed per session and matches hosts exactly or by subdomain", () => {
  const request = {session: "policy", allowedDomains: ["a.test", "*.b.test"]};
  const bound = resolveSession(undefined, request, undefined, undefined, true);
  assert.deepEqual(bound.allowedDomains, ["a.test", "*.b.test"]);
  assert.equal(resolveSession(bound, {...request, allowedDomains: ["*.b.test", "a.test"]}), bound);
  assert.equal(resolveSession(bound, {session: "policy"}), bound);
  throwsCode(
    () => resolveSession(bound, {...request, allowedDomains: ["evil.test"]}),
    "policy_mismatch",
  );
  throwsCode(
    () => resolveSession(undefined, {...request, allowedDomains: ["https://a.test"]}),
    "invalid_arguments",
  );
  for (const url of [
    "https://a.test/x",
    "wss://b.test/",
    "https://deep.sub.b.test/",
    "about:blank",
  ])
    assert(hostAllowed(bound.allowedDomains, url), url);
  for (const url of ["https://sub.a.test/", "https://b.test.evil/", "data:text/html,x", "nonsense"])
    assert(!hostAllowed(bound.allowedDomains, url), url);
  assert(hostAllowed(undefined, "https://anything.test/"));
});
test("help requests hold until a human hands back; human holds keep their reason", () => {
  const current = session("help");
  trackTab(current, tab(42));
  current.held = true;
  current.holdReason = "help_requested";
  throwsCode(() => canAct(current, false), "help_pending");
  holdTab([current], 42, "human_input");
  assert.equal(current.holdReason, "help_requested");
  release(current);
  canAct(current, false);
  holdTab([current], 42, "human_navigation");
  throwsCode(() => canAct(current, false), "human_intervention");
  assert.equal(groupTitle(current), "agent · help · held");
  // A restart keeps its "run tab list" reason over later human input.
  release(current);
  holdSession(current, "browser_restart");
  holdTab([current], 42, "human_input");
  assert.equal(current.holdReason, "browser_restart");
});
test("a created tab moved out of the session group by a human stays addressable and is kept", () => {
  const current = session("grouped");
  const created = trackTab(current, tab(42), true),
    existing = trackTab(current, tab(43));
  current.groupId = 5;
  const tabs = new TabBadges(() => {});
  assert(!tabs.onGroupChanged([current], 42, 5));
  assert(tabs.onGroupChanged([current], 42, -1));
  assert(created.touched && !existing.touched);
  assert.equal(resolveTabTarget(current, "t42"), 42);
  assert(tabs.onGroupRemoved([current], 5));
  assert.equal(current.groupId, undefined);
});
test("new task tabs join one session group in the group window", async () => {
  const current = session("grouping");
  const created: object[] = [],
    grouped: object[] = [],
    updated: object[] = [];
  let nextId = 100;
  vi.stubGlobal("browser", {
    tabs: {
      create: vi.fn(async (options: object) => {
        created.push(options);
        return {...tab(nextId++), windowId: 9};
      }),
      group: vi.fn(async (options: {groupId?: number}) => {
        grouped.push(options);
        return options.groupId ?? 5;
      }),
    },
    tabGroups: {
      get: vi.fn(async () => ({id: 5, windowId: 9})),
      update: vi.fn(async (id: number, options: object) => updated.push({id, ...options})),
    },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    },
  });
  const tabs = new TabBadges(() => {});
  assert.equal((await tabs.openTab(current)).grouped, true);
  assert.equal(current.groupId, 5);
  assert.equal((await tabs.openTab(current)).grouped, true);
  assert.deepEqual(grouped, [
    {tabIds: [100], createProperties: {windowId: 9}},
    {tabIds: [101], groupId: 5},
  ]);
  assert.deepEqual(created[1], {
    url: "about:blank",
    active: false,
    cookieStoreId: "firefox-default",
    windowId: 9,
  });
  assert.deepEqual(updated[0], {id: 5, title: "agent · grouping", color: "cyan", collapsed: false});
});
test("only address-bar, bookmark or idle reload/history navigations count as human", () => {
  const now = 1000;
  const human = (transitionType: string, transitionQualifiers: string[] = [], agent = 0, act = 0) =>
    humanNavigation({transitionType, transitionQualifiers}, now, agent, act);
  assert(human("typed"));
  assert(human("link", ["from_address_bar"]));
  assert(human("auto_bookmark"));
  assert(human("reload"));
  assert(human("link", ["forward_back"]));
  assert(!human("link"));
  assert(!human("form_submit"));
  assert(!human("link", ["client_redirect"]));
  assert(!human("typed", [], now + 1), "the agent's own open/back/reload");
  assert(!human("reload", [], 0, now + 1), "page script reload right after an agent action");
  assert(human("typed", [], 0, now + 1), "typed URLs are human even during agent activity");
});

test("find is checked as the command its action runs, and runs no other", () => {
  assert.deepEqual(commandsRun("find", {action: "click"}), ["find", "click"]);
  assert.deepEqual(commandsRun("find", {action: "text"}), ["find", "get"]);
  assert.deepEqual(commandsRun("find", {action: "count"}), ["find"]);
  assert.deepEqual(commandsRun("click", {action: "fill"}), ["click"]);
  for (const action of ["auth.fill", "upload.commit", "toString", undefined])
    throwsCode(() => commandsRun("find", {action}), "invalid_arguments");
});

test("a borrow decision applies only to the request the human saw", async () => {
  const tabs: Record<number, browser.tabs.Tab> = {};
  // Any other browser API call is accepted.
  const anything: unknown = new Proxy(function () {}, {
    get: (_target, key) => (key === "then" ? undefined : anything),
    apply: () => anything,
  });
  vi.stubGlobal(
    "browser",
    new Proxy(
      {
        tabs: new Proxy(
          {get: async (id: number) => tabs[id]},
          {get: (t, k) => (t as never)[k] ?? anything},
        ),
      },
      {
        get: (target, key) => (target as never)[key] ?? anything,
      },
    ),
  );
  vi.stubGlobal("document", anything);
  const {REGISTRY} = await import("@extension/commands/index");
  const {sessions} = await import("@extension/runtime/state");
  const {resolveSession} = await import("@extension/runtime/session/index");
  const {recordOf} = await import("@extension/runtime/session/tabs");
  const session = resolveSession(undefined, {session: "borrower"}, undefined, undefined, true);
  sessions.set("borrower", session);
  for (const [id, url] of [
    [101, "https://a.test/"],
    [202, "https://b.test/"],
  ] as const)
    tabs[id] = {id, url, title: url, cookieStoreId: session.container} as browser.tabs.Tab;
  const rpc = {deadline: Date.now() + 5000, timeout: 5000, args: {}} as never;
  const borrow = (target: browser.tabs.Tab) =>
    Promise.resolve(
      REGISTRY["tab.borrow"]!.session!({session, target, rpc, args: {}} as never),
    ).then(
      () => "borrowed",
      (error) => (error as {code: string}).code,
    );
  const first = borrow(tabs[101]);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const second = borrow(tabs[202]);
  await new Promise((resolve) => setTimeout(resolve, 250));
  // The popup now shows the second request; the human allows it.
  assert.equal(session.borrow?.tabId, 202);
  session.borrow!.decision = true;
  assert.deepEqual(await Promise.all([first, second]), ["borrow_pending", "borrowed"]);
  assert(!recordOf(session, 101) && recordOf(session, 202));
  sessions.delete("borrower");
});
