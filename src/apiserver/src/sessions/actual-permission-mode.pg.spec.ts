/**
 * THE OWNER'S MODE STAYS WHAT THEY PICKED; THE MODE RUNNING IS A RECORDED FACT; THE CEILING READS IT.
 *
 * Project 350NMcNDulzkqRAFFUsXZ, criterion 2V4yjx4YWd9EJr0tK9oiWM (owner ruling R3). On real PostgreSQL, through the
 * production doors (QueueService's claim, SessionsService.updateConfig, the runner inbox, /events and
 * /turn-complete):
 *
 *   (1) A Claude session in Auto moved to a model whose catalogue row lists no Auto and back keeps Auto as its stored
 *       mode; the engine is told Auto both ways (claimPermissionMode), its init frame says it settled on Default, and
 *       the actual mode follows the engine and each acknowledgement, naming the owner's app.
 *   (2) The actual mode follows what the engine says: the claim's mode, Claude Code's init frame (ENGINE_REPORT), the
 *       init frame after a re-spawn (RESPAWN) and a runner's correction (RUNNER_CORRECTION). A report that restates
 *       the recorded mode records nothing. For Codex, which reports no mode, it is the mode handed at claim and on a
 *       reload, and its own report is not read.
 *   (3) Every change is one session_permission_mode_change row naming its cause, and the session detail and list
 *       carry the actual mode beside the intent.
 *   (4) The mode ceiling rules judge the starting session by the mode it runs in: stored Auto running Default may not
 *       start an Auto session or reach a wider one; stored Default running Auto may; with no actual mode recorded the
 *       stored mode decides.
 *   (5) A session with more changes than the detail carries: the detail has the newest SESSION_PERMISSION_MODE_CHANGES_LIMIT
 *       and says older ones exist; the pages before it (GET /sessions/:id/permission-mode-changes?before=<seq>) have
 *       the rest, so every change is read once, in the order it was recorded, with its cause and client, even where
 *       several share one millisecond.
 *   (6) A claim or reclaim of a Claude session whose engine the runner names as still running (its claim's
 *       `residentEngines`) hands the turn to that engine, which is not spawned again: the actual mode stays what the
 *       engine reported and no CLAIM change is recorded over it. A claim that spawns a new engine records CLAIM as
 *       before, and so does a claim handed to a running Codex, which reports no mode of its own.
 *   (7) A correction Claude refused rides on the session detail (`permissionModeCorrectionRefusal`: the mode it stays
 *       in, the mode asked for, the CLI's words and when) while it answers the newest change, Claude's report of that
 *       mode, so a client that never loaded the refusal's event still knows. A later change supersedes it; a refusal
 *       that answers no such report is not carried. The change list and its pages keep their shape.
 *   (8) A mode picked through PATCH /sessions/:id/config is one change, the pick (OWNER_PICK naming the sender's client,
 *       or ORBIT_CHANGE), whether Claude's status frame confirming it reaches the server before the setconfig's
 *       acknowledgement (as it does in production: the runner flushes it first) or after; picks handed out back to back
 *       each take their own confirmation. A mode the engine moves to by itself is still ENGINE_REPORT.
 *   (9) Every change of the mode running is announced as the session's update, which is what makes a client holding the
 *       detail read it again (task 35BWJUedI5UEV6RbayfCV): an event batch that records a report, a correction or a
 *       refusal says its row changed (publishBatch's `rowChanged`), and a setconfig's acknowledgement that records the
 *       pick, or puts Claude's confirmation down to it, publishes session.updated. One that records nothing says nothing.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/sessions/actual-permission-mode.pg.spec.ts
 *
 * Not destructive: every id is freshly generated and every assertion is scoped to the rows it made.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ForbiddenException } from '@nestjs/common';
import { Prisma, PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import {
  AgentProvider,
  PERMISSION_MODE_CORRECTED_EVENT_SUBTYPE,
  PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE,
  PermissionMode,
  RunEventType,
  RunStatus as SharedRunStatus,
  type RunnerEngineHealth,
  SESSION_PERMISSION_MODE_CHANGES_LIMIT,
  type SessionPermissionModeChange,
} from '@orbit/shared';
import { Client } from 'pg';

import { PERMISSION_MODE_WIDER_THAN_SESSION, SESSION_WIDER_THAN_CALLER } from '../common/permission-mode';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { sessionLease } from '../test-support/dequeue-under-lease';
import { TasksService } from '../tasks/tasks.service';
import { recordActualPermissionMode } from './actual-permission-mode';
import { SessionsService } from './sessions.service';
import type { TurnSenderClient } from './turn-sender-client';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

/** A Claude model with Auto, and one whose catalogue row withholds it (as the runner's probe reports one). */
const WITH_AUTO = 'claude-opus-5-5';
const WITHOUT_AUTO = 'claude-haiku-5-5';
const ALL_BUT_AUTO = [
  PermissionMode.DEFAULT, PermissionMode.ACCEPT_EDITS, PermissionMode.PLAN, PermissionMode.DONT_ASK, PermissionMode.BYPASS,
];
const MODEL_CATALOG = {
  claude: [
    { value: WITH_AUTO, label: 'Opus 5.5', permissionModes: [...ALL_BUT_AUTO, PermissionMode.AUTO] },
    { value: WITHOUT_AUTO, label: 'Haiku 5.5', permissionModes: ALL_BUT_AUTO },
  ],
  codex: [{ value: 'gpt-5.5', label: 'GPT-5.5' }],
};
const ENGINES: RunnerEngineHealth[] = [
  { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }] },
  { engine: 'codex', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.codex', auth: 'yes' }] },
];

/** What the realtime service was told, per session: session.updated publishes, and event batches that said their row changed. */
const announced = new Map<string, { updated: number; rowChanged: number }>();
const announcedTo = (id: string) => {
  let seen = announced.get(id);
  if (!seen) announced.set(id, (seen = { updated: 0, rowChanged: 0 }));
  return seen;
};
const quiet = new Proxy({}, {
  get: (_target, name) => {
    if (name === 'publishSessionUpdated') return (id: string) => void (announcedTo(id).updated += 1);
    if (name === 'publishBatch' || name === 'publishBatchHere') {
      return (id: string, _events: unknown, rowChanged?: boolean) => void (rowChanged && (announcedTo(id).rowChanged += 1));
    }
    return () => undefined;
  },
}) as unknown as RealtimeService;

