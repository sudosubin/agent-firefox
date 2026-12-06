/** Element geometry for screenshot clips and annotations. */
import {
  AgentError,
  LIMITS,
  type Args,
  type FrameGeometry,
  type Measurement,
} from "@extension/protocol/index";
import {ancestors, descendants, visible} from "@extension/content/dom";
import {DocumentRefs} from "@extension/content/refs";
import type {ContentHandlers} from "@extension/content/commands/types";

function measure(args: Args, refs: DocumentRefs): Measurement {
  let box, localRef;
  if (args.selector || args.localRef) {
    const element = refs.resolve(args);
    if (!visible(element))
      throw new AgentError("target_hidden", "Screenshot target is not visible");
    box = element.getBoundingClientRect().toJSON();
    localRef = refs.ref(element);
  }
  return {
    documentId: refs.documentId,
    width: Math.max(
      document.documentElement.scrollWidth,
      document.body?.scrollWidth || 0,
      innerWidth,
    ),
    height: Math.max(
      document.documentElement.scrollHeight,
      document.body?.scrollHeight || 0,
      innerHeight,
    ),
    viewportWidth: innerWidth,
    viewportHeight: innerHeight,
    scrollX,
    scrollY,
    ...(box ? {box, localRef} : {}),
  };
}
function frameGeometry(args: Args, refs: DocumentRefs): FrameGeometry {
  const owners = descendants(document.documentElement).filter(
    (element) =>
      ["iframe", "frame"].includes(element.localName) &&
      browser.runtime.getFrameId((element as HTMLIFrameElement).contentWindow) === args.frame,
  );
  if (owners.length !== 1)
    throw new AgentError("frame_unavailable", "Cannot identify the original iframe owner");
  const owner = owners[0];
  if (!visible(owner)) throw new AgentError("target_hidden", "Iframe is not visible");
  for (const node of ancestors(owner)) {
    const style = getComputedStyle(node);
    const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
    if (
      !matrix.is2D ||
      matrix.b !== 0 ||
      matrix.c !== 0 ||
      matrix.a <= 0 ||
      matrix.d <= 0 ||
      style.perspective !== "none"
    )
      throw new AgentError(
        "unsupported_geometry",
        "Rotated, skewed, mirrored or perspective iframe geometry is unsupported",
      );
  }
  const rect = owner.getBoundingClientRect(),
    style = getComputedStyle(owner);
  const left = parseFloat(style.paddingLeft) || 0,
    right = parseFloat(style.paddingRight) || 0;
  const top = parseFloat(style.paddingTop) || 0,
    bottom = parseFloat(style.paddingBottom) || 0;
  const sx = rect.width / owner.offsetWidth,
    sy = rect.height / owner.offsetHeight;
  return {
    ...measure({}, refs),
    content: {
      x: rect.x + (owner.clientLeft + left) * sx,
      y: rect.y + (owner.clientTop + top) * sy,
      width: (owner.clientWidth - left - right) * sx,
      height: (owner.clientHeight - top - bottom) * sy,
    },
  };
}
export const handlers: ContentHandlers = {
  measure: ({refs}, args) => measure(args, refs),
  frameGeometry: ({refs}, args) => frameGeometry(args, refs),
  measureMany: ({refs}, args) => {
    if (!Array.isArray(args.localRefs) || args.localRefs.length > LIMITS.annotations)
      throw new AgentError("invalid_arguments", "Too many annotation targets");
    return {
      documentId: refs.documentId,
      boxes: args.localRefs.map(
        (localRef) => measure({localRef, documentId: args.documentId}, refs).box,
      ),
    };
  },
};
