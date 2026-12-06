const encoder = new TextEncoder();
/** UTF-8 bytes of a string, or of a value's JSON. */
export function encodedSize(value: unknown): number {
  return encoder.encode(typeof value === "string" ? value : JSON.stringify(value)).length;
}
/** TEXT cut to at most BYTES of UTF-8, never inside a character. */
export function utf8Prefix(text: string, bytes: number): string {
  if (text.length * 3 <= bytes) return text;
  const {read} = encoder.encodeInto(text, new Uint8Array(bytes));
  return text.slice(0, read);
}
