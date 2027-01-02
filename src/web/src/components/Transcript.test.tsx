import { existsSync, readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { resolve } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  AcceptedTurnCancelCtx,
  ANTIGRAVITY_STEPS_INCOMPLETE_NOTICE_KIND,
  AutoRetryCtx,
  type AutoRetryHelp,
  AuthErrorCtx,
  EventFullCtx,
  ExportCtx,
  LiveToolOutputsCtx,
  MD,
  type RunEvent,
  SandboxFixCtx,
  SteerWithdrawCtx,
  type SteerWithdrawHandle,
  StepsIncompleteContinueCtx,
  Transcript,
  UndeliveredCtx,
  resultText,
  unreadSteersOf,
} from './Transcript';
import { encodeId } from '../lib/idCodec';
import type { RunnerAgentFix } from '@orbit/shared';
import { ApiError } from '../api';
import { readTaskRunConflict } from '../lib/taskRunHandoff';
import { OrbitLinkCardsCtx, type OrbitLinkCards } from './OrbitLinkCard';
import { transcriptEventsWithDurableDeliveryReceipts } from '../lib/acceptedUserTurn';

// A static render opens no tip: the app Tooltip also puts what it would say on its child here.
vi.mock('./ui/Tooltip', async (importOriginal) => {
  const real = await importOriginal<typeof import('./ui/Tooltip')>();
  const { cloneElement, createElement } = await import('react');
  return {
    ...real,
    Tooltip: (props: import('./ui/Tooltip').TooltipProps) =>
      createElement(real.Tooltip, {
        ...props,
        children: typeof props.content === 'string' ? cloneElement(props.children, { 'data-tip': props.content } as object) : props.children,
      }),
  };
});

const LIST_UUID = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const LIST_B62 = encodeId(LIST_UUID);

const AUTH_FAILED =
  'Failed to authenticate: Codex is installed on this runner but not signed in — sign in from here, or run `codex login` on that machine.';

const errorEvent = (seq: number, message: string): RunEvent => ({
  seq,
  type: 'error',
  payload: { message },
});

const cards = (html: string) => html.split('chat-authfix"').length - 1;

describe('transcript sign-in cards', () => {
  it('folds a re-reported sign-in failure into the card already there', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[errorEvent(1, AUTH_FAILED), errorEvent(2, AUTH_FAILED)]} />,
    );

    expect(cards(html)).toBe(1);
  });

  it('keeps a row per failure when the runner reports different ones — the older one settled', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          errorEvent(1, AUTH_FAILED),
          errorEvent(2, 'Failed to authenticate: OAuth session expired and could not be refreshed'),
        ]}
      />,
    );

    expect(cards(html)).toBe(1);
    expect(html).toContain('data-settled="superseded"');
  });

  it('renders engine.signed-out and shows the message the retry would re-send', () => {
    const html = renderToStaticMarkup(
      <AuthErrorCtx.Provider
        value={{ provider: 'codex', onRetry: () => {}, retryText: 'ship the thing' }}
      >
        <Transcript events={[errorEvent(1, AUTH_FAILED)]} />
      </AuthErrorCtx.Provider>,
    );

    expect(html).toMatch(/<div class="chat-authfix"[^>]*data-help-error="engine\.signed-out"/);
    expect(html).toContain('data-help-article="install-or-update-an-engine"');
    expect(html).toContain('ship the thing');
    expect(html).toContain('Retry — re-send my last message');
  });

  it('drops the guide help once the engine is signed back in, and keeps the retry', () => {
    const html = renderToStaticMarkup(
      <AuthErrorCtx.Provider
        value={{ provider: 'codex', onRetry: () => {}, retryText: 'ship the thing', isSignedIn: () => true }}
      >
        <Transcript events={[errorEvent(1, AUTH_FAILED)]} />
      </AuthErrorCtx.Provider>,
    );

    expect(html).toContain('data-signed-in="true"');
    expect(html).toContain('Signed in to Codex');
    expect(html).not.toContain('data-help-');
    expect(html).toContain('Retry — re-send my last message');
  });

  // Once the session has moved past a failure its card is history: one muted row, no sign-in and
  // no Retry — whose re-send is the session's latest message, not the one this failure ate.
  describe('a card the session has moved past', () => {
    const OTHER = 'Failed to authenticate: OAuth session expired and could not be refreshed';
    const user = (seq: number, text: string): RunEvent => ({ seq, type: 'user', payload: { text } });
    const switched = (seq: number, notice: string): RunEvent => ({
      seq,
      type: 'system',
      payload: { subtype: 'init', notice, noticeKind: 'pool-member-switched' },
    });
    const render = (events: RunEvent[]) =>
      renderToStaticMarkup(
        <AuthErrorCtx.Provider value={{ provider: 'codex', onRetry: () => {}, retryText: 'ship the thing' }}>
          <Transcript events={events} />
        </AuthErrorCtx.Provider>,
      );
    const settled = (html: string) => [...html.matchAll(/data-settled="(\w+)"/g)].map((m) => m[1]);

    it('keeps only the latest unsettled failure as a full card', () => {
      const html = render([
        user(1, 'deploy'),
        errorEvent(2, AUTH_FAILED),
        user(3, 'deploy'),
        errorEvent(4, OTHER),
      ]);

      expect(settled(html)).toEqual(['superseded']);
      expect(cards(html)).toBe(1);
      expect(html.split('Retry — re-send my last message').length - 1).toBe(1);
    });

    it('marks failures resolved once the agent works again, and mutes the account switches', () => {
      const html = render([
        user(1, 'deploy'),
        switched(2, 'Switched to B — A is signed out'),
        errorEvent(3, AUTH_FAILED),
        user(4, 'deploy'),
        switched(5, 'Switched to A — B is signed out'),
        errorEvent(6, OTHER),
        user(7, 'deploy'),
        switched(8, 'Switched to B — A is signed out'),
        { seq: 9, type: 'assistant', payload: { text: 'Deployed.' } },
      ]);

      expect(settled(html)).toEqual(['superseded', 'resolved']);
      expect(cards(html)).toBe(0);
      expect(html).not.toContain('Retry — re-send my last message');
      expect(html).toContain('— resolved');
      expect(html.split('chat-notice chat-notice-settled').length - 1).toBe(3);
    });

    it('leaves the switch beside a live card in the warning tone', () => {
      const html = render([user(1, 'deploy'), switched(2, 'Switched to B — A is signed out'), errorEvent(3, AUTH_FAILED)]);

      expect(cards(html)).toBe(1);
      expect(html).not.toContain('chat-notice-settled');
    });
  });
});

// A provider that briefly cannot answer is a pause, not an error to act on: the transcript owes
// the reader a pending retry, not a red line they have to do something about. The distinction is
// made on the error text alone, so the two halves are tested together.
describe('transient provider error card', () => {
  const OVERLOADED =
    'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
  const TOO_LONG =
    'API Error: 400 {"type":"error","error":{"type":"invalid_request_error",' +
    '"message":"prompt is too long: 234523 tokens > 200000 maximum"}}';

  const render = (text: string, help?: AutoRetryHelp) =>
    renderToStaticMarkup(
      <AutoRetryCtx.Provider value={help ?? null}>
        <Transcript events={[{ seq: 1, type: 'assistant', payload: { text } }]} />
      </AutoRetryCtx.Provider>,
    );

  it('turns an overloaded API into a retry card carrying the error verbatim', () => {
    const html = render(OVERLOADED);

    expect(html).toContain('chat-quota');
    expect(html).not.toContain('data-help-error="account.quota-exhausted"');
    expect(html).toContain('Provider unavailable');
    expect(html).toContain('overloaded_error');
    expect(html).not.toContain('chat-error');
  });

  it('turns the API key rate-limit wrapper into the same card', () => {
    const html = render(
      "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.",
    );

    expect(html).toContain('chat-quota');
    expect(html).toContain('Provider unavailable');
    expect(html).toContain('rate limit');
    expect(html).not.toContain('chat-error');
  });

  // Codex reports a model at capacity as the turn's error, not as a reply, and the server arms the
  // same re-send for it — as a bare red line it read as a dead end while the retry was on its way.
  it("turns Codex's model-at-capacity error event into the same card, and no other error event", () => {
    const CAPACITY = 'Selected model is at capacity. Please try a different model.';
    const html = renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{ provider: 'codex', retryAt: new Date(Date.now() + 30_000).toISOString(), attempts: 0 }}
      >
        <Transcript events={[errorEvent(1, CAPACITY)]} />
      </AutoRetryCtx.Provider>,
    );

    expect(html).toContain('Provider unavailable');
    expect(html).toContain(CAPACITY);
    expect(html).toContain('Retrying');
    expect(html).not.toContain('chat-error');

    const other = renderToStaticMarkup(<Transcript events={[errorEvent(1, 'stream disconnected')]} />);
    expect(other).toContain('chat-error');
    expect(other).not.toContain('Provider unavailable');
  });

  it('leaves an error a re-send would reproduce as a plain error line', () => {
    const html = render(TOO_LONG);

    expect(html).toContain('chat-error');
    expect(html).toContain('prompt is too long');
    expect(html).not.toContain('Provider unavailable');
  });

  it("turns Codex's exhausted 429 into a retry card with the request id intact", () => {
    const message = 'exceeded retry limit, last status: 429 Too Many Requests, request id: 95e00d6c-68cc-4d64-b4da-01a6252260c2';
    const html = renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{ provider: 'codex', retryAt: new Date(Date.now() + 30_000).toISOString(), attempts: 0 }}
      >
        <Transcript events={[errorEvent(1, message)]} />
      </AutoRetryCtx.Provider>,
    );

    expect(html).toContain('Provider unavailable');
    expect(html).toContain(message);
    expect(html).toContain('Retrying');
    expect(html).not.toContain('chat-error');
    expect(html).not.toContain('Usage limit reached');
  });

  it('counts down to the armed retry', () => {
    const html = render(OVERLOADED, {
      provider: 'claude',
      retryAt: new Date(Date.now() + 30_000).toISOString(),
      attempts: 1,
    });

    expect(html).toContain('Retrying');
    expect(html).toContain('sec');
  });

  // Production, 2026-12-04: a runner's proxy cut the upload of an Antigravity turn and the owner got a bare red line.
  it("turns Antigravity's dropped connection into the retry card, worded as the runner's connection", () => {
    const DROPPED =
      'agent executor error: generating and executing: request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe';
    const armed = renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{
          provider: 'Antigravity CLI',
          runnerName: 'studio-mac',
          retryAt: new Date(Date.now() + 30_000).toISOString(),
          attempts: 0,
          onRetry: () => {},
          retryText: 'Zip them for me.',
        }}
      >
        <Transcript events={[errorEvent(1, DROPPED)]} />
      </AutoRetryCtx.Provider>,
    );
    expect(armed).not.toContain('chat-error');
    expect(armed).toContain('Connection dropped');
    expect(armed).toContain('The connection from “studio-mac” to Google broke before the model answered');
    expect(armed).toContain('nothing ran');
    expect(armed).toContain('check that machine’s proxy or VPN');
    expect(armed).toContain('Retrying');
    expect(armed).toContain('The connection may still drop — this could fail again.');
    expect(armed).not.toContain('Provider unavailable');
    expect(armed).not.toContain('could not answer');

    const gaveUp = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'Antigravity CLI', runnerName: 'studio-mac', retryAt: null, attempts: 3 }}>
        <Transcript events={[errorEvent(1, DROPPED)]} />
      </AutoRetryCtx.Provider>,
    );
    expect(gaveUp).toContain('Auto-retry gave up');
    expect(gaveUp).toContain('Tried 3 times — the connection to Google still drops. Check “studio-mac”’s network, then retry.');

    // Without a runner name it still reads as a sentence; a Google refusal with a status keeps the plain error line.
    expect(render(DROPPED)).toContain('The connection from this runner to Google');
    const refused = render('agent executor error: generating and executing: Error 400, Message: API key not valid.');
    expect(refused).not.toContain('Connection dropped');
  });

  // Production, 2026-12-16: agy said its network sentence three times in one turn on a user's Mac, and the turn stopped there.
  it("turns Antigravity's network-issue sentence into one retry card, worded as the runner reaching Google", () => {
    const ISSUE = 'There was a network issue connecting to the server, please try again.';
    const three = [errorEvent(1, ISSUE), errorEvent(2, ISSUE), errorEvent(3, ISSUE)];
    const armed = renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{
          provider: 'Antigravity CLI',
          runnerName: 'studio-mac',
          retryAt: new Date(Date.now() + 30_000).toISOString(),
          attempts: 0,
          onRetry: () => {},
          retryText: 'Move the leftover task.',
        }}
      >
        <Transcript events={three} />
      </AutoRetryCtx.Provider>,
    );
    expect(armed).not.toContain('chat-error');
    // One card for the three, counted, and it is the live one.
    expect(armed.match(/class="chat-quota"/g)).toHaveLength(1);
    expect(armed).toContain('×3');
    expect(armed).toContain('Retrying');
    expect(armed).toContain('Can’t reach Google');
    expect(armed).toContain('“studio-mac” couldn’t reach Google’s server — nothing about your message caused it.');
    expect(armed).toContain('check that machine’s proxy or VPN');
    // Unlike a dropped connection, this sentence does not say the model never answered.
    expect(armed).not.toContain('nothing ran');
    expect(armed).toContain('The connection may still drop — this could fail again.');
    expect(armed).not.toContain('Provider unavailable');

    const gaveUp = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'Antigravity CLI', runnerName: 'studio-mac', retryAt: null, attempts: 3 }}>
        <Transcript events={three} />
      </AutoRetryCtx.Provider>,
    );
    expect(gaveUp).toContain('Auto-retry gave up');
    expect(gaveUp).toContain('Tried 3 times — “studio-mac” still can’t reach Google. Check its network, then retry.');

    // A single one is not counted; without a runner name it still reads as a sentence.
    const one = render(ISSUE);
    expect(one).not.toContain('×');
    expect(one).toContain('This runner couldn’t reach Google’s server');
  });

  it('turns an Antigravity abnormal exit or checkout inspection I/O error into a retry card naming the runner', () => {
    const EXITED = 'Antigravity exited with code 2 before finishing the turn';
    const INSPECT =
      'cannot safely inspect the checkout\'s .agents configuration: inspect "/home/orbit/orbit/.git": stat /home/orbit/orbit/.git: input/output error';

    const exitedArmed = renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{
          provider: 'Antigravity CLI',
          runnerName: 'Orbit Cloud',
          retryAt: new Date(Date.now() + 30_000).toISOString(),
          attempts: 0,
          onRetry: () => {},
          retryText: 'Do the top and bottom horizontal lines need to be there?',
        }}
      >
        <Transcript events={[errorEvent(1, EXITED)]} />
      </AutoRetryCtx.Provider>,
    );
    expect(exitedArmed).not.toContain('chat-error');
    expect(exitedArmed).toContain('Antigravity exited unexpectedly');
    expect(exitedArmed).toContain(
      'Antigravity stopped on “Orbit Cloud” before finishing the turn — nothing about your message caused it. If this keeps happening, check that machine’s memory and disk space.',
    );
    expect(exitedArmed).toContain('The runner may still be under load — this could fail again.');
    expect(exitedArmed).toContain('Retry now anyway');
    expect(exitedArmed).not.toContain('Provider unavailable');

    const exitedUnarmed = renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{
          provider: 'Antigravity CLI',
          runnerName: 'Orbit Cloud',
          retryAt: null,
          attempts: 0,
          onRetry: () => {},
          retryText: 'Do the top and bottom horizontal lines need to be there?',
        }}
      >
        <Transcript events={[errorEvent(1, EXITED)]} />
      </AutoRetryCtx.Provider>,
    );
    expect(exitedUnarmed).toContain('Retry now');
    expect(exitedUnarmed).toContain('Auto-retry is off.');

    const exitedGaveUp = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'Antigravity CLI', runnerName: 'Orbit Cloud', retryAt: null, attempts: 3 }}>
        <Transcript events={[errorEvent(1, EXITED)]} />
      </AutoRetryCtx.Provider>,
    );
    expect(exitedGaveUp).toContain('Tried 3 times — Antigravity keeps exiting on “Orbit Cloud”. Check its memory and disk space, then retry.');

    const inspectArmed = renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{
          provider: 'Antigravity CLI',
          runnerName: 'Orbit Cloud',
          retryAt: new Date(Date.now() + 30_000).toISOString(),
          attempts: 0,
          onRetry: () => {},
          retryText: 'Migrate the help page style.',
        }}
      >
        <Transcript events={[errorEvent(1, INSPECT)]} />
      </AutoRetryCtx.Provider>,
    );
    expect(inspectArmed).not.toContain('chat-error');
    expect(inspectArmed).toContain('Couldn’t read the checkout');
    expect(inspectArmed).toContain(
      '“Orbit Cloud” hit a filesystem error while checking the checkout before starting — nothing about your message caused it, and nothing ran. If this keeps happening, check that machine’s disk.',
    );
    expect(inspectArmed).toContain('The disk error may not have cleared — this could fail again.');
    expect(inspectArmed).not.toContain('Provider unavailable');

    const inspectGaveUp = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'Antigravity CLI', runnerName: 'Orbit Cloud', retryAt: null, attempts: 3 }}>
        <Transcript events={[errorEvent(1, INSPECT)]} />
      </AutoRetryCtx.Provider>,
    );
    expect(inspectGaveUp).toContain('Tried 3 times — “Orbit Cloud” still can’t read the checkout. Check its disk, then retry.');
  });

  it('keeps a card per failure when the failures differ', () => {
    const html = render(OVERLOADED);
    const two = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'claude', retryAt: null, attempts: 0 }}>
        <Transcript
          events={[errorEvent(1, OVERLOADED), errorEvent(2, 'There was a network issue connecting to the server, please try again.')]}
        />
      </AutoRetryCtx.Provider>,
    );
    expect(html.match(/class="chat-quota"/g)).toHaveLength(1);
    expect(two.match(/class="chat-quota"/g)).toHaveLength(2);
    expect(two).not.toContain('×2');
  });

  it('says so once the attempts are spent, rather than showing a dead countdown', () => {
    const html = render(OVERLOADED, { provider: 'claude', retryAt: null, attempts: 3 });

    expect(html).toContain('Auto-retry gave up');
    expect(html).toContain('the API is still failing');
  });
});

