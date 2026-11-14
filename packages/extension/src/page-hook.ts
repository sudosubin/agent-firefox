import {HOOK_CONTROL, HOOK_RECORD} from "@extension/content/hook-events";
const KEY = Symbol.for("agent-firefox.page-hook");
const MAX_TEXT = 4096;
type Next = {action: "accept" | "dismiss"; text?: string};

const scope = window as typeof window & {[KEY]?: true};
