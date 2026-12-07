/** network: capture, routes, bodies, HAR, replay, plus emulation checked alongside routes. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {until} from "@extension-tests/e2e/driver";
import {text, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {as, origin, driver, log} = context;
  const task = as("network");
  await task(["open", origin + "/app"]);
  await task(["network", "requests", "--clear"]);
  await task(["click", "#request"]);
  await task(["wait", "--text", "Network OK"]);
  const traffic = await until(
    () => task(["network", "requests", "--filter", "/api?"]),
    (value) => value.requests.some((entry: any) => entry.state === "complete"),
  );
  assert.equal(traffic.requests[0].status, 201);
  assert.equal(traffic.coverage.complete, false);
  assert(!JSON.stringify(traffic).includes("network-secret"));
  assert.match(traffic.requests[0].url, /REDACTED/);
  await driver.page(origin + "/unowned");
  assert.equal((await task(["network", "requests", "--filter", "/unowned"])).requests.length, 0);
  // Metadata only outside network har start.
  assert.equal((await task(["network", "request", String(traffic.requests[0].id)])).body, null);
  await task(["network", "requests", "--clear"]);
  assert.equal((await task(["network", "requests"])).requests.length, 0);
  log("task-only real webRequest metadata, status/filter, query redaction and --clear");

  await verifyRoutes(context);
  await verifyArchive(context);
}

async function verifyRoutes(context: Context): Promise<void> {
  const {as, origin, root, log} = context;
  const page = as("extras");
  await page(["open", origin + "/agent?extras"]);
  await page(["network", "route", "*/api?route=*", "--body", '{"mock":true}']);
  await page(["click", "#fetch"]);
  await until(
    () => page(["get", "text", "#out"]),
    (value) => value.value === '{"mock":true}',
  );
  await page(["network", "route", "*/api?route=*", "--abort"]);
  await page(["click", "#fetch"]);
  await until(
    () => page(["get", "text", "#out"]),
    (value) => value.value === "failed",
  );
  assert.equal((await page(["network", "unroute"])).routes.length, 0);
  await page(["set", "offline", "on"]);
  await page(["click", "#fetch"]);
  await until(
    () => page(["get", "text", "#out"]),
    (value) => value.value === "failed",
  );
  await page(["set", "offline", "off"]);
  await page(["click", "#fetch"]);
  await until(
    () => page(["get", "text", "#out"]),
    (value) => value.value === '{"ok":true}',
  );
  await page(["set", "geo", "37.5", "127"]);
  await page(["click", "#geo"]);
  await until(
    () => page(["get", "text", "#out"]),
    (value) => value.value === "37.5,127",
  );
  // The profile-wide colour scheme override restyles pages asynchronously.
  const scheme = (color: string) =>
    until(
      async () => (await page(["get", "styles", "#scheme", "color"])).value,
      (value) => value === color,
    );
  await page(["set", "media", "dark"]);
  await scheme("rgb(255, 0, 0)");
  await page(["set", "media", "light"]);
  await scheme("rgb(0, 0, 0)");
  await page(["set", "media", "clear"]);
  await page(["set", "media", "--reduced-motion", "reduce"]);
  assert.equal((await page(["get", "styles", "#motion", "color"])).value, "rgb(0, 0, 255)");
  await page(["click", "#mm"]);
  assert.equal((await page(["get", "text", "#out"])).value, "true", "matchMedia agrees with CSS");
  await page(["set", "media", "--reduced-motion", "no-preference"]);
  assert.equal((await page(["get", "styles", "#motion", "color"])).value, "rgb(0, 0, 0)");
  await page(["set", "media", "clear"]);
  await page(["network", "har", "start"]);
  await page(["click", "#fetch"]);
  const captured = await until(
    () => page(["network", "requests", "--filter", "route=1"]),
    (value) => value.requests.some((entry: any) => entry.body?.captured > 0),
  );
  const entry = captured.requests.findLast((item: any) => item.body?.captured > 0);
  const detail = await page(["network", "request", String(entry.id)]);
  assert.equal(detail.body.text, '{"ok":true}');
  assert.equal(detail.body.mimeType, "application/json");
  assert(entry.requestHeaders.some((h: any) => h.name.toLowerCase() === "accept"));
  const pdf = path.join(root, "page.pdf");
  const printed = await page(["pdf", pdf]);
  assert.equal(printed.kind, "raster-full-page");
  const bytes = await fs.readFile(pdf);
  assert.equal(bytes.subarray(0, 8).toString(), "%PDF-1.4");
  assert(bytes.subarray(-6).toString().includes("%%EOF"));
  assert(bytes.length > 2000);
  await page(["set", "headers", '{"X-Agent-Test":"yes"}']);
  await page(["open", origin + "/echo-headers"]);
  assert.equal(JSON.parse((await page(["get", "text", "#headers"])).value)["x-agent-test"], "yes");
  const har = path.join(root, "session.har");
  assert((await page(["network", "har", "stop", har])).entries > 0);
  const parsed = JSON.parse(await fs.readFile(har, "utf8"));
  assert.equal(parsed.log.version, "1.2");
  assert(parsed.log.entries.some((entry: any) => entry.request.url.includes("/echo-headers")));
  assert(
    parsed.log.entries.some((entry: any) => entry.response.content.text === '{"ok":true}'),
    "HAR carries captured bodies",
  );
  assert.equal(
    (await page(["set", "viewport", "800", "600"], false)).code,
    "agent_window_required",
  );
  const win = await page(["tab", "new", origin + "/agent?window", "--window", "--label", "win"]);
  assert.equal(win.grouped, true);
  const sized = await page(["--tab", "win", "set", "viewport", "900", "640"]);
  assert(Math.abs(sized.viewport.width - 900) <= 16, JSON.stringify(sized));
  assert(Math.abs(sized.viewport.height - 640) <= 16, JSON.stringify(sized));
  await page(["tab", "close", "win"]);
  await page(["close"]);
  log(
    "network route abort/replace, offline, media, geolocation, headers, body capture, HAR, silent PDF, agent window viewport",
  );
}

async function verifyArchive(context: Context): Promise<void> {
  const {as, origin, root, log} = context;
  const traffic = as("traffic");
  await traffic(["open", origin + "/agent"]);
  await traffic(["network", "route", "*/api?route=1*", "--abort", "--resource-type", "fetch"]);
  await traffic(["click", "#fetch"]);
  await until(
    () => text(traffic, "#out"),
    (value) => value !== "idle",
  );
  assert.equal(await text(traffic, "#out"), "failed");
  await traffic(["network", "unroute"]);
  await traffic(["network", "har", "start"]);
  await traffic(["click", "#fetch-status"]);
  await until(
    () => text(traffic, "#out"),
    (value) => value.startsWith("201"),
  );
  const har = await traffic(["network", "har", "stop", path.join(root, "surface.har")]);
  const archive = JSON.parse(await fs.readFile(har.path, "utf8"));
  assert(
    archive.log.entries.some((entry: {request: {url: string}}) => /api/.test(entry.request.url)),
  );
  const requests = (await traffic(["network", "requests"])).requests;
  const api = requests.findLast((entry: {url: string}) => entry.url.includes("/api?route=1"));
  const replayed = await traffic(["network", "replay", String(api.id)]);
  assert.equal(replayed.status, 201);
  assert.equal(replayed.body, '{"ok":true}');
  assert.equal((await traffic(["tab", "keep", "live"])).keep, "live");
  assert.equal((await traffic(["tab", "keep", "throttled"])).keep, "throttled");
  log("route --resource-type, har start/stop, network replay and tab keep");
}
