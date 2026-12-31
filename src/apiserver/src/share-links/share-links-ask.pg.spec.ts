/**
 * Links to a conversation with the Orbit Assistant (docs/share-links-design.md §11; migration 2543; public-ask.ts), over a
 * real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, through the real controllers' methods:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/share-links/share-links-ask.pg.spec.ts
 *
 *   (1) the owner opens the link once, from whichever account they act in; another account's PUT, GET and DELETE are 404;
 *   (2) a visitor reads the questions, answers and images, and nothing else the conversation holds: not its page, its
 *       cards, its machine checks (question, answer and output), an account link, or why an answer failed;
 *   (3) the images of a shown question are served, any other attachment of the owner's is the one 404;
 *   (4) GET /share-links lists it only when ASK is named;
 *   (5) turned off, it is the one 404; deleted, its links go with it; the constraints refuse two roots and another's Ask.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { SharedController } from '../shared/shared.controller';
import type { PublicAsk } from './public-ask';
import { ShareLinksController } from './share-links.controller';
import { ShareLinksService } from './share-links.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const AT = '2026-12-31T06:00:00.000Z';

test('assistant share links: the questions and answers, and nothing else', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const links = new ShareLinksService(db as never);
  const owners = new ShareLinksController(links, null as never, null as never);
  const opened: unknown[] = [];
  const door = new SharedController(links, null as never, { open: async (where: unknown) => (opened.push(where), null) } as never, null as never, null as never);

  const accountOf = async (name: string) => {
    const id = randomUUID();
    await db.user.create({ data: { id, email: `${name}-${RUN}@orbit-ask.invalid`, name, passwordHash: 'x' } });
    return id;
  };
  const owner = await accountOf('share-ask-owner');
  const stranger = await accountOf('share-ask-stranger');
  const as = (userId: string, ownerId = userId) => ({ ownerId, actorId: userId, email: '', credential: { kind: 'LOGIN' } }) as never;

  const image = randomUUID();
  const other = randomUUID();
  const ask = await db.helpAskConversation.create({
    data: {
      ownerId: owner,
      title: 'Why does it stop?',
      status: 'failed',
      page: { route: '/sessions/secret-route', label: 'SECRET page', errors: [] },
      messages: [
        { role: 'user', text: 'Why does it stop?', at: AT, attachmentIds: [image] },
        {
          role: 'assistant', at: AT, classifiedContext: true,
          text: 'Open [your session](orbit:/sessions/SECRETID) or [your report](orbit:/help/questions/SECRETASK) [1].\n\nSources:\n[1] [Offline](orbit:/help/machines/offline)',
          card: { kind: 'send-feedback', feedbackId: randomUUID(), feedback: 'bug', title: 'SECRET report', report: 'SECRET report' },
        },
        { role: 'user', text: 'Here are the checks SECRET-box collected. What do they show?', at: AT },
        { role: 'assistant', text: 'SECRET finding', at: AT },
        { role: 'user', text: 'And now?', at: AT },
        { role: 'assistant', text: '', at: AT, error: 'SECRET upstream failure' },
      ],
      probes: { create: { ownerId: owner, runnerId: randomUUID(), machine: 'SECRET-box', probes: [], state: 'SENT', result: [{ output: 'SECRET output' }] } },
    },
  });

  let token = '';
  await t.test('(1) the owner opens one link, in any account they act in; another person gets 404', async () => {
    const link = await owners.putAskLink(as(owner, randomUUID()), ask.id, {});
    token = link.token;
    assert.equal(link.kind, 'ASK');
    assert.deepEqual(link.root, { id: ask.id, title: 'Why does it stop?' });
    assert.equal((await owners.putAskLink(as(owner), ask.id, {})).id, link.id, 'one link per conversation');
    const read = await owners.askLink(as(owner), ask.id);
    assert.equal(read.link?.id, link.id);
    assert.deepEqual(read.counts, { messages: 4 });
    await assert.rejects(owners.putAskLink(as(stranger), ask.id, {}), NotFoundException);
    await assert.rejects(owners.askLink(as(stranger), ask.id), NotFoundException);
    await assert.rejects(owners.turnOffAskLink(as(stranger), ask.id), NotFoundException);
    assert.equal(await db.shareLink.count({ where: { helpAskId: ask.id, revokedAt: null } }), 1);
  });

  await t.test('(2) a visitor reads the questions and answers, and nothing else', async () => {
    const page = await door.get(token) as unknown as { kind: string; root: PublicAsk };
    assert.equal(page.kind, 'ASK');
    assert.deepEqual(page.root, {
      title: 'Why does it stop?',
      working: false,
      messages: [
        { role: 'user', text: 'Why does it stop?', at: AT, attachmentIds: [image] },
        { role: 'assistant', text: 'Open your session or your report [1].\n\nSources:\n[1] [Offline](orbit:/help/machines/offline)', at: AT },
        { role: 'user', text: 'And now?', at: AT },
        { role: 'assistant', text: '', at: AT, failed: true },
      ],
    });
    assert.ok(!/SECRET/.test(JSON.stringify(page)), 'nothing the link leaves out reaches a visitor');
    assert.equal((await db.shareLink.findUniqueOrThrow({ where: { token } })).viewCount, 1);
    await door.get(token, undefined, undefined, '1');
    assert.equal((await db.shareLink.findUniqueOrThrow({ where: { token } })).viewCount, 1, 'the page following it is not a view');
    assert.match(await door.card(token), /A conversation shared from Orbit/);
  });

  await t.test('(3) only the images of a shown question are served', async () => {
    await assert.rejects(door.attachment(token, image), NotFoundException); // the stand-in store holds no bytes
    assert.deepEqual(opened, [{ id: image, ownerId: owner }]);
    await assert.rejects(door.attachment(token, other), NotFoundException);
    assert.equal(opened.length, 1, 'any other id is refused before it is read');
    await assert.rejects(door.events(token), NotFoundException);
  });

  await t.test('(4) the list carries it only when ASK is named', async () => {
    assert.deepEqual((await links.list(owner)).links, []);
    assert.deepEqual((await links.list(owner, ['SESSION', 'ASK'])).links.map((link) => link.token), [token]);
    assert.deepEqual((await links.list(stranger, ['ASK'])).links, []);
  });

  await t.test('(5) turned off it is the 404, deleted it is gone, and the constraints hold', async () => {
    await owners.turnOffAskLink(as(owner), ask.id);
    await assert.rejects(door.get(token), NotFoundException);
    const again = await owners.putAskLink(as(owner), ask.id, {});
    assert.notEqual(again.token, token);
    const bad = (data: Record<string, unknown>) =>
      assert.rejects(db.shareLink.create({ data: { token: randomUUID(), include: {}, ...data } as never }));
    await bad({ ownerId: stranger, helpAskId: ask.id });
    const project = await db.project.create({ data: { ownerId: owner, title: 'x' } as never });
    await bad({ ownerId: owner, helpAskId: ask.id, projectId: project.id });
    await db.helpAskConversation.delete({ where: { id: ask.id } });
    assert.equal(await db.shareLink.count({ where: { ownerId: owner } }), 0);
  });
});
