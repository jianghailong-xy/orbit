import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { t as zh } from './i18n/generated/zh-Hans.js';
import { sessionFailureReason, SESSION_FAILURE_CLASSES } from './sessionFailureReason';
import {
  CODEX_STARTUP_FAILURES,
  failureLimitName,
  failureProviderName,
  SESSION_FAILURE_ACTION_LABELS,
  SESSION_FAILURE_DETAILS,
  SESSION_FAILURE_MARKS,
  sessionFailureAlert,
  sessionFailureCard,
  sessionFailureMark,
} from './sessionFailureCopy';

// The table OrbitKit and the Android client read too: a word changed here without the golden file (or the other way
// round) turns a suite red on every client.
const golden = JSON.parse(readFileSync(path.resolve(__dirname, 'sessionFailureCopy.golden.json'), 'utf8'));

describe('sessionFailureCopy: the golden table', () => {
  for (const row of golden.cards) {
    it(row.name, () => {
      expect(sessionFailureCard(row.input)).toEqual(row.card);
      expect(sessionFailureAlert(row.input)).toBe(row.alert);
    });
  }

  it('the marks, actions and details', () => {
    expect(SESSION_FAILURE_MARKS).toEqual(golden.marks);
    expect(SESSION_FAILURE_ACTION_LABELS).toEqual(golden.actions);
    expect(SESSION_FAILURE_DETAILS).toEqual(golden.details);
    expect(Object.fromEntries(SESSION_FAILURE_CLASSES.map((cls) => [cls, sessionFailureMark({ class: cls })]))).toEqual(
      golden.classMarks,
    );
    for (const [code, mark] of Object.entries(golden.codeMarks)) {
      expect(sessionFailureMark({ class: 'AUTH', code })).toBe(mark);
      expect(sessionFailureMark({ class: 'SOMETHING_NEWER', code })).toBeNull();
    }
    for (const cls of SESSION_FAILURE_CLASSES) {
      expect(golden.cards.some((row: any) => row.input.reason?.class === cls), cls).toBe(true);
    }
  });

  it('a mark that is only a wait is a clock, never the x', () => {
    for (const mark of Object.values(SESSION_FAILURE_MARKS)) {
      expect(mark.icon).toBe({ red: 'x', amber: 'hand', grey: 'clock' }[mark.tone]);
    }
  });

  it('no class, an unknown class and an older server keep the plain Failed mark', () => {
    for (const reason of [null, undefined, { class: null }, { class: 'SOMETHING_NEWER' }, { class: 'toString' }]) {
      expect(sessionFailureMark(reason)).toBeNull();
    }
  });
});

describe('localized generic failure bodies', () => {
  it.each([
    ['Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.', 'failureOpenCodeFreeLimit'],
    ['AI_APICallError: Free usage limit reached', 'failureFreeLimit'],
    ['Model beam-free has been deprecated.', 'failureModelDeprecated'],
    ['Upstream request failed: Model is unavailable.', 'failureModelUnavailable'],
    ['Unexpected server error. Check server logs for details.', 'failureUnexpectedServer'],
  ] as const)('%s', (error, key) => {
    const input = { reason: null, error: `\n${error}\ntrace`, retrying: '5s' };
    expect(sessionFailureCard(input, zh).body).toBe(
      `${zh(`sessions.${key}`)} ${zh('sessions.failureTryingAgain', { retrying: '5s' })}`,
    );
  });

  it('keeps unrelated diagnostics verbatim even if they mention a limit', () => {
    const error = 'Test failed: expected Free usage limit reached';
    expect(sessionFailureCard({ reason: null, error }, zh).body).toBe(error);
  });
});

describe('the Codex start-up messages', () => {
  const runner = readFileSync(path.resolve(__dirname, '../../runner-go/codex_appserver.go'), 'utf8');
  it('are the ones the runner writes, and classify as recorded', () => {
    expect(golden.codexStartupFailures).toEqual(CODEX_STARTUP_FAILURES);
    for (const { error, code } of CODEX_STARTUP_FAILURES) {
      expect(runner).toContain(`"${error.slice(0, error.indexOf(': '))}: %w"`);
      const reason = sessionFailureReason({ lastTurnOutcome: 'FAILED', error, failureCode: code ?? 'UNCLASSIFIED' });
      expect(reason?.class).toBe(code ? 'HARNESS' : null);
    }
  });
});

describe('failureLimitName', () => {
  it.each([
    ["You've hit your session limit · resets 6:20pm", '5-hour'],
    ["You've hit your weekly limit · resets Aug 6", 'Weekly'],
    ["You've hit your Fable limit · resets Dec 9, 6am (Asia/Shanghai)", 'Fable'],
    ['You have reached your usage limit.', null],
    [null, null],
  ])('%s', (error, name) => {
    expect(failureLimitName(error)).toBe(name);
  });
});

describe('failureProviderName', () => {
  it('names a built-in provider, a configured one by its label, and neither', () => {
    expect(failureProviderName('claude', 'Claude Code')).toBe('Claude');
    expect(failureProviderName('youdao-1', 'Youdao')).toBe('Youdao');
    expect(failureProviderName('youdao-1')).toBe('The provider');
    expect(failureProviderName(null)).toBe('The provider');
  });
});
