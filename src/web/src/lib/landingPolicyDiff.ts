/**
 * What a `LANDING_POLICY_CHANGE` proposal changes, word by word (docs/mocks/landing-policy-diff).
 *
 * One rule on three clients: OrbitKit's `LandingPolicyDiff` and Android's `LandingPolicyDiff` implement
 * the same steps, and `src/shared/src/landing-policy-diff.fixture.json` is the set of cases all three
 * are proved against. Change a step here only together with the other two and the fixture.
 *
 * 1. Each text becomes tokens: a word (a run of anything but space, tab, CR or LF) with the blanks after
 *    it; blanks before the first word are a token of their own. A word starts a line when it is the
 *    first word of the text or the blanks before it hold a CR or LF. Each of `, ; : . ! ? )` ending a word is
 *    peeled off as a token of its own (the blanks go with the last piece), keeping at least one
 *    character and leaving a clause marker like `(2)` whole. Tokens compare by their text without the
 *    blanks, so re-wrapping a policy changes nothing.
 * 2. The common head and tail are skipped; the middle is compared by longest common subsequence, or, if
 *    its two lengths multiply past `LCS_CELL_LIMIT`, counted as removed whole and inserted whole.
 * 3. A previous text of blanks only is no policy: there is nothing to compare.
 * 4. The token stream is cut into clauses at a marker: a word like `(2)`, or a word of digits that
 *    starts a line and is followed by a `.` or `)` token, as in `2.` or `2)` (its label is the digits).
 *    The text before the first marker is the opening. With no marker in either text, every word that
 *    starts a line opens a clause, and no clause has a label. Only clauses holding a change are shown.
 *    The summary names where the changes are: the opening and the clauses' labels; with no marker, each
 *    changed line by its heading, the words before a `:` among its first `HEADING_WORDS + 1` words (a
 *    leading `-`, `*` or `•` set aside, removed words not counted), quoted, or else as `line N`, counting
 *    the lines that hold a word. A policy of one line names no place.
 * 5. In a shown clause, a stretch of kept tokens is shortened only when that hides at least
 *    `CONTEXT_TOKENS` of them: `CONTEXT_TOKENS` tokens stay beside each change and `… ` stands for the
 *    rest. A clause's own marker tokens always stay.
 */

import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

export type PolicyDiffOp = '=' | '+' | '-';
export interface PolicyDiffRun { op: PolicyDiffOp; text: string }
/** One clause holding a change: its marker (`(2)`, or `2` for a line numbered `2.`), or null for the opening or a line of a policy without markers. */
export interface PolicyDiffClause { label: string | null; runs: PolicyDiffRun[] }
export type PolicyDiff =
  | { state: 'first' }
  | { state: 'unchanged' }
  | { state: 'changed'; summary: string; clauses: PolicyDiffClause[] };

export const LCS_CELL_LIMIT = 1_000_000;
export const CONTEXT_TOKENS = 12;
export const HEADING_WORDS = 6;
const BULLETS = ['-', '*', '•'];
const GAP = '… ';

const isBlank = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
const MARKER = /^\(\d+\)$/;
const DIGITS = /^\d+$/;
const PEEL = ',;:.!?)';

interface Token { text: string; key: string; lineStart: boolean }
interface Step { op: PolicyDiffOp; token: Token }

/** A kept token as shown: the proposed word with its blanks, or the previous blanks if it has none. */
function kept(previous: Token, proposed: Token): Token {
  const lineStart = previous.lineStart || proposed.lineStart;
  return proposed.text.length > proposed.key.length
    ? { ...proposed, lineStart }
    : { text: previous.text, key: proposed.key, lineStart };
}

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = text.length;
  if (i < n && isBlank(text.charCodeAt(i))) {
    while (i < n && isBlank(text.charCodeAt(i))) i += 1;
    out.push({ text: text.slice(0, i), key: '', lineStart: false });
  }
  let blanksFrom = -1; // where the blanks before this word begin; -1 before the first word
  while (i < n) {
    const start = i;
    const lineStart = blanksFrom < 0 || /[\r\n]/.test(text.slice(blanksFrom, start));
    while (i < n && !isBlank(text.charCodeAt(i))) i += 1;
    const wordEnd = i;
    while (i < n && isBlank(text.charCodeAt(i))) i += 1;
    let core = wordEnd;
    while (core - start > 1 && PEEL.includes(text[core - 1]) && !MARKER.test(text.slice(start, core))) core -= 1;
    const pieces = [text.slice(start, core), ...text.slice(core, wordEnd)];
    pieces.forEach((piece, k) => {
      out.push({
        text: k === pieces.length - 1 ? text.slice(wordEnd - piece.length, i) : piece,
        key: piece,
        lineStart: lineStart && k === 0,
      });
    });
    blanksFrom = wordEnd;
  }
  return out;
}

