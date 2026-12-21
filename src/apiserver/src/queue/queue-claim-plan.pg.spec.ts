import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from './queue.service';

const URL = process.env.COORDINATOR_PG_URL;

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  Alias?: string;
  'Index Name'?: string;
  'Index Cond'?: string;
  'Actual Loops'?: number;
  'Sort Key'?: string[];
  'Subplan Name'?: string;
  Plans?: PlanNode[];
}

function planNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(planNodes)];
}

test('claim uses the queued-turn index and counts a shared tree once on a runner with 40,000 parked sessions',
  { skip: !URL, timeout: 300_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL });
    await sql.connect();
    t.after(() => sql.end());
    await verifyCoordinatorPgIdentity(sql);
    const db = new PrismaClient({ adapter: new PrismaPg(URL), log: [{ emit: 'event', level: 'query' }] });
    t.after(() => db.$disconnect());

    const owner = await db.user.create({ data: { email: `claim-plan-${randomUUID()}@example.invalid`, name: 'Claim plan' } });
    const runner = await db.runner.create({
      data: { ownerId: owner.id, name: 'Large runner', tokenHash: randomUUID(), status: 'ONLINE', maxConcurrent: 32 },
    });
    const other = await db.runner.create({
      data: { ownerId: owner.id, name: 'Other runner', tokenHash: randomUUID(), status: 'ONLINE', maxConcurrent: 32 },
    });
    const workspace = await db.workspace.create({
      data: { runnerId: runner.id, ownerId: owner.id, name: 'Claim plan', workDir: '/repo', enabled: true },
    });

    // Bulk-insert the parked rows as loadgen does, with the normal session triggers enabled.
    await sql.query(`
      INSERT INTO session (id, title, prompt, owner_id, creator_id, assigned_runner_id, workspace_id, engine, updated_at)
      SELECT gen_random_uuid(), 'Parked', 'Claim plan', $1, $1, $2, $3, 'claude', now()
      FROM generate_series(1, 40000)
    `, [owner.id, runner.id, workspace.id]);

    const root = randomUUID();
    const session = (age: number, rootSessionId?: string, inFlight = false) => db.session.create({
      data: {
        ...(inFlight ? { id: root } : {}),
        title: 'Claim plan', prompt: 'Work', ownerId: owner.id, creatorId: owner.id, workspaceId: workspace.id,
        assignedRunnerId: inFlight ? other.id : runner.id, engine: 'claude', provider: 'claude', providerBuiltin: true,
        turnState: inFlight ? 'IN_FLIGHT' : 'QUEUED', rootSessionId, createdAt: new Date(Date.UTC(2026, 0, age)),
      },
      select: { id: true },
    });
    await session(1, root, true);
    const oldestInTree = await session(2, root);
    await session(3, root);
    const firstStandalone = await session(4);
    const secondStandalone = await session(5);
    await sql.query('ANALYZE session');

    let statement: { text: string; values: unknown[] } | undefined;
    db.$on('query', (event) => {
      if (event.query.includes('UPDATE "session" SET') && event.query.includes('NOWAIT')) {
        statement ??= { text: event.query, values: JSON.parse(event.params) };
      }
    });
    const queue = new QueueService(db as unknown as PrismaService, {
      publishSessionUpdated() {},
    } as never);
    const claim = () => queue.claimSessionForRunner({ id: runner.id });
    assert.equal((await claim())?.sessionId, firstStandalone.id, 'a busy tree on another runner yields to standalone work');
    assert.ok(statement, 'captured the UPDATE issued by the queue');

    await sql.query('BEGIN');
    try {
      await sql.query("SET LOCAL jit = off; SET LOCAL orbit.claim_reads_session_engine = '1'");
      const { rows } = await sql.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.text}`, statement.values);
      const plan = planNodes(rows[0]['QUERY PLAN'][0].Plan as PlanNode);
      assert.deepEqual(plan.filter((node) => node['Relation Name'] === 'session' && node['Node Type'] === 'Seq Scan'), []);
      assert.ok(plan.some((node) => node.Alias === 's' && node['Index Name'] === 'session_runner_turn_state_idx'
        && node['Index Cond']?.includes('assigned_runner_id') && node['Index Cond']?.includes('QUEUED')),
      'the claim candidate scan is bounded by runner and turn state');
      const countScan = plan.find((node) => node.Alias === 'busy');
      assert.equal(countScan?.['Index Name'], 'session_root_in_flight_idx');
      assert.equal(countScan['Actual Loops'], 1, 'one tree count for two queued siblings');
      const ordering = plan.find((node) => node['Sort Key']?.some((key) => key.includes('active_turns')));
      assert.ok(ordering, 'the candidate sort reads the joined tree count');
      // The sort may probe one subquery per candidate: whether a person is waiting (personWaitingSql), an index
      // lookup on the partial conversation_turn_person_pending_idx. Anything else (a per-row tree count) stays out.
      // Measured at 40,000 parked sessions, the probe costs the claim at most ~1.7 ms: 2.8 / 5.0 / 14.4 ms against
      // 2.7 / 3.3 / 15.0 ms without it for 5 / 500 / 5,000 queued. Joining the waiting sessions instead was 209 ms
      // at 5,000 queued (a nested loop over the joined set).
      const sortSubPlans = (ordering['Sort Key'] ?? []).flatMap((key) => key.match(/SubPlan \d+/g) ?? []);
      for (const name of sortSubPlans) {
        const probe = plan.find((node) => node['Subplan Name'] === name);
        assert.ok(probe, `${name} is in the plan`);
        assert.deepEqual(planNodes(probe).flatMap((node) => node['Index Name'] ?? []),
          ['conversation_turn_person_pending_idx'], `${name} in the claim sort is only the person-waiting probe`);
      }
    } finally {
      await sql.query('ROLLBACK');
    }

    assert.equal((await claim())?.sessionId, secondStandalone.id);
    assert.equal((await claim())?.sessionId, oldestInTree.id, 'age breaks a tie within a tree');
  });
