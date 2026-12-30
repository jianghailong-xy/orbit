import {
  base62ToUuid,
  dispatchRefusalNextStep,
  uuidToBase62,
  type TaskDispatchRefusal,
  type TaskFailureCard,
  type TaskFailureCardKind,
  type TaskFailureCardState,
} from '@orbit/shared';
import { TaskStatus, type Prisma } from '@prisma/client';

import { heldFilter } from '../common/session-release';
import { isOrbitModelsStopCode } from '../runner-api/orbit-models-stop';
import { LEGACY_STATUS_SELECT, legacySessionStatus } from '../sessions/session-legacy-words';
import type { SessionsService } from '../sessions/sessions.service';
import { TASK_FAILURE_TURN_KEY_PREFIX } from '../sessions/watch-turn-key';
import { TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } from './executable-acceptance-round';
import { deliverOwedTaskTurn } from './owed-task-turn';
import { replacementOf } from './refused-run-replacement';

/**
 * Unified failure delivery for standalone tasks (`projectId === null`), handed to the session that
 * created the task (`creatorSessionId`).
 *
 * Inside a project, task failures open a `TASK_FAILED` open item and refused starts are recorded on
 * the task; both reach the project's coordinator (`recordTaskFailure`, `TaskExceptionInputProducer`,
 * `TaskDispatchRefusalProducer`). Outside a project,
 * `creatorSessionId` plays the coordinator's role for evidence and confirmation reviews, but had no
 * failure counterpart — so failed acceptance checks, crashed turn-1 runs (which leave the task
 * `OPEN`), dispatch refusals, and work sessions calling `task_update(status: 'FAILED')` all went
 * unnoticed by the launching session.
 *
 * Every failure path funnels through one reserved Orbit-authored key namespace (`task-failure:v1:`),
 * one `<orbit-task-failure>` envelope, and `deliverOwedTaskTurn` (post-commit, idempotent per
 * failure record, never reviving ended or paused creator sessions).
 */

export type TaskFailureCreatorKind =
  | 'ACCEPTANCE_FAILED'
  | 'ACCEPTANCE_UNAVAILABLE'
  | 'RUN_FAILED'
  | 'DISPATCH_REFUSED'
  | 'TASK_MARKED_FAILED';

/** Characters of error text, command output tail, or comment quoted in the message. */
const DETAIL_QUOTED_CHARS = 2_000;

export function acceptanceFailureTurnId(roundId: string): string {
  return `${TASK_FAILURE_TURN_KEY_PREFIX}acceptance:${roundId}`;
}

export function acceptanceUnavailableTurnId(turnId: string): string {
  return `${TASK_FAILURE_TURN_KEY_PREFIX}acceptance-unavailable:${turnId}`;
}

export function runFailureTurnId(sessionId: string): string {
  return `${TASK_FAILURE_TURN_KEY_PREFIX}run:${sessionId}`;
}

export function dispatchRefusalTurnId(ref: string): string {
  return `${TASK_FAILURE_TURN_KEY_PREFIX}refusal:${ref}`;
}

export function taskMarkedFailedTurnId(taskId: string, actorSessionId: string, updatedAtMs: number): string {
  return `${TASK_FAILURE_TURN_KEY_PREFIX}status:${taskId}:${actorSessionId}:${updatedAtMs}`;
}

function clipTail(text: string): string {
  return text.length > DETAIL_QUOTED_CHARS ? `…${text.slice(-DETAIL_QUOTED_CHARS)}` : text;
}

function clipHead(text: string): string {
  return text.length > DETAIL_QUOTED_CHARS ? `${text.slice(0, DETAIL_QUOTED_CHARS)}…` : text;
}

function changedFilesCount(raw: Prisma.JsonValue | null | undefined): number {
  return Array.isArray(raw) ? raw.length : 0;
}

