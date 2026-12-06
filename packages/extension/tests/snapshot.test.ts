import {test} from "vite-plus/test";
import assert from "node:assert/strict";
import {LIMITS} from "@extension/protocol/index";
import {SnapshotHistory, type SnapshotObservation} from "@extension/runtime/page/snapshot";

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

test("snapshot delta establishes a full baseline then emits only current changed refs", () => {
  const history = new SnapshotHistory();
  assert.deepEqual(history.render("a", 1, {delta: true}, observed()).delta, {
    kind: "full",
    reason: "baseline_missing",
  });
  const same = history.render("a", 1, {delta: true}, observed());
  assert.equal(same.snapshot, "(no changes)");
  assert.deepEqual(same.refs, {});
  const changed = history.render(
    "a",
    1,
    {delta: true},
    observed([
      ["e1", "@e1 button Updated"],
      ["e2", "@e2 button Added"],
    ]),
  );
  assert.deepEqual(changed.delta, {
    kind: "delta",
    changed: true,
    added: ["e2"],
    removed: [],
    updated: ["e1"],
    moved: [],
    total: 2,
  });
  const removed = history.render("a", 1, {delta: true}, observed([["e2", "@e2 button Added"]]));
  assert.match(String(removed.snapshot), /- @e1 button Updated/);
  assert.deepEqual(removed.refs, {});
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
test("snapshot baselines cannot cross session, tab, document or option scope", () => {
  const history = new SnapshotHistory();
  history.render("a", 1, {}, observed());
  assert.equal(
    (history.render("b", 1, {delta: true}, observed()).delta as {reason: string}).reason,
    "baseline_missing",
  );
  assert.equal(
    (history.render("a", 2, {delta: true}, observed()).delta as {reason: string}).reason,
    "baseline_missing",
  );
  assert.equal(
    (
      history.render("a", 1, {delta: true}, observed(undefined, "new-doc")).delta as {
        reason: string;
      }
    ).reason,
    "scope_changed",
  );
  assert.equal(
    (
      history.render("a", 1, {delta: true, compact: true}, observed(undefined, "new-doc"))
        .delta as {reason: string}
    ).reason,
    "scope_changed",
  );
  history.clear(1, "a");
  assert.equal(
    (history.render("b", 1, {delta: true}, observed()).delta as {kind: string}).kind,
    "delta",
  );
  assert.equal(
    (history.render("a", 1, {delta: true}, observed()).delta as {reason: string}).reason,
    "baseline_missing",
  );
});
test("incomplete or invalidated snapshots never produce false removals or poison a baseline", () => {
  const history = new SnapshotHistory();
  history.render("a", 1, {}, observed());
  const generation = history.generation;
  history.clear();
  assert.deepEqual(history.render("a", 1, {delta: true}, observed(), generation).delta, {
    kind: "full",
    reason: "invalidated",
  });
  assert.equal(
    (history.render("a", 1, {delta: true}, observed()).delta as {reason: string}).reason,
    "baseline_missing",
  );
  assert.deepEqual(history.render("a", 1, {delta: true}, observed([], "doc", false)).delta, {
    kind: "full",
    reason: "incomplete",
  });
  assert.equal(
    (history.render("a", 1, {delta: true}, observed()).delta as {reason: string}).reason,
    "baseline_missing",
  );
});
test("snapshot history count and byte budgets evict rather than retain unbounded state", () => {
  const history = new SnapshotHistory();
  for (let tab = 0; tab <= LIMITS.snapshotBaselines; tab++)
    history.render("a", tab, {}, observed());
  assert.equal(
    (history.render("a", 0, {delta: true}, observed()).delta as {reason: string}).reason,
    "baseline_missing",
  );
  history.render("huge", 1, {}, observed([["e1", "x".repeat(LIMITS.snapshotHistoryBytes)]]));
  assert.equal(
    (history.render("huge", 1, {delta: true}, observed()).delta as {reason: string}).reason,
    "baseline_missing",
  );
});
