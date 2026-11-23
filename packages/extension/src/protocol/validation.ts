/** Input checks for values the generated wire types cannot constrain. */
import * as v from "valibot";
import {AgentError} from "@extension/protocol/errors";
import {LIMITS} from "@extension/protocol/generated/constants";
import {encodedSize} from "@extension/protocol/limits";
import type {CookieInput, ImageFormat, SameSite} from "@extension/protocol/types";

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

// oxlint-disable-next-line no-control-regex -- Cookies must reject ASCII control characters.
const COOKIE_TEXT = /^[^\x00-\x1f\x7f;]*$/;
const SAME_SITE = ["no_restriction", "lax", "strict"] as const satisfies readonly SameSite[];
const Cookie = v.pipe(
  v.strictObject({
    name: v.pipe(v.string(), v.minLength(1), v.regex(COOKIE_TEXT)),
    value: v.pipe(v.string(), v.regex(COOKIE_TEXT)),
    path: v.optional(v.pipe(v.string(), v.startsWith("/"), v.maxLength(2048))),
    secure: v.optional(v.boolean()),
    httpOnly: v.optional(v.boolean()),
    sameSite: v.optional(v.picklist(SAME_SITE)),
    expirationDate: v.optional(v.pipe(v.number(), v.finite(), v.minValue(Number.MIN_VALUE))),
  }),
  v.check((cookie) => encodedSize(cookie.name + cookie.value) <= 4096),
);
/** Cookie input from the CLI; rejects unknown keys, control characters and oversize values. */
export function validateCookie(value: unknown): CookieInput {
  const result = v.safeParse(Cookie, value);
  if (!result.success)
    throw new AgentError(
      "invalid_arguments",
      "Invalid cookie: " + v.summarize(result.issues).split("\n")[0],
    );
  return result.output satisfies CookieInput;
}

const unique = (list: string[]) => [...new Set(list)];
const AllowedDomains = v.pipe(
  v.array(v.pipe(v.string(), v.regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/))),
  v.minLength(1),
  v.maxLength(LIMITS.allowedDomains),
  v.transform(unique),
);
/** --allowed-domains: host patterns, deduplicated. */
export function validateAllowedDomains(patterns: string[] | undefined): string[] | undefined {
  if (patterns === undefined) return undefined;
  return parse(AllowedDomains, patterns, "Invalid allowed-domains policy", "none");
}
const CommandList = v.pipe(
  v.array(v.pipe(v.string(), v.regex(/^[a-z][a-z0-9.-]{0,63}$/))),
  v.maxLength(64),
  v.transform((list) => unique(list).sort()),
);
const ActionPolicy = v.union([
  v.object({allow: CommandList, deny: v.optional(v.undefined())}),
  v.object({deny: CommandList, allow: v.optional(v.undefined())}),
]);
/** --action-policy: exactly one of allow or deny, sorted and deduplicated. */
export function validateActionPolicy(
  policy: unknown,
): {allow: string[]} | {deny: string[]} | undefined {
  if (!policy) return undefined;
  const parsed = parse(ActionPolicy, policy, "Invalid --action-policy", "none");
  return parsed.allow ? {allow: parsed.allow} : {deny: parsed.deny!};
}

const PairingRequest = v.object({
  token: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
  code: v.pipe(v.string(), v.regex(/^\d{3}-\d{3}$/)),
});
export function validatePairingRequest(request: {token: string; name: string; code: string}) {
  return parse(PairingRequest, request, "Invalid pairing request", "none");
}

const ScreenshotOptions = v.pipe(
  v.looseObject({
    format: v.optional(v.picklist(["png", "jpeg"] as const satisfies readonly ImageFormat[])),
    quality: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100))),
    selector: v.optional(
      v.pipe(
        v.string(),
        v.check((selector) => selector.trim() !== ""),
      ),
    ),
    full: v.optional(v.unknown()),
  }),
  v.check((args) => args.quality === undefined || args.format === "jpeg"),
  v.check((args) => args.selector === undefined || !args.full),
);
/** Quality only for JPEG; an element target cannot be a full-page capture. */
export function validateScreenshot(args: unknown): void {
  parse(ScreenshotOptions, args, "Invalid screenshot format, quality or target");
}
