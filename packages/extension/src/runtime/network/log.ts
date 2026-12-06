import {AgentError, LIMITS} from "@extension/protocol/index";

export interface NetworkEvent {
  requestId: string;
  tabId: number;
  url: string;
  method: string;
  type: string;
  timeStamp: number;
  statusCode?: number;
  error?: string;
  fromCache?: boolean;
}
interface Entry {
  id: number;
  requestId: string;
  tabId: number;
  url: string;
  method: string;
  type: string;
  startedAt: number;
  status?: number;
  error?: string;
  durationMs?: number;
  fromCache?: boolean;
  state: string;
  requestHeaders?: Header[];
  responseHeaders?: Header[];
  body?: Body;
}
interface Header {
  name: string;
  value: string;
}
interface Body {
  size: number;
  captured: number;
  truncated: boolean;
  mimeType: string;
  text?: string;
  base64?: string;
}
/** Per-response and per-log body budgets; bodies stay in memory only. */
export const BODY_LIMIT = 256 * 1024;
const BODY_BUDGET = 4 * 1024 * 1024;
const SECRET_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-csrf-token",
  "x-xsrf-token",
]);
function safeHeaders(headers: {name: string; value?: string}[] | undefined): Header[] {
  return (headers || []).slice(0, 100).map(({name, value}) => ({
    name,
    value: SECRET_HEADERS.has(name.toLowerCase()) ? "[REDACTED]" : (value || "").slice(0, 4096),
  }));
}
const TEXTUAL =
  /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded)|[^;]*\+(json|xml))/;
export function safeUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    url.hash = "";
    for (const key of new Set(url.searchParams.keys()))
      if (
        /token|key|secret|pass|auth|session|signature|code|credential|jwt|csrf|xsrf|bearer/i.test(
          key,
        )
      )
        url.searchParams.set(key, "[REDACTED]");
    return url.href.slice(0, 2048);
  } catch {
    return "[unavailable]";
  }
}
/** Bounded metadata for tabs explicitly selected or created by a session. */
export class NetworkLog {
  /** Also keep headers and response bodies (network har start). */
  bodies = false;
  private bodyBytes = 0;
  since = Date.now();
  dropped = 0;
  private sequence = 0;
  private entries: Entry[] = [];
  private pending = new Map<string, Entry>();
  /** Unredacted URL and method per entry, only for network replay; never read out. */
  private raw = new Map<number, {url: string; method: string}>();
  start(event: NetworkEvent): void {
    const entry: Entry = {
      id: ++this.sequence,
      requestId: event.requestId,
      tabId: event.tabId,
      url: safeUrl(event.url),
      method: event.method,
      type: event.type,
      startedAt: event.timeStamp,
      state: "pending",
    };
    this.entries.push(entry);
    this.pending.set(event.requestId, entry);
    this.raw.set(entry.id, {url: event.url, method: event.method});
    if (this.entries.length > LIMITS.networkEntries) {
      const old = this.entries.shift()!;
      this.raw.delete(old.id);
      this.bodyBytes -= old.body?.captured ?? 0;
      if (this.pending.get(old.requestId) === old) this.pending.delete(old.requestId);
      this.dropped++;
    }
  }
  finish(event: NetworkEvent, state: string): void {
    const entry = this.pending.get(event.requestId);
    if (!entry) return;
    entry.state = state;
    entry.status = event.statusCode;
    entry.error = event.error?.slice(0, 256);
    entry.fromCache = event.fromCache;
    entry.durationMs = Math.max(0, event.timeStamp - entry.startedAt);
    this.pending.delete(event.requestId);
  }
  headers(
    requestId: string,
    kind: "request" | "response",
    headers?: {name: string; value?: string}[],
  ): void {
    if (!this.bodies) return;
    const entry = this.find(requestId);
    if (!entry) return;
    if (kind === "request") entry.requestHeaders = safeHeaders(headers);
    else entry.responseHeaders = safeHeaders(headers);
  }
  body(requestId: string, chunks: Uint8Array[], size: number, truncated: boolean): void {
    const entry = this.find(requestId);
    if (!this.bodies || !entry) return;
    const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    while (this.bodyBytes + bytes.length > BODY_BUDGET) {
      const oldest = this.entries.find((item) => item.body && item !== entry);
      if (!oldest) return;
      this.bodyBytes -= oldest.body!.captured;
      oldest.body = undefined;
    }
    const mimeType =
      entry.responseHeaders?.find((h) => h.name.toLowerCase() === "content-type")?.value || "";
    let text: string | undefined;
    try {
      // Declared textual, or undeclared bytes that are strict UTF-8.
      if (TEXTUAL.test(mimeType.toLowerCase()) || !mimeType)
        text = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
    } catch {}
    const textual = text !== undefined;
    entry.body = {
      size,
      captured: bytes.length,
      truncated,
      mimeType,
      ...(textual ? {text} : {base64: bytes.toBase64()}),
    };
    this.bodyBytes += bytes.length;
  }
  /** One request with its headers and body, when they were captured (network har start). */
  entry(id: number): Record<string, unknown> {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry)
      throw new AgentError("request_not_found", "No captured request with this ID", "none");
    return {...entry, ...(entry.body ? {} : {body: null})};
  }
  private find(requestId: string): Entry | undefined {
    return (
      this.pending.get(requestId) || this.entries.findLast((entry) => entry.requestId === requestId)
    );
  }
  replayable(id: number): {url: string; method: string} {
    const raw = this.raw.get(id);
    if (!raw) throw new AgentError("request_not_found", "No captured request with this ID", "none");
    return raw;
  }
  clear(): void {
    this.bodyBytes = 0;
    this.raw.clear();
    this.entries = [];
    this.pending.clear();
    this.dropped = 0;
    this.since = Date.now();
  }
  read(filter?: string, full = false) {
    return {
      requests: this.entries
        .filter((entry) => !filter || entry.url.includes(filter))
        .map(({body, ...entry}) => ({
          ...entry,
          ...(body ? (full ? {body} : {body: {size: body.size, captured: body.captured}}) : {}),
        })),
      coverage: {
        complete: false,
        since: this.since,
        dropped: this.dropped,
        scope: "session-tracked-tabs-only",
        metadataOnly: !this.bodies,
        bodies: this.bodies ? "captured-in-memory-bounded" : "off",
        queryRedaction: "known-sensitive-keys-only",
        notes: [
          "No traffic before tab selection/creation or capture, during pause/human hold, or unattributed worker traffic. " +
            (this.bodies ? "Headers and bodies only since har start. " : "No headers/bodies. ") +
            "State is in memory only.",
        ],
      },
    };
  }
}
