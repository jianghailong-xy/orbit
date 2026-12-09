import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { uuidToBase62, WIKI_DOC_BUILD_RULES, WIKI_DOC_SCHEMA, WIKI_REPO_OPS, type WikiRepoFileRead } from '@orbit/shared';

import { WikiDocsSnapshotRepo, wikiDocsShownOf } from './wiki-docs-build-job';
import {
  wikiDocApplyMerge,
  wikiDocCodePieces,
  wikiDocContract,
  wikiDocDefinition,
  wikiDocDispositions,
  wikiDocDocSection,
  wikiDocFilter,
  wikiDocFingerprint,
  wikiDocFootnoteWire,
  wikiDocLocate,
  wikiDocPiece,
  wikiDocRepoPieces,
  wikiDocSelect,
  wikiDocSymbolLine,
  type WikiDocPiece,
  type WikiDocRepo,
  type WikiDocShown,
  type WikiDocsPlanSection,
} from './wiki-docs-writer';

/**
 * The writer's deterministic half (wiki-docs-writer.ts), case for case the unit cases that
 * `src/runner-go/wiki_docs_build_test.go` and `wiki_docs_test.go` had before P11 deleted them — the material's cap
 * and filter, the merge read strictly, a quote found in a file and its lines, the fingerprint, a section's heading —
 * and, where the server reads the repository differently from a checkout, a file the read cut short, a directory
 * shown as git shows a tree, and a path holding a wildcard shown as git shows a pathspec.
 */

const CONTRACT = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../contracts/wiki.contract.json'), 'utf8')) as {
  docs: { schema: Record<string, string[]>; requests: { write: string }; dispositionActions: Record<string, string>; build: { rules: Record<string, number> } };
};

const piece = (over: Partial<WikiDocPiece>): WikiDocPiece => wikiDocPiece(over);

/** A piece's id with what became of it: handed, or its action (`actions` in the Go test, before P11). */
function actions(pieces: readonly WikiDocPiece[]): string {
  return pieces.map((p) => `${p.id}=${p.handed ? 'handed' : p.action}`).join(' ');
}

// ── The material's cap and the filter (TestWikiArticleBuildCapsTheMaterialAndFiltersTheTemplateMessages) ──

test('the cap takes a mechanism\'s documents and code first and the rest\'s records first, the first piece whatever its size', () => {
  const big = '字'.repeat(9000);
  const pieces = () => [
    piece({ id: 'D1', kind: 'design_doc', text: big }), piece({ id: 'C1', kind: 'code', text: big }),
    piece({ id: 'S1', kind: 'turn', text: big }), piece({ id: 'S2', kind: 'turn', text: big }),
  ];
  const mechanism = pieces();
  wikiDocSelect('flow', mechanism);
  const conventions = pieces();
  wikiDocSelect('conventions', conventions);
  assert.equal(actions(mechanism), 'D1=handed C1=handed S1=over_cap S2=over_cap');
  assert.equal(actions(conventions), 'D1=over_cap C1=over_cap S1=handed S2=handed');
  const huge = [piece({ id: 'S1', kind: 'turn', text: '字'.repeat(30000) }), piece({ id: 'S2', kind: 'turn', text: '短' })];
  wikiDocSelect('pitfalls', huge);
  assert.ok(huge[0].handed && !huge[1].handed && huge[1].action === 'over_cap' && huge[1].reason.includes('22000'),
    'the first piece is handed over whatever its size, and nothing after it past the cap');
  const total = conventions.filter((p) => p.handed).reduce((sum, p) => sum + Array.from(p.text).length + WIKI_DOC_BUILD_RULES.materialHeaderChars, 0);
  assert.ok(total <= WIKI_DOC_BUILD_RULES.materialMaxChars, `${total} characters handed over`);
});

test('taken out by rule: a turn that is the settlement card\'s template, whoever\'s client sent it, and the same text twice', () => {
  const filtered = [
    piece({ id: 'S1', kind: 'turn', text: 'About "Orbit Wiki" — Orbit has not recorded it done. …' }),
    piece({ id: 'S2', kind: 'turn', text: 'About the design: Orbit has not recorded it done yet, the owner says' }),
    piece({ id: 'S3', kind: 'task_comment', text: 'About “x” — Orbit has not recorded it done.' }),
    piece({ id: 'S4', kind: 'turn', text: 'same' }),
    piece({ id: 'S5', kind: 'turn', text: ' same ' }),
  ];
  wikiDocFilter(filtered);
  assert.equal(actions(filtered), 'S1=filtered S2= S3= S4= S5=filtered');
  assert.match(filtered[4].reason, /the same original as S4/u);
});

// ── The merge, read strictly (TestWikiArticleBuildSendsWhatBecameOfEveryPieceWithItsSection) ─────

