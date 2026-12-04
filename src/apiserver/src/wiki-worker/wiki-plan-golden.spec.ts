import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { WikiPlanGateError, WikiPlanMaterials } from '@orbit/shared';

import { wikiPlanAdoptCatalogue, wikiPlanTextsWanted } from './wiki-plan-draft-job';
import {
  goCompare,
  parseWikiPlanCatalogue,
  parseWikiPlanDetails,
  parseWikiPlanDocBody,
  wikiPlanPaths,
  wikiPlanRange,
  wikiPlanRenumber,
  wikiPlanUnwrap,
  type WikiPlanCatalogue,
  type WikiPlanHeader,
  type WikiPlanSectionDraft,
  type WikiPlanUnit,
} from './wiki-plan-format';
import { wikiPlanAssemble, wikiPlanCatalogueLevel, wikiPlanDocIndex } from './wiki-plan-gate';
import {
  wikiPlanProjectsText,
  wikiPlanSessionsText,
  wikiPlanSpaceText,
  wikiPlanTopicBlocks,
  wikiPlanTopicsBrief,
} from './wiki-plan-materials';
import {
  WIKI_PLAN_SYSTEM_PROMPT,
  wikiPlanCatalogueRedoPrompt,
  wikiPlanCatalogueText,
  wikiPlanDetailMaterials,
  wikiPlanDetailPrompt,
  wikiPlanDocMaterials,
  wikiPlanErrorLines,
  wikiPlanFullMaterials,
  wikiPlanOutlinePrompt,
  wikiPlanRedoDocPrompt,
  wikiPlanRevisionCataloguePrompt,
  wikiPlanRewritePrompt,
  wikiPlanRulesPrompt,
  wikiPlanSkeletonPrompt,
  type WikiPlanRunState,
  type WikiPlanVersionRead,
} from './wiki-plan-prompts';
import { shortWikiHash, wikiPlanBuilt, wikiPlanIsSource, WikiPlanRepo, type WikiPlanSnapshotIndex } from './wiki-plan-repo';

/**
 * One repository, one set of materials and answers, one deterministic answer (project criterion: "the
 * deterministic results — parsing, gate checks — agree on the old path and the new"):
 * `src/shared/src/wiki-plan.fixture.json` holds what the runner's Go code (src/runner-go/wiki_plan_*.go) made of a
 * real checkout — its snapshot index as wiki-repo-op/v1 builds it, every file's text, the plan's materials — and of
 * a set of rounds' answers: the line format read back, the repository's references checked, the materials laid
 * out, every step's prompt, the draft each round assembles, the gate's errors and the repository check. This holds
 * the server's port to the same bytes, reading the repository the server's way: from the index, and from the text
 * a read at the sha answers for the files the gate looks into. The Go side's test (wiki_plan_fixture_test.go) wrote
 * the file until P11 deleted the drafting code; the file is frozen since, and that test now only holds the runner's
 * snapshot of `files` to `index`.
 */

interface FixtureRound {
  name: string;
  kind: 'draft' | 'revise';
  target: { min: number; max: number };
  base: WikiPlanVersionRead | null;
  instructions: string;
  catalogue: string;
  details: Record<string, string> | null;
  outlines: Record<string, string> | null;
  rewrites: Record<string, string> | null;
  prompts: Record<string, string>;
  draft: unknown;
  errors: WikiPlanGateError[];
  repoCheck: unknown;
}

// From build/wiki-worker back to src/shared.
const FIXTURE = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/wiki-plan.fixture.json'), 'utf8')) as {
  date: string;
  files: Record<string, string>;
  index: WikiPlanSnapshotIndex;
  materials: WikiPlanMaterials;
  texts: Record<string, string>;
  checks: Array<{ kind: string; where: string; what?: string; found: boolean }>;
  reads: Array<{ kind: string; text: string; read: unknown }>;
  rounds: FixtureRound[];
};

/** The repository as the server reads it: the index, and the texts a read at the sha answers for the files asked. */
function repoWith(files: readonly string[] = []): WikiPlanRepo {
  const repo = new WikiPlanRepo(FIXTURE.index);
  const texts: Record<string, string> = {};
  for (const file of [...repo.overviewFiles(), ...repo.schemaFiles(), ...files]) texts[file] = FIXTURE.files[file] ?? '';
  return repo.withTexts(texts);
}

