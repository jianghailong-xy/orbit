import { AgentProvider, isEngineCompatible } from '@orbit/shared';
import type { ModelProvider, Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { keyCredential, keyHasNoModelFor } from './custom-provider';
import { engineTableOptions } from './key-gateway';
import { ownsModel } from './preset-overlay';
import { codexPoolModelRefusal } from './codex-pool-models';
import { loginCanRun } from './pool-login-select';
import { isPoolCandidate } from './pool-admission';
import { keyCanRun } from './pool-key-select';
import { LANDING_PROVIDER_SLUG } from './provider-slug';
import { sharedPoolKeyCandidates } from './shared-pool';

/**
 * The team's own key or pool that can run `engine` on the Team Cloud Machine (docs/team-design.md §6.1, §6.2).
 *
 * The Team Cloud Machine uses only the team's keys (and team pools), never a member's sign-in. A session created
 * for an engine when the team has no key for it waits with `NO_TEAM_KEY`, and once an admin adds an enabled team
 * key (or team pool credential) for that engine, dispatch resolves it here and starts the session automatically
 * without the member having to send it again.
 */
export type TeamCloudCredential =
  | { kind: 'key'; row: ModelProvider; slug: string }
  | { kind: 'pool'; slug: string; engine: AgentProvider };

export async function teamCloudCredentialForEngine(
  db: Prisma.TransactionClient | PrismaService,
  ownerId: string,
  engine: AgentProvider,
  model?: string | null,
  personId?: string | null,
  now = new Date(),
): Promise<TeamCloudCredential | null> {
  if (typeof db.modelProvider?.findMany === 'function') {
    const keys = await db.modelProvider.findMany({
      where: { ownerId, enabled: true, slug: { not: LANDING_PROVIDER_SLUG } },
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const compatible = keys.filter(
      (row) => !keyHasNoModelFor(engine, row) && isEngineCompatible(engine, keyCredential(row), engineTableOptions(row.baseUrl)),
    );
    const requestedModel = model?.trim();
    const chosen = (requestedModel
      && compatible.find((row) => ownsModel(row, requestedModel) || (!row.followsPreset && row.defaultModel?.trim() === requestedModel)))
      ?? compatible[0];
    if (chosen) return { kind: 'key', row: chosen, slug: chosen.slug };
  }
  if ((engine === AgentProvider.CLAUDE || engine === AgentProvider.CODEX) && typeof db.providerPool?.findMany === 'function') {
    const pools = await db.providerPool.findMany({
      where: { ownerId, engine },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        slug: true,
        engine: true,
        members: {
          select: {
            pausedUntil: true,
            provider: {
              select: {
                enabled: true, ownerId: true, runtime: true, baseUrl: true, apiKeyEnc: true, presetSlug: true,
              },
            },
          },
        },
      },
    });
    const spender = personId ?? ownerId;
    for (const pool of pools) {
      if (engine === AgentProvider.CLAUDE) {
        const runnable = pool.members.some(
          (m) => (!m.pausedUntil || m.pausedUntil <= now) && isPoolCandidate(m.provider),
        );
        if (runnable) return { kind: 'pool', slug: pool.slug, engine };
      } else {
        if (model && await codexPoolModelRefusal(db, ownerId, pool.slug, model)) continue;
        const logins = typeof db.poolCodexLogin?.findMany === 'function'
          ? await db.poolCodexLogin.findMany({
              where: { poolId: pool.id },
              select: {
                accountId: true, email: true, state: true, spentUntil: true, throttledUntil: true, pausedUntil: true,
                usage: true, plan: true, models: true, modelsPlan: true,
              },
            })
          : [];
        if (logins.some((login) => loginCanRun({ ...login, usage: login.usage as never }, now, model ?? null))) {
          return { kind: 'pool', slug: pool.slug, engine };
        }
        const poolKeys = await sharedPoolKeyCandidates(db, pool.id, now);
        if (poolKeys.some((key) => keyCanRun(key, spender, now))) {
          return { kind: 'pool', slug: pool.slug, engine };
        }
      }
    }
  }
  return null;
}

/**
 * Wake a team's shared Team Cloud Machine when a team key or team pool becomes usable, so any session waiting
 * there for a team key is claimed right away without waiting for the next heartbeat or a re-send.
 */
export async function wakeTeamCloudMachine(
  prisma: Pick<PrismaService, 'managedRunner'>,
  realtime: Pick<RealtimeService, 'notifyRunnerWake'> | undefined,
  ownerId: string | null | undefined,
): Promise<void> {
  if (!ownerId || !realtime || typeof prisma.managedRunner?.findFirst !== 'function') return;
  const teamMachine = await prisma.managedRunner.findFirst({
    where: { ownerId, teamShared: true, desiredState: { not: 'DELETED' } },
    select: { runnerId: true },
  });
  if (teamMachine) realtime.notifyRunnerWake(teamMachine.runnerId);
}
