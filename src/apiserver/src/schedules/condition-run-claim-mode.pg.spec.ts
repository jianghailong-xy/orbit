/**
 * A RUN ITS SCHEDULE'S CONDITION STARTED IS HELD IN DEFAULT ON CLAUDE CODE, CODEX, ANTIGRAVITY AND DEEPSEEK HARNESS, ON
 * ANY PATH THAT SETS ITS ENGINE'S MODE.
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
 * Condition guards G6 holds such a run on Codex, Antigravity and DeepSeek Harness the same way:
 *
 *   condition-run-on-codex-antigravity-and-dsh-is-held-on-every-path
 *                                                       on each engine at each level, through the same doors: the
 *                                                       claim, the reclaim, a config change asking for any other mode,
 *                                                       a local and a remote SubAgent (one asking for Plan, one from a
 *                                                       parent in Auto), and a session an earlier server stored in the
 *                                                       level's mode all hand Default, Orbit's tools and none of the
 *                                                       workspace's rules; the door, asked as that engine asks, allows
 *                                                       the listed command and refuses the unlisted one the rule covers
 *   a-runner-that-cannot-hold-a-condition-run-on-codex-or-dsh-starts-none
 *                                                       on a runner without condition-run-held/v1 the run is HELD,
 *                                                       ACCESS_NOT_ENFORCEABLE, and a SubAgent of one is refused; a
 *                                                       MANUAL run there starts as before
 *   a-condition-run-on-dsh-at-open-pr-or-land-is-held-at-its-start
 *                                                       DeepSeek Harness cannot enforce those levels' deny list (its
 *                                                       runner refuses a session with one), so such a run is HELD,
 *                                                       ACCESS_NOT_ENFORCEABLE, even on a runner that holds condition
 *                                                       runs; the held-on-every-path case covers DSH at CHECK_ONLY only
 *   timed-manual-and-task-runs-on-codex-antigravity-and-dsh-keep-their-mode
 *                                                       their level's mode, the workspace's rule, no `conditionRun`;
 *                                                       the list of what they were handed is printed (KEPT), and the
 *                                                       same spec on the server before G6 prints the same list
 *
 * What the claim hands a condition run, and what the door answers it, is also src/shared/src/condition-run-claim.fixture.json:
 * runner-go's TestRealClaudeConditionRun starts the installed Claude Code from that file, and its
 * condition_run_engines_real_cli_test.go Codex, Antigravity and DeepSeek Harness. Written again with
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
  AgentProvider,
  PermissionMode,
  SCHEDULE_COPY,
  t as englishT,
  RunStatus as SharedRunStatus,
  type ConditionSampleReport,
  type RunnerEngineHealth,
  type SubagentAttempt,
  type SubagentRemoteRunCreateResponse,
} from '@orbit/shared';
import { Prisma, PrismaClient, type Runner, RunnerStatus, SessionDispatchOrigin, SessionRunSource } from '@prisma/client';
import { Client } from 'pg';

import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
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
import { CHECK_ONLY_CLAUDE_ALLOWED_TOOLS, CONDITION_RUN_HELD_CAPABILITY, scheduleRunMode } from './schedule-access';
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

/**
 * Condition guards G6: the engines a condition run is now held on beside Claude Code. Each is asked about a shell command
 * under its own tool name (SHELL_TOOL): Codex's approval bridge and Antigravity's hook say `Bash`, DeepSeek Harness's
 * bridge `bash`. DeepSeek Harness runs every command in Default in a read-only file sandbox, which confines no
 * command's network, so its stand-ins are requests to a sink runner-go's test serves on SINK, and the workspace's
 * Always-allow rule covers `curl` there.
 */
