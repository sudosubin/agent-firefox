import {until} from "@extension-tests/e2e/driver";
import {BROWSER, FIND, type Context} from "@extension-tests/e2e/context";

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

