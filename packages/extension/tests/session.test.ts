import {test, vi} from "vite-plus/test";
import assert from "node:assert/strict";
import {PROTOCOL, type Args, type Rpc} from "@extension/protocol/index";
import {
  acquireLease,
  assignLabel,
  resolveTabTarget,
  selected,
  tabInfo,
  tabListing,
  trackTab,
} from "@extension/runtime/session-tabs";
import {humanNavigation, normalizeUrl} from "@extension/runtime/navigation";
import {hostAllowed} from "@extension/runtime/policy";
import {TabBadges, groupTitle} from "@extension/runtime/tab-badges";
import {parseChord} from "@extension/content/dom-keys";
import {ContentCommands} from "@extension/runtime/content-commands";
import {ContentBridge} from "@extension/runtime/content-bridge";
import {References} from "@extension/runtime/references";
import {errorCode, throwsCode} from "@extension-tests/helpers";

const session = (name: string) => resolveSession(undefined, {command: "open", session: name});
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
test("tabs resolve by native ID or session label, never by position", () => {
  const current = session("labels");
  const docs = trackTab(current, tab(42)),
    mail = trackTab(current, tab(7));
  assignLabel(current, docs, "docs");
  assert.equal(resolveTabTarget(current, "docs"), 42);
  assert.equal(resolveTabTarget(current, "t7"), 7);
  assert.equal(resolveTabTarget(current, "7"), 7);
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
  const request = {command: "open", session: "policy", allowedDomains: ["a.test", "*.b.test"]};
  const bound = resolveSession(undefined, request);
  assert.deepEqual(bound.allowedDomains, ["a.test", "*.b.test"]);
  assert.equal(resolveSession(bound, {...request, allowedDomains: ["*.b.test", "a.test"]}), bound);
  assert.equal(resolveSession(bound, {command: "get", session: "policy"}), bound);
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
test("key chords parse modifiers, aliases and single characters, rejecting unknown keys", () => {
  assert.deepEqual(parseChord("Control+Shift+a"), {
    key: "a",
    code: "KeyA",
    keyCode: 65,
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
    printable: false,
  });
  assert.equal(parseChord("Esc").key, "Escape");
  assert.equal(parseChord("Space").code, "Space");
  assert.equal(parseChord("Control++").key, "+");
  assert.equal(parseChord("F12").keyCode, 123);
  assert(parseChord("한").printable);
  assert(parseChord("👍🏽").printable);
  assert(!parseChord("Meta+v").printable);
  throwsCode(() => parseChord("NotAKey"), "unsupported_key");
  throwsCode(() => parseChord("Hyper+a"), "unsupported_key");
});
