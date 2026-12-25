import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SessionsService } from './sessions.service';

/**
 * The New Session provider picker sends its choice as `CreateSessionDto.provider`. The session row
 * is the only place dispatch reads it from, so the override has to land there — and it has to be
 * checked, since the slug arrives from the client. Without one, the session starts on whatever the
 * project last ran interactively (workspaces/workspace-provider.ts); `lastProvider` is that history.
 */
function makeService(
  lastProvider: string | null = 'claude',
  configuredRows: Array<{ slug: string; runtime?: string }> = [],
  lastProviderBuiltin = true,
  pools: Array<{ slug: string; ownerId: string }> = [],
  role = 'MEMBER',
) {
  const creates: Array<Record<string, unknown>> = [];
  const providerQueries: unknown[] = [];
  const poolQueries: unknown[] = [];
  const workspaceChanges: Array<[string, string, boolean]> = [];
  const prisma = {
    workspace: {
      findFirst: async () => ({
        id: 'workspace-1',
        runnerId: 'runner-1',
        enableWorktree: false,
        permissionMode: null,
      }),
    },
    $queryRaw: async () =>
      lastProvider
        ? [{ workspace_id: 'workspace-1', provider: lastProvider, provider_builtin: lastProviderBuiltin }]
        : [],
    runner: { findFirst: async () => ({ id: 'runner-1' }) },
    // create() reads the owner's account-level permission default when the caller names none, and
    // their role, which decides whether a shared provider is one they may name (usableProviderScope).
    user: { findUnique: async () => ({ preferences: {}, role }) },
    modelProvider: {
      findFirst: async (args: unknown) => {
        providerQueries.push(args);
        const where = (args as { where: { slug: string } }).where;
        // A key with no model of its own is refused (docs/mocks/provider-key-no-models).
        const row = configuredRows.find((r) => r.slug === where.slug);
        return row ? { defaultModel: 'test-model', ...row } : null;
      },
    },
    providerPool: {
      findFirst: async (args: unknown) => {
        poolQueries.push(args);
        const where = (args as { where: { slug: string; ownerId: string } }).where;
        return pools.find((p) => p.slug === where.slug && p.ownerId === where.ownerId) ?? null;
      },
    },
    // No retired provider names (migration 0415): a slug nothing else holds is nothing.
    providerSlugAlias: { findUnique: async () => null },
    // The machine row a new session is stamped with (workspace-machine.ts machineIdFor): none here.
    workspaceMachine: { findFirst: async () => null },
    session: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        creates.push(data);
        return { id: 'session-1', ...data, endReason: null, completedAt: null, archivedAt: null, deletedAt: null };
      },
      updateMany: async () => ({ count: 1 }),
    },
  } as never;
  const queue = {
    notifySessionQueued: () => undefined,
    // Every pool here has an account that can run; refusing one that has none is
    // pool-admission-closure.pg.spec.ts's.
    accountPoolRefusal: async () => null,
  } as never;
  const realtime = {
    publishSessionCreated: () => undefined,
    publishSessionUpdated: () => undefined,
    // A user-started session moves the project's provider default, so create() wakes every
    // client's workspace list too. Stubbed here only so the call lands somewhere.
    publishWorkspaceChanged: (
      sessionId: string,
      workspaceId: string,
      affectsTaskRows: boolean,
    ) => void workspaceChanges.push([sessionId, workspaceId, affectsTaskRows]),
  } as never;
  return {
    service: new SessionsService(prisma, queue, realtime),
    creates,
    providerQueries,
    poolQueries,
    workspaceChanges,
  };
}

test('omitting provider starts the session where the project last started', async () => {
  const fixture = makeService('codex');
  await fixture.service.create('owner-1', {
    prompt: 'Fix the login timeout',
    title: 'Fix login',
    workspaceId: 'workspace-1',
  });

  assert.equal(fixture.creates[0].provider, 'codex');
  assert.equal(fixture.creates[0].providerBuiltin, true);
  // A built-in slug needs no ModelProvider lookup — the seeded path must not add one.
  assert.deepEqual(fixture.providerQueries, []);
  // Provider-default metadata moved, but an ordinary conversation did not mutate any Task row.
  assert.deepEqual(fixture.workspaceChanges, [['session-1', 'workspace-1', false]]);
});

test('a project that has never run anything starts on claude', async () => {
  const fixture = makeService(null);
  await fixture.service.create('owner-1', {
    prompt: 'Fix the login timeout',
    title: 'Fix login',
    workspaceId: 'workspace-1',
  });

  assert.equal(fixture.creates[0].provider, 'claude');
  assert.equal(fixture.creates[0].providerBuiltin, true);
});

test('a built-in engine slug overrides the seed without a provider lookup', async () => {
  for (const slug of ['claude', 'codex', 'kimi', 'opencode', 'antigravity']) {
    const fixture = makeService('claude');
    await fixture.service.create('owner-1', {
      prompt: 'Fix the login timeout',
      title: 'Fix login',
      workspaceId: 'workspace-1',
      provider: slug,
    });

    assert.equal(fixture.creates[0].provider, slug, slug);
    assert.equal(fixture.creates[0].providerBuiltin, true, slug);
    assert.deepEqual(fixture.providerQueries, [], slug);
  }
});

