/** Element actions, keyboard, pointer, touch and clipboard input (synthetic DOM events). */
import {AgentError, type Args} from "@extension/protocol/index";
import {enabled, normalize} from "@extension/content/dom";
import {checkedState, checkedTarget, role} from "@extension/content/aria";
import {
  SYNTHETIC,
  actionable,
  drag,
  pointer,
  select,
  type Point,
} from "@extension/content/dom-input";
import {press, typeText} from "@extension/content/keyboard";
import {edit, textControl} from "@extension/content/dom-edit";
import {
  onElement,
  onFocused,
  type ContentContext,
  type ContentHandlers,
  type TargetHandler,
} from "@extension/content/commands/types";

interface Action {
  ctx: ContentContext;
  args: Args;
  element: HTMLElement;
  point: Point;
  /** Throws if a human took control since the action started. */
  assert: () => void;
}
/** An element action that first scrolls the target into view and checks it can take input. */
function actionableThen(
  run: (action: Action) => object | Promise<object>,
  options: {editing?: boolean; needsEnabled?: boolean} = {},
): TargetHandler {
  return onElement(async (ctx, args, element) => {
    const generation = ctx.control.capture();
    const point = await actionable(element, options);
    ctx.control.assert(generation);
    return run({ctx, args, element, point, assert: () => ctx.control.assert(generation)});
  });
}
const clicked = {applied: true, ...SYNTHETIC, businessSuccess: "not-verified"};
const HOVER = [
  "pointerover",
  "pointerenter",
  "mouseover",
  "mouseenter",
  "pointermove",
  "mousemove",
];
const fill = (typed: boolean) =>
  actionableThen(
    ({element, args, assert}) => {
      element.focus();
      return edit(element, args.text!, typed, assert);
    },
    {editing: true},
  );
const setChecked = (checked: boolean) =>
  actionableThen(({ctx, element}) => {
    const target = checkedTarget(element);
    if (!target)
      throw new AgentError(
        "unsupported_target",
        "Expected a native or ARIA checked control or its label",
      );
    if (!enabled(target))
      throw new AgentError("target_disabled", "Checked control is disabled or inert");
    if (
      !checked &&
      ((target instanceof HTMLInputElement && target.type === "radio") ||
        ["radio", "menuitemradio"].includes(role(target) || ""))
    )
      throw new AgentError("unsupported_target", "A radio cannot be unchecked by clicking");
    if (checkedState(target) !== checked) ctx.control.click(element);
    if (!target.isConnected || checkedState(target) !== checked)
      throw new AgentError("edit_not_applied", "Page did not retain the checked state", "unknown");
    return {applied: true, checked, ...SYNTHETIC};
  });
const key = (phase: "press" | "keydown" | "keyup") =>
  onFocused((ctx, args, element) => press(element, args.key!, ctx.control, phase));

const BUTTONS: Record<string, number> = {left: 0, middle: 1, right: 2};
/** This document's virtual mouse (one content script per document). */
const mouse = {
  position: {x: 0, y: 0},
  over: null as Element | null,
  pressed: null as Element | null,
};
function mouseInput(ctx: ContentContext, args: Args): object {
  const generation = ctx.control.capture();
  const values = args.values || [];
  const at = () => document.elementFromPoint(mouse.position.x, mouse.position.y) || document.body;
  if (args.action === "move") {
    mouse.position = {x: Number(values[0]), y: Number(values[1])};
    const target = at();
    if (target !== mouse.over) {
      if (mouse.over) {
        pointer(mouse.over, "pointerout", mouse.position);
        pointer(mouse.over, "mouseout", mouse.position);
      }
      pointer(target, "pointerover", mouse.position);
      pointer(target, "mouseover", mouse.position);
      mouse.over = target;
    }
    pointer(target, "pointermove", mouse.position);
    pointer(target, "mousemove", mouse.position);
    return {applied: true, ...SYNTHETIC, at: mouse.position, target: target.localName};
  }
  const button = BUTTONS[values[0] || "left"] ?? 0;
  const target = at();
  ctx.control.assert(generation);
  if (args.action === "down") {
    pointer(target, "pointerdown", mouse.position, {
      button,
      buttons: 1 << button,
    });
    pointer(target, "mousedown", mouse.position, {
      button,
      buttons: 1 << button,
    });
    mouse.pressed = target;
    return {applied: true, ...SYNTHETIC, at: mouse.position};
  }
  if (args.action === "up") {
    pointer(target, "pointerup", mouse.position, {button});
    pointer(target, "mouseup", mouse.position, {button});
    if (mouse.pressed === target && button === 0) ctx.control.click(target as HTMLElement);
    else if (mouse.pressed === target && button === 2)
      pointer(target, "contextmenu", mouse.position, {button});
    mouse.pressed = null;
    return {applied: true, ...SYNTHETIC, at: mouse.position};
  }
  const [dy, dx] = [Number(values[0]), Number(values[1] || 0)];
  const proceed = target.dispatchEvent(
    new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: mouse.position.x,
      clientY: mouse.position.y,
      deltaX: dx,
      deltaY: dy,
      deltaMode: 0,
    }),
  );
  if (proceed) {
    let node: Element | null = target;
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowY + style.overflowX)) break;
      node = node.parentElement;
    }
    (node && node !== document.documentElement ? node : window).scrollBy({
      top: dy,
      left: dx,
      behavior: "instant",
    });
  }
  return {applied: true, ...SYNTHETIC, scrolled: proceed};
}

