/** Builds the extension (packages/extension/vite.config.ts) for a given native host. */
import path from "node:path";
import {createBuilder} from "vite-plus";
import {HOST_NAME} from "@extension/protocol/index";
import {root} from "@extension-tests/cli";

export async function buildExtension(
  destination = path.join(root, "packages/extension/dist"),
  host: string = HOST_NAME,
): Promise<string> {
  const builder = await createBuilder({
    configFile: path.join(root, "packages/extension/vite.config.ts"),
    build: {outDir: destination},
    define: {__NATIVE_HOST__: JSON.stringify(host)},
  });
  await builder.buildApp();
  return path.join(destination, "agent-firefox.xpi");
}
