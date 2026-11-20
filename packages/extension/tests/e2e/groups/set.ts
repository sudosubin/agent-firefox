/** set: device and credentials (other emulation runs in the network group's route check). */
import assert from "node:assert/strict";
import {text, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {as, origin, log} = context;
  const device = as("device");
  await device(["open", origin + "/surface"]);
  assert.match((await device(["set", "device", "iphone-15"])).userAgent, /iPhone/);
  await device(["open", origin + "/echo-headers"]);
  assert.match(await text(device, "#headers"), /iPhone/);
  await device(["set", "device", "clear"]);
  await device(["set", "credentials", "agent", "s3cret"]);
  await device(["open", origin + "/basic"]);
  assert.equal(await text(device, "#auth"), "authorized");
  await device(["set", "credentials", "clear"]);
  await device(["close"]);
  log("set device (User-Agent preset) and set credentials (HTTP auth, in memory)");
}
