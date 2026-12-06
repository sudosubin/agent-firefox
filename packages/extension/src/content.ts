import {AgentError, isReadOnly, type ContentMessage} from "@extension/protocol/index";
import {DocumentCommands} from "@extension/content/document";
import {changesPage, type IntentEvent} from "@extension/content/control";

const runtime = globalThis as typeof globalThis & {__agentFirefoxRuntime?: boolean};
if (!runtime.__agentFirefoxRuntime) {
  runtime.__agentFirefoxRuntime = true;
  const commands = new DocumentCommands();
  browser.runtime.onMessage.addListener((message: ContentMessage, sender) => {
    if (sender.id !== browser.runtime.id) return undefined;
    if (message.type === "af:pause") {
      commands.pause();
      return Promise.resolve({ok: true});
    }
    if (message.type === "af:hooks") {
      commands.configure(message);
      return Promise.resolve({ok: true});
    }
    if (message.type === "af:grant") {
      commands.grant();
      return Promise.resolve({ok: true});
    }
    if (message.type !== "af:command") return undefined;
    // The bridge's ping carries no args.
    const args = message.args || {};
    return (async () => {
      try {
        if (Date.now() > message.deadline)
          throw new AgentError("deadline_expired", "Command expired before DOM dispatch");
        return {ok: true, data: await commands.execute(message.command, args)};
      } catch (cause) {
        const error =
          cause instanceof AgentError
            ? cause
            : new AgentError("dom_error", cause instanceof Error ? cause.message : String(cause));
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message,
            effect_state: isReadOnly(message.command, args) ? "none" : "unknown",
          },
        };
      }
    })();
  });
  for (const type of ["pointerdown", "keydown", "input"])
    document.addEventListener(
      type,
      (event) => {
        // Looking around (scroll keys, background clicks, copy/find) does not take the tab.
        if (!commands.control.isHuman(event) || !changesPage(event as IntentEvent)) return;
        // A human now drives this document: real dialogs again, at once.
        commands.pause();
        browser.runtime
          .sendMessage({type: "af:human", documentId: commands.refs.documentId})
          .catch(() => {});
      },
      true,
    );
}
