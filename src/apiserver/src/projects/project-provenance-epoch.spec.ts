import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { NEVER_PUBLIC_ID_FIELDS, PUBLIC_ID_FIELDS } from '@orbit/shared';

import { AUTHORITATIVE_OWNERSHIP_FIELD, SCOPE_PROVENANCE_FIELDS } from './project-scope-contract';

/**
 * Unit L2 — what the SCHEMA has to say, checked without a database.
 *
 * L1 froze two things this unit persists and left the persistence to it: the names of the four
 * provenance fields, and the rule that they are evidence (§3 SC7 — "任何门禁不得读它做授权判定").
 * A name is easy to keep; the rule is the one that decays, because it decays by somebody adding a
 * perfectly reasonable read. So the second half of this file is a sweep over the source tree that
 * fails when one of these names appears anywhere it was not deliberately put.
 *
 * The database-side claims — that the migration applies to a fresh server and to one with history
 * in it, survives being re-run, rolls back, and refuses what it says it refuses — are in
 * `project-provenance-epoch.pg.spec.ts`, because they are the DATABASE's claims and a mock cannot
 * make them.
 */

const REPO = path.resolve(__dirname, '../../../..');
const APISERVER = path.resolve(__dirname, '../..');
const SCHEMA = readFileSync(path.join(APISERVER, 'prisma/schema.prisma'), 'utf8');
const MIGRATION_DIR = path.join(
  APISERVER, 'prisma/migrations/0150_task_provenance_project_acceptance_epoch',
);
const MIGRATION = readFileSync(path.join(MIGRATION_DIR, 'migration.sql'), 'utf8');
const DOWN = readFileSync(path.join(MIGRATION_DIR, 'down.sql'), 'utf8');

/** Prisma field name → the column it maps to. The pairing L1 named and L2 had to spell. */
const PROVENANCE_COLUMNS: Readonly<Record<string, string>> = {
  discoveredFromProjectId: 'discovered_from_project_id',
  triggerEvent: 'trigger_event',
  sourceTaskId: 'source_task_id',
  sourceSessionId: 'source_session_id',
};

// ── The contract's names are the schema's names ───────────────────────────────────────────────

test('L2 persists exactly the four provenance fields L1 froze, under those names', () => {
  assert.deepEqual(
    [...SCOPE_PROVENANCE_FIELDS].sort(),
    Object.keys(PROVENANCE_COLUMNS).sort(),
    'the persisted set must be the frozen set — a fifth column here is a fact L1 never froze, ' +
      'and a missing one is a fact L1 froze and nothing records',
  );
  for (const [field, column] of Object.entries(PROVENANCE_COLUMNS)) {
    assert.match(
      SCHEMA,
      new RegExp(`\\b${field}\\b[^\\n]*@map\\("${column}"\\)`),
      `Task.${field} must map to "${column}"`,
    );
    assert.match(
      MIGRATION,
      new RegExp(`ADD COLUMN IF NOT EXISTS "${column}"`),
      `migration 0150 must add "${column}"`,
    );
  }
});

test('ownership is one column and provenance is beside it, never instead of it', () => {
  assert.equal(AUTHORITATIVE_OWNERSHIP_FIELD, 'projectId');
  assert.ok(
    !SCOPE_PROVENANCE_FIELDS.includes(AUTHORITATIVE_OWNERSHIP_FIELD as never),
    'the authoritative column must not also be provenance',
  );
  // The claim is stated in the referential actions, which is the one place every writer meets it:
  // a project that OWNS work cannot be deleted, a project work was merely NOTICED in can be.
  assert.match(
    SCHEMA,
    /project\s+Project\?\s+@relation\(fields: \[projectId\][^)]*onDelete: Restrict\)/,
    'task.projectId must stay ON DELETE Restrict — that is what makes it authority',
  );
  assert.match(
    SCHEMA,
    /@relation\("TaskDiscoveredFrom", fields: \[discoveredFromProjectId\][^)]*onDelete: SetNull\)/,
    'task.discoveredFromProjectId must be ON DELETE SetNull — that is what makes it evidence',
  );
});

