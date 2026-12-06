/** Running fixed functions inside pages. Page-provided code never reaches here. */
type Func = (...args: never[]) => unknown;
interface Where {
  /** Default 0: the top document. */
  frame?: number;
  /** Default MAIN (the page's own world); ISOLATED shares the content script's world. */
  world?: "MAIN" | "ISOLATED";
}
/** Runs one function in a document and returns its (structured-cloned) result. */
export async function inPage<T>(
  tabId: number,
  func: Func,
  args: unknown[] = [],
  where: Where = {},
) {
  const [result] = await browser.scripting.executeScript({
    target: {tabId, frameIds: [where.frame ?? 0]},
    world: where.world ?? "MAIN",
    args: args as [],
    func: func as () => unknown,
  });
  return result?.result as T;
}
/** At a navigation commit, before most page scripts run; failures are ignored. */
export function atCommit(
  details: {tabId: number; frameId: number},
  func: Func,
  args: unknown[] = [],
): void {
  browser.scripting
    .executeScript({
      target: {tabId: details.tabId, frameIds: [details.frameId]},
      world: "MAIN",
      injectImmediately: true,
      args: args as [],
      func: func as () => unknown,
    })
    .catch(() => {});
}
/** Loads a bundled script (vite.config.ts SCRIPTS); `immediately` runs it at the commit. */
export async function loadScript(
  tabId: number,
  file: string,
  where: Where & {immediately?: boolean} = {},
): Promise<void> {
  await browser.scripting.executeScript({
    target: {tabId, frameIds: [where.frame ?? 0]},
    world: where.world ?? "MAIN",
    ...(where.immediately ? {injectImmediately: true} : {}),
    files: [file],
  });
}
