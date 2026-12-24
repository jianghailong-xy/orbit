import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreatorType, Prisma, PrismaClient, RunnerStatus, TaskStatus } from '@prisma/client';
import { RunStatus } from '@orbit/shared';

import { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { establishProjectContractForPgTest } from '../projects/project-contract-test-helper';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import {
  ORCHESTRATOR_WORKSPACE_CREATE_FIELDS,
  RunnerAgentsController,
} from '../runner-api/runner-agents.controller';
import { RunnerOrchestrationAuthorizer } from '../runner-api/runner-orchestration-authorizer';
import { subagentRouteInput } from '../runner-api/subagent-route';
import { SessionsService } from '../sessions/sessions.service';
import { CreateWorkspaceDto, UpdateWorkspaceDto } from '../workspaces/dto';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { subagentCandidateRefusal } from './model-routing';
import { TasksService } from './tasks.service';
import { turnStateOfWord } from '../sessions/session-turn-state';

/**
 * P5 of model routing (docs/model-routing-design.md §6; contract §7.4 R1–R4): routing may move a
 * fresh run to another engine, for a reason it writes down.
 *
 * Since 2026-11-20 the pick at a run's tier is the SubAgent router's (routeSubagent), over the pool
 * subagentRouteInput reads for the Agent's runner: every provider × engine × model of the owner, less
 * engines not installed or signed out there and accounts at 90% of a window, ranked by Optimize For
 * (Cost here: subscriptions first, then the quota expiring soonest, then headroom, then the owner's
 * provider order). The Agent's own engine and credential keep the run while they can take it at the
 * tier; the router's ranking decides where it goes when they cannot. The Agent's
 * `modelRoutingProviders` list is no longer read: any provider in the pool may take it.
 *
 * The router's rules are unit-tested (model-routing.spec.ts). What is proven here, on a real
 * PostgreSQL and through the doors that start a run — Run Now (`execute`) and the sweep
 * (`reconcileReadyTasks`, whose re-arm the task read reports as `autoRunSkipped`):
 *  - the list is still stored and still the owner's: the user API writes it, the agent tools cannot;
 *  - an engine signed out on the runner, or with a window at 90% or more for the account the run
 *    would use, leaves the pool — the Agent's own engine included — and with nothing left the run
 *    keeps the Agent's model;
 *  - a verification run prefers an engine the task it verifies did not last run on;
 *  - a run that moved is a new Session on the other engine, the task's pins untouched, and a paused
 *    run is never moved;
 *  - the sweep's quota gate judges the engine the run will be created on — the routed one, else the
 *    task's provider pin — not the Agent's seed.
 *
 * Every task here is unpinned unless a case says otherwise, so its engine is the Agent's own: the
 * seed, which with no session opened by hand is claude. Each Agent has smart selection on unless a
 * case says otherwise, and the coordinator suggested M.
 */

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const CODEX = 'gpt-6.2-sol';
/** The Agent's own effort: what a run that is not routed gets. */
const AGENT_EFFORT = 'max';
const HINT_REASON = 'one service plus its spec';
const TIER_M = `[coordinator] Tier M: suggested by the coordinator — ${HINT_REASON}`;
const WEEKLY_LIMIT = "You've hit your weekly limit · resets 1pm (Europe/Berlin)";
/** Three days out: a window that stays in force for the whole spec. */
const RESETS = new Date(Date.now() + 3 * 24 * 3600_000).toISOString();
const WEEK_MINS = 7 * 24 * 60;
const OWN = "Engine claude: this agent's own engine, which can take the run at tier M";

/**
 * The router's lines for a pick at tier M on a subscription with `left`% of its weekly quota left: the pick, how many
 * candidates there were (both engines in the pool: 2 at M; one: 1), and the count of those removed — the other
 * built-in engines, which this runner does not have installed, and the engine out of the pool, if any.
 */
const picked = (engine: 'claude' | 'codex', left: number, both: boolean) => [
  `Picked ${engine === 'claude' ? SONNET : CODEX} · medium on ${engine} (Cost): a subscription with ${left}% of its quota left until ${RESETS.slice(0, 16)}Z, used before any metered key`,
  both
    ? "2 candidates in tier M, 4 more in other tiers or untiered; ties go by the owner's provider order"
    : "1 candidate in tier M, 1 more in other tiers or untiered; ties go by the owner's provider order",
  `${both ? 7 : 8} candidates removed, each with its reason`,
];

interface Services {
  db: PrismaClient;
  tasks: TasksService;
  workspaces: WorkspacesService;
}

/** Publishes nothing: every realtime call is a no-op. */
const quiet = () => new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;

/** A whole service stack over its own pool. */
function connect(): Services {
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const publishes = quiet();
  const sessions = new SessionsService(
    prisma,
    { notifySessionQueued: () => undefined } as unknown as QueueService,
    publishes,
  );
  return {
    db,
    tasks: new TasksService(prisma, sessions, publishes),
    workspaces: new WorkspacesService(prisma),
  };
}

type Auth = 'yes' | 'no';

/** The runner's engine report: both CLIs installed, each signed in unless said otherwise. */
const enginesReport = ({ claude = 'yes', codex = 'yes' }: { claude?: Auth; codex?: Auth } = {}) => [
  { engine: 'claude', installed: true, auth: claude },
  { engine: 'codex', installed: true, auth: codex },
];

/** The runner's quota: Claude's weekly window (all models) and Codex's weekly one, at these shares. */
const quota = (claude: number, codex = 10) => ({
  claude: { sevenDay: { utilization: claude, resetsAt: RESETS } },
  codex: { primary: { utilization: codex, resetsAt: RESETS, windowDurationMins: WEEK_MINS } },
});

interface Fixture {
  label: string;
  ownerId: string;
  runnerId: string;
  agentId: string;
  projectId: string;
}

/**
 * An owner, a runner reporting Claude and Codex — both signed in, quota to spare unless `planUsage`
 * says otherwise — and its Agent. The account has smart selection on unless `routing` says
 * otherwise: there is no per-Agent switch any more (owner, 2026-11-20). `allowed` is the engines list
 * the Agent stores, set through the user API, which routing no longer reads. `started` makes the
 * project one the sweep starts tasks in.
 */
async function fixture(
  services: Services,
  label: string,
  {
    allowed = ['codex'],
    routing = true,
    started = false,
    planUsage = quota(10),
  }: { allowed?: string[]; routing?: boolean; started?: boolean; planUsage?: object } = {},
): Promise<Fixture> {
  const { db } = services;
  const target = {
    label,
    ownerId: randomUUID(),
    runnerId: randomUUID(),
    agentId: randomUUID(),
    projectId: randomUUID(),
  };
  const { ownerId, runnerId, agentId, projectId } = target;
  // The account's switch alone decides whether runs are routed.
  await db.user.create({
    data: {
      id: ownerId, email: `${label}-${RUN}-${ownerId}@routing.invalid`, name: label, passwordHash: 'x',
      preferences: { modelRouting: routing, optimizeFor: 'cost' },
    },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: `${label}-runner`, tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date(), capabilities: [],
      capabilitiesReportedAt: new Date(), maxConcurrent: 10,
      modelCatalog: {
        claude: [
          { value: OPUS, label: 'Opus 5.5', priority: 0, permissionModes: ['default', 'auto'] },
          { value: SONNET, label: 'Sonnet 5.5', priority: 2, permissionModes: ['default', 'auto'] },
        ],
        codex: [
          { value: CODEX, label: 'GPT-6.2 Sol', priority: 0, reasoningLevels: ['low', 'medium', 'high', 'xhigh'] },
        ],
      },
      runtimeDefaultModels: { claude: OPUS, codex: CODEX },
      engines: enginesReport(),
      planUsage: planUsage as Prisma.InputJsonValue,
    },
  });
  await db.workspace.create({
    data: { id: agentId, ownerId, runnerId, name: `${label}-agent`, enabled: true, effort: AGENT_EFFORT },
  });
  // The owner's door, and the only one: what `PATCH /workspaces/:id` reaches.
  const agent = await services.workspaces.update(ownerId, agentId, { modelRoutingProviders: allowed });
  assert.deepEqual(agent.modelRoutingProviders, allowed);
  // LEGACY dispatch authority: no coordinator.
  await db.project.create({
    data: {
      id: projectId, ownerId, title: label, maxConcurrentTasks: 10,
      startedAt: started ? new Date() : null,
    },
  });
  if (started) await establishProjectContractForPgTest(db, ownerId, projectId, label);
  return target;
}

