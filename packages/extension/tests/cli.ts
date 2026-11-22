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
/** Where a profile's native host listens. Mirrors ipc::profile_socket in the Rust CLI; keep them in sync. */
export const hostSocket = (home: string, profile: string) =>
  path.join(home, "hosts", profile.replaceAll("-", "").slice(0, 12).toLowerCase() + ".sock");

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
/** Builds the release CLI; replaces DESTINATION, as macOS kills a signed binary edited in place. */
export async function buildCli(destination = binary): Promise<void> {
  await exec("cargo", ["build", "--release", "--locked", "--bin", "agent-firefox"], {
    cwd: root,
    timeout: 600000,
    maxBuffer: 16 * 1024 * 1024,
  });
  await fsp.mkdir(path.dirname(destination), {recursive: true});
  const temporary = destination + "." + randomUUID();
  try {
    await fsp.copyFile(await cargoBinary(), temporary);
    await fsp.rename(temporary, destination);
  } finally {
    await fsp.rm(temporary, {force: true});
  }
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
/** Runs the CLI to completion. A nonzero exit is a result, not an error; a timeout or spawn failure throws. */
export async function runCli(
  argv: string[],
  env: NodeJS.ProcessEnv = {},
  {
    executable = binary,
    cwd,
    timeout = 20000,
  }: {executable?: string; cwd?: string; timeout?: number} = {},
): Promise<CliResult> {
  let status = 0,
    stdout = "",
    stderr = "";
  try {
    ({stdout, stderr} = await exec(executable, argv, {
      env: cliEnv(env),
      cwd,
      timeout,
      maxBuffer: 32 * 1024 * 1024,
    }));
  } catch (cause) {
    const error = cause as {code?: unknown; stdout?: string; stderr?: string};
    if (typeof error.code !== "number") throw cause;
    status = error.code;
    stdout = error.stdout ?? "";
    stderr = error.stderr ?? "";
  }
  let value: any;
  try {
    value = JSON.parse(stdout);
  } catch {}
  return {status, stdout, stderr, value};
}

/** Calls `receive` per NDJSON value; a partial line over `limit` destroys the stream. */
export function lineReader(
  stream: Readable,
  receive: (value: any) => void,
  limit = 16 * 1024 * 1024,
): void {
  let text = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    text += chunk;
    for (let end; (end = text.indexOf("\n")) >= 0;) {
      const line = text.slice(0, end);
      text = text.slice(end + 1);
      receive(JSON.parse(line));
    }
    if (text.length > limit) stream.destroy(new Error("Oversized newline-JSON message"));
  });
}

/** A JSON-RPC client for `agent-firefox mcp` over stdio. Call close() when done. */
export function mcpClient(
  argv: string[] = [],
  env: NodeJS.ProcessEnv = {},
  {executable = binary, timeout = 10000}: {executable?: string; timeout?: number} = {},
) {
  const child = spawn(executable, ["mcp", ...argv], {
    env: cliEnv(env),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const waiting = new Map<
    number,
    {resolve: (value: any) => void; reject: (cause: Error) => void}
  >();
  const fail = (cause: Error) => {
    for (const entry of waiting.values()) entry.reject(cause);
    waiting.clear();
  };
  lineReader(child.stdout, (message) => {
    waiting.get(message.id)?.resolve(message);
    waiting.delete(message.id);
  });
  child.once("error", fail);
  child.once("exit", () => fail(new Error("mcp exited early")));
  child.stdin.on("error", () => {});
  const write = (message: object) =>
    child.stdin.write(JSON.stringify({jsonrpc: "2.0", ...message}) + "\n");
  let id = 0;
  return {
    /** Sends a request and resolves with its whole response (result or error). */
    request(method: string, params?: object): Promise<any> {
      const current = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(current);
          reject(new Error(`mcp ${method} timed out`));
        }, timeout);
        waiting.set(current, {
          resolve: (value) => (clearTimeout(timer), resolve(value)),
          reject: (cause) => (clearTimeout(timer), reject(cause)),
        });
        write({id: current, method, ...(params === undefined ? {} : {params})});
      });
    },
    notify(method: string, params?: object): void {
      write({method, ...(params === undefined ? {} : {params})});
    },
    close(): void {
      child.stdin.end();
      child.kill();
    },
  };
}
