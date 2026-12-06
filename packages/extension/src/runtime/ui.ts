/** Messages from content scripts and the extension popup. */
import type {Profile} from "@extension/protocol/index";
import {ready} from "@extension/runtime/boot";
import {closeTask, handBack, hold, holdTask, setPaused} from "@extension/runtime/lifecycle";
import {reconnect} from "@extension/runtime/native";
import type {PairingView} from "@extension/runtime/pairing";
import type {HoldReason, Session} from "@extension/runtime/session/index";
import {recordOf} from "@extension/runtime/session/tabs";
import {
  type PersistedFlag,
  flags,
  host,
  logError,
  pairing,
  sessions,
  setFlag,
} from "@extension/runtime/state";
import {NOTICE, dismiss} from "@extension/runtime/notifications";

/** One task as the popup shows it. */
export interface PopupSession {
  name: string;
  held: boolean;
  holdReason: HoldReason | null;
  help: {message: string; requestedAt: number} | null;
  tabs: number;
  hosts: string[];
  allowedDomains: string[] | null;
  borrow: {id: string; tabId: number; title: string} | null;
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
  sessions: PopupSession[];
}
type PerTask<T extends string> = {[K in T]: {type: K; session: string}}[T];
type Toggle<T extends string> = {[K in T]: {type: K; allowed: boolean}}[T];
/** Messages the popup sends. */
export type UiMessage =
  | {type: "ui:status"}
  | PerTask<"ui:hold" | "ui:show" | "ui:end" | "ui:handback">
  | {type: "ui:borrow"; session: string; id: string; approve: boolean}
  | {type: "ui:pause"; paused: boolean}
  | Toggle<"ui:eval" | "ui:clipboard" | "ui:auto-borrow">
  | {type: "ui:pairing-required"; required: boolean}
  | {type: "ui:pairing-decide"; id: string; approve: boolean}
  | {type: "ui:pairing-revoke"; id: string}
  | {type: "ui:rename"; name: string};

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
  return {
    profile: host.profile,
    connected: flags.connected,
    paused: flags.paused,
    allowEval: flags.allowEval,
    allowClipboard: flags.allowClipboard,
    autoBorrow: flags.autoBorrow,
    pairing: pairing.view(),
    sessions: await Promise.all(
      sessions.values().map(async (session) => ({
        name: session.name,
        held: session.held,
        holdReason: session.holdReason ?? null,
        help: session.help ?? null,
        tabs: session.tabs.length,
        hosts: await hosts(session),
        allowedDomains: session.allowedDomains ?? null,
        borrow: session.borrow
          ? {id: session.borrow.id, tabId: session.borrow.tabId, title: session.borrow.title}
          : null,
      })),
    ),
  };
}

async function showTask(session: Session): Promise<boolean> {
  const id = recordOf(session, session.selected)?.nativeTabId ?? session.tabs[0]?.nativeTabId;
  if (id === undefined) return false;
  const tab = await browser.tabs.update(id, {active: true});
  if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, {focused: true});
  return true;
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
    await closeTask(task).catch(logError);
    return {ended: true};
  },
  "ui:handback": async ({session}) => {
    const task = sessions.get(session);
    if (task) await handBack(task);
    return {handedBack: Boolean(task)};
  },
  // Only the request the popup showed: a newer one for another tab needs its own decision.
  "ui:borrow": async ({session, id, approve}) => {
    const pending = sessions.get(session)?.borrow;
    if (pending?.id === id) pending.decision = approve;
    return {decided: pending?.id === id};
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
    if (!pairing.view().pending.length) await dismiss(NOTICE.pairing);
    return pairing.view();
  },
  "ui:pairing-revoke": async ({id}) => {
    await pairing.revoke({id});
    return pairing.view();
  },
  "ui:rename": async (message) => {
    const name = message.name.trim();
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
