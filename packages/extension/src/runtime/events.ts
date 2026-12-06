/** Browser events: human navigation, navigation commits and tab lifecycle. */
import {ready} from "@extension/runtime/boot";
import {connectNative} from "@extension/runtime/native";
import {humanNavigation} from "@extension/runtime/navigation";
import {badges, commitHooks, logError, save, sessions, trackers} from "@extension/runtime/state";
import {
  attachHooks,
  closedTabs,
  forgetTab,
  hold,
  invalidateTab,
} from "@extension/runtime/lifecycle";
import {agentUntil} from "@extension/runtime/attribution";
/** Event work waits for boot (restored tasks); failures are logged, never thrown at Firefox. */
function afterBoot(work: () => Promise<void>): void {
  ready.then(work).catch(logError);
}
// connectNative waits for startNative, which runs only once boot is ready.
browser.alarms.onAlarm.addListener(() => connectNative());
// A human reopening a closed task tab gets the task back on the new ID.
browser.tabs.onCreated.addListener((tab) => {
  setTimeout(() => {
    afterBoot(async () => {
      const session = await closedTabs.reopened(tab.id!, sessions);
      if (!session) return;
      await attachHooks(tab.id!);
      await badges.paintTab(sessions.values(), tab.id!);
      await save();
    });
  }, 1000);
});
browser.tabs.onRemoved.addListener((id) => {
  afterBoot(async () => {
    forgetTab(id);
    await save();
  });
});
browser.tabs.onUpdated.addListener(
  (tabId, change) => {
    // Firefox reports groupId here; the bundled webextension types lack it.
    const groupId = (change as {groupId?: number}).groupId;
    if (groupId === undefined) return;
    afterBoot(async () => {
      if (badges.onGroupChanged(sessions.values(), tabId, groupId)) await save();
    });
  },
  {properties: ["groupId"]},
);
browser.tabGroups.onRemoved.addListener((group) => {
  afterBoot(async () => {
    if (badges.onGroupRemoved(sessions.values(), group.id)) await save();
  });
});
browser.webNavigation.onCommitted.addListener((details) => {
  const owners = trackers(details.tabId);
  // Only task tabs hold refs, snapshot baselines and staged transfers; another tab's
  // navigation must not invalidate a snapshot in flight.
  if (owners.length)
    invalidateTab(details.tabId, details.frameId === 0 ? undefined : details.frameId);
  // Injections run now, synchronously, so they come before most page scripts.
  if (owners.length) for (const inject of commitHooks) inject(details, owners);
  // Classify at event time: a later agent command must not reclassify it.
  const agent = agentUntil(details.tabId);
  const human =
    details.frameId === 0 && humanNavigation(details, Date.now(), agent.navigation, agent.activity);
  afterBoot(async () => {
    if (!trackers(details.tabId).length) return;
    if (human) await hold(details.tabId, "human_navigation");
    await attachHooks(details.tabId, details.frameId);
    // Firefox resets per-tab badges when a tab navigates.
    if (details.frameId === 0) await badges.paintTab(sessions.values(), details.tabId);
  });
});
