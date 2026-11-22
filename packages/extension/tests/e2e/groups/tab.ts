/** tab: borrow-only access, groups/labels, leases, containers, close, reopen, borrow/return. */
import assert from "node:assert/strict";
import {until} from "@extension-tests/e2e/driver";
import {BROWSER, FIND, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {run, ref, profile, origin, driver, log, toggle} = context;
  const existingURL = origin + "/app?existing=start";
  await driver.page(existingURL);
  const browsing = ["--profile", profile.id, "--session", "browse"];
  const initialTabs = await run([...browsing, "tab"]);
  const existing = initialTabs.tabs.find((tab: any) => tab.url === existingURL);
  assert(existing);
  assert.equal(existing.id, "t" + existing.nativeTabId);
  assert(
    !(await run(["session", "list"])).sessions.some((session: any) => session.name === "browse"),
  );
  // A tab the task neither opened nor borrowed is refused, before a session starts.
  for (const args of [
    ["tab", String(existing.nativeTabId)],
    ["tab", "select", existing.id],
    ["--tab", existing.id, "get", "url"],
  ])
    assert.equal((await run([...browsing, ...args], false)).code, "tab_not_owned");
  assert(
    !(await run(["session", "list"])).sessions.some((session: any) => session.name === "browse"),
  );
  // The rest of this group borrows without asking; verifyBorrow turns it off again.
  await toggle("#auto-borrow");
  const borrowed = await run([...browsing, "tab", "borrow", existing.id]);
  assert.equal(borrowed.approval, "automatic");
  assert.equal((await run([...browsing, "--tab", existing.id, "get", "url"])).value, existingURL);
  await run([...browsing, "fill", "#query", "existing tab"]);
  const peer = ["--profile", profile.id, "--session", "existing-peer"];
  await run([...peer, "tab", "borrow", existing.id]);
  const peerSnapshot = await run([...peer, "snapshot", "-i"]);
  const oldSnapshot = await run([...browsing, "snapshot", "-i"]);
  assert.equal(
    (await run([...peer, "get", "value", ref(oldSnapshot, "Query")], false)).code,
    "stale_ref",
  );
  assert((await run([...browsing, "close"])).preserved.includes(existing.nativeTabId));
  assert.equal(
    (await run([...peer, "get", "value", ref(peerSnapshot, "Query")])).value,
    "existing tab",
  );
  assert((await run([...peer, "close"])).preserved.includes(existing.nativeTabId));
  log(
    "existing tabs are listed before session creation, refused until borrowed, then shared; cleanup preserves tabs and peer refs",
  );

  await verifyTaskGroups(context);
  await verifyContainerTabs(context);
  await verifySharing(context);
  await verifyReopen(context);
  await verifyBorrow(context);
}

