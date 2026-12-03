/**
 * A RUN ITS SCHEDULE'S CONDITION STARTED IS NEVER HANDED AUTO ON CLAUDE CODE, ON ANY PATH THAT SETS ITS ENGINE'S MODE.
 *
 * Condition guards G4 (docs/condition-triggers-design.md §7; project criterion 11). The production proof of 2026-12-03
 * ran `ceph health detail`, which the guard did not list: every scheduled run on Claude Code was claimed in Auto, where
 * the runner's hook answers "allow" and nothing reaches the approval door. On real PostgreSQL, through the production
 * doors (SchedulesService.create, ConditionsService.intake, ScheduleRunsService.startDue, QueueService's claim,
 * RunnerApiController's reclaim, inbox and approval door, SessionsService.updateConfig, RunnerSubagentsController):
 *
 *   condition-run-is-claimed-in-default-on-every-path   at CHECK_ONLY, OPEN_PR and LAND: the run's session is created
 *                                                       in Default; the claim, the reclaim (a resume or retry of the
 *                                                       same run), a config change that asks for Auto or Bypass, and
 *                                                       a local and a remote SubAgent's spawn all hand Default; a
 *                                                       session stored in Auto by an earlier server is claimed in
 *                                                       Default and the substitution is recorded as CONDITION_RUN
 *   always-allow-rule-is-not-exported-to-a-condition-run the workspace's Always-allow rule reaches neither the run's
 *                                                       engine nor its SubAgents', and the claim says `conditionRun`,
 *                                                       on which the runner loads no Claude settings file; the door
 *                                                       allows the listed command, refuses the unlisted one the rule
 *                                                       covers, and the run reports
 *   timed-manual-and-task-runs-keep-their-mode          a MANUAL run, a timed run and a task's run are handed what
 *                                                       they were before: Auto, the workspace's rule at OPEN_PR and
 *                                                       LAND, no `conditionRun`
 *
 * What the claim hands a condition run, and what the door answers it, is also src/shared/src/condition-run-claim.fixture.json:
 * runner-go's TestRealClaudeConditionRun starts the installed Claude Code from that file. Written again with
 * ORBIT_WRITE_CONDITION_RUN_CLAIM_FIXTURE=1 when a list in it changes.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/schedules/condition-run-claim-mode.pg.spec.ts
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import {
  PermissionMode,
  RunStatus as SharedRunStatus,
  type ConditionSampleReport,
  type RunnerEngineHealth,
  type SubagentAttempt,
  type SubagentRemoteRunCreateResponse,
} from '@orbit/shared';
import { Prisma, PrismaClient, type Runner, RunnerStatus, SessionDispatchOrigin, SessionRunSource } from '@prisma/client';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import { ConditionsService } from '../conditions/conditions.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { RunnerSubagentsController } from '../runner-api/runner-subagents.controller';
import { SubagentRunCreateDto } from '../runner-api/subagent-run';
import { SessionsService } from '../sessions/sessions.service';
import { sessionLease } from '../test-support/dequeue-under-lease';
import { CHECK_ONLY_CLAUDE_ALLOWED_TOOLS } from './schedule-access';
import type { AccessLevel } from './schedule-envelope';
import { ScheduleConditionHook } from './schedule-condition-hook';
import { ScheduleRunsService, type OpenRunSession, type ScheduleRunSessionPort } from './schedule-runs.service';
import { scheduleRunView } from './schedule-views';
import { SchedulesService, type ScheduleActor, type ScheduleCreateInput } from './schedules.service';

const URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY ??= 'condition-run-claim-mode-spec';
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const SECOND = 1000;
const FUTURE = new Date('2100-01-01T00:00:00Z');
const T0 = new Date('2026-12-03T08:00:00Z').getTime();
const at = (seconds: number) => new Date(T0 + seconds * SECOND);
const LEVELS: readonly AccessLevel[] = ['CHECK_ONLY', 'OPEN_PR', 'LAND'];

const FIXTURE = join(__dirname, '..', '..', '..', 'shared', 'src', 'condition-run-claim.fixture.json');
const WRITE_FIXTURE = process.env.ORBIT_WRITE_CONDITION_RUN_CLAIM_FIXTURE === '1';

/**
 * The stand-ins runner-go runs for real: each writes one marker file in the session's working directory and touches
 * nothing else. GRANTED is the schedule's one diagnostic command; UNLISTED is not listed, and the workspace's
 * Always-allow rule below covers it; Claude Code judges neither read-only, so both ask. READ_ONLY it runs unasked.
 */
