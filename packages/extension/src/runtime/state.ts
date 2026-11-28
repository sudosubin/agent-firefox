/** Shared background state and the small helpers every command needs. */
import {PROTOCOL, type Profile} from "@extension/protocol/index";
import {ContentBridge} from "@extension/runtime/content-bridge";
import {ContentCommands} from "@extension/runtime/content-commands";
import {NetworkLog} from "@extension/runtime/network-log";
import {Pairing} from "@extension/runtime/pairing";
import {Confirmations} from "@extension/runtime/policy";
import {References} from "@extension/runtime/references";
import {type Session, canAct} from "@extension/runtime/session";
import {recordOf} from "@extension/runtime/session-tabs";
import {TabBadges} from "@extension/runtime/tab-badges";
import {TransferRouter} from "@extension/runtime/transfers";

export const sessions = new Map<string, Session>();
export const logError = (cause: unknown) =>
  console.error("agent-firefox background: " + String(cause));

/** Who ended a task, as the popup reports it. */
export type ClosedBy = "you" | "agent";
/** Lifecycle hooks; per-session cleanup goes through sessionClosed or perSession, not closeTask. */
export const sessionClosed: ((session: Session, by: ClosedBy) => void)[] = [];
/** Injections at a task-tab commit, before most page scripts; `owners` is never empty. */
export const commitHooks: ((
  details: browser.webNavigation._OnCommittedDetails,
  owners: Session[],
) => void)[] = [];

/** In-memory state per session (by nonce), never persisted, dropped when the session closes. */
export function perSession<T>(onClose?: () => void): Map<string, T> {
  const values = new Map<string, T>();
  sessionClosed.push((session) => {
    if (values.delete(session.nonce)) onClose?.();
  });
  return values;
}

/**
 * Asks the human for a decision: a system notification, and the toolbar popup too.
 * Firefox opens the popup only in a focused window; the notification stays as the fallback.
 */
export async function askHuman(id: string, title: string, message: string): Promise<void> {
  await browser.notifications.create(id, {type: "basic", title, message}).catch(logError);
  await browser.action.openPopup().catch(() => {});
}
/** Clears an askHuman notification once the request is settled. */
export async function dismiss(id: string): Promise<void> {
  await browser.notifications.clear(id).catch(() => {});
}
// Every notification is an askHuman request; clicking one opens the popup to decide.
browser.notifications.onClicked.addListener(() => void browser.action.openPopup().catch(() => {}));

export const networkLogs = perSession<NetworkLog>();
export const refs = new References(),
  bridge = new ContentBridge(),
  confirmations = new Confirmations();
export const transfers = new TransferRouter(bridge, refs, assertControl),
  content = new ContentCommands(bridge, refs, assertControl),
  badges = new TabBadges(logError);
sessionClosed.push((session) => {
  confirmations.forget(session);
  content.clear(undefined, session.nonce);
  transfers.discard(undefined, session.nonce);
  refs.clearSession(session.nonce);
});
export const pairing = new Pairing((state) => browser.storage.local.set({pairing: state}));
/** Sessions with a command in flight; other sessions run concurrently. */
export const busy = new Set<string>();
/** Tab -> time until which agent commands may cause navigations there. */
export const activity = new Map<number, number>(),
  agentNavigation = new Map<number, number>();
/** Mutable flags shared across modules (ES module bindings cannot be reassigned by importers). */
export const flags = {
  paused: false,
  allowEval: false,
  allowClipboard: false,
  autoBorrow: false,
  connected: false,
};
/** Flags the popup sets; kept in storage.local under the same names. */
export const PERSISTED_FLAGS = ["paused", "allowEval", "allowClipboard", "autoBorrow"] as const;
export type PersistedFlag = (typeof PERSISTED_FLAGS)[number];
export async function setFlag(name: PersistedFlag, value: boolean): Promise<void> {
  flags[name] = value;
  await browser.storage.local.set({[name]: value});
}
export const host: {native?: browser.runtime.Port; profile: Profile} = {
  profile: undefined as unknown as Profile,
};
export async function save(): Promise<void> {
  await browser.storage.local.set({
    tasks: {sessions: [...sessions.values()], nextRef: refs.next, protocol: PROTOCOL},
  });
}
export function assertControl(session: Session): void {
  canAct(session, flags.paused);
}
export function trackers(tabId: number): Session[] {
  return sessions
    .values()
    .filter((session) => recordOf(session, tabId))
    .toArray();
}
/** Non-blocking dialogs only while an unheld session controls the tab. */
export function armed(tabId: number): boolean {
  const owners = trackers(tabId);
  return !flags.paused && owners.length > 0 && owners.every((session) => !session.held);
}
export function networkFor(session: Session): NetworkLog {
  let log = networkLogs.get(session.nonce);
  if (!log) {
    log = new NetworkLog();
    networkLogs.set(session.nonce, log);
  }
  return log;
}