// Which window ran out is the whole point of the card: a 5-hour quota named as the weekly one
// tells the reader to come back in days for something that returns this evening.
describe('spent quota card', () => {
  const CODEX_LIMIT =
    "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit " +
    'https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 6:58 AM.';

  it('renders a Codex quota error event as the same auto-retry card as assistant text', () => {
    const html = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'codex' }}>
        <Transcript events={[errorEvent(1, CODEX_LIMIT)]} />
      </AutoRetryCtx.Provider>,
    );

    expect(html).toContain('chat-quota');
    expect(html).toContain('Usage limit reached');
    expect(html).not.toContain('chat-error');
  });

  it('renders Antigravity individual quota reached as a quota card and anchors relative re-arm to event timestamp', () => {
    const msg =
      'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s.';
    const tenMinAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    const htmlActive = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'Antigravity CLI', runnerName: 'HPC', onArmAuto: () => {} }}>
        <Transcript events={[{ seq: 1, type: 'error', ts: tenMinAgo, payload: { message: msg } }]} />
      </AutoRetryCtx.Provider>,
    );
    expect(htmlActive).toContain('chat-quota');
    expect(htmlActive).toContain('Usage limit reached');
    expect(htmlActive).toContain('The quota for Antigravity CLI on “HPC” is used up.');
    expect(htmlActive).toContain('Auto-retry when the quota resets');
    expect(htmlActive).not.toContain('chat-error');

    // Once the anchored reset has passed, the re-arm switch disappears rather than drifting forward.
    const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
    const htmlExpired = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'Antigravity CLI', runnerName: 'HPC', onArmAuto: () => {} }}>
        <Transcript events={[{ seq: 1, type: 'error', ts: hourAgo, payload: { message: msg } }]} />
      </AutoRetryCtx.Provider>,
    );
    expect(htmlExpired).toContain('Usage limit reached');
    expect(htmlExpired).not.toContain('Auto-retry when the quota resets');
  });

  const render = (text: string) =>
    renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'claude', runnerName: 'wikova' }}>
        <Transcript events={[{ seq: 1, type: 'assistant', payload: { text } }]} />
      </AutoRetryCtx.Provider>,
    );

  // ...and titled by its length, never by the runtime's word for it: "Session limit reached"
  // in a product whose sessions are the thing on screen reads as a limit on this session.
  it('names the rolling window the runtime actually named', () => {
    const html = render("You've hit your session limit · resets 8:20pm (Europe/Berlin)");

    expect(html).toContain('5-hour limit reached');
    expect(html).toContain('The 5-hour quota');
    expect(html).not.toContain('Session limit');
    expect(html).not.toContain('Weekly limit');
  });

  // Claude Code 2.1.312 calls the same window "5-hour limit".
  it('names the rolling window by the runtime’s newer name for it too', () => {
    const html = render("You've hit your 5-hour limit · resets 1:30pm (America/Los_Angeles)");

    expect(html).toContain('chat-quota');
    expect(html).toContain('5-hour limit reached');
    expect(html).toContain('The 5-hour quota');
    expect(html).not.toContain('chat-error');
  });

  // A limit on one model, verbatim from a Claude Code session on 2026-12-04. Matched by no window
  // marker, it rendered as an ordinary (and translated) reply (docs/mocks/quota-model-limit).
  const FABLE_LIMIT =
    "You've hit your Fable limit · resets Dec 9, 6am (Asia/Shanghai). Switch to another model, or " +
    'manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.';

  it('names a model’s own limit, and says the other models still run', () => {
    const html = render(FABLE_LIMIT);

    expect(html).toContain('chat-quota');
    expect(html).toContain('Fable limit reached');
    expect(html).toContain('The Fable quota for claude on “wikova” is used up. Other models still have quota.');
    expect(html).not.toContain('Auto-retry is off');
  });

  it('offers the next model and the model menu for a model’s own limit, in place of Retry now', () => {
    const asked: string[] = [];
    const html = renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{
          provider: 'claude',
          onRetry: () => {},
          retryText: 'ship it',
          retryOnModel: (limited) => (asked.push(limited), { label: 'Opus 5.5', run: () => {} }),
          onOtherModel: () => {},
          onArmAuto: () => {},
        }}
      >
        <Transcript events={[{ seq: 1, type: 'assistant', payload: { text: FABLE_LIMIT } }]} />
      </AutoRetryCtx.Provider>,
    );

    expect(asked).toContain('Fable');
    expect(html).toContain('Retry on Opus 5.5');
    expect(html).toContain('Other model…');
    expect(html).not.toContain('Retry now');
    expect(html).toContain('Or wait: retry on Fable when it resets');
    // The way on comes before the alternative of waiting, once, and the card is no alarm.
    expect(html.indexOf('Retry on Opus 5.5')).toBeLessThan(html.indexOf('Or wait: retry on Fable'));
    expect(html.split('Will re-send:')).toHaveLength(2);
    expect(html).toContain('data-needs-you="false"');
    expect(html).toContain('Resets');
  });

  // A provider that could not answer on the session's model may on another (docs/mocks/agy-output-retries).
  const GENERATION_FAILED =
    'agent executor error: generating and executing: A response attempt was discarded due to a generation error Output retries exhausted after 4 attempts';
  const withModels = (message: string) =>
    renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{
          provider: 'antigravity',
          onRetry: () => {},
          retryText: 'ship it',
          retryOnNextModel: { label: 'Gemini 3.1 Pro', run: () => {} },
          onOtherModel: () => {},
          onArmAuto: () => {},
        }}
      >
        <Transcript events={[{ seq: 1, type: 'error', payload: { message } }]} />
      </AutoRetryCtx.Provider>,
    );

  it('offers another model on a provider-error card, beside Retry now', () => {
    const html = withModels(GENERATION_FAILED);

    expect(html).toContain('Provider unavailable');
    expect(html).toContain('Retry now');
    expect(html).toContain('Or another model:');
    expect(html).toContain('Retry on Gemini 3.1 Pro');
    expect(html).toContain('Other model…');
  });

  it('offers no other model for a dropped connection, which no model fixes', () => {
    const html = withModels(
      'agent executor error: generating and executing: request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe',
    );

    expect(html).toContain('Connection dropped');
    expect(html).not.toContain('Or another model:');
    expect(html).not.toContain('Retry on Gemini 3.1 Pro');
  });

  it('offers no other model when the runner cannot reach Google, which no model fixes', () => {
    const html = withModels('There was a network issue connecting to the server, please try again.');

    expect(html).toContain('Can’t reach Google');
    expect(html).not.toContain('Or another model:');
  });

  it('offers no other model when Antigravity exits abnormally or the checkout cannot be read', () => {
    const exited = withModels('Antigravity exited with code 2 before finishing the turn');
    expect(exited).toContain('Antigravity exited unexpectedly');
    expect(exited).not.toContain('Or another model:');

    const inspect = withModels(
      'cannot safely inspect the checkout\'s .agents configuration: inspect "/home/orbit/orbit/.git": stat /home/orbit/orbit/.git: input/output error',
    );
    expect(inspect).toContain('Couldn’t read the checkout');
    expect(inspect).not.toContain('Or another model:');
  });

  it('still asks for the reader when a model’s own limit has no other model to offer', () => {
    const html = renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'claude', onRetry: () => {}, retryText: 'ship it' }}>
        <Transcript events={[{ seq: 1, type: 'assistant', payload: { text: FABLE_LIMIT } }]} />
      </AutoRetryCtx.Provider>,
    );

    expect(html).toContain('data-needs-you="true"');
    expect(html).toContain('Retry now');
  });

  it('names the weekly window only when the runtime does', () => {
    const html = render("You've hit your weekly limit · resets Aug 3, 1pm (Europe/Berlin)");

    expect(html).toContain('Weekly limit reached');
  });

  // The quote of what a retry would re-send earns its space when that message has scrolled
  // away. When the bubble is the line directly above the card — the usual case, since a quota
  // is spent on the message that just went out — it is the same sentence twice, and it is the
  // tallest thing in the card.
  const LIMIT = "You've hit your session limit · resets 8:20pm (Europe/Berlin)";
  const withRetry = (events: RunEvent[]) =>
    renderToStaticMarkup(
      <AutoRetryCtx.Provider value={{ provider: 'claude', onRetry: () => {}, retryText: 'ship it' }}>
        <Transcript events={events} />
      </AutoRetryCtx.Provider>,
    );

  it('drops the quoted message when the bubble it would quote is right above', () => {
    const html = withRetry([
      { seq: 1, type: 'user', payload: { text: 'ship it' } },
      { seq: 2, type: 'assistant', payload: { text: LIMIT } },
    ]);

    expect(html).not.toContain('Will re-send');
    expect(html).toContain('Retry now');
  });

  it('quotes it when the failure landed deeper into the turn', () => {
    const html = withRetry([
      { seq: 1, type: 'user', payload: { text: 'ship it' } },
      { seq: 2, type: 'assistant', payload: { text: 'On it.' } },
      { seq: 3, type: 'assistant', payload: { text: LIMIT } },
    ]);

    expect(html).toContain('Will re-send');
  });

  // Switching auto-retry off used to unmount the row it lived in, so the click read as the card
  // breaking rather than as a setting changing. The switch stays, off, and flips back — which is
  // only offerable when the reply named a time to flip back *to*.
  const offCard = (text: string, help: Partial<AutoRetryHelp> = {}) =>
    renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{ provider: 'claude', retryAt: null, attempts: 0, onArmAuto: () => {}, ...help }}
      >
        <Transcript events={[{ seq: 1, type: 'assistant', payload: { text } }]} />
      </AutoRetryCtx.Provider>,
    );

  it('renders account.quota-exhausted and keeps the switch visible when auto-retry is off', () => {
    const html = offCard(LIMIT);
    expect(html).toMatch(/<div class="chat-quota"[^>]*data-help-error="account\.quota-exhausted"/);
    expect(html).toContain('data-help-article="account-out-of-quota"');

    expect(html).toContain('data-on="false"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('Off — nothing will re-send until you do.');
  });

  it('offers no switch when the runtime named no time to re-arm for', () => {
    const html = offCard(
      "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to " +
        'purchase more credits.',
    );

    expect(html).toContain('chat-quota');
    expect(html).not.toContain('class="sw"');
  });

  it('gives up rather than offering to re-arm once the attempts are spent', () => {
    const html = offCard(LIMIT, { attempts: 5 });

    expect(html).toContain('Auto-retry gave up');
    expect(html).not.toContain('class="sw"');
  });

  // The reply that surfaced this was an *answer* about a quota outage — it quoted the Codex
  // wording while explaining why a task had run 28 times. Read as the provider refusing to
  // answer, it vanished from the transcript behind a card announcing a limit nobody had hit.
  it('leaves an answer that merely quotes a quota error as the answer', () => {
    const html = render(
      'All 27 failed with the same codex error: "You\'ve hit your usage limit. Visit ' +
        'https://chatgpt.com/codex/settings/usage to purchase more credits." The weekly limit ' +
        'is not what stopped them.',
    );

    expect(html).not.toContain('chat-quota');
    expect(html).toContain('All 27 failed');
  });
});

// A limit that killed a turn nobody sent — a background job's wake, a turn the runtime started for
// itself — leaves the sweep with nothing of anybody's to re-send, and the server says so
// (`nothingToResend`). Every verb on the card is Continue then, and the sentence the press will
// send is quoted beside it: it is the platform's, not the reader's, and they are told which words.
describe('nothing to re-send — the card continues instead', () => {
  const LIMIT = "You've hit your session limit · resets 8:20pm (Europe/Berlin)";
  const render = (help: Partial<AutoRetryHelp>, text = LIMIT) =>
    renderToStaticMarkup(
      <AutoRetryCtx.Provider
        value={{
          provider: 'claude',
          runnerName: 'wikova',
          onRetry: () => {},
          nothingToResend: true,
          retryAt: null,
          attempts: 0,
          onArmAuto: () => {},
          ...help,
        }}
      >
        <Transcript events={[{ seq: 1, type: 'assistant', payload: { text } }]} />
      </AutoRetryCtx.Provider>,
    );

  it('says why there is no Retry, and offers Continue in its place', () => {
    const html = render({});

    expect(html).toContain('Nothing to re-send — the limit landed on a turn that wasn’t yours.');
    expect(html).toContain('Continue');
    expect(html).not.toContain('Retry now');
    expect(html).not.toContain('Auto-retry is off.');
    expect(html).not.toContain('Will re-send');
  });

  // The one promise the card can make about words nobody wrote: which sentence the press sends.
  it('quotes the sentence the press sends, under the button', () => {
    expect(render({})).toContain('Sends “Continue where you left off.”');
  });

  it('arms the same turn at the reset, in the continue words', () => {
    const html = render({
      retryAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
      onCancelAuto: () => {},
    });

    expect(html).toContain('Continues');
    expect(html).toContain('Continue when the quota resets');
    expect(html).toContain('Continue now anyway');
    expect(html).not.toContain('Resets');
  });

  it('keeps the switch, off, in the continue words', () => {
    expect(render({})).toContain('Off — nothing will continue until you do.');
  });

  // A Codex-style sentence names no moment, so there is no switch to offer — but the manual
  // continue races nothing and stays.
  it('offers Continue even when no reset moment could be read', () => {
    const html = render({}, "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits.");

    expect(html).not.toContain('class="sw"');
    expect(html).toContain('Continue');
  });

  // Five continues that never got through hand the session back like any other spent retry: no
  // switch to re-arm, and the one control left is the continue by hand.
  it('still hands back once the attempts are spent', () => {
    const html = render({ attempts: 5 });

    expect(html).toContain('Auto-retry gave up');
    expect(html).not.toContain('class="sw"');
    expect(html).toContain('Continue');
  });
});

describe('message delivery', () => {
  const userEvent = (seq: number, turnId: string, text: string, delivery?: string): RunEvent => ({
    seq,
    type: 'user',
    turnId,
    payload: delivery ? { text, delivery } : { text },
  });
  const deliveryEvent = (
    seq: number,
    turnId: string,
    delivery: string,
    reason?: string,
  ): RunEvent => ({
    seq,
    type: 'user_delivery',
    payload: { turnId, delivery, ...(reason ? { reason, retryable: true } : {}) },
  });

  it('marks a message the engine never received', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          userEvent(1, 't1', 'rename the widget', 'enqueued'),
          deliveryEvent(2, 't1', 'failed', 'claude stdin is closed'),
        ]}
      />,
    );

    expect(html).toContain('Not delivered');
    // The reason is the row's tooltip (Transcript.tips.test.tsx).
  });

  it('says nothing about a message that arrived', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          userEvent(1, 't1', 'rename the widget', 'enqueued'),
          deliveryEvent(2, 't1', 'written'),
          deliveryEvent(3, 't1', 'acknowledged'),
        ]}
      />,
    );

    expect(html).not.toContain('Not delivered');
  });

  it('shows a re-filed message once, where it arrived as a turn of its own', () => {
    // A steer the engine provably never read is handed back and runs as an ordinary turn: the
    // same row, the same turn id, delivered a second time. Two bubbles would show what the
    // person sent twice and leave the first one looking like it failed. Nothing read it in the
    // turn it was aimed at, so it is drawn where it was read: opening the turn after.
    const events: RunEvent[] = [
      { seq: 1, type: 'user', turnId: 't1', payload: { text: 'adjust this', delivery: 'enqueued', steer: true } },
      deliveryEvent(2, 't1', 'written'),
      { seq: 3, type: 'assistant', payload: { text: 'the suite is green' } },
      deliveryEvent(4, 't1', 'requeued'),
      userEvent(5, 't1', 'adjust this', 'enqueued'),
    ];
    const html = renderToStaticMarkup(<Transcript events={events} />);

    expect(html.split('adjust this').length - 1).toBe(1);
    expect(html.indexOf('the suite is green')).toBeLessThan(html.indexOf('adjust this'));
    // And it stops narrating a delivery it is no longer having: it is an ordinary message now,
    // and an ordinary message's bubble says nothing about how it got there.
    expect(html).not.toContain('Queued for next turn instead');
    expect(html).not.toContain('Not delivered');
    expect(unreadSteersOf(events)).toEqual([]);
  });

  it('keeps a re-filed message in the tray until it is delivered as a turn of its own', () => {
    // The window between the two: the engine is not going to read it in the turn it was aimed
    // at, and the turn that will is not here yet. It is queued for the next turn, and the tray
    // above the composer says so; the conversation has nothing of it yet.
    const events: RunEvent[] = [
      { seq: 1, type: 'user', turnId: 't1', payload: { text: 'adjust this', delivery: 'enqueued', steer: true } },
      deliveryEvent(2, 't1', 'requeued'),
    ];
    const html = renderToStaticMarkup(<Transcript events={events} />);

    expect(html).not.toContain('adjust this');
    expect(html).not.toContain('Not delivered');
    expect(unreadSteersOf(events)).toMatchObject([{ turnId: 't1', text: 'adjust this', delivery: 'requeued' }]);
  });

  it('marks only the message that failed, not the one before it', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          userEvent(1, 't1', 'first', 'enqueued'),
          deliveryEvent(2, 't1', 'acknowledged'),
          userEvent(3, 't2', 'second', 'enqueued'),
          deliveryEvent(4, 't2', 'failed', 'claude process has exited'),
        ]}
      />,
    );

    expect(html.split('chat-undelivered').length - 1).toBe(1);
    expect(html.indexOf('second')).toBeLessThan(html.indexOf('Not delivered'));
  });

  it('keeps a server-only terminal receipt on its original USER before newer turns', () => {
    const events = transcriptEventsWithDurableDeliveryReceipts(
      [
        userEvent(1, 't-current', 'original adjustment', 'written'),
        userEvent(2, 't-b', 'newer B'),
        userEvent(3, 't-c', 'newer C'),
      ],
      [{
        turnId: 't-current',
        placement: 'steer',
        delivery: 'unconfirmed',
        deliveryReason: 'runner disappeared before acknowledgement',
      }],
    );
    const html = renderToStaticMarkup(<Transcript events={events} />);

    expect(html.split('original adjustment').length - 1).toBe(1);
    expect(html.split('confirm it was read').length - 1).toBe(1);
    expect(html.indexOf('original adjustment')).toBeLessThan(
      html.indexOf('confirm it was read'),
    );
    expect(html.indexOf('confirm it was read')).toBeLessThan(html.indexOf('newer B'));
    expect(html.indexOf('newer B')).toBeLessThan(html.indexOf('newer C'));
    expect(html).not.toContain('Put back in the composer');
  });

  it('leaves a transcript recorded before delivery was reported alone', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[userEvent(1, 't1', 'rename the widget')]} />,
    );

    expect(html).not.toContain('chat-undelivered');
    expect(html).toContain('rename the widget');
  });
});