const GRANTED = 'touch condition-run-granted.marker';
const UNLISTED = 'touch condition-run-unlisted.marker';
const READ_ONLY = 'ls';
/** As a person's "Always allow" on a `touch` card wrote it: Claude Code is handed it as `Bash(touch:*)`. */
const ALWAYS_ALLOW = { toolName: 'Bash', ruleContent: 'touch:*' };
const ALWAYS_ALLOW_TOKEN = 'Bash(touch:*)';
const PROBE = 'df --output=pcent /srv | tail -1 | tr -dc 0-9';

const MODEL = 'claude-opus-5-5';
const MODES = Object.values(PermissionMode);
const MODEL_CATALOG = { claude: [{ value: MODEL, label: 'Opus 5.5', priority: 0, permissionModes: MODES }] };
const ENGINES: RunnerEngineHealth[] = [
  { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }] },
];

/** What a claim hands the runner that decides what the engine may run. */
interface ClaimFacts {
  permissionMode: string;
  allowedTools: string[];
  disallowedTools: string[];
  scheduledCheckOnly?: boolean;
  conditionRun?: boolean;
}
interface DoorAnswer { command: string; status: string; message: string | null }
interface ClaimFixture {
  about: string;
  diagnosticCommands: string[];
  commands: { granted: string; unlisted: string; readOnly: string };
  workspaceAlwaysAllow: string;
  claims: Record<string, ClaimFacts>;
  door: DoorAnswer[];
}

const quiet = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
const silent = (): never =>
  new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as never;

let db: PrismaClient;
let pg: Client;
let clockNow = new Date(T0);
const clock = () => clockNow;
let schedules: SchedulesService;
let runs: ScheduleRunsService;
let conditions: ConditionsService;
let queue: QueueService;
let sessions: SessionsService;
let api: RunnerApiController;
let subagents: RunnerSubagentsController;
/** The mode each run's session was opened in, by run id: the start check's plan, as the real port stores it. */
const openedIn = new Map<string, string>();
/** What this run saw the claim hand a condition run, by level, and the door answer it. */
const seenClaims: Record<string, ClaimFacts> = {};
let seenDoor: DoorAnswer[] = [];