const header = (h: WikiPlanHeader): Record<string, unknown> => ({
  title: h.title, question: h.question, audience: h.audience, scopeIn: h.scopeIn, scopeOut: h.scopeOut, length: h.length,
  keyDocs: h.keyDocs, keyCode: h.keyCode, keyContracts: h.keyContracts, topics: h.topics, projects: h.projects,
});

const sections = (list: readonly WikiPlanSectionDraft[]): unknown[] => list.map((s) => ({
  title: s.title, kind: s.kind, length: s.length, covers: s.covers,
  docs: s.docs.map((d) => ({ path: d.path, section: d.section })),
  code: s.code.map((c) => ({ path: c.path, symbols: c.symbols })),
  contracts: s.contracts,
  sessions: s.sessions === null ? null : {
    projects: s.sessions.projects, keywords: s.sessions.keywords, anchorPaths: s.sessions.anchorPaths, entryKinds: s.sessions.entryKinds,
    topics: s.sessions.topics, since: s.sessions.since, until: s.sessions.until, evidence: s.sessions.evidence, stray: s.sessions.stray,
  },
  stray: s.stray,
}));

const catalogue = (c: WikiPlanCatalogue | null): unknown => (c === null ? null : {
  cats: c.cats.map((cat) => ({ key: cat.key, title: cat.title, question: cat.question, forAgents: cat.forAgents })),
  units: c.units.map((u) => ({ cat: u.cat, slug: u.slug, title: u.title, question: u.question, cardScope: u.cardScope, sources: u.sources, stray: u.stray })),
  moves: c.moves.map((m) => ({ from: m.from, section: m.section, to: m.to, target: m.target?.slug ?? null })),
  stray: c.stray,
});

/** Go's JSON of a draft beside this one's: a list Go left nil is `null` there and empty here. */
const LISTS = new Set(['categories', 'docs', 'audience', 'scopeIn', 'scopeOut', 'sections', 'code', 'contracts', 'symbols', 'projects',
  'keywords', 'anchorPaths', 'entryKinds', 'topics', 'missing', 'newFields']);

function canon(value: unknown, key = ''): unknown {
  if (value === null && LISTS.has(key)) return [];
  if (Array.isArray(value)) return value.map((item) => canon(item));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => [k, canon(v, k)]));
}

const sorted = (errors: readonly WikiPlanGateError[]): WikiPlanGateError[] =>
  [...errors].sort((a, b) => goCompare(a.check, b.check) || goCompare(a.path, b.path) || goCompare(a.message, b.message));

// ── TestWikiPlanReadsTheCompactLineFormat, and the format's other hard cases ─────────────────────────────────

test('the line format reads as the runner reads it: catalogues, bodies, details, paths, wrappings, lengths, pointers', () => {
  for (const c of FIXTURE.reads) {
    let read: unknown;
    switch (c.kind) {
      case 'catalogue': read = catalogue(parseWikiPlanCatalogue(c.text)); break;
      case 'body': {
        const body = parseWikiPlanDocBody(c.text);
        read = { header: header(body.header), sections: sections(body.sections), stray: body.stray };
        break;
      }
      case 'details': read = Object.fromEntries([...parseWikiPlanDetails(c.text)].map(([id, h]) => [id, header(h)])); break;
      case 'paths': read = wikiPlanPaths(c.text); break;
      case 'unwrap': read = wikiPlanUnwrap(c.text); break;
      case 'range': read = wikiPlanRange(c.text); break;
      case 'renumber': {
        const then = new Map([['1.1', 'a'], ['1.2', 'b'], ['1.3', 'c']]);
        const now = new Map([['a', '1.1'], ['c', '1.2']]);
        read = wikiPlanRenumber(c.text, (id) => (then.has(id) ? now.get(then.get(id)!) ?? null : null));
        break;
      }
      default: assert.fail(`a read of kind ${c.kind}`);
    }
    assert.deepEqual(read, c.read, `${c.kind}: ${JSON.stringify(c.text)}`);
  }
});