/** What the runner reports now: its quota, its sign-ins, or both — and that it is alive. */
async function runnerReports(
  db: PrismaClient,
  target: Fixture,
  report: { planUsage?: object; engines?: object },
) {
  await db.runner.update({
    where: { id: target.runnerId },
    data: {
      lastHeartbeatAt: new Date(),
      ...(report.planUsage ? { planUsage: report.planUsage as Prisma.InputJsonValue } : {}),
      ...(report.engines ? { engines: report.engines as Prisma.InputJsonValue } : {}),
    },
  });
}

/** A task of the fixture's, unpinned, with the coordinator's suggestion of M. */
async function taskIn(db: PrismaClient, target: Fixture, seed: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
  const task = await db.task.create({
    data: {
      ownerId: target.ownerId, projectId: target.projectId, assigneeId: target.agentId,
      title: `${target.label} task`, creatorType: CreatorType.USER, creatorId: target.ownerId,
      completionCriterion: 'EVIDENCE_JUDGMENT', modelHint: 'M', modelHintReason: HINT_REASON, ...seed,
    },
  });
  return task.id;
}

/** One press of Run Now: a new run request. */
async function runNow(services: Services, target: Fixture, taskId: string): Promise<string> {
  const result = await services.tasks.execute(target.ownerId, taskId, undefined, randomUUID());
  assert.ok(result.sessionId, `Run Now must answer with a Session, got ${JSON.stringify(result)}`);
  return result.sessionId;
}

