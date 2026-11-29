import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { AgentProvider } from '@orbit/shared';
import { BadRequestException } from '@nestjs/common';
import { RECLAIM_PAGE_MAX, reclaimPage } from './reclaim-runtime';
import { RunnerApiController } from './runner-api.controller';

const LEASE_OWNER = '44444444-4444-4444-8444-444444444444';

test('runner restart reclaims every open session so cold checkouts remain protected', async () => {
  let where: unknown;
  const prisma = {
    // A runner that names no runtime makes the claim/reclaim ask which providers borrow one
    // (providerSlugsOn), of the rows its owner may use; none do here.
    user: { findUnique: async () => null },
    modelProvider: { findMany: async () => [] },
    session: {
      findMany: async (args: { where: unknown }) => {
        where = args.where;
        return [];
      },
    },
  } as never;
  const controller = new RunnerApiController(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );

  assert.deepEqual(
    await controller.reclaim({
      id: '11111111-1111-4111-8111-111111111111',
      ownerId: '22222222-2222-4222-8222-222222222222',
    }),
    { sessions: [] },
  );
  assert.deepEqual(where, {
    assignedRunnerId: '11111111-1111-4111-8111-111111111111',
    ownerId: '22222222-2222-4222-8222-222222222222',
    finishedAt: null,
    sessionKind: 'CONVERSATION',
  });
});

test('reclaim preserves lease state and snapshots an inherited runtime model once', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  let transactionCalls = 0;
  let storedModel: string | null = null;
  const modelWrites: string[] = [];
  const prisma = {
    // A runner that names no runtime makes the claim/reclaim ask which providers borrow one
    // (providerSlugsOn); none do here.
    modelProvider: { findMany: async () => [] },
    session: {
      findMany: async () => [
        {
          id: sessionId,
          ownerId: '22222222-2222-4222-8222-222222222222',
          status: RunStatus.AWAITING_INPUT,
          provider: 'codex',
          providerBuiltin: true,
          model: storedModel,
          permissionMode: null,
          effort: null,
          title: 'idle session',
          runtimeSessionId: null,
          inboxLeaseOwner: LEASE_OWNER,
          branch: null,
          mergeTarget: null,
          workspaceId: null,
          taskId: null,
          workspace: null,
          assignedRunner: {
            runtimeDefaultModels: { codex: 'gpt-runtime-default' },
            modelCatalog: { codex: [{ value: 'gpt-catalog', label: 'Catalog' }] },
          },
        },
      ],
      findUniqueOrThrow: async () => ({ model: storedModel }),
    },
    user: { findUnique: async () => null },
    // run_event max(seq) for the reclaim snapshot — raw SQL, never `aggregate`.
    $queryRaw: async () => [{ max: 0 }],
    $transaction: async () => {
      transactionCalls += 1;
      throw new Error('reclaim must not mutate lease state');
    },
    $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      if (storedModel !== null) return 0;
      storedModel = values[0] as string;
      modelWrites.push(storedModel);
      return 1;
    },
  } as never;
  const controller = new RunnerApiController(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );

  const first = await controller.reclaim({
    id: '33333333-3333-4333-8333-333333333333',
    ownerId: '22222222-2222-4222-8222-222222222222',
  });
  const delayedRetry = await controller.reclaim({
    id: '33333333-3333-4333-8333-333333333333',
    ownerId: '22222222-2222-4222-8222-222222222222',
  });

  assert.equal(first.sessions[0]?.sessionId, sessionId);
  assert.equal(first.sessions[0]?.status, RunStatus.AWAITING_INPUT);
  assert.equal(first.sessions[0]?.leaseOwner, LEASE_OWNER);
  assert.equal(first.sessions[0]?.agent.model, 'gpt-runtime-default');
  assert.deepEqual(delayedRetry, first);
  assert.equal(transactionCalls, 0);
  assert.deepEqual(modelWrites, ['gpt-runtime-default']);
});

