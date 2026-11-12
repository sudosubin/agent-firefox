/** Shared E2E state and helpers. Groups never rely on other groups' state: each opens its own. */
import assert from "node:assert/strict";
import fsSync from "node:fs";
import path from "node:path";
import {request as wireRequest} from "@extension-tests/e2e/wire";
import type {Args} from "@extension/protocol/index";
import type {Driver} from "@extension-tests/e2e/driver";
import type {createFixture} from "@extension-tests/e2e/fixture";

export type Run = (args: string[], success?: boolean) => Promise<any>;
export type Fixture = ReturnType<typeof createFixture>;
export interface Profile {
  id: string;
  origin: string;
}
/** The context with every PASS label prefixed by "[group]". */
export function forGroup(context: Context, group: string): Context {
  return {...context, log: (name: string) => context.log(`[${group}] ${name}`)};
}

export const text = async (task: Run, selector: string) =>
  (await task(["get", "text", selector])).value;

// Driver.chrome scripts that find a tab in the human's browser UI (tab strip).
export const BROWSER = "const w=Services.wm.getMostRecentWindow('navigator:browser');";
export const FIND =
  BROWSER + "const t=[...w.gBrowser.tabs].find(t=>t.linkedBrowser.currentURI.spec===arguments[0]);";

/** Opens the parity fixture in `session`; refs come from its first snapshot. */
export async function openParity(context: Context, session: string) {
  const task = context.as(session);
  const tab = await task(["open", context.origin + "/parity"]);
  const snapshot = await task(["snapshot", "-i"]);
  const ref = (name: string) => {
    const entry = Object.entries(snapshot.refs).find(
      ([, data]) => (data as {name: string}).name === name,
    );
    assert(entry, "Missing parity ref: " + name);
    return "@" + entry[0];
  };
  return {task, tab, ref};
}
