import type {Args} from "@extension/protocol/types";
import {COMMANDS, READ_ONLY_ACTIONS} from "@extension/protocol/generated/constants";

/** Command facts from the Rust command table (cli/src/commands/spec.rs, contracts:generate). */
type Name = keyof typeof COMMANDS;
type Spec = (typeof COMMANDS)[Name];
const spec = (command: string): Spec | undefined => COMMANDS[command as Name];
const named = (test: (spec: Spec) => boolean) =>
  (Object.keys(COMMANDS) as Name[]).filter((name) => test(COMMANDS[name]));

/** Sent to the content script of the target document. */
export const DOM_COMMANDS: string[] = named((s) => s.scope === "document");
/** Served from the page hook buffers of every frame. */
export const PAGE_HOOK_COMMANDS: string[] = named((s) => s.scope === "hook");
/** Commands that do not bind a session and skip the per-session gate. */
export const UNBOUND = new Set<string>(named((s) => s.scope === "profile"));
export function isBatchCommand(command: string): boolean {
  return spec(command)?.batch === true;
}
const actionRules = READ_ONLY_ACTIONS as Record<string, readonly string[]>;
/** From the table; some commands are read-only only for certain actions ("" = none). */
export function isReadOnly(command: string, args: Args): boolean {
  const actions = actionRules[command];
  if (actions) return actions.includes(args.action ?? "");
  return spec(command)?.readOnly === true;
}
export function allowedWhilePaused(command: string, args: Args): boolean {
  return spec(command)?.pausable === true || isReadOnly(command, args);
}
