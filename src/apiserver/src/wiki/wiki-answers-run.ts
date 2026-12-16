import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { WIKI_MAINTAIN_JOB, wikiMaintenanceSettings, wikiSpaceSettings } from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { wikiQuestionAnswered } from './wiki-owner-queue';

const logger = new Logger('WikiAnswersRun');

/**
 * The run an owner's answer makes (contract `reviewModes.challenge.question.resume`): in a space whose runs take challenges up, a
 * `maintain` job whose input says `answers`, which reads the repository and continues the investigations whose questions were
 * answered — at once, not at the next scheduled run. Like a backfill's its run has no `due`, so neither the day's limit nor the
 * catch-up streak counts it, and it moves no cursor. One run of a space at a time, under the space's lock as every run is made:
 * while another has not ended the answer waits for it — its triage takes answered challenges first — and its end asks again
 * (`ending`, which counts only the answers given since that run's latest attempt started, so that a run that could not settle
 * an answer does not make itself again). Never throws: what it could not make, the next run takes up.
 */
export async function continueWikiAnswers(
  prisma: PrismaService,
  ownerId: string,
  spaceId: string,
  ending?: { jobId: string; since: Date | null },
): Promise<{ jobId: string; runId: string } | null> {
  try {
    const space = await prisma.wikiSpace.findFirst({ where: { id: spaceId, ownerId, deletedAt: null }, select: { settings: true } });
    if (!space) return null;
    const maintenance = wikiMaintenanceSettings((space.settings as Record<string, unknown> | null)?.maintenance);
    if (wikiSpaceSettings(space.settings).reviewMode !== 'automatic' || !maintenance.enabled || !maintenance.workspaceId) return null;
    const replied = await prisma.wikiChangesetOp.findMany({
      where: {
        ownerId, op: 'challenge', decision: 'pending', changeset: { spaceId }, entry: { status: 'active' },
        payload: { path: ['question', 'reply'], not: Prisma.AnyNull },
      },
      select: { payload: true, entry: { select: { currentRevision: true } } },
    });
    const since = ending?.since?.getTime() ?? null;
    const waiting = replied.filter((row) => wikiQuestionAnswered(row.payload, row.entry!.currentRevision) && (since === null
      || Date.parse(String((row.payload as { question?: { reply?: { at?: unknown } } }).question?.reply?.at)) >= since));
    if (waiting.length === 0) return null;
    const made = await withTransactionRetry(
      prisma,
      async (tx) => {
        const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "wiki_space"
           WHERE "id" = ${spaceId}::uuid AND "owner_id" = ${ownerId}::uuid AND "deleted_at" IS NULL FOR NO KEY UPDATE`;
        if (!locked) return null;
        const unfinished = await tx.wikiJob.findFirst({
          where: {
            ownerId, spaceId, kind: WIKI_MAINTAIN_JOB.kind, state: { in: ['queued', 'running', 'waiting'] },
            ...(ending ? { id: { not: ending.jobId } } : {}),
          },
          select: { id: true },
        });
        if (unfinished) return null;
        const runId = randomUUID();
        const jobId = randomUUID();
        await tx.wikiMaintenanceRun.create({
          data: { id: runId, spaceId, ownerId, jobId, due: null, backlog: 0, pendingSessions: 0, localEndpoint: false },
          select: { id: true },
        });
        await tx.wikiJob.create({
          data: { id: jobId, ownerId, spaceId, kind: 'maintain', input: { runId, answers: true }, priority: WIKI_MAINTAIN_JOB.priority, state: 'queued' },
          select: { id: true },
        });
        return { jobId, runId };
      },
      loggedRetry(logger, 'wiki.answersRun'),
    );
    if (made) logger.log(`space ${spaceId}: ${waiting.length} answered question(s) made maintenance job ${made.jobId}`);
    return made;
  } catch (error) {
    logger.warn(`space ${spaceId}: an answered question could not make a run: ${(error as Error)?.message ?? String(error)}`);
    return null;
  }
}
