/** console, errors and dialog: served from the page-hook buffers of this document. */
import type {ContentHandlers} from "@extension/content/commands/types";
export const hooked: ContentHandlers = {
  console: ({hook}, args) => hook.execute("console", args),
  errors: ({hook}, args) => hook.execute("errors", args),
  dialog: ({hook}, args) => hook.execute("dialog", args),
};