/** The per-token edit script: '=' carries `kept(...)`, '-' the previous token, '+' the proposed one. */
function script(a: Token[], b: Token[]): Step[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head].key === b[head].key) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head
    && a[a.length - 1 - tail].key === b[b.length - 1 - tail].key) tail += 1;
  const out: Step[] = [];
  for (let k = 0; k < head; k += 1) out.push({ op: '=', token: kept(a[k], b[k]) });
  const A = a.slice(head, a.length - tail);
  const B = b.slice(head, b.length - tail);
  const n = A.length, m = B.length;
  if (n * m > LCS_CELL_LIMIT) {
    for (const t of A) out.push({ op: '-', token: t });
    for (const t of B) out.push({ op: '+', token: t });
  } else {
    // lcs[i][j]: the longest common run of A[i..] and B[j..].
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        lcs[i * w + j] = A[i].key === B[j].key
          ? lcs[(i + 1) * w + j + 1] + 1
          : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i].key === B[j].key) { out.push({ op: '=', token: kept(A[i], B[j]) }); i += 1; j += 1; }
      else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) { out.push({ op: '-', token: A[i] }); i += 1; }
      else { out.push({ op: '+', token: B[j] }); j += 1; }
    }
    while (i < n) { out.push({ op: '-', token: A[i] }); i += 1; }
    while (j < m) { out.push({ op: '+', token: B[j] }); j += 1; }
  }
  for (let k = 0; k < tail; k += 1) {
    out.push({ op: '=', token: kept(a[a.length - tail + k], b[b.length - tail + k]) });
  }
  return out;
}

/** An unmarked line's heading: the words before a `:` near its start, or null. */
function headingOf(words: string[]): string | null {
  const rest = BULLETS.includes(words[0]) ? words.slice(1) : words;
  const colon = rest.slice(0, HEADING_WORDS + 1).indexOf(':');
  return colon >= 1 ? rest.slice(0, colon).join(' ') : null;
}

/** `a`, `a and b`, `a, b and c`. */
const listed = (parts: string[], t: TranslateFn): string =>
  parts.length === 1 ? parts[0] : t('projects.landingDiffAnd', {
    first: parts.slice(0, -1).join(t('projects.landingDiffComma')), last: parts[parts.length - 1],
  });

/** Where an unmarked policy's changes are: each changed line's heading, or its number. */
type Place = { heading: string } | { line: number };

function summaryOf(hunks: PolicyDiffOp[][], labels: (string | null)[], hasMarkers: boolean, places: Place[], t: TranslateFn): string {
  const comma = t('projects.landingDiffComma');
  let what: string;
  if (hunks.length === 1) {
    const ops = hunks[0];
    what = t(ops.includes('+') && ops.includes('-') ? 'projects.landingDiffReplacement'
      : ops.includes('+') ? 'projects.landingDiffInsertion' : 'projects.landingDiffRemoval');
  } else {
    what = t('projects.landingDiffChanges', { count: String(hunks.length) });
  }
  if (!hasMarkers) {
    if (places.length === 0) return what;
    const headings = [...new Set(places.flatMap((place) => ('heading' in place ? [t('projects.landingDiffHeading', { heading: place.heading })] : [])))];
    const lines = [...new Set(places.flatMap((place) => ('line' in place ? [place.line] : [])))];
    const parts = lines.length > 0 ? [...headings, t(lines.length === 1 ? 'projects.landingDiffLine' : 'projects.landingDiffLines', { list: lines.join(comma) })] : headings;
    return t('projects.landingDiffIn', { what, where: listed(parts, t) });
  }
  const parts: string[] = [];
  if (labels.includes(null)) parts.push(t('projects.landingDiffOpening'));
  const numbered = labels.filter((label): label is string => label !== null);
  if (numbered.length > 0) parts.push(t(numbered.length === 1 ? 'projects.landingDiffClause' : 'projects.landingDiffClauses', { list: numbered.join(comma) }));
  return t('projects.landingDiffIn', { what, where: listed(parts, t) });
}

