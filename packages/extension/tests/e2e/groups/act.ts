import fs from "node:fs/promises";
import path from "node:path";
import {until} from "@extension-tests/e2e/driver";
import {openParity, text, type Context} from "@extension-tests/e2e/context";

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

