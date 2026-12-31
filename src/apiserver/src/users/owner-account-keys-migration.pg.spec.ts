/**
 * Migrations 2344 to 2353 (docs/team-design.md §3, §8.1), which point every `owner_id` foreign key at "account" instead
 * of "user", 2382, which does it for the table main's 2329 made meanwhile, and 2449, which does it for the one owner key
 * of another name, `managed_sandbox.account_id`, against PostgreSQL, on a database of its own holding every migration
 * before 2344 and two users who each own a row in every table such a key is on:
 *
 *   (1) while something else uses "user" the first of them gives way and holds up nobody; once that has ended, `prisma
 *       migrate deploy` applies all twelve;
 *   (2) no owner key is left on "user": all 68 are on "account", with the names and the actions they had, and no other
 *       key changed;
 *   (3) no row was written: every owned table has the rows, the owner ids and the row versions it had, and every user one
 *       PERSONAL account with the user's id;
 *   (4) deleting a user removes, or is refused for, what it was before: with rows in one of the tables, for each of them,
 *       in all of them, and in all of those a delete takes;
 *   (5) the twelve down.sql put every key back, and a deploy after them moves them again;
 *   (6) a team owns a row in every one of the tables, with no user behind it; from then on down.sql refuses.
 *
 * And, over all of this tree's migrations: every key on "user" names a person (PEOPLE).
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/users/owner-account-keys-migration.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { Client } from 'pg';

import { WRITE_TRAP } from '../auth/tenant-isolation-fixtures';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { databaseContents } from '../test-support/database-contents';
import { assertOnePersonalAccountPerUser } from '../test-support/personal-accounts';

const URL_ = process.env.COORDINATOR_PG_URL;
const API = join(__dirname, '..', '..');
const MIGRATIONS = join(API, 'prisma', 'migrations');
const isOne = (migration: string) => (migration >= '2344_' && migration < '2354_') || /^(2382|2449)_/.test(migration);
const THE_TWELVE = readdirSync(MIGRATIONS).filter(isOne).sort();

/**
 * Every foreign key on "user" once all of this tree's migrations have run, and the person it names. A column that names
 * an account has its key on "account": a team is no user, so with a key here it could not have the row.
 */
const PEOPLE: Record<string, string> = {
  'account_invite.accepted_by_id': 'who accepted the invitation',
  'account_invite.invited_by_id': 'who sent the invitation',
  'account_join_link.created_by_id': "who made the team's link",
  'account_join_request.decided_by_id': 'who let them in or declined',
  'account_join_request.user_id': 'who asked to join',
  'account_member.added_by_id': 'who let the member in',
  'account_member.user_id': 'the member',
  'billing_entry.actor_id': 'the administrator who granted or adjusted the amount',
  'client_version.user_id': 'who runs the client',
  'conversation_turn.sent_by_id': 'who sent the message',
  'device_token.user_id': 'whose device it is',
  'dingtalk_setup_session.decided_by_id': 'who approved or declined the setup (its account_id is the account)',
  'email_outbox.user_id': 'who the email is for',
  'feishu_member.user_id': 'the member a Feishu person is',
  'feishu_setup_session.decided_by_id': 'who approved or declined the setup (its account_id is the account)',
  'help_ask_admin_request.admin_id': 'the administrator asked',
  'help_ask_conversation.admin_id': 'the administrator asked',
  'help_ask_feedback.admin_id': 'the administrator it was sent to',
  'help_ask_feedback.answered_by_id': 'who last answered the report',
  'help_ask_feedback_update.author_id': 'the administrator who wrote it, or whose agent did',
  'help_ask_feedback.owner_id': 'who sent it: an Ask is a person\'s, whichever account it was made in',
  'help_feedback.user_id': 'who voted',
  'key_gateway_token.user_id': 'whose allowance the session spends',
  'oauth_login_flow.link_user_id': 'who links the identity',
  'orbit_model_credit.user_id': 'who accepted the free credit',
  'orbit_model_token.user_id': 'whose use of Orbit models the session is',
  'orbit_model_usage.user_id': 'who used Orbit models in the request',
  'pat_device_login.decided_by_id': 'who approved or denied the login (its account_id is the account)',
  'personal_access_token.created_by_id': 'who made the token (its owner_id is the account)',
  'project.requested_by_id': 'who asked for it',
  'project.responsible_id': 'who answers for it now',
  'provider_pool_person.user_id': 'who may use the pool',
  'refresh_token.user_id': 'who is signed in',
  'schedule.requested_by_id': 'who asked for it',
  'schedule.responsible_id': 'who answers for it now',
  'session.creator_id': 'who started it',
  'session.requested_by_id': 'who asked for it',
  'session.responsible_id': 'who answers for it now',
  'session_guest.user_id': 'the guest',
  'task.requested_by_id': 'who asked for it',
  'task.responsible_id': 'who answers for it now',
  'user_avatar.user_id': 'whose photo it is',
  'user_identity.user_id': 'who signs in with it',
};

