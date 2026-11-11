import {test} from "vite-plus/test";
import assert from "node:assert/strict";
import {LIMITS} from "@extension/protocol/index";
import {SnapshotHistory, type SnapshotObservation} from "@extension/runtime/snapshot";

const observed = (
  rows: [string, string][] = [["e1", "@e1 button One"]],
  documentId = "doc",
  complete = true,
): SnapshotObservation => ({
  rows,
  documents: [[0, documentId]],
  boxes: [],
  data: {
    snapshot: rows.map(([, line]) => line).join("\n"),
    refs: Object.fromEntries(rows.map(([id]) => [id, {role: "button", name: id, frameId: 0}])),
    source: "dom-aria",
    coverage: {complete, truncated: !complete, frames: 1, gaps: []},
  },
});

test("snapshot delta handles order changes without treating insertion shifts as moves", () => {
  const history = new SnapshotHistory();
  history.render(
    "a",
    1,
    {},
    observed([
      ["e1", "one"],
      ["e2", "two"],
    ]),
  );
  const inserted = history.render(
    "a",
    1,
    {delta: true},
    observed([
      ["e0", "zero"],
      ["e1", "one"],
      ["e2", "two"],
    ]),
  );
  assert.deepEqual((inserted.delta as {moved: string[]}).moved, []);
  const reordered = history.render(
    "a",
    1,
    {delta: true},
    observed([
      ["e0", "zero"],
      ["e2", "two"],
      ["e1", "one"],
    ]),
  );
  assert.deepEqual((reordered.delta as {moved: string[]}).moved, ["e2", "e1"]);
});
