/** Client pairing, answered before pairing is enforced. */
import type {Handlers} from "@extension/commands/registry";
import {pairing} from "@extension/runtime/state";
export const handlers: Handlers = {
  "pair.request": {
    unpaired: ({args}) => pairing.request(args.token || "", args.name || "", args.text || ""),
  },
  "pair.status": {unpaired: ({args}) => pairing.status(args.token || "")},
  "pair.revoke": {
    unpaired: async ({args}) => ({revoked: await pairing.revoke({token: args.token})}),
  },
};