describe('a message steered into the running turn', () => {
  // The events the runner publishes for a steer: its own `user` event (filed against its own
  // turn, carrying the kind and the first delivery state), then one `user_delivery` per
  // transition. Rebuilding the bubble from these alone is exactly what a reload does.
  const steerEvent = (seq: number, turnId: string, text: string, delivery = 'enqueued'): RunEvent => ({
    seq,
    type: 'user',
    turnId,
    payload: { text, delivery, steer: true },
  });
  const messageEvent = (seq: number, turnId: string, text: string): RunEvent => ({
    seq,
    type: 'user',
    turnId,
    payload: { text, delivery: 'enqueued' },
  });
  const deliveryEvent = (seq: number, turnId: string, delivery: string, reason?: string): RunEvent => ({
    seq,
    type: 'user_delivery',
    payload: { turnId, delivery, ...(reason ? { reason, retryable: true } : {}) },
  });

  it('leaves it out of the conversation while the engine has not read it, and tells the tray how far it got', () => {
    // Not part of the conversation yet: the tray above the composer holds it (PendingTray).
    const sent = [steerEvent(1, 't1', 'use the other endpoint')];
    expect(renderToStaticMarkup(<Transcript events={sent} />)).not.toContain('use the other endpoint');
    expect(unreadSteersOf(sent)).toMatchObject([{ turnId: 't1', text: 'use the other endpoint', delivery: 'enqueued' }]);

    const written = [...sent, deliveryEvent(2, 't1', 'written')];
    expect(renderToStaticMarkup(<Transcript events={written} />)).not.toContain('use the other endpoint');
    expect(unreadSteersOf(written)).toMatchObject([{ turnId: 't1', delivery: 'written' }]);
  });

  it('says it landed only once the engine echoed it back, and draws it where it was read', () => {
    // The output the engine wrote before it read the message comes first: drawn at its `user`
    // event, the bubble would claim the model had it in hand for all of that.
    const events: RunEvent[] = [
      steerEvent(1, 't1', 'use the other endpoint'),
      deliveryEvent(2, 't1', 'written'),
      { seq: 3, type: 'assistant', payload: { text: 'the suite is still running' } },
      deliveryEvent(4, 't1', 'acknowledged'),
      { seq: 5, type: 'assistant', payload: { text: 'switching to the other endpoint' } },
    ];
    const html = renderToStaticMarkup(<Transcript events={events} />);

    expect(html).toContain('Read in this turn');
    expect(html).not.toContain('Waiting to be read');
    expect(html.indexOf('the suite is still running')).toBeLessThan(html.indexOf('use the other endpoint'));
    expect(html.indexOf('use the other endpoint')).toBeLessThan(html.indexOf('switching to the other endpoint'));
    expect(unreadSteersOf(events)).toEqual([]);
  });

  it('leaves a steer Orbit filed where its echo lands, whatever its state', () => {
    // A job's exit or a request's outcome is not the reader's to take back or send again; the
    // tray holds only what they typed.
    const events: RunEvent[] = [
      { seq: 1, type: 'user', turnId: 't1', payload: { text: 'from the other session', delivery: 'written', steer: true,
        sessionMessage: { fromSessionId: 'session-2', fromTitle: 'the other session' } } },
    ];
    expect(unreadSteersOf(events)).toEqual([]);
  });

  it('replaces the progress with the failure, not both', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          steerEvent(1, 't1', 'use the other endpoint'),
          deliveryEvent(2, 't1', 'failed', 'no turn is running'),
        ]}
      />,
    );

    expect(html).toContain('Not delivered');
    // The reason is the row's tooltip (Transcript.tips.test.tsx).
    expect(html).not.toContain('Sending…');
    expect(html).not.toContain('chat-steer-state');
  });

  it('restores the whole state from the durable events alone', () => {
    // What a refresh or a reconnect replays. Nothing here comes from the send that made it:
    // the local bubble is long gone, and the state has to survive in the transcript itself.
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          messageEvent(1, 't0', 'refactor the parser'),
          steerEvent(2, 't1', 'use the other endpoint'),
          deliveryEvent(3, 't1', 'acknowledged'),
        ]}
      />,
    );

    expect(html).toContain('use the other endpoint');
    expect(html).toContain('Read in this turn');
    // …and says nothing about the ordinary message it was steering, whose own reply reports it.
    expect(html.split('chat-steer-state').length - 1).toBe(1);
  });

  it('narrates nothing for an ordinary message', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          messageEvent(1, 't1', 'refactor the parser'),
          deliveryEvent(2, 't1', 'written'),
          deliveryEvent(3, 't1', 'acknowledged'),
        ]}
      />,
    );

    expect(html).not.toContain('chat-steer-state');
    expect(html).not.toContain('Read in this turn');
  });

  it('offers an undelivered message back to the composer', () => {
    const html = renderToStaticMarkup(
      <UndeliveredCtx.Provider value={() => {}}>
        <Transcript
          events={[
            steerEvent(1, 't1', 'use the other endpoint'),
            deliveryEvent(2, 't1', 'failed', 'claude stdin is closed'),
          ]}
        />
      </UndeliveredCtx.Provider>,
    );

    expect(html).toContain('Put back in the composer');
  });

  it('offers nothing where the reader could not send it anyway', () => {
    // The shared/public page and the static export leave the context null.
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          steerEvent(1, 't1', 'use the other endpoint'),
          deliveryEvent(2, 't1', 'failed', 'claude stdin is closed'),
        ]}
      />,
    );

    expect(html).toContain('Not delivered');
    expect(html).not.toContain('Put back in the composer');
  });

  it('says it at the end of the one row under the bubble, after the copy button and the time', () => {
    // One row, not two (owner, 2026-10-27): the state ends the row that holds copy · time. Those
    // wait for hover and the state does not, so the state keeps its place at the bubble's edge.
    const under = (events: RunEvent[], text: string) => {
      const doc = new JSDOM(renderToStaticMarkup(<Transcript events={events} />)).window.document;
      const wrap = [...doc.querySelectorAll('.chat-user-wrap')].find((el) => el.textContent?.includes(text))!;
      return {
        rows: [...wrap.children].slice(1).map((el) => el.className),
        row: [...wrap.querySelectorAll('.chat-user-meta > *')].map((el) => el.className),
      };
    };
    const at = (event: RunEvent): RunEvent => ({ ...event, ts: '2026-09-28T11:58:00.000Z' });

    expect(under([at(steerEvent(1, 't1', 'use the other endpoint')), deliveryEvent(2, 't1', 'acknowledged')], 'use the other endpoint'))
      .toEqual({ rows: ['chat-user-meta'], row: ['chat-copy', 'chat-time', 'chat-meta-sep', 'chat-steer-state'] });
    expect(under([at(steerEvent(1, 't1', 'use the other endpoint')), deliveryEvent(2, 't1', 'failed', 'no turn is running')], 'use the other endpoint'))
      .toEqual({ rows: ['chat-user-meta'], row: ['chat-copy', 'chat-time', 'chat-meta-sep', 'chat-undelivered'] });
    expect(under([at(messageEvent(1, 't1', 'refactor the parser'))], 'refactor the parser'))
      .toEqual({ rows: ['chat-user-meta'], row: ['chat-copy', 'chat-time'] });
  });
});

/**
 * Taking a steer back while nothing has read it (SteerWithdrawCtx). The runner says on the steer's
 * own `user` event whether its engine can drop it unread; the bubble offers it beside the state it
 * would undo, says "Withdrawing…" while the answer is out, and is gone once the engine dropped it.
 */
describe('a steer that can be taken back', () => {
  const withdrawable = (seq: number, turnId: string, text: string): RunEvent => ({
    seq,
    type: 'user',
    turnId,
    payload: { text, delivery: 'enqueued', steer: true, withdrawable: true },
  });
  // The reader's words with a wake the control plane appended to them: not the reader's alone, so
  // drawn where its echo lands rather than held in the tray — and still theirs to take back.
  const WAKE = [
    '<background-job-wake>',
    '  A background job you started with bg_run has news you were waiting for. It ended while you were working, so this message was added to the turn you are in:',
    '    bgj_5e1f0c2a9b7d｜job｜npm run build｜the release build',
    '      ended｜failed｜exit code 2',
    '      output /root/.orbit/runs/s/bgj_5e1f0c2a9b7d.output｜this covers bytes 0–120',
    '</background-job-wake>',
  ].join('\n');
  const withWake = (seq: number, turnId: string, text: string): RunEvent => ({
    seq,
    type: 'user',
    turnId,
    payload: { text: `${text}\n\n${WAKE}`, controlPlaneNote: `\n\n${WAKE}`, delivery: 'enqueued', steer: true, withdrawable: true },
  });
  const delivery = (seq: number, turnId: string, state: string): RunEvent => ({
    seq,
    type: 'user_delivery',
    payload: { turnId, delivery: state },
  });
  const handle = (over: Partial<SteerWithdrawHandle> = {}): SteerWithdrawHandle => ({
    withdraw: () => {},
    withdrawing: new Set(),
    withdrawn: new Set(),
    ...over,
  });
  const render = (events: RunEvent[], value: SteerWithdrawHandle | null = handle()) =>
    renderToStaticMarkup(
      <SteerWithdrawCtx.Provider value={value}>
        <Transcript events={events} />
      </SteerWithdrawCtx.Provider>,
    );

  it('tells the tray it can be taken back while it waits to be read, and draws nothing of it here', () => {
    const events = [withdrawable(1, 't1', 'then push it to main'), delivery(2, 't1', 'written')];
    expect(render(events)).not.toContain('then push it to main');
    expect(unreadSteersOf(events)).toMatchObject([{ turnId: 't1', delivery: 'written', withdrawable: true }]);
  });

  it('offers nothing once it is read', () => {
    const events = [withdrawable(1, 't1', 'go'), delivery(2, 't1', 'written'), delivery(3, 't1', 'acknowledged')];
    const read = render(events);
    expect(read).toContain('Read in this turn');
    expect(read).not.toContain('>Withdraw</button>');
    expect(unreadSteersOf(events)).toEqual([]);
  });

  it('offers Withdraw on a steer drawn where it landed, and nothing where nothing can be sent', () => {
    const events = [withWake(1, 't1', 'then push it to main'), delivery(2, 't1', 'written')];
    const html = render(events);
    expect(html).toContain('then push it to main');
    expect(html).toContain('>Withdraw</button>');
    expect(unreadSteersOf(events)).toEqual([]);
    expect(render(events, null)).not.toContain('>Withdraw</button>');
  });

  it('says Withdrawing… while the answer is out, with nothing to press twice', () => {
    const html = render([withWake(1, 't1', 'go on'), delivery(2, 't1', 'written')], handle({ withdrawing: new Set(['t1']) }));
    expect(html).toContain('Withdrawing…');
    expect(html).not.toContain('>Withdraw</button>');
  });

  it('draws nothing of a steer the engine dropped, and the tray lets it go', () => {
    const words = 'then push it to main';
    const events = [withdrawable(1, 't1', words), delivery(2, 't1', 'written'), delivery(3, 't1', 'withdrawn')];
    const dropped = render(events);
    expect(dropped).not.toContain(words);
    expect(dropped).not.toContain('chat-steer-state');
    expect(unreadSteersOf(events)).toEqual([]);
    // The server's word, ahead of the runner's: a steer drawn where it landed goes at once.
    const confirmed = render([withWake(1, 't1', words), delivery(2, 't1', 'written')], handle({ withdrawn: new Set(['t1']) }));
    expect(confirmed).not.toContain(words);
  });
});

/**
 * The same steer, delivered by codex instead of claude.
 *
 * Nothing about the bubble changes — one vocabulary, both engines (`lib/steerDelivery`) — but the
 * ORDER the events arrive in does. claude's runner opens the bubble the moment it accepts the
 * message, so it always starts at `enqueued` and walks forward. codex cannot: its steer is an RPC
 * whose answer and whose echo are read by different goroutines, and re-filing a message the
 * engine provably never read must leave no bubble behind at all (contract §4.7). So the `user`
 * event is held back until the FIRST KNOWN OUTCOME, and a codex steer's bubble is born at
 * whatever that outcome turned out to be — including, for a message that never landed, at the
 * failure itself.
 */
describe('a codex steer, whose bubble opens at whatever happened first', () => {
  const steerEvent = (seq: number, turnId: string, text: string, delivery: string): RunEvent => ({
    seq,
    type: 'user',
    turnId,
    payload: { text, delivery, steer: true },
  });
  const deliveryEvent = (seq: number, turnId: string, delivery: string, reason?: string): RunEvent => ({
    seq,
    type: 'user_delivery',
    payload: { turnId, delivery, ...(reason ? { reason, retryable: true } : {}) },
  });

  it('opens straight at delivering when codex took it before anything was said', () => {
    // `turn/steer` returned OK: codex has the message and the model has not read it yet. There
    // was never an `enqueued` event for this one, and the tray still has to read it correctly.
    const events = [steerEvent(1, 't1', 'use the other endpoint', 'written')];
    expect(renderToStaticMarkup(<Transcript events={events} />)).not.toContain('use the other endpoint');
    expect(unreadSteersOf(events)).toMatchObject([{ turnId: 't1', delivery: 'written' }]);
  });

  it('stays on delivering however long codex holds it before the model reads it', () => {
    // Measured at 31 seconds against codex 0.149.0 (contract §4.6): codex buffers a steer until
    // its next model request. Saying anything else for that stretch — "sent", or a failure —
    // would be reporting something that has not happened.
    const events = [
      steerEvent(1, 't1', 'use the other endpoint', 'written'),
      { seq: 2, type: 'assistant', payload: { text: 'still reading the logs' } },
    ];
    const html = renderToStaticMarkup(<Transcript events={events} />);

    expect(html).not.toContain('Read in this turn');
    expect(html).not.toContain('Not delivered');
    expect(unreadSteersOf(events)).toMatchObject([{ turnId: 't1', delivery: 'written' }]);
  });

  it('opens straight at sent when the echo beat the answer to the request', () => {
    // codex has been seen echoing a steer back before the response to it was observed, so
    // `acknowledged` can be the first word anyone says about the message.
    const html = renderToStaticMarkup(
      <Transcript events={[steerEvent(1, 't1', 'use the other endpoint', 'acknowledged')]} />,
    );

    expect(html).toContain('Read in this turn');
    expect(html).not.toContain('Sending…');
    expect(html).not.toContain('Waiting to be read');
  });

  it('opens as the failure it is when codex never took it', () => {
    // The refusals that never get as far as a record on the running turn — no active turn, a
    // turn that ended under it, a runner killed while holding it (§4.8) — carry the failure on
    // the `user` event itself. Without that the sender watches a bubble wait for nothing.
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          steerEvent(1, 't1', 'use the other endpoint', 'failed'),
          deliveryEvent(2, 't1', 'failed',
            'the runner stopped while this message was on its way into the running turn'),
        ]}
      />,
    );

    expect(html).toContain('Not delivered');
    expect(html).toContain('chat-undelivered');
    expect(html).not.toContain('Sending…');
    expect(html).not.toContain('chat-steer-state');
  });

  it('shows a re-filed steer once, as the ordinary message it became', () => {
    // A steer codex provably never read is un-filed back onto the same row and runs as the next
    // ordinary message (§4.7). That path publishes NOTHING — no `user`, no `user_delivery` —
    // precisely so the delivery that eventually runs the row writes the one bubble the message
    // ever gets. Two bubbles here, one of them stuck at "Sending…" forever, is what that buys.
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          { seq: 1, type: 'user', turnId: 't1', payload: { text: 'use the other endpoint', delivery: 'enqueued' } },
          deliveryEvent(2, 't1', 'acknowledged'),
        ]}
      />,
    );

    expect(html.split('use the other endpoint').length - 1).toBe(1);
    expect(html).not.toContain('chat-steer-state');
    expect(html).not.toContain('Sending…');
  });
});

