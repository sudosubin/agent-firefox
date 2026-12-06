/** network replay: re-sends a captured GET/HEAD from the page. */
import {AgentError, type Args} from "@extension/protocol/index";
import type {ContentHandlers} from "@extension/content/commands/types";

const BODY_CHARACTERS = 64 * 1024;
async function replay(args: Args): Promise<Record<string, unknown>> {
  const method = (args.action || "GET").toUpperCase();
  if (!["GET", "HEAD"].includes(method))
    throw new AgentError("unsupported_method", "Only GET and HEAD requests are replayed", "none");
  const page = (globalThis as {content?: {fetch: typeof fetch}}).content?.fetch || fetch;
  const response = await page(args.url!, {method, credentials: "include", cache: "no-store"});
  // Read only as far as the returned text: a large body is never downloaded whole.
  let text = "";
  const reader = method === "HEAD" ? undefined : response.body?.getReader();
  if (reader) {
    const decoder = new TextDecoder();
    try {
      for (let done = false; !done && text.length <= BODY_CHARACTERS;) {
        const chunk = await reader.read();
        done = chunk.done;
        text += decoder.decode(chunk.value, {stream: !done});
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  return {
    status: response.status,
    url: response.url,
    contentType: response.headers.get("content-type"),
    body: text.slice(0, BODY_CHARACTERS),
    truncated: text.length > BODY_CHARACTERS,
  };
}

export const handlers: ContentHandlers = {"network.replay": (_ctx, args) => replay(args)};
