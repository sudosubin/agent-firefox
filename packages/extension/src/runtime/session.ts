import {
  AgentError,
  type Rpc,
  validateActionPolicy,
  validateAllowedDomains,
} from "@extension/protocol/index";
import type {Route} from "@extension/runtime/traffic";
/** Sessions: creating or matching one per request, holds and hand-back. */

/** Why a session stopped accepting mutations until hand-back. */
export type HoldReason = "human_input" | "human_navigation" | "help_requested" | "browser_restart";
export interface Session {
  name: string;
  nonce: string;
  selected?: number;
  tabs: TaskTab[];
  help?: {message: string; requestedAt: number};
  /** Tab group that collects tabs this session creates (presentation only). */
  groupId?: number;
  /** Window created by `tab new --window`; only it may be resized. */
  windowId?: number;
  headers?: Record<string, string>;
  offline?: boolean;
  geo?: {latitude: number; longitude: number; accuracy: number};
  routes?: Route[];
  /** set device: preset name and the User-Agent sent from task tabs. */
  device?: string;
  userAgent?: string;
  /** frame TARGET: later CSS selectors run in this frame of this tab. */
  frameTarget?: {tab: number; frame: number};
}

function sameList(a: string[] = [], b: string[] = []): boolean {
  return new Set(a).symmetricDifference(new Set(b)).size === 0;
}
