import {test} from "vite-plus/test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import {unzipSync} from "fflate";
import {tempDir} from "@extension-tests/cli";
import {buildExtension} from "@extension-tests/helpers";
import {ADDON_ID, VERSION} from "@extension/protocol/index";

test("extension packaging keeps manifest script names and independent IIFEs", async (t) => {
  const directory = tempDir(t),
    destination = path.join(directory, "extension");
  const xpi = await buildExtension(destination, "af_build_test");
  const files = unzipSync(fs.readFileSync(xpi));
  assert.deepEqual(Object.keys(files).sort(), [
    "axe.js",
    "background.js",
    "content.js",
    "fonts/Inter-Medium.woff2",
    "fonts/Inter-Regular.woff2",
    "fonts/LICENSE.txt",
    "icons/arrow-left.svg",
    "icons/arrow-right.svg",
    "icons/close.svg",
    "icons/delete.svg",
    "icons/globe.svg",
    "icons/help.svg",
    "icons/key.svg",
    "icons/logo.svg",
    "icons/move-tab.svg",
    "icons/open-in-new.svg",
    "icons/pause.svg",
    "icons/play.svg",
    "manifest.json",
    "page.js",
    "popup.css",
    "popup.html",
    "popup.js",
    "react.js",
    "readability.js",
    "vitals.js",
  ]);
  // The manifest takes its version and add-on id from the generated constants.
  const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.browser_specific_settings.gecko.id, ADDON_ID);
  // Manifest, page-world and on-demand scripts are classic IIFEs; the popup is one self-contained module.
  const scripts = [
    "axe.js",
    "background.js",
    "content.js",
    "page.js",
    "react.js",
    "readability.js",
    "vitals.js",
  ];
  for (const name of [...scripts, "popup.js"]) {
    const script = Buffer.from(files[name]).toString("utf8");
    if (name !== "popup.js") assert.match(script, /\(function\(/);
    assert(!/^import\s/m.test(script));
  }
  assert.match(
    Buffer.from(files["popup.html"]).toString("utf8"),
    /<script type="module" crossorigin src="\.\/popup\.js"><\/script>/,
  );
  assert(Buffer.from(files["background.js"]).toString("utf8").includes("af_build_test"));
  // Every icon and font the popup stylesheet names is packaged.
  const css = Buffer.from(files["popup.css"]).toString("utf8");
  // Minified CSS drops the quotes around url(...).
  const assets = [...css.matchAll(/url\("?\.\/((?:icons|fonts)\/[^")]+)"?\)/g)].map(
    (match) => match[1]!,
  );
  // The fonts are subset at build time.
  for (const font of ["fonts/Inter-Regular.woff2", "fonts/Inter-Medium.woff2"])
    assert(files[font]!.length < 40_000, font);
  assert(assets.length > 10);
  for (const asset of assets) assert(files[asset], asset);
});
