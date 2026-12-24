/**
 * runner_list's engines (GET /api/runner/runners): an engine's `auth` is whether any of its accounts is signed in
 * (engineSignIn), not Default's alone, and where the accounts disagree each is listed by its Orbit label, never its
 * email. The heartbeat's and the web API's own `auth` stay Default's (runner-runners.pg.spec.ts holds the rest).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunnerRunnersController } from './runner-runners.controller';

const NOW = new Date();

function listed(engines: unknown, extra: Record<string, unknown> = {}) {
  const record = {
    id: 'runner-1', name: 'DeriendeMacBook-Pro.local', displayName: null, status: 'ONLINE', version: '0.2.3', maxConcurrent: 4,
    lastHeartbeatAt: NOW, presence: null, capabilities: [], engines, accountPauses: null, defaultRemoved: null,
    accountNames: { claude: { aaa6d87a: 'Account 4' } }, _count: { workspaces: 1 }, ownerId: 'owner-1', logins: [], ...extra,
  };
  const controller = new RunnerRunnersController(
    { runner: { findMany: async () => [record] }, session: { findUnique: async () => ({ requestedById: 'owner-1', turns: [] }) } } as never,
    { assert: async () => undefined } as never,
  );
  return controller.listRunners({ ownerId: 'owner-1' } as never, 'session-1', 'token-1');
}

test('only a non-default account signed in: the engine is signed in, and each account is named by its label', async () => {
  const [runner] = await listed([{
    engine: 'claude', installed: true, auth: 'no',
    accounts: [
      { id: 'default', home: '/Users/d/.claude', auth: 'no' },
      { id: 'aaa6d87a', name: 'derien@example.com', home: '/Users/d/.orbit/claude/aaa6d87a', auth: 'yes' },
    ],
  }]);
  assert.deepEqual(runner.engines, [{
    engine: 'claude', auth: 'yes',
    accounts: [{ label: 'Default', auth: 'no' }, { label: 'Account 4', auth: 'yes' }],
  }]);
  assert.equal(JSON.stringify(runner).includes('@'), false, 'no email reaches the answer');
});

test('accounts that agree are not listed; an engine without accounts reads as before', async () => {
  const [runner] = await listed([
    {
      engine: 'claude', installed: true, auth: 'yes',
      accounts: [
        { id: 'default', home: '/Users/d/.claude', auth: 'yes' },
        { id: 'aaa6d87a', home: '/Users/d/.orbit/claude/aaa6d87a', auth: 'yes' },
      ],
    },
    { engine: 'codex', installed: true, auth: 'no' },
    { engine: 'kimi', installed: false, auth: 'no' },
  ]);
  assert.deepEqual(runner.engines, [{ engine: 'claude', auth: 'yes' }, { engine: 'codex', auth: 'no' }]);
});

test('every account signed out reads no; a Default removed from Orbit is left out', async () => {
  const both = (own: string, added: string) => [{
    engine: 'claude', installed: true, auth: own,
    accounts: [
      { id: 'default', home: '/Users/d/.claude', auth: own },
      { id: 'aaa6d87a', home: '/Users/d/.orbit/claude/aaa6d87a', auth: added },
    ],
  }];
  assert.deepEqual((await listed(both('no', 'no')))[0].engines, [{ engine: 'claude', auth: 'no' }]);
  assert.deepEqual((await listed(both('yes', 'no'), { defaultRemoved: ['claude'] }))[0].engines, [{ engine: 'claude', auth: 'no' }],
    'only the account Orbit uses is counted');
});
