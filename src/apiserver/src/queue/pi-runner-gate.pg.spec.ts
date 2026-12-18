import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { RunnerStatus } from '@prisma/client';
import { AgentProvider, PermissionMode, RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import { newTerminalResumeHandoffOwner } from '../common/session-inbox-fence';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { PI_MODELS_JSON_VAR } from '../providers/custom-provider';
import { encryptSecret } from '../providers/provider-crypto';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { PI_RUNNER_UPGRADE_ERROR } from '../runner-api/runner-provider-support';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { wordOf } from '../test-support/session-word';
import { QueueService } from './queue.service';

/**
 * Migration 2304's runner gate against a real server, through the real claim, reclaim and lease routes:
 * a PI session (whether built-in `~/.pi/agent` or on a BYOK key) is claimed, reclaimed and leased only
 * by a runner whose request AND persisted heartbeat declare `pi`, and no API replica that does not know
 * PI (`orbit.runner_supports_pi`) can claim or lease one by raw SQL.
 */

const URL = process.env.COORDINATOR_PG_URL;
const LEGACY = [
  AgentProvider.CLAUDE, AgentProvider.CODEX, AgentProvider.KIMI, AgentProvider.OPENCODE,
  AgentProvider.ANTIGRAVITY, AgentProvider.DSH, AgentProvider.CURSOR, AgentProvider.GROK,
];
const CURRENT = [...LEGACY, AgentProvider.PI];
const UPGRADE = /Pi requires a newer Orbit runner/;

const BEFORE_0414: Record<string, string> = {
  'orbit.runner_supports_opencode': '1', 'orbit.runner_supports_antigravity': '1', 'orbit.runner_supports_dsh': '1',
};
const BEFORE_2304: Record<string, string> = {
  ...BEFORE_0414,
  'orbit.claim_reads_session_engine': '1',
  'orbit.runner_supports_cursor': '1',
  'orbit.runner_supports_grok': '1',
};
const CURRENT_REPLICA: Record<string, string> = { ...BEFORE_2304, 'orbit.runner_supports_pi': '1' };

test('P1 Pi runner gate on PostgreSQL', { timeout: 300_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  process.env.PROVIDER_SECRET_KEY ??= 'pi-runner-gate-test-key';
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL);
  t.after(async () => { await db.$disconnect(); await sql.end(); });

  const realtime = {
    publish: () => {}, publishSessionUpdated: () => {}, publishSessionCreated: () => {},
    publishQueuedTurnsChanged: () => {}, publishForUser: () => {}, publishForAllUsers: () => {},
    notifyInbox: () => {}, drainCancellations: async () => [], drainMergeRequests: async () => [],
    drainCommitRequests: async () => [], drainArtifactRequests: async () => [],
  } as unknown as RealtimeService;
  const queue = new QueueService(db as unknown as PrismaService, realtime);
  const api = new RunnerApiController(
    db as never, queue as never, realtime as never, {} as never,
    { issue: async () => 'orchestration-credential' } as never, {} as never,
  );

  async function fixture(maxConcurrent = 8) {
    const ownerId = randomUUID();
    const id = randomUUID();
    const workspaceId = randomUUID();
    await db.user.create({ data: { id: ownerId, email: `pi-${ownerId}@gate.invalid`, name: 'pi', passwordHash: 'x' } });
    await db.runner.create({ data: { id, ownerId, name: 'pi', tokenHash: `x-${id}`, status: RunnerStatus.ONLINE, maxConcurrent } });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId: id, name: 'pi', enabled: true, workDir: '/tmp/pi-gate' } });
    const runner = { id, ownerId, version: null };
    const beat = (providers?: readonly AgentProvider[]) => api.heartbeat(
      runner, { status: RunnerStatus.ONLINE, idleCapacity: 1 } as never, undefined, providers?.join(','),
    );
    const session = async (opts: { provider?: string; providerBuiltin?: boolean; engine?: string | null; model?: string | null; status?: RunStatus } = {}) =>
      (await db.session.create({ data: {
        title: 'pi', prompt: '', ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: id,
        provider: opts.provider ?? AgentProvider.PI,
        providerBuiltin: opts.providerBuiltin ?? true,
        engine: opts.engine === undefined ? AgentProvider.PI : opts.engine,
        turnState: turnStateOfWord(opts.status ?? RunStatus.PENDING), usesRuntimeDefaultModel: true,
        model: opts.model === undefined ? 'anthropic/claude-opus-5' : opts.model,
        permissionMode: PermissionMode.AUTO,
      } })).id;
    const claim = (providers?: readonly AgentProvider[]) => queue.claimSessionForRunner({ id, supportedProviders: providers });
    const reclaim = (providers?: readonly AgentProvider[]) => api.reclaim(runner, providers?.join(','));
    const poll = (providers?: readonly AgentProvider[]) => {
      const res = { once: (_event: string, close: () => void) => setTimeout(close, 100) };
      return api.claim(runner, providers?.join(','), res as never);
    };
    return { ownerId, runner, beat, session, claim, reclaim, poll };
  }
  const row = (id: string) => db.session.findUniqueOrThrow({ where: { id } });

  async function rawUpdate(id: string, assignment: string, settings: Record<string, string> = {}) {
    await sql.query('BEGIN');
    try {
      for (const [name, value] of Object.entries(settings)) {
        await sql.query('SELECT set_config($1, $2, true)', [name, value]);
      }
      const result = await sql.query(`UPDATE "session" SET ${assignment} WHERE id = $1 RETURNING id`, [id]);
      await sql.query('COMMIT');
      return result.rowCount;
    } catch (error) {
      await sql.query('ROLLBACK');
      throw error;
    }
  }

  await t.test('P1 a runner without provider:pi cannot claim a Pi session (built-in or BYOK)', async () => {
    const f = await fixture();
    const id = await f.session();
    assert.equal(await f.claim(CURRENT), null, 'the header cannot substitute for a missing heartbeat');
    await f.beat(CURRENT);
    for (const declaration of [undefined, LEGACY]) {
      assert.equal(await f.poll(declaration), null);
      assert.equal(wordOf(await row(id)), RunStatus.PENDING);
      assert.equal((await row(id)).error, PI_RUNNER_UPGRADE_ERROR);
    }
    assert.equal(await f.claim(LEGACY), null);
    const job = await f.claim(CURRENT);
    assert.equal(job?.sessionId, id);
    assert.equal(job?.provider, AgentProvider.PI);
    assert.equal(job?.agent.provider, AgentProvider.PI);
    assert.equal(wordOf(await row(id)), RunStatus.RUNNING);
    assert.equal((await row(id)).error, null, 'the claim clears the upgrade notice');

    // A PI session backed by a BYOK key synthesizes ORBIT_PI_MODELS_JSON and still obeys the PI runner gate.
    const byokSlug = `pi-byok-${randomUUID().slice(0, 8)}`;
    await db.modelProvider.create({
      data: {
        ownerId: f.ownerId,
        slug: byokSlug,
        label: 'Pi BYOK',
        runtime: 'codex',
        presetSlug: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKeyEnc: encryptSecret('sk-pi-test-key'),
        // A key with no model of its own is refused at dispatch (docs/mocks/provider-key-no-models).
        models: [{ value: 'gpt-5.5', label: 'GPT-5.5' }],
        enabled: true,
      },
    });
    const byokSession = await f.session({
      provider: byokSlug,
      providerBuiltin: false,
      engine: AgentProvider.PI,
      model: 'gpt-5.1',
    });
    assert.equal(await f.claim(LEGACY), null);
    const byokJob = await f.claim(CURRENT);
    assert.equal(byokJob?.sessionId, byokSession);
    assert.equal(byokJob?.provider, AgentProvider.PI);
    assert.equal(byokJob?.agent.model, `orbit-${byokSlug}/gpt-5.1`);
    const modelsJson = JSON.parse(byokJob?.agent.env?.[PI_MODELS_JSON_VAR] ?? '{}');
    assert.equal(modelsJson.providers?.[`orbit-${byokSlug}`]?.api, 'openai-responses');
    assert.equal(modelsJson.providers?.[`orbit-${byokSlug}`]?.baseUrl, 'https://api.openai.com/v1');
  });

  await t.test('P1 a runner without provider:pi cannot reclaim or lease a Pi session', async () => {
    const f = await fixture();
    const id = await f.session({ status: RunStatus.AWAITING_INPUT });
    await f.beat(LEGACY);
    assert.ok(!(await f.reclaim(CURRENT)).sessions.some((s) => s.sessionId === id));
    await f.beat(CURRENT);
    assert.ok(!(await f.reclaim(LEGACY)).sessions.some((s) => s.sessionId === id));
    const reclaimed = (await f.reclaim(CURRENT)).sessions.find((s) => s.sessionId === id);
    assert.equal(reclaimed?.provider, AgentProvider.PI);

    const pending = await f.session();
    assert.equal((await f.claim(CURRENT))?.sessionId, pending);
    const owner = randomUUID();
    const takeover = (leaseOwner: string, expectedLeaseOwner: string | null, providers?: readonly AgentProvider[]) =>
      api.takeoverLeases(f.runner, pending, { leaseOwner, expectedLeaseOwner } as never, providers?.join(','));
    await assert.rejects(() => takeover(owner, null, LEGACY), UPGRADE);
    await f.beat(LEGACY);
    await assert.rejects(() => takeover(owner, null, CURRENT), UPGRADE);
    await f.beat(CURRENT);
    await takeover(owner, null, CURRENT);
    assert.equal((await row(pending)).inboxLeaseOwner, owner);

    const activation = { leaseOwner: owner, leaseGeneration: randomUUID() };
    await assert.rejects(() => api.activateLeases(f.runner, pending, activation, LEGACY.join(',')), UPGRADE);
    await api.activateLeases(f.runner, pending, activation, CURRENT.join(','));
    assert.equal((await row(pending)).inboxLeaseGeneration, activation.leaseGeneration);
  });

  await t.test('P1 an API replica that does not know Pi cannot claim or lease a Pi session by raw SQL', async () => {
    const f = await fixture();
    await f.beat(CURRENT);
    for (const engine of [AgentProvider.PI, null]) {
      const id = await f.session({ engine });
      assert.equal(await rawUpdate(id, "turn_state = 'IN_FLIGHT'", BEFORE_0414), 0);
      assert.equal(await rawUpdate(id, "turn_state = 'IN_FLIGHT'", BEFORE_2304), 0);
      assert.equal(await rawUpdate(id, "turn_state = 'IN_FLIGHT'", CURRENT_REPLICA), 1);

      const leaseOwner = randomUUID();
      const generation = randomUUID();
      assert.equal(await rawUpdate(id, `inbox_lease_owner = '${leaseOwner}'::uuid`, BEFORE_2304), 0);
      assert.equal(await rawUpdate(id, `inbox_lease_generation = '${generation}'::uuid`, BEFORE_2304), 0);
      assert.equal(await rawUpdate(id, `inbox_lease_owner = '${leaseOwner}'::uuid`, CURRENT_REPLICA), 1);
      assert.equal(await rawUpdate(id, `inbox_lease_generation = '${generation}'::uuid`, CURRENT_REPLICA), 1);

      assert.equal(await rawUpdate(id, 'inbox_lease_owner = NULL, inbox_lease_generation = NULL'), 1);
      assert.equal(await rawUpdate(id, "turn_state = NULL, finished_at = now()"), 1);
      const handoff = newTerminalResumeHandoffOwner();
      assert.equal(
        await rawUpdate(id, `turn_state = 'QUEUED', finished_at = NULL, inbox_lease_owner = '${handoff}'::uuid`),
        1,
      );
      assert.equal(await rawUpdate(id, "turn_state = 'IN_FLIGHT'", BEFORE_2304), 0);
      await rawUpdate(id, "turn_state = NULL, finished_at = now(), inbox_lease_owner = NULL");
    }
  });
});
