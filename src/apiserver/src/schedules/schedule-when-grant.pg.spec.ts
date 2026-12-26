/**
 * A guard's fired run uses its own diagnostic commands with no approval card (docs/condition-triggers-design.md §7;
 * condition guards G2; project criterion 11, which calls the list "the grant"), against a real PostgreSQL migrated from
 * empty, on a clock the spec moves, through the real paths: a session's create card and the owner's Create, the
 * runner's samples through ConditionsService.intake, the fire hook, the run's start through ScheduleRunsService.startDue,
 * the runner's approval door (RunnerApiController.createApproval) and the run's report through ScheduleRunsService.report.
 *
 *   when-create-carries-grant                      schedule_create with a WHEN rule carries the diagnostic commands;
 *                                                  the create card shows them on their own line beside the probe
 *                                                  command, nothing is written before the press, and the owner's one
 *                                                  Create writes both into the envelope; a session adding a command
 *                                                  later waits for Allow, a session dropping one applies at once
 *   condition-run-granted-command-no-card          a run the condition started runs a listed command: ALLOWED at once,
 *                                                  no card announced, no push, the run never AWAITING_APPROVAL; its
 *                                                  first turn names the commands
 *   condition-run-outside-grant-refused-and-reports
 *                                                  any other request of that run (another command, a near miss of a
 *                                                  listed one, a command with its own env, another tool) is DENIED at
 *                                                  once with no card; a workspace Always-allow rule does not widen it;
 *                                                  the level's denied list wins over the list; the run reports and its
 *                                                  record lists what was refused; a timed run of the same schedule
 *                                                  level still asks as before
 *   probe-is-not-a-grant                           the probe command cannot be listed, cannot be changed into a listed
 *                                                  command, and a condition run asking for it is refused
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/schedules/schedule-when-grant.pg.spec.ts
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { PermissionMode, SCHEDULE_CONDITION_COPY, t as englishT, type ConditionSampleReport } from '@orbit/shared';
import { PrismaClient, RunnerStatus, SessionDispatchOrigin, SessionRunSource } from '@prisma/client';
import { Client } from 'pg';

import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { ConditionsService } from '../conditions/conditions.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { CHECK_ONLY_REFUSED_MESSAGE, CONDITION_RUN_ALLOWED_MESSAGE } from './schedule-access';
import type { ScheduleAlert } from './schedule-attention';
import { ScheduleConditionHook } from './schedule-condition-hook';
import { ScheduleRunsService, type OpenRunSession, type ScheduleRunSessionPort } from './schedule-runs.service';
import { scheduleCardViews, scheduleRunView } from './schedule-views';
import { SchedulesService, type ScheduleActor, type ScheduleCreateInput } from './schedules.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const SECOND = 1000;
const FUTURE = new Date('2100-01-01T00:00:00Z');
const T0 = new Date('2026-11-20T08:00:00Z').getTime();
const t = (seconds: number) => new Date(T0 + seconds * SECOND);

let db: PrismaClient;
let pg: Client;
let clockNow = new Date(T0);
const clock = () => clockNow;
let schedules: SchedulesService;
let runs: ScheduleRunsService;
let conditions: ConditionsService;
let pushed: ScheduleAlert[] = [];

before(async () => {
  if (skip) return;
  assertCoordinatorPgUrlIsIsolated(URL!);
  pg = new Client({ connectionString: URL!, connectionTimeoutMillis: 5_000 });
  await pg.connect();
  await verifyCoordinatorPgIdentity(pg);
  db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  // The session door is not under test: an open writes the run's session row, held by the world's runner on Claude
  // Code, with the first turn as its prompt.
  const port: ScheduleRunSessionPort = {
    open: async (input: OpenRunSession) => {
      const runner = await db.workspace.findUniqueOrThrow({ where: { id: input.workspaceId }, select: { runnerId: true } });
      await db.session.create({
        data: {
          id: input.sessionId, ownerId: input.ownerId, creatorId: input.ownerId, workspaceId: input.workspaceId,
          title: input.title, prompt: input.prompt, provider: 'claude', engine: 'claude', providerBuiltin: true,
          dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: PermissionMode.AUTO,
          runSource: SessionRunSource.SCHEDULE, scheduleRunId: input.scheduleRunId, assignedRunnerId: runner.runnerId,
        },
      });
    },
    land: async () => undefined,
    interrupt: async () => undefined,
    complete: async () => undefined,
    end: async () => undefined,
  } as unknown as ScheduleRunSessionPort;
  const notifier = { notify: async (alert: ScheduleAlert) => void pushed.push(alert) };
  const realtime = { markRunnerChanged: () => undefined };
  schedules = new SchedulesService(prisma, clock, notifier, realtime);
  runs = new ScheduleRunsService(prisma, port, clock, notifier);
  conditions = new ConditionsService(prisma, undefined, clock);
  new ScheduleConditionHook(conditions, runs).onModuleInit();
});

after(async () => {
  if (skip) return;
  await db.$disconnect();
  await pg.end();
});

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  owner: ScheduleActor;
  agent: ScheduleActor;
}

async function world(label: string): Promise<World> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const sessionId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${label}-${RUN}-${ownerId}@schedule-when-grant.invalid`, name: label, passwordHash: 'x' } });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: `${label}-gpu`, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
      lastHeartbeatAt: FUTURE, capabilities: [], capabilitiesReportedAt: new Date(),
    },
  });
  await db.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: `${label}-ws`, enabled: true, workDir: `/srv/${label}`,
      repoUrl: 'https://github.com/example/repo.git', enableWorktree: true,
    },
  });
  await reconcileMachineFromWorkspace(db, workspaceId);
  await db.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, workspaceId, title: 'chat', prompt: 'p', provider: 'claude',
      engine: 'claude', providerBuiltin: true, dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: PermissionMode.DEFAULT,
    },
  });
  return { ownerId, runnerId, workspaceId, owner: { kind: 'OWNER', ownerId }, agent: { kind: 'SESSION', ownerId, sessionId } };
}

const PROBE = 'ceph df -f json | jq .stats.total_used_raw_ratio';
const GRANT = ['ceph df', 'ceph osd df', 'ceph -s'];
const BASELINE = 'ceph-raw-used@0.0812';

function guard(diagnosticCommands: unknown = GRANT, over: Partial<ScheduleCreateInput> = {}): ScheduleCreateInput {
  return {
    intent: 'Tell me when Ceph is above 90% and look at what is using the space',
    title: 'Ceph capacity guard',
    prompt: 'Look at what is using the space and say what could be cleared. Change nothing.',
    rule: {
      kind: 'WHEN',
      runsPerWeek: 7,
      condition: {
        text: 'Raw used above 90%', command: PROBE, compare: { op: 'GT', value: 90 }, holdSeconds: 0,
        rearm: { op: 'LT', value: 85 }, unit: '%',
      },
      diagnosticCommands,
    },
    timezone: 'UTC',
    accessLevel: 'CHECK_ONLY',
    baseline: { key: BASELINE, summary: 'Raw used is 8.12%. Nothing to report.' },
    ...over,
  };
}

/** A session asks, and the owner presses Create on the card. */
async function createdByCard(w: World, input = guard()) {
  clockNow = new Date(T0 - 60 * SECOND);
  const asked = await schedules.create(w.agent, input);
  assert.equal(asked.outcome, 'PENDING', "a session's create waits on the card");
  const decided = await schedules.decide(w.owner, asked.outcome === 'PENDING' ? asked.request.id : '', 'ALLOW');
  assert.equal(decided.outcome, 'ALLOWED');
  return decided.schedule!;
}

