import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * Every project is Automatic (docs/all-projects-automatic-design.md §3.2): the census of the switch.
 *
 * The server no longer has a Manual code path, so nothing under `src/apiserver/src` reads
 * `project.coordinator_enabled`. What may still name it, in either spelling, is the compatibility
 * surface of §3.4 and the schema the column lives in until migration 2211 drops it:
 *
 *   - the doors an older client, script or runner still reaches, which refuse an off and accept an
 *     on, writing nothing (the DTO fields, `project-always-automatic.ts`, the both-names 400);
 *   - the `coordinatorEnabled: true` every project read carries, because installed clients draw
 *     their switch from it;
 *   - the start that turns back on a row an older replica left off while a release rolled out;
 *   - the completion-contract trigger, which still lists the column;
 *   - the specs of those, and of the migrations that wrote or read the column.
 *
 * Each such file is listed below with how many times it names the column and why. A mention in any
 * other file is a Manual code path coming back, or a spec setting up a Manual project the server can
 * no longer tell apart; a count that moves in a listed file is a new mention there, to be looked at
 * the same way. A listed file that no longer names the column is taken off the list, so the list
 * stays the surface as it stands. Specs are scanned like the rest: a spec that writes the column
 * to make a project Manual proves a path that does not exist.
 *
 * The refusal codes Manual mode wrote go with it, and none is written any more.
 * `INTEGRATION_RETRY_NOT_AUTOMATIC` (a coordinator's rerun refused in a Manual project) is named
 * nowhere. `COORDINATOR_DISABLED` (a wake refused because the switch was off) and `AUTOMATIC_OFF` (a
 * run item or a confirmation not reviewed because the switch was off) are still carried by rows
 * written before 2210, and those rows are read as stored, so the files that read them are listed
 * like the column's.
 *
 * This file names all of them, so it does not scan itself.
 */

const ROOT = path.resolve(__dirname, '../../../..');
const SCANNED = 'src/apiserver/src/';
const SELF = `${SCANNED}projects/all-projects-automatic-census.spec.ts`;

/**
 * Every file under `src/apiserver/src` the worktree has: what git tracks and what it only knows
 * about, so a file written but not yet staged is scanned too (`common/completion-ack-removal.spec.ts`
 * explains why plain `git ls-files` is not enough).
 */
function scannedFiles(): string[] {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', SCANNED], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter(Boolean);
  // `--cached` prints one row per index stage, so an unmerged path would arrive three times.
  return [...new Set(listed)]
    .filter((file) => file !== SELF)
    .filter((file) => existsSync(path.join(ROOT, file)) && statSync(path.join(ROOT, file)).isFile());
}

/** How many times each scanned file names the pattern, for the files that name it at all. */
function census(pattern: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const file of scannedFiles()) {
    const count = readFileSync(path.join(ROOT, file), 'utf8').match(pattern)?.length ?? 0;
    if (count > 0) found[file.slice(SCANNED.length)] = count;
  }
  return found;
}

interface Allowed {
  mentions: number;
  why: string;
}

/** Where the column may be named, relative to `src/apiserver/src`. */
const COLUMN_ALLOWED: Readonly<Record<string, Allowed>> = {
  // The compatibility surface itself (§3.4).
  'projects/dto.ts': {
    mentions: 3,
    why: 'the retired field on the update body, which an older client still sends',
  },
  'projects/project-always-automatic.ts': {
    mentions: 5,
    why: 'the refusal of an off under either name, and the constant every project read carries',
  },
  'projects/projects.service.ts': {
    mentions: 3,
    why: 'the 400 for a request naming both names, and the retired fields an older sender is refused by',
  },
  'projects/project-acceptance.service.ts': {
    mentions: 6,
    why: 'a start turns back on a row an older replica left off during a rollout, and decides nothing from it',
  },
  // The schema, until 2211 drops the column.
  'common/db-write-inventory.ts': {
    mentions: 1,
    why: 'the completion-contract trigger\'s UPDATE OF list, generated from the database',
  },
  'projects/automation-policy-removal.pg.spec.ts': {
    mentions: 1,
    why: 'reads the same trigger\'s columns from the catalog',
  },
  'projects/project-done-remains-an-ordinary-write.pg.spec.ts': {
    mentions: 1,
    why: 'states the same trigger\'s columns',
  },
  // Specs of the doors and of the constant.
  'auth/pat-owner-channel.pg.spec.ts': {
    mentions: 21,
    why: 'a personal access token naming either name is refused, any value; a login\'s on is accepted',
  },
  'projects/project-always-automatic-doors.pg.spec.ts': {
    mentions: 26,
    why: 'every door an older client, script or runner reaches, and the constant on every read',
  },
  'projects/project-acceptance-confirmation.pg.spec.ts': {
    mentions: 12,
    why: 'the update door accepts an on and refuses an off; a start turns an older replica\'s off back on',
  },
  'projects/project-coordinator-identity.spec.ts': {
    mentions: 27,
    why: 'the DTO field, the doors and the read constant at unit level, and migration 0111, which added the column',
  },
  'projects/project-start-door.pg.spec.ts': {
    mentions: 14,
    why: 'a start leaves the row on, also one an older replica left off; 0331\'s backfill replayed over pre-2210 rows',
  },
  'tasks/project-pause-dispatch.pg.spec.ts': {
    mentions: 6,
    why: 'migration 0334 replayed over rows the switch had off, and an older client\'s PATCH of the switch',
  },
  // Specs of migration 2210, which turned every project on.
  'projects/all-projects-automatic-migration.pg.spec.ts': {
    mentions: 8,
    why: 'migration 2210 over every kind of row it turns on',
  },
  'projects/coordinator-ended-pause.pg.spec.ts': {
    mentions: 3,
    why: 'migration 2210 over a project the older switch paused, whose coordinator had ended',
  },
  'projects/all-projects-automatic-restart.pg.spec.ts': {
    mentions: 4,
    why: 'the rows a Manual project left, then 2210, a restart and one tick of every pass over them (§6.3)',
  },
};

