/**
 * A team owns rows and no user has its id (docs/team-design.md §3.1), so what reads an owner's `user` row beside a row it
 * owns must answer without one. Each such read is asked here about the same rows, held once by a person's account and once
 * by a team's, and has to answer both alike.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/users/owner-without-user.pg.spec.ts
 *
 * Not destructive: every row belongs to a user or a team this run creates.
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { Condition } from '@prisma/client';
import { Client } from 'pg';

import { TEAM_DRIVE_BYTES_PER_SEAT } from '../accounts/allowances';
import { sha256 } from '../common/crypto.util';
import { ConditionsService } from '../conditions/conditions.service';
import { recordManagedDemand, sleepingRunnersWithDemand } from '../managed-runners/managed-runner-work';
import { readCapacityGauges } from '../metrics/capacity-metrics';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { admitLinkCallConnections } from '../runner-api/link-events';
import { readLinkBeat } from '../runner-api/link-heartbeat';
import { runnerLinkCredential, signRunnerLinkToken, type RunnerLinkConfig } from '../runner-api/runner-link-token';
import { workspaceWriteCardInput } from '../runner-api/runner-workspace-approval';
import { SessionGuestsService } from '../session-guests/session-guests.service';

const URL = process.env.COORDINATOR_PG_URL;

test("what reads an owner's user answers for a team, which has none", { skip: !URL, concurrency: 1, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const prisma = db as unknown as PrismaService;

  const user = (name: string) => db.user.create({ data: { email: `${randomUUID()}@owner-without-user.test`, name, passwordHash: 'x' } });
  const [person, guest] = [await user('Ada'), await user('Guest')];
  const team = await db.account.create({ data: { id: randomUUID(), kind: 'TEAM', name: 'The team', slug: randomUUID(), plan: 'TEAM' } });

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const link = { signingKey: privateKey, publicKey, keyId: 'spec', linkUrl: 'wss://link.invalid', gatewayToken: 'spec' } satisfies RunnerLinkConfig;
  const conditions = new ConditionsService(prisma, undefined, undefined, { enabled: true, problem: null });
  const guests = new SessionGuestsService(prisma, { guestQueuedMessages: async () => [], getSharedTranscript: async () => ({}) } as never, {} as never);
  const driveAtQuota = async () => (await readCapacityGauges(db, { pools: null, sandboxes: false, accountQuotaBytes: 1_000 })).drive.accountsAt100;

  // The team has no seats set and no member, so it has the one seat every team has at least.
  for (const { who, ownerId, name, quota } of [
    { who: 'a person', ownerId: person.id, name: 'Ada', quota: 1_000 },
    { who: 'a team', ownerId: team.id, name: 'The team', quota: TEAM_DRIVE_BYTES_PER_SEAT },
  ]) {
    const machine = (label: string, more = {}) => db.runner.create({ data: { ownerId, name: label, tokenHash: sha256(randomUUID()), ...more } });
    const runner = await machine('linked');
    // An Orbit Cloud machine that sleeps, with work waiting: its models are to be read again.
    const cloud = await machine('cloud', { modelCatalogRefreshAt: new Date() });
    await db.managedRunner.create({
      data: {
        ownerId, runnerId: cloud.id, clusterKey: 'owner-without-user', namespace: 'orbit', pvcName: `mr-data-${cloud.id}`,
        desiredState: 'SLEEPING', managementState: 'SLEEPING',
      },
    });
    const workspace = await db.workspace.create({ data: { ownerId, runnerId: cloud.id, name: 'Project' } });
    await db.workspaceMachine.create({ data: { workspaceId: workspace.id, runnerId: cloud.id, ownerId, position: 0, workDir: '/project' } });
    const session = await db.session.create({ data: { ownerId, creatorId: person.id, workspaceId: workspace.id, title: 'Shared', prompt: 'x' } });
    await db.sessionGuest.create({ data: { sessionId: session.id, ownerId, userId: guest.id } });
    // One byte short of its quota it is not counted.
    await db.driveUsage.create({ data: { ownerId, driveBytes: quota - 1 } });
    const atQuota = await driveAtQuota();
    await db.driveUsage.update({ where: { ownerId }, data: { driveBytes: quota } });

    const credential = runnerLinkCredential(runner.tokenHash);
    // Main commit 7708b7223f removed escalation when a project has no coordinator.
    const reads: Array<[string, () => Promise<unknown>, unknown]> = [
      ['a link call of its machine is admitted', async () => {
        const { token } = signRunnerLinkToken(link, { runnerId: runner.id, ownerId, cellId: 'cell-1', leaseOwner: randomUUID(), credential }, new Date());
        return (await admitLinkCallConnections(db, publicKey, [{ linkToken: token, headers: {} }], new Date())).map((admitted) => admitted !== null);
      }, [true]],
      ["its machine's beat is written", async () => (await readLinkBeat(prisma, {
        runnerId: runner.id, ownerId, credential, processId: randomUUID(), gatewayId: 'spec', namedSessionIds: [], supervisedSessionIds: [], planUsageDigest: null,
      }))?.beaten, true],
      ['its sleeping machine is found for the work waiting on it', async () => (await sleepingRunnersWithDemand(prisma, 1_000)).includes(cloud.id), true],
      ['and is asked to wake', async () => (await recordManagedDemand(prisma, cloud.id, new Date()))?.desiredState, 'RUNNING'],
      ['a condition on that machine knows it is coming back', () => conditions['runnerAsleep'](db, { workspaceId: workspace.id } as Condition), true],
      ['its Drive counts against its quota', async () => (await driveAtQuota()) - atQuota, 1],
      ["a card for a change to its agent's settings is filed", async () =>
        (await workspaceWriteCardInput(prisma, { ownerId, runnerId: cloud.id, sessionId: session.id }, 'orbit_agent_update', workspace.id, { systemPrompt: 'x' })).name, 'Project'],
      ['a guest of its session reads who shared it', async () => (await guests.get(guest.id, session.id, {})).ownerName, name],
    ];
    for (const [read, answer, expected] of reads) {
      await t.test(`${who}: ${read}`, async () => assert.deepEqual(await answer(), expected));
    }
  }
});
