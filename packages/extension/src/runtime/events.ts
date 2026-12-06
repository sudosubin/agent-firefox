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
// connectNative waits for startNative, which runs only once boot is ready.
browser.alarms.onAlarm.addListener(() => connectNative());
// A human reopening a closed task tab gets the task back on the new ID.
browser.tabs.onCreated.addListener((tab) => {
  setTimeout(() => {
    ready
      .then(async () => {
        const session = await closedTabs.reopened(tab.id!, sessions);
        if (!session) return;
        await attachHooks(tab.id!);
        await badges.paintTab(sessions.values(), tab.id!);
        await save();
      })
      .catch(logError);
  }, 1000);
});
browser.tabs.onRemoved.addListener((id) => {
  ready
    .then(async () => {
      forgetTab(id);
      await save();
    })
    .catch(logError);
});
browser.tabs.onUpdated.addListener(
  (tabId, change) => {
    // Firefox reports groupId here; the bundled webextension types lack it.
    const groupId = (change as {groupId?: number}).groupId;
    if (groupId === undefined) return;
    ready
      .then(async () => {
        if (badges.onGroupChanged(sessions.values(), tabId, groupId)) await save();
      })
      .catch(logError);
  },
  {properties: ["groupId"]},
);
browser.tabGroups.onRemoved.addListener((group) => {
  ready
    .then(async () => {
      if (badges.onGroupRemoved(sessions.values(), group.id)) await save();
    })
    .catch(logError);
});
browser.webNavigation.onCommitted.addListener((details) => {
  invalidateTab(details.tabId, details.frameId === 0 ? undefined : details.frameId);
  // Injections run now, synchronously, so they come before most page scripts.
  const owners = trackers(details.tabId);
  if (owners.length) for (const inject of commitHooks) inject(details, owners);
  // Classify at event time: a later agent command must not reclassify it.
  const agent = agentUntil(details.tabId);
  const human =
    details.frameId === 0 && humanNavigation(details, Date.now(), agent.navigation, agent.activity);
  ready
    .then(async () => {
      if (!trackers(details.tabId).length) return;
      if (human) await hold(details.tabId, "human_navigation");
      await attachHooks(details.tabId, details.frameId);
      // Firefox resets per-tab badges when a tab navigates.
      if (details.frameId === 0) await badges.paintTab(sessions.values(), details.tabId);
    })
    .catch(logError);
});