export type TaskFailureMessageInput =
  | {
      kind: 'ACCEPTANCE_FAILED';
      taskId: string;
      taskTitle: string;
      taskStatus: string;
      runSessionId: string;
      command: string;
      exitCode: number | null;
      expectedExitCode: number;
      branchSha: string | null;
      outputTail: string;
    }
  | {
      kind: 'ACCEPTANCE_UNAVAILABLE';
      taskId: string;
      taskTitle: string;
      taskStatus: string;
      runSessionId: string;
      command: string;
      expectedExitCode: number;
      reason: string;
      outputTail: string;
    }
  | {
      kind: 'RUN_FAILED';
      taskId: string;
      taskTitle: string;
      taskStatus: string;
      runSessionId: string;
      engine: string | null;
      provider: string | null;
      model: string | null;
      numTurns: number;
      changedFiles: number;
      branch: string | null;
      error: string;
    }
  | {
      kind: 'DISPATCH_REFUSED';
      taskId: string;
      taskTitle: string;
      taskStatus: string;
      runSessionId: string | null;
      code: TaskDispatchRefusal['code'];
      fixAction: TaskDispatchRefusal['fixAction'];
      ref: string | null;
      reason: string;
    }
  | {
      kind: 'TASK_MARKED_FAILED';
      taskId: string;
      taskTitle: string;
      taskStatus: string;
      runSessionId: string;
      comment: string | null;
    };

export function taskFailureMessage(input: TaskFailureMessageInput): string {
  const task = uuidToBase62(input.taskId);
  const runAttr = input.runSessionId ? ` run-session="${uuidToBase62(input.runSessionId)}"` : '';
  const openTag = `<orbit-task-failure kind="${input.kind}" task="${task}"${runAttr} task-status="${input.taskStatus}">`;

  if (input.kind === 'ACCEPTANCE_FAILED') {
    const run = uuidToBase62(input.runSessionId);
    const exited = input.exitCode === null ? 'returned no exit code' : `exited ${input.exitCode}`;
    const tail = clipTail(input.outputTail);
    return [
      openTag,
      `The task “${input.taskTitle}”, which this session created, is ${input.taskStatus}: its acceptance command`,
      `${exited}; the task expects ${input.expectedExitCode}${input.branchSha ? ` (branch at ${input.branchSha.slice(0, 10)})` : ''}.`,
      '',
      'Command:',
      input.command,
      '',
      'End of its output:',
      tail.trim() === '' ? '(no output)' : tail,
      '',
      'Read the output before you judge the work. A command that could not run (for example "command not',
      'found") says nothing about the work; a test that ran and failed does. Then decide what happens next:',
      `start a fresh run with task_start(taskId: "${task}") (Orbit moves a FAILED task back to IN_PROGRESS`,
      `automatically), send the run session "${run}" what to fix if it is still live, or tell the account owner.`,
      'Nothing else will tell anyone that this task failed.',
      '</orbit-task-failure>',
    ].join('\n');
  }

  if (input.kind === 'ACCEPTANCE_UNAVAILABLE') {
    const run = uuidToBase62(input.runSessionId);
    const tail = clipTail(input.outputTail);
    return [
      openTag,
      `The task “${input.taskTitle}”, which this session created, could not have its EXECUTABLE acceptance`,
      `check decided (task status remains ${input.taskStatus}; expected exit code ${input.expectedExitCode}).`,
      '',
      'Command:',
      input.command,
      '',
      'Reason:',
      clipHead(input.reason || 'acceptance command did not return a comparable result'),
      ...(tail.trim() !== '' ? ['', 'End of its output:', tail] : []),
      '',
      `Fix the run environment or task declaration, then rerun with task_start(taskId: "${task}"),`,
      `inspect run session "${run}", or tell the account owner. Nothing else will tell anyone that this check could not be decided.`,
      '</orbit-task-failure>',
    ].join('\n');
  }

  if (input.kind === 'RUN_FAILED') {
    const run = uuidToBase62(input.runSessionId);
    const runtime = [input.engine, input.provider, input.model].filter(Boolean).join(' / ') || 'unknown';
    const retryNote = input.taskStatus === TaskStatus.FAILED
      ? `task_start(taskId: "${task}") starts a fresh run directly (Orbit moves a FAILED task back to IN_PROGRESS automatically; use task_reopen first only if you want it back in OPEN without starting yet).`
      : `Because the task status is still ${input.taskStatus}, task_start(taskId: "${task}") starts a fresh run directly.`;
    return [
      openTag,
      `The task “${input.taskTitle}”, which this session created, stopped because its run session "${run}"`,
      `ended FAILED (task status is ${input.taskStatus}).`,
      '',
      'Run details:',
      `- Runtime: ${runtime}`,
      `- Turns: ${input.numTurns} · Changed files: ${input.changedFiles}${input.branch ? ` · Branch: ${input.branch}` : ''}`,
      '',
      'Error:',
      clipHead(input.error.trim() || 'run failed'),
      '',
      'Next steps:',
      `- Read the error before retrying (a transient provider overload or outage can be retried; a missing dependency or bad workspace/model choice may need task_update first).`,
      `- ${retryNote}`,
      `- If you handle the failure without a new run and the account owner does not need to see it, call session_complete(sessionId: "${run}") to file the failed run in Completed. A new run of the task, the task settling DONE or CANCELLED, or deleting it files it automatically.`,
      '- Or report the failure to the account owner, and leave the failed run open for them. Nothing else will wake this session about this failed run.',
      '</orbit-task-failure>',
    ].join('\n');
  }

  if (input.kind === 'DISPATCH_REFUSED') {
    const next = dispatchRefusalNextStep({ fixAction: input.fixAction, ref: input.ref });
    return [
      openTag,
      `The task “${input.taskTitle}”, which this session created, could not start: dispatch was refused`,
      `with ${input.code} (task status is ${input.taskStatus}).`,
      '',
      'Reason:',
      clipHead(input.reason.trim() || input.code),
      '',
      'Next steps:',
      `- ${next}`,
      `- Do not blindly call task_start(taskId: "${task}") again before fixing the cause above, or it will be refused again.`,
      '- Or tell the account owner.',
      '</orbit-task-failure>',
    ].join('\n');
  }

  const run = uuidToBase62(input.runSessionId);
  const explanation = input.comment?.trim() ? clipHead(input.comment.trim()) : '(no comment recorded)';
  return [
    openTag,
    `The task “${input.taskTitle}”, which this session created, was marked FAILED by session "${run}".`,
    '',
    'Latest task comment:',
    explanation,
    '',
    'Next steps:',
    `- Inspect the task with task_get(taskId: "${task}") and session "${run}".`,
    `- Start a fresh run with task_start(taskId: "${task}") after addressing the cause (Orbit moves a FAILED task back to IN_PROGRESS automatically), message session "${run}" if it is still live, or tell the account owner.`,
    '</orbit-task-failure>',
  ].join('\n');
}

