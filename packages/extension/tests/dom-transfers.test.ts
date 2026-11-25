import {test, vi, type TestContext} from "vite-plus/test";
import assert from "node:assert/strict";
import {DomTransfers} from "@extension/content/transfers";
import {errorCode} from "@extension-tests/helpers";

class Anchor {
  href = "https://example.test/file";
  isConnected = true;
  hasAttribute(name: string) {
    return name === "href";
  }
}
function download(t: TestContext) {
  const anchor = new Anchor(),
    control = {generation: 0};
  vi.stubGlobal("HTMLAnchorElement", Anchor);
  vi.stubGlobal("location", {origin: "https://example.test"});
  const resolve = vi.fn(() => anchor as unknown as HTMLElement);
  const transfers = new DomTransfers("doc", resolve, () => control.generation);
  t.onTestFinished(async () => {
    await transfers.execute("download.abort", {token: "token"});
  });
  return {anchor, control, resolve, transfers};
}
const bound = {token: "token", documentId: "doc"};

test("download state stays bound to its document, kind, generation and original node", async (t) => {
  const {anchor, control, resolve, transfers} = download(t);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {headers: {"content-type": "application/test"}}),
    ),
  );
  assert.deepEqual(await transfers.execute("download.begin", {token: "token", selector: "#link"}), {
    documentId: "doc",
    token: "token",
    size: 3,
    type: "application/test",
  });
  await assert.rejects(
    transfers.execute("upload.chunk", {...bound, offset: 0}),
    errorCode("invalid_transfer"),
  );
  await assert.rejects(
    transfers.execute("download.chunk", {...bound, documentId: "other", offset: 0}),
    errorCode("stale_transfer"),
  );
  await transfers.execute("download.abort", {token: "other"});
  assert.deepEqual(await transfers.execute("download.chunk", {...bound, offset: 0}), {
    data: "AQID",
    offset: 0,
    size: 3,
  });
  assert.equal(resolve.mock.calls.length, 1);
  anchor.isConnected = false;
  await assert.rejects(
    transfers.execute("download.chunk", {...bound, offset: 0}),
    errorCode("stale_transfer"),
  );
  anchor.isConnected = true;
  await transfers.execute("download.begin", {token: "token"});
  control.generation++;
  await assert.rejects(
    transfers.execute("download.chunk", {...bound, offset: 0}),
    errorCode("stale_transfer"),
  );
});
test("download streaming cancels/releases its reader when control changes and leaves no pending stage", async (t) => {
  const {control, transfers} = download(t),
    cancel = vi.fn();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
      },
      cancel,
    }),
  );
  const fetch = vi.fn(async () => {
    control.generation++;
    return response;
  });
  vi.stubGlobal("fetch", fetch);
  await assert.rejects(
    transfers.execute("download.begin", {token: "token"}),
    errorCode("stale_transfer"),
  );
  assert.equal(cancel.mock.calls.length, 1);
  assert.equal(response.body!.locked, false);
  fetch.mockImplementationOnce(async () => new Response(new Uint8Array([2])));
  assert.equal((await transfers.execute("download.begin", {token: "token"})).size, 1);
});
test("upload commit consumes its token before page event handlers can throw", async (t) => {
  class Input {
    type = "file";
    multiple = false;
    isConnected = true;
    parentElement = null;
    files: File[] = [];
    hasAttribute() {
      return false;
    }
    getAttribute() {
      return null;
    }
    matches() {
      return false;
    }
    getRootNode() {
      return {host: null};
    }
    dispatchEvent() {
      throw new Error("page handler failed");
    }
  }
  class Transfer {
    files: File[] = [];
    items = {add: (file: File) => this.files.push(file)};
  }
  vi.stubGlobal("HTMLInputElement", Input);
  vi.stubGlobal("DataTransfer", Transfer);
  const input = new Input(),
    transfers = new DomTransfers(
      "doc",
      () => input as unknown as HTMLElement,
      () => 0,
    );
  t.onTestFinished(async () => {
    await transfers.execute("upload.abort", {token: "token"});
  });
  await transfers.execute("upload.begin", {
    token: "token",
    files: [{name: "data.txt", size: 2, type: "text/plain"}],
  });
  await transfers.execute("upload.chunk", {...bound, indexFile: 0, offset: 0, data: btoa("ab")});
  await assert.rejects(transfers.execute("upload.commit", bound), /page handler failed/);
  assert.equal(input.files.length, 1);
  await assert.rejects(transfers.execute("upload.commit", bound), errorCode("stale_transfer"));
});