const conditionOf = (scheduleId: string) => db.condition.findFirstOrThrow({ where: { scheduleId } });
const runsOf = (scheduleId: string) => db.scheduleRun.findMany({ where: { scheduleId }, orderBy: { plannedAt: 'asc' } });
const runOf = (id: string) => db.scheduleRun.findUniqueOrThrow({ where: { id } });
const scheduleOf = (id: string) => db.schedule.findUniqueOrThrow({ where: { id } });

/** The runner reports a firing sample; the run starts with its session. */
async function fire(w: World, scheduleId: string, seconds: number, v: number) {
  const c = await conditionOf(scheduleId);
  clockNow = t(seconds);
  const sample: ConditionSampleReport = { conditionId: c.id, at: t(seconds).toISOString(), outcome: 'VALUE', value: v };
  assert.equal((await conditions.intake({ id: w.runnerId, ownerId: w.ownerId }, [sample])).stored, 1);
  const run = (await runsOf(scheduleId)).at(-1)!;
  assert.equal(run.trigger, 'CONDITION');
  await runs.startDue(25, scheduleId);
  const sessionId = (await runOf(run.id)).sessionId!;
  assert.ok(sessionId, 'the fired run has its session');
  return { run, sessionId };
}

/** The runner's approval door, with spies where a card would be announced: the session's stream and the push. */
function approvalDoor(w: World, sessionId: string) {
  const published: Array<{ sessionId: string; type: string }> = [];
  const phone: Array<{ sessionId: string; toolName: string }> = [];
  const realtimeSpy = new Proxy({}, {
    get: (_t, key) => key === 'publish'
      ? (id: string, event: { type: string }) => void published.push({ sessionId: id, type: event.type })
      : () => undefined,
  });
  const pushSpy = new Proxy({}, {
    get: (_t, key) => key === 'notifyApprovalRequest'
      ? async (id: string, _approvalId: string, toolName: string) => void phone.push({ sessionId: id, toolName })
      : () => undefined,
  });
  const inert = new Proxy({}, { get: () => () => undefined });
  const controller = new RunnerApiController(
    db as unknown as PrismaService, inert as never, realtimeSpy as never, pushSpy as never, inert as never, inert as never,
  );
  const ask = (toolName: string, input: Record<string, unknown>, extra: Record<string, string> = {}) =>
    controller.createApproval({ id: w.runnerId, ownerId: w.ownerId } as never, sessionId,
      { toolName, input, toolUseId: `tu-${randomUUID()}`, ...extra } as never);
  return { ask, published, phone };
}

