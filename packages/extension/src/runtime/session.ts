import {
  AgentError,
  type Rpc,
  validateActionPolicy,
  validateAllowedDomains,
} from "@extension/protocol/index";
import type {Route} from "@extension/runtime/traffic";
import {type TabLike, recordOf, tabContainer} from "@extension/runtime/session-tabs";

/** Sessions: creating or matching one per request, holds and hand-back. */

/** Why a session stopped accepting mutations until hand-back. */
export type HoldReason = "human_input" | "human_navigation" | "help_requested" | "browser_restart";
export interface TaskTab {
  nativeTabId: number;
  id: string;
  created: boolean;
  touched?: boolean;
  /** Session-local alias; resolves to the native ID, never to a position. */
  label?: string;
  /** This session holds the tab's mutation lease. */
  leased?: boolean;
  /** Persistent stamp that survives restarts and tab reopening. */
  key?: string;
  /** The human let this task borrow this existing tab; tab return gives it back. */
  borrowed?: boolean;
}
export interface Session {
  name: string;
  nonce: string;
  container: string;
  selected?: number;
  tabs: TaskTab[];
  held: boolean;
  holdReason?: HoldReason;
  help?: {message: string; requestedAt: number};
  /** Tab group that collects tabs this session creates (presentation only). */
  groupId?: number;
  allowedDomains?: string[];
  /** Window created by `tab new --window`; only it may be resized. */
  windowId?: number;
  headers?: Record<string, string>;
  offline?: boolean;
  /** Emulated media features and type in this session's task tabs. */
  mediaFeatures?: Record<string, string>;
  /** Profile-wide prefers-color-scheme override owned by this session. */
  media?: "dark" | "light";
  geo?: {latitude: number; longitude: number; accuracy: number};
  routes?: Route[];
  /** Commands held for "confirm ID" (fixed when the session starts). */
  confirmActions?: string[];
  /** Allow or deny list of commands (fixed when the session starts). */
  actionPolicy?: {allow?: string[]; deny?: string[]};
  /** set device: preset name and the User-Agent sent from task tabs. */
  device?: string;
  userAgent?: string;
  /** frame TARGET: later CSS selectors run in this frame of this tab. */
  frameTarget?: {tab: number; frame: number};
  /** Page scripts run at each commit in task tabs (initscript, eval-gated). */
  initScripts?: {id: string; code: string}[];
  /** --enable react-devtools / react renders start: install the React hook at each commit. */
  reactHook?: boolean;
  /** --enable webmcp: provide navigator.modelContext in task tabs at each commit. */
  webmcp?: boolean;
  /** A pending "tab borrow" waiting for the human's popup decision. */
  borrow?: {tabId: number; title: string; requestedAt: number; decision?: boolean};
}

export function sessionInfo({nonce: _, ...info}: Session): Omit<Session, "nonce"> {
  return info;
}
function sameList(a: string[] = [], b: string[] = []): boolean {
  return new Set(a).symmetricDifference(new Set(b)).size === 0;
}
function samePolicy(a: Session["actionPolicy"], b: Session["actionPolicy"]): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    (a.allow === undefined) === (b.allow === undefined) &&
    sameList(a.allow ?? a.deny, b.allow ?? b.deny)
  );
}
export function resolveSession(
  existing: Session | undefined,
  request: Pick<Rpc, "command" | "session" | "allowedDomains" | "confirmActions" | "actionPolicy">,
  requested?: string,
  target?: TabLike,
): Session {
  const allowedDomains = validateAllowedDomains(request.allowedDomains);
  const policy = validateActionPolicy(request.actionPolicy);
  const confirmActions = request.confirmActions?.length
    ? [...new Set(request.confirmActions)]
    : undefined;
  if (existing) {
    if (
      (policy && !samePolicy(policy, existing.actionPolicy)) ||
      (confirmActions && !sameList(confirmActions, existing.confirmActions))
    )
      throw new AgentError(
        "policy_mismatch",
        "This session's action policy was fixed when it started; use a new session",
        "none",
      );
    if (requested && existing.container !== requested)
      throw new AgentError("container_mismatch", "Session is bound to a different container");
    if (allowedDomains && !sameList(allowedDomains, existing.allowedDomains))
      throw new AgentError(
        "policy_mismatch",
        "This session's allowed-domains policy was fixed when it started; use a new session",
        "none",
      );
    return existing;
  }
  if (!["open", "tab.new", "request-help"].includes(request.command) && !target)
    throw new AgentError("session_not_found", "Start with open, tab new, or tab N");
  const inferred = target ? tabContainer(target) : undefined;
  if (requested && inferred && requested !== inferred)
    throw new AgentError(
      "container_mismatch",
      "Tab is in another container; use a separate session",
      "none",
    );
  return {
    name: request.session,
    nonce: crypto.randomUUID(),
    container: requested || inferred || "firefox-default",
    tabs: [],
    held: false,
    ...(allowedDomains ? {allowedDomains} : {}),
    ...(policy ? {actionPolicy: policy} : {}),
    ...(confirmActions ? {confirmActions} : {}),
  };
}
export async function containerId(value?: string): Promise<string> {
  if (!value || value === "firefox-default") return "firefox-default";
  let identities: browser.contextualIdentities.ContextualIdentity[];
  try {
    identities = await browser.contextualIdentities.query({});
  } catch {
    throw new AgentError("containers_unavailable", "Containers are disabled or unavailable");
  }
  const matches = identities.filter(
    (identity) => value === identity.cookieStoreId || value === identity.name,
  );
  if (matches.length !== 1)
    throw new AgentError(
      matches.length ? "ambiguous_container" : "container_not_found",
      "Select a unique existing container ID; no fallback to default",
    );
  return matches[0].cookieStoreId;
}
/** A later hold replaces the reason only if it asks at least as much of the agent. */
const HOLD_RANK: Record<HoldReason, number> = {
  human_input: 0,
  human_navigation: 0,
  browser_restart: 1,
  help_requested: 2,
};
/** Stops SESSION accepting mutations until hand-back. */
export function holdSession(session: Session, reason: HoldReason): void {
  if (!session.held || HOLD_RANK[reason] >= HOLD_RANK[session.holdReason ?? "human_input"])
    session.holdReason = reason;
  session.held = true;
}
/** Holds every session tracking the tab. */
export function holdTab(sessions: Iterable<Session>, id: number, reason: HoldReason): boolean {
  let affected = false;
  for (const session of sessions) {
    const tab = recordOf(session, id);
    if (!tab) continue;
    holdSession(session, reason);
    tab.touched = true;
    affected = true;
  }
  return affected;
}
export function release(session: Session): void {
  session.held = false;
  session.holdReason = undefined;
  session.help = undefined;
}
export function canAct(session: Session, paused: boolean): void {
  if (paused)
    throw new AgentError(
      "automation_paused",
      "Resume automation in the Firefox extension UI",
      "none",
    );
  if (session.held && session.holdReason === "help_requested")
    throw new AgentError(
      "help_pending",
      "Waiting for the human to hand back in the extension popup; use wait --handback",
      "none",
    );
  if (session.held)
    throw new AgentError(
      "human_intervention",
      session.holdReason === "browser_restart"
        ? "Firefox restarted and tab IDs changed. Run tab list, then resume."
        : session.holdReason === "human_navigation"
          ? "User navigated this task's tab. Reconcile state and resume only after hand-back."
          : "User interacted with this task. Reconcile state and resume only after hand-back.",
      "none",
    );
}
