import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { Prisma, RunnerStatus } from '@prisma/client';
import { AgentProvider } from '@orbit/shared';

import type { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { subagentRouteInput } from '../runner-api/subagent-route';
import { drawBand, tierDraw } from './model-routing';
import { TaskModelRoutingReportService } from './task-model-routing-report.service';
import { planTaskRunRoute, recordTaskRouteDecision, routeOfPlan, taskRouteReads, type PlannedTaskRunRoute } from './task-route-decision';

/**
 * A subscription behind pace takes a task's first run ahead of the Agent's own engine (docs/model-routing-design.md
 * §6.1), read through the dispatch's own input builder on a real PostgreSQL: the runner row as a heartbeat leaves it
 * (Claude's windows in planUsage, Antigravity's buckets on its engine health), subagentRouteInput's per-account
 * readings, planTaskRunRoute's decision and the marker it records, the hourly cap (one in two of the eligible first
 * runs) counted from task_route_decision and from the batch's own runs, and the routing report's count.
 */

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const SONNET = 'claude-sonnet-5-5';
const HYDROGEN = 'gemini-4-hydrogen';
const WEEK_MS = 7 * 24 * 3_600_000;

/** A task id whose draw falls in the normal band: no trial and no exploration takes the run. */
function normalTaskId(): string {
  for (;;) {
    const id = randomUUID();
    if (drawBand(tierDraw(id)) === 'normal') return id;
  }
}

test('quota timing reaches routeTaskRun through the real input builder, and the cap and the report read the marker',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const db = prismaClientFor(URL!);
    const prisma = db as unknown as PrismaService;
    try {
      const now = new Date();
      const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
      const ownerId = randomUUID();
      const runnerId = randomUUID();
      const workspaceId = randomUUID();
      await db.user.create({
        data: {
          id: ownerId, email: `pace-${RUN}-${ownerId}@routing.invalid`, name: 'pace', passwordHash: 'x',
          preferences: { modelRouting: true, optimizeFor: 'cost' },
        },
      });
      await db.runner.create({
        data: {
          id: runnerId, ownerId, name: `pace-${RUN}`, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
          lastHeartbeatAt: now, capabilities: [], capabilitiesReportedAt: now, maxConcurrent: 8,
          modelCatalog: {
            claude: [{ value: SONNET, label: 'Sonnet 5.5', priority: 0, permissionModes: ['default', 'auto'] }],
            antigravity: [{ value: HYDROGEN, label: 'Gemini 4 Hydrogen', reasoningLevels: ['low', 'medium', 'high'] }],
          },
          runtimeDefaultModels: { claude: SONNET, antigravity: HYDROGEN },
          // Claude's own account: 60% of its 5 hours, half its week used at half time (on pace).
          planUsage: {
            provider: 'claude', fetchedAt: at(-2 * 60_000),
            fiveHour: { utilization: 60, resetsAt: at(2 * 3_600_000) },
            sevenDay: { utilization: 50, resetsAt: at(0.5 * WEEK_MS) },
          },
          engines: [
            { engine: 'claude', installed: true, auth: 'yes' },
            {
              engine: 'antigravity', installed: true, auth: 'yes', authSource: 'google',
              accounts: [{ id: 'default', auth: 'yes', home: '/root/.orbit/antigravity/google' }],
              // Its Gemini group: 60% of its 5 hours, 4% of its week with 68% of it to go; the third-party week 70%.
              planUsage: {
                provider: 'antigravity', fetchedAt: at(-2 * 60_000),
                buckets: [
                  { id: 'gemini-5h', window: '5h', remainingFraction: 0.4, resetTime: at(2 * 3_600_000) },
                  { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.96, resetTime: at(0.68 * WEEK_MS) },
                  { id: '3p-weekly', window: 'weekly', remainingFraction: 0.3, resetTime: at(0.68 * WEEK_MS) },
                ],
              },
            },
          ] as unknown as Prisma.InputJsonValue,
        },
      });
      await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: `pace-${RUN}`, enabled: true } });
      const task = async (model: string | null = null) => {
        const id = normalTaskId();
        await db.task.create({
          data: {
            id, ownerId, assigneeId: workspaceId, title: `pace ${id}`, creatorType: 'AGENT', creatorId: workspaceId,
            status: 'OPEN', completionCriterion: 'EVIDENCE_JUDGMENT', modelHint: 'M', model,
          } as never,
        });
        return { id, requestedById: ownerId, responsibleId: null, modelHint: 'M', completionCriterion: 'EVIDENCE_JUDGMENT', model };
      };
      const eligibleOf = (p: { features: unknown }) => (p.features as { quotaPaceEligible?: true }).quotaPaceEligible;
      const record = (subject: { id: string }, p: PlannedTaskRunRoute) => recordTaskRouteDecision(prisma, {
        ownerId, taskId: subject.id, requestToken: randomUUID(), sessionId: randomUUID(), route: routeOfPlan(p)!,
      });
      const where = { id: workspaceId, runnerId };
      const plan2 = async (reads: ReturnType<typeof taskRouteReads>, subject: Awaited<ReturnType<typeof task>>) => {
        const planned = await planTaskRunRoute(reads, subject, where, 'the work');
        assert.ok(planned && !planned.notRouted);
        return planned;
      };

      // The builder: each sign-in's weekly quotas of the very account a run spends, not its fullest window's mix.
      const input = await subagentRouteInput(db as unknown as Prisma.TransactionClient, {
        ownerId, requestedById: ownerId, responsibleId: null, workspaceId, runnerId, dto: { toolUseId: '', type: 'task', definitionSource: 'builtin' },
        parent: { engine: AgentProvider.CLAUDE, provider: AgentProvider.CLAUDE, model: '', effort: null }, now,
      });
      const account = (slug: string) => input.providers.find((p) => p.slug === slug)!.account!;
      assert.deepEqual(account('claude').quota, { utilization: 60, window: '5-hour' }, 'the account still reads its fullest window');
      assert.deepEqual(account('claude').paceBuckets?.map((b) => [b.id, b.utilization]), [['sevenDay', 50]]);
      assert.equal(account('claude').subject, `runner:${runnerId}:claude:default`);
      assert.deepEqual(account('antigravity').paceBuckets?.map((b) => [b.id, Math.round(b.utilization), b.observedAt]),
        [['gemini-weekly', 4, at(-2 * 60_000)], ['3p-weekly', 70, at(-2 * 60_000)]]);
      assert.equal(account('antigravity').subject, `runner:${runnerId}:antigravity:default`);

      // The dispatch: a first run at M that Sonnet on the Agent's own Claude would take goes to Gemini 4 Hydrogen.
      const reads = taskRouteReads(prisma, ownerId, now);
      const first = await task();
      const plan = await planTaskRunRoute(reads, first, where, 'the work');
      assert.ok(plan && !plan.notRouted);
      assert.deepEqual([plan.engine, plan.provider, plan.model, plan.effort, plan.pickLevel], ['antigravity', 'antigravity', HYDROGEN, 'medium', 'M'],
        JSON.stringify(plan.reasons));
      assert.ok(plan.reasons.includes(
        "Quota: antigravity Gemini is 25 points behind pace for its week (4% used, 68% of the week left), so gemini-4-hydrogen runs before claude, this agent's own engine",
      ), JSON.stringify(plan.reasons));
      const marker = (plan.features as { quotaPace?: Record<string, unknown> }).quotaPace!;
      assert.deepEqual(
        [marker.subject, marker.provider, marker.model, marker.bucket, Math.round(marker.utilization as number), marker.ownDeficit],
        [`runner:${runnerId}:antigravity:default`, 'antigravity', HYDROGEN, 'gemini-weekly', 4, -5],
      );
      assert.equal(plan.policyVersion, 10);
      assert.equal(eligibleOf(plan), true);

      // The cap, within one batch (one in two of the eligible first runs, counting the one decided): the 2nd eligible
      // run of the same dispatch stays on Claude, and is counted as eligible too.
      const secondTask = await task();
      const second = await plan2(reads, secondTask);
      assert.deepEqual([second.provider, second.model], ['claude', SONNET], JSON.stringify(second.reasons));
      assert.equal((second.features as { quotaPace?: unknown }).quotaPace, undefined);
      assert.equal(eligibleOf(second), true);
      // A pinned run between counts neither for nor against: it keeps its pin and carries no flag.
      const pinnedTask = await task(SONNET);
      const pinned = await plan2(reads, pinnedTask);
      assert.deepEqual([pinned.provider, pinned.model, eligibleOf(pinned)], ['claude', SONNET, undefined]);
      // The 3rd eligible run goes: one of the two before it was sent.
      const third = await plan2(reads, await task());
      assert.deepEqual([third.provider, third.model], ['antigravity', HYDROGEN], JSON.stringify(third.reasons));

      // The cap, across dispatches: once recorded, the decisions are what the next dispatch counts. The 1st sent and
      // the 2nd kept (the pinned run is recorded too, and counted for nothing): the next goes, the one after stays.
      await record(first, plan);
      await record(secondTask, second);
      await record(pinnedTask, pinned);
      const laterTask = await task();
      const later = await plan2(taskRouteReads(prisma, ownerId, now), laterTask);
      assert.deepEqual([later.provider, later.model], ['antigravity', HYDROGEN], JSON.stringify(later.reasons));
      await record(laterTask, later);
      const last = await plan2(taskRouteReads(prisma, ownerId, now), await task());
      assert.deepEqual([last.provider, last.model, eligibleOf(last)], ['claude', SONNET, true], JSON.stringify(last.reasons));

      // The routing report counts it.
      const report = new TaskModelRoutingReportService(prisma);
      assert.equal((await report.read(ownerId)).quotaPaceRuns, 2);
      assert.equal((await report.read(ownerId, at(60_000))).quotaPaceRuns, 0, 'outside the period');
      assert.equal((await report.read(ownerId, undefined, workspaceId)).quotaPaceRuns, 0, 'its Session never started on this Agent');
    } finally {
      await db.$disconnect();
    }
  });
