import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { AgentExecConfig, AgentProvider, RECLAIM_COLD_CONFIG_ON_CLAIM_V1 } from '@orbit/shared';
import { BadRequestException } from '@nestjs/common';
import { turnStateFilter } from '../sessions/session-turn-state';
import {
  RECLAIM_IDS_MAX, RECLAIM_PAGE_MAX, reclaimExecConfig, reclaimIds, reclaimPage, reclaimScope, reclaimStatusFilter,
} from './reclaim-runtime';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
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
          owner: { user: { preferences: {} } },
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
          owner: { user: { preferences: {} } },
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
    owner: { user: { preferences: {} } },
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

// A restarting runner asks for the rows somebody may be waiting on (RUNNING, PENDING) first and opens its claim loop on
// them, reading the idle rest in the background; its late-claim check asks for the RUNNING rows alone. On 2026-11-29 a
// runner holding 65,535 idle sessions read the whole snapshot twice, four minutes each, before it could claim.
test('reclaim reads only the rows whose held word the runner names, a page at a time', async () => {
  const asked: Array<{ where: Record<string, unknown> }> = [];
  const prisma = {
    modelProvider: { findMany: async () => [] },
    user: { findUnique: async () => null },
    session: {
      findMany: async (args: { where: Record<string, unknown> }) => {
        asked.push(args);
        return [];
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

  await controller.reclaim(runner, undefined, undefined, '11111111-1111-4111-8111-111111111111', '200', undefined, 'RUNNING,PENDING');
  assert.deepEqual(asked[0].where.AND, [turnStateFilter(['IN_FLIGHT', 'QUEUED'])]);
  assert.deepEqual(asked[0].where.id, { gt: '11111111-1111-4111-8111-111111111111' }, 'the filter pages as the snapshot does');
  assert.deepEqual(asked[0].where.finishedAt, null, 'still only open rows');

  // An older runner names no status and reads every open row.
  await controller.reclaim(runner, undefined, undefined, undefined, '200');
  assert.equal(asked[1].where.AND, undefined);
});

test('reclaimStatusFilter reads held words as turn states and refuses any other word', () => {
  assert.equal(reclaimStatusFilter(undefined), undefined);
  assert.deepEqual(reclaimStatusFilter('RUNNING'), turnStateFilter(['IN_FLIGHT']));
  assert.deepEqual(reclaimStatusFilter('RUNNING,PENDING'), turnStateFilter(['IN_FLIGHT', 'QUEUED']));
  assert.deepEqual(reclaimStatusFilter('AWAITING_INPUT,INTERRUPTED'), turnStateFilter([null, 'ABANDONED']));
  assert.deepEqual(reclaimStatusFilter('RUNNING,RUNNING'), turnStateFilter(['IN_FLIGHT']));
  for (const status of ['', ',', 'SUCCEEDED', 'CANCELLED', 'running', 'RUNNING,BOGUS']) {
    assert.throws(() => reclaimStatusFilter(status), BadRequestException, JSON.stringify(status));
  }
});

// A row the runner keeps cold never starts its engine from the reclaim: its claim brings the config. A runner that
// declares it takes a cold session's config from that claim (RECLAIM_COLD_CONFIG_ON_CLAIM_V1) is sent such a row with
// its scalars alone, and none of the env that carries its provider keys.
test('reclaimExecConfig sends a capable runner a cold row without tools, prompts or env', () => {
  const whole: AgentExecConfig = {
    provider: AgentProvider.CLAUDE,
    model: 'claude-opus-5',
    permissionMode: 'auto' as AgentExecConfig['permissionMode'],
    effort: 'high',
    fastMode: true,
    promptSuggestions: true,
    systemPrompt: 'be brief',
    appendSystemPrompt: 'the workspace instructions',
    allowedTools: ['Bash(git status)'],
    disallowedTools: ['WebFetch'],
    env: { ANTHROPIC_API_KEY: 'sk-secret' },
  };
  const capable = [RECLAIM_COLD_CONFIG_ON_CLAIM_V1];
  for (const status of [RunStatus.AWAITING_INPUT, RunStatus.PENDING, RunStatus.INTERRUPTED]) {
    assert.deepEqual(reclaimExecConfig(whole, status, capable), {
      provider: AgentProvider.CLAUDE,
      model: 'claude-opus-5',
      permissionMode: 'auto',
      effort: 'high',
      fastMode: true,
      promptSuggestions: true,
      allowedTools: [],
      disallowedTools: [],
    }, status);
  }
  // A RUNNING row is respawned from it, and so is a blank one (an older reading of RUNNING).
  assert.equal(reclaimExecConfig(whole, RunStatus.RUNNING, capable), whole);
  assert.equal(reclaimExecConfig(whole, undefined, capable), whole);
  assert.equal(reclaimExecConfig(whole, '' as RunStatus, capable), whole);
  // A runner without the capability reads a cold row's env before any claim.
  assert.equal(reclaimExecConfig(whole, RunStatus.AWAITING_INPUT, undefined), whole);
  assert.equal(reclaimExecConfig(whole, RunStatus.AWAITING_INPUT, ['session-release/v1']), whole);
});

test('a capable runner is reclaimed its cold rows with their scalars alone, and its RUNNING rows whole', async () => {
  const coldId = '11111111-1111-4111-8111-111111111111';
  const runningId = '11111111-1111-4111-8111-111111111112';
  const row = (id: string, turnState: string | null) => ({
    id,
    ownerId: '22222222-2222-4222-8222-222222222222',
    owner: { user: { preferences: {} } },
    turnState,
    provider: 'codex',
    providerBuiltin: true,
    model: 'gpt-catalog',
    permissionMode: null,
    effort: null,
    title: 'a session',
    runtimeSessionId: null,
    inboxLeaseOwner: null,
    branch: null,
    mergeTarget: null,
    workspaceId: null,
    taskId: null,
    workspace: {
      deletedAt: null,
      permissionRules: [],
      systemPrompt: 'be brief',
      appendSystemPrompt: 'the workspace instructions',
      disallowedTools: ['WebFetch'],
      env: { ORBIT_WORKSPACE_SECRET: 'secret' },
    },
    assignedRunner: { runtimeDefaultModels: {}, modelCatalog: { codex: [{ value: 'gpt-catalog', label: 'Catalog' }] } },
  });
  const prisma = {
    modelProvider: { findMany: async () => [] },
    user: { findUnique: async () => null },
    session: { findMany: async () => [row(coldId, null), row(runningId, 'IN_FLIGHT')] },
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
  const byId = (answer: { sessions: Array<{ sessionId: string; status?: RunStatus; agent: AgentExecConfig }> }) =>
    new Map(answer.sessions.map((s) => [s.sessionId, s]));
  const assertWhole = (agent: AgentExecConfig | undefined, what: string) => {
    assert.equal(agent?.systemPrompt, 'be brief', what);
    assert.equal(agent?.appendSystemPrompt, 'the workspace instructions', what);
    assert.deepEqual(agent?.disallowedTools, ['WebFetch'], what);
    assert.ok((agent?.allowedTools.length ?? 0) > 0, `${what}: its standing tool grants`);
    assert.equal(agent?.env?.ORBIT_WORKSPACE_SECRET, 'secret', what);
  };

  const capable = byId(await controller.reclaim(
    runner, undefined, undefined, undefined, undefined, `session-release/v1, ${RECLAIM_COLD_CONFIG_ON_CLAIM_V1}`,
  ));
  const cold = capable.get(coldId);
  assert.equal(cold?.status, RunStatus.AWAITING_INPUT);
  assert.deepEqual(cold?.agent.allowedTools, []);
  assert.deepEqual(cold?.agent.disallowedTools, []);
  for (const key of ['systemPrompt', 'appendSystemPrompt', 'env'] as const) {
    assert.equal(key in (cold?.agent ?? {}), false, `the cold row carries no ${key}`);
  }
  assert.equal(cold?.agent.model, 'gpt-catalog', 'the scalars stay');
  assert.equal(cold?.agent.provider, AgentProvider.CODEX);
  assert.equal(capable.get(runningId)?.status, RunStatus.RUNNING);
  assertWhole(capable.get(runningId)?.agent, 'a RUNNING row');

  // A runner that does not declare it gets every row whole, cold ones included.
  const older = byId(await controller.reclaim(runner));
  assertWhole(older.get(coldId)?.agent, 'a cold row to a runner without the capability');
  assertWhole(older.get(runningId)?.agent, 'a RUNNING row to a runner without the capability');
});

test('a reclaim pass writes a mode record only where the mode moved, and reads every max(seq) in one query', async () => {
  const ids = ['11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-222222222222'];
  const actual: Array<string | null> = [null, null];
  const modeWrites: string[] = [];
  const seqQueries: string[] = [];
  const row = (id: string, i: number) => ({
    id,
    ownerId: '22222222-2222-4222-8222-222222222222',
    owner: { user: { preferences: {} } },
    status: RunStatus.AWAITING_INPUT,
    provider: 'codex',
    providerBuiltin: true,
    engine: 'codex',
    model: 'gpt-pinned',
    permissionMode: null,
    actualPermissionMode: actual[i],
    effort: null,
    title: `session ${i}`,
    runtimeSessionId: null,
    inboxLeaseOwner: LEASE_OWNER,
    branch: null,
    mergeTarget: null,
    workspaceId: null,
    taskId: null,
    workspace: null,
    assignedRunner: { runtimeDefaultModels: null, modelCatalog: null },
  });
  const prisma = {
    modelProvider: { findMany: async () => [] },
    session: { findMany: async () => ids.map(row) },
    user: { findUnique: async () => null },
    $queryRaw: async (...args: unknown[]) => {
      const { text, values } = renderRawQuery(args);
      if (text.includes('"actual_permission_mode"')) {
        modeWrites.push(values.find((v) => typeof v === 'string' && /^[A-Z_]+$/.test(v)) as string);
        return [];
      }
      seqQueries.push(text);
      return [{ session_id: ids[0], max: 7 }, { session_id: ids[1], max: 9 }];
    },
    $executeRaw: async () => 0,
  } as never;
  const controller = new RunnerApiController(
    prisma, {} as never, {} as never, {} as never, {} as never, {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const runner = { id: '33333333-3333-4333-8333-333333333333', ownerId: '22222222-2222-4222-8222-222222222222' };

  const first = await controller.reclaim(runner);
  assert.equal(modeWrites.length, 2, 'sessions with no recorded mode are recorded once');
  assert.deepEqual(first.sessions.map((s) => s.maxSeq), [7, 9]);
  assert.equal(seqQueries.length, 1, 'one max(seq) query for the page');

  // The mode the claim handed is now what each session records: a second pass writes nothing.
  const handed = first.sessions.map((s) => s.agent.permissionMode as string);
  actual[0] = handed[0]!;
  actual[1] = handed[1]!;
  modeWrites.length = 0;
  const second = await controller.reclaim(runner);
  assert.deepEqual(modeWrites, []);
  assert.deepEqual(second, first);
});

// docs/design/runner-sync-at-scale.md §5.2: a restarting runner reads only the sessions a supervisor is needed for, and
// the answer says it filtered, so a runner can tell this server from one that ignored the word and answered every row.
test('reclaim scope=needed pages the rows P names, and says so', async () => {
  const ids = [
    '11111111-1111-4111-8111-111111111111',
    '11111111-1111-4111-8111-111111111112',
    '11111111-1111-4111-8111-111111111113',
  ];
  const row = (id: string) => ({
    id, ownerId: '22222222-2222-4222-8222-222222222222', owner: { user: { preferences: {} } }, status: RunStatus.AWAITING_INPUT, provider: 'codex',
    providerBuiltin: true, model: 'gpt-catalog', permissionMode: null, effort: null, title: 'needed session',
    runtimeSessionId: null, inboxLeaseOwner: null, branch: null, mergeTarget: null, workspaceId: null, taskId: null,
    workspace: null,
    assignedRunner: { runtimeDefaultModels: {}, modelCatalog: { codex: [{ value: 'gpt-catalog', label: 'Catalog' }] } },
  });
  const neededReads: Array<{ text: string; values: readonly unknown[] }> = [];
  const asked: Array<{ where: Record<string, unknown>; take?: number; orderBy?: unknown }> = [];
  const prisma = {
    modelProvider: { findMany: async () => [] },
    user: { findUnique: async () => null },
    session: {
      findMany: async (args: { where: { id?: { in?: string[] } }; take?: number; orderBy?: unknown }) => {
        asked.push(args);
        return (args.where.id?.in ?? []).map(row);
      },
    },
    $queryRaw: async (...args: unknown[]) => {
      const { text, values } = renderRawQuery(args);
      if (!text.includes('"running_bg_jobs"')) return [];
      neededReads.push({ text, values });
      const after = values.find((v) => typeof v === 'string' && ids.includes(v)) as string | undefined;
      const limit = values.find((v) => typeof v === 'number') as number | undefined;
      const rest = ids.filter((id) => after === undefined || id > after);
      return rest.slice(0, limit ?? rest.length).map((id) => ({ id }));
    },
    $executeRaw: async () => 1,
  } as never;
  const controller = new RunnerApiController(
    prisma, {} as never, {} as never, {} as never, {} as never, {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const runner = { id: '33333333-3333-4333-8333-333333333333', ownerId: '22222222-2222-4222-8222-222222222222' };
  const needed = (after?: string, limit?: string) =>
    controller.reclaim(runner, undefined, undefined, after, limit, undefined, undefined, 'needed');

  const first = await needed(undefined, '2');
  assert.equal(first.scope, 'needed', 'the answer says it read by need');
  assert.deepEqual(first.sessions.map((s) => s.sessionId), ids.slice(0, 2));
  assert.equal(first.nextAfter, ids[1]);
  assert.match(neededReads[0].text, /ORDER BY s\."id"/);
  assert.ok(neededReads[0].values.includes(3), 'one row past the page says whether another follows');
  assert.deepEqual(asked[0].where.id, { in: ids.slice(0, 2) }, 'the rows are read by the ids P answered');
  assert.equal(asked[0].take, undefined, 'P decided the page');
  assert.equal(asked[0].where.finishedAt, null, 'still only open rows');

  const last = await needed(first.nextAfter, '2');
  assert.deepEqual(last.sessions.map((s) => s.sessionId), ids.slice(2));
  assert.equal('nextAfter' in last, false);
  assert.equal(last.scope, 'needed');
  assert.ok(neededReads[1].values.includes(ids[1]), 'the next page starts after the cursor');

  // A row P named but released before its read: the paging goes on from the row P read, not the row answered.
  const released = await controller.reclaim(runner, undefined, undefined, undefined, '1', undefined, undefined, 'needed');
  assert.equal(released.nextAfter, ids[0]);

  // An older runner names no scope: no P read, and no echo.
  const reads = neededReads.length;
  const whole = await controller.reclaim(runner, undefined, undefined, undefined, '2');
  assert.equal(neededReads.length, reads);
  assert.equal('scope' in whole, false);

  // scope is read alone.
  await assert.rejects(controller.reclaim(runner, undefined, undefined, undefined, '2', undefined, 'RUNNING', 'needed'), BadRequestException);
  await assert.rejects(controller.reclaim(runner, undefined, undefined, undefined, '2', undefined, undefined, 'needed', ids[0]), BadRequestException);
});

test('reclaim ids= reads exactly the named rows of the calling runner, a page at a time', async () => {
  const asked: Array<{ where: Record<string, unknown>; take?: number }> = [];
  const prisma = {
    modelProvider: { findMany: async () => [] },
    user: { findUnique: async () => null },
    session: {
      findMany: async (args: { where: Record<string, unknown>; take?: number }) => {
        asked.push(args);
        return [];
      },
    },
    $queryRaw: async () => [],
    $executeRaw: async () => 1,
  } as never;
  const controller = new RunnerApiController(
    prisma, {} as never, {} as never, {} as never, {} as never, {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const runner = { id: '33333333-3333-4333-8333-333333333333', ownerId: '22222222-2222-4222-8222-222222222222' };
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '11111111-1111-4111-8111-111111111112';

  const answer = await controller.reclaim(runner, undefined, undefined, a, '200', undefined, undefined, undefined, `${a},${b}`);
  assert.deepEqual(asked[0].where.id, { gt: a, in: [a, b] }, 'the named rows, paged by id');
  assert.equal(asked[0].where.assignedRunnerId, runner.id, 'the calling runner\'s rows alone');
  assert.equal(asked[0].where.ownerId, runner.ownerId);
  assert.equal(asked[0].where.finishedAt, null, 'open rows alone');
  assert.equal(asked[0].take, 201);
  assert.equal('scope' in answer, false, 'ids= is no scope');
});

test('reclaimScope and reclaimIds read the words a runner sends and refuse any other', () => {
  assert.equal(reclaimScope(undefined), undefined);
  assert.equal(reclaimScope('needed'), 'needed');
  for (const scope of ['', 'all', 'NEEDED', 'needed,all']) {
    assert.throws(() => reclaimScope(scope), BadRequestException, JSON.stringify(scope));
  }
  const a = '11111111-1111-4111-8111-111111111111';
  assert.equal(reclaimIds(undefined), undefined);
  assert.deepEqual(reclaimIds(`${a}, ${a.toUpperCase()}`), [a], 'one row, however often it is named');
  assert.deepEqual(reclaimIds(Array.from({ length: RECLAIM_IDS_MAX }, () => a).join(',')), [a]);
  const tooMany = Array.from({ length: RECLAIM_IDS_MAX + 1 }, (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`);
  assert.throws(() => reclaimIds(tooMany.join(',')), BadRequestException, 'at most 200');
  for (const ids of ['', ',', 'not an id!', `${a},../x`]) {
    assert.throws(() => reclaimIds(ids), BadRequestException, JSON.stringify(ids));
  }
});

test('reclaim emits openedBy for POLICY_GATE and LANDING_VERIFIER sessions and omits it for ordinary sessions', async () => {
  const mkRow = (suffix: string, openedBy: string | null) => ({
    id: `11111111-1111-4111-8111-11111111111${suffix}`,
    ownerId: '22222222-2222-4222-8222-222222222222',
    owner: { user: { preferences: {} } },
    status: RunStatus.AWAITING_INPUT,
    provider: 'codex',
    providerBuiltin: true,
    model: 'gpt-5-codex',
    permissionMode: null,
    effort: null,
    title: `session-${suffix}`,
    runtimeSessionId: null,
    inboxLeaseOwner: LEASE_OWNER,
    branch: null,
    mergeTarget: null,
    workspaceId: null,
    taskId: null,
    openedBy,
    workspace: null,
    assignedRunner: { runtimeDefaultModels: {}, modelCatalog: null },
  });
  const prisma = {
    modelProvider: { findMany: async () => [] },
    user: { findUnique: async () => null },
    session: {
      findMany: async () => [
        mkRow('1', 'POLICY_GATE'),
        mkRow('2', 'LANDING_VERIFIER'),
        mkRow('3', 'PERSON'),
        mkRow('4', 'COORDINATOR'),
        mkRow('5', null),
      ],
    },
    $queryRaw: async () => [],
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

  const res = await controller.reclaim({
    id: '33333333-3333-4333-8333-333333333333',
    ownerId: '22222222-2222-4222-8222-222222222222',
  });
  assert.equal(res.sessions.length, 5);
  assert.equal(res.sessions[0]?.openedBy, 'POLICY_GATE');
  assert.equal(res.sessions[1]?.openedBy, 'LANDING_VERIFIER');
  assert.equal('openedBy' in res.sessions[2]!, false);
  assert.equal('openedBy' in res.sessions[3]!, false);
  assert.equal('openedBy' in res.sessions[4]!, false);
});
