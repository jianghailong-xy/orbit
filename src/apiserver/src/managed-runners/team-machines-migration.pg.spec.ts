/**
 * Migration 2432 over a database that already holds Cloud Machines and Drive chats (docs/team-design.md §6.1): they stay as
 * they were, and from then on an account may have several machines, each with its number, and each a member's who has no other
 * there. A person's own account still gets one. The database given is migrated whole, so down.sql takes it back first.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/team-machines-migration.pg.spec.ts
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
  readFileSync(join(__dirname, '..', '..', 'prisma', 'migrations', '2432_team_cloud_machines', file), 'utf8'));

test('2432 lets a team have several Cloud Machines, each one member\'s', { skip: !URL_, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const sql = new Client({ connectionString: URL_ });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  t.after(() => sql.end());
  const rows = async (query: string, values: unknown[] = []) => (await sql.query(query, values)).rows;
  const insert = async (table: string, row: Record<string, unknown>) => {
    const keys = Object.keys(row);
    await sql.query(`INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    return row.id as string;
  };
  const person = (label: string) => insert('user', { id: randomUUID(), email: `${label}@team-machines.invalid`, name: label });
  const runner = (owner_id: string) => insert('runner', { id: randomUUID(), owner_id, name: 'orbit-cloud', token_hash: randomUUID() });
  /** A Cloud Machine as the release before inserts one, which knows of no seat, unless one is named. */
  const machine = async (owner_id: string, seat: Record<string, unknown> = {}) => {
    const runner_id = await runner(owner_id);
    return insert('managed_runner', { id: randomUUID(), owner_id, runner_id, cluster_key: 'c', namespace: 'n', pvc_name: `mr-data-${runner_id}`, updated_at: new Date(), ...seat });
  };
  const driveChats = (owner_id: string, runner_id: string) =>
    insert('workspace', { id: randomUUID(), owner_id, runner_id, name: 'Drive', system_purpose: 'DRIVE_CHAT' });
  const assignedTo = async (id: string) => (await rows('SELECT assigned_to_id FROM managed_runner WHERE id = $1', [id]))[0].assigned_to_id;

  await sql.query(DOWN);
  const [alex, blair, casey] = [await person('alex'), await person('blair'), await person('casey')];
  const [team, other] = [randomUUID(), randomUUID()];
  for (const id of [team, other]) await insert('account', { id, kind: 'TEAM', plan: 'TEAM', name: 'Team', slug: id });
  for (const user_id of [alex, blair]) await insert('account_member', { account_id: team, user_id, role: 'MEMBER' });
  await insert('account_member', { account_id: other, user_id: alex, role: 'MEMBER' });
  const [alexs, first] = [await machine(alex), await machine(team)];
  const alexsRunner = (await rows('SELECT runner_id FROM managed_runner WHERE id = $1', [alexs]))[0].runner_id as string;
  const chats = await driveChats(alex, alexsRunner);
  const there = async () => [
    await rows(`SELECT to_jsonb(m) - 'seat' - 'assigned_to_id' AS data FROM managed_runner m WHERE id = ANY($1) ORDER BY id`, [[alexs, first]]),
    await rows('SELECT to_jsonb(w) AS data FROM workspace w WHERE id = $1', [chats]),
  ];
  const before = await there();
  await assert.rejects(machine(team), /managed_runner_owner_id_key/, 'what the release before refuses');
  await assert.rejects(driveChats(alex, await runner(alex)), /workspace_owner_system_purpose_key/);

  await sql.query(UP);

  await t.test('the machines that were there stay as they were, each its account\'s first and nobody\'s in particular', async () => {
    assert.deepEqual(await there(), before);
    assert.deepEqual(await rows('SELECT DISTINCT seat, assigned_to_id FROM managed_runner'), [{ seat: 1, assigned_to_id: null }]);
  });

  await t.test('an insert that names no seat still makes an account\'s first alone', async () => {
    await assert.rejects(machine(alex), /managed_runner_owner_id_seat_key/);
    await machine(blair);
    await assert.rejects(machine(blair), /managed_runner_owner_id_seat_key/);
  });

  await t.test('a team has one for each number, and each is one member\'s who has no other there', async () => {
    await assert.rejects(machine(team, { seat: 0 }), /managed_runner_seat_chk/);
    const second = await machine(team, { seat: 2, assigned_to_id: blair });
    await assert.rejects(machine(team, { seat: 2 }), /managed_runner_owner_id_seat_key/);
    await assert.rejects(machine(team, { seat: 3, assigned_to_id: blair }), /managed_runner_owner_id_assigned_to_id_key/, 'a second one for them');
    await assert.rejects(machine(team, { seat: 3, assigned_to_id: casey }), /managed_runner_assigned_to_fkey/, 'somebody outside the team');
    await assert.rejects(rows('UPDATE managed_runner SET assigned_to_id = owner_id WHERE id = $1', [alexs]), /managed_runner_seat_chk/, 'a person\'s own is never assigned');
    await rows('UPDATE managed_runner SET assigned_to_id = $1 WHERE id = $2', [alex, first]);
    const elsewhere = await machine(other, { assigned_to_id: alex });
    assert.deepEqual([await assignedTo(first), await assignedTo(second), await assignedTo(elsewhere)], [alex, blair, alex], 'one in each of their teams');
  });

  await t.test('a membership that is gone leaves its machine to the team, as nobody\'s', async () => {
    await rows('DELETE FROM account_member WHERE account_id = $1 AND user_id = $2', [team, alex]);
    assert.equal(await assignedTo(first), null);
    assert.equal((await rows('SELECT id FROM managed_runner WHERE owner_id = $1', [team])).length, 2);
  });

  await t.test('an account has one workspace for its Drive chats on each runner', async () => {
    await assert.rejects(driveChats(alex, alexsRunner), /workspace_owner_system_purpose_key/);
    await driveChats(alex, await runner(alex));
  });

  await t.test('down.sql refuses while an account has two of either, then puts the old keys back', async () => {
    await assert.rejects(sql.query(DOWN), /managed_runner_owner_id_key/);
    await rows('DELETE FROM managed_runner WHERE seat > 1');
    await assert.rejects(sql.query(DOWN), /workspace_owner_system_purpose_key/);
    assert.deepEqual(await rows('SELECT DISTINCT seat FROM managed_runner'), [{ seat: 1 }], 'a refused one changes nothing');
    await rows('DELETE FROM workspace WHERE system_purpose IS NOT NULL AND id <> $1', [chats]);
    await sql.query(DOWN);
    assert.deepEqual(await there(), before);
    await assert.rejects(machine(team), /managed_runner_owner_id_key/);
  });
});
