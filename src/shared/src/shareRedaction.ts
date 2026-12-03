import { RunEventType } from './enums';
import {
  asyncAgentLaunchId,
  delegateEndReceipt,
  delegateLaunchReceipt,
  orbitWorkflowLaunchReceipt,
  workflowLaunchReceipt,
} from './events';

/** The fields of a `background_task` event that say what happened to the process rather than what
 *  it ran or printed. Everything else — the command, its output and output path, the summary line
 *  Claude writes about it — is tool output. */
const BACKGROUND_TASK_KEPT = ['shellId', 'toolUseId', 'status', 'kind', 'tool', 'exitCode'] as const;

/**
 * A run's receipt cut to its id and state, in the shape the receipt's own parser reads: a background Agent,
 * Workflow or SubAgent's call answers with one the moment the work starts, and its end comes later; a foreground
 * SubAgent's answer says how it ended, which its call's error flag says only for FAILED. Without it a link with
 * Tool output off cannot tell work just begun from work done, nor a stopped run from a finished one. Null for any
 * other result. An error is never a launch, so of an error only a SubAgent's end is read.
 */
export function runReceiptOnly(content: unknown, isError = false): string | null {
  const ended = delegateEndReceipt(content);
  if (ended) return JSON.stringify({ runId: ended.runId, status: ended.status });
  if (isError) return null;
  const delegate = delegateLaunchReceipt(content);
  if (delegate) return JSON.stringify({ runId: delegate.runId, status: 'running' });
  const orbitWorkflow = orbitWorkflowLaunchReceipt(content);
  if (orbitWorkflow) return JSON.stringify({ workflowRunId: orbitWorkflow.workflowRunId, status: 'running' });
  const workflow = workflowLaunchReceipt(content);
  if (workflow) return `Workflow launched in background. Task ID: ${workflow.taskId}`;
  const agentId = asyncAgentLaunchId(content);
  if (agentId) return `Async agent launched successfully. agentId: ${agentId}`;
  return null;
}

/**
 * An event as a link with Tool output off shows it (docs/share-links-design.md §1: "only messages and tool names").
 * A `tool_use` keeps its name and the ids that pair it with its result and its parent; its input
 * goes. A `tool_result` keeps whether it failed and those ids; its content goes, except a run's receipt, which
 * keeps the id it names and the run's state (runReceiptOnly). A `background_task`
 * keeps its lifecycle fields (BACKGROUND_TASK_KEPT). Every field is chosen, not removed, so a field
 * an engine adds later stays hidden until somebody decides it is not tool output. Other events pass
 * unchanged. `truncated` goes with the body it described: there is nothing left to expand.
 */
export function withoutToolOutput<E extends { type: string; payload: unknown; truncated?: true }>(event: E): E {
  const payload = event.payload && typeof event.payload === 'object'
    ? (event.payload as Record<string, unknown>)
    : {};
  const keep = (fields: readonly string[]) => {
    const kept: Record<string, unknown> = {};
    for (const field of fields) if (field in payload) kept[field] = payload[field];
    return kept;
  };
  let redacted: Record<string, unknown>;
  switch (event.type) {
    case RunEventType.TOOL_USE:
      redacted = keep(['id', 'name', 'parentToolUseId']);
      break;
    case RunEventType.TOOL_RESULT: {
      redacted = keep(['toolUseId', 'isError', 'parentToolUseId']);
      const receipt = runReceiptOnly(payload.content, payload.isError === true);
      if (receipt !== null) redacted.content = receipt;
      break;
    }
    case RunEventType.BACKGROUND_TASK:
      redacted = keep(BACKGROUND_TASK_KEPT);
      break;
    default:
      return event;
  }
  const { truncated: _described, ...rest } = event;
  return { ...rest, payload: redacted } as E;
}
