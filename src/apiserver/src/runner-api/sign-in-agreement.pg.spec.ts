/**
 * Every reader that asks "can a run start on this engine's own sign-in here?" answers the same, on a real PostgreSQL:
 * provider_list(workspace), a remote delegate to the workspace, the auto-run hold (signedOutGate), Fix with an agent
 * (agentFixesOf) and session creation (SessionsService.create). Each row of the table is a runner whose engine reports
 * several accounts, as Derien's Mac did on 2026-12-17: Default signed out, "Account 4" signed in. provider_list then
 * called Claude signed out while every session started fine on Account 4.
 *
 * The one deliberate exception is an offline runner: routing (provider_list, delegate) judges it by its last report,
 * while creation queues a session for a machine that is coming back, so the auto-run hold and creation let it through,
 * and Fix with an agent refuses it for being offline, not for a sign-in.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/sign-in-agreement.pg.spec.ts
 *
 * Not destructive: every row belongs to an owner this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { AGENT_FIX_RUNNER_SELECT, agentFixesOf } from '../runners/attention-fix';
import { isEngineSignedOut } from '../sessions/engine-signin-preflight';
import { SessionsService } from '../sessions/sessions.service';
import { subagentCandidateRefusal } from '../tasks/model-routing';
import { TasksService } from '../tasks/tasks.service';
import { subagentRouteInput } from './subagent-route';
import { workspaceProviderView } from './workspace-providers';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

type Auth = 'yes' | 'no' | 'unknown';
type Consumer = 'provider_list' | 'delegate' | 'autoRunHold' | 'attentionFix' | 'create';
const CONSUMERS: Consumer[] = ['provider_list', 'delegate', 'autoRunHold', 'attentionFix', 'create'];

interface Fixture {
  name: string;
  engine: 'claude' | 'codex';
  defaultAuth: Auth;
  otherAuth: Auth;
  /** The workspace's account choice for the engine; absent: Automatic. */
  pin?: string;
  defaultRemoved?: boolean;
  env?: Record<string, string>;
  offline?: boolean;
  /** Whether a run can start on the engine's own sign-in, as every consumer should answer it. */
  canRun: boolean;
  /** The consumers that answer otherwise, on purpose, and why. */
  except?: Partial<Record<Consumer, string>>;
}

const OFFLINE_QUEUES = 'an offline runner: creation queues the session, and the preflight lets it through';

const TABLE: Fixture[] = [
  { name: 'Claude: Default signed out, Account 4 signed in, Automatic', engine: 'claude', defaultAuth: 'no', otherAuth: 'yes', canRun: true },
  { name: 'Codex: Default signed out, Account 4 signed in, Automatic', engine: 'codex', defaultAuth: 'no', otherAuth: 'yes', canRun: true },
  { name: 'every account signed out', engine: 'claude', defaultAuth: 'no', otherAuth: 'no', canRun: false },
  { name: 'pinned to the signed-out Default', engine: 'claude', defaultAuth: 'no', otherAuth: 'yes', pin: 'default', canRun: false },
  { name: 'pinned to the signed-in Account 4', engine: 'claude', defaultAuth: 'no', otherAuth: 'yes', pin: 'aaa6d87a', canRun: true },
  { name: 'pinned to a signed-out Account 4', engine: 'codex', defaultAuth: 'yes', otherAuth: 'no', pin: 'aaa6d87a', canRun: false },
  {
    name: 'Default removed from Orbit, still reported signed out', engine: 'claude', defaultAuth: 'no', otherAuth: 'yes',
    defaultRemoved: true, canRun: true,
  },
  {
    name: 'a credential in the workspace env', engine: 'claude', defaultAuth: 'no', otherAuth: 'no',
    env: { ANTHROPIC_API_KEY: 'sk-ant-agreement' }, canRun: true,
  },
  {
    name: 'offline, every account last seen signed out', engine: 'claude', defaultAuth: 'no', otherAuth: 'no', offline: true,
    canRun: false,
    except: {
      autoRunHold: OFFLINE_QUEUES,
      create: OFFLINE_QUEUES,
      attentionFix: 'refused for being offline, which is not a sign-in refusal',
    },
  },
];

