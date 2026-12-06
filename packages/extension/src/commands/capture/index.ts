/** Artifacts: screenshot, trace, record, vitals, a11y. */
import {audit} from "@extension/commands/capture/a11y";
import {Recorder} from "@extension/commands/capture/record";
import {capture} from "@extension/commands/capture/screenshot";
import {startTrace, stopTrace} from "@extension/commands/capture/trace";
import {vitals} from "@extension/commands/capture/vitals";
import type {Handlers} from "@extension/commands/registry";
import {bridge, refs, sessionClosed} from "@extension/runtime/state";

const recorder = new Recorder();
sessionClosed.push((session) => recorder.discard(session));
export const handlers: Handlers = {
  "trace.start": {tab: ({session, tabId}) => startTrace(session, tabId)},
  "trace.stop": {session: ({session}) => stopTrace(session)},
  "record.start": {tab: ({session, tabId}) => recorder.start(session, tabId)},
  "record.stop": {session: ({session}) => recorder.stop(session)},
  vitals: {visit: true, tab: ({tabId}) => vitals(tabId)},
  a11y: {visit: true, tab: ({tabId, args}) => audit(tabId, args)},
  screenshot: {
    persist: (args) => args.annotate === true,
    tab: ({session, rpc, tabId}) => capture(session.nonce, tabId, rpc, bridge, refs),
  },
};
