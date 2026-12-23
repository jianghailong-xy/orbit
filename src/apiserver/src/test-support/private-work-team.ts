import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { HttpException } from '@nestjs/common';
import type { AccountRole, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';

/** In the title of everything O makes. */
export const WORD = 'quagga';

/** What a refused call answers with: its body, or the message of an error that has none. */
export const refusalOf = async (doing: Promise<unknown>): Promise<unknown> => {
  const error = await doing.then(() => assert.fail('it was not refused'), (reason: unknown) => reason as HttpException);
  return typeof error.getResponse === 'function' ? error.getResponse() : error.message;
};

/** A runner of the team's that answers, and a workspace on it. */
async function teamMachine(db: PrismaClient, ownerId: string): Promise<{ runnerId: string; workspaceId: string }> {
  const now = new Date();
  const { id: runnerId } = await db.runner.create({ data: {
    id: randomUUID(), ownerId, name: 'x', tokenHash: randomUUID(), status: 'ONLINE', lastHeartbeatAt: now, heartbeatLeaseOwner: randomUUID(),
    capabilities: ['integration-job/v1'], capabilitiesReportedAt: now,
  } });
  const { id: workspaceId } = await db.workspace.create({ data: { id: randomUUID(), ownerId, runnerId, name: 'Workspace', enabled: true, workDir: '/x' } });
  await reconcileMachineFromWorkspace(db, workspaceId);
  return { runnerId, workspaceId };
}

/**
 * A team of O and M, two members, for the pg specs that ask the services themselves about one member's private work
 * (docs/team-design.md §7.1): O's sessions, tasks, projects and schedules are private and have one word in their titles,
 * M's are the team's. A read is asked twice, with O's work private and with it shared, so that a rule that hides nothing,
 * and one that hides too much, are both seen.
 */
export async function privateWorkTeam(t: TestContext, url: string | undefined) {
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const user = async (id: string = randomUUID()): Promise<string> =>
    (await db.user.create({ data: { id, email: `${id}@private-work.invalid`, name: id.slice(0, 4), passwordHash: 'x' } })).id;
  const [o, m] = [await user(), await user()];
  const ownerId = randomUUID();
  await db.account.create({ data: {
    id: ownerId, kind: 'TEAM', name: 'Team', slug: `private-${ownerId.slice(0, 8)}`, plan: 'TEAM',
    members: { create: [o, m].map((userId) => ({ userId, role: 'MEMBER' as const })) },
  } });
  const { runnerId, workspaceId } = await teamMachine(db, ownerId);
  /** One more member, for the specs of who may decide. */
  const member = async (role: AccountRole): Promise<string> => {
    const userId = await user();
    await db.accountMember.create({ data: { accountId: ownerId, userId, role } });
    return userId;
  };

  /** What a row of a member's says of itself. */
  const by = (person: string, what: string) =>
    ({ id: randomUUID(), ownerId, title: person === o ? `${WORD} ${what}` : what, requestedById: person, visibility: person === o ? 'PRIVATE' as const : 'TEAM' as const });
  const session = async (person: string, what: string, data: object = {}): Promise<string> =>
    (await db.session.create({ data: { ...by(person, what), prompt: 'x', creatorId: person, workspaceId, assignedRunnerId: runnerId, ...data } })).id;
  const task = async (person: string, what: string, data: object = {}): Promise<string> =>
    (await db.task.create({ data: { ...by(person, what), creatorType: 'USER', creatorId: person, completionCriterion: 'EVIDENCE_JUDGMENT', ...data } })).id;
  const project = async (person: string, what: string, data: object = {}): Promise<string> =>
    (await db.project.create({ data: { ...by(person, what), ...data } })).id;

  const share = async (visibility: 'TEAM' | 'PRIVATE'): Promise<void> => {
    for (const table of ['session', 'task', 'project', 'schedule']) {
      await sql.query(`UPDATE "${table}" SET visibility = $1 WHERE owner_id = $2 AND requested_by_id = $3`, [visibility, ownerId, o]);
    }
  };
  /** The same asked twice: with O's work private, and with it shared. */
  const askedTwice = async <T>(ask: () => Promise<T>): Promise<[hidden: T, shared: T]> => {
    const hidden = await ask();
    await share('TEAM');
    const shared = await ask();
    await share('PRIVATE');
    return [hidden, shared];
  };
  /** Asked twice, it says the word the second time only. Returns what it said the first. */
  const saidTwice = async (what: string, say: () => Promise<unknown>): Promise<string> => {
    const [hidden, shared] = (await askedTwice(say)).map((said) => JSON.stringify(said));
    assert.deepEqual([hidden.includes(WORD), shared.includes(WORD)], [false, true], `${what}: ${hidden}\n${shared}`);
    return hidden;
  };

  return { db, prisma: db as unknown as PrismaService, sql, o, m, ownerId, asM: { ownerId, people: [m] }, user, member, runnerId, workspaceId, by, session, task, project, share, askedTwice, saidTwice };
}
