import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { HttpException } from '@nestjs/common';
import type { HelpAskStuckBody } from '@orbit/shared';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { HelpAsk, HELP_ASK_PER_HOUR } from './help-ask';
import { HelpLibrary } from './help-library';
import { HelpAskController } from './help-ask.controller';

test('Ask admission and measurements on migrated PostgreSQL (PGlite)', async (t) => {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  t.after(async () => { await server.stop(); await db.close(); });
  await db.exec('CREATE TABLE "user" (id uuid PRIMARY KEY, name text); CREATE TABLE task (id uuid PRIMARY KEY);');
  for (const name of ['1668_help_ask_conversation', '2328_help_ask_origin', '2328_help_ask_origin', '2482_help_ask_draft']) {
    await db.exec(readFileSync(resolve(__dirname, '../../prisma/migrations', name, 'migration.sql'), 'utf8'));
  }
  const owner = randomUUID();
  const other = randomUUID();
  await db.query('INSERT INTO "user" (id) VALUES ($1), ($2)', [owner, other]);
  await server.start();
  const prisma = prismaClientFor(`postgresql://postgres@${server.getServerConn()}/postgres`);
  const oldKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'unused';
  const ask = new HelpAsk(prisma as PrismaService, null!, HelpLibrary.load());
  const controller = new HelpAskController(ask, null!, null!, null!, null!);
  let answers = 0;
  // Stop at the boundary to account reads and the paid model call.
  Object.assign(ask, { answerLater: () => { answers++; } });
  const body = {
    content: 'Why is the machine offline?', surface: 'drawer',
    page: { route: '/settings/machines/m123', label: 'Machine', errors: ['runner.offline'] },
  };
  try {
    const { id } = await ask.create(owner, body);
    const row = () => prisma.helpAskConversation.findUniqueOrThrow({ where: { id } });
    await t.test('stores surface, object and failure, and counts each Still stuck choice only for its owner', async () => {
      const before = await row();
      assert.deepEqual(before.origin, { surface: 'drawer', objectKind: 'machine', objectId: 'm123', failureKind: 'runner.offline' });
      assert.equal(before.stuckRetry + before.stuckGithub + before.stuckAdmin, 0);
      await assert.rejects(ask.recordStuck(other, id, 'retry'), { status: 404 });
      const user = { ownerId: owner, actorId: owner } as Parameters<typeof controller.recordStuck>[0];
      await controller.recordStuck(user, id, { choice: 'retry' });
      await controller.recordStuck(user, id, { choice: 'retry' });
      assert.throws(() => controller.recordStuck(user, id, { choice: 'github' } as unknown as HelpAskStuckBody), { status: 400 });
      assert.throws(() => controller.recordStuck(user, id, { choice: 'admin' } as unknown as HelpAskStuckBody), { status: 400 });
      // Simulate a repeat hand-off, so there is no task to create.
      await prisma.$executeRaw`UPDATE help_ask_conversation SET sent_to_admin_at = now() WHERE id = ${id}::uuid`;
      await ask.askAdmin(owner, id);
      const after = await row();
      assert.deepEqual([after.stuckRetry, after.stuckGithub, after.stuckAdmin], [2, 0, 1]);
      assert.deepEqual(after.updatedAt, before.updatedAt);
    });

    await t.test('one hourly account limit for starts and follow-ups, 429 before writes or answers, then recovery', async (t) => {
      const message = { role: 'user', text: 'Help', at: new Date().toISOString() };
      await prisma.helpAskConversation.createMany({
        data: Array.from({ length: HELP_ASK_PER_HOUR - 2 }, () => ({
          ownerId: owner, title: 'Test', messages: [message, { ...message, role: 'assistant' }], status: 'answered',
        })),
      });
      await prisma.helpAskConversation.update({ where: { id }, data: { status: 'answered' } });
      await ask.followUp(owner, id, { content: 'What next?' });
      const before = await row();
      const limited = (e: unknown) => e instanceof HttpException && e.getStatus() === 429
        && /30 questions per account per hour/.test(e.message);
      await t.test('Why? answers a classified cause from the member article at the hourly limit with zero model calls', async () => {
        delete process.env.DEEPSEEK_API_KEY;
        const failure = { objectKind: 'machine', objectId: 'm123', failureKind: 'runner.offline' };
        const fixed = await ask.create(owner, { surface: 'failure-card', failure, page: { errors: ['raw'] } });
        const conversation = await ask.get(owner, fixed.id);
        assert.deepEqual(conversation.failure, failure);
        assert.equal(conversation.status, 'answered');
        assert.match(conversation.messages[1].text, /three missed beats/);
        assert.match(conversation.messages[1].text, /orbit:\/help\/machines-and-engines\/machine-offline/);
        assert.equal(answers, 2);
        process.env.DEEPSEEK_API_KEY = 'unused';
      });
      await assert.rejects(ask.create(owner, body), limited);
      await assert.rejects(ask.followUp(owner, id, body), limited);
      assert.deepEqual(await row(), before);
      assert.equal(await prisma.helpAskConversation.count({ where: { ownerId: owner } }), HELP_ASK_PER_HOUR);
      assert.equal(answers, 2);
      const detached = await ask.create(other, { content: 'Help', surface: 'drawer', page: null });
      assert.deepEqual((await prisma.helpAskConversation.findUniqueOrThrow({ where: detached })).origin,
        { surface: 'drawer', objectKind: null, objectId: null, failureKind: null });
      await prisma.$executeRaw`UPDATE help_ask_conversation SET messages = jsonb_set(messages, '{0,at}', '"2000-01-01T00:00:00.000Z"') WHERE id = ${id}::uuid`;
      await ask.create(owner, body);
      assert.equal(answers, 4);
    });
  } finally {
    if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = oldKey;
    await prisma.$disconnect();
  }
});
