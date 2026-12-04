import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { WIKI_REPO_OPS, WIKI_REPO_SOURCE } from '@orbit/shared';

import { WikiPlanRepo, type WikiPlanSnapshotIndex } from './wiki-plan-repo';

/**
 * The plan's symbol fallback on the whole file (owner 2026-10-08, design §7). The snapshot index names a file's
 * declarations as far as a regex reads them; a symbol it does not name is looked for as a word of the file's text,
 * and the server reads that text through `read`, which now answers with the WHOLE file. This is the case that
 * separates the two: a symbol the file spells only past the old 22,000-character window, which the bounded read
 * would never have put in front of the gate — and which the runner's own path, which always had the whole file,
 * would have found. The pg spec holds the other half: the server asks the runner with no window at all.
 */

const SHA = 'a'.repeat(40);

/** The file: a symbol near its top, then more than the old window of text, then the symbol the index misses. */
const EARLY = 'export function earlyOne() {}\n';
const PADDING = `${'// a line of the file, long enough to be read past the old window.\n'.repeat(400)}`;
const LATE = 'export function lateSymbolPastTheWindow() {}\n';
const TEXT = `// src/late.ts\n${EARLY}${PADDING}${LATE}`;

function index(): WikiPlanSnapshotIndex {
  return {
    sha: SHA,
    date: '2026-10-08',
    files: [{ path: 'src/late.ts', size: Buffer.byteLength(TEXT, 'utf8') }],
    docs: [],
    // The index names what its regex read: the early declaration, and not the one past the window.
    symbols: { 'src/late.ts': ['earlyOne'] },
    contracts: [],
  };
}

test('a symbol past the old window is found in the whole file, and a read bounded to the window would miss it', () => {
  const whole = new WikiPlanRepo(index()).withTexts({ 'src/late.ts': TEXT });
  const bounded = new WikiPlanRepo(index()).withTexts({ 'src/late.ts': [...TEXT].slice(0, WIKI_REPO_OPS.boundedChars).join('') });

  // The index does not name it, so the gate has to read the file's text: that is what the job reads at the sha.
  // What the job reads at the sha before it gates: the file whose index does not name the symbol, and whose
  // text it does not hold yet.
  assert.deepEqual(new WikiPlanRepo(index()).textsWantedFor('src/late.ts', 'lateSymbolPastTheWindow'), ['src/late.ts']);
  assert.equal(new WikiPlanRepo(index()).hasSymbol('src/late.ts', 'lateSymbolPastTheWindow'), false, 'the index alone does not name it');

  assert.equal(bounded.hasSymbol('src/late.ts', 'lateSymbolPastTheWindow'), false,
    'the old window stops before the declaration, so a bounded read reports it missing');
  assert.equal(whole.hasSymbol('src/late.ts', 'lateSymbolPastTheWindow'), true,
    'the whole file has it, and that is what the server reads now');
  // The other half of the fallback is unchanged: an indexed symbol is a hit without any text.
  assert.equal(new WikiPlanRepo(index()).hasSymbol('src/late.ts', 'earlyOne'), true);
  const at = [...TEXT.slice(0, TEXT.indexOf('lateSymbolPastTheWindow'))].length;
  assert.ok(at > WIKI_REPO_OPS.boundedChars,
    `the case is only about the window if the symbol really stands past it (it stands at ${at})`);
});

// ── A source file over the cap (contract `repoOps.source.maxFileBytes`) ──────────────────────────────────────