async function assertDecidedByNobody(approvalId: string, status: 'ALLOWED' | 'DENIED') {
  const row = await db.approval.findUniqueOrThrow({ where: { id: approvalId } });
  assert.equal(row.status, status);
  assert.equal(row.decidedById, null, 'nobody decided it');
  assert.ok(row.decidedAt, 'answered at once');
  return row;
}

test('when-create-carries-grant', { skip }, async () => {
  const w = await world('carries');
  clockNow = new Date(T0 - 60 * SECOND);
  const asked = await schedules.create(w.agent, guard([' ceph df ', 'ceph osd df', 'ceph -s', 'ceph df']));
  assert.equal(asked.outcome, 'PENDING');
  const request = asked.outcome === 'PENDING' ? asked.request : null!;
  assert.equal(await db.schedule.count({ where: { ownerId: w.ownerId } }), 0, 'nothing is written before the press');
  assert.deepEqual((request.envelopeAsked as { diagnosticCommands?: string[] }).diagnosticCommands, GRANT,
    'the card asks for the commands, trimmed and once each');

  // The create card: the probe's lines and command, then the diagnostic commands on a line of their own.
  const [card] = await scheduleCardViews(db as never, w.ownerId, [request], clockNow);
  const lines = card.when!.condition!;
  assert.equal(lines.command, PROBE, 'the probe command, verbatim');
  assert.match(lines.detail, /Checked every 5 min/, 'the probe line says how often it is checked');
  assert.deepEqual(lines.diagnostics, { label: englishT(SCHEDULE_CONDITION_COPY.mayRun), commands: GRANT });
  assert.equal(englishT(SCHEDULE_CONDITION_COPY.mayRun), 'Its runs may run');
  assert.ok(!lines.diagnostics!.commands.includes(lines.command), 'two separate lines: the probe is not in the list');

  // A PAT can neither create nor decide; one press of the owner writes both.
  await assert.rejects(schedules.create({ kind: 'PAT', ownerId: w.ownerId }, guard()));
  const decided = await schedules.decide(w.owner, request.id, 'ALLOW');
  assert.equal(decided.outcome, 'ALLOWED');
  const schedule = await scheduleOf(decided.schedule!.id);
  assert.deepEqual(schedule.envelopeDiagnosticCommands, GRANT, 'the envelope holds the commands the owner approved');
  assert.ok(schedule.envelopeCommandHash, 'and the probe as its hash, as before');
  assert.deepEqual((schedule.rule as { diagnosticCommands?: string[] }).diagnosticCommands, GRANT);

  // Prefixes and wildcards are not taken.
  for (const bad of [['ceph:*'], ['ceph *'], ['*'], ['ceph df\nrm -rf /'], [''], 'ceph df']) {
    await assert.rejects(schedules.create(w.agent, guard(bad, { title: `bad ${JSON.stringify(bad)}` })),
      (e: { getResponse?: () => { code?: string } }) => e.getResponse?.().code === 'SCHEDULE_RULE_INVALID', JSON.stringify(bad));
  }

  // A session adding a command waits for Allow; the schedule's rule and envelope stay as approved.
  const more = await schedules.update(w.agent, schedule.id, { rule: { kind: 'WHEN', diagnosticCommands: [...GRANT, 'ceph health detail'] } });
  assert.equal(more.outcome, 'PENDING', 'adding a diagnostic command waits for the owner');
  assert.deepEqual(more.outcome === 'PENDING' ? more.request.widens : null, ['DIAGNOSTIC_COMMANDS']);
  const unchanged = await scheduleOf(schedule.id);
  assert.deepEqual(unchanged.envelopeDiagnosticCommands, GRANT);
  assert.deepEqual((unchanged.rule as { diagnosticCommands?: string[] }).diagnosticCommands, GRANT);
  const [widen] = await scheduleCardViews(db as never, w.ownerId, [more.outcome === 'PENDING' ? more.request : null!], clockNow);
  assert.deepEqual(widen.envelope!.widens, ['DIAGNOSTIC_COMMANDS']);

  // Dropping one applies at once and narrows what was approved: adding it back waits again.
  const fewer = await schedules.update(w.agent, schedule.id, { rule: { kind: 'WHEN', diagnosticCommands: ['ceph df', 'ceph -s'] } });
  assert.equal(fewer.outcome, 'APPLIED');
  const narrowed = await scheduleOf(schedule.id);
  assert.deepEqual(narrowed.envelopeDiagnosticCommands, ['ceph df', 'ceph -s']);
  const back = await schedules.update(w.agent, schedule.id, { rule: { kind: 'WHEN', diagnosticCommands: GRANT } });
  assert.equal(back.outcome, 'PENDING');

  // The owner's Allow writes the wider list back.
  const allowed = await schedules.decide(w.owner, back.outcome === 'PENDING' ? back.request.id : '', 'ALLOW');
  assert.equal(allowed.outcome, 'ALLOWED');
  assert.deepEqual((await scheduleOf(schedule.id)).envelopeDiagnosticCommands, GRANT);
});

