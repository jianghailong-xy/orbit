import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The half of 2026-09-02 that is easy to lose: the data the owner explicitly kept.
 *
 * "Can we delete only the executable and judgement DEPENDENCIES, and not the executable DATA" is
 * the sentence that fixed the scope. So this asserts, from the immutable migration ledger, that
 * nothing in the removal can reach a preserved row: not the 0177 pair and its CHECK, not a
 * `task_completion_criterion` label, not a task row, and not one of the three
 * `project_acceptance_*` tables.
 *
 * A row count is deliberately NOT asserted here. The count on a deployment is a property of that
 * deployment; what this file can hold immutably is that the migration has no statement capable of
 * changing one. `task-judgment-data-preserved.pg.spec.ts` checks the structure on a live server,
 * and the loaded-database replay is recorded in the task's delivery.
 */

const API = path.resolve(__dirname, '../..');
const MIGRATIONS = path.join(API, 'prisma/migrations');
const REMOVAL_DIR = '0228_task_judgment_removal';
const REMOVAL_SQL = readFileSync(path.join(MIGRATIONS, REMOVAL_DIR, 'migration.sql'), 'utf8');

/** The removal's statements, comments stripped: prose naming a table is not a statement on it. */
const STATEMENTS = REMOVAL_SQL.split('\n').filter((line) => !/^\s*--/.test(line)).join('\n');

const PRESERVED_RELATIONS = [
  'task',
  'project',
  'project_acceptance_criterion_definition',
  'project_acceptance_criterion',
  'project_acceptance_conclusion',
  'project_acceptance_run',
  'project_acceptance_audit',
  'task_completion_evidence',
  'task_legacy_evidence_import',
  'session',
  'run_event',
  'task_comment',
  'task_dependency',
  'session_merge_receipt',
];

test('the removal drops exactly the five judgment relations and their two views', () => {
  const dropped = [...STATEMENTS.matchAll(/DROP\s+(TABLE|VIEW)\s+(?:IF\s+EXISTS\s+)?"([a-z_0-9]+)"/gi)]
    .map((match) => `${match[1].toUpperCase()} ${match[2]}`);
  assert.deepEqual(dropped.sort(), [
    'TABLE task_executable_judgment_result',
    'TABLE task_judgment_backfill_batch',
    'TABLE task_judgment_inbox_item',
    'TABLE task_judgment_push_delivery',
    'TABLE task_judgment_request',
    'VIEW project_judgment_blocker',
    'VIEW task_judgment_signal',
  ]);
});

test('no preserved relation is dropped, altered, or written by the removal', () => {
  for (const relation of PRESERVED_RELATIONS) {
    assert.doesNotMatch(STATEMENTS, new RegExp(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?"${relation}"`, 'i'),
      `the removal drops ${relation}`);
    assert.doesNotMatch(STATEMENTS, new RegExp(`ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?"${relation}"`, 'i'),
      `the removal alters ${relation}`);
  }
  // No ALTER TABLE at all, in fact, and no DML of any kind. Both halves matter: the first is what
  // could drop a column, the second is what could rewrite a row.
  assert.deepEqual([...STATEMENTS.matchAll(/ALTER\s+TABLE/gi)].length, 0);
  for (const write of [/\bINSERT\s+INTO\b/i, /\bUPDATE\s+"?[a-z_]/i, /\bDELETE\s+FROM\b/i,
    /\bTRUNCATE\b/i, /\bALTER\s+TYPE\b/i]) {
    assert.equal(write.test(STATEMENTS), false, `the removal carries a ${write}`);
  }
});

test('the 0177 declaration and the completion criterion enum are never named as targets', () => {
  // The two columns and the CHECK are the data the owner kept. Nothing may drop or rename them,
  // and no enum label may be removed — the type is not among the seven the removal drops.
  for (const target of ['acceptance_command', 'acceptance_expected_exit_code',
    'task_executable_acceptance_pair', 'task_completion_criterion']) {
    assert.doesNotMatch(STATEMENTS, new RegExp(`DROP\\s+(?:COLUMN|CONSTRAINT|TYPE)\\s+(?:IF\\s+EXISTS\\s+)?"?${target}"?`, 'i'),
      `the removal drops ${target}`);
    assert.doesNotMatch(STATEMENTS, new RegExp(`RENAME[^\\n]*${target}`, 'i'));
  }
  const droppedTypes = [...STATEMENTS.matchAll(/DROP\s+TYPE\s+(?:IF\s+EXISTS\s+)?"([a-z_0-9]+)"/gi)]
    .map((match) => match[1]).sort();
  assert.deepEqual(droppedTypes, [
    'task_judgment_decision',
    'task_judgment_push_delivery_status',
    'task_judgment_recipient_type',
    'task_judgment_request_origin',
    'task_judgment_request_status',
    'task_judgment_supersession_rule',
  ]);
  // `task_judgment_device_policy` is deliberately NOT among them: 0184 also gave it to
  // `task_legacy_evidence_import`, a preserved ledger, and dropping it would mean rewriting a
  // column of a table this change has no mandate over.
  assert.ok(!droppedTypes.includes('task_judgment_device_policy'));
});

test('the 0150/0172 gate triggers and 0141 verdict functions are not touched by the removal', () => {
  for (const name of ['project_acceptance_done_gate', 'project_acceptance_advance_epoch',
    'project_acceptance_epoch_audit', 'project_acceptance_criteria_fact',
    'task_verification_verdict_atomic', 'task_verification_carrier_status_derive']) {
    assert.doesNotMatch(STATEMENTS, new RegExp(`DROP\\s+(?:TRIGGER|FUNCTION)[^\\n]*${name}`, 'i'),
      `the removal drops ${name}`);
    assert.doesNotMatch(STATEMENTS, new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+"?${name}"?`, 'i'),
      `the removal rewrites ${name}, which must stay byte-identical`);
  }
  // One function IS rewritten, on purpose and only one: the DONE writer fence loses its judgment
  // lane and keeps the other four.
  const replaced = [...STATEMENTS.matchAll(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+"([a-z_0-9]+)"/gi)]
    .map((match) => match[1]);
  assert.deepEqual(replaced, ['task_done_canonical_writer_fence']);
  const fence = STATEMENTS.slice(STATEMENTS.indexOf('CREATE OR REPLACE FUNCTION'));
  assert.doesNotMatch(fence.slice(0, fence.indexOf('$$ LANGUAGE plpgsql;')), /task_judgment_request/u);
  for (const lane of ['verifies_task_id', 'ALL_CHILDREN_DONE', 'VERIFICATION_PASSED']) {
    assert.ok(fence.includes(lane), `the fence lost its ${lane} lane`);
  }
});

test('the ledger stays append-only, and every later migration is accounted for', () => {
  const all = readdirSync(MIGRATIONS).filter((dir) => /^\d{4}_/.test(dir)).sort();
  // The migrations of the Apps project line, stated here rather than at the end of the list below: main appends to
  // that end about every hour, and each append would conflict with these. Each was read against the claims in this
  // file like the ones below, and each must exist.
  const APPS_LINE = [
    // 2470 creates three enum types and three tables for the copies of a hosted service, and adds eleven columns to
    // `managed_service`. No row is written, and no task, preserved relation, trigger, function, or DONE fence is named.
    '2470_service_backups',
    // 2471 adds six columns to the hosted service tables, and widens the unique index of `managed_service_secret` by the
    // component. No row is written, and no task, preserved relation, trigger, function, or DONE fence is named.
    '2471_service_components',
    // 2472 creates one table for the log of a hosted service's database, and adds six columns to the hosted service
    // tables. No row is written, and no task, preserved relation, trigger, function, or DONE fence is named.
    '2472_service_database_log',
    // 2480 adds five columns to the hosted service and sandbox tables, one of them with a constant default. No row is
    // written, and no task, preserved relation, trigger, function, or DONE fence is named.
    '2480_service_disks',
    // 2481 adds two columns and a check to `managed_sandbox_route`, and a partial index of `activity` over the abuse
    // reports alone. No row is written, and no task, preserved relation, trigger, function, or DONE fence is named.
    '2481_service_public_until_turned_off',
  ];
  assert.deepEqual(all.filter((dir) => APPS_LINE.includes(dir)), APPS_LINE,
    'a migration of the Apps project line is missing');
  const dirs = all.filter((dir) => !APPS_LINE.includes(dir));
  // 0228 is no longer the newest, and each later migration below was read against the claims in
  // this file before being added to the list. Anything ADDED after it is one that has not been,
  // which is what this assertion is for.
  //
  //   0229 removed the project acceptance judgment, by a later and separate account-owner
  //        decision. It names none of the preserved relations above.
  //   0230 restored the EXECUTABLE exit-code comparison, again by account-owner decision. It
  //        matters here because it is the second CREATE OR REPLACE of the DONE writer fence, and
  //        a replacement is how one migration silently reverts another. It does not: every lane
  //        0228 wrote is carried over byte for byte, it ADDS one lane for EXECUTABLE, and it
  //        carries no DDL and no DML of any kind besides that one function body. The preserved
  //        data this file is about — the 0177 pair, the criterion labels, the task rows, the
  //        project acceptance tables — is not reachable from it.
  //   0231 landed the SOURCE snapshot: a new `project_codebase` table, fifteen `session` columns
  //        and two on `task`, two new guards of its own, and one value added to
  //        `project_blocker_kind_chk`. It is pure ADDITION — it names none of the six preserved
  //        triggers/functions above, neither of the 0177 relations, and no `project_acceptance_*`
  //        object; its only two `CREATE OR REPLACE FUNCTION`s are its own new guards, so it is not
  //        a third writer of the DONE fence.
  //   0232 landed the task criterion declaration: two nullable columns on `task`, one index and
  //        one foreign key into `project_acceptance_criterion_definition` with ON DELETE SET NULL.
  //        Pure addition, and reachable from nothing here: it names none of the six preserved
  //        triggers/functions, neither 0177 relation and no `project_acceptance_*` TRIGGER or
  //        FUNCTION; it carries no `CREATE OR REPLACE FUNCTION` at all, so it is not another
  //        writer of the DONE fence; and it writes no data, so no preserved row is touched. The
  //        `project_acceptance_criterion_definition` table it references is not modified — being
  //        pointed AT changes nothing about a criterion, which is the whole reason the referential
  //        action is SET NULL on the referencing side.
  //   0233 removed the four wiring columns from `project_acceptance_criterion_definition` —
  //        `completion_criterion`, `acceptance_command`, `acceptance_expected_exit_code` and
  //        `evidence_task_id` — with the CHECK that bound them. Read against every claim above:
  //        it is the first later migration that ALTERs a preserved relation, and the alteration is
  //        confined to that one table. It drops columns whose NAMES appear in the 0177 pair, but
  //        on the criterion, not on `task`: `task.acceptance_command`,
  //        `task.acceptance_expected_exit_code` and `task_executable_acceptance_pair` are not
  //        named by it at all, nor is any task row read or written. It carries no `DROP TYPE`, and
  //        its closing gate RAISEs unless `task_completion_criterion` still holds all three labels
  //        with `task.completion_criterion` as its one remaining user — so the enum is not merely
  //        untouched, it is asserted. It names none of the six preserved triggers/functions above,
  //        and its two `CREATE OR REPLACE FUNCTION`s are `project_acceptance_definition_normalize`
  //        and `project_completion_contract_snapshot`, so it is not a third writer of the DONE
  //        fence. Its one DML statement rewrites the three hash columns of the criterion rows it
  //        just narrowed, which is the table 0228 preserved and 0233 is deliberately changing.
  //   0234 removed `evaluation_plan_revision` and `evaluation_plan_hash` from
  //        `project_acceptance_criterion_definition` — the lane the four columns 0233 dropped used
  //        to feed — by a further account-owner decision. Read against every claim above: like
  //        0233 it ALTERs exactly one preserved relation and nothing else. It names none of the
  //        six preserved triggers/functions, neither 0177 relation, and no `task` object at all —
  //        not `task.acceptance_command`, not `task.acceptance_expected_exit_code`, not
  //        `task_executable_acceptance_pair`, not `task_completion_criterion`, and no task row is
  //        read or written. It carries no `DROP TABLE`, `DROP VIEW` or `DROP TYPE`; its one
  //        `DROP FUNCTION` is `project_acceptance_definition_evaluation_plan_hash`, which existed
  //        only to compute the column it drops. Its two `CREATE OR REPLACE FUNCTION`s are
  //        `project_acceptance_definition_normalize` and `project_completion_contract_snapshot`,
  //        so it is not a third writer of the DONE fence. It has no INSERT/UPDATE/DELETE of its
  //        own: its only write is `project_refresh_completion_contract`, which rebuilds
  //        `project_completion_contract` — a projection that postdates 0228 and is not one of the
  //        preserved relations — because that row stored an `evaluationPlanVersions` key listing
  //        the two columns this migration removes.
  //   0236 made the EXECUTABLE acceptance budget declarable: one nullable column on `task`,
  //        `acceptance_timeout_seconds`, and a CHECK over it. Read against every claim above: it
  //        ALTERs `task`, which is where the 0177 pair lives, but it only ADDS — it drops no
  //        column, no constraint, no trigger, no function and no type, and it names none of the
  //        six preserved triggers/functions, neither 0177 relation and no `project_acceptance_*`
  //        object. It cannot invalidate a preserved row: every existing row reads NULL for the new
  //        column, which the new constraint permits unconditionally, so the CHECK is satisfied
  //        without a backfill and no task row is read or written. It carries no
  //        `CREATE OR REPLACE FUNCTION` at all, so it is not another writer of the DONE fence, and
  //        it neither reads nor recomputes `task.completion_criterion` — it only mentions the
  //        label 'EXECUTABLE' inside its own CHECK.
  //   0237 dropped the column default from `task.completion_criterion`, so that a criterion has to
  //        be declared rather than supplied by the database. Read against every claim above: it is
  //        one statement, `ALTER TABLE "task" ALTER COLUMN ... DROP DEFAULT`. Like 0236 it ALTERs
  //        `task` — the table whose ROWS this file is about — and like 0236 it cannot reach one: a
  //        default is read only by an INSERT that omits the column, so dropping it changes what a
  //        FUTURE insert must say and leaves every stored value where it is. The column stays NOT
  //        NULL and keeps its type. It has no INSERT/UPDATE/DELETE, so no preserved row is read or
  //        written; it names neither 0177 relation and not `task_executable_acceptance_pair`; it
  //        carries no `ALTER TYPE` and no `DROP TYPE`, so all three `task_completion_criterion`
  //        labels survive and `task.completion_criterion` remains the type's one user; it names no
  //        `project_acceptance_*` object; and it carries no `CREATE OR REPLACE FUNCTION` and no
  //        TRIGGER at all, so it is not another writer of the DONE fence.
  //   0238 added the evidence decision door: one new table, `task_evidence_decision`, one new enum
  //        `task_evidence_decision_value`, and two indexes. Read against every claim above: it is
  //        pure addition and touches no preserved relation. It ALTERs nothing — not `task`, not
  //        `task_completion_evidence` — so the 0177 pair, `task_executable_acceptance_pair` and
  //        every stored row are out of its reach; it names no `project_acceptance_*` object and
  //        none of the six preserved triggers/functions; it carries no `CREATE OR REPLACE
  //        FUNCTION` and no TRIGGER at all, so it is not another writer of the DONE fence, and
  //        EVIDENCE_JUDGMENT remains — to that fence — a criterion with no implementation. It
  //        REFERENCES two preserved tables, `task(id, owner_id)` and 0181's bound-fact key on
  //        `task_completion_evidence`, which is why it needed no column of its own on either:
  //        being pointed AT changes nothing about a row, and neither unique constraint is created,
  //        dropped or rewritten here. It carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive untouched, and it has no INSERT/UPDATE/
  //        DELETE, so no preserved row is read or written.
  //   0239 gave the DONE writer fence a lane for EVIDENCE_JUDGMENT, so a CONFIRM decision on the
  //        current evidence revision derives DONE. Read against every claim above: it is the THIRD
  //        `CREATE OR REPLACE` of that function and therefore the third chance to revert one of
  //        the others silently — it does not, every lane 0228 and 0230 wrote is restated and one
  //        is added, and the assertion below still holds 0230 to differing from 0228 by exactly
  //        its own. It creates no table, column, index, enum, type or trigger and carries no
  //        INSERT/UPDATE/DELETE, so no preserved row is read or written and neither 0177 relation,
  //        `task_executable_acceptance_pair` nor any `project_acceptance_*` object is named. Its
  //        new lane READS two tables inside the fence body — `task_completion_evidence`, which is
  //        preserved, and 0238's `task_evidence_decision` — which is not one of the things this
  //        file forbids: reading a row drops, alters and rewrites nothing, and the unique
  //        constraints the read leans on are neither created nor changed here. It carries no
  //        `ALTER TYPE` and no `DROP TYPE`, so all three `task_completion_criterion` labels
  //        survive, and it names none of the six preserved triggers/functions above.
  //   0240 added `runner.model_catalog_refresh_at`, one nullable column recording that someone
  //        asked a machine to re-read what models its CLIs offer. Read against every claim above:
  //        it is a single `ALTER TABLE "runner" ADD COLUMN` and `runner` is not a relation this
  //        file preserves, nor is it reachable from one — it names no `task` object, neither 0177
  //        relation, `task_executable_acceptance_pair` nor any `project_acceptance_*` object. It
  //        creates no table, index, enum or trigger, drops nothing, carries no `ALTER TYPE` and no
  //        `DROP TYPE`, has no `CREATE OR REPLACE FUNCTION` at all — so it is not a fourth writer
  //        of the DONE fence — and has no INSERT/UPDATE/DELETE, so no preserved row is read or
  //        written. Every existing runner reads NULL for the new column, which is exactly "nobody
  //        has asked", so it needs no backfill.
  //   0241 gave `attachment` a third, optional scope: `task_id`, with a foreign key into `task`
  //        (ON DELETE CASCADE), an index and a CHECK making the three scopes mutually exclusive.
  //        Read against every claim above: `attachment` is not a relation this file preserves and
  //        is not reachable from one. It ALTERs only `attachment` — it names no `task` COLUMN,
  //        neither 0177 relation, not `task_executable_acceptance_pair` and no
  //        `project_acceptance_*` object. It REFERENCES `task(id)`, which changes nothing about a
  //        task row: being pointed at is not being written, and no unique constraint on `task` is
  //        created, dropped or rewritten to carry it. It creates no table, enum or trigger, drops
  //        nothing, carries no `ALTER TYPE` and no `DROP TYPE` — so all three
  //        `task_completion_criterion` labels survive — has no `CREATE OR REPLACE FUNCTION` at
  //        all, so it is not a fourth writer of the DONE fence, and has no INSERT/UPDATE/DELETE,
  //        so no preserved row is read or written. Every existing attachment reads NULL for the
  //        new column, which the new CHECK permits unconditionally, so it needs no backfill.
  //   0242 widened `project_coordinator_wake`'s event CHECK by one spelling, so a criterion whose
  //        work is finished and whose result is on nobody's default branch has a name. Read against
  //        every claim above: `project_coordinator_wake` is not a relation this file preserves and
  //        is not reachable from one. It is one `ALTER TABLE ... DROP CONSTRAINT / ADD CONSTRAINT`
  //        over that table alone — it names no `task` object, neither 0177 relation,
  //        `task_executable_acceptance_pair` nor any `project_acceptance_*` object. It creates no
  //        table, column, index, enum or trigger, drops nothing but the constraint it immediately
  //        restates, carries no `ALTER TYPE` and no `DROP TYPE` — so all three
  //        `task_completion_criterion` labels survive — has no `CREATE OR REPLACE FUNCTION` at all,
  //        so it is not a fourth writer of the DONE fence, and has no INSERT/UPDATE/DELETE, so no
  //        preserved row is read or written. The set only grows, so no stored event can be refused
  //        by it and it needs no backfill.
  //   0243 gave `project_coordinator_wake` a fourth end — DELIVERED, the fact handed to the
  //        coordinator conversation a project already has — with one nullable JSONB column
  //        (`delivery`) recording what that delivery carried. Read against every claim above: like
  //        0242 it is confined to `project_coordinator_wake`, which is not a relation this file
  //        preserves and is not reachable from one. It ADDs one column, restates two CHECKs it
  //        widens (`status`, `session_id`), adds one of its own over the new column, and replaces
  //        one unique INDEX on that same table with a partial one — it names no `task` object,
  //        neither 0177 relation, `task_executable_acceptance_pair` nor any `project_acceptance_*`
  //        object. It creates no table, enum or trigger, carries no `ALTER TYPE` and no `DROP
  //        TYPE` — so all three `task_completion_criterion` labels survive — has no `CREATE OR
  //        REPLACE FUNCTION` at all, so it is not a fourth writer of the DONE fence, and has no
  //        INSERT/UPDATE/DELETE, so no preserved row is read or written. Both CHECKs only grow and
  //        the index only narrows what it constrains, so no stored row can be refused by it and it
  //        needs no backfill; every existing wake reads NULL for the new column, which its CHECK
  //        permits unconditionally.
  //   0244 gave `session` one nullable TEXT column, `engine_phase`: what the engine is doing in a
  //        stretch where it produces nothing else, so a compaction is distinguishable from a cold
  //        start. Read against every claim above: unlike 0240-0243 it does ALTER a relation this
  //        file preserves, which is what this ledger entry is for. The alteration is confined to
  //        that one table and is pure addition — one `ALTER TABLE ... ADD COLUMN` and one
  //        `COMMENT ON COLUMN`, both DDL. It names no `task` object, neither 0177 relation,
  //        `task_executable_acceptance_pair` nor any `project_acceptance_*` object. It creates no
  //        table, index, enum or trigger, drops nothing, carries no `ALTER TYPE` and no `DROP
  //        TYPE` — so all three `task_completion_criterion` labels survive — and has no `CREATE
  //        OR REPLACE FUNCTION` at all, so it is not a fourth writer of the DONE fence. Above all
  //        it has no INSERT/UPDATE/DELETE: a preserved session row is neither read nor written by
  //        it, and gains only a column reading NULL, which is exactly "no named phase", so it
  //        needs no backfill and no stored row can be refused by it.
  //   0245 gave `CONFIRM_ACCEPTANCE_CRITERIA` — HUMAN_ONLY in the authority table since unit T6 and
  //        with no writer anywhere until now — one place to be recorded: a new table,
  //        `project_standard_set_confirmation`, holding the account owner's statement that ONE
  //        version of a project's acceptance criteria expresses its goal, plus one index. Read
  //        against every claim above: it is pure addition and `project_standard_set_confirmation`
  //        is not a relation this file preserves. It ALTERs nothing — not `task`, not `project`,
  //        not `project_acceptance_criterion_definition` — so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It REFERENCES
  //        `project(id, owner_id)`, which changes nothing about a project row: being pointed at is
  //        not being written, and that unique constraint is neither created, dropped nor rewritten
  //        here. It names no `project_acceptance_*` object and none of the six preserved
  //        triggers/functions; it creates no enum, no function and no trigger — so it is not
  //        another writer of the DONE fence — carries no `ALTER TYPE` and no `DROP TYPE`, so all
  //        three `task_completion_criterion` labels survive, and it has no INSERT/UPDATE/DELETE,
  //        so no preserved row is read or written. It is also not 0189's confirmation coming back:
  //        that relation, its two indexes and its BEFORE UPDATE guard were dropped by 0226 and are
  //        named by no statement here, and nothing reads this new row to allow or refuse anything,
  //        so the acceptance DONE gate 0229 removed is not reinstated under another name.
  //   0246 widened `project_coordinator_wake`'s event CHECK by one more spelling —
  //        `PROJECT_ACCEPTANCE_LANDED`, a project whose every task is terminal AND whose every
  //        stated criterion is satisfied with its work on the default branch — so the confirmation
  //        card has a fact of its own instead of riding a key the judgment branch spends first.
  //        Read against every claim above: it is 0242 again, statement for statement. One
  //        `ALTER TABLE "project_coordinator_wake" DROP CONSTRAINT / ADD CONSTRAINT` over a table
  //        this file does not preserve and cannot reach one from — it names no `task` object,
  //        neither 0177 relation, `task_executable_acceptance_pair` nor any `project_acceptance_*`
  //        object. Despite the event's SPELLING it touches no acceptance relation: the string
  //        appears only inside the CHECK's list of permitted values, and no criterion's `text` or
  //        `verification_method` is read, written or constrained by it. It creates no table,
  //        column, index, enum, type or trigger, drops nothing but the constraint it immediately
  //        restates, carries no `ALTER TYPE` and no `DROP TYPE` — so all three
  //        `task_completion_criterion` labels survive — has no `CREATE OR REPLACE FUNCTION` at
  //        all, so it is not another writer of the DONE fence, and has no INSERT/UPDATE/DELETE, so
  //        no preserved row is read or written. The set only grows, so no stored event can be
  //        refused by it and it needs no backfill. Nothing reads the new event to allow or refuse
  //        a status: it is delivered as a message and decides nothing.
  //   0249 added `project_criteria_decision`, one row per answered criteria proposal: the account
  //        owner's APPROVE or REJECT of an edit that was held because it does not plainly tighten
  //        the ruler, keyed by the `project_ratified_action_intent` row that asked. Read against
  //        every claim above: it is pure addition and `project_criteria_decision` is not a relation
  //        this file preserves. It ALTERs nothing — not `task`, not `project`, not
  //        `project_acceptance_criterion_definition` — so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It REFERENCES
  //        `project(id)`, `user(id)` and `project_ratified_action_intent(id)`, which changes
  //        nothing about any of those rows: being pointed at is not being written. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no enum, no function and no trigger — so it is not another writer of the DONE
  //        fence — carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive, and it has no INSERT/UPDATE/DELETE, so no
  //        preserved row is read or written. It is also not the criteria proposal channel 0217
  //        built coming back: that relation, its six indexes and its nine functions were dropped
  //        by 0223, and not one of their names appears in any statement here. Nothing reads this
  //        new row to allow or refuse a status — a decision is what moves the criteria, and
  //        `status` stays a projection of the same two inputs it was a projection of before.
  //   0250 widened 0246's CHECK by one more spelling — `CRITERIA_DECISION_PENDING`, a project
  //        holding a loosening edit to its acceptance criteria that nobody has decided yet — so
  //        the coordinator conversation can be told a proposal is waiting. Read against every
  //        claim above: it is 0246 again, statement for statement, and the same reasoning holds
  //        line for line. One `ALTER TABLE "project_coordinator_wake" DROP CONSTRAINT / ADD
  //        CONSTRAINT` over a table this file does not preserve and cannot reach one from — it
  //        names no `task` object, neither 0177 relation, `task_executable_acceptance_pair` nor
  //        any `project_acceptance_*` object. Despite the event naming criteria it touches no
  //        acceptance relation: the string appears only inside the CHECK's list of permitted
  //        values, and no criterion's `text` or `verification_method` is read, written or
  //        constrained by it — which is the whole point of the fact, since a HELD edit is one
  //        that wrote no definition. It creates no table, column, index, enum, type or trigger,
  //        drops nothing but the constraint it immediately restates, carries no `ALTER TYPE` and
  //        no `DROP TYPE` — so all three `task_completion_criterion` labels survive — has no
  //        `CREATE OR REPLACE FUNCTION` at all, so it is not another writer of the DONE fence,
  //        and has no INSERT/UPDATE/DELETE, so no preserved row is read or written. The set only
  //        grows, so no stored event can be refused by it and it needs no backfill. Nothing reads
  //        the new event to allow or refuse a status: it was only ever delivered as a message —
  //        and since 2026-09-10 nothing builds it at all — and the decision it announces is the
  //        account owner's to make through a door of its own.
  //   0251 gave project acceptance §6 — "a criterion the evidence's own session wrote does not
  //        count" — the fact it reads, which did not exist: a new table,
  //        `project_criteria_authorship`, one row per `(definition_id, revision)` saying which
  //        conversation authored that version, plus one index and a backfill of the versions
  //        standing when it ran. Read against every claim above: the new relation is not one this
  //        file preserves, and authorship deliberately did NOT go on
  //        `project_acceptance_criterion_definition` as a column — three suites assert that
  //        relation's column list literally, and this is a fact about the write rather than about
  //        the assertion. So it ALTERs nothing: not `task`, not `project`, not
  //        `project_acceptance_criterion_definition`, and the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach. No
  //        criterion's `text` or `verification_method` can move by one byte. It REFERENCES
  //        `project(id, owner_id)`, which changes nothing about a project row: being pointed at is
  //        not being written, and that unique constraint is neither created, dropped nor rewritten
  //        here. It names no `project_acceptance_*` object in any statement and none of the six
  //        preserved triggers/functions; it creates no enum, no function and no trigger — so it is
  //        not another writer of the DONE fence — and carries no `ALTER TYPE` and no `DROP TYPE`,
  //        so all three `task_completion_criterion` labels survive. Unlike 0245 it does carry one
  //        INSERT, and that INSERT is the backfill: it writes only the new table's own rows, and
  //        it READS `project_acceptance_criterion_definition` and `project` to do it — which is
  //        not one of the things this file forbids, exactly as 0239's fence body reads two
  //        preserved tables. Reading a row drops, alters and rewrites nothing. Nothing reads the
  //        new row to allow or refuse anything yet: a project's status is decided exactly as
  //        before, and the acceptance DONE gate 0229 removed is not reinstated under another name.
  //   0253 added `session.fast_mode`, one boolean saying whether a session runs in its runtime's
  //        fast lane. Read against every claim above: it is one `ALTER TABLE "session" ADD COLUMN
  //        ... NOT NULL DEFAULT false` and nothing else. It does not touch `task`, `project` or
  //        `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no table, index, enum, type, function or trigger — so it is not another writer
  //        of the DONE fence — carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive, and it has no INSERT/UPDATE/DELETE, so no
  //        preserved row is read or written. The default is a constant, so PG writes only
  //        `pg_attribute.attmissingval` and never rewrites the heap: there is no backfill here and
  //        none is owed. Nothing reads the new column to allow or refuse a status — it is read by
  //        the claim, to decide one setting a runner hands an engine.
  //   0254 added `session.run_claimed_at` and `session.engine_phase_since`, two nullable
  //        timestamps the waiting notices count from — the claim writes the first, a change of
  //        `engine_phase` writes the second. Read against every claim above: like 0253 it ALTERs
  //        `session` and nothing else — two `ALTER TABLE "session" ADD COLUMN` and two `COMMENT ON
  //        COLUMN`, all DDL. It does not touch `task`, `project` or
  //        `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no table, index, enum, type, function or trigger — so it is not another writer
  //        of the DONE fence — carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive, and it has no INSERT/UPDATE/DELETE, so no
  //        preserved row is read or written. Both columns are nullable with no default, a
  //        catalog-only change: there is no backfill, and every existing session reads NULL, which
  //        is "not measured". Nothing reads either column to allow or refuse anything; they are
  //        clocks a notice displays.
  //   0255 added `codex_rate_limit_reset_operation`, one row per confirmed Codex earned rate-limit
  //        reset, and two nullable `runner` columns every heartbeat overwrites
  //        (`heartbeat_lease_owner`, `heartbeat_draining`). Read against every claim above: neither
  //        the new relation nor `runner` is one this file preserves. It does not touch `task`,
  //        `project` or `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It REFERENCES
  //        `user(id)` and `runner(id)`, which changes nothing about either row. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions. Unlike
  //        0253 and 0254 it does create one function and one trigger —
  //        `codex_rate_limit_reset_operation_guard`, BEFORE UPDATE on its own new table, reading only
  //        that row's OLD and NEW — so it is not another writer of the DONE fence, which belongs to
  //        `task`. It carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive, and it has no INSERT/UPDATE/DELETE statement,
  //        so no preserved row is read or written. Nothing reads the new rows or columns to allow or
  //        refuse a status: they decide whether one reset credit may be consumed.
  //   0256 added `session.commit_result_message`, the runner's message for a commit that went
  //        through, kept verbatim beside `commit_error`. Read against every claim above: like 0254
  //        it ALTERs `session` and nothing else — one `ALTER TABLE "session" ADD COLUMN` and one
  //        `COMMENT ON COLUMN`, both DDL. It does not touch `task`, `project` or
  //        `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no table, index, enum, type, function or trigger — so it is not another writer
  //        of the DONE fence — carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive, and it has no INSERT/UPDATE/DELETE, so no
  //        preserved row is read or written. The column is nullable with no default, a catalog-only
  //        change: there is no backfill, and every existing session reads NULL. Nothing reads it to
  //        allow or refuse anything; it is text a client displays.
  //   0258 settled, once, the PENDING approvals 0252's reaper can never reach: rows filed before
  //        `approval.turn_id` existed that nothing is asking any more. Read against every claim
  //        above: it is one anonymous `DO` block holding one `UPDATE "approval"`, a relation this
  //        file does not preserve, which moves `status` and `message` on the rows it matches and
  //        nothing else. It does not touch `task`, `project` or
  //        `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no table, column, index, enum, type, function or trigger — a `DO` block runs
  //        and is discarded, so it is not another writer of the DONE fence — and carries no
  //        `ALTER TYPE` and no `DROP TYPE`, so all three `task_completion_criterion` labels
  //        survive. It has no INSERT and no DELETE. It READS `session`, a preserved relation, to
  //        tell whether a session is still generating, and reads `tool_call` and Prisma's
  //        `_prisma_migrations`; as with 0239's fence body and 0251's backfill, reading a row
  //        drops, alters and rewrites nothing. Nothing reads a settled row to allow or refuse a
  //        status: an approval is not a credential, and ABANDONED is not a decision.
  //   0259 created the four Watch relations — `watch`, `watch_target`, `watch_match` and
  //        `watch_delivery` — for the persistent cross-session observation contract. Read against
  //        every claim above: it is four `CREATE TABLE IF NOT EXISTS` statements and their
  //        indexes, and there is no `ALTER TABLE` in the file at all, so `task`, `project` and
  //        `project_acceptance_criterion_definition` are untouched — the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no enum, no function and no trigger — so it is not another writer of the DONE
  //        fence — and carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive. It has no INSERT, UPDATE or DELETE of any
  //        kind: the four tables are new and start empty, so unlike 0251 there is not even a
  //        backfill reading a preserved row. It REFERENCES `user`("id") and `session`("id") from
  //        two new foreign keys, which changes nothing about either — being pointed at is not
  //        being written — and it deliberately puts NO foreign key on `watch_target`'s target, so
  //        it adds no reference to `task` whatsoever. Nothing reads a Watch row to allow or refuse
  //        a status: a watch observes a task's completion, it never decides one, and contract §9.1
  //        states the separation the other way round too — a Watch may not become a dependency
  //        gate or a fifth `dependencyState`.
  //   0260 added one partial index, `watch_delivery_lease_expiry_idx` on `watch_delivery`
  //        ("lease_deadline_at") WHERE "state" = 'IN_FLIGHT', for the Watch delivery worker's
  //        lease-expiry sweep. Read against every claim above: it is a single `CREATE INDEX IF NOT
  //        EXISTS` on a table 0259 created and nothing else — no `ALTER TABLE`, so `task`, `project`
  //        and `project_acceptance_criterion_definition` are untouched, the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no table, enum, type, function or trigger — so it is not another writer of the
  //        DONE fence — carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive, and it has no INSERT, UPDATE or DELETE, so no
  //        row is read or written. Nothing reads the index to allow or refuse a status: it only
  //        makes returning an abandoned delivery lease cheap.
  //   0261 let a `watch_delivery` row carry a Watch's expiry as well as a Match, so that contract
  //        §5's turn can reach a session waiting on a watch that expired unmatched. Read against
  //        every claim above: it ALTERs `watch_delivery`, a table 0259 created and this file does not
  //        preserve, and nothing else. On that table it adds three columns (`kind` with a constant
  //        default, plus the nullable `watch_id` and `expiry_snapshot`), makes `match_id` nullable, and
  //        adds a foreign key from `watch_id` to `watch`, two CHECKs and one partial unique index. It
  //        does not touch `task`, `project` or `project_acceptance_criterion_definition`, so the 0177
  //        pair, `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions. It creates
  //        no table, enum, type, function or trigger, so it is not another writer of the DONE fence.
  //        It has no `ALTER TYPE` and no `DROP TYPE`, so all three `task_completion_criterion` labels
  //        survive. It has no INSERT, UPDATE or DELETE: the default is a catalog-only change, so
  //        existing deliveries become MATCH rows without being written. Nothing reads a delivery to
  //        allow or refuse a status: a delivery records whether a session was told, and decides
  //        nothing about the task it watched.
  //   0262 adds one relation of its own, `background_job_wake`: the wakes a runner-hosted job sends
  //        its session, kept beside the turn that delivers them. Read against every claim above: it
  //        creates that table, its unique index, a CHECK on its own `trigger` column and a foreign
  //        key from it to `session`, which constrains the new rows and leaves `session` as it was. It
  //        does not touch `task`, `project` or `project_acceptance_criterion_definition`, so the 0177
  //        pair, `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it creates
  //        no enum, type, function or trigger, and carries no `ALTER TYPE` and no `DROP TYPE`, so all
  //        three `task_completion_criterion` labels survive. It has no INSERT, no row UPDATE and no
  //        DELETE — the key's `ON DELETE CASCADE` is a referential action on the new table's rows.
  //        Nothing reads a wake to allow or refuse a status: a wake is a turn's content, not a decision.
  //   0263 let a `watch_delivery` row carry a Watch's REVOKED or UNRESOLVABLE end as well, so that a
  //        session waiting on a watch that can no longer be decided or read is told, as contract §3
  //        requires. Read against every claim above: it ALTERs `watch_delivery`, a table 0259 created
  //        and this file does not preserve, and nothing else. On that table it drops 0261's two CHECKs
  //        and adds them back under the same names, each widened by the two new kinds, and it adds no
  //        column, index or foreign key. It does not touch `task`, `project` or
  //        `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions. It creates
  //        no table, enum, type, function or trigger, so it is not another writer of the DONE fence.
  //        It has no `ALTER TYPE` and no `DROP TYPE`, so all three `task_completion_criterion` labels
  //        survive. It has no INSERT, UPDATE or DELETE: adding a CHECK back reads the `watch_delivery`
  //        rows to validate them and writes none. Nothing reads a delivery to allow or refuse a status:
  //        a delivery records whether a session was told, and decides nothing about the task it watched.
  //   0264 adds one relation of its own, `session_scheduled_wakeup`: the wakeups a session asks the
  //        control plane to hold until they are due. Read against every claim above: it creates that
  //        table, a CHECK on its own `state` column, a foreign key from it to `session`, one partial
  //        unique index and one partial index, which constrain the new rows and leave `session` as it
  //        was. It does not touch `task`, `project` or `project_acceptance_criterion_definition`, so the
  //        0177 pair, `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it creates no
  //        enum, type, function or trigger, and carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive. It has no INSERT, no row UPDATE and no DELETE —
  //        the key's `ON DELETE CASCADE` is a referential action on the new table's rows. Nothing reads a
  //        wakeup to allow or refuse a status: a wakeup says when a turn is filed, not what is decided.
  //   0265 added account pools: the `provider_pool` and `provider_pool_member` tables, a unique index
  //        on `model_provider` ("id", "owner_id") for the member's composite foreign key, and one
  //        function, `provider_dispatch_slug_guard`, fired BEFORE INSERT OR UPDATE OF "slug" by one
  //        trigger on `model_provider` and one on `provider_pool`. Read against every claim above: its
  //        only `ALTER TABLE` statements add foreign keys to the two tables it creates, so `task`,
  //        `project` and `project_acceptance_criterion_definition` are untouched — the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions. The function
  //        and triggers it does create fire only on `model_provider` and `provider_pool` and read only
  //        those two, so neither is another writer of the DONE fence. It has no `ALTER TYPE` and no
  //        `DROP TYPE`, so all three `task_completion_criterion` labels survive, and no INSERT, UPDATE
  //        or DELETE: both tables start empty. It REFERENCES `user`("id") and
  //        `model_provider`("id", "owner_id"), which writes neither. Nothing reads a pool to allow or
  //        refuse a status: a pool names credentials a session may be dispatched with, and decides
  //        nothing about any task.
  //   0268 adds two nullable columns to `session`, `pool_member_provider_id` and `pool_switch_notice`:
  //        the account-pool member a session last ran on, and the transcript line owed for a move
  //        between members. Read against every claim above: its one statement is that
  //        `ALTER TABLE "session"`, with no default, index, CHECK or foreign key, so no stored row is
  //        rewritten or constrained. It does not touch `task`, `project` or
  //        `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it creates
  //        no table, enum, type, function or trigger, and carries no `ALTER TYPE` and no `DROP TYPE`,
  //        so all three `task_completion_criterion` labels survive. It has no INSERT, UPDATE or
  //        DELETE. Nothing reads either column to allow or refuse a status: they say which credential
  //        a session runs on, and decide nothing about any task.
  //   0266 resolved, once, the `COORDINATOR_NO_PROGRESS` blockers the retired coordinator breaker
  //        left open: nothing raises that kind any more, so no condition and no code could clear
  //        one. Read against every claim above: it is one `UPDATE "project_blocker"`, a relation
  //        this file does not preserve, which writes `resolved_at`, `resolved_by` and `updated_at`
  //        on the open rows of that one kind and nothing else. It does not touch `task`, `project`
  //        or `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no table, column, index, enum, type, function or trigger — so it is not another
  //        writer of the DONE fence — and carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive. It has no INSERT and no DELETE, and reads no
  //        other relation. Nothing reads these rows to allow or refuse a status: the project list's
  //        attention read counts an open blocker, which is what they stop lighting, and the
  //        convergence measurement already left this kind out.
  //   0269 let a project blocker be resolved with a reason: it ALTERs `project_blocker`, a relation
  //        this file does not preserve, adding the nullable `resolution_note` and
  //        `resolved_by_user_id`, and it restates
  //        `project_blocker_resolution_final` (0125) with those two columns among the ones a resolved
  //        row may not change. Read against every claim above: it does not touch `task`, `project`
  //        or `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions. The one
  //        function it replaces is a `project_blocker` trigger function that reads only its own row,
  //        so it is not another writer of the DONE fence; it creates no table, enum, type or trigger,
  //        carries no `ALTER TYPE` and no `DROP TYPE`, so all three `task_completion_criterion`
  //        labels survive, and it has no INSERT, UPDATE or DELETE: both columns start NULL on every
  //        existing row. Nothing reads them to allow or refuse a status: they say why a blocker
  //        ended and who ended it.
  //   0267 adds OWNER_CONFIRMED, the fourth completion criterion: the account owner's own decision,
  //        recorded from the app, is what settles it. Read against every claim above: it carries an
  //        `ALTER TYPE "task_completion_criterion" ADD VALUE`, which adds a fourth label and can
  //        remove none, so all three labels this file keeps survive beside it; there is no
  //        `DROP TYPE`. It creates one enum of its own (`task_owner_decision_value`) and two tables
  //        of its own, `task_owner_confirmation_request` and `task_owner_decision`, each with a
  //        composite foreign key to `task`("id", "owner_id") — being pointed at is not being
  //        written, so `task` is neither altered nor written — and indexes and CHECKs on the new
  //        tables only. There is no `ALTER TABLE` at all, so `project`,
  //        `project_acceptance_criterion_definition`, the 0177 pair, `task_executable_acceptance_pair`
  //        and every stored row are out of its reach, and no criterion's `text` or
  //        `verification_method` can move by one byte. It names no `project_acceptance_*` object.
  //        It IS a writer of the DONE fence, like 0230 and 0239: its one `CREATE OR REPLACE
  //        FUNCTION` is `task_done_canonical_writer_fence`, restating every lane 0228, 0230 and 0239
  //        wrote line for line and adding one — the owner's newest `task_owner_decision` is a
  //        CONFIRM — plus the HINT that names it; it touches none of the other five preserved
  //        triggers/functions and creates no trigger. It has no INSERT, no row UPDATE and no DELETE:
  //        both tables start empty. Like 0239's lane, the new one only READS a row — the owner's
  //        decision — to admit a DONE that decision derives; nothing reads a preserved row to allow
  //        or refuse a status.
  //   0270 records a code project's integration line on `project_codebase`, a table 0231 created and
  //        this file does not preserve: four columns (`integration_ref_source`,
  //        `integration_started_at`, `merge_check_command`, `merge_check_timeout_seconds`), two CHECKs
  //        on them, and the `project_codebase_integration_lock` function and BEFORE UPDATE row trigger
  //        that refuse moving a line work has already landed on. Read against every claim above: its
  //        only `ALTER TABLE` statements are on `project_codebase`, so no column of `task`, `project`
  //        or `project_acceptance_criterion_definition` is added, dropped or changed, the 0177 pair and
  //        `task_executable_acceptance_pair` are out of its reach, and no criterion's `text` or
  //        `verification_method` can move by one byte. The trigger it creates is on `project_codebase`,
  //        not on `task`, so it is not another writer of the DONE fence and cannot change which status
  //        a write lands; the function it creates reads only the OLD and NEW of the row being written.
  //        It names no `project_acceptance_*` object and none of the six preserved triggers/functions,
  //        creates no enum or type and carries no `ALTER TYPE` or `DROP TYPE`, so all four
  //        `task_completion_criterion` labels survive. It has no INSERT, no row UPDATE and no DELETE:
  //        the columns take constant defaults, which PostgreSQL stores without rewriting the heap, and
  //        the table is empty in production anyway. Nothing it adds is read to allow or refuse a status.
  //   0271 adds `task_progress` — a Task's structured progress and its lifecycle epoch — with the
  //        `task_progress_epoch_advance` function and an AFTER UPDATE OF "status" row trigger on `task`
  //        that calls it, and the columns and CHECKs a CONTINUOUS watch needs on `watch`. Read against
  //        every claim above: its only `ALTER TABLE` statements are on `watch`, a table 0259 created and
  //        this file does not preserve, so no column of `task`, `project` or
  //        `project_acceptance_criterion_definition` is added, dropped or changed, the 0177 pair and
  //        `task_executable_acceptance_pair` are out of its reach, and no criterion's `text` or
  //        `verification_method` can move by one byte. The trigger it puts on `task` runs after a status
  //        write has landed and writes only `task_progress`, never a `task` row, so it is not another
  //        writer of the DONE fence and cannot change which status a write lands; the new table's foreign
  //        key references `task`("id"), and being pointed at is not being written. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions, creates no
  //        enum or type, and carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive. Its INSERT and UPDATE live inside that trigger
  //        function's body, which runs only on a later reopen: applying the migration reads and writes no
  //        stored row. Nothing reads progress to allow or refuse a status: it is what a reporter states,
  //        and a Watch reads it to decide when to tell somebody, never whether a task is done.
  //   0272 dropped `project_action`, the control loop's dispatch ledger, by account-owner decision:
  //        the loop that wrote it went in 6418a1e5 and DEP's last read of it in 9135ae64. Read against
  //        every claim above: it drops that table with its two triggers, their two functions and its
  //        two enums, `project_action_type` and `project_action_status`. Those are its only
  //        `DROP TYPE`s and it has no `ALTER TYPE`, so the three `task_completion_criterion` labels
  //        this file keeps survive, with 0267's fourth beside them. It ALTERs `session`, a preserved
  //        relation, by exactly one `DROP COLUMN "project_action_id"`, and
  //        `task_verification_failure` by one `DROP COLUMN "raised_by_action_id"`: no other column of
  //        either is named, no row is rewritten, and the values that go were archived before the
  //        migration was written. It narrows `project_blocker_kind_chk` by the one kind only the
  //        deleted verdict-apply retry could raise, and names neither of 0269's `project_blocker`
  //        columns nor the `project_blocker_resolution_final` function 0269 restated. It does not
  //        touch `task`, `project` or `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored task and criterion row are out of its
  //        reach, and no criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it creates
  //        no table, enum, type, function or trigger, so it is not another writer of the DONE fence.
  //        It has no INSERT, UPDATE or DELETE: putting the CHECK back reads `project_blocker` to
  //        validate it and writes nothing. Nothing it removes was still read to allow or refuse a
  //        status when it ran.
  //   0273 withdrew the provisioning lifecycle behind "create a workspace from a repo URL", by
  //        account-owner decision: two `workspace` columns — `provision_state` and
  //        `provision_error` — and the enum `workspace_provision_state` that only the first ever
  //        used. Read against every claim above: `workspace` is not a relation this file preserves
  //        and is not reachable from one. It ALTERs that one table by exactly two `DROP COLUMN`s,
  //        and names no `task` object, neither 0177 relation, `task_executable_acceptance_pair`
  //        nor any `project_acceptance_*` object. Its single `DROP TYPE` is
  //        `workspace_provision_state`, checked against the production catalog as that one
  //        column's alone; it is not `task_completion_criterion`, and there is no `ALTER TYPE`, so
  //        the three labels this file keeps survive with 0267's fourth beside them. It creates no
  //        table, column, index, enum, function or trigger, and has no `CREATE OR REPLACE
  //        FUNCTION` at all, so it is not another writer of the DONE fence. It has no INSERT,
  //        UPDATE or DELETE, so no preserved row is read or written. Nothing is lost with the
  //        columns: every workspace reads `provision_state = 'READY'` and a NULL
  //        `provision_error`, because the path that could write anything else never ran once.
  //        `workspace.repo_url` is deliberately NOT dropped beside them —
  //        `projects/project-integration-line.ts` still reads it to bootstrap a project's
  //        codebase binding — so no reader loses its input here.
  //   0274 added `session.import_source_cwd`, the pending marker behind `orbit session import`:
  //        non-null marks a session whose runner must copy a local Claude transcript into the
  //        worktree and replay it as run events before the engine spawns, and import-result's
  //        CAS clears it. Read against every claim above: it ALTERs `session`, a preserved
  //        relation, by exactly one `ADD COLUMN "import_source_cwd"` — no other column of
  //        `session` is named, no column is dropped, and the new column is NULL-able so no
  //        stored row is rewritten (an added column is metadata, not a row change). It names no
  //        `task`, `project` or `project_acceptance_criterion_definition` object, so the 0177
  //        pair, `task_executable_acceptance_pair` and every stored task and criterion row are
  //        out of its reach, and no criterion's `text` or `verification_method` can move by one
  //        byte. It creates no table, enum, type, function or trigger, carries no `ALTER TYPE`
  //        and no `DROP TYPE`, so the three `task_completion_criterion` labels survive with
  //        0267's fourth beside them, and it is not another writer of the DONE fence. It has no
  //        INSERT, UPDATE or DELETE, so no preserved row is read or written.
  //   0275 added the storage behind importing a directory's existing Claude Code history: four
  //        `runner` columns (`claude_history_status`, `_path`, `_at`, `_result`) holding the
  //        one-slot request/answer relay the new-workspace form asks through, and
  //        `session.imported_at`, durable provenance for a session that arrived as an imported
  //        transcript. Read against every claim above: it ALTERs exactly two tables, `runner` —
  //        which is not a preserved relation and is not reachable from one — and `session`, a
  //        preserved relation, by exactly one `ADD COLUMN "imported_at"`. No other column of
  //        `session` is named, no column is dropped anywhere, and every added column is NULL-able,
  //        so no stored row is rewritten (an added column is metadata, not a row change). It names
  //        no `task`, `project` or `project_acceptance_criterion_definition` object, so the 0177
  //        pair, `task_executable_acceptance_pair` and every stored task and criterion row are out
  //        of its reach, and no criterion's `text` or `verification_method` can move by one byte.
  //        It creates no table, enum, type, function or trigger, carries no `ALTER TYPE` and no
  //        `DROP TYPE`, so the three `task_completion_criterion` labels survive with 0267's fourth
  //        beside them, and it is not another writer of the DONE fence. It has no INSERT, UPDATE
  //        or DELETE, so no preserved row is read or written.
  //   0276 added `task_list.pause_epoch` and `task_list.pause_applied_epoch` — two INTEGER NOT NULL
  //        DEFAULT 0 counters that split a list's pause decision from the projection of it onto the
  //        tasks — plus one index on `task`, `task_list_id_id_idx (list_id, id)`, which is what
  //        makes the projector's keyset page a range scan instead of a sort of the whole list.
  //        Read against every claim above: it ALTERs exactly one table, `task_list`, which is not a
  //        preserved relation and is not reachable from one, by exactly two `ADD COLUMN`s. No
  //        column is dropped anywhere. Both columns carry a DEFAULT, which makes the ADD
  //        catalog-only — PostgreSQL 11+ records the default in the catalog rather than rewriting
  //        the heap — so no stored row is rewritten and no existing list needs a backfill (the
  //        projection was already the same transaction as the pause, so every list starts
  //        applied = epoch = 0). The index is a second copy of two columns `task` already has; it
  //        reads every row of `task` once to build and changes none of them, is dropped by nothing,
  //        and names no `task`, `project` or `project_acceptance_criterion_definition` COLUMN beyond
  //        `list_id` and `id`. It creates no table, enum, type, function or trigger, carries no
  //        `ALTER TYPE` and no `DROP TYPE`, so the three `task_completion_criterion` labels survive
  //        with 0267's fourth beside them, and it is not another writer of the DONE fence. It has
  //        no INSERT, UPDATE or DELETE, so no preserved row is read or written.
  //   0277 dropped `run_event_session_id_seq_idx`, the plain index the RunEvent model declared
  //        beside its `@@unique([sessionId, seq])` on the same two columns in the same order: one
  //        `DROP INDEX`, nothing else. Read against every claim above: an index holds no data of
  //        its own, so no row of `run_event` — a preserved relation, and the one this file names
  //        by that name — is read, rewritten or lost; what is removed is a derived structure over
  //        columns that stay exactly as they are, and the unique index
  //        `run_event_session_id_seq_key` (the ingest path's `ON CONFLICT` arbiter) is untouched,
  //        so `session_id, seq` remains unique. It names no `task`, `project` or
  //        `project_acceptance_criterion_definition` object, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored task and criterion row are out of
  //        its reach, and no criterion's `text` or `verification_method` can move by one byte. It
  //        creates no table, column, enum, type, function or trigger, carries no `ALTER TYPE`,
  //        `DROP TYPE`, `INSERT`, `UPDATE` or `DELETE`, and has no `CREATE OR REPLACE FUNCTION`
  //        at all, so it is not another writer of the DONE fence. The production catalog was read
  //        before the drop: the index had never been scanned (`idx_scan = 0`) while its unique
  //        twin carried 13.7M.
  //   0278 added `project_open_item` and `project_open_item_delivery` — the exception items of the
  //        integration-line contract, and where each was queued — plus one constant-default column on
  //        `project`, `exception_escalation_seconds`. Read against every claim above: the two tables
  //        are its own, and the only preserved relations it names are `project` and `task`, which it
  //        reaches by ADDing that one column and by pointing two foreign keys at unique keys they
  //        already had. No column of either is dropped or rewritten, and a referential action is not
  //        a write. It carries no DML of any kind — no `INSERT INTO`, no `UPDATE ... SET`, no
  //        `DELETE FROM` — so no stored task, criterion or acceptance row can move by one byte, and
  //        the 0177 pair and the `task_completion_criterion` labels are out of its reach (it creates
  //        no type and alters none). Its one function and trigger, `project_open_item_terminal_guard`,
  //        is BEFORE UPDATE on its own new table and refuses rewrites of a resolved item: it writes
  //        nothing, names none of the six preserved triggers or functions, and is not a second writer
  //        of the DONE fence. Nothing it creates uses the `project_acceptance_` prefix or the word
  //        `judgment`.
  //   0279 added `project_criteria_decision.diff_snapshot`, the diff an answered criteria proposal
  //        was decided against, written in the same INSERT as the answer because an APPROVE
  //        overwrites the definitions it was taken from and nothing else keeps their words. Read
  //        against every claim above: it ALTERs exactly one table, `project_criteria_decision`,
  //        which is not a preserved relation and is not reachable from one, by exactly one
  //        `ADD COLUMN` — nullable, with no default, so the ADD is catalog-only and no stored row
  //        is rewritten. No column is dropped anywhere. The only other statement is a
  //        `COMMENT ON COLUMN` on that same new column, which is catalog prose and touches no row.
  //        It names no `task`, `project` or `project_acceptance_criterion_definition` object, so
  //        the 0177 pair, `task_executable_acceptance_pair` and every stored task and criterion row
  //        are out of its reach, and no criterion's `text` or `verification_method` can move by one
  //        byte — this column RECORDS what those said and is written by nobody who could change
  //        them. It creates no table, enum, type, function or trigger, carries no `ALTER TYPE` and
  //        no `DROP TYPE`, so the three `task_completion_criterion` labels survive with 0267's
  //        fourth beside them, and it is not another writer of the DONE fence. It has no INSERT,
  //        UPDATE or DELETE, so no preserved row is read or written, and no backfill is attempted:
  //        a decision recorded before this migration has no snapshot and never will.
  //   0280 added `task_list.task_count` and the three `task_list_task_count_sync` triggers that
  //        maintain it, so that `GET /task-lists` stops recounting the whole `task` table on every
  //        poll. Read against every claim above: it is the first later migration whose triggers sit
  //        ON `task`, so what they WRITE is the question — and all three write one column of
  //        `task_list` and nothing else; `task` is only read, through the INSERT/DELETE/UPDATE
  //        transition tables of the statement that fired them. No column of `task` is added,
  //        dropped or rewritten, so `task.acceptance_command`, `task.acceptance_expected_exit_code`
  //        and every stored task row survive untouched, and `task_executable_acceptance_pair` is
  //        not named. Its one DML statement is the backfill, which UPDATEs `task_list` — not a
  //        preserved relation, and not reachable from one — from a `count(*)` of `task`. It creates
  //        no type and carries no `ALTER TYPE`/`DROP TYPE`, so the `task_completion_criterion`
  //        labels stand with 0267's fourth. Its one `CREATE FUNCTION` is `task_list_task_count_sync`
  //        — a new name, created rather than replaced — so it is not another writer of the DONE
  //        fence, and it drops no trigger or function at all. Nothing it creates uses the
  //        `project_acceptance_` prefix or the word `judgment`.
  //   0281 added `project_integration_job` — one row per attempt the platform makes to put a branch
  //        onto a project's integration line — plus the foreign key 0278 left waiting on
  //        `project_open_item.integration_job_id`. Read against every claim above: the table is its
  //        own, and the only preserved relations it names are `project`, `project_codebase`, `task`
  //        and `session`, each reached by a foreign key pointed at a unique key they already had. A
  //        referential action is not a write, and the two it declares on preserved rows are
  //        `SET NULL` on its OWN columns (`task_id`, `session_id`), never on theirs. It carries no
  //        DML of any kind — no `INSERT INTO`, no `UPDATE ... SET`, no `DELETE FROM` — so no stored
  //        task, criterion or acceptance row moves by one byte, and it creates no type and alters
  //        none, so the 0177 pair and the `task_completion_criterion` labels are out of its reach.
  //        Its one function and trigger, `project_integration_job_terminal_guard`, is BEFORE UPDATE
  //        on its own new table and refuses rewrites of a finished job: it writes nothing, names none
  //        of the six preserved triggers or functions, and is not a second writer of the DONE fence.
  //        Nothing it creates uses the `project_acceptance_` prefix or the word `judgment`.
  //   0282 added `project_task_status_count` and the three `project_task_status_count_sync` triggers
  //        that maintain it, so that `GET /projects/:id` stops recounting one project's rows — the
  //        same shape as 0280, on the statement beside it. Read against every claim above: it is
  //        the second later migration whose triggers sit ON `task`, and like 0280's they write
  //        nothing on `task` — all three write rows of a table 0282 creates, and `task` is only
  //        READ, through the INSERT/DELETE/UPDATE transition tables of the statement that fired
  //        them. No column of `task` is added, dropped or rewritten, so `task.acceptance_command`,
  //        `task.acceptance_expected_exit_code` and every stored task row survive untouched, and
  //        `task_executable_acceptance_pair` is not named. Its DML is the backfill plus the
  //        trigger bodies: the backfill INSERTs into its own new table from a `count(*)` of `task`,
  //        and never UPDATEs or DELETEs a preserved relation. It creates no type and carries no
  //        `ALTER TYPE`/`DROP TYPE`, so the `task_completion_criterion` labels stand with 0267's
  //        fourth. Its one `CREATE FUNCTION` is `project_task_status_count_sync` — a new name,
  //        created rather than replaced — so it is not another writer of the DONE fence, and it
  //        drops no trigger or function at all. Nothing it creates uses the `project_acceptance_`
  //        prefix or the word `judgment`.
  //   0283 added `task_project_assignee_idx`, a partial btree on `(project_id, assignee_id)`, so
  //        that `busiestAssignee` stops scanning the whole Task heap to count one project's rows.
  //        Read against every claim above: its whole text is one `CREATE INDEX ... IF NOT EXISTS`,
  //        so it carries no DML of any kind — no `INSERT INTO`, no `UPDATE ... SET`, no `DELETE
  //        FROM`, no `TRUNCATE` — and no stored task, criterion or acceptance row moves by one byte.
  //        It does not drop or alter `task` or any other preserved relation (an index is a new
  //        relation of its own beside the table, not a rewrite of it), adds and drops no column, and
  //        creates no type and carries no `ALTER TYPE`/`DROP TYPE`, so `task.acceptance_command`,
  //        `task.acceptance_expected_exit_code`, `task_executable_acceptance_pair` and the
  //        `task_completion_criterion` labels are all out of its reach. It creates no function and
  //        no trigger and drops none, so it names none of the six preserved triggers or functions
  //        and is not a second writer of the DONE fence. Nothing it creates uses the
  //        `project_acceptance_` prefix or the word `judgment`.
  //   0284 added `project_fuse_episode` and `project_fuse_held_action` — a coordinator's spend fuse
  //        having blown, and what it held while it had — and gave `project_open_item.fuse_episode_id`
  //        the foreign key 0278 said would come with them. Read against every claim above: the two
  //        tables are its own, and the only preserved relation it touches is `project_open_item`,
  //        which it reaches by ADDing a constraint to a column that already exists and is NULL in
  //        every row ever written. It drops and retypes nothing, carries no DML of any kind, and
  //        creates no type — so no stored task, criterion or acceptance row can move by one byte, and
  //        the 0177 pair and the `task_completion_criterion` labels are out of its reach. Its one
  //        function and trigger, `project_fuse_episode_resumed_guard`, is BEFORE UPDATE on its own
  //        new table and refuses rewrites of a resumed episode: it writes nothing, names none of the
  //        six preserved triggers or functions, and is not a second writer of the DONE fence. Nothing
  //        it creates uses the `project_acceptance_` prefix or the word `judgment`.
  //   0285 rewrote one function body and nothing else: `task_dependency_tail_id`, which resolves a
  //        prerequisite through its supersession chain, now reads the head row once instead of
  //        twice and is labelled PARALLEL SAFE. It matters here because a CREATE OR REPLACE is how
  //        one migration silently reverts another, so: it is NOT a writer of the DONE fence or of
  //        any of the six preserved triggers/functions above — the only name it replaces is its
  //        own, which 0212 created and 0226 last rewrote. It carries no DDL besides that body, no
  //        DML of any kind, no DROP and no ALTER, so neither 0177 relation, no
  //        `task_completion_criterion` label, no task row and no `project_acceptance_*` object can
  //        move by one byte. Its return value is unchanged for every input, checked over all
  //        111,752 task ids, all 110,866 edge heads and 200 ids belonging to no task.
  //   0286 added `project_promotion` — one candidate for merging a project's finished work into its
  //        upstream, with what the owner confirmed and what it became — and gave
  //        `project_integration_job.promotion_id` and `project_open_item.promotion_id` the foreign
  //        keys 0281 and 0278 said would come with it. Read against every claim above: the table is
  //        its own, and the only preserved relations it touches are those two, each reached by ADDing
  //        a constraint to a column that already exists and is NULL in every row ever written. It
  //        drops and retypes nothing, carries no DML of any kind, and creates no type — so no stored
  //        task, criterion or acceptance row can move by one byte, and the 0177 pair and the
  //        `task_completion_criterion` labels are out of its reach. Its one function and trigger,
  //        `project_promotion_terminal_guard`, is BEFORE UPDATE on its own new table and refuses
  //        rewrites of a merged, declined, cancelled or superseded candidate: it writes nothing,
  //        names none of the six preserved triggers or functions, and is not a second writer of the
  //        DONE fence. Nothing it creates uses the `project_acceptance_` prefix or the word
  //        `judgment`.
  //   0287 added `task_list.task_done_count` and rewrote `task_list_task_count_sync` to maintain it
  //        in the same statement, so that `GET /task-lists` stops asking `task` for a second grouped
  //        count on every poll. Read against every claim above: it installs NO new trigger — the
  //        three that fire are 0280's, unchanged in name, table and event — and they write nothing
  //        on `task`; the one thing 0287 adds to what they write is a second column of `task_list`,
  //        which is not a preserved relation and not reachable from one. `task` is only READ,
  //        through the INSERT/DELETE/UPDATE transition tables of the statement that fired them. No
  //        column of `task` is added, dropped or rewritten, so `task.acceptance_command`,
  //        `task.acceptance_expected_exit_code` and every stored task row survive untouched, and
  //        `task_executable_acceptance_pair` is not named. Its DML is the backfill, which UPDATEs
  //        `task_list` from a `count(*)` of `task` filtered on `status = 'DONE'`, plus the bodies it
  //        installs: no INSERT INTO, UPDATE or DELETE on a preserved relation, and the `task` rows
  //        it counts are not rewritten by being counted. It creates no type and carries no
  //        `ALTER TYPE`/`DROP TYPE`, so the `task_completion_criterion` labels stand with 0267's
  //        fourth — it adds no label and the fence keeps its four lanes. Its `CREATE OR REPLACE
  //        FUNCTION` is the one statement here that could revert a later migration, so, on the
  //        question the 0285 paragraph states: the name it replaces is `task_list_task_count_sync`,
  //        which 0280 created and nothing else has ever rewritten, so no later body is reverted. It
  //        is not another writer of the DONE fence — it never assigns `task.status`, it only counts
  //        rows that already have it — and it names none of the six preserved triggers or functions
  //        and drops no trigger or function at all. Nothing it creates uses the `project_acceptance_`
  //        prefix or the word `judgment`.
  //   0288 added `session.running_bg_jobs`, the subset of `running_bg_shells` that is a
  //        runner-hosted job with an end (a `bg_run` of kind `job` or `watch`, never a `service`,
  //        which is a dev server or watcher the workspace deliberately left up). Read against every
  //        claim above: like 0253 and 0254 it is one `ALTER TABLE "session" ADD COLUMN ... NOT NULL
  //        DEFAULT ARRAY[]::text[]` and nothing else. It does not touch `task`, `project` or
  //        `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no table, index, enum, type, function or trigger — so it is not another writer
  //        of the DONE fence — carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive, and it has no INSERT/UPDATE/DELETE, so no
  //        preserved row is read or written. The default is a constant, so PG writes only
  //        `pg_attribute.attmissingval` and never rewrites the heap: there is no backfill here and
  //        none is owed. Nothing reads the new column to allow or refuse a status — the event
  //        ingestion transaction maintains it and the session payload counts it.
  //   0289 added `session.running_bg_job_activity`: for each job in `running_bg_jobs`, the instant
  //        its output last moved, so that a `bg_run` whose process is up but has produced nothing
  //        for ten minutes stops counting as work in flight while staying in `running_bg_shells`
  //        (it is still a process; it is just no longer moving). Read against every claim above:
  //        like 0288 and 0253/0254 it is one `ALTER TABLE "session" ADD COLUMN ... NOT NULL DEFAULT
  //        '{}'::jsonb` and nothing else. It does not touch `task`, `project` or
  //        `project_acceptance_criterion_definition`, so the 0177 pair,
  //        `task_executable_acceptance_pair` and every stored row are out of its reach, and no
  //        criterion's `text` or `verification_method` can move by one byte. It names no
  //        `project_acceptance_*` object and none of the six preserved triggers/functions; it
  //        creates no table, index, enum, type, function or trigger — so it is not another writer
  //        of the DONE fence — carries no `ALTER TYPE` and no `DROP TYPE`, so all three
  //        `task_completion_criterion` labels survive, and it has no INSERT/UPDATE/DELETE, so no
  //        preserved row is read or written. The default is a constant, so PG writes only
  //        `pg_attribute.attmissingval` and never rewrites the heap: there is no backfill here and
  //        none is owed. Nothing reads the new column to allow or refuse a status — the event
  //        ingestion transaction maintains it, and the session payload and the counts endpoint
  //        decide freshness against it when they read.
  //   0290 dropped `project_dispatch_authority_fanout` — the 0122 AFTER trigger on `project` that
  //        rewrote `dispatch_authority` on every task of a project whose Automatic switch had
  //        just flipped, in the caller's transaction. Read against every claim above: it is two
  //        `DROP`s, one trigger and one function, and it carries no DML at all — so no task row is
  //        read, locked or written by it, and the 0177 pair, `task_executable_acceptance_pair`,
  //        `task.completion_criterion`'s labels and every `project_acceptance_*` object are out of
  //        its reach. It names none of the six preserved triggers/functions and creates no function,
  //        so it is not another writer of the DONE fence. The column itself — `task.dispatch_authority`
  //        — is deliberately NOT dropped (that would discard 109,875 stored values and needs the
  //        account owner, as 0272 did); so are `task_dispatch_authority_derive` and the
  //        `task_dispatch_authority` enum, which keep stamping a task at birth. What the migration
  //        does carry is a closing gate: it RAISEs if any function in `public` other than the derive
  //        trigger still names the column, so the premise "nothing reads it" is enforced on the
  //        deployment rather than asserted here.
  //   0292 dropped `project.automation_policy` and `task_scope_revision.automation_policy`, the
  //        enum `project_automation_policy`, the check `task_scope_revision_policy_chk`, and
  //        rewrote the two objects that still read the column. Read against every claim above: it
  //        is the first later migration that ALTERs a preserved relation — `project` — so that has
  //        to be answered rather than waved at. It drops exactly one column from it, and that
  //        column is neither of the 0177 pair, nor `task_executable_acceptance_pair`, nor any
  //        `task_completion_criterion` label: no task row is read, locked or written, and `task`
  //        is not named by any statement here at all. The TYPE it drops is
  //        `project_automation_policy`, which is not the criterion enum — all of that type's labels
  //        and both of `task_completion_criterion`'s surviving lanes stand. It names none of the
  //        six preserved triggers/functions and none of the `project_acceptance_*` objects; its two
  //        `CREATE OR REPLACE FUNCTION`s are `project_completion_contract_snapshot` and
  //        `task_scope_revision_authority_guard`, neither of which any later migration has
  //        rewritten, so no later body is reverted. It DOES carry DML, which the 0291 paragraph
  //        could say it had none of: one `SELECT project_refresh_completion_contract(...)` over
  //        every row of `project_completion_contract`. That table is not preserved, and the write
  //        lands only on it — the function takes `project FOR NO KEY UPDATE` and reads its columns,
  //        so a preserved `project` row is locked but not written. The three
  //        `project_acceptance_*` tables are out of its reach entirely.
  //   0293 drops the NOT NULL from `project_promotion.source_sha`, so a candidate may be recorded
  //        before the platform has read the repository it is about — a MAIN-line project offers a
  //        task branch, and where that branch points is a fact only the runner that fetches it has
  //        (contract §3.4 M-F2, 0286's column widened rather than replaced). Read against every
  //        claim above: it is one `ALTER TABLE ... ALTER COLUMN ... DROP NOT NULL` on a table this
  //        migration's own predecessor created, and it is the ONLY statement it carries. No column
  //        is added, dropped, retyped or backfilled; `task`, `project` and
  //        `project_acceptance_criterion_definition` are not named by any statement here, so the
  //        0177 pair, `task_executable_acceptance_pair`, every `task_completion_criterion` label
  //        and every stored row are out of its reach — nothing is read, locked or written. It
  //        creates no type, function, trigger or index and drops none, so it is not another writer
  //        of the DONE fence, it names none of the six preserved triggers/functions and none of the
  //        `project_acceptance_*` objects, and it reverts no later body — 0286's
  //        `project_promotion_terminal_guard` standing exactly as it was, still refusing a rewrite
  //        of a candidate that reached a terminal state. Dropping NOT NULL widens what the table
  //        accepts and cannot make an existing value disagree with the column's type.
  //   0294 added `project_promotion.upstream_moved_by`, how far the upstream had moved when a
  //        confirmed promotion's landing found it had, as the runner counted it (contract §3.3
  //        M-T7, read back as §3.6's `recheck`). Read against every claim above: it ALTERs exactly
  //        one table, `project_promotion`, which 0286 created for the merge-into-main state machine
  //        and which is neither a preserved relation nor reachable from one, by exactly one
  //        `ADD COLUMN` — nullable, with no default, so the ADD is catalog-only and no stored row
  //        is rewritten. No column is dropped anywhere. The only other statement is a
  //        `COMMENT ON COLUMN` on that same new column, which is catalog prose and touches no row.
  //        It names no `task`, `project` or `project_acceptance_criterion_definition` object, so
  //        the 0177 pair, `task_executable_acceptance_pair` and every stored task and criterion row
  //        are out of its reach, and it creates no table, enum, type, function or trigger — the six
  //        preserved objects and `project_promotion_terminal_guard`, already standing from 0286,
  //        are untouched. It carries no INSERT, UPDATE or DELETE, so no preserved row is read,
  //        locked or backfilled, and it is not another writer of the DONE fence.
  assert.deepEqual(dirs.slice(dirs.indexOf(REMOVAL_DIR)),
    [REMOVAL_DIR, '0229_project_acceptance_judgment_removal',
      '0230_executable_exit_code_judgment', '0231_project_codebase_session_source',
      '0232_task_criterion_declaration',
      '0233_project_acceptance_criterion_wiring_removal',
      '0234_project_acceptance_evaluation_plan_lane_removal',
      '0236_executable_acceptance_budget',
      '0237_task_completion_criterion_explicit_declaration',
      '0238_task_evidence_decision',
      '0239_evidence_judgment_confirm_lane',
      '0240_runner_model_catalog_refresh_request',
      '0241_task_attachments',
      '0242_criterion_unlanded_wake',
      '0243_coordinator_wake_delivered',
      '0244_session_engine_phase',
      '0245_project_standard_set_confirmation',
      '0246_project_acceptance_landed_wake',
      '0249_project_criteria_decision',
      '0250_criteria_decision_pending_wake',
      '0251_project_criteria_authorship',
      '0252_approval_opening_turn',
      '0253_session_fast_mode',
      '0254_session_wait_anchors',
      '0255_codex_rate_limit_reset_operation',
      '0256_session_commit_result_message',
      '0258_approval_pre_opening_turn_abandoned',
      '0259_watch_persistence',
      '0260_watch_delivery_lease_expiry_idx',
      '0261_watch_expiry_delivery',
      '0262_background_job_wake',
      '0263_watch_revoked_unresolvable_delivery',
      '0264_session_scheduled_wakeup',
      '0265_provider_pool',
      '0266_coordinator_no_progress_retirement',
      '0267_task_owner_confirmation',
      '0268_session_pool_member',
      '0269_project_blocker_resolution_note',
      '0270_project_integration_line',
      '0271_watch_progress_continuous',
      '0272_drop_project_action',
      '0273_drop_workspace_clone_provisioning',
      '0274_session_import_source',
      '0275_claude_history_import',
      '0276_task_list_pause_epoch',
      '0277_drop_run_event_duplicate_index',
      '0278_project_open_item',
      '0279_criteria_decision_diff_snapshot',
      '0280_task_list_task_count',
      '0281_project_integration_job',
      '0282_project_task_status_count',
      '0283_task_project_assignee_idx',
      '0284_project_fuse_pause',
      '0285_task_dependency_tail_id_single_read',
      '0286_project_promotion',
      '0287_task_list_done_count',
      '0288_session_running_bg_jobs',
      '0289_session_running_bg_job_activity',
      '0290_retire_dispatch_authority_fanout',
      // `approval.background_job_id`: one nullable column, no function, no trigger, and nothing it
      // touches is one of the six preserved objects — the row it lives on was never in the
      // judgment tables this file guards.
      '0291_approval_background_job',
      // `project.automation_policy` and `task_scope_revision.automation_policy`, the enum
      // `project_automation_policy`, and the check `task_scope_revision_policy_chk` all go; the
      // two live readers are rewritten (`project_completion_contract_snapshot` loses one key from
      // each of risk_material and risk_boundary; `task_scope_revision_authority_guard` loses the
      // arm that let `policy = 'AUTO'` widen a COORDINATOR to a scope revision). The first of
      // those moves two stored digests, so the migration recomputes every completion contract at
      // the end with reason AUTOMATION_POLICY_REMOVED — the one statement in it that writes
      // anything, and it writes only `project_completion_contract`. `zz_project_completion_
      // contract_project` is rebuilt without the column in its `UPDATE OF` list, which it has to
      // be: PostgreSQL refuses the `DROP COLUMN` with 2BP01 while that list still names it.
      '0292_drop_project_automation_policy',
      // `project_promotion.source_sha` loses NOT NULL and nothing else moves: no column is added,
      // dropped or retyped, no relation this file preserves is named, there is no trigger and no
      // function, and the migration carries no DML.
      '0293_project_promotion_source_sha_nullable',
      // `project_promotion.upstream_moved_by`: one nullable column, no function, no trigger, and
      // `project_promotion` was never in the judgment tables this file guards — 0286 created it.
      '0294_project_promotion_upstream_moved_by',
      // `task_owner_confirmation_claim`, one new table, plus one nullable column on
      // `task_owner_confirmation_request` (`claim_id`) with its composite foreign key and its
      // unique index, three indexes and two `COMMENT ON`s. Read against every claim above: it is
      // pure ADDITION and purely catalog-shaped — `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF
      // NOT EXISTS`, one `DO` block that adds a constraint through an `EXCEPTION WHEN
      // duplicate_object` guard, four `CREATE … INDEX IF NOT EXISTS` — and it carries no
      // `CREATE OR REPLACE FUNCTION` at all, so it is not another writer of the DONE fence. It
      // names none of the six preserved triggers/functions, neither 0177 relation and no
      // `project_acceptance_*` object, and it adds, drops or retypes no column of `task`: the only
      // place `task` appears is the composite foreign key from the new table's own columns, which
      // references rows rather than changing them. It has no INSERT, UPDATE or DELETE, so no
      // preserved row is read, locked or backfilled — the new table is empty and nothing in it is
      // derived from what this file guards. `task_owner_confirmation_request`, the table it
      // ALTERs, was created by 0267 and is not one of the preserved relations.
      '0295_task_owner_confirmation_claim',
      // `runner.login_account` and `runner.login_account_name`: two nullable TEXT columns, no
      // default, on `runner`, the machine row the sign-in relay's state already lives on. Read
      // against every claim above: two `ADD COLUMN` statements and nothing else — no function,
      // trigger, type, index or constraint is created or dropped, so it is not another writer of
      // the DONE fence and names none of the six preserved objects; `runner` is not a preserved
      // relation, and no `task`, `project` or `project_acceptance_*` object is named, so the 0177
      // pair and every stored task and criterion row are out of its reach. No INSERT, UPDATE or
      // DELETE: no stored row is read, locked, backfilled or rewritten.
      '0296_runner_login_account',
      // `workspace.codex_account`: one nullable TEXT column, no default, on `workspace`, the row
      // the workspace's other dispatch settings (`env`, `work_dir`) already live on. Read against
      // every claim above: one `ADD COLUMN` statement and nothing else — no function, trigger,
      // type, index or constraint is created or dropped, so it is not another writer of the DONE
      // fence and names none of the six preserved objects; `workspace` is not a preserved
      // relation, and no `task`, `session`, `project` or `project_acceptance_*` object is named,
      // so the 0177 pair and every stored task and criterion row are out of its reach. No INSERT,
      // UPDATE or DELETE: no stored row is read, locked, backfilled or rewritten.
      '0297_workspace_codex_account',
      // `task.dispatch_refusal` and one more accepted spelling of `project_coordinator_wake.event`.
      // Read against every claim above: one nullable JSONB column added to `task` with no default,
      // no NOT NULL and no constraint — so, like 0236, it ALTERs the table the 0177 pair lives on
      // and reaches no stored row: every existing task reads NULL, nothing is backfilled, and
      // `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named. The other
      // statement restates `project_coordinator_wake_event_chk` in full, as 0250 did, with
      // TASK_DISPATCH_REFUSED added and every retired spelling kept. No function, trigger, type or
      // index is created or dropped — no `CREATE OR REPLACE FUNCTION`, so it is not another writer
      // of the DONE fence and names none of the six preserved objects — and it has no INSERT,
      // UPDATE or DELETE.
      '0298_task_dispatch_refusal',
      // 0250 again, statement for statement: `project_coordinator_wake`'s event CHECK, as 0298 left
      // it, restated with one more spelling — `DEPENDENT_READY`, a task a landing made startable
      // that will not start by itself. Read against every claim above: one `ALTER TABLE
      // "project_coordinator_wake" DROP CONSTRAINT / ADD CONSTRAINT` over a table this file does not
      // preserve and cannot reach one from; the event names a task but the string appears only
      // inside the CHECK's list of permitted values, so no `task` row, neither 0177 relation,
      // `task_executable_acceptance_pair` and no `project_acceptance_*` object is read, written or
      // constrained. It creates no table, column, index, enum, type, function or trigger — so it is
      // not another writer of the DONE fence and names none of the six preserved objects — carries
      // no `ALTER TYPE` and no `DROP TYPE`, and has no INSERT, UPDATE or DELETE. The set only grows,
      // so no stored event is refused by it and it needs no backfill.
      '0299_dependent_ready_wake',
      // 0281's state CHECK again, statement for statement, with one more spelling —
      // `NOTHING_TO_LAND`, the line answering that the branch it was handed carried nothing of the
      // task's own (contract §2.4 J-S3). Read against every claim above: one `ALTER TABLE
      // "project_integration_job" DROP CONSTRAINT / ADD CONSTRAINT` over a table this file does not
      // preserve and cannot reach one from; the state names a task in its own column, but the string
      // appears only inside the CHECK's list of permitted values, so no `task` row, neither 0177
      // relation, `task_executable_acceptance_pair` and no `project_acceptance_*` object is read,
      // written or constrained. It creates no table, column, index, enum, type, function or trigger
      // — so it is not another writer of the DONE fence and names none of the six preserved objects
      // — carries no `ALTER TYPE` and no `DROP TYPE`, and has no INSERT, UPDATE or DELETE. The set
      // only grows, so no stored state is refused by it and it needs no backfill.
      '0300_integration_job_nothing_to_land',
      // `project_promotion.confirmed_automatically` and `project_integration_job.
      // confirmed_automatically`: two BOOLEAN NOT NULL DEFAULT false columns (a constant default,
      // so catalog-only — no row is rewritten), `project_promotion_confirmed_by_chk` dropped and
      // re-added with one more OR arm, two new CHECKs, two `COMMENT ON`s. Read against every claim
      // above: no function, trigger, type or index is created, replaced or dropped, so it is not
      // another writer of the DONE fence and names none of the six preserved objects; both tables
      // it ALTERs were created by 0281 and 0286 and neither is a preserved relation, and no `task`,
      // `session`, `project`, `session_merge_receipt` or `project_acceptance_*` object is named, so
      // the 0177 pair and every stored task and criterion row are out of its reach. No INSERT,
      // UPDATE or DELETE: no stored row is read beyond the scans that validate the CHECKs, and
      // none is locked for longer, backfilled or rewritten.
      '0301_project_promotion_automatic_merge',
      // `runner.codex_account_remove_account`, `_status`, `_message` and `_at`: four nullable
      // columns (one TEXT pair, one TEXT, one TIMESTAMP(3)) with no default and no NOT NULL, added
      // to the removal relay — the request that takes a Codex account slot away from a machine,
      // beside the sign-in relay's own columns (0296). Read against every claim above: four
      // `ADD COLUMN`s and nothing else — no function, trigger, type, index or constraint is created
      // or dropped, so it is not another writer of the DONE fence and names none of the six
      // preserved objects; `runner` is not a preserved relation, and no `task`, `session`,
      // `project` or `project_acceptance_*` object is named, so the 0177 pair and every stored task
      // and criterion row are out of its reach. No INSERT, UPDATE or DELETE: no stored row is read,
      // locked, backfilled or rewritten.
      '0302_runner_codex_account_remove',
      // The second accepted spelling of `project_coordinator_wake.event`, and the producer of the
      // fact about it. Read against every claim above: one statement, `ALTER TABLE
      // project_coordinator_wake DROP CONSTRAINT … ADD CONSTRAINT … CHECK`, so — like 0250, 0298 and
      // 0299 — it names a table none of the six preserved triggers and functions lives on and
      // reaches no stored row: an event this CHECK did not previously accept has never been written,
      // so nothing is backfilled and nothing already stored can be refused. No function, trigger,
      // type, index or enum is created, altered or dropped — no `CREATE OR REPLACE FUNCTION`, so it
      // is not another writer of the DONE fence and names none of the six preserved objects — and it
      // has no INSERT, UPDATE or DELETE. The `project_acceptance_*` tables are not named, and
      // neither is the 0177 pair.
      '0303_project_settled_unmerged',
      // `task.priority`: one INTEGER NOT NULL DEFAULT 0 column (a constant default, so catalog-only —
      // no row is rewritten) and one partial index over it, `task_list_priority_idx` on
      // (list_id, priority) WHERE priority > 0 AND status = 'OPEN' — `ADD COLUMN IF NOT EXISTS` and
      // `CREATE INDEX IF NOT EXISTS`, so a deployment may run both by hand first. Read against every
      // claim above: like 0236 and 0298 it ALTERs the table the 0177 pair lives on and reaches no
      // stored row — every existing task reads 0, nothing is backfilled, and
      // `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named. The index
      // holds no data of its own and its build reads rows without changing any. No function,
      // trigger, type or constraint is created, altered or dropped — no `CREATE OR REPLACE
      // FUNCTION`, so it is not another writer of the DONE fence and names none of the six
      // preserved objects — and it has no INSERT, UPDATE or DELETE. No `project_acceptance_*`
      // object is named.
      '0304_task_priority',
      // `task_creator_session_idx`: one btree index on `task.creator_session_id`, a column that
      // already existed. Read against every claim above: one `CREATE INDEX IF NOT EXISTS` and
      // nothing else — no function, trigger, type, column or constraint is created, altered or
      // dropped, so it is not another writer of the DONE fence and names none of the six preserved
      // objects. `task` is named only as the table the index is built on: no column of it is
      // added, dropped or retyped, `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named, and no
      // `project_acceptance_*` object is. No INSERT, UPDATE or DELETE: the build reads every task
      // row once and writes none.
      '0305_task_creator_session_idx',
      // `share_link`: one new table (a public link = one root + its layers), four CHECKs, four
      // foreign keys, five indexes and one backfill. Read against every claim above: no function,
      // trigger, type or enum is created, replaced or dropped — no `CREATE OR REPLACE FUNCTION` —
      // so it is not another writer of the DONE fence and names none of the six preserved objects;
      // its `DO` blocks only wrap `ALTER TABLE "share_link" ADD CONSTRAINT` in a duplicate guard,
      // and `share_link` is the only table any statement alters. `task`, `project`, `session` and
      // `user` are named only as the tables the foreign keys reference (ON DELETE CASCADE, so a
      // root's deletion takes its links — no preserved row is changed by a link), and `session` as
      // the table the backfill reads: like 0239's fence body, reading a preserved relation is not
      // among what this file forbids. The one INSERT writes `share_link` alone — one row per session
      // holding a `share_token`, with that token unchanged — and `session.share_token` and
      // `session.shared_at` are left exactly as they were; no UPDATE and no DELETE anywhere. The 0177
      // pair, `task_executable_acceptance_pair`, `task_completion_criterion` and every
      // `project_acceptance_*` object are not named.
      '0306_share_link',
      // Orbit Wiki: nine new `wiki_*` tables with their CHECKs, foreign keys and indexes, two new
      // functions and one new index outside them. Read against every claim above: its two
      // `CREATE OR REPLACE FUNCTION`s are `wiki_anchors_valid` and `wiki_entry_search_text`, the
      // wiki's own and created here for the first time (a CHECK's helper and a search index's
      // expression), so it is not another writer of the DONE fence and names none of the six
      // preserved objects; no trigger, type or enum is created, replaced or dropped. The index is
      // `workspace_id_owner_id_key` on `workspace` (id, owner_id) — the key a binding's composite
      // foreign key names; `id` alone is already unique, so it adds no column and refuses no stored
      // row. `user` and `workspace` are otherwise named only as the tables foreign keys reference,
      // and no `task`, `session`, `project` or `project_acceptance_*` object is named at all: the
      // wiki's history ids (session, tool call, author, source ref) are deliberately not foreign
      // keys. No INSERT, UPDATE or DELETE: no stored row is read, locked, backfilled or rewritten.
      '0307_wiki',
      // `workspace.enable_orchestration` dropped: session orchestration is one switch per account
      // now, kept in `user.preferences`, so the per-workspace grant has no reader left. Read
      // against every claim above: one `ALTER TABLE "workspace" DROP COLUMN` and nothing else — no
      // function, trigger, type, index or constraint is created, replaced or dropped, so it is not
      // another writer of the DONE fence and names none of the six preserved objects; `workspace`
      // is not a preserved relation, and no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and
      // criterion row are out of its reach. No INSERT, UPDATE or DELETE: the dropped column held
      // nothing any preserved row refers to.
      '0308_orchestration_account_switch',
      //   0309 landed the Claude account a workspace's sessions run on: one
      //        `ALTER TABLE "workspace" ADD COLUMN` and nothing else. It names no preserved object,
      //        creates no function or trigger, and holds DML of no kind.
      //   0310 tagged the account removal a runner is handed with the engine whose store it is in:
      //        one `ALTER TABLE "runner" ADD COLUMN` and nothing else, on the same terms.
      '0309_workspace_claude_account',
      '0310_runner_account_remove_engine',
      // Orbit Wiki review modes: `wiki_entry_trust_chk` dropped and re-added with two more values
      // (`auto`, `unreviewed`), and two columns on `wiki_changeset_op` (`applied_by_mode`, a nullable
      // TEXT, and `spot_check`, a BOOLEAN NOT NULL DEFAULT false — constant defaults, so catalog-only)
      // with three CHECKs over them. Read against every claim above: only the two wiki tables are
      // named, and neither is a preserved relation; no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion
      // row are out of its reach. No function, trigger, type or index is created, replaced or dropped
      // — no `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names
      // none of the six preserved objects. No INSERT, UPDATE or DELETE: every stored entry and op
      // already satisfies the widened and the new CHECKs, so none is read or rewritten.
      '0311_wiki_review_modes',
      // Orbit Wiki verification (Automatic verifies before it applies): `wiki_changeset_op`'s decision
      // and decided CHECKs dropped and re-added, each widened by the one value `verifying`; five
      // nullable columns with no default (the verdict's trail — catalog-only) and four new CHECKs over
      // them; one partial index over the ops that wait for a verdict. Read against every claim above:
      // only `wiki_changeset_op` is named, which is not a preserved relation, and no `task`,
      // `session`, `project` or `project_acceptance_*` object is named, so the 0177 pair and every
      // stored task and criterion row are out of its reach. No function, trigger or type is created,
      // replaced or dropped — no `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE
      // fence and names none of the six preserved objects. No INSERT, UPDATE or DELETE: no stored op is
      // verifying or carries a verdict, so every row satisfies every new CHECK as it stands.
      '0312_wiki_verification',
      // The wiki's search text priced for the planner: one `ALTER FUNCTION "wiki_entry_search_text"
      // ... COST 10000` and nothing else. Read against every claim above: the function is the wiki's
      // own (0307 created it) and its body, arguments and volatility are left as they are — there is
      // no `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none
      // of the six preserved objects. No table, column, constraint, index, trigger or type is created,
      // altered or dropped, and no `task`, `session`, `project` or `project_acceptance_*` object is
      // named. No INSERT, UPDATE or DELETE: no row is read, locked or rewritten.
      '0313_wiki_search_text_cost',
      // Orbit Wiki verification evidence (a verdict has to be able to read its sources): two columns
      // on `wiki_changeset_op` — one nullable with no default, one NOT NULL with a constant default
      // ('[]'), both catalog-only — and two CHECKs over them. Read against every claim above: only
      // `wiki_changeset_op` is named, which is not a preserved relation, and no `task`, `session`,
      // `project` or `project_acceptance_*` object is named. No function, trigger or type is created,
      // replaced or dropped — no `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE
      // fence. No INSERT, UPDATE or DELETE: every stored op has no evidence mark and an empty history,
      // so every row satisfies both CHECKs as it stands.
      '0314_wiki_verification_evidence',
      // The Wiki maintenance run's cursor and what it keeps of a dossier: two new tables,
      // `wiki_cursor` and `wiki_dossier`, each reaching `wiki_space` through (space_id, owner_id) and
      // carrying its own CHECKs, with a unique index each; and `task_list` gains one BOOLEAN NOT NULL
      // DEFAULT false column, `hidden` (a constant default, so catalog-only). Read against every claim
      // above: `task_list` is not a preserved relation, and no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion
      // row are out of its reach. No function, trigger or type is created, replaced or dropped — no
      // `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none of
      // the six preserved objects. No INSERT, UPDATE or DELETE: every existing list reads false, and
      // nothing is backfilled.
      '0315_wiki_cursor',
      // Orbit Wiki import's notes: one new table, `wiki_note` (the redacted text of an imported file
      // and its hash), reaching `wiki_space` through (space_id, owner_id) with its own CHECKs, and one
      // unique index over it. Read against every claim above: no existing table is named but
      // `wiki_space`, as the parent its foreign key references, and no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion
      // row are out of its reach. No function, trigger or type is created, replaced or dropped — no
      // `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none of
      // the six preserved objects. No INSERT, UPDATE or DELETE: the table starts empty.
      '0316_wiki_note',
      // The wiki's articles: `wiki_topic` gains one nullable TEXT column, `category`, with its CHECK
      // (catalog-only, and every existing row satisfies it), and a unique index over (id, owner_id)
      // that its primary key already makes unique; and one new table, `wiki_topic_summary`, reaching
      // `wiki_topic` through (topic_id, owner_id) and itself through (parent_id, owner_id), with its
      // own CHECKs and two indexes. Read against every claim above: no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion row
      // are out of its reach. No function, trigger or type is created, replaced or dropped — no
      // `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none of the
      // six preserved objects. No INSERT, UPDATE or DELETE: nothing is read, locked or backfilled.
      '0317_wiki_topic_articles',
      // The wiki's maintenance job: one new table, `wiki_maintenance_run` (a maintenance task the
      // trigger made, the cursor position its check expects, and what its run reported), reaching
      // `wiki_space` through (space_id, owner_id) with its own CHECKs, a unique index and two plain
      // ones; its task_id and session_id are history references with no foreign key. And
      // `wiki_cursor` gains two nullable columns with no default (catalog-only) and one CHECK that
      // every row satisfies as it stands. Read against every claim above: no `task`, `session`,
      // `project` or `project_acceptance_*` object is named, so the 0177 pair and every stored task
      // and criterion row are out of its reach. No function, trigger or type is created, replaced or
      // dropped — no `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and
      // names none of the six preserved objects. No INSERT, UPDATE or DELETE: the table starts empty.
      '0320_wiki_maintenance_run',
      // Shared Codex pools: four `ADD COLUMN`s on `provider_pool` (constant defaults, so catalog-only)
      // and one CHECK over two of them, which every stored pool — `claude`, not shared — satisfies; one
      // nullable `ADD COLUMN` on `session` (`pool_key_id`, no default, no index, no CHECK, no foreign
      // key, so no stored session row is rewritten or constrained); and four new tables —
      // `provider_pool_person`, `pool_api_key`, `pool_gateway_token`, `pool_usage` — with their CHECKs,
      // indexes and foreign keys, which constrain only their own new rows. Read against every claim
      // above: `task`, `project` and `project_acceptance_criterion_definition` are not named, so the 0177
      // pair and every stored task and criterion row are out of its reach; `session` and `user` are
      // named otherwise only as the tables foreign keys reference, and the keys' `ON DELETE CASCADE` is a
      // referential action on the new tables' rows. It names no `project_acceptance_*` object and none
      // of the six preserved triggers/functions, creates no function, trigger, enum or type — so it is
      // not another writer of the DONE fence — and carries no `ALTER TYPE` and no `DROP TYPE`. No
      // INSERT, UPDATE or DELETE: every new table starts empty and nothing is backfilled. Written as
      // 0320_shared_provider_pool on the pool project's line and renumbered 0321 before it reached main,
      // whose 0320_wiki_maintenance_run had taken the number; it was never deployed under the old name.
      '0321_shared_provider_pool',
      // When a shared pool's key is out of budget: one nullable `ADD COLUMN` on `pool_api_key`
      // (`spent_until`, no default, no index, no CHECK), a table 0321 created, so no stored row is
      // rewritten or constrained. Read against every claim above: no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion row
      // are out of its reach. No function, trigger or type is created, replaced or dropped — no
      // `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none of the
      // six preserved objects. No INSERT, UPDATE or DELETE: every key reads NULL, and nothing is
      // backfilled.
      '0322_pool_key_spent_until',
      // A pool of one person's own that runs on their ChatGPT login, held by this server (0323): one
      // `DROP CONSTRAINT` and one `ADD CONSTRAINT` of `provider_pool_engine_check`, whose new form admits
      // `codex` to a pool that is not shared — every stored pool is a 0265 personal Claude one or a 0321
      // shared Codex one, and each still satisfies it, so no row is rewritten or refused — and one new
      // table, `pool_codex_login`, with its primary key, its two CHECKs and its composite foreign key
      // (pool_id, user_id) → provider_pool(id, owner_id). Read against every claim above: no `task`,
      // `session`, `project` or `project_acceptance_*` object is named — `provider_pool` is, as the table
      // the CHECK is replaced on and the parent the new foreign key references, and neither is a preserved
      // relation. No function, trigger, type or enum is created, replaced or dropped — no `CREATE OR
      // REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none of the six
      // preserved objects — and no `ALTER TYPE` or `DROP TYPE`. No INSERT, UPDATE or DELETE: the new table
      // starts empty and nothing is backfilled.
      '0323_pool_codex_login',
      // The gateway of a login pool (0324): three nullable `ADD COLUMN`s with no default on
      // `pool_codex_login` (catalog-only); one nullable `ADD COLUMN` on `session` (`pool_codex_account_id`,
      // no default, no index, no CHECK, no foreign key — 0321's `pool_key_id` exactly — so no stored
      // session row is rewritten or constrained); and two new tables, `pool_login_token` and
      // `pool_login_usage`, with their indexes and foreign keys, which constrain only their own new rows.
      // Read against every claim above: `task`, `project` and `project_acceptance_criterion_definition`
      // are not named, so the 0177 pair and every stored task and criterion row are out of its reach;
      // `session` is named otherwise only as the table two foreign keys reference, and their `ON DELETE
      // CASCADE` is a referential action on the new tables' rows. It names no `project_acceptance_*`
      // object and none of the six preserved triggers/functions, creates no function, trigger, enum or
      // type — so it is not another writer of the DONE fence — and carries no `ALTER TYPE` and no `DROP
      // TYPE`. No INSERT, UPDATE or DELETE: both new tables start empty and nothing is backfilled.
      '0324_pool_login_gateway',
      // The wiki's plan: four new tables — `wiki_plan` (a version of a space's plan), `wiki_plan_doc`,
      // `wiki_plan_section` and `wiki_plan_proposal` — the first and the last reaching `wiki_space`
      // through (space_id, owner_id), a document its version and a section its document the same way,
      // each with its own CHECKs, unique indexes (two of them partial) and one plain index. Read against
      // every claim above: no `task`, `session`, `project` or `project_acceptance_*` object is named, so
      // the 0177 pair and every stored task and criterion row are out of its reach. No function, trigger
      // or type is created, replaced or dropped — no `CREATE OR REPLACE FUNCTION`, so it is not another
      // writer of the DONE fence and names none of the six preserved objects. No INSERT, UPDATE or
      // DELETE: every new table starts empty.
      '0325_wiki_plan',
      // The wiki's documents: four new tables — `wiki_doc` (a document of a space, by its plan slug),
      // `wiki_doc_section`, `wiki_doc_sentence` and `wiki_doc_footnote` — the first reaching `wiki_space`
      // through (space_id, owner_id), a section its document, a sentence its section and a footnote its
      // sentence the same way, each with its own CHECKs and unique indexes, and one partial index on a
      // footnote's via entry. Read against every claim above: no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion row
      // are out of its reach. No function, trigger or type is created, replaced or dropped — no `CREATE OR
      // REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none of the six
      // preserved objects. No INSERT, UPDATE or DELETE: every new table starts empty.
      '0326_wiki_docs',
      //   0329 dropped the rest of the machinery 0290 left standing: the column
      //        `task.dispatch_authority`, its enum and 0122's `task_dispatch_authority_derive`, which
      //        stamped it at birth. It is the first migration in this list that drops a column of
      //        `task` — `ALTER TABLE "task" DROP COLUMN IF EXISTS "dispatch_authority"`; 0298 and
      //        0304 each added one — so read it against the claims above rather than past them. The
      //        column it removes is none of the data kept here: not `acceptance_command`, not
      //        `acceptance_expected_exit_code`, not `completion_criterion`, which leaves the 0177
      //        pair, `task_executable_acceptance_pair` and all three `task_completion_criterion`
      //        labels exactly where they were. `DROP TYPE "task_dispatch_authority"` drops the
      //        column's own enum, not the `task_completion_criterion` type it shares a prefix with —
      //        that one keeps all three labels — and nothing here is dropped by pattern: each object
      //        is named exactly, as 0272 named the six it removed. The trigger and function it drops
      //        write `dispatch_authority` and nothing else, so they are not writers of the DONE
      //        fence, and no `project_acceptance_*` object or preserved trigger/function is named. It
      //        carries no INSERT, UPDATE, DELETE or ALTER TYPE: dropping a column is catalog-only —
      //        PostgreSQL marks the attribute dropped and reclaims the dead values at vacuum — so no
      //        task row is read, locked or rewritten, and no backfill is owed. Its closing gate
      //        re-asserts on the deployment that no function in `public` still names the column and
      //        that `task` carries none, the way 0290's gate did. The 111,774 stored values were
      //        archived off the git tree before this file was written
      //        (`/root/orbit/data/archive/task_dispatch_authority-2026-09-19/`, restorability
      //        verified against the source fingerprint), and the drop is the account owner's decision
      //        on task 34RNERPaIu0ZzyhbQuOJ0, as 0272's was. Written as
      //        0291_drop_task_dispatch_authority on that task's branch and renumbered 0329 before it
      //        reached this line, whose 0291 is `approval_background_job` (0326–0328 were already
      //        claimed by branches not yet landed); it was never deployed under the old name.
      '0329_drop_task_dispatch_authority',
      // The Codex account one session was started on (0330): one nullable `ADD COLUMN` on `session`
      // (`codex_account`, TEXT, no default, no index, no CHECK, no foreign key — 0324's
      // `pool_codex_account_id` exactly — so the ALTER is catalog-only and no stored session row is
      // rewritten or constrained) and nothing else. Read against every claim above: `task`, `project`
      // and `project_acceptance_criterion_definition` are not named, so the 0177 pair and every stored
      // task and criterion row are out of its reach. It names no `project_acceptance_*` object and none
      // of the six preserved triggers/functions, and creates no function, trigger, enum or type — so it
      // is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: nothing is backfilled.
      '0330_session_codex_account',
      // A project's start as a fact of its own (0331): one nullable `ADD COLUMN` with no default on
      // `project` (`started_at`, catalog-only), one nullable `ADD COLUMN` with no default on
      // `project_standard_set_confirmation` (`started_with`) with one CHECK every stored row satisfies
      // as it reads NULL, and one UPDATE that backfills `started_at` — and writes nothing else — on the
      // projects that were already started. Read against every claim above: `project` is named, as
      // the table the column is added to and the one the UPDATE writes, and only that new column is
      // assigned; no trigger on `project` fires on it, and none is created. `task` and `session` are
      // named only as the tables that UPDATE reads, and `project_standard_set_confirmation` is not a
      // preserved relation. It names no `project_acceptance_*` object and none of the six preserved
      // triggers/functions, creates or replaces no function, trigger, enum or type — so it is not
      // another writer of the DONE fence — and carries no `ALTER TYPE` and no `DROP`. No INSERT or
      // DELETE, and no task, criterion or confirmation row is rewritten.
      '0331_project_started_at',
      // A coordinator's request to start its project (0333): `project_open_item_kind_chk` and
      // `project_open_item_owner_only_chk` are dropped and added back admitting `START_REQUEST`, which
      // every stored item satisfies — none holds the new kind — so no row is rewritten or refused.
      // Read against every claim above: `project_open_item` is the only relation named, and it is not
      // a preserved one; no `task`, `session`, `project` or `project_acceptance_*` object is named, so
      // the 0177 pair and every stored task and criterion row are out of its reach. No function,
      // trigger, enum or type is created, replaced or dropped — no `CREATE OR REPLACE FUNCTION`, so it
      // is not another writer of the DONE fence and names none of the six preserved objects. No
      // INSERT, UPDATE or DELETE.
      '0333_project_start_request',
      // A project's pause as a fact of its own (0334): two nullable `ADD COLUMN`s with no default on
      // `project` (`paused_at`, `paused_reason`, catalog-only) with one CHECK every stored row
      // satisfies as both read NULL, and one UPDATE that pauses the started projects whose Automatic
      // is off — writing those two columns and nothing else. Read against every claim above:
      // `project` is named, as the table the columns are added to and the one the UPDATE writes; no
      // trigger on `project` fires on either column, and none is created. It names no `task`,
      // `session` or `project_acceptance_*` object and none of the six preserved triggers/functions,
      // creates or replaces no function, trigger, enum or type — so it is not another writer of the
      // DONE fence — and carries no `ALTER TYPE` and no `DROP`. No INSERT or DELETE.
      '0334_project_paused',
      // A profile photo of one's own (0335): one new table, `user_avatar`, keyed by the user it belongs
      // to, with two CHECKs (the three image types, and a non-empty photo) and a foreign key to `user`
      // whose `ON DELETE CASCADE` is a referential action on the new table's rows. Read against every
      // claim above: no `task`, `session`, `project` or `project_acceptance_*` object is named, so the
      // 0177 pair and every stored task and criterion row are out of its reach. No function, trigger or
      // type is created, replaced or dropped — so it is not another writer of the DONE fence and names
      // none of the six preserved objects. No INSERT, UPDATE or DELETE: the new table starts empty.
      '0335_user_avatar',
      // Which account a session runs on, and whether it was picked by hand (0336): three `ADD COLUMN`s on
      // `session` — two BOOLEAN NOT NULL DEFAULT false (`codex_account_pinned`, `claude_account_pinned`),
      // catalog-only as a constant default is, and one nullable TEXT with no default (`claude_account`,
      // 0330's `codex_account` exactly) — with no index, no CHECK and no foreign key, and nothing else.
      // Read against every claim above: `task`, `project` and `project_acceptance_criterion_definition`
      // are not named, so the 0177 pair and every stored task and criterion row are out of its reach. It
      // names no `project_acceptance_*` object and none of the six preserved triggers/functions, and
      // creates no function, trigger, enum or type — so it is not another writer of the DONE fence. No
      // INSERT, UPDATE or DELETE: nothing is backfilled.
      '0336_session_account_choice',
      // What became of a document section's material: one JSONB column, `dispositions`, added to
      // `wiki_doc_section` with a default and a CHECK that it is an array. Read against every claim above:
      // no `task`, `session`, `project` or `project_acceptance_*` object is named, so the 0177 pair and
      // every stored task and criterion row are out of its reach. No function, trigger or type is created,
      // replaced or dropped — its one DO block only adds the CHECK when it is missing — so it is not another
      // writer of the DONE fence and names none of the six preserved objects. No INSERT, UPDATE or DELETE.
      '0337_wiki_doc_dispositions',
      // The wiki plan's jobs: one new table, `wiki_plan_job` (a draft, revision or build of a space's plan,
      // run as a task of the space's maintenance list), reaching `wiki_space` through (space_id, owner_id),
      // with its own CHECKs, one unique index, one partial unique index and two indexes. Its task_id and
      // session_id are history references with no foreign key. Read against every claim above: no `task`,
      // `session`, `project` or `project_acceptance_*` object is named, so the 0177 pair and every stored
      // task and criterion row are out of its reach. No function, trigger or type is created, replaced or
      // dropped — no `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names
      // none of the six preserved objects. No INSERT, UPDATE or DELETE: the new table starts empty.
      '0338_wiki_plan_job',
      // A plan draft's idempotency key: two nullable `ADD COLUMN`s with no default on `wiki_plan`
      // (`idempotency_key`, `request_sha256`, catalog-only), one CHECK every stored version satisfies as
      // both read NULL, and one unique index on (owner_id, idempotency_key). Read against every claim
      // above: no `task`, `session`, `project` or `project_acceptance_*` object is named, so the 0177 pair
      // and every stored task and criterion row are out of its reach. No function, trigger or type is
      // created, replaced or dropped — so it is not another writer of the DONE fence and names none of the
      // six preserved objects. No INSERT, UPDATE or DELETE: nothing is backfilled.
      '0339_wiki_plan_idempotency',
      // The documents follow what changed (criterion 3 revision 3, criterion 11): one nullable JSONB
      // column, `progress`, added to `wiki_plan_job` with no default, two CHECKs on it that every stored
      // row satisfies (no build job is stored before this ships), and one partial unique index; one
      // nullable TEXT column, `withdrawn_path`, added to `wiki_doc_sentence` with no default, its
      // withdrawal CHECK dropped and added back widened to admit a path in place of an entry, one CHECK
      // on the new column, and one partial index on `wiki_doc_footnote`. Read against every claim above:
      // no `task`, `session`, `project` or `project_acceptance_*` object is named, so the 0177 pair and
      // every stored task and criterion row are out of its reach. No function, trigger or type is created,
      // replaced or dropped — the only DROPs are its own CHECKs restated in the same file — so it is not
      // another writer of the DONE fence and names none of the six preserved objects. No INSERT, UPDATE or
      // DELETE: nothing is backfilled.
      '0340_wiki_maintenance_docs',
      // Two nullable columns with no default on `session`, `merge_recovery` (JSONB) and
      // `merge_recovery_action` (TEXT). Pure addition: no stored row is backfilled, no column,
      // constraint, type, trigger or function is dropped or replaced. The preserved task data,
      // criterion labels, project acceptance objects and DONE writer fence are untouched.
      '0341_session_merge_recovery',
      // One more accepted `project_coordinator_wake.event` spelling. The CHECK is widened to admit
      // the blocker notification, but no wake row is backfilled or rewritten, and none of the
      // preserved task, session or acceptance relations is named.
      '0342_project_blocker_coordinator_wake',
      // A landing run again on purpose (`integration_retry`): four nullable columns with no default
      // on `project_integration_job` (`retry_of_job_id`, `retry_failure_class`, `retry_reason`,
      // `retry_requested_by_session_id`, catalog-only) and four CHECKs every stored row satisfies
      // because all four read NULL in it. Read against every claim above: no `task`, `session`,
      // `project` or `project_acceptance_*` object is named, so the 0177 pair and every stored task
      // and criterion row are out of its reach. No function, trigger or type is created, replaced or
      // dropped — so it is not another writer of the DONE fence and names none of the six preserved
      // objects. No INSERT, UPDATE or DELETE: nothing is backfilled. (0343 remains unused in this
      // line; the delivery-review migration is 0375 because the current production/branch ledger
      // already occupies the intervening numbers.)
      '0344_integration_job_retry',
      // The owner DONE record (0345): four columns on `project` plus CHECKs for its provenance,
      // digest and accepted-gap array. Existing DONE rows are backfilled only in those new columns
      // as DERIVED; no task, criterion, confirmation or judgment row is rewritten. The two
      // `project_open_item` CHECKs are widened for DONE_REQUEST and every existing item satisfies
      // them. No trigger, function or type is created, replaced or dropped, so the preserved DONE
      // writer fence and all task/acceptance data remain untouched.
      '0345_project_owner_done',
      // `task.codeless_reason` and `project_integration_job.source_on_upstream` (0346): one nullable
      // TEXT column on `task` and one nullable BOOLEAN on `project_integration_job`, both with no
      // default, no NOT NULL and no constraint — so, like 0236 and 0298, it ALTERs the table the
      // 0177 pair lives on and reaches no stored row: every existing task and job reads NULL,
      // nothing is backfilled, and `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named. No
      // function, trigger, type, index or constraint is created, replaced or dropped — no `CREATE
      // OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none of the
      // six preserved objects — and it has no INSERT, UPDATE or DELETE. No `project_acceptance_*`
      // object is named.
      '0346_codeless_and_source_on_upstream',
      // The four lifetime token sums leave `session` (0347): `sum_input_tokens`,
      // `sum_output_tokens`, `sum_cache_read` and `sum_cache_write` are dropped, catalog-only, after
      // an anonymous DO gate that RAISEs while any function body still reads one. Read against every
      // claim above: it ALTERs only `session`, so no `task` or `project_acceptance_*` object is
      // named and the 0177 pair and every stored task and criterion row are out of its reach. No
      // function, trigger or type is created, replaced or dropped — the gate is a DO block, not a
      // `CREATE OR REPLACE FUNCTION`, so it is not another writer of the DONE fence and names none
      // of the six preserved objects. No INSERT, UPDATE or DELETE.
      '0347_drop_session_token_sums',
      // Session folders (0348, docs/session-folders-move-design.md §3.1): one new table,
      // `session_folder` (foreign keys to `user` and `workspace`, both ON DELETE CASCADE, a unique
      // index on (workspace_id, name) and an index on owner_id), and one nullable UUID column with
      // no default on `session`, `folder_id`, catalog-only, with its index and a foreign key into
      // the new table ON DELETE SET NULL. Read against every claim above: no `task`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and
      // criterion row are out of its reach. No function, trigger or type is created, replaced or
      // dropped — so it is not another writer of the DONE fence and names none of the six preserved
      // objects. No INSERT, UPDATE or DELETE: the new table starts empty and every session reads
      // NULL. (0375 is the delivery review's, and 0347 is the token-sum drop just above, so this
      // took the next number nobody used in its sequence.)
      '0348_session_folder',
      // Who sent a turn: one nullable UUID column with no default on `conversation_turn`
      // (`sender_session_id`, deliberately no foreign key) and one partial index on it. Read against
      // every claim above: `conversation_turn` is not among the preserved relations and nothing else
      // is named — no `task`, `session`, `project` or `project_acceptance_*` object, no function,
      // trigger or type created, replaced or dropped, and no INSERT, UPDATE or DELETE. (Written as
      // Written as 0343 on its own branch and renumbered before it landed: this line keeps 0343
      // unoccupied, while 0348 is spelled by the unlanded session-folders branch.)
      '0349_conversation_turn_sender_session',
      // Session requests (0350): one new table, `session_request`, whose one foreign key is to the
      // recipient `session` row (ON DELETE CASCADE), with CHECKs and partial indexes of its own; a
      // BEFORE UPDATE guard on that table that keeps an outcome from being rewritten; and an AFTER
      // UPDATE trigger on `session` that closes the OPEN requests naming an ended session as their
      // recipient. Read against every claim above: no `task`, `project` or `project_acceptance_*`
      // object is named, so the 0177 pair and every stored task and criterion row are out of its
      // reach; the session trigger writes only `session_request`, which starts empty, and is not
      // another writer of the DONE fence nor any of the six preserved objects. No INSERT, UPDATE or
      // DELETE of an existing row: nothing is backfilled. (Written as 0347 on its own branch and
      // renumbered before it landed: 0347 is main's token-sum drop above, 0348 is spelled by the
      // unlanded session-folders branch, and 0349 is the sender column just above.)
      '0350_session_request',
      // What one session sent another, kept as it was sent (0351): one new table,
      // `session_message_charge`, whose one foreign key is to the recipient `session` row (ON DELETE
      // CASCADE), and one index on it. Its one INSERT fills that new table from the last hour of
      // `conversation_turn` rows, which it only reads. Read against every claim above: no `task`,
      // `project` or `project_acceptance_*` object is named, so the 0177 pair and every stored task and
      // criterion row are out of its reach; no function, trigger or type is created, replaced or
      // dropped, so it is not another writer of the DONE fence and names none of the six preserved
      // objects; and no existing row is updated or deleted.
      '0351_session_message_charge',
      // An outcome held for an asker that stopped for good (0352): one nullable column with no default
      // on `session_request` (`reply_comment_due_at`), one CHECK every stored row satisfies because the
      // column reads NULL in it, one partial index, and an AFTER UPDATE trigger on `session` whose
      // function writes only `session_request`. Read against every claim above: no `task`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion
      // row are out of its reach; the new function is not another writer of the DONE fence and names
      // none of the six preserved objects. No INSERT, UPDATE or DELETE of an existing row: nothing is
      // backfilled.
      '0352_session_request_asker_stopped',
      // `project_open_item_promotion_open_idx` (0353): one partial btree index on
      // `project_open_item.promotion_id`, a column that already existed, over OPEN rows. Read
      // against every claim above: one `CREATE INDEX IF NOT EXISTS` and nothing else — no function,
      // trigger, type, column or constraint is created, altered or dropped, so it is not another
      // writer of the DONE fence and names none of the six preserved objects. `project_open_item`
      // is named only as the table the index is built on, and it is not a preserved relation; no
      // `task`, `session`, `project` or `project_acceptance_*` object is named, so the 0177 pair and
      // every stored task and criterion row are out of its reach. No INSERT, UPDATE or DELETE: the
      // build reads every item row once and writes none. (Written as 0350 on its own branch and
      // renumbered before it landed: 0349 to 0352 are the four just above.)
      '0353_project_open_item_promotion_open_idx',
      // A retry the sweeper has claimed and not yet re-sent (0354): one nullable column with no
      // default on `session` (`retry_claimed_at`), which every stored row reads NULL for. Read
      // against every claim above: one `ALTER TABLE "session" ADD COLUMN` and nothing else — no
      // function, trigger, type, constraint or index is created, replaced or dropped, so it is not
      // another writer of the DONE fence and names none of the six preserved objects. `session` is
      // named only as the table the column is added to, and it is not a preserved relation; no
      // `task`, `project` or `project_acceptance_*` object is named, so the 0177 pair and every
      // stored task and criterion row are out of its reach. No INSERT, UPDATE or DELETE: the column
      // is added, and the code that fills it writes the session row it already writes.
      '0354_session_retry_claimed',
      // A login pool's session token stops naming a ChatGPT account (0355): `pool_login_token` loses
      // `account_id`, with the (pool_id, account_id) → pool_codex_login foreign key and the index over
      // that pair. Read against every claim above: it ALTERs one table, 0324's `pool_login_token`, which
      // is none of the preserved relations, so no `task`, `session`, `project` or `project_acceptance_*`
      // object is named and the 0177 pair and every stored task and criterion row are out of its reach.
      // The pool-owner fence on that same table — (pool_id, user_id) → provider_pool(id, owner_id) — is
      // not named, and the dropped column is no part of it. No function, trigger, type or enum is
      // created, replaced or dropped, so it is not another writer of the DONE fence and names none of
      // the six preserved objects. No INSERT, UPDATE or DELETE. (Written as 0348 on its own branch and
      // renumbered before it landed: 0348 to 0353 are the six just above.)
      '0355_pool_login_token_unbind_account',
      // A maintenance run's attempts, its platform rerun and whose its failure was: five `ADD COLUMN`s on
      // `wiki_maintenance_run` (two INTEGER NOT NULL DEFAULT 0, catalog-only; three nullable, no default),
      // and two CHECKs added after the backfill makes every stored row satisfy them. Its UPDATEs write
      // `wiki_maintenance_run` alone: `task` is read for its status and `session` for its created_at, and
      // neither is written, locked beyond the read, altered or dropped — so the 0177 pair, every stored
      // task and criterion row and the six preserved objects are out of its reach. No function, trigger
      // or type is created, replaced or dropped, so it is not another writer of the DONE fence. (Written
      // as 0354 on its own branch and renumbered before it landed: 0354 is spelled by another branch not
      // yet landed, and 0355 is the one just above.)
      '0356_wiki_maintenance_run_attempts',
      // How a maintenance run was made, for the day's count while its space catches up (0357): two `ADD
      // COLUMN`s on `wiki_maintenance_run` — `catch_up` TEXT, nullable with no default, and `local_endpoint`
      // BOOLEAN NOT NULL DEFAULT false, catalog-only — and one CHECK every stored row satisfies because its
      // `catch_up` reads NULL. Read against every claim above: `wiki_maintenance_run` is the only table named, and
      // it is none of the preserved relations, so no `task`, `session`, `project` or `project_acceptance_*`
      // object is named and the 0177 pair and every stored task and criterion row are out of its reach. No
      // function, trigger or type is created, replaced or dropped, so it is not another writer of the DONE fence
      // and names none of the six preserved objects. No INSERT, UPDATE or DELETE: nothing is backfilled.
      '0357_wiki_maintenance_catch_up',
      // Every Codex pool has its owner among its people (0358): one INSERT … SELECT … ON CONFLICT DO
      // NOTHING into `provider_pool_person`, an ADMIN row for the owner of each pool of one's own on Codex,
      // reading `provider_pool` and writing nothing else. Read against every claim above: neither table is
      // a preserved relation, and no `task`, `session`, `project` or `project_acceptance_*` object is
      // named, so the 0177 pair and every stored task and criterion row are out of its reach. No table,
      // column, constraint, index, function, trigger or type is created, altered or dropped, so it is not
      // another writer of the DONE fence and names none of the six preserved objects; no row is updated
      // or deleted. (0357 is the wiki maintenance catch-up's, so this took the next number.)
      '0358_codex_pool_owner_person',
      // `task_project_activity_idx`: one partial btree on `task (owner_id, project_id, updated_at)`
      // `WHERE project_id IS NOT NULL`, three columns that already existed, so that the sidebar's
      // `max(updated_at)` per open project is one backward probe instead of a read of every task.
      // Read against every claim above: one `CREATE INDEX IF NOT EXISTS` and nothing else — no
      // function, trigger, type, column or constraint is created, altered or dropped, so it is not
      // another writer of the DONE fence and names none of the six preserved objects. `task` IS one
      // of the preserved relations, and it is named only as the table the index is built on, as in
      // 0283 and 0305: an index is a new relation beside the table, not a rewrite of it, so no
      // column of `task` is added, dropped or retyped and no stored row moves by one byte.
      // `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named, and no
      // `project_acceptance_*` object is. No INSERT, UPDATE or DELETE: the build reads every task
      // row once and writes none. (It is in place of a maintained column on `project`, another
      // preserved relation, whose backfill would have been an UPDATE of every project row.)
      '0361_task_project_activity_idx',
      // What the user calls each account a runner reports (0362): one `ADD COLUMN` on `runner` —
      // `account_names` JSONB, nullable with no default, catalog-only. Read against every claim above:
      // `runner` is none of the preserved relations, so no `task`, `session`, `project` or
      // `project_acceptance_*` object is named and the 0177 pair and every stored task and criterion row
      // are out of its reach. No function, trigger, type or constraint is created, replaced or dropped,
      // so it is not another writer of the DONE fence and names none of the six preserved objects. No
      // INSERT, UPDATE or DELETE: nothing is backfilled. (Written as 0359 on its own branch and
      // renumbered before it landed: 0359 and 0360 are spelled by other branches not yet landed, and
      // 0361 is the one just above.)
      '0362_runner_account_names',
      // Model-routing storage (0364): two nullable task suggestion columns and their CHECK,
      // two workspace settings with constant defaults, and a new task_route_decision table
      // with its own indexes and foreign keys. Read against the claims above: no existing column
      // is dropped or retyped, no DML or function/trigger replacement appears, and neither the
      // 0177 pair, criterion enum nor any project_acceptance_* object is named.
      '0364_task_model_routing',
      // `task_owner_creator_session_status_created_id_idx` (0365): one btree on `task
      // (owner_id, creator_session_id, status, created_at DESC, id DESC)`, five columns that already
      // existed, so that a session's "Tasks created here" row is counted and its first rows read off
      // the index instead of a read — and a 4.6 MB tuplestore — of every task the session created.
      // Read against every claim above: one `CREATE INDEX IF NOT EXISTS` and nothing else — no
      // function, trigger, type, column or constraint is created, altered or dropped, so it is not
      // another writer of the DONE fence and names none of the six preserved objects. `task` IS one
      // of the preserved relations, and it is named only as the table the index is built on, as in
      // 0283, 0305 and 0361: no column of `task` is added, dropped or retyped and no stored row moves.
      // `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named, and no
      // `project_acceptance_*` object is. No INSERT, UPDATE or DELETE: the build reads every task
      // row once and writes none.
      '0365_task_owner_creator_session_status_created_id_idx',
      // A retry claim taken back without its turn is a retry given up (0366): 0352's AFTER UPDATE
      // trigger on `session`, `session_request_asker_stopped`, dropped and created again over the same
      // function — one more column in its list (`retry_claimed_at`) and one more branch in its WHEN —
      // and one partial index on `session.retry_claimed_at`. Read against every claim above: no
      // function is created or replaced, and the trigger's function still writes only
      // `session_request`, so it is not another writer of the DONE fence and names none of the six
      // preserved objects; `session` is named only as the table the trigger and the index are on, and
      // it is not a preserved relation; no `task`, `project` or `project_acceptance_*` object is named,
      // so the 0177 pair and every stored task and criterion row are out of its reach. No INSERT,
      // UPDATE or DELETE. (Written as 0360 on its own branch and renumbered before it landed: 0359 is
      // spelled by a branch not yet landed, and 0361, 0362, 0364 and 0365 landed first.)
      '0366_session_retry_claim_lease',
      // `antigravity` becomes a built-in runtime keyword (0367), the way 0080 made `opencode` one:
      // whatever configured provider or account pool held the slug is renamed to a free
      // `antigravity-N`, every stored reference to the slug is rewritten to it, a compatibility row
      // is inserted into `model_provider` with one CHECK, and two new functions back three new
      // triggers (two on `model_provider`, one BEFORE UPDATE OF "status" on `session`). Read
      // against every claim above: it is DML on two preserved relations, and only on one column
      // of each — `session.provider` and `task.provider`, rewritten from `antigravity` to the new
      // slug on the rows that name it, and nothing else assigned. No row is inserted into or
      // deleted from either, so no count moves; no status, criterion, verdict or acceptance column
      // is written, and `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named. The
      // triggers that UPDATE fires are the statement-level AFTER UPDATE ones on `task`, which act
      // on run_at/status/project/list differences this write cannot produce; no row-level trigger
      // on either table lists `provider`, so the DONE writer fence (status and
      // completion_fence_revision only) does not fire. Its other writes land on relations this
      // file does not preserve — `model_provider`, `provider_pool`, `task_route_decision`,
      // `task_run_request`, `workspace`, `agent`, `user` and `wiki_space`. Its two `CREATE OR
      // REPLACE FUNCTION`s are its own new guards, so it is not another writer of the DONE fence
      // and names none of the six preserved objects; no table, column, type or enum is created,
      // altered or dropped besides that CHECK, and no `project_acceptance_*` object is named.
      // (0366 is the retry-claim lease just above, which landed first, so this took 0367; 0369,
      // below, landed before this did and left 0367 to it.)
      '0367_antigravity_runtime',
      // An exception item the coordinator is handling (0368): five nullable columns with no default
      // on `project_open_item` (`handling_job_id`, `handling_session_id`, `handling_reason`,
      // `handling_started_at`, `resolved_by_job_id`, catalog-only), four CHECKs every stored item
      // satisfies because all five read NULL in it, one partial index over OPEN rows, and
      // `project_integration_job_retry_kind_chk` dropped and added back admitting CHECK_PROMOTION — a
      // superset every stored job satisfies. Read against every claim above: `project_open_item` and
      // `project_integration_job` are the only relations named and neither is a preserved one; no
      // `task`, `session`, `project` or `project_acceptance_*` object is named, so the 0177 pair and
      // every stored task and criterion row are out of its reach. No function, trigger or type is
      // created, replaced or dropped — the only DROP is a CHECK restated in the same statement — so it
      // is not another writer of the DONE fence and names none of the six preserved objects. No
      // INSERT, UPDATE or DELETE: nothing is backfilled. (Written as 0364 on its own branch and
      // renumbered before it landed: 0364, 0365 and 0366 landed first, 0369 just below left 0367 and
      // 0368 to two branches not yet landed, and 0367 is the other one's.)
      '0368_open_item_coordinator_handling',
      // Every live workspace's place in the sidebar, written down (0369): one UPDATE … FROM of
      // `workspace.position`, computed from `workspace` and `runner` rows and nothing else. Read
      // against every claim above: neither table is a preserved relation, and no `task`, `session`,
      // `project` or `project_acceptance_*` object is named, so the 0177 pair and every stored task
      // and criterion row are out of its reach. No table, column, constraint, index, function,
      // trigger or type is created, altered or dropped, so it is not another writer of the DONE
      // fence and names none of the six preserved objects; no row is inserted or deleted. (Written
      // as 0366 on its own branch and renumbered before it landed: 0366 is the retry claim lease
      // above, and 0367 and 0368 were spelled by branches not yet landed.)
      '0369_workspace_position_backfill',
      // A confirmation request's review (0370, docs/owner-confirmation-review-contract.md §3): three new
      // enums, two new tables (`task_owner_confirmation_review` and its records), one nullable CHAR(40)
      // column on `task_owner_confirmation_request` and one on `session`, three nullable columns on
      // `task_owner_decision` with a foreign key and a CHECK on the new values only, and one new
      // trigger with its own new function on `session`. Read against every claim above: `task` is
      // named only as the target of the new tables' foreign keys — no column of it is added, dropped or
      // retyped, and no stored row moves; `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named. Its one
      // `CREATE OR REPLACE FUNCTION` is the new trigger's own, so it is not another writer of the DONE
      // fence and names none of the six preserved objects; 0267's CHECKs are left as they were. No
      // INSERT, UPDATE or DELETE: no request or decision is backfilled. (Written as 0365 on its own
      // branch and renumbered before it landed: 0365, 0366, 0367 and 0369 landed first, just above,
      // and 0368 is spelled by another project's branch not yet landed.)
      '0370_owner_confirmation_review',
      // Accounts belong to a person of the pool (0371): `pool_codex_login`'s composite foreign key is
      // dropped and added again over `provider_pool_person(pool_id, user_id)` — the fence
      // `pool_api_key`'s contributor already has — so a person a pool is shared with may sign a
      // ChatGPT account of their own in, instead of only the pool's owner holding one; and
      // `provider_pool` gains `members_can_add_accounts` (BOOLEAN NOT NULL DEFAULT true), the rule
      // that lets them, with the constant default that makes the ADD COLUMN catalog-only. Read
      // against every claim above: no function, trigger, type or enum is created, replaced or
      // dropped, so it is not another writer of the DONE fence; `provider_pool_person` is not one of
      // the preserved relations and no `task`, `project` or `project_acceptance_*` object is named,
      // so the 0177 pair and every stored task and criterion row are out of its reach. `pool_codex_login`
      // and `provider_pool` are not preserved either: the ADD CONSTRAINT validates every stored login
      // once, without rewriting one, and every one of them names its pool's owner — who since 0358 has
      // the person row the new key points at — so validation passes as the rows stand. The CASCADE now
      // hangs off a person rather than the pool's owner, which deletes a person's logins with the
      // person; this migration deletes no person, and no other row of any table moves. No INSERT,
      // UPDATE or DELETE.
      // (Written as 0367 on its own branch and renumbered before it landed: 0367 is the antigravity
      // runtime above, and 0369 and 0370 landed first.)
      '0371_pool_login_person',
      // The Gemini preset's rows move onto the Antigravity runtime (0372): one UPDATE of
      // `model_provider.runtime` and `base_url` on the rows whose `preset_slug` is `gemini`, one
      // UPDATE that sets `session.runtime_session_id` to NULL on the sessions whose provider is one of
      // those rows' slugs, and one CREATE OR REPLACE FUNCTION: 0367's own claim guard
      // `guard_antigravity_runner_claim`, which now also reads `model_provider` (a plain SELECT, no
      // lock) to tell a borrowed Antigravity slug. Read against every claim above: `session` is not a
      // preserved relation, and no `task`, `project` or `project_acceptance_*` object is named, so
      // the 0177 pair and every stored task and criterion row are out of its reach; no row is
      // inserted or deleted. The function it replaces is 0367's, not the DONE writer fence, and no
      // table, column, constraint, index, trigger or type is created, altered or dropped, so it names
      // none of the six preserved objects. (0370 and 0371 landed first; 0373, below,
      // landed before this did and left 0372 to it.)
      '0372_gemini_antigravity_runtime',
      // Why only the owner can settle an agent's OWNER_CONFIRMED task (0373,
      // tasks/owner-confirmation-reason.ts): one new enum and two nullable columns on `task` with a
      // CHECK over those two columns only. Read against every claim above: no existing column of
      // `task` is dropped, retyped or written — `task.acceptance_command`,
      // `task.acceptance_expected_exit_code`, `task_executable_acceptance_pair` and
      // `task_completion_criterion` are not named — and no stored row moves. It carries no `CREATE OR
      // REPLACE FUNCTION` and no trigger, so it is not another writer of the DONE fence and names none
      // of the six preserved objects; no `project_acceptance_*` object is named. No INSERT, UPDATE or
      // DELETE. (Written as 0371 on its own branch and renumbered before it landed: 0371 is the pool
      // login person above, and 0372 is spelled by another branch not yet landed.)
      '0373_owner_confirmation_reason',
      // An account paused by hand (0374, common/account-pause.ts): one nullable JSONB column on
      // `runner` (`account_pauses`) and two nullable TIMESTAMPTZ(3) columns (`paused_at`,
      // `paused_until`) on each of `provider_pool_member`, `pool_api_key` and `pool_codex_login`,
      // none with a default, so every ADD COLUMN is catalog-only. Read against every claim above:
      // none of those four relations is a preserved one, and no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion
      // row are out of its reach. No function, trigger, type, enum, constraint or index is created,
      // replaced or dropped, so it is not another writer of the DONE fence and names none of the six
      // preserved objects. No INSERT, UPDATE or DELETE: nothing is backfilled — every stored account
      // reads as not paused, and a pause is written only when somebody asks for one.
      '0374_account_pause',
      // Delivery landing questions (0375): widen only project_open_item_kind_chk with
      // DELIVERY_REVIEW. Existing rows satisfy the replacement constraint; no task, project,
      // acceptance, DONE fence, trigger or function is rewritten and nothing is backfilled.
      '0375_delivery_review_item',
      // Android push registration (0376) adds one nullable TEXT column and one unique index to
      // device_token only. No existing token, user FK, task, project, acceptance row, fence,
      // function or trigger is changed, and there is no DML or preserved object in its scope.
      // Renumbered before landing because the delivery-review migration already occupies 0375.
      '0376_android_push_installation',
      // DeepSeek Harness runner admission (0377): one new session acquisition trigger and its
      // function, plus a replacement of 0367/0372's Antigravity claim function that excludes
      // discriminator-marked native dsh sessions from a colliding configured provider lookup.
      // The new function reads model_provider and locks the authorized runner FOR SHARE NOWAIT;
      // neither function writes another relation or touches a preserved ledger, task, project,
      // criterion, enum, acceptance object or DONE fence. No stored row is rewritten, and no
      // existing trigger, table, column, constraint, index or type is dropped or altered.
      '0377_dsh_runner_gate',
      // Open-item hand-over history (0378): three nullable columns and two checks on
      // project_open_item only. No existing rows are rewritten, and the session id deliberately
      // has no foreign key so purging a conversation cannot erase the owner's explanation.
      '0378_open_item_hand_over',
      // A task's concrete fix for an exception item (0379): one nullable task FK to
      // project_open_item, SET NULL on item deletion and an index for the read/escalation paths.
      // No existing row is backfilled, and no preserved completion/fence object is touched.
      '0379_open_item_fix_link',
      // Owner integration retry attribution (0380): one nullable requester column on
      // project_integration_job and one nullable owner-attribution column on project_open_item;
      // the two existing all-or-none CHECKs are replaced with XOR checks. Existing coordinator
      // retries satisfy the widened constraints, and no task, project, acceptance, DONE fence,
      // trigger or function is rewritten; nothing is backfilled.
      '0380_owner_integration_retry',
      // Reopen landing intent (0381): one task-keyed marker row records the explicit task_reopen
      // door until the next DONE queues its LAND_TASK generation. It is consumed transactionally;
      // no existing task, project, acceptance, DONE fence, trigger or function is rewritten.
      '0381_task_reopen_landing_intent',
      // Credential throttle (0382): one nullable `throttled_until` on pool_codex_login and one on
      // pool_api_key, written by the pool gateways when a 429 outlasts the wait they may hold open.
      // Two ADD COLUMN of a nullable timestamp and nothing else — no task, project, acceptance, DONE
      // fence, trigger or function is touched, and no existing row is backfilled.
      '0382_pool_credential_throttle',
      // Personal access tokens (0383): one new table, personal_access_token, with its own CHECKs,
      // indexes and one foreign key to `user` (ON DELETE CASCADE). No existing table, column,
      // constraint, function, trigger or type is altered or dropped; no task, project, acceptance
      // or DONE fence object is named, and no row is written.
      '0383_personal_access_token',
      // Activity credential (0384): two nullable columns on `activity` — credential_kind and
      // credential_id — and one CHECK pairing them, which every existing row (both NULL) satisfies.
      // `activity` is not a preserved relation; no task, project, acceptance or DONE fence object,
      // trigger, function or type is named, and no row is written or backfilled.
      '0384_activity_credential',
      // Runner self-update state (0385): one nullable JSONB `self_update` and one nullable
      // TIMESTAMP(3) `self_update_requested_at` on `runner`, neither with a default, so both ADD
      // COLUMNs are catalog-only. `runner` is not a preserved relation nor reachable from one, and
      // neither column is in the UPDATE OF list of 0118's runner availability trigger. No table,
      // index, constraint, enum, type, function or trigger is created, replaced or dropped; no
      // task, project, acceptance or DONE fence object is named; no INSERT, UPDATE or DELETE —
      // every runner reads NULL, "not reported" and "nobody asked", until its next heartbeat.
      '0385_runner_self_update',
      // Move requests (0386): one nullable `requested_criterion_definition_id` on
      // project_handoff_approval with a CHECK keeping it to MOVE_TASK rows, one partial unique index
      // (one PENDING move per owner, task and pair of projects) and one new function + BEFORE UPDATE
      // trigger freezing the new column. 0155's guard is not replaced; no task, project,
      // acceptance or DONE fence object is named, and no row is written or backfilled.
      '0386_project_handoff_move_request',
      // Antigravity accounts (0387): one nullable TEXT with no default on `workspace`
      // (`antigravity_account`, 0309's `claude_account` exactly), and on `session` one nullable TEXT
      // with no default (`antigravity_account`) and one BOOLEAN NOT NULL DEFAULT false
      // (`antigravity_account_pinned`) — 0336's pair exactly, catalog-only as a constant default is —
      // with no index, no CHECK and no foreign key, and nothing else. `task`, `project` and
      // `project_acceptance_criterion_definition` are not named, no `project_acceptance_*` object nor
      // any of the six preserved triggers/functions is, and no function, trigger, enum or type is
      // created — so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: nothing
      // is backfilled.
      '0387_antigravity_account',
      // `orbit login` through the browser (0388): one new table, pat_device_login, with its own
      // CHECKs, indexes and one foreign key to `user` (ON DELETE CASCADE). No existing table,
      // column, constraint, function, trigger or type is altered or dropped; no task, project,
      // acceptance or DONE fence object is named, and no row is written.
      '0388_pat_device_login',
      // Confirmed moves (0389): one CREATE OR REPLACE of `task_claimed_project_move_guard` (0122,
      // widened by 0130); its trigger, event and refusal are unchanged. The body still refuses a
      // project change on a task with a live claim, except in the transaction that applies the
      // account owner's confirmation of a MOVE_TASK for that task and those two projects — named by
      // a transaction-local setting and an unspent, USER-approved project_handoff_approval row the
      // function only reads. It is none of the six preserved triggers/functions and not the DONE
      // fence; no table, column, constraint, index or type is touched, and no row is written.
      '0389_move_task_confirmation_live_claim',
      // Sign-in providers (0390): one new table, sign_in_provider, with its primary key and two
      // CHECKs of its own, and no other index, foreign key, function or trigger. No existing table,
      // column, constraint, function, trigger or type is altered or dropped; no task, project,
      // acceptance or DONE fence object is named, and no row is written. Written as 0387 and
      // renumbered before landing, unchanged otherwise, when main's 0387_antigravity_account took
      // that number first.
      '0390_sign_in_provider',
      // Signing in with Google (0391): two new tables. user_identity, with its primary key, two
      // CHECKs, two unique indexes and a foreign key to `user` (ON DELETE CASCADE); and
      // oauth_login_flow, with its primary key, four CHECKs, two unique indexes, two indexes and a
      // foreign key to `user` (ON DELETE CASCADE). No function or trigger. No existing table, column,
      // constraint, function, trigger or type is altered or dropped; no task, project, acceptance or
      // DONE fence object is named, and no row is written.
      '0391_google_login_flow',
      // Accounts without a password (0392): one ALTER COLUMN … DROP NOT NULL of `user.password_hash`,
      // and nothing else. `user` is not a preserved relation; its email's unique index, every other
      // column and every constraint stay as they were; no task, project, acceptance or DONE fence
      // object, function, trigger or type is named, and no row is written or backfilled.
      '0392_user_password_hash_nullable',
      // Skipping one landing's merge check (0393): four `ADD COLUMN`s on `project_integration_job`
      // (one BOOLEAN NOT NULL DEFAULT false, one TEXT, two UUID) and three CHECKs, one of them the
      // all-or-none rule that keeps a skip from being written without its reason and its approver.
      // No function, trigger, type, index or foreign key is created, replaced or dropped, so it is
      // not another writer of the DONE fence and names none of the six preserved objects;
      // `project_integration_job` was created by 0281 and is not a preserved relation, and no
      // `task`, `session`, `project`, `session_merge_receipt` or `project_acceptance_*` object is
      // named. No INSERT, UPDATE or DELETE: no stored row is read, locked, backfilled or rewritten —
      // the columns are catalog-only, and every existing row keeps the flag false.
      '0393_integration_job_skip_merge_check',
      // Closing the shells a SOURCE refusal left RUNNING (0394, docs/project-source-contract.md
      // §10.3 / SR50): pure DML, and the first later migration that writes a preserved relation —
      // three statements over one row set, a session that is `source_state = 'REFUSED' AND
      // status = 'RUNNING'` with `run_claimed_at` still set. It UPDATEs those `session` rows
      // (terminal status, the `<code>: <reason>` error line, the claim markers, the running-work
      // sets), UPDATEs the `inbox_lease_generation` tombstone each held, and INSERTs the project's
      // `SOURCE_UNRESOLVED` `project_blocker` item for the ones whose task is in a project. No DDL
      // of any kind: no table, column, constraint, index, type, function or trigger is created,
      // replaced, altered or dropped, so it is not another writer of the DONE fence (0230's body
      // remains the only one this file accounts for) and it names none of the six preserved
      // objects. `task` is READ — its `project_id`, to find the project to file the item against —
      // and never written; no `session_merge_receipt`, `project_acceptance_*` or 0177 relation is
      // touched, and `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named, so the
      // preserved pair and the criterion labels cannot move. One indirect write, and it is 0122's:
      // a session leaving the live set fires `session_project_capacity_serialize`, which bumps
      // `project.updated_at` — a display column no criterion reads. Every statement is scoped to a
      // row set that stops matching the moment it has run, so re-applying the file is a no-op: the
      // repair is idempotent, not a job.
      '0394_close_refused_running_shells',
      // `task_project_rollup_covering_idx`, rebuilt (0395): 0178's five key columns and its
      // predicate kept exactly, and the six columns the rollup's classifier reads
      // (`completion_policy`, `verifies_task_id`, `assignee_id`, `dispatch_hold`, `terminal_reason`,
      // `superseded_by_task_id`) added as INCLUDE payload, so `GET /projects` classifies a project's
      // tasks from the index instead of fetching a heap row per task. Read against every claim
      // above: one `DROP INDEX` and one `CREATE INDEX` and nothing else — no function, trigger,
      // type, column or constraint is created, altered or dropped, so it is not another writer of
      // the DONE fence and names none of the six preserved objects. `task` IS one of the preserved
      // relations, and it is named only as the table the index is rebuilt on, as in 0283, 0305 and
      // 0361: an index is a relation beside the table, and with the key columns unchanged no column
      // of `task` is added, dropped or retyped — `task.acceptance_command`,
      // `task.acceptance_expected_exit_code`, `task_executable_acceptance_pair` and
      // `task_completion_criterion` are not named, and no `project_acceptance_*` object is. No
      // INSERT, UPDATE or DELETE: the build reads every task row once and writes none, and the DROP
      // takes the index away inside the migration's own transaction, so no reader sees it missing.
      '0395_project_rollup_covering_idx_columns',
      // Disabled accounts (0396): one ADD COLUMN of a nullable TIMESTAMP(3) `disabled_at` on `user`,
      // with no default, so the ALTER is catalog-only, and nothing else — no index, constraint,
      // function, trigger or type. `user` is not a preserved relation; no task, project, acceptance
      // or DONE fence object is named, and no row is written or backfilled: every account reads NULL,
      // enabled. 0394 was held by a branch not yet on main when it was numbered.
      '0396_user_disabled_at',
      // `runner.login_region` (0397): one nullable TEXT column, no default, on `runner`, beside the
      // sign-in relay's `login_account` (0296) — which of Kimi Code's two sites the relay signs in
      // on. Read against every claim above: one `ADD COLUMN` statement and nothing else — no
      // function, trigger, type, index or constraint is created or dropped, so it is not another
      // writer of the DONE fence and names none of the six preserved objects; `runner` is not a
      // preserved relation, and no `task`, `project` or `project_acceptance_*` object is named. No
      // INSERT, UPDATE or DELETE: no stored row is read, locked, backfilled or rewritten.
      '0397_runner_login_region',
      // Managed runners (0399): two new enum types and one new table, managed_runner, with its own
      // unique indexes, CHECKs and three ON DELETE RESTRICT foreign keys — to `user`, and composite
      // with owner_id to `runner` (0231's runner_id_owner_id_key) and `workspace` (0307's
      // workspace_id_owner_id_key). No existing table, column, constraint, function, trigger or type
      // is altered or dropped; no task, project, acceptance or DONE fence object is named, and no
      // row is written.
      '0399_managed_runner',
      // The System model's state (0400): one new table, `wiki_model_status`, of exactly one row,
      // with its primary key and four CHECKs (the single row, the closed set of states, a model
      // named whenever one is configured, a reason exactly when the state is not up). Pure
      // addition: no column, constraint, index, function, trigger or type of any table that
      // exists is created, altered or dropped, so it is not another writer of the DONE fence and
      // names none of the six preserved objects, neither 0177 relation, no `task`, `session` or
      // `project` object and no `project_acceptance_*` one. No INSERT, UPDATE or DELETE: the
      // wiki-worker writes the row on its first probe.
      '0400_wiki_model_status',
      // The server-executed wiki (0401): two new tables, `wiki_job` (a unit of server work, claimed
      // like watch_delivery: a lease generation per claim, a compare-and-set per settle, one running
      // job per space through a partial unique index) and `wiki_model_request` (the persisted model
      // call queue: the unique `(job_id, step, unit, attempt)` identity, its own lease columns and a
      // partial claim index), each with its CHECKs, foreign keys and indexes; `wiki_maintenance_run`
      // loses NOT NULL on `task_id` and gains a nullable `job_id` with a CHECK that exactly one of
      // the two is set, and `wiki_plan_job` gains the same nullable `job_id` with a CHECK that holds
      // it to one maker once it is past queued/held. Read against every claim above: no function,
      // trigger, type or enum is created, replaced or dropped — no CREATE OR REPLACE FUNCTION — so
      // it is not another writer of the DONE fence and names none of the six preserved objects; no
      // 0177 relation is altered (the DROP NOT NULL is on `wiki_maintenance_run`, which is not one,
      // and it rewrites no stored row), and no `task`, `session`, `project` or `project_acceptance_*`
      // object is named. No INSERT, UPDATE or DELETE: every statement is DDL, and the two CHECKs hold
      // for every stored row as it stands.
      '0401_wiki_job',
      // The runner's repository operations (0402): four new tables and no change to anything that
      // exists. `wiki_repo_op` is one repository question a job asks the machine its space's
      // workspace runs on — its kind, its input, its state and the claim (lease_owner,
      // claim_generation, claimed_at, heartbeat_at) a runner holds while it reads; `wiki_repo_op_fragment`
      // stages the pieces of a snapshot too large for one request body under the operation that is
      // uploading them; `wiki_repo_snapshot` is the space's index header (one row per space, replaced
      // whole) and `wiki_repo_snapshot_fragment` its bytes. Read against every claim above: no
      // function, trigger, type or enum is created, replaced or dropped — no CREATE OR REPLACE
      // FUNCTION — so it is not another writer of the DONE fence and names none of the six preserved
      // objects; no 0177 relation is altered and no `task`, `session`, `project` or
      // `project_acceptance_*` object is named. No INSERT, UPDATE or DELETE: every statement is DDL,
      // and the four tables carry no stored row to hold a CHECK to.
      '0402_wiki_repo_op',
      // Wiki links (0403): one nullable `wiki_space_id` on share_link, 0306's one-root CHECK replaced
      // by the same CHECK over four columns, one composite foreign key to `wiki_space (id, owner_id)`
      // (ON DELETE CASCADE) and one partial unique index. `share_link` is the only table altered and
      // `wiki_space` is named only as the table the key references; no task, project, acceptance or
      // DONE fence object, function, trigger or type is named, and no row is written or backfilled.
      '0403_share_link_wiki_space',
      // The plan drafted by the wiki-worker (0404): one nullable `author_job_id` on `wiki_plan` with 0325's
      // `wiki_plan_author_chk` replaced by the same rule over one more column (a maintenance version names its
      // session or its job, exactly one), one nullable JSONB `materials` on `wiki_plan_job` with its object CHECK,
      // and 0338's `wiki_plan_job_made_chk` replaced by the same rule over the job a server-made one names. Only
      // `wiki_plan` and `wiki_plan_job` are altered; no function, trigger, type, index or foreign key is created,
      // replaced or dropped, so it is not another writer of the DONE fence and names none of the six preserved
      // objects; no 0177 relation is altered and no `task`, `session`, `project` or `project_acceptance_*` object
      // is named. No INSERT, UPDATE or DELETE: every stored row holds the new CHECKs as it held the old ones.
      '0404_wiki_plan_server_draft',
      // A plan job made by the wiki-worker's job (0405): 0338's `wiki_plan_job_made_chk` restated as the same CHECK
      // over both of the row's makers, task_id and 0401's job_id, inside a DO block that replaces it only while it
      // still reads the old way — after 0404, which restates it identically, it changes nothing. `wiki_plan_job` is
      // the only table it can alter; no task, project, acceptance or DONE fence object, function, trigger or type is
      // named, and no row is written.
      '0405_wiki_plan_job_server_maker',
      // The read cache (0406, owner 2026-10-08): one new table, `wiki_repo_file` — one file's whole text at
      // (space, sha, path), so the same text is never read from the runner twice; `state` says what the answer
      // was (found | cut | missing | too_large) and the composite foreign key to `wiki_space` deletes the rows
      // with the space. No existing table is altered, and `wiki_repo_op_fragment`, which stages a read whose
      // answer is too large for one request body, already exists (0402). Read against every claim above: no
      // function, trigger, type or enum is created, replaced or dropped, so it is not another writer of the
      // DONE fence and names none of the six preserved objects; no 0177 relation is altered and no `task`,
      // `session`, `project` or `project_acceptance_*` object is named. No INSERT, UPDATE or DELETE: every
      // statement is DDL, and the new table carries no stored row to hold a CHECK to.
      '0406_wiki_repo_file',
      // A maintenance run the wiki-worker's job executes (0407): one nullable `job_id` on `wiki_changeset` with a
      // partial index over the rows that name one, and one nullable `author_job_id` on `wiki_plan_proposal` beside
      // 0338's `author_session_id` — which loses NOT NULL — with a CHECK holding a proposal to exactly one author.
      // Pure addition plus DROP NOT NULL on a column every stored row fills: every existing changeset and proposal
      // keeps its session, no row is written or backfilled, no function, trigger or type is created or replaced,
      // and none of the six preserved objects, the 0177 relations or `project_acceptance_*` is named.
      '0407_wiki_maintain_job',
      // Kimi Code accounts (0408): one nullable TEXT with no default on `workspace` (`kimi_account`,
      // 0387's `antigravity_account` exactly), and on `session` one nullable TEXT with no default
      // (`kimi_account`) and one BOOLEAN NOT NULL DEFAULT false (`kimi_account_pinned`) — 0387's pair
      // exactly, catalog-only as a constant default is — with no index, no CHECK and no foreign key, and
      // nothing else. `task`, `project` and `project_acceptance_criterion_definition` are not named, no
      // `project_acceptance_*` object nor any of the six preserved triggers/functions is, and no function,
      // trigger, enum or type is created — so it is not another writer of the DONE fence. No INSERT,
      // UPDATE or DELETE: nothing is backfilled.
      '0408_kimi_account',
      // Why a promotion candidate is BLOCKED (0409): one nullable TEXT with no default on
      // `project_promotion` (`blocked_reason`) and one CHECK holding it to ALREADY_LANDED, CHECK_FAILED,
      // CONFLICT or ERROR, which every stored row satisfies because the column reads NULL in it. Only
      // `project_promotion` is altered: `task`, `project` and `project_acceptance_*` are not named, none
      // of the six preserved triggers/functions is, and no function, trigger, enum, type or index is
      // created, replaced or dropped — so it is not another writer of the DONE fence. No INSERT, UPDATE
      // or DELETE: nothing is backfilled.
      '0409_promotion_blocked_reason',
      // A landing that pushed nothing because the target already had the work (0410): one nullable
      // BOOLEAN with no default and no constraint on `project_integration_job`
      // (`source_fully_applied`), 0346's `source_on_upstream` exactly. Only that table is altered: no
      // `task`, `project` or `project_acceptance_*` object nor any of the six preserved
      // triggers/functions is named, and no function, trigger, enum, type, index or constraint is
      // created, replaced or dropped — so it is not another writer of the DONE fence. No INSERT,
      // UPDATE or DELETE: every stored job reads NULL.
      '0410_integration_job_source_fully_applied',
      // The merge candidates a recorded merge had already answered (0411, contract §3.3 M-T13):
      // historical-row repair, the shape 0394 has. Three UPDATEs over one predicate — a TASK_BRANCH
      // `project_promotion` still CHECKING, READY or BLOCKED whose task has a MERGED or ALREADY_MERGED
      // receipt for the same branch onto the candidate's upstream, recorded after the candidate — in
      // this order: its QUEUED check job cancelled or its RUNNING one asked to stop
      // (`project_integration_job`), the OPEN card and failures about it closed as PROMOTION_MOVED_ON
      // by the PLATFORM (`project_open_item`), and the candidate written SUPERSEDED. No DDL of any
      // kind: no table, column, constraint, index, type, function or trigger is created, replaced,
      // altered or dropped, so it is not another writer of the DONE fence and names none of the six
      // preserved objects. `session_merge_receipt` is READ, never written; `task`, `session`,
      // `project`, the 0177 relations and every `project_acceptance_*` object are not named, so the
      // preserved pair, the criterion labels and the receipts a criterion lands on cannot move. The
      // last write is the only one that changes what the predicate sees, so re-applying the file is a
      // no-op.
      '0411_retire_candidates_landed_by_receipt',
      // A text with a U+0000 in it is kept as its bytes (0412): one TEXT NOT NULL DEFAULT 'text' on `wiki_repo_file`
      // (`content_encoding`) and two on `wiki_model_request` (`answer_encoding`, `partial_encoding`), each `text` or
      // `base64`, catalog-only as a constant default is, and one CHECK per table holding them to the two — `base64`
      // only on a file row with a text — each added only when absent. No row is written, backfilled or deleted; no
      // other column, and no function, trigger, type or index, is created, replaced or dropped; `task`, `project`
      // and the six preserved objects are named nowhere.
      '0412_wiki_stored_text_encoding',
      // Managed runner capacity, wake and sleep (0413): one new table, `managed_runner_capacity`,
      // with its unique pool key and three CHECKs (totals and reserved figures never below zero, a
      // named location); four nullable columns with no default on `managed_runner` (0399's table) and
      // one nullable JSONB column with no default on `runner` — catalog-only. No existing column,
      // constraint, index, function, trigger or type is altered or dropped; no `task`, `project` or
      // `project_acceptance_*` object nor any of the six preserved triggers/functions is named, so
      // it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: the manager writes
      // the pool row on first use, and every stored mapping and runner reads NULL.
      '0413_managed_runner_capacity',
      // A session's engine, recorded (0414, docs/provider-engine-contract.md §1, §5, §7.1): one nullable TEXT
      // with no default on `session` and one on `task` (`engine`), each held by a CHECK to the six engines,
      // which every stored row satisfies because the column reads NULL in it; then a backfill that writes
      // `engine` and nothing else, and only where it is NULL — two UPDATEs of `session`, and one of `task` over
      // the rows with a provider pin. That `task` UPDATE fires no row trigger of `task`'s: each is `UPDATE OF`
      // columns it does not write, the DONE fence's (`status`, `completion_fence_revision`) among them, so it
      // is not another writer of the DONE fence. The three statement-level AFTER UPDATE triggers it does fire
      // (`project_task_status_count_move`, `task_dispatch_epoch_update`, `task_list_task_count_relist`) act on
      // a change of `status`, `run_at`, `project_id` or `list_id`, which no row of it has. On `session`: an
      // immutability trigger for the column, an acquisition guard, an engine-from-task-pin insert trigger, and
      // 0080's, 0372/0377's and 0377's runtime claim guards replaced by bodies that read the column first. No
      // `project` or `project_acceptance_*` object, none of the six preserved triggers/functions and neither
      // half of the 0177 pair is named, and no row is inserted or deleted.
      '0414_session_engine',
      // Retired provider names (0415, docs/provider-engine-contract.md §1.5): one new table,
      // `provider_slug_alias` (slug, provider_id → model_provider ON DELETE CASCADE, engine, reason,
      // created_at), with an index and two CHECKs; 0265's `provider_dispatch_slug_guard` replaced by a body
      // that reads that table beside `model_provider` and `provider_pool`, and fired by one new trigger on
      // it; and 0414's `guard_dsh_runner_acquisition` replaced by the same body plus one clause that
      // follows an alias to its key. No row is written; `task`, `project`, every `project_acceptance_*`
      // object and the six preserved triggers/functions are named nowhere, and no type is altered.
      '0415_provider_slug_alias',
      // Which run wrote a comment (0416): two nullable UUID columns with no default and no constraint
      // on `task_comment` (`session_id`, `attempt_id`), snapshots with no foreign key — catalog-only.
      // Only that table is altered: no `task`, `session`, `project` or `project_acceptance_*` object
      // nor any of the six preserved triggers/functions is named, and no function, trigger, type,
      // index or constraint is created, replaced or dropped, so it is not another writer of the DONE
      // fence. No INSERT, UPDATE or DELETE: every stored comment reads NULL.
      '0416_task_comment_session_attempt',
      // `run_event`'s statistics, kept fresh on an append-only table (0417): one `ALTER TABLE
      // "run_event" SET (autovacuum_analyze_scale_factor = 0.01, autovacuum_analyze_threshold =
      // 1000)` — a storage parameter, written as catalog-only. No column, index, constraint,
      // function, trigger or type is created, replaced or dropped, and no row of any table is read
      // or written; `task`, `project`, `session`, every `project_acceptance_*` object and the six
      // preserved triggers/functions are named nowhere.
      '0417_run_event_autovacuum_analyze',
      // A session's rolling recap (0418): three nullable columns with no default and no constraint on
      // `session` (`recap_text` TEXT, `recap_at` TIMESTAMP(3), `recap_event_seq` INTEGER) — catalog-only.
      // Only that table is altered: no `task`, `project` or `project_acceptance_*` object nor any of the
      // six preserved triggers/functions is named, and no function, trigger, type, index or constraint is
      // created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE: every stored session reads NULL.
      '0418_session_recap',
      // The provider/engine data migration's bookkeeping (0419, renumbered from 0417 before landing;
      // docs/provider-engine-contract.md §7.6): two new tables, `provider_engine_migration_run` (one row per
      // execution of the application-layer migration, with
      // a partial unique index allowing one completion marker per version) and `provider_engine_migration_report`
      // (its per-row report, run_id → the run ON DELETE CASCADE, a CHECK on the action, an index on run and
      // id). No existing table, column, constraint, index, function, trigger or type is created, replaced,
      // altered or dropped, and no row is written: the API server fills both when it starts. `task`,
      // `project`, every `project_acceptance_*` object and the six preserved triggers/functions are named
      // nowhere, so it is not another writer of the DONE fence.
      '0419_provider_engine_migration',
      // The two per-session reads that filter `run_event` by type — a share link's counts and a
      // transcript's receipts — get an index to answer them in (0420): one CREATE INDEX on
      // (`session_id`, `type`) WHERE the type is one of the four anything reads by type. Catalog-only:
      // it alters, drops and writes nothing, so no stored row is read or written, and it names no
      // `task`, `session`, `project` or `project_acceptance_*` object and none of the six preserved
      // triggers/functions. No function, trigger, type or constraint is created, replaced or dropped,
      // so it is not another writer of the DONE fence.
      '0420_run_event_session_type_idx',
      // A promotion's next generation is a maximum over its own jobs, and nothing indexed
      // `promotion_id` (0421): one CREATE INDEX on `project_integration_job`(`promotion_id`) WHERE it
      // is not null. Catalog-only like 0420 — nothing is altered, dropped or written, no preserved
      // trigger or function is named, and neither half of the 0177 pair nor any `project_acceptance_*`
      // object is touched.
      '0421_project_integration_job_promotion_idx',
      // When the account owner chose a project's main branch (0422, contract L6): one nullable
      // TIMESTAMPTZ(3) with no default on `project_codebase` (`upstream_ref_chosen_at`) —
      // catalog-only — and one CREATE INDEX on (`owner_id`, `canonical_repo_url`,
      // `upstream_ref_chosen_at` DESC) WHERE it is not null. Only that table is altered; 0270's lock
      // and 0231's config guard are left as they are and name neither. No row is written, no
      // function, trigger, type or constraint is created, replaced or dropped, and `task`,
      // `session`, `project`, every `project_acceptance_*` object and the six preserved
      // triggers/functions are named nowhere, so it is not another writer of the DONE fence.
      '0422_project_codebase_upstream_ref_chosen_at',
      // A landing's task id stops being a foreign key (0423, contract §2.1 revision 12;
      // `docs/landing-session-design.md` §9 item 2): one `DROP CONSTRAINT IF EXISTS
      // "project_integration_job_task_fkey"`, catalog-only. The column, the table, its indexes,
      // its CHECKs and `project_integration_job_terminal_guard` are all left as they are, so the
      // guard that keeps the six preserved objects' DONE fence — and this table's own — is not
      // named. No row is read, written or backfilled: dropping a foreign key removes a rule rather
      // than adding one, and every stored row already satisfies the schema it leaves behind. It
      // names no `task`, `project`, `session` or `project_acceptance_*` object, no function,
      // trigger or type, and no half of the 0177 pair, so nothing this file preserves can move.
      // The task-delete and project-delete paths it unblocks are asserted in
      // `task-delete-integration-job.pg.spec.ts`.
      '0423_project_integration_job_task_history_ref',
      // A landing's source session, and a promotion's task and session, stop being foreign keys
      // too (0424, contract §2.1 and §3.2 revision 12; `docs/landing-session-design.md` §9 item 2):
      // three `DROP CONSTRAINT IF EXISTS` in one transaction — `project_integration_job_session_fkey`,
      // `project_promotion_task_fkey`, `project_promotion_session_fkey` — catalog-only. The columns,
      // both tables, their indexes, their CHECKs and both terminal guards are left as they are. No
      // row is read, written or backfilled: dropping a foreign key removes a rule rather than adding
      // one. Its statements name only `project_integration_job` and `project_promotion`; the RI
      // triggers those keys kept on `task` and `session` are the database's own and go with them,
      // so none of the six preserved triggers/functions, no half of the 0177 pair and no
      // `project_acceptance_*` object is touched, and it is not another writer of the DONE fence.
      // The session-delete, Trash-purge, task-delete and promotion paths it unblocks are asserted
      // in `session-delete-integration-job.pg.spec.ts` and
      // `promotion-delete-integration-job.pg.spec.ts`.
      '0424_integration_job_session_and_promotion_history_refs',
      // A push registration ends with the login session that made it (0425,
      // `docs/push-login-session-design.md`): one nullable UUID column with no default and no
      // constraint on `refresh_token` and on `device_token` (`login_session_id`), catalog-only, and
      // one CREATE INDEX on `refresh_token`(`login_session_id`). Only those two tables are named: no
      // `task`, `session`, `project` or `project_acceptance_*` object nor any of the six preserved
      // triggers/functions, and no function, trigger, type or constraint is created, replaced or
      // dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every
      // stored token and registration reads NULL.
      '0425_login_session_push_binding',
      // Cursor CLI becomes the seventh engine (0426, docs/cursor-runtime-contract.md): 0367's moves for
      // the `cursor` slug. Whatever held it — a key, an account pool or a retired name — takes the first
      // `cursor-N` free in all three, and every stored reference follows: `provider` (and an old OpenCode
      // `model` naming the key) on `session` and `task`, and the rows 0367 rewrote. The `task` UPDATEs
      // write `provider` and `model` only, which no row trigger of `task` lists, so the DONE writer fence
      // (`status`, `completion_fence_revision`) does not fire; the statement-level AFTER UPDATE triggers
      // act on `status`, `run_at`, `project_id` or `list_id`, which it never changes. 0414's
      // `session_engine_check` and `task_engine_check` are dropped and re-added with one more value, which
      // every stored row satisfies. Then a compatibility row on `model_provider` with its CHECK and two
      // triggers, and on `session` one new acquisition guard — a function of its own that reads `runner`
      // FOR SHARE NOWAIT and writes nothing. No `project` or `project_acceptance_*` object, none of the six
      // preserved triggers/functions and neither half of the 0177 pair is named; no row is deleted.
      '0426_cursor_engine',
      // Cursor CLI accounts (0427): 0408's three columns again for Cursor CLI — one nullable TEXT with
      // no default on `workspace` (`cursor_account`), and on `session` one nullable TEXT with no default
      // (`cursor_account`) and one BOOLEAN NOT NULL DEFAULT false (`cursor_account_pinned`), catalog-only
      // as a constant default is — and on `runner`, beside the sign-in relay's `login_at` (0073), one
      // nullable TIMESTAMP(3) (`login_expires_at`) and one nullable TEXT (`login_reason`), neither with a
      // default. Five `ADD COLUMN` statements and nothing else: no index, CHECK, foreign key, function,
      // trigger or type is created or dropped, so it is not another writer of the DONE fence and names
      // none of the six preserved objects; `task`, `project` and `project_acceptance_*` are not named.
      // No INSERT, UPDATE or DELETE: nothing is backfilled.
      '0427_cursor_account',
      // A Cursor API key's last check (0428, docs/cursor-runtime-contract.md §9): two nullable columns on
      // `model_provider` (`key_check_state`, `key_checked_at`) with no default, and two CHECKs every stored
      // row satisfies (the state's three values; both columns NULL or both set) — catalog-only. Only
      // `model_provider` is named: no `task`, `session`, `project` or `project_acceptance_*` object nor
      // any of the six preserved triggers/functions, and no function, trigger or type is created, replaced
      // or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every
      // stored key reads unchecked.
      '0428_model_provider_key_check',
      // A plan job asked for by an administrator for support (0429, contracts/wiki.contract.json
      // `plan.jobs.rebuild`): `wiki_plan_job_trigger_chk` dropped and re-added with one more value,
      // `support`, which every stored row (`space_created` or `owner`) satisfies — inside a DO block that
      // replaces it only while it does not read that value yet. Only `wiki_plan_job` is named: no `task`,
      // `session`, `project` or `project_acceptance_*` object nor any of the six preserved
      // triggers/functions, and no function, trigger or type is created, replaced or dropped, so it is not
      // another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0429_wiki_plan_job_support_trigger',
      // A managed runner mapping's run backend (0430, docs/managed-runner-design.md "Implementation record:
      // Docker backend"): one TEXT NOT NULL column on `managed_runner` (0399's table) with the constant
      // default 'kubernetes' — catalog-only — and a CHECK every stored row satisfies (the two backends).
      // Only `managed_runner` is named: no `task`, `session`, `project` or `project_acceptance_*` object
      // nor any of the six preserved triggers/functions, and no index, function, trigger or type is
      // created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE: every stored mapping reads 'kubernetes'.
      '0430_managed_runner_backend',
      // The recovery check a repair session's turn is owed (0431, S1 of the merge-recovery repair loop):
      // one nullable TIMESTAMP(3) with no default and no constraint on `session`
      // (`merge_repair_turn_ended_at`) — catalog-only. Only that table is altered: no `task`, `project`
      // or `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no
      // function, trigger, type, index or constraint is created, replaced or dropped, so it is not another
      // writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored session reads NULL.
      '0431_session_merge_repair_turn_ended_at',
      // The owner's Done on a recovery whose check found the session already on origin (0432, S3 of the
      // merge-recovery repair loop): `session_merge_receipt_result_check` dropped and re-added with one more
      // value, `MATCHED_BY_CONTENT`, which every stored receipt (one of 0128's four) satisfies — inside a DO
      // block that replaces it only while it does not read that value yet. Only `session_merge_receipt` is
      // named: no `task`, `session`, `project` or `project_acceptance_*` object nor any of the six preserved
      // triggers/functions, and no function, trigger, type or index is created, replaced or dropped, so it is
      // not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0432_session_merge_receipt_matched_by_content',
      // A QUEUED integration job never carries a stop request (0433, docs/project-integration-line-contract.md
      // §2.2 J-T8): the stored QUEUED rows with `cancel_requested_at` are backfilled to CANCELLED with
      // `finished_at` set, the CONFIRMED / RECHECKING promotions they were landing are settled the way
      // M-T10 settles them (CANCELLED, their OPEN INTEGRATION_* items RESOLVED PROMOTION_MOVED_ON), and
      // `project_integration_job_queued_cancel_chk` is added NOT VALID then VALIDATEd. Only
      // `project_integration_job`, `project_promotion` and `project_open_item` are named (all rank 60):
      // no `task`, `session`, `project` or `project_acceptance_*` object and none of the six preserved
      // triggers/functions, and no function, trigger or type is created, replaced or dropped, so it is
      // not another writer of the DONE fence. The two UPDATEs only move rows out of QUEUED / out of the
      // live promotion states, and every statement can run twice.
      '0433_integration_job_queued_cancel',
      // The v2 progress protocol's facts (0434, docs/project-integration-line-contract.md §2.1 revision
      // 12's column list, §2.2 J-T4): seven nullable columns on `project_integration_job` — two text
      // (`progress_protocol`, `step`), one bigint (`push_reported_generation`), one integer (`round`),
      // two TIMESTAMPTZ(3) (`step_started_at`, `output_moved_at`) and one jsonb (`current_check`) — none
      // with a default, and three CHECKs every stored row satisfies (the two closed sets and round ≥ 1),
      // added NOT VALID then VALIDATEd. Only `project_integration_job` is named (rank 60): no `task`,
      // `session`, `project` or `project_acceptance_*` object and none of the six preserved
      // triggers/functions, and no function, trigger or type is created, replaced or dropped, so it is
      // not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored row reads NULL
      // in the new columns, which is exactly "a legacy claim".
      '0434_integration_job_progress_protocol',
      // The commits that moved the upstream under a LAND_PROMOTION (0435, docs/project-integration-line-contract.md
      // §2.1's `upstream_moved_commits`, J-T4's UpstreamMovedCommits interface, J-T13 / M-T12): one
      // nullable jsonb column on `project_integration_job`, no default — catalog-only — and one
      // partial index over the rows J12's next landing asks for (`state = 'ERROR' AND
      // error_code = 'PUSH_OUTCOME_UNKNOWN'`, keyed by owner, serial key and tested sha), which
      // builds over whatever stored rows already have that rare shape and nothing else. Only
      // `project_integration_job` is named (rank 60): no `task`,
      // `session`, `project` or `project_acceptance_*` object and none of the six preserved
      // triggers/functions, and no function, trigger or type is created, replaced or dropped, so it
      // is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored row reads
      // NULL in the new column, which is "this job did not move the upstream" — the ordinary case.
      '0435_integration_job_upstream_moved_commits',
      // Landing sessions (0436, docs/project-integration-line-contract.md §2.9 LS1–LS3, revision 12,
      // design docs/landing-session-design.md §0.1): the `session.kind` discriminator
      // (CONVERSATION | LANDING, added with a constant default and its CHECK added NOT VALID then
      // VALIDATEd), the `project_landing` subject table with its partial unique indexes, and
      // `project_integration_job.landing_id` plus two indexes. It also reserves the `orbit` provider
      // slug exactly as 0426 reserved `cursor`: whatever held it moves to `orbit-N`, every stored
      // dispatch reference follows (session/task `provider`, an OpenCode `model`, task_route_decision,
      // BOUND task_run_request targets, workspace/agent fallback chains and routing lists, user
      // defaultModels, wiki_space maintenance provider), then a built-in `model_provider` guard row
      // with its own CHECK and delete/rename triggers holds the name. The `session` UPDATEs write
      // `provider` and `model` only, which no row trigger of `session` lists, and `task` writes the
      // same two columns, which the DONE writer fence does not list; the statement-level AFTER
      // triggers act on `status`, `run_at`, `project_id` or `list_id`, which neither changes. Tables
      // named: `session`, `task`, `model_provider`, `provider_pool`, `provider_slug_alias`,
      // `task_route_decision`, `task_run_request`, `workspace`, `agent`, `user`, `wiki_space`,
      // `project_landing` and `project_integration_job` (the last two rank 60 children). No
      // `project_acceptance_*` object and none of the six preserved triggers/functions is named or
      // replaced, and neither half of the 0177 pair is touched, so it is not another writer of the
      // DONE fence. `session.kind` is backfilled by its constant default; the provider move rewrites
      // only rows that held the name `orbit`, and every statement can run twice against the result.
      '0436_landing_sessions',
      // Check output, one chunk per row (0437, docs/project-integration-line-contract.md §2.2 J-T4's
      // output route, §2.9 LS2; design docs/landing-session-design.md §8 phase 3): one new table,
      // `project_integration_job_log`, with its unique idempotency key, its page index, its CHECKs
      // (the two check names, positive claim/round/index bounds, a non-negative seq and truncated
      // count, and a 64 KiB chunk ceiling) and a foreign key to `project_integration_job` that
      // cascades. Only `project_integration_job` is named (rank 60): no `task`, `session`,
      // `project` or `project_acceptance_*` object and none of the six preserved triggers/functions,
      // and no function, trigger or type is created, replaced or dropped, so it is not another
      // writer of the DONE fence. No INSERT, UPDATE or DELETE: the table is new and every stored row
      // is one a runner uploads after this lands.
      '0437_integration_job_log',
      // The landing timeline's ledger (0438, docs/project-integration-line-contract.md §2.9
      // LS2/LS4): one new table, `project_integration_job_event`, append-only — its UPDATE/DELETE
      // guard trigger, its unique (job_id, key) identity, its (job_id, claim_generation, round, at,
      // seq) page index, its closed-set CHECKs and a foreign key to `project_integration_job` that
      // cascades (the guard admits exactly that cascade). Only `project_integration_job` is named
      // (rank 60): no `task`, `session`, `project` or `project_acceptance_*` object and none of the
      // six preserved triggers/functions, and no function is created that writes another relation —
      // the one function here raises and writes nothing — so it is not another writer of the DONE
      // fence. No INSERT, UPDATE or DELETE: the table is new and every stored row is one a landing
      // door appends after this lands.
      '0438_project_integration_job_event',
      // The owner's item about a landing whose runner stopped reporting (0439,
      // docs/project-integration-line-contract.md §4.6 X-E5): three CHECKs on `project_open_item`
      // rewired — `project_open_item_kind_chk` admits `LANDING_LEASE_EXPIRED`,
      // `project_open_item_resolution_chk` admits `JOB_MOVED_ON`, and
      // `project_open_item_owner_only_chk` lists the new kind among the owner-only ones. Only
      // `project_open_item` is named (rank 60): no `task`, `session`, `project` or
      // `project_acceptance_*` object and none of the six preserved triggers/functions, and no
      // function, trigger or type is created, replaced or dropped, so it is not another writer of
      // the DONE fence. No INSERT, UPDATE or DELETE: the constraints are catalog-only, re-checked
      // against rows every one of which already satisfies the widened sets, and the one partial
      // index (`project_open_item_lease_job_open_idx`) is built over the OPEN lease items that
      // exist — the kind is new and each claim has one. Every statement can run twice.
      '0439_landing_lease_expired',
      // The engines whose Default a runner's owner removed from Orbit (0440): one `ADD COLUMN` on
      // `runner`, `default_removed` TEXT[] NOT NULL with a constant default, catalog-only. Read
      // against every claim above: `runner` is none of the preserved relations, so no `task`,
      // `session`, `project` or `project_acceptance_*` object is named and the 0177 pair and every
      // stored task and criterion row are out of its reach. No function, trigger, type or constraint
      // is created, replaced or dropped, so it is not another writer of the DONE fence and names none
      // of the six preserved objects. No INSERT, UPDATE or DELETE: every stored runner reads as one
      // whose every Default is listed and used, and a removal is written only when somebody asks.
      '0440_runner_default_removed',
      // The candidates `GET /projects` classifies itself (0441): one new table,
      // `project_rollup_candidate`, with no unique key and no foreign key, its (owner_id, task_id)
      // index, three new trigger functions and four statement triggers — AFTER INSERT and AFTER
      // UPDATE on `task`, AFTER DELETE and AFTER UPDATE on `task_dependency`. Read against every claim
      // above: it names `task` and `task_dependency`, which are preserved, only to hang AFTER triggers
      // on them and to READ them; every function it creates writes `project_rollup_candidate` and
      // nothing else, so no preserved row is written, dropped or altered, no column, constraint or
      // type of `task` changes, and neither 0177 relation, `task_executable_acceptance_pair` nor any
      // `project_acceptance_*` object is named. None of the six preserved triggers/functions is named
      // or replaced and the DONE writer fence is untouched, so it is not another writer of it. Its one
      // INSERT seeds the new table from a read of `task` and `task_dependency`.
      '0441_project_rollup_candidate',
      // The runner dispatch pause (0442, docs/runner-link-design.md §11.1, §11.3): one new table,
      // `dispatch_pause`, of at most one row (`dispatch_pause_one_row_chk`, `id` = 1) with no foreign
      // key — `updated_by_id` names an administrator by id only. Read against every claim above: no
      // `task`, `session`, `project` or `project_acceptance_*` object is named, the 0177 pair and every
      // stored task and criterion row are out of its reach, and no function, trigger or type is
      // created, replaced or dropped, so it is not another writer of the DONE fence and names none of
      // the six preserved objects. No INSERT, UPDATE or DELETE: no row means the pause is off, and the
      // row is written only when an administrator switches it. Every statement can run twice.
      '0442_dispatch_pause',
      // The runner link's connection tokens (0443, docs/runner-link-design.md §6.2): two new tables —
      // `tenant_cell`, the cell directory, with a CHECK naming its one cell and a foreign key to `user`
      // that cascades, and `runner_link_revocation`, with a reason CHECK, two indexes and no foreign
      // key — and one trigger function with its AFTER DELETE OR UPDATE OF "token_hash" trigger on
      // `runner`. Read against every claim above: `runner` and `user` are none of the preserved
      // relations, so no `task`, `session`, `project` or `project_acceptance_*` object is named and
      // the 0177 pair and every stored task and criterion row are out of its reach. The function writes
      // `runner_link_revocation` and nothing else, and names none of the six preserved
      // triggers/functions, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE runs: both tables start empty, and the trigger records only changes made after it.
      '0443_runner_link_token',
      // Runner presence (0444, docs/runner-link-design.md §5.7, §6.5): one new UNLOGGED table,
      // `runner_presence`, keyed by `runner_id` with a foreign key to `runner` that cascades and a CHECK
      // on `link_state`. Read against every claim above: `runner` is none of the preserved relations,
      // so no `task`, `session`, `project` or `project_acceptance_*` object is named and the 0177 pair
      // and every stored task and criterion row are out of its reach. No function, trigger or type is
      // created, replaced or dropped, so it names none of the six preserved triggers/functions and is
      // not another writer of the DONE fence. No INSERT, UPDATE or DELETE: the table starts empty and
      // only heartbeats write it.
      '0444_runner_presence',
      // The runner link request id a session was claimed under (0445, docs/runner-link-design.md §5.6):
      // one nullable TEXT column, `session.claim_request_id`, added with IF NOT EXISTS and no default,
      // read and written only by the claim (QueueService.trySessionClaim). Read against every claim
      // above: `session` gains a column and nothing of it changes — no CHECK, no index, no constraint,
      // no trigger — and no `task`, `project` or `project_acceptance_*` object is named, so the 0177
      // pair and every stored task and criterion row are out of its reach. No function or trigger is
      // created, and no INSERT, UPDATE or DELETE runs: every existing session reads NULL there.
      '0445_session_claim_request_id',
      // The runner link's cut-over switch, RUNNER_LINK_REQUIRED (0446, docs/runner-link-design.md §11.3,
      // §11.4): one new table, `runner_link_switch`, of at most one row (`runner_link_switch_one_row_chk`,
      // `id` = 1) with no foreign key — `updated_by_id` names an administrator by id only. Read against
      // every claim above: no `task`, `session`, `project` or `project_acceptance_*` object is named, the
      // 0177 pair and every stored task and criterion row are out of its reach, and no function, trigger
      // or type is created, replaced or dropped, so it is not another writer of the DONE fence and names
      // none of the six preserved objects. No INSERT, UPDATE or DELETE: no row means the switch is off,
      // and the row is written only when an administrator switches it. Every statement can run twice.
      '0446_runner_link_switch',
      // What a link heartbeat needs to answer from runner_presence alone (0447, docs/runner-link-design.md §5.7,
      // §6.5): two columns on the UNLOGGED `runner_presence` of 0444, `changes` (BIGINT NOT NULL DEFAULT 0) and
      // `reconciled_at` (nullable TIMESTAMP(3)), each added with IF NOT EXISTS. Read against every claim above:
      // `runner_presence` is none of the preserved relations, and no `task`, `session`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion row are out of
      // its reach. No function, trigger or type is created, replaced or dropped, so it names none of the six preserved
      // objects and is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: a constant default rewrites
      // nothing, and every row reads 0 and NULL until a heartbeat writes it.
      '0447_runner_presence_reconcile',
      // The turn a runner link inbox fetch handed out, by the fetch's request id (0448, docs/runner-link-design.md
      // §5.6): two nullable columns on `session`, `inbox_request_id` (TEXT) and `inbox_request_turn_id` (UUID), each
      // added with IF NOT EXISTS and no default, written and read only by the inbox (RunnerApiController.dequeueTurn)
      // under its session lock. Read against every claim above: `session` gains two columns and nothing of it changes —
      // no CHECK, no index, no constraint, no foreign key, no trigger names them — and no `task`, `project` or
      // `project_acceptance_*` object is named, so the 0177 pair and every stored task and criterion row are out of its
      // reach. No function or trigger is created, and no INSERT, UPDATE or DELETE runs: every session reads NULL there.
      '0448_session_inbox_request',
      // The apiserver processes of the deployment, as each reports itself (0449, realtime/control-plane-leader.ts,
      // runners/runner-presence.ts): one new table, `apiserver_process`, created with IF NOT EXISTS — a UUID key, three
      // TIMESTAMP(3) columns, no foreign key — written by each apiserver process for itself and read by the reaper.
      // Read against every claim above: no `task`, `session`, `project` or `project_acceptance_*` object is named, so the
      // 0177 pair and every stored task and criterion row are out of its reach, and no function, trigger or type is
      // created, replaced or dropped, so it names none of the six preserved objects and is not another writer of the
      // DONE fence. No INSERT, UPDATE or DELETE: the table starts empty, and each process writes its own row once it runs.
      '0449_apiserver_process',
      // What a mass disconnection of runners leaves behind (0450, realtime/reaper.service.ts, runners/runner-presence.ts):
      // one nullable TIMESTAMP(3) column on the UNLOGGED `runner_presence`, `lost_at`, added with IF NOT EXISTS and no
      // default, and one new table, `runner_mass_disconnect`, created with IF NOT EXISTS — a BIGSERIAL key, two TIMESTAMP(3)
      // ends of a span, two counts, two timestamps, an index on `lost_to`, no foreign key — written and read by the reaper
      // alone. Read against every claim above: no `task`, `session`, `project` or `project_acceptance_*` object is named,
      // so the 0177 pair and every stored task and criterion row are out of its reach, and no function, trigger or type is
      // created, replaced or dropped, so it names none of the six preserved objects and is not another writer of the DONE
      // fence. No INSERT, UPDATE or DELETE: `lost_at` reads NULL and the table starts empty.
      '0450_runner_mass_disconnect',
      // What each apiserver kept in its memory, kept on the rows instead (0451, sessions/recap.ts, push/push.service.ts):
      // three nullable TIMESTAMP(3) columns on `session` (`recap_claimed_at`, `alerted_approval_at`, `agent_notified_at`)
      // and one on `user` (`agent_notified_at`), each added with IF NOT EXISTS, no default and no constraint — catalog-only.
      // Only those two tables are altered, and neither is a preserved relation: no `task`, `project` or
      // `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no function, trigger,
      // type, index or constraint is created, replaced or dropped, so it is not another writer of the DONE fence. No
      // INSERT, UPDATE or DELETE: every stored session and account reads NULL.
      '0451_recap_alert_notify_claims',
      // The data layer of landing observation and delivery mode (0453, docs/project-integration-line-contract.md
      // §10.4): five nullable columns on `task` (`delivered_sha` and `delivered_base_sha` CHAR(40), `delivered_branch`
      // TEXT, `delivered_session_id` UUID with no foreign key, `delivered_at` TIMESTAMPTZ(3)), each added with IF NOT
      // EXISTS, no default and no constraint — so, like 0298 and 0346, it ALTERs the table the 0177 pair lives on and
      // reaches no stored row, and `task.acceptance_command`, `task.acceptance_expected_exit_code`,
      // `task_executable_acceptance_pair` and `task_completion_criterion` are not named. On `project_codebase`,
      // `delivery_mode` (TEXT NOT NULL with a constant default) and `delivery_mode_chosen_at`, and two new CHECKs; on
      // `project_integration_job`, `observations` (JSONB), its kind, state and phase CHECKs rewritten wider, and one
      // partial unique index; on `project_open_item`, its kind, resolution, owner-only and handling-kind CHECKs
      // rewritten wider. Every widened set admits every stored value, and the two new CHECKs hold on every stored
      // binding, which reads PLATFORM. No function, trigger or type is created, replaced or dropped, so it is not
      // another writer of the DONE fence and names none of the six preserved objects; `session`, `project` and every
      // `project_acceptance_*` object are named nowhere. No INSERT, UPDATE or DELETE.
      '0453_landing_observation_delivery_mode',
      // Who pressed Merge, kept with the operation it queued (0454, §10.6 O-R3): one nullable TEXT column on
      // `session` (`merge_requested_by`), added with IF NOT EXISTS, no default and no constraint — catalog-only.
      // Only `session` is altered, which is not a preserved relation: no `task`, `project` or `project_acceptance_*`
      // object nor any of the six preserved triggers/functions is named, and no function, trigger, type, index or
      // constraint is created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE
      // or DELETE: every stored session reads NULL.
      '0454_session_merge_requested_by',
      // Where an `orbit register` came from (0455, runner-api/runner-api.controller.ts deviceStart, runners/runners.service.ts
      // getDeviceEnrollment): one nullable TEXT column on `device_enrollment`, `requester_ip`, added with IF NOT EXISTS, no
      // default and no constraint — catalog-only. Only that table is altered, and it is not a preserved relation: no
      // `task`, `session`, `project` or `project_acceptance_*` object nor any of the six preserved triggers/functions is
      // named, and no function, trigger, type, index or constraint is created, replaced or dropped, so it is not another
      // writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored enrollment reads NULL.
      '0455_device_enrollment_requester_ip',
      // The single-task create card's "Create and start" (0456, sessions/sessions.service.ts decideApproval,
      // runner-api/runner-api.controller.ts pollApproval): one BOOLEAN NOT NULL column with a constant default on
      // `approval`, `start_after_create`, added with IF NOT EXISTS — catalog-only. Only that table is altered, and it
      // is not a preserved relation: no `task`, `session`, `project` or `project_acceptance_*` object nor any of the
      // six preserved triggers/functions is named, and no function, trigger, type, index or constraint is created,
      // replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored
      // approval reads false.
      '0456_approval_start_after_create',
      // A machine's first workspace made from the conversation (0457, docs/first-workspace-contract.md): `runner` gains
      // `register_dir` and the four `dir_probe_*` columns of a one-slot relay (TEXT, TEXT, TEXT, TIMESTAMP(3), JSONB, all
      // nullable, no default), `workspace` gains `auto_create_work_dir` and `session` `created_workspace` (BOOLEAN NOT
      // NULL DEFAULT false: a constant default, so no table is rewritten), each added with IF NOT EXISTS. `session` is
      // altered, which is not a preserved relation; no `task`, `project` or `project_acceptance_*` object nor any of the
      // six preserved triggers/functions is named, and no function, trigger, type, index or constraint is created,
      // replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored
      // runner reads NULL in each new column, and every workspace and session false.
      '0457_first_workspace_in_conversation',
      // Wakeup loops held by the control plane (0458, docs/long-running-loop-contract.md §1): a new table,
      // `session_wakeup_loop`, with its own CHECKs, a foreign key to `session` and one partial unique index;
      // on `session_scheduled_wakeup`, one nullable UUID column `loop_id` added with IF NOT EXISTS, its
      // foreign key to the new table, 0264's one-pending key dropped and created again narrowed to
      // `loop_id IS NULL`, one more partial unique index and one partial index. `session` is only pointed
      // at; no `task`, `project` or `project_acceptance_*` object nor any of the six preserved
      // triggers/functions is named, and no function, trigger or type is created, replaced or dropped, so it
      // is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored wakeup reads
      // `loop_id` NULL, which is exactly what the narrowed key held before.
      '0458_session_wakeup_loop',
      // A background job's stall wake (0459, runner-api/background-job-wake.ts): `background_job_wake`, the table 0262
      // created, has its own `background_job_wake_trigger_check` dropped and added back under the same name, widened by
      // 'stall' — every stored row reads 'exit' or 'output' — and gains `elapsed_ms` and `idle_ms` (BIGINT) and
      // `last_output_at` (TIMESTAMPTZ(3)), nullable with no default, each added with IF NOT EXISTS. Only that table is
      // altered, and it is not a preserved relation: no `task`, `session`, `project` or `project_acceptance_*` object
      // nor any of the six preserved triggers/functions is named, and no function, trigger, type or index is created,
      // replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: adding the
      // CHECK back reads the stored wakes to validate them, and every one reads NULL in each new column.
      '0459_background_job_wake_stall',
      // The wakes delivered to a conversation, found by that conversation (0460, projects/coordinator-delivery-card.ts):
      // one partial index on `project_coordinator_wake` (`session_id` WHERE status = 'DELIVERED'), created IF NOT EXISTS.
      // That table is not a preserved relation; no `task`, `session`, `project` or `project_acceptance_*` object nor any
      // of the six preserved triggers/functions is named, and no column, function, trigger, type or constraint is created,
      // replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0460_coordinator_wake_delivered_session',
      // Which country a runner's Claude connection to Anthropic comes out in (0461, docs/claude-region-check-contract.md
      // §4, §7; runners/runner-region.ts): `runner` gains `region` (JSONB) and `region_check_requested_at` (TIMESTAMP(3)),
      // both nullable with no default and added with IF NOT EXISTS — catalog-only. Only `runner` is altered, and it is not
      // a preserved relation: no `task`, `session`, `project` or `project_acceptance_*` object nor any of the six
      // preserved triggers/functions is named, and no function, trigger, type, index or constraint is created, replaced
      // or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored runner reads
      // NULL in both.
      '0461_runner_region',
      // Drive' storage layer (0462, docs/drive-design.md §2.1; files/files.service.ts): a new table
      // `file_blob` (sha256 primary key, size_bytes, storage, last_referenced_at, with three CHECKs) holds one row per
      // stored content; `attachment` gains seven nullable columns (sha256 with a foreign key to file_blob ON DELETE
      // RESTRICT and an index, retention, expires_at, expired_at, pinned_at, file_bundle_id, evidence_id), `data` drops
      // NOT NULL, and attachment_bytes_present requires `data` or `sha256`. Neither table is a preserved relation: no
      // `task`, `session`, `project` or `project_acceptance_*` object nor any of the six preserved triggers/functions is
      // named, and no function, trigger or type is created, replaced or dropped, so it is not another writer of the DONE
      // fence. No INSERT, UPDATE or DELETE: every stored attachment keeps its bytes in `data`.
      '0462_file_blob',
      // A workspace the owner left out of its wiki (0463, docs/mocks/wiki/38-workspaces; wiki/wiki-workspaces.ts): one
      // nullable column `wiki_space_workspace.left_out_at`. Not a preserved relation: no `task`, `session`, `project`
      // or `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no function,
      // trigger, type, index or constraint is created, replaced or dropped, so it is not another writer of the DONE
      // fence. No INSERT, UPDATE or DELETE: every binding stays in its space.
      '0463_wiki_workspace_left_out',
      // Drive' label (0464, docs/drive-design.md §2.3): one nullable column on `attachment`, which is not a
      // preserved relation. No `task`, `session`, `project` or `project_acceptance_*` object nor any of the six preserved
      // triggers/functions is named, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0464_attachment_label',
      // Drive' test report summary (0465, docs/drive-design.md §2.5): one nullable JSONB column on
      // `attachment`, which is not a preserved relation. No `task`, `session`, `project` or `project_acceptance_*` object
      // nor any of the six preserved triggers/functions is named, so it is not another writer of the DONE fence. No
      // INSERT, UPDATE or DELETE.
      '0465_attachment_test_report_summary',
      // 0466 is Drive' retention (docs/drive-design.md §2.8): three nullable columns on `file_blob`, two
      // partial indexes on `attachment`, and one UPDATE that gives the rows `file_upload` wrote before it, cited by a version
      // already let go of, the `expires_at` they would have had, reading the ledger's revisions and decisions and writing
      // neither. No ledger table is written,
      // and none of the six preserved triggers/functions is named, so it is not another writer of the DONE fence.
      '0466_file_retention',
      // 0467 widens `project_coordinator_wake_event_chk` by `TASK_RUN_STOPPED` and changes nothing else: no row is
      // written, and no `task`, `session`, ledger table or preserved trigger/function is named, so it is not another
      // writer of the DONE fence.
      '0467_task_run_stopped_wake',
      // 0468 is one `CREATE INDEX ... IF NOT EXISTS`, a partial btree beside `task_completion_evidence`: an index is a new
      // relation of its own, not a rewrite of the table, as with 0283. No row is written, and nothing is altered or dropped, so
      // the ledger stays append-only and this is not another writer of the DONE fence.
      '0468_evidence_cites_files_idx',
      // 0469 adds `project.reopened_at` and `reopened_facts`, both NULL on every existing row, and two CHECKs on
      // those columns alone: no row is written, and no `task`, `session`, ledger table or preserved trigger/function
      // is named, so it is not another writer of the DONE fence.
      '0469_project_owner_reopen',
      // 0470 widens `wiki_changeset_op_verification_evidence_chk` by `second_hand` and changes nothing else: no row is
      // written, `wiki_changeset_op` is not a preserved relation, and no `task`, `session`, ledger table or preserved
      // trigger/function is named, so it is not another writer of the DONE fence.
      '0470_wiki_verification_second_hand',
      // A nullable column for what an op's note was, and a CHECK of its shape: nothing to preserve, no row written.
      '0471_wiki_op_prompted_by',
      // A nullable column saying which session wrote a note, and its index: nothing to preserve, no row written.
      '0472_wiki_note_session',
      // 0473 widens four int4 counts of `usage` to bigint. `usage` is not a preserved relation, every value keeps its
      // value, and no `task`, `session`, ledger table or preserved trigger/function is named, so it is not another writer
      // of the DONE fence.
      '0473_usage_token_counts_bigint',
      // 0474 is the abandoned-checkout table and one nullable column on `session` (`commit_action`, with a CHECK on its
      // two values). `abandoned_checkout` is a new relation with its own primary key, a unique `session_id` and no
      // trigger; `session` is not a preserved relation (nothing here names `task`, `project` or `project_acceptance_*`,
      // and no column any preserved trigger reads is touched), and no function, trigger or type is created, replaced or
      // dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored session reads
      // NULL in the new column, and the new table starts empty.
      '0474_abandoned_checkout',
      // 0475 is one new table, `wiki_doc_section_version` (the versions a rewritten section keeps, contract
      // `docs.versions`), with its own primary key, CHECKs, a foreign key to `wiki_space` and two indexes, all created IF NOT
      // EXISTS. It is not a preserved relation, no `task`, `session`, `project` or `project_acceptance_*` object nor any of
      // the six preserved triggers/functions is named, and no function, trigger or type is created, replaced or dropped, so
      // it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: the table starts empty.
      '0475_wiki_doc_section_version',
      // 0476 is the wiki chat's session: a nullable `session.wiki_chat_space_id` and a guard
      // (`session_wiki_chat_space_guard`, BEFORE UPDATE OF that one column, which raises and writes nothing),
      // `CHAT_UPSTREAM` admitted by three CHECKs on `session`'s SOURCE columns (added back NOT VALID; 0479 validates
      // them), and a nullable `conversation_turn.wiki_context`, all in one DO statement that takes both tables' locks
      // in short tries and writes no row. Neither table is a preserved relation, nothing here names `task`, `project`
      // or `project_acceptance_*`, and the one function it creates writes no row, so it is not another writer of the
      // DONE fence. No INSERT, UPDATE or DELETE: every stored row reads NULL in both new columns.
      '0476_wiki_chat_session',
      // 0477 widens `wiki_job_kind_chk` by `docs_follow` and replaces `wiki_job_space_running_key` with two partial unique
      // indexes over the same table (contract `jobs.onePerSpace`'s exception for the follow job), all in one DO statement
      // that takes wiki_job's lock in short tries and writes no row. `wiki_job` is not a preserved relation, no `task`,
      // `session`, `project` or `project_acceptance_*` object nor any of the six preserved triggers/functions is named,
      // and no function, trigger or type is created, replaced or dropped, so it is not another writer of the DONE fence.
      // No INSERT, UPDATE or DELETE: every stored job satisfies both as it stands.
      '0477_wiki_docs_follow',
      // 0478 adds one nullable jsonb column to `session` (`engine_usage_totals`, the engine's running totals as last
      // booked) and nothing else. `session` is not a preserved relation, no column any preserved trigger reads is
      // touched, and no function, trigger, type or constraint is created, replaced or dropped, so it is not another
      // writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored session reads NULL in it.
      '0478_session_engine_usage_totals',
      // 0479 finishes 0476: it validates the three SOURCE CHECKs 0476 added back NOT VALID and builds the partial
      // `session_wiki_chat_space_idx` CONCURRENTLY (dropping a leftover one first). `session` is not a preserved
      // relation, no column any preserved trigger reads is touched, and no function, trigger, type or constraint is
      // created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0479_wiki_chat_session_checks_index',
      // 0480 adds one nullable jsonb column to `managed_runner` (`volume_measurement`, the data volume as its backend
      // last measured it) and nothing else. `managed_runner` is not a preserved relation, no `task`, `session`, `project`
      // or `project_acceptance_*` object nor any preserved trigger/function is named, and no function, trigger, type or
      // constraint is created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE: every stored mapping reads NULL in it.
      '0480_managed_runner_volume_measurement',
      // A nullable column for what a wiki model call was made from, and a CHECK of its shape: nothing to preserve, no row
      // written. One DO statement takes wiki_model_request's lock in short tries and adds both, the CHECK NOT VALID;
      // after a COMMIT, a VALIDATE reads the stored rows under SHARE UPDATE EXCLUSIVE.
      '0482_wiki_model_request_material',
      // 0483 is one new table, `wiki_chat_draft` (a wiki chat's cards and the owner's presses, contract `chat.drafts`),
      // with its own primary key, CHECKs, a foreign key to `wiki_space` and five indexes, all created IF NOT EXISTS, and no
      // DO block. It is not a preserved relation, no `task`, `session`, `project` or `project_acceptance_*` object nor any of
      // the six preserved triggers/functions is named, and no function, trigger or type is created, replaced or dropped, so
      // it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: the table starts empty.
      '0483_wiki_chat_draft',
      // 0484 makes the Open list's data version cheap: a new `open_list_epoch` table, four
      // statement-level bump functions (`open_list_bump_owner`, `open_list_bump_via_project`,
      // `open_list_bump_via_session`, `open_list_bump_session`), their triggers on 29 tables
      // (including `task`, `session` and `conversation_turn`), three indexes on `session`, and a
      // nullable `task_completion_evidence.review_turn_at`, backfilled once from the matching
      // review turn and thereafter stamped by a trigger on `conversation_turn` inserts. The bump
      // triggers write `open_list_epoch`, never the table they are on, and the one UPDATE writes
      // `review_turn_at` alone: no preserved row or column is touched, none of the six preserved
      // triggers/functions is named or replaced, and no preserved object is dropped, so it is not
      // another writer of the DONE fence.
      '0484_open_list_epoch',
      // 0485 adds two nullable columns to `session` (`last_user_from_session_id`, `last_user_from_title`: who sent the
      // message the row previews) in one DO statement that takes the table's lock in short tries, and nothing else.
      // `session` is not a preserved relation, no column any preserved trigger reads is touched, and no function,
      // trigger, type or constraint is created, replaced or dropped, so it is not another writer of the DONE fence. No
      // INSERT, UPDATE or DELETE: every stored session reads NULL in both.
      '0485_session_last_user_from',
      // 0486 (the wiki's Trash) adds five columns, a CHECK and a partial index to `wiki_space` alone, in one DO block that
      // asks for the table's lock 2 s at a time. It is not a preserved relation, no `task`, `session`, `project` or
      // `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no function, trigger or
      // type is created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0486_wiki_space_trash',
      // 0487 spreads 0484's Open-list counters over several `open_list_epoch` rows so that writers never queue on one: a
      // new sequence `open_list_epoch_shard_seq`, a new function `open_list_bump`, and CREATE OR REPLACE of 0484's four
      // bump functions to call it. No table, column, constraint or trigger is created, altered or dropped; the functions
      // write `open_list_epoch` alone, no preserved row or column is touched, and none of the six preserved
      // triggers/functions is named or replaced, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE runs at apply time.
      '0487_open_list_epoch_shards',
      // 0488 (an amend answering a challenge) adds two nullable columns to `wiki_changeset_op`
      // (`answers_challenge`, a history reference with no foreign key, and `answered_by`) and three CHECKs, and
      // nothing else. It is not a preserved relation, no `task`, `session`, `project` or `project_acceptance_*`
      // object nor any of the six preserved triggers/functions is named, and no function, trigger or type is
      // created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE: every stored op reads NULL in both columns and satisfies the CHECKs as it stands.
      '0488_wiki_op_answers_challenge',
      // 0489 is two new tables for the Feishu bot integration (docs/feishu-bot-design.md §4.1): `feishu_app`, each account's
      // own app, with its primary key, two unique indexes (owner_id, app_id), CHECKs and foreign keys to `user` (ON DELETE
      // CASCADE) and `workspace` (ON DELETE SET NULL), and `feishu_deployment_setting`, the administrators' switch, of at
      // most one row (`feishu_deployment_setting_one_row_chk`, `id` = 1) with no foreign key. Neither is a preserved
      // relation, no `task`, `session`, `project` or `project_acceptance_*` object nor any of the six preserved
      // triggers/functions is named, and no function, trigger or type is created, replaced or dropped, so it is not another
      // writer of the DONE fence. No INSERT, UPDATE or DELETE: both tables start empty.
      '0489_feishu_app',
      // 0491 adds one nullable JSONB column to `session` (`last_user_from_orbit`: that Orbit wrote the message the row
      // previews, with the notification card its line is written from) in one DO statement that takes the table's lock
      // in short tries, and nothing else. `session` is not a preserved relation, no column any preserved trigger reads
      // is touched, and no function, trigger, type or constraint is created, replaced or dropped, so it is not another
      // writer of the DONE fence. No INSERT, UPDATE or DELETE: every stored session reads NULL.
      '0491_session_last_user_from_orbit',
      // 0492 is two new tables for the Feishu bot integration (docs/feishu-bot-design.md §4.4, §7.1): `feishu_inbound_event`,
      // the inbound inbox, unique on (app_id, event_id), and `feishu_link`, each replica's connection of each app, keyed
      // (app_id, replica_id); both reference `feishu_app` (app_id) ON DELETE CASCADE, with CHECKs and one partial index.
      // Neither is a preserved relation, no `task`, `session`, `project` or `project_acceptance_*` object nor any of the
      // six preserved triggers/functions is named, and no function, trigger or type is created, replaced or dropped, so
      // it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE: both tables start empty.
      '0492_feishu_inbound_event',
      // 0493 adds one BOOLEAN NOT NULL DEFAULT false column to `session` (`prompt_by_orbit`: that the platform wrote
      // the session's opening prompt) in one DO statement that takes the table's lock in short tries, and nothing
      // else. `session` is not a preserved relation, no column any preserved trigger reads is touched, and no
      // function, trigger, type or constraint is created, replaced or dropped, so it is not another writer of the
      // DONE fence. No INSERT, UPDATE or DELETE: a constant default is a catalog change, every stored session reads
      // false.
      '0493_session_prompt_by_orbit',
      // 0494 is one new table for the Feishu bot integration (docs/feishu-bot-design.md §5.1): `feishu_connect_code`, the
      // owner-identity codes, with its primary key, a unique index on code_hash, indexes on owner_id and expires_at, one
      // CHECK, and a foreign key to `user` (ON DELETE CASCADE). It is not a preserved relation, no `task`, `session`,
      // `project` or `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no
      // function, trigger or type is created, replaced or dropped, so it is not another writer of the DONE fence. No
      // INSERT, UPDATE or DELETE: the table starts empty.
      '0494_feishu_connect_code',
      // 0495 is one new table for the Feishu bot integration (docs/feishu-bot-design.md §6.2): `feishu_message`, the alert
      // cards sent to an app's owner, with its primary key, unique indexes on (app_id, collapse_key) and message_id,
      // indexes on session_id, open_item_id and owner_id, four CHECKs, and foreign keys to `user` and `feishu_app` (ON
      // DELETE CASCADE). session_id names a session without a foreign key. It is not a preserved relation, no `task`,
      // `session`, `project` or `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and
      // no function, trigger or type is created, replaced or dropped, so it is not another writer of the DONE fence. No
      // INSERT, UPDATE or DELETE: the table starts empty.
      '0495_feishu_message',
      // 0496 is one new table for the Feishu bot integration (docs/feishu-bot-design.md §8.1): `feishu_chat_route`, the
      // group chats an account connected, with its primary key, unique indexes on (app_id, chat_id) and ticket_hash,
      // indexes on owner_id and workspace_id, five CHECKs, and foreign keys to `user`, `feishu_app` (app_id) and
      // `workspace` (all ON DELETE CASCADE). It is not a preserved relation, no `task`, `session`, `project` or
      // `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no function, trigger
      // or type is created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE: the table starts empty.
      '0496_feishu_chat_route',
      // 0497 adds one TEXT NOT NULL DEFAULT 'cost' column to `workspace` (`model_routing_optimize_for`: what model
      // routing optimizes for) and one CHECK on it (`workspace_model_routing_optimize_for_check`: cost, balance or
      // intelligence), and nothing else. `workspace` is not a preserved relation, no `task`, `session`, `project` or
      // `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no function,
      // trigger or type is created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT,
      // UPDATE or DELETE: a constant default is a catalog change, every stored workspace reads 'cost'.
      '0497_model_routing_optimize_for',
      // 0498 replaces one CHECK of `feishu_message` (docs/feishu-bot-design.md §6.2, task F1-5): status gains CLOSED. It
      // is not a preserved relation, no `task`, `session`, `project` or `project_acceptance_*` object nor any of the six
      // preserved triggers/functions is named, and no function, trigger or type is created, replaced or dropped, so it is
      // not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0498_feishu_message_closed',
      // 0499 is one new table for the Feishu bot integration (docs/feishu-bot-design.md §7.3, task F2-3):
      // `feishu_thread`, the Feishu message chains that belong to a session, with its primary key, a unique index on
      // (app_id, chat_id, root_message_id), indexes on (session_id, last_spoken_at) and owner_id, one CHECK and foreign
      // keys to `user` and `feishu_app` (app_id, both ON DELETE CASCADE); and `activity_credential_chk` replaced so
      // credential_kind may also be FEISHU. Neither is a preserved relation, no `task`, `session`, `project` or
      // `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no function, trigger
      // or type is created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE.
      '0499_feishu_thread',

      // 0500 adds three nullable columns and one CHECK to `approval` (docs/feishu-bot-design.md §7.2, task F2-1): the
      // credential an approval's decision came in by, and the Feishu clicker and card when that was a Feishu card. It is
      // not a preserved relation, no `task`, `session`, `project` or `project_acceptance_*` object nor any of the six
      // preserved triggers/functions is named, and no function, trigger or type is created, replaced or dropped, so it
      // is not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0500_approval_decided_via',
      // 0501 is one new table for the Feishu bot integration (docs/feishu-bot-design.md §7.5, task F2-4):
      // `feishu_outbox`, a session's replies on their way back to Feishu, with its primary key, a unique index on
      // turn_id, a partial index on due_at, indexes on (session_id, created_at), owner_id and app_id, two CHECKs and
      // foreign keys to `user` and `feishu_app` (app_id, both ON DELETE CASCADE). It is not a preserved relation, no
      // `task`, `session`, `project` or `project_acceptance_*` object nor any of the six preserved triggers/functions is
      // named, and no function, trigger or type is created, replaced or dropped, so it is not another writer of the DONE
      // fence. No INSERT, UPDATE or DELETE.
      '0501_feishu_outbox',
      // 0502 adds three nullable columns and a CHECK to `conversation_turn` (`external_sender_*`: who outside Orbit sent
      // the turn, a Feishu group's member — docs/feishu-bot-design.md §8.2, task F3-5) and two nullable columns and a
      // CHECK to `session` (`last_user_from_external_*`, beside 0485's), in one DO statement that takes the locks in short
      // tries, then validates both CHECKs. Neither is a preserved relation, no column any preserved trigger reads is
      // touched, and no function, trigger or type is created, replaced or dropped, so it is not another writer of the DONE
      // fence. No INSERT, UPDATE or DELETE: every stored turn and session reads NULL in all five.
      '0502_conversation_turn_external_sender',
      // 0503 is one new table, `owner_request` (an agent session asking the account owner to act: a decision, a secret,
      // a manual step or a confirmation), with its primary key, a unique index on (asked_by_session_id,
      // client_request_id), an index on (owner_id, state, created_at), a partial index on expires_at, four CHECKs and a
      // foreign key to `user` (ON DELETE CASCADE). It is not a preserved relation, no `task`, `session`, `project` or
      // `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no function, trigger
      // or type is created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE: the table starts empty.
      '0503_owner_request',
      // 0504 adds one nullable column to `watch_delivery` (`owner_request_id`, a foreign key to `owner_request` ON DELETE
      // CASCADE), rewrites `watch_delivery_kind_chk` and `watch_delivery_kind_shape_chk` whole with an OWNER_REQUEST kind
      // added and nothing removed, adds one CHECK tying that kind to the column and one partial unique index on it. Neither
      // table is a preserved relation, no `task`, `session`, `project` or `project_acceptance_*` object nor any of the six
      // preserved triggers/functions is named, and no function, trigger or type is created, replaced or dropped, so it is
      // not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '0504_owner_request_delivery',
      // 0505 adds run-item request columns/index and widens request/approval CHECKs only.
      // No completion ledger, DONE fence, preserved trigger or function is changed.
      '0505_run_item_requests',
      // 0506 adds owner_request_secret and account_secret only. No completion ledger, DONE fence,
      // preserved trigger or function is changed, and there is no INSERT, UPDATE or DELETE.
      '0506_owner_request_secret',
      // 0507 only replaces the confirmation-review end trigger: open FAILED runs keep waiting.
      // No completion ledger, DONE fence or preserved trigger/function is changed.
      '0507_confirmation_review_waits_for_pickup',
      // 0508 adds mutable landing settings and extends the event/log check-name sets.
      '0508_project_landing_check',
      // 0509 adds coordinator promotion request facts only; no existing ledger or fence changes.
      '0509_project_promotion_request',
      // 0510 adds nullable owner_request client metadata only; no preserved rows, triggers or DONE fence change.
      '0510_owner_request_resolved_client',
      // 0511 adds nullable project JSON only; no preserved rows, triggers or DONE fence change.
      '0511_project_done_task_epochs',
      // 0512 only replaces 0487's `open_list_bump_owner`, so that an UPDATE of `project_integration_job` that changes
      // nothing but a lease renewal's columns bumps no Open-list counter. No table, column, constraint or trigger is
      // created, altered or dropped; the function writes `open_list_epoch` alone, and none of the six preserved
      // triggers/functions is named or replaced, so it is not another writer of the DONE fence. No INSERT, UPDATE or
      // DELETE runs at apply time.
      '0512_open_list_renewal_not_a_change',
      // 0513 adds attribution and admits its explicit retry; no preserved row or fence changes.
      '0513_integration_baseline_red',
      // 0514 adds two nullable wiki_maintenance_run columns and their CHECK only; no preserved rows, triggers or DONE fence change.
      '0514_wiki_maintenance_run_repo_tier',
      // 0516 adds the one-row email_settings table only (docs/welcome-email-design.md §3.1); no preserved rows,
      // triggers or DONE fence change, and no row is written.
      '0516_email_settings',
      // 0517 adds the email_outbox table, its indexes and its foreign key to "user" only; no preserved rows,
      // triggers or DONE fence change, and no row is written.
      '0517_email_outbox',
      // 0518 constrains enqueue event causes only; no preserved rows or DONE fence changes.
      '0518_integration_baseline_hold',
      // 0519 adds two nullable wiki_maintenance_run columns and one defaulted wiki_cursor counter; no preserved rows,
      // triggers or DONE fence change.
      '0519_wiki_repo_attention',
      // 0521 adds a defaulted wiki_repo_snapshot column and its CHECK only; no preserved rows, triggers or DONE fence change.
      '0521_wiki_repo_snapshot_source',
      // 0524 adds two workspace columns and the subagent_run table only; no preserved row, trigger or DONE fence change.
      '0524_subagent_run',
      // 0526 adds model_provider.model_tiers only; no preserved row, trigger or DONE fence change.
      '0526_model_provider_model_tiers',
      // 0527 adds three subagent_run columns and a partial index only; no preserved row, trigger or DONE fence change.
      '0527_subagent_run_wake',
      // 0528 adds the nullable approval.subagent_run_id only; no preserved row, trigger or DONE fence change.
      '0528_approval_subagent_run',
      // 0530 swaps two CHECKs and lets a probe's wiki_repo_op name no job; no preserved rows, triggers or DONE fence change.
      '0530_wiki_repo_probe',
      // 0531 adds WIKI_CREATE owner requests, two nullable columns, two CHECKs and a partial unique index;
      // no preserved rows, triggers or DONE fence change, and no row is written.
      '0531_owner_request_wiki_create',
      // 0532 adds three nullable conversation_turn columns and their CHECK only; no preserved rows, triggers or DONE
      // fence change.
      '0532_conversation_turn_translation',
      // 0534 creates main_checkout_request only; no preserved rows, triggers or DONE fence change.
      '0534_main_checkout_request',
      // 0535 adds project's non-code mark, who wrote it and when, and one CHECK; no preserved rows, triggers or DONE
      // fence change, and no row is written.
      '0535_project_non_code_mark',
      // 0545 adds criterion_satisfied_by on the criterion definition and the
      // project_criterion_confirmation table, and restates 0234's normalize function with the mode
      // as a third input (a TASKS row's hashes are computed exactly as before). No completion ledger,
      // DONE fence, preserved trigger or function is changed, and no row is written.
      '0545_criterion_confirmation',
      // 0550 adds one nullable approval column only; no preserved rows, triggers or DONE fence change.
      '0550_approval_translation',
      // 0555 adds project.non_code_reason, the confirmed wording on project_criterion_confirmation
      // (backfilled only on rows whose revision is still the criterion's) and two partial indexes on
      // activity. No completion ledger, DONE fence, preserved trigger or function is changed.
      '0555_project_done_card_records',
      // 0560 adds the session_guest table and widens three CHECKs (external sender, its session-row preview, the
      // activity credential kind); no preserved rows, triggers or DONE fence change.
      '0560_session_guest',
      // 0571 adds one nullable TIMESTAMP(3) `self_update_postpone_until` on `runner` (no default, catalog-only); no
      // preserved rows, triggers or DONE fence change, and no row is written.
      '0571_runner_self_update_postpone',
      // 0572 adds session_guest's daily message count (two columns); no preserved rows, triggers or DONE fence change.
      '0572_session_guest_daily_turns',
      // 0585 adds project_orphan_notice, the orphan sweep's ledger: one new table, no existing row read
      // or rewritten. No completion ledger, DONE fence, preserved trigger or function is changed.
      '0585_project_orphan_notice',
      // 0590 adds one nullable TIMESTAMP(3) `self_update_now_requested_at` on `runner` (no default, catalog-only); no
      // preserved rows, triggers or DONE fence change, and no row is written.
      '0590_runner_self_update_now',
      // 0591 adds statement triggers on owner_request and project_handoff_approval that call 0511's
      // `open_list_bump_owner`, so the Open list's version moves when an owner request or a task move
      // changes; they write `open_list_epoch` alone. No preserved rows, preserved triggers or DONE fence change.
      '0591_open_list_owner_requests_and_moves',
      // 0592 adds one partial index on owner_request (PENDING rows by asking session); no preserved rows,
      // triggers or DONE fence change.
      '0592_pending_owner_question_indexes',
      // 0595 adds one nullable TIMESTAMP(3) `drain_waiting_pushed_at` on `runner` (no default, catalog-only); no
      // preserved rows, triggers or DONE fence change, and no row is written.
      '0595_runner_drain_waiting_push',
      // 0610 lets project_handoff_approval.to_project_id be NULL for a MOVE_TASK (one CHECK),
      // rebuilds 0386's pending-move index NULLS NOT DISTINCT, and restates 0389's
      // task_claimed_project_move_guard with the target compared IS NOT DISTINCT FROM. No preserved
      // rows, triggers or DONE fence change, and no row is written.
      '0610_project_handoff_move_out',
      // 0611 creates `key_gateway_token` only; no existing table, trigger or DONE fence is touched.
      '0611_key_gateway_token',
      // 0612 adds a nullable `model_provider.spent_until` only; no preserved row, trigger or DONE fence changes.
      '0612_model_provider_spent_until',
      // 0613 creates `key_gateway_usage` only; no existing table, trigger or DONE fence is touched.
      '0613_key_gateway_usage',
      // 0615 adds five nullable task fork columns, their CHECK and an immutability trigger on them alone,
      // and swaps four session SOURCE CHECKs; no preserved rows, triggers or DONE fence change.
      '0615_task_session_fork',
      // 0616 only validates 0615's five CHECKs.
      '0616_task_session_fork_checks',
      // 0617 adds `task.fork_changed_files` (TEXT[] NOT NULL DEFAULT '{}', catalog-only) and restates 0615's fork
      // guard to cover it; no preserved rows, triggers or DONE fence change, and no row is written.
      '0617_task_fork_changed_files',
      // 0618 adds a nullable email_outbox.session_id, its foreign key and index, two CHECKs and a wider unique index
      // only; no preserved rows, triggers or DONE fence change, and no row is written.
      '0618_email_outbox_session_invite',
      // 0641 adds statement triggers on session_scheduled_wakeup and watch that bump the Open list's epoch, and the
      // function one of them calls; no preserved rows, no preserved table's triggers or DONE fence change, and no row
      // is written.
      '0641_open_list_epoch_session_waits',
      // 0642 adds five nullable subagent_run columns, an index and the subagent_relay_event table; no preserved row, trigger or DONE fence change.
      '0642_subagent_run_remote',
      // 0645: the project_create / session_create receipts (runner-api/create-request-receipts.ts).
      '0645_create_request_receipt',
      // 0660 adds the terminal_login and terminal_credential tables, their indexes and foreign keys to "user" and
      // "runner" only (docs/terminal-session-design.md); no preserved rows, triggers or DONE fence change, and no row
      // is written.
      '0660_terminal_credential',
      // 0661 widens approval_decided_via_chk to allow 'TERMINAL' (docs/terminal-session-design.md); approval only, no
      // preserved rows, triggers or DONE fence change, and no row is written.
      '0661_approval_decided_by_terminal',
      // 0662 adds two nullable columns to conversation_turn, sender_client and sender_client_detail (which client
      // sent the turn, sessions/turn-sender-client.ts); no preserved rows, triggers or DONE fence change, and no row
      // is written.
      '0662_turn_sender_client',
      // 0663 adds the nullable approval.decided_terminal_machine_name, ties it to a TERMINAL decision in
      // approval_decided_via_chk and lets activity_credential_chk say TERMINAL; no preserved rows, triggers or DONE
      // fence change, and no row is written.
      '0663_approval_decided_terminal_machine',
      // 0670 adds session.opened_by (who opened a conversation), its CHECK and a partial index, and backfills it on
      // conversations with no task and no parent; no preserved table, trigger or DONE fence changes.
      '0670_session_opened_by',
      // 0700 adds nullable or defaulted session settings columns and their CHECKs only; no preserved rows, triggers or DONE fence change.
      '0700_session_settings',
      // 0705 adds a nullable `runner.engine_update_dismissals` JSONB only, catalog-only; `runner` is none of the
      // preserved relations, no trigger or DONE fence changes, and no row is written.
      '0705_runner_engine_update_dismissals',
      // 0720 adds a nullable runner_presence.resources (JSONB) only; no preserved rows, triggers or DONE fence change,
      // and no row is written.
      '0720_runner_presence_resources',
      // 0730 adds one nullable column to session, work_subdir (the folder below its workspace's directory a no-worktree
      // session runs in, sessions/work-subdir.ts); no preserved rows, triggers or DONE fence change, and no row is
      // written.
      '0730_session_work_subdir',
      // 0740 adds two nullable session columns (merge_after_turn_at, merge_after_turn_target) only; no preserved
      // rows, triggers or DONE fence change, and no row is written.
      '0740_session_merge_after_turn',
      // 0760 adds a nullable `runner.attention_fixes` JSONB only, catalog-only; `runner` is none of the preserved
      // relations, no trigger or DONE fence changes, and no row is written.
      '0760_runner_attention_fixes',
      // 0770 widens main_checkout_request_action_chk to allow 'discard' (docs/main-checkout-git-contract.md), added NOT
      // VALID and then validated; `main_checkout_request` is none of the preserved relations, no trigger, function or
      // DONE fence changes, and no row is written.
      '0770_main_checkout_discard',
      // 0780 adds runner_presence.background_job_session_ids (UUID[], NOT NULL with a constant default) only,
      // catalog-only; no preserved rows, triggers or DONE fence change, and no row is written.
      '0780_runner_presence_background_job_sessions',
      // 0790 adds the schedule tables, a SCHEDULE session_run_source value and a nullable session.schedule_run_id
      // only; no preserved rows, triggers or DONE fence change, and no row is written.
      '0790_schedules',
      // 0800 adds two nullable pool_login_token columns (account_id, key_id: a SubAgent's token's own credential),
      // catalog-only; `pool_login_token` is none of the preserved relations, no trigger, function or DONE fence
      // changes, and no row is written.
      '0800_pool_login_token_subagent_credential',
      // 0810 creates `coordinator_handoff` only; no existing table, trigger or DONE fence is touched.
      '0810_coordinator_handoff',
      // 0820 adds github_app_config, github_connection and github_oauth_flow, and seven nullable workspace columns with
      // one CHECK; no preserved rows, triggers or DONE fence change, and no row is written. Main stepped around this
      // number (its 0830 says so), so it lands below main's 0830-0860.
      '0820_github_app_connection',
      // 0830 adds two nullable schedule_run columns (not_before_at, held_reason) and a partial index, and widens
      // session_opened_by_check by 'SCHEDULE'; catalog-only but for the check's validating scan, `schedule_run` is none
      // of the preserved relations, no trigger, function or DONE fence changes, and no row is written.
      '0830_schedule_run_start',
      // 0840 adds four nullable owner_request columns (schedule_id, schedule_run_id, approval_id,
      // schedule_change_request_id) and a partial index, and widens owner_request_kind_chk by the four SCHEDULE_* kinds;
      // catalog-only but for the check's validating scan, `owner_request` is none of the preserved relations, no
      // trigger, function or DONE fence changes, and no row is written.
      '0840_schedule_attention',
      // 0850 adds a nullable `session.help_ask` JSONB (catalog-only) and a BEFORE UPDATE OF help_ask trigger that
      // refuses changing it; no preserved rows, no DONE fence change, and no row is written.
      '0850_help_ask_session',
      // 0860 adds a nullable schedule_run.access_level, backfilled from schedule for started runs, and
      // workspace_permission_rule.from_schedule_run (NOT NULL with a constant default, no row marked); neither table is
      // one of the preserved relations, and no trigger, function or DONE fence changes.
      '0860_schedule_check_only_asks',
      // 0870 adds managed_runner.image_roll_to (nullable, no default); 0880 adds attachment.uploaded_by_guest_id
      // (nullable, no default). Neither table is one of the preserved relations, and no trigger, function or DONE fence
      // changes.
      '0870_managed_runner_image_roll',
      '0880_attachment_guest_uploader',
      // 0890 creates `help_ask_admin_request` only; no existing table, trigger or DONE fence is touched.
      '0890_help_ask_admin_request',
      // 0900 creates `help_feedback` only; no existing table, trigger or DONE fence is touched.
      '0900_help_feedback',
      // 0910_account_remove_sessions adds runner.codex_account_remove_sessions (UUID[], NOT NULL with a constant
      // default, no backfill); runner is not one of the preserved relations, and no trigger, function or DONE fence
      // changes.
      '0910_account_remove_sessions',
      // 0920 adds a nullable workspace.clone_credential with one CHECK (GitHub workspaces P2: which credential a clone
      // used); catalog-only, no trigger, function or DONE fence changes, and no row is written. Numbered 0880 on the
      // project line until main's 0880_attachment_guest_uploader took that number.
      '0920_workspace_clone_credential',
      // 0930 makes managed_runner.default_workspace_id nullable, clears it on mappings whose workspace nobody used, and
      // soft-deletes those workspaces; neither table is one of the preserved relations, and no trigger, function or
      // DONE fence changes.
      '0930_managed_runner_no_default_workspace',
      // 0940 adds one nullable `session.agent_tools` JSONB (the session's Agent Tools report, kept by the event
      // ingest), taking the lock in short tries inside one DO block as 0478 does; catalog-only, no preserved rows,
      // triggers or DONE fence change, and no row is written. Written as 0770 on the project line, it was renumbered
      // after main took 0770 and 0910 to 0930; it lands below main's 0950, so no number is used twice.
      '0940_session_agent_tools',
      // 0950 adds a nullable schedule.read_back and fills it from each schedule's own create card; schedule is not one
      // of the preserved relations, and no trigger, function or DONE fence changes.
      '0950_schedule_read_back',
      // 0970_project_ruling adds the project_ruling table (owner rulings kept on their project); no preserved relation,
      // trigger, function or DONE fence changes.
      '0970_project_ruling',
      // 0980 moves workspace.work_dir from /var/lib/orbit/home to /home/orbit for workspaces on managed runners (one
      // UPDATE, safe to run twice); workspace is not one of the preserved relations, and no trigger, function or DONE
      // fence changes.
      '0980_managed_runner_home_orbit',
      // 0990 sets runner.min_free_disk_mb's default to 10240 (new rows only); runner is not one of the preserved
      // relations, and no trigger, function or DONE fence changes.
      '0990_runner_keep_free_default',
      // 0990 adds LAND and nullable schedule_run landing status/SHA; no preserved relations or fences change.
      '0990_schedule_land',
      // 1000 adds the Claude account swap relay's columns to runner (nullable, and one UUID[] with a constant
      // default); runner is not one of the preserved relations, and no trigger, function or DONE fence changes.
      '1000_claude_account_swap',
      // 1030 adds the condition, condition_sample and condition_event tables with their enum types, a nullable
      // owner_request.condition_id with a partial index, and widens owner_request_kind_chk by CONDITION_UNKNOWN;
      // `owner_request` is none of the preserved relations, no trigger, function or DONE fence changes, and no row is
      // written.
      '1030_conditions',
      // 1040 widens schedule_run_trigger by CONDITION and adds a nullable schedule.envelope_command_hash and
      // condition.resumed_at; none is a preserved relation, no trigger, function or DONE fence changes, and no row is
      // written.
      '1040_schedule_when_rule',
      // 1050 adds a nullable condition.repeat_seconds with condition_repeat_chk, a nullable condition.repeat_from and
      // condition_event.repeat with a constant default; none is a preserved relation, no trigger, function or DONE
      // fence changes, and no row is written.
      '1050_condition_repeat',
      // 1060 adds a nullable task.start_when_condition_id (FK to condition, SET NULL) with a unique index and a CHECK
      // every stored row passes, a nullable condition.keep_waiting_since, widens owner_request_kind_chk by
      // CONDITION_STILL_WAITING, and adds two triggers that write only `condition` and pg_notify; no task row is
      // rewritten, and no judgment relation, function or DONE fence changes.
      '1060_task_start_when',
      // 1070 adds nullable translation JSONB columns to project_open_item and owner_request (ADD COLUMN IF NOT
      // EXISTS, no default); neither is one of the preserved relations, and no trigger, function or DONE fence changes.
      '1070_owner_card_translation',
      // 1080 adds nullable translation JSONB columns (ADD COLUMN IF NOT EXISTS, no default) to
      // task_completion_evidence — a preserved relation, ALTERed only by this one addition, so no existing row,
      // `evidence` value or digest is read or rewritten — and to task_owner_confirmation_review_record and
      // project_handoff_approval, and creates project_criteria_change_translation. No INSERT/UPDATE/DELETE, and
      // no trigger, function or DONE fence changes.
      '1080_owner_card_translation_more',
      // 1090 adds two nullable runner columns, browser_state (JSONB) and browser_clear_requested_at, with no default;
      // runner is not a preserved relation, no row is written, and no trigger, function or DONE fence changes.
      '1090_runner_browser_state',
      // 1100 adds nullable conversation_turn.translation_failure_reason and translation_http_status with a CHECK
      // every stored row passes (both NULL); conversation_turn is none of the preserved relations, no row is written,
      // and no trigger, function or DONE fence changes.
      '1100_conversation_turn_translation_failure',
      // 1101 widens the enqueue event cause CHECK to admit SKIP_CHECK; no preserved rows or DONE fence changes.
      '1101_integration_enqueue_skip_check',
      // 1110 restates three CHECKs on project_open_item (kind, resolution, owner-only) to admit EVIDENCE_UNDECIDED,
      // DECIDED and REVISED; catalog-only, no row is written, and no preserved relation, trigger, function or DONE
      // fence changes.
      '1110_evidence_undecided_item',
      // 1120 adds nullable translated_note and translation_lang TEXT columns to task_evidence_decision
      // so queued send-backs retain their translated text. No constraints or defaults are added,
      // no existing rows are written, and no preserved relation, trigger, function or DONE fence changes.
      '1120_evidence_send_back_translation',
      // 1130 adds three partial indexes, one on `task` and two on `session`; no row is written, and no preserved
      // relation, trigger, function or DONE fence changes.
      '1130_rare_predicate_indexes',
      // 1140 opens the Feishu bot to the app's availability (docs/feishu-bot-design.md §14): `feishu_app` gains
      // access_mode, open_workspace_id (foreign key to `workspace`, ON DELETE SET NULL, with its index),
      // open_permission_mode and four limits, all NOT NULL with constant defaults but the workspace; `feishu_chat_route`
      // gains source (NOT NULL, constant default) and three nullable first-use columns, and its enabled CHECK is widened
      // for OPEN_ACCESS rows; `feishu_thread` gains a nullable open_access_open_id with a partial index. Every CHECK and
      // the foreign key are added NOT VALID and validated. None is a preserved relation, no `task`, `session`, `project`
      // or `project_acceptance_*` object nor any of the six preserved triggers/functions is named, and no function,
      // trigger or type is created, replaced or dropped, so it is not another writer of the DONE fence. No INSERT,
      // UPDATE or DELETE: a constant default is a catalog change.
      '1140_feishu_open_access',
      // 1150 adds feishu_app.show_orbit, BOOLEAN NOT NULL with a constant default (catalog-only, no rewrite), for
      // Show Orbit in Feishu (docs/feishu-bot-design.md §15.2). feishu_app is no preserved relation; no `task`,
      // `session`, `project` or `project_acceptance_*` object, trigger, function or type is named, created or replaced,
      // so it is not another writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '1150_feishu_show_orbit',
      // 1170 adds one partial index on `session`; no row is written, and no preserved relation, trigger, function or
      // DONE fence changes.
      '1170_session_open_list_owner_idx',
      // 1180 adds workflow runs, links SubAgent calls to them, and raises the default workspace SubAgent limit.
      // Its update touches only workspace rows; no preserved relation, trigger, function or DONE fence changes.
      '1180_subagent_workflow',
      // 1200 adds two nullable JSONB columns with no default (criteria_wording, criteria_changes) and a CHECK
      // each that NULL passes to project_standard_set_confirmation, which is not a preserved relation; no row is
      // written, and no trigger, function or DONE fence changes.
      '1200_standard_set_confirmation_wording',
      // 1201 adds nullable conversation_turn.outcome and error and session.last_turn_outcome, with CHECKs every
      // stored row passes (all NULL); 1202 validates them and writes session.last_turn_outcome only. Neither is a
      // preserved relation, and no trigger, function or DONE fence changes.
      '1201_turn_outcome',
      '1202_turn_outcome_backfill',
      // 1210 adds nullable managed_runner.image_outdated_since and current_image_sha (no default); `managed_runner`
      // is none of the preserved relations, no row is written, and no trigger, function or DONE fence changes.
      '1210_managed_runner_image_outdated',
      // 1213 adds a nullable session.branch_commits (JSONB, no default); no row is written, and no preserved
      // relation, trigger, function or DONE fence changes.
      '1213_session_branch_commits',
      // 1220 sets fastupdate = off on run_event's trigram index and merges its pending list; no row is written, and
      // no preserved relation, trigger, function or DONE fence changes.
      '1220_run_event_text_trgm_fastupdate_off',
      // 1237 adds two nullable columns with no default (browser_open_requested_at, browser_open_request) to `runner`,
      // which is not a preserved relation; no row is written, and no trigger, function or DONE fence changes.
      '1237_runner_browser_open_request',
      // 1240 adds a plain index on project_coordinator_wake (idempotency_key); no row is written, and no preserved
      // relation, trigger, function or DONE fence changes.
      '1240_project_coordinator_wake_key_idx',
      // 1250 renames each account's managed runner from orbit-managed to Orbit Cloud: an UPDATE of runner.name joined to
      // managed_runner; runner is not a preserved relation, and no trigger, function or DONE fence changes.
      '1250_managed_runner_name_orbit_cloud',
      // 1260 adds two nullable columns on runner, bg_job_cpus and bg_job_memory_mb (no default); no row is written,
      // and no preserved relation, trigger, function or DONE fence changes.
      '1260_runner_bg_job_limits',
      // 1261 adds nullable session.release_cause with a CHECK every stored row passes (all NULL); 1262 validates it and
      // writes session.finished_at and release_cause on terminal rows only. Session is not a preserved relation, and no
      // trigger, function or DONE fence changes.
      '1261_session_release_cause',
      '1262_session_release_backfill',
      // 1267 adds nullable session.executing_event_at, written by the events path only; no row is written, and no
      // preserved relation, trigger, function or DONE fence changes.
      '1267_session_executing_event_at',
      // 1270 adds two plain indexes, session_merge_receipt (source_sha) and task (owner_id, updated_at); no row is
      // written, and no preserved relation, trigger, function or DONE fence changes.
      '1270_receipt_source_sha_task_updated_idx',
      // 1271 adds workspace.workflows_enabled, BOOLEAN NOT NULL with a constant default (catalog-only, no rewrite), for
      // the Agent's Workflows switch. workspace is not a preserved relation; no `task`, `session`, `project` or
      // `project_acceptance_*` object, trigger, function or type is named, created or replaced, so it is not another
      // writer of the DONE fence. No INSERT, UPDATE or DELETE.
      '1271_workspace_workflows_enabled',
      // 1273 widens owner_request's kind check for SETTINGS_CHANGE, adds a nullable JSONB payload with a CHECK every
      // stored row passes and a partial unique index; no row is written, and no preserved relation, trigger, function
      // or DONE fence changes.
      '1273_owner_request_settings_change',
      // 1283 creates drive_staging, drive_staging_chunk and drive_version_chunk (drive); no existing row is
      // written, and no preserved relation, trigger, function or DONE fence changes.
      '1283_drive_chunk_store',
      // 1290 adds nullable managed_runner.update_requested_at, update_requested_by and update_completed_at (no
      // default); `managed_runner` is none of the preserved relations, no row is written, and no trigger, function or
      // DONE fence changes.
      '1290_managed_runner_update_now',
      // 1304 adds two nullable columns on schedule, max_runs (with a CHECK that NULL passes) and planned_end_told_at,
      // marks every ENDED schedule told (an UPDATE of schedule rows only), and adds two partial indexes; schedule and
      // schedule_run are not preserved relations, and no trigger, function or DONE fence changes.
      '1304_schedule_max_runs',
      // 1310 adds four columns and two CHECKs on project_codebase (landing_check_none, landing_check_set_by and the
      // session and time of the last write), and marks OWNER the bindings whose landing check was already
      // set; project_codebase is not a preserved relation, and no trigger, function or DONE fence changes.
      '1310_project_landing_check_set_by',
      // 1327 creates drive_entry, drive_version, drive_trash_group, drive_commit and drive_change (drive name
      // layer) and adds foreign keys from 1283's drive tables to them; no existing row is written, and no preserved
      // relation, trigger, function or DONE fence changes.
      '1327_drive_name_layer',
      // 1339 creates drive_mount_credential (drive, the mount daemon's credential); no existing row is
      // written, and no preserved relation, trigger, function or DONE fence changes.
      '1339_drive_mount_credential',
      // 1340 adds drive_entry_id and drive_version_id to share_link, replaces its one-root CHECK and adds two foreign keys
      // and a partial index (one-file share links); no existing row is written, and no preserved relation, trigger,
      // function or DONE fence changes.
      '1340_share_link_drive_file',
      // 1350 adds three columns and two CHECKs on task (landing_check_exempt, its reason and the coordinator session
      // that wrote it, §12.14 P-C2); every existing row satisfies both CHECKs with the defaults, no row is written,
      // and no trigger, function or DONE fence changes.
      '1350_task_landing_check_exempt',
      // 1390 adds the project_setting_change table (the coordinator's cardless landing-check changes, §12.15 P-R1)
      // and task.landing_check_exempt_owner_set_at; neither table is a preserved relation, and no trigger,
      // function or DONE fence changes.
      '1390_project_setting_change',
      // 1393 restates owner_request's kind CHECK to admit BROWSER_SIGN_IN beside 1273's SETTINGS_CHANGE and adds two
      // nullable columns with a CHECK that every existing row passes; no row is written, and no preserved relation,
      // trigger, function or DONE fence changes.
      '1393_owner_request_browser_sign_in',
      // 1400 adds three nullable columns, a foreign key and a partial index on owner_request_secret and account_secret;
      // no row is written, and no preserved relation, trigger, function or DONE fence changes.
      '1400_owner_secret_saved_links',
      // 1401 adds session_release_fact_chk NOT VALID (the status is terminal exactly when finished_at is set); 1402
      // writes session.finished_at on the rows that break it (1262's value on terminal rows, cleared on open rows), then
      // validates it. Session is not a preserved relation, and no trigger, function or DONE fence changes.
      '1401_session_release_fact_chk',
      '1402_session_release_fact_validate',
      // 1403 widens session_release_cause_chk with engine_failed and end_not_honored (NOT VALID) and 1404 validates it;
      // no row is written. Session is not a preserved relation, and no trigger, function or DONE fence changes.
      '1403_session_release_failure_causes',
      '1404_session_release_failure_causes_validate',
      // 1405 to 1407 (a failure-cause backfill and its CHECK) were removed on 2026-11-21, never deployed: the session
      // keeps no failure fact (design §12 decision D9, removal step R1). Their numbers stay unused.
      // 1410 adds session.bg_job_stop_requests, a NOT NULL TEXT[] with a constant default (catalog-only, no rewrite),
      // for the owner's bg-job stop requests; no row is written. Session is not a preserved relation, and no trigger,
      // function or DONE fence changes.
      '1410_session_bg_job_stop_requests',
      // 1411 (renumbered from a second 1410) adds three nullable columns on coordinator_handoff (what a handoff's
      // successor runs on); no row is written, and coordinator_handoff is not a preserved relation — no trigger,
      // function or DONE fence changes.
      '1411_coordinator_handoff_successor',
      // 1420 (on main) replaces the bodies of the Open-list version functions for session and conversation_turn so a write that changes
      // no column an Open list draws no longer bumps the list's version; no row is written, and neither table is a
      // preserved relation — no DONE fence changes.
      '1420_open_list_undrawn_writes',
      // 1421 to 1425 replace the bodies of the session-dispatch guards and re-create three ended-triggers so they
      // read session.finished_at instead of the terminal status set (plan step 4.4), and add finished_at to five
      // trigger column lists on session; every guard answers what it did for every row session_release_fact_chk
      // admits. 1425 was restated in place before it was deployed (removal step R4): its three WHEN clauses ask the
      // release module's failure question (finished_at, end_reason, last_turn_outcome, the status bridge) and list
      // last_turn_outcome. No row is written, no preserved relation is read or dropped, and the DONE fence is unchanged.
      // Written as 1411 to 1416 on the project line, the six were renumbered after main took 1411.
      '1421_supersession_capacity_guards_read_release',
      '1422_admission_aggregate_guards_read_release',
      '1423_project_move_guard_reads_release',
      '1424_acquisition_revive_reads_release',
      '1425_ended_triggers_read_release',
      // 1426 builds the partial unique index session_task_execution_claim_idx_finished_at on session(task_id) CONCURRENTLY
      // beside 0130's claim index (plan step 4.5, release A), dropping a leftover INVALID one first. Session is not a
      // preserved relation, and no function, trigger, type, constraint or DONE fence changes. No INSERT, UPDATE or DELETE.
      '1426_session_task_execution_claim_finished_at_idx',
      // 1427 is one UPDATE of session: it clears retry_at and retry_claimed_at on completed or trashed sessions, arms
      // the auto-retry sweep can never fire. Session is not a preserved relation; it creates, alters or drops nothing,
      // and names none of the preserved triggers or functions.
      '1427_clear_dormant_session_retry_arms',
      // 1428 replaces 0512's `open_list_bump_owner` so that a workspace UPDATE changing only heartbeat-probe columns
      // bumps no Open-list counter. It creates, alters or drops no table, column, constraint or trigger, and it names
      // or replaces none of the preserved triggers or functions. No INSERT, UPDATE or DELETE runs at apply time.
      // Written as 1423 and then 1427 on the project line, it was renumbered after main took 1427.
      '1428_open_list_workspace_probes',
      // 1429 adds six nullable rating columns, a check on rating_score and an (owner_id, created_at) index on
      // subagent_run; no row is written, and no preserved relation, trigger, function or DONE fence changes.
      // Written as 1420 on its task branch, it was renumbered after main took 1420 to 1428.
      '1429_subagent_run_rating',
      // 1430 adds one nullable column, capacity_held_at, to schedule_run; no row is written, and no preserved
      // relation, trigger, function or DONE fence changes.
      '1430_schedule_run_capacity_held_at',
      // 1431 adds managed_runner.update_interrupt_turns, BOOLEAN NOT NULL with a constant default (catalog-only, no
      // rewrite), for an owner's Update Now of a busy runner; `managed_runner` is none of the preserved relations, no
      // row is written, and no trigger, function or DONE fence changes.
      // Written as 1430 on the project line, it was renumbered after main took 1430.
      '1431_managed_runner_update_interrupt',
      // 1432 creates model_identity (which model ids name one model, for display); 1433 seeds it with INSERTs. Neither
      // touches a preserved relation, and no trigger, function or DONE fence changes.
      '1432_model_identity',
      // 1433 seeds model_identity with production's model ids, INSERT ... ON CONFLICT (rule_key) DO NOTHING into that
      // new table only; no preserved relation, trigger, function or DONE fence is touched.
      '1433_model_identity_seed',
      // 1434 rewrites runner.repos_root from /var/lib/orbit/home to /home/orbit for managed runners only (6a7106f95b): an
      // UPDATE of runner rows, none of the preserved relations, and no trigger, function or DONE fence changes.
      '1434_managed_runner_repos_root_home_orbit',
      // 1438 creates drive_removed_entry (drive: the file a replacing rename removed, §3.2) and its index; no
      // existing row is written, and no preserved relation, trigger, function or DONE fence changes. Numbered past every
      // migration on main and the project and task branches (1437 the highest) when it was written.
      '1438_drive_removed_entry',
      // 1439 creates the partial trigram index drive_entry_name_trgm on drive_entry(name) for drive search, IF NOT EXISTS,
      // and the pg_trgm extension if it is missing; no row is written, and no preserved relation, trigger, function or
      // DONE fence changes. Written as 1427 on the project line, it was renumbered after main took 1427.
      '1439_drive_entry_name_trgm',
      // 1440 adds the drive Trash marking flag and its partial index; it changes no preserved relation or fence.
      '1440_drive_trash_group_marking',
      // 1441 to 1443, deploy 3 of design §12.6 (removal steps R6 to R8; written as 1428, 1429 and 1431, then 1433 to 1435,
      // renumbered above what main and the other lines took). 1441 writes session.last_turn_outcome (FAILED on a release
      // the status alone records as a failure, CANCELLED on the residual A2 shape) and conversation_turn.outcome and error
      // on the carrying turn; 1442 re-creates 1425's three ended-triggers without the status bridge; 1443 drops
      // session_release_cause_chk and session.release_cause after checking pg_depend. Session and conversation_turn are
      // not preserved relations: no preserved relation is read, written or dropped, and the DONE fence is unchanged.
      '1441_session_turn_outcome_backfill',
      '1442_ended_triggers_drop_status_bridge',
      '1443_session_release_cause_drop',
      // 1444 drops 0130's claim index session_task_execution_claim_idx CONCURRENTLY (plan step 4.5, release B); 1426's
      // index goes on enforcing one live run per task. Session is not a preserved relation, and no function, trigger,
      // type, constraint or DONE fence changes. No INSERT, UPDATE or DELETE.
      '1444_drop_session_task_execution_claim_idx',
      // 1447 adds SCHEDULE_CHANGE to session_run_source, two nullable session columns (change_schedule_id, with its
      // foreign key to schedule ON DELETE SET NULL and a partial index, and schedule_change_opening), and a nullable
      // asked_text to schedule_revision and schedule_change_request; no row is written, and none of the preserved
      // relations, their triggers, functions or the DONE fence changes.
      '1447_schedule_change_conversation',
      // 1448 indexes drive and share-link foreign keys for bounded permanent deletion. It writes no existing rows
      // and changes no preserved relation, trigger, function or DONE fence.
      '1448_drive_purge_fk_indexes',
      // 1449 replaces 0152's session_merge_projection_checkpoint_authority body so an update that clears a session's
      // merge state is not read as a landing claim (a NULL `claimed` used to raise; revision 42, §12.5 W6). It
      // creates, alters or drops no table, column, constraint or trigger, names none of the preserved triggers or
      // functions, and writes no row.
      '1449_merge_projection_authority_null_safe',
      // 1450 adds session.codex_sandbox_unavailable with a constant false default and no table rewrite.
      // It changes no preserved rows, triggers, functions or DONE fence.
      '1450_session_codex_sandbox_unavailable',
      // 1455 adds managed_runner.sleep_requested_at, a nullable TIMESTAMPTZ with no default (catalog-only, no rewrite),
      // so an owner's sleep drains only on a report sent after it; `managed_runner` is none of the preserved relations,
      // no row is written, and no trigger, function or DONE fence changes.
      '1455_managed_runner_sleep_requested_at',
      // 1462 adds one nullable column, login_browser, to runner; no row is written, and no preserved relation,
      // trigger, function or DONE fence changes.
      '1462_runner_login_browser',
      // 1463 re-keys three model_identity rows (qwen3-7, qwen3-8, qwen4 to their -max ids): UPDATEs of that table only,
      // none of the preserved relations, and no trigger, function or DONE fence changes.
      '1463_model_identity_max_is_a_name',
      // 1464 replaces the Open-list counter functions `open_list_bump_session` and `open_list_bump_via_session` (1420),
      // `open_list_bump_owner` (1428) and `open_list_bump_watch` (0641) so the per-session and per-workspace sources
      // bump keys naming their workspace, and adds the pure helper `open_list_scope_key`. It creates, alters or drops no
      // table, column, constraint or trigger, names or replaces none of the preserved triggers or functions, and runs
      // no INSERT, UPDATE or DELETE at apply time.
      // Written as 1434 on the project line, it was renumbered after main took 1434.
      '1464_open_list_scope_keys',
      // 1465 adds runner.burst_concurrent (NOT NULL DEFAULT 2, a check >= 0), the nullable session.over_capacity_turn_id
      // and a partial index on session; no row is written, and no preserved relation, trigger, function or DONE fence
      // changes. Written as 1430 on its task branch, it was renumbered after main took 1430 to 1464.
      '1465_session_run_now_over_capacity',
      // 1490 adds session.listed_at (backfilled from last_turn_at/created_at, then defaulted) and conversation_turn.by_person,
      // and a BEFORE UPDATE trigger on session (status, completed_at) that writes listed_at alone. session is not a
      // preserved relation, none of the six preserved triggers/functions is named or replaced, and no DONE fence changes.
      // Written as 1260 on its task branch, then 1434, then 1464; renumbered three times as main took each number.
      '1490_session_listed_at',
      // 1491 sets feishu_app.message_detail's default to FULL and moves every TITLES_ONLY row to FULL: an ALTER and an
      // UPDATE of that table only, none of the preserved relations, and no trigger, function or DONE fence changes.
      '1491_feishu_details_by_default',
      // 1492 adds two columns to runner for a Default sign-out on the account-removal relay: account_remove_action, a
      // nullable TEXT, and account_remove_force, a BOOLEAN with a constant false default (both catalog-only); no row is
      // written, and no preserved relation, trigger, function or DONE fence changes. Written as 1465 on its task branch, it
      // was renumbered after main took 1465 and 1491.
      '1492_runner_account_sign_out',
      // 1493 adds four nullable session columns (failure_kind, failure_scope, failure_said, admission_failure) with no
      // default, CHECK, index or backfill; no row is written, and no preserved relation, trigger, function or DONE
      // fence changes.
      '1493_session_failure_kind',
      // 1494 creates account_health (docs/routing-account-health-design.md §6): a new table, its partial unique index on
      // the live row and three foreign-key indexes. No existing row, trigger or judgment column is touched.
      '1494_account_health',
      // 1495 adds the nullable session.account_health_effect with a CHECK on its three values and no default, index or
      // backfill; no row is written, and no preserved relation, trigger, function or DONE fence changes.
      '1495_session_account_health_effect',
      // 1501 adds four nullable work-session columns and three checks on project_open_item, and widens
      // project_integration_job_retry_failure_class_chk to admit CONFLICT (revision 42, §12.4, R1); no row is
      // written, and no preserved relation, trigger, function or DONE fence changes. Written as 1444 on the project
      // line, it was renumbered after main took 1444.
      '1501_open_item_work_session',
      // 1527 lands on a protected GitHub branch through a pull request (docs/design/protected-branch-landing.md §7). Of
      // the preserved relations it adds two nullable columns to session (merge_pull_request_id, merge_owner_token_for)
      // and widens session_merge_receipt_recorded_by_check by SERVER, a CHECK every stored row passes; it writes no row
      // of either. Beside them: nullable workspace and project_integration_job columns, the PULL_REQUEST job state in
      // project_integration_job_state_chk, J3's index and project_integration_job_terminal_guard (a function of that
      // table, none of the preserved ones), PULL_REQUEST in project_integration_job_event_kind_chk,
      // github_app_config.webhook_secret_enc, and the new github_pull_request and github_webhook_delivery tables. No
      // DONE fence changes. It takes its locks in short tries inside one DO.
      '1527_pull_request_landing',
      // 1537 adds a nullable managed_runner.current_image_version (no default); `managed_runner` is none of the
      // preserved relations, no row is written, and no trigger, function or DONE fence changes.
      '1537_managed_runner_current_image_version',
      // 1538 adds nullable owner_request.change_spec, two CHECKs and a partial unique index on owner_request; 1547 adds
      // a nullable github_pull_request.review_announced_at. Neither table is a preserved relation, no row is
      // written, and no trigger, function or DONE fence changes.
      '1538_owner_request_change',
      '1547_pull_request_review_announced',
      // 1550 rewrites the access token scope `files` to `documents` in personal_access_token.scopes and
      // pat_device_login.scopes: two UPDATEs of those tables only, none of the preserved relations, no row added or
      // removed, and no table, column, trigger, function or DONE fence changes.
      '1550_pat_scope_documents',
      // 1551 renames the ten drive_* tables (1283, 1327, 1339, 1438) to document_*, with their constraints, indexes and
      // the drive_change sequence: catalog renames only, so no row is written or removed and nothing is created, and
      // no column, value or reference changes. None of them is a preserved relation, and no trigger, function or DONE
      // fence names them.
      '1551_documents_tables',
      // 1560 creates document_sync (docs/drive-directory-sync-design.md S4): a new table with two foreign-key keys and
      // two indexes. No existing row, trigger, function or DONE fence is touched.
      '1560_document_sync',
      // 1561 adds a nullable concurrency ceiling to managed_runner. It writes no rows and
      // changes no preserved relation, trigger, function or DONE fence.
      '1561_managed_runner_oom_recovery',
      // 1562 adds two nullable columns to session (wiki_chat_prompt_digest, wiki_chat_contents_version) in short lock
      // tries; `session` is not a preserved relation, no row is written, and no trigger, function or DONE fence changes.
      '1562_wiki_chat_delivery_markers',
      // 1573 restates owner_request's kind CHECK with PROJECT_REOPEN, restates 1273's payload CHECK under a kind-neutral
      // name admitting PROJECT_REOPEN, and adds one CHECK and one partial unique index on owner_request. Not a preserved
      // relation; no row is written, and no trigger, function or DONE fence changes.
      '1573_owner_request_project_reopen',
      // 1574 adds three nullable columns to wiki_chat_draft (auto_queued_at, held, held_by_id), two checks, a partial index,
      // and loosens its undone, seen and told checks; no preserved relation, row, trigger, function or DONE fence changes.
      '1574_wiki_chat_draft_auto',
      // 1582 widens the enqueue event cause CHECK to admit MAIN_SYNC_HELD and adds its LAND_TASK-only twin of 0518's
      // baseline CHECK (docs/design/project-line-upstream-sync.md §5); no preserved rows or DONE fence changes.
      '1582_integration_main_sync_held',
      // 1590 rewrites the access token scopes `documents` and `files` to `drive` in personal_access_token.scopes and
      // pat_device_login.scopes: two UPDATEs of those tables only, none of the preserved relations, no row added or
      // removed, and no table, column, trigger, function or DONE fence changes.
      '1590_pat_scope_drive',
      // 1592 renames the ten document_* tables back to drive_* and document_sync to drive_sync, with their
      // constraints, indexes and the document_change sequence: catalog renames only, so no row is written or removed
      // and nothing is created, and no column, value or reference changes. None of them is a preserved relation, and
      // no trigger, function or DONE fence names them.
      '1592_drive_tables',
      // 1600 creates project_text_translation (a project's title and criteria in the owner's language), keyed by and
      // cascading with project; no preserved relation, row, trigger, function or DONE fence changes.
      '1600_project_text_translation',
      // 1601 adds one NOT NULL boolean, by_owner, to schedule_run with a constant default (whether the owner pressed a
      // Run now); no row is rewritten, and no preserved relation, trigger, function or DONE fence changes.
      '1601_schedule_run_by_owner',
      // 1611 adds session.turn_state and session.phase with their value CHECKs, two functions and two BEFORE triggers
      // that set only those two columns of the row being written, from its stored word; 1612 validates the CHECKs. No
      // row is written by either, and no preserved relation, trigger of one, function of one or DONE fence changes.
      '1611_session_turn_state_phase',
      '1612_session_turn_state_phase_validate',
      // 1621 adds one read-only SQL function, session_legacy_status, over its arguments alone: no table, row,
      // trigger or DONE fence changes.
      '1621_session_legacy_status',
      // 1622 adds session's two turn_state CHECKs, NOT VALID; 1627-1634 build partial indexes on session. Constraints and
      // indexes only: no row is written or checked, and no preserved relation, trigger, function or DONE fence changes.
      '1622_session_turn_state_checks',
      '1627_session_runner_turn_state_idx',
      '1628_session_runner_held_idx',
      '1629_session_batch_in_flight_idx',
      '1631_session_root_in_flight_idx',
      '1632_session_over_capacity_queued_idx',
      '1633_session_owner_held_task_idx',
      '1634_session_released_failed_idx',
      // 1641 adds one read-only SQL function over a session row (session_held_turn_state), replaces the bodies of nine
      // trigger functions (the five engine guards, open_list_bump_owner, session_listed_at_on_settle,
      // session_request_recipient_ended, task_supersession_live_session_guard) and re-creates three ended-triggers
      // with the same column lists, so each reads turn_state, finished_at and the projector's word instead of
      // session.status (retirement plan §4.2, task T6). No row is written, no preserved relation is created, altered
      // or dropped, and the DONE fence is unchanged.
      '1641_session_triggers_read_facts',
      // 1643 adds one nullable column, idle_seen_at, to schedule_run; no row is written, and no preserved relation,
      // trigger, function or DONE fence changes.
      '1643_schedule_run_idle_seen_at',
      // 1651 fills session.turn_state and session.phase on the rows that have none (`session` is not a preserved
      // relation), refuses a filled row that disagrees with its word, then swaps session's NULL-tolerant turn_state CHECK
      // for the strict one and adds a phase NOT NULL helper CHECK, NOT VALID; 1652-1654 validate the three; 1655 sets
      // session.phase NOT NULL and drops the helper. No preserved relation, trigger, function or DONE fence changes.
      '1651_session_turn_state_strict_checks',
      '1652_session_turn_state_agrees_validate',
      '1653_session_turn_state_released_validate',
      '1654_session_phase_not_null_validate',
      '1655_session_phase_set_not_null',
      // 1656 adds one nullable column, web_keys, to device_token; no row is written, and no preserved relation,
      // trigger, function or DONE fence changes.
      '1656_device_token_web_keys',
      // 1667 adds a six-argument session_phase_of (a released row with retry_at set reads RUNNING), points
      // session_phase_from_facts at it, re-creates session_zz_phase to fire on retry_at as well, and writes phase alone
      // on the released rows with retry_at set. Only `session` is touched; no preserved relation, trigger, function or
      // DONE fence changes.
      '1667_session_phase_retry_running',
      // 1668 creates `help_ask_conversation` only, with foreign keys to `user` and `task`; no existing table,
      // trigger, function or DONE fence is touched.
      '1668_help_ask_conversation',
      // 1669 adds `codex_rate_limit_reset_operation.account_slot` (NOT NULL DEFAULT 'default', so no row is rewritten),
      // a CHECK on it, and replaces that table's own guard function to list the column as immutable. Only that table is
      // touched; no `task`, `session`, ledger table or preserved trigger/function is named, so it is not another writer
      // of the DONE fence.
      '1669_codex_reset_operation_account_slot',
      // 1670 restates 1667's six-argument session_phase_of (an armed retry reads PENDING, held or released) and writes
      // phase alone on the rows with retry_at set that it reads differently. Only `session` is touched; no preserved
      // relation, trigger, function of one or DONE fence changes.
      '1670_session_phase_retry_pending',
      // 1671 (deploy D3) adds an eight-argument session_legacy_status and points the nine-argument one at it, drops the
      // stored-word fallback from session_held_turn_state, replaces session_aa_turn_state_from_status (and its function)
      // with session_aa_status_from_facts, which writes session.status from the facts, and re-creates nine session
      // triggers with turn_state or finished_at added to their column lists. Only `session` is touched; no row is
      // written, and no preserved relation, trigger, function or DONE fence changes.
      '1671_session_status_from_facts',
      // 1672 creates task_acceptance_round (one EXECUTABLE acceptance round's record), cascading with task and with its
      // conversation_turn; no preserved relation, row, trigger, function or DONE fence changes.
      '1672_task_acceptance_round',
      // 1680 adds a nullable session.drive_chat_prompt_digest and conversation_turn.drive_context (catalog-only) and
      // widens session_opened_by_check by 'DRIVE_CHAT' NOT VALID; 1681 validates it and builds a partial index
      // CONCURRENTLY. No row is written, and no preserved relation's trigger, function or DONE fence changes.
      '1680_drive_chat_session',
      '1681_drive_chat_session_index',
      // 1700 creates four new tables for a Drive chat's changes (drive_chat_change_group, drive_chat_change,
      // drive_chat_held_change, drive_chat_question), each with foreign keys to "user" and, for the group and the
      // question, "session". No row is written, and no preserved relation's trigger, function or DONE fence changes.
      '1700_drive_chat_change_group',
      // 1711 (deploy D4) drops session.status, the type run_status and what exists only for them (1671's trigger and
      // function, session_turn_state_of_status, the nine-argument session_legacy_status, the two word CHECKs, six
      // indexes), points three session functions at the eight-argument projector, and re-creates the 13 session triggers
      // without `status` in their column lists. Only `session` is touched; no row is written, and no preserved
      // relation, trigger, function or DONE fence changes.
      '1711_session_status_drop',
      // 1720 creates `owner_card_push` only (the decision-card push ledger), with no foreign key; no existing table,
      // trigger, function or DONE fence is touched.
      '1720_owner_card_push',
      // 1730 adds the nullable `session.client_request_id` (no row is rewritten) and a partial unique index on
      // (owner_id, client_request_id) over the rows that carry one. Only `session` is touched; no trigger, function of
      // one, preserved relation or DONE fence changes.
      '1730_session_client_request_id',
      // 1750 adds the nullable `runner_presence.last_heard_at` (catalog only, no row rewritten) to the UNLOGGED presence
      // table. No `task`, `session`, ledger table or preserved trigger/function is touched, and no DONE fence changes.
      '1750_runner_presence_last_heard_at',
      // 1780 creates `drive_move` only (who moved or renamed a drive entry), with a foreign key to "user"; 1781 builds two
      // indexes CONCURRENTLY on drive_version and drive_chat_change. No row is written, and no preserved relation,
      // trigger, function or DONE fence changes.
      '1780_drive_move',
      '1781_drive_activity_indexes',
      // 1790 adds three nullable columns to `drive_sync` (handled_at, fix_session_id, fix_requested_at), catalog only,
      // no row rewritten. No `task`, `session`, ledger table or preserved trigger/function is touched, and no DONE fence
      // changes.
      '1790_drive_sync_handled',
      // 1800 adds the nullable `runner.offline_alerted_at` (catalog only, no row rewritten), which the reaper's runner
      // presence alert sets and clears. No `task`, `session`, ledger table or preserved trigger/function is touched, and
      // no DONE fence changes.
      '1800_runner_offline_alerted_at',
      // 1805 adds two nullable columns on session, actual_permission_mode and actual_permission_mode_at, and a new
      // append-only table session_permission_mode_change (cascades with its session); no row is written, and no preserved
      // relation, trigger, function or DONE fence changes. Written as 1317, renumbered to 1437 to sit after main's
      // migrations, and to 1735 after main took 1438-1730 (1730 the highest on main then), and to 1755 after main took 1750 (the
      // highest on main then), and to 1805 after main took 1780-1800, below the project's 1807 onward,
      // which alters this table.
      '1805_session_actual_permission_mode',
      // 1806 adds a partial index on activity. No preserved relation or row is changed.
      // Written as 1461 on its task branch, it was renumbered to 1470 after main took 1462, to 1495 after main took
      // 1491, to 1540 after other branches took 1495, to 1736 after main took 1547-1730 (1730 the highest on main then), and to 1756 after main took 1750, then to 1806 after main took 1780-1800.
      '1806_default_permission_mode_audit',
      // 1807 adds the nullable session_permission_mode_change.requested_mode and .reason and one check on that table;
      // it is none of the preserved relations, no row is written, and no trigger, function or DONE fence changes.
      // Written as 1740, it was renumbered to 1770 after main took 1750 and this project's 1735 and 1736 moved to 1755
      // and 1756, and to 1807 after main took 1780-1800 and they moved to 1805 and 1806; it stays after 1805, which
      // creates the table it alters.
      '1807_permission_mode_change_claim_substitution',
      // 1810 adds session_permission_mode_change.seq (a sequence, numbering the rows already there by created_at) and an
      // index on (session_id, seq); it is none of the preserved relations, and no trigger, function or DONE fence changes.
      // It stays after the migration that creates the table it alters. Written as 1780, renumbered to 1810 after main took
      // 1780-1800 (1806 the highest on any branch then).
      '1810_permission_mode_change_seq',
      // 1811 re-declares 1807's check on session_permission_mode_change to allow an OWNER_PICK or ORBIT_CHANGE row to
      // carry the mode asked for and why; it is none of the preserved relations, no row is written, and no trigger,
      // function or DONE fence changes. It stays after 1807, whose check it replaces. Written as 1808, renumbered to 1811
      // after this project's 1810 landed before it.
      '1811_permission_mode_change_config_substitution',
      // 1821 adds three nullable columns on session_permission_mode_change (refusal_requested_mode, refusal_reason,
      // refused_at) and one check on that table; it is none of the preserved relations, no row is written, and no
      // trigger, function or DONE fence changes. It stays after 1805, which creates the table it alters.
      '1821_permission_mode_change_correction_refusal',
      // 1830 adds the nullable session.disk_floor_waived_at (Start anyway) with no default, index or backfill; no row is
      // written, and no preserved relation, trigger, function or DONE fence changes.
      '1830_session_disk_floor_waived',
      // 1840 sets `drive_sync.handled_at` on failed syncs a later clean sync of the same source and destination had
      // already fixed; rows of `drive_sync` only, no catalog change. No `task`, `session`, ledger table or preserved
      // trigger/function is touched, and no DONE fence changes. Written as 1810, renumbered to 1840 after main took 1810-1830.
      '1840_drive_sync_handled_backfill',
      // 1850 gives schedule.envelope_run_limit_minutes a default and strips the run limit from schedule_revision and
      // schedule_change_request JSON, superseding pending run-limit-only requests and withdrawing their owner_request
      // items. None of the preserved relations, and no trigger, function or DONE fence changes. Written as 1840,
      // renumbered to 1850 after main took 1840.
      '1850_schedule_run_limit_removed',
      // 1870 sets `workspace.landing_mode` to PULL_REQUEST where it is NULL and makes PUSH_AS_ME the column default.
      // Rows and a default of `workspace` only; no `task`, `session`, ledger table or preserved trigger/function is
      // touched, and no DONE fence changes.
      '1870_workspace_landing_push_as_me_default',
      // 1880 adds the nullable session.runner_lost_at (catalog only, no default, no row rewritten) and builds the partial
      // index session_runner_lost_held_idx on it CONCURRENTLY. Only `session` is touched; no trigger, function, preserved
      // relation or DONE fence changes. Written as 1853, renumbered to 1880 after main took 1870.
      '1880_session_runner_lost_at',
      // 1900 builds the index session_assigned_runner_idx on session.assigned_runner_id CONCURRENTLY (catalog only, no
      // row written). Only `session` gains an index; no column, trigger, function, preserved relation or DONE fence
      // changes.
      '1900_session_assigned_runner_idx',
      // 1907 widens main_checkout_request_action_chk to allow 'set_identity' (docs/main-checkout-git-contract.md), added
      // NOT VALID and then validated; `main_checkout_request` is none of the preserved relations, no trigger, function or
      // DONE fence changes, and no row is written.
      '1907_main_checkout_set_identity',
      // 1910 drops session.codex_sandbox_unavailable (added by 1450, unread and unwritten since 75d359526b) after a dependency
      // check, under a retried lock_timeout. Only `session` loses a column; no preserved relation, trigger, function or
      // DONE fence changes, and no row is written.
      '1910_session_codex_sandbox_unavailable_drop',
      // 1911 widens owner_request_kind_chk and owner_request_payload_chk with GIT_IDENTITY and builds the partial unique
      // index owner_request_git_identity_pending_key over no rows. Constraint swaps only: no row written, no trigger,
      // function, preserved relation or DONE fence changes. Written as 1910, renumbered to 1911 after main took 1910.
      '1911_owner_request_git_identity',
      // 1913 adds the nullable user.closed_at and user_identity.refresh_token_enc (catalog only, no default, no row
      // rewritten) and widens user_identity_provider_chk to admit 'apple'. Only `user` and `user_identity` are touched;
      // no trigger, function, preserved relation or DONE fence changes.
      '1913_account_closure_apple_sign_in',
      // 1943 builds three partial indexes on run_event CONCURRENTLY (a tool call by session and tool_use id, its result
      // by session and tool_use id, and a call by tool_use id alone), catalog only, no row written. Only `run_event`
      // gains indexes; no column, trigger, function, preserved relation or DONE fence changes.
      '1943_run_event_tool_call_lookup_idx',
      // 1947 builds the partial index run_event_tool_error_session_idx on run_event CONCURRENTLY (a session's error
      // results), catalog only, no row written. Only `run_event` gains an index; no column, trigger, function, preserved
      // relation or DONE fence changes.
      '1947_run_event_tool_error_idx',
      // 1951 replaces task_verification_finding_immutable_guard's body so the purge of the finding's own account (the
      // transaction-local orbit.account_purge) may delete it, and drops NOT NULL from runner_link_revocation.owner_id.
      // Catalog only, no row written; no preserved relation, trigger, DONE fence or other function changes.
      '1951_account_purge',
      // 1963 sets two autovacuum storage parameters on `run_event` (insert threshold 50000, insert scale factor 0),
      // catalog only. No column, index, trigger, function, preserved relation or DONE fence changes, and no row is
      // read or written.
      '1963_run_event_autovacuum_insert',
      // 1970 adds user.drive_quota_bytes (nullable) and user.drive_quota_unlimited (default false) with a CHECK over
      // the two. Only `user` is touched: no task, preserved relation, trigger, function or DONE fence changes.
      '1970_user_drive_quota',
      // 1971 rewrites the wiki's citations of a tool_call row (wiki_source rows, changeset op payload sources, doc footnotes
      // and kept section versions' footnotes) to the run_event of the call's result or tool_use, and drops the never-written
      // wiki_entry_revision.author_tool_call_id and wiki_changeset.tool_call_id. Wiki tables only: no task, preserved
      // relation, trigger, function or DONE fence is named, read or written.
      '1971_wiki_tool_call_citations_to_events',
      // 2000 adds the function open_list_bump_keys and replaces open_list_bump_session (1464) with the same keys, the
      // same compare and the same trigger, its UPDATE path comparing the ingest's drawn columns first and bumping in
      // one statement. No table, trigger, preserved relation or DONE fence changes, and no row is written. Written as 1930,
      // renumbered to 2000 after main took 1951-1970 and other branches took up to 1990.
      '2000_open_list_bump_cost',
      // 2010 sets fastupdate = on and gin_pending_list_limit = 256 on run_event's trigram index (1220 had turned
      // fastupdate off). An index storage parameter only: no row is written, and no preserved relation, trigger,
      // function or DONE fence changes. Written as 1940, renumbered to 2010 with 2000.
      '2010_run_event_text_trgm_small_pending_list',
      // 2011 drops the tool_call table, which run_event had replaced (ingest stopped writing it on 2026-12-01). No task,
      // preserved relation, trigger, function or DONE fence is named; it reached main without this entry.
      '2011_drop_tool_call',
      // 2020 creates the Orbit Cloud sandbox tables managed_sandbox and managed_sandbox_exec with their four enums
      // (docs/sandbox-design.md §10). Two new tables only: no task, preserved relation, trigger, function or DONE fence
      // is named, read or written, and no row is written.
      '2020_managed_sandbox',
      // 2047 adds the nullable workspace.system_purpose with a CHECK (NULL, or DRIVE_CHAT with a runner) and a partial
      // unique index on (owner_id, system_purpose) over live rows. Only `workspace` is touched, catalog only (every row
      // holds NULL): no task, preserved relation, trigger, function or DONE fence changes, and no row is written.
      '2047_workspace_system_purpose',
      // 2050 adds the nullable apiserver_process.runner_image (catalog only, no default, no row rewritten): the runner
      // image each apiserver process pins, NULL for a process from an earlier release. Only `apiserver_process` is
      // touched; no trigger, function, preserved relation or DONE fence changes. 1860, 1890 and 1990 were taken
      // on other branches when it was written.
      '2050_apiserver_process_runner_image',
      // 2063 widens managed_sandbox_stop_reason and managed_sandbox_exec_state with OUT_OF_MEMORY and adds
      // managed_sandbox.image_size_bytes, seed_requested and ttl_minutes. The sandbox tables only: no task, preserved
      // relation, trigger, function or DONE fence changes, and no row is rewritten. Written as 2047, renumbered to
      // 2063 after main took 2050 and project/drive-chat-runs-on-orbit-cloud-in-home its own 2047.
      '2063_managed_sandbox_lifecycle',
      // 2071 widens managed_sandbox_stop_reason with NETWORK_UNCONFINED and adds the nullable managed_sandbox.last_active_at
      // and network_breach_at (the sandbox sweep's idle clock and re-probe breach). The sandbox tables only: no task,
      // preserved relation, trigger, function or DONE fence changes, and no row is rewritten.
      '2071_managed_sandbox_sweep',
      // 2074 adds managed_sandbox_exec.command_id with a unique index on (sandbox_id, command_id), and
      // managed_sandbox.last_exec_at. The sandbox tables only: no task, preserved relation, trigger, function or DONE
      // fence changes, and no row is rewritten.
      '2074_managed_sandbox_exec_relay',
      // 2083 widens `project_coordinator_wake_event_chk` by `PROJECT_MERGED_INTO_UPSTREAM` and changes nothing else: no
      // row is written, and no `task`, `session`, ledger table or preserved trigger/function is named, so it is not
      // another writer of the DONE fence.
      '2083_project_merged_into_upstream_wake',
      // 2090 and 2100 build one index each, CONCURRENTLY, on the Drive chunk tables (owner_id, sha256) for Drive usage's
      // reads; no row is written and no `task`, `session`, ledger table or preserved trigger/function is named.
      '2090_drive_version_chunk_owner_sha256_idx',
      '2100_drive_staging_chunk_owner_sha256_idx',
      // 2101 adds the nullable session.owner_last_sent_at (catalog only, no default) and fills it from conversation_turn's
      // owner-sent rows and the session's own opening columns. It writes that one `session` column and nothing else: no
      // task, preserved relation, trigger, function or DONE fence is named, read or changed. Written as 2097, renumbered
      // above main's 2100.
      '2101_session_owner_last_sent_at',
      // 2110 creates drive_usage (one row per account, cascading with `user`) and inserts a flagged row for every
      // account with a Drive version or staging. Only the new table is written; no `task`, `session`, ledger table or
      // preserved trigger/function is named.
      '2110_drive_usage',
      // 2111 deletes the sandboxes' row of managed_runner_capacity (namespace orbit-cloud-sandboxes) and widens
      // managed_sandbox_stop_reason with NO_CAPACITY: the sandboxes' totals are the namespace's ResourceQuota alone.
      // Only those two sandbox objects: no task, session, preserved relation, trigger, function or DONE fence is named.
      '2111_sandbox_capacity_is_the_quota',
      // 2137 adds schedule.envelope_diagnostic_commands and schedule_run.refused_commands (TEXT[] NOT NULL DEFAULT
      // '{}'); no row is rewritten, and no preserved relation, trigger, function or DONE fence changes.
      '2137_schedule_diagnostic_commands',
      // 2143 creates model_tier (the server-wide model tier table, docs/model-tier-table-design.md §7.1) and inserts its
      // 14 starting rows. Only the new table is written; no `task`, `session`, ledger table or preserved
      // trigger/function is named.
      '2143_model_tier',
      // 2144 adds the nullable user.free_model_trial_consented_at and session.free_trial (BOOLEAN NOT NULL DEFAULT
      // false), each ALTER in 2 s lock tries with a COMMIT between them. Catalog changes only: no row is written, and no
      // task, preserved relation, trigger, function or DONE fence is named.
      '2144_free_model_trial',
      // 2153 adds statement triggers on schedule_change_request that call 0511's `open_list_bump_owner`, so the Open
      // list's version moves when a schedule card is raised or pressed; they write `open_list_epoch` alone. No preserved
      // rows, preserved triggers or DONE fence change.
      '2153_open_list_schedule_cards',
      // 2167 drops executable_runtime_heartbeat (unwritten since 2026-09-03), its two views, the overlay function that
      // read it and its insert guard, in 2 s lock tries for runner's foreign-key triggers. No task, preserved relation,
      // ledger table or DONE fence is named; 0194's outcome_append_only_guard stays for the tables that still fire it.
      '2167_drop_executable_runtime_heartbeat',
      // 2181 updates model_tier's seeded DeepSeek row: its name, ids and rule keys become DeepSeek V4.1 Flash's. Only
      // that row of model_tier is written; no task, preserved relation, ledger table, trigger or DONE fence is named.
      '2181_model_tier_deepseek_v41_flash',
      // 2191 updates model_tier's three seeded GPT rows (name, ids, rule keys, measured date) and inserts four Gemini
      // rows. Only model_tier is written; no task, preserved relation, ledger table, trigger or DONE fence is named.
      '2191_model_tier_gpt6_gemini4',
      // 2193 inserts one model_tier row, GPT-6.2 Astra, unless some row already holds that model. Only model_tier is
      // written; no task, preserved relation, ledger table, trigger or DONE fence is named.
      '2193_model_tier_gpt62_astra',
      // 2194 adds the nullable task_route_decision.pick_level and its CHECK (added NOT VALID, then validated), the
      // ALTER in 2 s lock tries. Catalog changes on a table this file does not preserve: no row is written, and no
      // task, preserved relation, ledger table, trigger, function or DONE fence is named.
      '2194_task_route_decision_pick_level',
      // 2195 restates two CHECKs with one more value each: project_open_item_resolution_chk admits RETIRED and
      // project_paused_shape admits COORDINATOR_ENDED. No row is written, and no task, preserved relation, ledger
      // table, trigger or DONE fence is named.
      '2195_retired_item_and_coordinator_ended_pause',
      // 2196 adds the nullable task_route_decision.trial_arm and trial_row_id, their CHECK (added NOT VALID, then
      // validated) and a partial index that holds for no existing row, in 2 s lock tries. Catalog changes on a table
      // this file does not preserve: no row is written, and no task, preserved relation, ledger table, trigger,
      // function or DONE fence is named.
      '2196_task_route_decision_trial_arm',
      // 2197 adds drive_usage.other_bytes (BIGINT NOT NULL DEFAULT 0), inserts a flagged drive_usage row for every
      // account with an unexpired attachment and none yet, and writes every drive_usage row: flagged, with the
      // attachments' share computed from attachment and the two Drive chunk tables, which it only reads. Only
      // drive_usage is written; no `task`, `session`, ledger table or preserved trigger/function is named.
      '2197_drive_usage_other_bytes',
      // 2198 adds eight columns to model_tier (the adaptive tiers' adjustment state: one constant-default boolean, the
      // rest nullable) with three CHECKs, and creates model_tier_event and the one-row model_tier_adaptive_state, which
      // it seeds. Only model_tier's catalog and the two new tables are written; no task, preserved relation, ledger
      // table, trigger, function or DONE fence is named.
      '2198_model_tier_adjustment_state',
      // 2199 adds the nullable managed_sandbox.purpose (VARCHAR(200)): what a sandbox is for, as its creator said. The
      // sandbox table only: no row is rewritten, and no task, preserved relation, trigger, function or DONE fence is named.
      '2199_managed_sandbox_purpose',
      // 2200 adds the stop reason TURNED_OFF_IN_SETTINGS and two new tables of a sandbox's own, managed_sandbox_event
      // (its history) and managed_sandbox_run (its run intervals), each filled once from managed_sandbox. Their foreign
      // keys name managed_sandbox and session only (ON DELETE CASCADE and SET NULL); no session row is written, and no
      // task, preserved relation, trigger, function or DONE fence is named.
      '2200_managed_sandbox_history_usage',
      // 2201 adds the value RECYCLED to the enum managed_sandbox_purge_reason: why a create at the kept limit purged
      // the account's oldest stopped sandbox. One ALTER TYPE: no row is rewritten, and no task, preserved relation,
      // trigger, function or DONE fence is named.
      '2201_managed_sandbox_recycled',
      // 2202 creates `sandbox_deployment_setting`, the administrators' "Largest sandbox (CPU cores)" of at most one
      // row (`sandbox_deployment_setting_one_row_chk`, `id` = 1; `sandbox_deployment_setting_largest_chk`, a positive
      // whole number of half cores or NULL) with no foreign key. No existing table, row or column is touched, and no
      // task, preserved relation, trigger, function or DONE fence is named.
      '2202_sandbox_deployment_setting',
      // 2203 re-declares the check on session_permission_mode_change (1807, 1811) to allow the reason CONDITION_RUN.
      // No row is rewritten, and no task, preserved relation, trigger, function or DONE fence changes.
      '2203_permission_mode_change_condition_run',
      // 2204 adds feishu_app.alerts_in_feishu (BOOLEAN NOT NULL DEFAULT false), the "Send alerts to Feishu" switch.
      // One ADD COLUMN with a constant default, catalog-only on a table this file does not preserve: no row is written,
      // and no task, preserved relation, ledger table, constraint, trigger, function, type or DONE fence is named.
      '2204_feishu_alerts_in_feishu',
      // 2209 raises runner.max_concurrent from 2 to 4 on the runners that are an account's managed runner. Only those
      // runner rows are written; no task, preserved relation, ledger table, trigger, function or DONE fence is named.
      '2209_managed_runner_max_concurrent_four',
      // 2210 makes every project Automatic: the Automatic column true with a config_revision bump on the Manual
      // projects (their completion contracts refresh through the existing trigger), the column default true,
      // LEGACY_AUTOMATIC_OFF pauses rewritten to OWNER, and one project_orphan_notice row per started Manual project
      // whose coordinator conversation is over. Task rows are only read (to name the notice's task); no task,
      // preserved relation, trigger, function or DONE fence is changed.
      '2210_all_projects_automatic',
      // 2215 adds the sandboxes' no-room queue (docs/sandbox-design.md §16): the value QUEUED of managed_sandbox_state,
      // QUEUED and QUEUE_ENDED of managed_sandbox_event_kind, the enum managed_sandbox_queue_outcome, five columns of
      // managed_sandbox (requested_at filled from created_at) with an index, two nullable columns of
      // managed_sandbox_event, and the new table managed_sandbox_queue, which has no foreign key. The sandbox tables
      // only: no task, preserved relation, ledger table, trigger, function or DONE fence is named.
      '2215_managed_sandbox_queue',
      // One partial index on subagent_run (owner_id) where status is RUNNING: no table, column, trigger or fence.
      '2216_subagent_run_running_idx',
      // 2222 creates `drive_direct_grant` (direct chunk transfer: one row per grant to PUT a chunk to its own name in
      // the bucket) with two indexes and no foreign key. No existing table, row or column is touched, and no task,
      // preserved relation, trigger, function or DONE fence is named.
      '2222_drive_direct_grant',
      // 2223 adds the enum managed_sandbox_queue_cause, a nullable queue_cause column on managed_sandbox and on
      // managed_sandbox_event, and clears state_deadline_at on QUEUED managed_sandbox rows (S35). The sandbox tables
      // only: no task, preserved relation, ledger table, trigger, function or DONE fence is named.
      '2223_managed_sandbox_queue_cause',
      // 2224 adds the worktree mount to managed_sandbox_exec: the managed_sandbox_mount_mode enum, six nullable or
      // defaulted mount_* columns and a partial unique index on (sandbox_id). No task, preserved relation, ledger
      // table, trigger, function or DONE fence is named.
      '2224_managed_sandbox_mount',
      // 2225 drops project.coordinator_enabled (docs/all-projects-automatic-design.md §3.3): 2210's backfill and legacy
      // pause rewrite again for rows an older replica wrote; project_completion_contract_snapshot without the key
      // coordinatorEnabled; the two 0118 event-source functions without their coordinator_enabled predicate; the
      // completion-contract trigger rebuilt without the column; project_paused_shape without LEGACY_AUTOMATIC_OFF; the
      // column; and every project_completion_contract row refreshed. Project rows and contracts only: no task row,
      // none of the six preserved triggers/functions, no project_acceptance_* object and no DONE fence is named.
      '2225_drop_project_coordinator_enabled',
      // 2226 drops the removed "Delivers: Code / Not code" mark's columns — project.non_code,
      // non_code_set_by, non_code_set_by_session_id, non_code_set_at (0535) and non_code_reason
      // (0555) — with 0535's CHECK, after refusing if pg_depend or a `public` function body still
      // names them. Only `project`'s catalog changes; no row is written, and no task, preserved
      // relation, ledger table, trigger, function or DONE fence is named.
      '2226_project_non_code_drop',
      // Rewrites dispatch identity and widens the engine check on task. Judgment evidence stays intact.
      '2227_grok_engine',
      // 2227 adds the kind, profile and PVC shape constraint only to managed_sandbox.
      '2227_managed_sandbox_kind',
      // 2230 adds Agent-First Landing Phase 1 tables (project_landing_policy, project_landing_candidate,
      // project_landing_plan, project_landing_plan_step) with FK-free UUID history references, J1 partial unique index,
      // J4 project_landing_candidate_terminal_guard trigger, and widens CHECK constraints on session (NOT VALID for
      // POLICY_GATE, LANDING_VERIFIER, CANDIDATE_COMMIT), project_landing (CANDIDATE), project_integration_job
      // (PREPARE_CANDIDATE, LANDING_STEP_SHELL, LAND_CANDIDATE), and owner_request (LANDING_POLICY_CHANGE + partial
      // unique pending index). No task, preserved relation, trigger, function or DONE fence is named.
      '2230_agent_first_landing_phase1',
      // 2231 validates the four NOT VALID CHECK constraints added on session by 2230 outside ACCESS EXCLUSIVE.
      // No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2231_agent_first_landing_phase1_validate',
      // 2232 drops wiki_topic_category_chk, adds the nullable wiki_topic.category_title and wiki_topic.derived (BOOLEAN
      // NOT NULL DEFAULT false) with the CHECK pairing the title to the key, and writes category_title on the wiki_topic
      // rows filed under one of the six old keys. Only wiki_topic: no task, preserved relation, ledger table, trigger,
      // function or DONE fence is named.
      '2232_wiki_topic_own_categories',
      // 2233 adds only the default branch to wiki_repo_snapshot.
      '2233_wiki_snapshot_default_branch',
      '2234_wiki_isolation_withdrawal',
      // 2235 relaxes 0270's project_codebase_integration_lock() for integration_ref while preserving
      // repository identity, authority, integration_started_at non-clearing, and active-candidate
      // upstream_ref protection; adds task_dependency.wait_for_upstream (BOOLEAN NOT NULL DEFAULT false);
      // widens project_integration_job_kind_chk for STAGE_TASK and project_coordinator_wake_event_chk
      // for LANDING_WORK_READY. No task row, preserved trigger/function, or DONE fence is named.
      '2235_agent_first_landing_phase2',
      // 2236 widens three LAND_TASK constraints/indexes for STAGE_TASK parity:
      // project_integration_job_event_main_sync_held_chk (1582), project_integration_job_retry_kind_chk
      // (0368), and project_integration_job_task_inflight_key (1527). No task row, preserved
      // trigger/function, or DONE fence is named.
      '2236_stage_task_constraints',
      // 2246 adds the nullable `session.schedule_chat_at` (catalog-only) and a BEFORE UPDATE OF guard that refuses a
      // change of it; 2247 builds a partial index CONCURRENTLY over the rows that carry one. Only `session` is touched;
      // no row is written, and no preserved relation, trigger, function of one or DONE fence changes. Renumbered
      // from 1890-1891 above main's 2227 and every other branch's 2234 when main took 1900-2227.
      '2246_session_schedule_chat',
      '2247_session_schedule_chat_index',
      // 2248 adds the nullable `conversation_turn.schedule_context` (catalog-only, IF NOT EXISTS). No row is written, and no
      // preserved relation, trigger, function or DONE fence changes. Renumbered from 1892 with 2246.
      '2248_conversation_turn_schedule_context',
      // 2253 adds only index_version (INTEGER NOT NULL DEFAULT 0) to wiki_repo_snapshot: catalog-only, no row written.
      '2253_wiki_snapshot_index_version',
      // 2254 adds runner_presence.subagent_slots (INTEGER NOT NULL DEFAULT 0) only, catalog-only on UNLOGGED
      // runner_presence; no preserved rows, triggers or DONE fence change, and no row is written.
      '2254_runner_presence_subagent_slots',
      // 2255 retires v1 hardcoded landing/merge check columns on project_codebase and task (Phase 3e,
      // docs/design/agent-first-landing.md §10.4): backfills any remaining unmigrated primary
      // project_codebase.merge_check_command into project_landing_policy.hard_guardrails, drops their
      // six CHECK constraints, verifies pg_depend/pg_proc are clear, and drops the twelve retired
      // columns. Only catalog changes on task/project_codebase plus backfill on project_landing_policy;
      // no task row is written and no preserved relation, trigger, function, or DONE fence is named.
      '2255_retire_v1_landing_checks',
      // 2261 adds the WINDOWS value to managed_sandbox_kind; 2262 adds the nullable managed_sandbox.windows_profile and
      // replaces managed_sandbox_kind_shape with a Windows branch. Only managed_sandbox's catalog changes; no row is
      // written, and no preserved relation, trigger, function or DONE fence is named.
      '2261_managed_sandbox_kind_windows',
      '2262_managed_sandbox_windows_profile',
      // 2265 creates the new feishu_setup_session table (device-code staging) with its indexes and a
      // foreign key to "user"; 2266 re-adds oauth_login_flow_provider_chk admitting 'apple' beside
      // 'google'. Neither writes a row or names a preserved relation, trigger, function or DONE fence.
      '2265_feishu_setup_session',
      '2266_apple_web_login_flow',
      // 2267 adds `runner_presence.queued_subagent_run_ids` (UUID[] NOT NULL DEFAULT '{}') and
      // nullable `subagent_run.started_at` (TIMESTAMPTZ(3)); catalog-only on `runner_presence` and
      // `subagent_run`, no task row, preserved relation, trigger, function, or DONE fence is named.
      '2267_subagent_slot_queue',
      // 2270 adds two columns to `session_guest` (a guest's daily ✦ Optimize count); no preserved relation,
      // trigger, function or DONE fence changes.
      '2270_session_guest_optimizer_uses',
      // 2271 lets a SECRET owner request hold one grant per key: `owner_request_secret` gains `key_index` (INTEGER NOT
      // NULL DEFAULT 0) and the nullable `acked_at`, and its unique key moves from (request_id) to (request_id,
      // key_index). Only that table is altered; no row is written, no function, trigger or type is created, replaced or
      // dropped, and no preserved relation or DONE fence is named.
      '2271_owner_request_secret_keys',
      // 2272 adds nullable `not_before_at` (TIMESTAMPTZ(3)) to `project_integration_job` for automatic CHECK_KILLED
      // retry backoff; catalog-only, no row is written, no function, trigger or preserved relation is named.
      '2272_integration_job_not_before',
      // 2273 adds the nullable `managed_runner.volume_initialized_at` TIMESTAMPTZ(3) column only
      // (catalog-only, IF NOT EXISTS). No row is written, and no preserved relation, trigger,
      // function, or DONE fence is named. Renumbered from 2267 above origin/main's 2267-2272.
      '2273_managed_runner_volume_initialized_at',
      // 2274 settles orphaned PLANNING / duplicate active rows in `project_landing_candidate` (plus
      // their unsettled `project_landing`, `QUEUED` `project_integration_job`, and `project_landing_plan_step`
      // rows) and installs partial unique index `project_landing_candidate_active_serial_key` on
      // `(project_id, serial_key)` for non-terminal states. No task, preserved relation, trigger,
      // function, or DONE fence is named or written.
      '2274_landing_candidate_single_active',
      // 2275 adds an optional pin timestamp to session folders.
      '2275_session_folder_pinned_at',
      // 2276 adds the `workspace_source` and `workspace_machine_scheduling_mode` enums, `workspace.source`
      // (backfilled GITHUB where `github_repo_id IS NOT NULL`, with `workspace_source_github_chk`), the
      // `workspace_machine` table (with clone CHECKs, partial unique index `workspace_machine_active_pair_key`,
      // composite tenant-safe FKs, and a position-0 backfill per workspace with a same-owner runner), and the
      // nullable `session.workspace_machine_id` column (ON DELETE SET NULL, backfilled only for non-ended
      // `finished_at IS NULL` workspace-backed sessions). `session` is altered by pure column/FK/index addition
      // and only its new column is backfilled; no task, judgment table, preserved trigger/function, or DONE
      // fence is named, altered, or written.
      '2276_workspace_machines',
      // 2277 replaces the workspace Open-list update trigger and adds machine gate invalidation triggers.
      // No migration-time rows are written and no task, judgment table, or DONE fence is altered.
      '2277_open_list_machine_gates',
      // 2278 adds nullable sync metadata and a write lock that defaults to false.
      '2278_subagent_machine_sync',
      // 2279 adds an optional parent receipt to a SubAgent run. All existing rows retain their values.
      '2279_subagent_received_sha',
      // 2280 (renumbered from the branch's 2275, which main claimed) widens three CHECK constraints on
      // `wiki_changeset_op` (0311 applied_by_mode_op_chk, 0312 verification_op_chk, 0488
      // answers_challenge_op_chk) to admit `retire` and `supersede`; catalog-only, idempotent DROP IF
      // EXISTS + ADD CONSTRAINT, no row written, and no preserved relation, trigger, function, or DONE
      // fence is named.
      '2280_wiki_reversible_lifecycle_checks',
      // 2282 adds a managed runner's own size, nullable, with a CHECK that holds all four columns together. All existing rows
      // retain their values.
      '2282_managed_runner_size',
      // 2287 restates `project_coordinator_wake_event_chk` with `LANDING_CANDIDATE_DECLINED` added and every other
      // spelling kept, and adds three nullable, CHECK-constrained columns to `project_landing_candidate`
      // (needs_owner_reason, owner_review_holder, owner_review_escalate_at). No row is written, and no task, preserved
      // relation, trigger, function, or DONE fence is named.
      '2287_landing_candidate_coordinator_first',
      // 2293 adds two nullable columns to `project_landing_candidate` (decline_reason, and decline_reason_kind with
      // its CHECK). No row is written, and no task, preserved relation, trigger, function, or DONE fence is named.
      '2293_landing_candidate_decline_reason',
      // 2297 adds three nullable columns to `pool_codex_login` (models, models_plan, models_read_at). No row is
      // written, and no task, preserved relation, trigger, function, or DONE fence is named.
      '2297_pool_codex_login_models',
      // 2298 replaces the workspace runner FK. Existing rows and judgment tables are untouched.
      '2298_workspace_runner_set_null',
      // 2299 adds spin-off provenance columns and a unique index to project only, with no foreign keys.
      // Renumbered from 2280 above origin/main's 2282-2298.
      '2299_project_spinoff_origin',
      // 2303 creates the empty `managed_volume_pool` table (the blank data volumes of Tier 5A) with its enum, indexes,
      // CHECK and its own forward-only BEFORE UPDATE trigger and function. No row is written, and no task, preserved
      // relation, preserved trigger or function, or DONE fence is named.
      '2303_managed_volume_pool',
      // 2304 adds a nullable session placement record. No existing rows, judgment tables, triggers or DONE fence change.
      '2304_session_skipped_machines',
      // 2305 adds CANCELLED to the `managed_sandbox_state` enum. No rows or task tables are touched.
      '2305_managed_sandbox_cancelled_state',
      // 2306 backfills deliberate pre-run stops from `managed_sandbox` / `managed_sandbox_event` to CANCELLED.
      '2306_managed_sandbox_cancelled_backfill',
      // 2307 restates `project_landing_plan_step_status_chk` with PREEXISTING and AMENDED added and every other
      // spelling kept, and adds nullable or defaulted, CHECK-constrained columns to `project_landing_plan_step`,
      // `project_landing_plan` and `project_landing_candidate`. No row is written, and no task, preserved relation,
      // trigger, function, or DONE fence is named. Written as 2294, renumbered above main's 2306 when the project
      // line synced main in.
      '2307_landing_agent_first_settle',
      // 2308 creates `project_landing_candidate_ref_cleanup` (one row per settled, unlanded candidate whose holding
      // ref a runner reported gone) and a partial index on `project_landing_candidate`. No row is written, and no
      // task, preserved relation, trigger, function, or DONE fence is named. Written as 2295, renumbered with 2307.
      '2308_landing_candidate_ref_cleanup',
      // 2309 reserves the `pi` dispatch slug (moving any colliding key, pool or alias aside), widens
      // session_engine_check and task_engine_check to admit `pi`, parks the compatibility guard row on
      // model_provider, and installs session_pi_runner_acquisition_guard. Judgment evidence stays intact.
      '2309_pi_engine',
      // 2310 withdraws a Discard still queued on `session` (commit_action = 'discard' with a pending commit) now that
      // the abandoned-checkout feature is gone, so it is not run as a commit. It writes only `session`'s commit_*
      // columns, which no preserved trigger reads; `session` is not a preserved relation, and no `task`, ledger table,
      // trigger, function or DONE fence is named.
      '2310_abandoned_checkout_discard_unqueue',
      // 2311 widens `wiki_changeset_op_answered_by_op_chk` (0488) to admit answered_by 'research' on a spot check, which an
      // Automatic space's maintenance now settles itself. Catalog-only: DROP IF EXISTS + ADD NOT VALID + VALIDATE, no row
      // written, and no `task`, preserved relation, trigger, function, or DONE fence is named.
      '2311_wiki_spot_check_answered_by',
      // 2312 widens `wiki_repo_op_kind_chk` (0530) to admit the `grep` kind, wiki research's content search. Catalog-only:
      // DROP IF EXISTS + ADD NOT VALID + VALIDATE, no row written, and no `task`, preserved relation, trigger, function,
      // or DONE fence is named.
      '2312_wiki_repo_op_grep',
      // 2313 adds the nullable `session.opening_sender_client` column (no default, backfill, constraint, trigger or
      // index); 2314 builds the partial index `conversation_turn_person_pending_idx` CONCURRENTLY. Neither names
      // `task`, a preserved relation, a trigger, a function or the DONE fence.
      '2313_session_opening_sender_client',
      '2314_conversation_turn_person_pending_idx',
      // 2315 creates `agy_hook_trust` (an owner's approval of one `.agents/hooks.json` on one runner) with its unique
      // index and a foreign key to `runner`. A new table with no trigger; no `task`, preserved relation, trigger,
      // function or DONE fence is named.
      '2315_agy_hook_trust',
      // 2317 drops what the abandoned-checkout feature left behind, unread since c047d3a411: its table, and on `session`
      // the commit-action column with its CHECK (all three from 0474), once it has checked that nothing else uses them.
      // Catalog changes only: no row is written, no judgment column is touched, and no `task` object, ledger table or
      // preserved trigger is named. It creates or replaces no function, so it is not a writer of the DONE fence.
      '2317_retired_checkout_schema_drop',
      // 2318 adds a nullable schedule_run column, with no rewrite or preserved ledger change.
      '2318_schedule_run_covers_slot',
      // Catalog-only source refusal constraint and machine remote probe column.
      '2319_source_remote_missing_and_machine_remotes',
      // Catalog-only widening of the session source refusal constraint.
      '2320_source_work_dir_not_git',
      // Catalog-only widening of the same constraint with CHECKOUT_FAILED. Written as 2319, renumbered above
      // main's 2320 when the project line synced main in.
      '2321_checkout_failed_refusal_code',
      // 2322 records acceptance end reasons and retry state, widens the open item kind check and adds a default-false
      // session flag. It leaves legacy exit codes, the task's declaration, preserved triggers and the DONE fence intact.
      // Written as 2320, renumbered to 2322 because the help-ask project's candidates already use 2319 to 2321.
      '2322_acceptance_end_reason',
      // 2324 adds a nullable `failure_code` to `conversation_turn` and to `session` (the session failure reasons plan,
      // T4): no default, CHECK, index or backfill; no row is written, and no `task`, preserved relation, trigger,
      // function or DONE fence is named. Written as 2316, renumbered once main held 2318.
      '2324_failure_code',
      // 2328 adds origin and press counters only on help_ask_conversation. No task or judgment data changes.
      '2328_help_ask_origin',
      // 2329 creates help_ask_probe, the guide's machine checks: a new table and its indexes. No task or judgment data
      // changes, and it creates or replaces no function.
      '2329_help_ask_probe',
      // 2330 gives owner_request an Ask origin: asked_by_session_id becomes nullable, asked_by_help_ask_id and its
      // foreign key are added, and the kind, payload and origin CHECKs are set. Catalog changes on owner_request only:
      // no row is written, no task or judgment data changes, and it creates or replaces no function.
      '2330_owner_request_ask_origin',
      // 2331 replaces session_project_capacity_serialize() (1421) and session_admission_lock_order() (1422) with their
      // exact bodies plus an early return when neither OLD nor NEW is live. Functions only: no table, column, trigger,
      // preserved relation or DONE fence changes, and no row is written.
      '2331_session_non_live_trigger_fast_path',
      // 2332 adds nullable `locale` columns to `client_version`, `device_token`, and `email_outbox`. Catalog only: no row
      // is written, and no `task`, ledger table or preserved trigger/function is named.
      '2332_client_device_email_locale',
      // 2335 adds two nullable integer columns to `attachment` (an image's pixel size). No row is written, and no `task`,
      // `session`, ledger table or preserved trigger/function is named, so it is not another writer of the DONE fence.
      '2335_attachment_image_size',
      // 2340 widens two CHECKs on `wiki_plan` and `wiki_plan_proposal` (maintenance confirms an Automatic space's
      // accepted proposals). Catalog only: no row is written, and no `task`, ledger table or preserved trigger/function
      // is named.
      '2340_wiki_plan_accepted_by_maintenance',
      // 2341 drops 0132's dependency revision: its table, the seed trigger on `task`, the three advance triggers on
      // `task_dependency` and their five functions, after refusing if anything else depends on them. It names two
      // preserved relations: it locks `task` and `task_dependency` ACCESS EXCLUSIVE and drops triggers on them. Catalog
      // changes only: no row of `task`, `task_dependency` or a ledger table is written, and no preserved trigger,
      // function or DONE fence is named.
      '2341_retire_task_dependency_revision',
      // 2342 creates `account` and `account_member` with three enums, one PERSONAL account per user, and four triggers on
      // `user` that make, rename and delete it. Only the two new tables are written: no `task`, `session`, ledger table or
      // preserved trigger/function is named, so it is not another writer of the DONE fence.
      '2342_account',
      // 2343 replaces session_merge_receipt_immutable() (0128) so that a receipt's own foreign key may clear
      // `checkpoint_id` (0152) as it may clear `task_id`. The function only: no row, table, column or trigger changes,
      // and no `task`, ledger table, preserved relation or DONE fence is named.
      '2343_merge_receipt_checkpoint_clear',
      // 2344 to 2353 swap one foreign key on each table with an `owner_id`: it references `account`(id) where it
      // referenced `user`(id), under the same name and with the same ON DELETE. Of the preserved relations that is
      // `task` (2345), `session` and `session_merge_receipt` (2346) and `project` (2347). No row is written, no column,
      // trigger, function or type changes, and neither 0177 relation is named, so none is another writer of the DONE fence.
      '2344_owner_account_machines',
      '2345_owner_account_tasks',
      '2346_owner_account_sessions',
      '2347_owner_account_projects',
      '2348_owner_account_providers',
      '2349_owner_account_automation',
      '2350_owner_account_access',
      '2351_owner_account_integrations',
      '2352_owner_account_drive_files',
      '2353_owner_account_drive_activity',
      // 2354 adds the nullable `project_landing_candidate.approval_queued_by` with its CHECK, and sets it to OWNER on the
      // candidates queued already. No `task`, `session`, ledger table or preserved trigger/function is named, so it is
      // not another writer of the DONE fence.
      '2354_landing_candidate_queued_by',
      // 2355 adds the candidate state QUEUED_TO_LAND with its queue columns, CHECKs and index, counts it as active in
      // the 2274 index and in project_codebase_integration_lock() (2235's body, one state added), adds the nullable
      // `project_integration_job.claimed_work_dir`, and moves the candidates queued already into the new state. No
      // `task`, `session`, ledger table or preserved trigger/function is named, so it is not another writer of the
      // DONE fence.
      '2355_landing_candidate_queued_to_land',
      // 2356 creates `account_invite` and gives `email_outbox` an invitation and a third kind. Neither table names a task,
      // a judgment, a verification or an acceptance object, and it adds no trigger.
      '2356_account_invite',
      // 2357 (written as 2343, which main took first) puts three triggers on `account_member` that only announce a change
      // (pg_notify), and one nullable column with its foreign key and index on `personal_access_token` and on
      // `pat_device_login`. No row is written, and no `task`, `session`, ledger table or preserved trigger/function is
      // named, so it is not another writer of the DONE fence.
      '2357_account_membership',
      // 2360 adds three columns to `session`, `task`, `project` and `schedule` (two nullable, one with a constant default)
      // and one to `conversation_turn`, each person's a key to `user`, and a BEFORE INSERT trigger on the four that fills
      // the two people. 2361 fills them on the rows there were, writing those two columns of `task` and nothing else of
      // it: no status, no judgment column, no ledger table. 2362 puts one AFTER UPDATE trigger on each of the four, which
      // only announces (pg_notify). None names or replaces a preserved trigger or function, so none is another writer of
      // the DONE fence.
      '2360_work_people',
      '2361_work_people_backfill',
      '2362_work_visibility_changed',
      // 2363 drops one CHECK of the preserved ledger `task_legacy_evidence_import`: that the person who imported a comment
      // is the task's owner, which in a team is no person. Its rows, columns, keys and append-only trigger are as they were.
      '2363_legacy_evidence_importer',
      // 2370 creates `feishu_member`, which member of a team a Feishu open_id is, and gives `feishu_connect_code` the
      // person who generated it. Neither table names a task, a judgment, a verification or an acceptance object, and it
      // adds no trigger and writes no row.
      '2370_feishu_member',
      // 2375 restates the CHECK on `wiki_plan_job`.`trigger` with a fourth value, and corrects that column and the
      // requester of the builds maintenance asked for. No `task`, ledger table or preserved trigger/function is named.
      '2375_wiki_plan_job_maintenance_trigger',
      // 2376 adds two nullable columns to `session` (move_sync_ref, move_sync_sha) and creates the empty
      // `session_machine_move` table with its index, one expiring machine-move handoff per session. No row is written,
      // and no `task`, preserved relation, trigger, function, or DONE fence is named. Written as 2310, renumbered above
      // main's 2375 when the project line synced main in.
      '2376_session_machine_move',
      // 2377 adds the nullable `session.seed_from_record` (a session moved by handoff). No row is written, and no
      // task, preserved relation, trigger, function, or DONE fence is named.
      '2377_session_seed_from_record',
      // 2378 adds the nullable `feishu_thread.message_text` and `conversation_turn.quoted_message` (catalog-only). No row is
      // written, and no task, preserved relation, trigger, function, or DONE fence is named.
      '2378_feishu_quoted_message',
      // 2380 adds the fast-carry columns of `project_landing_candidate` and `project_landing_plan`, two CHECKs over them,
      // and the plan step status FAST_CARRIED. Catalog only: no row is written, and no `task`, `session`, ledger table or
      // preserved trigger/function is named, so it is not another writer of the DONE fence.
      '2380_landing_candidate_fast_carry',
      // 2381 adds nullable `candidate_patch_digest` and durable owner approval columns on `project_landing_candidate`
      // with two-step CHECK constraints (FK-free `approved_by_user_id`). Catalog only: no row is written, and no `task`,
      // `session`, ledger table or preserved trigger/function is named, so it is not another writer of the DONE fence.
      '2381_landing_candidate_durable_approval',
      // 2382 (written as 2380, which main took first) does for `help_ask_probe` (2329) what 2344 to 2353 did for the
      // rest: one foreign key references `account`(id) where it referenced `user`(id). No row is written, and no `task`
      // or ledger table is touched.
      '2382_owner_account_help_ask_probe',
      // 2385 adds member visibility preferences, a move-request table and a constant-default handover flag on
      // `session`, `task`, `project` and `schedule`. No existing row is rewritten; neither the 0177 pair nor any
      // preserved ledger, enum, constraint, trigger or function is changed. It is not another writer of the DONE fence.
      '2385_member_work_visibility',
      // 2390 adds nullable columns naming who decided, on `project` and three tables of a project's decisions, and
      // replaces the CHECK on `task_owner_decision` that held its decider to the account. No `task`, evidence or
      // preserved trigger/function is named, and no row is written.
      '2390_decided_by_a_person',
      // 2391 adds two nullable columns and their CHECK to `account_member`: a member's answer to Push as me. No row is
      // written, no trigger is added, and no `task` or ledger table is touched.
      '2391_member_push_as_me_answer',
      // 2392 adds the nullable `github_pull_request.head_branch_deleted_at` with a partial index, settles landings whose
      // candidate ended or whose task is gone (`project_landing`, and the turn_state, completed_at and finished_at of its
      // LANDING `session`), and cancels their `project_integration_job` rows left in PULL_REQUEST. `task` is read, never
      // written, and no ledger table or preserved trigger/function is named, so it is not another writer of the DONE fence.
      '2392_landing_leftovers_cleanup',
      // 2400 drops NOT NULL from `session`.`creator_id` and the foreign keys to `user` of `project_promotion`.
      // `confirmed_by_user_id` and `task_legacy_evidence_import`.`imported_by_id`, whose ids stay. The import's rows, its
      // immutability trigger and its other keys are as they were; no row is written and no preserved trigger/function changes.
      '2400_purge_leaves_team_work',
      // 2401 keeps a team's Codex pools' people equal to its members, by triggers on `account_member` and
      // `provider_pool`, and exchanges `pool_usage`'s key to `user` for a trigger there. It writes `provider_pool` and
      // `provider_pool_person` rows only; no `task` or ledger table is touched.
      '2401_team_pool_people',
      // 2402 clears `attachment`.expired_at on agents' files that had expired and still have their bytes, and flags their
      // accounts' drive_usage. It writes nothing of a task or its evidence.
      '2402_files_do_not_expire',
      // 2410 makes `added_runner`, a member's own runner added to a team, adds `person_id` and the generated
      // `runner_owner_id` to `workspace_machine`, and re-points the runner keys of that table and of
      // `owner_request_secret`. No trigger or function is added, and no `task`, evidence or preserved ledger table is
      // touched.
      '2410_added_runner',
      // 2411 is one index on `session`, built CONCURRENTLY. No row is written.
      '2411_session_requester_claimed_idx',
      // 2412 creates the DingTalk bot's five tables, three of them keyed to a new dingtalk_app row that references
      // "user" alone. No `task`, ledger table or preserved trigger/function is named, and no existing table changes.
      '2412_dingtalk_app',
      // 2413 replaces four acquisition guards of `session` (Cursor, DSH, Grok, Pi) with their own bodies without the
      // comparison of the runner's account. No trigger is added or dropped, and no row is written.
      '2413_engine_guards_added_runner',
      // 2420 adds the MACOS value to managed_sandbox_kind; 2421 adds the nullable managed_sandbox.macos_profile and
      // mac_host and replaces managed_sandbox_kind_shape with a macOS branch. Only managed_sandbox's catalog changes; no
      // row is written, and no preserved relation, trigger, function or DONE fence is named.
      '2420_managed_sandbox_kind_macos',
      '2421_managed_sandbox_macos_profile',
      // 2422 adds `managed_sandbox_route` and `managed_sandbox_route_auth_code`, two new tables, and one enum type. No row
      // is written, and no task, preserved relation, trigger, function, or DONE fence is named.
      '2422_managed_sandbox_route',
      // 2423 adds two nullable columns to `managed_sandbox_route`, and names nothing else.
      '2423_managed_sandbox_route_peer_key',
      // 2424 adds a default-false sandbox setting, widens owner_request kind/payload checks for PUBLIC_PREVIEW, and adds
      // its partial pending index. No row is written, and no task, preserved relation, trigger, function, or DONE fence is named.
      '2424_public_preview_controls',
      // Adds nullable runner.worktree_reclaim_* columns with no judgment or ledger change.
      '2430_runner_worktree_reclaim',
      // 2431 makes `runner_login`, whose login each one on a team's runner is, and adds a nullable column to `runner`. No
      // row is written, no trigger is added, and no `task` or ledger table is touched.
      '2431_runner_login',
      // 2432 adds two columns to `managed_runner`, which of its account's machines a row is and the member it is assigned to,
      // and replaces two unique indexes. No row is rewritten, and no `task` or ledger table is touched.
      '2432_team_cloud_machines',
      // 2433 adds nullable spend/member caps, sandbox allowance hold and per-actor attribution columns across account,
      // account_member, drive_*, usage and managed_sandbox*, with three NOT VALID + VALIDATE CHECKs. Pure catalog addition;
      // no row is written, and no `task`, `project_acceptance_*` or DONE fence object is touched.
      '2433_team_seats_and_usage',
      // 2440 creates four tables keyed to dingtalk_app and adds nullable columns to dingtalk_app and
      // dingtalk_inbound_event. 2441 admits DINGTALK in three closed CHECKs: "session".opened_by, "activity".credential_kind
      // and "approval".decided_credential_kind; 2442 validates them. 2443 and 2444 replace one partial index
      // of "conversation_turn". No row is written, `task` and its ledger tables are not named, and no preserved trigger, function
      // or DONE fence changes: a decision's credential kind is a record, not an authority.
      '2440_dingtalk_direct_messages',
      '2441_dingtalk_credential_kinds',
      '2442_dingtalk_credential_kinds_validate',
      '2443_dingtalk_person_waiting_idx',
      '2444_drop_person_pending_idx',
      // 2445 adds four new hosted service tables (`managed_service`, `managed_service_release`, `managed_service_secret`,
      // `managed_service_run`) and generalizes `managed_sandbox_route` to accept nullable `sandbox_id` or `service_id`.
      // No row is written, and no task, preserved relation, trigger, function, or DONE fence is named.
      '2445_managed_services', '2446_service_reconcile', '2447_service_admin_settings',
      // 2448 adds one enum type and ten columns to `managed_service`, and writes the stop notice and next retry of the
      // rows already stopped. No task, preserved relation, trigger, function, or DONE fence is named.
      '2448_service_recovery',
      // 2449 is 2382 again for `managed_sandbox`.`account_id`: one foreign key references `account`(id) where it
      // referenced `user`(id). No row is written, and no `task` or ledger table is touched.
      '2449_managed_sandbox_account_key',
      // 2450 adds one nullable column to `main_checkout_request`, who asked for it. No row is written, and
      // `main_checkout_request` is none of the preserved relations.
      '2450_main_checkout_asked_by',
      // 2451 is 2344/2449 again for the four account-owning keys main added in 2379, 2412 and 2445
      // (`dingtalk_app`.`owner_id`, `managed_sandbox_route_auth_code`.`user_id`, `managed_service`.`account_id`,
      // `managed_service_secret`.`owner_id`): each references `account`(id) where it referenced `user`(id).
      // No row is written, and no `task`, preserved relation, trigger, function, or DONE fence is touched.
      '2451_owner_account_dingtalk_services',
      // 2452 adds seven columns to `managed_service` and three to `managed_service_release`, and fills them from the
      // releases already there. No task, preserved relation, trigger, function, or DONE fence is named.
      '2452_service_safe_deploys',
      // 2453 adds two default-false switches and the owner's chat to dingtalk_app, and lets dingtalk_outbox carry alerts and
      // approval cards (nullable columns, one CHECK, three indexes). The one UPDATE fills the new chat column of dingtalk_app.
      // No task, preserved relation, trigger, function or DONE fence is named: its approval_id is only a pointer.
      '2453_dingtalk_alerts',
      // 2454 creates dingtalk_chat_route, keyed to dingtalk_app and workspace, adds a default-false flag to dingtalk_thread and a
      // nullable column to dingtalk_inbound_event, and admits DINGTALK in the closed CHECKs of "conversation_turn"'s external
      // sender and "session"'s copy of it; 2455 validates them. No row is written, and no task, preserved relation,
      // trigger, function or DONE fence is named.
      '2454_dingtalk_groups', '2455_dingtalk_external_sender_validate',
      // 2456 adds a nullable column to dingtalk_chat_route. No row is written, and no task, preserved relation, trigger, function or
      // DONE fence is named: its session_id is only a pointer.
      '2456_dingtalk_group_follows',
      // 2457 creates dingtalk_setup_session with its indexes and a foreign key to "user". No row is written, and no task,
      // preserved relation, trigger, function or DONE fence is named.
      '2457_dingtalk_setup_session',
      // 2458 adds a nullable column to dingtalk_app and widens two CHECKs of the dingtalk_ tables. No row is written, and no task,
      // preserved relation, trigger, function or DONE fence is named.
      '2458_dingtalk_make_group',
      // 2459 resolves the open SOURCE_UNRESOLVED rows of "project_blocker", as 0266 did for its kind. No task row is written,
      // and no preserved relation, trigger, function or DONE fence is named.
      '2459_resolve_source_unresolved_blockers',
      // 2460 is one index on `activity`, built CONCURRENTLY. No row is written.
      '2460_team_audit_idx',
      // 2461 adds the nullable dingtalk_setup_session.account_id, the account a setup was decided in. No row is written.
      '2461_dingtalk_setup_session_account',
      // 2473 adds statement triggers on project_landing_candidate and managed_sandbox and the three functions they need, so the
      // Open list's version moves when either changes a row; they write `open_list_epoch` alone. No row is written at apply time,
      // and no preserved relation, trigger, function or DONE fence is named.
      '2473_open_list_landing_and_sandbox',
      // 2474 adds five nullable columns to `managed_sandbox_route` (`start_command`, `start_cwd`, `start_failure`, `start_claim_id`, `start_claim_until`), and names nothing else.
      '2474_preview_start_command',
      // 2475 creates `run_event_ping_sweep`, the saved position of the sweep that deletes run_event's stored progress
      // pings: at most one row, no foreign key. No existing table, row, trigger, function or DONE fence is touched.
      '2475_run_event_ping_sweep',
      // 2482 adds help_ask_conversation.draft, nullable with no default. No task or judgment data changes, and it creates
      // or replaces no function.
      '2482_help_ask_draft',
      // 2483 creates `help_ask_feedback`, the reports people send an admin from the assistant: a new table and its
      // indexes, with a foreign key to `task` that is set null when the task goes. No existing row, trigger, function
      // or DONE fence is touched.
      '2483_help_ask_feedback',
      // 2484 adds nullable user.signup_site without a default. No task, judgment, trigger or existing row changes.
      '2484_user_signup_site',
      // 2485 widens a CHECK on `oauth_login_flow`, the short-lived sign-ins in flight, to a third intent. It writes no
      // row and reads no judgment.
      '2485_google_password_flow',
      // 2486 adds account.closed_at, nullable with no default: when an owner deleted the team. No row is written, and no task,
      // preserved relation, trigger, function or DONE fence is named.
      '2486_team_closed_at',
      // 2487 adds the admins' answer, the page, the client and the screenshots to `help_ask_feedback`, and lets its
      // admin_id be NULL. It writes that table's rows alone; its foreign key to `task` stays, and no trigger, function
      // or DONE fence is touched.
      '2487_user_feedback',
      // 2488 relaxes one owner_request CHECK (a WIKI_CREATE card may name a workspace with no repository) and adds one
      // partial unique index on that table. No row is written, and no task, preserved relation, trigger, function, or
      // DONE fence is named.
      '2488_wiki_create_without_repository',
      // 2489 adds three nullable columns to dingtalk_app, with no default: what a bot's new sessions run on. No row is written,
      // and no task, preserved relation, trigger, function or DONE fence is named.
      '2489_dingtalk_new_session_model',
      // 2490 creates `help_ask_feedback_update`, what the admins told the sender of a report, and copies each earlier answer
      // into it. No task, preserved relation, trigger, function or DONE fence is named.
      '2490_feedback_updates',
      // 2491 adds a nullable column to feishu_chat_route and a default-false flag to feishu_thread. No row is written, and no task,
      // preserved relation, trigger, function or DONE fence is named: its session_id is only a pointer.
      '2491_feishu_make_group',
      // 2492 adds five nullable columns with no default to managed_sandbox, and their enum: what a sandbox remembers of its
      // preview's files. No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2492_sandbox_kept_mount',
      // 2493 adds a default-true flag to dingtalk_app: whether what the bot sends links to Orbit. Catalog only: no row is
      // written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2493_dingtalk_show_orbit',
      // 2500 creates `billing_account` and `billing_period`, both empty, and widens a CHECK on `managed_sandbox` by one hold.
      // No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2500_billing_accounts_and_periods',
      // 2501 creates `billing_entry`, empty, with its append-only trigger, and adds the nullable billing_period.closed_at.
      // No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2501_billing_entries',
      // 2502 creates `billing_limit_record`, empty, and widens the same CHECK on `managed_sandbox` by two holds. No row is
      // written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2502_billing_limits',
      // 2503 creates `billing_limit_state`, empty, adds `billing_limit_record.runner_id` and widens its CHECK and the two
      // stop-reason enums. No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2503_billing_running_limits',
      // 2520 creates `orbit_model_token`, the session tokens of Orbit's own models, and adds the nullable
      // account.orbit_models_user_id with no default. No row is written, and no task, preserved relation, trigger,
      // function or DONE fence is named.
      '2520_orbit_model_token',
      // 2521 creates `orbit_model_usage`, one row per request through /api/gw/models with SET NULL foreign keys so
      // rows outlive deleted sessions and drop erased accounts. No row is written, and no task, preserved relation,
      // trigger, function or DONE fence is named.
      '2521_orbit_model_usage',
      // 2522 creates `landing_hold`, one landing holding its target branch, with a foreign key to `project` and its
      // indexes. No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2522_landing_hold',
      // 2524 creates `orbit_model_credit`, the free credit a person accepted, and adds two columns with constant defaults to
      // `orbit_model_usage`. No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2524_orbit_model_credit',
      // 2525 reserves the provider slug `orbit-models` as 0436 did `orbit`: whatever key, pool or retired name held it takes
      // the next free name, `task.provider`, `task.model`, `task_route_decision` and BOUND run requests following it, and a
      // check on each table that holds slugs refuses it. No task is judged, reopened or deleted, and no task trigger, function or DONE fence is
      // named.
      '2525_orbit_models_provider',
      // 2526 adds MODEL to the kinds of `billing_entry`, whose cause check and one partial unique index it restates, and four
      // columns to `billing_account`, nullable or with a constant default. No row is written, and no task, preserved relation,
      // trigger, function or DONE fence is named.
      '2526_orbit_models_balance',
      // 2527 adds one partial index on `orbit_model_usage`. No row is written; no task, trigger, function or DONE fence is named.
      '2527_orbit_model_usage_balance_idx',
      // 2530 adds two nullable session columns without a default: the commit a queued merge puts in, and the branch a merge
      // with no target goes into. No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2530_session_merge_pinned_commit',
      // 2531 adds `landing_hold.result_notified_at` and restates `project_coordinator_wake_event_chk` with
      // `LANDING_HOLD_SUGGESTED` added and every other spelling kept. No row is written, and no task, preserved
      // relation, trigger, function or DONE fence is named.
      '2531_landing_hold_words',
      // 2532 adds nullable columns without a default to `session` (a merge waiting for a held branch) and one to
      // `project_landing_candidate`. No row is written, and no task, preserved relation, trigger, function or DONE fence is
      // named.
      '2532_session_queued_merge',
      // 2533 adds one partial index on `session`. No row is written; no task, trigger, function or DONE fence is named.
      '2533_session_queued_merge_idx',
      // 2534 lets `watch_target` name a landing hold: one CHECK with one more word. No row is written; no task, preserved
      // relation, trigger, function or DONE fence is named.
      '2534_watch_landing_hold',
      // 2535 adds nullable columns without a default to `github_pull_request` (three) and `project_integration_job` (one). No
      // row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2535_landing_hold_other_writers',
      // 2540 creates `account_join_link` and `account_join_request` and gives `email_outbox` a request and a fourth kind. No
      // task, preserved relation, trigger, function or DONE fence is named.
      '2540_account_join_link',
      // 2541 adds a default-false flag to dingtalk_app: whether a reply is shown while it is written. Catalog only: no row
      // is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2541_dingtalk_live_replies',
      // 2543 adds a nullable help_ask_id to share_link, replaces its one-root CHECK and adds a foreign key, a partial index and
      // the unique (id, owner_id) on help_ask_conversation that key references. No row is written, and no task, preserved
      // relation, trigger, function or DONE fence is named.
      '2543_share_link_help_ask',
      // 2545 adds a default-false flag to help_ask_feedback_update: the sender of a report wrote it. Catalog only: no row is
      // written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2545_feedback_replies',
      // 2546 adds a nullable text column to session: why a task's run starts where it does. No row is written, and no task,
      // preserved relation, trigger, function or DONE fence is named.
      '2546_session_source_reason',
      // 2547 adds two default-false flags to managed_runner, widens its seat CHECK and adds a trigger there, then renames
      // the Cloud Machines of team accounts in managed_runner and runner. No task, preserved relation or DONE fence is named.
      '2547_team_cloud_machine',
      // 2548 widens billing_limit_record_said_chk so `asked` may also say REGISTERED_RUNNER. Catalog only: no row is written,
      // and no task, preserved relation, trigger, function or DONE fence is named.
      '2548_billing_registered_runner_limit',
      // 2549 adds the standalone email_verification_code table and widens sign_in_provider_provider_chk to include `email`.
      // No row is written, and no task, preserved relation, trigger, function or DONE fence is named.
      '2549_email_signup_and_reset',
      // 2550 creates `billing_notice`, adds `email_cycle` (default 0) and nullable `email_*` columns to `billing_limit_state`,
      // and gives `email_outbox` a `billing_notice_id` column and a fifth kind (`BILLING_NOTICE`). No row is written, and no
      // task, preserved relation, trigger, function or DONE fence is named.
      '2550_billing_notice_email',
      // 2551 replaces the function that guards a session's engine (docs/limit-engine-switch-design.md). It writes no row
      // and touches no task, judgment or evidence.
      '2551_session_engine_switch',
      // 2552 switches dingtalk_app.live_replies on by default (updating existing dingtalk_app rows) and adds nullable
      // emotion_state, card_state and card_updated_at columns to dingtalk_inbound_event. No task, preserved relation,
      // trigger, function or DONE fence is named.
      '2552_dingtalk_live_status'],

    'a later migration exists; re-read it before trusting the assertions above');
  // Stated rather than described: 0230's fence differs from 0228's by exactly one added lane.
  const later = readFileSync(
    path.join(MIGRATIONS, '0230_executable_exit_code_judgment', 'migration.sql'), 'utf8',
  );
  const executable = (sql: string): string[] => {
    const start = sql.indexOf('CREATE OR REPLACE FUNCTION "task_done_canonical_writer_fence"');
    return sql.slice(start, sql.indexOf('$$ LANGUAGE plpgsql;', start))
      .split('\n').map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('--'));
  };
  const carried = executable(REMOVAL_SQL);
  const restated = executable(later);
  const added = restated.filter((line) => !carried.includes(line));
  assert.deepEqual(added, [
    'IF NOT canonical',
    'AND NEW."completion_criterion" = \'EXECUTABLE\'::"task_completion_criterion"',
    'AND NEW."acceptance_command" IS NOT NULL',
    'AND NEW."acceptance_expected_exit_code" IS NOT NULL THEN',
    "HINT = 'let the declared acceptance command run, or record a verification verdict; "
      + "EVIDENCE_JUDGMENT is declared but has no implementation';",
  ], '0230 changed a line of the fence that 0228 owns');
  const lost = carried.filter((line) => !restated.includes(line));
  assert.deepEqual(lost, [
    "HINT = 'record a verification verdict; EXECUTABLE and EVIDENCE_JUDGMENT are declared but "
      + "have no implementation';",
  ], '0230 dropped a lane 0228 wrote: a CREATE OR REPLACE is how that happens silently');
  // 0177 itself is immutable and still declares the pair this change kept.
  const declaration = readFileSync(
    path.join(MIGRATIONS, '0177_task_executable_acceptance', 'migration.sql'), 'utf8',
  );
  assert.match(declaration, /"acceptance_command"/u);
  assert.match(declaration, /"acceptance_expected_exit_code"/u);
  assert.match(declaration, /task_executable_acceptance_pair/u);
});

test('after 0246, no migration number is used twice: a duplicate reorders the ledger by string, not by intent', () => {
  const dirs = readdirSync(MIGRATIONS).filter((dir) => /^\d{4}_/.test(dir)).sort();
  // Prisma identifies a migration by its WHOLE directory name, so two branches can each add a
  // `0249_*` under a different name and each `migrate deploy` stays green on its own; the
  // collision only surfaces once they are merged, and from then on which of the two runs first is
  // decided by the rest of the name rather than by the order their authors meant. The deepEqual
  // above notices such a pair only by accident — it fails because the list GREW — and would go
  // green again the moment both halves were dutifully added to it. This says the thing itself.
  //
  // Holes are expected and fine (0247 and 0248 were spent renumbering the pair this came from),
  // so what is asserted is "no number twice", never "the numbers are consecutive".
  //
  // Everything at or below this number predates the rule and is exempt; the failure message says
  // why that floor cannot be lowered.
  const EXEMPT_THROUGH = '0246';
  // One shared number above the floor, for the same reason as the ones below it: both halves were applied on
  // production (0990_schedule_land at 2026-11-17 08:24Z, 0990_runner_keep_free_default with the 15:39Z release)
  // before the collision was seen, so renaming either would run it again there, and 0990_schedule_land's
  // `ALTER TYPE … ADD VALUE 'LAND'` would then fail the deploy. The two touch unrelated tables, so their order does
  // not matter. Exactly this pair: any other number shared after 0246 still fails below.
  const APPLIED_SHARED: Readonly<Record<string, readonly string[]>> = {
    '0990': ['0990_runner_keep_free_default', '0990_schedule_land'],
    // 2227_managed_sandbox_kind (the Android sandbox rollout line) was applied on production at 2026-12-07 09:32Z
    // while main took 2227_grok_engine in v0.1.261-beta.191; renaming the first would run it again there. One
    // touches managed_sandbox and the other the task engine check and dispatch slugs, so their order does not matter.
    '2227': ['2227_grok_engine', '2227_managed_sandbox_kind'],
  };
  const byNumber = new Map<string, string[]>();
  for (const dir of dirs) {
    const number = dir.slice(0, 4);
    if (number <= EXEMPT_THROUGH) continue;
    if (APPLIED_SHARED[number]?.includes(dir)) continue;
    byNumber.set(number, [...(byNumber.get(number) ?? []), dir]);
  }
  const shared = [...byNumber].filter(([, group]) => group.length > 1);
  assert.deepEqual(shared.map(([number]) => number), [],
    `${shared.map(([number, group]) => `${number} is claimed by ${group.join(' and ')}`).join('; ')}`
    + ' — two migrations after 0246 share a number, so the ledger is no longer totally ordered.'
    + ' Renumber the later one to the next free number. Do NOT lower the 0246 floor to make this'
    + ' pass: main carries 28 shared numbers below it (0064_session_last_user_text /'
    + ' 0064_session_tags, on up to 0226) that cannot be fixed, because `_prisma_migrations`'
    + ' records an applied migration by its directory name — renaming one makes `migrate deploy`'
    + ' on a live deployment run it again as a migration it has never seen.'
    + ' 0246_project_acceptance_landed_wake is the highest number below which that holds, which is'
    + ' the only reason the floor sits there.');
});
