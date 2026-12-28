import { AGY_REFUSAL_NOTICE_KINDS, RunEventType, type AgyRefusalNotice, type NormalizedRunEvent } from '@orbit/shared';
import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { announceSystemLine, writeSystemLine } from './session-system-line';

/**
 * Telling the owner, on the session that created another, that a checkout's `.agents` configuration stopped it
 * (docs/antigravity-runtime-contract.md §3.7).
 *
 * The decision belongs to the owner, and the created session is often one they never open: its failure raises no
 * alert, because its creator is expected to read it. So one system line is written into the session that created it
 * (`Session.parentSessionId`), and its row moves up the owner's list:
 *   - the guard refused it: the runner marks that error event ({@link refusedAgyConfigOf},
 *     runner-go antigravity_refusal_notice.go);
 *   - it holds a message behind a hooks trust card (agy-hook-trust.ts), which the parent then shows as well
 *     (SessionsService.listApprovals).
 *
 * A SubAgent needs none of this: it runs under its parent, and its runner writes the line there directly.
 */

const logger = new Logger('AgyRefusalNotice');

/** The `.agents` entry a batch's error event says the guard refused, or null. */
export function refusedAgyConfigOf(events: readonly NormalizedRunEvent[]): { path: string; defines: string } | null {
  for (const event of events) {
    if (event.type !== RunEventType.ERROR) continue;
    const refused = (event.payload as { agyConfigRefused?: { path?: unknown; defines?: unknown } } | null)?.agyConfigRefused;
    if (typeof refused?.path === 'string' && typeof refused.defines === 'string') {
      return { path: refused.path.slice(0, 4096), defines: refused.defines.slice(0, 200) };
    }
  }
  return null;
}

/** The guard refused `sessionId`: one line per file on the session that created it, however often it is sent to. */
export function tellParentOfAgyRefusal(
  prisma: PrismaService, realtime: RealtimeService, sessionId: string, refused: { path: string; defines: string },
): Promise<void> {
  return tellParent(prisma, realtime, sessionId, AGY_REFUSAL_NOTICE_KINDS.refused, refused.path, (title) =>
    `“${title}”, a session this one created, failed: Antigravity refuses to run while ${refused.path} defines ${refused.defines} `
    + 'that run outside Orbit’s permission checks. Remove it, or open that session and switch it to Bypass, then send its message again.');
}

/** `sessionId` holds a message behind the trust card `approvalId`, which its parent shows too. */
export function tellParentOfAgyTrustCard(
  prisma: PrismaService, realtime: RealtimeService, sessionId: string, approvalId: string, path: string,
): Promise<void> {
  return tellParent(prisma, realtime, sessionId, AGY_REFUSAL_NOTICE_KINDS.waiting, approvalId, (title) =>
    `“${title}”, a session this one created, is waiting for you: Antigravity starts there once you decide about ${path}, `
    + 'whose hooks run before its tool calls. Answer its card here or in that session.');
}

/** Best effort: the caller's own work has committed, and a line that cannot be written fails nothing of it. */
async function tellParent(
  prisma: PrismaService,
  realtime: RealtimeService,
  sessionId: string,
  noticeKind: AgyRefusalNotice['noticeKind'],
  about: string,
  words: (title: string) => string,
): Promise<void> {
  try {
    const child = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { title: true, parentSessionId: true },
    });
    const parentId = child?.parentSessionId;
    if (!parentId) return;
    // What the line is about, hashed: a path is too long for the turn's unique index.
    const noticeKey = `${noticeKind}:${createHash('sha256').update(`${sessionId}:${about}`).digest('hex')}`;
    const payload: AgyRefusalNotice = {
      noticeKind, noticeKey, notice: words(child.title?.trim() || 'Untitled session'), childSessionId: sessionId,
    };
    const written = await withTransactionRetry(prisma, async (tx) => {
      const line = await writeSystemLine(tx, parentId, noticeKey, payload, async () =>
        (await tx.runEvent.findFirst({
          where: { sessionId: parentId, type: RunEventType.SYSTEM, payload: { path: ['noticeKey'], equals: noticeKey } },
          select: { seq: true },
        })) !== null);
      // Something for the owner arrived on this row (session-listed-at.ts), as when a card is raised on it.
      if (line) await tx.session.update({ where: { id: parentId }, data: { listedAt: new Date() }, select: { id: true } });
      return line;
    }, loggedRetry(logger, 'agyRefusalNotice.tellParent'));
    announceSystemLine(realtime, written);
    if (written) realtime.publishSessionUpdated(parentId);
  } catch (error) {
    logger.warn(`session ${sessionId}: its creator could not be told that .agents config stopped it: ${(error as Error).message}`);
  }
}