// ── TestWikiPlanReferencesAreHeldToTheTreeAtItsSha, on the snapshot ──────────────────────────────────────────

test('every path, docs section and symbol is found or not found on the snapshot as on the checkout', () => {
  for (const c of FIXTURE.checks) {
    const index = repoWith();
    const repo = c.kind === 'symbol' ? repoWith(index.textsWantedFor(c.where, c.what ?? '')) : index;
    const found = c.kind === 'symbol' ? repo.hasSymbol(c.where, c.what ?? '')
      : c.kind === 'docSection' ? repo.hasDocSection(c.where, c.what ?? '')
        : repo.hasPath(c.where);
    assert.equal(found, c.found, `${c.kind} ${c.where} ${c.what ?? ''}`);
  }
});

test('the materials read as the runner lays them out: structure, documents, contracts, overview, code, Orbit', async () => {
  const repo = repoWith();
  const m = FIXTURE.materials;
  const texts: Record<string, string> = {
    'layout/32000': repo.layoutText(32000), 'layout/26000': repo.layoutText(26000), 'layout/900': repo.layoutText(900),
    'docsTree/45000': repo.docsTreeText(45000), 'docsTree/30000': repo.docsTreeText(30000), 'docsTree/600': repo.docsTreeText(600),
    contracts: repo.contractsText(), docIndex: repo.docIndexText(),
    'overview/14000': repo.overviewText(14000), 'overview/10000': repo.overviewText(10000), 'overview/80': repo.overviewText(80),
    codeExcerpt: repo.codeExcerpt(['src/app/', 'src/web/*.ts', '`src/ios/ContentView.swift`', 'src/nope/'], 16000),
    'codeExcerpt/120': repo.codeExcerpt(['src/big/'], 120), 'codeExcerpt/none': repo.codeExcerpt(['docs/'], 16000),
    docBlock: repo.docBlock('docs/wiki-design.md', 6),
    projects: wikiPlanProjectsText(m), sessions: await wikiPlanSessionsText(m, 1), space: wikiPlanSpaceText(m),
    topicsBrief: wikiPlanTopicsBrief(m), topicBlocks: wikiPlanTopicBlocks(m, ['`storage-topic`', 'missing']),
  };
  for (const [name, text] of Object.entries(texts)) assert.equal(text, FIXTURE.texts[name], name);
  assert.deepEqual(Object.keys(texts).sort(), Object.keys(FIXTURE.texts).sort());
});

// ── Whole rounds: the prompts, the draft, the gate's errors and the repository's check ──────────────────────

