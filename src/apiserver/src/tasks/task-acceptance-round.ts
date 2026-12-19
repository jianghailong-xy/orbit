import type { Prisma, PrismaClient } from '@prisma/client';
import type { AcceptanceEndReason, TaskAcceptanceRound } from '@orbit/shared';

import { clipCheckTail } from '../runner-api/check-output-redaction';
import { storableBranchSha } from './owner-confirmation-review';

/**
 * The record one EXECUTABLE acceptance round leaves (migration 1672, docs/task-run-sidebar-design.md, "Data that does
 * not exist yet"): what the runner's `/turn-complete` reported for a server-queued acceptance shell turn.
 *
 * Ordinary exits supply the comparison. An environment ending can instead arm a shell-only retry
 * or identify the open item requiring a change to the command or its machine.
 */

/** INTEGER's range. A code outside it is not one the runner can have meant, and is kept as "none reported". */
const INT4_MIN = -2_147_483_648;
const INT4_MAX = 2_147_483_647;

export interface TaskAcceptanceRoundInput {
  ownerId: string;
  taskId: string;
  sessionId: string;
  turnId: string;
  /** The code the turn was queued to expect, as its client_turn_id carries it. */
  expectedExitCode: number;
  /** As the completion reported them: unvalidated. */
  shellExitCode: unknown;
  shellOutput: unknown;
  branchSha: unknown;
  endReason: AcceptanceEndReason | null;
  durationMs: unknown;
  runnerId: string;
  finishedAt: Date;
  retryAt: Date | null;
  needsAction: boolean;
}

/** The round as its row stores it: the exit code or null, a SHA or null, and the clipped, redacted tail. */
export function taskAcceptanceRoundRow(input: TaskAcceptanceRoundInput) {
  const code = input.shellExitCode;
  return {
    ownerId: input.ownerId,
    taskId: input.taskId,
    sessionId: input.sessionId,
    turnId: input.turnId,
    endReason: input.endReason,
    runnerId: input.runnerId,
    durationMs: typeof input.durationMs === 'number' && Number.isInteger(input.durationMs)
      && input.durationMs >= 0 && input.durationMs <= INT4_MAX ? input.durationMs : null,
    finishedAt: input.finishedAt,
    retryAt: input.retryAt,
    needsAction: input.needsAction,
    exitCode: Number.isInteger(code) && (code as number) >= INT4_MIN && (code as number) <= INT4_MAX
      ? (code as number)
      : null,
    expectedExitCode: input.expectedExitCode,
    branchSha: storableBranchSha(input.branchSha) ?? null,
    // The same rule an integration check's outputTail is held to: redacted, then cut to its last 16 KB.
    outputTail: typeof input.shellOutput === 'string' ? clipCheckTail(input.shellOutput) : '',
  };
}

/**
 * One row for the round, in the transaction of the completion's first ACK, so a retried completion — which the ACK
 * absorbs before this is reached — writes none, and a rolled-back one leaves none. `turn_id` is unique besides.
 */
export async function recordTaskAcceptanceRound(
  tx: Prisma.TransactionClient,
  input: TaskAcceptanceRoundInput,
): Promise<void> {
  await tx.taskAcceptanceRound.create({ data: taskAcceptanceRoundRow(input), select: { id: true } });
}

/** The rounds of a task's runs `sessionIds`, by run session, newest first within each run. No runs, no rounds. */
export async function readTaskAcceptanceRounds(
  prisma: Pick<PrismaClient, 'taskAcceptanceRound'>,
  ownerId: string,
  taskId: string,
  sessionIds: readonly string[],
): Promise<Map<string, TaskAcceptanceRound[]>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await prisma.taskAcceptanceRound.findMany({
    where: { taskId, ownerId, sessionId: { in: [...sessionIds] } },
    orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      sessionId: true,
      turnId: true,
      runnerId: true,
      endReason: true,
      durationMs: true,
      retryAt: true,
      needsAction: true,
      exitCode: true,
      expectedExitCode: true,
      branchSha: true,
      finishedAt: true,
      outputTail: true,
    },
  });
  const bySession = new Map<string, TaskAcceptanceRound[]>();
  for (const row of rows) {
    const rounds = bySession.get(row.sessionId) ?? [];
    rounds.push({
      id: row.id,
      turnId: row.turnId,
      runnerId: row.runnerId,
      endReason: row.endReason as AcceptanceEndReason | null,
      durationMs: row.durationMs,
      retryAt: row.retryAt?.toISOString() ?? null,
      needsAction: row.needsAction,
      exitCode: row.exitCode,
      expectedExitCode: row.expectedExitCode,
      branchSha: row.branchSha,
      finishedAt: row.finishedAt.toISOString(),
      outputTail: row.outputTail,
    });
    bySession.set(row.sessionId, rounds);
  }
  return bySession;
}
