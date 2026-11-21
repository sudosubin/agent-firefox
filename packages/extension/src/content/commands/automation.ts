/** auth login: fills a saved login form on its own origin. */
import {AgentError, type Args} from "@extension/protocol/index";
import {poll, visible} from "@extension/content/dom";
import {edit} from "@extension/content/dom-edit";
import type {ContentContext, ContentHandlers} from "@extension/content/commands/types";

/** Fills a login form; never returns the password. Same origin only. */
async function fillLogin(ctx: ContentContext, args: Args): Promise<object> {
  if (new URL(args.url || "about:blank").origin !== location.origin)
    throw new AgentError(
      "auth_origin_mismatch",
      "Saved credentials belong to another origin; refusing to fill",
      "none",
    );
  const generation = ctx.control.capture();
  const password = await poll(args.timeout ?? 10000, 100, () => {
    const candidates = args.target
      ? [...document.querySelectorAll<HTMLInputElement>(args.target)]
      : [...document.querySelectorAll<HTMLInputElement>("input[type=password]")].filter(visible);
    if (candidates.length > 1)
      throw new AgentError("ambiguous_target", "Several password fields; save --password-selector");
    return candidates[0];
  });
  if (!password) throw new AgentError("target_not_found", "No password field appeared");
  let username: HTMLInputElement | null = null;
  if (args.selector) username = document.querySelector<HTMLInputElement>(args.selector);
  else {
    const scope = password.form || document;
    const fields = [
      ...scope.querySelectorAll<HTMLInputElement>(
        "input[type=email],input[type=text],input[type=tel],input:not([type])",
      ),
    ].filter(visible);
    username =
      fields
        .filter(
          (field) => field.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING,
        )
        .at(-1) || null;
  }
  const assert = () => ctx.control.assert(generation);
  if (username && args.name) {
    username.focus();
    await edit(username, args.name, false, assert);
  }
  password.focus();
  await edit(password, args.text || "", false, assert);
  let submitted = false;
  if (password.form) {
    password.form.requestSubmit();
    submitted = true;
  }
  return {filled: {username: Boolean(username && args.name), password: true}, submitted};
}

export const handlers: ContentHandlers = {"auth.fill": fillLogin};
