/** session: human holds and hand-back, --allowed-domains, and close --all (run last). */
import assert from "node:assert/strict";
import {AGENT_ACTIVITY_MS} from "@extension/runtime/attribution";
import {pause, until} from "@extension-tests/e2e/driver";
import {assertBlocked, FIND, transfers, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {as, inPopup, origin, driver, log} = context;
  // Human navigation in a task tab holds the task.
  const nav = as("navhold");
  const navURL = origin + "/agent?nav";
  await nav(["open", navURL]);
  await nav(["fill", "#keys", "before"]);
  // Wait out the agent activity window so the reload below counts as human.
  await pause(AGENT_ACTIVITY_MS + 500);
  await driver.chrome(FIND + "w.gBrowser.reloadTab(t);", [navURL]);
  await until(
    () => nav(["session"]),
    (value) => value.held === true,
  );
  assert.equal((await nav(["session"])).holdReason, "human_navigation");
  assert.equal((await nav(["fill", "#keys", "blocked"], false)).code, "human_intervention");
  await nav(["resume"]);
  await nav(["reload"]);
  assert.equal((await nav(["session"])).held, false, "the agent's own reload is not human");
  await nav(["close"]);
  log("human reload/back in a task tab holds the session; agent navigation does not");

  // --allowed-domains blocks other hosts for the session and is fixed at start.
  const policy = ["--allowed-domains", "127.0.0.1"];
  const scoped = as("policy", ...policy);
  await scoped(["open", origin + "/app"]);
  const foreign = origin.replace("127.0.0.1", "localhost");
  assert.equal((await scoped(["open", foreign + "/next"], false)).code, "domain_not_allowed");
  assert.equal((await scoped(["tab", "new", foreign + "/next"], false)).code, "domain_not_allowed");
  await until(
    () => scoped(["network", "requests", "--filter", "localhost"]),
    (value) => value.requests.some((entry: any) => entry.state === "failed"),
  );
  assert.equal(
    (await as("policy", "--allowed-domains", "localhost")(["get", "title"], false)).code,
    "policy_mismatch",
  );
  await as("policy")(["close"]);
  log("session --allowed-domains refuses navigation and cancels foreign requests");

  // request-help holds until the human hands back in the popup.
  const helper = as("helper");
  await helper(["open", origin + "/agent?help"]);
  const help = await helper(["request-help", "Please solve the CAPTCHA"]);
  assert.equal(help.status, "pending");
  assert.equal((await helper(["fill", "#keys", "x"], false)).code, "help_pending");
  assert.equal((await helper(["resume"], false)).code, "help_pending");
  assert.equal(
    (await helper(["--timeout", "300", "wait", "--handback"], false)).code,
    "wait_timeout",
  );
  await inPopup(async () => {
    await driver.waitFor("#attention .help .handback");
    await driver.click("#attention .help .handback");
  });
  assert.equal((await helper(["wait", "--handback"])).satisfied, true);
  await helper(["fill", "#keys", "after help"]);
  await helper(["close"]);
  log("request-help holds the task until a human hands it back from the popup");

  await verifyLooking(context);
  await verifyDirectHold(context);
  await verifyHandBack(context);
}

/** Scrolling, reading and clicking page background leave the task running; editing holds it. */
async function verifyLooking(context: Context): Promise<void> {
  const {as, origin, driver, log} = context;
  const look = as("look");
  const url = origin + "/agent?look";
  await look(["open", url]);
  for (const handle of await driver.command("window/handles")) {
    await driver.command("window", "POST", {handle});
    if ((await driver.command("url")) === url) break;
  }
  const press = (...keys: string[]) =>
    driver.command("actions", "POST", {
      actions: [
        {
          type: "key",
          id: "keyboard",
          actions: keys.flatMap((value) => [
            {type: "keyDown", value},
            {type: "keyUp", value},
          ]),
        },
      ],
    });
  const quiet = async (why: string) => {
    // Input reaches the background asynchronously; give a wrong hold time to show up.
    await pause(700);
    assert.equal((await look(["session"])).held, false, why);
  };
  // PageDown, ArrowDown, End, Space, Home on the page body, then Shift and Tab.
  await press("\uE00F", "\uE015", "\uE010", " ", "\uE011", "\uE008", "\uE004");
  await quiet("scroll and focus keys are not a takeover");
  await driver.click("h1");
  await quiet("clicking page background is not a takeover");
  await look(["fill", "#keys", "still running"]);
  // Control: a typed character on the page is human input (also proves the keys above arrived).
  await driver.click("#out");
  await press("x");
  await until(
    () => look(["session"]),
    (value) => value.held === true,
  );
  assert.equal((await look(["session"])).holdReason, "human_input");
  await look(["resume"]);
  await driver.click("#keys");
  await until(
    () => look(["fill", "#keys", "bad"], false),
    (value) => value.code === "human_intervention",
  );
  await look(["resume"]);
  await look(["close"]);
  log("scrolling, reading and clicking page background keep the task; typing and controls hold it");
}

