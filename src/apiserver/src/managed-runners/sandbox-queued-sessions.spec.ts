import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedSandboxState, Prisma } from '@prisma/client';

import { sandboxQueuedSessions } from './sandbox-queue';

type Row = { runsForSessionId: string | null; state: ManagedSandboxState };

/** A managedSandbox that answers findMany as Postgres would for the one query sandboxQueuedSessions makes. */
function db(rows: Row[]): { db: Pick<Prisma.TransactionClient, 'managedSandbox'>; asked: unknown[] } {
  const asked: unknown[] = [];
  const managedSandbox = {
    findMany: async (args: { where: { runsForSessionId: { in: string[] }; state: { notIn: ManagedSandboxState[] } } }) => {
      asked.push(args);
      const { in: ids } = args.where.runsForSessionId;
      const { notIn } = args.where.state;
      return rows.filter((row) => row.runsForSessionId !== null && ids.includes(row.runsForSessionId) && !notIn.includes(row.state));
    },
  };
  return { db: { managedSandbox } as unknown as Pick<Prisma.TransactionClient, 'managedSandbox'>, asked };
}

test('a session is waiting for room only while every sandbox that runs or waits for it is queued', async () => {
  const { db: read } = db([
    { runsForSessionId: 'only-queued', state: 'QUEUED' },
    { runsForSessionId: 'only-queued', state: 'STOPPED' },
    { runsForSessionId: 'two-queued', state: 'QUEUED' },
    { runsForSessionId: 'two-queued', state: 'QUEUED' },
    // One running, or on its way, keeps the strip's spinner, and the row says nothing.
    { runsForSessionId: 'running-and-queued', state: 'RUNNING' },
    { runsForSessionId: 'running-and-queued', state: 'QUEUED' },
    { runsForSessionId: 'starting-and-queued', state: 'PROVISIONING' },
    { runsForSessionId: 'starting-and-queued', state: 'QUEUED' },
    { runsForSessionId: 'at-rest', state: 'CANCELLED' },
    { runsForSessionId: 'at-rest', state: 'PURGED' },
    { runsForSessionId: 'not-asked', state: 'QUEUED' },
  ]);
  const queued = await sandboxQueuedSessions(read, ['only-queued', 'two-queued', 'running-and-queued', 'starting-and-queued', 'at-rest', 'none']);
  assert.deepEqual([...queued].sort(), ['only-queued', 'two-queued']);
});

test('no session asked about reads nothing', async () => {
  const { db: read, asked } = db([{ runsForSessionId: 'a', state: 'QUEUED' }]);
  assert.equal((await sandboxQueuedSessions(read, [])).size, 0);
  assert.equal(asked.length, 0);
});
