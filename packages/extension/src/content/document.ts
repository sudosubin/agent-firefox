import {AgentError, isReadOnly, type Args, type ContentMessage} from "@extension/protocol/index";
import {DomControl} from "@extension/content/control";
import {DocumentRefs} from "@extension/content/refs";
import {HookBridge} from "@extension/content/hook-bridge";
import {MediaEmulation} from "@extension/content/media-emulation";
import {DomTransfers} from "@extension/content/transfers";
import {HANDLERS} from "@extension/content/commands/index";
import type {ContentContext} from "@extension/content/commands/types";

export class DocumentCommands {
  readonly refs = new DocumentRefs();
  readonly control = new DomControl();
  readonly hook = new HookBridge();
  readonly media = new MediaEmulation();
  private context: ContentContext = {
    refs: this.refs,
    control: this.control,
    media: this.media,
    hook: this.hook,
    transfers: new DomTransfers(
      this.refs.documentId,
      (args) => this.refs.resolve(args),
      () => this.control.capture(),
    ),
    execute: (command, args) => this.execute(command, args),
  };

  /** Whether the background wants the page hook armed; human input or pause overrides it here. */
  private wanted = false;
  /** Pause or human input: agent control and non-blocking dialogs end at once. */
  pause(): void {
    this.control.revoke();
    this.hook.arm(false);
  }
  grant(): void {
    this.control.grant();
    this.hook.arm(this.wanted);
  }
  /** Background hook state for this document; returns whether the page hook is attached. */
  configure({armed, geo, media}: Extract<ContentMessage, {type: "af:hooks"}>): boolean {
    this.wanted = armed;
    this.hook.geolocation(geo);
    this.media.apply(media);
    this.hook.media(media);
    this.hook.arm(armed && !this.control.revoked);
    return this.hook.hooked;
  }
  /** Looks the command up in content/commands; element commands get their target resolved first. */
  async execute(command: string, args: Args): Promise<object> {
    if (!isReadOnly(command, args)) this.control.capture();
    const handler = HANDLERS[command as keyof typeof HANDLERS];
    if (!handler) throw new AgentError("unsupported_capability", "Unsupported DOM command");
    if (typeof handler === "function") return handler(this.context, args);
    const element = this.refs.resolve(args, {active: handler.target === "focused"});
    return handler.run(this.context, args, element);
  }
}
