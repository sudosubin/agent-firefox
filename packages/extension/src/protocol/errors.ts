import type {Failure, Result} from "@extension/protocol/types";

export class AgentError extends Error implements Failure {
  constructor(
    public code: string,
    message: string,
    public effect_state?: Failure["effect_state"],
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
  response(): Result<never> {
    return {
      success: false,
      error: {
        code: this.code,
        message: this.message,
        ...(this.effect_state ? {effect_state: this.effect_state} : {}),
        ...(this.details ? {details: this.details} : {}),
      },
    };
  }
}
export function failure(cause: unknown, fallback = "internal_error"): Result<never> {
  return (
    cause instanceof AgentError
      ? cause
      : new AgentError(fallback, cause instanceof Error ? cause.message : String(cause))
  ).response();
}