/** `prisma migrate deploy` over this tree's migrations before these twelve, with them or without. */
async function migrateDeploy(url: string, withThem: boolean): Promise<void> {
  // Inside the apiserver directory, so the config's imports resolve as they do for the real one.
  const dir = mkdtempSync(join(API, '.owner-keys-'));
  try {
    cpSync(join(API, 'prisma'), join(dir, 'prisma'), { recursive: true });
    cpSync(join(API, 'prisma.config.ts'), join(dir, 'prisma.config.ts'));
    for (const name of readdirSync(join(dir, 'prisma', 'migrations'))) {
      if (/^\d{4}_/.test(name) && (isOne(name) ? !withThem : name >= '2354_')) {
        rmSync(join(dir, 'prisma', 'migrations', name), { recursive: true });
      }
    }
    await promisify(execFile)(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: dir, env: { ...process.env, DATABASE_URL: url },
    });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    assert.fail(`prisma migrate deploy failed:\n${e.stdout ?? ''}${e.stderr ?? String(error)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A row in every table that has an owner key, on the schema before 2344: `o` owns them all, and `p` is the person the rest of their columns name. */
const OWN_ONE_OF_EACH = `
CREATE FUNCTION own_one_of_each(o uuid, p uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  x text := replace(gen_random_uuid()::text, '-', '');  -- unique to this call
  h text := repeat('a', 64);
  r uuid := gen_random_uuid(); w uuid := gen_random_uuid(); l uuid := gen_random_uuid(); t uuid := gen_random_uuid();
  c uuid := gen_random_uuid(); s uuid := gen_random_uuid(); j uuid := gen_random_uuid(); k uuid := gen_random_uuid();
  i uuid := gen_random_uuid(); q uuid := gen_random_uuid(); f uuid := gen_random_uuid(); g uuid := gen_random_uuid();
  e uuid := gen_random_uuid(); v uuid := gen_random_uuid(); d uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
BEGIN
  INSERT INTO runner (id, owner_id, name, token_hash) VALUES (r, o, 'r', x);
  INSERT INTO enrollment_token (id, owner_id, token_hash) VALUES (gen_random_uuid(), o, x);
  INSERT INTO workspace (id, owner_id, name, runner_id) VALUES (w, o, 'w', r);
  INSERT INTO service_token (id, owner_id, runner_id, expires_at) VALUES (gen_random_uuid(), o, r, now());
  INSERT INTO agent (id, owner_id, name) VALUES (gen_random_uuid(), o, 'a');
  INSERT INTO managed_runner (id, owner_id, runner_id, cluster_key, namespace, pvc_name, updated_at)
    VALUES (gen_random_uuid(), o, r, 'k', 'n', 'mr-data-' || r, now());
  INSERT INTO managed_sandbox (id, account_id, deployment_id, image_ref, pvc_name, cpu, memory_mib, disk_gib)
    VALUES (gen_random_uuid(), o, 'd', 'i', 'sandbox-' || r, 1000, 1024, 10);
  INSERT INTO tenant_cell (owner_id, cell_id) VALUES (o, 'cell-1');

  INSERT INTO task_list (id, owner_id, title, updated_at) VALUES (l, o, 'l', now());
  INSERT INTO project (id, owner_id, title, updated_at) VALUES (j, o, 'j', now()), (k, o, 'k', now());
  INSERT INTO task (id, owner_id, title, creator_type, creator_id, updated_at, list_id, completion_criterion, acceptance_command,
      acceptance_expected_exit_code)
    VALUES (t, o, 't', 'USER', p, now(), l, 'EXECUTABLE', 'true', 0);
  INSERT INTO task_comment (id, task_id, author_type, author_id, body) VALUES (c, t, 'USER', p, 'c');
  INSERT INTO task_comment_mention_delivery (id, comment_id, task_id, workspace_id, owner_id) VALUES (gen_random_uuid(), c, t, w, o);
  INSERT INTO task_run_request (owner_id, action_kind, request_token, fingerprint) VALUES (o, 'a', x, h);
  INSERT INTO task_route_decision (id, owner_id, task_id, request_token, applied, policy_version, provider, baseline, features, reasons)
    VALUES (gen_random_uuid(), o, t, x, false, 1, 'claude', '{}', '{}', '{}');
  INSERT INTO create_request_receipt (owner_id, action_kind, request_token, fingerprint, lease_expires_at) VALUES (o, 'a', x, h, now());

  INSERT INTO session (id, owner_id, creator_id, title, prompt, updated_at, workspace_id, task_id) VALUES (s, o, p, 's', 's', now(), w, t);
  INSERT INTO session_tag (id, owner_id, name, color, updated_at) VALUES (gen_random_uuid(), o, 'g', 'red', now());
  INSERT INTO attachment (id, owner_id, session_id, mime_type, size_bytes, data) VALUES (gen_random_uuid(), o, s, 'text/plain', 1, 'x');
  INSERT INTO session_merge_receipt (id, owner_id, session_id, result, source_branch, source_sha, target_branch, recorded_by, idempotency_key)
    VALUES (gen_random_uuid(), o, s, 'ERROR', 'b', repeat('a', 40), 'main', 'SERVER', x);
  INSERT INTO session_folder (id, owner_id, workspace_id, name, updated_at) VALUES (gen_random_uuid(), o, w, 'f', now());

  INSERT INTO project_handoff_approval (id, owner_id, from_project_id, to_project_id, kind, payload_digest, crossing_key, state, title,
      requested_by_session_id, requested_at)
    VALUES (gen_random_uuid(), o, j, k, 'FILE_TASK', h, x || x, 'PENDING', 'h', s, now());
  -- The two projects have their project_completion_contract from a trigger.
  INSERT INTO project_ratified_action_intent (id, project_id, owner_id, principal_type, principal_id, trigger_kind, effect_class,
      contract_digest, contract_revision, evaluation_plan_digest, risk_policy_digest, permission_digest, budget_digest, recipient_digest,
      budget_charge, action, action_digest, idempotency_key, commit_token)
    SELECT i, j, o, 'OWNER', p::text, 'MANUAL', 'E', contract_digest, contract_revision, evaluation_plan_digest, risk_policy_digest,
           permission_digest, budget_digest, recipient_digest, 0, '{}', h, x, gen_random_uuid()
      FROM project_completion_contract WHERE project_id = j;
  INSERT INTO project_ratified_action_commit (intent_id, project_id, owner_id, contract_digest, budget_charge)
    SELECT i, j, o, contract_digest, 0 FROM project_completion_contract WHERE project_id = j;
  INSERT INTO project_criteria_decision (intent_id, project_id, owner_id, decision, decided_by_id, base_seal, resulting_seal)
    VALUES (i, j, o, 'REJECT', p, h, h);

  INSERT INTO model_provider (id, owner_id, slug, label, base_url, api_key_enc, updated_at) VALUES (gen_random_uuid(), o, x, 'm', 'u', 'e', now());
  INSERT INTO codex_rate_limit_reset_operation (id, owner_id, runner_id, account_fingerprint, client_request_id, provider_idempotency_key,
      consume_state, refresh_state, created_at, updated_at)
    VALUES (gen_random_uuid(), o, r, 'cxa1_' || x, gen_random_uuid(), gen_random_uuid(), 'PENDING', 'NONE', now(), now());
  INSERT INTO provider_pool (id, owner_id, slug, label, updated_at) VALUES (gen_random_uuid(), o, 'p' || x, 'p', now());
  INSERT INTO account_secret (id, owner_id, label, value_enc) VALUES (gen_random_uuid(), o, 'a', 'e');
  INSERT INTO account_health (id, owner_id, subject_key, state, kind) VALUES (gen_random_uuid(), o, x, 'SUSPECT', 'k');

  INSERT INTO watch (id, owner_id, observer_type, predicate, action, expires_at) VALUES (gen_random_uuid(), o, 'USER', '{}', 'NOTIFY_USER', now());
  INSERT INTO owner_request (id, owner_id, asked_by_session_id, kind, title, why) VALUES (q, o, s, 'SECRET', 'q', 'q');
  INSERT INTO owner_request_secret (id, owner_id, request_id, session_id, runner_id, exposure, name, value_enc, expires_at)
    VALUES (gen_random_uuid(), o, q, s, r, 'ENV', 'NAME', 'e', now());
  INSERT INTO schedule_change_request (id, owner_id, kind, asked_by, proposed, envelope_asked) VALUES (gen_random_uuid(), o, 'CREATE', 'USER', '{}', '{}');
  INSERT INTO schedule (id, owner_id, workspace_id, intent, title, prompt, rule, timezone, start_at, access_level, envelope_workspace_id,
      envelope_access_level, envelope_runs_per_week)
    VALUES (d, o, w, 'i', 't', 'p', '{}', 'UTC', now(), 'CHECK_ONLY', w, 'CHECK_ONLY', 1);
  INSERT INTO condition (id, owner_id, workspace_id, task_id, probe_command, compare_op, text, approved_command_hash, approved_at)
    VALUES (gen_random_uuid(), o, w, t, 'true', 'EXIT_ZERO', 't', h, now());

  INSERT INTO wiki_space (id, owner_id, slug, title) VALUES (gen_random_uuid(), o, 'w', 'w');
  INSERT INTO share_link (id, owner_id, session_id, token) VALUES (gen_random_uuid(), o, s, x);
  INSERT INTO personal_access_token (id, owner_id, name, token_hash, token_hint, created_via) VALUES (gen_random_uuid(), o, 'n', x, 'h', 'WEB');
  INSERT INTO terminal_login (id, owner_id, runner_id, device_code_hash, user_code, machine_name, expires_at)
    VALUES (gen_random_uuid(), o, r, x, x, 'm', now());
  INSERT INTO terminal_credential (id, owner_id, runner_id, token_hash, machine_name, approved_at, expires_at)
    VALUES (gen_random_uuid(), o, r, x, 'm', now(), now() + interval '1 day');
  INSERT INTO help_ask_admin_request (session_id, owner_id, admin_id) VALUES (s, o, p);
  INSERT INTO help_ask_conversation (id, owner_id, admin_id, title, status) VALUES (a, o, p, 'h', 'working');
  INSERT INTO help_ask_probe (id, owner_id, ask_id, runner_id, machine, probes) VALUES (gen_random_uuid(), o, a, r, 'm', '[]');

  INSERT INTO feishu_app (id, owner_id, platform, app_id, app_secret_enc) VALUES (gen_random_uuid(), o, 'FEISHU', x, 'e');
  INSERT INTO feishu_connect_code (id, owner_id, code_hash, expires_at) VALUES (gen_random_uuid(), o, x || x, now());
  INSERT INTO feishu_message (id, owner_id, app_id, collapse_key, kind, receive_id) VALUES (gen_random_uuid(), o, x, 'c', 'other', 'r');
  INSERT INTO feishu_thread (id, owner_id, app_id, chat_id, root_message_id, session_id) VALUES (gen_random_uuid(), o, x, 'c', 'r', s);
  INSERT INTO feishu_chat_route (id, owner_id, app_id, chat_id) VALUES (gen_random_uuid(), o, x, 'c');
  INSERT INTO feishu_outbox (id, owner_id, app_id, session_id, turn_id, chat_id, root_message_id, text)
    VALUES (gen_random_uuid(), o, x, s, gen_random_uuid(), 'c', 'r', 't');
  INSERT INTO github_connection (id, owner_id, github_user_id, login, access_token_enc, refresh_token_enc, access_expires_at, refresh_expires_at,
      updated_at)
    VALUES (gen_random_uuid(), o, ('x' || left(x, 12))::bit(48)::bigint, 'l', 'e', 'e', now(), now(), now());
  INSERT INTO github_oauth_flow (id, owner_id, state_hash, binding_hash, code_verifier, return_path, expires_at)
    VALUES (gen_random_uuid(), o, x, x, 'c', '/', now());
  INSERT INTO github_pull_request (id, owner_id, workspace_id, session_id, github_repo_id, installation_id, base_ref, head_ref, state, updated_at)
    VALUES (gen_random_uuid(), o, w, s, 1, 1, 'main', x, 'OPENING', now());

  -- Drive: the root, a file of one version of one chunk, and in the Trash an older version of it and a folder.
  INSERT INTO file_blob (sha256, size_bytes, storage) VALUES (x || x, 1, 'local');
  INSERT INTO drive_trash_group (id, owner_id, kind, folder_path, actor_kind) VALUES (g, o, 'DELETE', '/', 'OWNER');
  INSERT INTO drive_entry (id, owner_id, kind, name, last_writer_kind) VALUES (f, o, 'FOLDER', '', 'OWNER');
  INSERT INTO drive_entry (id, owner_id, parent_id, kind, name, current_version_id, last_writer_kind) VALUES (e, o, f, 'FILE', 'f', v, 'OWNER');
  INSERT INTO drive_version (id, owner_id, entry_id, writer_kind) VALUES (v, o, e, 'OWNER');
  INSERT INTO drive_version (id, owner_id, entry_id, writer_kind, replaced_at, trash_group_id) VALUES (gen_random_uuid(), o, e, 'OWNER', now(), g);
  INSERT INTO drive_version_chunk (version_id, owner_id, idx, "offset", size_bytes, sha256) VALUES (v, o, 0, 0, 1, x || x);
  INSERT INTO drive_entry (id, owner_id, parent_id, kind, name, last_writer_kind, trashed_at, trash_group_id)
    VALUES (gen_random_uuid(), o, f, 'FOLDER', 't', 'OWNER', now(), g);
  INSERT INTO drive_staging (id, owner_id, source, parent_id) VALUES (gen_random_uuid(), o, 'OWNER_UPLOAD', f);
  INSERT INTO drive_change (owner_id, entry_id, op) VALUES (o, e, 'UPSERT');
  INSERT INTO drive_mount_credential (id, owner_id, runner_id, generation, token_hash) VALUES (gen_random_uuid(), o, r, 1, x);
  INSERT INTO drive_removed_entry (owner_id, entry_id, parent_id, name) VALUES (o, gen_random_uuid(), f, 'g');
  INSERT INTO drive_sync (id, owner_id, runner_id, source_name, dest_path) VALUES (gen_random_uuid(), o, r, 's', '/');
  INSERT INTO drive_chat_change_group (id, owner_id, session_id, turn_id, status) VALUES (c, o, s, gen_random_uuid(), 'DONE');
  INSERT INTO drive_chat_change (id, ord, group_id, owner_id, kind, entry_id, entry_kind, after_name, after_seq)
    VALUES (gen_random_uuid(), 1, c, o, 'EDIT', e, 'FILE', 'f', 1);
  INSERT INTO drive_chat_held_change (id, ord, group_id, owner_id, kind, op, name) VALUES (gen_random_uuid(), 1, c, o, 'MOVE', '{}', 'f');
  INSERT INTO drive_chat_question (id, owner_id, session_id, turn_id, source_entry_id, target_entry_id, dest_parent_id, dest_name, moving, existing)
    VALUES (gen_random_uuid(), o, s, gen_random_uuid(), e, e, f, 'f', '{}', '{}');
  INSERT INTO drive_move (id, owner_id, entry_id, kind, folder_id, actor_kind) VALUES (gen_random_uuid(), o, e, 'MOVE', f, 'OWNER');
  INSERT INTO drive_usage (owner_id) VALUES (o) ON CONFLICT DO NOTHING;
END $$`;

/** Every foreign key, by its table and name: its definition, and whether it has been validated. */
async function foreignKeys(db: Client): Promise<Map<string, string>> {
  const { rows } = await db.query<{ key: string; def: string }>(
    `SELECT conrelid::regclass || '.' || conname AS key, pg_get_constraintdef(oid) || CASE WHEN convalidated THEN '' ELSE ' NOT VALID' END AS def
       FROM pg_constraint WHERE contype = 'f' ORDER BY 1`);
  return new Map(rows.map(({ key, def }) => [key, def]));
}

/** The tables with an owner key on "user", each with the column it is on and all its columns that have a key on "user". */
async function ownerKeysOnUser(db: Client): Promise<Array<{ table: string; owner: string; columns: string[] }>> {
  const { rows } = await db.query<{ table: string; owner: string; columns: string[] }>(
    `SELECT c.conrelid::regclass::text AS "table", array_agg(a.attname::text ORDER BY a.attname) AS columns,
            max(a.attname::text) FILTER (WHERE a.attname IN ('owner_id', 'account_id')) AS "owner"
       FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f' AND c.confrelid = '"user"'::regclass
      GROUP BY c.conrelid HAVING bool_or(a.attname IN ('owner_id', 'account_id')) ORDER BY 1`);
  return rows;
}

test('2344 to 2353, 2382 and 2449 point every owner key at account', { skip: !URL_, concurrency: 1, timeout: 900_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_!);
  const run = randomUUID().slice(0, 8);
  const open = new Set<Client>();
  const connect = async (database?: string): Promise<Client> => {
    const url = new URL(URL_!);
    if (database) url.pathname = `/${database}`;
    const client = new Client({ connectionString: url.toString(), connectionTimeoutMillis: 5_000 });
    await client.connect();
    open.add(client);
    return client;
  };
  const admin = await connect();
  await verifyCoordinatorPgIdentity(admin);
  /** The database as the release before left it, and the copy that is migrated. */
  const [OLD, NEW] = [`pcc_owner_keys_${run}_old`, `pcc_owner_keys_${run}_new`];
  const urlOf = (database: string) => Object.assign(new URL(URL_!), { pathname: `/${database}` }).toString();
  t.after(async () => {
    for (const client of open) if (client !== admin) await client.end().catch(() => undefined);
    for (const name of [NEW, OLD]) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin.end().catch(() => undefined);
  });

  await admin.query(`CREATE DATABASE "${OLD}"`);
  await migrateDeploy(urlOf(OLD), false);
  const seeding = await connect(OLD);
  const [owner, other] = [randomUUID(), randomUUID()];
  for (const id of [owner, other]) await seeding.query(`INSERT INTO "user" (id, email, name) VALUES ($1::uuid, $1::uuid || '@owner-keys.invalid', 'someone')`, [id]);
  await seeding.query(OWN_ONE_OF_EACH);
  for (const id of [owner, other]) await seeding.query('SELECT own_one_of_each($1, $1)', [id]);
  await seeding.end();
  await admin.query(`CREATE DATABASE "${NEW}" TEMPLATE "${OLD}"`);
  const before = await connect(OLD);
  const after = await connect(NEW);

  const keysBefore = await foreignKeys(before);
  /** The owned tables, and in each the columns whose keys name a user, the owner's among them. */
  const owned = await ownerKeysOnUser(before);
  assert.equal(owned.length, 68, 'the tables with an owner key on "user" before 2344');
  assert.deepEqual(owned.filter((each) => each.owner !== 'owner_id').map(({ table }) => table), ['managed_sandbox']);
  /** What every key is after the twelve: the owner ones on "account", the rest as they were. */
  const keysAfter = new Map([...keysBefore].map(([key, def]) => [
    key, def.replace(/^FOREIGN KEY \((owner_id|account_id)\) REFERENCES "user"\(id\)/, 'FOREIGN KEY ($1) REFERENCES account(id)'),
  ]));
  assert.equal([...keysAfter].filter(([key, def]) => keysBefore.get(key) !== def).length, 68);

  /** Each owned table's rows: whose, and which version of the row it is, which any write would change. */
  const ownedRows = async () => {
    const found: Record<string, string[]> = {};
    for (const { table, owner: column } of owned) {
      const { rows } = await after.query<{ row: string }>(`SELECT concat_ws(' ', ${column}, ctid, xmin) AS row FROM "${table}" ORDER BY 1`);
      found[table] = rows.map(({ row }) => row);
    }
    return found;
  };
  const rowsBefore = await ownedRows();
  for (const { table } of owned) {
    for (const id of [owner, other]) assert.ok(rowsBefore[table].some((row) => row.startsWith(id)), `each user owns a row of ${table}`);
  }
  // From here on every row written to a table of the migrated database is recorded.
  await after.query(WRITE_TRAP);

  await t.test('(1) the first gives way while something else uses "user", and all twelve are applied once that has ended', async () => {
    const reader = await connect(NEW);
    await reader.query('BEGIN');
    await reader.query('SELECT count(*) FROM "user"');
    const deploy = migrateDeploy(urlOf(NEW), true);
    // A failure before this read is over is reported by the await below.
    deploy.catch(() => undefined);
    try {
      // It asked for "user", was not given it, and sleeps before it asks again, holding nothing meanwhile.
      const asleep = async () => (await after.query(
        `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'`)).rowCount;
      for (const until = Date.now() + 120_000; !(await asleep()); await sleep(50)) {
        assert.ok(Date.now() < until, 'the migration never gave way');
      }
      await after.query(`SET lock_timeout = '10s'`);
      await after.query('SELECT count(*) FROM "user"');
      await after.query('BEGIN; LOCK TABLE "user", "account", "runner", "workspace" IN ROW EXCLUSIVE MODE; COMMIT');
    } finally {
      await reader.query('COMMIT');
    }
    await deploy;
    const { rows } = await after.query(
      `SELECT migration_name, finished_at IS NOT NULL AS done FROM _prisma_migrations WHERE migration_name = ANY ($1) ORDER BY 1`, [THE_TWELVE]);
    assert.deepEqual(rows, THE_TWELVE.map((name) => ({ migration_name: name, done: true })));
    assert.equal(THE_TWELVE.length, 12);
  });

  await t.test('(2) the 68 owner keys are on "account" under their old names and actions, and every other key is as it was', async () => {
    assert.deepEqual(await ownerKeysOnUser(after), []);
    assert.deepEqual(Object.fromEntries(await foreignKeys(after)), Object.fromEntries(keysAfter));
  });

  await t.test('(3) no row was written: the same rows, owner ids and row versions, and one PERSONAL account per user', async () => {
    assert.deepEqual(await ownedRows(), rowsBefore);
    assert.deepEqual((await after.query('SELECT tbl, op FROM tenant_census_write')).rows, []);
    await assertOnePersonalAccountPerUser(after, 'the migrations');
  });

  await t.test('(4) deleting a user removes what it removed, and is refused for what it was refused for', async () => {
    const gone = randomUUID();
    /** What deleting a user does who owns, and is named by, `owner`'s rows of `tables` and nothing else. Rolled back. */
    const deleting = async (db: Client, tables: string[]): Promise<{ refused?: string; left?: Record<string, string[]> }> => {
      await db.query('BEGIN');
      try {
        await db.query(`INSERT INTO "user" (id, email, name) VALUES ($1, 'gone@owner-keys.invalid', 'gone')`, [gone]);
        // No trigger and no key acts on the rows changing hands, so any set of them can.
        await db.query('SET LOCAL session_replication_role = replica');
        for (const { table, owner: column, columns } of owned.filter((each) => tables.includes(each.table))) {
          await db.query(
            `UPDATE "${table}" SET ${columns.map((each) => `"${each}" = CASE "${each}" WHEN $2 THEN $1 ELSE "${each}" END`).join(', ')}
              WHERE ${column} = $2`, [gone, owner]);
        }
        await db.query('SET LOCAL session_replication_role = origin');
        await db.query('DELETE FROM "user" WHERE id = $1', [gone]);
        await db.query('SET CONSTRAINTS ALL IMMEDIATE');
        return { left: await databaseContents(db) };
      } catch (error) {
        const { code, table, message } = error as { code?: string; table?: string; message: string };
        if (!code) throw error;
        // Not which of a row's keys it is refused over: those that name a person act before the account's now.
        return { refused: table ?? message };
      } finally {
        await db.query('ROLLBACK');
      }
    };
    const refused: string[] = [];
    for (const { table } of owned) {
      const [was, is] = [await deleting(before, [table]), await deleting(after, [table])];
      assert.deepEqual(is, was, `a user with rows of ${table}`);
      if (was.refused) refused.push(table);
      else assert.ok(!was.left![table]?.some((row) => row.includes(gone)), `the rows of ${table} go with their owner`);
    }
    // The tables whose key is RESTRICT, and the two a trigger keeps for as long as their project is there.
    assert.deepEqual(refused, [
      'agent', 'attachment', 'enrollment_token', 'managed_runner', 'managed_sandbox', 'project', 'project_ratified_action_commit',
      'project_ratified_action_intent', 'runner', 'session', 'session_merge_receipt', 'task', 'task_list', 'workspace',
    ]);
    const all = owned.map(({ table }) => table);
    for (const db of [before, after]) assert.ok((await deleting(db, all)).refused, 'a user with rows in every table');
    // One with rows in all the others, the Trash among them, goes and takes the same rows.
    const others = all.filter((table) => !refused.includes(table));
    const was = await deleting(before, others);
    assert.ok(was.left, `a user with rows in all the others can be deleted: ${was.refused}`);
    assert.deepEqual(await deleting(after, others), was);
  });

  await t.test('(5) the twelve down.sql put every key back, and a deploy after them moves them again', async () => {
    for (const name of [...THE_TWELVE].reverse()) await after.query(readFileSync(join(MIGRATIONS, name, 'down.sql'), 'utf8'));
    assert.deepEqual(Object.fromEntries(await foreignKeys(after)), Object.fromEntries(keysBefore));
    assert.deepEqual(await ownedRows(), rowsBefore);
    await after.query('DELETE FROM _prisma_migrations WHERE migration_name = ANY ($1)', [THE_TWELVE]);
    await migrateDeploy(urlOf(NEW), true);
    assert.deepEqual(Object.fromEntries(await foreignKeys(after)), Object.fromEntries(keysAfter));
    assert.deepEqual(await ownedRows(), rowsBefore);
  });

  await t.test('(6) a team owns a row in every one of the tables with no user behind it, and down.sql then refuses', async () => {
    const team = randomUUID();
    await after.query(`INSERT INTO account (id, kind, name, slug, plan) VALUES ($1, 'TEAM', 'Team', 'team', 'TEAM')`, [team]);
    await after.query('SELECT own_one_of_each($1, $2)', [team, other]);
    assert.equal((await after.query('SELECT 1 FROM "user" WHERE id = $1', [team])).rowCount, 0);
    for (const { table, owner: column } of owned) {
      assert.ok((await after.query(`SELECT 1 FROM "${table}" WHERE ${column} = $1`, [team])).rowCount, `the team owns a row of ${table}`);
    }
    for (const name of THE_TWELVE) {
      await assert.rejects(after.query(readFileSync(join(MIGRATIONS, name, 'down.sql'), 'utf8')), /a TEAM account exists/, name);
    }
    assert.deepEqual(Object.fromEntries(await foreignKeys(after)), Object.fromEntries(keysAfter));
  });

  await t.test('after all of this tree\'s migrations every key on "user" names a person', async () => {
    const { rows } = await admin.query<{ column: string }>(
      `SELECT c.conrelid::regclass || '.' || a.attname AS "column"
         FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f' AND c.confrelid = '"user"'::regclass`);
    assert.deepEqual(rows.map(({ column }) => column).sort(), Object.keys(PEOPLE).sort());
  });
});
