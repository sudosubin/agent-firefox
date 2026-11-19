/** observe: snapshot, get, is, find, read, diff. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {openParity, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {as, origin, root, log} = context;
  const task = as("observe");
  await task(["open", origin + "/app"]);
  await task(["find", "label", "Query", "fill", "semantic"]);
  await task(["find", "placeholder", "Search query", "type", " find", "--exact"]);
  await task(["find", "role", "button", "click", "--name", "Submit query", "--exact"]);
  assert.equal((await task(["get", "text", "#result"])).value, "Submitted: semantic find");
  await task(["find", "testid", "semantic", "click"]);
  assert.equal((await task(["get", "text", "#result"])).value, "Semantic clicked");
  assert.equal(
    (await task(["find", "text", "special text", "text", "--exact"])).value,
    "special text",
  );
  assert.equal((await task(["find", "title", "Special title", "count", "--exact"])).value, 1);
  assert.equal((await task(["find", "alt", "Test logo", "count", "--exact"])).value, 1);
  assert.equal((await task(["find", "first", ".duplicate", "text"])).value, "One");
  assert.equal((await task(["find", "last", ".duplicate", "text"])).value, "Two");
  assert.equal((await task(["find", "nth", "1", ".duplicate", "text"])).value, "Two");
  assert.equal((await task(["find", "role", "button", "click"], false)).code, "ambiguous_target");
  assert.equal((await task(["find", "testid", "absent", "count"])).value, 0);
  await task(["focus", "#query"]);
  await task(["blur", "#query"]);
  assert.equal((await task(["press", "Control+a"], false)).code, "no_focused_element");
  assert((await task(["get", "box", "#query"])).value.width > 0);
  assert.equal(typeof (await task(["get", "styles", "#query", "display"])).value, "string");
  assert.equal(typeof (await task(["get", "styles", "#query"])).value.display, "string");
  log("semantic find locators, strict ambiguity, DOM blur, bounding box and computed styles");

  await verifyParityQueries(context);

  await as("large")(["open", origin + "/large"]);
  assert.equal((await as("large")(["get", "text", "#large"], false)).code, "result_too_large");
  await as("large")(["close"]);
  log("bounded DOM reads reject oversized output instead of flooding agent context");

  const page = as("surface");
  await page(["open", origin + "/surface"]);
  const read = await page(["read"]);
  assert.match(read.text, /Surface main/);
  assert.match(read.text, /Readable article text/);
  assert.match((await page(["read", origin + "/login"])).text, /Password/);
  // Readability (the Reader View engine) keeps the story and drops navigation and footer.
  const article = await page(["read", origin + "/article"]);
  assert.equal(article.source, "readability");
  assert.match(article.text, /harbor ferry resumed its morning crossings/);
  assert.doesNotMatch(article.text, /Site navigation|Copyright footer/);
  await page(["open", origin + "/surface"]);
  log(
    "read: Readability article text (navigation and footer dropped), optionally after opening a URL",
  );

  await page(["diff", "snapshot"]);
  await page(["click", "#change"]);
  const delta = await page(["diff", "snapshot"]);
  assert.equal(delta.delta.kind, "delta");
  assert.match(delta.snapshot, /Changed/);
  const pages = await page(["diff", "url", origin + "/surface", origin + "/login"]);
  assert.equal(pages.identical, false);
  assert(pages.added > 0 && pages.removed > 0);
  await page(["open", origin + "/surface"]);
  // The first capture after load paints the broken-image icon 3 px off; warm up first.
  await page(["screenshot", path.join(root, "surface-warm.png")]);
  const baseline = path.join(root, "surface-base.png");
  await page(["screenshot", baseline]);
  assert.equal((await page(["diff", "screenshot", "--baseline", baseline])).match, true);
  await page(["fill", "#paste", "a visible change"]);
  const changed = await page([
    "diff",
    "screenshot",
    "--baseline",
    baseline,
    "--output",
    path.join(root, "surface-diff.png"),
  ]);
  assert.equal(changed.match, false);
  assert(changed.mismatched > 0);
  assert.equal((await fs.stat(changed.output)).mode & 0o777, 0o600);
  log("diff snapshot/url/screenshot with a private highlighted difference image");
}

