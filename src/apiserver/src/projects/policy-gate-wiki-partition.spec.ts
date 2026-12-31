import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  extractWikiEntryPaths,
  partitionPolicyGateWikiEntries,
  type PartitionedWikiContext,
} from './policy-gate';

/**
 * Pure partition specs for Policy Gate wiki matching: the indexed lookup must keep today's
 * path rule, and its work must grow with entries plus changed paths rather than their product.
 */

type WikiRow = {
  id: string;
  kind: string;
  status: string;
  trust: string;
  title: string;
  summary: string;
  anchorState: string;
  tainted: boolean;
  challenged: boolean;
  unsupported: boolean;
  anchors: unknown;
  fields: unknown;
};

/** Today's pairwise rule, kept here as the reference the indexed partition is compared with. */
function wikiPathMatchesChangedPathToday(entryPath: string, changedPath: string): boolean {
  const a = entryPath.trim().replace(/^\.?\//u, '').replace(/\/+$/u, '');
  const b = changedPath.trim().replace(/^\.?\//u, '').replace(/\/+$/u, '');
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.startsWith(`${a}/`)) return true;
  if (a.startsWith(`${b}/`)) return true;
  return false;
}

function isTrustedToday(entry: WikiRow): boolean {
  if (entry.status !== 'active') return false;
  if (entry.challenged || entry.unsupported) return false;
  return entry.trust === 'owner' || entry.trust === 'confirmed';
}

/** Full partition using today's pairwise path filter; every other rule matches production. */
function partitionToday(
  entries: readonly WikiRow[],
  changedPaths: readonly string[],
  options: { includeUnverifiedFenced?: boolean } = {},
): PartitionedWikiContext {
  const includeUnverified = options.includeUnverifiedFenced ?? true;
  const normalizedChanged = [...new Set(
    changedPaths.map((p) => p.trim().replace(/^\.?\//u, '')).filter((p) => p.length > 0),
  )];
  const trustedEntries: PartitionedWikiContext['trustedEntries'] = [];
  const unverifiedAgentNotes: PartitionedWikiContext['unverifiedAgentNotes'] = [];

  for (const entry of entries) {
    if (entry.status !== 'active' || entry.challenged || entry.unsupported) continue;
    const entryPaths = extractWikiEntryPaths(entry);
    const matchedPaths = entryPaths.filter((ep) =>
      normalizedChanged.some((cp) => wikiPathMatchesChangedPathToday(ep, cp)));
    if (matchedPaths.length === 0) continue;

    const mapped = {
      id: entry.id,
      kind: entry.kind,
      title: entry.title,
      summary: entry.summary,
      trust: entry.trust as PartitionedWikiContext['trustedEntries'][number]['trust'],
      anchorState: entry.anchorState,
      tainted: entry.tainted,
      challenged: entry.challenged,
      unsupported: entry.unsupported,
      matchedPaths,
      fields: entry.fields && typeof entry.fields === 'object' && !Array.isArray(entry.fields)
        ? (entry.fields as Record<string, unknown>)
        : {},
    };

    if (isTrustedToday(entry)) {
      trustedEntries.push(mapped);
    } else if (includeUnverified && !entry.tainted) {
      unverifiedAgentNotes.push(mapped);
    }
  }

  trustedEntries.sort((a, b) => a.id.localeCompare(b.id));
  unverifiedAgentNotes.sort((a, b) => a.id.localeCompare(b.id));
  return { trustedEntries, unverifiedAgentNotes };
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

const PATH_STEMS = [
  'a/b',
  'a/bc',
  'a/b/c',
  'src/apiserver/src/projects/policy-gate.ts',
  'src/apiserver',
  'docs/design',
  '.',
  '..',
  'foo/../bar',
  'café/naïve',
  '路径/文件.ts',
  'x y/z',
  '',
];

function oddSpell(rng: () => number, path: string): string {
  let out = path;
  const roll = rng();
  if (roll < 0.12) out = `./${out}`;
  else if (roll < 0.24) out = `/${out}`;
  else if (roll < 0.32) out = `.//${out}`;
  if (rng() < 0.18 && out.length > 0) out = `${out}/`;
  if (rng() < 0.12 && out.includes('/')) out = out.replace('/', '//');
  if (rng() < 0.1) out = ` ${out} `;
  if (rng() < 0.06) out = `${out}//`;
  if (rng() < 0.04) return '';
  if (rng() < 0.03) return '   ';
  if (rng() < 0.03) return '/';
  if (rng() < 0.03) return './';
  return out;
}

function randomPath(rng: () => number): string {
  const stem = pick(rng, PATH_STEMS);
  if (rng() < 0.25) {
    const parent = stem.includes('/') ? stem.slice(0, stem.lastIndexOf('/')) : stem;
    return oddSpell(rng, parent);
  }
  if (rng() < 0.2) return oddSpell(rng, `${stem}/child`);
  return oddSpell(rng, stem);
}

function randomEntry(rng: () => number, index: number): WikiRow {
  const pathCount = 1 + Math.floor(rng() * 3);
  const anchors = Array.from({ length: pathCount }, () => ({ path: randomPath(rng), type: 'path' }));
  const fields: Record<string, unknown> = {};
  if (rng() < 0.4) fields.paths = [randomPath(rng)];
  if (rng() < 0.25) fields.triggerPaths = randomPath(rng);
  if (rng() < 0.2) fields.appliesTo = [randomPath(rng), randomPath(rng)];
  const trusts = ['owner', 'confirmed', 'auto', 'unreviewed'] as const;
  return {
    id: `e${String(index).padStart(4, '0')}-${Math.floor(rng() * 1e6)}`,
    kind: pick(rng, ['pitfall', 'recipe', 'concept']),
    status: rng() < 0.12 ? pick(rng, ['retired', 'draft', 'active']) : 'active',
    trust: pick(rng, trusts),
    title: `title-${index}`,
    summary: `summary-${index}`,
    anchorState: pick(rng, ['verified', 'unchecked', 'missing']),
    tainted: rng() < 0.15,
    challenged: rng() < 0.1,
    unsupported: rng() < 0.08,
    anchors: rng() < 0.05 ? null : anchors,
    fields: rng() < 0.05 ? null : fields,
  };
}

function snapshot(part: PartitionedWikiContext) {
  const row = (e: PartitionedWikiContext['trustedEntries'][number]) => ({
    id: e.id,
    kind: e.kind,
    title: e.title,
    summary: e.summary,
    trust: e.trust,
    anchorState: e.anchorState,
    tainted: e.tainted,
    challenged: e.challenged,
    unsupported: e.unsupported,
    matchedPaths: e.matchedPaths,
    fields: e.fields,
  });
  return {
    trustedEntries: part.trustedEntries.map(row),
    unverifiedAgentNotes: part.unverifiedAgentNotes.map(row),
  };
}

function countTrimsDuring(run: () => void): number {
  const original = String.prototype.trim;
  let count = 0;
  String.prototype.trim = function trimCounted(this: string) {
    count += 1;
    return original.call(this);
  };
  try {
    run();
  } finally {
    String.prototype.trim = original;
  }
  return count;
}

function makeCostEntries(n: number): WikiRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `cost-${String(i).padStart(5, '0')}`,
    kind: 'pitfall',
    status: 'active',
    trust: i % 2 === 0 ? 'owner' : 'auto',
    title: `t${i}`,
    summary: `s${i}`,
    anchorState: 'verified',
    tainted: false,
    challenged: false,
    unsupported: false,
    anchors: [{ path: `pkg/mod/file-${i}.ts` }],
    fields: {},
  }));
}

