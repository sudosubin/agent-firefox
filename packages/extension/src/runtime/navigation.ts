import {AgentError, type Rpc} from "@extension/protocol/index";
export function normalizeUrl(value: string): string {
  try {
    const url = new URL(value.includes(":") ? value : "https://" + value);
    if (["https:", "http:"].includes(url.protocol)) return url.href;
  } catch {}
  throw new AgentError("unsupported_url", "Only HTTP(S) pages are supported");
}

/** Navigations a page or the agent cannot produce on their own. */
const TYPED = new Set(["typed", "auto_bookmark", "keyword", "keyword_generated", "generated"]);