/** tap TARGET: touch pointer events, then a click. */
async function tap(ctx: ContentContext, element: HTMLElement): Promise<object> {
  const generation = ctx.control.capture();
  const point = await actionable(element);
  ctx.control.assert(generation);
  for (const type of ["pointerdown", "pointerup"])
    pointer(element, type, point, {pointerType: "touch", pointerId: 2});
  ctx.control.click(element);
  return {applied: true, ...SYNTHETIC, pointerType: "touch"};
}

function swipe(ctx: ContentContext, args: Args): object {
  ctx.control.capture();
  const distance = args.pixels ?? 600;
  // Swiping up moves content up, i.e. scrolls down.
  const delta = {
    up: [0, distance],
    down: [0, -distance],
    left: [distance, 0],
    right: [-distance, 0],
  }[args.direction as "up" | "down" | "left" | "right"];
  window.scrollBy({left: delta[0], top: delta[1], behavior: "instant"});
  return {applied: true, ...SYNTHETIC, scrolled: {x: delta[0], y: delta[1]}};
}

function copy(ctx: ContentContext): object {
  ctx.control.capture();
  const copied = document.execCommand("copy");
  return {copied, selection: normalize(document.getSelection()?.toString()).length};
}

async function paste(ctx: ContentContext, text: string): Promise<object> {
  const element = ctx.refs.resolve({}, {active: true});
  const generation = ctx.control.capture();
  if (!textControl(element) && !element.isContentEditable)
    throw new AgentError("unsupported_target", "Focus a text input or editable element first");
  element.dispatchEvent(
    new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    }),
  );
  await edit(element, text, true, () => ctx.control.assert(generation), "insertFromPaste");
  return {pasted: true, characters: text.length, ...SYNTHETIC};
}

export const handlers: ContentHandlers = {
  click: actionableThen(({ctx, element}) => {
    ctx.control.click(element);
    return clicked;
  }),
  dblclick: actionableThen(({ctx, element, point}) => {
    ctx.control.click(element);
    ctx.control.click(element);
    pointer(element, "dblclick", point, {detail: 2});
    return clicked;
  }),
  hover: actionableThen(
    ({element, point}) => {
      for (const type of HOVER) pointer(element, type, point);
      return {applied: true, ...SYNTHETIC, cssHover: false};
    },
    {needsEnabled: false},
  ),
  focus: actionableThen(({element}) => {
    element.focus();
    return {applied: true};
  }),
  blur: actionableThen(({element}) => {
    element.blur();
    return {applied: true};
  }),
  fill: fill(false),
  type: fill(true),
  check: setChecked(true),
  uncheck: setChecked(false),
  select: actionableThen(({element, args}) => select(element, args.values!)),
  drag: onElement((ctx, args, element) =>
    drag(
      element,
      ctx.refs.resolve({
        localRef: args.targetLocalRef,
        documentId: args.targetLocalRef ? args.documentId : undefined,
        selector: args.targetLocalRef ? undefined : args.target,
      }),
      ctx.control,
    ),
  ),
  press: key("press"),
  keydown: key("keydown"),
  keyup: key("keyup"),
  keyboard: onFocused((ctx, args, element) =>
    typeText(element, args.text!, ctx.control, args.action === "type"),
  ),
  mouse: mouseInput,
  tap: onElement((ctx, _args, element) => tap(ctx, element)),
  swipe,
  clipboard: (ctx, args) => (args.action === "copy" ? copy(ctx) : paste(ctx, args.text || "")),
};
