import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { assertStepsAllowPassVerdict } from './policy-gate';
import { MAX_CHECK_OUTPUT_TAIL } from './project-integration-job';
import {
  baselineSentence,
  baselineSummaryOf,
  BASELINE_SUMMARY_MAX_BYTES,
  compareWithBaseline,
  normalizeProblemLine,
  readProblemLines,
  settledShellStepStatus,
  type StepRun,
} from './landing-baseline';

/**
 * The baseline comparison of a failed landing step (docs/landing-agent-first-design.md §3.1, choice 3A: problem lines,
 * a sub-multiset, with an exact-output fallback), over real FAILED step outputs.
 *
 * The outputs below were recorded on 2026-12-13 from the tools a landing plan's SHELL steps run (go test, go vet, tsc,
 * node --test, vitest), each against a small failing project, and the two 4fa1906-shaped runner jobs are read from the
 * runner's own fixture. A recorded output is compared with itself (the base fails the same way), with a rerun that
 * differs only in noise, with a base that has more problems, with a candidate that adds one, and with a base that passes.
 */

// ── recorded outputs ────────────────────────────────────────────────────────────────────────────────────────────────
const GO_TEST = "--- FAIL: TestAdds (0.00s)\n    a_test.go:5: 1+1 = 2, want 3\nFAIL\nFAIL\texample.com/rec\t0.001s\nFAIL\n";
const GO_VET = "# example.com/rec\n# [example.com/rec]\nvet: ./b.go:3:13: undefined: y\n";
const TSC = "src/a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/a.ts(2,14): error TS2322: Type 'number' is not assignable to type 'string'.\n";
const NODE_TEST = "✖ adds (0.745318ms)\n✔ passes (0.116351ms)\nℹ tests 2\nℹ suites 0\nℹ pass 1\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 45.063182\n\n✖ failing tests:\n\ntest at nt/a.test.js:2:1\n✖ adds (0.745318ms)\n  AssertionError [ERR_ASSERTION]: 2 == 3\n      at TestContext.<anonymous> (/tmp/rec/nt/a.test.js:2:26)\n      at Test.runInAsyncScope (node:async_hooks:226:14)\n      at Test.run (node:internal/test_runner/test:1402:25)\n      at Test.start (node:internal/test_runner/test:1262:17)\n      at startSubtestAfterBootstrap (node:internal/test_runner/harness:387:17) {\n    generatedMessage: true,\n    code: 'ERR_ASSERTION',\n    actual: 2,\n    expected: 3,\n    operator: '==',\n    diff: 'simple'\n  }\n";
const VITEST = "\n RUN  v5.1.2 /tmp/rec/vt\n\n ❯ src/a.test.ts (2 tests | 1 failed) 5ms\n   × adds 4ms\n\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  src/a.test.ts > adds\nAssertionError: expected 2 to be 3 // Object.is equality\n\n- Expected\n+ Received\n\n- 3\n+ 2\n\n ❯ src/a.test.ts:2:36\n      1| import { test, expect } from 'vitest';\n      2| test('adds', () => { expect(1 + 1).toBe(3); });\n       |                                    ^\n      3| test('passes', () => {});\n      4|\n\n⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯\n\n\n Test Files  1 failed (1)\n      Tests  1 failed | 1 passed (2)\n   Start at  22:42:34\n   Duration  106ms (transform 59%, import 20%, tests 14%, worker 7%)\n\n";
const GOFMT = 'src/runner-go/operation_catalog.go\n';

/** The section the runner ends a failed check's tail with (`addFailureLines` in src/runner-go/integrate.go). */
function withRunnerSection(output: string, failureLines: string[]): string {
  return failureLines.length === 0 ? output : `${output}\nFailure lines from the whole output:\n${failureLines.join('\n')}`;
}

