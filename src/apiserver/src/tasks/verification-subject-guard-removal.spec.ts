import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { TRIGGER_WRITE_SOURCES } from '../common/db-write-inventory';
import { manualRunnableTaskSql } from './manual-runnable-task-sql';

/**
 * 0224 removed the verification-subject dispatch guard 0207 installed. This is the static half of
 * that removal: what the migration text says, what the trigger inventory says, and what no line of
 * live source may say any more.
 *
 * It is a string search rather than a compile check for the reason the sibling removal suites give:
 * this codebase reaches PostgreSQL through `$queryRaw`, so a dropped trigger survives `tsc` and
 * fails at run time. `prisma/migrations` is excluded from the scan because it is the append-only
 * record of how the schema got here — 0207 must still be able to create what 0224 drops.
 */

const ROOT = path.resolve(__dirname, '../../../..');
const API = path.resolve(__dirname, '../..');
const MIGRATIONS = path.join(API, 'prisma/migrations');
const INSTALL = path.join(MIGRATIONS, '0207_verification_subject_dispatch_guard/migration.sql');
const REMOVAL_DIR = '0224_verification_subject_dispatch_guard_removal';
const REMOVAL = path.join(MIGRATIONS, REMOVAL_DIR, 'migration.sql');
const INSTALL_SQL = readFileSync(INSTALL, 'utf8');
const REMOVAL_SQL = readFileSync(REMOVAL, 'utf8');

function read(relative: string): string {
  return readFileSync(path.join(ROOT, relative), 'utf8');
}

/** The three triggers 0207 installed on core tables, exactly as the catalog named them. */
const DROPPED_TRIGGERS: ReadonlyArray<[string, string]> = [
  ['session', 'session_verification_subject_guard_insert'],
  ['session', 'session_verification_subject_guard_update'],
  ['task', 'task_verification_subject_live_session_guard'],
];

/** The two trigger functions behind them. */
const DROPPED_FUNCTIONS = [
  'session_verification_subject_guard',
  'task_verification_subject_live_session_guard',
];

/**
 * Everything no live line of source may still name.
 *
 * The two `session` trigger names are omitted deliberately: each contains the function name, so a
 * line naming one is already reported once. `TASK_VERIFICATION_SUBJECT:` carries its colon because
 * `TASK_VERIFICATION_SUBJECT_BUSY` and `TASK_VERIFICATION_SUBJECT_SUPERSEDED` are 0130's, they are
 * still raised, and the service still has to translate them.
 */
const DROPPED_NAMES = [
  'session_verification_subject_guard',
  'task_verification_subject_live_session_guard',
  'TASK_VERIFICATION_SUBJECT_LIVE_SESSION',
  'TASK_VERIFICATION_SUBJECT:',
];

/**
 * Every file the worktree actually has — what git tracks AND what it merely knows about — minus
 * the migration ledger and the build output.
 *
 * `--others --exclude-standard` is load-bearing: plain `git ls-files` reports the INDEX, so a file
 * that has been written and not staged would be invisible to the scan below, which is exactly the
 * state a spec is in while it is being written.
 */
function sourceFiles(root: string = ROOT): string[] {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter(Boolean);
  return [...new Set(listed)]
    .filter((file) => !file.startsWith('src/apiserver/prisma/migrations/'))
    // Frozen evidence reports record what was run at the time, for the same reason the migration
    // ledger is excluded above: they are history, not a live caller.
    .filter((file) => !file.startsWith('docs/evidence/'))
    .filter((file) => existsSync(path.join(root, file)) && statSync(path.join(root, file)).isFile());
}

/** A line that carries no code at all: a `//` comment, a block opener, or its ` * ` continuation. */
export function isProseLine(line: string): boolean {
  return /^\s*(\/\/|\/\*|\*)/.test(line);
}

/**
 * Which of `needles` this one line still puts in front of PostgreSQL. Empty for prose; otherwise
 * every name the line spells out, string literals included — a dropped trigger reached through
 * `$executeRaw` survives `tsc` and fails on the server.
 */
export function namesDroppedObject(line: string, needles: readonly string[]): string[] {
  if (isProseLine(line)) return [];
  return needles.filter((needle) => line.includes(needle));
}

