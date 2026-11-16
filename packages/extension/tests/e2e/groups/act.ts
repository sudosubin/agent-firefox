/** act: element actions, keyboard, mouse/tap/swipe and clipboard. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {until} from "@extension-tests/e2e/driver";
import {openParity, text, type Context} from "@extension-tests/e2e/context";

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
  const {run, as, profile, origin, log} = context;
  const page = as("features");
  await page(["open", origin + "/agent?features"]);
  await page(["dblclick", "#dbl"]);
  assert.equal((await page(["get", "text", "#out"])).value, "dbl");
  await page(["hover", "#hover"]);
  assert.equal((await page(["get", "text", "#out"])).value, "hover");
  const snapshot = await page(["snapshot"]);
  const refOf = (name: string) =>
    "@" + Object.entries(snapshot.refs).find(([, v]) => (v as {name: string}).name === name)![0];
  assert.equal((await page(["drag", refOf("Drag A"), "#drop"])).method, "html5");
  assert.equal((await page(["get", "text", "#out"])).value, "dropped:A");
  await page(["fill", "#keys", "abc"]);
  await page(["press", "Backspace", "-s", "#keys"]);
  await page(["press", "Z", "-s", "#keys"]);
  await page(["press", "ArrowLeft", "-s", "#keys"]);
  await page(["focus", "#keys"]);
  await page(["keyboard", "type", "한1"]);
  assert.equal((await page(["get", "value", "#keys"])).value, "ab한1Z");
  assert.equal((await page(["get", "attr", "body", "data-last-key"])).value, "1");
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
  const bounded = await run([
    "--profile",
    profile.id,
    "--session",
    "features",
    "--content-boundaries",
    "--max-output",
    "40",
    "snapshot",
  ]);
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