test('a source file over the cap is in the structure, and a symbol named in it is refused without reading it', () => {
  const huge = WIKI_REPO_SOURCE.maxFileBytes + 1;
  const repo = new WikiPlanRepo({
    sha: SHA,
    date: '2026-12-05',
    files: [{ path: 'db/dump.sql', size: huge }, { path: 'db/edge.sql', size: WIKI_REPO_SOURCE.maxFileBytes }],
    docs: [],
    symbols: {},
    contracts: [],
  });

  assert.equal(repo.isSource('db/dump.sql'), true);
  assert.equal(repo.sizeOf('db/dump.sql'), huge);
  assert.match(repo.layoutText(0), /dump\.sql/u);
  // The text fallback asks for no text of it, by its own path or through its directory; at the cap it still does.
  assert.deepEqual(repo.textsWantedFor('db/dump.sql', 'dumped'), []);
  assert.deepEqual(repo.textsWantedFor('db', 'dumped'), ['db/edge.sql']);
  assert.equal(repo.hasSymbol('db/dump.sql', 'dumped'), false);
});

// ── A snapshot from a runner older than a language (contract `repoOps.source.skew`) ─────────────────────────

/** The eight languages' tree and the runner's snapshot of it (src/runner-go/wiki_plan_fixture_test.go writes `sources` and `index`). */
const LANGUAGES = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/wiki-plan-languages.fixture.json'), 'utf8')) as {
  files: Record<string, string>;
  sources: string[];
  index: WikiPlanSnapshotIndex;
};

test('a snapshot from a runner older than a language lists none of its symbols: its files are source all the same, and a symbol in one is settled on the file\'s text', () => {
  // The same tree as a runner indexed it before it read Java, Kotlin, Scala, Python and SQL: every file, and the
  // symbols of Go, TypeScript and Swift alone.
  const symbols = Object.fromEntries(Object.entries(LANGUAGES.index.symbols ?? {}).filter(([file]) => /\.(go|ts|swift)$/u.test(file)));
  assert.deepEqual(Object.keys(symbols).sort(), ['gateway/main.go', 'ios/Sources/Shop/Cart.swift', 'web/src/client.ts']);
  const older = (): WikiPlanRepo => new WikiPlanRepo({ ...LANGUAGES.index, symbols });

  // Which files are source is the server's own answer from the paths, so the structure has all eight languages.
  assert.deepEqual(older().files.filter((file) => older().isSource(file)), LANGUAGES.sources);
  assert.equal(older().layoutText(32000), new WikiPlanRepo(LANGUAGES.index).layoutText(32000));

  const cases: Array<[file: string, declared: string, undeclared: string]> = [
    ['billing/src/main/java/com/example/billing/InvoiceService.java', 'InvoiceService.issue', 'InvoiceService.refund'],
    ['android/app/src/main/kotlin/com/example/app/Greeter.kt', 'Greeter.greet', 'Greeter.wave'],
    ['analytics/src/main/scala/com/example/analytics/Pipeline.scala', 'Pipeline.run', 'Pipeline.rewind'],
    ['reports/reports/summary.py', 'build()', 'teardown()'],
    ['db/schema.sql', 'public.orders', 'public.refunds'],
  ];
  for (const [file, declared, undeclared] of cases) {
    // The index names nothing of the file, so its text is what the job reads at the sha before it gates the round…
    assert.deepEqual(older().textsWantedFor(file, declared), [file], file);
    assert.equal(older().hasSymbol(file, declared), false, `${file}: not settled before the text is read`);
    // … and every part of the name is looked for as a word of it: what the file declares is found, what it spells
    // nowhere is not, and the refusal has no declarations to offer.
    const read = older().withTexts({ [file]: LANGUAGES.files[file] });
    assert.equal(read.hasSymbol(file, declared), true, `${file} :: ${declared}`);
    assert.equal(read.hasSymbol(file, undeclared), false, `${file} :: ${undeclared}`);
    assert.deepEqual(read.symbolsOf(file, 40), []);
    // With the upgraded runner's snapshot the index settles the same two without any text.
    const upgraded = new WikiPlanRepo(LANGUAGES.index);
    assert.deepEqual(upgraded.textsWantedFor(file, declared), []);
    assert.deepEqual([upgraded.hasSymbol(file, declared), upgraded.hasSymbol(file, undeclared)], [true, false]);
  }
});