test('a configured provider the caller can reach overrides the seed', async () => {
  const fixture = makeService('claude', [{ slug: 'deepseek' }]);
  await fixture.service.create('owner-1', {
    prompt: 'Fix the login timeout',
    title: 'Fix login',
    workspaceId: 'workspace-1',
    provider: 'deepseek',
  });

  assert.equal(fixture.creates[0].provider, 'deepseek');
  assert.equal(fixture.creates[0].providerBuiltin, false);
  // Owner-scoped and enabled-only: a disabled row, or another user's, must not resolve — and a shared
  // one only for an admin.
  assert.deepEqual((fixture.providerQueries[0] as { where: unknown }).where, {
    slug: 'deepseek',
    enabled: true,
    ownerId: 'owner-1',
  });
  const admin = makeService('claude', [{ slug: 'deepseek' }], true, [], 'ADMIN');
  await admin.service.create('owner-1', {
    prompt: 'Fix the login timeout',
    title: 'Fix login',
    workspaceId: 'workspace-1',
    provider: 'deepseek',
  });
  assert.deepEqual((admin.providerQueries[0] as { where: unknown }).where, {
    slug: 'deepseek',
    enabled: true,
    OR: [{ ownerId: null }, { ownerId: 'owner-1' }],
  });
});

/**
 * The pre-generated session id is Claude's alone: Codex, Kimi and Antigravity mint their own
 * thread after the process starts, and one they never issued turns their first spawn into a resume
 * of a conversation that does not exist. Which CLI runs a configured provider is on its row, not
 * in its slug, so the row has to be consulted before that id is minted.
 */
test('a configured provider gets a pre-generated session id only if it borrows Claude', async () => {
  const cases = [
    { slug: 'deepseek', runtime: 'claude', pregenerated: true },
    { slug: 'moonshot', runtime: 'kimi', pregenerated: false },
    { slug: 'openai', runtime: 'codex', pregenerated: false },
    { slug: 'gemini', runtime: 'antigravity', pregenerated: false },
  ];
  for (const { slug, runtime, pregenerated } of cases) {
    const fixture = makeService('claude', [{ slug, runtime }]);
    await fixture.service.create('owner-1', {
      prompt: 'Fix the login timeout',
      title: 'Fix login',
      workspaceId: 'workspace-1',
      provider: slug,
    });
    assert.equal(typeof fixture.creates[0].runtimeSessionId === 'string', pregenerated, slug);
  }
});

test('a seeded configured provider is looked up for the runtime it borrows', async () => {
  const fixture = makeService('moonshot', [{ slug: 'moonshot', runtime: 'kimi' }], false);
  await fixture.service.create('owner-1', {
    prompt: 'Fix the login timeout',
    title: 'Fix login',
    workspaceId: 'workspace-1',
  });

  assert.equal(fixture.creates[0].provider, 'moonshot');
  assert.equal(fixture.creates[0].runtimeSessionId, null);
  // Same owner scoping as the explicit path: the picker's rules don't loosen for a seeded slug.
  assert.deepEqual((fixture.providerQueries[0] as { where: unknown }).where, {
    slug: 'moonshot',
    enabled: true,
    ownerId: 'owner-1',
  });
});

/**
 * An account pool has no ModelProvider row: it dispatches on whichever of its members the claim
 * picks, every one a Claude subscription. So it borrows Claude — the session gets Claude's
 * pre-generated id — and only the caller's own pools count.
 */
test("one of the caller's own account pools is accepted and borrows Claude; another owner's is refused", async () => {
  const pools = [
    { slug: 'claude-accounts', ownerId: 'owner-1' },
    { slug: 'their-accounts', ownerId: 'owner-2' },
  ];
  const fixture = makeService('claude', [], true, pools);
  await fixture.service.create('owner-1', {
    prompt: 'Fix the login timeout',
    title: 'Fix login',
    workspaceId: 'workspace-1',
    provider: 'claude-accounts',
  });

  assert.equal(fixture.creates[0].provider, 'claude-accounts');
  assert.equal(fixture.creates[0].providerBuiltin, false);
  assert.equal(typeof fixture.creates[0].runtimeSessionId, 'string');
  assert.deepEqual((fixture.poolQueries[0] as { where: unknown }).where, {
    slug: 'claude-accounts',
    ownerId: 'owner-1',
  });

  await assert.rejects(
    fixture.service.create('owner-1', {
      prompt: 'Fix the login timeout',
      title: 'Fix login',
      workspaceId: 'workspace-1',
      provider: 'their-accounts',
    }),
    /provider not available/,
  );
  assert.equal(fixture.creates.length, 1);
});

test('an unknown or unreachable provider slug is rejected, not silently ignored', async () => {
  const fixture = makeService('claude', [{ slug: 'deepseek' }]);
  await assert.rejects(
    fixture.service.create('owner-1', {
      prompt: 'Fix the login timeout',
      title: 'Fix login',
      workspaceId: 'workspace-1',
      provider: 'someone-elses-key',
    }),
    /provider not available/,
  );
  assert.deepEqual(fixture.creates, []);
});