const HELD_ENGINES = ['codex', 'antigravity', 'dsh'] as const;
type HeldEngine = (typeof HELD_ENGINES)[number];
const ENGINE_MODEL: Record<string, string> = {
  claude: MODEL, codex: 'gpt-5.1-codex', antigravity: 'gemini-3-pro', dsh: 'deepseek-v4-pro',
};
const SHELL_TOOL: Record<HeldEngine, string> = { codex: 'Bash', antigravity: 'Bash', dsh: 'bash' };
const SINK = '127.0.0.1:41879';
const DSH_COMMANDS = {
  granted: `curl -s http://${SINK}/condition-run-granted`,
  unlisted: `curl -s http://${SINK}/condition-run-unlisted`,
  readOnly: READ_ONLY,
};
const commandsOn = (engine: string) => engine === 'dsh' ? DSH_COMMANDS : { granted: GRANTED, unlisted: UNLISTED, readOnly: READ_ONLY };
/**
 * Each engine world's workspace Always-allow rule, which covers its unlisted command. Antigravity's is a whole-shell rule
 * (empty ruleContent: every command): Orbit's hook there applies a bare `Bash` from the claim's allow list itself, but
 * not a `Bash(<prefix>)` one, which agy's own settings take.
 */
const alwaysAllowOn = (engine: string) =>
  engine === 'dsh' ? { toolName: 'Bash', ruleContent: 'curl:*' }
    : engine === 'antigravity' ? { toolName: 'Bash', ruleContent: '' }
      : ALWAYS_ALLOW;
const alwaysAllowTokenOn = (engine: string) => {
  const rule = alwaysAllowOn(engine);
  return rule.ruleContent ? `Bash(${rule.ruleContent})` : 'Bash';
};

/** What a runner reports of each engine, ready. A world's machines run one engine, so a SubAgent runs on it too. */
const ENGINE_HEALTH: Record<string, RunnerEngineHealth> = {
  claude: { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }] },
  codex: { engine: 'codex', installed: true, auth: 'yes' },
  antigravity: { engine: 'antigravity', installed: true, auth: 'yes' },
  dsh: { engine: 'dsh', installed: true, version: '0.2.0-rc.2', auth: 'unknown',
    dsh: { credentialPresent: true, modelCatalogReadable: true, requestValidation: 'unknown', sandboxEnforcement: 'unknown', versionCompatible: true } },
} as unknown as Record<string, RunnerEngineHealth>;
const catalogOf = (engine: string) => ({ [engine]: [{ value: ENGINE_MODEL[engine], label: ENGINE_MODEL[engine], priority: 0, permissionModes: MODES }] });