/** The run ends as the runner's /finalize leaves it: a failure is on the turn it cut off (removal step R2). */
async function end(db: PrismaClient, sessionId: string, status: typeof RunStatus.SUCCEEDED | typeof RunStatus.FAILED, error: string | null = null) {
  await db.session.update({ where: { id: sessionId }, data: {
    turnState: turnStateOfWord(status), error, finishedAt: new Date(), ...(status === RunStatus.FAILED ? { lastTurnOutcome: 'FAILED' } : {}),
  } });
}

/** What a run actually is: the three values routing decides. */
const sessionOf = (db: PrismaClient, id: string) => db.session.findUniqueOrThrow({
  where: { id }, select: { provider: true, model: true, effort: true },
});

const decisionOf = (db: PrismaClient, sessionId: string) =>
  db.taskRouteDecision.findFirstOrThrow({ where: { sessionId } });

/** What a decision chose, and why. */
async function routed(db: PrismaClient, sessionId: string) {
  const row = await decisionOf(db, sessionId);
  return { applied: row.applied, provider: row.provider, model: row.model, effort: row.effort, reasons: row.reasons };
}

/**
 * Why an engine's built-in provider is out of the pool routing reads for the fixture's Agent and runner, or null when
 * it is in: the removal the decision's 'N candidates removed' line counts.
 */
async function refusal(db: PrismaClient, target: Fixture, engine: 'claude' | 'codex') {
  const input = await subagentRouteInput(db as unknown as Prisma.TransactionClient, {
    ownerId: target.ownerId, requestedById: target.ownerId, responsibleId: null, workspaceId: target.agentId, runnerId: target.runnerId,
    dto: { toolUseId: '', type: 'task', definitionSource: 'builtin' },
    parent: { engine: 'claude', provider: 'claude', model: '', effort: null },
  });
  return subagentCandidateRefusal(input, engine, engine);
}

/** The sweep, once: what the minute timer runs. */
const sweep = (services: Services) =>
  (services.tasks as unknown as { reconcileReadyTasks(): Promise<void> }).reconcileReadyTasks();

const workRuns = (db: PrismaClient, taskId: string) => db.session.findMany({
  where: { taskId, startsTaskWork: true },
  orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  select: { id: true },
});

/** A task the sweep starts by itself: READY on a finished prerequisite, in a started project. */
async function readyTask(db: PrismaClient, target: Fixture, seed: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
  const prerequisite = await taskIn(db, target, { status: TaskStatus.DONE, autoRunWhenReady: false });
  const taskId = await taskIn(db, target, { autoRunWhenReady: true, ...seed });
  await db.taskDependency.create({ data: { taskId, dependsOnTaskId: prerequisite } });
  return taskId;
}

