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
  assert.equal(pages.diff.identical, false);
  assert(pages.diff.additions > 0 && pages.diff.removals > 0);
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

/** Parity fixture: query JSON shape and scoped snapshot deltas. */
async function verifyParityQueries(context: Context): Promise<void> {
  const {as, origin, log, toggle} = context;
  const {task, tab} = await openParity(context, "parity");
  const peer = as("parity-peer");
  assert.equal((await task(["get", "title"])).title, "Fixture");
  assert.equal((await task(["get", "url"])).url, origin + "/parity");
  const text = await task(["get", "text", "#delta-change"]);
  assert.equal(text.text, text.value);
  const html = await task(["get", "html", "#rich"]);
  assert.equal(html.html, html.value);
  const styles = await task(["get", "styles", "#switch"]);
  assert.deepEqual(styles.styles, styles.value);
  const box = await task(["get", "box", "#switch"]);
  assert.equal(box.width, box.value.width);
  assert.equal((await task(["get", "count", "xpath=//main/h1"])).count, 1);
  assert.equal((await task(["get", "text", "xpath=//main/h1"])).text, "Parity fixture");
  assert.equal((await task(["get", "text", "xpath=//@id"], false)).code, "invalid_selector");
  await task(["find", "first", "xpath=//main/h1", "text"]);
  assert.equal(
    (await task(["find", "label", "Hidden accessible name", "count", "--exact"])).count,
    1,
  );
  assert.equal(
    (await task(["find", "role", "button", "count", "--name", "Save icon Document", "--exact"]))
      .count,
    1,
  );
  assert.equal(
    (await task(["find", "role", "button", "count", "--name", "Semantic hidden", "--exact"])).count,
    0,
  );
  assert.equal((await task(["is", "visible", "#semantic-hidden"])).visible, true);
  assert.equal((await task(["is", "enabled", "#inherited-disabled"])).enabled, false);
  assert.equal((await task(["click", "#inherited-disabled"], false)).code, "target_disabled");
  await task(["check", "#switch"]);
  assert.equal((await task(["is", "checked", "#switch"])).checked, true);
  await task(["uncheck", "#switch"]);
  assert.equal((await task(["is", "checked", "#switch"])).value, false);
  await task(["check", "#mixed"]);
  assert.equal((await task(["is", "checked", "#mixed"])).checked, true);
  await task(["check", "#decorated-label"]);
  assert.equal((await task(["is", "checked", "#decorated-label"])).checked, true);
  await task(["uncheck", "#decorated-label"]);
  assert.equal((await task(["check", "#disabled-label"], false)).code, "target_disabled");
  await task(["select", "#choice", "Spaced label"]);
  assert.equal((await task(["get", "value", "#choice"])).value, "spaced");
  assert.equal((await task(["select", "#choice", "forbidden"], false)).code, "option_not_found");
  assert.equal((await task(["get", "value", "#choice"])).value, "spaced");
  log(
    "parity: additive query JSON, XPath, hidden labels/image names, ARIA/label checked and disabled optgroup",
  );

  await task(["snapshot", "-i"]);
  const unchanged = await task(["snapshot", "-i", "--delta"]);
  assert.equal(unchanged.delta.kind, "delta");
  assert.equal(unchanged.delta.changed, false);
  assert.deepEqual(unchanged.refs, {});
  await task(["click", "#delta-change"]);
  const changed = await task(["snapshot", "-i", "--delta"]);
  assert.equal(changed.delta.kind, "delta");
  assert.match(changed.snapshot, /Updated delta name/);
  assert(changed.delta.updated.length > 0);
  await task(["click", "#delta-add"]);
  const added = await task(["snapshot", "-i", "--delta"]);
  const addedRef = Object.entries(added.refs).find(
    ([, data]) => (data as {name: string}).name === "Added delta item",
  );
  assert(addedRef);
  assert(added.delta.added.includes(addedRef[0]));
  await task(["click", "#delta-remove"]);
  const removed = await task(["snapshot", "-i", "--delta"]);
  assert(removed.delta.removed.includes(addedRef[0]));
  assert.equal((await task(["click", "@" + addedRef[0]], false)).code, "stale_ref");
  assert.equal((await task(["snapshot", "-i", "-c", "--delta"])).delta.reason, "scope_changed");
  // Another task's tab must be borrowed; borrowing without asking keeps this check popup-free.
  await toggle("#auto-borrow");
  await peer(["tab", "borrow", String(tab.nativeTabId)]);
  await toggle("#auto-borrow");
  assert.equal((await peer(["snapshot", "-i", "--delta"])).delta.reason, "baseline_missing");
  await peer(["close"]);
  await task(["reload"]);
  assert.equal((await task(["snapshot", "-i", "--delta"])).delta.kind, "full");
  await task(["tab", "new", origin + "/next"]);
  await task(["tab", String(tab.nativeTabId)]);
  assert.equal((await task(["snapshot", "-i", "--delta"])).delta.reason, "baseline_missing");
  await task(["close"]);
  log(
    "parity: scoped DOM snapshot delta, add/update/remove, stale refs, options/session/navigation/selection reset",
  );
}
