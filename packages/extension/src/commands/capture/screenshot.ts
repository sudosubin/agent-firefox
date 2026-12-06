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
import type {ContentBridge} from "@extension/runtime/page/bridge";
import {snapshot} from "@extension/runtime/page/snapshot";
import type {References} from "@extension/runtime/page/references";
import {frameGap, framesOf} from "@extension/runtime/page/bridge";

export function intersection(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y),
    right = Math.min(a.x + a.width, b.x + b.width),
    bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? {x, y, width: right - x, height: bottom - y} : null;
}
export function mapFrame(box: Rect, child: Measurement, owner: FrameGeometry): Rect {
  const sx = owner.content.width / child.viewportWidth,
    sy = owner.content.height / child.viewportHeight;
  return {
    x: owner.content.x + box.x * sx,
    y: owner.content.y + box.y * sy,
    width: box.width * sx,
    height: box.height * sy,
  };
}
function sameBox(a: Rect, b: Rect): boolean {
  return (["x", "y", "width", "height"] as const).every((key) => Math.abs(a[key] - b[key]) < 0.01);
}
export function pixelRect(box: Rect): Rect {
  return {
    x: Math.floor(box.x),
    y: Math.floor(box.y),
    width: Math.ceil(box.x + box.width) - Math.floor(box.x),
    height: Math.ceil(box.y + box.height) - Math.floor(box.y),
  };
}