// Routing no longer reads `modelRoutingProviders` (2026-11-20: the pool is every provider of the owner's), so what this
// case once proved — that only the owner decides which engines a run may move to — has no premise left. What still
// holds is kept: the API still stores the list, and the agent tools still cannot write it.
/** The account's smart model selection switch (user.preferences.modelRouting), written onto its row. */
async function setAccountSwitch(db: PrismaClient, ownerId: string, on: boolean): Promise<void> {
  const { preferences } = await db.user.findUniqueOrThrow({ where: { id: ownerId }, select: { preferences: true } });
  await db.user.update({ where: { id: ownerId }, data: { preferences: { ...(preferences as object), modelRouting: on } } });
}

test('the engines list on an Agent is still the owner\'s to write: the user API stores it, the agent tools cannot',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      // The user API validates with a whitelist (main.ts): engines with a tier table are kept, nothing else.
      for (const Dto of [CreateWorkspaceDto, UpdateWorkspaceDto] as Array<typeof UpdateWorkspaceDto>) {
        const ok = plainToInstance(Dto, { name: 'agent', modelRoutingProviders: ['codex', 'claude'] });
        assert.deepEqual(await validate(ok, { whitelist: true }), []);
        assert.deepEqual(ok.modelRoutingProviders, ['codex', 'claude'], `${Dto.name} keeps it`);
        for (const refused of [['kimi'], ['codex', 'opencode'], 'codex', ['claude', 'codex', 'claude']]) {
          const errors = await validate(plainToInstance(Dto, { name: 'agent', modelRoutingProviders: refused }), { whitelist: true });
          assert.deepEqual(errors.map((error) => error.property), ['modelRoutingProviders'], JSON.stringify(refused));
        }
      }

      const target = await fixture(services, 'owner-only', { allowed: [] });
      const { db, workspaces } = services;
      const listOf = async (id: string) =>
        (await db.workspace.findUniqueOrThrow({ where: { id }, select: { modelRoutingProviders: true } }))
          .modelRoutingProviders;

      const ownerMade = await workspaces.create(target.ownerId, {
        name: 'owner-made', runnerId: target.runnerId, modelRoutingProviders: ['codex', 'claude'],
      });
      assert.deepEqual(await listOf(ownerMade.id), ['claude', 'codex'], 'stored once each, in the router\'s order');
      const plain = await workspaces.create(target.ownerId, { name: 'owner-default', runnerId: target.runnerId });
      assert.deepEqual(await listOf(plain.id), [], 'empty unless the owner lists one');
      await workspaces.update(target.ownerId, ownerMade.id, { description: 'renamed' });
      assert.deepEqual(await listOf(ownerMade.id), ['claude', 'codex'], 'a patch that says nothing about it leaves it');
      await workspaces.update(target.ownerId, ownerMade.id, { modelRoutingProviders: [] });
      assert.deepEqual(await listOf(ownerMade.id), []);

      // The agent tools: MCP `agent_create` / `agent_update` and `orbit agent` reach this controller.
      assert.equal((ORCHESTRATOR_WORKSPACE_CREATE_FIELDS as readonly string[]).includes('modelRoutingProviders'), false);
      const runner = await db.runner.findUniqueOrThrow({ where: { id: target.runnerId } });
      const agents = new RunnerAgentsController(
        workspaces,
        { assert: async () => 'orchestrating-session' } as unknown as RunnerOrchestrationAuthorizer,
        quiet(),
        // None of these writes names a field the owner's card covers, so nothing reads this.
        {} as never,
      );
      // Refused by name (HUMAN_ONLY_WORKSPACE_FIELDS), not dropped: the agent learns it cannot, and nothing is written.
      const humanOnly = async (write: Promise<unknown>) => {
        const refused = await write.then(() => null, (error: unknown) => error);
        assert.ok(refused instanceof BadRequestException, 'a 400');
        const answer = refused.getResponse() as { code: string; fields: string[] };
        assert.equal(answer.code, 'HUMAN_ONLY_WORKSPACE_FIELD');
        assert.deepEqual(answer.fields, ['modelRoutingProviders']);
      };
      await humanOnly(agents.createWorkspace(runner, 'orchestrating-session', 'credential', {
        name: 'agent-made', modelRoutingProviders: ['codex'],
      }));
      assert.equal(await db.workspace.count({ where: { ownerId: target.ownerId, name: 'agent-made' } }), 0,
        'an agent cannot create an Agent that may change engines');
      const before = await db.workspace.findUniqueOrThrow({ where: { id: target.agentId } });
      await humanOnly(agents.updateWorkspace(runner, 'orchestrating-session', 'credential', target.agentId, {
        modelRoutingProviders: ['codex'], description: 'touched by an agent',
      }));
      assert.deepEqual(await db.workspace.findUniqueOrThrow({ where: { id: target.agentId } }), before,
        'nor list one for an Agent: the whole write is refused, so neither the list nor the description moved');
      await workspaces.update(target.ownerId, target.agentId, { modelRoutingProviders: ['codex'] });
      await humanOnly(agents.updateWorkspace(runner, 'orchestrating-session', 'credential', target.agentId, {
        modelRoutingProviders: [],
      }));
      assert.deepEqual(await listOf(target.agentId), ['codex'], 'nor take one off');
    } finally {
      await services.db.$disconnect();
    }
  });

