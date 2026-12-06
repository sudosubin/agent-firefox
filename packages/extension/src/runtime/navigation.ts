import {AgentError, type Rpc} from "@extension/protocol/index";
import type {References} from "@extension/runtime/page/references";

export function normalizeUrl(value: string): string {
  try {
    const url = new URL(value.includes(":") ? value : "https://" + value);
    if (["https:", "http:"].includes(url.protocol)) return url.href;
  } catch {}
  throw new AgentError("unsupported_url", "Only HTTP(S) pages are supported");
}

export async function navigate(
  tab: number,
  verb: string,
  url: string | undefined,
  rpc: Rpc,
  refs: References,
): Promise<Record<string, unknown>> {
  refs.clear(tab);
  const {promise: completion, resolve, reject} = Promise.withResolvers<void>();
  type Details = {tabId: number; frameId: number; url: string; error?: string};
  // The top document of this tab, not a blank page before the real URL loads.
  const ours = (details: Details) =>
    details.tabId === tab && details.frameId === 0 && !(url && details.url === "about:blank");
  let started = false;
  const begin = (details: Details) => {
    if (details.tabId === tab && details.frameId === 0 && (!url || details.url === url))
      started = true;
  };
  const finish = (details: Details) => {
    if (ours(details) && (started || details.url === url)) resolve();
  };
  const failed = (details: Details) => {
    // Firefox aborts provisional channels (process switch, HTTPS-first fallback): await the next.
    if (/2152398850|NS_BINDING_ABORTED/.test(details.error || "")) return;
    if (ours(details) && started)
      reject(new AgentError("navigation_failed", details.error || "Navigation failed", "unknown"));
  };
  const timer = setTimeout(
    () =>
      reject(
        new AgentError(
          "navigation_timeout",
          "Navigation did not complete; inspect current URL",
          "unknown",
        ),
      ),
    rpc.timeout,
  );
  const cleanup = () => {
    clearTimeout(timer);
    browser.webNavigation.onBeforeNavigate.removeListener(begin);
    browser.webNavigation.onCompleted.removeListener(finish);
    browser.webNavigation.onHistoryStateUpdated.removeListener(finish);
    browser.webNavigation.onReferenceFragmentUpdated.removeListener(finish);
    browser.webNavigation.onErrorOccurred.removeListener(failed);
  };
  browser.webNavigation.onBeforeNavigate.addListener(begin);
  browser.webNavigation.onCompleted.addListener(finish);
  browser.webNavigation.onHistoryStateUpdated.addListener(finish);
  browser.webNavigation.onReferenceFragmentUpdated.addListener(finish);
  browser.webNavigation.onErrorOccurred.addListener(failed);
  // Attach a rejection handler before awaiting the browser API.
  completion.catch(() => {});
  try {
    if (verb === "open") await browser.tabs.update(tab, {url});
    else if (verb === "back") await browser.tabs.goBack(tab);
    else if (verb === "forward") await browser.tabs.goForward(tab);
    else await browser.tabs.reload(tab);
    await completion;
    const actual = await browser.tabs.get(tab);
    return {url: actual.url, title: actual.title};
  } finally {
    cleanup();
  }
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
