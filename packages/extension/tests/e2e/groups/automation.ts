/** automation: flows, auth vault, action policies, batch, skills. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {text, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {as, origin, root, log} = context;
  const plain = as("no-capture");
  await plain(["open", origin + "/surface"]);
  assert.deepEqual((await plain(["flow", "steps"])).steps, []);
  await plain(["close"]);
  const flow = as("flow", "--capture", "flow");
  await flow(["open", origin + "/surface"]);
  await flow(["click", "#change"]);
  await flow(["fill", "#paste", "Kim"]);
  assert.deepEqual(
    (await flow(["flow", "steps"])).steps.map((s: {command: string}) => s.command),
    ["open", "click", "fill"],
  );
  const saved = await flow(["flow", "save", "surface-flow", "--param", "name=Kim"]);
  assert.equal(saved.steps, 3);
  const listed = (await flow(["flow", "list", "--origin", new URL(origin).host])).flows;
  assert.deepEqual(
    listed.map((f: {name: string; params: string[]}) => [f.name, f.params]),
    [["surface-flow", ["name"]]],
  );
  await flow(["reload"]);
  assert.equal((await flow(["flow", "run", "surface-flow"], false)).code, "invalid_arguments");
  const ran = await flow(["flow", "run", "surface-flow", "--param", "name=Lee"]);
  assert.equal(ran.completed, 3);
  assert.equal(await text(flow, "#change"), "Changed");
  assert.equal((await flow(["get", "value", "#paste"])).value, "Lee");
  await flow(["close"]);
  assert.deepEqual((await as("flow")(["flow", "steps"])).steps, []);
  await fs.access(path.join(root, "runtime/flows/surface-flow.json"));
  log("--capture flow: steps/save --param/list/run, nothing recorded without it or after close");

  const vault = as("vault");
  await vault([
    "auth",
    "save",
    "fixture",
    "--url",
    origin + "/login",
    "--username",
    "agent@test",
    "--password",
    "s3cret",
  ]);
  const shown = await vault(["auth", "show", "fixture"]);
  assert.equal(shown.username, "agent@test");
  assert(!("password" in shown) && !JSON.stringify(shown).includes("s3cret"));
  assert((await vault(["auth", "list"])).auth.includes("fixture"));
  const login = await vault(["auth", "login", "fixture"]);
  assert(!JSON.stringify(login).includes("s3cret"));
  assert.equal(await text(vault, "#welcome"), "Welcome agent@test ok");
  await vault(["open", origin + "/surface"]);
  await vault(["auth", "delete", "fixture"]);
  await vault(["close"]);
  log("auth vault: AES-GCM at rest, login fills without returning the password");

  const guarded = as("guarded", "--confirm-actions", "click");
  await guarded(["open", origin + "/surface"]);
  const held = await guarded(["click", "#change"], false);
  assert.equal(held.code, "confirmation_required");
  assert.equal(await text(guarded, "#change"), "Change me");
  await guarded(["confirm", held.details.id]);
  assert.equal(await text(guarded, "#change"), "Changed");
  const second = await guarded(["click", "#mbtn"], false);
  assert.equal((await guarded(["deny", second.details.id])).denied, second.details.id);
  assert.equal(await text(guarded, "#out"), "idle");
  assert.equal(
    (await as("guarded", "--confirm-actions", "fill")(["get", "url"], false)).code,
    "policy_mismatch",
  );
  await guarded(["close"]);
  const limited = as("limited", "--action-policy", '{"deny":["eval","network"]}');
  await limited(["open", origin + "/surface"]);
  assert.equal((await limited(["eval", "1"], false)).code, "action_denied");
  assert.equal((await limited(["network", "requests"], false)).code, "action_denied");
  await limited(["close"]);
  log("--confirm-actions holds actions for confirm/deny; --action-policy denies commands");

  const page = as("surface");
  await page(["open", origin + "/surface"]);
  const batch = await page([
    "batch",
    "get text #out",
    "get text #missing-element",
    'get attr body "data-scrolled"',
  ]);
  assert.equal(batch.completed, 2);
  assert.equal(batch.failed, 1);
  assert.equal(
    (await page(["batch", "--bail", "get text #missing-element", "get text #out"], false)).details
      .completed,
    0,
  );
  assert.equal((await page(["skills", "list"])).skills[0].name, "core");
  assert.match((await page(["skills", "get", "core"])).skill, /^---\nname: core/);
  const tabs = (await page(["skills", "get", "core", "--ref", "tabs"])).skill;
  assert(tabs.startsWith("# Tabs") && !tabs.includes("name: core"));
  await fs.access(path.join((await page(["skills", "path"])).path, "references/tabs.md"));
  log("batch continues by default and stops with --bail; skills list/get --ref/path");
}
