import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { HelpAsk } from './help-ask';

const URL = process.env.COORDINATOR_PG_URL;

test('help-ask reports redact paths and directory names from every active workspace attachment', { skip: !URL }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5000 });
  await sql.connect();
  t.after(() => sql.end());
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL);
  t.after(() => db.$disconnect());

  const ownerId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@help-machine-redaction.invalid`, name: 'Owner' } });
  const workspace = await db.workspace.create({ data: { ownerId, name: 'Private project' } });
  const paths = ['/first/private-source', '/second/manual-build'];
  for (const [position, workDir] of paths.entries()) {
    const runner = await db.runner.create({ data: { ownerId, name: `Runner ${position}`, tokenHash: randomUUID() } });
    await db.workspaceMachine.create({
      data: { ownerId, workspaceId: workspace.id, runnerId: runner.id, workDir, position, schedulingMode: position === 0 ? 'AUTO' : 'MANUAL' },
    });
  }
  const ask = await db.helpAskConversation.create({ data: { ownerId, title: 'Question', status: 'answered' } });
  const help = new HelpAsk(db as unknown as PrismaService, {} as never, {} as never);
  const { report } = await help.stuck(ownerId, ask.id);
  assert.deepEqual(new Set(report.privateNames), new Set(['Private project', ...paths, 'private-source', 'manual-build']));
});