function isStandaloneUnsettled(task: {
  projectId: string | null;
  creatorSessionId: string | null;
  status: TaskStatus;
} | null): task is { projectId: null; creatorSessionId: string; status: TaskStatus } {
  if (!task || task.projectId !== null || !task.creatorSessionId) return false;
  return task.status !== TaskStatus.DONE && task.status !== TaskStatus.CANCELLED;
}

function isReservedAcceptanceShellTurn(turn: { kind: string; clientTurnId: string | null } | null): boolean {
  return turn?.kind === 'shell' && Boolean(turn.clientTurnId?.startsWith(TASK_ACCEPTANCE_CLIENT_TURN_PREFIX));
}

function parseDispatchRefusal(raw: Prisma.JsonValue | null | undefined): TaskDispatchRefusal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.code !== 'string' || typeof obj.refusedAt !== 'string' || typeof obj.reason !== 'string') return null;
  return {
    code: obj.code as TaskDispatchRefusal['code'],
    fixAction: (typeof obj.fixAction === 'string' ? obj.fixAction : 'CHECK_SOURCE') as TaskDispatchRefusal['fixAction'],
    refusedAt: obj.refusedAt,
    sessionId: typeof obj.sessionId === 'string' ? obj.sessionId : null,
    baseSha: typeof obj.baseSha === 'string' ? obj.baseSha : null,
    ref: typeof obj.ref === 'string' ? obj.ref : null,
    missing: Array.isArray(obj.missing) ? (obj.missing as TaskDispatchRefusal['missing']) : [],
    reason: obj.reason,
  };
}

/**
 * Hand a failed (or unavailable) EXECUTABLE acceptance check of a standalone task to its creating
 * session, once.
 */
