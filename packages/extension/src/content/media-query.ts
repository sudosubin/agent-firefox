/** Rewrites emulated media conditions into always-true or always-false ranges; others stay. */
export type MediaFeatures = Record<string, string>;
const ALWAYS = "(min-width: 0px)",
  NEVER = "(max-width: 0px)";
/** Each emulated feature, its value when not emulated, and its condition patterns, compiled once. */
const FEATURES = Object.entries({"prefers-reduced-motion": "no-preference"}).map(
  ([name, inactive]) => ({
    name,
    inactive,
    valued: new RegExp(String.raw`\(\s*${name}\s*:\s*([a-z-]+)\s*\)`, "gi"),
    bare: new RegExp(String.raw`\(\s*${name}\s*\)`, "gi"),
  }),
);
export function rewriteQuery(query: string, features: MediaFeatures): string {
  let text = query;
  for (const {name, inactive, valued, bare} of FEATURES) {
    const value = features[name];
    if (!value) continue;
    text = text
      .replace(valued, (_, wanted: string) => (wanted.toLowerCase() === value ? ALWAYS : NEVER))
      .replace(bare, () => (value === inactive ? NEVER : ALWAYS));
  }
  return text;
}