/** Where the retired wake refusal may be named: read as stored, written by nothing. */
const COORDINATOR_DISABLED_ALLOWED: Readonly<Record<string, Allowed>> = {
  'projects/project-looks-finished.ts': {
    mentions: 1,
    why: 'a settled-task fact refused while the project was Manual leaves "Record as done…" with the owner',
  },
};

/** Where the retired not-reviewed reason may be named: read as stored, written by nothing. */
const AUTOMATIC_OFF_ALLOWED: Readonly<Record<string, Allowed>> = {
  'projects/run-item-hold.ts': {
    mentions: 3,
    why: 'a stored hold that says AUTOMATIC_OFF falls back to the owner, with its words',
  },
  'projects/run-item-hold.spec.ts': {
    mentions: 2,
    why: 'that stored hold read back',
  },
  'tasks/owner-confirmation-review.ts': {
    mentions: 2,
    why: 'a stored not-reviewed reason that says AUTOMATIC_OFF is read as the owner\'s',
  },
  'tasks/owner-confirmation-review.spec.ts': {
    mentions: 1,
    why: 'that stored reason read back',
  },
};

function countsOf(allowed: Readonly<Record<string, Allowed>>): Record<string, number> {
  return Object.fromEntries(Object.entries(allowed).map(([file, entry]) => [file, entry.mentions]));
}

function outside(found: Record<string, number>, allowed: Readonly<Record<string, Allowed>>): string[] {
  return Object.keys(found).filter((file) => !(file in allowed)).sort();
}

test('the census scans the apiserver source, specs included', () => {
  const files = scannedFiles();
  assert.ok(files.length > 1000, `only ${files.length} files under ${SCANNED}: the enumeration is wrong`);
  assert.ok(files.some((file) => file.endsWith('.pg.spec.ts')), 'no PostgreSQL spec was scanned');
  assert.ok(files.some((file) => file.endsWith('.spec.ts') && !file.endsWith('.pg.spec.ts')), 'no unit spec was scanned');
  assert.ok(existsSync(path.join(ROOT, SELF)), `${SELF} moved: update SELF, or the census scans itself`);
});

test('nothing outside the compatibility surface names the Automatic switch', () => {
  const found = census(/coordinatorEnabled|coordinator_enabled/g);
  assert.deepEqual(outside(found, COLUMN_ALLOWED), [],
    'these files name project.coordinator_enabled; every project is Automatic, so no code path reads it '
    + 'outside the compatibility surface of docs/all-projects-automatic-design.md §3.4');
  assert.deepEqual(found, countsOf(COLUMN_ALLOWED),
    'a listed file names the column a different number of times: look at the new mention as at any '
    + 'other, and take a file that no longer names it off the list');
});

// No word boundary for these two: a code built on one (`REVIEW_DELIVERY_…`) is the same code.
test('INTEGRATION_RETRY_NOT_AUTOMATIC is named nowhere', () => {
  assert.deepEqual(census(/INTEGRATION_RETRY_NOT_AUTOMATIC/g), {});
});

test('COORDINATOR_DISABLED is only read, as stored', () => {
  const found = census(/COORDINATOR_DISABLED/g);
  assert.deepEqual(outside(found, COORDINATOR_DISABLED_ALLOWED), [],
    'these files name COORDINATOR_DISABLED; nothing writes it any more, and only a stored row is read with it');
  assert.deepEqual(found, countsOf(COORDINATOR_DISABLED_ALLOWED),
    'a file that reads COORDINATOR_DISABLED names it a different number of times');
});

test('AUTOMATIC_OFF is only read, as stored', () => {
  const found = census(/\bAUTOMATIC_OFF\b/g);
  assert.deepEqual(outside(found, AUTOMATIC_OFF_ALLOWED), [],
    'these files name AUTOMATIC_OFF; nothing writes it any more, and only a stored row is read with it');
  assert.deepEqual(found, countsOf(AUTOMATIC_OFF_ALLOWED),
    'a file that reads AUTOMATIC_OFF names it a different number of times');
});
