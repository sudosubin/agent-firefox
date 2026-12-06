/** Content-side commands by group (same names as the CLI groups). */
import {handlers as act} from "@extension/content/commands/act";
import {handlers as automation} from "@extension/content/commands/automation";
import {handlers as capture} from "@extension/content/commands/capture";
import {handlers as data} from "@extension/content/commands/data";
import {handlers as navigate} from "@extension/content/commands/navigate";
import {handlers as network} from "@extension/content/commands/network";
import {handlers as observe} from "@extension/content/commands/observe";
import {handlers as page} from "@extension/content/commands/page";
import {handlers as set} from "@extension/content/commands/set";
import {handlers as system} from "@extension/content/commands/system";
import type {ContentHandlers} from "@extension/content/commands/types";

/** Every content-side command: document, page-hook and transfer scopes. */
export const HANDLERS: ContentHandlers = {
  ...observe,
  ...act,
  ...navigate,
  ...network,
  ...automation,
  ...data,
  ...capture,
  ...page,
  ...set,
  ...system,
};
