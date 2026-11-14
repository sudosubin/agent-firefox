/** Reading the page: snapshot, get, read. */
import type {Handlers} from "@extension/commands/registry";
import {loadScript} from "@extension/runtime/page-world";
import {content} from "@extension/runtime/state";
export const handlers: Handlers = {
  snapshot: {
    persist: () => true,
    tab: ({session, rpc, tabId}) => content.snapshot(session, rpc, tabId),
  },
  // The tab knows its own title and URL; other fields read the element.
  get: {
    tab: ({args, tab}) => {
      if (args.field !== "title" && args.field !== "url") return undefined;
      const value = args.field === "url" ? tab.url : tab.title;
      return {value, [args.field]: value};
    },
  },
  // Readability is loaded only for read; the page then runs readPage.
  read: {
    visit: true,
    tab: async ({tabId}) => {
      await loadScript(tabId, "readability.js", {world: "ISOLATED"});
      return undefined;
    },
  },
};