test('every provenance id is classified as a public id, and none as a fence token', () => {
  for (const field of ['discoveredFromProjectId', 'sourceTaskId', 'sourceSessionId']) {
    assert.ok(PUBLIC_ID_FIELDS.has(field), `${field} must be a public id: it is an address`);
    assert.ok(!NEVER_PUBLIC_ID_FIELDS.has(field), `${field} must not be classified as a fence`);
  }
  // `triggerEvent` is a fact name, not an id, and belongs to neither set.
  assert.ok(!PUBLIC_ID_FIELDS.has('triggerEvent'));
  assert.ok(!NEVER_PUBLIC_ID_FIELDS.has('triggerEvent'));
});

// ── SC7, as a sweep rather than as a comment ──────────────────────────────────────────────────

/**
 * Where each provenance name is allowed to appear, and why. Anything else is a READER, and a
 * reader is how "I found this" becomes "I may write here".
 *
 * `sourceTaskId` is swept in its column spelling only. The camel-case name predates this unit —
 * the dependency graph's computed edges use it for the same kind of thing, which is why L1 chose
 * it — so a sweep over the camel form would fail on code that has nothing to do with provenance.
 */
const PROVENANCE_NAMES = [
  'discoveredFromProjectId',
  'sourceSessionId',
  'triggerEvent',
  'discovered_from_project_id',
  'source_task_id',
  'source_session_id',
  'trigger_event',
];

