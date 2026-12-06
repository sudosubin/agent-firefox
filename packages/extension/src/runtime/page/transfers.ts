import {AgentError, LIMITS, type Rpc, type ContentMessage} from "@extension/protocol/index";
import type {Session} from "@extension/runtime/session/index";
import type {ContentBridge} from "@extension/runtime/page/bridge";
import type {References} from "@extension/runtime/page/references";
import {recordOf} from "@extension/runtime/session/tabs";

interface Ticket {
  nonce: string;
  tab: number;
  frame: number;
  documentId: string;
  kind: string;
  expires: number;
}
interface Started {
  token: string;
  documentId: string;
  size?: number;
  type?: string;
}

/** Staged upload and download transfers: tickets bound to a session, tab and document. */
export class TransferRouter {
  private tickets = new Map<string, Ticket>();
  constructor(
    private bridge: ContentBridge,
    private refs: References,
    private canAct: (session: Session) => void,
  ) {}

  discard(tab?: number, nonce?: string): void {
    for (const [token, ticket] of this.tickets)
      if (
        (tab === undefined || ticket.tab === tab) &&
        (nonce === undefined || ticket.nonce === nonce)
      )
        this.abort(token, ticket);
  }
  private abort(token: string, ticket: Ticket): void {
    this.tickets.delete(token);
    browser.tabs
      .sendMessage(
        ticket.tab,
        {
          type: "af:command",
          command: ticket.kind + ".abort",
          args: {token},
          deadline: Date.now() + 1000,
        } satisfies ContentMessage,
        {frameId: ticket.frame},
      )
      .catch(() => {});
  }
  /** `tab` is the command tab: the selection or an explicit --tab. */
  async dispatch(
    session: Session,
    rpc: Rpc,
    tab: browser.tabs.Tab,
  ): Promise<Record<string, unknown>> {
    const {command, args} = rpc,
      kind = command.split(".")[0];
    for (const [token, ticket] of this.tickets)
      if (Date.now() > ticket.expires) this.abort(token, ticket);
    if (command.endsWith(".begin")) {
      if (this.tickets.size >= LIMITS.transferSlots)
        throw new AgentError("transfer_in_progress", "At most two staged transfers per profile");
      const directed = this.refs.target(session.nonce, tab.id!, args),
        token = crypto.randomUUID();
      await this.bridge.grant(tab.id!, directed.frame, rpc, () => this.canAct(session));
      const data = await this.bridge.send<Started>(
        tab.id!,
        directed.frame,
        command,
        {...directed.args, token, timeout: rpc.timeout},
        rpc,
      );
      this.tickets.set(token, {
        nonce: session.nonce,
        tab: tab.id!,
        frame: directed.frame,
        documentId: data.documentId,
        kind,
        expires: Date.now() + LIMITS.transferLifetime,
      });
      return {...data};
    }
    const ticket = this.tickets.get(args.token!);
    if (command.endsWith(".abort")) {
      if (ticket?.nonce !== session.nonce || ticket.kind !== kind) return {aborted: true};
      this.tickets.delete(args.token!);
      return this.bridge.send(ticket.tab, ticket.frame, command, {token: args.token}, rpc);
    }
    if (
      !ticket ||
      ticket.nonce !== session.nonce ||
      ticket.kind !== kind ||
      ticket.tab !== tab.id ||
      !recordOf(session, ticket.tab)
    )
      throw new AgentError("stale_transfer", "Transfer is not bound to this command tab", "none");
    try {
      return await this.bridge.send(
        ticket.tab,
        ticket.frame,
        command,
        {...args, documentId: ticket.documentId},
        rpc,
      );
    } finally {
      if (command === "upload.commit") this.tickets.delete(args.token!);
    }
  }
}
