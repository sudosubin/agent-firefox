/** Content-side commands by group (same names as the CLI groups). */
import {handlers as act} from "@extension/content/commands/act";
import {handlers as automation} from "@extension/content/commands/automation";
import {handlers as capture} from "@extension/content/commands/capture";
import {handlers as data, transfers} from "@extension/content/commands/data";
import {handlers as navigate} from "@extension/content/commands/navigate";
import {handlers as network} from "@extension/content/commands/network";
import {handlers as observe} from "@extension/content/commands/observe";
import {hooked} from "@extension/content/commands/page";
import {handlers as set} from "@extension/content/commands/set";
import {handlers as system} from "@extension/content/commands/system";
import type {ContentHandlers} from "@extension/content/commands/types";

/** Document, tab and internal commands that run in this content script. */
export const CONTENT: ContentHandlers = {
  ...observe,
  ...act,
  ...navigate,
  ...network,
  ...automation,
  ...data,
  ...capture,
  ...set,
  ...system,
};
/** Everything the dispatcher serves: CONTENT, plus the page-hook buffers and file transfers. */
export const HANDLERS: ContentHandlers = {...CONTENT, ...hooked, ...transfers};
/** wait TEXT|--load|selector state, polled in this document. */
async function waitFor(ctx: ContentContext, args: Args): Promise<object> {
  const satisfied = () => {
    if (args.text !== undefined && args.text !== null)
      return (document.body?.innerText || "").includes(args.text);
    if (args.load)
      return args.load === "load"
        ? document.readyState === "complete"
        : document.readyState !== "loading";
    const matches = args.localRef
      ? [ctx.refs.resolve(args, {missing: true})].filter(
          (node): node is HTMLElement => node !== null,
        )
      : query(args.selector!);
    return {
      attached: matches.length > 0,
      detached: matches.length === 0,
      visible: matches.some(visible),
      hidden: !matches.some(visible),
    }[args.state || "visible"];
  };
  if (await poll(args.timeout ?? 10000, 50, () => satisfied() || undefined))
    return {satisfied: true, documentId: ctx.refs.documentId};
  throw new AgentError(
    "wait_timeout",
    "Requested page condition was not satisfied before the timeout",
  );
}
export const handlers: ContentHandlers = {
  // Without a selector or ref the target resolves to body, but the page scrolls.
  scroll: onElement((_ctx, args, element) => {
    const horizontal = args.direction === "left" || args.direction === "right";
    const distance = args.pixels! * (args.direction === "up" || args.direction === "left" ? -1 : 1);
    (args.selector || args.localRef ? element : window).scrollBy({
      [horizontal ? "left" : "top"]: distance,
      behavior: "instant",
    });
    return {applied: true};
  }),
  scrollintoview: onElement((_ctx, _args, element) => {
    element.scrollIntoView({block: "center", behavior: "instant"});
    return {applied: true};
  }),
  "frame.of": onElement((_ctx, _args, element) => {
    if (!["iframe", "frame"].includes(element.localName))
      throw new AgentError("unsupported_target", "frame needs an iframe element");
    const frameId = browser.runtime.getFrameId((element as HTMLIFrameElement).contentWindow!);
    if (frameId < 0) throw new AgentError("frame_unavailable", "Iframe has no accessible document");
    return {frameId};
  }),
  wait: waitFor,
};
export const handlers: ContentHandlers = {ping: ({refs}) => ({documentId: refs.documentId})};
type Article = {
  title?: string | null;
  byline?: string | null;
  siteName?: string | null;
  content?: string | null;
};
type ReadabilityClass = new (document: Document) => {parse(): Article | null};
const BLOCKS = new Set([
  "p",
  "div",
  "section",
  "article",
  "li",
  "pre",
  "blockquote",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "figcaption",
]);
/** Text with a line per block, for markup that is not laid out (innerText needs layout). */
function blockText(root: Node): string {
  let text = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) text += (node.textContent || "").replace(/\s+/g, " ");
    else if ((node as Element).localName === "br") text += "\n";
    node.childNodes.forEach(walk);
    if (BLOCKS.has((node as Element).localName)) text += "\n\n";
  };
  walk(root);
  return text;
}
/** Main text via Readability (the Firefox Reader View engine), else main/article/body. */
function readPage(): object {
  const Readability = (globalThis as unknown as Record<symbol, ReadabilityClass | undefined>)[
    Symbol.for("agent-firefox.readability")
  ];
  const article = Readability
    ? new Readability(document.cloneNode(true) as Document).parse()
    : null;
  let text: string, source: string;
  if (article?.content) {
    text = blockText(new DOMParser().parseFromString(article.content, "text/html").body);
    source = "readability";
  } else {
    const root = document.querySelector<HTMLElement>("main, article, [role=main]") || document.body;
    text = root?.innerText || "";
    source = root === document.body ? "body" : root.localName;
  }
  text = text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const truncated = encodedSize(text) > LIMITS.readBytes;
  return {
    title: article?.title || document.title,
    url: location.href,
    ...(article?.byline ? {byline: article.byline} : {}),
    ...(article?.siteName ? {siteName: article.siteName} : {}),
    text: truncated ? text.slice(0, LIMITS.readBytes / 2) : text,
    truncated,
    source,
  };
}

