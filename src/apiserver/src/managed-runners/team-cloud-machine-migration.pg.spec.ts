/**
 * Migration 2547 over a database that already holds Cloud Machines (docs/team-design.md §6.1, Team Cloud Machine):
 *   - marks a team's shared Cloud Machine (`team_shared = true`, `seat = 0`, `assigned_to_id IS NULL`), distinct from an
 *     unassigned seat machine (`team_shared = false`, `seat >= 1`, `assigned_to_id IS NULL`);
 *   - enforces at most one Team Cloud Machine per team, never on a personal account, never assigned;
 *   - leaves every existing machine with its member and turns none into the team's;
 *   - marks non-default custom names (`custom_name = true`) and keeps them unchanged, while updating Orbit-given
 *     "Cloud Machine N" names to "<member>'s Cloud Machine" when assigned and keeping "Cloud Machine N" when nobody's;
 *   - down.sql refuses while any Team Cloud Machine row exists, then cleanly restores 2432's schema.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/team-cloud-machine-migration.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL_ = process.env.COORDINATOR_PG_URL;
const [UP, DOWN] = ['migration.sql', 'down.sql'].map((file) =>
  readFileSync(join(__dirname, '..', '..', 'prisma', 'migrations', '2547_team_cloud_machine', file), 'utf8'));

test('2547 adds Team Cloud Machine constraints and preserves existing machines and custom names', { skip: !URL_, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const sql = new Client({ connectionString: URL_ });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  t.after(() => sql.end());

  const rows = async (query: string, values: unknown[] = []) => (await sql.query(query, values)).rows;
  const insert = async (table: string, row: Record<string, unknown>) => {
    const keys = Object.keys(row);
    await sql.query(
      `INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    );
    return row.id as string;
  };
  const person = (name: string) => insert('user', { id: randomUUID(), email: `${name.toLowerCase()}-${randomUUID()}@team-cloud-machine.invalid`, name });
  const runner = (owner_id: string, display_name: string | null) =>
    insert('runner', { id: randomUUID(), owner_id, name: 'orbit-cloud', display_name, token_hash: randomUUID() });
  const machine = async (owner_id: string, display_name: string | null, extra: Record<string, unknown> = {}) => {
    const runner_id = await runner(owner_id, display_name);
    const id = await insert('managed_runner', {
      id: randomUUID(),
      owner_id,
      runner_id,
      cluster_key: 'c',
      namespace: 'n',
      pvc_name: `mr-data-${runner_id}`,
      updated_at: new Date(),
      ...extra,
    });
    return { id, runner_id };
  };

  await sql.query(DOWN);

  const [alex, alice, blair] = [await person('Alex'), await person('Alice'), await person('Blair')];
  const team = randomUUID();
  await insert('account', { id: team, kind: 'TEAM', plan: 'TEAM', name: 'Harbor', slug: team });
  for (const user_id of [alice, blair]) await insert('account_member', { account_id: team, user_id, role: 'MEMBER' });

  const personal = await machine(alex, null, { seat: 1 });
  const orbitNamed = await machine(team, 'Cloud Machine 1', { seat: 1, assigned_to_id: alice });
  const customNamed = await machine(team, 'Blair GPU Box', { seat: 2, assigned_to_id: blair });
  const unassigned = await machine(team, 'Cloud Machine 3', { seat: 3, assigned_to_id: null });

  await sql.query(UP);

  await t.test('existing machines keep their member, none becomes team_shared, and custom names stay unchanged', async () => {
    const got = await rows(
      `SELECT m.id, m.seat, m.team_shared, m.custom_name, m.assigned_to_id, r.display_name
         FROM managed_runner m JOIN runner r ON r.id = m.runner_id
        WHERE m.id = ANY($1) ORDER BY m.seat`,
      [[personal.id, orbitNamed.id, customNamed.id, unassigned.id]],
    );
    const byId = new Map(got.map((row) => [row.id, row]));
    assert.deepEqual(byId.get(personal.id), {
      id: personal.id, seat: 1, team_shared: false, custom_name: false, assigned_to_id: null, display_name: null,
    });
    assert.deepEqual(byId.get(orbitNamed.id), {
      id: orbitNamed.id, seat: 1, team_shared: false, custom_name: false, assigned_to_id: alice, display_name: "Alice's Cloud Machine",
    });
    assert.deepEqual(byId.get(customNamed.id), {
      id: customNamed.id, seat: 2, team_shared: false, custom_name: true, assigned_to_id: blair, display_name: 'Blair GPU Box',
    });
    assert.deepEqual(byId.get(unassigned.id), {
      id: unassigned.id, seat: 3, team_shared: false, custom_name: false, assigned_to_id: null, display_name: 'Cloud Machine 3',
    });
  });

  await t.test('at most one Team Cloud Machine per team, never on a personal account, never assigned, distinct from unassigned seat', async () => {
    const withConstraint = (constraint: string) => (err: unknown) =>
      typeof err === 'object' && err !== null && (err as { constraint?: string }).constraint === constraint;

    // Rejects invalid team_shared combinations.
    await assert.rejects(machine(team, 'Team Cloud Machine', { team_shared: true, seat: 4, assigned_to_id: null }), /managed_runner_seat_chk/);
    await assert.rejects(machine(team, 'Team Cloud Machine', { team_shared: true, seat: 0, assigned_to_id: alice }), /managed_runner_seat_chk/);
    await assert.rejects(machine(team, 'Bad seat', { team_shared: false, seat: 0, assigned_to_id: null }), /managed_runner_seat_chk/);
    await assert.rejects(
      machine(alex, 'Team Cloud Machine', { team_shared: true, seat: 0, assigned_to_id: null }),
      withConstraint('managed_runner_team_shared_account_chk'),
    );

    // Valid Team Cloud Machine inserts alongside existing seats 1, 2, 3.
    const teamMachine = await machine(team, 'Team Cloud Machine', { team_shared: true, seat: 0, assigned_to_id: null });
    // Second Team Cloud Machine for the same team is rejected.
    await assert.rejects(machine(team, 'Team Cloud Machine', { team_shared: true, seat: 0, assigned_to_id: null }), /managed_runner_owner_id_seat_key/);
    // Assigning the Team Cloud Machine is rejected by DB CHECK.
    await assert.rejects(rows('UPDATE managed_runner SET assigned_to_id = $1 WHERE id = $2', [alice, teamMachine.id]), /managed_runner_seat_chk/);
    // Updating an existing personal machine to team_shared = true is rejected by trigger.
    await assert.rejects(
      rows('UPDATE managed_runner SET team_shared = true, seat = 0 WHERE id = $1', [personal.id]),
      withConstraint('managed_runner_team_shared_account_chk'),
    );
    // Another unassigned seat machine (assigned_to_id = null, team_shared = false) still inserts cleanly.
    await machine(team, 'Cloud Machine 4', { team_shared: false, seat: 4, assigned_to_id: null });
  });

  await t.test('down.sql refuses while any team_shared row exists, then cleanly rolls back', async () => {
    await assert.rejects(
      sql.query(DOWN),
      (err: unknown) => typeof err === 'object' && err !== null && (err as { constraint?: string }).constraint === 'managed_runner_seat_chk',
    );
    await rows('DELETE FROM managed_runner WHERE team_shared = true');
    await sql.query(DOWN);
    const cols = await rows(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'managed_runner'
          AND column_name IN ('team_shared', 'custom_name')`,
    );
    assert.deepEqual(cols, []);
    await assert.rejects(machine(team, 'Zero', { seat: 0 }), /managed_runner_seat_chk/);
  });
});
