import type {Rpc} from "@extension/protocol/index";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** When a command must finish: its --timeout, but never past the request deadline. */
export function deadlineOf(rpc: Pick<Rpc, "deadline" | "timeout">): number {
  return Math.min(rpc.deadline, Date.now() + rpc.timeout);
}
