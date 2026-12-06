const encoder = new TextEncoder();
/** UTF-8 bytes of a string, or of a value's JSON. */
export function encodedSize(value: unknown): number {
  return encoder.encode(typeof value === "string" ? value : JSON.stringify(value)).length;
}
