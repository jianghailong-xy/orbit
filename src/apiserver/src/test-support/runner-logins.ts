import { createHash } from 'node:crypto';

import type { AgentProvider, RunnerEngineHealth } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';

import { encryptSecret } from '../providers/provider-crypto';

/** The slot a member's login has on a team's runner in these specs: the same on every engine. */
export const slotOf = (userId: string): string => createHash('sha256').update(userId).digest('hex').slice(0, 8);
/** Its folder there, as the runner reports it. */
export const homeOf = (engine: string, userId: string): string => `/srv/.orbit/${engine}/${slotOf(userId)}`;

/** `engine` as a team's runner reports it with these members signed in, each to an account of their own, and Default in or out. */
export const signedInReport = (engine: string, people: readonly string[], defaultAuth: 'yes' | 'no' = 'no'): RunnerEngineHealth => ({
  engine: engine as AgentProvider, installed: true, version: '2.3.0', auth: defaultAuth,
  accounts: [
    { id: 'default', home: `/root/.${engine}`, auth: defaultAuth },
    ...people.map((userId) => ({ id: slotOf(userId), home: homeOf(engine, userId), auth: 'yes' as const })),
  ],
});

/** Whose each of those is (providers/runner-logins.ts). */
export async function signedIn(db: PrismaClient, runnerId: string, accountId: string, engine: string, people: readonly string[]): Promise<void> {
  await db.runnerLogin.createMany({ data: people.map((userId) => ({ runnerId, accountId, engine, slot: slotOf(userId), userId })) });
}

/** A key of the team's for Claude Code, by the name a session is asked for on it with: such a session needs nobody's login. */
export async function teamKey(db: PrismaClient, ownerId: string, slug: string): Promise<string> {
  await db.modelProvider.create({ data: {
    ownerId, slug, label: slug, runtime: 'claude', baseUrl: 'https://api.deepseek.com/anthropic', apiKeyEnc: encryptSecret(`sk-${slug}`),
    models: [{ value: 'deepseek-chat', label: 'DeepSeek' }], defaultModel: 'deepseek-chat',
  } });
  return slug;
}
