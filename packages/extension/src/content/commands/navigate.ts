/** scroll, frame TARGET (iframe → frame id) and page conditions for wait. */
import {AgentError, type Args} from "@extension/protocol/index";
import {poll, visible} from "@extension/content/dom";
import {query} from "@extension/content/refs";
import {
  onElement,
  type ContentContext,
  type ContentHandlers,
} from "@extension/content/commands/types";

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