const RECORDED: Array<{ name: string; exitCode: number; outputTail: string; problem: string; noise: (s: string) => string; added: string }> = [
  {
    name: 'gofmt -l over the changed Go files (4fa1906)',
    exitCode: 1,
    outputTail: GOFMT,
    problem: 'src/runner-go/operation_catalog.go',
    noise: (s) => s,
    added: 'src/runner-go/clean.go',
  },
  {
    name: 'go test with a failing test',
    exitCode: 1,
    outputTail: withRunnerSection(GO_TEST, ['--- FAIL: TestAdds (0.00s)', 'FAIL\texample.com/rec\t0.001s']),
    problem: '--- FAIL: TestAdds (<dur>)',
    noise: (s) => s.replaceAll('(0.00s)', '(0.13s)').replaceAll('0.001s', '1.204s'),
    added: '--- FAIL: TestNewlyBroken (0.00s)',
  },
  {
    name: 'go vet with a compile error',
    exitCode: 1,
    outputTail: GO_VET,
    problem: 'vet: ./b.go:<n>: undefined: y',
    noise: (s) => s.replace('b.go:3:13', 'b.go:9:2'),
    added: 'vet: ./c.go:4:2: undefined: z',
  },
  {
    name: 'tsc --noEmit with type errors',
    exitCode: 2,
    outputTail: TSC,
    problem: "src/a.ts(<n>): error TS2322: Type 'string' is not assignable to type 'number'.",
    noise: (s) => s.replace('src/a.ts(1,14)', 'src/a.ts(7,3)'),
    added: "src/new.ts(1,7): error TS2304: Cannot find name 'missing'.",
  },
  {
    name: 'node --test with a failing test',
    exitCode: 1,
    outputTail: withRunnerSection(NODE_TEST, ['✖ adds (0.745318ms)', '✖ adds (0.745318ms)']),
    problem: '✖ adds (<dur>)',
    noise: (s) => s.replaceAll('0.745318ms', '1.9ms').replaceAll('/tmp/rec/', '/tmp/other-run/'),
    added: '✖ newly broken (0.2ms)',
  },
  {
    name: 'vitest with a failing test',
    exitCode: 1,
    outputTail: withRunnerSection(VITEST, ['   × adds 4ms']),
    problem: 'FAIL src/a.test.ts > adds',
    noise: (s) => s.replace('Start at  22:42:34', 'Start at  09:01:02').replace('Duration  106ms', 'Duration  2.31s')
      .replace('× adds 4ms', '× adds 17ms').replace('1 failed) 5ms', '1 failed) 19ms'),
    added: ' FAIL  src/b.test.ts > newly broken',
  },
];

function compare(candidate: StepRun, baseline: unknown, expectedExitCode = 0) {
  return compareWithBaseline({ expectedExitCode, candidate, baseline });
}

const BASE_SHA = '30a0a6c4580000000000000000000000000000aa';

test('the runner\'s 4fa1906-shaped jobs classify as the runner\'s fixture says (src/runner-go/testdata/landing-baseline-cases.json)', () => {
  const fixture = JSON.parse(readFileSync(
    path.resolve(__dirname, '../../../runner-go/testdata/landing-baseline-cases.json'),
    'utf8',
  )) as { cases: Array<{ name: string; expect: string; candidate: StepRun; baseline: StepRun }> };
  assert.deepEqual(fixture.cases.map((c) => c.expect), ['SAME', 'DIFFERENT']);
  for (const c of fixture.cases) {
    const got = compare(c.candidate, { baseSha: BASE_SHA, ...c.baseline });
    assert.equal(got.outcome, c.expect, c.name);
  }
  const same = compare(fixture.cases[0].candidate, { baseSha: BASE_SHA, ...fixture.cases[0].baseline });
  assert.deepEqual(same.sharedLines, ['src/runner-go/operation_catalog.go']);
  assert.equal(
    baselineSentence(same, false),
    'Baseline SAME: fails the same way on the base (30a0a6c): src/runner-go/operation_catalog.go · not caused by this change (PREEXISTING).',
  );
});

