/** Accessibility snapshots: every frame's entries as refs and lines, plus --delta baselines. */
import {
  AgentError,
  LIMITS,
  encodedSize,
  type Args,
  type DocumentSnapshot,
  type Rect,
  type Rpc,
} from "@extension/protocol/index";
import type {ContentBridge} from "@extension/runtime/content-bridge";
import type {References} from "@extension/runtime/references";

interface SnapshotData extends Record<string, unknown> {
  snapshot: string;
  refs: Record<string, {role: string; name: string; frameId: number}>;
  source: "dom-aria";
  coverage: {
    complete: boolean;
    truncated: boolean;
    frames: number;
    gaps: {frameId: number; reason: string}[];
  };
}
export interface SnapshotObservation {
  data: SnapshotData;
  rows: [string, string][];
  documents: [number, string][];
  boxes: {ref: string; frame: number; box: Rect}[];
}
export async function snapshot(
  nonce: string,
  tab: number,
  rpc: Rpc,
  bridge: ContentBridge,
  refs: References,
): Promise<SnapshotObservation> {
  const frames = rpc.args.selector
    ? [{frameId: 0}]
    : (await browser.webNavigation.getAllFrames({tabId: tab})) || [];
  const rows: [string, string][] = [],
    documents: [number, string][] = [],
    boxes: SnapshotObservation["boxes"] = [];
  const metadata: SnapshotData["refs"] = {},
    gaps: SnapshotData["coverage"]["gaps"] = [];
  let truncated = frames.length > LIMITS.frames;
  for (const frame of frames.slice(0, LIMITS.frames)) {
    try {
      const data = await bridge.send<DocumentSnapshot>(
        tab,
        frame.frameId,
        "snapshot",
        rpc.args,
        rpc,
      );
      documents.push([frame.frameId, data.documentId]);
      truncated ||= data.truncated;
      for (const entry of data.entries) {
        const id = refs.add({
          nonce,
          tab,
          frame: frame.frameId,
          documentId: data.documentId,
          localRef: entry.localRef,
        });
        const line = `${"  ".repeat(Math.min(entry.depth + (frame.frameId ? 1 : 0), 30))}@${id} [${entry.role}] ${JSON.stringify(entry.name)}${entry.states.length ? " [" + entry.states.join(", ") + "]" : ""}`;
        rows.push([id, line]);
        metadata[id] = {role: entry.role, name: entry.name, frameId: frame.frameId};
        if (entry.box) boxes.push({ref: id, frame: frame.frameId, box: entry.box});
        if (rows.length >= LIMITS.snapshotRows) {
          truncated = true;
          break;
        }
      }
    } catch (cause) {
      gaps.push({
        frameId: frame.frameId,
        reason: cause instanceof AgentError ? cause.code : "frame_unavailable",
      });
    }
    if (rows.length >= LIMITS.snapshotRows) break;
  }
  if (!Object.keys(metadata).length && gaps.some((gap) => gap.frameId === 0))
    throw new AgentError(
      gaps[0].reason,
      "Main document cannot be observed; check host permissions or restricted page",
    );
  const lines: string[] = [];
  let lastFrame = 0;
  for (const [id, line] of rows) {
    const frame = metadata[id].frameId;
    if (frame !== lastFrame && frame !== 0) lines.push(`  [frame ${frame}]`);
    lines.push(line);
    lastFrame = frame;
  }
  documents.sort(([a], [b]) => a - b);
  return {
    data: {
      snapshot: lines.join("\n"),
      refs: metadata,
      source: "dom-aria",
      coverage: {complete: !truncated && !gaps.length, truncated, frames: frames.length, gaps},
    },
    rows,
    documents,
    boxes,
  };
}

interface Baseline {
  nonce: string;
  tab: number;
  scope: string;
  observation: SnapshotObservation;
  bytes: number;
}
/** Bounded, volatile baselines. No node recovery, persistence, or cross-session reuse. */
export class SnapshotHistory {
  private entries = new Map<string, Baseline>();
  private bytes = 0;
  generation = 0;

  clear(tab?: number, nonce?: string): void {
    this.generation++;
    for (const [key, entry] of this.entries)
      if (
        (tab === undefined || entry.tab === tab) &&
        (nonce === undefined || entry.nonce === nonce)
      )
        this.remove(key);
  }
  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(key);
  }
  render(
    nonce: string,
    tab: number,
    args: Args,
    current: SnapshotObservation,
    generation = this.generation,
  ): Record<string, unknown> {
    const key = nonce + ":" + tab;
    const previous = this.entries.get(key);
    const scope = JSON.stringify([
      current.documents,
      Boolean(args.interactive),
      Boolean(args.compact),
      args.depth ?? 16,
      args.selector ?? null,
    ]);
    const reason =
      generation !== this.generation
        ? "invalidated"
        : !current.data.coverage.complete
          ? "incomplete"
          : !previous
            ? "baseline_missing"
            : previous.scope !== scope
              ? "scope_changed"
              : undefined;
    let result: Record<string, unknown> = current.data;
    if (args.delta) {
      if (reason) result = {...current.data, delta: {kind: "full", reason}};
      else {
        const before = new Map(previous!.observation.rows),
          now = new Map(current.rows);
        const added = [...now.keys()].filter((id) => !before.has(id));
        const removed = [...before.keys()].filter((id) => !now.has(id));
        const updated = [...now.keys()].filter(
          (id) => before.has(id) && before.get(id) !== now.get(id),
        );
        const oldOrder = [...before.keys()].filter((id) => now.has(id));
        const newOrder = [...now.keys()].filter((id) => before.has(id));
        const moved = newOrder.filter((id, index) => oldOrder[index] !== id);
        const changed = new Set([...added, ...updated, ...moved]);
        const lines = [
          ...removed.map((id) => "- " + before.get(id)),
          ...current.rows
            .filter(([id]) => changed.has(id))
            .map(([id, line]) => (before.has(id) ? "~ " : "+ ") + line),
        ];
        result = {
          ...current.data,
          snapshot: lines.join("\n") || "(no changes)",
          refs: Object.fromEntries(
            Object.entries(current.data.refs).filter(([id]) => changed.has(id)),
          ),
          delta: {
            kind: "delta",
            changed: Boolean(lines.length),
            added,
            removed,
            updated,
            moved,
            total: now.size,
          },
        };
      }
    }
    this.remove(key);
    if (generation === this.generation && current.data.coverage.complete) {
      const entry = {nonce, tab, scope, observation: current, bytes: encodedSize(current)};
      if (entry.bytes <= LIMITS.snapshotHistoryBytes) {
        this.entries.set(key, entry);
        this.bytes += entry.bytes;
        while (
          this.entries.size > LIMITS.snapshotBaselines ||
          this.bytes > LIMITS.snapshotHistoryBytes
        )
          this.remove(this.entries.keys().next().value!);
      }
    }
    return result;
  }
}
