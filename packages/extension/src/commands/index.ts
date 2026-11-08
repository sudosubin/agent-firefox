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
import {handlers as act} from "@extension/commands/act/index";
import {handlers as navigate} from "@extension/commands/navigate/index";
import {handlers as observe} from "@extension/commands/observe/index";
import {handlers as sessionCommands} from "@extension/commands/session/index";
import {handlers as tabCommands} from "@extension/commands/tab/index";

