import {
  AgentError,
  LIMITS,
  MAX_TRANSFER,
  TRANSFER_CHUNK,
  type Args,
  type FileSpec,
} from "@extension/protocol/index";
import {enabled} from "@extension/content/dom";
import {SYNTHETIC} from "@extension/content/dom-input";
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
    private control: () => number,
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
    if (this.control() !== stage.generation || !stage.element.isConnected) {
      this.clear();
      throw new AgentError("stale_transfer", "Human control or target changed during transfer");
    }
    return stage;
  }
  async execute(command: string, args: Args): Promise<Record<string, unknown>> {
    if (command.endsWith(".abort")) {
      if (this.stage?.token === args.token) this.clear();
      return {aborted: true};
    }
    if (command.endsWith(".begin")) return this.begin(command, args);
    const stage = this.current(args);
    if (!command.startsWith(stage.kind + "."))
      throw new AgentError("invalid_transfer", "Wrong transfer kind");
    if (stage.kind === "upload") {
      if (command === "upload.chunk") return this.uploadChunk(stage, args);
      if (command === "upload.commit") return this.commit(stage);
    } else if (command === "download.chunk") {
      if (!Number.isInteger(args.offset) || args.offset! < 0 || args.offset! > stage.bytes.length)
        throw new AgentError("invalid_chunk", "Invalid download offset");
      const chunk = stage.bytes.subarray(args.offset!, args.offset! + TRANSFER_CHUNK);
      return {
        data: chunk.toBase64(),
        offset: args.offset,
        size: stage.bytes.length,
      };
    }
    throw new AgentError("unsupported_capability", "Unknown transfer command");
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
      throw new AgentError("invalid_files", "Invalid file metadata or more than 16 MiB / 16 files");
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
  private commit(stage: Upload): Record<string, unknown> {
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
    input.dispatchEvent(new Event("input", {bubbles: true}));
    input.dispatchEvent(new Event("change", {bubbles: true}));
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
