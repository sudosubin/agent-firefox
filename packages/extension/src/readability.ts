/** Exposes Readability to readPage in the content script's world, which the page cannot see. */
import {Readability} from "@mozilla/readability";

Object.defineProperty(globalThis, Symbol.for("agent-firefox.readability"), {
  value: Readability,
  configurable: true,
});