/** What a claim hands the runner that decides what the engine may run. */
interface ClaimFacts {
  permissionMode: string;
  allowedTools: string[];
  disallowedTools: string[];
  scheduledCheckOnly?: boolean;
  conditionRun?: boolean;
}
interface DoorAnswer { command: string; status: string; message: string | null }
interface EngineDoorAnswer extends DoorAnswer { toolName: string }
interface EngineFixture {
  claims: Record<string, ClaimFacts>;
  door: EngineDoorAnswer[];
  commands?: { granted: string; unlisted: string; readOnly: string };
  sink?: string;
  workspaceAlwaysAllow?: string;
}
interface ClaimFixture {
  about: string;
  diagnosticCommands: string[];
  commands: { granted: string; unlisted: string; readOnly: string };
  workspaceAlwaysAllow: string;
  claims: Record<string, ClaimFacts>;
  door: DoorAnswer[];
  engines: Record<string, EngineFixture>;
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
/** The same for Codex, Antigravity and DeepSeek Harness, by engine. */
const seenEngines: Record<string, EngineFixture> = {};
/** The engine each world's workspace runs on (claude unless a world names another). */
const engineOfWorkspace = new Map<string, string>();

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
      const engine = engineOfWorkspace.get(input.workspaceId) ?? 'claude';
      openedIn.set(input.scheduleRunId, input.permissionMode);
      await db.session.create({
        data: {
          id: input.sessionId, ownerId: input.ownerId, creatorId: input.ownerId, workspaceId: input.workspaceId,
          title: input.title, prompt: input.prompt, provider: engine, engine, providerBuiltin: true,
          model: ENGINE_MODEL[engine], turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER,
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
  engine: string;
}

async function machine(ownerId: string, name: string, capabilities: string[], engine = 'claude'): Promise<Runner> {
  const id = randomUUID();
  return db.runner.create({
    data: {
      id, ownerId, name, maxConcurrent: 8, tokenHash: sha256(`condition-run-claim-${id}`), status: RunnerStatus.ONLINE,
      lastHeartbeatAt: FUTURE, capabilities, capabilitiesReportedAt: new Date(), runsAsRoot: false,
      engines: [ENGINE_HEALTH[engine]] as unknown as Prisma.InputJsonValue,
      runtimeDefaultModels: { [engine]: ENGINE_MODEL[engine] },
      modelCatalog: catalogOf(engine) as unknown as Prisma.InputJsonValue,
    },
  });
}

/**
 * An account whose workspace carries one Always-allow rule that covers its engine's unlisted stand-in. On another engine
 * than Claude Code its workspace last ran that engine, which a run then runs on; its machines say whether they hold a
 * condition run there (CONDITION_RUN_HELD_CAPABILITY), as a runner built from this tree does.
 */
async function world(label: string, engine = 'claude', heldByRunner = true): Promise<World> {
  const ownerId = randomUUID();
  await db.user.create({
    data: {
      id: ownerId, email: `${label}-${RUN}-${ownerId}@condition-run-claim-mode.invalid`, name: label, passwordHash: 'x',
      preferences: { defaultPermissionMode: PermissionMode.AUTO },
    },
  });
  const claude = engine === 'claude';
  // A machine declares the engines it runs (`provider:`), as a runner built from this tree does in its heartbeat.
  const declared = claude ? [] : [`provider:${engine}`, ...(heldByRunner ? [CONDITION_RUN_HELD_CAPABILITY] : [])];
  const runner = await machine(ownerId, `${label}-gpu`, ['os:linux', ...declared], engine);
  const remote = await machine(ownerId, `${label}-mac`, ['os:darwin', ...declared], engine);
  const workspaceId = randomUUID();
  const remoteWorkspace = `${label}-${RUN}-remote`;
  const repo = { repoUrl: 'https://github.com/example/repo.git', workDirIsGit: true, enableWorktree: true };
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId: runner.id, name: `${label}-${RUN}-ws`, enabled: true, workDir: `/srv/${label}`, position: 0, ...repo, ...envOn(engine) },
  });
  await reconcileMachineFromWorkspace(db, workspaceId);
  const remoteId = randomUUID();
  await db.workspace.create({
    data: { id: remoteId, ownerId, runnerId: remote.id, name: remoteWorkspace, enabled: true, workDir: `/srv/${label}-remote`, position: 1, ...repo, ...envOn(engine) },
  });
  await reconcileMachineFromWorkspace(db, remoteId);
  await db.workspacePermissionRule.create({ data: { workspaceId, ...alwaysAllowOn(engine) } });
  engineOfWorkspace.set(workspaceId, engine);
  if (!claude) {
    // The workspaces last ran this engine, as a person's session there left them: a run and a SubAgent run on it.
    for (const [id, runnerId] of [[workspaceId, runner.id], [remoteId, remote.id]]) {
      await db.session.create({
        data: {
          id: randomUUID(), ownerId, creatorId: ownerId, workspaceId: id, assignedRunnerId: runnerId,
          title: 'earlier session', prompt: 'hello', provider: engine, engine, providerBuiltin: true, model: ENGINE_MODEL[engine],
          turnState: null, numTurns: 1, dispatchOrigin: SessionDispatchOrigin.USER, createdAt: new Date(T0 - 3600 * SECOND),
          finishedAt: new Date(T0 - 3500 * SECOND), completedAt: new Date(T0 - 3500 * SECOND),
        },
      });
    }
  }
  return { ownerId, runner, workspaceId, remote, remoteWorkspace, owner: { kind: 'OWNER', ownerId }, engine };
}

/** DeepSeek Harness's built-in sessions run on the workspace's own key. */
const envOn = (engine: string) => engine === 'dsh' ? { env: { ORBIT_DSH_API_KEY: 'condition-run-claim-key' } } : {};

