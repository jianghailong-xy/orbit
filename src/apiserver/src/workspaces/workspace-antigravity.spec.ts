import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RUNNER_LOGINS } from '../providers/runner-logins';
import { runnersIn } from '../runners/added-runner';
import { WorkspacesService } from './workspaces.service';

const OWNERS = { ownerId: 'owner-1', logins: [] };

function fixture() {
  let stored: Record<string, unknown> = { id: 'workspace-1', runnerId: null, env: null };
  const runnerReads: unknown[] = [];
  const prisma = {
    runner: {
      findMany: async (args: unknown) => {
        runnerReads.push(args);
        return [
          { id: 'runner-key', ...OWNERS, engines: [{ engine: 'antigravity', installed: true, auth: 'yes' }] },
          { id: 'runner-none', ...OWNERS, engines: [{ engine: 'antigravity', installed: true, auth: 'no' }] },
          { id: 'runner-unreported', ...OWNERS, engines: null },
        ];
      },
    },
    workspace: {
      findMany: async () => [stored],
      findFirst: async () => stored,
      create: async ({ data }: { data: Record<string, unknown> }) => (stored = { ...stored, ...data }),
      update: async ({ data }: { data: Record<string, unknown> }) => (stored = { ...stored, ...data }),
    },
    $queryRaw: async () => [],
    // Create and update write the workspace and its machine row in one transaction (workspace-machine.ts), whose
    // reconcile reads no row here: the stub is its own client.
    $transaction: async (fn: (tx: unknown) => unknown): Promise<unknown> => fn(prisma),
  };
  return { service: new WorkspacesService(prisma as never), runnerReads, setEnv: (env: unknown) => { stored.env = env; } };
}

test('workspace reads resolve the selected runner rather than only the bound machine', async () => {
  const h = fixture();
  const expected = { 'runner-key': true, 'runner-none': false, 'runner-unreported': false };
  const read = await h.service.get('owner-1', 'workspace-1');
  assert.deepEqual(read.antigravityKeyAvailableByRunner, expected);
  assert.equal(read.runnerId, null, 'an unbound workspace still resolves every owned runner');
  assert.deepEqual((await h.service.list('owner-1'))[0].antigravityKeyAvailableByRunner, expected);
  assert.deepEqual(h.runnerReads, [
    { where: runnersIn('owner-1'), select: { id: true, engines: true, defaultRemoved: true, ...RUNNER_LOGINS } },
    { where: runnersIn('owner-1'), select: { id: true, engines: true, defaultRemoved: true, ...RUNNER_LOGINS } },
  ]);
  h.setEnv({ GEMINI_API_KEY: '  ' });
  assert.deepEqual((await h.service.get('owner-1', 'workspace-1')).antigravityKeyAvailableByRunner, expected);
});

test('workspace create/update compute the key availability while returning only booleans in its map', async () => {
  const h = fixture();
  const created = await h.service.create('owner-1', { name: 'Gemini', env: { GEMINI_API_KEY: 'test-key' } });
  assert.deepEqual(created.antigravityKeyAvailableByRunner, {
    'runner-key': true, 'runner-none': true, 'runner-unreported': true,
  });
  assert.equal(JSON.stringify(created.antigravityKeyAvailableByRunner).includes('test-key'), false);
  const updated = await h.service.update('owner-1', 'workspace-1', { env: { GEMINI_API_KEY: '' } });
  assert.deepEqual(updated.antigravityKeyAvailableByRunner, {
    'runner-key': true, 'runner-none': false, 'runner-unreported': false,
  });
});

