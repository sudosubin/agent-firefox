/** console, errors and dialog: served from the page-hook buffers of this document. */
import type {ContentHandlers} from "@extension/content/commands/types";
export const handlers: ContentHandlers = {
  console: ({hook}, args) => hook.read("console", args.clear === true),
  errors: ({hook}, args) => hook.read("errors", args.clear === true),
  dialog: ({hook}, args) => hook.dialog(args),
};
