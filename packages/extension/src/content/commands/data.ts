/** storage, extract, and the upload/download transfer stages. */
import {AgentError, LIMITS, encodedSize, type Args} from "@extension/protocol/index";
import {normalize} from "@extension/content/dom";
import {onElement, type ContentHandlers} from "@extension/content/commands/types";

function extract(element: HTMLElement, kind: string): object {
  let result: object;
  if (kind === "table") {
    if (!(element instanceof HTMLTableElement))
      throw new AgentError("unsupported_target", "extract table requires an HTML table");
    const all = [...element.rows],
      selected = all.slice(0, LIMITS.extractRows);
    if (selected.some((row) => row.cells.length > LIMITS.extractColumns))
      throw new AgentError("result_too_large", `Table exceeds ${LIMITS.extractColumns} columns`);
    const rows = selected.map((row) => [...row.cells].map((cell) => normalize(cell.textContent)));
    const header = selected[0] && [...selected[0].cells].every((cell) => cell.localName === "th");
    result = {
      kind,
      headers: header ? rows.shift() : [],
      rows,
      coverage: {
        source: "loaded-dom-only",
        truncated: all.length > LIMITS.extractRows,
        totalDomRows: all.length,
        spansExpanded: false,
      },
    };
  } else {
    if (!["ul", "ol"].includes(element.localName))
      throw new AgentError("unsupported_target", "extract list requires ul or ol");
    const all = [...element.children].filter((node) => node.localName === "li");
    result = {
      kind: "list",
      items: all.slice(0, LIMITS.extractRows).map((item) => normalize(item.textContent)),
      coverage: {
        source: "loaded-dom-only",
        truncated: all.length > LIMITS.extractRows,
        totalDomItems: all.length,
      },
    };
  }
  if (encodedSize(result) > LIMITS.readBytes)
    throw new AgentError(
      "result_too_large",
      `Extraction exceeds ${LIMITS.readBytes / 1024} KiB; choose a smaller table/list`,
    );
  return result;
}
function storage(args: Args): object {
  const store = args.storage === "local" ? localStorage : sessionStorage;
  if (args.action === "set") {
    store.setItem(args.name!, args.text!);
    return {applied: true};
  }
  if (args.action === "clear") {
    if (args.name === undefined) store.clear();
    else store.removeItem(args.name);
    return {applied: true};
  }
  const value =
    args.name !== undefined
      ? store.getItem(args.name)
      : Object.fromEntries(
          Array.from({length: store.length}, (_, index) => store.key(index)!).map((key) => [
            key,
            store.getItem(key),
          ]),
        );
  if (encodedSize(value) > LIMITS.readBytes)
    throw new AgentError(
      "result_too_large",
      `Storage read exceeds ${LIMITS.readBytes / 1024} KiB; specify a key`,
    );
  return {value};
}
export const handlers: ContentHandlers = {
  storage: (_ctx, args) => storage(args),
  extract: onElement((_ctx, args, element) => extract(element, args.field!)),
  // The document's pending file transfer (content/transfers.ts).
  "upload.begin": ({transfers}, args) => transfers.begin("upload", args),
  "upload.chunk": ({transfers}, args) => transfers.chunk("upload", args),
  "upload.commit": ({transfers}, args) => transfers.commit(args),
  "upload.abort": ({transfers}, args) => transfers.abort(args),
  "download.begin": ({transfers}, args) => transfers.begin("download", args),
  "download.chunk": ({transfers}, args) => transfers.chunk("download", args),
  "download.abort": ({transfers}, args) => transfers.abort(args),
};
