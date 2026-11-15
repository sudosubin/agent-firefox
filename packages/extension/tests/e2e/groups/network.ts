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

