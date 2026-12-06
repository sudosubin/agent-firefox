/** data: extract, transfers, container isolation, cookies/storage CRUD, state save/load. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {text, transfers, type Context} from "@extension-tests/e2e/context";
import {crossOrigin} from "@extension-tests/e2e/parity-fixture";

export async function verify(context: Context): Promise<void> {
  const {run, as, ref, origin, root, fixture, files, log} = context;
  const task = as("data");
  const coreId = (await task(["open", origin + "/app"])).id;
  const snapshot = await task(["snapshot", "-i"]);

  const table = await task(["extract", "table", "#data"]);
  assert.deepEqual(table.headers, ["Name", "Value"]);
  assert.deepEqual(table.rows, [
    ["Alpha", "1"],
    ["Beta", "=2+2"],
  ]);
  assert.equal(table.coverage.source, "loaded-dom-only");
  assert.match((await task(["extract", "table", "#data", "--format", "csv"])).csv, /'=2\+2/);
  assert.deepEqual((await task(["extract", "list", "#items"])).items, ["First", "Second"]);
  await task([
    "batch",
    JSON.stringify([
      ["fill", "#query", "batch"],
      ["click", "#submit"],
      ["wait", "--text", "Submitted: batch"],
    ]),
  ]);
  const failedBatch = await task(
    [
      "batch",
      "--bail",
      JSON.stringify([
        ["fill", "#query", "once"],
        ["click", "#missing"],
        ["fill", "#query", "twice"],
      ]),
    ],
    false,
  );
  assert.equal(failedBatch.code, "batch_failed");
  assert.equal(failedBatch.details.completed, 1);
  assert.equal(failedBatch.details.results.length, 2);
  assert.equal((await task(["get", "value", "#query"])).value, "once");
  assert.equal(
    (
      await task(
        [
          "batch",
          JSON.stringify([
            ["fill", "#query", "bad"],
            ["eval", "bad()"],
          ]),
        ],
        false,
      )
    ).code,
    "invalid_arguments",
  );
  assert.equal((await task(["get", "value", "#query"])).value, "once");
  log("loaded-DOM table/list JSON and safe CSV, batch preflight and stop-without-rollback");

  const {upload, secondFile} = files;
  await task(["upload", "#upload", upload, secondFile]);
  await task(["wait", "--text", "sample.bin"]);
  const uploaded = JSON.parse((await task(["get", "text", "#upload-result"])).value);
  assert.equal(uploaded.length, 2);
  assert.equal(uploaded[0].sha, createHash("sha256").update(fixture.bytes).digest("hex"));
  assert.equal(uploaded[1].name, "한글.txt");
  assert.equal(
    (await task(["upload", "#single-upload", upload, secondFile], false)).code,
    "unsupported_target",
  );
  assert.equal((await task(["upload", "#disabled-upload", upload], false)).code, "target_disabled");
  assert.equal((await task(["upload", "#fieldset-upload", upload], false)).code, "target_disabled");
  await task(["upload", ref(snapshot, "Frame files"), secondFile]);
  const downloadedPath = path.join(root, "download.bin");
  await task(["download", "#download", downloadedPath]);
  assert.deepEqual(await fs.readFile(downloadedPath), fixture.bytes);
  assert.equal((await fs.stat(downloadedPath)).mode & 0o777, 0o600);
  const gets = fixture.requests;
  assert.equal(
    (await task(["download", "#download", downloadedPath], false)).code,
    "output_exists",
  );
  assert.equal(fixture.requests, gets);
  assert.equal(
    (await task(["download", "#cross-download", path.join(root, "cross.bin")], false)).code,
    "unsupported_download",
  );
  assert.equal(fsSync.existsSync(path.join(root, "cross.bin")), false);
  log("chunked binary/multiple/hidden/iframe file upload and private atomic same-origin download");

  const {wire, stageUpload, wireError} = transfers(context, "data");
  const stagedToken = await stageUpload("x.txt", 1);
  const chunk = {indexFile: 0, offset: 0, data: "eA=="};
  await as("rival")(["open", origin + "/app"]);
  await wireError("upload.chunk", {token: stagedToken, ...chunk}, "stale_transfer", "rival");
  await task(["click", "#replace-upload"]);
  await wireError("upload.chunk", {token: stagedToken, ...chunk});
  await wire("upload.abort", {token: stagedToken});
  await run(["--session", "rival", "close"]);
  const single = await stageUpload("single.txt", 1);
  await wireError("upload.chunk", {token: single, ...chunk, offset: 1}, "invalid_chunk");
  assert((await wire("upload.chunk", {token: single, ...chunk})).success);
  assert((await wire("upload.commit", {token: single})).success);
  await wireError("upload.commit", {token: single});
  const switching = await stageUpload("selection.txt");
  const extra = await task(["tab", "new", origin + "/app"]);
  await task(["tab", coreId]);
  await wireError("upload.commit", {token: switching});
  await task(["tab", "close", extra.id]);
  const navigating = await stageUpload("navigation.txt");
  await task(["reload"]);
  await wireError("upload.commit", {token: navigating});
  log(
    "transfer tokens reject cross-session/replaced/navigated/switched targets, bad chunks and commit replay",
  );

  await verifyContainers(context);
  await verifyState(context);
}

async function verifyContainers(context: Context): Promise<void> {
  const {run, as, origin, root, log} = context;
  const ca = (await run(["containers", "create", "AF test A"])).container.cookieStoreId;
  const cb = (await run(["containers", "create", "AF test B"])).container.cookieStoreId;
  for (const [name, container, value] of [
    ["a", ca, "alpha"],
    ["b", cb, "beta"],
  ]) {
    await as(name, "--container", container)(["open", origin + "/state"]);
    assert.equal(
      (await as(name, "--container", container)(["get", "text", "#state-output"])).value,
      "empty",
    );
    await as(name, "--container", container)(["fill", "#state-value", value]);
    await as(name, "--container", container)(["click", "#save-state"]);
  }
  await as("a", "--container", ca)(["reload"]);
  assert.equal((await as("a", "--container", ca)(["get", "text", "#state-output"])).value, "alpha");
  assert.match(
    (await as("a", "--container", ca)(["get", "text", "#cookie-output"])).value,
    /alpha/,
  );
  assert.equal(
    (await run(["--session", "a", "--container", cb, "get", "url"], false)).code,
    "container_mismatch",
  );
  assert.equal(
    (await run(["--session", "missing", "--container", "not-existing", "open", origin], false))
      .code,
    "container_not_found",
  );
  log(
    "existing container reuse, same-origin cookie/localStorage separation, no container fallback",
  );
  for (const [name, container, value] of [
    ["a", ca, "alpha"],
    ["b", cb, "beta"],
  ]) {
    await as(
      name,
      "--container",
      container,
    )(["cookies", "set", JSON.stringify({name: "af-cli", value, path: "/", httpOnly: true})]);
    await as(name, "--container", container)(["storage", "local", "set", "cli-state", value]);
  }
  assert.equal(
    (await as("a", "--container", ca)(["cookies", "get", "af-cli"])).cookies[0].value,
    "alpha",
  );
  assert.equal(
    (await as("b", "--container", cb)(["cookies", "get", "af-cli"])).cookies[0].value,
    "beta",
  );
  assert.equal(
    (await as("a", "--container", ca)(["storage", "local", "get", "cli-state"])).value,
    "alpha",
  );
  assert.equal(
    (await as("b", "--container", cb)(["storage", "local", "get", "cli-state"])).value,
    "beta",
  );
  await as("a", "--container", ca)(["storage", "session", "set", "one-tab", "yes"]);
  assert.equal(
    (await as("a", "--container", ca)(["storage", "session", "get", "one-tab"])).value,
    "yes",
  );
  await as(
    "a",
    "--container",
    ca,
  )(["download", "#cookie-download", path.join(root, "cookie-a.txt")]);
  const cookieEcho = await fs.readFile(path.join(root, "cookie-a.txt"), "utf8");
  assert.match(cookieEcho, /af-cli=alpha/);
  assert(!cookieEcho.includes("beta"));
  await as("a", "--container", ca)(["cookies", "clear", "af-cli"]);
  assert.equal((await as("a", "--container", ca)(["cookies", "get", "af-cli"])).cookies.length, 0);
  assert.equal(
    (await as("b", "--container", cb)(["cookies", "get", "af-cli"])).cookies[0].value,
    "beta",
  );
  await as("a", "--container", ca)(["storage", "local", "clear", "cli-state"]);
  assert.equal(
    (await as("a", "--container", ca)(["storage", "local", "get", "cli-state"])).value,
    null,
  );
  log("cookie/local/session-storage CRUD and authenticated download preserve container isolation");
}

async function verifyState(context: Context): Promise<void> {
  const {as, origin, log} = context;
  const state = as("state-save");
  await state(["open", origin + "/state"]);
  await state(["storage", "local", "set", "af-test", "saved-value"]);
  await state(["cookies", "set", "af-test", "saved-value"]);
  const saved = await state(["state", "save", "fixture-state"]);
  assert.equal((await fs.stat(saved.path)).mode & 0o777, 0o600);
  assert((await state(["state", "list"])).states.includes("fixture-state"));
  await state(["storage", "local", "clear"]);
  await state(["cookies", "clear"]);
  await state(["reload"]);
  assert.equal(await text(state, "#state-output"), "empty");
  const restored = await state(["state", "load", "fixture-state"]);
  assert(restored.cookies >= 1 && restored.storageKeys >= 1);
  await state(["reload"]);
  assert.equal(await text(state, "#state-output"), "saved-value");
  await state(["open", crossOrigin(origin) + "/surface"]);
  assert.equal(
    (await state(["state", "load", "fixture-state"], false)).code,
    "state_origin_mismatch",
  );
  await state(["state", "clear", "fixture-state"]);
  await state(["close"]);
  log("state save/load/list/clear: private file, same-origin restore only");
}
