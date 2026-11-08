import {AgentError, isReadOnly, type Args} from "@extension/protocol/index";
import {DocumentCommands} from "@extension/content/document";

const runtime = globalThis as typeof globalThis & {__agentFirefoxRuntime?: boolean};