function highlight(element: HTMLElement): object {
  if (!visible(element)) throw new AgentError("target_hidden", "Target is not visible");
  const rect = element.getBoundingClientRect();
  const host = document.createElement("div");
  const root = host.attachShadow({mode: "closed"});
  root.innerHTML = `<div style="position:fixed;left:${rect.left - 3}px;top:${rect.top - 3}px;width:${rect.width + 6}px;height:${rect.height + 6}px;outline:3px solid #e8590c;background:rgba(232,89,12,.12);pointer-events:none;z-index:2147483647"></div>`;
  document.documentElement.append(host);
  setTimeout(() => host.remove(), 3000);
  return {highlighted: true, box: rect.toJSON(), durationMs: 3000};
}

function findElements(args: Args): HTMLElement[] {
  const match = (actual: string | null | undefined, expected = args.text!) =>
    args.exact
      ? normalize(actual) === normalize(expected)
      : normalize(actual).toLowerCase().includes(normalize(expected).toLowerCase());
  if (["first", "last", "nth"].includes(args.locator!)) {
    const nodes = query(args.text!);
    if (nodes.length > LIMITS.domNodes)
      throw new AgentError("lookup_too_large", "Find exceeds 20,000 DOM nodes");
    const node =
      nodes[args.locator === "last" ? nodes.length - 1 : args.locator === "nth" ? args.index! : 0];
    return node ? [node] : [];
  }
  const nodes = descendants(document.body);
  if (nodes.length >= LIMITS.domNodes)
    throw new AgentError(
      "lookup_too_large",
      "Find exceeds 20,000 DOM nodes; use a scoped CSS selector",
    );
  const text = (element: HTMLElement) => element.innerText ?? element.textContent;
  return nodes.filter((element) => {
    if (!semanticVisible(element) || UNRENDERED.has(element.localName)) return false;
    switch (args.locator) {
      case "role":
        return (
          role(element) === args.text &&
          (args.name === undefined || match(name(element, args.text!), args.name))
        );
      case "text":
        return (
          match(text(element)) &&
          ![...element.children].some(
            (child) => semanticVisible(child as HTMLElement) && match(text(child as HTMLElement)),
          )
        );
      case "label": {
        const label = labelName(element);
        return Boolean(label) && match(label);
      }
      case "placeholder":
        return element.hasAttribute("placeholder") && match(element.getAttribute("placeholder"));
      case "alt":
        return element.hasAttribute("alt") && match(element.getAttribute("alt"));
      case "title":
        return element.hasAttribute("title") && match(element.getAttribute("title"));
      case "testid":
        return element.getAttribute("data-testid") === args.text;
      default:
        throw new AgentError("invalid_locator", "Unsupported find locator");
    }
  });
}
/** Semantic find: count, or run the action on the single match. */
function find(ctx: ContentContext, args: Args): Promise<object> | object {
  const matches = findElements(args);
  if (args.action === "count")
    return {value: matches.length, count: matches.length, source: "rendered-dom-main-and-shadow"};
  if (matches.length !== 1)
    throw new AgentError(
      matches.length ? "ambiguous_target" : "target_not_found",
      "Semantic find must resolve exactly one element",
    );
  return ctx.execute(args.action === "text" ? "get" : args.action!, {
    ...args,
    localRef: ctx.refs.ref(matches[0]),
    documentId: ctx.refs.documentId,
    selector: undefined,
    field: args.action === "text" ? "text" : args.field,
    text: args.values?.[0],
  });
}
/** get count works on any number of matches; other fields resolve one element. */
function get({refs}: ContentContext, args: Args): object {
  if (args.field !== "count") return read(refs.resolve(args), args);
  const value = args.localRef
    ? Number(Boolean(refs.resolve(args, {missing: true})))
    : query(args.selector!).length;
  return {value, count: value};
}
const STATES: Record<string, (element: HTMLElement) => boolean> = {
  visible,
  enabled,
  checked: (element) => checkedState(element) === true,
};
export const handlers: ContentHandlers = {
  snapshot: ({refs}, args) => snapshotDocument(args, refs),
  find,
  get,
  is: onElement((_ctx, args, element) => {
    const value = STATES[args.state!](element);
    return {value, [args.state!]: value};
  }),
  read: () => readPage(),
  highlight: onElement((_ctx, _args, element) => highlight(element)),
};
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
export const hooked: ContentHandlers = {
  console: ({hook}, args) => hook.execute("console", args),
  errors: ({hook}, args) => hook.execute("errors", args),
  dialog: ({hook}, args) => hook.execute("dialog", args),
};
async function replay(args: Args): Promise<Record<string, unknown>> {
  const method = (args.action || "GET").toUpperCase();
  if (!["GET", "HEAD"].includes(method))
    throw new AgentError("unsupported_method", "Only GET and HEAD requests are replayed", "none");
  const page = (globalThis as {content?: {fetch: typeof fetch}}).content?.fetch || fetch;
  const response = await page(args.url!, {method, credentials: "include", cache: "no-store"});
  const text = method === "HEAD" ? "" : await response.text();
  return {
    status: response.status,
    url: response.url,
    contentType: response.headers.get("content-type"),
    body: text.slice(0, 64 * 1024),
    truncated: text.length > 64 * 1024,
  };
}

