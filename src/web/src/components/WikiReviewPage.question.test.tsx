// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiChangeset, WikiChangesetOp, WikiChallengeQuestion } from '@orbit/shared';
import { WikiReviewPage } from './WikiReviewPage';

/**
 * A challenge's question in Review (contract `reviewModes.challenge.question`): maintenance asks where its investigation
 * needs the owner, never a bare question — what it found, the answer it suggests first and why — and the owner answers
 * with one press, or in their own words. The answer goes back to maintenance as information (`action: 'answer'`): the
 * challenge leaves the owner's list for the ones maintenance handles, where it says what they answered.
 *
 * The fetch below is a small server that moves the challenge from one list to the other once it is answered, as the
 * real one does (`wikiMaintenanceChallenges`).
 */

const SPACE = '0196b900-0000-7000-8000-0000000000dd';
const CHANGESET = '0196b900-0000-7000-8000-0000000000cc';
const OP = '0196b900-0000-7000-8000-0000000000ab';
const ENTRY = {
  id: '0196b900-0000-7000-8000-00000000eeee', spaceId: SPACE, kind: 'decision', title: 'The UI says Antigravity; model names keep Gemini',
  summary: 'Everywhere people read it, the provider is called Antigravity.', fields: {}, topics: [], aliases: [], anchors: [],
  anchorState: 'verified', trust: 'confirmed', status: 'active', currentRevision: 2, challenged: true, sources: [], history: [], exposure: [],
};

const QUESTION: WikiChallengeQuestion = {
  id: 'q-1', text: 'Should the model picker say Gemini or Antigravity?', revision: 2, askedAt: '2026-12-16T08:00:00.000Z',
  found: 'The provider list and the session header say Antigravity; the model picker still lists "Gemini 3 Pro".',
  why: 'The decision keeps Gemini for model names, and the picker lists models.',
  answers: [
    { label: 'Keep as decided', description: 'The picker lists models, so Gemini stays; the entry holds.' },
    { label: 'Antigravity everywhere', description: 'Amend the decision: the picker says Antigravity too.' },
  ],
};

let question: WikiChallengeQuestion = QUESTION;
let decides: Array<Record<string, unknown>> = [];

const op = (): WikiChangesetOp => ({
  id: OP, changesetId: CHANGESET, seq: 0, op: 'challenge', entryId: ENTRY.id, baseRevision: null,
  payload: { reason: 'The picker shows Gemini 3 Pro.', question, research: { asked: true, method: 3, revision: 2, verdict: null } },
  similar: [], tainted: false, decision: 'pending', decisionReason: null, decisionNote: null, resultEntryId: null, resultRevision: null,
  decidedAt: null, appliedByMode: null, spotCheck: false, entryTitle: ENTRY.title,
}) as unknown as WikiChangesetOp;

const changeset = (): WikiChangeset => ({
  id: CHANGESET, spaceId: SPACE, origin: 'agent', sessionId: null, toolCallId: null, rationale: 'a session', status: 'pending',
  createdAt: new Date(Date.now() - 60_000).toISOString(), decidedAt: null, expiresAt: null, ops: [op()],
}) as WikiChangeset;