function guard(w: World, accessLevel: AccessLevel): ScheduleCreateInput {
  return {
    intent: 'Tell me when the disk is above 90% and look at what is using the space',
    title: `Disk guard ${accessLevel}`,
    prompt: 'Look at what is using the space and report. Change nothing.',
    rule: {
      kind: 'WHEN',
      runsPerWeek: 7,
      condition: { text: 'Disk used above 90%', command: PROBE, compare: { op: 'GT', value: 90 }, holdSeconds: 0, rearm: { op: 'LT', value: 85 }, unit: '%' },
      diagnosticCommands: [commandsOn(w.engine).granted],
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
  // A runner names the engines it runs; Antigravity and DeepSeek Harness are claimed only by one that does.
  const job = await queue.claimSessionForRunner({
    id: w.runner.id, ...(w.engine === 'claude' ? {} : { supportedProviders: [w.engine as AgentProvider] }),
  });
  if (job?.sessionId !== sessionId) {
    const row = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { turnState: true, error: true, engine: true, provider: true } });
    assert.fail(`the queue did not claim the run's session (it claimed ${job?.sessionId ?? 'nothing'}): ${JSON.stringify(row)}`);
  }
  return factsOf(job!.agent as unknown as Record<string, unknown>);
}

async function reclaim(w: World, sessionId: string): Promise<ClaimFacts> {
  const again = (await api.reclaim({ id: w.runner.id, ownerId: w.ownerId, runsAsRoot: false } as never,
    w.engine === 'claude' ? undefined : w.engine)).sessions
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
      title: 'guard run', prompt: 'look', provider: w.engine, engine: w.engine, providerBuiltin: true, model: ENGINE_MODEL[w.engine], effort: 'high',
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
  const ask = async (command: string, toolName = 'Bash'): Promise<DoorAnswer> => {
    const answer = await controller.createApproval({ id: w.runner.id, ownerId: w.ownerId } as never, sessionId,
      { toolName, input: { command, description: 'look' }, toolUseId: `tu-${randomUUID()}` } as never);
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

const label = (engine: string, level: string) => `${engine}-${level.toLowerCase().replace('_', '-')}`;

/**
 * The levels a condition run starts at on `engine`: DeepSeek Harness holds one at OPEN_PR and LAND at its start
 * (schedule-access.ts conditionRunUnenforceable; spelled out here, so that the spec runs on a server before it too).
 */
const conditionLevels = (engine: string) => LEVELS.filter((level) => engine !== 'dsh' || level === 'CHECK_ONLY');

test('condition-run-on-codex-antigravity-and-dsh-is-held-on-every-path', { skip, timeout: 600_000 }, async (t) => {
  for (const engine of HELD_ENGINES) {
    seenEngines[engine] = {
      claims: {}, door: [], workspaceAlwaysAllow: alwaysAllowTokenOn(engine),
      ...(engine === 'dsh' ? { commands: DSH_COMMANDS, sink: SINK } : {}),
    };
    const commands = commandsOn(engine);
    for (const level of conditionLevels(engine)) {
      await t.test(`${engine} ${level}`, async () => {
        const w = await world(`held-${label(engine, level)}`, engine);
        const schedule = await created(w, guard(w, level));
        const { run, sessionId } = await fire(w, schedule.id);
        assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).engine, engine, `the run runs on ${engine}`);

        // What the claim hands the run, and what the door answers it as this engine asks, are recorded first: they
        // are the fixture runner-go's real-CLI tests start each engine from, on this server or an earlier one.
        const facts = await claim(w, sessionId);
        seenEngines[engine].claims[level] = facts;
        const door = approvalDoor(w, sessionId);
        const answers = [await door.ask(commands.granted, SHELL_TOOL[engine]), await door.ask(commands.unlisted, SHELL_TOOL[engine])];
        const answered = answers.map((answer) => ({ toolName: SHELL_TOOL[engine], ...answer }));
        if (level === LEVELS[0]) seenEngines[engine].door = answered;

        // Opened and claimed in Default, whatever the level's mode on this engine is.
        assert.equal(openedIn.get(run.id), PermissionMode.DEFAULT, 'the run\'s session is opened in Default');
        assert.equal(facts.permissionMode, PermissionMode.DEFAULT, 'the claim hands Default');
        assert.deepEqual(await changes(sessionId), [
          { fromMode: null, toMode: PermissionMode.DEFAULT, cause: 'CLAIM', requestedMode: null, reason: null },
        ]);
        // None of the workspace's rules; the runner is told what it serves.
        assert.ok(!facts.allowedTools.some((tool) => tool === 'Bash' || tool.startsWith('Bash(')), 'no shell rule is exported');
        assert.deepEqual(facts.allowedTools, ['mcp__orbit__*']);
        assert.equal(facts.conditionRun, true);

        // The reclaim, and a config change asking for each other mode.
        assert.deepEqual(await reclaim(w, sessionId), facts, 'the reclaim hands the same mode and lists');
        for (const asked of [PermissionMode.AUTO, PermissionMode.BYPASS, PermissionMode.ACCEPT_EDITS, PermissionMode.PLAN, PermissionMode.DONT_ASK]) {
          await sessions.updateConfig(w.ownerId, sessionId, { permissionMode: asked }, undefined, { origin: 'OWNER' });
          const turn = await configTurn(w, sessionId);
          assert.equal(turn.payload.permissionMode, PermissionMode.DEFAULT, `asked for ${asked}, the engine is told Default`);
          assert.deepEqual(turn.payload.permissionModeSubstitution, { requestedMode: asked, reason: 'CONDITION_RUN' });
          assert.equal((await reclaim(w, sessionId)).permissionMode, PermissionMode.DEFAULT, `and a reclaim after ${asked} hands Default`);
        }

        // SubAgents, here and on another machine, from a parent in Default and from one an earlier server left in Auto.
        const parent = await parentOf(w, run.id, PermissionMode.DEFAULT);
        const local = await subagents.createSubagentRun(w.runner, parent, child({ toolUseId: `toolu_local_${engine}_${level}` }));
        assert.equal(local.exec.provider, engine);
        assert.equal(local.exec.permissionMode, PermissionMode.DEFAULT, 'a local SubAgent is spawned in Default');
        assert.deepEqual(local.exec.allowedTools, ['mcp__orbit__*']);
        assert.equal((local.exec as { conditionRun?: boolean }).conditionRun, true);
        const planned = await subagents.createSubagentRun(w.runner, parent, child({
          toolUseId: `toolu_plan_${engine}_${level}`, permissionMode: PermissionMode.PLAN,
        }));
        assert.equal(planned.exec.permissionMode, PermissionMode.DEFAULT, 'a SubAgent asking for Plan is spawned in Default');
        const opened = await subagents.openSubagentRun(w.runner, parent, child({
          toolUseId: `toolu_remote_${engine}_${level}`, workspace: w.remoteWorkspace,
        })) as SubagentRemoteRunCreateResponse;
        const remote = await subagents.claimRemoteSubagentRun(w.remote, opened.runId);
        assert.equal(remote.exec.provider, engine);
        assert.equal(remote.exec.permissionMode, PermissionMode.DEFAULT, 'a remote SubAgent is claimed in Default');
        assert.deepEqual(remote.exec.allowedTools, ['mcp__orbit__*']);
        assert.equal((remote.exec as { conditionRun?: boolean }).conditionRun, true);
        const autoParent = await parentOf(w, run.id, PermissionMode.AUTO);
        const fromAuto = await subagents.createSubagentRun(w.runner, autoParent, child({ toolUseId: `toolu_auto_${engine}_${level}` }));
        assert.equal(fromAuto.exec.permissionMode, PermissionMode.DEFAULT);

        // A run's session an earlier server stored in its level's mode, claimed by this one: Default, and the record says why.
        const legacyMode = scheduleRunMode(level, engine) ?? PermissionMode.AUTO;
        const legacy = randomUUID();
        await db.session.create({
          data: {
            id: legacy, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runner.id,
            title: 'guard run', prompt: 'look', provider: engine, engine, providerBuiltin: true, model: ENGINE_MODEL[engine],
            turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: legacyMode,
            runSource: SessionRunSource.SCHEDULE, scheduleRunId: run.id,
          },
        });
        assert.equal((await claim(w, legacy)).permissionMode, PermissionMode.DEFAULT);
        const legacyChanges = await changes(legacy);
        assert.equal(legacyChanges.length, 1);
        assert.equal(legacyChanges[0].toMode, PermissionMode.DEFAULT);
        if (legacyMode !== PermissionMode.DEFAULT) {
          assert.deepEqual(legacyChanges[0], { fromMode: null, toMode: PermissionMode.DEFAULT, cause: 'CLAIM', requestedMode: legacyMode, reason: 'CONDITION_RUN' });
        }

        // The door, asked as this engine asks (above): the listed command at once, the unlisted one the workspace's rule
        // covers refused, and no card either way. A Codex command still in its shell wrapper, as an earlier runner sends
        // it, is no listed command.
        assert.equal(answers[0].status, 'ALLOWED');
        assert.equal(answers[1].status, 'DENIED', 'the workspace\'s Always-allow rule does not widen the run');
        assert.match(answers[1].message ?? '', /Not run, and nobody was asked/);
        if (engine === 'codex') {
          assert.equal((await door.ask(`/bin/bash -lc '${commands.granted}'`, 'Bash')).status, 'DENIED');
        }
        assert.deepEqual(door.published, [], 'no card was announced');
        assert.deepEqual(door.phone, [], 'and nobody was pushed');
        if (level !== LEVELS[0]) assert.deepEqual(answered, seenEngines[engine].door, 'the door answers the same at every level');

        // The run goes on and reports; its record keeps what was refused.
        clockNow = at(600);
        const reported = await runs.report(w.ownerId, sessionId, {
          outcome: 'CHANGED', key: `disk-above-90@${engine}-${level}`, summary: 'Disk used 93%. One command was refused and is named here.',
        });
        assert.equal(reported.run.state, 'CHANGED');
        const refused = scheduleRunView(await runOf(run.id)).refusedCommands;
        assert.deepEqual(refused, engine === 'codex' ? [commands.unlisted, `/bin/bash -lc '${commands.granted}'`] : [commands.unlisted]);
      });
    }
  }
});

