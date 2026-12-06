import {AgentError, isReadOnly, type Args} from "@extension/protocol/index";
import {DocumentCommands} from "@extension/content/document";
import {changesPage, type IntentEvent} from "@extension/content/control";

type Message =
  | {type: "af:pause" | "af:grant"}
  | {
      type: "af:hooks";
      armed: boolean;
      geo?: Record<string, number> | null;
      media?: Record<string, string>;
    }
  | {type: "af:command"; command: string; args?: Args; deadline: number};
const runtime = globalThis as typeof globalThis & {__agentFirefoxRuntime?: boolean};
if (!runtime.__agentFirefoxRuntime) {
  runtime.__agentFirefoxRuntime = true;
  const commands = new DocumentCommands();
  // Background grants agent control; human input or pause revokes it locally until the next grant.
  let wanted = false;
  browser.runtime.onMessage.addListener((message: Message, sender) => {
    if (sender.id !== browser.runtime.id) return undefined;
    if (message.type === "af:pause") {
      commands.control.revoke();
      commands.hook.arm(false);
      return Promise.resolve({ok: true});
    }
    if (message.type === "af:hooks") {
      wanted = message.armed;
      commands.hook.geolocation(message.geo ?? null);
      commands.media.apply(message.media ?? {});
      commands.hook.media(message.media ?? {});
      commands.hook.arm(wanted && !commands.control.revoked);
      return Promise.resolve({ok: true, hooked: commands.hook.hooked});
    }
    if (message.type === "af:grant") {
      commands.control.grant();
      commands.hook.arm(wanted);
      return Promise.resolve({ok: true});
    }
    if (message.type !== "af:command") return undefined;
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
        commands.control.revoke();
        // A human now drives this document: real dialogs again, at once.
        commands.hook.arm(false);
        browser.runtime
          .sendMessage({type: "af:human", documentId: commands.refs.documentId})
          .catch(() => {});
      },
      true,
    );
}