test('every reader of an engine sign-in agrees on a runner with several accounts', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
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
  const prisma = db as unknown as PrismaService;
  const publishes = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const sessions = new SessionsService(prisma, { notifySessionQueued: () => undefined } as unknown as QueueService, publishes);
  const tasks = new TasksService(prisma, sessions, publishes);
  const signedOutGate = (tasks as unknown as {
    signedOutGate(rows: Array<{
      id: string; ownerId: string; personId: string; assignee: { provider: string; login: boolean; runnerId: string; workspaceId: string };
    }>):
      Promise<Map<string, unknown>>;
  }).signedOutGate.bind(tasks);

  let n = 0;
  async function seed(f: Fixture) {
    n += 1;
    const ownerId = randomUUID();
    await db.user.create({ data: { id: ownerId, email: `sign-in-agreement-${RUN}-${n}@spec.invalid`, name: 'Owner', passwordHash: 'x' } });
    // A runner last heard from yesterday is offline (runnerIsOnline); it has no presence row of its own here.
    const beat = f.offline ? new Date(Date.now() - 86_400_000) : new Date();
    const runner = await db.runner.create({
      data: {
        id: randomUUID(), ownerId, name: `mac-${RUN}-${n}`, tokenHash: sha256(`sign-in-agreement-${randomUUID()}`),
        status: 'ONLINE', lastHeartbeatAt: beat, capabilities: [], capabilitiesReportedAt: new Date(), maxConcurrent: 4,
        engines: [{
          engine: f.engine, installed: true, version: '1.0.0', auth: f.defaultAuth,
          accounts: [
            { id: 'default', auth: f.defaultAuth, home: `/Users/d/.${f.engine}` },
            { id: 'aaa6d87a', auth: f.otherAuth, home: `/Users/d/.orbit/${f.engine}/aaa6d87a` },
          ],
        }],
        accountNames: { [f.engine]: { aaa6d87a: 'Account 4' } },
        ...(f.defaultRemoved ? { defaultRemoved: [f.engine] } : {}),
      },
    });
    const workDir = `/work/agreement-${n}`;
    const workspace = await db.workspace.create({
      data: {
        id: randomUUID(), ownerId, runnerId: runner.id, name: `agreement-${RUN}-${n}`, enabled: true, workDir,
        ...(f.env ? { env: f.env } : {}),
        ...(f.pin ? { [`${f.engine}Account`]: f.pin } : {}),
      },
    });
    await db.workspaceMachine.create({ data: { workspaceId: workspace.id, ownerId, runnerId: runner.id, workDir } });
    // The workspace's sessions start on the engine's own sign-in (the seed provider_list and Fix with an agent read).
    await db.session.create({
      data: {
        id: randomUUID(), ownerId, creatorId: ownerId, workspaceId: workspace.id, assignedRunnerId: runner.id,
        title: 'earlier', prompt: 'hello', provider: f.engine, providerBuiltin: true, engine: f.engine,
        turnState: null, numTurns: 1, dispatchOrigin: 'USER', startsTaskWork: false, costUsd: 0,
      },
    });
    return { ownerId, runnerId: runner.id, workspaceId: workspace.id };
  }

  /** Each consumer's answer to "can a run start on the engine's own sign-in here?". */
  async function answers(f: Fixture): Promise<Record<Consumer, boolean>> {
    const { ownerId, runnerId, workspaceId } = await seed(f);
    const view = await workspaceProviderView(db, { ownerId, requestedById: ownerId, workspace: workspaceId });
    const pair = view.pairs.find((p) => p.provider === f.engine && p.engine === f.engine);
    assert.ok(pair, `${f.engine} is listed`);
    // planRemoteSubagent's input for the workspace, and its check of a named candidate.
    const input = await subagentRouteInput(db, {
      ownerId, requestedById: ownerId, responsibleId: null, workspaceId, runnerId,
      dto: { toolUseId: 'toolu_01Agreement', type: 'general', definitionSource: 'builtin' },
      parent: { engine: f.engine, provider: f.engine, model: '', effort: null },
      runnerLabel: `agreement-${n}'s runner`, strictNamedModel: true,
    });
    const delegateRefusal = subagentCandidateRefusal(input, f.engine, f.engine);
    const held = await signedOutGate([{ id: 'probe', ownerId, personId: ownerId, assignee: { provider: f.engine, login: true, runnerId, workspaceId } }]);
    const fixRunner = await db.runner.findFirstOrThrow({ where: { id: runnerId }, select: AGENT_FIX_RUNNER_SELECT });
    const fix = (await agentFixesOf(db, ownerId, ownerId, [fixRunner])).get(runnerId);
    let created = true;
    try {
      await sessions.create(ownerId, { workspaceId, prompt: 'Explain this repository', provider: f.engine } as never);
    } catch (error) {
      if (!isEngineSignedOut(error)) throw error;
      created = false;
    }
    t.diagnostic(`${f.name}: provider_list ${pair.usable ? 'usable' : `"${pair.reason}"`}; delegate ${delegateRefusal ?? 'ok'}; ` +
      `fix ${fix?.blocked?.code ?? 'ok'}`);
    return {
      provider_list: pair.usable,
      delegate: delegateRefusal === null,
      autoRunHold: !held.has('probe'),
      attentionFix: fix?.blocked?.code !== 'engineSignedOut',
      create: created,
    };
  }

  for (const f of TABLE) {
    await t.test(f.name, async () => {
      const got = await answers(f);
      for (const consumer of CONSUMERS) {
        const expected = f.except?.[consumer] ? !f.canRun : f.canRun;
        assert.equal(got[consumer], expected,
          `${consumer} says ${got[consumer] ? 'it can run' : 'it cannot'}${f.except?.[consumer] ? ` (${f.except[consumer]})` : ''}`);
      }
    });
  }
});
