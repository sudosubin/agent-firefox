import {test} from "vite-plus/test";
import assert from "node:assert/strict";
import {LIMITS} from "@extension/protocol/index";
import {SnapshotHistory, type SnapshotObservation} from "@extension/runtime/snapshot";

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
