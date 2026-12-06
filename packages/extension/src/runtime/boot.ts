/** Startup: restores profile identity, flags and saved tasks. */
import {PROTOCOL, VERSION} from "@extension/protocol/index";
import {updatePolicyListener} from "@extension/runtime/network/requests";
import {
  PERSISTED_FLAGS,
  flags,
  host,
  pairing,
  refs,
  save,
  sessions,
} from "@extension/runtime/state";
import {holdSession} from "@extension/runtime/session/index";
import {restore} from "@extension/runtime/session/keys";
export const ready = (async () => {
  const local = await browser.storage.local.get([
    "profileId",
    "profileName",
    "pairing",
    ...PERSISTED_FLAGS,
  ]);
  for (const name of PERSISTED_FLAGS) flags[name] = local[name] === true;
  pairing.load(local.pairing);
  host.profile = {
    id: local.profileId || crypto.randomUUID(),
    name: local.profileName || "Firefox",
    version: VERSION,
    origin: browser.runtime.getURL(""),
  };
  await browser.storage.local.set({profileId: host.profile.id});
  // Task state survives restarts; tabs are rebound by their persistent keys.
  const {tasks: saved = {}} = await browser.storage.local.get("tasks");
  if (saved.protocol === PROTOCOL)
    for (const session of saved.sessions || []) sessions.set(session.name, session);
  for (const session of await restore(sessions.values())) {
    // Old native IDs may now name other tabs: the agent must re-list first.
    holdSession(session, "browser_restart");
    session.groupId = undefined;
  }
  refs.next = saved.nextRef || 0;
  updatePolicyListener();
  await save();
})();
