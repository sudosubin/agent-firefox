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
  const metadata: SnapshotData["refs"] = {},
    gaps: SnapshotData["coverage"]["gaps"] = [];
  let truncated = frames.length > LIMITS.frames;
  const lines: string[] = [];
  let lastFrame = 0;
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

