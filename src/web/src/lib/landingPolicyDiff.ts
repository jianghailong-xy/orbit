/**
 * What a `LANDING_POLICY_CHANGE` proposal changes, word by word (docs/mocks/landing-policy-diff).
 *
 * One rule on three clients: OrbitKit's `LandingPolicyDiff` and Android's `LandingPolicyDiff` implement
 * the same steps, and `src/shared/src/landing-policy-diff.fixture.json` is the set of cases all three
 * are proved against. Change a step here only together with the other two and the fixture.
 *
 * 1. Each text becomes tokens: a word (a run of anything but space, tab, CR or LF) with the blanks after
 *    it; blanks before the first word are a token of their own. Each of `, ; : . ! ? )` ending a word is
 *    peeled off as a token of its own (the blanks go with the last piece), keeping at least one
 *    character and leaving a clause marker like `(2)` whole. Tokens compare by their text without the
 *    blanks, so re-wrapping a policy changes nothing.
 * 2. The common head and tail are skipped; the middle is compared by longest common subsequence, or, if
 *    its two lengths multiply past `LCS_CELL_LIMIT`, counted as removed whole and inserted whole.
 * 3. A previous text of blanks only is no policy: there is nothing to compare.
 * 4. The token stream is cut into clauses at a token whose word is a marker like `(2)`; the text
 *    before the first marker is the opening. Only clauses holding a change are shown.
 */

export type PolicyDiffOp = '=' | '+' | '-';
export interface PolicyDiffRun { op: PolicyDiffOp; text: string }
/** One clause holding a change: its marker (`(2)`), or null for the text before the first marker. */
export interface PolicyDiffClause { label: string | null; runs: PolicyDiffRun[] }
export type PolicyDiff =
  | { state: 'first' }
  | { state: 'unchanged' }
  | { state: 'changed'; summary: string; clauses: PolicyDiffClause[] };

export const LCS_CELL_LIMIT = 1_000_000;

const isBlank = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
const MARKER = /^\(\d+\)$/;
const PEEL = ',;:.!?)';

interface Token { text: string; key: string }
interface Step { op: PolicyDiffOp; token: Token }

/** A kept token as shown: the proposed word with its blanks, or the previous blanks if it has none. */
function kept(previous: Token, proposed: Token): Token {
  return proposed.text.length > proposed.key.length ? proposed : { text: previous.text, key: proposed.key };
}

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = text.length;
  if (i < n && isBlank(text.charCodeAt(i))) {
    while (i < n && isBlank(text.charCodeAt(i))) i += 1;
    out.push({ text: text.slice(0, i), key: '' });
  }
  while (i < n) {
    const start = i;
    while (i < n && !isBlank(text.charCodeAt(i))) i += 1;
    const wordEnd = i;
    while (i < n && isBlank(text.charCodeAt(i))) i += 1;
    let core = wordEnd;
    while (core - start > 1 && PEEL.includes(text[core - 1]) && !MARKER.test(text.slice(start, core))) core -= 1;
    const pieces = [text.slice(start, core), ...text.slice(core, wordEnd)];
    pieces.forEach((piece, k) => {
      out.push({ text: k === pieces.length - 1 ? text.slice(wordEnd - piece.length, i) : piece, key: piece });
    });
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

function summaryOf(hunks: PolicyDiffOp[][], labels: (string | null)[], hasMarkers: boolean): string {
  let what: string;
  if (hunks.length === 1) {
    const ops = hunks[0];
    what = ops.includes('+') && ops.includes('-') ? '1 replacement' : ops.includes('+') ? '1 insertion' : '1 removal';
  } else {
    what = `${hunks.length} changes`;
  }
  if (!hasMarkers) return what;
  const parts: string[] = [];
  if (labels.includes(null)) parts.push('the opening');
  const numbered = labels.filter((label): label is string => label !== null);
  if (numbered.length > 0) parts.push(`${numbered.length === 1 ? 'clause' : 'clauses'} ${numbered.join(', ')}`);
  return `${what} in ${parts.join(' and ')}`;
}

export function landingPolicyDiff(previous: string, proposed: string): PolicyDiff {
  if (/^[ \t\r\n]*$/.test(previous)) return { state: 'first' };
  const steps = script(tokenize(previous), tokenize(proposed));

  // Clauses, cut at markers from either side.
  const clauses: { label: string | null; steps: Step[] }[] = [{ label: null, steps: [] }];
  let hasMarkers = false;
  for (const step of steps) {
    if (MARKER.test(step.token.key)) {
      hasMarkers = true;
      clauses.push({ label: step.token.key, steps: [] });
    }
    clauses[clauses.length - 1].steps.push(step);
  }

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
  const shown: PolicyDiffClause[] = changed.map((clause) => {
    const runs: PolicyDiffRun[] = [];
    for (const step of clause.steps) {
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
    summary: summaryOf(hunks, changed.map((clause) => clause.label), hasMarkers),
    clauses: shown,
  };
}
