import assert from "node:assert/strict";
import {AgentError} from "@extension/protocol/index";

export const errorCode = (code: string) => (cause: unknown) =>
  cause instanceof AgentError && cause.code === code;
export const throwsCode = (run: () => unknown, code: string) => assert.throws(run, errorCode(code));