test('the stored mode, the mode running, and the ceiling on PostgreSQL', { skip, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const queue = new QueueService(prisma, quiet);
  const sessions = new SessionsService(prisma, queue, quiet);
  const api = new RunnerApiController(
    prisma,
    queue,
    quiet,
    new Proxy({}, { get: () => async () => undefined }) as never,
    {
      assert: async (_runner: unknown, callingSessionId?: string) => callingSessionId ?? randomUUID(),
      // The claim door issues a credential to a session that may orchestrate.
      issue: async () => 'orchestration-credential',
    } as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    sessions,
  );
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  type World = { ownerId: string; runnerId: string; workspaceId: string };
  /** An owner whose account default is `accountMode`, a runner reporting MODEL_CATALOG, and a workspace on it. */
  async function world(label: string, accountMode: PermissionMode = PermissionMode.AUTO): Promise<World> {
    const ownerId = randomUUID();
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    await db.user.create({
      data: {
        id: ownerId,
        email: `${label}-${ownerId}@actual-permission-mode.invalid`,
        name: 'The owner',
        passwordHash: 'x',
        preferences: { defaultPermissionMode: accountMode },
      },
    });
    await db.runner.create({
      data: {
        id: runnerId,
        ownerId,
        name: `${label}-runner`,
        maxConcurrent: 4,
        tokenHash: `hash-${runnerId}`,
        status: RunnerStatus.ONLINE,
        capabilities: [],
        capabilitiesReportedAt: new Date(),
        lastHeartbeatAt: new Date(),
        engines: ENGINES as unknown as Prisma.InputJsonValue,
        modelCatalog: MODEL_CATALOG as unknown as Prisma.InputJsonValue,
      },
    });
    await db.workspace.create({
      data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true, workDir: '/tmp/actual-permission-mode' },
    });
    return { ownerId, runnerId, workspaceId };
  }

  /** A session waiting for its first claim. */
  async function pending(w: World, fields: Partial<Prisma.SessionUncheckedCreateInput>): Promise<string> {
    const id = randomUUID();
    await db.session.create({
      data: {
        id,
        ownerId: w.ownerId,
        creatorId: w.ownerId,
        workspaceId: w.workspaceId,
        assignedRunnerId: w.runnerId,
        title: 'actual permission mode',
        prompt: 'fix the login flow',
        provider: AgentProvider.CLAUDE,
        engine: AgentProvider.CLAUDE,
        model: WITH_AUTO,
        turnState: 'QUEUED',
        dispatchOrigin: SessionDispatchOrigin.USER,
        ...fields,
      },
    });
    return id;
  }

  /** A session as the runner has it running: claimed through the queue, which records the mode it hands over. */
  async function claimed(w: World, fields: Partial<Prisma.SessionUncheckedCreateInput>) {
    const id = await pending(w, fields);
    const job = await queue.claimSessionForRunner({ id: w.runnerId });
    assert.equal(job?.sessionId, id, 'the queue claimed the fixture session');
    return { id, handed: job!.agent.permissionMode };
  }

  async function row(id: string) {
    return db.session.findUniqueOrThrow({
      where: { id },
      select: { permissionMode: true, actualPermissionMode: true, actualPermissionModeAt: true },
    });
  }

  async function changes(id: string) {
    return db.sessionPermissionModeChange.findMany({
      where: { sessionId: id },
      orderBy: { seq: 'asc' },
      select: { fromMode: true, toMode: true, cause: true, client: true },
    });
  }

  /** The runner fetching its next turn, as the inbox hands it out. */
  async function fetch(w: World, id: string) {
    const turn = await api.inbox({ id: w.runnerId }, id, await sessionLease(prisma, id));
    assert.ok(turn.turnId, 'the inbox handed a turn out');
    return turn;
  }

  /** The runner saying the engine took a setconfig, in the words runner-go's setConfigApplied writes. */
  async function acknowledge(w: World, id: string, turnId: string, result: string) {
    await api.turnComplete({ id: w.runnerId }, id, {
      turnId,
      status: SharedRunStatus.SUCCEEDED,
      subtype: 'setconfig',
      result,
    } as never);
  }

  let seq = 100;
  /** Runner events through the real ingest. */
  async function say(w: World, id: string, ...payloads: Array<Record<string, unknown>>) {
    await api.events({ id: w.runnerId }, id, {
      events: payloads.map((payload) => ({ seq: seq++, type: RunEventType.SYSTEM, ts: new Date().toISOString(), payload })),
    });
  }
  const init = (engine: string, permissionMode: string) => ({
    subtype: 'agent_tools',
    agentTools: { v: 1, engine, permissionMode, mcp: { status: 'connected', tools: 1 } },
  });

  await t.test('(1) a model without Auto and back leaves the stored mode Auto, and the engine is told Auto', async () => {
    const w = await world('roundtrip');
    const { id, handed } = await claimed(w, { permissionMode: PermissionMode.AUTO });
    assert.equal(handed, PermissionMode.AUTO, 'the claim handed the runner Auto');

    await sessions.updateConfig(w.ownerId, id, { model: WITHOUT_AUTO }, undefined, {
      origin: 'OWNER',
      senderClient: { client: 'web' },
    });
    assert.equal((await row(id)).permissionMode, PermissionMode.AUTO, 'a model with no Auto did not write Default over the intent');
    const away = await fetch(w, id);
    assert.equal(away.kind, 'setconfig');
    assert.deepEqual(
      JSON.parse(away.content ?? '{}'),
      { model: WITHOUT_AUTO, permissionMode: PermissionMode.AUTO },
      'the engine is told the Auto asked for: the catalogue row is a prediction, not the engine',
    );
    await acknowledge(w, id, away.turnId, `applied to the running engine: model "${WITHOUT_AUTO}"`);
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.AUTO, 'the acknowledgement changed no mode');
    // The engine says it settled on Default on this model: that is what runs.
    await say(w, id, init('claude', PermissionMode.DEFAULT));
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.DEFAULT, "the engine's report is what runs");

    await sessions.updateConfig(w.ownerId, id, { model: WITH_AUTO }, undefined, {
      origin: 'OWNER',
      senderClient: { client: 'ios', detail: 'iphone' },
    });
    assert.equal((await row(id)).permissionMode, PermissionMode.AUTO, 'back on a model with Auto, the intent is still Auto');
    const back = await fetch(w, id);
    assert.deepEqual(
      JSON.parse(back.content ?? '{}'),
      { model: WITH_AUTO, permissionMode: PermissionMode.AUTO },
      'the engine is told Auto again',
    );
    await acknowledge(w, id, back.turnId, `applied to the running engine: model "${WITH_AUTO}", permission mode "auto"`);
    const after = await row(id);
    assert.equal(after.permissionMode, PermissionMode.AUTO);
    assert.equal(after.actualPermissionMode, PermissionMode.AUTO);
    assert.deepEqual(await changes(id), [
      { fromMode: null, toMode: PermissionMode.AUTO, cause: 'CLAIM', client: null },
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.DEFAULT, cause: 'ENGINE_REPORT', client: null },
      { fromMode: PermissionMode.DEFAULT, toMode: PermissionMode.AUTO, cause: 'OWNER_PICK', client: 'ios' },
    ]);
  });

  await t.test('(3) a model move Orbit makes itself is not put down to the owner', async () => {
    const w = await world('orbit-change');
    const { id } = await claimed(w, { permissionMode: PermissionMode.AUTO });
    // The engine settled on Default; then Orbit moves the run, as TasksService.movePausedRunToPinnedModel moves a paused
    // run onto its task's pinned model, and the engine is told the Auto asked for with it.
    await say(w, id, init('claude', PermissionMode.DEFAULT));
    await sessions.updateConfig(w.ownerId, id, { model: WITHOUT_AUTO }, undefined, { origin: 'ORBIT' });
    const turn = await fetch(w, id);
    assert.deepEqual(JSON.parse(turn.content ?? '{}'), { model: WITHOUT_AUTO, permissionMode: PermissionMode.AUTO });
    await acknowledge(w, id, turn.turnId, `applied to the running engine: model "${WITHOUT_AUTO}", permission mode "auto"`);
    const after = await row(id);
    assert.equal(after.permissionMode, PermissionMode.AUTO);
    assert.equal(after.actualPermissionMode, PermissionMode.AUTO);
    assert.deepEqual((await changes(id)).slice(2), [
      { fromMode: PermissionMode.DEFAULT, toMode: PermissionMode.AUTO, cause: 'ORBIT_CHANGE', client: 'orbit' },
    ]);
  });

  await t.test('Run Now and due runAt store and claim Auto while a composer keeps its pick', async () => {
    const w = await world('start-modes', PermissionMode.DEFAULT);
    const tasks = new TasksService(prisma, sessions, quiet);
    const taskFields = {
      assigneeId: w.workspaceId,
      engine: AgentProvider.CLAUDE,
      model: WITH_AUTO,
      autoRunWhenReady: false,
      completionCriterion: 'EXECUTABLE' as const,
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
    };
    const hand = await tasks.create(w.ownerId, { ...taskFields, title: 'Start by hand' });
    const manual = await tasks.execute(w.ownerId, hand.id);
    assert.ok(manual.sessionId);
    assert.equal((await row(manual.sessionId)).permissionMode, PermissionMode.AUTO, 'Run Now stored Auto');
    const first = await queue.claimSessionForRunner({ id: w.runnerId });
    assert.equal(first?.sessionId, manual.sessionId);
    assert.equal(first.agent.permissionMode, PermissionMode.AUTO, 'Run Now claim carries Auto');

    const due = await tasks.create(w.ownerId, { ...taskFields, title: 'Start when due' });
    await db.task.update({ where: { id: due.id }, data: { runAt: new Date(Date.now() - 1000) } });
    await (tasks as unknown as { dispatchDueScheduledTasks(): Promise<void> }).dispatchDueScheduledTasks();
    const scheduled = await db.session.findFirstOrThrow({ where: { taskId: due.id } });
    assert.equal(scheduled.permissionMode, PermissionMode.AUTO, 'the due task stored Auto');
    const second = await queue.claimSessionForRunner({ id: w.runnerId });
    assert.equal(second?.sessionId, scheduled.id);
    assert.equal(second.agent.permissionMode, PermissionMode.AUTO, 'the due task claim carries Auto');

    const composer = await sessions.create(w.ownerId, {
      workspaceId: w.workspaceId, engine: AgentProvider.CLAUDE, model: WITH_AUTO,
      prompt: 'Draft a plan', permissionMode: PermissionMode.PLAN,
    });
    assert.equal((await row(composer.id)).permissionMode, PermissionMode.PLAN);
    const third = await queue.claimSessionForRunner({ id: w.runnerId });
    assert.equal(third?.sessionId, composer.id);
    assert.equal(third.agent.permissionMode, PermissionMode.PLAN, 'the composer claim carries the selected Plan');
  });

  await t.test('(2)(3) the actual mode follows the engine, and each change names its cause', async () => {
    const w = await world('reports');
    const { id } = await claimed(w, { permissionMode: PermissionMode.AUTO });
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.AUTO, 'the claim recorded the mode it handed over');

    // Claude Code's init frame settles below what it was asked for: the incident of 11-18/19, now on record.
    await say(w, id, init('claude', PermissionMode.DEFAULT));
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.DEFAULT, 'the init frame is what runs');
    // The same report again changes nothing and records nothing.
    await say(w, id, init('claude', PermissionMode.DEFAULT));
    // The runner corrects it.
    await say(w, id, { subtype: PERMISSION_MODE_CORRECTED_EVENT_SUBTYPE, mode: PermissionMode.AUTO });
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.AUTO);
    // A re-spawn: the runner says it restarted the engine, and the new init frame says what it came up in.
    await say(w, id, { subtype: 'resumed' }, init('claude', PermissionMode.DEFAULT));
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.DEFAULT, 'the init frame after the re-spawn');
    // A mode this server does not know is no report.
    await say(w, id, init('claude', 'sideways'));

    assert.deepEqual(await changes(id), [
      { fromMode: null, toMode: PermissionMode.AUTO, cause: 'CLAIM', client: null },
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.DEFAULT, cause: 'ENGINE_REPORT', client: null },
      { fromMode: PermissionMode.DEFAULT, toMode: PermissionMode.AUTO, cause: 'RUNNER_CORRECTION', client: null },
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.DEFAULT, cause: 'RESPAWN', client: null },
    ]);
    const stored = await row(id);
    assert.equal(stored.permissionMode, PermissionMode.AUTO, 'no report touched the intent');

    // The reads clients have: the detail carries both and the changes; the list row carries both.
    const detail = (await sessions.get(w.ownerId, id)) as unknown as {
      permissionMode: string;
      actualPermissionMode: string;
      actualPermissionModeAt: Date;
      permissionModeChanges: Array<{ fromMode: string | null; toMode: string; cause: string; client: string | null; at: string }>;
    };
    assert.equal(detail.permissionMode, PermissionMode.AUTO);
    assert.equal(detail.actualPermissionMode, PermissionMode.DEFAULT);
    assert.ok(detail.actualPermissionModeAt instanceof Date);
    assert.deepEqual(detail.permissionModeChanges.map((c) => c.cause), ['CLAIM', 'ENGINE_REPORT', 'RUNNER_CORRECTION', 'RESPAWN']);
    assert.ok(detail.permissionModeChanges.every((c) => typeof c.at === 'string'));
    const listed = (await sessions.list(w.ownerId, { workspaceId: w.workspaceId })) as unknown as
      | Array<{ id: string; permissionMode: string; actualPermissionMode: string }>
      | { sessions: Array<{ id: string; permissionMode: string; actualPermissionMode: string }> };
    const rows = Array.isArray(listed) ? listed : listed.sessions;
    const item = rows.find((r) => r.id === id);
    assert.ok(item, 'the list has the session');
    assert.equal(item.permissionMode, PermissionMode.AUTO);
    assert.equal(item.actualPermissionMode, PermissionMode.DEFAULT);
  });

  await t.test('(2) an engine that reports no mode runs in the mode it was handed', async () => {
    const w = await world('codex');
    const { id, handed } = await claimed(w, {
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5.5',
      permissionMode: PermissionMode.AUTO,
    });
    assert.equal(handed, PermissionMode.AUTO);
    // Codex's Agent Tools report restates the mode it was spawned with; it is not the engine's own word.
    await say(w, id, init('codex', PermissionMode.PLAN));
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.AUTO, "Codex's report is not read as a mode");
    // A config change reaches Codex as a reload, and the reload handed to the runner is the mode it re-spawns in.
    await sessions.updateConfig(w.ownerId, id, { permissionMode: PermissionMode.PLAN }, undefined, {
      origin: 'OWNER',
      senderClient: { client: 'android' },
    });
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.AUTO, 'not before the runner is handed it');
    const reload = await fetch(w, id);
    assert.equal(reload.kind, 'reload');
    const after = await row(id);
    assert.equal(after.permissionMode, PermissionMode.PLAN, 'an explicit pick writes the intent');
    assert.equal(after.actualPermissionMode, PermissionMode.PLAN, 'handed to the runner, it is what runs');
    assert.deepEqual(await changes(id), [
      { fromMode: null, toMode: PermissionMode.AUTO, cause: 'CLAIM', client: null },
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.PLAN, cause: 'OWNER_PICK', client: 'android' },
    ]);
  });

  await t.test('(4) the ceiling judges the starting session by the mode it runs in', async () => {
    const w = await world('ceiling', PermissionMode.AUTO);
    const NEXT = 'Ask the account owner.';
    const refusedWith = (code: string) => (error: unknown) =>
      error instanceof ForbiddenException && (error.getResponse() as { code?: string }).code === code;

    // Stored Auto, running Default: it may not start a session at the account's Auto, nor reach a wider one.
    const { id: settledLow } = await claimed(w, { permissionMode: PermissionMode.AUTO });
    await say(w, settledLow, init('claude', PermissionMode.DEFAULT));
    assert.equal((await row(settledLow)).permissionMode, PermissionMode.AUTO);
    await assert.rejects(
      sessions.assertMayStartInMode(w.ownerId, settledLow, { engine: AgentProvider.CLAUDE, workspaceId: w.workspaceId }, NEXT),
      refusedWith(PERMISSION_MODE_WIDER_THAN_SESSION),
      'a session running Default may not start one in Auto, whatever its stored mode says',
    );
    const wider = await pending(w, { permissionMode: PermissionMode.AUTO, turnState: null });
    await assert.rejects(
      sessions.assertMayReach(w.ownerId, settledLow, wider, 'end'),
      refusedWith(SESSION_WIDER_THAN_CALLER),
      'nor end an unrelated session in Auto',
    );

    // Corrected to Auto, the same session may.
    await say(w, settledLow, { subtype: PERMISSION_MODE_CORRECTED_EVENT_SUBTYPE, mode: PermissionMode.AUTO });
    await sessions.assertMayStartInMode(w.ownerId, settledLow, { engine: AgentProvider.CLAUDE, workspaceId: w.workspaceId }, NEXT);
    assert.deepEqual(await sessions.assertMayReach(w.ownerId, settledLow, wider, 'end'), { narrower: false });

    // Stored Default, running Auto (the intent narrower than what runs): judged by what runs. On a runner of its own,
    // which the queue hands a session while the first is still running there.
    const w2 = await world('ceiling-2', PermissionMode.AUTO);
    const { id: runsAuto } = await claimed(w2, { permissionMode: PermissionMode.DEFAULT });
    assert.equal((await row(runsAuto)).actualPermissionMode, PermissionMode.DEFAULT, 'claimed in its stored Default');
    await assert.rejects(
      sessions.assertMayStartInMode(w2.ownerId, runsAuto, { engine: AgentProvider.CLAUDE, workspaceId: w2.workspaceId }, NEXT),
      refusedWith(PERMISSION_MODE_WIDER_THAN_SESSION),
      'running Default, it may not',
    );
    await say(w2, runsAuto, init('claude', PermissionMode.AUTO));
    await sessions.assertMayStartInMode(w2.ownerId, runsAuto, { engine: AgentProvider.CLAUDE, workspaceId: w2.workspaceId }, NEXT);

    // No actual mode recorded (claimed before migration 1805): the stored mode decides, as before R3.
    const unrecorded = await pending(w, { permissionMode: PermissionMode.DEFAULT, turnState: null });
    assert.equal((await row(unrecorded)).actualPermissionMode, null);
    await assert.rejects(
      sessions.assertMayStartInMode(w.ownerId, unrecorded, { engine: AgentProvider.CLAUDE, workspaceId: w.workspaceId }, NEXT),
      refusedWith(PERMISSION_MODE_WIDER_THAN_SESSION),
      'the fallback is the stored mode',
    );
    const unrecordedAuto = await pending(w, { permissionMode: PermissionMode.AUTO, turnState: null });
    await sessions.assertMayStartInMode(w.ownerId, unrecordedAuto, { engine: AgentProvider.CLAUDE, workspaceId: w.workspaceId }, NEXT);
  });

  await t.test('(5) more changes than the detail carries are read page by page, each once and in order', async () => {
    const w = await world('paging');
    const { id } = await claimed(w, { permissionMode: PermissionMode.AUTO });
    type Said = Pick<SessionPermissionModeChange, 'fromMode' | 'toMode' | 'cause' | 'client'>;
    const expected: Said[] = [{ fromMode: null, toMode: PermissionMode.AUTO, cause: 'CLAIM', client: null }];
    // Twenty rounds of three changes, each round in one transaction and then stamped with one millisecond, as a batch
    // recorded inside a millisecond is: Auto → Plan by the owner on the web, back to Auto by the runner, Plan again by
    // the owner on Android. The same transition twice at the same moment, told apart only by the order it was recorded in.
    const ties: string[][] = [];
    for (let round = 0; round < 20; round += 1) {
      await db.$transaction(async (tx) => {
        assert.ok(await recordActualPermissionMode(tx, id, PermissionMode.PLAN, 'OWNER_PICK', 'web'));
        assert.ok(await recordActualPermissionMode(tx, id, PermissionMode.AUTO, 'RUNNER_CORRECTION'));
        assert.ok(await recordActualPermissionMode(tx, id, PermissionMode.PLAN, 'OWNER_PICK', 'android'));
      });
      const recorded = await db.sessionPermissionModeChange.findMany({
        where: { sessionId: id }, orderBy: { seq: 'desc' }, take: 3, select: { id: true },
      });
      ties.push(recorded.map((r) => r.id));
      // And the engine's report of Auto, on its own.
      assert.ok(await recordActualPermissionMode(db, id, PermissionMode.AUTO, 'ENGINE_REPORT'));
      expected.push(
        { fromMode: PermissionMode.AUTO, toMode: PermissionMode.PLAN, cause: 'OWNER_PICK', client: 'web' },
        { fromMode: PermissionMode.PLAN, toMode: PermissionMode.AUTO, cause: 'RUNNER_CORRECTION', client: null },
        { fromMode: PermissionMode.AUTO, toMode: PermissionMode.PLAN, cause: 'OWNER_PICK', client: 'android' },
        { fromMode: PermissionMode.PLAN, toMode: PermissionMode.AUTO, cause: 'ENGINE_REPORT', client: null },
      );
    }
    for (const group of ties) {
      await sql.query(
        `UPDATE session_permission_mode_change SET created_at = (SELECT min(created_at) FROM session_permission_mode_change WHERE id = ANY($1::uuid[])) WHERE id = ANY($1::uuid[])`,
        [group],
      );
    }
    assert.equal(expected.length, 81);
    assert.deepEqual(await changes(id), expected, 'the rows, in the order they were recorded');

    const detail = (await sessions.get(w.ownerId, id)) as unknown as {
      permissionModeChanges: SessionPermissionModeChange[];
      permissionModeChangesHasMore: boolean;
    };
    assert.equal(detail.permissionModeChanges.length, SESSION_PERMISSION_MODE_CHANGES_LIMIT, 'the detail carries the newest 50');
    assert.equal(detail.permissionModeChangesHasMore, true, 'and says older ones are recorded');
    const said = (c: SessionPermissionModeChange): Said => ({ fromMode: c.fromMode, toMode: c.toMode, cause: c.cause, client: c.client });
    assert.deepEqual(detail.permissionModeChanges.map(said), expected.slice(-SESSION_PERMISSION_MODE_CHANGES_LIMIT));

    // Paged back from the detail's oldest, seven at a time, as a client scrolling up reads them.
    let all = detail.permissionModeChanges;
    for (let hasMore: boolean = detail.permissionModeChangesHasMore, pages = 0; hasMore; pages += 1) {
      assert.ok(pages < 10, 'the pages end');
      const page = await sessions.getPermissionModeChangePage(w.ownerId, id, { before: all[0].seq, limit: 7 });
      assert.ok(page.changes.length > 0 && page.changes.length <= 7);
      all = [...page.changes, ...all];
      hasMore = page.hasMore;
    }
    assert.deepEqual(all.map(said), expected, 'every change once, oldest first, with its cause and client');
    const seqs = all.map((c) => c.seq!);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'in the order of their seq');
    assert.equal(new Set(seqs).size, all.length, 'no seq twice');
    // Every round's three changes share one instant, and still read in the order they happened: each starts from the
    // mode the one before it left.
    for (let round = 0; round < 20; round += 1) {
      const [a, b, c] = all.slice(1 + 4 * round, 4 + 4 * round);
      assert.ok(a.at === b.at && b.at === c.at, `round ${round}'s three changes share their moment`);
    }
    all.forEach((c, i) => assert.equal(c.fromMode, i === 0 ? null : all[i - 1].toMode, `change ${i} follows the one before it`));

    // Without `before`, the newest; a limit above the cap is held to it; another owner's session is not found.
    const newest = await sessions.getPermissionModeChangePage(w.ownerId, id, { limit: 500 });
    assert.deepEqual(newest, { changes: detail.permissionModeChanges, hasMore: true });
    const oldest = await sessions.getPermissionModeChangePage(w.ownerId, id, { before: all[1].seq });
    assert.deepEqual(oldest, { changes: [all[0]], hasMore: false });
    const other = await world('paging-other');
    await assert.rejects(sessions.getPermissionModeChangePage(other.ownerId, id, {}), /session not found/);
  });

  await t.test('(6) a claim or reclaim handed to the engine still running keeps the mode it reported', async () => {
    const w = await world('resident');
    // The runner's doors as Nest calls them, naming the engines that runner runs now (runner-go
    // residentEngineSessionIDs): GET sessions/claim?residentEngines= and GET sessions/reclaim?residentEngines=.
    const runner = { id: w.runnerId, ownerId: w.ownerId };
    const claimDoor = api.claim as (...args: unknown[]) => ReturnType<RunnerApiController['claim']>;
    const reclaimDoor = api.reclaim as (...args: unknown[]) => ReturnType<RunnerApiController['reclaim']>;
    const claimNaming = (resident: string[]) =>
      claimDoor.call(api, runner, 'claude,codex', undefined, undefined, undefined, undefined, undefined, resident.join(','));
    const reclaimNaming = (resident: string[]) => reclaimDoor.call(api, runner, 'claude,codex', resident.join(','));
    /** The session's turn ended and its next message waits for a claim. */
    const nextMessage = (id: string) => db.session.update({ where: { id }, data: { turnState: 'QUEUED' } });

    // As measured on the local stack (task 354kzrnSltZOM5gAfavxq): claimed in Auto, Claude settles in Default, and the
    // runner's correction to Auto is refused.
    const id = await pending(w, { permissionMode: PermissionMode.AUTO });
    assert.equal((await claimNaming([]))?.sessionId, id, 'the first claim spawns the engine');
    await say(w, id, init('claude', PermissionMode.DEFAULT));
    await say(w, id, {
      subtype: PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE,
      mode: PermissionMode.DEFAULT,
      requested: PermissionMode.AUTO,
      reason: 'Cannot set permission mode to auto: auto mode unavailable for this model',
    });
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.DEFAULT);
    const reported = [
      { fromMode: null, toMode: PermissionMode.AUTO, cause: 'CLAIM', client: null },
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.DEFAULT, cause: 'ENGINE_REPORT', client: null },
    ];
    assert.deepEqual(await changes(id), reported);

    // The next message is claimed while that engine is still alive in Default: the turn goes to it.
    await nextMessage(id);
    const reused = await claimNaming([id]);
    assert.equal(reused?.sessionId, id, 'the queue claimed the session again');
    assert.equal(reused.agent.permissionMode, PermissionMode.AUTO, 'the claim still hands the runner the Auto asked for');
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.DEFAULT, 'the engine still running Default is what runs');
    assert.deepEqual(await changes(id), reported, 'no CLAIM change is recorded over the engine\'s report');

    // A reclaim of the same live engine (the runner reconciling a lost claim answer) leaves it too.
    const reclaimed = (await reclaimNaming([id])).sessions.find((s) => s.sessionId === id);
    assert.ok(reclaimed, 'the reclaim re-handed the session');
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.DEFAULT);
    assert.deepEqual(await changes(id), reported);

    // The engine is recycled; the next claim spawns a new one in the claim's Auto and records it.
    await nextMessage(id);
    assert.equal((await claimNaming([randomUUID()]))?.sessionId, id);
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.AUTO, 'a spawn runs in the mode it was handed');
    assert.deepEqual(await changes(id), [
      ...reported,
      { fromMode: PermissionMode.DEFAULT, toMode: PermissionMode.AUTO, cause: 'CLAIM', client: null },
    ]);

    // Codex reports no mode of its own: the mode handed to its running engine is still the answer.
    const codex = await pending(w, {
      provider: AgentProvider.CODEX, engine: AgentProvider.CODEX, model: 'gpt-5.5', permissionMode: PermissionMode.PLAN,
    });
    assert.equal((await claimNaming([]))?.sessionId, codex);
    await db.session.update({ where: { id: codex }, data: { permissionMode: PermissionMode.AUTO } });
    await nextMessage(codex);
    assert.equal((await claimNaming([codex]))?.sessionId, codex);
    assert.equal((await row(codex)).actualPermissionMode, PermissionMode.AUTO);
  });

  await t.test('(7) the newest refused correction rides on the detail until a later change supersedes it', async () => {
    const w = await world('refusal');
    type Detail = {
      actualPermissionMode: string | null;
      permissionModeChanges: Array<SessionPermissionModeChange & Record<string, unknown>>;
      permissionModeCorrectionRefusal: { mode: string; requestedMode: string; reason: string; at: string } | null;
    };
    const detail = async (id: string) => (await sessions.get(w.ownerId, id)) as unknown as Detail;
    const HAIKU_REFUSAL = 'Cannot set permission mode to auto: auto mode unavailable for this model';
    const refused = (reason: string, mode: string = PermissionMode.DEFAULT) => ({
      subtype: PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE, mode, requested: PermissionMode.AUTO, reason,
    });

    // As the local stack measured it (contracts/permission-mode-refused): claimed in Auto, Claude's init frame says
    // Default, and the runner's correction is refused, in the same batch, after the report.
    const { id } = await claimed(w, { permissionMode: PermissionMode.AUTO });
    assert.equal((await detail(id)).permissionModeCorrectionRefusal, null, 'nothing refused yet');
    const before = Date.now();
    await say(w, id, init('claude', PermissionMode.DEFAULT), refused(`  ${HAIKU_REFUSAL}\n`));
    const standing = await detail(id);
    assert.equal(standing.actualPermissionMode, PermissionMode.DEFAULT);
    const carried = standing.permissionModeCorrectionRefusal;
    assert.ok(carried, 'the detail carries the refusal');
    assert.deepEqual(
      { ...carried, at: undefined },
      { mode: PermissionMode.DEFAULT, requestedMode: PermissionMode.AUTO, reason: HAIKU_REFUSAL, at: undefined },
      'the mode it stays in, the mode asked for, and the CLI\'s words, trimmed',
    );
    const at = Date.parse(carried.at);
    assert.ok(at >= before - 1_000 && at <= Date.now() + 1_000, `and when (${carried.at})`);
    assert.deepEqual(
      standing.permissionModeChanges.map((c) => c.cause),
      ['CLAIM', 'ENGINE_REPORT'],
      'the refusal is no mode change',
    );
    for (const change of standing.permissionModeChanges) {
      assert.deepEqual(
        Object.keys(change).filter((k) => /refus/i.test(k)),
        [],
        'no change in the list carries refusal fields',
      );
    }
    const page = await sessions.getPermissionModeChangePage(w.ownerId, id, {});
    assert.deepEqual(page.changes, standing.permissionModeChanges, 'the page of changes keeps its shape');

    // A second refusal of the same report replaces the first.
    await say(w, id, refused('auto mode is not available on this plan'));
    assert.equal((await detail(id)).permissionModeCorrectionRefusal?.reason, 'auto mode is not available on this plan');

    // The owner picks Plan and the engine acknowledges it: a later change, and the refusal no longer stands.
    await sessions.updateConfig(w.ownerId, id, { permissionMode: PermissionMode.PLAN }, undefined, {
      origin: 'OWNER',
      senderClient: { client: 'android' },
    });
    const turn = await fetch(w, id);
    await acknowledge(w, id, turn.turnId, 'applied to the running engine: permission mode "plan"');
    const picked = await detail(id);
    assert.equal(picked.actualPermissionMode, PermissionMode.PLAN);
    assert.equal(picked.permissionModeCorrectionRefusal, null, 'the owner\'s pick superseded the refusal');
    assert.ok(
      (await db.sessionPermissionModeChange.findFirstOrThrow({ where: { sessionId: id, cause: 'ENGINE_REPORT' } })).refusedAt,
      'the report keeps what was refused of it',
    );

    // A refusal that answers no report of the mode it names is not carried: the newest change is the owner's.
    await say(w, id, refused(HAIKU_REFUSAL, PermissionMode.PLAN));
    assert.equal((await detail(id)).permissionModeCorrectionRefusal, null, 'an owner pick is not what Claude refused');
    // Nor one naming another mode than the report's.
    await say(w, id, init('claude', PermissionMode.DEFAULT), refused(HAIKU_REFUSAL, PermissionMode.ACCEPT_EDITS));
    assert.equal((await detail(id)).permissionModeCorrectionRefusal, null, 'a refusal of another mode is not this report\'s');

    // The engine is re-spawned in Default and the correction is refused again: carried, on the RESPAWN.
    await say(w, id, { subtype: 'resumed' }, init('claude', PermissionMode.AUTO));
    await say(w, id, { subtype: 'resumed' }, init('claude', PermissionMode.DEFAULT), refused(HAIKU_REFUSAL));
    const respawned = await detail(id);
    assert.equal(respawned.permissionModeChanges.at(-1)?.cause, 'RESPAWN');
    assert.equal(respawned.permissionModeCorrectionRefusal?.reason, HAIKU_REFUSAL, 'a refusal after a re-spawn is carried');

    // The runner's later correction that took supersedes it.
    await say(w, id, { subtype: PERMISSION_MODE_CORRECTED_EVENT_SUBTYPE, mode: PermissionMode.AUTO, from: PermissionMode.DEFAULT });
    const corrected = await detail(id);
    assert.equal(corrected.actualPermissionMode, PermissionMode.AUTO);
    assert.equal(corrected.permissionModeChanges.at(-1)?.cause, 'RUNNER_CORRECTION');
    assert.equal(corrected.permissionModeCorrectionRefusal, null, 'the correction that took superseded the refusal');
  });

  await t.test('(8) a pick is one OWNER_PICK naming its client, whichever of the engine\'s confirmation and the ack comes first', async () => {
    const w = await world('pick-order');
    const { id } = await claimed(w, { permissionMode: PermissionMode.AUTO });
    await say(w, id, init('claude', PermissionMode.AUTO));
    const pick = async (permissionMode: PermissionMode, senderClient?: TurnSenderClient) => {
      await sessions.updateConfig(w.ownerId, id, { permissionMode }, undefined,
        senderClient ? { origin: 'OWNER', senderClient } : { origin: 'ORBIT' });
      const turn = await fetch(w, id);
      assert.equal(turn.kind, 'setconfig');
      assert.equal(JSON.parse(turn.content ?? '{}').permissionMode, permissionMode, 'the engine is told the mode picked');
      return turn.turnId;
    };
    const applied = (mode: PermissionMode) => `applied to the running engine: permission mode "${mode}"`;

    // The engine's status frame first, then the ack: the order a real Claude Code and runner give (task 356RetMcKYO59ybsCJhwt).
    const first = await pick(PermissionMode.DEFAULT, { client: 'web' });
    await say(w, id, init('claude', PermissionMode.DEFAULT));
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.DEFAULT, 'the report is what runs as soon as it lands');
    await acknowledge(w, id, first, applied(PermissionMode.DEFAULT));
    assert.deepEqual((await changes(id)).slice(1), [
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.DEFAULT, cause: 'OWNER_PICK', client: 'web' },
    ], 'report first: the ack made the report its pick, and no ENGINE_REPORT is left beside it');

    // The ack first, then the status frame: the pick is recorded at once, and the report restating it records nothing.
    const second = await pick(PermissionMode.AUTO, { client: 'ios', detail: 'iphone' });
    await acknowledge(w, id, second, applied(PermissionMode.AUTO));
    await say(w, id, init('claude', PermissionMode.AUTO));
    assert.deepEqual((await changes(id)).slice(2), [
      { fromMode: PermissionMode.DEFAULT, toMode: PermissionMode.AUTO, cause: 'OWNER_PICK', client: 'ios' },
    ], 'ack first: one OWNER_PICK');

    // Two picks handed out back to back, each confirmed before either ack: each ack takes its own confirmation, even the
    // older one behind the newer config turn.
    const plan = await pick(PermissionMode.PLAN, { client: 'android' });
    const back = await pick(PermissionMode.AUTO, { client: 'web' });
    await say(w, id, init('claude', PermissionMode.PLAN));
    await say(w, id, init('claude', PermissionMode.AUTO));
    await acknowledge(w, id, plan, applied(PermissionMode.PLAN));
    await acknowledge(w, id, back, applied(PermissionMode.AUTO));
    assert.deepEqual((await changes(id)).slice(3), [
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.PLAN, cause: 'OWNER_PICK', client: 'android' },
      { fromMode: PermissionMode.PLAN, toMode: PermissionMode.AUTO, cause: 'OWNER_PICK', client: 'web' },
    ], 'back to back: each pick is its own row');

    // Orbit's own change, confirmed first: ORBIT_CHANGE, never the owner's.
    const orbit = await pick(PermissionMode.DEFAULT);
    await say(w, id, init('claude', PermissionMode.DEFAULT));
    await acknowledge(w, id, orbit, applied(PermissionMode.DEFAULT));
    assert.deepEqual((await changes(id)).slice(5), [
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.DEFAULT, cause: 'ORBIT_CHANGE', client: 'orbit' },
    ]);

    // The engine moving by itself (a model entering Plan), with no pick handed out since: the engine's report.
    await say(w, id, init('claude', PermissionMode.PLAN));
    // And an ack that sent the engine no mode, such as a model change alone, takes no report of the mode it restates.
    const model = await sessions.updateConfig(w.ownerId, id, { model: WITHOUT_AUTO }, undefined,
      { origin: 'OWNER', senderClient: { client: 'web' } }).then(() => fetch(w, id));
    await say(w, id, init('claude', PermissionMode.DEFAULT));
    await acknowledge(w, id, model.turnId, `applied to the running engine: model "${WITHOUT_AUTO}"`);
    assert.deepEqual((await changes(id)).slice(6), [
      { fromMode: PermissionMode.DEFAULT, toMode: PermissionMode.PLAN, cause: 'ENGINE_REPORT', client: null },
      { fromMode: PermissionMode.PLAN, toMode: PermissionMode.DEFAULT, cause: 'ENGINE_REPORT', client: null },
    ], 'a change the engine made by itself stays the engine\'s');
    assert.equal((await row(id)).actualPermissionMode, PermissionMode.DEFAULT);

    const detail = (await sessions.get(w.ownerId, id)) as unknown as { permissionModeChanges: SessionPermissionModeChange[] };
    assert.deepEqual(
      detail.permissionModeChanges.slice(1, 3).map((c) => [c.toMode, c.cause, c.client]),
      [[PermissionMode.DEFAULT, 'OWNER_PICK', 'web'], [PermissionMode.AUTO, 'OWNER_PICK', 'ios']],
      'the detail the transcript draws reads the picks with their clients',
    );
  });

  await t.test('(9) every change of the mode running is announced as the session\'s update', async () => {
    const w = await world('announce');
    const { id } = await claimed(w, { permissionMode: PermissionMode.AUTO });
    /** What one step told the clients: [session.updated publishes, batches that said their row changed]. */
    const told = async (step: () => Promise<unknown>): Promise<[number, number]> => {
      const before = { ...announcedTo(id) };
      await step();
      const after = announcedTo(id);
      return [after.updated - before.updated, after.rowChanged - before.rowChanged];
    };

    // A workspace whose settings disable Auto: Claude settles on Default, the runner's correction is refused.
    assert.equal((await told(() => say(w, id, init('claude', PermissionMode.DEFAULT))))[1], 1, 'the engine report is announced');
    assert.equal(
      (await told(() => say(w, id, {
        subtype: PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE, mode: PermissionMode.DEFAULT, requested: PermissionMode.AUTO,
        reason: 'Cannot set permission mode to auto: auto mode disabled by settings',
      })))[1], 1,
      'the refusal written onto it is announced',
    );
    assert.deepEqual(await told(() => say(w, id, init('claude', PermissionMode.DEFAULT))), [0, 0], 'a report restating the mode is not');
    assert.equal(
      (await told(() => say(w, id, { subtype: PERMISSION_MODE_CORRECTED_EVENT_SUBTYPE, mode: PermissionMode.AUTO, from: PermissionMode.DEFAULT })))[1],
      1,
      'a correction that took is announced',
    );

    // Owner picks from the web, Auto → Default → Auto, Claude's status frame first as in production: the report is
    // announced as it lands, and so is the acknowledgement that makes it the owner's pick.
    const applied = (mode: PermissionMode) => `applied to the running engine: permission mode "${mode}"`;
    for (const mode of [PermissionMode.DEFAULT, PermissionMode.AUTO]) {
      await sessions.updateConfig(w.ownerId, id, { permissionMode: mode }, undefined, { origin: 'OWNER', senderClient: { client: 'web' } });
      const turn = await fetch(w, id);
      assert.equal(turn.kind, 'setconfig');
      assert.equal((await told(() => say(w, id, init('claude', mode))))[1], 1, `Claude's confirmation of ${mode} is announced`);
      assert.equal(
        (await told(() => acknowledge(w, id, turn.turnId, applied(mode))))[0], 1,
        `the acknowledgement that puts ${mode} down to the owner is announced`,
      );
    }
    assert.deepEqual((await changes(id)).slice(-2), [
      { fromMode: PermissionMode.AUTO, toMode: PermissionMode.DEFAULT, cause: 'OWNER_PICK', client: 'web' },
      { fromMode: PermissionMode.DEFAULT, toMode: PermissionMode.AUTO, cause: 'OWNER_PICK', client: 'web' },
    ]);

    // The ack first: the pick is recorded by it, and announced.
    await sessions.updateConfig(w.ownerId, id, { permissionMode: PermissionMode.PLAN }, undefined, { origin: 'OWNER', senderClient: { client: 'web' } });
    const plan = await fetch(w, id);
    assert.equal((await told(() => acknowledge(w, id, plan.turnId, applied(PermissionMode.PLAN))))[0], 1, 'an ack that records the pick is announced');
    assert.deepEqual(await told(() => say(w, id, init('claude', PermissionMode.PLAN))), [0, 0], 'the report restating it is not');

    // An ack that sent the engine no mode records nothing, and announces nothing.
    await sessions.updateConfig(w.ownerId, id, { model: WITHOUT_AUTO }, undefined, { origin: 'OWNER', senderClient: { client: 'web' } });
    const model = await fetch(w, id);
    assert.deepEqual(await told(() => acknowledge(w, id, model.turnId, `applied to the running engine: model "${WITHOUT_AUTO}"`)), [0, 0]);
  });
});
