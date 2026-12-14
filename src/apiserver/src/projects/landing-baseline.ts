import type { BaselineOutcome } from '@orbit/shared';
import { MAX_CHECK_OUTPUT_TAIL } from './project-integration-job';

/**
 * Is a failed landing step's red already on the base? (docs/landing-agent-first-design.md §3.1, choice 3A.)
 *
 * The runner ran the failed command a second time in the baseline view (the base's files under the candidate HEAD,
 * `landingStepBaseline` in src/runner-go/integrate_candidate.go) and reported both runs. This compares them by their
 * *problem lines*: the lines that name a repository path or carry a known failure marker, normalized so that what
 * differs between two runs of the same failure (durations, timestamps, temp paths, hashes, line and column numbers)
 * does not count.
 *
 *   - `SAME`: both runs failed, and the candidate's problem lines are a sub-multiset of the base's: every problem
 *     occurs on the candidate no more often than on the base, and the candidate has at least one. With no problem
 *     line on either side, the two normalized outputs must be equal instead.
 *   - `BASE_PASSED`: the base run exited as the step expects, so the red is new.
 *   - `DIFFERENT`: anything else, which includes a candidate that adds a problem line.
 *   - `NOT_COMPARABLE`: no baseline run to compare: a runner from before the baseline view, a view that could not be
 *     built, a run killed by the machine (exit 137), or tails too cut to read every problem line from.
 *
 * src/runner-go/testdata/landing-baseline-cases.json holds both runs of two real runner jobs and the outcome each must
 * come to, so the runner and this rule are checked against the same pair.
 */

/** The heading the runner puts above the failure lines it found in the whole output (`integrationFailureHeading`). */
const RUNNER_FAILURE_HEADING = 'Failure lines from the whole output:';
const RUNNER_FAILURE_OMITTED = /^More failure lines omitted: \d+$/;

/** A tail this close to the cap was cut by the runner: its front, and any problem line there, is gone. */
const CUT_TAIL_BYTES = MAX_CHECK_OUTPUT_TAIL - 512;

/** `baseline_summary` holds at most this many bytes (migration 2304's CHECK). */
export const BASELINE_SUMMARY_MAX_BYTES = 2_048;
/** `failure_fingerprint.problemLines` keeps at most this many lines. */
export const FAILURE_FINGERPRINT_MAX_LINES = 64;

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * A known failure marker, at the start of the (indented) line as the test runners print it: Go's `--- FAIL:`,
 * `FAIL<TAB>pkg`, `panic:` and `fatal error:`, vitest/jest `FAIL  file` and `× test`, node:test `✖`, TAP `not ok`;
 * or TypeScript's `error TS1234` anywhere on the line.
 */
const FAILURE_MARKER = /^(?:--- FAIL: |FAIL\s+\S|panic: |fatal error: |not ok\b|[×✖✗] )|\berror TS\d+\b/;