describe('engine stderr', () => {
  const stderrEvent = (seq: number, stderr: string): RunEvent => ({
    seq,
    type: 'system',
    payload: { stderr },
  });

  it('renders a recoverable startup diagnostic as a warning, not a failed turn', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[{
          seq: 1,
          type: 'system',
          payload: {
            stderr:
              '2026-10-03T15:27:44.258Z ERROR codex_models_manager::manager: failed to refresh available models: 401 token_invalidated',
            diagnostic: {
              component: 'model_catalog',
              phase: 'startup',
              severity: 'ERROR',
              impact: 'degraded',
              recoverable: true,
              code: 'token_invalidated',
            },
          },
        }]}
      />,
    );

    expect(html).toContain('chat-notice');
    expect(html).toContain('data-diagnostic="true"');
    expect(html).toContain('data-phase="startup"');
    expect(html).toContain('Startup');
    expect(html).toContain('token_invalidated');
    expect(html).not.toContain('chat-error');
  });

  it('draws a trusted hooks.json as a check, not a warning', () => {
    const trusted = renderToStaticMarkup(
      <Transcript
        events={[{
          seq: 1,
          type: 'system',
          payload: { subtype: 'agy_hooks_trusted', notice: 'Trusted .agents/hooks.json (sha256 3f9a…c21e)' },
        }]}
      />,
    );
    expect(trusted).toContain('✓ Trusted .agents/hooks.json (sha256 3f9a…c21e)');
    expect(trusted).not.toContain('⚠');

    const other = renderToStaticMarkup(
      <Transcript events={[{ seq: 1, type: 'system', payload: { subtype: 'other', notice: 'Something to know' } }]} />,
    );
    expect(other).toContain('⚠ Something to know');

    // A line about a session this one created links to it.
    const child = '019fe1dd-3f39-7610-8e5d-507e36a4ea9c';
    const refused = renderToStaticMarkup(
      <Transcript events={[{ seq: 1, type: 'system', payload: { noticeKind: 'antigravity-session-refused', notice: 'It failed.', childSessionId: child } }]} />,
    );
    expect(refused).toMatch(new RegExp(`⚠ It failed\\. <a[^>]*href="/sessions/${encodeId(child)}"[^>]*>Open session</a>`));
  });

  it('recognizes the same recoverable diagnostic in an older persisted stderr event', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[{
          seq: 1,
          type: 'system',
          payload: {
            stderr:
              '2026-10-03T15:27:44.258Z ERROR codex_models_manager::manager: failed to refresh available models: unexpected status 401 Unauthorized: token_invalidated',
          },
        }]}
      />,
    );

    expect(html).toContain('chat-notice');
    expect(html).toContain('model_catalog');
    expect(html).not.toContain('chat-error');
  });

  it('folds repeated structured diagnostics without restoring the red error row', () => {
    const diagnostic = {
      component: 'mcp',
      phase: 'startup',
      severity: 'ERROR',
      impact: 'recoverable',
      recoverable: true,
      code: 'token_invalidated',
    };
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          {
            seq: 1,
            type: 'system',
            payload: { stderr: 'model refresh 401 request id: req_first', diagnostic },
          },
          {
            seq: 2,
            type: 'system',
            payload: { stderr: 'model refresh 401 request id: req_second', diagnostic },
          },
        ]}
      />
    );

    expect(html.split('chat-diagnostic"').length - 1).toBe(1);
    expect(html).toContain('×2');
    expect(html).not.toContain('chat-error');
  });

  it('keeps an explicitly fatal structured diagnostic on the error path', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[{
          seq: 1,
          type: 'system',
          payload: {
            stderr: 'app-server exited before initialize',
            diagnostic: {
              component: 'app_server',
              phase: 'startup',
              severity: 'ERROR',
              impact: 'fatal',
              recoverable: false,
              code: 'startup_failed',
            },
          },
        }]}
      />,
    );

    expect(html).toContain('chat-error');
    expect(html).toContain('data-impact="fatal"');
    expect(html).toContain('startup_failed');
  });

  // Codex logs a failed model-catalog refresh and keeps the catalog it had, so the turn goes on. It
  // retries on every later model request, so one session repeats the line.
  const refreshFailed = (ts: string, reason: string) =>
    `${ts} ERROR codex_models_manager::manager: failed to refresh available models: ${reason}`;
  const TIMED_OUT = 'request timed out'; // 2026-10-28, an iOS screenshot
  const CHILD_TIMEOUT = 'timeout waiting for child process to exit'; // 2026-08-12, web
  // What a current runner attaches to either line (runner-go `codexStderrDiagnostic`).
  const refreshTimeout = {
    component: 'model_catalog',
    severity: 'WARN',
    impact: 'degraded',
    recoverable: true,
    code: 'timeout',
  };

  it('renders a failed model-catalog refresh from a current runner as a notice', () => {
    for (const reason of [TIMED_OUT, CHILD_TIMEOUT]) {
      const html = renderToStaticMarkup(
        <Transcript
          events={[{
            seq: 1,
            type: 'system',
            payload: { stderr: refreshFailed('2026-10-28T15:13:06.979719Z', reason), diagnostic: refreshTimeout },
          }]}
        />,
      );

      expect(html).toContain('chat-notice chat-diagnostic');
      expect(html).toContain('model_catalog · timeout');
      expect(html).toContain(`failed to refresh available models: ${reason}`);
      expect(html).not.toContain('Startup');
      expect(html).not.toContain('chat-error');
    }
  });

  it('recognizes a failed model-catalog refresh in an older persisted stderr event', () => {
    for (const [reason, code] of [
      [TIMED_OUT, 'timeout'],
      [CHILD_TIMEOUT, 'timeout'],
      ['unexpected status 503 Service Unavailable', 'refresh_failed'],
    ]) {
      const html = renderToStaticMarkup(
        <Transcript events={[stderrEvent(1, refreshFailed('2026-08-12T15:31:40.112363Z', reason))]} />,
      );

      expect(html).toContain('chat-notice chat-diagnostic');
      expect(html).toContain(`model_catalog · ${code}`);
      expect(html).not.toContain('chat-error');
    }
  });

  it('folds every repeat of a failed refresh into one notice row with a count', () => {
    for (const [reason, times] of [[TIMED_OUT, 10], [CHILD_TIMEOUT, 3]] as const) {
      // The first half as an older runner stored them, the rest with the diagnostic after its upgrade.
      const events = Array.from({ length: times }, (_, i): RunEvent => {
        const stderr = refreshFailed(`2026-10-28T15:${13 + i}:06.979719Z`, reason);
        return { seq: i + 1, type: 'system', payload: i < times / 2 ? { stderr } : { stderr, diagnostic: refreshTimeout } };
      });
      const html = renderToStaticMarkup(<Transcript events={events} />);

      expect(html.split('chat-diagnostic"').length - 1).toBe(1);
      expect(html).toContain(`×${times}`);
      // The folded row's tip keeps the first stamp the engine wrote.
      expect(html).toMatch(/data-tip="2026-10-28T15:13:06\.979719Z/);
      expect(html).not.toContain('chat-error');
    }
  });

  it('keeps an unrelated ERROR line red', () => {
    // A timeout logged by anything but the catalog refresh can be the turn's own failure.
    const html = renderToStaticMarkup(
      <Transcript
        events={[stderrEvent(1, '2026-10-28T15:13:07.112233Z ERROR codex_core::codex: stream error: request timed out')]}
      />,
    );

    expect(html.split('chat-error"').length - 1).toBe(1);
    expect(html).toContain('data-level="ERROR"');
    expect(html).not.toContain('chat-notice');
  });

  // Claude Code prints this whenever an auth token is in its environment — i.e. on every
  // session of every configured provider, whose API key Orbit injects that way.
  it('drops the connectors notice Orbit’s own env injection provokes', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(
            1,
            '⚠ claude.ai connectors are disabled because ANTHROPIC_API_KEY or another auth ' +
              'source is set and takes precedence over your claude.ai login · Unset it to load ' +
              "your organization's connectors\n",
          ),
        ]}
      />,
    );

    expect(html).not.toContain('connectors are disabled');
    expect(html).not.toContain('chat-error');
  });

  // And this once per request it issues — the provider's model id is not in the CLI's built-in
  // table — including the internal request that names its own resume entry. Six DeepSeek sessions
  // here carry a red row per turn from it.
  it('drops the unrecognized-model notice the provider’s model id provokes', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(1, '[claude-code:unrecognized_model] {"model":"deepseek-v4-pro","query_source":"sdk"}\n'),
          stderrEvent(
            2,
            '[claude-code:unrecognized_model] ' +
              '{"model":"deepseek-v4-pro","query_source":"generate_session_title"}\n',
          ),
        ]}
      />,
    );

    expect(html).not.toContain('unrecognized_model');
    expect(html).not.toContain('chat-error');
  });

  it('still shows stderr that explains why a runtime failed', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[stderrEvent(1, 'No conversation found with session ID: abc\n')]} />,
    );

    expect(html).toContain('No conversation found with session ID: abc');
  });

  it('renders an apply_patch failure as a compact card with the file and reason', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(
            1,
            '2026-09-29T23:52:33.303654Z ERROR codex_core::tools::router: ' +
              'error=apply_patch verification failed: invalid patch: multiple operations target ' +
              '/root/.orbit/worktrees/session/scripts/check-pages-links.mjs\n',
          ),
        ]}
      />,
    );

    expect(html).toContain('chat-error-card');
    expect(html).toContain('apply_patch');
    expect(html).toContain('scripts/check-pages-links.mjs');
    expect(html).toContain('Invalid patch: multiple operations target');
    expect(html).toContain('Show full log');
    expect(html).not.toContain('chat-error-card-log');
  });

  it('renders a codex router error as a compact tool row', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(
            1,
            '2026-10-01T11:53:04.032027Z ERROR codex_core::tools::router: ' +
              'error=view_image.detail only supports `high` or `original`; omit `detail` for ' +
              'default high resized behavior, got `low`',
          ),
        ]}
      />,
    );

    expect(html).toContain('chat-error-card');
    expect(html).toContain('view_image');
    expect(html).toContain('Failed');
    expect(html).toContain('view_image.detail only supports');
    expect(html).not.toContain('chat-error-text');
  });

  it('folds multiline apply_patch stderr into one collapsed card', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(
            1,
            '2026-09-29T23:54:05.014653Z ERROR codex_core::tools::router: ' +
              'error=apply_patch verification failed: Failed to find expected lines in ' +
              '/root/.orbit/worktrees/session/site/assets/README.md:\n',
          ),
          stderrEvent(2, 'The HTML uses `data-asset-slot` attributes for future screenshots/GIFs so swapping media does not change the information'),
          stderrEvent(3, 'architecture. Do not add third-party tracking pixels without an explicit privacy review.'),
        ]}
      />,
    );

    expect(html.split('chat-error-card"').length - 1).toBe(1);
    expect(html).toContain('site/assets/README.md');
    expect(html).toContain('Expected lines not found');
    expect(html).not.toContain('The HTML uses');
    expect(html).not.toContain('chat-error-card-log');
  });

  it('keeps an apply_patch stderr failure inside the surrounding steps line', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          { seq: 1, type: 'tool_use', payload: { id: 't1', name: 'Bash', input: { command: 'pwd' } } },
          { seq: 2, type: 'tool_result', payload: { toolUseId: 't1', content: '/root/orbit' } },
          { seq: 3, type: 'tool_use', payload: { id: 't2', name: 'apply_patch', input: { files: ['/repo/README.md'] } } },
          stderrEvent(
            4,
            '2026-09-29T23:54:05.014653Z ERROR codex_core::tools::router: ' +
              'error=apply_patch verification failed: Failed to find expected lines in ' +
              '/root/.orbit/worktrees/session/site/assets/README.md:',
          ),
          stderrEvent(8, 'The transcript\'s tool-call rendering: the folded/expandable card row, its semantic body (command /'),
          { seq: 9, type: 'tool_use', payload: { id: 't3', name: 'Bash', input: { command: 'git status' } } },
          { seq: 10, type: 'tool_result', payload: { toolUseId: 't3', content: 'clean' } },
        ]}
      />,
    );

    expect(html).toContain('Ran 2 shell commands, edited 1 file');
    expect(html).toContain(' · 1 failed');
    expect(html).not.toContain('chat-error-card');
    // The expected source line belongs to the failed call's expandable result, not a second red row.
    expect(html).not.toContain("The transcript's tool-call rendering");
  });

  it('folds an unnamed function-argument failure into the latest unresolved tool', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          { seq: 1, type: 'tool_use', payload: { id: 't1', name: 'mcp__orbit__task_create', input: { title: 'Ship it' } } },
          stderrEvent(2, 'error=failed to parse function arguments: unknown field `question`, expected `title` or `options` at line 1 column 174'),
          { seq: 3, type: 'tool_use', payload: { id: 't2', name: 'Bash', input: { command: 'echo done' } } },
          { seq: 4, type: 'tool_result', payload: { toolUseId: 't2', content: 'done' } },
        ]}
      />,
    );

    expect(html).toContain('Create task');
    expect(html).toContain('chat-tool-status err');
    expect(html).not.toContain('chat-error');
    expect(html).not.toContain('error=failed to parse function arguments');
  });

  it('uses a compact generic failure card when no tool call can be correlated', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[stderrEvent(1, 'error=failed to parse function arguments: unknown field `question`')]} />,
    );

    expect(html).toContain('chat-error-card');
    expect(html).toContain('Tool call');
    expect(html).toContain('failed to parse function arguments');
    expect(html).not.toContain('chat-error-text');
  });

  // codex colours its stderr with tracing's ANSI layer. The ESC byte is invisible in HTML, so
  // an unstripped line reads as "[2m…[0m [31mERROR[0m" — every log line wrapped in garbage.
  const codexLine = (ts: string, message: string) =>
    `\x1b[2m${ts}\x1b[0m \x1b[31mERROR\x1b[0m \x1b[2mcodex_core::util\x1b[0m\x1b[2m:\x1b[0m ${message}\n`;
  const MISSING_OUTPUT = 'Custom tool call output is missing for call id: call_5zNG2';

  it('strips the ANSI colouring off an engine’s log line', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[stderrEvent(1, codexLine('2026-08-12T15:31:40.112363Z', MISSING_OUTPUT))]} />,
    );

    expect(html).toContain(MISSING_OUTPUT);
    expect(html).not.toContain('[31m');
    expect(html).not.toContain('[0m');
  });

  // The stamp, level and module are ~60 characters of the engine's own bookkeeping in front of
  // the sentence a person is meant to read. The row leads with the sentence; the raw line stays
  // reachable in the tooltip, and the level it was logged at drives the row's tone instead of
  // every engine log line reading as a failed turn.
  it('leads with the message and keeps the log preamble in the tooltip', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[stderrEvent(1, codexLine('2026-08-12T15:31:40.112363Z', MISSING_OUTPUT))]} />,
    );

    expect(html).toContain(`>${MISSING_OUTPUT}<`);
    expect(html).toContain('data-level="ERROR"');
    // The raw line is the row's tooltip (Transcript.tips.test.tsx).
  });

  it('carries a warning at its own level rather than as an error', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[stderrEvent(1, '2026-08-14T14:31:13.780609Z WARN codex_app_server: sandbox is degraded\n')]}
      />,
    );

    expect(html).toContain('data-level="WARN"');
    expect(html).toContain('sandbox is degraded');
  });

  // "See the sandbox prerequisites: https://…" is advice you are meant to follow.
  it('links a URL the engine logged', () => {
    const url = 'https://developers.openai.com/codex/concepts/sandboxing#prerequisites';
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(
            1,
            `2026-08-14T14:31:13.780609Z ERROR codex_app_server: Codex could not find bubblewrap on PATH. See ${url}. Codex will use the bundled bubblewrap in the meantime.\n`,
          ),
        ]}
      />,
    );

    expect(html).toContain(`href="${url}"`);
    expect(html).toContain('in the meantime.');
  });

  // A line with no tracing preamble is the runner's own account of why the turn failed — it must
  // not be quietened along with the engines' log chatter.
  it('leaves an unprefixed runner line loud', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[stderrEvent(1, 'No conversation found with session ID: abc\n')]} />,
    );

    expect(html).not.toContain('data-level');
    expect(html).toContain('✖');
  });

  // The same complaint is re-logged on every request for the rest of the conversation — 217
  // times in the session this came from, one per turn, between the turns doing the work.
  it('folds a re-logged line into one row with a count', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(1, codexLine('2026-08-12T15:31:40.112363Z', MISSING_OUTPUT)),
          stderrEvent(2, codexLine('2026-08-12T15:32:38.753979Z', MISSING_OUTPUT)),
          stderrEvent(3, codexLine('2026-08-12T15:33:47.965544Z', MISSING_OUTPUT)),
        ]}
      />,
    );

    expect(html.split('chat-error"').length - 1).toBe(1);
    expect(html).toContain('×3');
  });

  it('keeps a row per distinct line, and shows no count for a line seen once', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(1, codexLine('2026-08-12T15:31:40.112363Z', MISSING_OUTPUT)),
          stderrEvent(2, codexLine('2026-08-12T15:32:38.753979Z', 'Another failure, seen once')),
        ]}
      />,
    );

    expect(html.split('chat-error"').length - 1).toBe(2);
    expect(html).toContain('Another failure, seen once');
    expect(html).not.toContain('chat-error-repeat');
  });

  // A retry loop prints the same refusal once per attempt — e.g. six identical
  // root/sudo refusals, one per respawn. Each attempt is its own error row: the fold is
  // per engine run, and a `resumed` event starts a new run.
  it('gives a re-logged line its own row after a resume (one error per retry)', () => {
    const resumed = (seq: number, attempt: number): RunEvent => ({
      seq,
      type: 'system',
      payload: { subtype: 'resumed', attempt },
    });
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          stderrEvent(1, codexLine('2026-08-12T15:31:40.112363Z', MISSING_OUTPUT)),
          resumed(2, 1),
          stderrEvent(3, codexLine('2026-08-12T15:32:38.753979Z', MISSING_OUTPUT)),
          resumed(4, 2),
          stderrEvent(5, codexLine('2026-08-12T15:33:47.965544Z', MISSING_OUTPUT)),
        ]}
      />,
    );

    expect(html.split('chat-error"').length - 1).toBe(3);
    expect(html).not.toContain('chat-error-repeat');
  });

  // Codex's sandbox setup asks for the system bubblewrap and falls back to its bundled copy
  // (docs/mocks/codex-sandbox-fix-with-agent): a degraded sandbox, not a failed turn, with the
  // agent that installs it under the row.
  const BUBBLEWRAP =
    'Codex could not find bubblewrap on PATH. Install bubblewrap with your OS package manager. See the sandbox prerequisites: ' +
    'https://developers.openai.com/codex/concepts/sandboxing#prerequisites. Codex will use the bundled bubblewrap in the meantime.';
  const bubblewrapEvent = (seq = 1): RunEvent => ({
    seq,
    type: 'system',
    payload: {
      stderr: `2026-08-14T14:31:13.780609Z ERROR codex_app_server: ${BUBBLEWRAP}\n`,
      diagnostic: {
        component: 'sandbox', phase: 'startup', severity: 'WARN', impact: 'degraded', recoverable: true, code: 'bubblewrap_missing',
      },
    },
  });
  const readyFix: RunnerAgentFix = {
    workspaceId: 'w1', workspaceName: 'orbit-develop', engine: 'codex', engineName: 'Codex', blocked: null, fixing: [], handled: [],
  };
  const sandbox = (fix: RunnerAgentFix, extra: { start?: () => void; starting?: boolean } = {}) =>
    renderToStaticMarkup(
      <SandboxFixCtx.Provider value={{ fix, start: extra.start ?? (() => {}), starting: extra.starting ?? false }}>
        <Transcript events={[bubblewrapEvent()]} />
      </SandboxFixCtx.Provider>,
    );

  it('draws the missing bubblewrap as a warning with the agent that installs it', () => {
    const html = sandbox(readyFix);

    expect(html).toContain('chat-notice chat-diagnostic');
    expect(html).toContain('Startup · sandbox · bubblewrap_missing');
    expect(html).not.toContain('chat-error');
    expect(html).toContain('Fix with an agent');
    expect(html).toContain('Starts a session in orbit-develop on this machine, with Codex.');
  });

  it('recognizes the same warning in an older persisted stderr event', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[stderrEvent(1, `2026-08-14T14:31:13.780609Z ERROR codex_app_server: ${BUBBLEWRAP}\n`)]} />,
    );

    expect(html).toContain('chat-notice chat-diagnostic');
    expect(html).toContain('Startup · sandbox · bubblewrap_missing');
    expect(html).not.toContain('chat-error');
  });

  it('gives the button way to the agent at work, then to the one that finished', () => {
    const fixing = sandbox({
      ...readyFix,
      fixing: [{ kind: 'sandboxMissing', engine: 'codex', sessionId: 's1', workspaceId: 'w1', workspaceName: 'orbit-develop' }],
    });
    expect(fixing).toContain('An agent is fixing this in orbit-develop');
    expect(fixing).toContain('sessions/s1');
    expect(fixing).not.toContain('Fix with an agent');

    const handled = sandbox({
      ...readyFix,
      handled: [{ kind: 'sandboxMissing', engine: 'codex', sessionId: 's2', workspaceId: 'w1', workspaceName: 'orbit-develop', status: 'SUCCEEDED' }],
    });
    expect(handled).toContain('Fixed by an agent in orbit-develop');
    expect(handled).toContain('sessions/s2');
    expect(handled).not.toContain('Fix with an agent');
  });

  it('holds the button, and says why, when no agent can start', () => {
    const html = sandbox({
      ...readyFix,
      engine: 'claude',
      engineName: 'Claude Code',
      blocked: { code: 'engineSignedOut', message: 'An agent can’t run here: orbit-develop uses Claude Code, which is signed out on this machine.' },
    });

    expect(html).toContain('disabled');
    expect(html).toContain('An agent can');
    expect(html).toContain('signed out on this machine.');
    expect(html).toContain('Sign in to Claude Code on the machine page to use this.');
  });

  it('starts the agent on a press', async () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(dom.window.document.getElementById('root')!);
    const start = vi.fn();
    try {
      await act(async () => {
        root.render(
          <SandboxFixCtx.Provider value={{ fix: readyFix, start, starting: false }}>
            <Transcript events={[bubblewrapEvent()]} />
          </SandboxFixCtx.Provider>,
        );
      });
      const button = [...dom.window.document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Fix with an agent'),
      );
      expect(button, 'the warning drew no Fix with an agent button').toBeTruthy();
      await act(async () => button!.click());
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      vi.unstubAllGlobals();
    }
  });
});

