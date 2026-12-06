/** Client pairing, answered before pairing is enforced. */
import type {Handlers} from "@extension/commands/registry";
import {pairing} from "@extension/runtime/state";
import {NOTICE, askHuman} from "@extension/runtime/notifications";
export const handlers: Handlers = {
  "pair.request": {
    unpaired: async ({args}) => {
      const name = args.name || "";
      const result = await pairing.request(args.token || "", name, args.text || "");
      await askHuman(
        NOTICE.pairing,
        `agent-firefox: "${name}" wants to connect`,
        "Approve in the extension popup only if the code matches your terminal",
      );
      return result;
    },
  },
  "pair.status": {unpaired: ({args}) => pairing.status(args.token || "")},
  "pair.revoke": {
    unpaired: async ({args}) => ({revoked: await pairing.revoke({token: args.token})}),
  },
};
