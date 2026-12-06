/** Session policies: --allowed-domains, --action-policy and held --confirm-actions. */
import {AgentError, type Rpc} from "@extension/protocol/index";
import type {Session} from "@extension/runtime/session/index";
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
/** Commands marked policyExempt in the registry never get here. */
export function checkPolicy(session: Session, command: string): void {
  const policy = session.actionPolicy;
  if (
    (policy?.deny && policyMatches(policy.deny, command)) ||
    (policy?.allow && !policyMatches(policy.allow, command))
  )
    throw new AgentError(
      "action_denied",
      `"${command}" is not allowed by this session's --action-policy`,
      "none",
    );
}
/** How long a held command waits for confirm or deny. */
const HOLD_MS = 5 * 60_000;
/** Actions held by --confirm-actions until "confirm ID" (or dropped by "deny ID"), by session nonce. */
export class Confirmations {
  private pending = new Map<string, {nonce: string; rpc: Rpc; at: number}>();
  private approved = new WeakSet<Rpc>();
  needs(session: Session, rpc: Rpc, commands: string[]): boolean {
    const patterns = session.confirmActions;
    if (this.approved.has(rpc) || !patterns) return false;
    return commands.some((command) => policyMatches(patterns, command));
  }
  hold(session: Session, rpc: Rpc): never {
    const now = Date.now();
    for (const [id, entry] of this.pending)
      if (now - entry.at > HOLD_MS || this.pending.size >= 16) this.pending.delete(id);
    const id = "c" + crypto.randomUUID().slice(0, 8);
    this.pending.set(id, {nonce: session.nonce, rpc, at: now});
    throw new AgentError(
      "confirmation_required",
      `"${rpc.command}" is held: run "confirm ${id}" to perform it or "deny ${id}"`,
      "none",
      {id, command: rpc.command, expiresInMs: HOLD_MS},
    );
  }
  take(session: Session, rpc: Rpc): Rpc {
    const id = rpc.args.token || "";
    const entry = this.pending.get(id);
    this.pending.delete(id);
    if (!entry || entry.nonce !== session.nonce || Date.now() - entry.at > HOLD_MS)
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
