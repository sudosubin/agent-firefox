/** snapshot, find, get, is, read and highlight. */
import {
  AgentError,
  LIMITS,
  encodedSize,
  findCommand,
  utf8Prefix,
  type Args,
} from "@extension/protocol/index";
import {
  UNRENDERED,
  descendants,
  enabled,
  normalize,
  semanticVisible,
  valueOf,
  visible,
} from "@extension/content/dom";
import {checkedState, labelName, name, role} from "@extension/content/aria";
import {query} from "@extension/content/refs";
import {snapshotDocument} from "@extension/content/snapshot";
import {
  onElement,
  type ContentContext,
  type ContentHandlers,
} from "@extension/content/commands/types";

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
  const kept = utf8Prefix(text, LIMITS.readBytes);
  const truncated = kept.length < text.length;
  return {
    title: article?.title || document.title,
    url: location.href,
    ...(article?.byline ? {byline: article.byline} : {}),
    ...(article?.siteName ? {siteName: article.siteName} : {}),
    text: kept,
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
      throw new AgentError("lookup_too_large", `Find exceeds ${LIMITS.domNodes} DOM nodes`);
    const node =
      nodes[args.locator === "last" ? nodes.length - 1 : args.locator === "nth" ? args.index! : 0];
    return node ? [node] : [];
  }
  const nodes = descendants(document.body);
  if (nodes.length >= LIMITS.domNodes)
    throw new AgentError(
      "lookup_too_large",
      `Find exceeds ${LIMITS.domNodes} DOM nodes; use a scoped CSS selector`,
    );
  // A parent's check reads each child's text, so every element's text is read once.
  const textMatches = new Map<Element, boolean>();
  const textMatch = (element: HTMLElement) => {
    let hit = textMatches.get(element);
    if (hit === undefined)
      textMatches.set(element, (hit = match(element.innerText ?? element.textContent)));
    return hit;
  };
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
          textMatch(element) &&
          ![...element.children].some(
            (child) => semanticVisible(child as HTMLElement) && textMatch(child as HTMLElement),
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
  const command = findCommand(args.action);
  const matches = findElements(args);
  if (!command)
    return {value: matches.length, count: matches.length, source: "rendered-dom-main-and-shadow"};
  if (matches.length !== 1)
    throw new AgentError(
      matches.length ? "ambiguous_target" : "target_not_found",
      "Semantic find must resolve exactly one element",
    );
  return ctx.execute(command, {
    ...args,
    localRef: ctx.refs.ref(matches[0]),
    documentId: ctx.refs.documentId,
    selector: undefined,
    field: args.action === "text" ? "text" : args.field,
    text: args.values?.[0],
  });
}
function read(element: HTMLElement, args: Args): object {
  if (
    args.field === "value" &&
    element.localName === "input" &&
    (element as HTMLInputElement).type === "password"
  )
    throw new AgentError("sensitive_value", "Password values are never returned");
  const readers: Record<string, () => unknown> = {
    text: () => element.innerText ?? element.textContent,
    html: () => element.innerHTML,
    value: () => valueOf(element) ?? null,
    attr: () => element.getAttribute(args.attribute!),
    box: () => element.getBoundingClientRect().toJSON(),
    styles: () => {
      const styles = getComputedStyle(element);
      return args.attribute
        ? styles.getPropertyValue(args.attribute)
        : Object.fromEntries([...styles].map((key) => [key, styles.getPropertyValue(key)]));
    },
  };
  const value = readers[args.field!]();
  if (encodedSize(value) > LIMITS.readBytes)
    throw new AgentError(
      "result_too_large",
      `Read exceeds ${LIMITS.readBytes / 1024} KiB; choose a narrower selector`,
    );
  if (args.field === "box") {
    const box = value as Record<string, number>;
    return {value, x: box.x, y: box.y, width: box.width, height: box.height};
  }
  return {
    value,
    ...(["text", "html", "styles"].includes(args.field!) ? {[args.field!]: value} : {}),
  };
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
  read: readPage,
  highlight: onElement((_ctx, _args, element) => highlight(element)),
};
