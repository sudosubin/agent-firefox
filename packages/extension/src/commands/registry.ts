/** How a command declares where the pipeline runs it. */
import type {Args, COMMANDS, Rpc} from "@extension/protocol/index";
import type {Session} from "@extension/runtime/session";

export type Output = Record<string, unknown>;
export type Dispatch = (rpc: Rpc) => Promise<Output>;
export interface SessionContext {
  rpc: Rpc;
  args: Args;
  session: Session;
  /** The tab named by args.target, for handlers that set targetsTab. */
  target?: browser.tabs.Tab;
  dispatch: Dispatch;
}
export interface TabContext extends SessionContext {
  tab: browser.tabs.Tab;
  tabId: number;
}
/** Keys must be commands in the generated table, so a typo fails to compile. */
export type CommandName = keyof typeof COMMANDS;
export type Handlers = Partial<Record<CommandName, Handler>>;