async function verifyTaskGroups(context: Context): Promise<void> {
  const {as, origin, driver, log} = context;
  // A tab the human moves out of the group stays addressable and survives close.
  const grouped = as("grouped");
  const docsURL = origin + "/agent?docs";
  const docs = await grouped(["tab", "new", docsURL, "--label", "docs"]);
  assert.equal(docs.grouped, true);
  assert.equal(docs.label, "docs");
  const mail = await grouped(["tab", "new", origin + "/agent?mail"]);
  assert.equal(mail.groupId, docs.groupId);
  const listed = (await grouped(["tab", "list", "--filter", "agent?"])).tabs;
  assert(listed.every((tab: any) => tab.inSessionGroup && tab.groupId === docs.groupId));
  assert.equal(
    await driver.chrome<string>(FIND + "return t.group?.label;", [docsURL]),
    "agent · grouped",
  );
  assert.equal((await grouped(["--tab", "docs", "get", "url"])).value, docsURL);
  assert.equal((await grouped(["session"])).selected, mail.nativeTabId);
  await driver.chrome(FIND + "w.gBrowser.moveTabsAfter([t], t.group);", [docsURL]);
  await until(
    () => grouped(["tab", "list", "--filter", "agent?docs"]),
    (value) => value.tabs[0]?.groupId === null && value.tabs[0]?.touched === true,
  );
  assert.equal((await grouped(["--tab", docs.id, "get", "title"])).value, "Fixture");
  assert.equal((await grouped(["--tab", "docs", "fill", "#keys", "ungrouped"])).applied, true);
  const closed = await grouped(["close"]);
  assert.deepEqual(closed.closed, [mail.nativeTabId]);
  assert(closed.preserved.includes(docs.nativeTabId));
  await as("grouped-cleanup")(["tab", "borrow", docs.id]);
  await as("grouped-cleanup")(["tab", "close", docs.id]);
  await as("grouped-cleanup")(["close"]);
  log("task tab group, labels and --tab; human ungrouping keeps ID access and preserves the tab");

  // The human ungroups the whole group (tab group menu → Ungroup tabs).
  const loose = as("ungrouped");
  const first = await loose(["tab", "new", origin + "/agent?loose-a", "--label", "a"]);
  const second = await loose(["tab", "new", origin + "/agent?loose-b"]);
  assert.equal(first.groupId, second.groupId);
  await driver.chrome(FIND + "t.group.ungroupTabs();", [origin + "/agent?loose-a"]);
  await until(
    () => loose(["tab", "list", "--filter", "loose-"]),
    (value) => value.tabs.length === 2 && value.tabs.every((tab: any) => tab.groupId === null),
  );
  assert.equal((await loose(["--tab", first.id, "get", "url"])).value, origin + "/agent?loose-a");
  assert.equal((await loose(["--tab", "a", "get", "title"])).value, "Fixture");
  assert.equal((await loose(["--tab", second.id, "fill", "#keys", "still"])).applied, true);
  assert.equal((await loose(["--tab", second.id, "get", "value", "#keys"])).value, "still");
  const released = await loose(["close"]);
  assert.deepEqual(
    [...released.closed, ...released.preserved].sort((x, y) => x - y),
    [first.nativeTabId, second.nativeTabId].sort((x, y) => x - y),
  );
  log("human ungrouping the whole task group keeps every tab reachable by ID and label");

  // Mutation lease: one session acts per tab; reads stay shared.
  const owner = as("lease-owner"),
    reader = as("lease-reader");
  const leased = await owner(["open", origin + "/agent?lease"]);
  await reader(["tab", "borrow", leased.id]);
  assert.equal((await reader(["fill", "#keys", "x"], false)).code, "tab_locked");
  assert.equal((await reader(["get", "text", "#out"])).value, "idle");
  assert.equal(
    (await reader(["tab", "list"])).tabs.find((t: any) => t.id === leased.id).lockedBy,
    "lease-owner",
  );
  await owner(["close"]);
  assert.equal((await reader(["fill", "#keys", "now mine"])).applied, true);
  await reader(["tab", "close"]);
  await reader(["close"]);
  // Parallel sessions in one profile; one session never runs two commands.
  const slow = as("slow"),
    fast = as("fast");
  await slow(["open", origin + "/agent?slow"]);
  await fast(["open", origin + "/agent?fast"]);
  const started = Date.now();
  const waiting = slow(["--timeout", "5000", "wait", "2500"]);
  // Busy as soon as the host has dispatched the wait.
  await until(
    () => slow(["get", "title"], false),
    (error) => error.code === "session_busy",
  );
  assert.equal((await fast(["get", "title"])).value, "Fixture");
  assert(Date.now() - started < 2000, "other sessions are not serialized behind a slow one");
  await waiting;
  await slow(["close"]);
  await fast(["close"]);
  log("per-tab mutation lease and per-session concurrency within one profile");
}

/** Tabs of two containers this group creates for itself (sessions tab-a/tab-b). */
async function verifyContainerTabs(context: Context): Promise<void> {
  const {run, as, profile, origin, log} = context;
  const ca = (await run(["containers", "create", "AF tab A"])).container.cookieStoreId;
  const cb = (await run(["containers", "create", "AF tab B"])).container.cookieStoreId;
  for (const [name, container, value] of [
    ["tab-a", ca, "alpha"],
    ["tab-b", cb, "beta"],
  ]) {
    const inContainer = (args: string[]) =>
      run(["--profile", profile.id, "--session", name, "--container", container, ...args]);
    await inContainer(["open", origin + "/state"]);
    await inContainer(["fill", "#state-value", value]);
    await inContainer(["click", "#save-state"]);
  }
  const inSession = (name: string, args: string[], success = true) => as(name)(args, success);
  const allContainers = await inSession("container-list", ["tab"]);
  const aTab = allContainers.tabs.find((tab: any) => tab.createdBy === "tab-a"),
    bTab = allContainers.tabs.find((tab: any) => tab.createdBy === "tab-b");
  assert(aTab && bTab);
  const filtered = await inSession("container-list", ["--container", cb, "tab"]);
  assert(filtered.tabs.every((tab: any) => tab.container === cb));
  await inSession("direct-container", ["tab", "borrow", aTab.id]);
  assert.equal((await inSession("direct-container", ["session"])).container, ca);
  assert.equal(
    (await inSession("direct-container", ["get", "text", "#state-output"])).value,
    "alpha",
  );
  assert.equal(
    (await inSession("direct-container", ["tab", "borrow", bTab.id], false)).code,
    "container_mismatch",
  );
  assert.equal(
    (await inSession("wrong-container", ["--container", cb, "tab", "borrow", aTab.id], false)).code,
    "container_mismatch",
  );
  assert(
    !(await run(["session", "list"])).sessions.some(
      (session: any) => session.name === "wrong-container",
    ),
  );
  assert((await inSession("direct-container", ["close"])).preserved.includes(aTab.nativeTabId));
  log(
    "all-container tab discovery, explicit container filtering and first-selection container inference without fallback",
  );
  await as("tab-a")(["close"]);
  await as("tab-b")(["close"]);
}