test('a merge into a piece that is not the section\'s is an adoption, and a piece the merge said nothing of is adopted — each saying so', () => {
  const pieces = [piece({ id: 'S1', handed: true }), piece({ id: 'S2', handed: true }), piece({ id: 'S3', handed: true }), piece({ id: 'S4' })];
  const state = wikiDocApplyMerge("S1 | adopt | the owner's words\nS2 | merge into S9 | the same thing\n[S4] | drop | not handed to it\nCurrent state:\n- the first point [S1]\n- the second\n", pieces);
  assert.deepEqual(pieces.map((p) => p.action), ['adopt', 'adopt', 'adopt', '']);
  assert.match(pieces[1].reason, /S9/u);
  assert.match(pieces[2].reason, /read as adopt|adopted/u);
  assert.equal(pieces[2].reason, 'the merge said nothing of this material: adopted and handed to the writing');
  assert.deepEqual(state, ['the first point [S1]', 'the second']);
  // The words read in any case at their start, as a model capitalizes a line.
  const capital = [piece({ id: 'S1', handed: true }), piece({ id: 'S2', handed: true })];
  assert.deepEqual(wikiDocApplyMerge('S1 | Drop | off the topic\nS2 | Merge into S1 | the same\ncurrent state:\n- one\n', capital), ['one']);
  assert.deepEqual(capital.map((p) => [p.action, p.into]), [['drop', ''], ['merge', 'S1']]);
});

// ── A quote in a file (TestWikiArticleBuildChecksRepositoryQuotesInTheFileAtTheCommit) ───────────

const DESIGN = '# Design\n\n## 1. Transport\n\nThe runner polls the server over outbound HTTP; no inbound port is needed.\n\n'
  + '## 2. Delivery\n\nA turn is stored before it is delivered, and delivered at least once.\nDelivery is idempotent on the turn\'s id.\n\n'
  + '### 2.1 Retries\n\nA lost delivery is retried after the lease expires.\n\n## 3. Recovery\n\nSeq stays monotonic across respawn.\n';

test('a quote is found within the lines it was taken from first, then anywhere; a translation, a splice or a quote too short is found nowhere', () => {
  const within = { start: 7, end: 14 };
  const cases: Array<[string, { start: number; end: number } | null]> = [
    ['A turn is stored before it is delivered', { start: 9, end: 9 }],
    ["Delivery is idempotent on the turn's id.", { start: 10, end: 10 }],
    ['Seq stays monotonic across respawn', { start: 18, end: 18 }],
    ['一轮 turn 先落库再投递', null],
    ['A turn is stored before it is delivered. Seq stays monotonic', null],
    ['A turn', { start: 9, end: 9 }],
    ['Ab', null],
    ['“A turn is stored”，before it', null],
  ];
  for (const [quote, want] of cases) assert.deepEqual(wikiDocLocate(DESIGN, quote, within), want, quote);
  // Full-width punctuation and Markdown emphasis are folded as the server folds a record's quote.
  assert.ok(wikiDocLocate('先存后投，**再**投递。', '先存后投,再投递.', null), 'a quote folded differently from its original');
  // A comment's words quoted across two of its lines: found with the comment markers off.
  const code = 'package main\n\n// runLoop claims work from the server and keeps the heartbeat going.\n// It never opens an inbound port.\nfunc runLoop() {}\n';
  assert.deepEqual(wikiDocLocate(code, 'keeps the heartbeat going. It never opens an inbound port.', { start: 3, end: 5 }), { start: 3, end: 4 });
});

// ── The fingerprint (TestWikiArticleBuildFingerprintIsTheDefinitionAndTheMaterial) ───────────────

function conventions(projectId: string): WikiDocsPlanSection {
  return {
    key: 's3', title: '约定', kind: 'conventions', covers: '约定讲什么。', length: 400,
    sources: {
      docs: [], code: [], contracts: [],
      sessions: {
        projects: [{ id: projectId }], since: '2026-09-01', until: null, keywords: ['runner 宿主'], anchorPaths: ['src/'],
        entryKinds: ['convention'], topics: [], evidence: 'owner 说测试在哪跑',
      },
    },
  };
}

test('the fingerprint is the section\'s definition and its material, spelled one way, and not the commit it was read at', () => {
  const project = '01a0e39d-4375-7280-8aad-5200529cdec3';
  const pieces = (ref: string) => [piece({ id: 'S1', kind: 'turn', ref, chars: { start: 0, end: 4 }, text: '原话一句' })];
  const base = wikiDocFingerprint(conventions(project), pieces(project));
  assert.match(base, /^[0-9a-f]{64}$/u);
  assert.equal(wikiDocFingerprint(conventions(uuidToBase62(project)), pieces(uuidToBase62(project))), base,
    'a project or record id spelled the other way moved the fingerprint');
  const changed = pieces(project);
  changed[0].text = '原话两句';
  assert.notEqual(wikiDocFingerprint(conventions(project), changed), base, 'a piece\'s text changed and the fingerprint did not');
  assert.notEqual(wikiDocFingerprint({ ...conventions(project), covers: '别的' }, pieces(project)), base, 'the definition changed and the fingerprint did not');
  assert.deepEqual(Object.keys(wikiDocDefinition(conventions(project))).sort(), ['covers', 'kind', 'length', 'sources', 'title']);
});

// ── A section's heading (TestWikiArticleBuildTakesTheHeadingASectionNamesBeforeOneItsNameContains) ──