describe('Orbit write tool cards', () => {
  // Once an approval is decided, this row is all that survives of it. A folded
  // `task_create_batch ✓` records that a decision happened and nothing about what was decided.
  const toolEvent = (name: string, input: unknown): RunEvent => ({
    seq: 1,
    type: 'tool_use',
    payload: { id: 't1', name, input },
  });

  it("draws the owner's Chat about this reply to a card as their message, not inside the call", () => {
    const fixture = JSON.parse(
      readFileSync(resolve(__dirname, '../../../shared/src/owner-chat-reply.fixture.json'), 'utf8'),
    ) as { writerWords: string; cases: { result: string }[] };
    for (const name of ['mcp__orbit__project_create', 'mcp__orbit__runner_delete']) {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <Transcript
            events={[
              toolEvent(name, { title: 'Move the database' }),
              {
                seq: 2,
                type: 'tool_result',
                payload: { toolUseId: 't1', content: [{ type: 'text', text: fixture.cases[0].result }] },
              },
            ]}
          />
        </MemoryRouter>,
      );
      // Its own bubble, as anything else they type is, and never folded into a steps line (where
      // the native client used to leave it, under "Used tool").
      expect(html).toContain('chat-msg chat-user');
      expect(html).toContain(fixture.writerWords);
      expect(html).not.toContain('Not done yet, and not a no');
    }
  });

  it("draws the owner's words from the chat receipt an engine records in place of the text", () => {
    // Claude Code and Codex record a result's structuredContent, the runner's receipt, instead of its
    // text; a chat's receipt carries the same reply as its `text`.
    const fixture = JSON.parse(
      readFileSync(resolve(__dirname, '../../../shared/src/owner-chat-reply.fixture.json'), 'utf8'),
    ) as { writerWords: string; cases: { name: string; result: string }[] };
    const receipt = fixture.cases.find((c) => c.name === 'the receipt an engine shows in place of the text')!.result;
    for (const content of [receipt, [{ type: 'text', text: receipt }]]) {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <Transcript
            events={[
              toolEvent('mcp__orbit__project_create', { title: 'Move the database' }),
              { seq: 2, type: 'tool_result', payload: { toolUseId: 't1', content } },
            ]}
          />
        </MemoryRouter>,
      );
      expect(html).toContain('chat-msg chat-user');
      expect(html).toContain(fixture.writerWords);
    }
  });

  it('says what a single create wrote, by name', () => {
    // One size down from the batch: the row names the task and carries its description, instead of
    // falling through to `orbit · task_create` over a dump of the call's own JSON.
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create', {
              title: '修复登录跳转',
              description: '登录后落在 **/404**。',
              acceptanceCriteria: '落在 /home',
            }),
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('Create task');
    expect(html).toContain('修复登录跳转');
    expect(html).not.toContain('mcp__orbit__task_create');
    // The description stays behind the row's own fold: unlike the batch, the thing a reader would
    // otherwise lose — which task this was — is already on the row as its summary, and a description
    // written for the executing agent runs to thousands of characters.
    expect(html).not.toContain('登录后落在');
  });

  it('says what a batch created and what shape it had', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create_batch', {
              tasks: [
                { title: '准备分片清单', ref: 'r' },
                { title: '分片 A', ref: 'a', dependsOnRefs: ['r'] },
                { title: '分片 B', ref: 'b', dependsOnRefs: ['r'] },
              ],
            }),
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('Create tasks');
    expect(html).toContain('2 in parallel after 1');
    expect(html).not.toContain('mcp__orbit__task_create_batch');
    // Unfolded on sight: the shape is on the row, but the titles are the write, and a reader
    // scrolling a settled turn has no other place to find them. The picture above them is the
    // project page's canvas, which a server render never resolves (`BatchGraph`), so what this
    // render has of the row is the half that is always there.
    expect(html).toContain('准备分片清单');
    expect(html).toContain('tool-batch');
  });

  // The batch tool answers with every field of every row it wrote. Folded, nobody saw it; open by
  // default, it is several hundred lines of JSON restating the list right above it.
  it('does not print the batch result back as JSON', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create_batch', { tasks: [{ title: '分片 A' }] }),
            {
              seq: 2,
              type: 'tool_result',
              payload: {
                toolUseId: 't1',
                content: JSON.stringify([{ id: '34BchKpoLd', title: '分片 A', ownerId: '2p7QMFOw', status: 'OPEN' }]),
              },
            },
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('分片 A');
    expect(html).not.toContain('ownerId');
    expect(html).not.toContain('chat-result');
  });

  // Dropping the echo must not drop the one payload that says something the card cannot.
  it('still shows a failed batch what went wrong', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create_batch', { tasks: [{ title: '分片 A', dependsOnRefs: ['r'] }] }),
            {
              seq: 2,
              type: 'tool_result',
              payload: { toolUseId: 't1', content: 'unknown ref "r"', isError: true },
            },
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('unknown ref');
    expect(html).toContain('chat-result');
  });

  // A failed Orbit receipt starts with ~18 lines of metadata (receiptVersion, approval, idempotency)
  // before `error`, so dumping the raw JSON into a 12-line <Pre> hid the failure reason completely.
  it('surfaces the failure reason from a failed Orbit receipt without hiding it behind JSON metadata', () => {
    const receipt = JSON.stringify(
      {
        receiptVersion: 1,
        ok: false,
        outcome: 'invalid',
        operation: 'task_create_batch',
        action: 'create',
        entityType: 'task',
        id: null,
        status: null,
        changedFields: [],
        approval: { required: false, kind: 'card', outcome: 'not_asked' },
        idempotency: { kind: 'none' },
        error: {
          code: 'INVALID_ARGUMENTS',
          message: 'task_create_batch was not sent, and nothing was written or asked: "tasks" is required.',
          retryable: false,
          retry: 'fix_input',
        },
      },
      null,
      2,
    );
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create_batch', { tasks: [{ title: '分片 A' }] }),
            {
              seq: 2,
              type: 'tool_result',
              payload: { toolUseId: 't1', content: receipt, isError: true },
            },
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('INVALID_ARGUMENTS');
    expect(html).toContain('task_create_batch was not sent, and nothing was written or asked');
    expect(html).toContain('Show raw receipt');
    expect(html).not.toContain('&quot;receiptVersion&quot;');
  });

  // A batch's titles are written out in full, whatever the glyphs cost: the picture above them is
  // the project page's canvas, whose cards wrap a title rather than clipping it — the hand-rolled
  // SVG that had to budget title width in half-ems is gone.
  it('writes every title out in full, wide glyphs included', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create_batch', {
              tasks: [
                { title: '一二三四五六七八九十壹贰叁肆伍', ref: 'r' },
                { title: 'twenty characters ok', ref: 'a', dependsOnRefs: ['r'] },
              ],
            }),
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('一二三四五六七八九十壹贰叁肆伍');
    expect(html).toContain('twenty characters ok');
  });

  // Fifty is a legal batch (TASK_BATCH_CREATE_MAX) and fifty unfolded rows is a wall dropped into
  // the middle of a turn. Past the ceiling the card goes back to being a card.
  it('leaves an oversized batch folded', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create_batch', {
              tasks: Array.from({ length: 13 }, (_, n) => ({ title: `分片 ${n}` })),
            }),
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('13 independent tasks');
    expect(html).not.toContain('分片 0');
  });

  // Antigravity streams call_mcp_tool parameters as a display subset where nested objects inside
  // `tasks` can arrive as null; the transcript must still render instead of crashing the page.
  it('renders a batch whose task entries arrived as null without crashing', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create_batch', {
              tasks: [null, null, null],
            }),
            {
              seq: 2,
              type: 'tool_result',
              payload: {
                toolUseId: 't1',
                content: 'Created 3 tasks',
              },
            },
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('Create tasks');
    expect(html).toContain('>3<');
    expect(html).not.toContain('tool-batch');
  });

  it('renders valid task entries when a batch mixes null and task objects', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Transcript
          events={[
            toolEvent('mcp__orbit__task_create_batch', {
              tasks: [null, { title: 'A1: Spike', ref: 'a1' }, { title: 'A2: Spec', ref: 'a2', dependsOnRefs: ['a1'] }],
            }),
          ]}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('Create tasks');
    expect(html).toContain('a chain of 2');
    expect(html).toContain('A1: Spike');
    expect(html).toContain('A2: Spec');
  });

  it('names a restructure by its reason rather than its JSON', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ExportCtx.Provider value={'html' as never}>
        <Transcript
          events={[
            toolEvent('mcp__orbit__tasklist_propose_dag', {
              listId: 'l1',
              note: '把 WARC 转换拆开并行跑',
              ops: [{ op: 'remove', taskId: 'a', dependsOnTaskId: 'b' }],
            }),
          ]}
        />
        </ExportCtx.Provider>
      </MemoryRouter>,
    );

    expect(html).toContain('Restructure dependencies');
    expect(html).toContain('把 WARC 转换拆开并行跑');
  });

  it('still falls back to the generic card for any other MCP tool', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ExportCtx.Provider value={'html' as never}>
          <Transcript events={[toolEvent('mcp__orbit__task_get', { taskId: 'x' })]} />
        </ExportCtx.Provider>
      </MemoryRouter>,
    );

    expect(html).toContain('orbit · task_get');
  });
});

describe('injected context in a user bubble', () => {
  // The runner echoes what it was *given*, so anything delivery appended lands inside the
  // person's own bubble looking like they typed it. Found on the deployed stack, not in a test.
  // These events carry the note the apiserver records beside the echo (`controlPlaneNote`), which
  // is the only thing that tells what was appended apart; an event without one is drawn exactly as
  // echoed (Transcript.controlPlaneNote.test.tsx).
  const CONDITIONS = `<list-conditions>
  这个列表的协调会话。
</list-conditions>`;
  const appended = `\n\n${CONDITIONS}`;
  const userEvent = (text: string, controlPlaneNote?: string): RunEvent => ({
    seq: 1,
    type: 'user',
    payload: controlPlaneNote === undefined ? { text } : { text, controlPlaneNote },
  });

  it('keeps the appended block out of the bubble body', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[userEvent(`把这个项目协调起来${appended}`, appended)]} />,
    );

    // Over the whole markup: the block is nowhere in it — not in the body, and not in an
    // attribute either, where it used to ride as a tooltip.
    expect(html).toContain('把这个项目协调起来');
    expect(html).not.toContain('list-conditions');
    expect(html).not.toContain('的协调会话');
  });

  it('omits the appended note from both the live transcript and the export', () => {
    const events = [userEvent(`Keep this project coordinated${appended}`, appended)];
    const html = renderToStaticMarkup(<Transcript events={events} />);
    const exported = renderToStaticMarkup(
      <ExportCtx.Provider value={{ images: new Map() }}>
        <Transcript events={events} live={false} />
      </ExportCtx.Provider>,
    );
    for (const markup of [html, exported]) {
      expect(markup).toContain('Keep this project coordinated');
      expect(markup).not.toContain('Orbit attached');
      expect(markup).not.toContain('chat-injected');
      expect(markup).not.toContain('list-conditions');
      expect(markup).not.toContain('的协调会话');
    }
  });

  it('leaves a message nobody appended to completely alone', () => {
    const html = renderToStaticMarkup(<Transcript events={[userEvent('把 WARC 拆开并行跑')]} />);

    expect(html).toContain('把 WARC 拆开并行跑');
    expect(html).not.toContain('Orbit attached');
  });

  // Owner rule 2026-11-16: a turn whose only text was injected is nobody's message — the From Orbit line in the
  // agent's stream (OrbitEventLine), naming the block, never the reader's bubble.
  it('draws a message whose only text was injected as the From Orbit line, with nothing to copy', () => {
    const html = renderToStaticMarkup(<Transcript events={[userEvent(appended, appended)]} />);

    expect(html).toContain('From Orbit');
    expect(html).toContain('list conditions');
    expect(html).not.toContain('chat-user');
    expect(html).not.toContain('aria-label="Copy message"');
  });
});