async function runRound(round: FixtureRound): Promise<{ prompts: Record<string, string>; draft: unknown; errors: WikiPlanGateError[]; repoCheck: unknown }> {
  const repo = repoWith();
  const state: WikiPlanRunState = {
    spaceTitle: FIXTURE.materials.title,
    date: FIXTURE.date,
    repo,
    materials: FIXTURE.materials,
    sessionsText: await wikiPlanSessionsText(FIXTURE.materials, 1),
    target: round.target,
    instructions: round.instructions,
    base: round.base,
    baseIds: new Map(),
    baseDocs: new Map(),
    cats: [],
    units: [],
    moves: [],
  };
  if (state.base) {
    state.base.categories.forEach((cat, c) => {
      let n = 0;
      for (const doc of state.base!.docs) {
        if (doc.category !== cat.key) continue;
        n += 1;
        state.baseIds.set(`${c + 1}.${n}`, doc.slug);
        state.baseDocs.set(doc.slug, doc);
      }
    });
  }
  const revision = round.kind === 'revise' && state.base !== null;
  const prompts: Record<string, string> = {};
  if (revision) prompts['revise-catalogue'] = wikiPlanRevisionCataloguePrompt(state, [], '');
  else prompts.skeleton = `${wikiPlanFullMaterials(state)}\n${wikiPlanSkeletonPrompt(state)}`;
  wikiPlanAdoptCatalogue(state, parseWikiPlanCatalogue(round.catalogue)!, revision);
  const text = wikiPlanCatalogueText(state);
  const refs = (): Map<string, string> => new Map(state.units.map((unit) => [unit.id, unit.slug]));
  if (revision) {
    const now = refs();
    for (const unit of state.units) {
      if (unit.protectedDoc !== null || unit.kept !== null) continue;
      prompts[`revise-doc/${unit.slug}`] = wikiPlanRewritePrompt(state, unit, text);
      const answer = round.rewrites?.[unit.slug];
      if (answer !== undefined) Object.assign(unit, { ...parseWikiPlanDocBody(answer), hasBody: true, refs: now, kept: null });
    }
  } else {
    prompts.rules = wikiPlanRulesPrompt(state);
    const byCat = new Map<number, WikiPlanUnit[]>();
    for (const unit of state.units) byCat.set(unit.cat, [...(byCat.get(unit.cat) ?? []), unit]);
    for (const [c, units] of byCat) {
      const ids = units.map((unit) => unit.id);
      prompts[`details/${c + 1}`] = `${wikiPlanDetailMaterials(state)}\n# Document catalogue\n${text}\n${wikiPlanDetailPrompt(state, c, ids)}`;
      const answer = round.details?.[String(c + 1)];
      if (answer === undefined) continue;
      const details = parseWikiPlanDetails(answer);
      for (const unit of units) if (details.has(unit.id)) unit.header = details.get(unit.id)!;
    }
    const now = refs();
    for (const unit of state.units) {
      prompts[`outline/${unit.slug}`] = `${wikiPlanDocMaterials(state, unit)}\n# Document catalogue\n${text}\n${wikiPlanOutlinePrompt(unit)}`;
      const answer = round.outlines?.[unit.slug];
      if (answer === undefined) continue;
      const body = parseWikiPlanDocBody(answer);
      Object.assign(unit, { sections: body.sections, stray: body.stray, hasBody: true, refs: now });
    }
  }
  // What the job reads at the sha before it gates the round: the files the gate will look into for a symbol.
  repo.withTexts(Object.fromEntries(wikiPlanTextsWanted(state).map((file) => [file, FIXTURE.files[file] ?? ''])));
  const a = wikiPlanAssemble(state);
  const lines = wikiPlanErrorLines(a.errors, a);
  prompts.errors = lines;
  if (revision) prompts['revise-catalogue-again'] = wikiPlanRevisionCataloguePrompt(state, a.errors, lines);
  else prompts['catalogue-redo'] = wikiPlanCatalogueRedoPrompt(state, lines);
  const byUnit = new Map<WikiPlanUnit, WikiPlanGateError[]>();
  for (const e of a.errors) {
    const i = wikiPlanDocIndex(e.path);
    if (i !== null && !wikiPlanCatalogueLevel(e.path) && i < a.units.length && a.units[i].protectedDoc === null) {
      byUnit.set(a.units[i], [...(byUnit.get(a.units[i]) ?? []), e]);
    }
  }
  const now = wikiPlanCatalogueText(state);
  for (const unit of a.units) {
    const errs = byUnit.get(unit);
    if (errs) prompts[`redo-doc/${unit.slug}`] = `${wikiPlanDocMaterials(state, unit)}\n${wikiPlanRedoDocPrompt(state, unit, errs, a, now)}`;
  }
  return { prompts, draft: JSON.parse(JSON.stringify(a.plan)), errors: a.errors, repoCheck: JSON.parse(JSON.stringify(a.repo)) };
}

/** What no prompt built for a space says: the repository is not assumed to be Orbit's, and the agents' category is optional. */
const FORBIDDEN_IN_PROMPTS = /Orbit|technical writer|agent prompts|no category for the agents/;

test('the system prompt and the prompts built for a space name no product and ask for no agents category', () => {
  assert.doesNotMatch(WIKI_PLAN_SYSTEM_PROMPT, FORBIDDEN_IN_PROMPTS);
});