/** A line a passing test or file prints, which names a path without being a problem. */
const PASS_MARKER = /^(?:--- PASS: |=== (?:RUN|PAUSE|CONT) |ok\s|PASS\b|[✓✔√] |# (?:pass|tests|suites)\b)/;

/** A file path: at least one directory and an extension. */
const DIR_PATH = String.raw`(?:\.{1,2}\/|\/)?[\w@+.-]+(?:\/[\w@+.-]+)+\.[A-Za-z]\w{0,9}`;
/** A file path with no directory: only counted where a location follows it or it is the whole line. */
const ANY_PATH = String.raw`(?:\.{1,2}\/|\/)?[\w@+.-]+(?:\/[\w@+.-]+)*\.[A-Za-z]\w{0,9}`;
const PATH_LINE = new RegExp(String.raw`^${ANY_PATH}:?$`);
const PATH_AT_LOCATION = new RegExp(String.raw`(?:^|[\s('"\[])${ANY_PATH}(?::\d+|\(\d+)`);
const PATH_TOKEN = new RegExp(String.raw`(?:^|[\s('"\[])${DIR_PATH}(?=$|[\s:),'"\]])`);

/** One run of a step's command, as the runner reported it. */
export interface StepRun {
  exitCode: number | null;
  outputTail: string;
}

export interface BaselineComparison {
  outcome: BaselineOutcome;
  /** The base commit the baseline ran on, as the runner named it; null when no baseline came back. */
  baseSha: string | null;
  baseExitCode: number | null;
  /** The candidate's normalized problem lines, in the order it printed them. */
  problemLines: string[];
  /** The problem lines both runs share (as a multiset), in the candidate's order. */
  sharedLines: string[];
  /** Why the runs could not be compared, with NOT_COMPARABLE. */
  reason: string | null;
}

/** Strip what differs between two runs of the same failure, so the same problem reads the same. */
export function normalizeProblemLine(line: string): string {
  return line
    .replace(ANSI, '')
    .replace(/(?:\/private)?\/(?:tmp|var\/folders\/[^\s/]+\/[^\s/]+\/T)\/[^\s/:]+/g, '<tmp>')
    .replace(/\/[^\s:]*\/\.orbit\/(?:worktrees|integration[^\s/]*)\/[^\s/]+\//g, '')
    .replace(/\bgo-build\d+\b/g, 'go-build<n>')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<time>')
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '<time>')
    // vitest's per-file count line: a candidate that adds a passing test changes it, and a failing one adds its own
    // `×` and `FAIL` lines anyway.
    .replace(/\(\d+ tests?(?: \| \d+ \w+)*\)/g, '(<counts>)')
    .replace(/\b0x[0-9a-fA-F]+\b/g, '<addr>')
    .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g, '<sha>')
    .replace(/\b(?:\d+h)?(?:\d+m)?\d+(?:\.\d+)?(?:ns|µs|us|ms|s)\b|\b\d+(?:\.\d+)?\s(?:ms|seconds?|secs?)\b/g, '<dur>')
    .replace(/:\d+(?::\d+)?/g, ':<n>')
    .replace(/\((\d+)(?:,\s*\d+)?\)/g, '(<n>)')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether a line (ANSI already stripped) is a problem line. */
export function isProblemLine(line: string): boolean {
  const text = line.trim();
  if (!text || PASS_MARKER.test(text)) return false;
  if (FAILURE_MARKER.test(text)) return true;
  if (text.includes('://')) return false;
  return PATH_LINE.test(text) || PATH_AT_LOCATION.test(text) || PATH_TOKEN.test(text);
}

function problemLinesIn(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.replace(ANSI, '');
    if (RUNNER_FAILURE_OMITTED.test(line.trim())) continue;
    if (isProblemLine(line)) out.push(normalizeProblemLine(line));
  }
  return out;
}

interface TailReading {
  lines: string[];
  /** Every problem line of the whole output is in `lines`. */
  complete: boolean;
}

/**
 * The problem lines of one run's tail. The runner ends a failed check's tail with the failure lines it found in the
 * whole output, under a heading; a line in both parts was printed once, so each counts as often as the larger part
 * has it. A cut tail has lost its front, and with it any path line there, so only its failure section counts, and
 * only when that section is whole.
 */
export function readProblemLines(outputTail: string): TailReading {
  const at = outputTail.lastIndexOf(RUNNER_FAILURE_HEADING);
  const hasSection = at >= 0 && (at === 0 || outputTail[at - 1] === '\n');
  const body = hasSection ? outputTail.slice(0, at) : outputTail;
  const section = hasSection ? outputTail.slice(at + RUNNER_FAILURE_HEADING.length) : '';
  const fromSection = problemLinesIn(section);
  const sectionWhole = hasSection && !/\nMore failure lines omitted: \d+/.test(section);
  if (Buffer.byteLength(outputTail, 'utf8') >= CUT_TAIL_BYTES) {
    return { lines: fromSection, complete: sectionWhole && fromSection.length > 0 };
  }
  const fromBody = problemLinesIn(body);
  const counts = countOf(fromBody);
  const lines = [...fromBody];
  for (const [line, n] of countOf(fromSection)) {
    for (let extra = n - (counts.get(line) ?? 0); extra > 0; extra--) lines.push(line);
  }
  return { lines, complete: !hasSection || sectionWhole };
}

