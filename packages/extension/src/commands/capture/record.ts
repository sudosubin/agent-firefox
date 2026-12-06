import {AgentError} from "@extension/protocol/index";
import type {Session} from "@extension/runtime/session/index";

const ARTIFACT_LIMIT = 10 * 1024 * 1024;
const FPS = 5;
/** WebM from periodic tab captures drawn into a canvas stream. */
export class Recorder {
  private active?: {
    session: string;
    recorder: MediaRecorder;
    chunks: Blob[];
    size: number;
    timer: ReturnType<typeof setInterval>;
    started: number;
    truncated: boolean;
    done: Promise<void>;
  };
  /** Set while a start awaits its first frame, so a second start cannot slip in. */
  private starting = false;
  async start(session: Session, tabId: number): Promise<Record<string, unknown>> {
    if (this.active || this.starting)
      throw new AgentError("recording_active", "Another recording is running", "none");
    this.starting = true;
    try {
      return await this.begin(session, tabId);
    } finally {
      this.starting = false;
    }
  }
  private async begin(session: Session, tabId: number): Promise<Record<string, unknown>> {
    const frame = async () =>
      createImageBitmap(
        await (
          await fetch(await browser.tabs.captureTab(tabId, {format: "jpeg", quality: 70}))
        ).blob(),
      );
    const first = await frame();
    const canvas = document.createElement("canvas");
    canvas.width = first.width - (first.width % 2);
    canvas.height = first.height - (first.height % 2);
    const context = canvas.getContext("2d")!;
    context.drawImage(first, 0, 0);
    first.close();
    const recorder = new MediaRecorder(canvas.captureStream(FPS), {
      mimeType: "video/webm",
      videoBitsPerSecond: 1_000_000,
    });
    const chunks: Blob[] = [];
    let drawing = false;
    const stopped = Promise.withResolvers<void>();
    recorder.onstop = () => stopped.resolve();
    const state = {
      session: session.nonce,
      recorder,
      chunks,
      size: 0,
      started: Date.now(),
      truncated: false,
      done: stopped.promise,
      timer: setInterval(async () => {
        if (drawing) return;
        drawing = true;
        try {
          const bitmap = await frame();
          context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          bitmap.close();
        } catch {
          // Tab closed or not capturable right now; keep the last frame.
        } finally {
          drawing = false;
        }
      }, 1000 / FPS),
    };
    recorder.ondataavailable = (event) => {
      chunks.push(event.data);
      state.size += event.data.size;
      if (state.size > ARTIFACT_LIMIT && recorder.state === "recording") {
        state.truncated = true;
        recorder.stop();
        clearInterval(state.timer);
      }
    };
    recorder.start(1000);
    this.active = state;
    return {fps: FPS, width: canvas.width, height: canvas.height, limitBytes: ARTIFACT_LIMIT};
  }
  async stop(session: Session): Promise<Record<string, unknown>> {
    const active = this.active;
    if (!active || active.session !== session.nonce)
      throw new AgentError("recording_not_started", "No recording in this session", "none");
    this.active = undefined;
    clearInterval(active.timer);
    if (active.recorder.state === "recording") active.recorder.stop();
    await active.done;
    const blob = new Blob(active.chunks, {type: "video/webm"});
    return {
      mimeType: "video/webm",
      extension: "webm",
      durationMs: Date.now() - active.started,
      truncated: active.truncated,
      base64: new Uint8Array(await blob.arrayBuffer()).toBase64(),
    };
  }
  discard(session: Session): void {
    if (this.active?.session !== session.nonce) return;
    clearInterval(this.active.timer);
    if (this.active.recorder.state === "recording") this.active.recorder.stop();
    this.active = undefined;
  }
}