const ALLOWED_READERS: Readonly<Record<string, string>> = {
  // The frozen vocabulary itself, and the decision that proves it ignores these.
  'src/apiserver/src/projects/project-scope-contract.ts': 'L1 freezes the names',
  'src/apiserver/src/projects/project-scope-decision.ts': 'carries provenance, decides without it',
  // The one write path. `resolveOwnedSession` derives them; `taskCreateData` writes them.
  'src/apiserver/src/tasks/tasks.service.ts': 'the create path, and the only writer',
  // A cross-account transfer must leave no reference back into the old account. After checking the
  // responsible person independently, the transfer rejects a task with provenance links just as it
  // rejects one with dependencies or attachments. Provenance grants no project authority here.
  'src/apiserver/src/accounts/accounts.service.ts': 'checks the portability of references across accounts; decides no project authority',
  // Both directions of the public-id classification.
  'src/shared/src/codec.ts': 'classifies the ids as addresses',
  // The trigger inventory names the columns `task_provenance_immutable_guard` fires ON, which is a
  // statement ABOUT the guard rather than a read of what the columns hold. It decides nothing; the
  // one thing that consults it is the test asserting the installed triggers are the declared ones.
  'src/apiserver/src/common/db-write-inventory.ts': 'declares which trigger fires on them',
  // Unit L4. Both of these name the provenance columns for one reason and it is the opposite of a
  // gate: a declared crossing has to be filed under the SOURCE it will actually be written with, so
  // the four values are bound into the crossing's identity and re-DERIVED from the session row
  // before a question is filed. Nothing here reads them to decide whether a write is allowed —
  // `decideProjectScopeWrite` still never sees them — and what they buy is that two findings about
  // two different tasks cannot collapse into one question whose answer files a task whose back-link
  // points at whichever of them happened to be first.
  'src/apiserver/src/projects/project-handoff.ts':
    'binds provenance into a crossing identity and derives the trigger event; decides nothing',
  'src/apiserver/src/projects/project-handoff.service.ts':
    're-derives the source a declaration claims, and refuses one that does not match',
  // Unit L7. These two are read FACES and nothing else: the surface renders "where this was
  // noticed" beside "where it counts", and stamps `authority: 'EVIDENCE_ONLY'` onto the payload so
  // the distinction travels with the data instead of living in a caption a client may drop. No
  // branch in either file consults a provenance value — they are copied into the view and never
  // compared, which is what keeps SC7's "evidence grants nothing" true one screen further out.
  'src/apiserver/src/projects/project-attribution-surface.ts':
    'renders provenance as evidence, labelled as evidence; decides nothing',
  'src/apiserver/src/projects/project-attribution.service.ts':
    'reads the four columns back for the surface; decides nothing',
  // N10 completion-evidence provenance happens to reuse the generic `sourceSessionId` spelling.
  // These files do not read Task.sourceSessionId (the L2 project-provenance column): they validate,
  // persist, and render the source session on an append-only completion-evidence fact. The value is
  // never consulted by project authorization, dispatch, scheduling, or acceptance counting.
  'src/apiserver/src/tasks/dto.ts':
    'types completion-evidence source provenance; does not read task project provenance',
  'src/apiserver/src/tasks/task-completion-evidence.service.ts':
    'validates and records completion-evidence source provenance; grants no project authority',
  'src/apiserver/src/sessions/session-listing-cpu.pg.e2e.ts':
    'seeds completion-evidence source provenance for a read-cost fixture; grants no project authority',
  // §2.9 LS6's landing view reuses the same `sourceSessionId` spelling for a different fact: the
  // work session a landing attempt is about (`project_integration_job.session_id`, a history
  // reference). The view copies it into the attempt for a reader to display and answers NULL when
  // that session is gone; no branch compares it, and it grants or refuses nothing.
  'src/apiserver/src/projects/landing-view.ts':
    'renders the landing attempt source session as evidence; decides nothing',
  // A landing candidate's `source_task_ids` (the tasks whose work it carries) only contains the provenance name
  // `source_task_id` as a substring. The read finds which later candidate replaced a declined one, for display;
  // it never reads Task provenance and decides nothing.
  'src/apiserver/src/projects/landing-candidate-dto.ts':
    'reads a candidate\'s source_task_ids to name its replacement; no task provenance, decides nothing',
  // The same substring: a policy-revision re-gate copies a superseded candidate's `source_task_ids` onto its
  // replacement, unchanged. It never reads Task provenance and decides nothing by it.
  'src/apiserver/src/projects/landing-owner-reach.ts':
    'copies a re-gated candidate\'s source_task_ids to its replacement; no task provenance, decides nothing',
  // The runner's bounded task view copies an evidence revision's `sourceSessionId` (the N10
  // completion-evidence fact above, not Task.sourceSessionId) into its summary; nothing compares it.
  'src/runner-go/bounded_views.go':
    'copies completion-evidence source provenance into a bounded summary; decides nothing',
  'src/shared/src/project-progress.ts':
    'types the landing attempt source session for the wire; reads no task provenance',
  // The decision door reads the same N10 column, and reads it to REFUSE: a session that submitted
  // evidence for a task may not decide it. That is the opposite direction from the one SC7 forbids
  // — "evidence grants nothing" is about provenance becoming authority, and this takes authority
  // away from the one actor whose judgment of a submission would be its own. It consults no
  // project provenance at all: `Task.sourceSessionId`, `discoveredFromProjectId`, `sourceTaskId`
  // and `triggerEvent` are never read here, and nothing about where this work was NOTICED changes
  // who may answer it.
  'src/apiserver/src/tasks/task-evidence-decision.ts':
    'refuses the evidence submitter its own decision; reads no task project provenance',
  // A spec's seed: the same N10 column is NOT NULL on the evidence row it inserts. Only pg specs import it.
  'src/apiserver/src/test-support/passed-deadlines.ts':
    'seeds a completion-evidence row for two pg specs; reads no task project provenance',
  // The user door's submit route names the same N10 field in its access-token declaration, and only
  // to REFUSE: a token confined to workspaces may not submit evidence from a session outside them
  // (docs/personal-access-token-design.md §6.3). The request's field is judged, never a task column.
  'src/apiserver/src/tasks/task-completion-evidence.controller.ts':
    "refuses a confined access token a source session outside its workspaces; reads no task project provenance",
  // The B line's evidence review reads the same N10 column for one thing: which run submitted the
  // revision, so the owner's card can fall back to that run's conversation when the session that
  // dispatched the task is in Trash, and so the block handed to that session names the run. Who
  // decides is still the decision door's, and no project provenance is read.
  'src/apiserver/src/tasks/evidence-review.ts':
    'names the run that submitted a completion-evidence revision; reads no task project provenance',
  // The same unit's delivery half: a recorded SEND_BACK's note is handed to the run named on the
  // revision — the one session that must act on it. It addresses a message with the value, decides
  // nothing by it, and reads no task project provenance.
  'src/apiserver/src/tasks/evidence-review.service.ts':
    'delivers a send-back note to the run named on the revision; reads no task project provenance',
  'src/apiserver/src/tasks/pending-evidence-judgments.ts':
    'places an evidence card in the run that submitted it; reads no task project provenance',
  'src/apiserver/src/tasks/task-signoff-migration.cli.ts':
    'forwards an operator-named legacy evidence source Session; does not read Task provenance',
  'src/apiserver/src/tasks/task-judgment-repair.cli.ts':
    'forwards the operator Session recorded on a judgment repair; does not read Task provenance',
  'src/apiserver/src/tasks/task-judgment-request.ts':
    'routes an evidence source Session to its executable evaluator; grants no project authority',
  'src/apiserver/src/tasks/task-judgment-review.service.ts':
    'renders completion-evidence source provenance on the human review face; grants no project authority',
  'src/apiserver/src/runner-api/runner-task-completion-evidence.controller.ts':
    'forwards the authenticated runner session as completion-evidence provenance',
  // The CLI acting as the person (docs/personal-access-token-design.md §7.3) sends the same N10 field
  // in the user door's body — `orbit task evidence-submit --source-session-id`, which the runner door
  // carries in a header. It forwards what the caller named and reads no task project provenance.
  'src/runner-go/user_mode.go':
    "forwards the caller's completion-evidence source session to the user door; reads no task project provenance",
  'src/apiserver/src/runner-api/runner-api.controller.ts':
    'persists and replay-checks completion-evidence source provenance; grants no project authority',
  'src/apiserver/src/tasks/task-completion-test-helper.ts':
    'drives fixture tasks to DONE through VERIFICATION for PostgreSQL tests; does not read Task provenance',
  'src/apiserver/src/auth/tenant-isolation-cases.ts':
    "sends another account's evidence source Session in the tenant isolation census's requests; does not read Task provenance",
  'src/apiserver/src/auth/tenant-isolation-fixtures.ts':
    "files each tenant isolation census account's evidence under its own source Session for PostgreSQL tests; does not read Task provenance",
  // Unit L7, the far side of the API. These render what the surface sent and are the reason the
  // rule has to travel IN the payload rather than in a comment: a client is where "I found this
  // here" would most plausibly be mistaken for "so it belongs here", and the card prints the
  // server's own `authority: EVIDENCE_ONLY` next to it so the distinction cannot be dropped by a
  // renderer that never read this file.
  // The move between accounts: the server refuses a task that has a source session (accounts.service.ts above), so the menu does not offer it.
  'src/web/src/components/accounts/MoveTask.tsx': 'leaves out a move the server would refuse; decides nothing',
  'src/web/src/lib/attribution.ts': 'types and labels for the read face; decides nothing',
  'src/web/src/components/TaskAttributionCard.tsx':
    'renders provenance beside authority, labelled evidence; decides nothing',
  'src/web/src/components/TaskAttributionCard.test.tsx': 'asserts the label is rendered',
  'src/web/src/components/Tasks.l10n.test.tsx': 'a fixture for the attribution card, asserting its labels in each language',
  'src/web/src/lib/judgments.ts':
    'types completion-evidence source provenance for the human review face; decides nothing',
  'src/web/src/pages/JudgmentReviewPage.test.tsx':
    'asserts completion-evidence source provenance is rendered for human review',
  // §2.9 LS6's Landings window reads the same `sourceSessionId` spelling for the landing attempt's
  // work session — a read face (the menu's "Open Source Session"), never a gate.
  'src/web/src/components/ProjectLandingsWindow.tsx':
    'opens the landing attempt’s source session from the view; decides nothing',
  'src/web/src/lib/landingSession.ts':
    'lists the landing attempt’s source session as a menu row; decides nothing',
  'src/web/src/components/ProjectLandingsWindow.test.tsx':
    'asserts the landing menu draws the source-session row',
  'src/web/src/components/ProjectLandingsWindow.hiddenTab.test.tsx':
    'drives the Landings window poll with a landing row fixture; decides nothing',
  'src/web/src/lib/landingSession.test.ts':
    'asserts the landing menu lists the source-session row',
  // Agent-First Landing (`project_landing_candidate.source_task_ids`) stores the candidate's own
  // array of task UUIDs being landed; the column name contains the substring `source_task_id`,
  // which is unrelated to `Task.source_task_id` project provenance. None of these files read
  // `Task.source_task_id`.
  'src/apiserver/src/projects/landing-candidate.service.ts':
    'reads project_landing_candidate.source_task_ids (candidate payload); never reads Task provenance',
  'src/apiserver/src/projects/project-integration-line.ts':
    'reads cardinality(project_landing_candidate.source_task_ids) for activeCandidate summary; never reads Task provenance',
  'src/apiserver/src/projects/project-panorama.ts':
    'unnests project_landing_candidate.source_task_ids to count active candidate tasks; never reads Task provenance',
  'src/apiserver/src/runner-api/integration-job-relay.ts':
    'reads project_landing_candidate.source_task_ids when writing M9 LANDED receipts; never reads Task provenance',
  // This one does decide something: whether an open item about a failed landing candidate is still owed, which it is not
  // once newer candidates carry every task in the failed candidate's own `source_task_ids`. It never reads Task provenance.
  'src/apiserver/src/projects/project-open-item.ts':
    'reads project_landing_candidate.source_task_ids to decide whether an open item is still owed; never reads Task provenance',
};

