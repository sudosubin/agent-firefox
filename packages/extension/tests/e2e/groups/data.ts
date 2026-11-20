import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {text, transfers, type Context} from "@extension-tests/e2e/context";

async function verifyState(context: Context): Promise<void> {
  const {as, origin, log} = context;
  const state = as("state-save");
  await state(["open", origin + "/state"]);
  await state(["storage", "local", "set", "af-test", "saved-value"]);
  await state(["cookies", "set", "af-test", "saved-value"]);
  const saved = await state(["state", "save", "fixture-state"]);
  assert.equal((await fs.stat(saved.path)).mode & 0o777, 0o600);
  assert((await state(["state", "list"])).states.includes("fixture-state"));
  await state(["storage", "local", "clear"]);
  await state(["cookies", "clear"]);
  await state(["reload"]);
  assert.equal(await text(state, "#state-output"), "empty");
  const restored = await state(["state", "load", "fixture-state"]);
  assert(restored.cookies >= 1 && restored.storageKeys >= 1);
  await state(["reload"]);
  assert.equal(await text(state, "#state-output"), "saved-value");
  await state(["open", origin.replace("127.0.0.1", "localhost") + "/surface"]);
  assert.equal(
    (await state(["state", "load", "fixture-state"], false)).code,
    "state_origin_mismatch",
  );
  await state(["state", "clear", "fixture-state"]);
  await state(["close"]);
  log("state save/load/list/clear: private file, same-origin restore only");
}