export async function deliverAcceptanceFailureToCreator(
  db: Prisma.TransactionClient,
  sessions: Pick<SessionsService, 'createTurn'>,
  taskId: string,
  opts?: { unavailable?: { turnId: string; runSessionId: string; command: string; expectedExitCode: number; reason: string } },
): Promise<void> {
  if (typeof sessions?.createTurn !== 'function') return;
  const task = await db.task.findUnique({
    where: { id: taskId },
    select: {
      ownerId: true,
      title: true,
      status: true,
      projectId: true,
      creatorSessionId: true,
      completionCriterion: true,
      acceptanceCommand: true,
    },
  });
  if (!isStandaloneUnsettled(task) || task.completionCriterion !== 'EXECUTABLE') return;

  if (opts?.unavailable) {
    const u = opts.unavailable;
    if (u.runSessionId === task.creatorSessionId) return;
    const round = await db.taskAcceptanceRound.findFirst({
      where: { taskId, ownerId: task.ownerId, sessionId: u.runSessionId },
      orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
      select: { outputTail: true },
    });
    await deliverOwedTaskTurn(
      db,
      sessions,
      task.ownerId,
      task.creatorSessionId,
      acceptanceUnavailableTurnId(u.turnId),
      taskFailureMessage({
        kind: 'ACCEPTANCE_UNAVAILABLE',
        taskId,
        taskTitle: task.title,
        taskStatus: task.status,
        runSessionId: u.runSessionId,
        command: u.command,
        expectedExitCode: u.expectedExitCode,
        reason: u.reason,
        outputTail: round?.outputTail ?? '',
      }),
    );
    return;
  }

  if (task.status !== TaskStatus.FAILED || task.acceptanceCommand == null) return;
  const round = await db.taskAcceptanceRound.findFirst({
    where: { taskId, ownerId: task.ownerId },
    orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, sessionId: true, exitCode: true, expectedExitCode: true, branchSha: true, outputTail: true },
  });
  if (!round || round.exitCode === round.expectedExitCode || round.sessionId === task.creatorSessionId) return;
  await deliverOwedTaskTurn(
    db,
    sessions,
    task.ownerId,
    task.creatorSessionId,
    acceptanceFailureTurnId(round.id),
    taskFailureMessage({
      kind: 'ACCEPTANCE_FAILED',
      taskId,
      taskTitle: task.title,
      taskStatus: task.status,
      runSessionId: round.sessionId,
      command: task.acceptanceCommand,
      exitCode: round.exitCode,
      expectedExitCode: round.expectedExitCode,
      branchSha: round.branchSha,
      outputTail: round.outputTail,
    }),
  );
}

/**
 * Hand a released FAILED work session of a standalone task to its creating session, once — even
 * when the task's own status stayed OPEN (e.g., turn-1 death before the agent moved it to
 * IN_PROGRESS).
 *
 * When `deferToReplacement` is true and `replacementOf(run)` indicates `replaceRefusedRun` will
 * attempt an immediate replacement dispatch, this returns `'DEFERRED'` without notifying yet so
 * the caller can wait for `replaceRefusedRun` and notify only if no replacement run started.
 */
