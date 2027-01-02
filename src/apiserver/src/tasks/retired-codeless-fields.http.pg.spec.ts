/**
 * `codeless` and `codelessReason` are retired from the task doors (docs/project-source-contract.md v1.6).
 *
 * An older MCP server, CLI or script still sends them. Over HTTP, at the owner's doors and at the runner's,
 * a create, a batch create and an update that carry them succeed, whatever they hold; nothing is stored and
 * nothing is answered about them, and the other fields of the same request are written. A runner's create is
 * covered by the card its owner answered, which holds the two fields as the runner asked with them.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/tasks/retired-codeless-fields.http.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { TASK_BATCH_CARD_TOOL, TASK_CREATE_CARD_TOOL } from './verifier-write-authority';

const URL = process.env.COORDINATOR_PG_URL;

test('a task create or update that still sends the codeless fields is accepted, and they are ignored', {
  skip: !URL, timeout: 300_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL! });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  let server: Apiserver | undefined;
  t.after(async () => { await server?.stop(); await db.$disconnect(); await sql.end(); });

  const secret = randomUUID();
  server = await startApiserver(URL!, secret);
  const ownerId = randomUUID();
  const email = `${ownerId}@retired-fields.invalid`;
  await db.user.create({ data: { id: ownerId, email, name: 'owner', passwordHash: 'x' } });
  const login = await new JwtService({ secret }).signAsync({ sub: ownerId, email });
  const runnerToken = `runner-${randomUUID()}`;
  const runner = await db.runner.create({ data: { ownerId, name: 'r', tokenHash: sha256(runnerToken), status: 'ONLINE' } });
  const workspace = await db.workspace.create({ data: { ownerId, runnerId: runner.id, name: 'w', workDir: '/repo', enabled: true } });
  const session = await db.session.create({
    data: { ownerId, creatorId: ownerId, workspaceId: workspace.id, assignedRunnerId: runner.id, title: 's', prompt: 's', provider: 'claude' },
  });

  /** An accepted answer that says nothing of either field. */
  const accepted = (reply: Reply) => {
    assert.ok(reply.status === 200 || reply.status === 201, `${reply.status} ${reply.text}`);
    assert.doesNotMatch(reply.text, /codeless/i);
    return reply.json;
  };
  /** The row, its two retired columns read with SQL: the server's own client does not know them. */
  const row = async (publicId: string) => (await sql.query<{ title: string; codeless: boolean; codeless_reason: string | null }>(
    `SELECT "title", "codeless", "codeless_reason" FROM "task" WHERE "id" = $1::uuid`, [toUuid(publicId)],
  )).rows[0];
  const ignored = (title: string) => ({ title, codeless: false, codeless_reason: null });

  const doors = [
    { who: 'the owner', tasks: '/api/tasks', batch: '/api/tasks/batch-create', bearer: login, headers: {}, card: false },
    {
      who: 'a runner', tasks: '/api/runner/tasks', batch: '/api/runner/tasks/batch-create', bearer: runnerToken,
      headers: { 'x-orbit-workspace-id': uuidToBase62(workspace.id), 'x-orbit-session-id': uuidToBase62(session.id) },
      card: true,
    },
  ];
  // What an older caller sends, and what the old validation refused: neither is read.
  for (const retired of [{ codeless: true, codelessReason: 'it commits nothing' }, { codeless: 'yes', codelessReason: 7 }]) {
    for (const door of doors) {
      await t.test(`${door.who}, sending ${JSON.stringify(retired)}`, async () => {
        const send = async (method: string, path: string, body: unknown) => {
          if (door.card && method === 'POST') {
            await db.approval.create({
              data: {
                sessionId: session.id, input: body as never, status: 'ALLOWED', decidedAt: new Date(), decidedById: ownerId,
                toolName: path === door.batch ? TASK_BATCH_CARD_TOOL : TASK_CREATE_CARD_TOOL,
              },
            });
          }
          return accepted(await call(server!, method, path, door.bearer, body, door.headers as Record<string, string>));
        };
        const standard = { completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0 };

        const made = await send('POST', door.tasks, { title: 'one', ...standard, ...retired });
        assert.deepEqual(await row(made.id), ignored('one'));

        const batch = await send('POST', door.batch, { tasks: [{ title: 'two', ...standard, ...retired }] });
        const [two] = Array.isArray(batch) ? batch : batch.tasks;
        assert.deepEqual(await row(two.id), ignored('two'));

        await send('PATCH', `${door.tasks}/${made.id}`, { title: 'renamed', ...retired });
        assert.deepEqual(await row(made.id), ignored('renamed'), 'the fields beside them are written');

        await send('PATCH', `${door.tasks}/${made.id}`, retired);
        assert.deepEqual(await row(made.id), ignored('renamed'), 'an update of nothing else changes nothing');
      });
    }
  }
});
