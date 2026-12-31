// @vitest-environment jsdom
import { SESSION_FAILURE_CLASSES, type SessionFailureAction } from '@orbit/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkOutputTurnId, failureWorkRan, showsFailureCard } from '../lib/sessionFailure';
import { SITUATIONS } from '../lib/sessionPhaseFields.fixture';
import { SessionFailureCard } from './SessionFailureCard';
import { SessionMarkChips } from './SessionStateDisplay';
import { sessionMarks, sessionRowIcons, sessionRowMarks } from '../lib/sessionDisplay';
import { FailureCardShownCtx } from './FailureCardFrame';
import { Transcript, type AutoRetryHelp } from './Transcript';

/**
 * The failure card and mark of each class, as the owner-approved board draws them (docs/mocks/session-failure-cards,
 * 2026-12-18, with its two fixes), then an unknown class and an older server.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 18, 14, 0, 0) });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const failed = (cls: string | null, code: string | null, error: string, extra: Record<string, unknown> = {}) => ({
  ...SITUATIONS['released by a failed turn'],
  error,
  failureReason: { class: cls, code, said: null, canRetry: true },
  ...extra,
});

const ACTIONS: SessionFailureAction[] = [
  'TRY_NOW', 'TURN_OFF_AUTO_RETRY', 'TRY_AGAIN', 'CONTINUE', 'CHAT_ABOUT_THIS', 'SWITCH_ACCOUNT_OR_MODEL', 'RETRY_ON_MODEL',
  'OPEN_MACHINES_AND_MODELS', 'VIEW_KEY_AND_BALANCE', 'OPEN_THE_RUNNER', 'START_IT_AGAIN', 'EDIT_MESSAGE', 'VIEW_CHECK_OUTPUT', 'OPEN_THE_PREREQUISITE',
];
const pressed = vi.fn();

function draw(session: any, opts: { help?: Partial<AutoRetryHelp>; workRan?: boolean; apiKey?: boolean; keyBalance?: boolean; without?: SessionFailureAction[]; useAnotherProvider?: () => void } = {}) {
  pressed.mockClear();
  const presses = Object.fromEntries(
    ACTIONS.filter((id) => !opts.without?.includes(id)).map((id) => [id, () => pressed(id)]),
  );
  act(() =>
    root.render(
      <MemoryRouter>
        <SessionMarkChips marks={sessionMarks(session)} />
        <SessionFailureCard
          session={session}
          sessionId="35GExampleSession01"
          names={{ provider: 'claude', engine: 'Claude Code', machine: 'studio-mac', account: 'Studio', apiKey: !!opts.apiKey, keyBalance: opts.keyBalance }}
          workRan={!!opts.workRan}
          failedAt={new Date().toISOString()}
          help={{ provider: 'Claude', onArmAuto: (at) => pressed('ARM', at), onCancelAuto: () => pressed('CANCEL'), ...opts.help }}
          presses={{ ...presses, modelLabel: 'Sonnet', useAnotherProvider: opts.useAnotherProvider }}
        />
      </MemoryRouter>,
    ),
  );
  const card = host.querySelector<HTMLElement>('.failure-card')!;
  const buttons = [...card.querySelectorAll<HTMLButtonElement>('.chat-quota-actions > button')];
  return {
    card,
    title: card.querySelector('.chat-quota-title')!.textContent,
    body: card.querySelector('.chat-quota-msg, .chat-authfix-desc')!.textContent,
    tone: card.dataset.tone,
    buttons: buttons.map((b) => b.textContent),
    primary: buttons.filter((b) => b.dataset.primary === 'true').map((b) => b.textContent),
    toggle: card.querySelector<HTMLButtonElement>('[role=switch]'),
    mark: [...host.querySelectorAll('.session-mark')].map((m) => [m.textContent, m.className.match(/tone-(\w+)/)![1], m.querySelector('circle') ? 'clock' : 'drawn']),
    press: (label: string) => act(() => buttons.find((b) => b.textContent === label)!.click()),
  };
}

const ONE_MARK = (word: string, tone: string) => [[word, tone, tone === 'grey' ? 'clock' : 'drawn']];

describe('the failure card per class', () => {
  it('HARNESS, nothing had run', () => {
    const c = draw(failed('HARNESS', 'ENGINE_START_TIMEOUT', 'Codex startup handshake timed out.'));
    expect(c).toMatchObject({
      title: 'Orbit hit a problem',
      body: "This wasn't caused by your message or your task. Nothing had run yet, so it's safe to try again.",
      tone: 'red', buttons: ['Try again', 'Chat about this'], primary: ['Try again'], mark: ONE_MARK('Orbit error', 'red'),
    });
    c.press('Try again');
    expect(pressed).toHaveBeenCalledWith('TRY_AGAIN');
  });

  // docs/mocks/claude-account-on-hold A1.
  const HOLD = "Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai/restricted";
  it.each([
    ['classified by the runner', failed('AUTH', 'ACCOUNT_ACTION_REQUIRED', HOLD, { failureReason: { class: 'AUTH', code: 'ACCOUNT_ACTION_REQUIRED', said: HOLD, canRetry: true } })],
    ['from a runner too old to classify it', failed(null, 'UNCLASSIFIED', HOLD)],
  ])('a held Claude account, %s: the appeal and another provider, never Try again', (_from, session) => {
    const another = vi.fn();
    const c = draw(session, { useAnotherProvider: another });
    expect(c).toMatchObject({
      title: 'Claude account on hold',
      body: 'Anthropic says this account can’t use Claude Code. Trying again won’t help until the hold is lifted.',
      tone: 'amber', buttons: ['Use another provider'],
    });
    const appeal = c.card.querySelector<HTMLAnchorElement>('.chat-quota-actions > a')!;
    expect([appeal.textContent, appeal.getAttribute('href')]).toEqual(['View details or appeal ↗', 'https://claude.ai/restricted']);
    expect(c.card.querySelector('.failure-raw')!.textContent).toBe(HOLD);
    c.press('Use another provider');
    expect(another).toHaveBeenCalledOnce();
  });

  it('a key out of balance: its page first, the request id only under Show details', () => {
    const said = 'Insufficient Balance (request_id: bcc470f5-7ea2-4d10-8005-ee80cff05115)';
    const session = failed('AUTH', 'ACCOUNT_ACTION_REQUIRED', said, {
      failureReason: { class: 'AUTH', code: 'ACCOUNT_ACTION_REQUIRED', said, canRetry: true },
    });
    const c = draw(session, { apiKey: true, keyBalance: true });
    expect(c).toMatchObject({
      body: 'Claude said: "Insufficient Balance". Fix it in your Claude account, then retry.',
      tone: 'amber', buttons: ['View key and balance', 'Try again'], primary: ['View key and balance'],
      mark: ONE_MARK('Account needs action', 'amber'),
    });
    expect(c.card.querySelector('.failure-raw')!.textContent).toBe(said);
    c.press('View key and balance');
    expect(pressed).toHaveBeenCalledWith('VIEW_KEY_AND_BALANCE');
    expect(draw(session, { apiKey: true }).buttons).toEqual(['Open Machines & models', 'Try again']);
  });

  it('a failure that only quotes the hold is not one', () => {
    expect(draw(failed(null, null, 'The log said: Your account is on hold')).title).toBe('This run failed');
  });

  it('HARNESS, work had run: Continue', () => {
    const c = draw(failed('HARNESS', 'ENGINE_EXITED', 'Engine process exited unexpectedly.'), { workRan: true });
    expect(c.body).toContain('Some steps had already run. Continue picks up from there.');
    expect(c.buttons).toEqual(['Continue', 'Chat about this']);
  });

  it('HARNESS, a retry armed: counts down, and the mark is Retrying', () => {
    const retryAt = new Date(Date.now() + 28_000).toISOString();
    const c = draw(failed('HARNESS', 'ENGINE_START_TIMEOUT', 'x', { waitingOn: 'WAKE', retryAt }), { help: { retryAt } });
    expect(c.body).toBe("This wasn't caused by your message or your task. Trying again in 28 sec.");
    expect(c).toMatchObject({ tone: 'grey', buttons: ['Try now', 'Turn off auto-retry'] });
    expect(c.mark[0].slice(0, 2)).toEqual(['Retrying', 'grey']);
    act(() => vi.advanceTimersByTime(3_000));
    expect(host.textContent).toContain('Trying again in 25 sec.');
  });

  it('PROVIDER_LIMIT: AutoRetryCard with its switch, off and on', () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const limit = failed('PROVIDER_LIMIT', 'USAGE_LIMIT', `You've hit your session limit · resets 6:20pm (${zone})`);
    const c = draw(limit);
    expect(c).toMatchObject({
      title: '5-hour limit reached', body: "Studio's limit on Claude is used up. It resets at 6:20 PM.", tone: 'grey',
      buttons: ['Switch account or model'], primary: [], mark: ONE_MARK('Limit reached', 'grey'),
    });
    expect(c.toggle!.getAttribute('aria-checked')).toBe('false');
    act(() => c.toggle!.click());
    expect(pressed).toHaveBeenCalledWith('ARM', expect.any(Date));

    const retryAt = new Date(Date.now() + 3 * 3600_000).toISOString();
    const on = draw(limit, { help: { retryAt } });
    expect(on.toggle!.getAttribute('aria-checked')).toBe('true');
    expect(on.card.textContent).toContain('Trying again in 3 hr.');
    act(() => on.toggle!.click());
    expect(pressed).toHaveBeenCalledWith('CANCEL');
  });

  it('PROVIDER_UNAVAILABLE: the switch and the next model; Try again once the attempts are spent', () => {
    const down = failed('PROVIDER_UNAVAILABLE', 'CAPACITY', 'API Error: 529 Overloaded');
    expect(draw(down)).toMatchObject({
      title: 'Provider unavailable', body: "Claude couldn't answer. Your message didn't cause this.", tone: 'grey',
      buttons: ['Retry on Sonnet'], mark: ONE_MARK('Provider unavailable', 'grey'),
    });
    expect(host.querySelector('[role=switch]')).not.toBeNull();
    const spent = draw(down, { help: { attempts: 99 } });
    expect(spent.toggle).toBeNull();
    expect(spent).toMatchObject({ buttons: ['Try again', 'Retry on Sonnet'], primary: ['Try again'] });
  });

  it('AUTH: a refused sign-in, and an account that needs attention', () => {
    expect(draw(failed('AUTH', 'CREDENTIAL_REFUSED', 'Authentication failed.'))).toMatchObject({
      title: 'Sign in to Claude Code',
      body: "studio-mac's Claude Code sign-in was refused. Sign in again, then retry.",
      tone: 'amber', buttons: ['Open Machines & models', 'Try again'], mark: ONE_MARK('Sign-in needed', 'amber'),
    });
    const account = failed('AUTH', 'ACCOUNT_ACTION_REQUIRED', 'Credit balance is too low');
    account.failureReason.said = 'Credit balance is too low' as never;
    expect(draw(account)).toMatchObject({
      title: 'Claude account needs attention',
      body: 'Claude said: "Credit balance is too low". Fix it in your Claude account, then retry.',
    });
  });

  it('SETUP and POLICY_GATE: RunNeverStartedCard in the class’s words', () => {
    const setup = draw(failed('SETUP', 'ENGINE_NOT_INSTALLED', "Claude Code isn't installed."));
    expect(setup.card.className).toContain('chat-authfix');
    expect(setup).toMatchObject({
      title: "studio-mac isn't ready for this run", body: 'Claude Code isn’t installed on studio-mac', tone: 'amber',
      buttons: ['Open the runner', 'Start it again'], mark: ONE_MARK('Setup needed', 'amber'),
    });
    const gate = draw(failed('POLICY_GATE', 'DEPENDENCY_BASE_NOT_LANDED', 'x', { sourceRef: 'refs/heads/project/release' }));
    expect(gate).toMatchObject({
      title: 'Waiting for a prerequisite',
      body: "project/release doesn't have the work this task depends on yet. Orbit stopped the run before it started.",
      tone: 'grey', buttons: ['Open the prerequisite', 'Chat about this'], mark: ONE_MARK('Waiting for prerequisite', 'grey'),
    });
  });

  it('REQUEST: Show details takes the second press’s place', () => {
    const c = draw(failed('REQUEST', 'REQUEST_REFUSED', 'The request was refused.'));
    expect(c).toMatchObject({
      title: 'Claude refused this message', tone: 'amber', buttons: ['Edit message'], mark: ONE_MARK('Message refused', 'amber'),
      body: 'Sending it again will get the same answer. Change the message and send it.',
    });
    expect(c.card.querySelectorAll('details')).toHaveLength(1);
    expect(c.card.querySelector('.chat-quota-actions > details')).not.toBeNull();
  });

  it('TASK_CHECK', () => {
    expect(draw(failed('TASK_CHECK', 'CHECK_MISMATCH', 'acceptance command exited 1; expected 0'))).toMatchObject({
      title: "The task's check failed", body: 'The command exited with 1. The task expects 0.', tone: 'red',
      buttons: ['View check output', 'Start it again'], mark: ONE_MARK('Check failed', 'red'),
    });
  });

  it('a class this build does not know, and none: This run failed, with the engine’s own words', () => {
    for (const cls of ['SOMETHING_NEWER', null]) {
      expect(draw(failed(cls, 'UNCLASSIFIED', 'The engine exited unexpectedly.'))).toMatchObject({
        title: 'This run failed', body: 'The engine exited unexpectedly.', tone: 'red',
        buttons: ['Try again', 'Chat about this'], mark: ONE_MARK('Failed', 'red'),
      });
    }
  });

  it('a press with nothing to do is not drawn, and the next one leads', () => {
    expect(draw(failed('POLICY_GATE', 'DEPENDENCY_BASE_NOT_LANDED', 'x'), { without: ['OPEN_THE_PREREQUISITE'] })).toMatchObject({
      buttons: ['Chat about this'], primary: ['Chat about this'],
    });
  });

  it('Show details holds the raw error, the code and the session id, on every class', () => {
    for (const cls of [...SESSION_FAILURE_CLASSES, null]) {
      const { card } = draw(failed(cls, 'SOME_CODE', 'raw words\nsecond line'));
      const details = card.querySelectorAll('details');
      expect(details, String(cls)).toHaveLength(1);
      expect(details[0].open).toBe(false);
      expect(details[0].textContent).toBe('Show detailsraw words\nsecond lineCode: SOME_CODESession id: 35GExampleSession01Copy');
    }
  });
});

describe('an older server, which sends no failureReason', () => {
  const older = failed(null, null, 'The engine exited unexpectedly.', { failureReason: undefined });
  it('draws This run failed and the plain Failed mark', () => {
    expect(draw(older)).toMatchObject({
      title: 'This run failed', body: 'The engine exited unexpectedly.', mark: ONE_MARK('Failed', 'red'),
    });
    expect(showsFailureCard(older, false)).toBe(true);
  });
  it('keeps the card an earlier client already drew for a quota, an outage, a sign-in or a run that never started', () => {
    for (const error of ["You've hit your session limit", 'API Error: 529 Overloaded', 'Failed to authenticate']) {
      expect(showsFailureCard({ ...older, error }, false), error).toBe(false);
      expect(showsFailureCard({ ...failed('HARNESS', 'X', error) }, true), error).toBe(true);
    }
    expect(showsFailureCard(older, true)).toBe(false);
  });
});

describe('when the card stands', () => {
  it('only under a session its failure released', () => {
    const reason = failed('HARNESS', 'RUNNER_LOST', 'runner offline');
    expect(showsFailureCard(reason, false)).toBe(true);
    for (const name of ['held idle', 'released by End', 'released by a move', 'a running turn']) {
      expect(showsFailureCard({ ...SITUATIONS[name], failureReason: null }, false), name).toBe(false);
    }
  });

  it('the transcript does not draw the same failure a second time', () => {
    const events = [
      { seq: 1, type: 'error', payload: { message: 'engine exited' } },
      { seq: 2, type: 'user', payload: { text: 'again' } },
      { seq: 3, type: 'error', payload: { message: 'engine exited' } },
    ];
    const lines = (shown: { error: string; after: number } | null) => {
      act(() =>
        root.render(
          <MemoryRouter>
            <FailureCardShownCtx.Provider value={shown}>
              <Transcript events={events} />
            </FailureCardShownCtx.Provider>
          </MemoryRouter>,
        ),
      );
      return host.querySelectorAll('.chat-error').length;
    };
    expect(lines(null)).toBe(2);
    expect(lines({ error: 'engine exited', after: 2 })).toBe(1);
  });

  it('work had run once the agent did anything after the last message', () => {
    const user = { type: 'user', payload: { text: 'go' } };
    const error = { type: 'error', payload: { message: 'x' } };
    expect(failureWorkRan([user, error], { error: 'x' })).toBe(false);
    expect(failureWorkRan([user, { type: 'tool_use', payload: {} }, error], { error: 'x' })).toBe(true);
    expect(failureWorkRan([user, { type: 'assistant', payload: { text: 'x' } }], { error: 'x' })).toBe(false);
    expect(failureWorkRan([error], { error: 'x', engineStartedAt: null })).toBe(false);
  });

  it('the check’s output is its own shell turn', () => {
    const shell = { type: 'user', turnId: 't2', payload: { text: 'make test', shell: true } };
    expect(checkOutputTurnId([{ type: 'user', turnId: 't1', payload: { text: 'go' } }, shell, { type: 'tool_result' }])).toBe('t2');
    expect(checkOutputTurnId([shell, { type: 'user', turnId: 't3', payload: { text: 'go' } }])).toBeNull();
  });
});

describe('the session-list row', () => {
  it('draws every failure mark as a chip on the second line, none as a title-line icon', () => {
    for (const cls of [...SESSION_FAILURE_CLASSES, null]) {
      const session = failed(cls, 'X', 'x');
      expect(sessionRowMarks(session)).toHaveLength(1);
      expect(sessionRowIcons(session)).toEqual([]);
    }
  });
});
