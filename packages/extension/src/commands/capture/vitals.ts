import {inPage, loadScript} from "@extension/runtime/page/world";

/** web-vitals (page-vitals.ts), read once its observers have reported. */
export async function vitals(tabId: number): Promise<Record<string, unknown>> {
  await loadScript(tabId, "vitals.js");
  return inPage<Record<string, unknown>>(tabId, async () => {
    // Observers report the buffered timeline asynchronously; wait in the page.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const vitals = (globalThis as unknown as Record<symbol, {snapshot(): unknown} | undefined>)[
      Symbol.for("agent-firefox.vitals")
    ];
    return vitals?.snapshot() ?? {error: "web-vitals did not load"};
  });
}
