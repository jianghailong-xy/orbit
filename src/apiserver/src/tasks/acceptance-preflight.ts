import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, Matches, MaxLength } from 'class-validator';
import { Logger } from '@nestjs/common';
import { CreatorType, type Prisma } from '@prisma/client';

import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { openingTurnKey } from '../sessions/orbit-authored-turn';
import type { PrismaService } from '../prisma/prisma.service';
import type { SessionsService } from '../sessions/sessions.service';
import { ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX } from '../sessions/watch-turn-key';
import { deliverOwedTaskTurn } from './owed-task-turn';

/**
 * Acceptance tool preflight (runner-go/acceptance_preflight.go).
 *
 * The claim that starts a task run's first turn carries the task's EXECUTABLE acceptance command. Before the engine
 * fetches that turn, the runner looks up the command's plain program names in the same `bash -lc` environment the
 * check runs in, and reports the ones it cannot find here. This module turns that report into a warning:
 *
 *   - a task comment, which is what the task's owner reads on the task;
 *   - a turn to the conversation coordinating the task's project, or — outside a project — to the session that
 *     filed the task, the one that plays the coordinator's part there (task-failure-to-creator.ts);
 *   - a note after the run's opening message, written at delivery like every other control-plane note, so the run
 *     reads it before it does anything.
 *
 * It is a warning and nothing else: no status of the task or the session changes, and the run goes ahead. The parse
 * on the runner is deliberately conservative, and the work may install the tool itself.
 */

/** A missing name as the runner reports it: a plain program name, nothing a shell would expand. */
const PROGRAM_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,99}$/;

const logger = new Logger('AcceptancePreflight');

export class AcceptancePreflightDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  @Matches(PROGRAM_NAME, { each: true })
  missing!: string[];
}

export type AcceptancePreflightOutcome = 'WARNED' | 'ALREADY_WARNED' | 'IGNORED';

/** The claim's field: the command, on the claim that starts a task run's first turn, and on no other. */
export function acceptancePreflightClaimFields(
  task: { acceptanceCommand: string | null; acceptanceExpectedExitCode: number | null } | null | undefined,
  resume: boolean,
): { acceptanceCommand?: string } {
  if (resume || !task?.acceptanceCommand?.trim() || task.acceptanceExpectedExitCode == null) return {};
  return { acceptanceCommand: task.acceptanceCommand };
}

/** The comment's first line, which names the run it is about: what makes a report idempotent per run. */
export function acceptancePreflightMarker(sessionId: string): string {
  return `<!-- orbit:ACCEPTANCE_TOOLS_MISSING session=${sessionId} -->`;
}

function names(missing: readonly string[]): string {
  return missing.map((n) => `\`${n}\``).join(', ');
}

function sentence(missing: readonly string[], runner: string | null): string {
  const where = runner ? `the runner ${runner}` : 'the runner this task is assigned to';
  return `The acceptance command calls ${names(missing)}, which the login shell on ${where} cannot find.`;
}

export function acceptancePreflightComment(sessionId: string, missing: readonly string[], command: string, runner: string | null): string {
  return [
    acceptancePreflightMarker(sessionId),
    '**Acceptance check may not run (recorded by Orbit)**',
    '',
    `${sentence(missing, runner)} The run has started anyway: unless the work installs it, or the command is changed, ` +
      'the check will exit 127 and the task will be marked FAILED.',
    '',
    `Command: \`${command}\``,
  ].join('\n');
}

/** What the run reads after its opening message. */
export function acceptancePreflightRunNote(missing: readonly string[]): string {
  return [
    '<orbit-acceptance-preflight>',
    `${sentence(missing, null)} This is a warning, not a stop: do the work. If the check needs one of these tools, ` +
      'install it as part of the work or say in your reply that the command or the machine has to change; ' +
      'you may not change the acceptance command yourself.',
    '</orbit-acceptance-preflight>',
  ].join('\n');
}

