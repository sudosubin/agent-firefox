/** Messages from content scripts and the extension popup. */
import type {Profile} from "@extension/protocol/index";
import {ready} from "@extension/runtime/boot";
import {
  closeTask,
  handBack,
  hold,
  invalidateTab,
  repaint,
  syncHooks,
} from "@extension/runtime/lifecycle";
import {reconnect} from "@extension/runtime/native";
import type {PairingView} from "@extension/runtime/pairing";
import type {HoldReason, Session} from "@extension/runtime/session";
import {recordOf} from "@extension/runtime/session-tabs";
import {
  type ClosedBy,
  type PersistedFlag,
  content,
  dismiss,
  flags,
  host,
  logError,
  pairing,
  save,
  sessionClosed,
  sessions,
  setFlag,
  transfers,
} from "@extension/runtime/state";

/** One task as the popup shows it. */
export interface PopupSession {
  name: string;
  held: boolean;
  holdReason: HoldReason | null;
  help: {message: string; requestedAt: number} | null;
  tabs: number;
  hosts: string[];
  allowedDomains: string[] | null;
  borrow: {tabId: number; title: string} | null;
}
/** The answer to "ui:status". */
export interface PopupStatus {
  profile: Profile;
  connected: boolean;
  paused: boolean;
  allowEval: boolean;
  allowClipboard: boolean;
  autoBorrow: boolean;
  pairing: PairingView;
  ended: {name: string; by: ClosedBy; at: number}[];
  sessions: PopupSession[];
}
type PerTask<T extends string> = {[K in T]: {type: K; session: string}}[T];
type Toggle<T extends string> = {[K in T]: {type: K; allowed: boolean}}[T];
/** Messages the popup sends. */
export type UiMessage =
  | {type: "ui:status"}
  | PerTask<"ui:hold" | "ui:show" | "ui:end" | "ui:handback">
  | {type: "ui:borrow"; session: string; approve: boolean}
  | {type: "ui:pause"; paused: boolean}
  | Toggle<"ui:eval" | "ui:clipboard" | "ui:auto-borrow">
  | {type: "ui:pairing-required"; required: boolean}
  | {type: "ui:pairing-decide"; id: string; approve: boolean}
  | {type: "ui:pairing-revoke"; id: string}
  | {type: "ui:rename"; name: string};

/** Recently ended tasks, so the popup can say why a task disappeared. In memory only. */
const ENDED_FOR = 10 * 60_000;
const ended: PopupStatus["ended"] = [];
sessionClosed.push((session, by) => {
  ended.unshift({name: session.name, by, at: Date.now()});
  ended.length = Math.min(ended.length, 5);
});

async function hosts(session: Session): Promise<string[]> {
  const names = new Set<string>();
  for (const tab of session.tabs) {
    const url = (await browser.tabs.get(tab.nativeTabId).catch(() => undefined))?.url;
    try {
      if (url && /^https?:/.test(url)) names.add(new URL(url).hostname);
    } catch {}
  }
  return [...names];
}
async function status(): Promise<PopupStatus> {
  while (ended.length && Date.now() - ended.at(-1)!.at > ENDED_FOR) ended.pop();
  return {
    profile: host.profile,
    connected: flags.connected,
    paused: flags.paused,
    allowEval: flags.allowEval,
    allowClipboard: flags.allowClipboard,
    autoBorrow: flags.autoBorrow,
    pairing: pairing.view(),
    ended,
    sessions: await Promise.all(
      sessions.values().map(async (session) => ({
        name: session.name,
        held: session.held,
        holdReason: session.holdReason ?? null,
        help: session.help ?? null,
        tabs: session.tabs.length,
        hosts: await hosts(session),
        allowedDomains: session.allowedDomains ?? null,
        borrow: session.borrow ? {tabId: session.borrow.tabId, title: session.borrow.title} : null,
      })),
    ),
  };
}

