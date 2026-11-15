import {AgentError} from "@extension/protocol/index";
import type {Session} from "@extension/runtime/session";
import {recordOf} from "@extension/runtime/session-tabs";

/** CDP resource type names mapped to Firefox webRequest types. */
const TYPE_ALIASES: Record<string, string> = {
  xhr: "xmlhttprequest",
  fetch: "xmlhttprequest",
  document: "main_frame",
  iframe: "sub_frame",
  eventsource: "xmlhttprequest",
  manifest: "web_manifest",
};
export function resourceTypes(names: string[] | undefined): string[] | undefined {
  if (!names?.length) return undefined;
  const types = names.map((name) => TYPE_ALIASES[name.toLowerCase()] || name.toLowerCase());
  if (!types.every((type) => TYPES.has(type)))
    throw new AgentError("invalid_arguments", "Unknown --resource-type", "none");
  return [...new Set(types)];
}
const MAX_ROUTES = 32;
/** `*` matches any run of characters; everything else is literal. Routes and `wait --url` share it. */
export function globMatches(pattern: string, url: string): boolean {
  const source = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp("^" + source + "$").test(url);
}