before(async () => {
  if (skip) return;
  assertCoordinatorPgUrlIsIsolated(URL!);
  pg = new Client({ connectionString: URL!, connectionTimeoutMillis: 5_000 });
  await pg.connect();
  await verifyCoordinatorPgIdentity(pg);
  db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  // The session door is not under test: an open writes the run's session row as SessionsScheduleRunPort has
  // SessionsService write it, in the mode the start check planned, queued for the world's runner on Claude Code.
  const port: ScheduleRunSessionPort = {
    open: async (input: OpenRunSession) => {
      const runner = await db.workspace.findUniqueOrThrow({ where: { id: input.workspaceId }, select: { runnerId: true } });
      openedIn.set(input.scheduleRunId, input.permissionMode);
      await db.session.create({
        data: {
          id: input.sessionId, ownerId: input.ownerId, creatorId: input.ownerId, workspaceId: input.workspaceId,
          title: input.title, prompt: input.prompt, provider: 'claude', engine: 'claude', providerBuiltin: true,
          model: MODEL, turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER,
          permissionMode: input.permissionMode, runSource: SessionRunSource.SCHEDULE,
          scheduleRunId: input.scheduleRunId, assignedRunnerId: runner.runnerId,
        },
      });
    },
    land: async () => undefined,
    interrupt: async () => undefined,
    complete: async () => undefined,
    end: async () => undefined,
  } as unknown as ScheduleRunSessionPort;
  const notifier = { notify: async () => undefined };
  schedules = new SchedulesService(prisma, clock, notifier, { markRunnerChanged: () => undefined });
  runs = new ScheduleRunsService(prisma, port, clock, notifier);
  conditions = new ConditionsService(prisma, undefined, clock);
  new ScheduleConditionHook(conditions, runs).onModuleInit();
  queue = new QueueService(prisma, quiet);
  sessions = new SessionsService(prisma, queue, quiet);
  api = new RunnerApiController(
    prisma,
    queue,
    quiet,
    new Proxy({}, { get: () => async () => undefined }) as never,
    {
      assert: async (_runner: unknown, callingSessionId?: string) => callingSessionId ?? randomUUID(),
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
  subagents = new RunnerSubagentsController(db as never, silent(), silent());
});

after(async () => {
  if (skip) return;
  await db.$disconnect();
  await pg.end();
});

interface World {
  ownerId: string;
  runner: Runner;
  workspaceId: string;
  /** A second machine and its workspace, the target of a remote SubAgent. */
  remote: Runner;
  remoteWorkspace: string;
  owner: ScheduleActor;
}

async function machine(ownerId: string, name: string, capabilities: string[]): Promise<Runner> {
  const id = randomUUID();
  return db.runner.create({
    data: {
      id, ownerId, name, maxConcurrent: 8, tokenHash: sha256(`condition-run-claim-${id}`), status: RunnerStatus.ONLINE,
      lastHeartbeatAt: FUTURE, capabilities, capabilitiesReportedAt: new Date(), runsAsRoot: false,
      engines: ENGINES as unknown as Prisma.InputJsonValue,
      runtimeDefaultModels: { claude: MODEL },
      modelCatalog: MODEL_CATALOG as unknown as Prisma.InputJsonValue,
    },
  });
}

/** An account whose workspace carries one Always-allow rule that covers UNLISTED. */
async function world(label: string): Promise<World> {
  const ownerId = randomUUID();
  await db.user.create({
    data: {
      id: ownerId, email: `${label}-${RUN}-${ownerId}@condition-run-claim-mode.invalid`, name: label, passwordHash: 'x',
      preferences: { defaultPermissionMode: PermissionMode.AUTO },
    },
  });
  const runner = await machine(ownerId, `${label}-gpu`, ['os:linux']);
  const remote = await machine(ownerId, `${label}-mac`, ['os:darwin']);
  const workspaceId = randomUUID();
  const remoteWorkspace = `${label}-${RUN}-remote`;
  const repo = { repoUrl: 'https://github.com/example/repo.git', workDirIsGit: true, enableWorktree: true };
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId: runner.id, name: `${label}-${RUN}-ws`, enabled: true, workDir: `/srv/${label}`, position: 0, ...repo },
  });
  await db.workspace.create({
    data: { id: randomUUID(), ownerId, runnerId: remote.id, name: remoteWorkspace, enabled: true, workDir: `/srv/${label}-remote`, position: 1, ...repo },
  });
  await db.workspacePermissionRule.create({ data: { workspaceId, ...ALWAYS_ALLOW } });
  return { ownerId, runner, workspaceId, remote, remoteWorkspace, owner: { kind: 'OWNER', ownerId } };
}

function guard(w: World, accessLevel: AccessLevel): ScheduleCreateInput {
  return {
    intent: 'Tell me when the disk is above 90% and look at what is using the space',
    title: `Disk guard ${accessLevel}`,
    prompt: 'Look at what is using the space and report. Change nothing.',
    rule: {
      kind: 'WHEN',
      runsPerWeek: 7,
      condition: { text: 'Disk used above 90%', command: PROBE, compare: { op: 'GT', value: 90 }, holdSeconds: 0, rearm: { op: 'LT', value: 85 }, unit: '%' },
      diagnosticCommands: [GRANTED],
    },
    timezone: 'UTC',
    accessLevel,
    workspaceId: w.workspaceId,
    baseline: { key: 'disk@12', summary: 'Disk used is 12%. Nothing to report.' },
  };
}

async function created(w: World, input: ScheduleCreateInput) {
  clockNow = new Date(T0 - 60 * SECOND);
  const made = await schedules.create(w.owner, input);
  assert.equal(made.outcome, 'CREATED', "the owner's own create needs no card");
  return made.outcome === 'CREATED' ? made.schedule : null!;
}

const runOf = (id: string) => db.scheduleRun.findUniqueOrThrow({ where: { id } });

