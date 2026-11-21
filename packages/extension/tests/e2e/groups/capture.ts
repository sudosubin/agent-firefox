/** capture: element screenshots, vitals/a11y, trace/record. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {openParity, type Context} from "@extension-tests/e2e/context";

export async function verify(context: Context): Promise<void> {
  const {root, log} = context;
  const {task, ref} = await openParity(context, "parity-capture");
  const png = await task(["screenshot", "#switch", path.join(root, "element.png")]);
  assert.equal(png.element, true);
  assert.equal(png.width, png.rect.width);
  assert.equal(png.height, png.rect.height);
  const jpeg = await task([
    "screenshot",
    path.join(root, "element.jpg"),
    "--selector",
    "#switch",
    "--format",
    "jpeg",
    "--quality",
    "75",
  ]);
  const jpegBytes = await fs.readFile(jpeg.path);
  assert.equal(jpegBytes.readUInt16BE(0), 0xffd8);
  assert.equal(jpegBytes.readUInt16BE(jpegBytes.length - 2), 0xffd9);
  assert.equal(jpeg.width, png.width);
  assert.equal((await fs.stat(jpeg.path)).mode & 0o777, 0o600);
  assert.equal(
    (await task(["screenshot", jpeg.path, "--format", "jpeg"], false)).code,
    "output_exists",
  );
  const frame = await task(["screenshot", ref("Frame crop"), path.join(root, "frame.png")]);
  assert(frame.width > 100 && frame.width < 200);
  assert(frame.height > 20 && frame.height < 50);
  assert.equal(
    (
      await task(
        ["screenshot", "--selector", ref("Offscreen frame"), path.join(root, "offscreen.png")],
        false,
      )
    ).code,
    "target_outside_frame",
  );
  assert.equal(
    (
      await task(
        ["screenshot", "--selector", ref("Rotated frame"), path.join(root, "rotated.png")],
        false,
      )
    ).code,
    "unsupported_geometry",
  );
  const annotated = await task([
    "screenshot",
    path.join(root, "annotated.jpg"),
    "--selector",
    "#switch",
    "--annotate",
    "--format",
    "jpeg",
  ]);
  await fs.writeFile(
    path.join(root, "parity-images.json"),
    JSON.stringify({png, jpeg, frame, annotated}, null, 2),
  );
  assert(annotated.annotations.length > 0);
  const switchRef = Object.entries(annotated.refs).find(
    ([, data]) => (data as {name: string}).name === "Power switch",
  );
  assert(switchRef);
  await task(["click", "@" + switchRef[0]]);
  assert.equal((await task(["is", "checked", "#switch"])).checked, true);
  await task(["screenshot", path.join(root, "below.png"), "--selector", "#below"]);
  await task(["close"]);
  log(
    "parity: element PNG/JPEG, atomic output, cross-origin scaled iframe crop, geometry rejection and actionable annotations",
  );

  await verifySurface(context);
}

async function verifySurface(context: Context): Promise<void> {
  const {as, origin, root, log} = context;
  const page = as("surface");
  await page(["open", origin + "/surface"]);
  const vitals = await page(["vitals"]);
  assert.equal(typeof vitals.ttfb, "number");
  assert("lcp" in vitals && "cls" in vitals && "inp" in vitals);
  const audit = await page(["a11y"]);
  assert(audit.violations.some((rule: {id: string}) => rule.id === "image-alt"));
  assert.match(audit.engine, /^axe-core /);
  log("vitals from the performance timeline and axe-core a11y audit");

  await page(["trace", "start"]);
  await page(["reload"]);
  const trace = await page(["trace", "stop", path.join(root, "trace.json")]);
  assert(trace.events > 0);
  assert(JSON.parse(await fs.readFile(trace.path, "utf8")).traceEvents.length > 0);
  await page(["record", "start", path.join(root, "surface.webm")]);
  await page(["click", "#change"]);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const video = await page(["record", "stop"]);
  assert.equal(video.path, path.join(root, "surface.webm"));
  assert.equal((await fs.readFile(video.path)).readUInt32BE(0), 0x1a45dfa3);
  log("trace and WebM recording");
}
