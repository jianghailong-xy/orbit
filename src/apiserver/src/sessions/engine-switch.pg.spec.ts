/**
 * Continuing a stopped session on another engine (docs/limit-engine-switch-design.md), against a real, fully migrated
 * PostgreSQL. Held to:
 *
 *   (1) the switch: one write moves engine, credential, model and accounts, clears the runtime session id and sets the
 *       seed; the branch and the checkout's columns stay; the failed message goes out again and the line says so;
 *   (2) the claim hands a seeded Claude session over to be resumed, and Claude opening that conversation spends the seed;
 *       another engine is claimed with the seed and no id;
 *   (3) every refusal writes nothing: without switchEngine, while the session is held, a task's or coordinator's
 *       session, an old runner, an engine signed out there or an account out of quota;
 *   (4) a replay of a switch that went through is the same turn;
 *   (5) the database refuses an engine changed without a new conversation.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/engine-switch.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { AgentProvider, ENGINE_CLI_NAMES, RunEventType } from '@orbit/shared';
import { RunnerStatus } from '@prisma/client';

import { prismaClientFor } from '../prisma/prisma-client';
import { QueueService } from '../queue/queue.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { AutoRetryService } from './auto-retry.service';
import { SESSION_ENGINE_SWITCH_V1 } from './engine-switch';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;
const ownerId = randomUUID();
const runnerId = randomUUID();
const workspaceId = randomUUID();
const CAPABILITIES = [SESSION_ENGINE_SWITCH_V1, 'session-handoff/v1', 'session-codex-steer-v1'];
const ENGINES = (codex = 'yes') => [
  { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/h/.claude', auth: 'yes' }] },
  { engine: 'codex', installed: true, auth: codex, accounts: [{ id: 'default', home: '/h/.codex', auth: codex }] },
  { engine: 'antigravity', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/h/.gemini', auth: 'yes' }] },
];

let db: ReturnType<typeof prismaClientFor>;
let sessions: SessionsService;
let retry: AutoRetryService;
let queue: QueueService;
let api: RunnerApiController;

const scenario = (name: string, body: () => Promise<void>) => test(name, { skip: !URL }, body);

before(async () => {
  if (!URL) return;
  db = prismaClientFor(URL);
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@engine-switch.invalid`, name: 'switch', passwordHash: 'x' } });
  await db.runner.create({ data: {
    id: runnerId, ownerId, name: `switch-${runnerId}`, displayName: 'studio', tokenHash: runnerId, status: RunnerStatus.ONLINE,
    lastHeartbeatAt: new Date(), capabilitiesReportedAt: new Date(), capabilities: CAPABILITIES, engines: ENGINES(),
  } as never });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'switch', workDir: '/srv/switch', enabled: true, enableWorktree: true } });
  await db.workspaceMachine.create({ data: { workspaceId, ownerId, runnerId, workDir: '/srv/switch' } });
  const quiet = new Proxy({}, {
    get: (_t, name) => name === 'then' ? undefined : String(name).startsWith('drain') ? async () => [] : () => undefined,
  }) as never;
  queue = new QueueService(db as never, quiet);
  sessions = new SessionsService(db as never, queue, quiet);
  retry = new AutoRetryService(db as never, sessions, quiet);
  api = new RunnerApiController(db as never, queue as never, quiet, {} as never, { issue: async () => 'credential' } as never, {} as never);
});

after(async () => { await db?.$disconnect(); });

/** A Gemini session its limit stopped with the work uncommitted, and a retry armed. */
async function limited(extra: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await db.session.create({ data: {
    id, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: 'Limited', prompt: 'opening',
    provider: 'antigravity', providerBuiltin: true, engine: 'antigravity', model: 'gemini-carbon', effort: 'high',
    permissionMode: 'acceptEdits', runtimeSessionId: `agy-${id}`, numTurns: 2, turnState: null, endReason: null,
    startedAt: new Date(Date.now() - 60_000), finishedAt: new Date(), lastTurnOutcome: 'FAILED',
    error: 'You have reached your usage limit.', retryAt: new Date(Date.now() + 7_200_000), openedBy: 'PERSON',
    dispatchOrigin: 'USER', branch: `orbit/limited-${id.slice(0, 6)}`, worktreeDirty: true, antigravityAccount: 'default', antigravityAccountPinned: true,
    ...extra,
  } as never });
  const turn = await db.conversationTurn.create({ data: {
    sessionId: id, seq: 1, clientTurnId: randomUUID(), kind: 'message', content: 'finish the tests', status: 'ANSWERED', deliveredAt: new Date(), answeredAt: new Date(),
  } });
  await db.runEvent.createMany({ data: [
    { sessionId: id, seq: 1, type: RunEventType.USER, payload: { text: 'finish the tests' }, turnId: turn.id },
    { sessionId: id, seq: 2, type: RunEventType.ERROR, payload: { message: 'You have reached your usage limit.' }, turnId: turn.id },
  ] as never });
  return id;
}
const row = (id: string) => db.session.findUniqueOrThrow({ where: { id } });
const claude = { engine: 'claude', provider: 'claude', model: 'claude-fable-5-2', switchEngine: true };
/** The claim, and its runner having taken the process over, so its events carry no lease here. */
const claim = async (id: string) => {
  const job = await queue.claimSessionForRunner({
    id: runnerId, supportedProviders: [AgentProvider.CLAUDE, AgentProvider.CODEX, AgentProvider.ANTIGRAVITY], onlySessionIds: [id],
  });
  await db.session.update({ where: { id }, data: { inboxLeaseOwner: null } });
  return job;
};
const offered = async (id: string) => ((await sessions.get(ownerId, id)) as { canSwitchEngine?: boolean }).canSwitchEngine;
const event = (id: string, seq: number, payload: object) => api.events({ id: runnerId }, id, {
  events: [{ seq, type: RunEventType.SYSTEM, ts: new Date().toISOString(), payload }],
} as never);

