/** Clipboard; other input commands go to the content script. */
import type {Handlers} from "@extension/commands/registry";
import {AgentError, type Args} from "@extension/protocol/index";
import {content, flags} from "@extension/runtime/state";
/** Reading needs the popup's clipboard opt-in. */
async function clipboard(args: Args, allowRead: boolean): Promise<string | undefined> {
  if ((args.action === "read" || args.action === "paste") && !allowRead)
    throw new AgentError(
      "clipboard_disabled",
      "Reading the clipboard is off; the human can enable it in the extension popup",
      "none",
    );
  if (args.action === "write") {
    await navigator.clipboard.writeText(args.text || "");
    return undefined;
  }
  return navigator.clipboard.readText();
}
export const handlers: Handlers = {
  clipboard: {
    tab: async ({session, rpc, tab, args}) => {
      if (args.action === "copy") return content.execute(session, rpc, tab);
      const text = await clipboard(args, flags.allowClipboard);
      if (args.action === "read") return {text};
      if (args.action === "write") return {written: true, characters: (args.text || "").length};
      return content.execute(session, {...rpc, args: {...args, text}}, tab);
    },
  },
};