test('a concurrent Session model edit wins reclaim materialization', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const prisma = {
    // A runner that names no runtime makes the claim/reclaim ask which providers borrow one
    // (providerSlugsOn); none do here.
    modelProvider: { findMany: async () => [] },
    session: {
      findMany: async () => [
        {
          id: sessionId,
          ownerId: '22222222-2222-4222-8222-222222222222',
          status: RunStatus.AWAITING_INPUT,
          provider: 'codex',
          providerBuiltin: true,
          model: null,
          permissionMode: null,
          effort: null,
          title: 'edited session',
          runtimeSessionId: null,
          inboxLeaseOwner: LEASE_OWNER,
          branch: null,
          mergeTarget: null,
          workspaceId: null,
          taskId: null,
          workspace: null,
          assignedRunner: {
            runtimeDefaultModels: { codex: 'gpt-runtime-default' },
            modelCatalog: null,
          },
        },
      ],
      findUniqueOrThrow: async () => ({ model: 'gpt-user-choice' }),
    },
    user: { findUnique: async () => null },
    // run_event max(seq) for the reclaim snapshot — raw SQL, never `aggregate`.
    $queryRaw: async () => [{ max: 0 }],
    $executeRaw: async () => 0,
  } as never;
  const controller = new RunnerApiController(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );

  const result = await controller.reclaim({
    id: '33333333-3333-4333-8333-333333333333',
    ownerId: '22222222-2222-4222-8222-222222222222',
  });

  assert.equal(result.sessions[0]?.agent.model, 'gpt-user-choice');
});

test('session meta preserves the OpenCode runtime provider', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const runnerId = '22222222-2222-4222-8222-222222222222';
  const prisma = {
    session: {
      findUnique: async () => ({
        id: sessionId,
        assignedRunnerId: runnerId,
        provider: AgentProvider.OPENCODE,
        runtimeSessionId: 'opencode-runtime-1',
        claudeSessionId: null,
        workspaceId: null,
        title: 'OpenCode session',
      }),
    },
  } as never;
  const controller = new RunnerApiController(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );

  // `engine` is the session's own (§6.3); `provider` carries it too, for an older `orbit resume`.
  assert.deepEqual(await controller.getSessionMeta({ id: runnerId }, sessionId), {
    engine: AgentProvider.OPENCODE,
    provider: AgentProvider.OPENCODE,
    sessionUuid: 'opencode-runtime-1',
    runtimeSessionId: 'opencode-runtime-1',
    workDir: null,
    title: 'OpenCode session',
  });
});

test('session meta preserves the Antigravity runtime provider', async () => {
  // `orbit resume` reattaches to agy's conversation, not to a Claude session of the same id.
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const runnerId = '22222222-2222-4222-8222-222222222222';
  const prisma = {
    session: {
      findUnique: async () => ({
        id: sessionId,
        assignedRunnerId: runnerId,
        provider: AgentProvider.ANTIGRAVITY,
        providerBuiltin: true,
        runtimeSessionId: 'agy-conversation-1',
        claudeSessionId: null,
        workspaceId: null,
        title: 'Antigravity session',
      }),
    },
  } as never;
  const controller = new RunnerApiController(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );

  assert.deepEqual(await controller.getSessionMeta({ id: runnerId }, sessionId), {
    engine: AgentProvider.ANTIGRAVITY,
    provider: AgentProvider.ANTIGRAVITY,
    sessionUuid: 'agy-conversation-1',
    runtimeSessionId: 'agy-conversation-1',
    workDir: null,
    title: 'Antigravity session',
  });
});

