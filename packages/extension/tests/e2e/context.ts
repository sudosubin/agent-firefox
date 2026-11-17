/** Shared E2E state and helpers. Groups never rely on other groups' state: each opens its own. */
import assert from "node:assert/strict";
import fsSync from "node:fs";
import path from "node:path";
import {request as wireRequest} from "@extension-tests/e2e/wire";
import type {Args} from "@extension/protocol/index";
import type {Driver} from "@extension-tests/e2e/driver";
import type {createFixture} from "@extension-tests/e2e/fixture";

export type Run = (args: string[], success?: boolean) => Promise<any>;
export type Fixture = ReturnType<typeof createFixture>;
export interface Profile {
  id: string;
  origin: string;
}
export interface Context {
  /** `agent-firefox --json ARGS`, asserting `success`; returns data or error. */
  run: Run;
  /** A runner bound to `--profile ID --session NAME [extra global flags]`. */
  as: (session: string, ...extra: string[]) => Run;
  /** `@eN` of the snapshot row named `name`. */
  ref: (data: {refs: Record<string, {name: string}>}, name: string) => string;
  /** Runs `action` in the popup opened as a tab, then returns to the previous window. */
  inPopup: (action: () => Promise<void>) => Promise<void>;
  /** Clicks one popup control (waiting for it to render). */
  toggle: (selector: string) => Promise<void>;
  log: (name: string) => void;
  profile: Profile;
  origin: string;
  driver: Driver;
  cli: string;
  env: NodeJS.ProcessEnv;
  root: string;
  fixture: Fixture;
  /** Upload sources written by the runner at boot. */
  files: {upload: string; secondFile: string};
  /** Values that end up in report.json when the check producing them ran. */
  report: Record<string, unknown>;
}

export function createContext(base: Omit<Context, "as" | "ref" | "inPopup" | "toggle">): Context {
  const {run, profile, driver} = base;
  const as =
    (session: string, ...extra: string[]) =>
    (args: string[], success = true) =>
      run(["--profile", profile.id, "--session", session, ...extra, ...args], success);
  const ref = (data: {refs: Record<string, {name: string}>}, name: string) => {
    const entry = Object.entries(data.refs).find(([, value]) => value.name === name);
    assert(entry, "Missing snapshot ref: " + name);
    return "@" + entry[0];
  };
  const inPopup = async (action: () => Promise<void>) => {
    const original = await driver.command("window");
    await driver.extensionUI(profile.origin + "popup.html");
    try {
      await action();
    } finally {
      await driver.command("window", "DELETE");
      await driver.command("window", "POST", {handle: original});
    }
  };
  const toggle = (selector: string) =>
    inPopup(async () => {
      // Permission toggles sit in the settings panel.
      await driver.click("#open-settings");
      await driver.waitFor(selector);
      await driver.click(selector);
    });
  return {...base, as, ref, inPopup, toggle};
}

/** The context with every PASS label prefixed by "[group]". */
export function forGroup(context: Context, group: string): Context {
  return {...context, log: (name: string) => context.log(`[${group}] ${name}`)};
}

export const text = async (task: Run, selector: string) =>
  (await task(["get", "text", selector])).value;

// Driver.chrome scripts that find a tab in the human's browser UI (tab strip).
export const BROWSER = "const w=Services.wm.getMostRecentWindow('navigator:browser');";
export const FIND =
  BROWSER + "const t=[...w.gBrowser.tabs].find(t=>t.linkedBrowser.currentURI.spec===arguments[0]);";

/** Private transfer RPC for fault injection against one session. */
export function transfers(context: Context, defaultSession: string) {
  const wire = (command: string, args: Args, session = defaultSession) =>
    wireRequest({command, args, profile: context.profile.id, session, timeout: 10000});
  const stageUpload = async (name: string, size = 0) => {
    const result = await wire("upload.begin", {
      selector: "#single-upload",
      files: [{name, size, type: "text/plain"}],
    });
    assert(result.success && typeof result.data.token === "string");
    return result.data.token;
  };
  const wireError = async (
    command: string,
    args: Args,
    expected: string | string[] = "stale_transfer",
    session = defaultSession,
  ) => {
    const result = await wire(command, args, session);
    assert(!result.success);
    assert(
      (Array.isArray(expected) ? expected : [expected]).includes(result.error.code),
      JSON.stringify(result),
    );
  };
  return {wire, stageUpload, wireError};
}

/** Every mutating command family fails with `code` (pause or human hold). */
export async function assertBlocked(context: Context, task: Run, code: string) {
  const output = path.join(context.root, code + "-download");
  for (const args of [
    ["find", "label", "Query", "fill", "bad"],
    ["storage", "local", "set", "guard", "bad"],
    ["cookies", "set", '{"name":"guard","value":"bad"}'],
    ["upload", "#upload", context.files.upload],
    ["download", "#download", output],
    ["network", "har", "start"],
  ])
    assert.equal((await task(args, false)).code, code);
  assert(!fsSync.existsSync(output));
}

/** Opens the parity fixture in `session`; refs come from its first snapshot. */
export async function openParity(context: Context, session: string) {
  const task = context.as(session);
  const tab = await task(["open", context.origin + "/parity"]);
  const snapshot = await task(["snapshot", "-i"]);
  const ref = (name: string) => {
    const entry = Object.entries(snapshot.refs).find(
      ([, data]) => (data as {name: string}).name === name,
    );
    assert(entry, "Missing parity ref: " + name);
    return "@" + entry[0];
  };
  return {task, tab, ref};
}
