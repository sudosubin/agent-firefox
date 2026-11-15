/** The command registry and the dispatch pipeline. */
import type {
  CommandName,
  Handler,
  Handlers,
  Output,
  SessionContext,
} from "@extension/commands/registry";
import {agentNavigate, commandTab, sessionFor} from "@extension/runtime/lifecycle";
import {normalizeUrl} from "@extension/runtime/navigation";
import {acquireLease, getTab, ownedTab, resolveTabTarget} from "@extension/runtime/session-tabs";
import {handlers as act} from "@extension/commands/act/index";
import {handlers as navigate} from "@extension/commands/navigate/index";
import {handlers as network} from "@extension/commands/network/index";
import {handlers as observe} from "@extension/commands/observe/index";
import {handlers as pageCommands} from "@extension/commands/page/index";
import {handlers as sessionCommands} from "@extension/commands/session/index";
import {handlers as tabCommands} from "@extension/commands/tab/index";

/** Built from the command groups (named as the CLI groups). */
export const REGISTRY: Handlers = {
  ...system,
  ...sessionCommands,
  ...automation,
  ...tabCommands,
  ...navigate,
  ...observe,
  ...act,
  ...pageCommands,
  ...network,
  ...set,
  ...capture,
  ...data,
};
