// WebDriver ONLY starts isolated Firefox, installs the add-on and plays the human; automation goes
// through the public CLI (plus private RPC for transfer faults). `E2E_GROUPS=act,network` filters.
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {SOCKET_ROOT, binary as cli, buildCli, exec, runCli} from "@extension-tests/cli";
import {buildExtension} from "@extension-tests/helpers";
import {VERSION, PROTOCOL, type Result} from "@extension/protocol/index";

import {Driver, until} from "@extension-tests/e2e/driver";
import {createFixture} from "@extension-tests/e2e/fixture";
import {createContext, forGroup, type Context} from "@extension-tests/e2e/context";
import * as lifecycle from "@extension-tests/e2e/lifecycle";
import * as navigate from "@extension-tests/e2e/groups/navigate";
import * as observe from "@extension-tests/e2e/groups/observe";
import * as act from "@extension-tests/e2e/groups/act";
import * as tab from "@extension-tests/e2e/groups/tab";
import * as page from "@extension-tests/e2e/groups/page";
import * as network from "@extension-tests/e2e/groups/network";
import * as set from "@extension-tests/e2e/groups/set";
import * as data from "@extension-tests/e2e/groups/data";
import * as capture from "@extension-tests/e2e/groups/capture";
import * as automation from "@extension-tests/e2e/groups/automation";
import * as session from "@extension-tests/e2e/groups/session";
import * as system from "@extension-tests/e2e/groups/system";

interface Group {
  verify: (context: Context) => Promise<void>;
  /** Destructive checks, run after every group and the lifecycle checks. */
  finish?: (context: Context) => Promise<void>;
}
const GROUPS: Record<string, Group> = {
  navigate,
  observe,
  act,
  tab,
  page,
  network,
  set,
  data,
  capture,
  automation,
  session,
  system,
};
const requested = (process.env.E2E_GROUPS ?? "")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const unknown = requested.filter((name) => !(name in GROUPS));
if (unknown.length)
  throw new Error(
    `Unknown E2E_GROUPS: ${unknown.join(", ")}. Valid groups: ${Object.keys(GROUPS).join(", ")}`,
  );
const selected = Object.keys(GROUPS).filter(
  (name) => requested.length === 0 || requested.includes(name),
);

// Holds the runtime home, so its host sockets need a short path (see SOCKET_ROOT).
const root = await fs.mkdtemp(
  path.join(process.env.AGENT_FIREFOX_TEST_TMP || SOCKET_ROOT, "af-e2e-"),
);
const runtime = path.join(root, "runtime");
await fs.mkdir(runtime, {mode: 0o700});
const env = {...process.env, AGENT_FIREFOX_HOME: runtime};
process.env.AGENT_FIREFOX_HOME = runtime; // Protocol fault injection uses only this private test router.
const host = "agent_firefox_test_" + crypto.randomUUID().replaceAll("-", "");
const binaries = process.env.FIREFOX_BINARY
  ? [process.env.FIREFOX_BINARY]
  : ["/Applications/Firefox.app/Contents/MacOS/firefox"];
const firefox = binaries.find((binary) => fsSync.existsSync(binary));
if (!firefox)
  throw new Error(
    "Set FIREFOX_BINARY to the Firefox executable. Tests always use a NEW temporary profile.",
  );
const driverBinary = process.env.GECKODRIVER || "geckodriver";
// Pre-existing Firefox processes (never attached to) and their top-level instances.
const firefoxProcesses = (await exec("ps", ["-axo", "pid,ppid,comm"])).stdout
  .split("\n")
  .filter((line) => /\/(?:\.firefox-old|firefox|firefox-bin)$/i.test(line.trim()))
  .map((line) => line.trim().split(/\s+/).slice(0, 2).map(Number))
  .filter(([pid]) => pid);
const originalProcesses = firefoxProcesses.map(([pid]) => pid);
const originalInstances = firefoxProcesses
  .filter(([, parent]) => !originalProcesses.includes(parent))
  .map(([pid]) => pid);