function makeCostChanged(m: number): string[] {
  return Array.from({ length: m }, (_, i) => `pkg/mod/file-${i}.ts`);
}

describe('partitionPolicyGateWikiEntries path index', () => {
  test('matches today\'s pairwise rule on seeded odd spellings for both lists and both includeUnverifiedFenced values', () => {
    const rng = mulberry32(0xC0FFEE);
    for (let round = 0; round < 40; round += 1) {
      const entries = Array.from({ length: 80 }, (_, i) => randomEntry(rng, round * 80 + i));
      const changedPaths = Array.from({ length: 24 }, () => randomPath(rng));
      // Force the named sibling and parent/child spellings into every round.
      changedPaths.push('a/b', 'a/bc', './a/b/c', '/src/apiserver/', 'docs/design/', '  café/naïve  ');
      entries.push({
        id: `forced-parent-${round}`,
        kind: 'recipe',
        status: 'active',
        trust: 'owner',
        title: 'parent',
        summary: 'parent of a changed file',
        anchorState: 'verified',
        tainted: false,
        challenged: false,
        unsupported: false,
        anchors: [{ path: 'a' }, { path: 'a/b' }, { path: 'a/bc' }],
        fields: { paths: ['src/apiserver/src/projects/policy-gate.ts'] },
      });
      for (const includeUnverifiedFenced of [true, false]) {
        const actual = partitionPolicyGateWikiEntries(entries, changedPaths, { includeUnverifiedFenced });
        const expected = partitionToday(entries, changedPaths, { includeUnverifiedFenced });
        assert.deepEqual(
          snapshot(actual),
          snapshot(expected),
          `round ${round} includeUnverifiedFenced=${includeUnverifiedFenced}`,
        );
      }
    }
  });

  test('trim calls during one partition grow with N+M, not with N×M', () => {
    const n = 240;
    const m = 60;
    const entries = makeCostEntries(n);
    const changed = makeCostChanged(m);
    const trims = countTrimsDuring(() => {
      partitionPolicyGateWikiEntries(entries, changed);
    });
    assert.ok(
      trims < n * m,
      `trim calls ${trims} grew with N×M (N=${n}, M=${m}); indexed matching should stay near N+M`,
    );
    assert.ok(
      trims < 8 * (n + m),
      `trim calls ${trims} exceeded 8×(N+M) (N=${n}, M=${m}); indexed matching should grow with N+M`,
    );
  });
});