scenario('(1)(2) Antigravity to Claude: the failed message goes out on Claude, over the same checkout', async () => {
  const id = await limited();
  const was = await row(id);
  assert.equal(await offered(id), true);
  const sent = await retry.resendRetryMessage(ownerId, id, claude);
  const now = await row(id);
  assert.deepEqual(
    [now.engine, now.provider, now.providerBuiltin, now.model, now.runtimeSessionId, now.retryAt, now.seedFromRecord],
    ['claude', 'claude', true, 'claude-fable-5-2', null, null, { engine: ENGINE_CLI_NAMES.antigravity }],
  );
  assert.deepEqual([now.branch, now.worktreeDirty, now.workspaceId, now.permissionMode], [was.branch, true, workspaceId, 'acceptEdits']);
  assert.deepEqual([now.antigravityAccount, now.antigravityAccountPinned], [null, false]);
  assert.equal((await db.conversationTurn.findUniqueOrThrow({ where: { id: sent.turnId! } })).content, 'finish the tests');
  const line = await db.runEvent.findFirstOrThrow({ where: { sessionId: id, type: 'system' }, orderBy: { seq: 'desc' } });
  assert.equal((line.payload as any).noticeKind, 'engine-switched');
  assert.match((line.payload as any).notice, /^Continued on Claude Code \(claude-fable-5-2\)\. It ran on Antigravity/);

  const job = await claim(id);
  assert.equal(job?.provider, 'claude');
  assert.equal(job?.resume, true, 'the runner rebuilds the record and resumes it');
  assert.match(job?.runtimeSessionId ?? '', /^[0-9a-f-]{36}$/);
  assert.ok(job?.seedFromRecord?.engine);
  assert.equal((await row(id)).numTurns, 2);
  await event(id, 50, { subtype: 'init', sessionId: randomUUID() });
  assert.ok((await row(id)).seedFromRecord, 'another conversation opening is not it');
  await event(id, 51, { subtype: 'init', sessionId: job!.runtimeSessionId });
  const opened = await row(id);
  assert.deepEqual([opened.seedFromRecord, opened.runtimeSessionId], [null, job!.runtimeSessionId]);
});