// A runner holding a few thousand open sessions has a snapshot larger than one link frame may carry (8 MiB): on
// 2026-11-29 one with 1692 answered 8.4 MB, which the gateway refused to relay. Asked for with `limit`, the reclaim
// answers a page in ascending id order and names where the next one starts.
test('reclaim answers a page of the snapshot, in id order, with the cursor of the next', async () => {
  const ids = [
    '11111111-1111-4111-8111-111111111111',
    '11111111-1111-4111-8111-111111111112',
    '11111111-1111-4111-8111-111111111113',
  ];
  const row = (id: string) => ({
    id,
    ownerId: '22222222-2222-4222-8222-222222222222',
    status: RunStatus.AWAITING_INPUT,
    provider: 'codex',
    providerBuiltin: true,
    model: 'gpt-catalog',
    permissionMode: null,
    effort: null,
    title: 'idle session',
    runtimeSessionId: null,
    inboxLeaseOwner: null,
    branch: null,
    mergeTarget: null,
    workspaceId: null,
    taskId: null,
    workspace: null,
    assignedRunner: { runtimeDefaultModels: {}, modelCatalog: { codex: [{ value: 'gpt-catalog', label: 'Catalog' }] } },
  });
  const asked: Array<{ where: Record<string, unknown>; orderBy?: unknown; take?: number }> = [];
  const prisma = {
    modelProvider: { findMany: async () => [] },
    user: { findUnique: async () => null },
    session: {
      findMany: async (args: { where: { id?: { gt: string } }; orderBy?: unknown; take?: number }) => {
        asked.push(args);
        const after = args.where.id?.gt;
        const rest = ids.filter((id) => after === undefined || id > after);
        return rest.slice(0, args.take ?? rest.length).map(row);
      },
    },
    $queryRaw: async () => [{ max: 0 }],
    $executeRaw: async () => 1,
  } as never;
  const controller = new RunnerApiController(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const runner = { id: '33333333-3333-4333-8333-333333333333', ownerId: '22222222-2222-4222-8222-222222222222' };

  const first = await controller.reclaim(runner, undefined, undefined, undefined, '2');
  assert.deepEqual(first.sessions.map((s) => s.sessionId), ids.slice(0, 2));
  assert.equal(first.nextAfter, ids[1]);
  assert.deepEqual(asked[0].orderBy, { id: 'asc' });
  assert.equal(asked[0].take, 3, 'one row past the page says whether another follows');
  assert.equal(asked[0].where.id, undefined, 'the first page starts at the first session');

  const last = await controller.reclaim(runner, undefined, undefined, first.nextAfter, '2');
  assert.deepEqual(last.sessions.map((s) => s.sessionId), ids.slice(2));
  assert.equal('nextAfter' in last, false, 'a page shorter than its limit is the last');
  assert.deepEqual(asked[1].where.id, { gt: ids[1] });

  // A snapshot that is a whole number of pages ends on its last full page, without asking for an empty one.
  const exact = await controller.reclaim(runner, undefined, undefined, undefined, '3');
  assert.deepEqual(exact.sessions.map((s) => s.sessionId), ids);
  assert.equal('nextAfter' in exact, false);

  // An older runner names no page and is answered the whole snapshot, with no cursor.
  const whole = await controller.reclaim(runner);
  assert.deepEqual(whole.sessions.map((s) => s.sessionId), ids);
  assert.equal('nextAfter' in whole, false);
  assert.equal(asked[3].take, undefined);
  assert.equal(asked[3].orderBy, undefined);
});

test('reclaimPage bounds the page a runner asks for and refuses one it cannot read', () => {
  assert.equal(reclaimPage(undefined, undefined), null);
  assert.deepEqual(reclaimPage(undefined, '200'), { limit: 200 });
  assert.deepEqual(reclaimPage('11111111-1111-4111-8111-111111111111', '200'), {
    after: '11111111-1111-4111-8111-111111111111',
    limit: 200,
  });
  assert.deepEqual(reclaimPage(undefined, '100000'), { limit: RECLAIM_PAGE_MAX });
  for (const limit of ['0', '-1', '1.5', 'ten', '']) {
    assert.throws(() => reclaimPage(undefined, limit), BadRequestException, JSON.stringify(limit));
  }
  assert.throws(() => reclaimPage('11111111-1111-4111-8111-111111111111', undefined), BadRequestException);
});
