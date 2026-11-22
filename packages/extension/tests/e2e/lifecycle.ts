/** Always-run system checks: handshake, pause, profile routing, host restart, foreign Firefox. */
import assert from "node:assert/strict";
import {exec} from "@extension-tests/cli";
import {until, type Driver} from "@extension-tests/e2e/driver";
import {assertBlocked, type Context} from "@extension-tests/e2e/context";

export async function verifyHandshake({run, log}: Context): Promise<void> {
  log("isolated Firefox process/profile + temporary addon + native host handshake");
  assert.equal((await run(["doctor"])).connected, true);
}

export async function verifyPause(context: Context): Promise<void> {
  const {as, inPopup, origin, driver, log} = context;
  const task = as("pause");
  await task(["open", origin + "/app"]);
  await inPopup(async () => {
    assert.equal(
      (
        await driver.command("elements", "POST", {
          using: "css selector",
          value: "#approve, #deny, #borrow",
        })
      ).length,
      0,
    );
    await driver.click("#toggle");
    assert.equal((await task(["open", origin + "/app"], false)).code, "automation_paused");
    await assertBlocked(context, task, "automation_paused");
    await task(["network", "requests"]);
    await driver.click("#toggle");
  });
  await task(["open", origin + "/app?resumed"]);
  await task(["close"]);
  log("approval UI removed; popup-only global pause and resume still protect mutations");
}

/** Starts a second isolated profile, checks explicit routing, then stops it. */
export async function verifyProfiles(
  context: Context,
  startSecond: () => Promise<Driver>,
): Promise<void> {
  const {run, profile, origin, log} = context;
  const second = await startSecond();
  const both = await until(
    () => run(["profiles"]),
    (value) => value.profiles.length === 2,
  );
  const other = both.profiles.find((item: any) => item.id !== profile.id);
  assert.equal(
    (await run(["--session", "unbound", "open", origin], false)).code,
    "profile_required",
  );
  await run(["--profile", other.id, "--session", "other", "open", origin + "/state"]);
  assert.equal((await run(["--session", "other", "get", "text", "#state-output"])).value, "empty");
  assert.equal(
    (await run(["--profile", profile.id, "--session", "other", "get", "url"], false)).code,
    "profile_mismatch",
  );
  await second.stop();
  await until(
    () => run(["--session", "other", "get", "url"], false),
    (error) => error.code === "profile_not_connected",
  );
  log("two isolated Firefox profiles, explicit routing, disconnected-profile no-fallback");
}

async function parentPid(pid: number): Promise<number> {
  return Number((await exec("ps", ["-o", "ppid=", "-p", String(pid)])).stdout.trim());
}

/** Kills the profile's native host; `firefoxPids` are the Firefox instances this run started. */
export async function verifyRestart(context: Context, firefoxPids: number[]): Promise<void> {
  const {run, profile, origin, log} = context;
  // A container-bound session with page state that must survive the restart.
  const container = (await run(["containers", "create", "AF restart"])).container.cookieStoreId;
  const bound = (args: string[]) =>
    run(["--profile", profile.id, "--session", "restart", "--container", container, ...args]);
  await bound(["open", origin + "/state"]);
  await bound(["fill", "#state-value", "alpha"]);
  await bound(["click", "#save-state"]);
  // The extension reconnects to a new host; the session keeps its binding.
  const before = (await run(["--profile", profile.id, "doctor"])).hostPid;
  // Our only signal outside our own children: it must target a host our Firefox launched.
  const parent = await parentPid(before);
  assert(
    firefoxPids.includes(parent),
    `host ${before} has parent ${parent}, not a test Firefox (${firefoxPids.join(", ")})`,
  );
  process.kill(before, "SIGTERM");
  await until(
    async () => (await run(["--profile", profile.id, "doctor"])).hostPid,
    (pid) => pid !== before,
  );
  assert.equal(
    (await run(["--session", "restart", "get", "text", "#state-output"])).value,
    "alpha",
  );
  await run(["--session", "restart", "close"]);
  log(
    "native host restart: the extension reconnects and sessions keep their profile, nothing replayed",
  );
}

/** Warns (only) when pre-existing Firefox instances are gone: the user may quit them mid-run. */
export function verifyProcesses({log}: Context, originalProcesses: number[]): void {
  const gone = originalProcesses.filter((pid) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (cause) {
      return (cause as NodeJS.ErrnoException).code === "ESRCH";
    }
  });
  if (gone.length)
    console.warn(`WARN pre-existing Firefox processes exited during the run: ${gone.join(", ")}`);
  log("pre-existing Firefox processes were never signalled");
}
