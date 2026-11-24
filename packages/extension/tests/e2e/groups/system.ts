/** system: profiles naming, MCP server, pairing, doctor. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {until} from "@extension-tests/e2e/driver";
import type {Context} from "@extension-tests/e2e/context";
import {mcpClient} from "@extension-tests/cli";

export async function verify(context: Context): Promise<void> {
  const {run, inPopup, profile, driver, log} = context;
  // The popup names the profile, so --profile NAME routes.
  await inPopup(async () => {
    await driver.click("#profile");
    const field = await until(() => driver.element("#profile-name"), Boolean);
    await driver.command(`element/${field}/clear`, "POST", {});
    await driver.command(`element/${field}/value`, "POST", {text: "Work Firefox"});
    await driver.click("#rename button[type=submit]");
    await until(
      () => run(["profiles"]),
      (value) => value.profiles.some((p: any) => p.id === profile.id && p.name === "Work Firefox"),
    );
  });
  assert.equal((await run(["--profile", "Work Firefox", "doctor"])).profile, profile.id);
  log("popup profile name makes --profile NAME work");

  await verifyMcp(context);
  await verifyPairing(context);
  await verifyDoctor(context);
}

/** MCP over stdio drives the same browser through the CLI parser. */
async function verifyMcp(context: Context): Promise<void> {
  const {profile, origin, cli, env, log} = context;
  const server = mcpClient(["--profile", profile.id], env, {executable: cli, timeout: 30000});
  const rpc = (method: string, params: object = {}) => server.request(method, params);
  const tool = async (name: string, args: object) =>
    (await rpc("tools/call", {name, arguments: {session: "mcp", ...args}})).result;
  try {
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: {name: "agent-firefox-e2e", version: "1"},
    });
    assert.equal(init.result?.serverInfo.name, "agent-firefox", JSON.stringify(init));
    server.notify("notifications/initialized");
    const tools = (await rpc("tools/list")).result.tools.map((t: any) => t.name);
    // One tool per command group, in the CLI's group order.
    assert.deepEqual(tools, [
      "af_navigate",
      "af_observe",
      "af_act",
      "af_tab",
      "af_page",
      "af_network",
      "af_set",
      "af_data",
      "af_capture",
      "af_automation",
      "af_session",
      "af_system",
    ]);
    const opened = await tool("af_tab", {command: "tab", args: ["new", origin + "/agent?mcp"]});
    assert.equal(opened.isError, false, JSON.stringify(opened));
    const observed = await tool("af_observe", {command: "snapshot", args: ["-i"]});
    assert.match(observed.content[0].text, /\[button\] "Double"/);
    const clicked = await tool("af_act", {command: "dblclick", args: ["#dbl"]});
    assert.equal(clicked.isError, false);
    const shot = await tool("af_capture", {command: "screenshot"});
    assert.equal(shot.content[1].type, "image");
    const refused = await tool("af_act", {command: "click", args: ["#dbl", "--session", "x"]});
    assert.equal(refused.isError, true);
    assert.equal((await tool("af_session", {command: "close"})).isError, false);
  } finally {
    server.close();
  }
  log("MCP stdio server: initialize, tools/list and tool calls through the CLI parser");
}

/** Pairing: once required, only popup-approved clients may drive the profile. */
async function verifyPairing(context: Context): Promise<void> {
  const {run, as, toggle, profile, origin, driver, cli, env, log} = context;
  const original = await driver.command("window");
  await toggle("#require-pairing");
  assert.equal((await run(["--profile", profile.id, "doctor"])).connected, true);
  assert.equal(
    (await as("paired")(["open", origin + "/agent?paired"], false)).code,
    "pairing_required",
  );
  const pairing = spawn(cli, ["--json", "--profile", profile.id, "pair", "--name", "e2e"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  pairing.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  const finished = new Promise<number | null>((resolve) => pairing.once("exit", resolve));
  await driver.extensionUI(profile.origin + "popup.html");
  await driver.waitFor("#attention .pairing .approve");
  await driver.click("#attention .pairing .approve");
  assert.equal(await finished, 0, output);
  assert.equal(JSON.parse(output).data.paired, true);
  const paired = as("paired");
  await paired(["open", origin + "/agent?paired"]);
  await paired(["close"]);
  await driver.click("#open-settings");
  await driver.click("#require-pairing");
  await driver.command("window", "DELETE");
  await driver.command("window", "POST", {handle: original});
  assert.equal((await run(["unpair"])).revoked, true);
  log("pairing: required profiles reject unpaired clients; popup approval issues a token");
}

/** doctor --fix removes leftovers no live process owns; upgrade only reports. */
async function verifyDoctor(context: Context): Promise<void> {
  const {as, root, log} = context;
  const page = as("surface");
  const flows = path.join(root, "runtime/flows");
  await fs.mkdir(flows, {recursive: true, mode: 0o700});
  await fs.chmod(flows, 0o700);
  const stale = path.join(flows, ".steps-gone.jsonl");
  await fs.writeFile(stale, "", {mode: 0o600});
  const weekAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  await fs.utimes(stale, weekAgo, weekAgo);
  assert((await page(["doctor", "--fix"])).removed.includes("flows/.steps-gone.jsonl"));
  const upgrade = await page(["upgrade"]);
  assert.match(upgrade.note, /Nothing was changed|Not running from a source checkout/);
  log("doctor --fix cleans stale runtime files; upgrade reports without changing anything");
}