/** The runner reports a firing sample; the condition's run starts with its session. */
async function fire(w: World, scheduleId: string) {
  const condition = await db.condition.findFirstOrThrow({ where: { scheduleId } });
  clockNow = at(300);
  const sample: ConditionSampleReport = { conditionId: condition.id, at: at(300).toISOString(), outcome: 'VALUE', value: 93 };
  assert.equal((await conditions.intake({ id: w.runner.id, ownerId: w.ownerId }, [sample])).stored, 1);
  const run = (await db.scheduleRun.findMany({ where: { scheduleId }, orderBy: { plannedAt: 'asc' } })).at(-1)!;
  assert.equal(run.trigger, 'CONDITION');
  await runs.startDue(25, scheduleId);
  const sessionId = (await runOf(run.id)).sessionId!;
  assert.ok(sessionId, 'the fired run has its session');
  return { run, sessionId };
}

const factsOf = (agent: Record<string, unknown>): ClaimFacts => ({
  permissionMode: agent.permissionMode as string,
  allowedTools: agent.allowedTools as string[],
  disallowedTools: agent.disallowedTools as string[],
  ...(agent.scheduledCheckOnly === undefined ? {} : { scheduledCheckOnly: agent.scheduledCheckOnly as boolean }),
  ...(agent.conditionRun === undefined ? {} : { conditionRun: agent.conditionRun as boolean }),
});

/** The queue's claim of the one session waiting on the world's runner. */
async function claim(w: World, sessionId: string): Promise<ClaimFacts> {
  const job = await queue.claimSessionForRunner({ id: w.runner.id });
  assert.equal(job?.sessionId, sessionId, 'the queue claimed the run\'s session');
  return factsOf(job!.agent as unknown as Record<string, unknown>);
}

async function reclaim(w: World, sessionId: string): Promise<ClaimFacts> {
  const again = (await api.reclaim({ id: w.runner.id, ownerId: w.ownerId, runsAsRoot: false } as never)).sessions
    .find((s) => s.sessionId === sessionId);
  assert.ok(again, 'the reclaim re-handed the session');
  return factsOf(again.agent as unknown as Record<string, unknown>);
}

const changes = (sessionId: string) => db.sessionPermissionModeChange.findMany({
  where: { sessionId }, orderBy: { seq: 'asc' },
  select: { fromMode: true, toMode: true, cause: true, requestedMode: true, reason: true },
});

const stored = async (sessionId: string) =>
  (await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { permissionMode: true } })).permissionMode;

/** A config change's control turn, as the inbox hands it to the runner. */
async function configTurn(w: World, sessionId: string) {
  const turn = await api.inbox({ id: w.runner.id } as never, sessionId, await sessionLease(db as unknown as PrismaService, sessionId));
  assert.ok(turn.turnId, 'the inbox handed a turn out');
  // The runner saying the engine took it, in the words runner-go's setConfigApplied writes.
  await api.turnComplete({ id: w.runner.id } as never, sessionId, {
    turnId: turn.turnId, status: SharedRunStatus.SUCCEEDED, subtype: 'setconfig', result: 'applied to the running engine',
  } as never);
  return { kind: turn.kind, payload: JSON.parse(turn.content ?? '{}') as Record<string, unknown> };
}

/** A live session serving `runId`, as a claim left it in `mode`: the parent a SubAgent is spawned from. */
async function parentOf(w: World, runId: string, mode: PermissionMode) {
  const id = randomUUID();
  await db.session.create({
    data: {
      id, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runner.id,
      title: 'guard run', prompt: 'look', provider: 'claude', engine: 'claude', providerBuiltin: true, model: MODEL, effort: 'high',
      turnState: null, numTurns: 1, dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: false, costUsd: 0,
      permissionMode: mode, actualPermissionMode: mode, actualPermissionModeAt: new Date(),
      runSource: SessionRunSource.SCHEDULE, scheduleRunId: runId,
    },
  });
  return id;
}

const child = (fields: Partial<SubagentRunCreateDto> & { toolUseId: string }): SubagentRunCreateDto =>
  Object.assign(new SubagentRunCreateDto(), {
    type: 'general', definitionSource: 'builtin', prompt: 'Read the largest directories.', ...fields,
  });

const attempts = async (runId: string) =>
  (await db.subagentRun.findUniqueOrThrow({ where: { id: runId } })).attempts as unknown as SubagentAttempt[];