for (const round of FIXTURE.rounds) {
  test(`round ${round.name}: the same prompts, the same draft and the same gate errors as the runner`, async () => {
    const got = await runRound(round);
    assert.deepEqual(Object.keys(got.prompts).sort(), Object.keys(round.prompts).sort(), 'the prompts asked');
    for (const [name, prompt] of Object.entries(round.prompts)) assert.equal(got.prompts[name], prompt, `the prompt ${name}`);
    for (const [name, prompt] of Object.entries(got.prompts)) assert.doesNotMatch(prompt, FORBIDDEN_IN_PROMPTS, `the prompt ${name} names no product`);
    assert.deepEqual(sorted(got.errors), sorted(round.errors), 'the gate errors');
    assert.deepEqual(canon(got.draft), canon(round.draft), 'the draft');
    assert.deepEqual(canon(got.repoCheck), canon(round.repoCheck), 'the repository check');
  });
}

test('the fixture holds rounds that pass the gate and rounds that fail every check, so agreeing is not agreeing on nothing', () => {
  const checks = new Set(FIXTURE.rounds.flatMap((round) => round.errors.map((e) => e.check)));
  assert.deepEqual([...checks].sort(), ['docCount', 'protected', 'references', 'schema']);
  assert.ok(FIXTURE.rounds.some((round) => round.errors.length === 0 && round.kind === 'draft'));
  assert.ok(FIXTURE.rounds.some((round) => round.errors.length === 0 && round.kind === 'revise'));
  assert.ok(FIXTURE.checks.some((c) => c.kind === 'symbol' && c.found && c.what === 'localHelper'), 'a symbol only the text settles');
});

// ── The eight languages: the runner's snapshot of one tree, read the server's way ───────────────────────────

/**
 * One tree in the eight languages the index reads (contract `repoOps.source`) and what the runner made of it:
 * `src/shared/src/wiki-plan-languages.fixture.json`, whose `sources` and `index` the runner's Go test writes and is
 * held to (src/runner-go/wiki_plan_fixture_test.go), and whose `paths` and `built` are that package's own cases of
 * what a path says and of what a build wrote (wiki_plan_repo_lang_test.go). The server answers the same of each,
 * and its gate — which this change does not touch — takes a symbol of the five languages the index came to read
 * as it takes any other: accepted when the index lists it, refused with what the file declares when nothing does.
 */
const LANGUAGES = JSON.parse(readFileSync(path.resolve(__dirname, '../../../shared/src/wiki-plan-languages.fixture.json'), 'utf8')) as {
  files: Record<string, string>;
  sources: string[];
  paths: Record<string, boolean>;
  built: { tree: string[]; files: Record<string, boolean> };
  index: WikiPlanSnapshotIndex;
};

test('the eight languages: the server counts as source the files the runner counted, by the path and by the build file beside a directory', () => {
  const repo = new WikiPlanRepo(LANGUAGES.index);
  assert.deepEqual(repo.files, Object.keys(LANGUAGES.files).sort(goCompare), 'the snapshot lists every file of the tree');
  assert.deepEqual(repo.files.filter((file) => repo.isSource(file)), LANGUAGES.sources);
  // A source file of each language, and no symbols of a file that is none.
  assert.deepEqual([...new Set(LANGUAGES.sources.map((file) => path.extname(file)))].sort(), ['.go', '.java', '.kt', '.kts', '.py', '.scala', '.sql', '.swift', '.ts']);
  for (const file of Object.keys(LANGUAGES.index.symbols ?? {})) assert.ok(repo.isSource(file), `${file} has symbols and is source`);
  // The runner's own cases, answered here: what a path says, and what a build of a tree wrote.
  assert.ok(Object.keys(LANGUAGES.paths).length >= 60 && Object.keys(LANGUAGES.built.files).length >= 12);
  for (const [file, want] of Object.entries(LANGUAGES.paths)) assert.equal(wikiPlanIsSource(file), want, file);
  const tree = new Set(LANGUAGES.built.tree);
  for (const [file, want] of Object.entries(LANGUAGES.built.files)) assert.equal(wikiPlanBuilt(file, (build) => tree.has(build)), want, file);
});

