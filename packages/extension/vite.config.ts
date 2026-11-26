// A `client` environment (popup, fonts, axe.js, public/), one IIFE environment per classic script
// (content and page-world scripts cannot be modules), then dist/ packed into agent-firefox.xpi.
import {defineConfig, type EnvironmentOptions, type Plugin} from "vite-plus";
import subsetFont from "subset-font";
import {zipSync} from "fflate";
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

/** Adds manifest.json, the font licence and axe.min.js; subsets every woff2. */
function assets(): Plugin {
  return {
    name: "agent-firefox:assets",
    applyToEnvironment: (environment) => environment.name === "client",
    async generateBundle(_, bundle) {
      const {manifest_version, name, browser_specific_settings, ...rest} = JSON.parse(
        await fs.readFile(path.join(here, "manifest.json"), "utf8"),
      );
      const gecko = {id: ADDON_ID, ...browser_specific_settings.gecko};
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source:
          JSON.stringify(
            {manifest_version, name, version: VERSION, ...rest, browser_specific_settings: {gecko}},
            null,
            2,
          ) + "\n",
      });
      this.emitFile({
        type: "asset",
        fileName: "fonts/LICENSE.txt",
        source: await fs.readFile(path.join(here, "fonts/LICENSE.txt")),
      });
      this.emitFile({
        type: "asset",
        fileName: "axe.js",
        source: await fs.readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js")),
      });
      for (const asset of Object.values(bundle))
        if (asset.type === "asset" && asset.fileName.endsWith(".woff2"))
          // subset-font reads the signature with Buffer#toString, so it needs a Buffer.
          asset.source = await subsetFont(Buffer.from(asset.source), FONT_TEXT, {
            targetFormat: "woff2",
          });
    },
  };
}

async function pack(outDir: string): Promise<void> {
  const files: Record<string, Uint8Array> = {};
  for (const entry of await fs.readdir(outDir, {recursive: true, withFileTypes: true})) {
    if (!entry.isFile() || entry.name.endsWith(".xpi")) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(outDir, file).split(path.sep).join("/")] = new Uint8Array(
      await fs.readFile(file),
    );
  }
  await fs.writeFile(path.join(outDir, "agent-firefox.xpi"), zipSync(files));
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
  environments: {
    client: {
      build: {
        emptyOutDir: true,
        rolldownOptions: {
          input: path.join(here, "popup.html"),
          output: {
            entryFileNames: "[name].js",
            assetFileNames: ({names}) =>
              names[0]?.endsWith(".woff2") ? "fonts/[name][extname]" : "[name][extname]",
          },
        },
      },
    },
    ...Object.fromEntries(
      Object.entries(SCRIPTS).map(([name, entry]) => [name, script(name, entry)]),
    ),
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
