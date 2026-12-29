import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

/**
 * What keeps the acceptance-criteria PROPOSAL channel deleted.
 *
 * 0217_project_criteria_proposal_card made an agent's `acceptanceCriteriaItems` a card the account
 * owner had to answer, and 0218 kept that card while deleting the approval queue around it. The
 * account owner decided to remove the protection itself, so 0223 takes the whole channel out: the
 * relation, its six indexes, its nine stored functions, both HTTP doors, the web card and the copy
 * that described them.
 *
 * The four invariants the channel carried are GONE, not relocated:
 *
 *   criteriaEditingHasNoWebEntryPoint
 *   criteriaProposalHasNoAutomaticApplyPath
 *   criteriaProposalDoesNotMoveTheRuler
 *   criteriaProposalMachineDecisionRefused
 *
 * That is the accepted cost: any principal that reaches `project_update` now rewrites any
 * project's acceptance criteria directly, in force immediately, with no confirmation step, no
 * rendered diff and no ABA protection. This file exists so the removal is whole — a half-removed
 * channel would leave unreachable machinery behind and copy that lies about what a write does —
 * and so that nothing quietly reinstates an equivalent protection under another name.
 *
 * Everything here is derived from the tree: relations and functions are replayed out of
 * `prisma/migrations`, and every scan reads the same text a reviewer reads. The database-side
 * proof, against the actually-migrated schema, is `projects/criteria-proposal-removal.pg.spec.ts`.
 */
const API = path.resolve(__dirname, '../..');
const REPO = path.resolve(API, '../..');
const MIGRATIONS = path.join(API, 'prisma/migrations');

const PROPOSAL_TABLE = 'project_criteria_proposal';

/** The four 0217 declared by name. The other two are the primary key and the generation unique. */
const PROPOSAL_INDEXES = [
  'project_criteria_proposal_one_pending_idx',
  'project_criteria_proposal_idempotency_idx',
  'project_criteria_proposal_decision_idempotency_idx',
  'project_criteria_proposal_inbox_idx',
];

/** Eight from 0217, plus the criteria-set digest 0218 added for the re-binding. */
const PROPOSAL_FUNCTIONS = [
  'project_acceptance_criteria_set_digest',
  'project_apply_criteria_proposal',
  'project_criteria_proposal_card',
  'project_criteria_proposal_diff',
  'project_criteria_proposal_effective_criteria',
  'project_criteria_proposal_normalize',
  'project_criteria_proposal_state_json',
  'project_owner_decide_criteria_proposal',
  'project_propose_acceptance_criteria',
];

/** Every `project_acceptance_*` relation in the schema. None of them is this task's to touch. */
const ACCEPTANCE_TABLES = [
  'project_acceptance_audit',
  'project_acceptance_conclusion',
  'project_acceptance_criterion',
  'project_acceptance_criterion_definition',
  'project_acceptance_run',
];

/** The four names the account owner used for what this removal costs. */
const REMOVED_INVARIANTS = [
  'criteriaEditingHasNoWebEntryPoint',
  'criteriaProposalHasNoAutomaticApplyPath',
  'criteriaProposalDoesNotMoveTheRuler',
  'criteriaProposalMachineDecisionRefused',
];

/** The TypeScript, Go and web vocabulary the channel was spelled in. */
const PROPOSAL_IDENTIFIERS = [
  'ProjectCriteriaProposalCard',
  'ProposeCriteriaChangeDto',
  'CriteriaProposalDecisionDto',
  'proposeCriteriaChange',
  'decideCriteriaProposal',
  'machineCriteriaProposal',
  'criteriaProposalItems',
  'acceptanceCriteriaProposal',
  'criteria-proposal',
];

const CREATED_BY = '0217_project_criteria_proposal_card';
const REMOVED_BY = '0223_project_criteria_proposal_removal';

function migrations(): Array<{ dir: string; sql: string }> {
  return readdirSync(MIGRATIONS)
    .filter((dir) => /^\d{4}_/.test(dir))
    .sort()
    .flatMap((dir) => {
      const file = path.join(MIGRATIONS, dir, 'migration.sql');
      try {
        return [{ dir, sql: readFileSync(file, 'utf8') }];
      } catch {
        return [];
      }
    });
}

