import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SessionsService } from './sessions.service';

/**
 * Automatic weighs an Antigravity account by the quota the session's model spends: a spent third-party week
 * neither keeps a Gemini session from starting on an account nor moves one off it before its next message.
 */

const PAUL = '5c2e91a0';
const SOON = '2099-01-05T00:00:00.000Z';
const LATER = '2099-01-07T00:00:00.000Z';
const bucket = (id: string, remainingFraction: number, resetTime: string) =>
  ({ id, window: id.endsWith('5h') ? '5h' : 'weekly', remainingFraction, resetTime });
// Paul's Gemini week ends first, so a Gemini session belongs there; its third-party week is spent.
const ENGINES = [{
  engine: 'antigravity', installed: true, auth: 'yes', authSource: 'google',
  accounts: [
    { id: 'default', home: '/root/.orbit/antigravity/google', auth: 'yes' },
    { id: PAUL, name: 'paul', home: `/root/.orbit/antigravity-accounts/${PAUL}`, auth: 'yes' },
  ],
  planUsage: {
    provider: 'antigravity',
    buckets: [bucket('gemini-weekly', 0.5, LATER), bucket('3p-weekly', 1, LATER)],
    accounts: { [PAUL]: { provider: 'antigravity', buckets: [bucket('gemini-weekly', 0.98, SOON), bucket('3p-weekly', 0, SOON)] } },
  },
}];

function world(runtimeDefaultModel?: string) {
  const creates: Array<Record<string, unknown>> = [];
  const workspace = { id: 'workspace-1', runnerId: 'runner-1', enableWorktree: false, enabled: true, env: null };
  const runner = {
    id: 'runner-1', ownerId: 'owner-1', logins: [], name: 'build-box', status: 'ONLINE', lastHeartbeatAt: new Date(), engines: ENGINES,
    capabilities: ['antigravity-account-login/v1'], runtimeDefaultModels: { antigravity: runtimeDefaultModel },
  };
  const prisma = {
    $queryRaw: async () => [],
    user: { findUnique: async () => ({ preferences: {} }) },
    workspace: { findFirst: async () => workspace, findUnique: async () => workspace },
    runner: { findFirst: async () => runner, findUnique: async () => runner },
    modelProvider: { findFirst: async () => null },
    workspaceMachine: { findFirst: async () => null },
    session: {
      findMany: async () => [],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        creates.push(data);
        return { id: 'session-1', ...data, endReason: null, completedAt: null, archivedAt: null, deletedAt: null };
      },
    },
  };
  const quiet = () => undefined;
  const service = new SessionsService(
    prisma as never,
    { notifySessionQueued: quiet } as never,
    { publishSessionCreated: quiet, publishSessionUpdated: quiet, publishWorkspaceChanged: quiet } as never,
  );
  return { service, prisma, creates };
}

async function startsOn(model: string | undefined, runtimeDefaultModel?: string) {
  const { service, creates } = world(runtimeDefaultModel);
  await service.create('owner-1', { prompt: 'hi', title: 'Hi', workspaceId: 'workspace-1', provider: 'antigravity', model } as never);
  return creates[0]?.antigravityAccount;
}

test('a new session starts on the account whose quota for its model goes to waste first', async () => {
  assert.equal(await startsOn('gemini-4-neon'), PAUL);
  assert.equal(await startsOn('claude-opus-5-5'), 'default');
});

test("a session that names no model is weighed by the runner's default", async () => {
  assert.equal(await startsOn(undefined, 'gemini-4-neon'), PAUL);
  assert.equal(await startsOn(undefined, 'claude-opus-5-5'), 'default');
});

test('a message moves a session only when the quota its model spends is out', async () => {
  const { service, prisma } = world();
  const moves = async (model: string) => {
    const tx = { ...prisma };
    const inner = service as unknown as {
      insertTurnLocked: () => Promise<void>;
      accountMoveBeforeTurn(tx: unknown, session: unknown): Promise<Record<string, unknown> | null>;
    };
    inner.insertTurnLocked = async () => undefined;
    return inner.accountMoveBeforeTurn(tx, {
      id: 'session-1', ownerId: 'owner-1', requestedById: 'owner-1', assignedRunnerId: 'runner-1', workspaceId: 'workspace-1',
      provider: 'antigravity', providerBuiltin: true, engine: 'antigravity', model,
      antigravityAccount: PAUL, antigravityAccountPinned: false, turnState: null, finishedAt: null, startedAt: new Date(),
    });
  };
  assert.equal(await moves('gemini-4-neon'), null);
  assert.equal((await moves('claude-opus-5-5'))?.antigravityAccount, 'default');
});
