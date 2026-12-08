import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WIKI_PLAN_MATERIAL_CAPS, WikiPlanRepo, wikiPlanCut, wikiPlanShares, type WikiPlanSnapshotIndex } from './wiki-plan-repo';

/**
 * The structure material within its cap (contract `plan.jobs.server.materialCaps.layout`). It lists every source
 * file by directory, package after package in path order, and it used to be cut where the cap fell. Once SQL and
 * Python counted as source, a repository with a migration a directory and a folder of evidence scripts spent the
 * whole cap before the first package under src/: the planner was handed a structure with no program in it. So a
 * run of look-alike sibling directories is one line, and what does not fit is shared out among the packages.
 */

const SHA = 'b'.repeat(40);
const SCHEMA = 'src/apiserver/prisma/schema.prisma';

const pad = (n: number): string => String(n).padStart(3, '0');

/** A data model long enough to count: two hundred models. */
const MODELS = Array.from({ length: 200 }, (_, i) => `Model${pad(i + 1)}`);

function repoOf(files: readonly string[]): WikiPlanRepo {
  const index: WikiPlanSnapshotIndex = { sha: SHA, date: '2026-12-04', files: files.map((path) => ({ path, size: 1 })), docs: [], symbols: {}, contracts: [] };
  return new WikiPlanRepo(index).withTexts({ [SCHEMA]: MODELS.map((name) => `model ${name} {\n}\n`).join('\n') });
}

/**
 * A tree shaped like this repository's: a migration a directory by the hundred (twelve of them with a way back as
 * well), an evidence folder full of harness scripts that sorts before src/, and the programs under src/ — long ones
 * and short ones, one a flat Go package.
 */
function tree(): string[] {
  const files = ['README.md', 'package.json', 'src/apiserver/package.json', SCHEMA, 'scripts/report.py'];
  for (let n = 1; n <= 400; n += 1) {
    for (const script of ['capture', 'seed', 'report']) files.push(`docs/evidence/bundle-${pad(n)}/harness/${script}-${pad(n)}.py`);
  }
  for (let n = 1; n <= 300; n += 1) {
    files.push(`src/apiserver/prisma/migrations/0${pad(n)}_step_${pad(n)}/migration.sql`);
    if (n % 25 === 0) files.push(`src/apiserver/prisma/migrations/0${pad(n)}_step_${pad(n)}/down.sql`);
  }
  for (let n = 1; n <= 60; n += 1) {
    for (let part = 1; part <= 8; part += 1) files.push(`src/apiserver/src/module-${pad(n)}/module-${pad(n)}.part-${part}.ts`);
  }
  for (let n = 1; n <= 40; n += 1) {
    for (let part = 1; part <= 8; part += 1) files.push(`src/android/app/src/main/kotlin/com/example/feature${pad(n)}/Screen${pad(n)}x${part}.kt`);
  }
  for (let n = 1; n <= 300; n += 1) files.push(`src/runner-go/${['wiki', 'session', 'link'][n % 3]}_${pad(n)}.go`);
  for (let n = 1; n <= 50; n += 1) {
    for (let part = 1; part <= 6; part += 1) files.push(`src/web/src/components/area-${pad(n)}/View${pad(n)}x${part}.tsx`);
  }
  files.push('src/ios/Sources/App.swift', 'src/shared/src/index.ts', 'src/shared/src/types.ts');
  return files;
}

const PACKAGES = ['docs', 'scripts', 'src/android', 'src/apiserver', 'src/ios', 'src/runner-go', 'src/shared', 'src/web'];

