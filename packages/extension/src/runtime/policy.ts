/** Session policies: --allowed-domains, --action-policy and held --confirm-actions. */
import {AgentError, type Args, type Rpc} from "@extension/protocol/index";
import type {Session} from "@extension/runtime/session";
/** A policy entry names a command, or a family like "network" or "tab". */
function policyMatches(list: string[], command: string): boolean {
  return list.some((item) => command === item || command.startsWith(item + "."));
}
export function hostAllowed(patterns: string[] | undefined, url: string | undefined): boolean {
  if (!patterns) return true;
  let host: string;
  try {
    const parsed = new URL(url || "");
    if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) return url === "about:blank";
    host = parsed.hostname.toLowerCase();
  } catch {
    return false;
  }
  return patterns.some((pattern) =>
    pattern.startsWith("*.")
      ? host === pattern.slice(2) || host.endsWith(pattern.slice(1))
      : host === pattern,
  );
}
export function assertAllowed(session: Session, url: string | undefined): void {
  if (!hostAllowed(session.allowedDomains, url))
    throw new AgentError(
      "domain_not_allowed",
      "URL is outside this session's --allowed-domains policy",
      "none",
    );
}
/** Commands that stay available under any action policy. */
const EXEMPT = new Set([
  "session.info",
  "close",
  "confirm",
  "deny",
  "tab.list",
  "request-help",
  "resume",
]);
export function checkPolicy(session: Session, command: string, args: Args): void {
  if (EXEMPT.has(command) || (command === "wait" && args.handback)) return;
  const name = command;
  const policy = session.actionPolicy;
  if (
    (policy?.deny && policyMatches(policy.deny, name)) ||
    (policy?.allow && !policyMatches(policy.allow, name))
  )
    throw new AgentError(
      "action_denied",
      `"${name}" is not allowed by this session's --action-policy`,
      "none",
    );
}
/** Actions held by --confirm-actions until "confirm ID" (or dropped by "deny ID"), by session nonce. */
export class Confirmations {
  private pending = new Map<string, {nonce: string; rpc: Rpc; at: number}>();
  private approved = new WeakSet<Rpc>();
  needs(session: Session, rpc: Rpc): boolean {
    if (this.approved.has(rpc) || !session.confirmActions) return false;
    return policyMatches(session.confirmActions, rpc.command);
  }
  hold(session: Session, rpc: Rpc): never {
    const now = Date.now();
    for (const [id, entry] of this.pending)
      if (now - entry.at > 5 * 60_000 || this.pending.size >= 16) this.pending.delete(id);
    const id = "c" + crypto.randomUUID().slice(0, 8);
    this.pending.set(id, {nonce: session.nonce, rpc, at: now});
    throw new AgentError(
      "confirmation_required",
      `"${rpc.command}" is held: run "confirm ${id}" to perform it or "deny ${id}"`,
      "none",
      {id, command: rpc.command, expiresInMs: 5 * 60_000},
    );
  }
  take(session: Session, rpc: Rpc): Rpc {
    const id = rpc.args.token || "";
    const entry = this.pending.get(id);
    this.pending.delete(id);
    if (!entry || entry.nonce !== session.nonce || Date.now() - entry.at > 5 * 60_000)
      throw new AgentError("confirmation_not_found", "No pending action with this ID", "none");
    const next = {...entry.rpc, deadline: rpc.deadline, timeout: rpc.timeout};
    this.approved.add(next);
    return next;
  }
  drop(session: Session, id: string): Record<string, unknown> {
    const entry = this.pending.get(id);
    if (!entry || entry.nonce !== session.nonce)
      throw new AgentError("confirmation_not_found", "No pending action with this ID", "none");
    this.pending.delete(id);
    return {denied: id, command: entry.rpc.command};
  }
  forget(session: Session): void {
    for (const [id, entry] of this.pending)
      if (entry.nonce === session.nonce) this.pending.delete(id);
  }
}
