/** Input checks for values the generated wire types cannot constrain. */
import * as v from "valibot";
import {AgentError} from "@extension/protocol/errors";
/** Parses `value`, or throws invalid_arguments with `message`. */
function parse<S extends v.GenericSchema>(
  schema: S,
  value: unknown,
  message: string,
  effect?: "none",
): v.InferOutput<S> {
  const result = v.safeParse(schema, value);
  if (!result.success) throw new AgentError("invalid_arguments", message, effect);
  return result.output;
}

const SAME_SITE = ["no_restriction", "lax", "strict"] as const satisfies readonly SameSite[];
const unique = (list: string[]) => [...new Set(list)];
const CommandList = v.pipe(
  v.array(v.pipe(v.string(), v.regex(/^[a-z][a-z0-9.-]{0,63}$/))),
  v.maxLength(64),
  v.transform((list) => unique(list).sort()),
);
const ActionPolicy = v.union([
  v.object({allow: CommandList, deny: v.optional(v.undefined())}),
  v.object({deny: CommandList, allow: v.optional(v.undefined())}),
]);
