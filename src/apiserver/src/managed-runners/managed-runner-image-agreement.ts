import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { APISERVER_PROCESS_LOCK_PREFIX } from '../realtime/control-plane-leader';
import { HELD_ADVISORY_LOCKS_CTE } from '../runners/runner-presence';

/**
 * Whether every live apiserver process pins the runner image the caller does
 * (docs/managed-runner-image-skew-plan.md, S2): its pin (`runnerImagePin`, apiserver-runner-image.ts), which names
 * `runner.stableImage` beside `runner.image` where a stable release is pinned, so that processes agree only on both.
 *
 * Liveness is the advisory lock a process holds while connected and nothing else: no row-age filter, so a quiet row
 * whose process still holds its lock counts, and a fresh row whose process has let its lock go does not. The caller
 * is not excluded: its own row carries its own pin. A pin of NULL (a release before the field), `off` and `none` all
 * differ from a Kubernetes image, so a process with any of them disagrees.
 */
export async function runnerImageAgreement(
  prisma: Pick<PrismaService, '$queryRaw'>,
  image: string,
): Promise<{ agreed: boolean; others: Array<{ id: string; image: string | null }> }> {
  const rows = await prisma.$queryRaw<Array<{ id: string; image: string | null }>>(Prisma.sql`
    WITH ${HELD_ADVISORY_LOCKS_CTE}
    SELECT p."id", p."runner_image" AS "image"
      FROM "apiserver_process" p
     WHERE EXISTS (
             SELECT 1 FROM held
              WHERE held."key" = hashtextextended(${APISERVER_PROCESS_LOCK_PREFIX}::text || p."id"::text, 0)
           )
       AND p."runner_image" IS DISTINCT FROM ${image}
     ORDER BY p."id"
  `);
  return { agreed: rows.length === 0, others: rows.map((row) => ({ id: row.id, image: row.image })) };
}
