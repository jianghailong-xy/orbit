import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ERROR_ARTICLE, RunFailureKind } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import { HelpAsk } from './help-ask';
import { fixedFailureAnswer } from './help-failure-answer';
import { HelpLibrary } from './help-library';

const library = HelpLibrary.load();

test('each card classification and run kind quotes its own marked paragraph in a member article', () => {
  const kinds = [...Object.keys(ERROR_ARTICLE) as Array<keyof typeof ERROR_ARTICLE>, ...Object.values(RunFailureKind)];
  for (const kind of kinds) {
    const answer = fixedFailureAnswer(library, kind);
    const slug = answer.split('Sources:')[1].match(/orbit:\/help\/[^/]+\/([a-z-]+)\)/)?.[1];
    assert.ok(slug, kind);
    assert.ok(library.article(slug, false)?.body.includes(`<!-- why: ${kind} -->\n${answer.split(' [1]')[0]}`), kind);
  }
});

test('the first explanation uses the stored session kind; only the follow-up reaches DeepSeek, without upstream errors', async (t) => {
  const upstream = 'PRIVATE provider diagnostic';
  const session = { id: 'session', error: upstream, failureSaid: upstream, failureKind: 'CAPACITY',
    failureScope: 'model', retryAt: new Date(), createdAt: new Date() };
  const failure = { objectKind: 'session', objectId: '23', failureKind: null, said: upstream };
  const rows: Record<string, any>[] = [];
  const db = {
    session: { findFirst: async ({ where }: { where: { ownerId: string } }) => {
      assert.equal(where.ownerId, 'owner');
      return session;
    }, findMany: async () => [session] },
    task: { findMany: async () => [] },
    runner: { findMany: async () => [{ name: 'box', ownerId: 'owner', logins: [], engines: [], planUsage: { antigravity: {
      accounts: { default: { readError: { message: upstream }, primary: { utilization: 77 } } },
    } } }] },
    user: { findUnique: async () => ({ role: 'MEMBER' }) },
    account: { findUnique: async () => ({ kind: 'PERSONAL', name: 'owner' }) },
    workspace: { findMany: async () => [] },
    modelProvider: { findFirst: async () => null },
    providerPool: { findFirst: async () => null },
    helpAskConversation: {
      create: async ({ data }: { data: object }) => {
        rows.push({ ...data, id: 'ask', createdAt: new Date(), updatedAt: new Date() });
        return { id: 'ask' };
      },
      findFirst: async () => rows[0],
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    $queryRaw: async () => [{ count: 0 }],
    $executeRaw: async (...args: unknown[]) => {
      const statement = renderRawQuery(args);
      if (!statement.text.includes('jsonb_build_array')) return 1;
      rows[0].messages.push(JSON.parse(statement.values[0] as string));
      return 1;
    },
  };
  const oldKey = process.env.DEEPSEEK_API_KEY;
  t.after(() => { if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey; });
  delete process.env.DEEPSEEK_API_KEY;
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(String(init.body));
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Follow-up answer' } }] })}\n\ndata: [DONE]\n\n`);
  });
  const service = new HelpAsk(db as unknown as PrismaService, null!, library);
  await service.create('owner', { surface: 'failure-card', failure, content: upstream, page: { errors: [upstream] } });
  assert.equal(rows[0].origin.failureKind, 'CAPACITY');
  assert.match(rows[0].messages[1].text, /temporarily has no capacity/);
  assert.equal(requests.length, 0);
  rows[0].messages.push({ role: 'assistant', text: upstream, at: new Date().toISOString() });
  process.env.DEEPSEEK_API_KEY = 'unused';
  await service.followUp('owner', 'ask', { content: 'When can I retry?' });
  await service.settled();
  assert.equal(requests.length, 1);
  assert.match(requests[0], /When can I retry/);
  assert.match(requests[0], /CAPACITY/);
  assert.match(requests[0], /77/);
  assert.ok(!requests[0].includes(upstream));
  assert.ok(!requests[0].includes('failureSaid'));

  await service.create('owner', { surface: 'failure-card', failure: { objectKind: 'machine', objectId: '123', failureKind: upstream } });
  assert.equal(rows[1].origin.failureKind, null);
  assert.match(rows[1].messages[1].text, /could not classify.*Still stuck/);
  assert.equal(requests.length, 1);
});