function countOf(lines: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

function normalizedOutput(outputTail: string): string {
  return outputTail
    .split(/\r\n|\r|\n/)
    .map(normalizeProblemLine)
    .filter(Boolean)
    .join('\n');
}

/** What the runner reported for the baseline run, read without trusting its shape. */
function baselineRunOf(raw: unknown): { baseSha: string | null; run: StepRun | null; error: string | null } {
  if (!raw || typeof raw !== 'object') return { baseSha: null, run: null, error: 'no baseline run was reported' };
  const b = raw as { baseSha?: unknown; exitCode?: unknown; outputTail?: unknown; error?: unknown };
  const baseSha = typeof b.baseSha === 'string' && b.baseSha ? b.baseSha : null;
  if (typeof b.error === 'string' && b.error) return { baseSha, run: null, error: b.error };
  if (typeof b.exitCode !== 'number') return { baseSha, run: null, error: 'the baseline run has no exit code' };
  return { baseSha, run: { exitCode: b.exitCode, outputTail: typeof b.outputTail === 'string' ? b.outputTail : '' }, error: null };
}

/** Compare a failed step's run with its baseline run (§3.1). `baseline` is the runner's `checks[0].baseline`. */
export function compareWithBaseline(input: {
  expectedExitCode: number;
  candidate: StepRun;
  baseline: unknown;
}): BaselineComparison {
  const { baseSha, run: base, error } = baselineRunOf(input.baseline);
  const candidate = readProblemLines(input.candidate.outputTail);
  const result = (outcome: BaselineOutcome, sharedLines: string[] = [], reason: string | null = null): BaselineComparison => ({
    outcome,
    baseSha,
    baseExitCode: base?.exitCode ?? null,
    problemLines: candidate.lines,
    sharedLines,
    reason,
  });
  if (!base) return result('NOT_COMPARABLE', [], error);
  if (input.candidate.exitCode === null) return result('NOT_COMPARABLE', [], 'the candidate run has no exit code');
  if (input.candidate.exitCode === 137 || base.exitCode === 137) {
    return result('NOT_COMPARABLE', [], 'a run was killed by the machine (exit 137)');
  }
  if (base.exitCode === input.expectedExitCode) return result('BASE_PASSED');

  const baseLines = readProblemLines(base.outputTail);
  if (!candidate.complete || !baseLines.complete) {
    return result('NOT_COMPARABLE', [], 'an output was cut before every problem line could be read');
  }
  if (candidate.lines.length === 0) {
    if (baseLines.lines.length > 0) return result('DIFFERENT');
    return normalizedOutput(input.candidate.outputTail) === normalizedOutput(base.outputTail)
      ? result('SAME')
      : result('DIFFERENT');
  }
  const left = countOf(baseLines.lines);
  const shared: string[] = [];
  let added = false;
  for (const line of candidate.lines) {
    const n = left.get(line) ?? 0;
    if (n > 0) {
      left.set(line, n - 1);
      shared.push(line);
    } else {
      added = true;
    }
  }
  return result(added ? 'DIFFERENT' : 'SAME', shared);
}

/** The shared problem lines as `baseline_summary` holds them: at most `BASELINE_SUMMARY_MAX_BYTES` bytes. */
export function baselineSummaryOf(lines: readonly string[]): string | null {
  let out = '';
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (Buffer.byteLength(next, 'utf8') > BASELINE_SUMMARY_MAX_BYTES) break;
    out = next;
  }
  return out || null;
}

/** The sentence a compared step's summary opens with, which the reviewer and the card read. */
export function baselineSentence(c: BaselineComparison, hardGuardrail: boolean): string {
  const base = c.baseSha ? `the base (${c.baseSha.slice(0, 7)})` : 'the base';
  const lines = c.sharedLines.length === 0
    ? ''
    : `: ${c.sharedLines[0]}${c.sharedLines.length > 1 ? ` (+${c.sharedLines.length - 1} more)` : ''}`;
  switch (c.outcome) {
    case 'SAME':
      return hardGuardrail
        ? `Baseline SAME: this hard guardrail fails the same way on ${base}${lines}. It stays FAILED with `
          + 'baselineFailure: the base must be fixed first.'
        : `Baseline SAME: fails the same way on ${base}${lines} · not caused by this change (PREEXISTING).`;
    case 'BASE_PASSED':
      return `Baseline BASE_PASSED: the same command passes on ${base}, so this failure is new.`;
    case 'DIFFERENT':
      return `Baseline DIFFERENT: fails on ${base} too, but not the same way, so it counts against this change.`;
    case 'NOT_COMPARABLE':
      return `Baseline NOT_COMPARABLE: ${c.reason ?? 'no baseline run to compare'}.`;
  }
}

/**
 * The status a finished SHELL step settles at. `SAME` makes a failed step PREEXISTING, which does not count against
 * the candidate and does not skip later steps. Choice 2A: a hard guardrail is never PREEXISTING; failing the same way
 * on the base it stays FAILED, and its receipt carries baselineFailure so the base is fixed first.
 */
export function settledShellStepStatus<S extends string>(
  ranStatus: S,
  comparison: BaselineComparison | null,
  fromHardGuardrail: boolean,
): S | 'PREEXISTING' {
  return ranStatus === 'FAILED' && comparison?.outcome === 'SAME' && !fromHardGuardrail ? 'PREEXISTING' : ranStatus;
}
