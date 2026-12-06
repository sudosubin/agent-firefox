import {
  AgentError,
  LIMITS,
  MAX_TRANSFER,
  TRANSFER_CHUNK,
  type Args,
  type FileSpec,
} from "@extension/protocol/index";
import {enabled} from "@extension/content/dom";
import {SYNTHETIC, changed} from "@extension/content/dom-input";
interface Binding {
  token: string;
  expires: number;
  generation: number;
}
interface Upload extends Binding {
  kind: "upload";
  element: HTMLInputElement;
  specs: FileSpec[];
  chunks: Uint8Array[][];
  sizes: number[];
}
interface Download extends Binding {
  kind: "download";
  element: HTMLAnchorElement;
  bytes: Uint8Array;
  type: string;
}
type Stage = Upload | Download;

function fileReady(element: HTMLElement): void {
  if (!enabled(element)) throw new AgentError("target_disabled", "File input is disabled or inert");
}
/** Document-local staging. Tokens never resolve a new selector or survive navigation. */
export class DomTransfers {
  private stage?: Stage;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    private documentId: string,
    private resolve: (args: Args) => HTMLElement,
    /** The control generation; it changes when a human takes the document. */
    private generation: () => number,
  ) {}
  private clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stage = undefined;
  }
  private current(args: Args): Stage {
    const stage = this.stage;
    if (
      !stage ||
      stage.token !== args.token ||
      args.documentId !== this.documentId ||
      Date.now() > stage.expires
    ) {
      if (stage && Date.now() > stage.expires) this.clear();
      throw new AgentError("stale_transfer", "Transfer expired or belongs to another document");
    }
    if (this.generation() !== stage.generation || !stage.element.isConnected) {
      this.clear();
      throw new AgentError("stale_transfer", "Human control or target changed during transfer");
    }
    return stage;
  }
  async abort(args: Args): Promise<Record<string, unknown>> {
    if (this.stage?.token === args.token) this.clear();
    return {aborted: true};
  }
  /** The pending stage of KIND that ARGS name. */
  private staged<K extends Stage["kind"]>(kind: K, args: Args): Extract<Stage, {kind: K}> {
    const stage = this.current(args);
    if (stage.kind !== kind) throw new AgentError("invalid_transfer", "Wrong transfer kind");
    return stage as Extract<Stage, {kind: K}>;
  }
  async chunk(kind: Stage["kind"], args: Args): Promise<Record<string, unknown>> {
    if (kind === "upload") return this.uploadChunk(this.staged("upload", args), args);
    const stage = this.staged("download", args);
    if (!Number.isInteger(args.offset) || args.offset! < 0 || args.offset! > stage.bytes.length)
      throw new AgentError("invalid_chunk", "Invalid download offset");
    const chunk = stage.bytes.subarray(args.offset!, args.offset! + TRANSFER_CHUNK);
    return {data: chunk.toBase64(), offset: args.offset, size: stage.bytes.length};
  }
  async commit(args: Args): Promise<Record<string, unknown>> {
    return this.publish(this.staged("upload", args));
  }
  async begin(kind: Stage["kind"], args: Args): Promise<Record<string, unknown>> {
    if (this.stage && Date.now() <= this.stage.expires)
      throw new AgentError(
        "transfer_in_progress",
        "Finish or abort the document's pending transfer",
      );
    this.clear();
    const element = this.resolve(args),
      generation = this.generation();
    const binding = {token: args.token!, expires: Date.now() + LIMITS.transferLifetime, generation};
    const stage =
      kind === "upload"
        ? this.upload(element, args.files || [], binding)
        : await this.download(element, args.timeout || 10000, binding);
    this.stage = stage;
    const token = stage.token;
    this.timer = setTimeout(() => {
      if (this.stage?.token === token) this.clear();
    }, LIMITS.transferLifetime);
    return {
      documentId: this.documentId,
      token: stage.token,
      size: stage.kind === "download" ? stage.bytes.length : undefined,
      type: stage.kind === "download" ? stage.type : undefined,
    };
  }
  private upload(element: HTMLElement, specs: FileSpec[], binding: Binding): Upload {
    if (!(element instanceof HTMLInputElement) || element.type !== "file")
      throw new AgentError(
        "unsupported_target",
        "Upload requires an input[type=file], including hidden file inputs",
      );
    fileReady(element);
    if (
      !specs.length ||
      specs.length > LIMITS.transferFiles ||
      specs.some(
        (file) =>
          !Number.isSafeInteger(file.size) ||
          file.size < 0 ||
          typeof file.name !== "string" ||
          !file.name ||
          typeof file.type !== "string" ||
          file.type.length > 256 ||
          file.name.length > 255 ||
          // oxlint-disable-next-line no-control-regex -- Reject NUL and path separators.
          /[/\\\x00]/.test(file.name),
      ) ||
      specs.reduce((sum, file) => sum + file.size, 0) > MAX_TRANSFER
    )
      throw new AgentError(
        "invalid_files",
        `Invalid file metadata or more than ${MAX_TRANSFER / 1024 / 1024} MiB / ${LIMITS.transferFiles} files`,
      );
    if (!element.multiple && specs.length !== 1)
      throw new AgentError("unsupported_target", "File input does not allow multiple files");
    return {
      ...binding,
      kind: "upload",
      element,
      specs,
      chunks: specs.map(() => []),
      sizes: specs.map(() => 0),
    };
  }
  private async download(
    element: HTMLElement,
    timeout: number,
    binding: Binding,
  ): Promise<Download> {
    if (!(element instanceof HTMLAnchorElement) || !element.hasAttribute("href"))
      throw new AgentError(
        "unsupported_target",
        "Download requires an anchor with an HTTP(S) href; no JS click handlers are executed",
      );
    const url = new URL(element.href);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== location.origin ||
      url.username ||
      url.password
    )
      throw new AgentError(
        "unsupported_download",
        "Download fetch is limited to same-origin HTTP(S) links without URL credentials",
      );
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), timeout);
    let bytes: Uint8Array, type: string;
    try {
      const response = await fetch(url.href, {
        credentials: "include",
        mode: "same-origin",
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok)
        throw new AgentError("download_failed", "Download HTTP status " + response.status);
      if (Number(response.headers.get("content-length")) > MAX_TRANSFER)
        throw new AgentError(
          "file_too_large",
          `Download exceeds ${MAX_TRANSFER / 1024 / 1024} MiB`,
        );
      type = (response.headers.get("content-type") || "application/octet-stream").slice(0, 256);
      // Fetched bytes never live in a SharedArrayBuffer.
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = response.body?.getReader();
      if (reader)
        try {
          while (true) {
            const {value, done} = await reader.read();
            if (done) break;
            if (this.generation() !== binding.generation || !element.isConnected)
              throw new AgentError("stale_transfer", "Control or document changed during download");
            size += value.length;
            if (size > MAX_TRANSFER)
              throw new AgentError(
                "file_too_large",
                `Download exceeds ${MAX_TRANSFER / 1024 / 1024} MiB`,
              );
            chunks.push(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      bytes = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
    } finally {
      clearTimeout(timer);
      // An early refusal (Content-Length) must not leave the body downloading.
      controller.abort();
    }
    if (this.generation() !== binding.generation || !element.isConnected)
      throw new AgentError("stale_transfer", "Control or document changed during download");
    return {...binding, kind: "download", element, bytes, type};
  }
  private uploadChunk(stage: Upload, args: Args): Record<string, unknown> {
    const index = args.indexFile!,
      data = args.data || "";
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= stage.specs.length ||
      args.offset !== stage.sizes[index] ||
      data.length > Math.ceil(TRANSFER_CHUNK / 3) * 4
    )
      throw new AgentError("invalid_chunk", "Out-of-order, malformed, or oversized upload chunk");
    let raw: Uint8Array;
    try {
      raw = Uint8Array.fromBase64(data, {lastChunkHandling: "strict"});
    } catch {
      throw new AgentError("invalid_chunk", "Out-of-order, malformed, or oversized upload chunk");
    }
    if (
      !raw.length ||
      raw.length > TRANSFER_CHUNK ||
      raw.length + stage.sizes[index] > stage.specs[index].size
    )
      throw new AgentError("invalid_chunk", "Chunk exceeds declared file size");
    stage.chunks[index].push(raw);
    stage.sizes[index] += raw.length;
    return {received: stage.sizes[index]};
  }
  private publish(stage: Upload): Record<string, unknown> {
    if (stage.sizes.some((size, index) => size !== stage.specs[index].size))
      throw new AgentError("incomplete_upload", "File bytes are incomplete");
    const input = stage.element;
    fileReady(input);
    if (input.type !== "file" || (!input.multiple && stage.specs.length !== 1))
      throw new AgentError("unsupported_target", "File input type/multiple changed during staging");
    const transfer = new DataTransfer();
    stage.specs.forEach((file, index) =>
      transfer.items.add(new File(stage.chunks[index] as BlobPart[], file.name, {type: file.type})),
    );
    this.clear(); // Commit is single-use, including if event handlers throw or navigate.
    input.files = transfer.files;
    changed(input);
    if (input.files.length !== stage.specs.length)
      throw new AgentError("upload_not_applied", "Page did not retain the selected files");
    return {
      applied: true,
      files: stage.specs,
      ...SYNTHETIC,
      businessSuccess: "not-verified",
    };
  }
}