for (const r of RECORDED) {
  test(`recorded FAILED output, ${r.name}: its problem lines`, () => {
    const { lines, complete } = readProblemLines(r.outputTail);
    assert.ok(complete);
    assert.ok(lines.includes(r.problem), `${JSON.stringify(lines)} must include ${JSON.stringify(r.problem)}`);
  });

  test(`recorded FAILED output, ${r.name}: the same failure on the base is SAME`, () => {
    const candidate = { exitCode: r.exitCode, outputTail: r.outputTail };
    assert.equal(compare(candidate, { baseSha: BASE_SHA, exitCode: r.exitCode, outputTail: r.outputTail }).outcome, 'SAME');
    // A rerun differs in durations, timestamps, temp paths and line numbers, and is still the same failure.
    const rerun = r.noise(r.outputTail);
    assert.equal(compare(candidate, { baseSha: BASE_SHA, exitCode: r.exitCode, outputTail: rerun }).outcome, 'SAME');
    // The base failing in more ways than the candidate is still SAME: the candidate brought nothing new.
    const worseBase = `${r.added}\n${r.outputTail}`;
    assert.equal(compare(candidate, { baseSha: BASE_SHA, exitCode: r.exitCode, outputTail: worseBase }).outcome, 'SAME');
  });

  test(`recorded FAILED output, ${r.name}: a candidate that adds a problem line is DIFFERENT`, () => {
    const candidate = { exitCode: r.exitCode, outputTail: `${r.added}\n${r.outputTail}` };
    const got = compare(candidate, { baseSha: BASE_SHA, exitCode: r.exitCode, outputTail: r.outputTail });
    assert.equal(got.outcome, 'DIFFERENT');
    assert.equal(settledShellStepStatus('FAILED', got, false), 'FAILED');
  });

  test(`recorded FAILED output, ${r.name}: a base that passes is BASE_PASSED, and no baseline is NOT_COMPARABLE`, () => {
    const candidate = { exitCode: r.exitCode, outputTail: r.outputTail };
    assert.equal(compare(candidate, { baseSha: BASE_SHA, exitCode: 0, outputTail: 'ok\n' }).outcome, 'BASE_PASSED');
    assert.equal(compare(candidate, undefined).outcome, 'NOT_COMPARABLE', 'an old runner reports no baseline');
    assert.equal(compare(candidate, null).outcome, 'NOT_COMPARABLE');
    const unbuilt = compare(candidate, { baseSha: BASE_SHA, error: 'base commit is not in this runner\'s repository' });
    assert.equal(unbuilt.outcome, 'NOT_COMPARABLE');
    assert.equal(settledShellStepStatus('FAILED', unbuilt, false), 'FAILED');
  });
}

test('a candidate that adds passing tests beside a failure already on the base is SAME (why 3A, not whole-output 3B)', () => {
  const base = { exitCode: 1, outputTail: NODE_TEST };
  const candidate = {
    exitCode: 1,
    outputTail: NODE_TEST.replace('✔ passes (0.116351ms)', '✔ passes (0.116351ms)\n✔ my new test (0.2ms)\n✔ another new test (0.3ms)')
      .replace('ℹ tests 2', 'ℹ tests 4').replace('ℹ pass 1', 'ℹ pass 3'),
  };
  assert.equal(compare(candidate, { baseSha: BASE_SHA, ...base }).outcome, 'SAME');
  const vitestMore = VITEST.replace('(2 tests | 1 failed)', '(5 tests | 1 failed)').replace('Tests  1 failed | 1 passed (2)', 'Tests  1 failed | 4 passed (5)');
  assert.equal(compare({ exitCode: 1, outputTail: vitestMore }, { baseSha: BASE_SHA, exitCode: 1, outputTail: VITEST }).outcome, 'SAME');
});

test('a problem printed more often on the candidate than on the base is DIFFERENT (a sub-multiset, not a subset)', () => {
  const twice = `${TSC}${TSC}`;
  assert.equal(compare({ exitCode: 2, outputTail: twice }, { baseSha: BASE_SHA, exitCode: 2, outputTail: TSC }).outcome, 'DIFFERENT');
  assert.equal(compare({ exitCode: 2, outputTail: TSC }, { baseSha: BASE_SHA, exitCode: 2, outputTail: twice }).outcome, 'SAME');
});

test('with no problem line on either side, SAME needs the same normalized output', () => {
  const quiet = { exitCode: 1, outputTail: 'something went wrong after 1.2s\n' };
  assert.equal(compare(quiet, { baseSha: BASE_SHA, exitCode: 1, outputTail: 'something went wrong after 3.9s\n' }).outcome, 'SAME');
  assert.equal(compare(quiet, { baseSha: BASE_SHA, exitCode: 1, outputTail: 'a different message\n' }).outcome, 'DIFFERENT');
  assert.equal(compare(quiet, { baseSha: BASE_SHA, exitCode: 1, outputTail: GOFMT }).outcome, 'DIFFERENT');
});

test('a failure line the tail kept and the runner\'s section repeats is one problem, not two', () => {
  const tail = withRunnerSection(GO_TEST, ['--- FAIL: TestAdds (0.00s)', 'FAIL\texample.com/rec\t0.001s']);
  const lines = readProblemLines(tail).lines;
  assert.equal(lines.filter((l) => l === '--- FAIL: TestAdds (<dur>)').length, 1);
  // Counted twice, the candidate would print it more often than a base whose tail has no section, and read DIFFERENT.
  assert.equal(compare({ exitCode: 1, outputTail: tail }, { baseSha: BASE_SHA, exitCode: 1, outputTail: GO_TEST }).outcome, 'SAME');
});

