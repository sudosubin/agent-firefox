/** Messages from content scripts and the extension popup. */
import type {Profile} from "@extension/protocol/index";
import {ready} from "@extension/runtime/boot";
import {recordOf} from "@extension/runtime/session-tabs";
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
  | {type: "ui:borrow"; session: string; approve: boolean}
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