/** A clause's steps with each long stretch of kept tokens cut down to the context beside its changes. */
function shorten(steps: Step[], lead: number): Step[] {
  const out = steps.slice(0, lead);
  const gap = (): void => {
    const before = out[out.length - 1]?.token.text ?? '';
    const text = before === '' || isBlank(before.charCodeAt(before.length - 1)) ? GAP : ` ${GAP}`;
    out.push({ op: '=', token: { text, key: GAP, lineStart: false } });
  };
  let k = lead;
  while (k < steps.length) {
    if (steps[k].op !== '=') { out.push(steps[k]); k += 1; continue; }
    let end = k;
    while (end < steps.length && steps[end].op === '=') end += 1;
    const stretch = steps.slice(k, end);
    const head = k === lead ? 0 : CONTEXT_TOKENS;
    const tail = end === steps.length ? 0 : CONTEXT_TOKENS;
    if (stretch.length - head - tail >= CONTEXT_TOKENS) {
      out.push(...stretch.slice(0, head));
      gap();
      out.push(...stretch.slice(stretch.length - tail));
    } else {
      out.push(...stretch);
    }
    k = end;
  }
  return out;
}

export function landingPolicyDiff(previous: string, proposed: string, t: TranslateFn = englishT): PolicyDiff {
  if (/^[ \t\r\n]*$/.test(previous)) return { state: 'first' };
  const steps = script(tokenize(previous), tokenize(proposed));

  // Clauses, cut at markers from either side; with none, at every line.
  const markerAt = (k: number): number => {
    const token = steps[k].token;
    if (MARKER.test(token.key)) return 1;
    const next = steps[k + 1]?.token.key;
    return token.lineStart && DIGITS.test(token.key) && (next === '.' || next === ')') ? 2 : 0;
  };
  const hasMarkers = steps.some((_, k) => markerAt(k) > 0);
  const clauses: { label: string | null; lead: number; steps: Step[] }[] = [{ label: null, lead: 0, steps: [] }];
  steps.forEach((step, k) => {
    const lead = hasMarkers ? markerAt(k) : 0;
    if (lead > 0) clauses.push({ label: step.token.key, lead, steps: [] });
    else if (!hasMarkers && step.token.lineStart && clauses[clauses.length - 1].steps.length > 0) {
      clauses.push({ label: null, lead: 0, steps: [] });
    }
    clauses[clauses.length - 1].steps.push(step);
  });

  // Hunks: maximal runs of non-'=' steps.
  const hunks: PolicyDiffOp[][] = [];
  let open = false;
  for (const step of steps) {
    if (step.op === '=') { open = false; continue; }
    if (!open) { hunks.push([]); open = true; }
    hunks[hunks.length - 1].push(step.op);
  }
  if (hunks.length === 0) return { state: 'unchanged' };

  const changed = clauses.filter((clause) => clause.steps.some((step) => step.op !== '='));
  let places: Place[] = [];
  if (!hasMarkers) {
    let line = 0;
    const lineOf = new Map<(typeof clauses)[number], number>();
    for (const clause of clauses) {
      if (clause.steps.some((step) => step.token.key !== '')) line += 1;
      lineOf.set(clause, line);
    }
    if (line > 1) {
      places = changed.map((clause) => {
        const heading = headingOf(clause.steps.filter((s) => s.op !== '-' && s.token.key !== '').map((s) => s.token.key));
        return heading === null ? { line: lineOf.get(clause)! } : { heading };
      });
    }
  }
  const shown: PolicyDiffClause[] = changed.map((clause) => {
    const runs: PolicyDiffRun[] = [];
    for (const step of shorten(clause.steps, clause.lead)) {
      const last = runs[runs.length - 1];
      if (last && last.op === step.op) last.text += step.token.text;
      else runs.push({ op: step.op, text: step.token.text });
    }
    // A removal read straight into its replacement needs a blank between them.
    runs.forEach((run, k) => {
      if (run.op === '-' && runs[k + 1]?.op === '+' && !isBlank(run.text.charCodeAt(run.text.length - 1))) run.text += ' ';
    });
    const last = runs[runs.length - 1];
    last.text = last.text.replace(/[ \t\r\n]+$/, '');
    if (last.text === '') runs.pop();
    return { label: clause.label, runs };
  });
  return {
    state: 'changed',
    summary: summaryOf(hunks, changed.map((clause) => clause.label), hasMarkers, places, t),
    clauses: shown,
  };
}