/** A checkout in memory: each path's text, whole or cut short by a read, at one commit. */
function repoOf(contents: Record<string, string | WikiDocShown>, sha = 'a'.repeat(40)): WikiDocRepo {
  return {
    sha,
    show: (raw) => {
      const found = contents[raw.trim().replace(/^`+|`+$/gu, '').replace(/^\.\//u, '')];
      if (found === undefined) return null;
      return typeof found === 'string' ? { text: found, cut: false } : found;
    },
    under: () => [],
  };
}

/** One file as the read cache answered it (`wiki_repo_file`). */
function file(path: string, state: WikiRepoFileRead['state'], text: string, sizeBytes: number): WikiRepoFileRead {
  return { path, state, text, sizeBytes };
}

test('the heading a section names — by its words or its number — is taken before one whose name only contains it', () => {
  const repo = repoOf({
    'docs/contract.md': '# Contract\n\n## 2. Space\n\nOne space a repository.\n\n## 19. 维护作业：由事实建任务\n\nThe trigger.\n\n'
      + '### 19.4 `orbit wiki maintain --space <id> [--json]`\n\nThe run\'s steps.\n\n### 19.5 `orbit wiki check --space <id>`\n\nThe check.\n',
  });
  const cases: Record<string, string> = {
    // Its number names it, though a shorter heading's words («space») are in the name as well.
    '19.4 `orbit wiki maintain --space <id> [--model MODEL] [--json]`': '19.4 `orbit wiki maintain --space <id> [--json]`',
    '§19.5 `orbit wiki check --space <id> --expect-cursor <token>`': '19.5 `orbit wiki check --space <id>`',
    '2. Space': '2. Space',
    // With no heading of that name or number, one whose words contain the name still answers.
    维护作业: '19. 维护作业：由事实建任务',
  };
  for (const [cited, want] of Object.entries(cases)) assert.equal(wikiDocDocSection(repo, 'docs/contract.md', cited).piece?.section, want, `§ ${cited}`);
});

// ── A file the read cut short (the bounded window a runner without the whole-file capability gives) ─

test('in a file a read cut short only the heading named is looked for, and what it cannot see is missing, never another section', () => {
  // The heading named lies past the cut; a heading before it contains the name's words — on the runner's whole
  // file the number would have found 19.4, so here it is missing rather than "Orbit Wiki".
  const cut: WikiDocShown = { text: '# Orbit Wiki\n\nThe design.\n\n## 2. Space\n\nOne space a repository.\n', cut: true };
  const repo = repoOf({ 'docs/contract.md': cut, 'src/big.ts': { text: '// big\nexport function early() {}\n', cut: true } });
  const found = wikiDocDocSection(repo, 'docs/contract.md', '19.4 orbit wiki maintain');
  assert.deepEqual([found.piece, found.past], [null, true]);
  // A heading within what was read is taken, as the runner took it.
  assert.equal(wikiDocDocSection(repo, 'docs/contract.md', '2. Space').piece?.section, '2. Space');
  const section: WikiDocsPlanSection = {
    key: 's2', title: '流程', kind: 'flow', covers: '', length: 300,
    sources: {
      docs: [{ path: 'docs/contract.md', section: '19.4 orbit wiki maintain' }],
      code: [{ path: 'src/big.ts', symbols: ['late', 'early'] }],
      contracts: [],
      sessions: null,
    },
  };
  const { pieces, missing } = wikiDocRepoPieces(repo, section);
  assert.deepEqual(pieces.map((p) => `${p.id} ${p.symbol}`), ['C1 early']);
  assert.deepEqual(missing, [
    `docs/contract.md § 19.4 orbit wiki maintain (past the first ${WIKI_REPO_OPS.boundedChars} characters a read of the file gives)`,
    `src/big.ts :: late (past the first ${WIKI_REPO_OPS.boundedChars} characters a read of the file gives)`,
  ]);
});

test('a read cut short keeps the file\'s whole lines before the cut, and an empty file is not a missing one', () => {
  assert.deepEqual(wikiDocsShownOf(file('docs/big.md', 'cut', 'line 1\nline 2\nhalf a li\n… (rest omitted)\n', 90_000), 90_000), { text: 'line 1\nline 2\n', cut: true });
  // The marker an older runner ends its cut read with, which the read cache may still hold.
  assert.deepEqual(wikiDocsShownOf(file('docs/big.md', 'cut', 'line 1\nline 2\nhalf a li\n…（后略）\n', 90_000), 90_000), { text: 'line 1\nline 2\n', cut: true });
  assert.deepEqual(wikiDocsShownOf(file('docs/a.md', 'found', 'whole\n', 6), 6), { text: 'whole\n', cut: false });
  assert.deepEqual(wikiDocsShownOf(file('docs/empty.md', 'missing', '', 0), 0), { text: '', cut: false });
  assert.equal(wikiDocsShownOf(file('docs/gone.md', 'missing', '', 12), 12), null);
  // A file over the cap is missing with its reason, not a cut text: nothing of it is worth writing from.
  assert.equal(wikiDocsShownOf(file('docs/huge.md', 'too_large', '', 3_000_000), 3_000_000), null);
});

// ── A symbol's line, in each language the index reads ───────────────────────────────────────────

/**
 * One tree in the eight languages the index reads and what the runner made of it (contract `repoOps.source`): the
 * Go test that holds the runner to `index` writes `lines` too — the line of its file (the first is 1) each symbol
 * is declared on (src/runner-go/wiki_plan_fixture_test.go, `wikiPlanDeclaringLines`).
 */
const LANGUAGES = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/wiki-plan-languages.fixture.json'), 'utf8')) as {
  files: Record<string, string>;
  index: { symbols: Record<string, string[]> };
  lines: Record<string, Record<string, number>>;
};

const JAVA = 'billing/src/main/java/com/example/billing/InvoiceService.java';
const KOTLIN = 'android/app/src/main/kotlin/com/example/app/Greeter.kt';
const SCALA = 'analytics/src/main/scala/com/example/analytics/Pipeline.scala';
const PYTHON = 'reports/reports/summary.py';
const SQL = 'db/schema.sql';

/** The line a symbol is found on, as its file writes it, or null. */
function declared(file: string, symbol: string): string | null {
  const at = wikiDocSymbolLine(LANGUAGES.files[file], file, symbol);
  return at < 0 ? null : LANGUAGES.files[file].split('\n')[at].trim();
}

test('a symbol the runner\'s index lists is found on the line the runner read it on, in each language the index reads', () => {
  const extensions = new Set<string>();
  for (const [file, symbols] of Object.entries(LANGUAGES.index.symbols)) {
    assert.deepEqual(Object.keys(LANGUAGES.lines[file]).sort(), [...symbols].sort(), `${file}: a line for each symbol of the index`);
    for (const symbol of symbols) {
      // A Swift extension is in the index as `ext Type`, a spelling the writer never looked for (unchanged here).
      if (symbol.startsWith('ext ')) continue;
      assert.equal(wikiDocSymbolLine(LANGUAGES.files[file], file, symbol) + 1, LANGUAGES.lines[file][symbol], `${file} :: ${symbol}`);
    }
    extensions.add(path.extname(file));
  }
  assert.deepEqual([...extensions].sort(), ['.go', '.java', '.kt', '.kts', '.py', '.scala', '.sql', '.swift', '.ts']);
});

test('Java: a method under its own type, past a comment and an annotation; what the index leaves out is found where a plan cites it', () => {
  assert.equal(declared(JAVA, 'InvoiceService.issue'), 'public Invoice issue(Order order) {');
  assert.equal(declared(JAVA, '`InvoiceService.issue(order)`'), 'public Invoice issue(Order order) {');
  assert.equal(declared(JAVA, 'InvoiceService.find'), '@Transactional(readOnly = true) public Optional<Invoice> find(String id) { return repository.find(id); }');
  assert.equal(declared(JAVA, 'InvoiceService.number'), '/* package */ static String number(long seq) {');
  assert.equal(declared(JAVA, 'InvoiceService.RATES'), 'static final Map<String, Integer> RATES = Map.of("eu", 20);');
  // The method the index lists, not the private field of the same name above it.
  assert.equal(declared(JAVA, 'Status.code'), 'public String code() {');
  assert.equal(declared(JAVA, 'Audited.value'), 'String value() default "";');
  // Not in the index — private, a field, a nested type under its outer one, a record's component, a name without
  // its type — and cited by a plan the gate let through on the file's words.
  assert.equal(declared(JAVA, 'InvoiceService.audit'), 'private void audit(Invoice invoice) {');
  assert.equal(declared(JAVA, 'InvoiceService.repository'), 'private final InvoiceRepository repository;');
  assert.equal(declared(JAVA, 'InvoiceService.Status'), 'public enum Status {');
  assert.equal(declared(JAVA, 'Line.sku'), 'public record Line(String sku, int quantity) {');
  assert.equal(declared(JAVA, 'issue'), 'public Invoice issue(Order order) {');
  // A call is no declaration, and a name nothing declares is on no line.
  assert.equal(declared(JAVA, 'InvoiceService.save'), null);
  assert.equal(declared(JAVA, 'InvoiceService.refund'), null);
  assert.equal(declared(JAVA, 'Refund'), null);
  // Nor is a statement that reads as `Type name`: what stands where the type would is a keyword.
  const maker = 'class Maker {\n    Maker copy() {\n        return make(this);\n    }\n    static Maker make(Maker from) { return from; }\n'
    + '    int next() {\n        return count;\n    }\n    private int count;\n}\n';
  assert.deepEqual([wikiDocSymbolLine(maker, 'Maker.java', 'Maker.make'), wikiDocSymbolLine(maker, 'Maker.java', 'Maker.count')], [4, 8]);
});

test('a line that opens comments it never closes is read once, and a comment that closes on its line is still read past', () => {
  // A file may be one line of 2 MB (`WIKI_REPO_OPS.wholeFileBytes`). A pattern that asks every opening for its end
  // read these 200,000 in about 16 s, and would read a 2 MB line of them in minutes, with the worker waiting.
  const text = `${'/* '.repeat(200_000)}\nclass Maker {\n    /* package */ void make() {}\n}\n`;
  const started = performance.now();
  assert.equal(wikiDocSymbolLine(text, 'Maker.java', 'Maker.make'), 2);
  const took = performance.now() - started;
  assert.ok(took < 5_000, `it took ${Math.round(took)} ms`);
});

test('Kotlin: a companion\'s member under its class, one name in two types, an extension on its receiver', () => {
  assert.equal(declared(KOTLIN, 'Greeter'), 'class Greeter @Inject constructor(');
  assert.equal(declared(KOTLIN, 'Greeter.TAG'), 'const val TAG = "Greeter"');
  assert.equal(declared(KOTLIN, 'Greeter.create'), 'fun create(): Greeter = Greeter(Clock.system())');
  assert.equal(declared(KOTLIN, 'Greeting.greet'), 'fun greet(name: String): String');
  assert.equal(declared(KOTLIN, 'Greeter.greet'), 'override fun greet(name: String): String {');
  assert.equal(declared(KOTLIN, 'Greeter.load'), 'suspend fun <T : Any> load(key: String): T? = null');
  assert.equal(declared(KOTLIN, 'String.shout'), 'fun String.shout(): String = uppercase()');
  assert.equal(declared(KOTLIN, 'List.first'), 'val List<Greeting>.first: Greeting? get() = firstOrNull()');
  assert.equal(declared(KOTLIN, 'GreeterScreen()'), 'fun GreeterScreen(greeter: Greeter) {');
  assert.equal(declared(KOTLIN, 'Closed'), 'data object Closed : Event');
  assert.equal(declared(KOTLIN, 'Listener'), 'typealias Listener = (String) -> Unit');
  // Not in the index: a property that is no constant, a private function, and what a type's own line declares.
  assert.equal(declared(KOTLIN, 'Greeter.greetings'), 'val greetings: StateFlow<Int> = MutableStateFlow(0)');
  assert.equal(declared(KOTLIN, 'Greeter.clock'), 'private val clock: Clock,');
  assert.equal(declared(KOTLIN, 'Greeter.audit'), 'private fun audit() {');
  assert.equal(declared(KOTLIN, 'Greeted.name'), 'data class Greeted(val name: String) : Event');
  assert.equal(declared(KOTLIN, 'Greeter.wave'), null);
  assert.equal(declared('android/build.gradle.kts', 'minSdk'), 'val minSdk by extra(26)');

  // A function and a type of one name: the index lists both, `Job()` and `Job`.
  const job = 'interface Job\n\nfun Job(parent: Job? = null): Job = JobImpl(parent)\n';
  assert.deepEqual([wikiDocSymbolLine(job, 'Job.kt', 'Job'), wikiDocSymbolLine(job, 'Job.kt', 'Job()')], [0, 2]);
  // One name on two receivers, and a property each of two types declares on its own line or under it.
  const shout = 'fun Int.shout(): String = toString()\nfun kotlin.String.shout(): String = uppercase()\n';
  assert.deepEqual([wikiDocSymbolLine(shout, 'Shout.kt', 'Int.shout'), wikiDocSymbolLine(shout, 'Shout.kt', 'String.shout')], [0, 1]);
  const models = 'data class A(val id: Long)\ndata class B(\n    val id: Long,\n)\n';
  assert.deepEqual([wikiDocSymbolLine(models, 'Models.kt', 'A.id'), wikiDocSymbolLine(models, 'Models.kt', 'B.id')], [0, 2]);
});

test('Scala: one method name in a trait and in the objects that extend it, a package-private method, a case class\'s parameter', () => {
  assert.equal(declared(SCALA, 'Stage.name'), 'def name: String');
  assert.equal(declared(SCALA, 'Extract.name'), 'override def name: String = "extract"');
  assert.equal(declared(SCALA, 'Load.name'), 'def name = "load"');
  assert.equal(declared(SCALA, 'Stage.apply'), 'def apply[A](input: A): A = input');
  assert.equal(declared(SCALA, 'Pipeline.DefaultBatch'), 'val DefaultBatch = 500');
  assert.equal(declared(SCALA, 'Pipeline.replay'), 'private[analytics] def replay(from: Long): Unit = ()');
  assert.equal(declared(SCALA, 'Extract'), 'case object Extract extends Stage {');
  assert.equal(declared(SCALA, 'Sink.write'), 'def write(value: A): Unit');
  assert.equal(declared(SCALA, 'Batch'), 'type Batch = Seq[Event]');
  assert.equal(declared(SCALA, 'topLevel()'), 'def topLevel(events: Batch): Int = events.size');
  assert.equal(declared(SCALA, 'Version'), 'val Version = "1.0"');
  // Not in the index: a private method, a case class's parameter; and a setter is not the name before its `_=`.
  assert.equal(declared(SCALA, 'Pipeline.audit'), 'private def audit(): Unit = ()');
  assert.equal(declared(SCALA, 'Event.kind'), 'final case class Event(id: Long, kind: String)');
  assert.equal(declared(SCALA, 'Pipeline.missing'), null);
  assert.equal(wikiDocSymbolLine('class Meter {\n  def size_=(value: Int): Unit = ()\n}\n', 'Meter.scala', 'Meter.size'), -1);
});

test('Python: a method under its class, past a decorator and a wrapped signature; a constant with a type; nothing a string spells', () => {
  assert.equal(declared(PYTHON, 'Summary'), 'class Summary:');
  assert.equal(declared(PYTHON, 'Summary.KIND'), 'KIND = "summary"');
  assert.equal(declared(PYTHON, 'Summary.total'), 'def total(self) -> int:');
  assert.equal(declared(PYTHON, 'Summary.publish'), 'async def publish(');
  assert.equal(declared(PYTHON, 'Meta.describe'), 'def describe(self):');
  assert.equal(declared(PYTHON, 'MAX_AGE'), 'MAX_AGE: int = 3600');
  assert.equal(declared(PYTHON, 'build()'), 'def build(rows, limit=DEFAULT_LIMIT):');
  assert.equal(declared(PYTHON, 'refresh()'), 'async def refresh() -> None:');
  // Not in the index: a name that starts with an underscore.
  assert.equal(declared(PYTHON, 'Summary._private'), 'def _private(self):');
  assert.equal(declared(PYTHON, 'Summary.missing'), null);
  // A comparison is no assignment.
  assert.equal(wikiDocSymbolLine('LIMIT == 3 or fail()\nLIMIT = 3\n', 'limits.py', 'LIMIT'), 1);
});

test('SQL: what a CREATE statement names, whatever its case, its quotes and the schema a plan writes or leaves out', () => {
  assert.equal(declared(SQL, 'public.orders'), 'CREATE TABLE IF NOT EXISTS public.orders (');
  assert.equal(declared(SQL, 'orders'), 'CREATE TABLE IF NOT EXISTS public.orders (');
  assert.equal(declared(SQL, 'OrderLine'), 'CREATE TABLE "OrderLine" (');
  assert.equal(declared(SQL, 'ORDERS_CUSTOMER_IDX'), 'create unique index concurrently if not exists orders_customer_idx on public.orders (customer_id);');
  assert.equal(declared(SQL, 'order_totals'), 'CREATE OR REPLACE VIEW order_totals AS');
  assert.equal(declared(SQL, 'reporting.daily_totals'), 'CREATE MATERIALIZED VIEW IF NOT EXISTS daily_totals AS');
  assert.equal(declared(SQL, 'public.refresh_totals()'), 'CREATE OR REPLACE FUNCTION public.refresh_totals() RETURNS void AS $$');
  assert.equal(declared(SQL, 'scratch'), 'CREATE TEMP TABLE scratch AS SELECT 1;');
  assert.equal(declared(SQL, 'archive_orders()'), 'CREATE PROCEDURE archive_orders(before date)');
  // A statement in a comment, a kind the index does not list, a column, and a name that only starts another.
  assert.equal(declared(SQL, 'commented_out'), null);
  assert.equal(declared(SQL, 'order_status'), null);
  assert.equal(declared(SQL, 'customer_id'), null);
  assert.equal(declared(SQL, 'order'), null);
  // One table name in two schemas is the one the symbol names.
  const schemas = 'CREATE TABLE public.orders (id int);\nCREATE TABLE [archive].[orders] (id int);\n';
  assert.deepEqual([wikiDocSymbolLine(schemas, 'a.sql', 'archive.orders'), wikiDocSymbolLine(schemas, 'a.sql', 'orders')], [1, 0]);
});

test('a section\'s code in the five languages is cut out of its file at the symbol, and a symbol no line declares is missing', () => {
  const section: WikiDocsPlanSection = {
    key: 's1', title: 'Flow', kind: 'flow', covers: '', length: 300,
    sources: {
      docs: [],
      code: [
        { path: JAVA, symbols: ['InvoiceService.issue', 'InvoiceService.refund'] },
        { path: KOTLIN, symbols: ['Greeter.greet'] },
        { path: SCALA, symbols: ['Pipeline.run'] },
        { path: PYTHON, symbols: ['build()'] },
        { path: SQL, symbols: ['public.orders'] },
      ],
      contracts: [],
      sessions: null,
    },
  };
  const { pieces, missing } = wikiDocRepoPieces(repoOf(LANGUAGES.files), section);
  assert.deepEqual(pieces.map((p) => [p.id, p.kind, p.path, p.symbol, p.lines, p.text.split('\n')[0]]), [
    ['C1', 'code', JAVA, 'InvoiceService.issue', { start: 23, end: 25 }, '    public Invoice issue(Order order) {'],
    ['C2', 'code', KOTLIN, 'Greeter.greet', { start: 28, end: 31 }, '    override fun greet(name: String): String {'],
    ['C3', 'code', SCALA, 'Pipeline.run', { start: 11, end: 14 }, '  def run(args: Array[String]): Unit = {'],
    ['C4', 'code', PYTHON, 'build()', { start: 54, end: 56 }, 'def build(rows, limit=DEFAULT_LIMIT):'],
    ['C5', 'code', SQL, 'public.orders', { start: 4, end: 8 }, 'CREATE TABLE IF NOT EXISTS public.orders ('],
  ]);
  assert.deepEqual(missing, [`${JAVA} :: InvoiceService.refund`]);
});

// ── A directory, as git shows a tree ────────────────────────────────────────────────────────────

test('a directory shows as `git show <sha>:<dir>` shows a tree — the runner\'s writer read one that way — and its files are read before they are shown', async () => {
  const sha = 'c'.repeat(40);
  const files = ['contracts/a.json', 'contracts/sub/b.json', 'contracts/a.b.json', 'src/x.go'];
  const reads: string[][] = [];
  const repo = new WikiDocsSnapshotRepo(sha, new Map(files.map((file) => [file, 10])), [...files].sort(), async (paths) => {
    reads.push([...paths]);
    return new Map(paths.map((path) => [path, file(path, 'found', `${path}\n`, 10)]));
  });
  assert.deepEqual(repo.show('contracts'), { text: `tree ${sha}:contracts\n\na.b.json\na.json\nsub/\n`, cut: false });
  assert.deepEqual(repo.show('contracts/')?.text.split('\n')[0], `tree ${sha}:contracts/`);
  assert.equal(repo.show('nowhere'), null);
  assert.throws(() => repo.show('src/x.go'), /shown before it was read/u);
  await repo.prepare(['src/x.go', './src/x.go', '`contracts/a.json`', 'nowhere']);
  assert.deepEqual(reads, [['src/x.go', 'contracts/a.json']], 'one read for the files wanted, each once; a path with no file reads nothing');
  assert.deepEqual(repo.show('src/x.go'), { text: 'src/x.go\n', cut: false });
  // A code source naming a directory gives no piece and misses nothing, as it did on the runner; a contract naming one is
  // the tree's listing.
  const code = wikiDocCodePieces(repo, 'contracts', [], ['json']);
  assert.deepEqual([code.pieces.length, code.missing], [0, []]);
  assert.equal(wikiDocContract(repo, 'contracts/sub')?.text, `tree ${sha}:contracts/sub\n\nb.json`);
});

test('a path that is no file or directory of the commit but holds a wildcard shows as git shows a pathspec: an empty file', async () => {
  // git 2.47.3: `git show <sha>:'src/*.go'` exits 0 printing nothing, `git show <sha>:'src/\*.go'` exits 128, and a
  // file or directory whose own name holds the wildcard is shown as itself.
  const sha = 'f'.repeat(40);
  const files = ['src/x.go', 'src/[v].go', 'lib/[v1]/a.go'];
  const reads: string[][] = [];
  const repo = new WikiDocsSnapshotRepo(sha, new Map(files.map((one) => [one, 10])), [...files].sort(), async (paths) => {
    reads.push([...paths]);
    return new Map(paths.map((one) => [one, file(one, 'found', `${one}\n`, 10)]));
  });
  await repo.prepare(['src/*.go', 'src/[v].go']);
  assert.deepEqual(reads, [['src/[v].go']], 'a pattern is no file to read');
  for (const pattern of ['src/*.go', '`src/nope/*.go`', 'docs/de?ign.md', 'contracts/[a].json']) {
    assert.deepEqual(repo.show(pattern), { text: '', cut: false }, pattern);
  }
  assert.equal(repo.show('src/\\*.go'), null, 'an escaped wildcard is no pattern');
  assert.deepEqual(repo.show('src/[v].go'), { text: 'src/[v].go\n', cut: false });
  assert.deepEqual(repo.show('lib/[v1]'), { text: `tree ${sha}:lib/[v1]\n\na.go\n`, cut: false });
  // The writer finds nothing in it, as the runner's did: a code path's head and a contract with nothing in them, a
  // document from its top, and a symbol or a heading named in it missing.
  const head = wikiDocCodePieces(repo, 'src/*.go', [], ['go']);
  assert.deepEqual([head.pieces.map((p) => [p.kind, p.path, p.lines, p.text]), head.missing], [[['code', 'src/*.go', { start: 1, end: 1 }, '']], []]);
  assert.deepEqual(wikiDocCodePieces(repo, 'src/*.go', ['runLoop'], []), { pieces: [], missing: ['src/*.go :: runLoop'] });
  assert.equal(wikiDocContract(repo, 'contracts/*.json')?.text, '');
  assert.equal(wikiDocDocSection(repo, 'docs/*.md', '').piece?.text, '');
  assert.equal(wikiDocDocSection(repo, 'docs/*.md', '2. Delivery').piece, null);
});

test('a file another section is already reading is shown only once that read landed (v27, 2026-10-09: «was shown before it was read»)', async () => {
  const article = 'docs/article-durable-agent-work.md';
  const sizes = new Map([[article, 40], ['docs/design.md', 10]]);
  const reads: string[][] = [];
  let land = (): void => undefined;
  const landed = new Promise<void>((resolve) => {
    land = resolve;
  });
  const repo = new WikiDocsSnapshotRepo('e'.repeat(40), sizes, [...sizes.keys()].sort(), async (paths) => {
    reads.push([...paths]);
    // The article's read goes through the space's runner and lands later; the design document's is at hand.
    if (paths.includes(article)) await landed;
    return new Map(paths.map((path) => [path, file(path, 'found', `${path}\n`, sizes.get(path) ?? 0)]));
  });
  // Two sections of one document, built side by side, both name the article: the first starts its read, and the
  // second — reading its own design document as well — prepares and shows while that read is still in flight.
  const first = repo.prepare([article]);
  const second = (async () => {
    await repo.prepare([article, 'docs/design.md']);
    return repo.show(article);
  })().then((shown) => ({ shown }), (error: Error) => ({ error: error.message }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  land();
  await first;
  assert.deepEqual(await second, { shown: { text: `${article}\n`, cut: false } }, 'the second section waited for the read the first one started');
  assert.deepEqual(reads, [[article], ['docs/design.md']], 'the article is read once');
});

test('a file already read is not read again, and one the cache has no answer for is missing', async () => {
  const sizes = new Map([['a', 12_000], ['b', 9_000], ['gone', 5]]);
  const reads: string[][] = [];
  const repo = new WikiDocsSnapshotRepo('d'.repeat(40), sizes, [...sizes.keys()].sort(), async (paths) => {
    reads.push([...paths]);
    return new Map(paths.map((path) => [path, path === 'gone' ? null : file(path, 'found', `${path}\n`, sizes.get(path) ?? 0)]));
  });
  await repo.prepare(['a', 'b', 'gone']);
  assert.deepEqual(reads, [['a', 'b', 'gone']], 'one read for the files wanted, in the order they were asked for');
  assert.deepEqual(repo.show('a'), { text: 'a\n', cut: false });
  // Read once: the second ask, and the paths the cache answered for, are served without reading again.
  await repo.prepare(['a', 'b', 'gone']);
  assert.equal(reads.length, 1);
  assert.equal(repo.show('gone'), null);
});

// ── The write's shape (wiki_docs_test.go, TestWikiDocWriteCarriesTheContractsFieldsAndNoOther) ───

test('a write carries the contract\'s fields at each level and no other, and a footnote with no quote says so as null', () => {
  const schema = CONTRACT.docs.schema;
  const sorted = (keys: Iterable<string>) => [...keys].sort();
  const repoFootnote = wikiDocFootnoteWire({
    kind: 'code', path: 'src/apiserver/src/tasks/tasks.service.ts', sha: 'b'.repeat(40), lines: { start: 10, end: 20 }, section: 'Claim',
    symbol: 'claimTask', excerpt: 'export function claimTask(id: string) {', verified: true, quote: 'export function claimTask(', viaEntryId: '34WEntry',
  });
  const recordFootnote = wikiDocFootnoteWire({ kind: 'turn', ref: '34WTurn', chars: { start: 0, end: 40 }, quote: 'export function claimTask(', viaEntryId: '34WEntry' });
  const [disposition] = wikiDocDispositions([piece({ id: 'C1', kind: 'code', path: 'src/apiserver/src/tasks/tasks.service.ts', lines: { start: 10, end: 20 }, action: 'merge', into: 'C2', reason: '同一件事' })]);
  const section = { key: 's2', materialSha256: 'd'.repeat(64), markdown: '派发由 `claimTask` 开始[1]。先存后投[2]。', footnotes: [repoFootnote, recordFootnote], dispositions: [disposition] };
  const write = { planVersion: 3, repoSha: 'c'.repeat(40), model: 'qwen3.8-27b-fp8', sections: [section] };
  assert.deepEqual(sorted(Object.keys(write)), sorted(schema.write));
  assert.deepEqual(sorted(Object.keys(section)), sorted(schema.section));
  assert.deepEqual(sorted(Object.keys(repoFootnote)), sorted(schema.repoFootnote));
  assert.deepEqual(sorted(Object.keys(recordFootnote)), sorted(schema.recordFootnote));
  assert.deepEqual(sorted(Object.keys(repoFootnote.lines as object)), sorted(schema.lines));
  assert.deepEqual(sorted(Object.keys(recordFootnote.chars as object)), sorted(schema.chars));
  assert.deepEqual(sorted(Object.keys(disposition)), sorted(schema.disposition));
  for (const key of Object.keys(write)) assert.ok(CONTRACT.docs.requests.write.includes(key), `${key} is not named by the contract's write request`);
  assert.deepEqual(WIKI_DOC_SCHEMA.write, schema.write);
  assert.equal(JSON.stringify(wikiDocFootnoteWire({ kind: 'tool_call', ref: '34WCall', quote: null })), '{"kind":"tool_call","ref":"34WCall","quote":null}');
  // The ledger names every action the contract has, in its order.
  assert.deepEqual(Object.keys(CONTRACT.docs.dispositionActions), ['adopt', 'merge', 'drop', 'over_cap', 'filtered']);
  assert.deepEqual(CONTRACT.docs.build.rules, { ...WIKI_DOC_BUILD_RULES });
});
