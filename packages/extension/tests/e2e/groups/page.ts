/** page: eval, --init-script/removeinitscript, react, webmcp. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {until} from "@extension-tests/e2e/driver";
import {text, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {as, toggle, origin, root, log} = context;
  const extras = as("eval");
  await extras(["open", origin + "/agent?extras"]);
  assert.equal((await extras(["eval", "1 + 1"], false)).code, "eval_disabled");
  await toggle("#allow-eval");
  assert.equal((await extras(["eval", "document.title"])).value, "Fixture");
  assert.equal((await extras(["eval", "await Promise.resolve(6 * 7)"])).value, 42);
  assert.equal((await extras(["eval", "throw new Error('nope')"], false)).code, "eval_error");
  await toggle("#allow-eval");
  assert.equal((await extras(["eval", "1"], false)).code, "eval_disabled");
  await extras(["close"]);
  log("eval runs in the page world only while the human enables it in the popup");

  const page = as("surface");
  await page(["open", origin + "/surface"]);
  await page(["pushstate", "/surface/next"]);
  assert.equal((await page(["get", "url"])).value, origin + "/surface/next");
  assert.equal(await text(page, "#out"), "popstate:/surface/next");
  // The script runs at commit (best effort), so it marks either way.
  const initFile = path.join(root, "init.js");
  await fs.writeFile(
    initFile,
    "const m=()=>document.documentElement.dataset.init='yes';document.documentElement?m():document.addEventListener('readystatechange',m,{once:true})",
  );
  const blocked = as("init-off", "--init-script", initFile);
  assert.equal((await blocked(["open", origin + "/surface"], false)).code, "eval_disabled");
  // The empty task tab was created before registration failed; close ends that session.
  assert.equal((await blocked(["close"])).closed.length, 1);
  await toggle("#allow-eval");
  const flagged = as("init-flag", "--init-script", initFile);
  const opened = await flagged(["open", origin + "/surface"]);
  assert.equal(opened.initScripts.length, 1);
  await until(
    async () => (await flagged(["get", "attr", "html", "data-init"])).value,
    (value) => value === "yes",
  );
  await flagged(["removeinitscript", opened.initScripts[0].added]);
  await flagged(["reload"]);
  assert.equal((await flagged(["get", "attr", "html", "data-init"])).value, null);
  await flagged(["close"]);
  await toggle("#allow-eval");
  log("pushstate SPA navigation; eval-gated --init-script (at commit) and removeinitscript");

  await verifyReact(context);
  await verifyWebMcp(context);
}

/** React 19 (real bundle): tree, inspect, suspense and render recording. */
async function verifyReact(context: Context): Promise<void> {
  const {as, origin, log} = context;
  const rx = as("react");
  await rx(["open", origin + "/react"]);
  await until(
    () => text(rx, "#react-count"),
    (value) => value === "Count 3",
  );
  const tree = (await rx(["react", "tree"])).tree as string;
  for (const pattern of [
    /<App> #\d+/,
    /<Item> #\d+ key="a"/,
    /<Item> #\d+ key="b"/,
    /<Suspense> #\d+/,
  ])
    assert.match(tree, pattern);
  const counterId = /<Counter> #(\d+)/.exec(tree)![1];
  const inspected = await rx(["react", "inspect", counterId]);
  assert.deepEqual(inspected.props, {start: 3});
  assert.equal(inspected.hooks[0], 3);
  const suspense = await rx(["react", "suspense", "--only-dynamic"]);
  assert.equal(suspense.boundaries.length, 1);
  assert.equal(suspense.boundaries[0].showing, "fallback");
  // Its parent component, not the Counter sibling rendered just before it.
  assert.equal(suspense.boundaries[0].owner, "App");
  assert.equal((await rx(["react", "renders", "start"])).needsReload, true);
  await rx(["reload"]);
  await until(
    () => text(rx, "#react-count"),
    (value) => value === "Count 3",
  );
  assert.equal((await rx(["react", "renders", "start"])).recording, true);
  await rx(["click", "#react-count"]);
  await rx(["click", "#react-count"]);
  await until(
    () => text(rx, "#react-count"),
    (value) => value === "Count 5",
  );
  const renders = await rx(["react", "renders", "stop"]);
  const counted = (component: string) =>
    renders.renders.find((row: {component: string}) => row.component === component)?.count ?? 0;
  assert(counted("Counter") >= 2, JSON.stringify(renders));
  assert.equal(counted("Item"), 0, "memo children must not count as re-rendered");
  await rx(["close"]);
  const enabled = as("react-enabled", "--enable", "react-devtools");
  assert.equal((await enabled(["open", origin + "/react"])).initScripts.length, 1);
  await until(
    () => text(enabled, "#react-count"),
    (value) => value === "Count 3",
  );
  assert.equal((await enabled(["react", "renders", "start"])).recording, true);
  await enabled(["react", "renders", "stop"]);
  await enabled(["close"]);
  log("react tree/inspect/suspense/renders on a real React 19 app; --enable react-devtools");
}

/** WebMCP: Firefox has no navigator.modelContext; --enable webmcp provides one. */
async function verifyWebMcp(context: Context): Promise<void> {
  const {as, origin, log} = context;
  assert.equal(
    (
      await as("no-webmcp")(["open", origin + "/webmcp"]).then(() =>
        as("no-webmcp")(["webmcp", "list"], false),
      )
    ).code,
    "webmcp_unavailable",
  );
  await as("no-webmcp")(["close"]);
  const tools = as("webmcp", "--enable", "webmcp");
  await tools(["open", origin + "/webmcp"]);
  await until(
    async () => (await tools(["webmcp", "list"])).tools.length,
    (count) => count === 2,
  );
  const add = (await tools(["webmcp", "list", "add"])).tools[0];
  assert.deepEqual(add.inputSchema.required, ["a", "b"]);
  const sum = await tools(["webmcp", "invoke", "add", '{"a":2,"b":3}']);
  assert.equal(sum.state, "done");
  assert.equal(sum.result.content[0].text, "5");
  assert.equal((await tools(["get", "attr", "body", "data-sum"])).value, "5");
  const detached = await tools(["webmcp", "invoke", "slow", "--detach"]);
  assert.equal(detached.state, "pending");
  const late = await tools(["webmcp", "result", String(detached.id)]);
  assert.equal(late.state, "done");
  assert.equal(late.result.content[0].text, "late");
  const pending = await tools(["webmcp", "invoke", "slow", "--detach"]);
  assert.equal((await tools(["webmcp", "cancel", String(pending.id)])).state, "cancelled");
  assert.equal((await tools(["get", "attr", "body", "data-aborted"])).value, "yes");
  await tools(["close"]);
  log(
    "webmcp list/invoke/result/cancel through a navigator.modelContext provided by --enable webmcp",
  );
}
