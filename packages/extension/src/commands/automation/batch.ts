import type {Dispatch, Output} from "@extension/commands/registry";
import {
  AgentError,
  LIMITS,
  encodedSize,
  failure,
  isBatchCommand,
  isReadOnly,
  type Result,
  type Rpc,
} from "@extension/protocol/index";
import {deadlineOf} from "@extension/runtime/time";

export async function runBatch(rpc: Rpc, dispatch: Dispatch): Promise<Output> {
  const commands = rpc.args.commands;
  if (
    !Array.isArray(commands) ||
    !commands.length ||
    commands.length > LIMITS.batchCommands ||
    commands.some((item) => !item || !isBatchCommand(item.command) || !item.args)
  ) {
    throw new AgentError(
      "invalid_arguments",
      "Batch accepts 1..20 supported browser commands only",
      "none",
    );
  }
  const results: {command: string; result: Result}[] = [];
  const deadline = deadlineOf(rpc);
  let bytes = 0;
  for (const item of commands) {
    try {
      const timeout = deadline - Date.now();
      if (timeout <= 0) throw new AgentError("deadline_expired", "Batch deadline reached", "none");
      const data = await dispatch({
        ...rpc,
        command: item.command,
        args: item.args,
        timeout,
        deadline,
      });
      bytes += encodedSize(data);
      if (bytes > LIMITS.batchBytes)
        throw new AgentError(
          "batch_result_too_large",
          "Command ran, but batch output exceeds 2 MiB; inspect its effects before retrying",
          "unknown",
        );
      results.push({command: item.command, result: {success: true, data}});
    } catch (cause) {
      results.push({command: item.command, result: failure(cause)});
      // Without --bail: record and go on, but never past a human takeover or the deadline.
      const code = cause instanceof AgentError ? cause.code : "";
      if (
        !rpc.args.bail &&
        ![
          "human_intervention",
          "automation_paused",
          "deadline_expired",
          "session_held",
          "batch_result_too_large",
        ].includes(code)
      )
        continue;
      const mayHaveActed = commands
        .slice(0, results.length)
        .some((item) => !isReadOnly(item.command, item.args));
      throw new AgentError(
        "batch_failed",
        `Batch stopped at command ${results.length}; do not replay completed actions`,
        mayHaveActed ? "unknown" : "none",
        {
          results,
          completed: results.length - 1,
          failedIndex: results.length - 1,
          rollback: false,
        },
      );
    }
  }
  const failed = results.filter((item) => !item.result.success).length;
  return {results, completed: results.length - failed, failed, rollback: false};
}
