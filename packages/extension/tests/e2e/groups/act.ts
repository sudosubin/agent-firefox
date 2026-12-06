/** act: element actions, keyboard, mouse/tap/swipe and clipboard. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {until} from "@extension-tests/e2e/driver";
import {openParity, text, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {as, ref, origin, root, log} = context;
  const task = as("act");
  await task(["open", origin + "/app"]);
  const snapshot = await task(["snapshot", "-i"]);
  await fs.writeFile(path.join(root, "initial-snapshot.json"), JSON.stringify(snapshot, null, 2));
  await fs.writeFile(
    path.join(root, "initial-dom.html"),
    (await task(["get", "html", "body"])).value,
  );
  assert.match(snapshot.snapshot, /Query/);
  assert.match(snapshot.snapshot, /Frame value/);
  assert.match(snapshot.snapshot, /Closed shadow value/);
  assert.match(snapshot.snapshot, /Slotted action/);
  assert.match(snapshot.snapshot, /Contents action/);
  assert.equal(snapshot.coverage.complete, true);
  assert.match((await task(["snapshot", "-s", "body"])).snapshot, /Long page/);
  assert.equal((await task(["get", "count", ".duplicate"])).value, 2);
  assert.equal((await task(["is", "enabled", "#disabled"])).value, false);
  assert.equal((await task(["is", "visible", "#query"])).value, true);
  await task(["fill", ref(snapshot, "Query"), "hello"]);
  await task(["type", "#query", " world"]);
  assert.equal((await task(["get", "value", "#query"])).value, "hello world");
  assert.equal((await task(["get", "attr", "body", "data-last-input-trusted"])).value, "true");
  await task(["click", ref(snapshot, "Submit query")]);
  await task(["wait", "--text", "Submitted: hello world"]);
  await task(["fill", "#query", "--", "--json"]);
  assert.equal((await task(["get", "value", "#query"])).value, "--json");
  await task(["press", "Enter", "--selector", "#query"]);
  assert.equal((await task(["get", "text", "#result"])).value, "Submitted: --json");
  await task(["check", "#agree"]);
  assert.equal((await task(["is", "checked", "#agree"])).value, true);
  await task(["uncheck", "#agree"]);
  await task(["select", "#color", "Blue"]);
  assert.equal((await task(["get", "value", "#color"])).value, "b");
  await task(["focus", "#query"]);
  await task(["press", "Control+a"]);
  await task(["press", "Tab"]);
  await task(["wait", "#delayed"]);
  await task(["wait", "#absent", "--state", "detached"]);
  assert.equal((await task(["wait", "#absent", "--timeout", "200"], false)).code, "wait_timeout");
  log("snapshot/ref, CSS, fill/type, literal flags, click, limited press, select/check, waits");

  await task(["fill", ref(snapshot, "Frame value"), "iframe"]);
  assert.equal((await task(["get", "value", ref(snapshot, "Frame value")])).value, "iframe");
  await task(["click", ref(snapshot, "Frame action")]);
  await task(["fill", ref(snapshot, "Closed shadow value"), "shadow"]);
  assert.equal(
    (await task(["get", "value", ref(snapshot, "Closed shadow value")])).value,
    "shadow",
  );
  log("cross-origin iframe refs and Firefox closed Shadow DOM refs");

  for (const [args, code] of [
    [["click", ".duplicate"], "ambiguous_target"],
    [["fill", "#disabled", "bad"], "target_disabled"],
    [["fill", "#readonly", "bad"], "target_readonly"],
    [["click", "#covered"], "target_covered"],
    [["get", "value", "#password"], "sensitive_value"],
    [["press", "NotAKey"], "unsupported_key"],
  ] as [string[], string][])
    assert.equal((await task(args, false)).code, code);
  const replaced = ref(snapshot, "Replace me");
  await task(["click", replaced]);
  assert.equal((await task(["click", replaced], false)).code, "stale_ref");
  const shot = await task(["screenshot", path.join(root, "viewport.png")]);
  const full = await task(["screenshot", "--full", path.join(root, "full.png")]);
  assert(full.height > shot.height);
  assert(full.bytes > 1000);
  assert.equal(
    (await task(["screenshot", path.join(root, "full.png")], false)).code,
    "output_exists",
  );
  await task(["scroll", "down", "300"]);
  await task(["scrollintoview", "#query"]);
  context.report.screenshot = {viewport: shot, full};
  log("action safety errors, removed refs, viewport/full-page PNG and output protection");

  await verifyParityEditing(context);
  await verifyInput(context);
  await verifySurfaceInput(context);
}

async function verifyParityEditing(context: Context): Promise<void> {
  const {task} = await openParity(context, "parity-edit");
  await task(["click", "#select-input"]);
  await task(["type", "#edit", "XY"]);
  assert.equal((await task(["get", "value", "#edit"])).value, "abXYef");
  assert.equal((await task(["get", "attr", "body", "data-caret"])).value, "4");
  assert.equal((await task(["get", "attr", "body", "data-input-trusted"])).value, "true");
  await task(["click", "#select-rich"]);
  await task(["type", "#rich", "X"]);
  assert.match(
    (await task(["get", "html", "#rich"])).value,
    /<strong id="strong">aXc<\/strong><em>def<\/em>/,
  );
  await task(["fill", "#rich", "new"]);
  await task(["type", "#rich", " value"]);
  assert.equal((await task(["get", "text", "#rich"])).value, "new value");
  assert.equal((await task(["type", "#cancel", "bad"], false)).code, "page_cancelled");
  assert.equal((await task(["get", "value", "#cancel"])).value, "original");
  const reverted = await task(["fill", "#revert", "bad"], false);
  assert.equal(reverted.code, "edit_not_applied");
  assert.equal(reverted.effect_state, "unknown");
  assert.equal((await task(["get", "attr", "body", "data-reverted"])).value, "1");
  assert.equal((await task(["fill", "#replace-edit", "bad"], false)).code, "edit_not_applied");
  assert.equal((await task(["get", "value", "#replace-edit"])).value, "replacement");
  assert.equal((await task(["type", "#move-edit", "bad"], false)).code, "edit_not_applied");
  assert.equal((await task(["get", "value", "#move-edit"])).value, "abcdef");
  await task(["close"]);
  context.log(
    "parity: caret replacement, rich-DOM-preserving type, fill caret, cancelled/reverted/replaced editing without replay",
  );
}

/** Input, console/errors and non-blocking dialogs. */
async function verifyInput(context: Context): Promise<void> {
  const {as, ref, origin, log} = context;
  const page = as("features");
  await page(["open", origin + "/agent?features"]);
  await page(["dblclick", "#dbl"]);
  assert.equal((await page(["get", "text", "#out"])).value, "dbl");
  await page(["hover", "#hover"]);
  assert.equal((await page(["get", "text", "#out"])).value, "hover");
  const snapshot = await page(["snapshot"]);
  assert.equal((await page(["drag", ref(snapshot, "Drag A"), "#drop"])).method, "html5");
  assert.equal((await page(["get", "text", "#out"])).value, "dropped:A");
  await page(["fill", "#keys", "abc"]);
  await page(["press", "Backspace", "-s", "#keys"]);
  await page(["press", "Z", "-s", "#keys"]);
  await page(["press", "ArrowLeft", "-s", "#keys"]);
  await page(["focus", "#keys"]);
  await page(["keyboard", "type", "한1"]);
  assert.equal((await page(["get", "value", "#keys"])).value, "ab한1Z");
  assert.equal((await page(["get", "attr", "body", "data-last-key"])).value, "1");
  // Typed text is literal, and Backspace removes a whole emoji.
  await page(["keyboard", "type", "+👍🏽"]);
  await page(["press", "Backspace"]);
  assert.equal((await page(["get", "value", "#keys"])).value, "ab한1+Z");
  await page(["press", "ArrowDown", "-s", "#choice"]);
  assert.equal((await page(["get", "value", "#choice"])).value, "two");
  assert.equal((await page(["press", "NotAKey"], false)).code, "unsupported_key");
  await page(["click", "#log"]);
  const logs = await until(
    () => page(["console"]),
    (value) => value.entries.some((entry: any) => entry.text === 'clicked {"n":1}'),
  );
  assert.equal(logs.hooked, true);
  await until(
    () => page(["errors"]),
    (value) => value.entries.some((entry: any) => /boom/.test(entry.message)),
  );
  await page(["click", "#confirm"]);
  assert.equal((await page(["get", "text", "#out"])).value, "cancelled");
  await page(["dialog", "accept"]);
  await page(["click", "#confirm"]);
  assert.equal((await page(["get", "text", "#out"])).value, "confirmed");
  await page(["dialog", "accept", "Kim"]);
  await page(["click", "#prompt"]);
  assert.equal((await page(["get", "text", "#out"])).value, "Kim");
  const dialogs = (await page(["dialog"])).dialogs;
  assert.deepEqual(
    dialogs.map((d: any) => [d.type, d.answer, d.policy]),
    [
      ["confirm", "dismissed", "default-dismiss"],
      ["confirm", "accepted", "explicit"],
      ["prompt", "accepted", "explicit"],
    ],
  );
  const bounded = await as("features", "--content-boundaries", "--max-output", "40")(["snapshot"]);
  assert.match(bounded.snapshot, /^<<<AGENT_FIREFOX_PAGE_CONTENT [0-9a-f]{32}>>>/);
  assert.match(bounded.snapshot, /\[truncated \d+ characters\]/);
  await page(["close"]);
  log("dblclick/hover/drag/keys/keyboard, console/errors, dialogs and output shaping");
}

