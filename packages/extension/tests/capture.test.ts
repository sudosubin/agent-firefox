import {test, vi} from "vite-plus/test";
import assert from "node:assert/strict";
import {PROTOCOL, type Args, type Measurement, type Rpc} from "@extension/protocol/index";
import {capture, intersection, mapFrame, pixelRect} from "@extension/commands/capture/screenshot";
import {ContentBridge} from "@extension/runtime/page/bridge";
import {References} from "@extension/runtime/page/references";
import {errorCode} from "@extension-tests/helpers";

const measurement: Measurement = {
  documentId: "doc",
  width: 200,
  height: 200,
  viewportWidth: 100,
  viewportHeight: 100,
  scrollX: 0,
  scrollY: 0,
};
test("capture geometry maps scaled iframe viewport coordinates and rounds outward", () => {
  assert.deepEqual(
    intersection({x: -5, y: 1, width: 10, height: 8}, {x: 0, y: 0, width: 100, height: 100}),
    {x: 0, y: 1, width: 5, height: 8},
  );
  assert.equal(
    intersection({x: 101, y: 0, width: 2, height: 2}, {x: 0, y: 0, width: 100, height: 100}),
    null,
  );
  assert.deepEqual(
    mapFrame({x: 10, y: 20, width: 30, height: 40}, measurement, {
      ...measurement,
      content: {x: 50, y: 60, width: 50, height: 50},
    }),
    {x: 55, y: 70, width: 15, height: 20},
  );
  assert.deepEqual(pixelRect({x: 1.5, y: 2.5, width: 3, height: 4}), {
    x: 1,
    y: 2,
    width: 4,
    height: 5,
  });
});
function captureSetup() {
  let calls = 0,
    changeBefore = false,
    changedDoc = false;
  class Bridge extends ContentBridge {
    override async send<T>(_tab: number, _frame: number, command: string, args: Args): Promise<T> {
      if (command === "ping") return {documentId: changedDoc ? "new" : "doc"} as T;
      calls++;
      assert(command === "measure");
      if (calls > 1) assert.equal(args.localRef, "original-node");
      return {
        ...measurement,
        documentId: changedDoc ? "new" : "doc",
        localRef: "original-node",
        box: {x: changeBefore && calls > 1 ? 20 : 10, y: 10, width: 20, height: 10},
      } as T;
    }
  }
  const captureTab = vi.fn(async () => "data:image/png;base64,AA==");
  vi.stubGlobal("browser", {
    webNavigation: {getAllFrames: async () => [{frameId: 0, parentFrameId: -1}]},
    tabs: {captureTab},
  });
  const rpc: Rpc = {
    type: "rpc",
    protocol: PROTOCOL,
    id: "capture",
    session: "a",
    command: "screenshot",
    args: {selector: "#target"},
    timeout: 1000,
    deadline: Date.now() + 1000,
  };
  return {
    captureTab,
    rpc,
    run: (refs = new References(), nonce = "a") => capture(nonce, 42, rpc, new Bridge(), refs),
    move: () => {
      changeBefore = true;
    },
    navigate: () => {
      changedDoc = true;
    },
  };
}
test("element capture pins the original node before capture and never scrolls or grants input", async () => {
  const setup = captureSetup();
  const data = await setup.run();
  assert.equal(data.element, true);
  assert.equal(setup.captureTab.mock.calls.length, 1);
});
test("changed element geometry fails before capture instead of retrying", async () => {
  const setup = captureSetup();
  setup.move();
  await assert.rejects(setup.run(), errorCode("geometry_changed"));
  assert.equal(setup.captureTab.mock.calls.length, 0);
});
test("navigation during screenshot is rejected after exactly one capture", async () => {
  const setup = captureSetup();
  setup.captureTab.mockImplementation(async () => {
    setup.navigate();
    return "data:image/png;base64,AA==";
  });
  await assert.rejects(setup.run(), errorCode("document_changed"));
  assert.equal(setup.captureTab.mock.calls.length, 1);
});
test("annotation movement is detected with a bounded original-node geometry batch before capture", async () => {
  class Bridge extends ContentBridge {
    override async send<T>(_tab: number, _frame: number, command: string, args: Args): Promise<T> {
      if (command === "measure") return measurement as T;
      if (command === "snapshot")
        return {
          documentId: "doc",
          truncated: false,
          visited: 1,
          entries: [
            {
              localRef: "original",
              role: "button",
              name: "Target",
              depth: 0,
              states: [],
              box: {x: 10, y: 10, width: 20, height: 10},
            },
          ],
        } as T;
      assert.equal(command, "measureMany");
      assert.deepEqual(args.localRefs, ["original"]);
      assert.equal(args.documentId, "doc");
      return {documentId: "doc", boxes: [{x: 30, y: 10, width: 20, height: 10}]} as T;
    }
  }
  const captureTab = vi.fn();
  vi.stubGlobal("browser", {
    webNavigation: {getAllFrames: async () => [{frameId: 0, parentFrameId: -1}]},
    tabs: {captureTab},
  });
  const rpc: Rpc = {
    type: "rpc",
    protocol: PROTOCOL,
    id: "annotation",
    session: "a",
    command: "screenshot",
    args: {annotate: true},
    timeout: 1000,
    deadline: Date.now() + 1000,
  };
  await assert.rejects(
    capture("a", 42, rpc, new Bridge(), new References()),
    errorCode("geometry_changed"),
  );
  assert.equal(captureTab.mock.calls.length, 0);
});
test("cross-session screenshot refs fail closed before any browser capture", async () => {
  const setup = captureSetup(),
    refs = new References();
  const id = refs.add({nonce: "peer", tab: 42, frame: 0, documentId: "doc", localRef: "node"});
  setup.rpc.args.selector = "@" + id;
  await assert.rejects(setup.run(refs), errorCode("stale_ref"));
  assert.equal(setup.captureTab.mock.calls.length, 0);
});
