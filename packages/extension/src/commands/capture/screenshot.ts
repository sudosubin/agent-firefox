import {
  AgentError,
  LIMITS,
  type Args,
  type FrameGeometry,
  type Measurement,
  type Rect,
  type Rpc,
  validateScreenshot,
} from "@extension/protocol/index";
import type {ContentBridge} from "@extension/runtime/content-bridge";
import {snapshot} from "@extension/runtime/snapshot";
import type {References} from "@extension/runtime/references";

export function intersection(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y),
    right = Math.min(a.x + a.width, b.x + b.width),
    bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? {x, y, width: right - x, height: bottom - y} : null;
}
function sameBox(a: Rect, b: Rect): boolean {
  return ["x", "y", "width", "height"].every(
    (key) => Math.abs(a[key as keyof Rect] - b[key as keyof Rect]) < 0.01,
  );
}
export function pixelRect(box: Rect): Rect {
  return {
    x: Math.floor(box.x),
    y: Math.floor(box.y),
    width: Math.ceil(box.x + box.width) - Math.floor(box.x),
    height: Math.ceil(box.y + box.height) - Math.floor(box.y),
  };
}

