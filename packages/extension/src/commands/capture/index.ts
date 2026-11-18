/** Artifacts: screenshot, trace, record, vitals, a11y. */
import {capture} from "@extension/commands/capture/screenshot";
import type {Handlers} from "@extension/commands/registry";
import {AgentError, type Args} from "@extension/protocol/index";
import {inPage, loadScript} from "@extension/runtime/page-world";
import type {Session} from "@extension/runtime/session";
import {bridge, perSession, refs, sessionClosed} from "@extension/runtime/state";
const ARTIFACT_LIMIT = 10 * 1024 * 1024;
const traces = new Traces(),
  recorder = new Recorder();
sessionClosed.push((session) => recorder.discard(session));