describe('transcript Markdown links', () => {
  it('opens ordinary links in a new tab without exposing the opener', () => {
    const html = renderToStaticMarkup(<MD>[Orbit](https://example.com/docs)</MD>);

    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('keeps a relative app link in the same tab even without router context', () => {
    // Standalone transcript export renders outside BrowserRouter. It still needs a usable link,
    // just without making React Router context a requirement of the static render.
    const html = renderToStaticMarkup(<MD>[Task](/tasks/task-1?view=activity#latest)</MD>);

    expect(html).toContain('href="/tasks/task-1?view=activity#latest"');
    expect(html).not.toContain('target="_blank"');
  });

  it('routes a #-reference instead of leaving the blanked href react-markdown produces', () => {
    // react-markdown's urlTransform strips any scheme off its allow-list, which left href="" —
    // and an empty href in an SPA reloads the page on click.
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <MD>{`[FineWeb CC-MAIN-2025-26](orbit-list:${LIST_UUID})`}</MD>
      </MemoryRouter>,
    );

    expect(html).toContain(`href="/lists/${LIST_B62}"`);
    expect(html).toContain('FineWeb CC-MAIN-2025-26');
    expect(html).not.toContain('href=""');
  });

  it('routes the session and project references an agent writes instead of a bare id', () => {
    // The shape runner-go's agent instructions ask for when a reply names Orbit things.
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <MD>{`Filed under [Unify ids](orbit-project:${LIST_B62}); [the session running it](orbit-session:${LIST_UUID}) is on it.`}</MD>
      </MemoryRouter>,
    );

    expect(html).toContain(`href="/projects/${LIST_B62}"`);
    expect(html).toContain(`href="/sessions/${LIST_B62}"`);
    expect(html).toContain('the session running it');
    expect(html).not.toContain('href=""');
  });

  it('shows the title, not the id, for a task title carrying its own brackets', () => {
    // The composer escapes them; this is the other half of that contract, and the shape every
    // task title in this deployment has.
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <MD>{`[\\[W 009/250\\] 000_00008.parquet](orbit-task:${LIST_UUID})`}</MD>
      </MemoryRouter>,
    );

    expect(html).toContain('[W 009/250] 000_00008.parquet');
    expect(html).not.toContain(LIST_UUID);
  });

  it('leaves an unparseable reference inert rather than throwing inside the renderer', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <MD>{'[x](orbit-task:not-an-id)'}</MD>
      </MemoryRouter>,
    );

    expect(html).toContain('>x<');
    expect(html).not.toContain('/tasks/');
  });
});

// `MD breaks` is the renderer for hand-laid-out text: composer messages and the task
// panel's Description. Both used to be shown pre-wrapped, so formatting has to render
// *and* the author's own line breaks have to survive.
describe('hand-typed Markdown', () => {
  it('renders the markup while keeping single newlines as line breaks', () => {
    const html = renderToStaticMarkup(
      <MD breaks>{'## Goal\nMake `tdp-prose` render\nKeep this on its own row\n- one\n- two'}</MD>,
    );

    expect(html).toContain('<h2>Goal</h2>');
    expect(html).toContain('<code><span class="code-word">tdp-prose</span></code>');
    expect(html).toContain('<li>one</li>');
    // The two adjacent prose lines are one paragraph — without hard breaks CommonMark
    // would join them with a space.
    expect(html).toContain('render<br/>');
  });
});

// A tag on a line of its own — `<background-jobs>`, `<list-conditions …>` — opens a CommonMark HTML
// block, and MD, which has no rehype-raw, shows that block as its source text. `.md` resets
// white-space to normal so the newlines Markdown puts between blocks do not open up blank lines,
// and that reset ran the block's own lines and indentation together into one line of words — on
// exactly the message where someone pasted the block to ask what it is. Asked the way
// ApprovalPanel.questionWrap.test.tsx asks it: the rendered bubble under the whole index.css, and
// the white-space a CSS engine resolves for the element holding the block.
describe('a tag block typed into a user bubble', () => {
  const BLOCK = '<background-jobs>\n  你不在的时候结束了：\n    bgj_x｜job｜npm run build\n</background-jobs>';
  /** Under these a line break is a line break on screen and leading spaces stay; `pre-line` keeps
   *  the breaks but collapses the indentation, and `normal` collapses both. */
  const KEEPS_BREAKS_AND_INDENTATION = ['pre-wrap', 'pre', 'break-spaces'];

  const stylesheet = (): string => {
    // The web suite runs from `src/web`; a runner invoking vitest from the repo root does not.
    const found = ['src/index.css', 'src/web/src/index.css']
      .map((each) => resolve(process.cwd(), each))
      .find(existsSync);
    if (!found) throw new Error(`index.css not found from ${process.cwd()}`);
    return readFileSync(found, 'utf8');
  };

  it('keeps its lines and indentation on screen, in the person’s own bubble, with nothing attached', () => {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
    const { document } = dom.window;
    const style = document.createElement('style');
    style.textContent = stylesheet();
    document.head.appendChild(style);
    document.body.innerHTML = renderToStaticMarkup(
      <Transcript events={[{ seq: 1, type: 'user', payload: { text: `这是什么？\n\n${BLOCK}` } }]} />,
    );

    // Found by what it says rather than by a class this file assumed: the innermost element holding it.
    const holders = [...document.querySelectorAll('*')].filter((el) => el.textContent?.includes(BLOCK));
    const holder = holders.find((el) => !holders.some((other) => other !== el && el.contains(other)));
    expect(holder, `the block is not in the render verbatim:\n${document.body.innerHTML}`).toBeTruthy();

    // The render carries the breaks and the indentation; the stylesheet decides whether anyone sees them.
    expect(KEEPS_BREAKS_AND_INDENTATION).toContain(dom.window.getComputedStyle(holder!).whiteSpace);

    // Still the person's own words: in their bubble, not taken for something Orbit attached.
    expect(holder!.closest('.chat-user')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Orbit attached');
  });
});

// Claude's Bash calls carry a prose `description` that fills the folded row; Codex's carry none
// and wrap the command in `/bin/bash -lc "…"`, so its rows used to read as a bare "Bash".
describe('Bash folded row', () => {
  const bashRow = (input: Record<string, unknown>) =>
    renderToStaticMarkup(
      <ExportCtx.Provider value={'html' as never}>
        <Transcript events={[{ seq: 1, type: 'tool_use', payload: { id: 't1', name: 'Bash', input } }]} />
      </ExportCtx.Provider>,
    );

  it('falls back to the command when the runtime sends no description', () => {
    const html = bashRow({ command: `/bin/bash -lc "orbit task get 'x' --json"` });

    expect(html).toContain('<span class="chat-tool-summary mono">orbit task get &#x27;x&#x27; --json</span>');
  });

  it('still prefers the description when there is one', () => {
    const html = bashRow({ command: 'grep -rn x src/', description: 'Find x' });

    expect(html).toContain('<span class="chat-tool-summary">Find x</span>');
  });
});

describe('Edit card', () => {
  const editRow = (input: Record<string, unknown>) =>
    renderToStaticMarkup(
      <ExportCtx.Provider value={'html' as never}>
        <Transcript events={[{ seq: 1, type: 'tool_use', payload: { id: 't1', name: 'Edit', input } }]} />
      </ExportCtx.Provider>,
    );

  it('opens onto the diff it was given', () => {
    const html = editRow({ file_path: '/w/a.ts', old_string: 'const a = 1;', new_string: 'const a = 2;' });

    expect(html).toContain('<div class="chat-tool-row">');
  });

  it('is just the file when the runtime reports no diff, as Antigravity does', () => {
    // agy's stream names the edited file and nothing else (the runner maps replace_file_content to
    // Edit), so there is nothing to open — not an empty diff behind a caret.
    const html = editRow({ file_path: '/w/a.ts' });

    expect(html).toContain('<b class="chat-path-file">a.ts</b>');
    expect(html).toContain('chat-tool-row no-detail');
  });
});

describe('foreground Shell card', () => {
  const toolUse: RunEvent = {
    seq: 1,
    type: 'tool_use',
    payload: {
      id: 'shell-turn-1',
      name: 'Bash',
      input: { command: 'npm run test:outcome-reconciler -- --verbose' },
    },
  };
  const renderShell = (events: RunEvent[], output?: string) =>
    renderToStaticMarkup(
      <LiveToolOutputsCtx.Provider
        value={
          output === undefined
            ? new Map()
            : new Map([['shell-turn-1', { content: output, snapshotSeq: 1 }]])
        }
      >
        <Transcript events={events} live />
      </LiveToolOutputsCtx.Provider>,
    );

  it('has an expandable full-command body before a result exists', () => {
    const html = renderShell([toolUse]);

    expect(html).toContain('chat-tool-card chat-tone-exec is-open');
    expect(html).toContain('class="chat-tool-row"');
    expect(html).not.toContain('chat-tool-row no-detail');
    expect(html).toContain('chat-tool-detail');
    expect(html).toContain('<span class="chat-cmd-prompt">$ </span>');
    expect(html).toContain('npm run test:outcome-reconciler -- --verbose');
  });

  it('keeps a background user shell result-only for the Background tray', () => {
    const html = renderShell([
      {
        ...toolUse,
        payload: {
          ...toolUse.payload,
          input: { command: 'npm run worker', run_in_background: true },
        },
      },
    ]);

    expect(html).toContain('chat-tool-row no-detail');
    expect(html).not.toContain('chat-tool-detail');
    expect(html).not.toContain('chat-cmd-prompt');
  });

  it('shows the current live-output snapshot while still running', () => {
    const html = renderShell([toolUse], 'suite one passed\nsuite two running');

    expect(html).toContain('suite one passed');
    expect(html).toContain('suite two running');
    expect(html).toContain('<div class="chat-result-label">output</div>');
    expect(html).toContain('chat-tool-status running');
  });

  it('lets the final tool_result supersede a stale live snapshot', () => {
    const html = renderShell(
      [
        toolUse,
        {
          seq: 2,
          type: 'tool_result',
          payload: { toolUseId: 'shell-turn-1', content: 'authoritative final output' },
        },
      ],
      'stale partial output',
    );

    expect(html).toContain('authoritative final output');
    expect(html).not.toContain('stale partial output');
    expect(html).toContain('chat-tool-status ok');
  });
});

// Everything a turn does between two replies folds into one line of steps: the thinking first, then
// each kind of call in the order it came. The line is there to say what happened; the cards behind it
// are one click away, so nothing is lost — only deferred.
describe('steps line', () => {
  const call = (seq: number, id: string, description: string, command: string) => ({
    seq,
    type: 'tool_use',
    payload: { id, name: 'Bash', input: { command, description } },
  });
  const done = (seq: number, toolUseId: string) => ({ seq, type: 'tool_result', payload: { toolUseId, content: 'ok' } });

  it('says what a stretch of work did in one sentence, thinking first', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          { seq: 1, type: 'thinking', payload: { text: 'look first', thinkingMs: 15_000 } },
          call(2, 't1', 'List deploy files', 'ls /root/orbit/deploy'),
          done(3, 't1'),
          call(4, 't2', 'Show container status', 'docker compose ps'),
          done(5, 't2'),
          { seq: 6, type: 'assistant', payload: { text: 'Containers are up.' } },
        ]}
      />,
    );

    expect(html).toContain('Thought for 15s, listed 1 directory, ran 1 shell command');
    // The cards wait behind the line, the reasoning with them.
    expect(html).not.toContain('chat-steps-detail');
    expect(html).not.toContain('docker compose ps');
    expect(html).not.toContain('look first');
    expect(html).toContain('Containers are up.');
  });

  it('folds a single call too, so every stretch reads alike', () => {
    const html = renderToStaticMarkup(<Transcript events={[call(1, 't1', 'Show status', 'git status'), done(2, 't1')]} />);

    expect(html).toContain('Ran 1 shell command');
    expect(html).not.toContain('chat-tool-card');
  });

  it('counts files rather than calls for reads and edits', () => {
    const edit = (seq: number, id: string, file_path: string) => ({
      seq,
      type: 'tool_use',
      payload: { id, name: 'Edit', input: { file_path, old_string: 'a', new_string: 'b' } },
    });
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          { seq: 1, type: 'tool_use', payload: { id: 'r1', name: 'Read', input: { file_path: '/w/a.ts' } } },
          done(2, 'r1'),
          edit(3, 'e1', '/w/a.ts'),
          done(4, 'e1'),
          edit(5, 'e2', '/w/a.ts'),
          done(6, 'e2'),
          edit(7, 'e3', '/w/b.ts'),
          done(8, 'e3'),
          { seq: 9, type: 'tool_use', payload: { id: 'g1', name: 'Grep', input: { pattern: 'x' } } },
          done(10, 'g1'),
        ]}
      />,
    );

    expect(html).toContain('Read 1 file, edited 2 files, searched 1 time');
  });

  it('draws the call in flight under the line by purpose and command, and only that one', () => {
    const html = renderToStaticMarkup(
      <Transcript
        live
        events={[
          call(1, 't1', 'List orbit CLI capabilities', 'orbit capabilities --json'),
          done(2, 't1'),
          call(3, 't2', 'Locate codex rollout file', 'find /root/.codex -name "*01a000ae*" 2>/dev/null | head'),
        ]}
      />,
    );

    expect(html).toContain('Ran 1 shell command');
    expect(html).toContain('chat-steps-live');
    expect(html).toContain('Locate codex rollout file');
    expect(html).toContain('01a000ae');
    // The settled call stays behind the line.
    expect(html).not.toContain('orbit capabilities');
  });

  it('joins the line once the call lands, without unfolding anything', () => {
    const events = [call(1, 't1', 'Build runner', 'go build ./...')];
    const runningHtml = renderToStaticMarkup(<Transcript live events={events} />);
    const settledHtml = renderToStaticMarkup(<Transcript live events={[...events, done(2, 't1')]} />);

    expect(runningHtml).toContain('chat-steps-live');
    expect(runningHtml).not.toContain('chat-steps-line');
    expect(settledHtml).toContain('Ran 1 shell command');
    expect(settledHtml).not.toContain('chat-steps-live');
    expect(settledHtml).not.toContain('chat-steps-detail');
  });

  // Forcing a failed stretch open unfolds the failed call with it (ToolView opens on error), so one
  // bad command became a screenful of clamped heredoc. The line counts the failure instead.
  it('counts a failure on the line rather than unfolding it', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          call(1, 't1', 'List orbit CLI capabilities', 'orbit capabilities --json'),
          done(2, 't1'),
          call(3, 't2', 'Build runner', 'go build ./...'),
          { seq: 4, type: 'tool_result', payload: { toolUseId: 't2', content: 'boom', isError: true } },
        ]}
      />,
    );

    expect(html).toContain('Ran 2 shell commands<span class="chat-steps-failed"> · 1 failed</span>');
    expect(html).not.toContain('chat-steps-detail');
    expect(html).not.toContain('boom');
  });

  it('is open in an export, where nothing can be clicked', () => {
    const html = renderToStaticMarkup(
      <ExportCtx.Provider value={'html' as never}>
        <Transcript events={[call(1, 't1', 'Build runner', 'go build ./...'), done(2, 't1')]} />
      </ExportCtx.Provider>,
    );

    expect(html).toContain('chat-steps is-open');
    expect(html).toContain('chat-steps-detail');
    expect(html).toContain('Build runner');
  });

  it('reserves the caret column for a running call with no detail yet', () => {
    const html = renderToStaticMarkup(
      <ExportCtx.Provider value={'html' as never}>
        <Transcript
          live
          events={[
            { seq: 1, type: 'tool_use', payload: { id: 't1', name: 'wait', input: {} } },
            done(2, 't1'),
            { seq: 3, type: 'tool_use', payload: { id: 't2', name: 'wait', input: {} } },
          ]}
        />
      </ExportCtx.Provider>,
    );

    expect(html).toContain('Used 1 tool');
    expect(html).toContain(
      'class="chat-tool-row no-detail"><span class="chat-tool-caret"></span><span class="chat-tool-icon"',
    );
  });
});

// A failed call is opened to find out why. The input is clamped at sixteen lines, which is enough
// to push the reason off the bottom of the card — so the error goes first.
describe('failed tool call body', () => {
  const failed = [
    {
      seq: 1,
      type: 'tool_use',
      payload: { id: 't1', name: 'Bash', input: { command: 'cat >> spec.ts', description: 'Append the tests' } },
    },
    {
      seq: 2,
      type: 'tool_result',
      payload: { toolUseId: 't1', content: 'No such file or directory', isError: true },
    },
  ];

  // The red count on the steps line says it failed; unfolding sixteen clamped lines of heredoc to
  // say the same thing is the disproportionate part.
  it('stays folded, like every other settled call', () => {
    const html = renderToStaticMarkup(<Transcript events={failed} />);

    expect(html).toContain(' · 1 failed');
    expect(html).not.toContain('chat-steps-detail');
    expect(html).not.toContain('No such file or directory');
  });

  it('puts the error above the command that produced it once opened', () => {
    const html = renderToStaticMarkup(
      <ExportCtx.Provider value={'html' as never}>
        <Transcript events={failed} />
      </ExportCtx.Provider>,
    );

    expect(html.indexOf('No such file or directory')).toBeLessThan(html.indexOf('cat &gt;&gt; spec.ts'));
  });

  // A successful call keeps the old order. Only an export opens one without a click, so that is
  // what this renders through.
  it('leaves a successful call reading input-then-output', () => {
    const html = renderToStaticMarkup(
      <ExportCtx.Provider value={'html' as never}>
        <Transcript
          events={[
            {
              seq: 1,
              type: 'tool_use',
              payload: { id: 't1', name: 'Bash', input: { command: 'go build ./...', description: 'Build runner' } },
            },
            { seq: 2, type: 'tool_result', payload: { toolUseId: 't1', content: 'compiled cleanly' } },
          ]}
        />
      </ExportCtx.Provider>,
    );

    expect(html.indexOf('go build')).toBeLessThan(html.indexOf('compiled cleanly'));
  });

  // Stop while agy runs a command: agy never finishes that call, so the runner answers it with an
  // error. A live session then shows it failed, not still running.
  it('marks a call cut off by an interrupt as failed while the session stays open', () => {
    const html = renderToStaticMarkup(
      <Transcript
        live
        events={[
          {
            seq: 1,
            type: 'tool_use',
            payload: { id: 'conv:2', name: 'Bash', input: { command: 'sleep 120 && echo finished-sleeping' } },
          },
          { seq: 2, type: 'interrupt', payload: {} },
          {
            seq: 3,
            type: 'tool_result',
            payload: {
              toolUseId: 'conv:2',
              content: 'Interrupted: the turn was stopped while this tool was running.',
              isError: true,
            },
          },
          { seq: 4, type: 'turn_end', payload: { subtype: 'interrupted' } },
        ]}
      />,
    );

    expect(html).toContain(' · 1 failed');
    expect(html).not.toContain('chat-steps-live');
    // agy's interrupt carries no payload at all, and it is still the reader's Stop.
    expect(html).toContain('<div class="chat-note" data-seq="2">⊘ interrupted</div>');
  });
});

// One conversation with both kinds of interrupt, as session 34dLFOCjLz8KqyCiaECec recorded them on
// 2026-10-13: the owner's Stop at 05:39:50 (claude's interrupt answers it with the Stop's requestId),
// then at 05:55:06 the runner restarting under a turn still in flight, which it marks
// `reason: runner_restart` before tearing the turn down (runner-go's watchShutdownDrain). Nobody
// pressed Stop the second time, so its row must not read like the first.
describe('an interrupt row says what stopped the turn', () => {
  const conversation = () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          { seq: 1, type: 'user', turnId: 't1', ts: '2026-10-13T05:39:31.000Z', payload: { text: 'Why was it sent twice?' } },
          { seq: 2, type: 'assistant', turnId: 't1', ts: '2026-10-13T05:39:44.000Z', payload: { text: 'Reading the delivery path.' } },
          { seq: 3, type: 'interrupt', turnId: 't1', ts: '2026-10-13T05:39:50.000Z', payload: { requestId: 'req-22-1' } },
          { seq: 4, type: 'turn_end', turnId: 't1', ts: '2026-10-13T05:39:50.100Z', payload: { subtype: 'interrupted' } },
          { seq: 5, type: 'user', turnId: 't2', ts: '2026-10-13T05:52:10.000Z', payload: { text: 'Carry on.' } },
          { seq: 6, type: 'assistant', turnId: 't2', ts: '2026-10-13T05:54:58.000Z', payload: { text: 'Back on the delivery path.' } },
          { seq: 7, type: 'interrupt', turnId: 't2', ts: '2026-10-13T05:55:06.571Z', payload: { reason: 'runner_restart' } },
        ]}
      />,
    );
    return new JSDOM(html).window.document;
  };
  const row = (seq: number) => conversation().querySelector(`.chat-note[data-seq="${seq}"]`)?.textContent;

  it("draws the reader's own Stop as interrupted", () => {
    expect(row(3)).toBe('⊘ interrupted');
  });

  it('says the runner restarted when the runner cut the turn short', () => {
    expect(row(7)).toBe('⊘ interrupted — the runner restarted');
  });
});

