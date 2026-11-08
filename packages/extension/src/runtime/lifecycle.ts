import {navigate} from "@extension/runtime/navigation";
import {ClosedTabs, stamp} from "@extension/runtime/tab-keys";

/** Runs an agent navigation; commits during it and 1s after (late redirects) are the agent's. */
export async function agentNavigate(
  tabId: number,
  verb: string,
  url: string | undefined,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  agentNavigation.set(tabId, Date.now() + rpc.timeout + 1000);
  try {
    return await navigate(tabId, verb, url, rpc, refs);
  } finally {
    agentNavigation.set(tabId, Date.now() + 1000);
  }
}
export const closedTabs = new ClosedTabs();
