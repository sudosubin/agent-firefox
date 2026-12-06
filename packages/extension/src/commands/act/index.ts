/** Clipboard; other input commands go to the content script. */
import type {Handlers} from "@extension/commands/registry";
import {AgentError} from "@extension/protocol/index";
import {content, flags} from "@extension/runtime/state";
export const handlers: Handlers = {
  clipboard: {
    tab: async ({session, rpc, tab, args}) => {
      if (args.action === "copy") return content.execute(session, rpc, tab);
      if (args.action === "write") {
        await navigator.clipboard.writeText(args.text || "");
        return {written: true, characters: (args.text || "").length};
      }
      // read and paste need the popup's clipboard opt-in.
      if (!flags.allowClipboard)
        throw new AgentError(
          "clipboard_disabled",
          "Reading the clipboard is off; the human can enable it in the extension popup",
          "none",
        );
      const text = await navigator.clipboard.readText();
      if (args.action === "read") return {text};
      return content.execute(session, {...rpc, args: {...args, text}}, tab);
    },
  },
};