// The owner's Update Now (D4): the runner cuts the turn with `reason: runner_update` and the release, and
// the updated runner is handed the turn back as Orbit's continuation — drawn as one Orbit line, never as a
// bubble in the reader's name, with the background-jobs note delivery appended under it.
describe('a turn the owner’s Update Now cut, and the turn Orbit sent to continue it', () => {
  const continuation =
    '[Orbit] The runner update interrupted this turn; continue. Orbit updated its runner to 0.1.254 at the owner’s request, ' +
    'which stopped this turn; the conversation so far has been restored.\n\nThe interrupted message:\nBackfill the missing shard rows.';
  const doc = (drop?: number) => new JSDOM(renderToStaticMarkup(
    <Transcript
      events={([
        { seq: 1, type: 'user', turnId: 't1', ts: '2026-11-12T12:19:00.000Z', payload: { text: 'Backfill the missing shard rows.' } },
        { seq: 2, type: 'assistant', turnId: 't1', ts: '2026-11-12T12:19:10.000Z', payload: { text: 'Step 3 of 8.' } },
        // The call the cut stopped, and the runner's synthetic result that answers it (interrupted_tool_calls.go).
        { seq: 21, type: 'tool_use', turnId: 't1', ts: '2026-11-12T12:20:00.000Z',
          payload: { id: 'exec-cut', name: 'Bash', input: { command: 'sleep 25; echo step 4 >> steps.log' } } },
        { seq: 22, type: 'tool_result', turnId: 't1', ts: '2026-11-12T12:20:26.000Z',
          payload: { toolUseId: 'exec-cut', isError: true, interrupted: 'runner_update',
            content: '[Tool call interrupted: the runner update stopped this turn before this call\'s result was recorded, so its outcome is unknown.]' } },
        { seq: 3, type: 'interrupt', turnId: 't1', ts: '2026-11-12T12:20:26.000Z', payload: { reason: 'runner_update', targetVersion: '0.1.254' } },
        { seq: 4, type: 'user', turnId: 't1', ts: '2026-11-12T12:21:01.000Z',
          payload: { text: continuation + '\n\n<background-jobs>\nnone\n</background-jobs>', controlPlaneNote: '\n\n<background-jobs>\nnone\n</background-jobs>' } },
        { seq: 5, type: 'assistant', turnId: 't1', ts: '2026-11-12T12:21:05.000Z', payload: { text: 'Checking steps.log first.' } },
        { seq: 6, type: 'interrupt', turnId: 't2', ts: '2026-11-12T12:30:00.000Z', payload: { reason: 'runner_update' } },
      ] as RunEvent[]).filter((ev) => ev.seq !== drop)}
    />,
  )).window.document;

  it('says the runner updated, and to which release', () => {
    expect(doc().querySelector('.chat-note[data-seq="3"]')?.textContent).toBe('⊘ interrupted — the runner updated to 0.1.254');
    expect(doc().querySelector('.chat-note[data-seq="6"]')?.textContent).toBe('⊘ interrupted — the runner updated');
  });

  it('leaves no call the cut stopped drawn as pending: it reads as interrupted', () => {
    // Folded, the steps line counts the call as settled — failed, since its outcome is unknown.
    expect(doc().querySelector('.chat-steps-failed')?.textContent).toBe(' · 1 failed');
    // Control: without the runner's synthetic result the same call settles as nothing at all.
    expect(doc(22).querySelector('.chat-steps-failed')).toBeNull();
  });

  it('draws the continuation as one Orbit line, not the reader’s bubble', () => {
    const d = doc();
    expect(d.querySelector('.runner-update-resume[data-seq="4"]')?.textContent).toBe('The runner update interrupted this turn; continue.');
    expect(d.body.textContent).not.toContain('The interrupted message');
    expect(d.body.textContent).toContain('Checking steps.log first.');
  });
});

describe('runtime authentication help', () => {
  // The relay branch renders RunnerSignIn, which reads the query cache.
  const card = (provider: string) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthErrorCtx.Provider value={{ provider, runnerId: 'runner-1', runnerName: 'box' }}>
          <Transcript events={[errorEvent(1, AUTH_FAILED)]} />
        </AuthErrorCtx.Provider>
      </QueryClientProvider>,
    );

  it("names OpenCode's command instead of a relay button that cannot drive its login", () => {
    const html = card('opencode');

    // Still a runner-local sign-in, not a Providers API key...
    expect(html).toContain('Sign-in expired');
    // ...but its login picks a provider interactively, so the relay is not offered.
    expect(html).toContain('opencode auth login');
    expect(html).not.toContain('rsi-');
  });

  it('keeps the browser relay for the runtimes that support it', () => {
    const html = card('codex');

    expect(html).toContain('Sign-in expired');
    expect(html).toContain('rsi-');
    expect(html).not.toContain('opencode auth login');
  });

  it('still routes a configured provider to its API key', () => {
    const html = card('deepseek');

    expect(html).toContain('Provider authentication failed');
    expect(html).not.toContain('opencode auth login');
  });

  it("tells a session on Pi's own config that it has no key, not that a key was rejected", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthErrorCtx.Provider value={{ provider: 'pi', runtime: 'pi', runnerName: 'box', onUseApiKey: () => {} }}>
          <Transcript
            events={[
              errorEvent(
                1,
                'Failed to authenticate: Pi has no API key for the selected model. Connect a model provider key for Pi in Orbit, or configure ~/.pi/agent on this runner.',
              ),
            ]}
          />
        </AuthErrorCtx.Provider>
      </QueryClientProvider>,
    );
    expect(html).toContain('Pi has no API key on “box”');
    expect(html).toContain('Use an API key');
    expect(html).not.toContain('was rejected');
    expect(html).not.toContain('Provider authentication failed');
  });

  it('names the rejected key by its vendor and its own name, never its slug (board 8)', () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthErrorCtx.Provider value={{ provider: 'deepseek', keyName: 'the DeepSeek key “DeepSeek”', runtime: 'claude', runnerName: 'box' }}>
          <Transcript events={[errorEvent(1, AUTH_FAILED)]} />
        </AuthErrorCtx.Provider>
      </QueryClientProvider>,
    );
    expect(html).toContain('The DeepSeek key “DeepSeek” was rejected. Update it on the Machines &amp; models page, then send your message again.');
    expect(html).not.toContain('<code>deepseek</code>');
    // A key this account no longer has: still no slug.
    expect(card('deepseek')).toContain('The API key was rejected.');
    expect(card('deepseek')).not.toContain('<code>deepseek</code>');
  });

  it('takes Antigravity to the encrypted Gemini key in Providers', () => {
    const html = card('antigravity');

    expect(html).toContain('Antigravity needs authentication');
    expect(html).toContain('Update this runner to sign in with Google.');
    expect(html).not.toContain('GEMINI_API_KEY');
    expect(html).not.toContain('rsi-');
    expect(html).not.toContain('Update the API key');
    expect(html).not.toContain('opencode auth login');
  });
});

describe('main-checkout notice', () => {
  const NOTICE =
    "1 file changed in the main checkout during this turn /root/orbit on main, outside this session's worktree. Orbit saw them appear; it can't tell who wrote them.";

  it('renders a runner notice as a calm note, not an error', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[{ seq: 1, type: 'system', payload: { notice: NOTICE, noticeKind: 'main-checkout-changed' } }]}
      />,
    );

    expect(html).toContain('chat-notice');
    expect(html).toContain('/root/orbit');
    expect(html).not.toContain('chat-error');
  });

  // The same event type still carries engine stderr, which must keep reading as a failure.
  it('leaves stderr on the error path', () => {
    const html = renderToStaticMarkup(
      <Transcript events={[{ seq: 1, type: 'system', payload: { stderr: 'No conversation found with session ID: x' } }]} />,
    );

    expect(html).toContain('chat-error');
    expect(html).not.toContain('chat-notice');
  });
});

// A run of ordinary tool calls folds into one summary row, but a spawned child session is a
// destination the reader is meant to click — folded into "Tools × 3" it is a line item of a
// summary nobody opens.
describe('tool run folding', () => {
  let seq = 0;
  const call = (name: string, input: Record<string, unknown>): RunEvent[] => {
    const id = `t${++seq}`;
    return [{ seq, type: 'tool_use', payload: { id, name, input } }];
  };
  const callWith = (name: string, input: Record<string, unknown>, content: unknown): RunEvent[] => {
    const [use] = call(name, input);
    return [use, { seq: ++seq, type: 'tool_result', payload: { toolUseId: (use.payload as any).id, content } }];
  };
  const render = (events: RunEvent[][]) => renderToStaticMarkup(<Transcript events={events.flat()} />);

  it('keeps a spawned child session as a card of its own', () => {
    const html = render([
      callWith('Bash', { command: 'ls' }, 'a.txt'),
      callWith(
        'mcp__orbit__session_create',
        { prompt: 'go' },
        JSON.stringify({ id: 's1', title: 'Child', status: 'PENDING', provider: 'claude' }),
      ),
      callWith('Bash', { command: 'pwd' }, '/tmp'),
    ]);

    expect(html).toContain('chat-session-card');
    expect(html).toContain('Child');
    // The tone class is what carries --tone, and the card's left accent is `3px solid var(--tone)`
    // — with an unknown tone name the whole border shorthand is dropped and the stripe vanishes.
    // Only the names the stylesheet defines will do (see .chat-tone-* in index.css).
    expect(html).toContain('chat-tone-agent');
    // The card splits the run: a steps line either side of it.
    expect(html.split('class="chat-steps"').length - 1).toBe(2);
  });

  // The call's answer is the child as it was born — untitled and PENDING. Inside a conversation
  // view the card reads the child as it is now, so a rename and a run show on it.
  it('draws a spawned child session by its current title and state', () => {
    const childUuid = '0193f2a1-0000-7000-8000-000000000001';
    const linkCards: OrbitLinkCards = {
      host: 'orbit.test',
      register: () => {},
      previewFor: (link) =>
        link.target.kind === 'session' && link.target.id === childUuid
          ? ({ kind: 'session', id: childUuid, state: 'ok', session: { title: 'Fix login redirect', status: 'RUNNING' } } as any)
          : undefined,
      stateWord: (row: any) => (row.status === 'RUNNING' ? 'Running' : String(row.status)),
    };
    const created = JSON.stringify({ id: encodeId(childUuid), status: 'PENDING' });
    const events = callWith('mcp__orbit__session_create', { prompt: 'go' }, created);
    const doc = new JSDOM(
      renderToStaticMarkup(
        <OrbitLinkCardsCtx.Provider value={linkCards}>
          <Transcript events={events} />
        </OrbitLinkCardsCtx.Provider>,
      ),
    ).window.document;
    expect(doc.querySelector('.chat-session-card-title')?.textContent).toBe('Fix login redirect');
    expect(doc.querySelector('.chat-session-card-status')?.textContent).toBe('running');

    // Without a conversation view (the shared page, an export) it stays the call's answer.
    const bare = new JSDOM(renderToStaticMarkup(<Transcript events={events} />)).window.document;
    expect(bare.querySelector('.chat-session-card-title')?.textContent).toBe('New session');
    expect(bare.querySelector('.chat-session-card-status')?.textContent).toBe('pending');
  });

  // A create's receipt names what it wrote; once written inside a live conversation, the call
  // becomes one unified card (docs/mocks/task-create-card-polish, Option A) with the title once,
  // clean metadata in the header, and the live status in place of the green tool check.
  it('renders a written task create as one unified card without duplicating the title', () => {
    const taskUuid = '0193f2a1-0000-7000-8000-000000000002';
    const linkCards: OrbitLinkCards = {
      host: 'orbit.test',
      register: () => {},
      previewFor: (link) =>
        link.target.kind === 'task' && link.target.id === taskUuid
          ? ({
              kind: 'task',
              id: taskUuid,
              state: 'ok',
              task: {
                title: 'Fix login redirect',
                status: 'IN_PROGRESS',
                running: true,
                queued: false,
                assignee: { id: 'w1', name: 'orbit-ws01' },
                runs: 1,
                lastRun: { status: 'RUNNING', runState: 'RUNNING', numTurns: 0, endedAt: null },
              },
            } as any)
          : undefined,
      stateWord: (row: any) => String(row.status),
    };
    const receipt = (outcome: string) =>
      JSON.stringify({
        receiptVersion: 1,
        ok: outcome === 'written',
        outcome,
        operation: 'task_create',
        entityType: 'task',
        id: encodeId(taskUuid),
        link: `orbit-task:${encodeId(taskUuid)}`,
      });
    const draw = (outcome: string) =>
      new JSDOM(
        renderToStaticMarkup(
          <MemoryRouter>
            <OrbitLinkCardsCtx.Provider value={linkCards}>
              <Transcript events={callWith('mcp__orbit__task_create', { title: 'Fix login redirect', description: 'Fix the redirect loop.' }, receipt(outcome))} />
            </OrbitLinkCardsCtx.Provider>
          </MemoryRouter>,
        ),
      ).window.document;

    const written = draw('written');
    const card = written.querySelector('.chat-tool-card.chat-tool-create');
    expect(card).toBeTruthy();
    // Title appears once (in the clickable task row), never duplicated in the header row.
    expect(card?.textContent?.split('Fix login redirect').length).toBe(2);
    expect(card?.querySelector('.chat-tool-create-head')?.textContent).toContain('Create task');
    expect(card?.querySelector('.chat-tool-create-meta')?.textContent).toContain('orbit-ws01 · run 1');
    expect(card?.querySelector('.chat-tool-create-meta')?.textContent).not.toContain('last Running');
    expect(card?.querySelector('.chat-tool-create-status')?.textContent).toContain('Running');
    expect(card?.querySelector('a.chat-tool-create-row')?.getAttribute('href')).toBe(`/tasks/${encodeId(taskUuid)}`);

    // Waiting on the owner's card, or declined: nothing was written, so it stays a plain tool row.
    expect(draw('pending').querySelector('.chat-tool-create')).toBeNull();
    expect(draw('declined').querySelector('.chat-tool-create')).toBeNull();
  });

  // A written project create uses the same unified two-line card (Option A), and a written batch
  // integrates its live rows into one unified card without auto-opening the duplicate static list.
  it('renders written project and batch creates in the unified card', () => {
    const projectUuid = '0193f2a1-0000-7000-8000-000000000010';
    const t1Uuid = '0193f2a1-0000-7000-8000-000000000011';
    const t2Uuid = '0193f2a1-0000-7000-8000-000000000012';
    const linkCards: OrbitLinkCards = {
      host: 'orbit.test',
      register: () => {},
      previewFor: (link) => {
        if (link.target.kind === 'project' && link.target.id === projectUuid) {
          return {
            kind: 'project',
            id: projectUuid,
            state: 'ok',
            project: {
              title: 'Windows ACP test parity',
              status: 'OPEN',
              total: 5,
              buckets: { running: 1, ready: 2, blocked: 0, awaitingVerification: 0, done: 2, failed: 0, cancelled: 0 },
              coordinatorSessionId: null,
              coordinator: { status: 'RUNNING', runState: 'RUNNING', lastTurnAt: null, updatedAt: null },
            },
          } as any;
        }
        if (link.target.kind === 'task' && link.target.id === t1Uuid) {
          return {
            kind: 'task',
            id: t1Uuid,
            state: 'ok',
            task: {
              title: 'Move tests',
              status: 'DONE',
              running: false,
              queued: false,
              project: { id: projectUuid, title: 'Windows ACP' },
              assignee: { id: 'w1', name: 'orbit-ws01' },
              runs: 1,
              lastRun: { status: 'SUCCEEDED', runState: 'SUCCEEDED', numTurns: 12, endedAt: null },
            },
          } as any;
        }
        if (link.target.kind === 'task' && link.target.id === t2Uuid) {
          return {
            kind: 'task',
            id: t2Uuid,
            state: 'ok',
            task: {
              title: 'Drop skip list',
              status: 'IN_PROGRESS',
              running: true,
              queued: false,
              project: { id: projectUuid, title: 'Windows ACP' },
              assignee: { id: 'w1', name: 'orbit-ws01' },
              runs: 1,
              lastRun: { status: 'RUNNING', runState: 'RUNNING', numTurns: 3, endedAt: null },
            },
          } as any;
        }
        return undefined;
      },
      stateWord: (row: any) => (row.runState === 'RUNNING' ? 'Running' : 'Finished'),
    };
    const projectReceipt = JSON.stringify({
      receiptVersion: 1,
      ok: true,
      outcome: 'written',
      operation: 'project_create',
      entityType: 'project',
      id: encodeId(projectUuid),
      link: `orbit-project:${encodeId(projectUuid)}`,
    });
    const batchReceipt = JSON.stringify({
      receiptVersion: 1,
      ok: true,
      outcome: 'written',
      operation: 'task_create_batch',
      items: [
        { entityType: 'task', id: encodeId(t1Uuid), link: `orbit-task:${encodeId(t1Uuid)}` },
        { entityType: 'task', id: encodeId(t2Uuid), link: `orbit-task:${encodeId(t2Uuid)}` },
      ],
    });
    const doc = new JSDOM(
      renderToStaticMarkup(
        <MemoryRouter>
          <OrbitLinkCardsCtx.Provider value={linkCards}>
            <Transcript
              events={[
                ...callWith('mcp__orbit__project_create', { title: 'Windows ACP test parity', goal: 'Run tests on Windows.' }, projectReceipt),
                ...callWith(
                  'mcp__orbit__task_create_batch',
                  { tasks: [{ title: 'Move tests' }, { title: 'Drop skip list' }] },
                  batchReceipt,
                  10,
                ),
              ]}
            />
          </OrbitLinkCardsCtx.Provider>
        </MemoryRouter>,
      ),
    ).window.document;

    const projCard = doc.querySelector('.chat-tool-create[data-kind="project"]');
    expect(projCard).toBeTruthy();
    expect(projCard?.textContent?.split('Windows ACP test parity').length).toBe(2);
    expect(projCard?.querySelector('.chat-tool-create-meta')?.textContent).toContain('Done 2 / 5 · Open 3 · Running 1');
    expect(projCard?.querySelector('.chat-tool-create-status')?.textContent).toContain('Running');
    expect(projCard?.querySelector('a.chat-tool-create-row')?.getAttribute('href')).toBe(`/projects/${encodeId(projectUuid)}`);

    const batchCard = doc.querySelector('.chat-tool-create.is-batch');
    expect(batchCard).toBeTruthy();
    expect(batchCard?.querySelector('.chat-tool-create-meta')?.textContent).toContain('Windows ACP · 2 tasks · 1 done');
    expect(batchCard?.querySelector('.chat-tool-create-status')?.textContent).toContain('1 running');
    expect(batchCard?.querySelectorAll('.chat-tool-create-batch-row')).toHaveLength(2);
    // Live batch card stays folded over the static `.tool-batch` list so titles are not drawn twice.
    expect(batchCard?.querySelector('.tool-batch')).toBeNull();
  });

  // The agent then links what it filed, as it is told to: that task is already drawn by the unified
  // create card above, so the reply keeps the link and draws no second card. Another task in the
  // reply still gets one.
  it('does not draw a created task twice when the reply links it', () => {
    const taskUuid = '0193f2a1-0000-7000-8000-000000000002';
    const otherUuid = '0193f2a1-0000-7000-8000-000000000003';
    const linkCards: OrbitLinkCards = {
      host: 'orbit.test',
      register: () => {},
      previewFor: (link) =>
        link.target.kind === 'task'
          ? ({ kind: 'task', id: link.target.id, state: 'ok', task: { title: `Task ${link.target.id.slice(-1)}`, status: 'TODO', runs: 0 } } as any)
          : undefined,
      stateWord: (row: any) => String(row.status),
    };
    const receipt = JSON.stringify({
      receiptVersion: 1, ok: true, outcome: 'written', operation: 'task_create', entityType: 'task',
      id: encodeId(taskUuid), link: `orbit-task:${encodeId(taskUuid)}`,
    });
    const events: RunEvent[] = [
      ...callWith('mcp__orbit__task_create', { title: 'Task 2' }, receipt),
      { seq: 100000, type: 'assistant', payload: { text: `Filed it:\n\n[Task 2](orbit-task:${encodeId(taskUuid)})\n\nAnd the older one:\n\n[Task 3](orbit-task:${encodeId(otherUuid)})` } } as RunEvent,
    ];
    const doc = new JSDOM(
      renderToStaticMarkup(
        <MemoryRouter>
          <OrbitLinkCardsCtx.Provider value={linkCards}>
            <Transcript events={events} />
          </OrbitLinkCardsCtx.Provider>
        </MemoryRouter>,
      ),
    ).window.document;

    // One unified create card for Task 2, and one standalone link card for Task 3 in the reply.
    expect(doc.querySelectorAll('.chat-tool-create')).toHaveLength(1);
    const cards = [...doc.querySelectorAll('.orbit-link-card')];
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('Task 3');
    const reply = [...doc.querySelectorAll('a:not(.chat-tool-create-row)')].find((a) => a.textContent === 'Task 2');
    expect(reply).toBeTruthy();
  });

  // A sub-workspace card was kept out only by its children, which arrive after the call — so it
  // spent the start of every run inside the summary and hopped out on the first child event.
  it('keeps a sub-workspace out of the fold before its first child event', () => {
    const html = render([
      callWith('Bash', { command: 'ls' }, 'a.txt'),
      call('Task', { description: 'Explore', prompt: 'look around' }),
      callWith('Bash', { command: 'pwd' }, '/tmp'),
    ]);

    expect(html).toContain('chat-tool-task');
    expect(html.split('class="chat-steps"').length - 1).toBe(2);
  });

  // Same reason as the child-session card: a batch renders its own picture and its own list of
  // titles, and a line item inside "Tools × 3" is none of that.
  it('keeps a created batch out of the fold', () => {
    const html = render([
      callWith('Bash', { command: 'ls' }, 'a.txt'),
      callWith('mcp__orbit__task_create_batch', { tasks: [{ title: '分片 A' }] }, 'ok'),
      callWith('Bash', { command: 'pwd' }, '/tmp'),
    ]);

    expect(html).toContain('Create tasks');
    expect(html.split('class="chat-steps"').length - 1).toBe(2);
  });

  // An agent reading a screenshot is a step like any other read (owner, 11-11): it folds into the
  // line rather than standing out as a card of its own, and the closed line draws no picture.
  it('folds a screenshot into the steps line with the calls around it', () => {
    const data = 'iVBORw0KGgo=';
    const html = render([
      callWith('Bash', { command: 'ls' }, 'a.txt'),
      callWith('Bash', { command: 'pwd' }, '/tmp'),
      callWith('Read', { file_path: '/tmp/s0.png' }, [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
      ]),
      callWith('Bash', { command: 'whoami' }, 'root'),
    ]);

    expect(html.split('class="chat-steps"').length - 1).toBe(1);
    expect(html).toContain('read 1 file');
    expect(html).not.toContain(`data:image/png;base64,${data}`);
  });

  // Codex's app-server can pass an MCP CallToolResult wrapper through unchanged. The image is then
  // under `content`, rather than being the tool_result's top-level array; it folds all the same.
  it('folds a wrapped screenshot too', () => {
    const data = 'iVBORw0KGgo=';
    const shot = {
      content: [{ type: 'text', text: 'screenshot ready' }, { type: 'image', data, mimeType: 'image/png' }],
    };
    const html = render([callWith('Bash', { command: 'ls' }, 'a.txt'), callWith('exec', { command: 'capture' }, shot)]);

    expect(html.split('class="chat-steps"').length - 1).toBe(1);
    expect(html).not.toContain(`data:image/png;base64,${data}`);
    expect(resultText(shot)).toBe('screenshot ready');
  });

  it('still folds a run of plain calls', () => {
    const html = render([
      callWith('Bash', { command: 'ls' }, 'a.txt'),
      callWith('Bash', { command: 'pwd' }, '/tmp'),
      callWith('Bash', { command: 'whoami' }, 'root'),
    ]);

    expect(html).toContain('chat-steps');
    expect(html).toContain('Listed 1 directory, ran 2 shell commands');
  });
});