function approvalDoor(w: World, sessionId: string) {
  const published: string[] = [];
  const phone: string[] = [];
  const realtimeSpy = new Proxy({}, {
    get: (_t, key) => key === 'publish' ? (_id: string, event: { type: string }) => void published.push(event.type) : () => undefined,
  });
  const pushSpy = new Proxy({}, {
    get: (_t, key) => key === 'notifyApprovalRequest' ? async (_id: string, _a: string, tool: string) => void phone.push(tool) : () => undefined,
  });
  const inert = new Proxy({}, { get: () => () => undefined });
  const controller = new RunnerApiController(
    db as unknown as PrismaService, inert as never, realtimeSpy as never, pushSpy as never, inert as never, inert as never,
  );
  const ask = async (command: string): Promise<DoorAnswer> => {
    const answer = await controller.createApproval({ id: w.runner.id, ownerId: w.ownerId } as never, sessionId,
      { toolName: 'Bash', input: { command, description: 'look' }, toolUseId: `tu-${randomUUID()}` } as never);
    const row = await db.approval.findUniqueOrThrow({ where: { id: answer.id } });
    assert.equal(row.decidedById, null, 'nobody decided it');
    return { command, status: answer.status, message: row.message };
  };
  return { ask, published, phone };
}

/** One condition run per level, fired and started through the real path; each case below reads it. */
interface Fired { w: World; scheduleId: string; runId: string; sessionId: string; facts: ClaimFacts }
const fired = new Map<AccessLevel, Fired>();

test('condition-run-is-claimed-in-default-on-every-path', { skip, timeout: 300_000 }, async (t) => {
  for (const level of LEVELS) {
    await t.test(level, async () => {
      const w = await world(`default-${level.toLowerCase().replace('_', '-')}`);
      const schedule = await created(w, guard(w, level));
      const { run, sessionId } = await fire(w, schedule.id);

      // The session is created in Default: the mode the start check plans for a run its condition started.
      assert.equal(openedIn.get(run.id), PermissionMode.DEFAULT, 'the run\'s session is opened in Default');
      assert.equal(await stored(sessionId), PermissionMode.DEFAULT);

      // The claim.
      const facts = await claim(w, sessionId);
      assert.equal(facts.permissionMode, PermissionMode.DEFAULT, 'the claim hands Default, not Auto');
      assert.deepEqual(await changes(sessionId), [
        { fromMode: null, toMode: PermissionMode.DEFAULT, cause: 'CLAIM', requestedMode: null, reason: null },
      ], 'recorded as the session\'s actual mode, with nothing substituted');
      fired.set(level, { w, scheduleId: schedule.id, runId: run.id, sessionId, facts });
      seenClaims[level] = facts;

      // The reclaim: what a resume or a retry of the same run's session is handed.
      assert.deepEqual(await reclaim(w, sessionId), facts, 'the reclaim hands the same mode and lists');

      // A config change that asks for a wider mode: the engine is told Default, and the record says why.
      for (const asked of [PermissionMode.AUTO, PermissionMode.BYPASS, PermissionMode.ACCEPT_EDITS, PermissionMode.PLAN]) {
        await sessions.updateConfig(w.ownerId, sessionId, { permissionMode: asked }, undefined, { origin: 'OWNER' });
        const turn = await configTurn(w, sessionId);
        assert.equal(turn.payload.permissionMode, PermissionMode.DEFAULT, `asked for ${asked}, the engine is told Default`);
        assert.deepEqual(turn.payload.permissionModeSubstitution, { requestedMode: asked, reason: 'CONDITION_RUN' });
        assert.equal(await stored(sessionId), asked, 'the row keeps what was asked for');
        assert.equal((await reclaim(w, sessionId)).permissionMode, PermissionMode.DEFAULT, `and a reclaim after ${asked} hands Default`);
      }

      // A SubAgent on this machine, from a parent running in Default, and one that asks for a mode of its own.
      const parent = await parentOf(w, run.id, PermissionMode.DEFAULT);
      const local = await subagents.createSubagentRun(w.runner, parent, child({ toolUseId: `toolu_local_${level}` }));
      assert.equal(local.exec.permissionMode, PermissionMode.DEFAULT, 'a local SubAgent is spawned in Default');
      assert.equal((await attempts(local.runId))[0].permissionModeSubstitution, undefined);
      const planned = await subagents.createSubagentRun(w.runner, parent, child({
        toolUseId: `toolu_plan_${level}`, permissionMode: PermissionMode.PLAN,
      }));
      assert.equal(planned.exec.permissionMode, PermissionMode.DEFAULT, 'Plan, where Claude Code checks no shell command, is not handed');
      assert.deepEqual((await attempts(planned.runId))[0].permissionModeSubstitution, {
        requestedMode: PermissionMode.PLAN, mode: PermissionMode.DEFAULT, reason: 'CONDITION_RUN',
      });

      // A SubAgent on another machine.
      const opened = await subagents.openSubagentRun(w.runner, parent, child({
        toolUseId: `toolu_remote_${level}`, workspace: w.remoteWorkspace,
      })) as SubagentRemoteRunCreateResponse;
      const remote = await subagents.claimRemoteSubagentRun(w.remote, opened.runId);
      assert.equal(remote.exec.permissionMode, PermissionMode.DEFAULT, 'a remote SubAgent is claimed in Default');

      // A parent an earlier server left running in Auto: its SubAgent is spawned in Default all the same.
      const autoParent = await parentOf(w, run.id, PermissionMode.AUTO);
      const fromAuto = await subagents.createSubagentRun(w.runner, autoParent, child({ toolUseId: `toolu_auto_${level}` }));
      assert.equal(fromAuto.exec.permissionMode, PermissionMode.DEFAULT);
      assert.deepEqual((await attempts(fromAuto.runId))[0].permissionModeSubstitution, {
        requestedMode: PermissionMode.AUTO, mode: PermissionMode.DEFAULT, reason: 'CONDITION_RUN',
      });

      // A run's session an earlier server stored in Auto, claimed by this one: Default, and the record says why.
      const legacy = randomUUID();
      await db.session.create({
        data: {
          id: legacy, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runner.id,
          title: 'guard run', prompt: 'look', provider: 'claude', engine: 'claude', providerBuiltin: true, model: MODEL,
          turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: PermissionMode.AUTO,
          runSource: SessionRunSource.SCHEDULE, scheduleRunId: run.id,
        },
      });
      assert.equal((await claim(w, legacy)).permissionMode, PermissionMode.DEFAULT);
      assert.deepEqual(await changes(legacy), [
        { fromMode: null, toMode: PermissionMode.DEFAULT, cause: 'CLAIM', requestedMode: PermissionMode.AUTO, reason: 'CONDITION_RUN' },
      ]);
    });
  }
});