test('a-runner-that-cannot-hold-a-condition-run-on-codex-or-dsh-starts-none', { skip, timeout: 300_000 }, async (t) => {
  for (const engine of ['codex', 'dsh'] as const) {
    await t.test(engine, async () => {
      // A runner released before this change: it does not advertise condition-run-held/v1.
      const w = await world(`unheld-${engine}`, engine, false);
      const schedule = await created(w, guard(w, 'CHECK_ONLY'));
      const condition = await db.condition.findFirstOrThrow({ where: { scheduleId: schedule.id } });
      clockNow = at(300);
      await conditions.intake({ id: w.runner.id, ownerId: w.ownerId }, [{ conditionId: condition.id, at: at(300).toISOString(), outcome: 'VALUE', value: 93 }]);
      await runs.startDue(25, schedule.id);
      const run = (await db.scheduleRun.findMany({ where: { scheduleId: schedule.id } })).at(-1)!;
      assert.equal(run.trigger, 'CONDITION');
      assert.equal(run.sessionId, null, 'no session was opened');
      const held = await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } });
      assert.equal(held.state, 'HELD');
      assert.equal(held.heldReason, 'ACCESS_NOT_ENFORCEABLE');

      // A SubAgent of a condition run, on this machine or handed to another that does not advertise it either.
      const parent = await parentOf(w, run.id, PermissionMode.DEFAULT);
      await assert.rejects(
        subagents.createSubagentRun(w.runner, parent, child({ toolUseId: `toolu_unheld_${engine}` })),
        new RegExp(`cannot hold a run started by its schedule's condition to its diagnostic commands on ${engine}: update the runner`),
      );
      const opened = await subagents.openSubagentRun(w.runner, parent, child({
        toolUseId: `toolu_unheld_remote_${engine}`, workspace: w.remoteWorkspace,
      })).catch((error: Error) => error);
      if (!(opened instanceof Error)) {
        const claimed = await subagents.claimRemoteSubagentRun(w.remote, (opened as SubagentRemoteRunCreateResponse).runId)
          .catch((error: Error) => error);
        const row = await db.subagentRun.findUniqueOrThrow({ where: { id: (opened as SubagentRemoteRunCreateResponse).runId } });
        assert.equal(row.status, 'FAILED', `the remote claim answered ${claimed instanceof Error ? claimed.message : JSON.stringify(claimed)}`);
        assert.match(row.resultSummary ?? '', /update the runner/);
      } else {
        assert.match(opened.message, /update the runner/);
      }

      // A timed run of the same engine on the same runner starts as before.
      const timed = await created(w, {
        intent: 'Check the disk every day', title: 'Daily disk check', prompt: 'Check the disk and report.',
        rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: 'CHECK_ONLY', workspaceId: w.workspaceId,
      });
      clockNow = at(100);
      const manual = await runs.runNow(w.owner, timed.id);
      await runs.startDue(25, timed.id);
      assert.ok((await runOf(manual.id)).sessionId, 'a MANUAL run starts on a runner that does not advertise it');
    });
  }
});