export async function deliverRunFailureToCreator(
  db: Prisma.TransactionClient,
  sessions: Pick<SessionsService, 'createTurn'>,
  taskId: string,
  runSessionId: string,
  opts?: { deferToReplacement?: boolean },
): Promise<'DELIVERED' | 'DEFERRED' | 'SKIPPED'> {
  if (typeof sessions?.createTurn !== 'function') return 'SKIPPED';
  const task = await db.task.findUnique({
    where: { id: taskId },
    select: {
      ownerId: true,
      title: true,
      status: true,
      projectId: true,
      creatorSessionId: true,
    },
  });
  if (!isStandaloneUnsettled(task) || task.creatorSessionId === runSessionId) return 'SKIPPED';

  const run = await db.session.findUnique({
    where: { id: runSessionId },
    select: {
      id: true,
      taskId: true,
      startsTaskWork: true,
      runSource: true,
      failureKind: true,
      failureCode: true,
      error: true,
      accountHealthEffect: true,
      admissionFailure: true,
      retryAt: true,
      engine: true,
      provider: true,
      model: true,
      numTurns: true,
      branch: true,
      changedFiles: true,
      ...LEGACY_STATUS_SELECT,
    },
  });
  if (!run || run.taskId !== taskId || !run.startsTaskWork || !run.finishedAt || run.retryAt != null) {
    return 'SKIPPED';
  }
  const statusWord = legacySessionStatus(run);
  if (statusWord !== 'FAILED') return 'SKIPPED';
  // Stopped by Orbit models, not failed: the task is held, and its read says why (orbit-models-hold.ts).
  if (isOrbitModelsStopCode(run.failureCode)) return 'SKIPPED';

  // Acceptance turns have their own richer ACCEPTANCE_FAILED / ACCEPTANCE_UNAVAILABLE deliveries.
  const latestFailedTurn = await db.conversationTurn.findFirst({
    where: { sessionId: runSessionId, outcome: 'FAILED' },
    orderBy: { seq: 'desc' },
    select: { kind: true, clientTurnId: true, error: true },
  });
  if (isReservedAcceptanceShellTurn(latestFailedTurn)) return 'SKIPPED';

  if (opts?.deferToReplacement && replacementOf({ ...run, status: statusWord }) !== null) {
    return 'DEFERRED';
  }

  // Another session is already running/queued for this task (e.g., replacement or manual retry).
  const occupied = await db.session.count({ where: { taskId, ...heldFilter() } });
  if (occupied > 0) return 'SKIPPED';

  const errorText = latestFailedTurn?.error || run.error || 'run failed';
  await deliverOwedTaskTurn(
    db,
    sessions,
    task.ownerId,
    task.creatorSessionId,
    runFailureTurnId(runSessionId),
    taskFailureMessage({
      kind: 'RUN_FAILED',
      taskId,
      taskTitle: task.title,
      taskStatus: task.status,
      runSessionId,
      engine: run.engine,
      provider: run.provider,
      model: run.model,
      numTurns: run.numTurns,
      changedFiles: changedFilesCount(run.changedFiles),
      branch: run.branch,
      error: errorText,
    }),
  );
  return 'DELIVERED';
}

/**
 * Hand a recorded dispatch refusal (checkout, source resolution, or fork refusal) of a standalone
 * task to its creating session, once.
 */
export async function deliverDispatchRefusalToCreator(
  db: Prisma.TransactionClient,
  sessions: Pick<SessionsService, 'createTurn'>,
  taskId: string,
): Promise<void> {
  if (typeof sessions?.createTurn !== 'function') return;
  const task = await db.task.findUnique({
    where: { id: taskId },
    select: {
      ownerId: true,
      title: true,
      status: true,
      projectId: true,
      creatorSessionId: true,
      dispatchRefusal: true,
    },
  });
  if (!isStandaloneUnsettled(task)) return;
  const refusal = parseDispatchRefusal(task.dispatchRefusal);
  if (!refusal || refusal.sessionId === task.creatorSessionId) return;

  const occupied = await db.session.count({ where: { taskId, ...heldFilter() } });
  if (occupied > 0) return;

  await deliverOwedTaskTurn(
    db,
    sessions,
    task.ownerId,
    task.creatorSessionId,
    dispatchRefusalTurnId(refusal.sessionId ?? refusal.refusedAt),
    taskFailureMessage({
      kind: 'DISPATCH_REFUSED',
      taskId,
      taskTitle: task.title,
      taskStatus: task.status,
      runSessionId: refusal.sessionId,
      code: refusal.code,
      fixAction: refusal.fixAction,
      ref: refusal.ref,
      reason: refusal.reason,
    }),
  );
}

/**
 * Hand an explicit `task_update(status: 'FAILED')` made by another session (typically the work
 * session following its prompt's failure protocol) of a standalone task to its creating session.
 */
