// Wire declarations are generated from the private Rust DTOs via JSON Schema.
export type {
  Args,
  CookieInput,
  FileSpec,
  Failure,
  Rpc,
  Profile,
  SnapshotEntry,
  Rect,
  DocumentSnapshot,
  Measurement,
  FrameGeometry,
  ImageFormat,
  SameSite,
} from "@extension/protocol/generated/wire";
import type {
  Args,
  Success,
  FailureEnvelope,
  ContentSuccess,
  ContentFailure,
} from "@extension/protocol/generated/wire";

// JSON Schema has no type parameters: these adapters only specialize generated payload slots.
export type Result<T = Record<string, unknown>> =
  | (Omit<Success, "data"> & {data: T})
  | FailureEnvelope;
export type ContentResponse<T> = (Omit<ContentSuccess, "data"> & {data: T}) | ContentFailure;
/** Background → content script messages (content.ts). */
export type ContentMessage =
  | {type: "af:pause" | "af:grant"}
  | {
      type: "af:hooks";
      armed: boolean;
      geo: Record<string, number> | null;
      media: Record<string, string>;
    }
  | {type: "af:command"; command: string; args?: Args; deadline: number};
