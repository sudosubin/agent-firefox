import {AgentError, validatePairingRequest} from "@extension/protocol/index";

// Optional pairing: commands carry a token whose SHA-256 the human approved; only hashes are kept.
// It gates local clients, not code running as the same OS user.
interface PairedClient {
  id: string;
  name: string;
  hash: string;
  createdAt: number;
}
interface Request {
  id: string;
  name: string;
  code: string;
  hash: string;
  expires: number;
  state: "pending" | "denied";
}
/** What the popup shows: never tokens or hashes. */
export interface PairingView {
  required: boolean;
  clients: {id: string; name: string; createdAt: number}[];
  pending: {id: string; name: string; code: string}[];
}
const LIFETIME = 120_000,
  MAX_PENDING = 8,
  MAX_CLIENTS = 32;
export async function digest(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return new Uint8Array(bytes).toHex();
}
export class Pairing {
  required = false;
  clients: PairedClient[] = [];
  private requests = new Map<string, Request>();
  constructor(
    private persist: (state: {required: boolean; clients: PairedClient[]}) => Promise<void>,
  ) {}

  load(state?: {required?: boolean; clients?: PairedClient[]}): void {
    this.required = state?.required === true;
    this.clients = Array.isArray(state?.clients) ? state.clients : [];
  }
  private async save(): Promise<void> {
    await this.persist({required: this.required, clients: this.clients});
  }
  private sweep(): void {
    for (const [hash, request] of this.requests)
      if (Date.now() > request.expires) this.requests.delete(hash);
  }
  async allows(token: string | undefined): Promise<boolean> {
    if (!this.required) return true;
    if (!token) return false;
    const hash = await digest(token);
    return this.clients.some((client) => client.hash === hash);
  }
  async assert(token: string | undefined): Promise<void> {
    if (!(await this.allows(token)))
      throw new AgentError(
        "pairing_required",
        "This profile only accepts paired clients: run `agent-firefox pair` and approve it in the popup",
        "none",
      );
  }
  async request(token: string, name: string, code: string): Promise<Record<string, unknown>> {
    validatePairingRequest({token, name, code});
    this.sweep();
    if (this.requests.size >= MAX_PENDING)
      throw new AgentError("pairing_busy", "Too many pending pairing requests", "none");
    const hash = await digest(token);
    this.requests.set(hash, {
      id: crypto.randomUUID(),
      name,
      code,
      hash,
      expires: Date.now() + LIFETIME,
      state: "pending",
    });
    return {state: "pending", code, expiresInMs: LIFETIME};
  }
  async status(token: string): Promise<Record<string, unknown>> {
    const hash = await digest(token);
    if (this.clients.some((client) => client.hash === hash)) return {state: "approved"};
    this.sweep();
    return {state: this.requests.get(hash)?.state ?? "expired"};
  }
  async decide(id: string, approve: boolean): Promise<boolean> {
    this.sweep();
    const request = this.requests.values().find((item) => item.id === id);
    if (!request || request.state !== "pending") return false;
    if (approve) {
      this.requests.delete(request.hash);
      this.clients = [
        ...this.clients.filter((client) => client.hash !== request.hash),
        {id: request.id, name: request.name, hash: request.hash, createdAt: Date.now()},
      ].slice(-MAX_CLIENTS);
      await this.save();
    } else request.state = "denied";
    return true;
  }
  async revoke(match: {id?: string; token?: string}): Promise<boolean> {
    const hash = match.token ? await digest(match.token) : undefined;
    const before = this.clients.length;
    this.clients = this.clients.filter((c) => c.id !== match.id && c.hash !== hash);
    await this.save();
    return this.clients.length !== before;
  }
  async setRequired(required: boolean): Promise<void> {
    this.required = required;
    await this.save();
  }
  view(): PairingView {
    this.sweep();
    return {
      required: this.required,
      clients: this.clients.map(({id, name, createdAt}) => ({id, name, createdAt})),
      pending: this.requests
        .values()
        .filter((r) => r.state === "pending")
        .map(({id, name, code}) => ({id, name, code}))
        .toArray(),
    };
  }
}
