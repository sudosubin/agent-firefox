/** network replay: re-sends a captured GET/HEAD from the page. */
import {AgentError, type Args} from "@extension/protocol/index";
import type {ContentHandlers} from "@extension/content/commands/types";

async function replay(args: Args): Promise<Record<string, unknown>> {
  const method = (args.action || "GET").toUpperCase();
  if (!["GET", "HEAD"].includes(method))
    throw new AgentError("unsupported_method", "Only GET and HEAD requests are replayed", "none");
  const page = (globalThis as {content?: {fetch: typeof fetch}}).content?.fetch || fetch;
  const response = await page(args.url!, {method, credentials: "include", cache: "no-store"});
  const text = method === "HEAD" ? "" : await response.text();
  return {
    status: response.status,
    url: response.url,
    contentType: response.headers.get("content-type"),
    body: text.slice(0, 64 * 1024),
    truncated: text.length > 64 * 1024,
  };
}

export const handlers: ContentHandlers = {"network.replay": (_ctx, args) => replay(args)};
