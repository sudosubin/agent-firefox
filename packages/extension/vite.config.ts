import fs from "node:fs/promises";
import {createRequire} from "node:module";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {ADDON_ID, HOST_NAME, VERSION} from "./src/protocol/generated/constants";

const here = path.dirname(fileURLToPath(import.meta.url));

function script(name: string, entry: string): EnvironmentOptions {
  return {
    consumer: "client",
    build: {
      emptyOutDir: false,
      copyPublicDir: false,
      rolldownOptions: {
        input: path.join(here, entry),
        output: {format: "iife", entryFileNames: `${name}.js`},
      },
    },
  };
}

export default defineConfig({
  root: here,
  base: "./",
  resolve: {tsconfigPaths: true},
  // The native messaging host name; tests and E2E override it for their own host.
  define: {__NATIVE_HOST__: JSON.stringify(HOST_NAME)},
  logLevel: "warn",
  plugins: [assets()],
  build: {
    outDir: "dist",
    target: "firefox153",
    // Fonts stay separate files next to their licence notice.
    assetsInlineLimit: 0,
    modulePreload: false,
  },
});
