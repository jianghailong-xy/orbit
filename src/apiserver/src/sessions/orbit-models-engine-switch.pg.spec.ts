/**
 * Continuing a stopped session on another engine (docs/limit-engine-switch-design.md) where Orbit's own models are
 * concerned (docs/orbit-models-design.md §7), on a real, fully migrated PostgreSQL:
 *
 *   (1) no session is switched onto Orbit's models: not for a person who never accepted them, not for one who did, and
 *       with them off the slug names nothing. Nothing is written and no gateway token is made.
 *   (2) a session they stopped goes on on the person's own engine, and leaves them behind: its token no longer opens the
 *       gateway, its claim carries none, and neither its spend nor a charge is the gateway's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/orbit-models-engine-switch.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { AgentProvider, ORBIT_MODELS_STOP_MESSAGES } from '@orbit/shared';
import { RunnerStatus } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { gatewayBooksSpend } from '../providers/key-gateway';
import {
  mintOrbitModelToken, ORBIT_MODEL_TOKEN_PREFIX, ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, ORBIT_MODELS_PROVIDER_SLUG,
} from '../providers/orbit-models';
import { acceptOrbitModelsCredit } from '../providers/orbit-models-credit';
import { OrbitModelsGatewayService } from '../providers/orbit-models-gateway.service';
import { QueueService } from '../queue/queue.service';
import { SESSION_ENGINE_SWITCH_V1 } from './engine-switch';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;
const STOPPED = 'ORBIT_MODELS_CREDIT_USED_UP';
const saved = [ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV].map((name) => [name, process.env[name]] as const);

let db: ReturnType<typeof prismaClientFor>;
let sessions: SessionsService;
let queue: QueueService;
let gateway: OrbitModelsGatewayService;

const scenario = (name: string, body: () => Promise<void>) => test(name, { skip: !URL }, body);

before(async () => {
  if (!URL) return;
  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = 'test-orbit-models-key';
  db = prismaClientFor(URL);
  const quiet = new Proxy({}, {
    get: (_t, name) => name === 'then' ? undefined : String(name).startsWith('drain') ? async () => [] : () => undefined,
  }) as never;
  queue = new QueueService(db as never, quiet);
  sessions = new SessionsService(db as never, queue, quiet);
  gateway = new OrbitModelsGatewayService(db as unknown as PrismaService, 'http://127.0.0.1:1');
});

after(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await db?.$disconnect();
});

interface Person { ownerId: string; runnerId: string; workspaceId: string }

/** A person with Claude Code signed in and OpenCode installed on their machine. */
async function person(): Promise<Person> {
  const p = { ownerId: randomUUID(), runnerId: randomUUID(), workspaceId: randomUUID() };
  await db.user.create({ data: { id: p.ownerId, email: `${p.ownerId}@orbit-switch.invalid`, name: 'switch', passwordHash: 'x' } });
  await db.runner.create({ data: {
    id: p.runnerId, ownerId: p.ownerId, name: `switch-${p.runnerId}`, tokenHash: p.runnerId, status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date(),
    capabilitiesReportedAt: new Date(), capabilities: [SESSION_ENGINE_SWITCH_V1, 'session-handoff/v1', 'provider:opencode'],
    engines: [
      { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/h/.claude', auth: 'yes' }] },
      { engine: 'opencode', installed: true, auth: 'unknown' },
    ],
  } as never });
  await db.workspace.create({ data: { id: p.workspaceId, ownerId: p.ownerId, runnerId: p.runnerId, name: 'switch', workDir: '/srv/switch', enabled: true } });
  await db.workspaceMachine.create({ data: { workspaceId: p.workspaceId, ownerId: p.ownerId, runnerId: p.runnerId, workDir: '/srv/switch' } });
  return p;
}

const ON_CLAUDE = { provider: 'claude', engine: 'claude', model: 'claude-fable-5-2', error: 'You have reached your usage limit.' };
const ON_ORBIT = {
  provider: ORBIT_MODELS_PROVIDER_SLUG, engine: 'opencode', model: 'deepseek-flash', error: ORBIT_MODELS_STOP_MESSAGES[STOPPED], failureCode: STOPPED,
};

/** A conversation of theirs, running. */
async function running(p: Person, on: object): Promise<string> {
  const id = randomUUID();
  await db.session.create({ data: {
    id, ownerId: p.ownerId, creatorId: p.ownerId, requestedById: p.ownerId, workspaceId: p.workspaceId, assignedRunnerId: p.runnerId,
    title: 'A conversation', prompt: 'opening', providerBuiltin: true, runtimeSessionId: `native-${id}`, numTurns: 1,
    startedAt: new Date(Date.now() - 60_000), openedBy: 'PERSON', dispatchOrigin: 'USER', turnState: 'IN_FLIGHT', ...on, error: null, failureCode: null,
  } as never });
  await db.conversationTurn.create({ data: {
    sessionId: id, seq: 1, clientTurnId: randomUUID(), kind: 'message', content: 'finish the tests', status: 'ANSWERED', deliveredAt: new Date(), answeredAt: new Date(),
  } });
  return id;
}

/** …and stopped by the limit of what it runs on. */
const stop = (id: string, on: { error: string; failureCode?: string }) => db.session.update({ where: { id }, data: {
  turnState: null, finishedAt: new Date(), lastTurnOutcome: 'FAILED', error: on.error, failureCode: on.failureCode ?? 'USAGE_LIMIT',
} });

const row = (id: string) => db.session.findUniqueOrThrow({ where: { id } });
const switchTo = (p: Person, id: string, identity: object) =>
  sessions.resume(p.ownerId, id, { content: 'go on', clientTurnId: randomUUID(), switchEngine: true, ...identity } as never);

scenario("(1) no session is switched onto Orbit's models", async () => {
  const refuses = async (p: Person, id: string, says: (e: any) => void) => {
    const was = await row(id);
    await assert.rejects(
      () => switchTo(p, id, { engine: 'opencode', provider: ORBIT_MODELS_PROVIDER_SLUG, model: 'deepseek-flash' }),
      (e: any) => { says(e); return true; },
    );
    assert.deepEqual(await row(id), was);
    assert.equal(await db.orbitModelToken.count({ where: { sessionId: id } }), 0);
  };
  const stranger = await person();
  const theirs = await running(stranger, ON_CLAUDE);
  await stop(theirs, ON_CLAUDE);
  await refuses(stranger, theirs, (e) => assert.equal(e.getResponse().code, 'ORBIT_MODELS_CREDIT_NONE'));

  const accepted = await person();
  await acceptOrbitModelsCredit(db as unknown as PrismaService, accepted.ownerId, new Date());
  const id = await running(accepted, ON_CLAUDE);
  await stop(id, ON_CLAUDE);
  await refuses(accepted, id, (e) => assert.equal(e.getResponse().code, 'ENGINE_SWITCH_TARGET_UNAVAILABLE'));

  delete process.env[ORBIT_MODELS_FLAG];
  try {
    await refuses(accepted, id, (e) => { assert.equal(e.getStatus(), 400); assert.match(e.message, /orbit-models/); });
  } finally {
    process.env[ORBIT_MODELS_FLAG] = 'true';
  }
});

scenario('(2) a session they stopped leaves them behind on the engine it goes on with', async () => {
  const p = await person();
  await acceptOrbitModelsCredit(db as unknown as PrismaService, p.ownerId, new Date());
  const id = await running(p, ON_ORBIT);
  const token = await mintOrbitModelToken(db, await row(id), new Date());
  const caller = await gateway.caller(token);
  assert.ok(caller && typeof caller === 'object' && caller.sessionId === id, 'while it runs on them its token opens the gateway');
  assert.equal(await gatewayBooksSpend(db, await row(id)), true);
  await stop(id, ON_ORBIT);

  await switchTo(p, id, { engine: 'claude', provider: 'claude', model: 'claude-fable-5-2' });
  const now = await row(id);
  assert.deepEqual([now.engine, now.provider, now.model, now.runtimeSessionId], ['claude', 'claude', 'claude-fable-5-2', null]);

  const job = await queue.claimSessionForRunner({
    id: p.runnerId, supportedProviders: [AgentProvider.CLAUDE, AgentProvider.OPENCODE], onlySessionIds: [id],
  });
  assert.equal(job?.provider, 'claude');
  assert.doesNotMatch(JSON.stringify(job), new RegExp(`${ORBIT_MODEL_TOKEN_PREFIX}|api/gw/models`), 'its engine is handed nothing of theirs');
  assert.equal(await db.orbitModelToken.count({ where: { sessionId: id } }), 1, 'and no token was made for it');
  assert.equal(await gateway.caller(token), null, 'the one it had opens nothing, though the session runs again');
  assert.equal(await gatewayBooksSpend(db, await row(id)), false, 'its spend is its own account\'s again');
  assert.equal(await db.orbitModelUsage.count({ where: { accountId: p.ownerId } }), 0);
});