test('condition-run-granted-command-no-card', { skip }, async () => {
  const w = await world('granted');
  const schedule = await createdByCard(w);
  const { run, sessionId } = await fire(w, schedule.id, 300, 91.2);
  const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
  for (const command of GRANT) assert.ok(session.prompt.includes(JSON.stringify(command)), `the first turn names ${command}`);
  assert.match(session.prompt, /Any other command that needs approval is refused at once/);

  const door = approvalDoor(w, sessionId);
  for (const command of GRANT) {
    const answer = await door.ask('Bash', { command, description: 'look' });
    assert.equal(answer.status, 'ALLOWED', command);
    const row = await assertDecidedByNobody(answer.id, 'ALLOWED');
    assert.equal(row.message, CONDITION_RUN_ALLOWED_MESSAGE);
  }
  // Surrounding whitespace is not part of the command.
  assert.equal((await door.ask('Bash', { command: '  ceph -s\n' })).status, 'ALLOWED');
  assert.deepEqual(door.published, [], 'no card was announced');
  assert.deepEqual(door.phone, [], 'and nobody was pushed');
  assert.notEqual(await runs.reconcileRun(run.id), 'AWAITING_APPROVAL', 'the run never waits on a person');
  assert.deepEqual((await runOf(run.id)).refusedCommands, []);
  assert.equal(await db.ownerRequest.count({ where: { scheduleId: schedule.id, state: 'PENDING' } }), 0, 'no Waiting on you item');
});