/**
 * The trees a reader could live in. Walked from the filesystem rather than asked of `git grep`,
 * which only sees tracked files — and the reader this test is meant to catch arrives as a NEW file
 * in somebody's working tree, where a tracked-only sweep is green until the moment it stops
 * mattering.
 */
const SOURCE_ROOTS = [
  'src/apiserver/src',
  'src/shared/src',
  'src/web/src',
  'src/runner-go',
];

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.prisma-local', 'vendor', 'testdata']);
const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.go']);

function walk(dir: string, out: string[]): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out; // a tree this checkout does not have is not a violation
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
    } else if (SOURCE_EXT.has(path.extname(entry.name))) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

const SOURCE_FILES: ReadonlyArray<readonly [string, string]> = SOURCE_ROOTS.flatMap((root) =>
  walk(path.join(REPO, root), []).map(
    (file) => [path.relative(REPO, file), readFileSync(file, 'utf8')] as const,
  ),
);

test('SC7: no gate reads provenance — the names appear only where they were deliberately put', () => {
  assert.ok(SOURCE_FILES.length > 500, 'the sweep found almost no source files — it is not looking');
  const unexpected: string[] = [];
  for (const [file, text] of SOURCE_FILES) {
    // Specs are where these names are SUPPOSED to appear everywhere.
    if (file.endsWith('.spec.ts') || file.endsWith('_test.go')) continue;
    if (file in ALLOWED_READERS) continue;
    for (const name of PROVENANCE_NAMES) {
      if (text.includes(name)) unexpected.push(`${file} (${name})`);
    }
  }
  assert.deepEqual(
    unexpected.sort(),
    [],
    'a new reader of the provenance columns. If it is a gate — authorization, dispatch, ' +
      'acceptance counting, scheduling — the scope contract §3 SC7 forbids it: evidence grants ' +
      'nothing. If it is a read face, add it to ALLOWED_READERS with the reason.',
  );
});

