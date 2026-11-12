// The built CLI, as the build test and the E2E run it.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {execFile, spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import type {TestContext} from "vite-plus/test";
import os from "node:os";
import type {Readable} from "node:stream";
export const root = fileURLToPath(new URL("../../../", import.meta.url));
export const exec = promisify(execFile);
export const binary = path.join(root, "packages/cli/dist/agent-firefox");
/** A release binary in Cargo's target directory (custom CARGO_TARGET_DIR included). */
async function cargoBinary(name = "agent-firefox"): Promise<string> {
  if (process.env.CARGO_BUILD_TARGET)
    throw new Error("Tests use host-local binaries; unset CARGO_BUILD_TARGET");
  const metadata = JSON.parse(
    (
      await exec("cargo", ["metadata", "--locked", "--no-deps", "--format-version=1"], {
        cwd: root,
      })
    ).stdout,
  );
  return path.join(metadata.target_directory, "release", name);
}
/** A private temporary directory removed when the test finishes. */
export function tempDir(t: TestContext): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "af-unit-"));
  t.onTestFinished(() => fs.rmSync(directory, {recursive: true, force: true}));
  return directory;
}
/** Host socket parents: macOS limits socket paths to 104 bytes, too few under os.tmpdir(). */
export const SOCKET_ROOT = "/tmp";

/** The environment a test CLI runs in: the caller's, minus any ambient profile/session choice. */
const cliEnv = (env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  ...process.env,
  AGENT_FIREFOX_PROFILE: "",
  AGENT_FIREFOX_SESSION: "",
  ...env,
});
interface CliResult {
  status: number;
  stdout: string;
  stderr: string;
  /** stdout parsed as JSON, or undefined when it is not JSON. */
  value: any;
}