/** The last migration that creates or drops `object`, and which of the two it did. */
function lastVerdict(
  created: RegExp,
  dropped: RegExp,
): { dir: string; verdict: 'CREATED' | 'DROPPED' } | null {
  let standing: { dir: string; verdict: 'CREATED' | 'DROPPED' } | null = null;
  for (const { dir, sql } of migrations()) {
    if (created.test(sql)) standing = { dir, verdict: 'CREATED' };
    if (dropped.test(sql)) standing = { dir, verdict: 'DROPPED' };
  }
  return standing;
}

function removalMigration(): string {
  return readFileSync(path.join(MIGRATIONS, REMOVED_BY, 'migration.sql'), 'utf8');
}

function read(relative: string): string {
  return readFileSync(path.join(REPO, relative), 'utf8');
}

function exists(relative: string): boolean {
  return statSync(path.join(REPO, relative), { throwIfNoEntry: false }) !== undefined;
}

/**
 * The doc comment immediately above `declaration` — the copy a reader of that line actually has.
 * The slice is anchored on the declaration rather than on any of the prose, so a sentence moved
 * elsewhere in the same file stops counting: `held` is an ordinary enough word that a whole-file
 * match would be satisfied by something else entirely.
 */
function docAbove(relative: string, declaration: string): string {
  const text = read(relative);
  const at = text.indexOf(declaration);
  assert.ok(at > 0, `${relative} no longer declares ${declaration}`);
  const before = text.slice(0, at);
  const opened = before.lastIndexOf('/**');
  assert.ok(opened > 0, `${declaration} in ${relative} has no doc comment above it`);
  return before.slice(opened);
}

test('the proposal relation and its six indexes are created by 0217 and dropped by 0223', () => {
  const table = lastVerdict(
    new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?"?${PROPOSAL_TABLE}"?[\\s(]`, 'i'),
    new RegExp(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?"?${PROPOSAL_TABLE}"?\\s*(?:CASCADE|RESTRICT)?\\s*[;,]`, 'i'),
  );
  assert.ok(table, `${PROPOSAL_TABLE} is named by no migration at all`);
  assert.equal(table.verdict, 'DROPPED', `${PROPOSAL_TABLE} is still installed by ${table.dir}`);
  assert.equal(table.dir, REMOVED_BY);
  assert.ok(table.dir > CREATED_BY);

  // The four declared indexes go with the relation rather than being dropped one by one, which is
  // what makes "six" checkable: PostgreSQL takes the primary key and the (project_id,
  // proposal_generation) unique constraint with the table too. No later migration recreates one.
  for (const index of PROPOSAL_INDEXES) {
    const standing = lastVerdict(
      new RegExp(`CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?"?${index}"?`, 'i'),
      new RegExp(`DROP\\s+(?:TABLE\\s+(?:IF\\s+EXISTS\\s+)?"?${PROPOSAL_TABLE}"?|INDEX\\s+(?:IF\\s+EXISTS\\s+)?"?${index}"?)`, 'i'),
    );
    assert.ok(standing, `${index} is named by no migration`);
    assert.equal(standing.verdict, 'DROPPED', `${index} is still installed by ${standing.dir}`);
  }
});

