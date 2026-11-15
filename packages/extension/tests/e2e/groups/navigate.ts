/** navigate: open/back/forward/reload/wait, frame. */
import assert from "node:assert/strict";
import {text, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {as, ref, origin, log} = context;
  const task = as("navigate");
  const coreId = (await task(["open", origin + "/app"])).id;
  const snapshot = await task(["snapshot", "-i"]);
  await task(["open", origin + "/next"]);
  assert.equal((await task(["get", "title"])).value, "Next");
  assert.equal((await task(["click", ref(snapshot, "Query")], false)).code, "stale_ref");
  await task(["back"]);
  await task(["forward"]);
  await task(["reload"]);
  await task(["wait", "--url", origin + "/next"]);
  await task(["wait", "--load", "load"]);
  const tab = await task(["tab", "new", origin + "/app"]);
  await task(["tab", coreId]);
  assert.equal((await task(["click", "@e999999"], false)).code, "stale_ref");
  await task(["tab", "close", tab.id]);
  await task(["tab", "new", origin + "/app"]);
  await task(["tab", "close"]);
  assert.equal((await task(["get", "url"], false)).code, "tab_gone");
  await task(["tab", coreId]);
  log("navigation/history/reload, URL/load waits, task tab selection/closure, stale refs");

  const page = as("surface");
  await page(["open", origin + "/surface"]);
  await page(["frame", "#sframe"]);
  await page(["click", "#frame-button"]);
  assert.equal(await text(page, "#frame-out"), "frame clicked");
  await page(["frame", "main"]);
  assert.equal(await text(page, "#out"), "idle");
  log("frame TARGET routes CSS selectors into an iframe; frame main returns");
}