test('a cut tail is read by its failure section only, and is NOT_COMPARABLE without a whole one', () => {
  const padding = 'x'.repeat(MAX_CHECK_OUTPUT_TAIL);
  const cutNoSection = padding.slice(0, MAX_CHECK_OUTPUT_TAIL - 10) + '\nsrc/a.go\n';
  assert.equal(
    compare({ exitCode: 1, outputTail: cutNoSection }, { baseSha: BASE_SHA, exitCode: 1, outputTail: cutNoSection }).outcome,
    'NOT_COMPARABLE',
  );
  const cutWithSection = withRunnerSection(padding.slice(0, MAX_CHECK_OUTPUT_TAIL - 200), ['--- FAIL: TestAdds (0.00s)']);
  assert.equal(
    compare({ exitCode: 1, outputTail: cutWithSection }, { baseSha: BASE_SHA, exitCode: 1, outputTail: withRunnerSection('', ['--- FAIL: TestAdds (1.00s)']) }).outcome,
    'SAME',
  );
  const omitted = `${withRunnerSection('', ['--- FAIL: TestAdds (0.00s)'])}\nMore failure lines omitted: 12`;
  assert.equal(
    compare({ exitCode: 1, outputTail: omitted }, { baseSha: BASE_SHA, exitCode: 1, outputTail: omitted }).outcome,
    'NOT_COMPARABLE',
  );
});

test('a run the machine killed (exit 137) is NOT_COMPARABLE', () => {
  assert.equal(compare({ exitCode: 137, outputTail: GOFMT }, { baseSha: BASE_SHA, exitCode: 137, outputTail: GOFMT }).outcome, 'NOT_COMPARABLE');
  assert.equal(compare({ exitCode: 1, outputTail: GOFMT }, { baseSha: BASE_SHA, exitCode: 137, outputTail: GOFMT }).outcome, 'NOT_COMPARABLE');
});

test('the step status: SAME is PREEXISTING, but a hard guardrail that fails the same way stays FAILED with baselineFailure', () => {
  const same = compare({ exitCode: 1, outputTail: GOFMT }, { baseSha: BASE_SHA, exitCode: 1, outputTail: GOFMT });
  assert.equal(same.outcome, 'SAME');
  assert.equal(settledShellStepStatus('FAILED', same, false), 'PREEXISTING');
  assert.equal(settledShellStepStatus('FAILED', same, true), 'FAILED', 'choice 2A: a guardrail is never PREEXISTING');
  assert.match(baselineSentence(same, true), /^Baseline SAME: this hard guardrail fails the same way on the base \(30a0a6c\).*baselineFailure/);
  assert.equal(settledShellStepStatus('PASSED', null, false), 'PASSED');
  assert.equal(settledShellStepStatus('FAILED', null, false), 'FAILED', 'a step that was not compared keeps its status');
});

test('a PREEXISTING step does not refuse a PASS verdict; a FAILED one still does', () => {
  assert.doesNotThrow(() => assertStepsAllowPassVerdict([
    { id: 'a', name: 'gofmt clean on modified Go files', status: 'PREEXISTING' },
    { id: 'b', name: 'Go runner tests', status: 'PASSED' },
  ]));
  assert.throws(
    () => assertStepsAllowPassVerdict([{ id: 'c', name: 'Go runner tests', status: 'FAILED' }]),
    /GATE_VERDICT_PASS_REFUSED|non-passing/,
  );
});

test('normalization strips what differs between two runs of the same failure', () => {
  assert.equal(
    normalizeProblemLine('\x1b[31m--- FAIL: TestX (12.5s)\x1b[0m'),
    '--- FAIL: TestX (<dur>)',
  );
  assert.equal(normalizeProblemLine('/tmp/go-build123/b001/x.go:12:3: undefined: y'), '<tmp>/b001/x.go:<n>: undefined: y');
  assert.equal(normalizeProblemLine('panic: boom at 2026-12-13T09:41:39.123Z in 0xc000123abc'), 'panic: boom at <time> in <addr>');
  assert.equal(normalizeProblemLine('mismatch at commit 30a0a6c458'), 'mismatch at commit <sha>');
});

test('the shared lines fit baseline_summary', () => {
  const many = Array.from({ length: 200 }, (_, i) => `src/pkg${i}/file${i}.go`);
  const summary = baselineSummaryOf(many)!;
  assert.ok(Buffer.byteLength(summary, 'utf8') <= BASELINE_SUMMARY_MAX_BYTES);
  assert.ok(summary.startsWith('src/pkg0/file0.go\nsrc/pkg1/file1.go'));
  assert.equal(baselineSummaryOf([]), null);
});