const checks: string[] = [];
let registration: string | undefined;
const drivers: Driver[] = [];
let passed = false;
const log = (name: string) => {
  checks.push(name);
  console.log("PASS " + name);
};
async function run(args: string[], success = true): Promise<any> {
  const {stdout, stderr, value} = await runCli(["--json", ...args], env, {timeout: 80000});
  if (value === undefined) throw new Error("Non-JSON CLI output: " + stdout + stderr);
  const result: Result = value;
  assert.equal(result.success, success, JSON.stringify(result));
  return result.success ? result.data : result.error;
}
const fixture = createFixture();
const started = Date.now();

try {
  console.log("E2E groups: " + selected.join(", "));
  await Promise.all([buildCli(), buildExtension(path.join(root, "extension"), host)]);
  // macOS reads a per-OS-user host directory: a unique test-only file, never overwritten, removed.
  const installed = await run(["install", "--host-name", host]);
  registration = installed.manifest;
  const origin = await fixture.start();
  const xpi = path.join(root, "extension/agent-firefox.xpi");
  const options = {root, env, firefox, driverBinary, originalProcesses};
  const first = new Driver("first", options);
  drivers.push(first);
  await first.start(xpi);
  // The human's own tab shows a page, as in normal use.
  await first.page(origin + "/next?boot");
  const profiles = await until(
    () => run(["profiles"]),
    (value) => value.profiles.length === 1,
  );
  const files = {upload: path.join(root, "sample.bin"), secondFile: path.join(root, "한글.txt")};
  await fs.writeFile(files.upload, fixture.bytes);
  await fs.writeFile(files.secondFile, "안녕하세요");
  const context = createContext({
    run,
    log,
    profile: profiles.profiles[0],
    origin,
    driver: first,
    cli,
    env,
    root,
    fixture,
    files,
    report: {},
  });
  const always = forGroup(context, "lifecycle");
  await lifecycle.verifyHandshake(always);

  for (const name of selected) await GROUPS[name].verify(forGroup(context, name));

  await lifecycle.verifyPause(always);
  await lifecycle.verifyProfiles(always, async () => {
    const second = new Driver("second", options);
    drivers.push(second);
    await second.start(xpi);
    return second;
  });
  await lifecycle.verifyRestart(
    always,
    drivers.map((driver) => driver.pid),
  );

  // Last: close --all ends every session. A filtered run still cleans up.
  let finished = false;
  for (const name of selected) {
    const finish = GROUPS[name].finish;
    if (!finish) continue;
    await finish(forGroup(context, name));
    finished = true;
  }
  if (!finished) await context.as("cleanup")(["close", "--all"]);
  lifecycle.verifyProcesses(always, originalInstances);

  const report = {
    date: new Date().toISOString(),
    version: VERSION,
    protocol: PROTOCOL,
    firefox,
    node: process.version,
    isolatedRoot: root,
    groups: selected,
    seconds: Math.round((Date.now() - started) / 1000),
    checks,
    originalProcesses,
    newFirefoxPids: drivers.map((driver) => driver.pid),
    // Only present when the act group (which takes the screenshots) ran.
    ...context.report,
    passed: true,
  };
  await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(`REPORT ${path.join(root, "report.json")} (${checks.length} checks)`);
  passed = true;
} finally {
  for (const driver of drivers.reverse()) await driver.stop();
  if (registration) await fs.unlink(registration).catch(() => {});
  await fixture.close();
  // Profiles and recordings take 100+ MB a run: keep them only to debug a failure.
  if (passed && !process.env.AGENT_FIREFOX_KEEP_ARTIFACTS) {
    await fs.rm(root, {recursive: true, force: true});
    console.log("Removed isolated artifacts (AGENT_FIREFOX_KEEP_ARTIFACTS=1 keeps them)");
  } else console.log("Isolated artifacts: " + root);
}
