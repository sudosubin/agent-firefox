/** How a command declares where the pipeline runs it. */
import type {Args, COMMANDS, Rpc} from "@extension/protocol/index";
import type {Session} from "@extension/runtime/session/index";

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
/**
 * Stages in order: unpaired → (pairing, pause) → prepare → profile → (binding) → beforePolicy →
 * (policy, confirmations) → session → tab. Lease, hold and URL checks stay in the pipeline.
 */
export interface Handler {
  /** Runs before pairing is enforced (pairing itself). */
  unpaired?: (rpc: Rpc) => Promise<Output> | Output;
  /** Needs no session; runs after the pause check. */
  profile?: (rpc: Rpc, dispatch: Dispatch) => Promise<Output> | Output;
  /** Validates arguments before a session can be created. */
  prepare?: (rpc: Rpc) => void;
  /** May create the session; other commands need an existing session or a tab target. */
  startsSession?: true;
  /** Runs under any action policy; a function decides by the arguments. */
  policyExempt?: true | ((args: Args) => boolean);
  /** Resolve args.target to a tab before binding the session. */
  targetsTab?: true;
  /** args.target must already be a tab of this session (opened or borrowed). */
  ownedTarget?: true;
  /** Runs before the action policy and confirmations (confirm, deny). */
  beforePolicy?: (ctx: SessionContext) => Promise<Output> | Output;
  /** Session stage; returning undefined continues to the tab stage. */
  session?: (ctx: SessionContext) => Promise<Output | undefined> | Output | undefined;
  /** Tab stage; without it, or when it returns undefined, the page (content script) runs it. */
  tab?: (ctx: TabContext) => Promise<Output | undefined> | Output | undefined;
  /** Which URL must be allowed: the URL argument, or none (history moves). Default: the tab's URL. */
  checkUrl?: "argument" | "none";
  /** With args.url, open it before running (read/vitals/a11y URL). */
  visit?: true;
  /** Save task state afterwards (snapshot refs). */
  persist?: (args: Args) => boolean;
}
/** Keys must be commands in the generated table, so a typo fails to compile. */
export type CommandName = keyof typeof COMMANDS;
export type Handlers = Partial<Record<CommandName, Handler>>;