test('a run leaves the agent\'s engine when its account is at 90% or signed out, whatever the agent\'s list says',
  { skip, timeout: 180_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      // Claude's weekly window is at 95%: the Agent's own engine is not one to start a run on.
      const target = await fixture(services, 'quota', { allowed: [], planUsage: quota(95) });

      // Nothing listed on the Agent, and the run still goes to codex: the list is not read, the pool is.
      const movedTask = await taskIn(db, target);
      const moved = await runNow(services, target, movedTask);
      assert.deepEqual(await routed(db, moved), {
        applied: true, provider: 'codex', model: CODEX, effort: 'medium',
        reasons: [TIER_M, ...picked('codex', 90, false)],
      });
      assert.equal(await refusal(db, target, 'claude'), 'The account is at 95% of its weekly quota');
      assert.deepEqual(await sessionOf(db, moved), { provider: 'codex', model: CODEX, effort: 'medium' });
      const row = await decisionOf(db, moved);
      assert.equal((row.baseline as Record<string, unknown>).provider, 'claude', 'the baseline is still the agent\'s engine');
      const features = row.features as Record<string, unknown>;
      assert.deepEqual(
        {
          modelRoutingProviders: features.modelRoutingProviders,
          engineStates: features.engineStates,
          verifiedRunEngine: features.verifiedRunEngine,
        },
        // The per-Agent list and the per-engine states are no longer what the pick reads, so neither is recorded.
        { modelRoutingProviders: undefined, engineStates: undefined, verifiedRunEngine: null },
      );
      assert.deepEqual(
        await db.task.findUniqueOrThrow({ where: { id: movedTask }, select: { provider: true, model: true } }),
        { provider: null, model: null },
        'the route is never written back onto the task',
      );

      // Claude has room again, though less than codex, which the router ranks first (with both resetting at once,
      // Cost takes the most headroom): the agent's own engine can take the run, so it keeps it.
      await runnerReports(db, target, { planUsage: quota(40) });
      const roomier = await routed(db, await runNow(services, target, await taskIn(db, target)));
      assert.deepEqual({ ...roomier, reasons: roomier.reasons.slice(0, 2) }, {
        applied: true, provider: 'claude', model: SONNET, effort: 'medium', reasons: [TIER_M, OWN],
      });
      assert.equal(roomier.reasons.at(-1), 'Runs on claude-sonnet-5-5 · medium on claude, subscription with 60% quota left',
        JSON.stringify(roomier.reasons));

      // Level with codex: the router's own pick is claude too, by the owner's provider order.
      await runnerReports(db, target, { planUsage: quota(10) });
      const level = await runNow(services, target, await taskIn(db, target));
      assert.deepEqual(await routed(db, level), {
        applied: true, provider: 'claude', model: SONNET, effort: 'medium', reasons: [TIER_M, OWN, ...picked('claude', 90, true)],
      });
      assert.equal(await refusal(db, target, 'claude'), null);

      // The moved run was paused, and is asked to go on: it continues on codex, and is not routed again —
      // a run never changes engine, only a fresh one starts on another (R4).
      await db.session.update({ where: { id: moved }, data: { turnState: null, numTurns: 1 } });
      assert.equal(await runNow(services, target, movedTask), moved, 'the paused run is continued');
      assert.deepEqual(await sessionOf(db, moved), { provider: 'codex', model: CODEX, effort: 'medium' });
      assert.equal(await db.taskRouteDecision.count({ where: { taskId: movedTask } }), 1, 'only the fresh run was decided');

      // Claude signed out on the runner: the run goes to codex.
      await runnerReports(db, target, { engines: enginesReport({ claude: 'no' }) });
      const signedOut = await runNow(services, target, await taskIn(db, target));
      assert.deepEqual(await routed(db, signedOut), {
        applied: true, provider: 'codex', model: CODEX, effort: 'medium', reasons: [TIER_M, ...picked('codex', 90, false)],
      });
      assert.equal(await refusal(db, target, 'claude'), 'claude is signed out on the parent\'s runner');
      assert.deepEqual(await sessionOf(db, signedOut), { provider: 'codex', model: CODEX, effort: 'medium' });

      // Claude at 95% again, and codex is the one signed out: nothing is left in the pool, so the run keeps the
      // Agent's model.
      await runnerReports(db, target, { planUsage: quota(95), engines: enginesReport({ codex: 'no' }) });
      const codexSignedOut = await runNow(services, target, await taskIn(db, target));
      const none = "[not-routed] No provider can run it at this tier — keeps the agent's model";
      const unrouted = await routed(db, codexSignedOut);
      assert.deepEqual(
        { ...unrouted, reasons: [unrouted.reasons[0], unrouted.reasons.at(-1)] },
        { applied: false, provider: 'claude', model: null, effort: AGENT_EFFORT, reasons: [TIER_M, none] },
      );
      assert.equal((await decisionOf(db, codexSignedOut)).level, null);
      assert.equal(await refusal(db, target, 'codex'), 'codex is signed out on the parent\'s runner');
      assert.deepEqual(await sessionOf(db, codexSignedOut), { provider: 'claude', model: null, effort: AGENT_EFFORT });

      // Signed in, but at 92% of its own week: not picked either.
      await runnerReports(db, target, { planUsage: quota(95, 92), engines: enginesReport() });
      const codexFull = await runNow(services, target, await taskIn(db, target));
      const full = (await routed(db, codexFull)).reasons;
      assert.deepEqual([full[0], full.at(-1)], [TIER_M, none]);
      assert.equal((await decisionOf(db, codexFull)).level, null);
      assert.equal(await refusal(db, target, 'codex'), 'The account is at 92% of its weekly quota');
      assert.equal((await sessionOf(db, codexFull)).provider, 'claude');

      // The Agent's old switch written off changes nothing (owner, 2026-11-20): routed to codex and applied.
      await runnerReports(db, target, { planUsage: quota(95) });
      await services.workspaces.update(target.ownerId, target.agentId, { modelRouting: false });
      const agentOff = await runNow(services, target, await taskIn(db, target));
      assert.deepEqual(await routed(db, agentOff), {
        applied: true, provider: 'codex', model: CODEX, effort: 'medium', reasons: [TIER_M, ...picked('codex', 90, false)],
      });
      assert.deepEqual(await sessionOf(db, agentOff), { provider: 'codex', model: CODEX, effort: 'medium' });
    } finally {
      await services.db.$disconnect();
    }
  });