test('condition-run-outside-grant-refused-and-reports', { skip }, async () => {
  const w = await world('outside');
  // An orbit command listed by mistake: CHECK_ONLY's own denied list (scheduleRunDeniesApproval) still refuses it.
  const ORBIT = '/usr/local/bin/orbit task update x --status DONE';
  const schedule = await createdByCard(w, guard([...GRANT, ORBIT]));
  // A workspace Always-allow rule, as an earlier scheduled card would have written: it must not widen a condition run.
  await db.workspacePermissionRule.create({
    data: { workspaceId: w.workspaceId, toolName: 'Bash', ruleContent: 'ceph osd out 3', fromScheduleRun: true },
  });
  const { run, sessionId } = await fire(w, schedule.id, 300, 92.5);
  const door = approvalDoor(w, sessionId);

  const refusedNow: string[] = [];
  for (const [toolName, input, extra, refused] of [
    ['Bash', { command: 'ceph osd out 3' }, {}, 'ceph osd out 3'],
    ['Bash', { command: 'ceph df detail' }, {}, 'ceph df detail'],
    ['Bash', { command: 'ceph df && ceph osd pool rm x' }, {}, 'ceph df && ceph osd pool rm x'],
    ['Bash', { command: 'ceph df', env: { CEPH_ARGS: '--id admin' } }, {}, 'ceph df'],
    ['Bash', { command: 'ceph -s' }, { backgroundJobId: 'bgj_outside' }, 'ceph -s'],
    ['mcp__docs__write', { page: 'x' }, {}, 'mcp__docs__write'],
  ] as const) {
    const answer = await door.ask(toolName, input, extra);
    assert.equal(answer.status, 'DENIED', `${toolName} ${JSON.stringify(input)}`);
    const row = await assertDecidedByNobody(answer.id, 'DENIED');
    assert.ok(row.message, 'the engine is told why');
    refusedNow.push(refused);
  }
  const outside = await db.approval.findFirstOrThrow({ where: { sessionId, toolName: 'Bash', status: 'DENIED' }, orderBy: { createdAt: 'asc' } });
  assert.match(outside.message!, /Not run, and nobody was asked/);
  assert.ok(GRANT.every((c) => outside.message!.includes(JSON.stringify(c))), 'the refusal names what may be run');
  assert.match(outside.message!, /say in your report what you could not check/);

  // The level's denials come first: a listed orbit write is still refused by CHECK_ONLY.
  const orbit = await door.ask('Bash', { command: ORBIT });
  assert.equal(orbit.status, 'DENIED');
  assert.equal((await assertDecidedByNobody(orbit.id, 'DENIED')).message, CHECK_ONLY_REFUSED_MESSAGE,
    'refused by the level, not answered from the list');
  refusedNow.push(ORBIT);

  assert.deepEqual(door.published, [], 'no card was announced');
  assert.deepEqual(door.phone, [], 'and nobody was pushed');
  assert.notEqual(await runs.reconcileRun(run.id), 'AWAITING_APPROVAL', 'the run goes on');

  // The run reports, and its record says what was refused.
  clockNow = t(600);
  const reported = await runs.report(w.ownerId, sessionId, {
    outcome: 'CHANGED', key: 'above-90@2026-11-20', summary: 'Raw used 92.5%; pool rbd holds most. Could not run ceph osd out (refused).',
  });
  assert.equal(reported.run.state, 'CHANGED');
  const record = scheduleRunView(await runOf(run.id));
  assert.deepEqual(record.refusedCommands, refusedNow, 'the run record lists every refused request, in order');
  assert.equal(pushed.filter((a) => a.runId === run.id).length, 1, 'the firing is told once, when the run reports');

  // A timed run of a schedule at the same level asks as before: a card, announced and pushed.
  clockNow = t(700);
  const timed = await schedules.create(w.owner, {
    intent: 'Check Ceph every day', title: 'Daily Ceph check', prompt: 'Run ceph -s and report.', rule: { kind: 'DAILY', time: '10:00' },
    timezone: 'UTC', accessLevel: 'CHECK_ONLY', workspaceId: w.workspaceId,
  });
  assert.equal(timed.outcome, 'CREATED');
  const timedId = timed.outcome === 'CREATED' ? timed.schedule.id : '';
  const manualRun = await runs.runNow(w.owner, timedId);
  assert.equal(manualRun.trigger, 'MANUAL');
  await runs.startDue(25, timedId);
  const timedSession = (await runOf(manualRun.id)).sessionId!;
  const timedDoor = approvalDoor(w, timedSession);
  const card = await timedDoor.ask('Bash', { command: 'ceph df' });
  assert.equal(card.status, 'PENDING', 'a timed run still asks');
  assert.deepEqual(timedDoor.published.map((p) => p.type), ['approval_request']);
  const remembered = await timedDoor.ask('Bash', { command: 'ceph osd out 3' });
  assert.equal(remembered.status, 'ALLOWED', 'and its workspace Always-allow rule still answers it, as today');
  assert.deepEqual((await runOf(manualRun.id)).refusedCommands, []);
});

