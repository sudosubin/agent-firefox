/** What the emulated media queries currently report. */
import type {ContentHandlers} from "@extension/content/commands/types";
export const handlers: ContentHandlers = {"media.report": ({media}) => ({...media.report})};
