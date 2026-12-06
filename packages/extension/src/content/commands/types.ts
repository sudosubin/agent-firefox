/** What a content-side command can use: the document's refs, control state and services. */
import type {COMMANDS} from "@extension/protocol/generated/constants";
import type {Args} from "@extension/protocol/index";
import type {DomControl} from "@extension/content/control";
import type {DocumentRefs} from "@extension/content/refs";
import type {HookBridge} from "@extension/content/hook-bridge";
import type {MediaEmulation} from "@extension/content/media-emulation";
import type {DomTransfers} from "@extension/content/transfers";

export interface ContentContext {
  refs: DocumentRefs;
  control: DomControl;
  media: MediaEmulation;
  hook: HookBridge;
  transfers: DomTransfers;
  /** Run another content command in this document (find → the found element). */
  execute: (command: string, args: Args) => Promise<object>;
}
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
/** A handler on the resolved element, or the focused one without a selector or ref. */
export const onFocused = (run: TargetHandler["run"]): TargetHandler => ({target: "focused", run});