test('the quota judged is the account the run would use: a full account the agent is pinned to moves it, a full one it is not does not',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'account');
      // Two Claude accounts on the runner: Default with room, and "Team" at 96% of its week.
      await runnerReports(db, target, {
        engines: [
          {
            engine: 'claude', installed: true, auth: 'yes', accounts: [
              { id: 'default', home: '/home/orbit/.claude', auth: 'yes' },
              { id: 'a1b2c3d4', name: 'Team', home: '/home/orbit/.orbit/claude/a1b2c3d4', auth: 'yes' },
            ],
          },
          { engine: 'codex', installed: true, auth: 'yes' },
        ],
        planUsage: {
          ...quota(10),
          claude: {
            sevenDay: { utilization: 10, resetsAt: RESETS },
            accounts: { a1b2c3d4: { sevenDay: { utilization: 96, resetsAt: RESETS } } },
          },
        },
      });

      // The Agent runs its Claude sessions on Team.
      await services.workspaces.update(target.ownerId, target.agentId, { claudeAccount: 'a1b2c3d4' });
      const pinned = await runNow(services, target, await taskIn(db, target));
      assert.deepEqual(await routed(db, pinned), {
        applied: true, provider: 'codex', model: CODEX, effort: 'medium', reasons: [TIER_M, ...picked('codex', 90, false)],
      });
      assert.equal(await refusal(db, target, 'claude'), 'The account is at 96% of its weekly quota');

      // Automatic: a new Claude session would start on Default, which has room: the agent's own engine keeps it.
      await services.workspaces.update(target.ownerId, target.agentId, { claudeAccount: null });
      const automatic = await runNow(services, target, await taskIn(db, target));
      assert.deepEqual(await routed(db, automatic), {
        applied: true, provider: 'claude', model: SONNET, effort: 'medium', reasons: [TIER_M, OWN, ...picked('claude', 90, true)],
      });
      assert.equal(await refusal(db, target, 'claude'), null);
    } finally {
      await services.db.$disconnect();
    }
  });

