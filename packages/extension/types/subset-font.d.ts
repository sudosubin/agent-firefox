/** subset-font 2.x ships no types; this covers the one call vite.config.ts makes. */
declare module "subset-font" {
  export default function subsetFont(
    font: Buffer,
    text: string,
    options?: {targetFormat?: "woff2" | "woff" | "truetype" | "sfnt"},
  ): Promise<Uint8Array>;
}