async function verifySharing(context: Context): Promise<void> {
  const {as, ref, origin, driver, log} = context;
  const inSession = (name: string, args: string[], success = true) => as(name)(args, success);
  const shared = await inSession("create-shared", ["open", origin + "/app?shared=cleanup"]);
  await inSession("shared-peer", ["tab", "borrow", shared.id]);
  const sharedSnapshot = await inSession("shared-peer", ["snapshot", "-i"]);
  assert((await inSession("create-shared", ["close"])).preserved.includes(shared.nativeTabId));
  await inSession("shared-peer", ["fill", ref(sharedSnapshot, "Query"), "still usable"]);
  assert((await inSession("shared-peer", ["close"])).preserved.includes(shared.nativeTabId));
  assert.equal(
    (await inSession("remove-shared", ["tab", "close", shared.id], false)).code,
    "tab_not_owned",
  );
  await inSession("remove-shared", ["tab", "borrow", shared.id]);
  await inSession("remove-shared", ["tab", "close", shared.id]);
  await inSession("remove-shared", ["close"]);
  log("created tabs shared by another session are preserved and peer refs remain valid");

  const task = as("tab");
  const originalHandle = await driver.command("window");
  const deletionWindow = await driver.command("window/new", "POST", {type: "tab"});
  await driver.command("window", "POST", {handle: deletionWindow.handle});
  await driver.page(origin + "/next?explicit=close");
  const deletionTab = (await inSession("direct-delete", ["tab"])).tabs.find(
    (tab: any) => tab.url === origin + "/next?explicit=close",
  );
  assert(deletionTab);
  assert.equal(
    (await inSession("direct-delete", ["tab", "close", deletionTab.id], false)).code,
    "tab_not_owned",
  );
  await inSession("direct-delete", ["tab", "borrow", deletionTab.id]);
  await inSession("direct-delete", ["tab", "close", String(deletionTab.nativeTabId)]);
  await driver.command("window", "POST", {handle: originalHandle});
  assert(
    !(await task(["tab"])).tabs.some((tab: any) => tab.nativeTabId === deletionTab.nativeTabId),
  );
  assert.equal((await inSession("direct-delete", ["tab", deletionTab.id], false)).code, "tab_gone");
  await inSession("direct-delete", ["close"]);
  log("tab close refuses a tab the task does not hold, and closes a borrowed one");
}

/** A human closing and reopening a task tab gives the task the new tab ID. */
async function verifyReopen(context: Context): Promise<void> {
  const {as, origin, driver, log} = context;
  const page = as("reopen");
  const reopenURL = origin + "/agent?reopen";
  const reopened = await page(["tab", "new", reopenURL, "--label", "again"]);
  await driver.chrome(FIND + "w.gBrowser.removeTab(t);", [reopenURL]);
  await until(
    () => page(["tab", "list", "--filter", "reopen"]),
    (value) => value.tabs.length === 0,
  );
  await driver.chrome(
    BROWSER +
      "const {SessionStore}=ChromeUtils.importESModule('moz-src:///browser/components/sessionstore/SessionStore.sys.mjs');SessionStore.undoCloseTab(w,0);",
  );
  const back = await until(
    () => page(["session"]),
    (value) => value.tabs.some((t: any) => t.label === "again"),
  );
  const record = back.tabs.find((t: any) => t.label === "again");
  assert.notEqual(record.nativeTabId, reopened.nativeTabId);
  assert.equal(record.touched, true);
  assert.equal((await page(["--tab", "again", "get", "url"])).value, reopenURL);
  await page(["close"]);
  log("a reopened task tab is rebound to its new ID by its stamped key");
}

async function verifyBorrow(context: Context): Promise<void> {
  const {as, inPopup, origin, driver, log, toggle} = context;
  await toggle("#auto-borrow");
  const traffic = as("traffic");
  const original = await driver.command("window");
  await driver.command("window/new", "POST", {type: "tab"}).then(async ({handle}) => {
    await driver.command("window", "POST", {handle});
    await driver.page(origin + "/next?lend");
    await driver.command("window", "POST", {handle: original});
  });
  const listed = (await traffic(["tab", "list", "--filter", "lend"])).tabs;
  const lent = listed.find((tab: {url: string}) => tab.url.includes("lend"));
  assert(lent);
  const borrower = as("borrower", "--timeout", "1500");
  assert.equal((await borrower(["tab", "borrow", lent.id], false)).code, "borrow_pending");
  await inPopup(async () => {
    const allow = "//button[text()='Allow']";
    await driver.waitFor(allow, "xpath");
    await driver.click(allow, "xpath");
  });
  const approved = await borrower(["tab", "borrow", lent.id]);
  assert.equal(approved.borrowed, true);
  assert.equal(approved.approval, "human");
  assert.match((await borrower(["get", "url"])).value, /lend/);
  assert.equal((await borrower(["tab", "return", lent.id])).closed, false);
  assert((await traffic(["tab", "list", "--filter", "lend"])).tabs.length > 0);
  log("tab borrow waits for popup approval; tab return gives the tab back open");
}
