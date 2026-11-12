import assert from "node:assert/strict";
import path from "node:path";
import {AgentError, HOST_NAME} from "@extension/protocol/index";
import {root} from "@extension-tests/cli";

export const errorCode = (code: string) => (cause: unknown) =>
  cause instanceof AgentError && cause.code === code;
export const throwsCode = (run: () => unknown, code: string) => assert.throws(run, errorCode(code));

/** Builds the extension (packages/extension/vite.config.ts) for a given native host. */
export async function buildExtension(
  destination = path.join(root, "packages/extension/dist"),
  host: string = HOST_NAME,
): Promise<string> {
  // Loaded on demand so unit tests that only need the assertions above stay light.
  const {createBuilder} = await import("vite-plus");
  const builder = await createBuilder({
    configFile: path.join(root, "packages/extension/vite.config.ts"),
    build: {outDir: destination},
    define: {__NATIVE_HOST__: JSON.stringify(host)},
  });
  await builder.buildApp();
  return path.join(destination, "agent-firefox.xpi");
}