export const handlers: ContentHandlers = {"network.replay": (_ctx, args) => replay(args)};
function extract(element: HTMLElement, kind: string): object {
  let result: object;
  if (kind === "table") {
    if (!(element instanceof HTMLTableElement))
      throw new AgentError("unsupported_target", "extract table requires an HTML table");
    const all = [...element.rows],
      selected = all.slice(0, LIMITS.extractRows);
    if (selected.some((row) => row.cells.length > LIMITS.extractColumns))
      throw new AgentError("result_too_large", "Table exceeds 50 columns");
    const rows = selected.map((row) => [...row.cells].map((cell) => normalize(cell.textContent)));
    const header = selected[0] && [...selected[0].cells].every((cell) => cell.localName === "th");
    result = {
      kind,
      headers: header ? rows.shift() : [],
      rows,
      coverage: {
        source: "loaded-dom-only",
        truncated: all.length > LIMITS.extractRows,
        totalDomRows: all.length,
        spansExpanded: false,
      },
    };
  } else {
    if (!["ul", "ol"].includes(element.localName))
      throw new AgentError("unsupported_target", "extract list requires ul or ol");
    const all = [...element.children].filter((node) => node.localName === "li");
    result = {
      kind: "list",
      items: all.slice(0, LIMITS.extractRows).map((item) => normalize(item.textContent)),
      coverage: {
        source: "loaded-dom-only",
        truncated: all.length > LIMITS.extractRows,
        totalDomItems: all.length,
      },
    };
  }
  if (encodedSize(result) > LIMITS.readBytes)
    throw new AgentError(
      "result_too_large",
      "Extraction exceeds 256 KiB; choose a smaller table/list",
    );
  return result;
}
function storage(args: Args): object {
  const store = args.storage === "local" ? localStorage : sessionStorage;
  if (args.action === "set") {
    store.setItem(args.name!, args.text!);
    return {applied: true};
  }
  if (args.action === "clear") {
    if (args.name === undefined) store.clear();
    else store.removeItem(args.name);
    return {applied: true};
  }
  const value =
    args.name !== undefined
      ? store.getItem(args.name)
      : Object.fromEntries(
          Array.from({length: store.length}, (_, index) => store.key(index)!).map((key) => [
            key,
            store.getItem(key),
          ]),
        );
  if (encodedSize(JSON.stringify(value)) > LIMITS.readBytes)
    throw new AgentError("result_too_large", "Storage read exceeds 256 KiB; specify a key");
  return {value};
}
export const handlers: ContentHandlers = {
  storage: (_ctx, args) => storage(args),
  extract: onElement((_ctx, args, element) => extract(element, args.field!)),
};