export async function capture(
  nonce: string,
  tab: number,
  rpc: Rpc,
  bridge: ContentBridge,
  refs: References,
): Promise<Record<string, unknown>> {
  validateScreenshot(rpc.args);
  const frames = await framesOf(tab);
  const measurements = new Map<number, {data: Measurement; args: Args}>();
  const owners = new Map<number, {parent: number; data: FrameGeometry}>();
  const documents = new Map<number, string>();
  const remember = (frame: number, documentId: string) => {
    if (documents.has(frame) && documents.get(frame) !== documentId)
      throw new AgentError("document_changed", "Document changed during screenshot preparation");
    documents.set(frame, documentId);
  };
  async function measure(frame: number, args: Args = {}): Promise<Measurement> {
    const data = await bridge.send<Measurement>(tab, frame, "measure", args, rpc);
    remember(frame, data.documentId);
    measurements.set(frame, {data, args});
    return data;
  }
  let target: {frame: number; data: Measurement} | undefined;
  if (rpc.args.selector !== undefined) {
    const directed = refs.target(nonce, tab, rpc.args);
    const data = await measure(directed.frame, directed.args);
    const bound: Args = {localRef: data.localRef, documentId: data.documentId};
    measurements.set(directed.frame, {data, args: bound});
    target = {frame: directed.frame, data};
  }
  const root = measurements.get(0)?.data || (await measure(0));
  /** In root document pixels; null only when CLIP and the box is outside an iframe viewport. */
  async function toRoot(frame: number, initial: Rect, clip: true): Promise<Rect | null>;
  async function toRoot(frame: number, initial: Rect, clip: false): Promise<Rect>;
  async function toRoot(frame: number, initial: Rect, clip: boolean): Promise<Rect | null> {
    let box = initial,
      current = frame;
    const seen = new Set<number>();
    while (current !== 0) {
      if (seen.has(current) || seen.size >= LIMITS.frames)
        throw new AgentError("frame_unavailable", "Invalid iframe chain");
      seen.add(current);
      const child = measurements.get(current)?.data || (await measure(current));
      const visible = intersection(box, {
        x: 0,
        y: 0,
        width: child.viewportWidth,
        height: child.viewportHeight,
      });
      if (!visible) {
        if (clip) return null;
        throw new AgentError(
          "target_outside_frame",
          "Element is outside its iframe viewport; scroll explicitly first",
        );
      }
      if (!clip && !sameBox(visible, box))
        throw new AgentError(
          "target_outside_frame",
          "Element is clipped by its iframe viewport; scroll explicitly first",
        );
      const info = frames.find((item) => item.frameId === current);
      if (!info || info.parentFrameId < 0)
        throw new AgentError("frame_unavailable", "Original iframe is unavailable");
      let owner = owners.get(current);
      if (!owner) {
        const data = await bridge.send<FrameGeometry>(
          tab,
          info.parentFrameId,
          "frameGeometry",
          {frame: current},
          rpc,
        );
        remember(info.parentFrameId, data.documentId);
        owner = {parent: info.parentFrameId, data};
        owners.set(current, owner);
        if (!measurements.has(owner.parent)) measurements.set(owner.parent, {data, args: {}});
      }
      box = mapFrame(visible, child, owner.data);
      current = owner.parent;
    }
    return {...box, x: box.x + root.scrollX, y: box.y + root.scrollY};
  }
  let rect = target
    ? await toRoot(target.frame, target.data.box!, false)
    : rpc.args.full
      ? {x: 0, y: 0, width: root.width, height: root.height}
      : {x: root.scrollX, y: root.scrollY, width: root.viewportWidth, height: root.viewportHeight};
  const bounds = intersection(rect, {x: 0, y: 0, width: root.width, height: root.height});
  if (!bounds || (target && !sameBox(rect, bounds)))
    throw new AgentError(
      "target_outside_capture",
      "Element extends outside the capturable document",
    );
  rect = pixelRect(bounds);
  if (
    ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
    rect.width < 1 ||
    rect.height < 1 ||
    rect.width * rect.height > LIMITS.screenshotPixels
  )
    throw new AgentError("capture_too_large", "Capture exceeds the 16-megapixel limit");
  const annotations: {ref: string; box: Rect}[] = [];
  const metadata: Record<string, unknown> = {};
  const annotationGeometry = new Map<
    number,
    {documentId: string; targets: {localRef: string; box: Rect}[]}
  >();
  let annotationsCoverage: Record<string, unknown> | undefined;
  if (rpc.args.annotate) {
    const observed = await snapshot(
      nonce,
      tab,
      {...rpc, args: {interactive: true, annotate: true}},
      bridge,
      refs,
    );
    for (const [frame, id] of observed.documents) remember(frame, id);
    const gaps: {frameId: number; reason: string}[] = [...observed.data.coverage.gaps];
    for (const item of observed.boxes) {
      if (annotations.length >= LIMITS.annotations) break;
      try {
        const box = await toRoot(item.frame, item.box, true);
        const clipped = box && intersection(box, rect);
        if (!clipped || clipped.width < 2 || clipped.height < 2) continue;
        const directed = refs.target(nonce, tab, {selector: "@" + item.ref});
        let group = annotationGeometry.get(item.frame);
        if (!group) {
          group = {documentId: directed.args.documentId!, targets: []};
          annotationGeometry.set(item.frame, group);
        }
        group.targets.push({localRef: directed.args.localRef!, box: item.box});
        annotations.push({
          ref: "@" + item.ref,
          box: {
            x: clipped.x - rect.x,
            y: clipped.y - rect.y,
            width: clipped.width,
            height: clipped.height,
          },
        });
        metadata[item.ref] = observed.data.refs[item.ref];
      } catch (cause) {
        if (cause instanceof AgentError && cause.code === "document_changed") throw cause;
        gaps.push(frameGap(item.frame, cause));
      }
    }
    annotationsCoverage = {
      complete:
        observed.data.coverage.complete && !gaps.length && annotations.length < LIMITS.annotations,
      truncated: observed.data.coverage.truncated || annotations.length >= LIMITS.annotations,
      gaps,
    };
  }
  async function verify(): Promise<void> {
    for (const [frame, before] of measurements) {
      const after = await bridge.send<Measurement>(tab, frame, "measure", before.args, rpc);
      if (after.documentId !== before.data.documentId)
        throw new AgentError("document_changed", "Document changed during capture");
      if (
        (
          ["scrollX", "scrollY", "viewportWidth", "viewportHeight", "width", "height"] as const
        ).some((key) => after[key] !== before.data[key]) ||
        (before.data.box && (!after.box || !sameBox(before.data.box, after.box)))
      )
        throw new AgentError(
          "geometry_changed",
          "Scroll, viewport or element geometry changed during capture",
        );
    }
    for (const [child, owner] of owners) {
      const after = await bridge.send<FrameGeometry>(
        tab,
        owner.parent,
        "frameGeometry",
        {frame: child},
        rpc,
      );
      if (after.documentId !== owner.data.documentId || !sameBox(after.content, owner.data.content))
        throw new AgentError("geometry_changed", "Iframe geometry changed during capture");
    }
    for (const [frame, group] of annotationGeometry) {
      const after = await bridge.send<{documentId: string; boxes: Rect[]}>(
        tab,
        frame,
        "measureMany",
        {documentId: group.documentId, localRefs: group.targets.map((item) => item.localRef)},
        rpc,
      );
      if (after.documentId !== group.documentId)
        throw new AgentError("document_changed", "Annotation document changed during capture");
      if (
        after.boxes.length !== group.targets.length ||
        group.targets.some((item, index) => !sameBox(item.box, after.boxes[index]))
      )
        throw new AgentError("geometry_changed", "Annotation geometry changed during capture");
    }
    for (const [frame, documentId] of documents) {
      // The ping itself is the probe: a missing script means the document changed.
      const after = await bridge
        .send<{documentId: string}>(tab, frame, "ping", {}, rpc, true)
        .catch(() => ({documentId: ""}));
      if (after.documentId !== documentId)
        throw new AgentError("document_changed", "Observed frame changed during capture");
    }
  }
  await verify();
  const format = rpc.args.format || "png";
  let data = await browser.tabs.captureTab(tab, {
    format,
    scale: 1,
    ...(rpc.args.quality !== undefined ? {quality: rpc.args.quality} : {}),
    ...(target || rpc.args.full ? {rect} : {}),
  });
  if (data.length - data.indexOf(",") - 1 > LIMITS.screenshotBase64)
    throw new AgentError("capture_too_large", "Image exceeds transfer limit");
  if (rpc.args.annotate) data = await annotate(data, annotations, format, rpc.args.quality ?? 92);
  await verify();
  const base64 = data.slice(data.indexOf(",") + 1);
  if (base64.length > LIMITS.screenshotBase64)
    throw new AgentError("capture_too_large", "Image exceeds transfer limit");
  return {
    base64,
    fullPage: Boolean(rpc.args.full),
    scale: 1,
    ...(rpc.args.format ? {format} : {}),
    ...(target ? {element: true, rect} : {}),
    ...(rpc.args.annotate ? {annotations, refs: metadata, annotationsCoverage} : {}),
  };
}
async function annotate(
  data: string,
  annotations: {ref: string; box: Rect}[],
  format: "png" | "jpeg",
  quality: number,
): Promise<string> {
  const bitmap = await createImageBitmap(await (await fetch(data)).blob());
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new AgentError("capture_failed", "Canvas is unavailable");
    context.drawImage(bitmap, 0, 0);
    context.font = "bold 12px sans-serif";
    context.lineWidth = 2;
    for (const {ref, box} of annotations) {
      context.strokeStyle = "#005fcc";
      context.strokeRect(box.x, box.y, box.width, box.height);
      const width = context.measureText(ref).width + 8;
      const x = Math.max(0, Math.min(canvas.width - width, box.x)),
        y = Math.max(0, Math.min(canvas.height - 18, box.y));
      context.fillStyle = "#005fcc";
      context.fillRect(x, y, width, 18);
      context.fillStyle = "white";
      context.fillText(ref, x + 4, y + 13);
    }
    return canvas.toDataURL("image/" + format, quality / 100);
  } finally {
    bitmap.close();
  }
}
