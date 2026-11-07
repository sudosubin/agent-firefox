/** The command registry and the dispatch pipeline. */
import type {
  CommandName,
  Handler,
  Handlers,
  Output,
  SessionContext,
} from "@extension/commands/registry";
import {normalizeUrl} from "@extension/runtime/navigation";
import {handlers as navigate} from "@extension/commands/navigate/index";
