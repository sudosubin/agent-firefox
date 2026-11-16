import {
  AgentError,
  LIMITS,
  encodedSize,
  validateCookie,
  type Args,
} from "@extension/protocol/index";

/** No caller-supplied URL/store/domain: every operation is bound to the selected tab. */
export async function cookies(
  tabUrl: string,
  storeId: string,
  args: Args,
  canAct: () => void,
): Promise<Record<string, unknown>> {
  const url = new URL(tabUrl);
  if (!["http:", "https:"].includes(url.protocol))
    throw new AgentError("unsupported_url", "Cookies require a selected HTTP(S) page");
  if (args.action === "set") {
    const input = validateCookie(args.cookie);
    canAct();
    const {name, value, path, secure, httpOnly, sameSite, expirationDate} = input;
    const result = await browser.cookies.set({
      url: url.origin + (path || "/"),
      storeId,
      name,
      value,
      path,
      secure,
      httpOnly,
      sameSite,
      expirationDate,
    });
    if (!result)
      throw new AgentError("cookie_not_applied", "Firefox did not retain the cookie", "unknown");
    return {applied: true, name: result.name, storeId};
  }
  const values = await browser.cookies.getAll({
    url: url.href,
    storeId,
    ...(args.name !== undefined ? {name: args.name} : {}),
  });
  if (args.action === "clear") {
    let removed = 0;
    for (const value of values) {
      canAct();
      const host = value.domain.replace(/^\./, "");
      if (
        await browser.cookies.remove({
          url: `${value.secure ? "https:" : url.protocol}//${host}${value.path}`,
          name: value.name,
          storeId,
        })
      )
        removed++;
    }
    return {removed, storeId, scope: "cookies-matching-selected-url"};
  }
  const output = {cookies: values, storeId, scope: "cookies-matching-selected-url"};
  if (encodedSize(output) > LIMITS.readBytes)
    throw new AgentError("result_too_large", "Cookie read exceeds 256 KiB; choose a cookie name");
  return output;
}