test('a verification run looks at the work with an engine the task it verifies did not last run on',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'verifier');
      // The work ran on claude: with room on it, the agent's own engine keeps the run.
      const subject = await taskIn(db, target);
      const work = await runNow(services, target, subject);
      assert.deepEqual(await routed(db, work), {
        applied: true, provider: 'claude', model: SONNET, effort: 'medium', reasons: [TIER_M, OWN, ...picked('claude', 90, true)],
      });
      await end(db, work, RunStatus.SUCCEEDED);

      const verifier = await taskIn(db, target, { verifiesTaskId: subject, title: 'verify the work' });
      const check = await runNow(services, target, verifier);
      const checked = await routed(db, check);
      assert.deepEqual({ ...checked, reasons: checked.reasons.slice(0, 2) }, {
        applied: true, provider: 'codex', model: CODEX, effort: 'medium',
        reasons: [TIER_M, 'Engine codex: the task it verifies last ran on claude'],
      });
      assert.ok(checked.reasons.includes('Runs on gpt-6.2-sol · medium on codex, subscription with 90% quota left'),
        JSON.stringify(checked.reasons));
      assert.deepEqual(await sessionOf(db, check), { provider: 'codex', model: CODEX, effort: 'medium' });
      const features = (await decisionOf(db, check)).features as Record<string, unknown>;
      assert.deepEqual(
        { verifiesTask: features.verifiesTask, verifiedRunEngine: features.verifiedRunEngine },
        { verifiesTask: true, verifiedRunEngine: 'claude' },
      );

      // The Agent's list no longer narrows the pool: with codex taken off it, the next check still moves to codex.
      await end(db, check, RunStatus.SUCCEEDED);
      await services.workspaces.update(target.ownerId, target.agentId, { modelRoutingProviders: [] });
      const recheck = await runNow(services, target, verifier);
      assert.equal((await routed(db, recheck)).provider, 'codex');
      assert.ok((await routed(db, recheck)).reasons.includes('Engine codex: the task it verifies last ran on claude'));

      // Codex signed out: no other engine is left, so the check stays on claude, and says why.
      await end(db, recheck, RunStatus.SUCCEEDED);
      await runnerReports(db, target, { engines: enginesReport({ codex: 'no' }) });
      const stayed = await runNow(services, target, verifier);
      const kept = await routed(db, stayed);
      assert.deepEqual({ ...kept, reasons: kept.reasons.slice(0, 3) }, {
        applied: true, provider: 'claude', model: SONNET, effort: 'medium',
        reasons: [TIER_M, OWN, 'Engine claude: no other engine it may use is available; the task it verifies last ran on claude'],
      });
      assert.deepEqual(await sessionOf(db, stayed), { provider: 'claude', model: SONNET, effort: 'medium' });
    } finally {
      await services.db.$disconnect();
    }
  });

