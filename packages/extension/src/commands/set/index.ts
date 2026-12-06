/** Emulation: headers, offline, media, geolocation, credentials, device, viewport. */
import type {Handlers} from "@extension/commands/registry";
import {AgentError, type Args, type Rpc} from "@extension/protocol/index";
import {syncHooks} from "@extension/runtime/lifecycle";
import {updatePolicyListener} from "@extension/runtime/network/requests";
import type {Session} from "@extension/runtime/session/index";
import {
  assertControl,
  bridge,
  logError,
  perSession,
  save,
  sessionClosed,
  trackers,
} from "@extension/runtime/state";
import {sleep} from "@extension/runtime/time";
const MOBILE_SAFARI =
  "AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/140.0 Mobile/15E148 Safari/605.1.15";
const DEVICES: Record<string, {userAgent?: string; width?: number; height?: number}> = {
  "iphone-15": {
    userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) ${MOBILE_SAFARI}`,
    width: 393,
    height: 852,
  },
  "pixel-8": {
    userAgent: "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0",
    width: 412,
    height: 915,
  },
  ipad: {
    userAgent: `Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) ${MOBILE_SAFARI}`,
    width: 820,
    height: 1180,
  },
  desktop: {width: 1280, height: 800},
  clear: {},
};
/** HTTP authentication answers per session; in memory only, never persisted. */
class Credentials {
  private bySession = perSession<{username: string; password: string}>(() => this.sync());
  private answered = new Set<string>();
  private listener = (
    details: browser.webRequest._OnAuthRequiredDetails,
  ): browser.webRequest.BlockingResponse => {
    if (details.isProxy || details.tabId < 0) return {};
    // Wrong credentials: answer once per request, then let it fail.
    if (this.answered.has(details.requestId)) return {cancel: true};
    for (const session of trackers(details.tabId)) {
      const credentials = this.bySession.get(session.nonce);
      if (credentials && !session.held) {
        this.answered.add(details.requestId);
        if (this.answered.size > 256) this.answered.delete(this.answered.values().next().value!);
        return {authCredentials: credentials};
      }
    }
    return {};
  };
  set(session: Session, values: string[]): Record<string, unknown> {
    if (values.length)
      this.bySession.set(session.nonce, {username: values[0], password: values[1]});
    else this.bySession.delete(session.nonce);
    this.sync();
    return {
      credentials: values.length ? {username: values[0], password: "[set]"} : null,
      scope: "HTTP authentication in this session's task tabs (not persisted)",
    };
  }
  private sync(): void {
    const listening = browser.webRequest.onAuthRequired.hasListener(this.listener);
    if (this.bySession.size && !listening)
      browser.webRequest.onAuthRequired.addListener(this.listener, {urls: ["<all_urls>"]}, [
        "blocking",
      ]);
    else if (!this.bySession.size && listening)
      browser.webRequest.onAuthRequired.removeListener(this.listener);
  }
}
const credentials = new Credentials();
// The colour-scheme override is profile-wide, so it ends with the session that set it.
sessionClosed.push((session) => {
  if (session.media) browser.browserSettings.overrideContentColorScheme.clear({}).catch(logError);
});
/** Session-wide emulation that needs no tab: headers, offline, media, geolocation. */
async function emulate(session: Session, args: Args): Promise<Record<string, unknown>> {
  assertControl(session);
  const values = args.values || [];
  if (args.field === "headers") {
    session.headers = Object.keys(args.headers || {}).length ? args.headers : undefined;
  } else if (args.field === "offline") session.offline = values[0] === "on" || undefined;
  else if (args.field === "media") {
    // Profile-wide: Firefox exposes only a global content colour-scheme override.
    const setting = browser.browserSettings.overrideContentColorScheme;
    if (values[0] === "clear") {
      if (session.media) await setting.clear({});
      session.media = undefined;
      session.mediaFeatures = undefined;
    } else if (values[0]) {
      await setting.set({value: values[0]});
      session.media = values[0] as "dark" | "light";
    }
    if (args.features) {
      const merged = {...session.mediaFeatures, ...args.features};
      session.mediaFeatures = Object.keys(merged).length ? merged : undefined;
    }
    for (const tab of session.tabs) await syncHooks(tab.nativeTabId);
  } else if (args.field === "credentials") {
    return credentials.set(session, values);
  } else if (args.field === "geo") {
    session.geo = values.length
      ? {
          latitude: Number(values[0]),
          longitude: Number(values[1]),
          accuracy: Number(values[2] ?? 10),
        }
      : undefined;
    for (const tab of session.tabs) await syncHooks(tab.nativeTabId);
  } else throw new AgentError("invalid_arguments", "Unknown set field", "none");
  updatePolicyListener();
  await save();
  return {
    headers: session.headers ?? null,
    offline: session.offline ?? false,
    media: session.media ?? null,
    mediaFeatures: session.mediaFeatures ?? null,
    geo: session.geo ?? null,
    scope: "this session's task tabs",
  };
}
/** Device preset: User-Agent for task tab requests, viewport in an agent window. */
async function device(
  session: Session,
  tab: browser.tabs.Tab,
  args: Args,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  const name = args.values?.[0] || "clear";
  const preset = DEVICES[name];
  if (!preset) throw new AgentError("invalid_arguments", "Unknown device", "none");
  session.device = name === "clear" ? undefined : name;
  session.userAgent = preset.userAgent;
  updatePolicyListener();
  let viewport: unknown = null;
  if (preset.width && session.windowId !== undefined && tab.windowId === session.windowId)
    viewport = (
      await resize(session, tab, {values: [String(preset.width), String(preset.height)]}, rpc)
    ).viewport;
  await save();
  return {
    device: session.device ?? null,
    userAgent: session.userAgent ?? null,
    viewport,
    scope: "User-Agent request header in this session's task tabs",
    ...(preset.width && !viewport
      ? {note: "Viewport applies only in an agent window: tab new --window"}
      : {}),
  };
}
/** Sizes the agent window, then measures, to approximate a CSS viewport. */
async function resize(
  session: Session,
  tab: browser.tabs.Tab,
  args: Args,
  rpc: Rpc,
): Promise<Record<string, unknown>> {
  if (session.windowId === undefined || tab.windowId !== session.windowId)
    throw new AgentError(
      "agent_window_required",
      "set viewport only resizes an agent window: use tab new --window",
      "none",
    );
  const [width, height] = (args.values || []).map(Number);
  let outer = {width, height};
  let measured = {viewportWidth: 0, viewportHeight: 0};
  for (let attempt = 0; attempt < 3; attempt++) {
    await browser.windows.update(session.windowId, outer);
    await sleep(150);
    measured = await bridge.send<{viewportWidth: number; viewportHeight: number}>(
      tab.id!,
      0,
      "measure",
      {},
      rpc,
    );
    if (measured.viewportWidth === width && measured.viewportHeight === height) break;
    outer = {
      width: outer.width + width - measured.viewportWidth,
      height: outer.height + height - measured.viewportHeight,
    };
  }
  return {
    requested: {width, height},
    viewport: {width: measured.viewportWidth, height: measured.viewportHeight},
  };
}
export const handlers: Handlers = {
  set: {
    // Session-wide settings need no tab; viewport and device size an agent window.
    session: ({session, args}) =>
      ["viewport", "device"].includes(args.field!) ? undefined : emulate(session, args),
    tab: ({session, tab, args, rpc}) =>
      args.field === "device" ? device(session, tab, args, rpc) : resize(session, tab, args, rpc),
  },
};
