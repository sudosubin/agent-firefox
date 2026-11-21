/** Liveness of this document's content script. */
import type {ContentHandlers} from "@extension/content/commands/types";
export const handlers: ContentHandlers = {ping: ({refs}) => ({documentId: refs.documentId})};
