/** Data: cookies of the selected tab, and staged file transfers. */
import {cookies} from "@extension/commands/data/cookies";
import type {Handler, Handlers} from "@extension/commands/registry";
import {AgentError, isReadOnly} from "@extension/protocol/index";
