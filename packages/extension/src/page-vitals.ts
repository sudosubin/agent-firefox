/** Page-world web-vitals observers (once per document); the results are page data. */
import {
  CLSThresholds,
  FCPThresholds,
  INPThresholds,
  LCPThresholds,
  TTFBThresholds,
  onCLS,
  onFCP,
  onINP,
  onLCP,
  onTTFB,
  type Metric,
} from "web-vitals";

type Name = "lcp" | "fcp" | "cls" | "ttfb" | "inp";
const KEY = Symbol.for("agent-firefox.vitals");
const scope = globalThis as unknown as Record<symbol, unknown>;
if (!scope[KEY]) {
  const metrics: Partial<Record<Metric["name"], Metric>> = {};
  // reportAllChanges: report what the buffered timeline already holds, not only on page hide.
  const keep = (metric: Metric) => {
    metrics[metric.name] = metric;
  };
  for (const on of [onCLS, onFCP, onINP, onLCP, onTTFB]) on(keep, {reportAllChanges: true});
  Object.defineProperty(scope, KEY, {value: {snapshot: () => snapshot(metrics)}});
}

function snapshot(metrics: Partial<Record<Metric["name"], Metric>>): Record<string, unknown> {
  const supported = PerformanceObserver.supportedEntryTypes;
  // Firefox has no layout-shift entries, so CLS stays null there.
  const types: Partial<Record<Name, string>> = {
    lcp: "largest-contentful-paint",
    fcp: "paint",
    cls: "layout-shift",
    inp: "event",
  };
  const unsupported = (Object.keys(types) as Name[]).filter(
    (name) => !supported.includes(types[name]!),
  );
  const navigation = performance.getEntriesByType("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;
  const round = (value: number | undefined, digits = 1) =>
    value === undefined ? null : Math.round(value * 10 ** digits) / 10 ** digits;
  const values: Record<Name, number | null> = {
    lcp: round(metrics.LCP?.value),
    fcp: round(metrics.FCP?.value),
    // web-vitals reports CLS only after a shift; a supported page without one has 0.
    cls: round(metrics.CLS?.value, 3) ?? (unsupported.includes("cls") ? null : 0),
    // web-vitals waits for the document to finish loading; until then use the navigation entry.
    ttfb: round(metrics.TTFB?.value ?? navigation?.responseStart),
    inp: round(metrics.INP?.value),
  };
  const thresholds: Record<Name, readonly number[]> = {
    lcp: LCPThresholds,
    fcp: FCPThresholds,
    cls: CLSThresholds,
    ttfb: TTFBThresholds,
    inp: INPThresholds,
  };
  const rate = (name: Name) => {
    const value = values[name];
    if (value === null) return null;
    const [good, poor] = thresholds[name];
    return value <= good! ? "good" : value <= poor! ? "needs-improvement" : "poor";
  };
  return {
    url: location.href,
    ...values,
    ratings: Object.fromEntries((Object.keys(values) as Name[]).map((name) => [name, rate(name)])),
    unsupported,
  };
}