test('a runner signed in with Google offers built-in Antigravity to every workspace without a key', async () => {
  const stored = { id: 'workspace-1', runnerId: null, env: null };
  const prisma = {
    runner: {
      findMany: async () => [
        { id: 'runner-google', ...OWNERS, engines: [{ engine: 'antigravity', installed: true, auth: 'yes', authSource: 'google' }] },
        // The probe could not reach Google this time: still offered, as session create still allows it.
        { id: 'runner-google-unread', ...OWNERS, engines: [{ engine: 'antigravity', installed: true, auth: 'unknown', authSource: 'google' }] },
        { id: 'runner-google-lapsed', ...OWNERS, engines: [{ engine: 'antigravity', installed: true, auth: 'no', authSource: 'google' }] },
        { id: 'runner-env-key', ...OWNERS, engines: [{ engine: 'antigravity', installed: true, auth: 'yes', authSource: 'env_key' }] },
      ],
    },
    workspace: { findFirst: async () => stored },
    $queryRaw: async () => [],
  };
  const read = await new WorkspacesService(prisma as never).get('owner-1', 'workspace-1');
  assert.deepEqual(read.antigravityKeyAvailableByRunner, {
    'runner-google': true,
    'runner-google-unread': true,
    'runner-google-lapsed': false,
    'runner-env-key': true,
  });
});

test('on a team’s runner built-in Antigravity is offered to the member who signed in to it there', async () => {
  const engines = [{
    engine: 'antigravity', installed: true, auth: 'yes', authSource: 'google',
    accounts: [
      { id: 'default', home: '/root/.orbit/antigravity/google', auth: 'yes' },
      { id: '9c8b7a6d', home: '/root/.orbit/antigravity-accounts/9c8b7a6d', auth: 'yes' },
    ],
  }];
  const prisma = {
    runner: { findMany: async () => [{ id: 'runner-team', ownerId: 'team', engines, logins: [{ engine: 'antigravity', slot: '9c8b7a6d', userId: 'alice' }] }] },
    workspace: { findFirst: async () => ({ id: 'workspace-1', runnerId: null, env: null }) },
    $queryRaw: async () => [],
  };
  const service = new WorkspacesService(prisma as never);
  const offered = async (person: string) => (await service.get('team', 'workspace-1', undefined, person)).antigravityKeyAvailableByRunner;
  assert.deepEqual([await offered('alice'), await offered('blair')], [{ 'runner-team': true }, { 'runner-team': false }]);
});

test('a Default removed from Orbit is no credential a workspace runs built-in Antigravity on', async () => {
  const stored = { id: 'workspace-1', runnerId: null, env: null };
  // Default signed in with Google, or running on the machine's Gemini key, beside one added Google account.
  const report = (authSource: 'google' | 'env_key', added: 'yes' | 'no') => [{
    engine: 'antigravity', installed: true, auth: 'yes', authSource,
    accounts: [
      { id: 'default', home: '/root/.orbit/antigravity/google', auth: authSource === 'google' ? 'yes' : 'no' },
      { id: '9c8b7a6d', home: '/root/.orbit/antigravity-accounts/9c8b7a6d', auth: added },
    ],
  }];
  const prisma = {
    runner: {
      findMany: async () => [
        { id: 'google-removed', ...OWNERS, engines: report('google', 'no'), defaultRemoved: ['antigravity'] },
        { id: 'key-removed', ...OWNERS, engines: report('env_key', 'no'), defaultRemoved: ['antigravity'] },
        { id: 'removed-added-signed-in', ...OWNERS, engines: report('env_key', 'yes'), defaultRemoved: ['antigravity'] },
        { id: 'google', ...OWNERS, engines: report('google', 'no'), defaultRemoved: [] },
        { id: 'key', ...OWNERS, engines: report('env_key', 'no'), defaultRemoved: [] },
      ],
    },
    workspace: { findFirst: async () => stored },
    $queryRaw: async () => [],
  };
  const read = await new WorkspacesService(prisma as never).get('owner-1', 'workspace-1');
  assert.deepEqual(read.antigravityKeyAvailableByRunner, {
    'google-removed': false,
    'key-removed': false,
    'removed-added-signed-in': true,
    google: true,
    key: true,
  });
});
