import type {Args} from "@extension/protocol/index";
type Result = object | Promise<object>;
/** A command on the document as a whole; it resolves any element itself. */
type DocumentHandler = (ctx: ContentContext, args: Args) => Result;
/** A command on one element the dispatcher resolves first. */
export interface TargetHandler {
  target: "element" | "focused";
  run: (ctx: ContentContext, args: Args, element: HTMLElement) => Result;
}
export type ContentHandler = DocumentHandler | TargetHandler;
export type ContentHandlers = Partial<Record<keyof typeof COMMANDS, ContentHandler>>;
/** A handler on the resolved element. */
export const onElement = (run: TargetHandler["run"]): TargetHandler => ({target: "element", run});