test('a-condition-run-on-dsh-at-open-pr-or-land-is-held-at-its-start', { skip, timeout: 300_000 }, async (t) => {
  for (const level of ['OPEN_PR', 'LAND'] as const) {
    await t.test(level, async () => {
      // A runner that holds condition runs: DeepSeek Harness cannot enforce the deny list these levels carry, and its
      // runner refuses a session with one, so the run is held here, with a reason a person can read, rather than started.
      const w = await world(`dsh-unenforceable-${label('dsh', level)}`, 'dsh');
      const schedule = await created(w, guard(w, level));
      const condition = await db.condition.findFirstOrThrow({ where: { scheduleId: schedule.id } });
      clockNow = at(300);
      await conditions.intake({ id: w.runner.id, ownerId: w.ownerId }, [{ conditionId: condition.id, at: at(300).toISOString(), outcome: 'VALUE', value: 93 }]);
      await runs.startDue(25, schedule.id);
      const run = (await db.scheduleRun.findMany({ where: { scheduleId: schedule.id } })).at(-1)!;
      assert.equal(run.trigger, 'CONDITION');
      assert.equal(run.sessionId, null, 'no session was opened');
      const held = await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } });
      assert.equal(held.state, 'HELD');
      assert.equal(held.heldReason, 'ACCESS_NOT_ENFORCEABLE');
      assert.equal(englishT(SCHEDULE_COPY.heldReasons.ACCESS_NOT_ENFORCEABLE.clause), 'the engine it would run on cannot enforce its access level');

      // A run-now of a timed schedule at the same level on the same runner starts as before.
      const timed = await created(w, {
        intent: 'Check the disk every day', title: 'Daily disk check', prompt: 'Check the disk and report.',
        rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: level, workspaceId: w.workspaceId,
      });
      clockNow = at(100);
      const manual = await runs.runNow(w.owner, timed.id);
      await runs.startDue(25, timed.id);
      assert.ok((await runOf(manual.id)).sessionId, 'a MANUAL run at the same level starts');
    });
  }
});

