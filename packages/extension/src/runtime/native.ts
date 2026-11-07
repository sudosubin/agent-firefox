import {ready} from "@extension/runtime/boot";
declare const __NATIVE_HOST__: string;

/** The command pipeline (commands/index.ts), passed in by background.ts. */
let dispatch: ((rpc: Rpc) => Promise<Record<string, unknown>>) | undefined;
export function startNative(pipeline: NonNullable<typeof dispatch>): void {
  dispatch = pipeline;
  connectNative();
}
const encoder = new TextEncoder();