// A screenshot too big to ship inline reaches the transcript as an image block with no `data`
// (see the apiserver's MAX_IMAGE_PAYLOAD). It folds into the steps line like any read, and its card
// stays folded until clicked (owner, 11-11); what must survive the clip is the card opening on the
// image block once clicked: the untrimmed payload is fetched only for an open card, so a card with
// nothing to open on is a card that never asks for the image — the picture would be gone.
describe('clipped screenshot results', () => {
  const imageResult = (source: Record<string, unknown>): RunEvent[] => [
    { seq: 1, type: 'tool_use', payload: { id: 'ti', name: 'Read', input: { file_path: '/tmp/shot.png' } } },
    {
      seq: 2,
      type: 'tool_result',
      truncated: true,
      payload: { toolUseId: 'ti', content: [{ type: 'image', source }] },
    },
  ];

  // Mounts the transcript, opens its steps line and then the card, and hands back the page;
  // `fetchFull` answers the card's refetch of the untrimmed result.
  const openLine = async (events: RunEvent[], fetchFull: ReturnType<typeof vi.fn>) => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(dom.window.document.getElementById('root')!);
    await act(async () => {
      root.render(
        <EventFullCtx.Provider value={fetchFull}>
          <Transcript events={events} />
        </EventFullCtx.Provider>,
      );
    });
    const line = dom.window.document.querySelector<HTMLElement>('.chat-steps-line');
    expect(line, 'the screenshot did not fold into a steps line').not.toBeNull();
    await act(async () => line!.click());
    const card = dom.window.document.querySelector<HTMLElement>('.chat-steps-detail .chat-tool-card');
    // Opening the line draws the card folded: the picture waits for the reader, not the agent.
    expect(card?.classList.contains('is-open')).toBe(false);
    expect(fetchFull).not.toHaveBeenCalled();
    await act(async () => card!.querySelector<HTMLElement>('.chat-tool-row')!.click());
    return {
      document: dom.window.document,
      close: async () => {
        await act(async () => root.unmount());
        dom.window.close();
        vi.unstubAllGlobals();
      },
    };
  };

  it('opens the card on a dropped image when clicked, holds its place, and fetches the picture back', async () => {
    const data = 'iVBORw0KGgo=';
    let answer: (v: unknown) => void = () => {};
    const fetchFull = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    const { document, close } = await openLine(imageResult({ type: 'base64', media_type: 'image/png' }), fetchFull);
    try {
      expect(document.querySelector('.chat-steps-detail .is-open')).not.toBeNull();
      // A reader who cannot tell "coming" from "gone" reads the hole as broken.
      expect(document.querySelector('.chat-result-image-loading')).not.toBeNull();
      expect(fetchFull).toHaveBeenCalledWith(2);

      await act(async () =>
        answer({
          payload: {
            toolUseId: 'ti',
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }],
          },
        }),
      );
      expect(document.body.innerHTML).toContain(`data:image/png;base64,${data}`);
      expect(document.querySelector('.chat-result-image-loading')).toBeNull();
    } finally {
      await close();
    }
  });

  it('shows a small image that arrived whole as soon as its card opens', async () => {
    const data = 'iVBORw0KGgo=';
    const { document, close } = await openLine(
      imageResult({ type: 'base64', media_type: 'image/png', data }),
      vi.fn(() => new Promise(() => {})),
    );
    try {
      expect(document.body.innerHTML).toContain(`data:image/png;base64,${data}`);
      expect(document.querySelector('.chat-result-image-loading')).toBeNull();
    } finally {
      await close();
    }
  });

  it('leaves a text-only result folded', () => {
    const html = renderToStaticMarkup(
      <Transcript
        events={[
          { seq: 1, type: 'tool_use', payload: { id: 't1', name: 'Read', input: { file_path: '/a.ts' } } },
          { seq: 2, type: 'tool_result', payload: { toolUseId: 't1', content: 'plain output' } },
        ]}
      />,
    );

    expect(html).not.toContain('is-open');
  });
});

/**
 * The card's Retry goes through the same send as a typed message, so it meets the same refusal:
 * this task has moved on to another run. Before this, that refusal was a toast — it flashed past
 * and left the card exactly as it was, still offering the button, which is indistinguishable from
 * a press that did nothing. The claim the card makes ("this failed and can be re-sent") is what
 * stopped being true, so the card is where the answer belongs.
 */
describe('an auto-retry card whose task a newer run has taken', () => {
  const LIMIT = "You've hit your session limit · resets 8:20pm (Europe/Berlin)";
  const RUN = '34MOJw69NzKSq2X0exxf9';
  const RAW =
    `task 5Tkrnx1kbOyLZdlRiVN4Og could not be started: session ${RUN} (RUNNING) holds its `
    + 'execution claim. Let that run reach a terminal status of its own, then start the task again';
  const takenOver = readTaskRunConflict(
    new ApiError(RAW, 409, 'TASK_ALREADY_RUNNING', {
      code: 'TASK_ALREADY_RUNNING',
      message: RAW,
      taskId: '5Tkrnx1kbOyLZdlRiVN4Og',
      conflictingSessionId: RUN,
      conflictingSessionStatus: 'RUNNING',
      retryable: true,
    }),
  );

  const card = (help: Partial<AutoRetryHelp>) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <AutoRetryCtx.Provider
          value={{ provider: 'claude', onRetry: () => {}, retryText: 'ship it', ...help }}
        >
          <Transcript events={[{ seq: 1, type: 'assistant', payload: { text: LIMIT } }]} />
        </AutoRetryCtx.Provider>
      </MemoryRouter>,
    );

  it('enters a taken-over state on the card rather than flashing a toast past it', () => {
    const html = card({ takenOver });

    // The card itself changed: it is still there, and it now says what happened.
    expect(html).toContain('chat-quota');
    expect(html).toContain('A newer run has this task');
    // Its offer to re-send is withdrawn — it is the offer that stopped being true.
    expect(html).not.toContain('Retry now');
    // …and the way out is on it, pointing at the run that actually has the task.
    expect(html).toContain(`href="/sessions/${encodeId(RUN)}"`);
    expect(html).toContain('Open the run');
    // Not one word of the server's sentence.
    expect(html).not.toContain('execution claim');
    expect(html).not.toContain('terminal status');
  });

  it('goes on offering the retry while nothing has taken the task', () => {
    const html = card({});

    expect(html).toContain('Retry now');
    expect(html).not.toContain('A newer run has this task');
  });

  it('leaves a card with no context alone — the share page can neither retry nor be taken over', () => {
    // `stale`/contextless cards are history, not an alarm, and this must not turn them into one.
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AutoRetryCtx.Provider value={null}>
          <Transcript events={[{ seq: 1, type: 'assistant', payload: { text: LIMIT } }]} />
        </AutoRetryCtx.Provider>
      </MemoryRouter>,
    );

    expect(html).toContain('chat-quota');
    expect(html).not.toContain('A newer run has this task');
  });
});

describe('legacy secret patch notices', () => {
  const pending = "Orbit is still checking this runner's checkouts for a secret the owner removed, so it left this diff out of what it reports for now. Nothing in the file is known to hold a secret; its diff shows again with the session's next report.";
  const unreadable = "Orbit could not read its record of files that held a secret's value on this runner, so it left this diff out of what it reports. Nothing in the file is known to hold a secret.";
  const legacy = (seq: number, template = pending, turnId = 'one'): RunEvent => ({
    seq, type: 'system', turnId,
    payload: { subtype: 'secret_patch_withheld', path: `file${seq}`, notice: `file${seq}: ${template}` },
  });
  it('folds consecutive temporary templates and preserves real matches, unknown notices and summaries', () => {
    const html = renderToStaticMarkup(<Transcript events={[
      legacy(1), legacy(2, unreadable),
      { seq: 3, type: 'system', payload: { subtype: 'secret_patch_withheld', path: 'real', notice: 'real holds the value of a secret' } },
      { seq: 4, type: 'system', payload: { subtype: 'secret_patch_withheld', path: 'unknown', notice: 'Unknown notice' } },
      { seq: 5, type: 'system', payload: { subtype: 'secret_patches_withheld', count: 3, reason: 'record_unreadable', notice: 'Record summary' } },
    ]} />);
    expect(html).toContain("Orbit held back the diffs of 2 files while it checked this runner for a removed secret. No secret was found in them.");
    expect(html).not.toContain('file1:');
    expect(html).toContain('real holds the value of a secret');
    expect(html).toContain('Unknown notice');
    expect(html).toContain('Record summary');
  });
  it('does not fold across a different event or turn', () => {
    const html = renderToStaticMarkup(<Transcript events={[
      legacy(1), { seq: 2, type: 'system', payload: { notice: 'Boundary' } }, legacy(3), legacy(4, pending, 'two'),
    ]} />);
    expect(html.match(/Orbit held back the diff of 1 file while/g)).toHaveLength(3);
  });
});

describe('a message accepted for the next turn and not echoed yet', () => {
  const accepted = (turnId: string, text: string): RunEvent => ({
    seq: 1.5,
    type: 'user',
    turnId,
    ts: new Date().toISOString(),
    payload: { text },
  });
  const render = (events: RunEvent[], cancels: ReadonlyMap<string, () => void> | null) =>
    renderToStaticMarkup(
      <AcceptedTurnCancelCtx.Provider value={cancels}>
        <Transcript events={events} />
      </AcceptedTurnCancelCtx.Provider>,
    );

  it('offers Cancel on its bubble while the server may still take it back', () => {
    const html = render([accepted('t1', 'reject requests over the limit')], new Map([['t1', () => {}]]));
    expect(html).toContain('reject requests over the limit');
    expect(html).toContain('class="chat-accepted-cancel">Cancel</button>');
  });

  it('offers nothing on a turn it was not given, or where nothing can be sent', () => {
    expect(render([accepted('t2', 'go')], new Map([['t1', () => {}]]))).not.toContain('chat-accepted-cancel');
    expect(render([accepted('t1', 'go')], null)).not.toContain('chat-accepted-cancel');
  });

  it('calls the cancel it was given when pressed', async () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(dom.window.document.getElementById('root')!);
    const cancel = vi.fn();
    try {
      await act(async () => {
        root.render(
          <AcceptedTurnCancelCtx.Provider value={new Map([['t1', cancel]])}>
            <Transcript events={[accepted('t1', 'go')]} />
          </AcceptedTurnCancelCtx.Provider>,
        );
      });
      const button = dom.window.document.querySelector<HTMLButtonElement>('.chat-accepted-cancel');
      expect(button, 'the bubble drew no Cancel').toBeTruthy();
      await act(async () => button!.click());
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      vi.unstubAllGlobals();
    }
  });
});

describe('antigravity-steps-incomplete notice', () => {
  const incompleteNotice = (seq: number): RunEvent => ({
    seq,
    type: 'system',
    payload: {
      notice: 'Antigravity ended this turn with steps still in progress.',
      noticeKind: ANTIGRAVITY_STEPS_INCOMPLETE_NOTICE_KIND,
      provider: 'antigravity',
    },
  });

  it('renders localized notice with Continue when active, and settles without Continue once a user turn follows', async () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(dom.window.document.getElementById('root')!);
    const onContinue = vi.fn();
    try {
      await act(async () => {
        root.render(
          <StepsIncompleteContinueCtx.Provider value={{ onContinue }}>
            <Transcript events={[incompleteNotice(1)]} />
          </StepsIncompleteContinueCtx.Provider>,
        );
      });
      const btn = dom.window.document.querySelector<HTMLButtonElement>('.chat-notice-action');
      expect(btn?.textContent).toBe('Continue');
      await act(async () => btn!.click());
      expect(onContinue).toHaveBeenCalledTimes(1);

      await act(async () => {
        root.render(
          <StepsIncompleteContinueCtx.Provider value={{ onContinue }}>
            <Transcript events={[incompleteNotice(1), { seq: 2, type: 'user', payload: { text: 'continue' } }]} />
          </StepsIncompleteContinueCtx.Provider>,
        );
      });
      expect(dom.window.document.querySelector('.chat-notice-settled')).toBeTruthy();
      expect(dom.window.document.querySelector('.chat-notice-action')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      vi.unstubAllGlobals();
    }
  });

  it('omits Continue when no continue context is provided', () => {
    const html = renderToStaticMarkup(<Transcript events={[incompleteNotice(1)]} />);
    expect(html).toContain('Antigravity ended this turn with steps still in progress.');
    expect(html).not.toContain('chat-notice-action');
  });
});