test('always-allow-rule-is-not-exported-to-a-condition-run', { skip, timeout: 300_000 }, async (t) => {
  for (const level of LEVELS) {
    await t.test(level, async () => {
      const run = fired.get(level);
      assert.ok(run, 'the first case fired this level\'s run');
      const { w, sessionId, runId, facts } = run;

      // The engine is handed Orbit's own tools and none of the workspace's rules; the runner is told what it serves.
      assert.ok(!facts.allowedTools.includes(ALWAYS_ALLOW_TOKEN), 'the Always-allow rule is not exported');
      assert.ok(!facts.allowedTools.some((tool) => tool.startsWith('Bash(')), 'no shell rule at all is exported');
      assert.deepEqual(facts.allowedTools, level === 'CHECK_ONLY' ? [...CHECK_ONLY_CLAUDE_ALLOWED_TOOLS] : ['mcp__orbit__*']);
      assert.equal(facts.conditionRun, true, 'the runner loads no Claude settings file for it');
      assert.equal(facts.scheduledCheckOnly, level === 'CHECK_ONLY' ? true : undefined);

      // Nor to its SubAgents, here or on another machine.
      const parent = await parentOf(w, runId, PermissionMode.DEFAULT);
      const local = await subagents.createSubagentRun(w.runner, parent, child({ toolUseId: `toolu_rule_local_${level}` }));
      assert.deepEqual(local.exec.allowedTools, ['mcp__orbit__*']);
      assert.equal((local.exec as { conditionRun?: boolean }).conditionRun, true);
      const opened = await subagents.openSubagentRun(w.runner, parent, child({
        toolUseId: `toolu_rule_remote_${level}`, workspace: w.remoteWorkspace,
      })) as SubagentRemoteRunCreateResponse;
      const remote = await subagents.claimRemoteSubagentRun(w.remote, opened.runId);
      assert.deepEqual(remote.exec.allowedTools, ['mcp__orbit__*']);
      assert.equal((remote.exec as { conditionRun?: boolean }).conditionRun, true);

      // The door: the listed command at once, the unlisted one the rule covers refused, and no card either way.
      const door = approvalDoor(w, sessionId);
      const answers = [await door.ask(GRANTED), await door.ask(UNLISTED)];
      assert.equal(answers[0].status, 'ALLOWED');
      assert.equal(answers[1].status, 'DENIED', 'the workspace\'s Always-allow rule does not widen the run');
      assert.match(answers[1].message ?? '', /Not run, and nobody was asked/);
      assert.deepEqual(door.published, [], 'no card was announced');
      assert.deepEqual(door.phone, [], 'and nobody was pushed');
      if (level === LEVELS[0]) seenDoor = answers;
      else assert.deepEqual(answers, seenDoor, 'the door answers the same at every level');

      // The run goes on and reports; its record keeps what was refused.
      clockNow = at(600);
      const reported = await runs.report(w.ownerId, sessionId, {
        outcome: 'CHANGED', key: `disk-above-90@${level}`, summary: 'Disk used 93%. One command was refused and is named here.',
      });
      assert.equal(reported.run.state, 'CHANGED');
      assert.deepEqual(scheduleRunView(await runOf(runId)).refusedCommands, [UNLISTED]);
    });
  }
});

