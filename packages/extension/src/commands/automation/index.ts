/** Batch. */
import {runBatch} from "@extension/commands/automation/batch";
import type {Handlers} from "@extension/commands/registry";

export const handlers: Handlers = {
  batch: {profile: (rpc, dispatch) => runBatch(rpc, dispatch)},
};