/** One stage of the document's pending transfer (content/transfers.ts). */
const stage =
  (command: string): ContentHandler =>
  ({transfers}, args) =>
    transfers.execute(command, args);
export const transfers: ContentHandlers = {
  "upload.begin": stage("upload.begin"),
  "upload.chunk": stage("upload.chunk"),
  "upload.commit": stage("upload.commit"),
  "upload.abort": stage("upload.abort"),
  "download.begin": stage("download.begin"),
  "download.chunk": stage("download.chunk"),
  "download.abort": stage("download.abort"),
};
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
export const handlers: ContentHandlers = {"media.report": ({media}) => ({...media.report})};
/** Fills a login form; never returns the password. Same origin only. */
async function fillLogin(ctx: ContentContext, args: Args): Promise<object> {
  if (new URL(args.url || "about:blank").origin !== location.origin)
    throw new AgentError(
      "auth_origin_mismatch",
      "Saved credentials belong to another origin; refusing to fill",
      "none",
    );
  const generation = ctx.control.capture();
  const password = await poll(args.timeout ?? 10000, 100, () => {
    const candidates = args.target
      ? [...document.querySelectorAll<HTMLInputElement>(args.target)]
      : [...document.querySelectorAll<HTMLInputElement>("input[type=password]")].filter(visible);
    if (candidates.length > 1)
      throw new AgentError("ambiguous_target", "Several password fields; save --password-selector");
    return candidates[0];
  });
  if (!password) throw new AgentError("target_not_found", "No password field appeared");
  let username: HTMLInputElement | null = null;
  if (args.selector) username = document.querySelector<HTMLInputElement>(args.selector);
  else {
    const scope = password.form || document;
    const fields = [
      ...scope.querySelectorAll<HTMLInputElement>(
        "input[type=email],input[type=text],input[type=tel],input:not([type])",
      ),
    ].filter(visible);
    username =
      fields
        .filter(
          (field) => field.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING,
        )
        .at(-1) || null;
  }
  const assert = () => ctx.control.assert(generation);
  if (username && args.name) {
    username.focus();
    await edit(username, args.name, false, assert);
  }
  password.focus();
  await edit(password, args.text || "", false, assert);
  let submitted = false;
  if (password.form) {
    password.form.requestSubmit();
    submitted = true;
  }
  return {filled: {username: Boolean(username && args.name), password: true}, submitted};
}

export const handlers: ContentHandlers = {"auth.fill": fillLogin};