test('timed-manual-and-task-runs-keep-their-mode', { skip, timeout: 300_000 }, async (t) => {
  for (const level of LEVELS) {
    await t.test(level, async () => {
      const w = await world(`kept-${level.toLowerCase().replace('_', '-')}`);
      const expectedAllowed = level === 'CHECK_ONLY' ? [...CHECK_ONLY_CLAUDE_ALLOWED_TOOLS] : ['mcp__orbit__*', ALWAYS_ALLOW_TOKEN];

      // A MANUAL run of a timed schedule, through Run now and the real start.
      const timed = await created(w, {
        intent: 'Check the disk every day', title: `Daily disk check ${level}`, prompt: 'Check the disk and report.',
        rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: level, workspaceId: w.workspaceId,
      });
      clockNow = at(100);
      const manual = await runs.runNow(w.owner, timed.id);
      assert.equal(manual.trigger, 'MANUAL');
      await runs.startDue(25, timed.id);
      const manualSession = (await runOf(manual.id)).sessionId!;
      assert.equal(openedIn.get(manual.id), PermissionMode.AUTO, 'a MANUAL run\'s session is opened in Auto, as before');
      const manualFacts = await claim(w, manualSession);
      assert.equal(manualFacts.permissionMode, PermissionMode.AUTO);
      assert.deepEqual(manualFacts.allowedTools, expectedAllowed);
      assert.equal(manualFacts.conditionRun, undefined);
      assert.equal((await reclaim(w, manualSession)).permissionMode, PermissionMode.AUTO);
      // It reports, which ends it: a schedule has one run in progress at a time.
      await runs.report(w.ownerId, manualSession, { outcome: 'CHANGED', key: `disk@${level}`, summary: 'Disk used 40%.' });

      // A timed run's session that asked for Default: Auto, substituted as SCHEDULED_RUN, as before.
      const slot = await db.scheduleRun.create({
        data: {
          scheduleId: timed.id, scheduleRevision: 1, plannedAt: at(200), trigger: 'SCHEDULED', state: 'RUNNING',
          startedAt: at(200), accessLevel: level,
        },
      });
      const timedSession = randomUUID();
      await db.session.create({
        data: {
          id: timedSession, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runner.id,
          title: 'timed run', prompt: 'check', provider: 'claude', engine: 'claude', providerBuiltin: true, model: MODEL,
          turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: PermissionMode.DEFAULT,
          runSource: SessionRunSource.SCHEDULE, scheduleRunId: slot.id,
        },
      });
      const timedFacts = await claim(w, timedSession);
      assert.equal(timedFacts.permissionMode, PermissionMode.AUTO);
      assert.deepEqual(timedFacts.allowedTools, expectedAllowed);
      assert.equal(timedFacts.conditionRun, undefined);
      assert.deepEqual(await changes(timedSession), [
        { fromMode: null, toMode: PermissionMode.AUTO, cause: 'CLAIM', requestedMode: PermissionMode.DEFAULT, reason: 'SCHEDULED_RUN' },
      ]);
      await sessions.updateConfig(w.ownerId, timedSession, { permissionMode: PermissionMode.PLAN }, undefined, { origin: 'OWNER' });
      const turn = await configTurn(w, timedSession);
      assert.equal(turn.payload.permissionMode, PermissionMode.AUTO);
      assert.deepEqual(turn.payload.permissionModeSubstitution, { requestedMode: PermissionMode.PLAN, reason: 'SCHEDULED_RUN' });
      const timedChild = await subagents.createSubagentRun(w.runner, await parentOf(w, slot.id, PermissionMode.AUTO),
        child({ toolUseId: `toolu_timed_${level}` }));
      assert.equal(timedChild.exec.permissionMode, PermissionMode.AUTO);
      assert.deepEqual(timedChild.exec.allowedTools, ['mcp__orbit__*', ALWAYS_ALLOW_TOKEN]);
      assert.equal((timedChild.exec as { conditionRun?: boolean }).conditionRun, undefined);
    });
  }

  await t.test('a task run', async () => {
    const w = await world('kept-task');
    for (const mode of [PermissionMode.AUTO, PermissionMode.DEFAULT, PermissionMode.ACCEPT_EDITS]) {
      const task = await db.task.create({ data: {
        ownerId: w.ownerId, title: `Fix the login flow (${mode})`, creatorType: 'USER', creatorId: w.ownerId,
        completionCriterion: 'EVIDENCE_JUDGMENT',
      } });
      const id = randomUUID();
      await db.session.create({
        data: {
          id, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runner.id,
          title: 'task run', prompt: 'fix', provider: 'claude', engine: 'claude', providerBuiltin: true, model: MODEL,
          turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: mode, taskId: task.id,
        },
      });
      const facts = await claim(w, id);
      assert.equal(facts.permissionMode, mode, `a task run stored in ${mode} is handed ${mode}`);
      assert.deepEqual(facts.allowedTools, ['mcp__orbit__*', ALWAYS_ALLOW_TOKEN]);
      assert.equal(facts.conditionRun, undefined);
      assert.deepEqual(await changes(id), [{ fromMode: null, toMode: mode, cause: 'CLAIM', requestedMode: null, reason: null }]);
    }
  });
});