test('probe-is-not-a-grant', { skip }, async () => {
  const w = await world('probe');
  // The probe cannot be listed.
  await assert.rejects(schedules.create(w.agent, guard([...GRANT, PROBE])),
    (e: { getResponse?: () => { code?: string; message?: string } }) =>
      e.getResponse?.().code === 'SCHEDULE_RULE_INVALID' && /probe command/.test(e.getResponse?.().message ?? ''));
  const schedule = await createdByCard(w);
  // Nor added later, nor can the probe be changed into a listed command.
  await assert.rejects(schedules.update(w.agent, schedule.id, { rule: { kind: 'WHEN', diagnosticCommands: [...GRANT, PROBE] } }),
    (e: { getResponse?: () => { code?: string } }) => e.getResponse?.().code === 'SCHEDULE_RULE_INVALID');
  await assert.rejects(schedules.update(w.agent, schedule.id, { rule: { kind: 'WHEN', condition: { command: 'ceph df' } } }),
    (e: { getResponse?: () => { code?: string } }) => e.getResponse?.().code === 'SCHEDULE_RULE_INVALID');
  const kept = await scheduleOf(schedule.id);
  assert.ok(!kept.envelopeDiagnosticCommands.includes(PROBE));
  assert.equal((kept.rule as { condition: { command: string } }).condition.command, PROBE);

  // A condition run asking for the probe command is refused: it was approved as the probe, never as a command to run.
  const { run, sessionId } = await fire(w, schedule.id, 300, 95);
  const door = approvalDoor(w, sessionId);
  const answer = await door.ask('Bash', { command: PROBE });
  assert.equal(answer.status, 'DENIED');
  await assertDecidedByNobody(answer.id, 'DENIED');
  assert.deepEqual((await runOf(run.id)).refusedCommands, [PROBE]);
  assert.deepEqual(door.published, []);
  assert.deepEqual(door.phone, []);
  // CHECK_ONLY's own refusal of anything but a shell command is unchanged for a condition run.
  const tool = await door.ask('AskUserQuestion', { questions: [{ question: 'Clear it?', options: [{ label: 'Yes' }] }] });
  assert.equal((await assertDecidedByNobody(tool.id, 'DENIED')).message, CHECK_ONLY_REFUSED_MESSAGE);
});
