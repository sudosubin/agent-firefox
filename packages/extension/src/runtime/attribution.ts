/** Which page events count as the agent's: those during and shortly after its own commands. */

/** After a mutating command, page events in that tab count as the agent's for this long. */
export const AGENT_ACTIVITY_MS = 3000;
/** After an agent navigation, late redirects still count as the agent's for this long. */
const LATE_REDIRECT_MS = 1000;

/** Tab -> until when page events count as the agent's (mutating commands). */
const activity = new Map<number, number>();
/** Tab -> until when top-level commits count as the agent's (agent navigations). */
const navigation = new Map<number, number>();

/** A mutating command in TAB that may run up to TIMEOUT ms. */
export function commandStarted(tab: number, timeout: number): void {
  activity.set(tab, Date.now() + timeout + AGENT_ACTIVITY_MS);
}
export function commandEnded(tab: number): void {
  activity.set(tab, Date.now() + AGENT_ACTIVITY_MS);
}
/** An agent navigation in TAB that may run up to TIMEOUT ms. */
export function navigationStarted(tab: number, timeout: number): void {
  navigation.set(tab, Date.now() + timeout + LATE_REDIRECT_MS);
}
export function navigationEnded(tab: number): void {
  navigation.set(tab, Date.now() + LATE_REDIRECT_MS);
}
/** pushState commits without a navigation; its history entry is the agent's for a moment. */
export function pushedState(tab: number): void {
  navigation.set(tab, Date.now() + 2 * LATE_REDIRECT_MS);
}
/** Until when each kind of page event in TAB is the agent's. */
export function agentUntil(tab: number): {navigation?: number; activity?: number} {
  return {navigation: navigation.get(tab), activity: activity.get(tab)};
}
export function forgetAttribution(tab: number): void {
  activity.delete(tab);
  navigation.delete(tab);
}
