/**
 * Migration 2410 over a database that already holds a team, its agent and a member's own runner (docs/team-design.md §6.1):
 * the machines there stay as they were, and from then on a team's machine is on the team's own runner, or on one a member
 * added to that team, for as long as it is added. A key entered for a team's session may name such a runner too.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runners/added-runner-migration.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL_ = process.env.COORDINATOR_PG_URL;
const API = join(__dirname, '..', '..');
const MIGRATION = '2410_added_runner';

test('2410 lets a team machine sit on a runner its person added, and on no other person\'s', { skip: !URL_, timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const admin = new Client({ connectionString: URL_ });
  await admin.connect();
  await verifyCoordinatorPgIdentity(admin);
  const name = `pcc_added_runner_${randomUUID().slice(0, 8)}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const own = new URL(URL_);
  own.pathname = `/${name}`;
  const sql = new Client({ connectionString: own.toString() });
  const dir = mkdtempSync(join(API, '.added-runner-'));
  t.after(async () => {
    await sql.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  });
  const migrations = join(dir, 'prisma', 'migrations');
  cpSync(join(API, 'prisma'), join(dir, 'prisma'), { recursive: true });
  cpSync(join(API, 'prisma.config.ts'), join(dir, 'prisma.config.ts'));
  for (const migration of readdirSync(migrations)) {
    if (/^\d{4}_/.test(migration) && migration >= MIGRATION) rmSync(join(migrations, migration), { recursive: true });
  }
  const deploy = () => execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: dir, env: { ...process.env, DATABASE_URL: own.toString() }, encoding: 'utf8', stdio: 'pipe',
  });
  deploy();
  await sql.connect();
  const rows = async (query: string, values: unknown[] = []) => (await sql.query(query, values)).rows;
  const insert = async (table: string, row: Record<string, unknown>) => {
    const keys = Object.keys(row);
    await sql.query(`INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    return row.id as string;
  };
  const person = (label: string) => insert('user', { id: randomUUID(), email: `${label}@added-runner.invalid`, name: label });
  const runner = (owner_id: string, label: string) => insert('runner', { id: randomUUID(), owner_id, name: label, token_hash: randomUUID() });
  const agent = (owner_id: string, label: string) =>
    insert('workspace', { id: randomUUID(), owner_id, name: label, source: 'GITHUB', github_repo_id: 7 });
  const machine = (workspace_id: string, owner_id: string, runner_id: string, person_id?: string) =>
    insert('workspace_machine', { id: randomUUID(), workspace_id, owner_id, runner_id, work_dir: '/srv/app', ...(person_id && { person_id }) });
  const add = (runner_id: string, account_id: string, person_id: string) => insert('added_runner', { runner_id, account_id, person_id });
  const session = (owner_id: string, creator_id: string, workspace_id: string, assigned_runner_id: string, row: Record<string, unknown> = {}) =>
    insert('session', { id: randomUUID(), owner_id, creator_id, workspace_id, assigned_runner_id, title: 'there', prompt: 'x', phase: 'IDLE', updated_at: new Date(), ...row });
  /** A key entered for a session's agent and handed to its runner, as its row stays once it is removed there. */
  const key = async (owner_id: string, session_id: string, runner_id: string) => {
    const request_id = await insert('owner_request', { id: randomUUID(), owner_id, asked_by_session_id: session_id, kind: 'SECRET', title: 'A key', why: 'x', updated_at: new Date() });
    return insert('owner_request_secret', {
      id: randomUUID(), owner_id, request_id, session_id, runner_id, runner_name: 'its name', name: 'API_KEY', exposure: 'ENV',
      state: 'REMOVED', end_reason: 'SESSION_ENDED', expires_at: new Date(), updated_at: new Date(),
    });
  };
  const runnerOfKey = async (id: string) => (await rows('SELECT runner_id, runner_name FROM owner_request_secret WHERE id = $1', [id]))[0];
  const machinesOf = (workspaceId: string) => rows('SELECT id FROM workspace_machine WHERE workspace_id = $1', [workspaceId]);

  const [alex, blair] = [await person('alex'), await person('blair')];
  const team = await insert('account', { id: randomUUID(), kind: 'TEAM', plan: 'TEAM', name: 'Team', slug: 'team' });
  for (const user_id of [alex, blair]) await insert('account_member', { account_id: team, user_id, role: 'MEMBER' });
  const [teamRunner, alexs, blairs] = [await runner(team, 'team'), await runner(alex, 'alex'), await runner(blair, 'blair')];
  const [teamAgent, alexsAgent] = [await agent(team, 'team agent'), await agent(alex, 'own agent')];
  const already = [await machine(teamAgent, team, teamRunner), await machine(alexsAgent, alex, alexs)];
  const there = () => rows(`SELECT to_jsonb(m) - 'person_id' - 'runner_owner_id' AS data FROM workspace_machine m WHERE id = ANY($1) ORDER BY id`, [already]);
  const before = await there();
  const theirOwn = await key(alex, await session(alex, alex, alexsAgent, alexs), alexs);
  const teams = await session(team, alex, teamAgent, alexs);
  await assert.rejects(key(team, teams, alexs), /owner_request_secret_runner_fkey/, 'what the release before refuses');

  cpSync(join(API, 'prisma', 'migrations', MIGRATION), join(migrations, MIGRATION), { recursive: true });
  deploy();

  await t.test('the machines that were there stay as they were, on their account\'s own runner', async () => {
    assert.deepEqual(await there(), before);
    assert.deepEqual(await rows('SELECT person_id, runner_owner_id = owner_id AS own FROM workspace_machine'),
      [{ person_id: null, own: true }, { person_id: null, own: true }]);
  });

  await t.test('a runner that is neither the account\'s nor added to it is refused, named or not', async () => {
    await assert.rejects(machine(teamAgent, team, alexs), /workspace_machine_runner_fkey/);
    await assert.rejects(machine(teamAgent, team, alexs, alex), /workspace_machine_added_runner_fkey/);
  });

  await t.test('a runner is added by the person whose it is, to a team they are in', async () => {
    const stranger = await person('stranger');
    await assert.rejects(add(alexs, team, blair), /added_runner_runner_fkey/, 'another member\'s');
    await assert.rejects(add(teamRunner, team, alex), /added_runner_runner_fkey/, 'the team\'s own');
    await assert.rejects(add(await runner(stranger, 'stranger'), team, stranger), /added_runner_member_fkey/, 'somebody outside the team');
    await assert.rejects(add(alexs, alex, alex), /added_runner_team_chk/, 'to their own account');
    await add(alexs, team, alex);
    assert.deepEqual(await rows('SELECT opened FROM added_runner'), [{ opened: false }], 'closed to the rest of the team until they open it');
  });

  await t.test('an added runner takes a machine of that team under its person\'s name only, and loses it when taken back', async () => {
    await assert.rejects(machine(teamAgent, team, alexs), /workspace_machine_runner_fkey/, 'not as the team\'s own');
    await assert.rejects(machine(teamAgent, team, alexs, blair), /workspace_machine_(runner|added_runner)_fkey/, 'not as another member\'s');
    const added = await machine(teamAgent, team, alexs, alex);
    const there = await session(team, alex, teamAgent, alexs, { workspace_machine_id: added });
    await rows('DELETE FROM added_runner WHERE runner_id = $1 AND account_id = $2', [alexs, team]);
    assert.deepEqual((await machinesOf(teamAgent)).map((row) => row.id), [already[0]], 'the team\'s machine stays');
    assert.equal((await machinesOf(alexsAgent)).length, 1, 'their own agent keeps its machine');
    assert.deepEqual(await rows('SELECT assigned_runner_id, workspace_machine_id FROM session WHERE id = $1', [there]),
      [{ assigned_runner_id: alexs, workspace_machine_id: null }], 'the session stays, on the runner its files are on');
  });

  await t.test('deleting the runner, the membership or the team ends it too', async () => {
    const added = async () => (await rows('SELECT runner_id FROM added_runner')).length;
    await add(blairs, team, blair);
    await machine(teamAgent, team, blairs, blair);
    await rows('DELETE FROM runner WHERE id = $1', [blairs]);
    assert.deepEqual([await added(), (await machinesOf(teamAgent)).length], [0, 1]);
    await add(alexs, team, alex);
    await machine(teamAgent, team, alexs, alex);
    await rows('DELETE FROM account_member WHERE account_id = $1 AND user_id = $2', [team, alex]);
    assert.deepEqual([await added(), (await machinesOf(teamAgent)).length], [0, 1]);
  });

  await t.test('a key for a team\'s session is handed to an added runner, and only stops naming it when the runner is deleted', async () => {
    const gone = await runner(blair, 'gone');
    const handed = await key(team, await session(team, blair, teamAgent, gone), gone);
    assert.deepEqual(await runnerOfKey(handed), { runner_id: gone, runner_name: 'its name' });
    await rows('DELETE FROM runner WHERE id = $1', [gone]);
    assert.deepEqual(await runnerOfKey(handed), { runner_id: null, runner_name: 'its name' });
    await assert.rejects(key(team, teams, randomUUID()), /owner_request_secret_runner_fkey/, 'a runner there is none of');
  });

  await t.test('down.sql refuses while a runner is added, then puts the old keys back', async () => {
    const down = readFileSync(join(API, 'prisma', 'migrations', MIGRATION, 'down.sql'), 'utf8');
    await insert('account_member', { account_id: team, user_id: alex, role: 'MEMBER' }).catch(() => undefined);
    await add(alexs, team, alex);
    await assert.rejects(sql.query(down), /2410 down: a member's own runner is added/);
    await rows('DELETE FROM added_runner');
    const handed = await key(team, teams, alexs);
    await sql.query(down);
    assert.deepEqual(await there(), before);
    assert.deepEqual([await runnerOfKey(handed), await runnerOfKey(theirOwn)],
      [{ runner_id: null, runner_name: 'its name' }, { runner_id: alexs, runner_name: 'its name' }], 'what the old key has no row for keeps the name');
    assert.deepEqual(await rows(`SELECT pg_get_constraintdef(oid) AS key FROM pg_constraint
                                  WHERE conname IN ('workspace_machine_runner_fkey', 'owner_request_secret_runner_fkey') ORDER BY conname DESC`), [
      { key: 'FOREIGN KEY (runner_id, owner_id) REFERENCES runner(id, owner_id) ON UPDATE CASCADE ON DELETE CASCADE' },
      { key: 'FOREIGN KEY (runner_id, owner_id) REFERENCES runner(id, owner_id) ON DELETE SET NULL (runner_id)' },
    ]);
  });
});