/** A package's listing in a structure text: its heading and the lines under it, up to the blank line before the next heading. */
function listingOf(text: string, pkg: string): string | undefined {
  const from = text.indexOf(`\n### ${pkg}\n`);
  if (from < 0) return undefined;
  const rest = text.slice(from + 1);
  const end = rest.search(/\n\n###? /u);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

test('a tree with a migration a directory and a folder of evidence scripts keeps every package under src/ inside the cut', () => {
  const repo = repoOf(tree());
  const whole = repo.layoutText(0);
  assert.deepEqual(PACKAGES.filter((pkg) => listingOf(whole, pkg) === undefined), [], 'the whole structure lists every package');
  // The case is this repository's: cut where the cap falls, the text ends inside docs/ and names no package of src/.
  assert.equal(wikiPlanCut(whole, WIKI_PLAN_MATERIAL_CAPS.layout.full).includes('\n### src/'), false);

  for (const cap of [WIKI_PLAN_MATERIAL_CAPS.layout.full, WIKI_PLAN_MATERIAL_CAPS.layout.detail]) {
    const text = repo.layoutText(cap);
    assert.ok([...text].length <= cap, `${[...text].length} characters within ${cap}`);
    assert.equal(text.includes('… (rest omitted)'), false, 'the text is not cut where it ends');
    for (const pkg of PACKAGES) {
      const listing = listingOf(text, pkg);
      assert.ok(listing !== undefined, `${pkg} has its heading within ${cap}`);
      assert.match(listing, /^### [^\n]+\n- /u, `${pkg} lists a directory under its heading within ${cap}`);
      // A listing is whole, or it is the first lines of the whole one and says the rest was left out.
      const all = listingOf(whole, pkg)!;
      if (listing === all) continue;
      const omitted = `… (rest of ${pkg} omitted)\n`;
      assert.ok(listing.endsWith(omitted) && all.startsWith(listing.slice(0, -omitted.length)), `${pkg} within ${cap}:\n${listing}`);
    }
    // The short packages are whole; the two the case is about are among those that give.
    for (const pkg of ['scripts', 'src/ios', 'src/shared']) assert.equal(listingOf(text, pkg), listingOf(whole, pkg), pkg);
    for (const pkg of ['docs', 'src/apiserver']) assert.ok(listingOf(text, pkg)!.endsWith(`… (rest of ${pkg} omitted)\n`), pkg);
    // What is not a listing is whole: the top level and the packages with their entry points before, the data model after.
    const head = whole.slice(0, whole.indexOf('\n### '));
    assert.ok(text.startsWith(head));
    assert.ok(head.includes('- `src/apiserver` (792 source files); entry points and wiring: src/apiserver/package.json, src/apiserver/prisma/schema.prisma\n'));
    assert.ok(text.endsWith(`\n## Data model (${SCHEMA})\n\n200 models: ${MODELS.join(', ')}\n`));
    // The three hundred migrations are two lines, so the share of src/apiserver goes to its modules.
    assert.equal(text.split('src/apiserver/prisma/migrations/').length - 1, 2);
    assert.ok(listingOf(text, 'src/apiserver')!.startsWith([
      '### src/apiserver',
      '- src/apiserver/prisma/migrations/*/ (288 directories): migration.sql',
      '- src/apiserver/prisma/migrations/*/ (12 directories): down.sql, migration.sql',
      '- src/apiserver/src/module-001/ (8): module-001.part-1.ts, module-001.part-2.ts,',
    ].join('\n')));
  }
});

test('more than forty sibling directories that hold the same files are one line, which names a path of the tree', () => {
  const migrations = (n: number): string[] => Array.from({ length: n }, (_, i) => `db/migrations/${pad(i + 1)}_step`)
    .flatMap((dir) => [`${dir}/down.sql`, `${dir}/up.sql`]);
  // Two siblings that are alike among themselves and unlike the many, and two under another directory.
  const fewer = ['db/migrations/800_data/data.sql', 'db/migrations/800_data/up.sql', 'db/migrations/801_data/data.sql', 'db/migrations/801_data/up.sql',
    'db/seeds/dev/seed.sql', 'db/seeds/staging/seed.sql'];

  // Forty are listed one a line, as any directory is, and so are the fewer beside them.
  const forty = repoOf(['db/schema.sql', ...migrations(40), ...fewer]).layoutText(0);
  assert.equal(forty.includes('*/'), false);
  assert.equal(forty.split('\n').filter((line) => /^- db\/migrations\/\d+_step\/ \(2\): down\.sql, up\.sql$/u.test(line)).length, 40);
  assert.equal(forty.split('\n').filter((line) => /^- db\/migrations\/80\d_data\/ \(2\): data\.sql, up\.sql$/u.test(line)).length, 2);

  // Forty-one are one line, where the first of them stood. Beside them the two that are alike are one line as well;
  // a sibling that holds files of its own keeps its line, and so do two that are alike under a directory with no such run.
  const repo = repoOf(['db/schema.sql', 'db/migrations/000_baseline/baseline.sql', 'db/migrations/zz_views/views.sql', ...migrations(41), ...fewer]);
  assert.equal(listingOf(repo.layoutText(0), 'db'), [
    '### db',
    '- db/ (1): schema.sql',
    '- db/migrations/000_baseline/ (1): baseline.sql',
    '- db/migrations/*/ (41 directories): down.sql, up.sql',
    '- db/migrations/*/ (2 directories): data.sql, up.sql',
    '- db/migrations/zz_views/ (1): views.sql',
    '- db/seeds/dev/ (1): seed.sql',
    '- db/seeds/staging/ (1): seed.sql',
    '',
  ].join('\n'));
  // Read as every other line is, directory then file, a line names files of the tree: the gate finds them.
  assert.equal(repo.hasPath('db/migrations/*/down.sql'), true);
  assert.equal(repo.filesUnder('db/migrations/*/down.sql').length, 41);
  assert.equal(repo.filesUnder('db/migrations/*/data.sql').length, 2);
  assert.equal(repo.hasPath('db/migrations/*/sideways.sql'), false);

  // Directories that are not siblings are not one kind, whatever they hold.
  const apart = repoOf(Array.from({ length: 41 }, (_, i) => `services/svc-${pad(i + 1)}/cmd/main.go`)).layoutText(0);
  assert.equal(apart.includes('*/'), false);
});

test('a structure that fits is whole, and a cap too small to share is cut where it falls', () => {
  const repo = repoOf(['package.json', 'src/app/main.go', 'src/app/store.go', 'src/web/main.tsx', 'src/web/client.ts']);
  const whole = repo.layoutText(0);
  assert.equal(repo.layoutText([...whole].length), whole);
  assert.equal(repo.layoutText(WIKI_PLAN_MATERIAL_CAPS.layout.full), whole);
  // One character short, the listings give: the shorter one is whole, the longer one is cut to its share and says so.
  const short = repo.layoutText([...whole].length - 1);
  assert.ok([...short].length < [...whole].length && !short.includes('… (rest omitted)'));
  assert.equal(listingOf(short, 'src/app'), '### src/app\n- src/app/ (2): main.go, store.go\n');
  assert.equal(listingOf(short, 'src/web'), '### src/web\n… (rest of src/web omitted)\n');
  // Where no share holds a heading and that line, the text is cut where the cap falls, as it always was: with a
  // little room left for the listings, and with none.
  const head = [...whole.slice(0, whole.indexOf('\n### '))].length;
  for (const cap of [1, 200, head, head + 30]) assert.equal(repo.layoutText(cap), wikiPlanCut(whole, cap), `cap ${cap}`);
  // A tree with no source file has no listing to give: it is cut where the cap falls too.
  const bare = repoOf(['README.md', 'notes.txt']);
  assert.equal(bare.layoutText(40), wikiPlanCut(bare.layoutText(0), 40));
});

test('a share is equal, and what a short listing does not use goes to the longer ones', () => {
  assert.deepEqual(wikiPlanShares([10, 500, 80, 500], 400), [10, 155, 80, 155]);
  assert.deepEqual(wikiPlanShares([500, 500, 500], 100), [33, 33, 34]);
  assert.deepEqual(wikiPlanShares([5, 7], 100), [5, 7]);
  assert.deepEqual(wikiPlanShares([50, 60], 0), [0, 0]);
  assert.deepEqual(wikiPlanShares([50, 60], -20), [0, 0]);
  assert.deepEqual(wikiPlanShares([], 100), []);
});
