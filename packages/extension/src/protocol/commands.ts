import type {Args} from "@extension/protocol/types";
/** Command facts from the Rust command table (cli/src/commands/spec.rs, contracts:generate). */
type Name = keyof typeof COMMANDS;
type Spec = (typeof COMMANDS)[Name];
const spec = (command: string): Spec | undefined => COMMANDS[command as Name];
const named = (test: (spec: Spec) => boolean) =>
  (Object.keys(COMMANDS) as Name[]).filter((name) => test(COMMANDS[name]));

const actionRules = READ_ONLY_ACTIONS as Record<string, readonly string[]>;