// ── The acceptance epoch ──────────────────────────────────────────────────────────────────────

test('0150 added the acceptance epoch to both tables, and 0229 removed it from the schema', () => {
  // 0150's own text is immutable and still says what it said: two columns, defaulting to 0, with
  // no backfill. What changed is that the schema no longer carries either of them — migration 0229
  // dropped `project.acceptance_epoch` and the whole `project_acceptance_run` table with the
  // acceptance judgment they belonged to.
  for (const table of ['project', 'project_acceptance_run']) {
    assert.match(
      MIGRATION,
      new RegExp(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "acceptance_epoch" BIGINT NOT NULL DEFAULT 0`),
      `${table}.acceptance_epoch is what 0150 said it added`,
    );
  }
  assert.doesNotMatch(
    MIGRATION,
    /UPDATE "project"\s+SET[^;]*acceptance_epoch/,
    'the migration must not backfill the epoch: every project starts in epoch 0 by construction',
  );

  assert.equal(SCHEMA.includes('acceptanceEpoch'), false,
    'the acceptance epoch survives in the current schema');
  assert.equal(SCHEMA.includes('model ProjectAcceptanceRun'), false,
    'the acceptance run survives in the current schema');
  // And the four provenance columns 0150 added in the same migration are NOT removed: they are
  // task provenance, which this unit is actually about, and 0229 has no mandate over them.
  for (const field of Object.keys(PROVENANCE_COLUMNS)) {
    assert.ok(SCHEMA.includes(field), `${field} was removed with the epoch beside it`);
  }
});

test('a reopen is both settled statuses, not only DONE', () => {
  // The hole this unit closes. `ProjectsService.update` retires the runs when a person moves
  // DONE -> OPEN and takes no branch at all for DONE -> CANCELLED -> OPEN, which leaves a live
  // PASS standing over a project that was put down and picked up again.
  assert.match(
    MIGRATION,
    /IF OLD\."status" IN \('DONE', 'CANCELLED'\) AND NEW\."status" = 'OPEN' THEN/,
    'the epoch must advance out of either settled status',
  );
});

test('the epoch trigger sorts before the DONE gate, because the gate reads what it writes', () => {
  // PostgreSQL fires BEFORE ROW triggers in alphabetical order by name. If the gate ran first it
  // would read whatever the statement put in `NEW.acceptance_epoch` rather than the value the
  // transition implies — and `SET status='DONE', acceptance_epoch=0` would gate against a 0 the
  // advance trigger is about to overwrite.
  const advance = MIGRATION.indexOf('CREATE TRIGGER "project_acceptance_advance_epoch"');
  const gate = MIGRATION.indexOf('CREATE TRIGGER "project_acceptance_done_gate"');
  assert.ok(advance > 0 && gate > 0, 'both triggers are created by this migration');
  assert.ok(
    'project_acceptance_advance_epoch' < 'project_acceptance_done_gate',
    'the advance trigger must sort first',
  );
});

test('the epoch audit fires on value change, not on the columns a statement names', () => {
  // `AFTER UPDATE OF "acceptance_epoch"` fires on the columns a STATEMENT lists, and a reopen never
  // lists this one: it writes `SET status = 'OPEN'` and the BEFORE trigger moves the epoch. An
  // `UPDATE OF` clause here would silence the audit for exactly the writes it exists to record.
  const trigger = MIGRATION.slice(MIGRATION.indexOf('CREATE TRIGGER "project_acceptance_epoch_audit"'));
  assert.match(trigger.slice(0, 300), /AFTER UPDATE ON "project"/);
  assert.doesNotMatch(trigger.slice(0, 300), /AFTER UPDATE OF/);
  assert.match(trigger.slice(0, 300), /WHEN \(NEW\."acceptance_epoch" IS DISTINCT FROM OLD\."acceptance_epoch"\)/);
});

test('a stale-epoch PASS is refused with the code that already means it, not a new one', () => {
  // PAC §12 E2: no synonym of an existing code. "Your evidence is about a world that is no longer
  // this one" is what ACCEPTANCE_EVIDENCE_STALE already says.
  const gate = MIGRATION.slice(MIGRATION.indexOf('CREATE OR REPLACE FUNCTION project_acceptance_done_gate'));
  assert.match(gate, /run\."acceptance_epoch" IS DISTINCT FROM NEW\."acceptance_epoch"/);
  assert.match(gate, /ACCEPTANCE_EVIDENCE_STALE: acceptance run % passed in epoch %/);
  assert.match(gate, /ACCEPTANCE_EVIDENCE_STALE: project % was reopened after its legacy DONE/);
  for (const invented of ['PROJECT_EPOCH_STALE', 'ACCEPTANCE_EPOCH_MISMATCH', 'STALE_EPOCH']) {
    assert.doesNotMatch(MIGRATION, new RegExp(invented), `${invented} is a synonym; §12 E2 forbids it`);
  }
});

test('the run keeps what it concluded: no supersede, no rewrite, on the epoch path', () => {
  const forward = MIGRATION.slice(MIGRATION.indexOf('2 · The acceptance epoch'));
  assert.doesNotMatch(
    forward,
    /UPDATE "project_acceptance_run"\s+SET\s+"superseded_at"/,
    'a historical PASS stops being current by being READ, not by being rewritten',
  );
});

// ── Re-runnable, and reversible ───────────────────────────────────────────────────────────────

test('every DDL statement in 0150 is guarded, so an interrupted apply can be retried', () => {
  const unguarded: string[] = [];
  for (const line of MIGRATION.split('\n')) {
    const s = line.trim();
    if (/^ALTER TABLE .* ADD COLUMN /.test(s) && !s.includes('IF NOT EXISTS')) unguarded.push(s);
    if (/^CREATE INDEX /.test(s) && !s.includes('IF NOT EXISTS')) unguarded.push(s);
    if (/^CREATE FUNCTION /.test(s)) unguarded.push(s);            // must be CREATE OR REPLACE
    if (/^CREATE TYPE /.test(s)) unguarded.push(s);                // 0150 introduces none
  }
  assert.deepEqual(unguarded, [], 'unguarded DDL: a retried apply would fail on it');
  // Constraints have no IF NOT EXISTS in PostgreSQL, so they are added inside a duplicate_object
  // guard instead. Every ADD CONSTRAINT here must be in one — except the audit CHECK, which is
  // REPLACED and therefore dropped by name first.
  const addConstraints = (MIGRATION.match(/ADD CONSTRAINT "([a-z_]+)"/g) ?? []).length;
  const guards = (MIGRATION.match(/EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;/g) ?? []).length;
  const dropFirst = (MIGRATION.match(/DROP CONSTRAINT IF EXISTS/g) ?? []).length;
  assert.equal(addConstraints, guards + dropFirst, 'every ADD CONSTRAINT is guarded or preceded by a DROP');
  // Every trigger is dropped by name before it is created, which is the only re-runnable spelling.
  const created = MIGRATION.match(/CREATE TRIGGER "([a-z_]+)"/g) ?? [];
  for (const c of created) {
    const name = c.slice('CREATE TRIGGER "'.length, -1);
    assert.match(MIGRATION, new RegExp(`DROP TRIGGER IF EXISTS "${name}" ON`), `${name} is not dropped first`);
  }
});

test('down.sql reverses every object 0150 creates, and says what rolling back costs', () => {
  for (const column of [...Object.values(PROVENANCE_COLUMNS), 'acceptance_epoch']) {
    assert.match(DOWN, new RegExp(`DROP COLUMN IF EXISTS "${column}"`), `${column} is not dropped`);
  }
  for (const c of MIGRATION.match(/CREATE TRIGGER "([a-z_]+)"/g) ?? []) {
    const name = c.slice('CREATE TRIGGER "'.length, -1);
    // The DONE gate is 0127's trigger, restored rather than removed.
    if (name === 'project_acceptance_done_gate') {
      assert.match(DOWN, /CREATE TRIGGER "project_acceptance_done_gate"/);
      continue;
    }
    assert.match(DOWN, new RegExp(`DROP TRIGGER IF EXISTS "${name}" ON`), `${name} survives the rollback`);
  }
  for (const idx of MIGRATION.match(/CREATE INDEX IF NOT EXISTS "([a-z_]+)"/g) ?? []) {
    const name = idx.slice('CREATE INDEX IF NOT EXISTS "'.length, -1);
    assert.match(DOWN, new RegExp(`DROP INDEX IF EXISTS "${name}"`), `${name} survives the rollback`);
  }
  // The audit rows are NOT pruned, and the rollback says so: an append-only table that a rollback
  // may prune is not append-only.
  assert.doesNotMatch(DOWN, /DELETE FROM "project_acceptance_audit"/);
  assert.match(DOWN, /WHAT ROLLING BACK COSTS/);
});

test('0150 avoids the numbers unlanded units already claim', () => {
  // Migrations 0132–0141 are taken on branches that have not merged. A second 0132 is a merge
  // conflict wearing a schema's clothes, and the collision surfaces at deploy rather than at merge.
  assert.ok(MIGRATION_DIR.includes('/0150_'), 'the L unit takes the 015x band');
  assert.match(MIGRATION, /The band is 0150 on purpose/);
});