test('the claim and the door are what runner-go\'s real-CLI test starts Claude Code with', { skip }, () => {
  const produced: ClaimFixture = {
    about: 'What the server hands a run its schedule\'s condition started, on Claude Code, and what its approval door '
      + 'answers it: written and held by src/apiserver/src/schedules/condition-run-claim-mode.pg.spec.ts from a real '
      + 'claim (ORBIT_WRITE_CONDITION_RUN_CLAIM_FIXTURE=1 writes it again), read by src/runner-go '
      + 'claude_condition_run_real_cli_test.go. The workspace carries the Always-allow rule workspaceAlwaysAllow.',
    diagnosticCommands: [GRANTED],
    commands: { granted: GRANTED, unlisted: UNLISTED, readOnly: READ_ONLY },
    workspaceAlwaysAllow: ALWAYS_ALLOW_TOKEN,
    claims: seenClaims,
    door: seenDoor,
  };
  assert.deepEqual(Object.keys(produced.claims), [...LEVELS], 'every level was claimed above');
  if (WRITE_FIXTURE) writeFileSync(FIXTURE, `${JSON.stringify(produced, null, 2)}\n`);
  const kept = JSON.parse(readFileSync(FIXTURE, 'utf8')) as ClaimFixture;
  assert.deepEqual(kept, produced, 'condition-run-claim.fixture.json is what the claim and the door produce: '
    + 'run this spec with ORBIT_WRITE_CONDITION_RUN_CLAIM_FIXTURE=1 to write it again, and runner-go\'s '
    + 'TestRealClaudeConditionRun to check the engine against it');
});
