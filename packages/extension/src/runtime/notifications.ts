/** Requests for a human decision: a system notification, and the toolbar popup too. */
import {logError} from "@extension/runtime/state";

/** Notification IDs: one help request and one borrow request per session, one pairing prompt. */
export const NOTICE = {
  help: (session: string) => "af-help:" + session,
  borrow: (session: string) => "af-borrow:" + session,
  pairing: "af-pair",
} as const;
/** Firefox opens the popup only in a focused window; the notification stays as the fallback. */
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