test('every proposal stored function is dropped, and the channel installed no view', () => {
  for (const fn of PROPOSAL_FUNCTIONS) {
    const standing = lastVerdict(
      new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+"?${fn}"?\\s*\\(`, 'i'),
      new RegExp(`DROP\\s+FUNCTION\\s+(?:IF\\s+EXISTS\\s+)?"?${fn}"?\\s*\\(`, 'i'),
    );
    assert.ok(standing, `${fn} is named by no migration at all`);
    assert.equal(standing.verdict, 'DROPPED', `${fn} is still installed by ${standing.dir}`);
  }
  // Stated rather than assumed: neither 0217 nor 0218 created a view over the proposal, so "the
  // views are gone" is a fact about an empty set and a reader should not go looking for one.
  for (const dir of [CREATED_BY, '0218_owner_ratification_queue_removal']) {
    const { sql } = migrations().find((migration) => migration.dir === dir)!;
    assert.doesNotMatch(sql, /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW/i, `${dir} installed a view`);
  }
});

/** Every tracked file a reviewer would read, minus the append-only migration history. */
function liveSources(): Array<{ rel: string; text: string }> {
  const roots = ['src/apiserver/src', 'src/apiserver/prisma/schema.prisma', 'src/shared/src',
    'src/web/src', 'src/runner-go', 'scripts', 'test', 'contracts', 'docs', 'package.json'];
  const out: Array<{ rel: string; text: string }> = [];
  const walk = (abs: string) => {
    const stat = statSync(abs, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const entry of readdirSync(abs)) {
        if (entry === 'node_modules' || entry === 'build' || entry === 'dist') continue;
        walk(path.join(abs, entry));
      }
      return;
    }
    if (!/\.(ts|tsx|mts|mjs|js|json|sql|sh|go|md|yml|yaml)$/.test(abs)) return;
    out.push({ rel: path.relative(REPO, abs), text: readFileSync(abs, 'utf8') });
  };
  for (const root of roots) walk(path.join(REPO, root));
  return out;
}

/**
 * The three files whose JOB is to name what is gone. Enumerated rather than pattern-matched: an
 * exemption that grew by accident would be a hole in the scan below, and this list failing is a
 * cheaper way to find out than a resurrected reference passing unnoticed.
 */
const REMOVAL_WITNESSES = [
  'src/apiserver/src/outcome-reconciler/criteria-proposal-removal.spec.ts',
  'src/apiserver/src/projects/criteria-proposal-removal.pg.spec.ts',
  'test/outcome-reconciler-v2.ratification.test.mjs',
];

test('no live source names the proposal relation, a proposal function or the channel vocabulary', () => {
  const names = [PROPOSAL_TABLE, ...PROPOSAL_INDEXES, ...PROPOSAL_FUNCTIONS, ...PROPOSAL_IDENTIFIERS];
  const sources = liveSources();
  assert.ok(sources.length > 1_000, `the scan must actually have read the tree: ${sources.length}`);
  for (const witness of REMOVAL_WITNESSES) {
    assert.ok(sources.some(({ rel }) => rel === witness), `${witness} is not in the scan`);
  }
  const offenders: string[] = [];
  for (const { rel, text } of sources) {
    if (REMOVAL_WITNESSES.includes(rel)) continue;
    text.split('\n').forEach((line, index) => {
      // Naming the migration that created something, on the same line, is a citation of the
      // history rather than a use of it: `prisma/migrations` is append-only, so a manifest may
      // still take a digest of 0217 after the objects it describes are gone.
      if (line.includes('prisma/migrations/')) return;
      // And citing one of the witnesses BY PATH is the same category: their filenames are built
      // out of the very vocabulary this scan hunts, so a survey that lists which specs prove the
      // removal cannot name them without tripping it. Narrow on purpose — only the paths already
      // enumerated above are exempt, so this cannot grow into a hole the way a pattern would.
      if (REMOVAL_WITNESSES.some((witness) => line.includes(witness))) return;
      for (const name of names) {
        if (line.includes(name)) offenders.push(`${rel}:${index + 1}: ${name}`);
      }
    });
  }
  assert.deepEqual(offenders, [],
    'the proposal channel is still named outside the migration history — raw SQL in `$queryRaw` '
      + 'is not type-checked, so this scan is the only thing that would catch it');
});

test('all four invariants are gone together: no half-removed channel is left behind', () => {
  const offenders: string[] = [];
  for (const { rel, text } of liveSources()) {
    if (REMOVAL_WITNESSES.includes(rel)) continue;
    for (const invariant of REMOVED_INVARIANTS) {
      if (text.includes(invariant)) offenders.push(`${rel}: ${invariant}`);
    }
  }
  assert.deepEqual(offenders, [],
    'one of the four invariants still has an implementation: they are removed together or the '
      + 'channel is half-standing, with logic nothing can reach');
});

test('the web entry point is gone: the card, its test and its mount point', () => {
  assert.equal(exists('src/web/src/components/ProjectCriteriaProposalCard.tsx'), false);
  assert.equal(exists('src/web/src/components/ProjectCriteriaProposalCard.test.tsx'), false);
  assert.doesNotMatch(read('src/web/src/components/WorkspaceView.tsx'), /CriteriaProposal/,
    'the web mount point is still there');
  // No manifest may still digest the card, or its suite fails on a missing file rather than on
  // anything a reader would recognise. The surfaces manifest that named it has since been deleted
  // upstream, so this scans every manifest instead of that one path, which would now throw ENOENT
  // before it could assert anything.
  for (const manifest of readdirSync(path.join(REPO, 'scripts')).filter((f) => f.endsWith('.mjs'))) {
    assert.doesNotMatch(read(path.join('scripts', manifest)), /ProjectCriteriaProposalCard/,
      `${manifest} still digests a file that no longer exists`);
  }
});

test('the apiserver propose and decide paths are gone from both doors', () => {
  const service = read('src/apiserver/src/projects/project-acceptance.service.ts');
  assert.doesNotMatch(service, /proposeCriteriaChange|decideCriteriaProposal/,
    'the propose and decide service methods are still there');
  const user = read('src/apiserver/src/projects/projects.controller.ts');
  assert.doesNotMatch(user, /criteria-proposal|criteria-confirmation/,
    'the user door still carries a proposal or confirmation route');
  const runner = read('src/apiserver/src/runner-api/runner-projects.controller.ts');
  assert.doesNotMatch(runner, /criteria-proposal/, 'the runner door still carries a proposal route');
  assert.doesNotMatch(read('src/apiserver/src/projects/dto.ts'),
    /ProposeCriteriaChangeDto|CriteriaProposalDecisionDto/, 'the proposal DTOs are still declared');
  // The two write units the inventory carried for them go with the methods: an entry describing a
  // method that no longer exists is exactly what `db-write-inventory.spec.ts` refuses.
  assert.doesNotMatch(read('src/apiserver/src/common/db-write-inventory.ts'),
    /CriteriaProposal|criteria_proposal/, 'a write-inventory unit still describes the channel');
});

test('the acceptance-criteria capability set carries no propose and no confirm', () => {
  // `project_criteria_confirm` was the 0189-era one-shot confirmation tool and it is not declared
  // anywhere; asserted so a later change cannot reintroduce a confirmation step under the old
  // name. 0226 then dropped the relation it wrote, so there is no storage to come back to either.
  // `project_update` is the whole surface acceptance criteria are written through.
  for (const relative of ['src/runner-go/mcp.go', 'src/runner-go/project_cli.go']) {
    const source = read(relative);
    assert.doesNotMatch(source, /project_criteria_(?:confirm|propose)/,
      `${relative} declares a criteria confirmation or proposal capability`);
  }
  const runner = read('src/apiserver/src/runner-api/runner-projects.controller.ts');
  // The one PATCH, reaching the one write. Everything else on the body already went this way; the
  // point of the assertion is that acceptance criteria are no longer split off from it.
  assert.match(runner,
    /@Patch\('projects\/:id'\)[\s\S]*?return this\.projects\.update\(runner\.ownerId, id, dto, sessionId, undefined, undefined, runner\);/,
    'the runner PATCH must forward the whole body, acceptance criteria included, to the write');
  assert.doesNotMatch(runner, /refuseEmptyCriteriaProposal/,
    '`acceptanceCriteriaItems: []` is an edit again — a drop of every criterion, held like any '
      + 'other drop — not a refusal about proposals');
});

/**
 * Copy that would be a lie about what a criteria write does.
 *
 * WHAT THIS SCAN GUARDED WHEN 0223 WROTE IT, AND WHY ITS SHAPE HAD TO CHANGE
 * -------------------------------------------------------------------------
 * 0223 left a write with exactly ONE outcome — the set you send is in force when the call returns
 * — so copy in front of it saying "this is a proposal, nothing changes until the owner approves
 * it" was false with no qualification, and banning that vocabulary outright was the same act as
 * banning the lie. That is no longer the world. `classifyCriteriaEdit` gives the write TWO
 * outcomes: an edit that plainly tightens the ruler is applied where it is made, and an edit that
 * drops a criterion or whose direction cannot be read is HELD as a proposal the account owner
 * decides — `acceptanceCriteriaHold` on the response, one `project_ratified_action_intent` row,
 * `decideCriteriaChange` behind the owner's own credential and the proposal's one-time key. A held
 * proposal is a real thing with a card, a row in the rail and a door, so a surface that uses the
 * word is not lying, and a scan that banned the word was catching the noun instead of the claim.
 *
 * WHAT THE LIE ACTUALLY IS, AND THAT IT NOW POINTS BOTH WAYS
 * ---------------------------------------------------------
 * Stating ONE of the two outcomes as THE outcome. The harm is the one this file was opened for and
 * it is symmetric — a model that believes the wrong branch happened works to the wrong ruler:
 *
 *   "this is a proposal, nothing changes until the owner approves it" is false for a tightening
 *   edit, which landed: the model reports the criteria unchanged and keeps to a ruler that moved.
 *
 *   "sending acceptanceCriteriaItems replaces the criteria in force immediately" is false for a
 *   weakening edit, which was held: the model reports the criteria moved and keeps to a ruler that
 *   did not. On today's data that is the COMMON case, not the corner — `verificationMethod` is
 *   required free prose, every rewrite of it is undecidable, and every undecidable edit is
 *   `WEAKENING`.
 *
 * So the ban is on the CLAIM. `NEVER_TRUE` is the half no wording can rescue: names and behaviours
 * that belong to no branch at all. `ONE_BRANCH_AS_THE_OUTCOME` is the half that is a lie only
 * while it stands alone, and a line that names the fork has told its reader there are two answers,
 * which is the whole of what this scan wants — so `NAMES_THE_FORK` clears it. That redemption is a
 * word list rather than a parse on purpose: it only ever runs on a line that already made one of
 * these claims, so the way it can be wrong is a lie smuggled past on a line that also says
 * "tightening", which is a sentence somebody had to write deliberately.
 *
 * `/\bPROPOSAL\b/` was the pattern that failed on the day the hold came back — it caught
 * `DecisionRail.tsx`'s heading over the rail's second row type, which describes today's mechanism
 * accurately — and it is gone rather than reworded. A census that bans a word teaches the next
 * author to pick a synonym, and the synonym is just as capable of stating one branch as the whole.
 */
const NEVER_TRUE = [
  // The removed channel's wire field. Today's is `acceptanceCriteriaHold`, named that way in
  // `projects.service.ts` precisely so this scan can tell the two apart.
  /acceptanceCriteriaProposal/,
  // `acceptanceCriteriaItems: []` is refused in neither branch: it drops every criterion, which
  // is held like any other drop, and no door has refused it since 0223.
  /\[\] is refused/,
];

const ONE_BRANCH_AS_THE_OUTCOME = [
  /you are PROPOSING/i,
  /records? (?:one|a) proposal for the account owner/i,
  /nothing changes until (?:they|the owner)/i,
  /until the (?:account )?owner (?:approves|answers) it/i,
  // The mirrored claim, and the one a door actually got wrong: after the hold came back, saying a
  // criteria write takes effect on its own is the same category of lie as saying it never does.
  /in force immediately/i,
  /lands? immediately/i,
  /takes? effect immediately/i,
  /applied immediately/i,
  // The same claim in Chinese: the web app's own copy is Chinese, and an English-only scan would
  // have missed the one sentence on the acceptance review page that said the ruler moved by
  // proposal and owner confirmation. Scoped to lines that are about the standard, because
  // "approve" on its own is the evidence-signoff channel, which still exists.
  /标准[^\n]{0,40}(?:提议|批准|卡片上确认)/,
  /(?:提议|批准)[^\n]{0,40}标准/,
];

/** A line saying this has named the fork, so the claim on it is conditional rather than whole. */
const NAMES_THE_FORK = /tighten|weaken|held|hold|收紧|削弱|扣下/i;

test('CLI, MCP and web copy about acceptance criteria matches what a write now does', () => {
  const surfaces: Array<[string, string]> = [
    ['src/runner-go/mcp.go + operation_catalog.go', read('src/runner-go/mcp.go') + read('src/runner-go/operation_catalog.go')],
    ['src/runner-go/project_cli.go', read('src/runner-go/project_cli.go')],
    ['src/apiserver/src/projects/dto.ts', read('src/apiserver/src/projects/dto.ts')],
    ['src/apiserver/src/runner-api/runner-projects.controller.ts',
      read('src/apiserver/src/runner-api/runner-projects.controller.ts')],
    ['src/apiserver/src/projects/projects.controller.ts',
      read('src/apiserver/src/projects/projects.controller.ts')],
  ];
  for (const { rel, text } of liveSources()) {
    if (rel.startsWith('src/web/src/') && /\.tsx?$/.test(rel)) surfaces.push([rel, text]);
  }
  const offenders: string[] = [];
  for (const [rel, text] of surfaces) {
    text.split('\n').forEach((line, index) => {
      const at = `${rel}:${index + 1}: ${line.trim()}`;
      for (const phrase of NEVER_TRUE) {
        if (phrase.test(line)) offenders.push(at);
      }
      if (NAMES_THE_FORK.test(line)) return;
      for (const phrase of ONE_BRANCH_AS_THE_OUTCOME) {
        if (phrase.test(line)) offenders.push(at);
      }
    });
  }
  assert.deepEqual(offenders, [],
    'a surface states one of the two outcomes of a criteria write as if it were the only one: '
      + 'an edit that plainly tightens the ruler lands where it is made, and one that does not is '
      + 'held for the account owner, and copy that names either alone sends a model to the wrong '
      + 'ruler');
});

/**
 * The copy as a caller reads it rather than as its file wraps it. A Go description is a run of
 * `"..." +` literals, and the CLI help and a doc comment are hard-wrapped, so a sentence in the
 * source is cut by line breaks — and by a doc comment's leading `*` — that no caller ever sees.
 * Matching the source would pin the wrapping as much as the words.
 */
function rendered(source: string): string {
  return source.replace(/"\s*\+\s*\n\s*"/g, '').replace(/\n\s*\*(?!\/)/g, ' ').replace(/\s+/g, ' ');
}

test('CLI and MCP say what the write does rather than merely not lying about it', () => {
  // Silence would pass the scan above and still leave a caller guessing. Every door states the
  // semantics it actually has, and since the hold came back that is two statements rather than
  // one: what the set means, and which of the two outcomes a caller's own edit got. (The name of
  // this test is one door behind: the runner's HTTP route and its DTO are held to it too.)
  const mcp = read('src/runner-go/mcp.go') + '\n' + read('src/runner-go/operation_catalog.go');
  const property = mcp.slice(mcp.indexOf('projectCriteriaUpdateProp'));
  assert.match(property.slice(0, property.indexOf('items')), /whole structured replacement/i,
    'the MCP acceptanceCriteriaItems property must say the set is replaced');
  const cli = read('src/runner-go/project_cli.go');
  assert.match(cli, /whole-collection replacement/i, 'the CLI help must say the set is replaced');
  // Both branches, named at every door, in the copy about THIS write rather than anywhere in the
  // file: `held` is an ordinary enough word that a whole-file match would be satisfied by a
  // sentence about something else. `acceptanceCriteriaHold` is required by name because prose
  // about a fork with nothing to look at leaves a caller unable to tell which side it landed on.
  const mcpUpdate = mcp.slice(mcp.indexOf('"name": "project_update"'));
  const cliHelp = cli.slice(cli.indexOf('Structured acceptance is a whole-collection replacement'));
  const catalogue = read('src/runner-go/operation_catalog.go');
  const cliEntry = catalogue.slice(catalogue.indexOf('{Tool: "project_update"'));
  // The runner's bare HTTP door is the third way to this write and the only one with no tool
  // description in front of it: a caller that speaks it reads the route and the DTO, so both have
  // to carry the sentence. Two entries rather than one, because the point is that EACH of them
  // says it — concatenating the two would let one file borrow the other's half.
  const doors: Array<[string, string]> = [
    ['the MCP project_update description', mcpUpdate.slice(0, mcpUpdate.indexOf('"inputSchema"'))],
    ['the CLI project update help', cliHelp.slice(0, cliHelp.indexOf('Status is an ordinary'))],
    ['the CLI project_update catalogue entry', cliEntry.slice(0, cliEntry.indexOf('Mutates:'))],
    ['the runner PATCH projects/:id route',
      docAbove('src/apiserver/src/runner-api/runner-projects.controller.ts',
        "@Patch('projects/:id')")],
    ['the UpdateProjectDto acceptanceCriteriaItems field',
      docAbove('src/apiserver/src/projects/dto.ts',
        'acceptanceCriteriaItems?: UpdateProjectAcceptanceCriterionDto[]')],
    // The user's own PATCH is the fourth door and reaches the same write through the same
    // classification. It sends no sessionId, so the principal is the OWNER — and an owner is held
    // on the same terms, which is exactly why silence here would be read as an exemption.
    ['the user PATCH projects/:id route',
      docAbove('src/apiserver/src/projects/projects.controller.ts', "@Patch(':id')")],
  ];
  for (const [door, copy] of doors) {
    assert.match(copy, /tighten/i, `${door} must say which edits land where they are made`);
    assert.match(copy, /\bheld\b/i, `${door} must say the other edits are held, not applied`);
    assert.match(copy, /acceptanceCriteriaHold/,
      `${door} must name the field that tells a caller which of the two it got`);
  }
  // `[]` is the edit these doors used to offer as the way to clear the set, and it clears nothing:
  // it drops every criterion, and a drop is held like any edit that does not tighten the ruler. A
  // door still offering the clear would have a model report a standard emptied that it is in fact
  // still judged by, so every door that documents `[]` says what it does instead, and none may go
  // back to the clear. The two route docs state the fork without naming `[]` and are not held to it.
  const documentsTheEmptySet: Array<[string, string]> = [
    ['the MCP acceptanceCriteriaItems property', property.slice(0, property.indexOf('items'))],
    ...doors.filter(([door]) => !door.includes('PATCH')),
  ];
  for (const [door, copy] of documentsTheEmptySet) {
    assert.match(rendered(copy), /\[\]`? drops every criterion rather than clearing/,
      `${door} must say [] drops every criterion rather than clearing the set`);
    assert.doesNotMatch(rendered(copy), /\[\]`? (?:explicitly )?clears|\[\] to clear/,
      `${door} still offers [] as the way to clear the set`);
  }
});

test('0223 is subtraction: it only takes machinery away', () => {
  const sql = removalMigration();
  for (const forbidden of [/CREATE\s+TABLE/i, /CREATE\s+(?:CONSTRAINT\s+)?TRIGGER/i,
    /CREATE\s+(?:UNIQUE\s+)?INDEX/i, /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW/i, /CREATE\s+TYPE/i,
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION/i, /ALTER\s+TABLE/i]) {
    assert.equal(forbidden.test(sql), false,
      `the removal migration installs ${forbidden} — it must only take machinery away`);
  }
  const ddl = [...sql.matchAll(/^(?:CREATE|ALTER|DROP)(?: OR REPLACE)? [A-Z]+/gm)]
    .map((match) => match[0]);
  assert.deepEqual([...new Set(ddl)].sort(), ['DROP FUNCTION', 'DROP TABLE']);
  assert.doesNotMatch(sql, /pg_cron|CREATE EXTENSION|LISTEN |NOTIFY /,
    'the migration starts nothing that keeps running after it commits');
});

test('0223 cannot reach the ruler it stops protecting', () => {
  const sql = removalMigration();
  // Unit (h)/(i): the ruler's CONTENT is not what is being removed. The migration names no
  // acceptance RELATION in any statement, so no criterion's text or verification_method can move
  // by one byte — a stronger claim than "we did not mean to touch them". The one
  // `project_acceptance_`-prefixed name it does carry is a dropped FUNCTION, 0218's criteria-set
  // digest, whose only callers were inside the decision function dropped beside it.
  for (const line of sql.split('\n')) {
    if (line.trimStart().startsWith('--')) continue;
    for (const table of ACCEPTANCE_TABLES) {
      assert.equal(line.includes(table), false,
        `the removal migration names ${table} in a statement: ${line.trim()}`);
    }
  }
});

test('the removal adds no compose service and no resident process', () => {
  const compose = read('docker-compose.yml');
  // Top-level `x-*` blocks are Compose extension fields (the `x-logging` anchor), never services.
  const withoutExtensions = compose.replace(/^x-[^\n]*\n(?:[ \t][^\n]*\n|\n)*/gm, '');
  const services = [...withoutExtensions.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)]
    .map((match) => match[1]);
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
  // prometheus, node-exporter, pg-monitor-role, postgres-exporter, grafana, loki and alloy, and the volumes
  // prometheus-data, pg-monitor-secret, grafana-data, loki-data and alloy-data, are the monitoring profile the account
  // owner decided on 2026-11-20 (project 350mFkGGRDovIfipePH2O), not this removal; test/compose-topology.test.mjs (t)
  // pins them.
  // nginx-exporter and nats-exporter joined that profile on 2026-12-03 (task 3585Hs0wx8DObsWS9K0lg), pinned there too.
  assert.deepEqual(services.sort(),
    ['alloy', 'alloy-data', 'apiserver', 'docker-channel', 'gateway', 'grafana', 'grafana-data', 'link-gateway', 'loki',
      'loki-data', 'managed-runner-firewall', 'nats', 'nats-exporter',
      'nginx-exporter', 'node-exporter', 'pg-monitor-role', 'pg-monitor-secret', 'pg-socket',
      'pgbackup', 'postgres', 'postgres-exporter', 'prometheus', 'prometheus-data', 'web', 'wiki-worker'],
    'the deployment is exactly the services it already had');
  const apiserver = JSON.parse(read('src/apiserver/package.json')) as
    { scripts: Record<string, string> };
  assert.deepEqual(Object.keys(apiserver.scripts).filter((name) => name.startsWith('start:')).sort(),
    ['start:dev', 'start:wiki-worker'], 'no new long-running entry point');
});

test('the ruler the proposal protected is still installed, and the judging around it is not', () => {
  const create = (table: string) =>
    new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?"?${table}"?[\\s(]`, 'i');
  const drop = (table: string) =>
    new RegExp(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?"?${table}"?\\s*(?:CASCADE|RESTRICT)?\\s*[;,]`, 'i');

  // What 0223 protected and every later removal left alone: the ruler itself.
  const definition = lastVerdict(
    create('project_acceptance_criterion_definition'), drop('project_acceptance_criterion_definition'));
  assert.ok(definition, 'project_acceptance_criterion_definition is named by no migration');
  assert.equal(definition.verdict, 'CREATED', `the ruler was dropped by ${definition.dir}`);

  // The judging beside it went to 0229, by a later and separate account-owner decision. 0223 still
  // issued no statement against any of it, which is what this file is about.
  for (const table of ACCEPTANCE_TABLES.filter((t) => t !== 'project_acceptance_criterion_definition')) {
    const verdict = lastVerdict(create(table), drop(table));
    assert.ok(verdict, `${table} is named by no migration`);
    assert.equal(verdict.verdict, 'DROPPED');
    assert.equal(verdict.dir, '0229_project_acceptance_judgment_removal');
  }
  const gate = lastVerdict(
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"?project_acceptance_done_gate"?\s*\(/i,
    /DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?"?project_acceptance_done_gate"?/i,
  );
  assert.ok(gate);
  assert.equal(gate.verdict, 'DROPPED');
  assert.equal(gate.dir, '0229_project_acceptance_judgment_removal');
});
