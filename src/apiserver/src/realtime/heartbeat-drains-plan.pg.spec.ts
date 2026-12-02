import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from './realtime.service';

const URL = process.env.COORDINATOR_PG_URL;

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: PlanNode[];
}

function planNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(planNodes)];
}

// The heartbeat's drains read one runner's sessions, recently finished ones included, on every full reconcile. Since
// 1691 dropped session.status and its (assigned_runner_id, status) index, nothing but 1900's session_assigned_runner_idx
// bounds them by runner: without it PostgreSQL walks session_open_list_runner_idx (owner_id, assigned_runner_id), or
// the table, on assigned_runner_id alone, and each read costs what the whole session table costs. Here a runner with a
// handful of sessions sits beside 40,000 of another runner's: each drain's statements must reach the session table
// through an index on the runner and read a few dozen blocks, not thousands.
test('the heartbeat drains read a runner\'s sessions through session_assigned_runner_idx, beside 40,000 others',
  { skip: !URL, timeout: 300_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL });
    await sql.connect();
    t.after(() => sql.end());
    await verifyCoordinatorPgIdentity(sql);
    const db = new PrismaClient({ adapter: new PrismaPg(URL), log: [{ emit: 'event', level: 'query' }] });
    t.after(() => db.$disconnect());

    const owner = await db.user.create({ data: { email: `drains-plan-${randomUUID()}@example.invalid`, name: 'Drains plan' } });
    const runner = await db.runner.create({
      data: { ownerId: owner.id, name: 'Small runner', tokenHash: randomUUID(), status: 'ONLINE', maxConcurrent: 4 },
    });
    const busy = await db.runner.create({
      data: { ownerId: owner.id, name: 'Busy runner', tokenHash: randomUUID(), status: 'ONLINE', maxConcurrent: 32 },
    });
    const workspace = await db.workspace.create({
      data: { runnerId: runner.id, ownerId: owner.id, name: 'Drains plan', workDir: '/repo', enabled: true },
    });

    // The other runner's sessions, finished and open, as loadgen inserts them.
    await sql.query(`
      INSERT INTO session (id, title, prompt, owner_id, creator_id, assigned_runner_id, workspace_id, engine, updated_at,
                           finished_at)
      SELECT gen_random_uuid(), 'Elsewhere', 'Drains plan', $1, $1, $2, $3, 'claude', now(),
             CASE WHEN g % 2 = 0 THEN now() - interval '1 day' END
      FROM generate_series(1, 40000) g
    `, [owner.id, busy.id, workspace.id]);
    // This runner's own: one whose cancel was asked, one finished a minute ago, one idle.
    const own = (data: Record<string, unknown>) => db.session.create({
      data: {
        title: 'Drains plan', prompt: 'Work', ownerId: owner.id, creatorId: owner.id, workspaceId: workspace.id,
        assignedRunnerId: runner.id, engine: 'claude', ...data,
      },
      select: { id: true },
    });
    const cancelled = await own({ turnState: 'IN_FLIGHT', cancelRequestedAt: new Date() });
    const justEnded = await own({ finishedAt: new Date(Date.now() - 60_000), cancelRequestedAt: new Date(Date.now() - 90_000) });
    await own({});
    await sql.query('ANALYZE session');

    const statements: { text: string; values: unknown[] }[] = [];
    db.$on('query', (event) => {
      // Every statement that reads session by runner: the artifact drain reaches it through a join from conversation_turn.
      if (event.query.includes('"public"."session"') && event.query.includes('"assigned_runner_id" = $')) {
        statements.push({ text: event.query, values: JSON.parse(event.params) });
      }
    });
    const realtime = new RealtimeService(db as unknown as PrismaService, { notify: async () => undefined } as never);
    // The cancel asked of a running session, and of one that ended a minute ago (a runner back from a partition).
    assert.deepEqual((await realtime.drainCancellations(runner.id)).sort(), [cancelled.id, justEnded.id].sort());
    const leaseOwner = randomUUID();
    await realtime.drainMergeRequests(runner.id, leaseOwner);
    await realtime.drainCommitRequests(runner.id, leaseOwner, true);
    await realtime.drainArtifactRequests(runner.id);
    assert.ok(statements.length >= 4, `captured ${statements.length} statements by runner, want one a drain at least`);

    for (const statement of statements) {
      await sql.query('BEGIN');
      try {
        await sql.query('SET LOCAL jit = off');
        const { rows } = await sql.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.text}`, statement.values);
        const root = rows[0]['QUERY PLAN'][0].Plan as PlanNode;
        const plan = planNodes(root);
        const what = statement.text.slice(0, 160);
        const onSession = plan.filter((node) => node['Relation Name'] === 'session');
        assert.deepEqual(onSession.filter((node) => node['Node Type'] === 'Seq Scan'), [], `no sequential scan of session: ${what}`);
        assert.ok(onSession.every((node) => node['Index Name'] !== 'session_open_list_runner_idx'),
          `not the owner-led index on the runner alone: ${what}`);
        const blocks = (root['Shared Hit Blocks'] ?? 0) + (root['Shared Read Blocks'] ?? 0);
        assert.ok(blocks < 200, `${blocks} shared blocks for a runner with 3 sessions: ${what}`);
      } finally {
        await sql.query('ROLLBACK');
      }
    }
  });