scenario('(2) to Codex and back: each start is seeded, and only the handoff taken spends the seed', async () => {
  const id = await limited();
  await retry.resendRetryMessage(ownerId, id, { engine: 'codex', provider: 'codex', switchEngine: true });
  const job = await claim(id);
  assert.deepEqual([job?.provider, job?.runtimeSessionId, !!job?.seedFromRecord?.engine], ['codex', undefined, true]);
  await event(id, 50, { subtype: 'init', provider: 'codex', sessionId: 'thread-1' });
  assert.ok((await row(id)).seedFromRecord);
  await event(id, 51, { subtype: 'session_handoff', sessionId: 'thread-1' });
  assert.deepEqual([(await row(id)).seedFromRecord, (await row(id)).runtimeSessionId], [null, 'thread-1']);

  await db.session.update({ where: { id }, data: { turnState: null, endReason: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), inboxLeaseOwner: null } });
  await sessions.resume(ownerId, id, {
    content: 'go on', clientTurnId: randomUUID(), engine: 'antigravity', provider: 'antigravity', model: 'gemini-carbon', switchEngine: true,
  } as never);
  const back = await row(id);
  assert.deepEqual([back.engine, back.runtimeSessionId, back.seedFromRecord], ['antigravity', null, { engine: ENGINE_CLI_NAMES.codex }]);
});

scenario('(3) a refusal writes nothing', async () => {
  const refuses = async (id: string, identity: object, code: string) => {
    const was = await row(id);
    await assert.rejects(
      () => sessions.resume(ownerId, id, { content: 'again', clientTurnId: randomUUID(), ...identity } as never),
      (e: any) => { assert.equal(e.getResponse?.().code, code, e.message); return true; },
    );
    assert.deepEqual(await row(id), was);
  };
  const id = await limited();
  await refuses(id, { ...claude, switchEngine: undefined }, 'ENGINE_IMMUTABLE');
  await refuses(await limited({ finishedAt: null, endReason: null, turnState: null, lastTurnOutcome: 'ANSWERED' }), claude, 'ENGINE_SWITCH_SESSION_BUSY');
  const chat = await limited({ openedBy: 'DRIVE_CHAT' });
  await refuses(chat, claude, 'ENGINE_SWITCH_NOT_OFFERED');
  assert.equal(await offered(chat), false);
  const task = await db.task.create({ data: { ownerId, creatorId: ownerId, creatorType: 'USER', title: 'Pinned', completionCriterion: 'EVIDENCE_JUDGMENT' } as never });
  await refuses(await limited({ taskId: task.id }), claude, 'ENGINE_SWITCH_NOT_OFFERED');

  await db.runner.update({ where: { id: runnerId }, data: { capabilities: [] } });
  await refuses(id, claude, 'ENGINE_SWITCH_RUNNER_TOO_OLD');
  assert.equal(await offered(id), false);
  await db.runner.update({ where: { id: runnerId }, data: { capabilities: CAPABILITIES, engines: ENGINES('no') as never } });
  const was = await row(id);
  await assert.rejects(() => retry.resendRetryMessage(ownerId, id, { engine: 'codex', provider: 'codex', switchEngine: true }), /sign/i);
  assert.deepEqual(await row(id), was);
  await db.runner.update({ where: { id: runnerId }, data: {
    engines: ENGINES() as never,
    planUsage: { claude: { fiveHour: { utilization: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() } } } as never,
  } });
  await refuses(id, claude, 'ENGINE_SWITCH_TARGET_UNAVAILABLE');
  await db.runner.update({ where: { id: runnerId }, data: { planUsage: {} } });
});

scenario('(4) a replay of the switch is the same turn', async () => {
  const id = await limited();
  const dto = { content: 'again', clientTurnId: randomUUID(), ...claude } as never;
  const first = await sessions.resume(ownerId, id, dto);
  const second = await sessions.resume(ownerId, id, dto);
  assert.equal(second.turnId, first.turnId);
  assert.equal(await db.conversationTurn.count({ where: { sessionId: id } }), 2);
});

scenario('(5) the database refuses an engine changed under its conversation', async () => {
  const id = await limited();
  const change = (data: object) => db.session.update({ where: { id }, data: { engine: 'codex', ...data } as never });
  await assert.rejects(() => change({}), /changes only with a new conversation/);
  await assert.rejects(() => change({ runtimeSessionId: null }), /changes only with a new conversation/);
  await assert.rejects(() => change({ seedFromRecord: { engine: 'x' } }), /changes only with a new conversation/);
});
