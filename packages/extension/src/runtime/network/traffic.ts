import {AgentError} from "@extension/protocol/index";
import {hostAllowed} from "@extension/runtime/session/policy";
import type {Session} from "@extension/runtime/session/index";
import {recordOf} from "@extension/runtime/session/tabs";

/** A session route: abort, or replace the response body of matching requests. */
export interface Route {
  url: string;
  action: "abort" | "fulfill";
  body?: string;
  /** webRequest resource types this route applies to (all when absent). */
  types?: string[];
}
/** CDP resource type names mapped to Firefox webRequest types. */
const TYPE_ALIASES: Record<string, string> = {
  xhr: "xmlhttprequest",
  fetch: "xmlhttprequest",
  document: "main_frame",
  iframe: "sub_frame",
  eventsource: "xmlhttprequest",
  manifest: "web_manifest",
};
const TYPES = new Set([
  "main_frame",
  "sub_frame",
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "media",
  "websocket",
  "web_manifest",
  "csp_report",
  "beacon",
  "imageset",
  "other",
]);
export function resourceTypes(names: string[] | undefined): string[] | undefined {
  if (!names?.length) return undefined;
  const types = names.map((name) => TYPE_ALIASES[name.toLowerCase()] || name.toLowerCase());
  if (!types.every((type) => TYPES.has(type)))
    throw new AgentError("invalid_arguments", "Unknown --resource-type", "none");
  return [...new Set(types)];
}
const MAX_ROUTES = 32;
/**
 * `*` matches any run of characters; everything else is literal. Routes and `wait --url` share it.
 * Each literal part takes its leftmost match, so a page-chosen URL costs linear scans, never
 * the exponential backtracking a `.*` regex can hit.
 */
export function globMatches(pattern: string, url: string): boolean {
  const parts = pattern.split("*");
  const head = parts.shift()!;
  if (!parts.length) return url === head;
  const tail = parts.pop()!;
  const end = url.length - tail.length;
  if (end < head.length || !url.startsWith(head) || !url.endsWith(tail)) return false;
  let at = head.length;
  for (const part of parts) {
    const found = url.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}
export function addRoute(session: Session, route: Route): Route[] {
  if (!route.url || (route.action !== "abort" && route.action !== "fulfill"))
    throw new AgentError("invalid_arguments", "Invalid route", "none");
  const routes = (session.routes || []).filter((item) => item.url !== route.url);
  if (routes.length >= MAX_ROUTES)
    throw new AgentError("route_limit", "At most 32 routes per session", "none");
  session.routes = [...routes, route];
  return session.routes;
}
export function removeRoute(session: Session, url?: string): number {
  const before = session.routes?.length || 0;
  session.routes = url ? (session.routes || []).filter((item) => item.url !== url) : [];
  if (!session.routes.length) session.routes = undefined;
  return before - (session.routes?.length || 0);
}
type Verdict =
  | {kind: "pass"}
  | {kind: "cancel"; reason: "policy" | "offline" | "route"}
  | {kind: "fulfill"; route: Route};
/** What to do with a tab's request: the strictest unheld tracking session wins. */
export function verdict(
  sessions: Iterable<Session>,
  tabId: number,
  url: string,
  type = "other",
): Verdict {
  if (tabId < 0) return {kind: "pass"};
  let fulfill: Route | undefined;
  for (const session of sessions) {
    if (session.held || !recordOf(session, tabId)) continue;
    if (session.allowedDomains && !hostAllowed(session.allowedDomains, url))
      return {kind: "cancel", reason: "policy"};
    if (session.offline) return {kind: "cancel", reason: "offline"};
    const route = session.routes?.find(
      (item) => (!item.types || item.types.includes(type)) && globMatches(item.url, url),
    );
    if (route?.action === "abort") return {kind: "cancel", reason: "route"};
    if (route) fulfill ??= route;
  }
  return fulfill ? {kind: "fulfill", route: fulfill} : {kind: "pass"};
}
export function extraHeaders(
  sessions: Iterable<Session>,
  tabId: number,
): Record<string, string> | undefined {
  let merged: Record<string, string> | undefined;
  for (const session of sessions)
    if ((session.headers || session.userAgent) && !session.held && recordOf(session, tabId))
      merged = {
        ...merged,
        ...(session.userAgent ? {"User-Agent": session.userAgent} : {}),
        ...session.headers,
      };
  return merged;
}
export function needsShaping(sessions: Iterable<Session>): {requests: boolean; headers: boolean} {
  const all = [...sessions];
  return {
    requests: all.some((s) => s.allowedDomains || s.offline || s.routes?.length),
    headers: all.some((s) => s.headers || s.userAgent),
  };
}