/** A paused task waits for hand-back, as after human input. */
async function holdTask(session: Session): Promise<void> {
  session.held = true;
  session.holdReason ??= "human_input";
  for (const tab of session.tabs) {
    invalidateTab(tab.nativeTabId);
    await syncHooks(tab.nativeTabId);
  }
  await repaint(session);
  await save();
}

async function showTask(session: Session): Promise<boolean> {
  const id = recordOf(session, session.selected)?.nativeTabId ?? session.tabs[0]?.nativeTabId;
  if (id === undefined) return false;
  const tab = await browser.tabs.update(id, {active: true});
  if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, {focused: true});
  return true;
}

async function setPaused(paused: boolean): Promise<{paused: boolean}> {
  await setFlag("paused", paused);
  if (paused) {
    content.clear();
    transfers.discard();
    for (const session of sessions.values())
      for (const tab of session.tabs)
        browser.tabs.sendMessage(tab.nativeTabId, {type: "af:pause"}).catch(() => {});
  } else
    for (const session of sessions.values())
      for (const tab of session.tabs) await syncHooks(tab.nativeTabId);
  return {paused};
}
const toggle =
  (name: PersistedFlag) =>
  async ({allowed}: {allowed: boolean}) => {
    await setFlag(name, allowed);
    return {[name]: allowed};
  };

type PopupHandlers = {
  [T in UiMessage["type"]]: (message: Extract<UiMessage, {type: T}>) => Promise<unknown>;
};
const POPUP: PopupHandlers = {
  "ui:status": status,
  "ui:hold": async ({session}) => {
    const task = sessions.get(session);
    if (task) await holdTask(task);
    return {held: Boolean(task)};
  },
  "ui:show": async ({session}) => {
    const task = sessions.get(session);
    return {shown: task ? await showTask(task) : false};
  },
  "ui:end": async ({session}) => {
    const task = sessions.get(session);
    if (!task) return {ended: false};
    await closeTask(task, "you").catch(logError);
    return {ended: true};
  },
  "ui:handback": async ({session}) => {
    const task = sessions.get(session);
    if (task) await handBack(task);
    return {handedBack: Boolean(task)};
  },
  "ui:borrow": async ({session, approve}) => {
    const task = sessions.get(session);
    if (task?.borrow) task.borrow.decision = approve;
    return {decided: Boolean(task?.borrow)};
  },
  "ui:pause": ({paused}) => setPaused(paused),
  "ui:eval": toggle("allowEval"),
  "ui:clipboard": toggle("allowClipboard"),
  "ui:auto-borrow": toggle("autoBorrow"),
  "ui:pairing-required": async ({required}) => {
    await pairing.setRequired(required);
    return pairing.view();
  },
  "ui:pairing-decide": async ({id, approve}) => {
    await pairing.decide(id, approve);
    if (!pairing.view().pending.length) await dismiss("af-pair");
    return pairing.view();
  },
  "ui:pairing-revoke": async ({id}) => {
    await pairing.revoke({id});
    return pairing.view();
  },
  "ui:rename": async (message) => {
    const name = String(message.name ?? "").trim();
    if (!name || name.length > 80) return {error: "Profile name must be 1..80 characters"};
    host.profile = {...host.profile, name};
    await browser.storage.local.set({profileName: name});
    reconnect();
    return {profile: host.profile};
  },
};

browser.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== browser.runtime.id) return undefined;
  const tabId = sender.tab?.id;
  if (message.type === "af:human" && tabId !== undefined)
    return ready.then(() => hold(tabId, "human_input"));
  // Only the extension popup may change global pause, names or hand-back.
  if (sender.url !== browser.runtime.getURL("popup.html") || !Object.hasOwn(POPUP, message.type))
    return undefined;
  const handler = POPUP[message.type as UiMessage["type"]] as (
    message: UiMessage,
  ) => Promise<unknown>;
  return ready.then(() => handler(message));
});
