// Task-tab MAIN-world hook for console, errors and dialogs. The page can forge records: page data.
// Armed only while an agent controls the tab: dialogs return the one-shot answer or dismiss.
import {rewriteQuery, type MediaFeatures} from "@extension/content/media-query";
import {HOOK_CONTROL, HOOK_RECORD} from "@extension/content/hook-events";
const KEY = Symbol.for("agent-firefox.page-hook");
const MAX_TEXT = 4096;
type Next = {action: "accept" | "dismiss"; text?: string};

const scope = window as typeof window & {[KEY]?: true};
if (!scope[KEY]) {
  Object.defineProperty(scope, KEY, {value: true});
  const original = {
    alert: window.alert,
    confirm: window.confirm,
    prompt: window.prompt,
  };
  let armed = false;
  let next: Next | undefined;
  const emit = (entry: Record<string, unknown>) => {
    try {
      document.dispatchEvent(
        new CustomEvent(HOOK_RECORD, {detail: JSON.stringify({...entry, time: Date.now()})}),
      );
    } catch {}
  };
  const describe = (value: unknown): string => {
    try {
      if (typeof value === "string") return value.slice(0, MAX_TEXT);
      if (value instanceof Error) return String(value.stack || value.message).slice(0, MAX_TEXT);
      if (value === undefined) return "undefined";
      if (typeof value === "function") return "[function]";
      if (typeof value === "symbol") return value.toString();
      if (typeof value === "bigint") return value.toString() + "n";
      const json = JSON.stringify(value) as string | undefined;
      return (json ?? Object.prototype.toString.call(value)).slice(0, MAX_TEXT);
    } catch {
      return Object.prototype.toString.call(value);
    }
  };
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const write = console[level];
    console[level] = function (this: Console, ...args: unknown[]) {
      emit({kind: "console", level, text: args.map(describe).join(" ").slice(0, MAX_TEXT)});
      return write.apply(this, args);
    };
  }
  window.addEventListener(
    "error",
    (event) => {
      if (!(event instanceof ErrorEvent)) return;
      emit({
        kind: "error",
        message: String(event.message).slice(0, MAX_TEXT),
        source: `${event.filename}:${event.lineno}:${event.colno}`.slice(0, 2048),
        stack: event.error instanceof Error ? describe(event.error.stack) : undefined,
      });
    },
    true,
  );
  window.addEventListener("unhandledrejection", (event) => {
    emit({
      kind: "error",
      message: ("Unhandled rejection: " + describe(event.reason)).slice(0, MAX_TEXT),
      stack: event.reason instanceof Error ? describe(event.reason.stack) : undefined,
    });
  });
  const answer = (type: string, message: unknown, fallback?: unknown) => {
    const choice = type === "alert" ? undefined : next;
    if (type !== "alert") next = undefined;
    const accepted = type === "alert" || choice?.action === "accept";
    const returned =
      type === "confirm"
        ? accepted
        : type === "prompt"
          ? accepted
            ? (choice?.text ?? (typeof fallback === "string" ? fallback : ""))
            : null
          : undefined;
    emit({
      kind: "dialog",
      type,
      message: describe(message ?? ""),
      answer: accepted ? "accepted" : "dismissed",
      returned: returned === undefined ? null : returned,
      policy: choice ? "explicit" : type === "alert" ? "acknowledged" : "default-dismiss",
    });
    return returned;
  };
  window.alert = function (message?: unknown) {
    if (!armed) return original.alert.call(window, message as string);
    answer("alert", message);
  };
  window.confirm = function (message?: unknown) {
    if (!armed) return original.confirm.call(window, message as string);
    return answer("confirm", message) as boolean;
  };
  window.prompt = function (message?: unknown, fallback?: unknown) {
    if (!armed) return original.prompt.call(window, message as string, fallback as string);
    return answer("prompt", message, fallback) as string | null;
  };
  let media: MediaFeatures = {};
  const matchMedia = window.matchMedia.bind(window);
  window.matchMedia = (query: string) =>
    matchMedia(Object.keys(media).length ? rewriteQuery(String(query), media) : query);
  const geolocation = navigator.geolocation;
  const real = geolocation && {
    getCurrentPosition: geolocation.getCurrentPosition.bind(geolocation),
    watchPosition: geolocation.watchPosition.bind(geolocation),
    clearWatch: geolocation.clearWatch.bind(geolocation),
  };
  let watches = 0;
  const position = (geo: {latitude: number; longitude: number; accuracy: number}) => ({
    coords: {
      latitude: geo.latitude,
      longitude: geo.longitude,
      accuracy: geo.accuracy,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    },
    timestamp: Date.now(),
  });
  const emulate = (geo: {latitude: number; longitude: number; accuracy: number} | null) => {
    if (!geolocation || !real) return;
    if (!geo) {
      Object.assign(geolocation, real);
      return;
    }
    geolocation.getCurrentPosition = (success) => {
      setTimeout(() => success(position(geo) as unknown as GeolocationPosition), 0);
    };
    geolocation.watchPosition = (success) => {
      setTimeout(() => success(position(geo) as unknown as GeolocationPosition), 0);
      return ++watches;
    };
    geolocation.clearWatch = () => {};
  };
  document.addEventListener(HOOK_CONTROL, (event) => {
    try {
      const control = JSON.parse(String((event as CustomEvent).detail));
      if ("geo" in control) emulate(control.geo);
      if ("media" in control) media = control.media || {};
      if (typeof control.armed === "boolean") armed = control.armed;
      if (control.next === null) next = undefined;
      else if (control.next && ["accept", "dismiss"].includes(control.next.action))
        next = {
          action: control.next.action,
          text: typeof control.next.text === "string" ? control.next.text : undefined,
        };
    } catch {}
  });
  document.dispatchEvent(new CustomEvent(HOOK_RECORD, {detail: JSON.stringify({kind: "ready"})}));
}