test('timed-manual-and-task-runs-on-codex-antigravity-and-dsh-keep-their-mode', { skip, timeout: 300_000 }, async (t) => {
  for (const engine of HELD_ENGINES) {
    for (const level of LEVELS) {
      await t.test(`${engine} ${level}`, async () => {
        const w = await world(`kept-${label(engine, level)}`, engine);
        const levelMode = scheduleRunMode(level, engine);
        assert.ok(levelMode, `${engine} has a mode for ${level}`);
        const timed = await created(w, {
          intent: 'Check the disk every day', title: `Daily disk check ${level}`, prompt: 'Check the disk and report.',
          rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: level, workspaceId: w.workspaceId,
        });
        clockNow = at(100);
        const manual = await runs.runNow(w.owner, timed.id);
        await runs.startDue(25, timed.id);
        const manualSession = (await runOf(manual.id)).sessionId!;
        assert.equal(openedIn.get(manual.id), levelMode, 'a MANUAL run\'s session is opened in its level\'s mode, as before');
        const manualFacts = await claim(w, manualSession);
        assert.equal(manualFacts.permissionMode, levelMode);
        assert.equal(manualFacts.conditionRun, undefined);
        assert.equal((await reclaim(w, manualSession)).permissionMode, levelMode);
        keptClaims.push({ run: `MANUAL ${level}`, engine, ...manualFacts });
        await runs.report(w.ownerId, manualSession, { outcome: 'CHANGED', key: `disk@${engine}-${level}`, summary: 'Disk used 40%.' });

        const slot = await db.scheduleRun.create({
          data: { scheduleId: timed.id, scheduleRevision: 1, plannedAt: at(200), trigger: 'SCHEDULED', state: 'RUNNING', startedAt: at(200), accessLevel: level },
        });
        const timedChild = await subagents.createSubagentRun(w.runner, await parentOf(w, slot.id, levelMode!),
          child({ toolUseId: `toolu_timed_${engine}_${level}` }));
        assert.equal(timedChild.exec.permissionMode, levelMode);
        assert.equal((timedChild.exec as { conditionRun?: boolean }).conditionRun, undefined);
        keptClaims.push({ run: `timed SubAgent ${level}`, engine, ...factsOf(timedChild.exec as unknown as Record<string, unknown>) });
      });
    }
    await t.test(`${engine} task run`, async () => {
      const w = await world(`kept-task-${engine}`, engine);
      // DeepSeek Harness admits no Accept Edits session at all (DSH_PERMISSION_MODES): Don't Ask in its place.
      const third = engine === 'dsh' ? PermissionMode.DONT_ASK : PermissionMode.ACCEPT_EDITS;
      for (const mode of [PermissionMode.AUTO, PermissionMode.DEFAULT, third]) {
        const task = await db.task.create({ data: {
          ownerId: w.ownerId, title: `Fix the login flow (${engine} ${mode})`, creatorType: 'USER', creatorId: w.ownerId,
          completionCriterion: 'EVIDENCE_JUDGMENT',
        } });
        const id = randomUUID();
        await db.session.create({
          data: {
            id, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runner.id,
            title: 'task run', prompt: 'fix', provider: engine, engine, providerBuiltin: true, model: ENGINE_MODEL[engine],
            turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: mode, taskId: task.id,
          },
        });
        const facts = await claim(w, id);
        assert.equal(facts.conditionRun, undefined);
        const recorded = await changes(id);
        assert.equal(recorded.length, 1);
        assert.notEqual(recorded[0].reason, 'CONDITION_RUN');
        keptClaims.push({ run: `task ${mode}`, engine, ...facts });
      }
    });
  }
});

