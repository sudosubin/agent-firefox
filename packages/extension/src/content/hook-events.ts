/** CustomEvent types between the MAIN-world page hook (page-hook.ts) and its bridge. */
/** Page hook → content script: JSON records (console, error, dialog, ready). */
export const HOOK_RECORD = "agent-firefox:page";
/** Content script → page hook: JSON control (armed, next dialog answer, geo, media). */
export const HOOK_CONTROL = "agent-firefox:control";
