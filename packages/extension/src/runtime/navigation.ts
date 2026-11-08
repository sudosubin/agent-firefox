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
/** A human top-level commit: address bar, bookmarks, or reload/history outside agent activity. */
export function humanNavigation(
  details: {transitionType: string; transitionQualifiers?: string[]},
  now: number,
  agentNavigationUntil = 0,
  activityUntil = 0,
): boolean {
  if (agentNavigationUntil > now) return false;
  const qualifiers = details.transitionQualifiers || [];
  if (TYPED.has(details.transitionType) || qualifiers.includes("from_address_bar")) return true;
  // Reload and history moves can also come from page script the agent triggered.
  const ambiguous = details.transitionType === "reload" || qualifiers.includes("forward_back");
  return ambiguous && activityUntil <= now;
}