test('the sweep\'s quota gate judges the engine routing picks: a spent agent engine holds a run only when it is the one it would run on',
  { skip, timeout: 300_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      // Claude's weekly window is spent until RESETS; Codex has room. The account's switch is off.
      const target = await fixture(services, 'gate', { allowed: [], routing: false, started: true, planUsage: quota(100) });
      const taskId = await readyTask(db, target);

      // Smart selection off: the run would be the baseline on claude, whose quota is spent — held.
      await sweep(services);
      assert.deepEqual(await workRuns(db, taskId), [], 'held: un-routed the run is claude\'s');

      // Smart selection on: routing moves the run to codex, which the gate finds with room, so it starts — with
      // nothing on the Agent's list.
      await setAccountSwitch(db, target.ownerId, true);
      await sweep(services);
      const [run] = await workRuns(db, taskId);
      assert.ok(run, 'the sweep did not start the task on the engine it would run on');
      assert.deepEqual(await sessionOf(db, run.id), { provider: 'codex', model: CODEX, effort: 'medium' });
      assert.deepEqual((await routed(db, run.id)).reasons, [TIER_M, ...picked('codex', 90, false)]);
      assert.equal(await refusal(db, target, 'claude'), 'The account is at 100% of its weekly quota');

      // A task pinned to claude cannot leave it: the pin is the whole pool, which is spent — held.
      const pinned = await readyTask(db, target, { provider: 'claude' });
      await sweep(services);
      assert.deepEqual(await workRuns(db, pinned), [], 'held: its pin keeps it on claude');
    } finally {
      await services.db.$disconnect();
    }
  });

test('the sweep\'s quota gate judges a task\'s provider pin, not the agent\'s seed',
  { skip, timeout: 300_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      // Claude, the Agent's seed, has room; Codex's week is spent. Smart selection is off, so nothing is
      // routed: a run is created on the task's pin, else the seed.
      const target = await fixture(services, 'pin-gate', {
        allowed: [], routing: false, started: true, planUsage: quota(10, 100),
      });
      const pinned = await readyTask(db, target, { provider: 'codex' });
      const unpinned = await readyTask(db, target);

      await sweep(services);

      assert.deepEqual(await workRuns(db, pinned), [], 'held: it would run on codex, whose quota is spent');
      const [run] = await workRuns(db, unpinned);
      assert.ok(run, 'the unpinned task runs on the seed, which has room');
      assert.equal((await sessionOf(db, run.id)).provider, 'claude');
    } finally {
      await services.db.$disconnect();
    }
  });

test('an automatic re-run after a usage limit is held, or not, by the engine it would run on',
  { skip, timeout: 300_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'rearm', { allowed: [], started: true });
      const taskId = await readyTask(db, target);
      await sweep(services);
      const [run1] = await workRuns(db, taskId);
      assert.ok(run1, 'the sweep did not start the task');
      assert.equal((await sessionOf(db, run1.id)).provider, 'claude');

      // Run 1 stopped at claude's weekly limit, which the runner now reports spent until RESETS.
      await end(db, run1.id, RunStatus.FAILED, WEEKLY_LIMIT);
      await runnerReports(db, target, { planUsage: quota(100) });
      const skipped = async () =>
        ((await services.tasks.get(target.ownerId, taskId)) as unknown as {
          autoRunSkipped: { code: string; retryAt: Date | null } | null;
        }).autoRunSkipped;

      // The account's switch off: the re-run would be the baseline on claude — held until the reset, as the task
      // read says.
      await setAccountSwitch(db, target.ownerId, false);
      const held = await skipped();
      assert.equal(held?.code, 'QUOTA_EXHAUSTED');
      assert.equal(held?.retryAt?.toISOString(), RESETS);
      await sweep(services);
      assert.equal((await workRuns(db, taskId)).length, 1, 'held: nothing re-run');

      // Back on: the re-run would be routed to codex, which has room — due now, with nothing on the Agent's list.
      await setAccountSwitch(db, target.ownerId, true);
      assert.equal(await skipped(), null, 'nothing holds it');
      await sweep(services);
      const runs = await workRuns(db, taskId);
      assert.equal(runs.length, 2, 'the sweep did not re-run the task');
      assert.deepEqual(await sessionOf(db, runs[1].id), { provider: 'codex', model: CODEX, effort: 'medium' });
      assert.deepEqual((await routed(db, runs[1].id)).reasons, [
        TIER_M, 'Run 1 hit a usage limit — not counted', ...picked('codex', 90, false),
      ]);
    } finally {
      await services.db.$disconnect();
    }
  });
