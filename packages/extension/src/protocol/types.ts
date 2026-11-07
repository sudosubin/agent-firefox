// JSON Schema has no type parameters: these adapters only specialize generated payload slots.
export type Result<T = Record<string, unknown>> =
  | (Omit<Success, "data"> & {data: T})
  | FailureEnvelope;
export type ContentResponse<T> = (Omit<ContentSuccess, "data"> & {data: T}) | ContentFailure;
