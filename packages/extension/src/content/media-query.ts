/** Rewrites emulated media conditions into always-true or always-false ranges; others stay. */
export type MediaFeatures = Record<string, string>;
const ALWAYS = "(min-width: 0px)",
  NEVER = "(max-width: 0px)";
const INACTIVE: Record<string, string> = {"prefers-reduced-motion": "no-preference"};
export function rewriteQuery(query: string, features: MediaFeatures): string {
  let text = query;
  for (const [name, inactive] of Object.entries(INACTIVE)) {
    const value = features[name];
    if (!value) continue;
    text = text
      .replace(
        new RegExp(String.raw`\(\s*${name}\s*:\s*([a-z-]+)\s*\)`, "gi"),
        (_, wanted: string) => (wanted.toLowerCase() === value ? ALWAYS : NEVER),
      )
      .replace(new RegExp(String.raw`\(\s*${name}\s*\)`, "gi"), () =>
        value === inactive ? NEVER : ALWAYS,
      );
  }
  return text;
}