async function verifyDirectHold(context: Context): Promise<void> {
  const {as, origin, driver, log, toggle} = context;
  const inSession = (name: string, args: string[], success = true) => as(name)(args, success);
  await driver.page(origin + "/state");
  const all = await as("core")(["tab"]);
  const userTab = all.tabs.find(
    (tab: any) => tab.createdBy === null && tab.url === origin + "/state",
  );
  assert(userTab);
  await toggle("#auto-borrow");
  await inSession("direct-user", ["tab", "borrow", userTab.id]);
  await inSession("direct-user-peer", ["tab", "borrow", String(userTab.nativeTabId)]);
  await toggle("#auto-borrow");
  await driver.click("#state-value");
  for (const name of ["direct-user", "direct-user-peer"]) {
    await until(
      () => inSession(name, ["fill", "#state-value", "bad"], false),
      (value) => value.code === "human_intervention",
    );
  }
  await inSession("direct-user", ["resume"]);
  await inSession("direct-user", ["fill", "#state-value", "handed back"]);
  assert.equal(
    (await inSession("direct-user-peer", ["fill", "#state-value", "bad"], false)).code,
    "human_intervention",
  );
  for (const name of ["direct-user", "direct-user-peer"])
    assert((await inSession(name, ["close"])).preserved.includes(userTab.nativeTabId));
  log(
    "a borrowed tab has no exclusive owner; human input holds every borrowing session and cleanup preserves the tab",
  );
}

async function verifyHandBack(context: Context): Promise<void> {
  const {as, origin, driver, log} = context;
  const task = as("core");
  const humanURL = origin + "/app?human=core";
  await task(["open", humanURL]);
  const original = await driver.command("window");
  const handles = await driver.command("window/handles");
  for (const handle of handles) {
    await driver.command("window", "POST", {handle});
    if ((await driver.command("url")) === humanURL) break;
  }
  const {stageUpload, wireError} = transfers(context, "core");
  const humanStage = await stageUpload("held.txt");
  await driver.click("#query");
  await until(
    () => task(["click", "#submit"], false),
    (value) => value.code === "human_intervention",
  );
  await assertBlocked(context, task, "human_intervention");
  assert.equal((await task(["find", "label", "Query", "count"])).value, 1);
  const guardedBatch = await task(
    [
      "batch",
      JSON.stringify([
        ["get", "title"],
        ["fill", "#query", "bad"],
      ]),
    ],
    false,
  );
  assert.equal(guardedBatch.code, "batch_failed");
  assert.equal(guardedBatch.details.completed, 1);
  await wireError("upload.commit", {token: humanStage}, ["stale_transfer", "human_intervention"]);
  await task(["resume"]);
  await task(["snapshot"]);
  await task(["fill", "#query", "after hand-back"]);
  await wireError("upload.commit", {token: humanStage});
  assert((await task(["close"])).preserved.length > 0);
  await driver.command("window", "POST", {handle: original});
  log(
    "trusted human interaction revokes task control, explicit hand-back, touched tab preservation",
  );
}

/** Destructive: ends every session, so the runner calls it after everything else. */
export async function finish(context: Context): Promise<void> {
  const {as, origin, log} = context;
  // Sessions of other groups may not exist in a filtered run; make sure they do.
  await as("surface")(["open", origin + "/surface"]);
  await as("traffic")(["open", origin + "/agent"]);
  const closed = await as("surface")(["close", "--all"]);
  assert("surface" in closed.sessions && "traffic" in closed.sessions);
  log("close --all ends every task session in the profile");
}