test('the eight languages: the structure lists each language\'s source and its build file, and the code excerpt its declarations', () => {
  const repo = new WikiPlanRepo(LANGUAGES.index);
  const layout = repo.layoutText(32000);
  assert.equal(layout.slice(layout.indexOf('## Packages and entry points')), [
    '## Packages and entry points',
    '',
    '- `analytics` (2 source files); entry points and wiring: analytics/build.sbt',
    '- `android` (3 source files); entry points and wiring: android/app/build.gradle.kts, android/build.gradle.kts',
    '- `billing` (2 source files); entry points and wiring: billing/pom.xml',
    '- `db` (1 source file)',
    '- `gateway` (1 source file); entry points and wiring: gateway/go.mod, gateway/main.go',
    '- `ios` (1 source file)',
    '- `reports` (1 source file); entry points and wiring: reports/pyproject.toml',
    '- `web` (1 source file); entry points and wiring: web/package.json',
    '',
    '## Source files by directory',
    '',
    '### analytics',
    '- analytics/src/main/scala/com/example/analytics/ (2): Pipeline.scala, WindowSpec.scala',
    '',
    '### android',
    '- android/ (1): build.gradle.kts',
    '- android/app/ (1): build.gradle.kts',
    '- android/app/src/main/kotlin/com/example/app/ (1): Greeter.kt',
    '',
    '### billing',
    '- billing/src/main/java/com/example/billing/ (1): InvoiceService.java',
    '- billing/src/main/java/com/example/target/ (1): TargetGroup.java',
    '',
    '### db',
    '- db/ (1): schema.sql',
    '',
    '### gateway',
    '- gateway/ (1): main.go',
    '',
    '### ios',
    '- ios/Sources/Shop/ (1): Cart.swift',
    '',
    '### reports',
    '- reports/reports/ (1): summary.py',
    '',
    '### web',
    '- web/src/ (1): client.ts',
    '',
  ].join('\n'));
  assert.equal(repo.codeExcerpt(['billing/', 'db/schema.sql', 'reports/'], 16000), [
    'billing/src/main/java/com/example/billing/InvoiceService.java: InvoiceService, InvoiceService.MAX_LINES, InvoiceService.RATES, InvoiceService.issue, '
      + 'InvoiceService.sorted, InvoiceService.find, InvoiceService.number, Status, Status.code, Listener, Listener.issued, Listener.wants, Line, Line.total, '
      + 'Audited, Audited.value',
    'billing/src/main/java/com/example/target/TargetGroup.java: TargetGroup, TargetGroup.everyone',
    'db/schema.sql: public.orders, OrderLine, orders_customer_idx, order_totals, daily_totals, public.refresh_totals(), scratch, archive_orders()',
    'reports/reports/summary.py: DEFAULT_LIMIT, TEMPLATE, MAX_AGE, Summary, Summary.KIND, Summary.total, Summary.publish, Meta, Meta.describe, build(), refresh()',
    '',
  ].join('\n'));
});

/** A symbol the file declares and one nothing in it spells, for each of the five languages the index came to read. */
const CITED: ReadonlyArray<{ language: string; file: string; declared: string; undeclared: string }> = [
  { language: 'Java', file: 'billing/src/main/java/com/example/billing/InvoiceService.java', declared: 'InvoiceService.issue', undeclared: 'InvoiceService.refund' },
  { language: 'Kotlin', file: 'android/app/src/main/kotlin/com/example/app/Greeter.kt', declared: 'Greeter.greet', undeclared: 'Greeter.wave' },
  { language: 'Scala', file: 'analytics/src/main/scala/com/example/analytics/Pipeline.scala', declared: 'Pipeline.run', undeclared: 'Pipeline.rewind' },
  { language: 'Python', file: 'reports/reports/summary.py', declared: 'build()', undeclared: 'teardown()' },
  { language: 'SQL', file: 'db/schema.sql', declared: 'public.orders', undeclared: 'public.refunds' },
];