const reply = (status: number, body: unknown): Response =>
  ({ ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  if (init?.method === 'POST' && url === `/api/wiki/changesets/${CHANGESET}/decide`) {
    const [decision] = (JSON.parse(String(init.body)) as { decisions: Array<Record<string, unknown>> }).decisions;
    decides.push(decision!);
    const answer = typeof decision!.answer === 'number' ? decision!.answer : null;
    question = { ...question, reply: { text: typeof decision!.note === 'string' ? decision!.note : QUESTION.answers[answer!]!.label, picked: answer, at: '2026-12-16T08:05:00.000Z' } };
    return reply(200, changeset());
  }
  const answered = question.reply !== undefined;
  if (url.startsWith('/api/wiki/review')) return reply(200, url.includes('handled=true') === answered ? [changeset()] : []);
  if (url.startsWith('/api/wiki/spaces')) {
    return reply(200, [{ id: SPACE, slug: 'orbit', title: 'Orbit', pendingOps: answered ? 0 : 1, maintenanceChallenges: answered ? 1 : 0 }]);
  }
  if (url.startsWith(`/api/wiki/entries/${ENTRY.id}`)) return reply(200, ENTRY);
  return reply(404, { message: `${url} is not in this fixture` });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('fetch', vi.fn(serve));
  question = QUESTION;
  decides = [];
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function mount(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/wiki/orbit/review']}><WikiReviewPage spaceSlug="orbit" /></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(card()).toBeTruthy());
}

const card = () => container.querySelector<HTMLElement>('.wk-question');
const answers = () => [...card()!.querySelectorAll<HTMLButtonElement>('.chat-q-opt-btn')];
const press = (button: HTMLElement) => act(async () => button.click());

describe('a challenge\'s question', () => {
  it('says what maintenance found, the answer it suggests first and why, and offers the owner\'s own words', async () => {
    await mount();
    expect(card()!.querySelector('.chat-q-header')!.textContent).toBe('Maintenance has a question');
    expect(card()!.querySelector('.chat-q-text')!.textContent).toBe(QUESTION.text);
    expect(card()!.querySelector('.wk-question-found')!.textContent).toBe(`What it found · ${QUESTION.found}`);
    expect(card()!.querySelector('.wk-question-why')!.textContent).toBe(`It suggests “Keep as decided” · ${QUESTION.why}`);
    expect(answers().map((button) => button.querySelector('.chat-q-opt-label')!.textContent)).toEqual(['Keep as decidedSuggested', 'Antigravity everywhere']);
    expect(answers()[0]!.classList.contains('is-suggested')).toBe(true);
    expect(answers().map((button) => button.querySelector('.chat-q-opt-desc')!.textContent)).toEqual(QUESTION.answers.map((one) => one.description));
    expect(card()!.querySelector<HTMLInputElement>('.chat-q-custom')!.placeholder).toBe('Or answer in your own words…');
    expect(card()!.querySelector<HTMLButtonElement>('.wk-question-own button')!.disabled).toBe(true);
  });

  it('is answered with one press of the suggestion, which goes back to maintenance and leaves the owner\'s list', async () => {
    await mount();
    await press(answers()[0]!);
    expect(decides).toEqual([{ opId: OP, action: 'answer', question: 'q-1', answer: 0 }]);
    await vi.waitFor(() => expect(container.querySelector('.rv-handled-line')?.textContent).toBe('1 challenge handled by maintenance'));
    expect(card()).toBeNull();
    await press(container.querySelector<HTMLButtonElement>('.rv-handled-line')!);
    await vi.waitFor(() => expect(container.querySelector('.rv-handled-row .d')?.textContent)
      .toBe('You answered “Keep as decided” · Maintenance continues from what it found.'));
    await press(container.querySelector<HTMLButtonElement>('.rv-handled-row')!);
    await vi.waitFor(() => expect(container.querySelector('.wk-question.is-answered')).not.toBeNull());
    const answered = container.querySelector('.wk-question.is-answered')!;
    expect(answered.textContent).toContain('You answered · Keep as decided');
    expect(answered.textContent).toContain('It went back to maintenance, which continues from what it found.');
    expect(answered.querySelectorAll('.chat-q-opt-btn')).toHaveLength(0);
  });

  it('is answered in the owner\'s own words, which go back as they were typed', async () => {
    await mount();
    const input = card()!.querySelector<HTMLInputElement>('.chat-q-custom')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, 'The picker lists models: leave it, but rename the header.');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(card()!.querySelector<HTMLButtonElement>('.wk-question-own button')!);
    expect(decides).toEqual([{ opId: OP, action: 'answer', question: 'q-1', note: 'The picker lists models: leave it, but rename the header.' }]);
  });
});