export async function deliverTaskMarkedFailedToCreator(
  db: Prisma.TransactionClient,
  sessions: Pick<SessionsService, 'createTurn'>,
  taskId: string,
  actingSessionId: string,
  updatedAt: Date,
): Promise<void> {
  if (typeof sessions?.createTurn !== 'function') return;
  const task = await db.task.findUnique({
    where: { id: taskId },
    select: {
      ownerId: true,
      title: true,
      status: true,
      projectId: true,
      creatorSessionId: true,
    },
  });
  if (!isStandaloneUnsettled(task) || task.status !== TaskStatus.FAILED || task.creatorSessionId === actingSessionId) {
    return;
  }
  const latestComment = await db.taskComment.findFirst({
    where: { taskId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { body: true },
  });
  await deliverOwedTaskTurn(
    db,
    sessions,
    task.ownerId,
    task.creatorSessionId,
    taskMarkedFailedTurnId(taskId, actingSessionId, updatedAt.getTime()),
    taskFailureMessage({
      kind: 'TASK_MARKED_FAILED',
      taskId,
      taskTitle: task.title,
      taskStatus: task.status,
      runSessionId: actingSessionId,
      comment: latestComment?.body ?? null,
    }),
  );
}

const TASK_FAILURE_KINDS = new Set<TaskFailureCardKind>([
  'ACCEPTANCE_FAILED',
  'ACCEPTANCE_UNAVAILABLE',
  'RUN_FAILED',
  'DISPATCH_REFUSED',
  'TASK_MARKED_FAILED',
]);

function safeUuid(id: string): string | null {
  try {
    return base62ToUuid(id);
  } catch {
    return null;
  }
}

function compactRuntime(raw: string): string {
  const parts = raw.split(/\s*\/\s*/u).map((part) => part.trim()).filter(Boolean);
  const deduped: string[] = [];
  for (const part of parts) {
    if (deduped.length > 0 && deduped[deduped.length - 1] === part) continue;
    deduped.push(part);
  }
  return deduped.join(' / ') || raw.trim();
}

/**
 * Parse an `<orbit-task-failure>` block produced by `taskFailureMessage` into the snapshot fields of
 * a `TaskFailureCard` (with `state: 'OPEN'`). Returns null when the text is not a well-formed block.
 */
export function parseTaskFailureBlock(content: string | null | undefined): TaskFailureCard | null {
  if (!content) return null;
  const open = /<orbit-task-failure\s+kind="([^"]+)"\s+task="([0-9A-Za-z]+)"(?:\s+run-session="([0-9A-Za-z]+)")?\s+task-status="([^"]+)">/u.exec(content);
  if (!open) return null;
  const kind = open[1] as TaskFailureCardKind;
  if (!TASK_FAILURE_KINDS.has(kind)) return null;
  const taskId = safeUuid(open[2]);
  if (!taskId) return null;
  const runSessionId = open[3] ? safeUuid(open[3]) : null;
  const taskStatus = open[4];

  const start = open.index + open[0].length;
  const end = content.indexOf('</orbit-task-failure>', start);
  const body = (end === -1 ? content.slice(start) : content.slice(start, end)).trim();

  const titleMatch = /^The task “([\s\S]+?)”, which this session created/u.exec(body);
  const title = titleMatch?.[1]?.trim() ?? '';

  if (kind === 'RUN_FAILED') {
    const runtimeMatch = /^- Runtime: (.+)$/mu.exec(body);
    const statsMatch = /^- Turns: (\d+) · Changed files: (\d+)(?: · Branch: (.+))?$/mu.exec(body);
    const errorMatch = /\n\nError:\n([\s\S]*?)\n\nNext steps:/u.exec(body);
    const detail = errorMatch?.[1]?.trim() || null;
    return {
      kind,
      taskId,
      title,
      taskStatus,
      runSessionId,
      state: 'OPEN',
      runtime: runtimeMatch ? compactRuntime(runtimeMatch[1]) : null,
      numTurns: statsMatch ? Number(statsMatch[1]) : null,
      changedFiles: statsMatch ? Number(statsMatch[2]) : null,
      branch: statsMatch?.[3]?.trim() ?? null,
      detail,
    };
  }

  if (kind === 'ACCEPTANCE_FAILED') {
    const exitMatch = /(?:exited (-?\d+)|returned no exit code); the task expects (-?\d+)(?: \(branch at ([0-9a-fA-F]+)\))?/u.exec(body);
    const commandMatch = /\n\nCommand:\n([\s\S]*?)\n\nEnd of its output:/u.exec(body);
    const outputMatch = /\n\nEnd of its output:\n([\s\S]*?)\n\nRead the output/u.exec(body);
    const rawOut = outputMatch?.[1]?.trim() ?? '';
    return {
      kind,
      taskId,
      title,
      taskStatus,
      runSessionId,
      state: 'OPEN',
      command: commandMatch?.[1]?.trim() ?? null,
      exitCode: exitMatch?.[1] !== undefined ? Number(exitMatch[1]) : null,
      expectedExitCode: exitMatch?.[2] !== undefined ? Number(exitMatch[2]) : null,
      branch: exitMatch?.[3]?.trim() ?? null,
      detail: rawOut && rawOut !== '(no output)' ? rawOut : null,
    };
  }

  if (kind === 'ACCEPTANCE_UNAVAILABLE') {
    const expectedMatch = /expected exit code (-?\d+)/u.exec(body);
    const commandMatch = /\n\nCommand:\n([\s\S]*?)\n\nReason:/u.exec(body);
    const reasonMatch = /\n\nReason:\n([\s\S]*?)\n\n(?:End of its output:\n([\s\S]*?)\n\n)?Fix the run environment/u.exec(body);
    const reason = reasonMatch?.[1]?.trim() ?? '';
    const out = reasonMatch?.[2]?.trim() ?? '';
    const detail = [reason, out].filter(Boolean).join('\n') || null;
    return {
      kind,
      taskId,
      title,
      taskStatus,
      runSessionId,
      state: 'OPEN',
      command: commandMatch?.[1]?.trim() ?? null,
      expectedExitCode: expectedMatch ? Number(expectedMatch[1]) : null,
      detail,
    };
  }

  if (kind === 'DISPATCH_REFUSED') {
    const codeMatch = /with ([A-Z0-9_]+) \(task status/u.exec(body);
    const reasonMatch = /\n\nReason:\n([\s\S]*?)\n\nNext steps:/u.exec(body);
    const nextMatch = /\n\nNext steps:\n- ([^\n]+)/u.exec(body);
    return {
      kind,
      taskId,
      title,
      taskStatus,
      runSessionId,
      state: 'OPEN',
      code: codeMatch?.[1] ?? null,
      nextStep: nextMatch?.[1]?.trim() ?? null,
      detail: reasonMatch?.[1]?.trim() || null,
    };
  }

  const commentMatch = /\n\nLatest task comment:\n([\s\S]*?)\n\nNext steps:/u.exec(body);
  const rawComment = commentMatch?.[1]?.trim() ?? '';
  return {
    kind,
    taskId,
    title,
    taskStatus,
    runSessionId,
    state: 'OPEN',
    detail: rawComment && rawComment !== '(no comment recorded)' ? rawComment : null,
  };
}

/**
 * The card a `task-failure:v1:` turn carries on the queued row and the runner's echo (`turn-cards.ts`).
 * Snapshot facts come from the turn's own `<orbit-task-failure>` block (so they survive task deletion
 * or later edits), while `state` is read from the current task and run rows.
 */
export async function readTaskFailureCard(
  db: Prisma.TransactionClient,
  ownerId: string,
  turn: { clientTurnId: string | null; content: string | null; createdAt?: Date },
): Promise<TaskFailureCard | null> {
  if (!turn.clientTurnId?.startsWith(TASK_FAILURE_TURN_KEY_PREFIX)) return null;
  const parsed = parseTaskFailureBlock(turn.content);
  if (!parsed) return null;

  const task = await db.task.findFirst({
    where: { id: parsed.taskId, ownerId },
    select: { title: true, status: true },
  });
  let state: TaskFailureCardState = 'OPEN';
  if (!task) {
    state = 'DELETED';
  } else if (task.status === TaskStatus.DONE) {
    state = 'DONE';
  } else if (task.status === TaskStatus.CANCELLED) {
    state = 'CANCELLED';
  } else if (parsed.runSessionId) {
    const run = await db.session.findFirst({
      where: { id: parsed.runSessionId, ownerId },
      select: { createdAt: true, completedAt: true, archivedAt: true, deletedAt: true },
    });
    const newer = await db.session.findFirst({
      where: {
        ownerId,
        taskId: parsed.taskId,
        startsTaskWork: true,
        id: { not: parsed.runSessionId },
        ...(run ? { createdAt: { gt: run.createdAt } } : {}),
      },
      select: { id: true },
    });
    if (newer) {
      state = 'RETRIED';
    } else if (run && (run.completedAt || run.archivedAt || run.deletedAt)) {
      state = 'FILED';
    }
  } else if (task.status === TaskStatus.IN_PROGRESS) {
    state = 'RETRIED';
  } else if (turn.createdAt) {
    const newer = await db.session.findFirst({
      where: {
        ownerId,
        taskId: parsed.taskId,
        startsTaskWork: true,
        createdAt: { gt: turn.createdAt },
      },
      select: { id: true },
    });
    if (newer) state = 'RETRIED';
  }

  return {
    ...parsed,
    title: parsed.title || task?.title || '',
    state,
  };
}
