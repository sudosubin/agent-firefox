import fs from "node:fs/promises";
import {createRequire} from "node:module";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {ADDON_ID, HOST_NAME, VERSION} from "./src/protocol/generated/constants";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Output file name → entry, for every script that must stay a classic IIFE. */
const SCRIPTS: Record<string, string> = {
  background: "src/background.ts",
  content: "src/content.ts",
  page: "src/page-hook.ts",
  // Loaded on demand (runtime/page-world.ts loadScript), never at startup.
  vitals: "src/page-vitals.ts",
  readability: "src/readability.ts",
  react: "src/page-react.ts",
};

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

/** Glyphs kept in the popup fonts; others (a non-Latin task name) fall back to system-ui. */
const FONT_TEXT =
  String.fromCharCode(...Array.from({length: 0x7f - 0x20}, (_, i) => 0x20 + i)) +
  String.fromCharCode(...Array.from({length: 0x100 - 0xa0}, (_, i) => 0xa0 + i)) +
  "…·–—‘’“”•→←×";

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
  builder: {
    async buildApp(builder) {
      const {client, ...scripts} = builder.environments;
      // The popup build empties the output directory, so it runs first.
      await builder.build(client!);
      await Promise.all(Object.values(scripts).map((environment) => builder.build(environment)));
      await pack(path.resolve(here, client!.config.build.outDir));
    },
  },
});