function coordinatorMessage(taskId: string, taskTitle: string, missing: readonly string[], command: string, runner: string | null): string {
  return [
    '<orbit-acceptance-preflight>',
    `Task "${taskTitle}" (${taskId}) has started a run. ${sentence(missing, runner)}`,
    `Command: ${command}`,
    'The run was not stopped. If the tool will not be installed by the work, correct the command or move the task to a ' +
      'machine that has it before the check runs; otherwise it will exit 127 and the task will be marked FAILED.',
    '</orbit-acceptance-preflight>',
  ].join('\n');
}

/**
 * Record one run's report. Idempotent per run: a report the task already has a comment for changes nothing and
 * sends nothing.
 */
export async function recordAcceptancePreflight(
  prisma: PrismaService,
  sessions: Pick<SessionsService, 'createTurn'> | undefined,
  sessionId: string,
  missingInput: readonly string[],
): Promise<{ outcome: AcceptancePreflightOutcome }> {
  const missing = [...new Set(missingInput)];
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      ownerId: true,
      assignedRunner: { select: { name: true } },
      task: {
        select: {
          id: true,
          title: true,
          projectId: true,
          acceptanceCommand: true,
          acceptanceExpectedExitCode: true,
          assigneeId: true,
          creatorType: true,
          creatorId: true,
          creatorSessionId: true,
          project: { select: { coordinatorSessionId: true } },
        },
      },
    },
  });
  const task = session?.task;
  if (!session || !task || !task.acceptanceCommand || task.acceptanceExpectedExitCode == null || missing.length === 0) {
    return { outcome: 'IGNORED' };
  }
  const command = task.acceptanceCommand;
  const runner = session.assignedRunner?.name ?? null;
  const written = await withTransactionRetry(prisma, async (tx) => {
    // The task row's lock serializes two reports of the same run.
    await tx.$queryRaw`SELECT id FROM "task" WHERE id = ${task.id}::uuid FOR UPDATE`;
    const existing = await tx.taskComment.findFirst({
      where: { taskId: task.id, body: { startsWith: acceptancePreflightMarker(sessionId) } },
      select: { id: true },
    });
    if (existing) return false;
    await tx.taskComment.create({
      data: {
        taskId: task.id,
        authorType: task.assigneeId ? CreatorType.AGENT : task.creatorType,
        authorId: task.assigneeId ?? task.creatorId,
        body: acceptancePreflightComment(sessionId, missing, command, runner),
      },
    });
    return true;
  }, loggedRetry(logger, 'tasks.recordAcceptancePreflight'));
  if (!written) return { outcome: 'ALREADY_WARNED' };
  // Post-commit, like every owed turn: the comment is the record, and the turn is one delivery of it.
  const recipient = task.projectId ? task.project?.coordinatorSessionId : task.creatorSessionId;
  if (recipient && recipient !== sessionId && sessions) {
    await deliverOwedTaskTurn(
      prisma,
      sessions,
      session.ownerId,
      recipient,
      `${ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX}${sessionId}`,
      coordinatorMessage(task.id, task.title, missing, command, runner),
    );
  }
  return { outcome: 'WARNED' };
}

/**
 * The note a task run's opening message carries when the runner reported missing tools before delivering it. Read
 * from the comment the report wrote, so it is what the owner reads, and nothing has to be kept anywhere else.
 */
export async function appendAcceptancePreflightNote(
  tx: Prisma.TransactionClient,
  sessionId: string,
  taskId: string | null | undefined,
  clientTurnId: string | null | undefined,
  content: string | undefined,
): Promise<string | undefined> {
  if (!taskId || clientTurnId !== openingTurnKey(sessionId)) return content;
  const comment = await tx.taskComment.findFirst({
    where: { taskId, body: { startsWith: acceptancePreflightMarker(sessionId) } },
    select: { body: true },
  });
  const missing = comment ? missingNamesOf(comment.body) : [];
  if (missing.length === 0) return content;
  return `${content ?? ''}\n\n${acceptancePreflightRunNote(missing)}`;
}

/** The names a preflight comment lists, read back from its sentence. */
export function missingNamesOf(body: string): string[] {
  const line = body.split('\n').find((l) => l.startsWith('The acceptance command calls ')) ?? '';
  const head = line.split(', which the login shell')[0] ?? '';
  return [...head.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((n) => PROGRAM_NAME.test(n));
}
