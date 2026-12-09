import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encryptSecret } from '../providers/provider-crypto';

import { sessionProviderExec, subagentPoolMember } from './session-provider-exec';

process.env.PROVIDER_SECRET_KEY ??= 'session-provider-exec-spec';
const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '44444444-4444-4444-8444-444444444444';

/** One session read as a SubAgent run on its parent's credential reads it, writing nothing. */
function tx(session: Record<string, unknown>) {
  return {
    session: {
      findUnique: async () => ({
        id: SESSION_ID,
        ownerId: OWNER_ID,
        model: 'claude-opus-5',
        usesRuntimeDefaultModel: true,
        assignedRunner: null,
        ...session,
      }),
      updateMany: async () => assert.fail('sessionProviderExec writes nothing'),
    },
    user: { findUnique: async () => ({ role: 'ADMIN' }) },
    modelProvider: { findFirst: async () => null },
  } as never;
}

const queue = {} as never;

test('a SubAgent routed onto a built-in engine runs on the session env laid over the workspace env', async () => {
  const envChangedAt = new Date('2026-11-13T08:00:00Z');
  const resolved = await sessionProviderExec(
    tx({
      provider: 'codex',
      providerBuiltin: true,
      engine: 'codex',
      env: { FOO: 'session', ONLY_SESSION: '1', ORBIT_X: 'never' },
      envChangedAt,
      workspace: { env: { FOO: 'workspace', ONLY_WORKSPACE: '1' } },
    }),
    queue,
    SESSION_ID,
    { engine: 'claude', provider: 'claude', model: 'claude-opus-5' },
  );

  assert.equal(resolved.refusal, undefined);
  assert.equal(resolved.exec?.env?.FOO, 'session');
  assert.equal(resolved.exec?.env?.ONLY_SESSION, '1');
  assert.equal(resolved.exec?.env?.ONLY_WORKSPACE, '1');
  assert.equal(resolved.exec?.env?.ORBIT_X, undefined);
  assert.equal(resolved.envChangedAt, envChangedAt);
});

const claudeSession = (claudeAccount: string | null) => ({
  provider: 'claude',
  providerBuiltin: true,
  engine: 'claude',
  claudeAccount,
  assignedRunner: {
    engines: [{
      engine: 'claude', installed: true, auth: 'yes',
      accounts: [
        { id: 'default', home: '/home/u/.claude', auth: 'yes' },
        { id: 'aaaaaaaa', name: 'A', home: '/home/u/.claude-aaaaaaaa', auth: 'yes' },
        { id: 'bbbbbbbb', name: 'B', home: '/home/u/.claude-bbbbbbbb', auth: 'yes' },
      ],
    }],
  },
  workspace: { env: {} },
});

test("a target with account B runs on B's CLAUDE_CONFIG_DIR and reports B", async () => {
  const target = { engine: 'claude', provider: 'claude', model: 'claude-opus-5' };
  const resolved = await sessionProviderExec(tx(claudeSession('aaaaaaaa')), queue, SESSION_ID, { ...target, account: 'bbbbbbbb' });
  assert.equal(resolved.exec?.env?.CLAUDE_CONFIG_DIR, '/home/u/.claude-bbbbbbbb');
  assert.equal(resolved.account, 'bbbbbbbb');
});

test("a target without an account is unchanged: the session's own account", async () => {
  const target = { engine: 'claude', provider: 'claude', model: 'claude-opus-5' };
  const resolved = await sessionProviderExec(tx(claudeSession('aaaaaaaa')), queue, SESSION_ID, target);
  assert.equal(resolved.exec?.env?.CLAUDE_CONFIG_DIR, '/home/u/.claude-aaaaaaaa');
  assert.equal(resolved.account, 'aaaaaaaa');
  const none = await sessionProviderExec(tx(claudeSession(null)), queue, SESSION_ID, target);
  assert.equal(none.exec?.env?.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(none.account, 'default');
});

test("a target with account 'default' runs on the runner's own sign-in, and an unreported id records default", async () => {
  const target = { engine: 'claude', provider: 'claude', model: 'claude-opus-5' };
  const asked = await sessionProviderExec(tx(claudeSession('aaaaaaaa')), queue, SESSION_ID, { ...target, account: 'default' });
  assert.equal(asked.exec?.env?.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(asked.account, 'default');
  const gone = await sessionProviderExec(tx(claudeSession('cccccccc')), queue, SESSION_ID, target);
  assert.equal(gone.exec?.env?.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(gone.account, 'default', 'an id the runner does not report runs on Default, and is recorded as such');
});



/** A Claude subscription-token provider row, as a pool member. */
function member(slug: string): Record<string, unknown> {
  return {
    id: `id-${slug}`, slug, label: slug, enabled: true, ownerId: OWNER_ID, runtime: 'claude',
    baseUrl: 'https://api.anthropic.com', apiKeyEnc: encryptSecret('sk-ant-oat01-spec'),
  };
}

test("a Claude pool's member is chosen per model: Fable runs on the member whose own Fable window has room", async () => {
  const members = [member('one'), member('two')].map((provider) => ({ provider, pausedUntil: null }));
  const db = {
    providerPool: { findFirst: async () => ({ id: 'pool', label: 'Team', engine: 'claude', ownKeyFirst: false, members }) },
  } as never;
  const future = new Date(Date.now() + 3 * 3600_000).toISOString();
  // Member one has the most general room but its Fable window is spent; member two has a little less overall.
  const usage: Record<string, unknown> = {
    'id-one': { fiveHour: { utilization: 10, resetsAt: future }, modelLimits: [{ model: 'Fable', utilization: 100, resetsAt: future, active: true }] },
    'id-two': { fiveHour: { utilization: 30, resetsAt: future }, modelLimits: [{ model: 'Fable', utilization: 20, resetsAt: future, active: true }] },
  };
  const planUsage = { snapshot: (row: { id: string }) => usage[row.id] ?? null, usageStanding: () => null } as never;
  const on = async (model: string | null) => {
    const chosen = await subagentPoolMember(db, OWNER_ID, 'team', planUsage, 'claude', model);
    return 'row' in chosen ? chosen.row.slug : chosen;
  };
  assert.equal(await on('claude-fable-5-2'), 'two');
  assert.equal(await on('claude-sonnet-5-5'), 'one', 'the general best for any other model');
  assert.equal(await on(null), 'one');
});
