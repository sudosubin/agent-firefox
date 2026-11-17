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
import * as navigate from "@extension-tests/e2e/groups/navigate";
import * as observe from "@extension-tests/e2e/groups/observe";
import * as act from "@extension-tests/e2e/groups/act";
import * as tab from "@extension-tests/e2e/groups/tab";
import * as network from "@extension-tests/e2e/groups/network";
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