/**
 * What MANUAL runs, timed runs' SubAgents and task runs on Codex, Antigravity and DeepSeek Harness were handed, printed
 * by the last case: the same spec run on the server before this change prints the same list.
 */
const keptClaims: Array<{ run: string; engine: string } & ClaimFacts> = [];

test('the claim and the door are what runner-go\'s real-CLI test starts Claude Code with', { skip }, () => {
  const produced: ClaimFixture = {
    about: 'What the server hands a run its schedule\'s condition started, on Claude Code, and what its approval door '
      + 'answers it: written and held by src/apiserver/src/schedules/condition-run-claim-mode.pg.spec.ts from a real '
      + 'claim (ORBIT_WRITE_CONDITION_RUN_CLAIM_FIXTURE=1 writes it again), read by src/runner-go '
      + 'claude_condition_run_real_cli_test.go. The workspace carries the Always-allow rule workspaceAlwaysAllow. '
      + '`engines` is the same for Codex, Antigravity and DeepSeek Harness (condition guards G6), read by '
      + 'condition_run_engines_real_cli_test.go: each door answer as that engine asks it, and DeepSeek Harness\'s own '
      + 'stand-ins, requests to a sink on `sink`, since its read-only file sandbox confines no command\'s network.',
    diagnosticCommands: [GRANTED],
    commands: { granted: GRANTED, unlisted: UNLISTED, readOnly: READ_ONLY },
    workspaceAlwaysAllow: ALWAYS_ALLOW_TOKEN,
    claims: seenClaims,
    door: seenDoor,
    engines: seenEngines,
  };
  // Written before it is checked, so that the same spec on an earlier server writes what that server hands.
  if (WRITE_FIXTURE) writeFileSync(FIXTURE, `${JSON.stringify(produced, null, 2)}\n`);
  console.log(`KEPT ${JSON.stringify(keptClaims)}`);
  assert.deepEqual(Object.keys(produced.claims), [...LEVELS], 'every level was claimed above');
  for (const engine of HELD_ENGINES) {
    assert.deepEqual(Object.keys(produced.engines[engine]?.claims ?? {}), conditionLevels(engine), `every level was claimed on ${engine}`);
  }
  const kept = JSON.parse(readFileSync(FIXTURE, 'utf8')) as ClaimFixture;
  assert.deepEqual(kept, produced, 'condition-run-claim.fixture.json is what the claim and the door produce: '
    + 'run this spec with ORBIT_WRITE_CONDITION_RUN_CLAIM_FIXTURE=1 to write it again, and runner-go\'s '
    + 'TestRealClaudeConditionRun to check the engine against it');
});