/** Mouse, touch and clipboard on the surface fixture. */
async function verifySurfaceInput(context: Context): Promise<void> {
  const {as, toggle, origin, log} = context;
  const page = as("surface");
  await page(["open", origin + "/surface"]);
  const box = (await page(["get", "box", "#mbtn"])).value;
  await page(["mouse", "move", String(box.x + 10), String(box.y + 10)]);
  await page(["mouse", "down"]);
  await page(["mouse", "up"]);
  assert.equal(await text(page, "#out"), "mouse-click");
  await page(["mouse", "wheel", "400"]);
  await until(
    async () => Number((await page(["get", "attr", "body", "data-scrolled"])).value || 0),
    (y) => y > 0,
  );
  await page(["scrollintoview", "#tap"]);
  await page(["tap", "#tap"]);
  assert.equal(await text(page, "#out"), "tap:touch");
  const swiped = await page(["swipe", "up", "300"]);
  assert.equal(swiped.scrolled.y, 300);
  assert.equal((await page(["highlight", "#tap"])).highlighted, true);
  log("mouse move/down/up/wheel, touch tap, swipe and highlight");

  await page(["clipboard", "write", "hello clipboard"]);
  assert.equal((await page(["clipboard", "read"], false)).code, "clipboard_disabled");
  await toggle("#allow-clipboard");
  assert.equal((await page(["clipboard", "read"])).text, "hello clipboard");
  await page(["focus", "#paste"]);
  await page(["clipboard", "paste"]);
  assert.equal((await page(["get", "value", "#paste"])).value, "hello clipboard");
  await toggle("#allow-clipboard");
  log("clipboard write/read/paste; reading needs the popup opt-in");
}