// (a) --------------------------------------------------------------------------------------------
test('(a) 0224 drops all three 0207 triggers and both of their functions by name', () => {
  for (const [table, trigger] of DROPPED_TRIGGERS) {
    assert.match(INSTALL_SQL, new RegExp(`CREATE TRIGGER "${trigger}"`),
      `${trigger} must be one 0207 actually installed`);
    assert.match(REMOVAL_SQL, new RegExp(`DROP TRIGGER ${trigger} ON ${table};`),
      `${trigger} on ${table} must be dropped by name`);
  }
  for (const fn of DROPPED_FUNCTIONS) {
    assert.match(REMOVAL_SQL, new RegExp(`DROP FUNCTION ${fn}\\(\\);`),
      `${fn}() must be dropped, not left behind as an unreachable body`);
  }
  // Nothing replaces them: the rule they duplicated lives in the service door.
  assert.doesNotMatch(REMOVAL_SQL, /CREATE\s+(?:CONSTRAINT\s+)?TRIGGER/);
  assert.doesNotMatch(REMOVAL_SQL, /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION/);
});

test('(a) the similarly named 0130 guard is not collateral', () => {
  // `task_verification_subject_guard` polices where a `verifies_task_id` may point. Different job,
  // different migration, and it stays — a `DROP` whose prefix matched would take it out silently.
  // Read out of the DROP statements rather than the whole file, because the migration's own header
  // names it: saying which neighbour is deliberately spared is not sparing it.
  const dropped = [...REMOVAL_SQL.matchAll(/DROP (?:TRIGGER|FUNCTION) ([a-z0-9_]+)/g)]
    .map((hit) => hit[1]);
  assert.equal(dropped.includes('task_verification_subject_guard'), false,
    '0130\'s task_verification_subject_guard must not be dropped');
  assert.ok(
    TRIGGER_WRITE_SOURCES.some((entry) =>
      entry.trigger === 'task_verification_subject_guard'
      && entry.since === '0130_task_supersession_dispatch_guard'),
    '0130\'s guard must still be registered as installed',
  );
});