/** A draft of one document over the eight languages' tree — a section a language, citing the symbols given — gated as a round is. */
async function gateLanguages(symbols: (c: (typeof CITED)[number]) => string[]): Promise<{ wanted: string[]; errors: WikiPlanGateError[]; repoCheck: { checked: number; missing: unknown[] } }> {
  const repo = new WikiPlanRepo(LANGUAGES.index);
  const state: WikiPlanRunState = {
    spaceTitle: 'Shop', date: FIXTURE.date, repo, materials: FIXTURE.materials, sessionsText: await wikiPlanSessionsText(FIXTURE.materials, 1),
    target: { min: 1, max: 1 }, instructions: '', base: null, baseIds: new Map(), baseDocs: new Map(), cats: [], units: [], moves: [],
  };
  wikiPlanAdoptCatalogue(state, parseWikiPlanCatalogue([
    '## 1. Product `product` — What the shop is made of',
    '- 1.1 Services `services` | What each service of the shop does | Includes: billing; the app; analytics; reports; the schema',
  ].join('\n'))!, false);
  const [unit] = state.units;
  unit.header = parseWikiPlanDetails([
    '### 1.1 Services',
    'Audience: developers new to the shop: can name what each service declares once they have read it',
    'Includes: billing; the app; analytics; reports; the schema',
    'Excludes: none',
    'Length: 800–1200 characters',
    'Docs: none',
    'Code: billing/, android/, analytics/, reports/, db/',
    'Contracts: none',
    'Topics: none',
    'Projects: none',
  ].join('\n')).get(unit.id)!;
  const body = parseWikiPlanDocBody(CITED.flatMap((c, j) => [
    `### ${j + 1}. ${c.language} | concepts | 200`,
    `Covers: what ${c.file} declares.`,
    `- Code: ${c.file}: ${symbols(c).join(', ')}`,
  ]).join('\n'));
  Object.assign(unit, { sections: body.sections, stray: body.stray, hasBody: true, refs: new Map([[unit.id, unit.slug]]) });
  // What the job reads at the sha before it gates the round: the files the index does not settle a symbol of.
  const wanted = wikiPlanTextsWanted(state);
  repo.withTexts(Object.fromEntries(wanted.map((file) => [file, LANGUAGES.files[file]])));
  const a = wikiPlanAssemble(state);
  return { wanted, errors: a.errors, repoCheck: { checked: a.repo.checked, missing: a.repo.missing } };
}

test('the gate accepts a symbol a Java, Kotlin, Scala, Python or SQL file declares, on the index alone', async () => {
  const got = await gateLanguages((c) => [c.declared]);
  assert.deepEqual(got.wanted, [], 'the index lists each of them: no file is read to settle one');
  assert.deepEqual(got.errors, []);
  // A path and a symbol a section, each looked up at the snapshot's commit.
  assert.deepEqual(got.repoCheck, { checked: 10, missing: [] });
});

test('the gate refuses a symbol no Java, Kotlin, Scala, Python or SQL file declares, and lists what the file does declare', async () => {
  const got = await gateLanguages((c) => [c.declared, c.undeclared]);
  // The index does not list them, so each file's text is read — and spells none of them either.
  assert.deepEqual(got.wanted, CITED.map((c) => c.file).sort(goCompare));
  const sha = shortWikiHash(LANGUAGES.index.sha);
  assert.deepEqual(got.errors, CITED.map((c, j) => ({
    check: 'references',
    path: `plan.docs[0].sections[${j}].sources.code[0].symbols[1]`,
    message: `"${c.undeclared}" is no symbol of ${c.file} at ${sha}; it declares: ${(LANGUAGES.index.symbols ?? {})[c.file]!.join('; ')}`,
  })));
  assert.deepEqual(got.repoCheck.missing, CITED.map((c, j) => ({ kind: 'symbol', ref: `${c.file}: ${c.undeclared}`, at: `plan.docs[0].sections[${j}].sources.code[0].symbols[1]` })));
  // The refusal the task names, word for word: a Java symbol, with the file's declarations.
  assert.equal(got.errors[0].message, '"InvoiceService.refund" is no symbol of billing/src/main/java/com/example/billing/InvoiceService.java at '
    + '0c2a6acc8133; it declares: InvoiceService; InvoiceService.MAX_LINES; InvoiceService.RATES; InvoiceService.issue; InvoiceService.sorted; '
    + 'InvoiceService.find; InvoiceService.number; Status; Status.code; Listener; Listener.issued; Listener.wants; Line; Line.total; Audited; Audited.value');
});