// (a) the rule the triggers duplicated is still enforced -------------------------------------------
test('(a) the service door still owns the rule, under the lock the triggers relied on', () => {
  // 0207's own header says the triggers preserved a rule "service gates and readiness use". This
  // is that rule, and the lock it is read under: without them the removal would not be a removal.
  //
  // The rule is read off `completion_policy`, not off `completion_criterion`. Those are two
  // questions — who settles this task, and whether the row has work of its own — and while they
  // were asked as one, a task that has work AND needs an independent check was undispatchable.
  // What 0207 protected is the first sentence only: a row nothing but a verdict can finish must
  // not be handed a Session.
  const aggregation = read('src/apiserver/src/projects/task-aggregation.ts');
  assert.match(aggregation,
    /fact\.completionPolicy === 'VERIFICATION_PASSED' && fact\.verifiesTaskId == null\) return true/);
  const sessions = read('src/apiserver/src/sessions/sessions.service.ts');
  assert.match(sessions, /if \(startsTaskWork && taskStartOwnedByCompletion\(\{/);
  assert.match(sessions, /FOR SHARE OF t/);
  const runnable = read('src/apiserver/src/tasks/manual-runnable-task-sql.ts');
  assert.match(runnable, /completion_policy = 'VERIFICATION_PASSED'::task_completion_policy/);
  assert.match(runnable, /verifies_task_id IS NULL/);
  // Retry's locked re-read is the same rule, written in SQL because it has to be answered under the
  // lock rather than from the snapshot the sweep selected on. Two spellings that disagree is how an
  // ordinary work row's transient failure gets refunded and permanently disarmed as if it were AG6.
  const retry = read('src/apiserver/src/sessions/auto-retry.service.ts');
  assert.match(retry,
    /t\."completion_policy"::text = 'VERIFICATION_PASSED'\s*\n\s*AND t\."verifies_task_id" IS NULL/u);
});

test('(a) and the Ready predicate kills the gate row by policy, never by criterion', () => {
  // Asserted on the SQL the builder actually emits rather than on the file it is written in, so
  // prose about the old spelling cannot fail it and a clause reinstated under a different layout
  // cannot pass it. `manualRunnableTaskSql` is spliced raw into the Ready tab, every project-scoped
  // "Ready to run" surface and the execute gate, so this one string is what they all agree on.
  const sql = manualRunnableTaskSql('t');
  assert.match(sql, /NOT \(\s*t\.completion_policy = 'VERIFICATION_PASSED'::task_completion_policy\s*AND t\.verifies_task_id IS NULL\s*\)/u,
    'a row only an independent verdict can finish still has nothing to dispatch');
  assert.doesNotMatch(sql, /completion_criterion/u,
    'a VERIFICATION criterion no longer says anything about whether this row has work to run');
  // The alias is the caller's, so a second surface cannot be quietly excluded from the same rule.
  assert.match(manualRunnableTaskSql('verifier_task'),
    /verifier_task\.completion_policy = 'VERIFICATION_PASSED'::task_completion_policy/u);
});

// (b) --------------------------------------------------------------------------------------------
test('(b) the 0208 coordinator-context columns are kept, and the protocol reading them is intact', () => {
  // The retention decision, stated as a checked fact rather than only as a sentence in a comment.
  // These three columns are read on the session delivery path and written on turn completion and
  // event ingestion, and the runner binary advertises the capability that switches the path on.
  // Deleting them would not remove dead machinery, it would delete a live one-attach-per-engine-
  // context protocol and put the full coordinator instruction block back on every user message.
  const schema = read('src/apiserver/prisma/schema.prisma');
  for (const declaration of [
    'coordinatorContextEpoch Int @default(0) @map("coordinator_context_epoch")',
    'coordinatorContextAckKey String? @map("coordinator_context_ack_key")',
    'coordinatorContextKey String? @map("coordinator_context_key")',
  ]) {
    assert.ok(schema.includes(declaration), `${declaration} must still be declared`);
  }
  const controller = read('src/apiserver/src/runner-api/runner-api.controller.ts');
  assert.match(controller, /'session-claude-coordinator-context-v1'/);
  assert.match(controller, /'session-codex-coordinator-context-v1'/);
  assert.match(controller, /"coordinator_context_key" AS "coordinatorContextKey"/);
  // Both ends of the wire, so a future removal cannot take one side and leave the other.
  const transport = read('src/runner-go/transport.go');
  assert.match(transport, /sessionClaudeCoordinatorContextV1\s+=\s+"session-claude-coordinator-context-v1"/);
  assert.match(transport, /sessionCodexCoordinatorContextV1\s+=\s+"session-codex-coordinator-context-v1"/);
  // And the correctness-first fallback every runtime without that capability still takes.
  assert.match(read('src/apiserver/src/projects/coordinator-opening.ts'),
    /export function appendCoordinatorDeliveryContext\(/);
});

// (c) --------------------------------------------------------------------------------------------
test('(c) no live source names a dropped trigger, function or retired error string', () => {
  const residual: string[] = [];
  for (const file of sourceFiles()) {
    // Only this suite and its pg half are exempt: they hold the lists above and the catalog
    // queries. Every other file stays in the scan, and it is `namesDroppedObject` rather than a
    // path that decides whether one of its lines is a call site or a sentence about one.
    if (file === 'src/apiserver/src/tasks/verification-subject-guard-removal.spec.ts') continue;
    if (file === 'src/apiserver/src/tasks/verification-subject-guard-removal.pg.spec.ts') continue;
    const source = read(file);
    if (!source.includes('verification_subject') && !source.includes('VERIFICATION_SUBJECT')) continue;
    source.split('\n').forEach((line, index) => {
      for (const needle of namesDroppedObject(line, DROPPED_NAMES)) {
        residual.push(`${file}:${index + 1}: ${needle}`);
      }
    });
  }
  assert.deepEqual([...new Set(residual)].sort(), [],
    'no live source may still name a dropped trigger, call a dropped function, or match an error '
      + 'string nothing can raise any more');
});

test('(c) negative control: the scan would still report a forged call site, and lets prose through', () => {
  const forged =
    "  await db.$executeRawUnsafe('ALTER TABLE task DISABLE TRIGGER task_verification_subject_live_session_guard');";
  assert.deepEqual(namesDroppedObject(forged, DROPPED_NAMES),
    ['task_verification_subject_live_session_guard'],
    'a dropped trigger named from live code must be reported');
  assert.deepEqual(
    namesDroppedObject('  if (/TASK_VERIFICATION_SUBJECT: /.test(message)) return null;', DROPPED_NAMES),
    ['TASK_VERIFICATION_SUBJECT:'],
    'and so must a translation of an error nothing raises any more');
  assert.deepEqual(
    namesDroppedObject(' * `session_verification_subject_guard` used to refuse that INSERT.',
      DROPPED_NAMES),
    [], 'a sentence about a dropped trigger is not a call to it');
  // Prose is a property of the whole line, so a trailing comment cannot launder the statement it
  // is attached to.
  assert.deepEqual(
    namesDroppedObject('  await q(); // task_verification_subject_live_session_guard', DROPPED_NAMES),
    ['task_verification_subject_live_session_guard'],
    'a comment tacked onto a live statement does not excuse it');
  // And the two 0130 markers the service still translates must not be swept up by the prefix.
  assert.deepEqual(
    namesDroppedObject('  if (/TASK_VERIFICATION_SUBJECT_BUSY/.test(message)) return retry;',
      DROPPED_NAMES),
    [], '0130\'s BUSY marker is still raised and must stay translated');
  assert.deepEqual(
    namesDroppedObject('  if (/TASK_VERIFICATION_SUBJECT_SUPERSEDED/.test(message)) return gone;',
      DROPPED_NAMES),
    [], 'and so is its SUPERSEDED marker');
});

// (g) --------------------------------------------------------------------------------------------
/**
 * The core tables this removal touches, and their neighbours, after 0224.
 *
 * Written out rather than counted: "40 triggers" is satisfied by removing three and adding three,
 * and the thing criterion (g) is about is that nothing ELSE moved. `db-write-inventory.spec.ts`
 * ties this list to a replay of every migration, and the pg half of this suite ties it to the
 * server, so an entry here that no database installs is caught from both sides.
 *
 * `project` is deliberately outside the census. It is a core table, but it is not one 0207 or 0224
 * touches, and a sibling removal landing on it would fail this suite for something that is not this
 * removal — which is the same mistake as measuring subtraction against `main...HEAD`.
 */
const CENSUS_TABLES = ['conversation_turn', 'run_event', 'session', 'task'];

const CORE_TRIGGERS_AFTER: Readonly<Record<string, readonly string[]>> = {
  conversation_turn: [
    // 0484's: the Open list's version counter, and the delivery moment its evidence-review
    // deadline is stamped from. SIBLING changes, like the rest of this list.
    'conversation_turn_evidence_review_deadline',
    'conversation_turn_open_list_epoch_delete',
    'conversation_turn_open_list_epoch_insert',
    'conversation_turn_open_list_epoch_update',
  ],
  run_event: ['run_event_ingestion_provenance_guard'],
  session: [
    // 0414's: a session's recorded engine is claimed and leased only by a transaction that declares it
    // reads it, so an older control plane cannot run it on the engine its slug suggests. Another SIBLING
    // change, like the two below it.
    'session_acquisition_engine_guard',
    'session_admission_lock_order_insert_delete',
    'session_admission_lock_order_update',
    // 0367's: an older control plane's claim cannot start an Antigravity row as Claude, the same
    // fence 0080 put up for OpenCode (`session_opencode_runner_claim_guard` below). A SIBLING change.
    'session_antigravity_runner_claim_guard',
    'session_completed_at_compat',
    // 0426's: Cursor CLI claims and inbox acquisitions require the request's and the persisted
    // heartbeat's declarations, as 0377's do for DeepSeek Harness. Another SIBLING change.
    'session_cursor_runner_acquisition_guard',
    'session_dispatch_dependency_check',
    // 0377's: DeepSeek Harness claims and positive inbox acquisitions require the current
    // request and persisted heartbeat declarations. Another SIBLING change.
    'session_dsh_runner_acquisition_guard',
    // 0414's: a run an older control plane creates on a task's pinned credential takes the task's
    // engine pin, and a recorded engine never changes.
    'session_engine_from_task_pin',
    'session_engine_immutable',
    // 2227's: Grok Build claims and inbox acquisitions require the request's and the persisted heartbeat's
    // declarations, as 0426's do for Cursor CLI. Another SIBLING change.
    'session_grok_runner_acquisition_guard',
    // 0850's: a session is a help center Ask for its whole life or never; the column is written by the
    // Ask's create alone. Another SIBLING change.
    'session_help_ask_guard',
    // 1434's: a session that ends or is completed moves `listed_at`, the session list's order key. Another SIBLING
    // change.
    'session_listed_at_settle',
    'session_merge_projection_checkpoint_authority_trg',
    // 0484's: the Open list's version counter, bumped by the session row itself. A SIBLING change.
    'session_open_list_epoch_delete',
    'session_open_list_epoch_insert',
    'session_open_list_epoch_update',
    'session_opencode_runner_claim_guard',
    // 2360's: a personal account's session is its one person's, and a team's is answered for by its requester. A
    // SIBLING change, as 2362's `session_visibility_changed` below is.
    'session_people_default',
    // 2304's: PI claims and inbox acquisitions require the request's and the persisted heartbeat's
    // declarations, as 0426's and 2227's do for Cursor CLI and Grok Build. Another SIBLING change.
    'session_pi_runner_acquisition_guard',
    'session_project_capacity_serialize_insert_delete',
    'session_project_capacity_serialize_update',
    // 0352's: an asking session that stops for good marks the outcomes held for its next turn, so
    // its task is told them instead. Another SIBLING change.
    'session_request_asker_stopped',
    // 0350's session-request close: a session's run ending, or the session being completed or
    // moved to Trash, closes the requests still waiting on it. Another SIBLING change.
    'session_request_recipient_ended',
    // 2246's: a session is the Scheduled page's chat for its whole life or never; the column is written by the chat's
    // create alone. Another SIBLING change.
    'session_schedule_chat_guard',
    // 0231's SOURCE snapshot freeze guard: the selector and the pin are frozen facts, and this is
    // the database's own refusal of every later write to those columns. Added by a SIBLING change,
    // not by 0207 or 0224 — which is exactly what this list exists to make visible.
    'session_source_freeze_guard',
    'session_superseded_task_guard',
    'session_superseded_task_revive_guard',
    // 2362's: a change to who may see a team's session is announced to the open streams.
    'session_visibility_changed',
    // 0476's: a session is a wiki chat for its whole life or never; the column is written by the
    // chat's create alone. Another SIBLING change.
    'session_wiki_chat_space_guard',
    // 1611's: session.phase follows the facts, fired after every other BEFORE trigger. A SIBLING change.
    'session_zz_phase',
    // 0370's: a session that ends records, on the confirmation reviews still waiting on it, that their
    // reviewer ended (docs/owner-confirmation-review-contract.md §3.1). Another SIBLING change.
    'task_owner_confirmation_review_reviewer_ended',
  ],
};

test('(g) exactly the three 0207 triggers left, and nothing installed before them moved', () => {
  const byTable = new Map<string, string[]>();
  for (const entry of TRIGGER_WRITE_SOURCES) {
    byTable.set(entry.table, [...(byTable.get(entry.table) ?? []), entry.trigger].sort());
  }
  for (const [table, expected] of Object.entries(CORE_TRIGGERS_AFTER)) {
    assert.deepEqual(byTable.get(table) ?? [], expected, `${table}'s trigger set changed`);
  }
  // `task` carries 24; naming all of them here would restate the inventory rather than check it.
  // What matters for it is the same two properties, stated directly.
  const core = TRIGGER_WRITE_SOURCES.filter((entry) => CENSUS_TABLES.includes(entry.table));
  assert.equal(core.length, 75,
    'these four tables carried 43 triggers before 0224, 40 after it, 39 once 0226 removed '
    + '`failure_successor_task_binding_immutable` from `task`, 38 once 0227 removed '
    + '`task_executable_plan_bind` with the EXECUTABLE acceptance runtime, 35 once 0228 '
    + 'removed the two `task_judgment_verifier_*` guards and '
    + '`task_open_verification_request_carrier_guard` with the judgment machinery, 36 once '
    + '0231 added `session_source_freeze_guard` to `session` with the SOURCE snapshot, 37 once '
    + '0271 added `task_progress_epoch_advance` to `task` with the lifecycle epoch, 40 once '
    + '0280 added the three `task_list_task_count_*` triggers to `task` — the maintained list '
    + 'count that replaced an unfiltered whole-table aggregate on every read of GET /task-lists — '
    + 'and 43 once 0282 added the three `project_task_status_count_*` triggers to `task`, the same '
    + 'maintained-count shape for one project\'s per-status tally, 44 once 0350 added '
    + '`session_request_recipient_ended` to `session`, 45 once 0352 added '
    + '`session_request_asker_stopped` to it, 46 once 0367 added '
    + '`session_antigravity_runner_claim_guard` with the Antigravity runtime, and 47 once 0370 '
    + 'added `task_owner_confirmation_review_reviewer_ended` to `session` — and 46 on this line, '
    + 'where 0329 removed 0122\'s `task_dispatch_authority_derive` with the column it stamped, '
    + 'and 47 once 0377 added `session_dsh_runner_acquisition_guard` for DeepSeek Harness, and 50 '
    + 'once 0414 added `session_acquisition_engine_guard`, `session_engine_from_task_pin` and '
    + '`session_engine_immutable` with the recorded session engine, and 51 once 0426 added '
    + '`session_cursor_runner_acquisition_guard` for Cursor CLI, and 53 once 0441 added '
    + '`project_rollup_candidate_task_insert` and `project_rollup_candidate_task_update` to `task`, '
    + 'appending the tasks GET /projects has to classify itself, and 54 once 0476 added '
    + '`session_wiki_chat_space_guard` to `session`, which refuses a write that would change the '
    + 'wiki space a session is a chat of, and 64 once 0484 made the Open list\'s data version '
    + 'cheap: three `open_list_epoch_*` triggers on `task`, three on `session`, and three plus '
    + '`conversation_turn_evidence_review_deadline` on `conversation_turn`, and 65 once 0615 added '
    + '`task_fork_guard` to `task`, which refuses a write that would change where a forked task starts, and 66 once '
    + '0850 added `session_help_ask_guard` to `session`, which refuses a write that would make a session an Ask or not, '
    + 'and 67 once 1060 added `condition_ended_with_task` to `task`, which ends a task\'s condition when it is cancelled, '
    + 'done or failed, and 68 once 1434 added `session_listed_at_settle` to `session`, which moves the session list\'s '
    + 'order key when a session ends or is completed, and 70 once 1611 added `session_aa_turn_state_from_status` and '
    + '`session_zz_phase` to `session`, which kept the row\'s own `turn_state` and `phase` from its stored word; 1671 '
    + 'replaced the first with `session_aa_status_from_facts`, which kept the stored word from the facts, and 69 once '
    + '1711 dropped it with the column, and 70 once 2227 added `session_grok_runner_acquisition_guard` to `session`, '
    + 'which lets a Grok Build session be claimed only by a runner and a request that declare Grok, and 71 once 2246 '
    + 'added `session_schedule_chat_guard` to `session`, which refuses a write that would make a session the Scheduled '
    + 'page chat or not, and 72 once 2304 added `session_pi_runner_acquisition_guard` to `session`, which lets a Pi '
    + 'session be claimed only by a runner and a request that declare Pi, and 71 once 2341 dropped 0132\'s dependency '
    + 'revision seed from `task` with the revision table nothing read, and 75 once 2360 and 2362 added '
    + '`*_people_default` and `*_visibility_changed` to `session` and `task`, which name the people of a personal '
    + 'account\'s work and announce a change to who may see a team\'s');
  assert.deepEqual(core.filter((entry) => entry.since.startsWith('0207_')), [],
    'no trigger attributed to 0207 may still be registered');
  // Every one of them installed BEFORE 0207 is still here. Derived from the inventory's own
  // `since`, so it cannot be satisfied by editing a number.
  const olderThan0207 = core.filter((entry) => Number(entry.since.slice(0, 4)) < 207);
  assert.equal(olderThan0207.length, 32,
    'the 32 triggers on these tables that predate 0207 must all survive it — 37 until 0228 '
    + 'removed three of them, all three being 0192 guards that read the judgment request table, '
    + '34 until 0329 removed 0122\'s `task_dispatch_authority_derive` with the column it stamped, '
    + 'and 33 until 2341 removed 0132\'s dependency revision seed with the revision table nothing read');
  assert.deepEqual(
    core.filter((entry) => Number(entry.since.slice(0, 4)) >= 207).map((entry) => entry.trigger).sort(),
    ['condition_ended_with_task',
      'conversation_turn_evidence_review_deadline',
      'conversation_turn_open_list_epoch_delete',
      'conversation_turn_open_list_epoch_insert',
      'conversation_turn_open_list_epoch_update',
      'project_rollup_candidate_task_insert', 'project_rollup_candidate_task_update',
      'project_task_status_count_delete', 'project_task_status_count_insert',
      'project_task_status_count_move', 'run_event_ingestion_provenance_guard',
      'session_acquisition_engine_guard',
      'session_antigravity_runner_claim_guard',
      'session_cursor_runner_acquisition_guard',
      'session_dsh_runner_acquisition_guard',
      'session_engine_from_task_pin', 'session_engine_immutable',
      'session_grok_runner_acquisition_guard',
      'session_help_ask_guard',
      'session_listed_at_settle',
      'session_open_list_epoch_delete', 'session_open_list_epoch_insert', 'session_open_list_epoch_update',
      'session_people_default',
      'session_pi_runner_acquisition_guard',
      'session_request_asker_stopped', 'session_request_recipient_ended', 'session_schedule_chat_guard',
      'session_source_freeze_guard',
      'session_visibility_changed',
      'session_wiki_chat_space_guard',
      'session_zz_phase',
      'task_fork_guard',
      'task_list_task_count_delete', 'task_list_task_count_insert', 'task_list_task_count_relist',
      'task_open_list_epoch_delete', 'task_open_list_epoch_insert', 'task_open_list_epoch_update',
      'task_owner_confirmation_review_reviewer_ended', 'task_people_default', 'task_progress_epoch_advance',
      'task_visibility_changed'],
    'the only triggers here newer than 0207 are the ones a later migration installed and kept — '
    + '0220\'s `run_event_ingestion_provenance_guard`, 0231\'s `session_source_freeze_guard`, '
    + '0271\'s `task_progress_epoch_advance`, 0280\'s three `task_list_task_count_*` and 0282\'s '
    + 'three `project_task_status_count_*`, 0350\'s `session_request_recipient_ended`, 0352\'s '
    + '`session_request_asker_stopped`, 0367\'s `session_antigravity_runner_claim_guard` and '
    + '0370\'s `task_owner_confirmation_review_reviewer_ended` and '
    + '0377\'s `session_dsh_runner_acquisition_guard` and 0414\'s `session_acquisition_engine_guard`, '
    + '`session_engine_from_task_pin` and `session_engine_immutable` and 0426\'s '
    + '`session_cursor_runner_acquisition_guard` and 0441\'s two `project_rollup_candidate_task_*` '
    + 'and 0476\'s `session_wiki_chat_space_guard`. '
    + '0484\'s nine `open_list_epoch_*` triggers and `conversation_turn_evidence_review_deadline`, '
    + 'and 0615\'s `task_fork_guard`, and 0850\'s `session_help_ask_guard`, and 1060\'s `condition_ended_with_task`, '
    + 'and 1434\'s `session_listed_at_settle` and 1611\'s `session_zz_phase`, and 2227\'s '
    + '`session_grok_runner_acquisition_guard`, and 2246\'s `session_schedule_chat_guard`, and the '
    + '`*_people_default` of 2360 and `*_visibility_changed` of 2362. '
    + '0212\'s `failure_successor_task_binding_immutable` was another, and 0226 removed it',
  );
  assert.ok(
    TRIGGER_WRITE_SOURCES.some((entry) => entry.trigger === 'task_verification_subject_guard'),
    '0130\'s guard, whose name this removal came closest to matching, must still be registered',
  );
});

// (h) --------------------------------------------------------------------------------------------
test('(h) 0224 names nothing in the project_acceptance family, or any other protected wall', () => {
  for (const prefix of [
    'project_acceptance_',
    'task_executable_',
    'failure_continuation_',
    'failure_successor_',
    'executable_runtime_',
  ]) {
    assert.equal(REMOVAL_SQL.includes(prefix), false,
      `${prefix}* is a load-bearing wall and 0224 may not so much as name it`);
  }
  // Stated positively as well: the whole migration is five DROPs and nothing else.
  const statements = REMOVAL_SQL
    .split('\n')
    .filter((line) => !line.startsWith('--') && line.trim().length > 0)
    .map((line) => line.trim());
  assert.deepEqual(statements, [
    'BEGIN;',
    'DROP TRIGGER session_verification_subject_guard_insert ON session;',
    'DROP TRIGGER session_verification_subject_guard_update ON session;',
    'DROP TRIGGER task_verification_subject_live_session_guard ON task;',
    'DROP FUNCTION session_verification_subject_guard();',
    'DROP FUNCTION task_verification_subject_live_session_guard();',
    'COMMIT;',
  ]);
});

// (i) --------------------------------------------------------------------------------------------
test('(i) this is subtraction: no new service, no new resident process, less installed schema', () => {
  const compose = read('docker-compose.yml');
  const services = [...(compose.match(/^services:\n([\s\S]*?)(?=^\S|\Z)/m)?.[1] ?? '')
    .matchAll(/^ {2}([a-z][a-z0-9_-]*):$/gm)].map((hit) => hit[1]).sort();
  // wiki-worker and its start:wiki-worker are the wiki's server-side executor, which the account owner
  // added on 2026-10-07 (docs/wiki-server-execution-design.md §4.1), not this removal;
  // test/compose-topology.test.mjs (l) pins its whole definition.
  // docker-channel is the managed runners' restricted Docker channel, which the account owner allowed on
  // 2026-10-17 under a Compose profile a fresh install switches on (docs/managed-runner-design.md,
  // "Implementation record: new deployments"), not this removal; test/compose-topology.test.mjs (m) pins it.
  // managed-runner-firewall is the managed runners' host firewall, which the account owner decided on
  // 2026-10-19 under a Compose profile of its own (docs/managed-runner-design.md, "Implementation record: the
  // managed runners' host firewall"), not this removal; test/compose-topology.test.mjs (n) pins it.
  // link-gateway is the runner link's WebSocket gateway, which the runner link project added on 2026-10-25 under a Compose
  // profile of its own that no install switches on (docs/runner-link-design.md §6.1 and D1; project 34bc0CsOzPh9KshG7H3DW,
  // task A4), not this removal; test/compose-topology.test.mjs (o) pins it.
  // nats is the runner link's message bus, which the runner link project added on 2026-10-25 beside link-gateway,
  // under the same Compose profile (docs/runner-link-design.md §6.3; project 34bc0CsOzPh9KshG7H3DW, task B1), not
  // this removal; test/compose-topology.test.mjs (p) pins it.
  assert.deepEqual(services,
    ['apiserver', 'docker-channel', 'gateway', 'link-gateway', 'managed-runner-firewall', 'nats', 'pgbackup', 'postgres',
      'web', 'wiki-worker'],
    'the removal may not add a Compose service');
  const apiScripts = JSON.parse(read('src/apiserver/package.json')).scripts as Record<string, string>;
  assert.deepEqual(Object.keys(apiScripts).filter((name) => name.startsWith('start:')).sort(),
    ['start:dev', 'start:wiki-worker'], 'the removal may not add a resident process');

  // The SQL arithmetic, stated rather than implied. 0207 stays on disk as history; what this
  // compares is how much schema is INSTALLED before and after.
  const installed = INSTALL_SQL.split('\n').length;
  const removal = REMOVAL_SQL.split('\n').length;
  assert.ok(installed >= 100, `expected 0207's 100 lines, saw ${installed}`);
  assert.ok(removal < installed / 3, `the removal (${removal} lines) must cost far less than ${installed}`);
  // And the same in production TypeScript: the removal deletes translation branches and inventory
  // rows and adds no non-test source file of its own.
  const added = sourceFiles().filter((file) =>
    file.includes('verification-subject-guard-removal') && !file.endsWith('.spec.ts'));
  assert.deepEqual(added, [], 'a removal that needs new production code is not a removal');
});

test('(i) the removal is in the ledger, 0207 stays as history, and nothing puts it back', () => {
  const names = readdirSync(MIGRATIONS).filter((name) => /^\d{4}_/.test(name)).sort();
  assert.ok(names.includes(REMOVAL_DIR), 'the removal must stay in the ledger, so a database that '
    + 'applied it can replay it');
  assert.ok(names.includes('0207_verification_subject_dispatch_guard'),
    '0207 must remain, because a database that applied it has to replay it before the removal');
  // Deliberately NOT "the removal is the newest migration". That reads as a stronger claim and is
  // actually a different one: it says the schema may never move again, so the next unrelated
  // migration to land fails it whatever it does. What has to hold is that nothing at or after the
  // removal re-creates what it dropped — `CREATE OR REPLACE` in a later file is exactly how a
  // removal silently un-happens.
  for (const later of names.filter((name) => name >= REMOVAL_DIR)) {
    const sql = readFileSync(path.join(MIGRATIONS, later, 'migration.sql'), 'utf8');
    for (const [table, trigger] of DROPPED_TRIGGERS) {
      assert.doesNotMatch(sql, new RegExp(`CREATE\\s+TRIGGER\\s+"?${trigger}"?`),
        `${later} puts ${trigger} back on ${table}`);
    }
    for (const fn of DROPPED_FUNCTIONS) {
      assert.doesNotMatch(sql, new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+"?${fn}"?`),
        `${later} re-creates ${fn}()`);
    }
  }
});
