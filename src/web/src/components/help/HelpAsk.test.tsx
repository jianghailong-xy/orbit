// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { ACCOUNT_HEADER, enterAccount, setAccounts } from '../../lib/accounts';
import { resolve } from 'node:path';
import { act, Fragment, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managedRunnerDisplay, type GuideActionCard, type GuideCheck, type GuideCheckOffer, type GuideFeedbackCard, type GuideReplyCard, type HelpAskConversation, type HelpAskList, type HelpAskMessage, type HelpAskStuck, type HelpArticleMeta, type HelpIndex, type ManagedRunnerStatus } from '@orbit/shared';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../../lib/locale';
import { HelpDrawerProvider, useHelpDrawer } from '../../lib/helpDrawer';
import { GuideProvider, useGuide, type GuideAt } from '../../lib/guide';
import { rightSlot, useSlotOccupant } from '../../lib/rightSlot';
import { HELP_ERROR_ATTR } from '../../lib/help/drawerArticles';
import { HELP_ASK_QUESTION_CHARS, helpAskQuery } from '../../lib/help/helpAsk';
import { acme, OWN } from '../../test/teamAccount';
import { HelpDrawer } from '../HelpDrawer';
import { GuidePanel } from '../GuidePanel';
import { FirstRunGuide } from '../FirstRunGuide';
import { HelpQuestionPage } from '../../pages/help/HelpQuestionsPage';

/**
 * The guide's Ask (docs/mocks/guide-in-ask board 04 ④; help-center board 02 ①–②): suggested questions from the page
 * and its errors, the page chip, "Reads only · asks before changing", asking; and an answer with its [n] chips,
 * sources, link buttons and Did this answer it?. The server answers on its own DeepSeek key; here the real panel runs
 * over a stand-in server.
 */

const meta = (slug: string, over: Partial<HelpArticleMeta> = {}): HelpArticleMeta => ({
  slug,
  title: slug,
  summary: `About ${slug}.`,
  category: 'get-started',
  routes: [],
  errors: [],
  platforms: ['web'],
  common: false,
  updated: '2026-11-14',
  ...over,
});

const INDEX: HelpIndex = {
  categories: [
    { slug: 'get-started', title: 'Get started' },
    { slug: 'machines-and-engines', title: 'Machines & engines' },
  ],
  articles: [
    meta('orbit-in-five-minutes', { title: 'Orbit in five minutes' }),
    meta('add-your-first-machine', { title: 'Add a machine' }),
    meta('connect-a-model', { title: 'Connect a model: subscription or API key' }),
    meta('your-first-task', { title: 'Your first task' }),
    meta('a-machine-shows-offline', {
      title: 'A machine shows Offline', category: 'machines-and-engines', routes: ['/settings/machines'], errors: ['runner.offline'],
    }),
    meta('add-a-second-machine', { title: 'Add a second machine', category: 'machines-and-engines', routes: ['/settings/machines'] }),
  ],
};

const AT = '2026-11-26T10:00:00.000Z';
const said = (role: HelpAskMessage['role'], text: string, error?: string): HelpAskMessage => ({ role, text, at: AT, ...(error ? { error } : {}) });
/** The Ask GET /api/help/ask/s-ask answers with. */
let conversation: HelpAskConversation = { id: 's-ask', title: '', page: null, status: 'answered', messages: [], createdAt: AT, checks: [], actions: [], feedback: [], replies: [] };
const otherConversation: HelpAskConversation = { id: 'other-ask', title: 'Other question', page: null, status: 'answered', messages: [said('user', 'Other question'), said('assistant', 'Other answer.')], createdAt: AT, checks: [], actions: [], feedback: [], replies: [] };
let historyList: HelpAskList = { questions: [] };
const ask = (messages: HelpAskMessage[], status: HelpAskConversation['status'] = 'answered', checks: GuideCheck[] = []) => {
  conversation = { id: 's-ask', title: messages[0]?.text ?? '', page: null, status, messages, createdAt: AT, checks, actions: [], feedback: [], replies: [] };
};
/** What a case's own doors answer, before the stand-in server's: a status and a body, or null to pass. */
let doors: (url: string, init?: RequestInit) => [number, unknown] | null = () => null;

const STUCK: HelpAskStuck = {
  admin: { name: 'Alex Li' },
  sentToAdmin: null,
};
let stuck: HelpAskStuck = STUCK;
let posts: Array<{ url: string; body: unknown }> = [];
let heldPostUrl: string | null = null;
let heldPostResolver: ((status: number) => void) | null = null;
/** Did this answer it?'s POST /api/help/feedback bodies, kept apart from `posts`. */
let votes: unknown[] = [];
let container: HTMLDivElement;
let root: Root | null = null;
let queryClient: QueryClient;
let setColumnHost: (on: boolean) => void = () => {};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  // Signed in, as the drawer always is: link buttons resolve for the reader's account.
  localStorage.setItem('orbit_token', 'tok');
  posts = [];
  historyList = { questions: [] };
  heldPostUrl = null;
  heldPostResolver = null;
  votes = [];
  stuck = STUCK;
  doors = () => null;
  ask([]);
  // As Chromium answers it: a Promise. An effect that returns it hands React a cleanup that is not a function.
  Element.prototype.scrollIntoView = function scrollIntoView() {
    return Promise.resolve();
  } as unknown as Element['scrollIntoView'];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/help/feedback' && init?.method === 'POST') {
        votes.push(JSON.parse(String(init.body)));
        return new Response(null, { status: 204 });
      }
      if (init?.method === 'POST') posts.push({ url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
      if (init?.method === 'POST' && heldPostUrl === url) {
        heldPostUrl = null;
        const response = await new Promise<Response>((resolve) => {
          heldPostResolver = (status) => resolve(new Response(JSON.stringify(status < 400 ? { id: 's-ask' } : { message: 'Temporary error' }), { status, headers: { 'content-type': 'application/json' } }));
        });
        if (!response.ok) return response;
      }
      if (url === '/api/help/ask/s-ask/messages' && init?.method === 'POST') {
        const { content } = JSON.parse(String(init.body)) as { content: string };
        ask([...conversation.messages, said('user', content)], 'working');
      }
      const answer: [number, unknown] = doors(url, init) ??
        (url === '/api/help'
          ? [200, INDEX]
          : url === '/api/help/articles/a-machine-shows-offline'
            ? [200, { ...INDEX.articles[4], body: 'A machine that sleeps stops beating.' }]
            : url === '/api/help/ask/conversations'
              ? [200, historyList]
              : url === '/api/help/ask/other-ask'
                ? [200, otherConversation]
                : url === '/api/help/ask' && init?.method === 'POST'
              ? [201, { id: 's-ask' }]
              : url === '/api/help/ask/s-ask' || url === '/api/help/ask/s-ask/messages'
                ? [url.endsWith('/messages') ? 201 : 200, conversation]
                : url === '/api/users/me'
                  ? [200, { id: 'u1', email: 'ada@example.com', name: 'Ada', createdAt: '', role: 'MEMBER', preferences: {} }]
                  : url === '/api/runners'
                    ? [200, [{ id: 'r-build', name: 'build-box', lastHeartbeatAt: null }]]
                    : url === '/api/workspaces'
                      ? [200, []]
                      : url === '/api/help/ask/s-ask/stuck'
                        ? [200, stuck]
                        : url === '/api/help/ask/s-ask/admin' && init?.method === 'POST'
                          ? [201, { taskId: 't-admin', adminName: 'Alex Li', at: '2026-11-16T12:00:00.000Z' }]
                          : [404, { statusCode: 404, message: `Cannot GET ${url}` }]);
      return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    root = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
  act(() => rightSlot.closeAll());
  setAccounts(null);
  enterAccount(null);
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function Where() {
  const location = useLocation();
  const help = useHelpDrawer();
  return <div data-testid="where" data-path={location.pathname} data-slug={help.slug ?? ''} />;
}

function Opener({ at }: { at?: GuideAt }) {
  const guide = useGuide();
  return <>
    {!guide.open && <button type="button" data-testid="open" onClick={() => guide.openGuide(at)} />}
    <button type="button" data-testid="select-other-ask" onClick={() => guide.setGuideSession('other-ask')} />
    <button type="button" data-testid="select-original-ask" onClick={() => guide.setGuideSession('s-ask')} />
  </>;
}

function GuideActionsForTest() {
  const guide = useGuide();
  return <>
    <button type="button" data-testid="handoff-question" onClick={() => guide.openGuide({ query: 'Handed-over question' })} />
    <button type="button" data-testid="handoff-article" onClick={() => guide.openGuide({ article: 'a-machine-shows-offline' })} />
    <button type="button" data-testid="handoff-other-article" onClick={() => guide.openGuide({ article: 'add-a-second-machine' })} />
    <button type="button" data-testid="explain-with-draft" onClick={() => guide.explainFailure({ objectKind: 'machine', objectId: 'build-box', failureKind: 'runner.offline' })} />
  </>;
}

function ColumnHostSlot() {
  const [hosted, setHosted] = useState(false);
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  setColumnHost = setHosted;
  useSlotOccupant('project', hosted, () => setHosted(false), 'Project', hostEl ?? undefined);
  return hosted ? <div data-testid="column-host" ref={setHostEl} /> : null;
}

async function mount(path: string, at?: GuideAt, errorCard = false) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient = client;
  // Every test reads English without a provider; one that stored a language gets the provider that follows it.
  const Language = localStorage.getItem(UI_LANGUAGE_STORAGE_KEY) ? LocaleProvider : Fragment;
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <Language>
        <MemoryRouter initialEntries={[path]}>
          <HelpDrawerProvider>
            <GuideProvider>
              <Routes>
                <Route path="*" element={errorCard ? <div {...{ [HELP_ERROR_ATTR]: 'runner.offline' }}>build-box is offline</div> : <main />} />
              </Routes>
              <Where />
              <Opener at={at} />
              <GuideActionsForTest />
              <ColumnHostSlot />
              <HelpDrawer />
              <GuidePanel />
            </GuideProvider>
          </HelpDrawerProvider>
        </MemoryRouter>
        </Language>
      </QueryClientProvider>,
    );
  });
  await click(container.querySelector<HTMLElement>('[data-testid="open"]')!);
}

async function click(el: HTMLElement) {
  await act(async () => el.click());
  await settle();
}

function holdPost(url: string) {
  heldPostUrl = url;
}

async function resolveHeldPost(status = 201) {
  const resolve = heldPostResolver;
  expect(resolve).not.toBeNull();
  await act(async () => resolve!(status));
  await settle();
}

const pane = () => container.querySelector<HTMLElement>('[data-help-pane="ask"]')!;
const where = () => container.querySelector<HTMLElement>('[data-testid="where"]')!.dataset;
/** Anywhere on the page: the past conversations are a card outside the panel. */
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name);

describe('a new question (board 02 ①)', () => {
  it('suggestions from the page and its errors, the page chip, read-only until approved, and asking: no machine to pick', async () => {
    await mount('/settings/machines', undefined, true);
    expect(pane().querySelector('.help-ask-runs-on')).toBeNull();
    const suggestions = [...pane().querySelectorAll('.help-ask-suggestion')].map((b) => b.textContent);
    expect(suggestions).toHaveLength(3);
    expect(suggestions[0]).toBe('Why is build-box offline?');
    expect(suggestions).toContain('How do I add a second machine?');
    expect(pane().querySelector('[data-help-ask-chip]')!.textContent).toContain('Settings → Machines');
    expect(pane().querySelector('.help-ask-readonly')!.textContent).toBe('Reads only · asks before changing');

    ask([said('user', 'Why is build-box offline?')], 'working');
    await click(pane().querySelectorAll<HTMLElement>('.help-ask-suggestion')[0]);
    expect(posts).toEqual([{
      url: '/api/help/ask',
      body: {
        content: 'Why is build-box offline?',
        surface: 'drawer',
        page: { route: '/settings/machines', label: 'Settings → Machines', errors: ['runner.offline'] },
      },
    }]);
    expect(pane().dataset.helpAskSession).toBe('s-ask');
  });

  it('the chip comes off and the question is sent without the page', async () => {
    await mount('/settings/machines');
    await click(button('Remove Settings → Machines')!);
    expect(pane().querySelector('[data-help-ask-chip]')).toBeNull();
    await click(pane().querySelectorAll<HTMLElement>('.help-ask-suggestion')[0]);
    expect((posts[0].body as { page: unknown }).page).toBeNull();
  });

  it('takes a query handed over from a search, and an article as its chip', async () => {
    await mount('/', { query: 'pool account' });
    expect(pane().querySelector('textarea')!.value).toBe('pool account');
    await act(async () => root!.unmount());
    root = null;
    container.remove();

    // "Ask the assistant about this" on an article hands the article over: it rides as the chip.
    await mount('/', { article: 'a-machine-shows-offline' });
    expect(container.querySelector('[data-help-ask-chip]')!.textContent).toContain('Article: A machine shows Offline');
    await click(pane().querySelectorAll<HTMLElement>('.help-ask-suggestion')[0]);
    expect((posts[0].body as { page: unknown }).page).toEqual({
      route: '/help/machines-and-engines/a-machine-shows-offline', label: 'Article: A machine shows Offline', errors: [],
    });
  });
});

describe('an answer (board 02 ②)', () => {
  it('[n] chips opening the article, sources, link buttons, and Did this answer it?', async () => {
    ask([
      said('user', 'Why is build-box offline?'),
      said('assistant', [
        'build-box last checked in **2 h 4 min ago**, so it most likely went to sleep [1].',
        '',
        '1. Wake build-box [1].',
        '2. Turn off sleep while plugged in [2].',
        '',
        '[Open build-box](orbit:/settings/machines/r-build)',
        '',
        'Sources:',
        '[1] [A machine shows Offline](orbit:/help/machines-and-engines/a-machine-shows-offline)',
        '[2] [Keep a machine awake for long tasks](orbit:/help/machines-and-engines/keep-a-machine-awake)',
      ].join('\n')),
    ]);
    await mount('/', { askSession: 's-ask' });
    expect(pane().querySelector('.help-ask-question')!.textContent).toBe('Why is build-box offline?');
    expect(pane().querySelector('.help-ask-meta')).toBeNull();
    const chips = [...pane().querySelectorAll<HTMLElement>('.help-ask-answer-body .help-ask-cite')];
    expect(chips.map((c) => c.textContent)).toEqual(['1', '1', '2']);
    expect([...pane().querySelectorAll('.help-ask-source')].map((s) => s.textContent)).toEqual([
      'A machine shows Offline', 'Keep a machine awake for long tasks',
    ]);
    expect(pane().querySelector('.help-ask-answer-body')!.textContent).not.toContain('Sources');
    const open = pane().querySelector<HTMLElement>('.help-ask-button')!;
    expect(open.textContent).toBe('Open build-box ›');
    expect(open.dataset.orbitLink).toBe('orbit:/settings/machines/r-build');

    expect(pane().querySelector('[data-help-still-stuck]')).toBeNull();
    expect(votes).toEqual([]);
    await click(button('Yes')!);
    // The answer's Yes / No, by the Ask and the question's place in it, and nothing of either's words.
    expect(votes).toEqual([{ kind: 'answer', id: 's-ask:0', helpful: true }]);
    await click(button('No')!);
    expect(votes).toEqual([{ kind: 'answer', id: 's-ask:0', helpful: true }, { kind: 'answer', id: 's-ask:0', helpful: false }]);
    expect(pane().querySelector('[data-help-still-stuck]')).not.toBeNull();

    // A citation opens its article in the Help center, over the panel (board 04 ④ ③).
    await click([...pane().querySelectorAll<HTMLElement>('.help-ask-answer-body .help-ask-cite')][2]);
    expect(where().slug).toBe('keep-a-machine-awake');
  });

  it('a link button goes where it points, inside Orbit', async () => {
    ask([said('user', 'Where are paused sessions?'), said('assistant', 'They are under [Paused sessions](orbit:/sessions).')]);
    await mount('/', { askSession: 's-ask' });
    expect(pane().querySelector('.help-ask-answer-body')!.textContent).toBe('They are under Paused sessions.');
    await click(pane().querySelector<HTMLElement>('.help-ask-button')!);
    expect(where().path).toBe('/sessions');
  });

  it('while the server answers: Looking…, and no follow-up until it has', async () => {
    ask([said('user', 'Why is build-box offline?')], 'working');
    await mount('/', { askSession: 's-ask' });
    expect(pane().querySelector('.help-ask-working')!.textContent).toBe('Looking…');
    expect(pane().querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask a follow-up"]')).not.toBeNull();
    expect(button('Send')!.disabled).toBe(true);
    expect(button('Yes')).toBeUndefined();
  });

  it('the answer shows as it is written, with no verdict until it is whole, and is followed only from the end', async () => {
    const scrolls = vi.spyOn(Element.prototype, 'scrollIntoView');
    const write = async (draft: string) => {
      conversation = { ...conversation, draft };
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
    };
    ask([said('user', 'Why is build-box offline?')], 'working');
    await mount('/', { askSession: 's-ask' });
    await write('It sleeps [1]. [Open bu');
    expect(pane().querySelector('.help-ask-answer-body')!.textContent!.trim()).toBe('It sleeps 1.');
    expect(pane().querySelector('.help-ask-working')).toBeNull();
    expect(button('Yes')).toBeUndefined();
    expect(button('Send')!.disabled).toBe(true);

    // Scrolled up to read: the next words do not pull the page down.
    const thread = pane().querySelector('.help-ask-thread')!;
    Object.defineProperties(thread, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
    act(() => { thread.dispatchEvent(new Event('scroll')); });
    scrolls.mockClear();
    await write('It sleeps [1]. Wake it.');
    expect(pane().querySelector('.help-ask-answer-body')!.textContent).toContain('Wake it.');
    expect(scrolls).not.toHaveBeenCalled();

    ask([said('user', 'Why is build-box offline?'), said('assistant', 'It sleeps. Wake it up.')]);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
    expect(pane().querySelector('.help-ask-answer-body')!.textContent).toContain('Wake it up.');
    expect(button('Yes')).toBeDefined();
    scrolls.mockRestore();
  });

  it('an answer that did not come says why, and the question can be asked again', async () => {
    ask([said('user', 'Why is build-box offline?'), said('assistant', '', 'DeepSeek answered 503. Ask again in a moment.')], 'failed');
    await mount('/', { askSession: 's-ask' });
    expect(pane().querySelector('.help-ask-error')!.textContent).toBe('DeepSeek answered 503. Ask again in a moment.');
    expect(button('Yes')).toBeUndefined();
    const box = pane().querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask a follow-up"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(box, 'Try again');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button('Send')!.disabled).toBe(false);
  });
});

describe('Still stuck (board 02 ② right frame, side note 5)', () => {
  const ANSWERED: HelpAskMessage[] = [
    said('user', 'Why is payments-api offline?'),
    said('assistant', [
      'mia-macbook went to sleep [1]. Your key OPENAI_API_KEY=sk-proj-Ab12Cd34Ef56Gh78Ij90Kl12 is fine.',
      '',
      'Sources:',
      '[1] [A machine shows Offline](orbit:/help/machines-and-engines/a-machine-shows-offline)',
    ].join('\n')),
  ];
  const stuckCard = () => pane().querySelector<HTMLElement>('[data-help-still-stuck]');
  const row = (which: string) => pane().querySelector<HTMLButtonElement>(`[data-help-stuck="${which}"]`);

  async function answeredNo() {
    ask(ANSWERED);
    await mount('/', { askSession: 's-ask' });
    expect(stuckCard()).toBeNull();
    await click(button('No')!);
    expect(stuckCard()).not.toBeNull();
  }

  it('offers the two ways out, in the board\'s words', async () => {
    await answeredNo();
    expect(stuckCard()!.textContent).toContain('Still stuck?');
    expect(stuckCard()!.textContent).toContain("Say what's still wrong and the assistant tries again, or hand it to a person.");
    expect(row('retry')!.textContent).toContain("Tell it what's still wrong");
    expect(row('admin')!.textContent).toContain('Ask your admin');
    expect(row('admin')!.textContent).toContain('Alex Li · sends this chat as a task');
    expect(stuckCard()!.querySelectorAll('[data-help-stuck]')).toHaveLength(2);
    expect(stuckCard()!.textContent).not.toContain('GitHub');
  });

  it("Tell it what's still wrong puts the cursor in this Ask's composer, and the follow-up is the same Ask's next question", async () => {
    await answeredNo();
    await click(row('retry')!);
    const box = pane().querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask a follow-up"]')!;
    expect(document.activeElement).toBe(box);
    expect(pane().dataset.helpAskSession).toBe('s-ask');

    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(box, 'It is awake and still shows Offline.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button('Send')!);
    expect(posts).toEqual([
      { url: '/api/help/ask/s-ask/stuck', body: { choice: 'retry' } },
      { url: '/api/help/ask/s-ask/messages', body: { content: 'It is awake and still shows Offline.' } },
    ]);
    expect(pane().dataset.helpAskSession).toBe('s-ask');
    // The follow-up shows at once, being answered.
    expect([...pane().querySelectorAll('.help-ask-question')].map((q) => q.textContent)).toEqual([
      'Why is payments-api offline?', 'It is awake and still shows Offline.',
    ]);
    expect(pane().querySelector('.help-ask-working')!.textContent).toBe('Looking…');
  });

  it('Ask your admin is not offered to an admin (the server names no admin for one)', async () => {
    stuck = { ...STUCK, admin: null };
    await answeredNo();
    expect(row('retry')).not.toBeNull();
    expect(row('admin')).toBeNull();
    expect(stuckCard()!.textContent).not.toContain('Ask your admin');
  });

  it('Ask your admin has the server send the conversation to the admin as a task, and says so', async () => {
    await answeredNo();
    await click(row('admin')!);
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/admin', body: undefined }]);
    expect(row('admin')!.textContent).toContain('Sent to Alex Li. It is in their tasks.');
    expect(row('admin')!.disabled).toBe(true);
    // Nothing of the removed Waiting on you inbox: no /waiting route is asked for or gone to.
    const asked = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map(([u]) => u);
    expect(asked.some((u) => u.includes('waiting'))).toBe(false);
    expect(where().path).toBe('/');
  });

  it('already sent, it says so and is not sent again', async () => {
    stuck = { ...STUCK, sentToAdmin: { adminName: 'Alex Li', at: '2026-11-15T10:00:00.000Z' } };
    await answeredNo();
    expect(row('admin')!.textContent).toContain('Sent to Alex Li.');
    expect(row('admin')!.disabled).toBe(true);
  });
});

describe('the Send feedback card (guide-in-ask boards 08 and 09)', () => {
  // A card's unsent edits outlive the panel, so each test has a card of its own.
  let DRAFT: GuideFeedbackCard;
  let SEND: string;
  let card = 0;
  beforeEach(() => {
    DRAFT = {
      id: `f-${++card}`, state: 'offered', feedback: 'bug', title: 'Merge spins', report: 'What happened\nIt spins', attachmentIds: [], receivable: true, sentAt: null, status: null, updates: [],
    };
    SEND = `/api/help/ask/s-ask/feedback/${DRAFT.id}`;
  });
  const feedback = () => pane().querySelector<HTMLElement>('[data-guide-feedback]');
  const field = (label: string) => feedback()!.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
  const press = (name: string) => click([...feedback()!.querySelectorAll('button')].find((b) => b.textContent === name)!);
  const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const offered = (card: GuideFeedbackCard) => {
    ask([said('user', 'Merge is broken'), { ...said('assistant', 'Here is the report.'), card: { kind: 'send-feedback', feedbackId: card.id, feedback: card.feedback, title: card.title, report: card.report } }]);
    conversation = { ...conversation, page: { route: '/sessions/abc', label: 'Session', errors: [] }, feedback: [card] };
  };

  it('is filled in to read, and one press confirms and sends it as drafted', async () => {
    offered(DRAFT);
    await mount('/', { askSession: 's-ask' });
    expect(feedback()!.textContent).toContain('Bug: Merge spins');
    expect([...feedback()!.querySelectorAll('b')].map((b) => b.textContent)).toEqual(['What happened']);
    expect(feedback()!.querySelectorAll('input:not([type="checkbox"]), textarea')).toHaveLength(0);
    await press('Confirm and send');
    expect(posts).toEqual([{ url: SEND, body: { feedback: 'bug', title: 'Merge spins', report: DRAFT.report, includePage: true } }]);
  });

  it('shows the draft, who gets it and what goes with it, and sends the words as edited', async () => {
    offered(DRAFT);
    doors = (url) => {
      if (url !== SEND) return null;
      conversation = { ...conversation, feedback: [{ ...DRAFT, state: 'sent', feedback: 'request', title: 'Merge never ends', sentAt: AT, status: 'new' }] };
      return [200, conversation];
    };
    await mount('/', { askSession: 's-ask' });
    for (const words of ['Send feedback', 'Drafted by the assistant', 'Goes to the admins of this Orbit', "Your name and email, and Orbit's version", 'The page: Session', 'Only this report, not the conversation']) {
      expect(feedback()!.textContent).toContain(words);
    }
    expect(posts).toEqual([]);
    await press('Edit');
    await press('Feature request');
    await type(field('Title'), 'Merge never ends');
    await type(field('Report'), 'It never ends');
    await click(feedback()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    await press('Confirm and send');
    expect(posts).toEqual([{ url: SEND, body: { feedback: 'request', title: 'Merge never ends', report: 'It never ends', includePage: false } }]);
    expect(feedback()!.dataset.guideFeedback).toBe('sent');
    expect(feedback()!.textContent).toContain('Your feature request' + 'Merge never ends' + 'Sent');
    await press('Show what was sent');
    expect(feedback()!.querySelector('pre')!.textContent).toBe('What happened\nIt spins');
  });

  it('keeps the edits, and a dismissal, when the panel is closed and opened again', async () => {
    offered(DRAFT);
    await mount('/', { askSession: 's-ask' });
    const reopen = async () => {
      await act(async () => root!.unmount());
      container!.remove();
      await mount('/', { askSession: 's-ask' });
    };
    await press('Edit');
    await type(field('Report'), 'My own words');
    await reopen();
    expect(field('Report').value).toBe('My own words');
    await press('Done');
    expect(feedback()!.textContent).toContain('My own words');
    await press('Dismiss');
    await reopen();
    expect(feedback()).toBeNull();
  });

  it('refused, it says why, keeps the words and can be tried again', async () => {
    offered(DRAFT);
    doors = (url) => (url === SEND ? [429, { message: 'You can send 20 reports a day. Try again tomorrow.' }] : null);
    await mount('/', { askSession: 's-ask' });
    await press('Edit');
    await type(field('Title'), 'My own title');
    await press('Confirm and send');
    expect(feedback()!.querySelector('[role="alert"]')!.textContent).toBe('You can send 20 reports a day. Try again tomorrow.');
    expect(field('Title').value).toBe('My own title');
    expect(field('Title').readOnly).toBe(false);
    await press('Try again');
    expect(posts).toHaveLength(2);
  });

  it('carries the images of the conversation, but for those left out', async () => {
    offered({ ...DRAFT, attachmentIds: ['img-1', 'img-2'] });
    await mount('/', { askSession: 's-ask' });
    const remove = () => feedback()!.querySelectorAll<HTMLButtonElement>('[aria-label="Leave this image out"]');
    expect(remove()).toHaveLength(2);
    expect(feedback()!.textContent).toContain('Only this report and its images, not the conversation');
    await click(remove()[0]);
    await press('Confirm and send');
    expect((posts[0].body as { attachmentIds: string[] }).attachmentIds).toEqual(['img-2']);
  });

  const thread = () => [...feedback()!.querySelectorAll('.feedback-said, .feedback-event')].map((row) => (row.querySelector('.feedback-said-words') ?? row.querySelector('.feedback-status'))!.textContent);

  it('shows the unread updates oldest first, marked new, folds the read ones, and says once that they were read', async () => {
    offered({ ...DRAFT, state: 'sent', sentAt: AT, status: 'resolved', updates: [
      { id: 'u-1', note: 'In the next update.', status: 'planned', sender: false, by: 'Alex Li', agent: false, at: AT, read: true },
      { id: 'u-2', note: 'Found the cause.', status: null, sender: false, by: 'Alex Li', agent: true, at: AT, read: false },
      { id: 'u-3', note: null, status: 'resolved', sender: false, by: 'Alex Li', agent: true, at: AT, read: false },
    ] });
    doors = (url) => {
      if (!url.endsWith('/read')) return null;
      conversation = { ...conversation, feedback: conversation.feedback!.map((sent) => ({ ...sent, updates: sent.updates.map((update) => ({ ...update, read: true })) })) };
      return [200, {}];
    };
    await mount('/', { askSession: 's-ask' });
    expect(feedback()!.textContent).toContain('Your bug report' + 'Merge spins' + 'Resolved');
    expect(thread()).toEqual(['Found the cause.', 'Resolved']);
    expect(feedback()!.textContent).not.toContain('Alex Li');
    expect(pane().textContent).not.toContain('Did this answer it?');
    expect(posts.map((post) => post.url)).toEqual([`${SEND}/updates/u-3/read`]);
    // Read, the marks stay while the person is reading.
    await press('Show 1 earlier message');
    expect(thread()).toEqual(['In the next update.', 'Planned', 'Found the cause.', 'Resolved']);
    expect(feedback()!.querySelectorAll('.feedback-new')).toHaveLength(2);
  });

  it('shows only the newest once all are read, with the reply it answers', async () => {
    const read = { status: null, sender: false, by: 'Alex Li', agent: true, at: AT, read: true };
    offered({ ...DRAFT, state: 'sent', sentAt: AT, status: 'planned', updates: [
      { ...read, id: 'u-1', note: 'First.' }, { ...read, id: 'u-2', note: 'Mine.', sender: true, read: false }, { ...read, id: 'u-3', note: 'Third.' },
    ] });
    await mount('/', { askSession: 's-ask' });
    expect(thread()).toEqual(['Mine.', 'Third.']);
    expect(feedback()!.querySelectorAll('.feedback-new')).toHaveLength(0);
    expect([...feedback()!.querySelectorAll('button')].map((b) => b.textContent)).toContain('Show 1 earlier message');
    expect(posts).toEqual([]);
  });

  it('takes a reply on the card, and keeps the words when it was not sent', async () => {
    const sent: GuideFeedbackCard = { ...DRAFT, state: 'sent', sentAt: AT, status: 'resolved', updates: [{ id: 'u-1', note: 'Fixed.', status: null, sender: false, by: 'Alex Li', agent: true, at: AT, read: true }] };
    offered(sent);
    let refuse = true;
    doors = (url) => {
      if (!url.endsWith('/replies')) return null;
      if (refuse) return [429, { message: 'Try again tomorrow.' }];
      conversation = { ...conversation, feedback: [{ ...sent, updates: [...sent.updates, { id: 'r-1', note: 'Still fails.', status: null, sender: true, by: 'Mia', agent: false, at: AT, read: false }] }] };
      return [200, conversation];
    };
    await mount('/', { askSession: 's-ask' });
    expect([...feedback()!.querySelectorAll('button')].some((b) => b.textContent === 'Reply')).toBe(false);
    await type(field('Reply to the admins'), 'Still fails.');
    await press('Reply');
    expect(feedback()!.querySelector('[role="alert"]')!.textContent).toBe('Try again tomorrow.');
    expect(field('Reply to the admins').value).toBe('Still fails.');
    refuse = false;
    await press('Reply');
    expect(posts.at(-1)).toEqual({ url: `${SEND}/replies`, body: { note: 'Still fails.' } });
    expect(thread()).toEqual(['Fixed.', 'Still fails.']);
    expect(field('Reply to the admins').value).toBe('');
  });

  // POST …/feedback/:feedbackId/replies needs a member (apiserver auth/team-role-cases.ts).
  it.each([
    ['their own account', OWN, true], ['a team they own', acme('OWNER'), true], ['a team they administer', acme('ADMIN'), true],
    ['a team they are a member of', acme('MEMBER'), true], ['a team they only look on in', acme('VIEWER'), false],
  ] as const)('in %s, shows the report and its updates and offers a reply where the server takes one', async (_where, account, offers) => {
    setAccounts([OWN, acme(account.kind === 'TEAM' ? account.role : undefined)]);
    enterAccount(account);
    offered({ ...DRAFT, state: 'sent', sentAt: AT, status: 'resolved', updates: [{ id: 'u-1', note: 'Fixed.', status: null, sender: false, by: 'Alex Li', agent: true, at: AT, read: false }] });
    await mount('/', { askSession: 's-ask' });
    expect(feedback()!.textContent).toContain('Your bug report' + 'Merge spins' + 'Resolved');
    expect(thread()).toEqual(['Fixed.']);
    expect(posts.map((post) => post.url)).toEqual([`${SEND}/updates/u-1/read`]);
    await press('Show what was sent');
    expect(feedback()!.querySelector('pre')!.textContent).toBe(DRAFT.report);
    expect(!!field('Reply to the admins')).toBe(offers);
  });

  describe('a reply the assistant drafted', () => {
    const REPORT = { askId: 's-ask', feedbackId: 'f-r', title: 'Merge spins', status: 'planned' as const };
    const reply = () => pane().querySelector<HTMLElement>('[data-guide-reply]');
    const pressReply = (name: string) => click([...reply()!.querySelectorAll('button')].find((b) => b.textContent!.startsWith(name))!);
    const drafted = (id: string, over: Partial<GuideReplyCard> = {}) => {
      ask([said('user', 'Tell them it works'), { ...said('assistant', 'I drafted a reply.'), card: { kind: 'reply-feedback', replyId: id, feedbackId: null, note: 'It works.' } }]);
      conversation = { ...conversation, replies: [{ id, state: 'offered', note: 'It works.', report: REPORT, choices: [], sentAt: null, ...over }] };
      doors = (url) => {
        if (!url.includes('/replies/')) return null;
        const { body } = posts.at(-1) as { body: { note: string } };
        conversation = { ...conversation, replies: [{ ...conversation.replies[0], state: 'sent', note: body.note, report: REPORT, sentAt: AT }] };
        return [200, conversation];
      };
    };

    it('names its report, sends nothing by itself, and sends the words as edited', async () => {
      drafted('p-1');
      await mount('/', { askSession: 's-ask' });
      for (const words of ['Reply to the admins', 'About: Merge spins', 'It works.']) expect(reply()!.textContent).toContain(words);
      expect(posts).toEqual([]);
      await pressReply('Edit');
      await type(reply()!.querySelector('textarea')!, 'It works now.');
      await pressReply('Confirm and send');
      expect(posts).toEqual([{ url: '/api/help/ask/s-ask/replies/p-1', body: { note: 'It works now.', feedbackId: 'f-r' } }]);
      expect(reply()!.dataset.guideReply).toBe('sent');
      expect(reply()!.textContent).toContain('It works now.');
    });

    it('asks which report where that is not clear, and goes when it is not to be sent', async () => {
      drafted('p-2', { report: null, choices: [{ ...REPORT, feedbackId: 'f-other', title: 'Paste' }, REPORT] });
      await mount('/', { askSession: 's-ask' });
      expect(reply()!.textContent).toBe('Which report is it about?' + 'PastePlanned' + 'Merge spinsPlanned');
      await pressReply('Merge spins');
      expect(reply()!.textContent).toContain('About: Merge spins');
      await pressReply('Don');
      expect(reply()).toBeNull();
      expect(posts).toEqual([]);
    });
  });

  it('folds an earlier draft once the conversation has a later card, and opens it again on Show', async () => {
    const later: GuideFeedbackCard = { ...DRAFT, id: 'f-later', state: 'sent', sentAt: AT, status: 'new' };
    const carries = (c: GuideFeedbackCard) => ({ kind: 'send-feedback' as const, feedbackId: c.id, feedback: c.feedback, title: c.title, report: c.report });
    ask([
      said('user', 'Merge is broken'), { ...said('assistant', 'Here is the report.'), card: carries(DRAFT) },
      said('user', 'It is the button'), { ...said('assistant', 'Here it is again.'), card: carries(later) },
    ]);
    conversation = { ...conversation, feedback: [DRAFT, later] };
    await mount('/', { askSession: 's-ask' });
    expect(feedback()!.textContent).toBe('Earlier draft, not sent' + 'Show');
    expect(pane().textContent).not.toContain('Confirm and send');
    await press('Show');
    expect(feedback()!.textContent).toContain('Bug: Merge spins');
    expect(feedback()!.textContent).toContain('Confirm and send');
  });

  it('cannot be sent where nobody can receive it', async () => {
    offered({ ...DRAFT, receivable: false });
    await mount('/', { askSession: 's-ask' });
    expect(feedback()!.textContent).toContain('There is no admin on this Orbit to send it to.');
    expect([...feedback()!.querySelectorAll('button')].find((b) => b.textContent === 'Confirm and send')!.disabled).toBe(true);
  });

  it('is put away by Dismiss with nothing sent, and an empty report cannot be sent', async () => {
    offered(DRAFT);
    await mount('/', { askSession: 's-ask' });
    await press('Edit');
    await type(field('Report'), '  ');
    for (const name of ['Done', 'Confirm and send']) {
      expect([...feedback()!.querySelectorAll('button')].find((b) => b.textContent === name)!.disabled).toBe(true);
    }
    await press('Dismiss');
    expect(feedback()).toBeNull();
    expect(posts).toEqual([]);
  });
});

describe('machine checks (guide-in-ask board 02 ③)', () => {
  const OFFER: GuideCheckOffer = {
    machineId: 'r-build',
    machine: 'build-box',
    unavailable: null,
    items: [
      { name: 'runner-log', label: 'Runner log', note: 'The last 200 lines. Paths, names and keys removed on build-box.', selected: true },
      { name: 'engine', engine: 'claude', label: 'Claude Code', note: 'Installed version, and signed in or not.', selected: true },
      { name: 'workspace', workspaceId: 'w-shop', label: 'Workspace folder · shop', note: 'Exists, writable, git status. No file contents.', selected: false },
    ],
  };
  const PROPOSED = [
    said('user', 'Why do sessions on build-box fail?'),
    { ...said('assistant', "Orbit's own view of build-box looks healthy, so the cause is probably on the machine."), card: { kind: 'check-machine' as const, offer: OFFER } },
  ];
  const check = (state: GuideCheck['state'], over: Partial<GuideCheck> = {}): GuideCheck => ({
    id: 'c-1', machineId: 'r-build', machine: 'build-box', state, askedAt: '2026-11-26T10:01:00.000Z',
    collectedAt: state === 'collecting' ? null : '2026-11-26T10:02:00.000Z',
    results: state === 'collecting' ? [] : [
      { name: 'runner-log', label: 'Runner log', lines: ['runner started', 'spawn claude: exit 1 · cannot write [path]/.claude/settings.json: read-only file system'] },
      { name: 'engine', engine: 'claude', label: 'Claude Code', facts: { installed: true, version: '2.4.1', signedIn: true } },
      { name: 'workspace', workspaceId: 'w-shop', label: 'Workspace folder · shop', refused: 'this workspace has no folder on this machine' },
    ],
    ...over,
  });
  const card = () => pane().querySelector<HTMLElement>('[data-guide-card="check-machine"]');

  it('the offer lists what the machine can collect, says where it goes, and Collect asks for the ticked checks only', async () => {
    ask(PROPOSED);
    doors = (url, init) => {
      if (url !== '/api/help/ask/s-ask/checks' || init?.method !== 'POST') return null;
      ask(PROPOSED, 'answered', [check('collecting')]);
      return [201, conversation.checks[0]];
    };
    await mount('/', { askSession: 's-ask' });
    expect(card()!.querySelector('.guide-card-head')!.textContent).toBe('Check build-box');
    expect([...card()!.querySelectorAll('.guide-check-item')].map((row) => [
      row.querySelector('.guide-card-title')!.textContent, row.querySelector<HTMLInputElement>('input')!.checked,
    ])).toEqual([['Runner log', true], ['Claude Code', true], ['Workspace folder · shop', false]]);
    expect(card()!.textContent).toContain('You see the result before anything is sent. Then it goes to the model this Orbit server uses.');
    expect(posts).toEqual([]);

    // Unticking the engine: it is not asked for.
    await click(card()!.querySelectorAll<HTMLInputElement>('input')[1]);
    await click(button('Collect')!);
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/checks', body: { machineId: 'r-build', probes: [{ name: 'runner-log' }] } }]);
    expect(card()).toBeNull();
    expect(pane().querySelector('[data-guide-check-state="collecting"]')!.textContent).toContain('Collecting from build-box…');
  });

  it('Cancel puts the offer away and asks the machine nothing', async () => {
    ask(PROPOSED);
    await mount('/', { askSession: 's-ask' });
    await click(button('Cancel')!);
    expect(card()).toBeNull();
    expect(posts).toEqual([]);
  });

  it('a machine that is offline, or whose runner cannot collect yet, says so and offers nothing to collect', async () => {
    for (const [unavailable, title, detail] of [
      ['offline', 'build-box is offline', 'It can only be checked while it is connected. Start it, then try again.'],
      ['outdated', 'build-box needs an update first', "Its runner can't collect checks yet. It updates itself; try again in a few minutes."],
    ] as const) {
      ask([PROPOSED[0], { ...PROPOSED[1], card: { kind: 'check-machine', offer: { ...OFFER, unavailable } } }]);
      await mount('/', { askSession: 's-ask' });
      const notice = pane().querySelector<HTMLElement>(`[data-guide-check-unavailable="${unavailable}"]`)!;
      expect([notice.querySelector('.guide-card-title')!.textContent, notice.querySelector('.guide-card-note')!.textContent]).toEqual([title, detail]);
      expect(button('Collect')).toBeUndefined();
      await act(async () => root!.unmount());
      root = null;
      container.remove();
    }
  });

  it('what was collected is read first: each check opens in full, and nothing is sent until Send to the assistant', async () => {
    ask(PROPOSED, 'answered', [check('collected', { collectedAt: new Date(2026, 10, 26, 2, 25).toISOString() })]);
    doors = (url, init) => {
      if (url !== '/api/help/ask/s-ask/checks/c-1/send' || init?.method !== 'POST') return null;
      ask([...PROPOSED, said('user', 'Here are the checks build-box collected. What do they show?')], 'working', [check('sent')]);
      return [200, conversation];
    };
    await mount('/', { askSession: 's-ask' });
    expect(card()).toBeNull();
    const collected = pane().querySelector<HTMLElement>('[data-guide-check-state="collected"]')!;
    expect(collected.querySelector('.guide-check-heading')!.textContent).toBe('Collected from build-box · 2:25 AM');
    const rows = [...collected.querySelectorAll<HTMLElement>('.guide-check-result')];
    expect(rows.map((row) => [row.querySelector('.guide-card-title')!.textContent, row.querySelector('.guide-card-note')!.textContent])).toEqual([
      ['Runner log · 2 lines', 'spawn claude: exit 1 · cannot write [path]/.claude/settings.json: read-only file system'],
      ['Claude Code', 'installed: yes · version: 2.4.1 · signed in: yes'],
      ['Workspace folder · shop', 'this workspace has no folder on this machine'],
    ]);
    // View opens the whole of a check; one the machine refused has nothing to open.
    expect(rows[2].querySelector('button')).toBeNull();
    await click(rows[0].querySelector<HTMLElement>('button')!);
    expect(rows[0].querySelector('.guide-check-lines')!.textContent).toBe(
      'runner started\nspawn claude: exit 1 · cannot write [path]/.claude/settings.json: read-only file system',
    );
    expect(posts).toEqual([]);

    await click(button('Send to the assistant')!);
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/checks/c-1/send', body: undefined }]);
    const sent = pane().querySelector<HTMLElement>('[data-guide-check-state="sent"]')!;
    expect(sent.querySelector('.guide-check-heading')!.textContent).toMatch(/^Sent to the assistant from build-box · /u);
    expect(button('Send to the assistant')).toBeUndefined();
    expect(button('Discard')).toBeUndefined();
    expect([...pane().querySelectorAll('.help-ask-question')].at(-1)!.textContent).toBe('Here are the checks build-box collected. What do they show?');
  });

  it('Discard drops what was collected, and the offer is there to collect again', async () => {
    ask(PROPOSED, 'answered', [check('collected')]);
    doors = (url, init) => {
      if (url !== '/api/help/ask/s-ask/checks/c-1/discard' || init?.method !== 'POST') return null;
      ask(PROPOSED, 'answered', [check('discarded', { results: [] })]);
      return [200, conversation.checks[0]];
    };
    await mount('/', { askSession: 's-ask' });
    await click(button('Discard')!);
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/checks/c-1/discard', body: undefined }]);
    expect(pane().querySelector('[data-guide-check-state]')).toBeNull();
    expect(card()).not.toBeNull();
  });
});

describe('action cards (guide-in-ask board 02 ①)', () => {
  const SETTING: GuideActionCard = {
    id: 'a-1', kind: 'change-setting', state: 'pending', title: 'Change a setting',
    reason: "your account can't use Opus 5.5 right now, so new sessions fail at start.", decidedAt: null,
    setting: { key: 'modelRouting', title: 'Model routing', path: '/settings/model-routing', link: 'orbit-settings:modelRouting', from: true, to: false },
  };
  const RESEND: GuideActionCard = {
    id: 'a-2', kind: 'resend-message', state: 'pending', title: 'Re-send the last message', reason: '', decidedAt: null,
    resend: { sessionId: 's-run', sessionTitle: 'Fix the login redirect', text: 'Fix the login redirect on the account page and run the tests.' },
  };
  /** An Ask whose answer proposed `action`, as the server reads it back. */
  const proposed = (action: GuideActionCard) => {
    ask([
      said('user', "Why won't new sessions start?"),
      { ...said('assistant', 'Your last 3 sessions stopped at their first turn.'), card: { kind: action.kind, actionId: action.id } },
    ]);
    conversation = { ...conversation, actions: [action] };
  };
  const card = () => pane().querySelector<HTMLElement>('[data-guide-action]');
  /** The decision door answers with the Ask, its card decided. */
  const decides = (what: 'approve' | 'dismiss', action: GuideActionCard, state: GuideActionCard['state']) => {
    doors = (url, init) => {
      if (url === '/api/users/me/preferences' && init?.method === 'PATCH') {
        return [200, { id: 'u1', email: 'ada@example.com', name: 'Ada', createdAt: '', role: 'MEMBER', preferences: JSON.parse(String(init.body)) }];
      }
      if (url !== `/api/help/ask/s-ask/actions/${action.id}/${what}` || init?.method !== 'POST') return null;
      conversation = { ...conversation, actions: [{ ...action, state, decidedAt: new Date(2026, 10, 26, 14, 6).toISOString() }] };
      return [200, conversation];
    };
  };

  it("a setting card is the server's words with the guide's reason apart, and changes nothing until Approve", async () => {
    proposed(SETTING);
    decides('approve', SETTING, 'approved');
    await mount('/', { askSession: 's-ask' });
    expect(card()!.dataset.guideActionState).toBe('pending');
    expect(card()!.querySelector('.guide-card-head')!.textContent).toBe('Change a settingProposed by the assistant');
    expect(card()!.querySelector('.guide-card-title')!.textContent).toBe('Model routing On → Off');
    expect(card()!.textContent).toContain("The assistant's reason: your account can't use Opus 5.5 right now, so new sessions fail at start.");
    expect(posts).toEqual([]);

    await click(button('Approve')!);
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/actions/a-1/approve', body: undefined }]);
    expect(card()!.dataset.guideActionState).toBe('approved');
    expect(card()!.querySelector('.guide-card-head')!.textContent).toBe('✓ Changed');
    expect(card()!.querySelector('.guide-card-title')!.textContent).toBe('Model routing Off');
    expect(card()!.textContent).toContain('Approved by you · 2:06 PM');
    expect(card()!.querySelector('a')!.textContent).toBe('Open in Settings');
    expect(button('Approve')).toBeUndefined();

    // Undo is the owner's own save of the value the card replaced.
    const saves: unknown[] = [];
    const answer = doors;
    doors = (url, init) => {
      if (url === '/api/users/me/preferences') saves.push(JSON.parse(String(init?.body)));
      return answer(url, init);
    };
    await click(button('Undo')!);
    expect(saves).toEqual([{ modelRouting: true }]);
    expect(card()!.textContent).toContain('Undone');
  });

  it('Dismiss declines the card, and it says nothing was changed', async () => {
    proposed(SETTING);
    decides('dismiss', SETTING, 'dismissed');
    await mount('/', { askSession: 's-ask' });
    await click(button('Dismiss')!);
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/actions/a-1/dismiss', body: undefined }]);
    expect(card()!.textContent).toContain('Dismissed. Nothing was changed.');
    expect(button('Approve')).toBeUndefined();
  });

  it('a card whose setting moved offers nothing to approve', async () => {
    proposed({ ...SETTING, state: 'stale' });
    await mount('/', { askSession: 's-ask' });
    expect(card()!.textContent).toContain('This setting changed since it was proposed. Nothing was changed.');
    expect(button('Approve')).toBeUndefined();
    expect(button('Dismiss')).toBeUndefined();
  });

  it('a re-send card names the session and the message, and sends only on Re-send', async () => {
    proposed(RESEND);
    decides('approve', RESEND, 'approved');
    await mount('/', { askSession: 's-ask' });
    expect(card()!.querySelector('.guide-card-head')!.textContent).toBe('Re-send the last messageProposed by the assistant');
    expect(card()!.querySelector('.guide-card-title')!.textContent).toBe('Fix the login redirect');
    expect(card()!.querySelector('.guide-card-quote')!.textContent).toBe('Fix the login redirect on the account page and run the tests.');
    expect(card()!.textContent).not.toContain("The assistant's reason");
    expect(posts).toEqual([]);
    await click(button('Re-send')!);
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/actions/a-2/approve', body: undefined }]);
    expect(card()!.querySelector('.guide-card-head')!.textContent).toBe('✓ Sent again');
    expect(button('Undo')).toBeUndefined();
  });

  it('a command card copies its command and asks the server nothing', async () => {
    ask([
      said('user', 'Codex is signed out on build-box.'),
      {
        ...said('assistant', 'Sign Codex in again on the machine.'),
        card: { kind: 'copy-command' as const, title: 'Sign Codex in again on build-box', command: 'codex login --device-auth', note: 'Run it in a terminal on build-box. Nothing is changed from here.' },
      },
    ]);
    const copied: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (text: string) => void copied.push(text) } });
    await mount('/', { askSession: 's-ask' });
    const command = pane().querySelector<HTMLElement>('[data-guide-card="copy-command"]')!;
    expect(command.querySelector('.guide-card-head')!.textContent).toBe('Sign Codex in again on build-box');
    expect(command.querySelector('.guide-command')!.textContent).toBe('codex login --device-auth');
    expect(command.textContent).toContain('Run it in a terminal on build-box. Nothing is changed from here.');
    await click(button('Copy command')!);
    expect(copied).toEqual(['codex login --device-auth']);
    expect(button('Copied')).toBeDefined();
    expect(posts).toEqual([]);
  });
});

describe("the time on the panel's cards", () => {
  it.each([
    ['en', '2:25 AM'],
    ['zh-Hans', '02:25'],
  ])('in %s, is %s on the reply, feedback, collected checks and applied change cards', async (language, time) => {
    const at = new Date(2026, 10, 26, 2, 25).toISOString();
    const report = { askId: 's-ask', feedbackId: 'f-time', title: 'Merge spins', status: 'planned' as const };
    ask(
      [
        said('user', 'Reply?'), { ...said('assistant', 'Reply.'), card: { kind: 'reply-feedback', replyId: 'p-time', feedbackId: null, note: 'It works.' } },
        said('user', 'Report?'), { ...said('assistant', 'Report.'), card: { kind: 'send-feedback', feedbackId: 'f-time', feedback: 'bug', title: 'Merge spins', report: 'It spins' } },
        said('user', 'Change?'), { ...said('assistant', 'Change.'), card: { kind: 'change-setting', actionId: 'a-time' } },
      ],
      'answered',
      [{ id: 'c-time', machineId: 'r-build', machine: 'build-box', state: 'collected', askedAt: AT, collectedAt: at, results: [] }],
    );
    conversation = {
      ...conversation,
      replies: [{ id: 'p-time', state: 'sent', note: 'It works.', report, choices: [], sentAt: at }],
      feedback: [{ id: 'f-time', state: 'sent', feedback: 'bug', title: 'Merge spins', report: 'It spins', attachmentIds: [], receivable: true, sentAt: at, status: 'new', updates: [] }],
      actions: [{ id: 'a-time', kind: 'change-setting', state: 'approved', title: 'Model routing On → Off', reason: '', decidedAt: at, setting: { key: 'modelRouting', title: 'Model routing', path: '/settings/model-routing', link: 'orbit-settings:modelRouting', from: true, to: false } }],
    };
    if (language !== 'en') {
      localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, language);
      doors = (url) => (url === '/api/users/me' ? [200, { id: 'u1', email: 'ada@example.com', name: 'Ada', createdAt: '', role: 'MEMBER', preferences: { uiLanguage: language } }] : null);
    }
    await mount('/', { askSession: 's-ask' });
    const shown = (selector: string) => pane().querySelector(selector)?.textContent?.match(/\d+:\d\d( [AP]M)?/u)?.[0];
    for (const selector of ['[data-guide-reply="sent"] .guide-card-tag', '.guide-feedback-when', '.guide-check-heading', '[data-guide-action]']) {
      await vi.waitFor(() => expect(shown(selector), selector).toBe(time));
    }
  });
});

describe('the shared SessionComposer (guide-in-ask §4.8, board 07 part 5)', () => {
  const readWebFile = (rel: string) => {
    for (const candidate of [resolve(process.cwd(), rel), resolve(process.cwd(), 'src/web', rel)]) {
      try {
        return readFileSync(candidate, 'utf8');
      } catch {
        // try next root
      }
    }
    throw new Error(`could not read ${rel}`);
  };

  function typeText(textarea: HTMLTextAreaElement, value: string) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('keeps a new question and its removed context chip through host changes, while new conversations start blank', async () => {
    await mount('/settings/machines');
    const original = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(original, 'Draft for this question'));
    await click(button('Remove Settings → Machines')!);
    expect(pane().querySelector('[data-help-ask-chip]')).toBeNull();

    await act(async () => setColumnHost(true));
    await settle();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Draft for this question');
    expect(pane().querySelector('[data-help-ask-chip]')).toBeNull();
    await act(async () => setColumnHost(false));
    await settle();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Draft for this question');
    expect(pane().querySelector('[data-help-ask-chip]')).toBeNull();

    await click(button('Past conversations')!);
    await click(button('New conversation')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
    expect(pane().querySelector('[data-help-ask-chip]')).not.toBeNull();
  });

  it('keeps an unsent follow-up with its conversation through host changes and does not show it in another conversation', async () => {
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await mount('/sessions/s-1', { askSession: 's-ask' });
    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Follow-up draft'));
    await act(async () => setColumnHost(true));
    await settle();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Follow-up draft');

    await click(container.querySelector<HTMLElement>('[data-testid="select-other-ask"]')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
    await click(container.querySelector<HTMLElement>('[data-testid="select-original-ask"]')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Follow-up draft');
  });

  it('keeps a handed-over question through a host move without restoring it over later edits', async () => {
    await mount('/settings/machines', { query: 'Handed over question' });
    const textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea.value).toBe('Handed over question');
    await act(async () => typeText(textarea, 'Person edited this'));
    await act(async () => setColumnHost(true));
    await settle();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Person edited this');
  });

  it.each([
    ['new question', 'end', null, 11, 'hello world!!'],
    ['new question', 'middle', null, 5, 'hello!! world'],
    ['follow-up', 'end', 's-ask', 11, 'hello world!!'],
    ['follow-up', 'middle', 's-ask', 5, 'hello!! world'],
  ] as const)('restores the %s caret at the %s after its host moves', async (_kind, _position, askSession, caret, expected) => {
    if (askSession) ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await mount('/settings/machines', askSession ? { askSession } : undefined);
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'hello world'));
    textarea.setSelectionRange(caret, caret);
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true })));

    await act(async () => setColumnHost(true));
    await settle();
    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(caret);
    expect(textarea.selectionEnd).toBe(caret);
    await act(async () => {
      textarea.setRangeText('!!', textarea.selectionStart, textarea.selectionEnd, 'end');
      textarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '!!' }));
    });
    expect(textarea.value).toBe(expected);
  });

  it('restores a saved caret when the moved draft is focused later, without taking focus on the move', async () => {
    await mount('/settings/machines');
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'hello world'));
    textarea.setSelectionRange(5, 5);
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true })));
    const outside = document.createElement('button');
    outside.textContent = 'Outside';
    container.appendChild(outside);
    outside.focus();

    await act(async () => setColumnHost(true));
    await settle();
    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(document.activeElement).toBe(outside);
    textarea.focus();
    expect(textarea.selectionStart).toBe(5);
    expect(textarea.selectionEnd).toBe(5);
  });

  it('does not reset selection while the person selects or types without a host move', async () => {
    await mount('/settings/machines');
    const textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    const setSelectionRange = vi.spyOn(HTMLTextAreaElement.prototype, 'setSelectionRange');
    try {
      await act(async () => typeText(textarea, 'hello world'));
      textarea.setSelectionRange(7, 11, 'backward');
      setSelectionRange.mockClear();
      await act(async () => {
        textarea.dispatchEvent(new Event('select', { bubbles: true }));
        textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
        typeText(textarea, 'X');
      });
      expect(setSelectionRange).not.toHaveBeenCalled();
    } finally {
      setSelectionRange.mockRestore();
    }
  });

  it('keeps a backward selection and its direction through a host move', async () => {
    await mount('/settings/machines');
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'hello world'));
    textarea.setSelectionRange(7, 11, 'backward');
    await act(async () => {
      textarea.dispatchEvent(new Event('select', { bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    });

    await act(async () => setColumnHost(true));
    await settle();
    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea.selectionStart).toBe(7);
    expect(textarea.selectionEnd).toBe(11);
    expect(textarea.selectionDirection).toBe('backward');
  });

  it('keeps one new-question post in flight across a host move and ignores a second Enter', async () => {
    await mount('/settings/machines');
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'One question'));
    holdPost('/api/help/ask');
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await settle();
    expect(posts).toHaveLength(1);

    await act(async () => setColumnHost(true));
    await settle();
    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(pane().querySelector<HTMLButtonElement>('.composer-send')!.disabled).toBe(true);
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(posts).toHaveLength(1);
    await resolveHeldPost();
    expect(posts).toHaveLength(1);
  });

  it('keeps one follow-up in flight across a host move, ignores a second Enter, and keeps newer text on success', async () => {
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await mount('/sessions/s-1', { askSession: 's-ask' });
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'First follow-up'));
    holdPost('/api/help/ask/s-ask/messages');
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await settle();
    expect(posts).toHaveLength(1);

    await act(async () => setColumnHost(true));
    await settle();
    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(pane().querySelector<HTMLButtonElement>('.composer-send')!.disabled).toBe(true);
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(posts).toHaveLength(1);
    await act(async () => typeText(textarea, 'Newer follow-up'));
    await resolveHeldPost();
    expect(posts).toHaveLength(1);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Newer follow-up');
  });

  it('keeps a failed follow-up draft and lets it send again after a host move', async () => {
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await mount('/sessions/s-1', { askSession: 's-ask' });
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'Retry this follow-up'));
    holdPost('/api/help/ask/s-ask/messages');
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await settle();
    await act(async () => setColumnHost(true));
    await settle();
    await resolveHeldPost(503);

    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea.value).toBe('Retry this follow-up');
    expect(pane().querySelector<HTMLButtonElement>('.composer-send')!.disabled).toBe(false);
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await settle();
    expect(posts).toHaveLength(2);
    expect((posts[1].body as { content: string }).content).toBe('Retry this follow-up');
  });

  it('keeps drafts attached to conversations picked from History', async () => {
    historyList = { questions: [
      { id: 's-ask', title: 'Original question', origin: 'Machines', outcome: 'answered', createdAt: AT, sentTo: null },
      { id: 'other-ask', title: 'Other question', origin: 'Help', outcome: 'answered', createdAt: AT, sentTo: null },
    ] };
    ask([said('user', 'Original question'), said('assistant', 'Original answer.')], 'answered');
    await mount('/sessions/s-1', { askSession: 's-ask' });
    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Original draft'));
    await click(button('Past conversations')!);
    const rows = [...document.querySelectorAll<HTMLElement>('[data-guide-history] [data-help-question]')];
    await click(rows.find((row) => row.dataset.helpQuestion === 'other-ask')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Other draft'));
    await click(button('Past conversations')!);
    const again = [...document.querySelectorAll<HTMLElement>('[data-guide-history] [data-help-question]')];
    await click(again.find((row) => row.dataset.helpQuestion === 's-ask')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Original draft');
  });

  it('uses new question and article handoffs even when another draft exists, including the same question twice', async () => {
    await mount('/settings/machines');
    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Old draft'));
    await click(container.querySelector<HTMLElement>('[data-testid="handoff-question"]')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Handed-over question');
    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Edited handoff'));
    await click(container.querySelector<HTMLElement>('[data-testid="handoff-question"]')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Handed-over question');

    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Question draft'));
    await click(container.querySelector<HTMLElement>('[data-testid="handoff-article"]')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
    expect(pane().querySelector('[data-help-ask-chip]')?.textContent).toContain('Article: A machine shows Offline');
  });

  it('keeps a deleted handed-over question empty through a move and gives a different handed-over article its chip', async () => {
    await mount('/settings/machines', { query: 'Delete this handoff' });
    const textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, ''));
    await act(async () => setColumnHost(true));
    await settle();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');

    await click(container.querySelector<HTMLElement>('[data-testid="handoff-article"]')!);
    await click(button('Remove Article: A machine shows Offline')!);
    await click(container.querySelector<HTMLElement>('[data-testid="handoff-other-article"]')!);
    expect(pane().querySelector('[data-help-ask-chip]')?.textContent).toContain('Article: Add a second machine');
  });

  it('does not carry a new-question draft into Explain', async () => {
    await mount('/settings/machines');
    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Before explain'));
    await click(container.querySelector<HTMLElement>('[data-testid="explain-with-draft"]')!);
    expect(container.querySelector('[data-help-ask-session="s-ask"]')).not.toBeNull();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
    expect(posts[0]).toMatchObject({ url: '/api/help/ask', body: { content: 'Why?', surface: 'failure-card' } });
  });

  it('keeps a follow-up draft when the column host disappears', async () => {
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await mount('/sessions/s-1', { askSession: 's-ask' });
    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Follow-up before column closes'));
    await act(async () => setColumnHost(true));
    await settle();
    await act(async () => setColumnHost(false));
    await settle();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Follow-up before column closes');
  });

  it('does not let an in-flight reply replace New conversation or a newly reopened draft', async () => {
    await mount('/settings/machines');
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'Old in-flight question'));
    holdPost('/api/help/ask');
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await settle();
    await click(button('Past conversations')!);
    await click(button('New conversation')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
    await resolveHeldPost();
    expect(container.querySelector('[data-help-ask-session]')).toBeNull();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);

    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'Question before close'));
    holdPost('/api/help/ask');
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await settle();
    await click(button('Close assistant')!);
    await click(container.querySelector<HTMLElement>('[data-testid="open"]')!);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
    await act(async () => typeText(pane().querySelector<HTMLTextAreaElement>('textarea')!, 'Newer draft after reopening'));
    await resolveHeldPost();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
    expect(container.querySelector('[data-help-ask-session]')).toBeNull();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Newer draft after reopening');
  });

  it('shows a late answer after close when the panel has not reopened yet', async () => {
    await mount('/settings/machines');
    const textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, 'Question before close'));
    holdPost('/api/help/ask');
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await settle();
    await click(button('Close assistant')!);
    expect(container.querySelector<HTMLTextAreaElement>('[data-help-pane="ask"] textarea')).toBeNull();
    await resolveHeldPost();
    await settle();
    expect(container.querySelector<HTMLTextAreaElement>('[data-help-pane="ask"] textarea')).toBeNull();
    await click(container.querySelector<HTMLElement>('[data-testid="open"]')!);
    expect(container.querySelector('[data-help-ask-session="s-ask"]')).not.toBeNull();
  });

  it('reuses SessionComposer from WorkspaceView across the side panel, Getting started and help pages, with AskComposer gone', async () => {
    const helpAskTsx = readWebFile('src/components/help/HelpAsk.tsx');
    const helpAskCss = readWebFile('src/components/help/HelpAsk.css');
    const firstRunCss = readWebFile('src/components/FirstRunGuide.css');

    expect(helpAskTsx).toContain("import { SessionComposer, useComposerImages, type ComposerImage } from '../WorkspaceView'");
    expect(helpAskTsx.match(/<SessionComposer\b/g)).toHaveLength(2);
    expect(helpAskTsx).not.toContain('AskComposer');
    expect(helpAskTsx).not.toContain('help-ask-composer');
    expect(helpAskCss).not.toContain('.help-ask-composer');
    expect(helpAskCss).not.toContain('.help-ask-send');
    expect(firstRunCss).not.toContain('.help-ask-composer');
    expect(helpAskCss).toMatch(/\.help-ask-pane\s*>\s*\.composer-box\s*\{[^}]*margin:\s*8px 16px 16px;/);

    // 1. Assistant side panel (NewAsk and AskConversation)
    await mount('/settings/machines');
    expect(pane().querySelector('.composer-box .composer-field textarea.orbit-textarea')).not.toBeNull();
    expect(pane().querySelector('.composer-box .composer-mirror')).not.toBeNull();
    expect(pane().querySelector('.help-ask-composer')).toBeNull();
    await act(async () => root!.unmount());
    root = null;
    container.remove();

    // 2. Getting started (/guide, FirstRunGuide): draws SessionComposer and omits the page chip
    const fixture = JSON.parse(readWebFile('../shared/src/managed-runner-states.fixture.json')) as {
      states: { name: string; status: ManagedRunnerStatus }[];
    };
    const unmapped = fixture.states.find(({ status }) => status.runnerId === null && status.actions.canEnsure)!.status;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const guideClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root!.render(
        <QueryClientProvider client={guideClient}>
          <MemoryRouter initialEntries={['/guide']}>
            <FirstRunGuide managed={{ status: unmapped, display: managedRunnerDisplay(unmapped)! }} runners={[]} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(container.querySelector('.first-run-thread .composer-box textarea.orbit-textarea')).not.toBeNull();
    expect(container.querySelector('.first-run-thread [data-help-ask-chip]')).toBeNull();
    expect(container.querySelector('.first-run-thread .help-ask-readonly')?.textContent).toBe('Reads only · asks before changing');
    await act(async () => root!.unmount());
    root = null;
    container.remove();

    // 3. Help question page (/help/questions/:id, HelpQuestionPage): keeps .help-ask-head (not embedded)
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')]);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const helpClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root!.render(
        <QueryClientProvider client={helpClient}>
          <MemoryRouter initialEntries={['/help/questions/s-ask']}>
            <GuideProvider>
              <Routes>
                <Route path="/help/questions/:id" element={<HelpQuestionPage />} />
              </Routes>
            </GuideProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(container.querySelector('.help-questions-thread .composer-box textarea.orbit-textarea')).not.toBeNull();
    expect(container.querySelector('.help-questions-thread .help-ask-readonly')?.textContent).toBe('Reads only · asks before changing');
  });

  it('offers only text, images pasted or dropped, the context chip, the line beside Send and Send; model, mode, effort, the attachment picker, slash, references, Optimize and Stop neither appear nor act', async () => {
    doors = (url) => {
      if (url === '/api/users/me') {
        return [
          200,
          {
            id: 'u1',
            email: 'ada@example.com',
            name: 'Ada',
            createdAt: '',
            role: 'MEMBER',
            preferences: { promptOptimizer: true, translationEnabled: true, agentLanguage: 'en', userLanguage: 'zh-CN' },
          },
        ];
      }
      return null;
    };
    await mount('/settings/machines');
    const box = pane().querySelector<HTMLElement>('.composer-box')!;
    const textarea = box.querySelector<HTMLTextAreaElement>('textarea')!;

    // Only two buttons exist inside the composer: the context chip's remove button and Send.
    expect([...box.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Remove Settings → Machines',
      'Send',
    ]);
    expect(box.querySelector('[data-help-ask-chip]')).not.toBeNull();
    expect(box.querySelector('.help-ask-readonly')?.textContent).toBe('Reads only · asks before changing');

    // No model, mode, effort, attachment pickers, usage meters, Optimize, translation tag or Stop.
    for (const forbidden of [
      '.composer-model-chip',
      '.composer-model-pill',
      '.composer-model-effort',
      '.orbit-select',
      '.composer-pill-workspace',
      '.composer-attach-btn',
      'input[type="file"]',
      '.composer-optimize',
      '.composer-translation-tag',
      '.plan-usage',
      '.context-window',
      '[aria-label="Stop"]',
    ]) {
      expect(box.querySelector(forbidden), forbidden).toBeNull();
    }

    const fetchCallsBefore = vi.mocked(fetch).mock.calls.length;

    // Paste of a session URL does not turn into a chip.
    await act(async () => {
      const paste = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(paste, 'clipboardData', {
        value: { getData: (type: string) => (type === 'text/plain' ? 'https://orbit.example/sessions/12345' : ''), items: [] },
      });
      textarea.dispatchEvent(paste);
    });
    expect(box.querySelector('.composer-attach')).toBeNull();

    // `!` shell prefix, `/` slash commands, `@` mentions and `#` project/task references open no menu and make no queries.
    for (const sample of ['!ls -la', '/status', '@build-box', '#guide']) {
      await act(async () => typeText(textarea, sample));
      await settle();
      expect(box.classList.contains('composer-box-shell'), sample).toBe(false);
      expect(box.querySelector('.composer-shell-btn'), sample).toBeNull();
      expect(box.querySelector('.composer-slash-menu'), sample).toBeNull();
      expect(box.querySelector('.composer-ref-menu'), sample).toBeNull();
    }

    // Optimize keyboard shortcuts and Tab trigger no optimizer network request.
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'O', shiftKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'O', shiftKey: true, metaKey: true, bubbles: true, cancelable: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    await settle();
    const extraUrls = vi.mocked(fetch).mock.calls.slice(fetchCallsBefore).map(([u]) => String(u));
    expect(extraUrls).toEqual([]);

    // Pressing Enter on `/status` sends it literally to the Assistant rather than running a local session command.
    await act(async () => typeText(textarea, '/status'));
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: '/api/help/ask', body: { content: '/status' } });

    // While an answer is being written, Stop still never appears: Send simply disables.
    await act(async () => root!.unmount());
    root = null;
    container.remove();
    ask([said('user', 'Why is build-box offline?')], 'working');
    await mount('/', { askSession: 's-ask' });
    expect(pane().querySelector('[aria-label="Stop"]')).toBeNull();
    expect(pane().querySelector<HTMLButtonElement>('.composer-send')!.getAttribute('aria-label')).toBe('Send');
    expect(pane().querySelector<HTMLButtonElement>('.composer-send')!.disabled).toBe(true);
  });

  it('keeps Enter, Shift+Enter, IME composition guard, 4,000-character limit, working disable, failed-send draft retention and desktop focus on open', async () => {
    // Prefilled query over 4,000 chars is clamped, and opening the panel focuses the textarea.
    await mount('/settings/machines', { query: 'q'.repeat(HELP_ASK_QUESTION_CHARS + 250) });
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(document.activeElement).toBe(textarea);
    expect(textarea.maxLength).toBe(4_000);
    expect(textarea.value).toHaveLength(4_000);

    // Typing/pasting more than 4,000 chars clamps to 4,000.
    await act(async () => typeText(textarea, 'a'.repeat(4_500)));
    expect(textarea.value).toHaveLength(4_000);

    // Shift+Enter does not send; IME composition Enter does not send.
    await act(async () => typeText(textarea, 'Line one\nLine two'));
    await act(async () => {
      const shiftEnter = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
      textarea.dispatchEvent(shiftEnter);
      expect(shiftEnter.defaultPrevented).toBe(false);

      const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
      textarea.dispatchEvent(composingEnter);
      expect(composingEnter.defaultPrevented).toBe(false);
    });
    expect(posts).toEqual([]);
    expect(textarea.value).toBe('Line one\nLine two');

    // A failed initial send keeps the user's words in the box; once the server recovers, Enter sends and clears.
    doors = (url, init) => (url === '/api/help/ask' && init?.method === 'POST' ? [503, { message: 'DeepSeek unavailable' }] : null);
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(posts).toHaveLength(1);
    expect(textarea.value).toBe('Line one\nLine two');

    doors = () => null;
    ask([said('user', 'Line one\nLine two'), said('assistant', 'Here is why.')], 'answered');
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ url: '/api/help/ask', body: { content: 'Line one\nLine two' } });

    // Now inside AskConversation: focused once ready, follow-up failure keeps text, and working state disables the field & Enter.
    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(document.activeElement).toBe(textarea);
    await act(async () => typeText(textarea, 'Still failing after wake'));

    doors = (url, init) => (url === '/api/help/ask/s-ask/messages' && init?.method === 'POST' ? [503, { message: 'Temporary error' }] : null);
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(textarea.value).toBe('Still failing after wake');

    // Once follow-up succeeds, the conversation moves to `working`, text clears and the composer is disabled.
    doors = () => null;
    posts = [];
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/messages', body: { content: 'Still failing after wake' } }]);
    expect(textarea.value).toBe('');
    expect(textarea.disabled).toBe(true);
    expect(pane().querySelector<HTMLButtonElement>('.composer-send')!.disabled).toBe(true);

    // Pressing Enter while disabled does nothing.
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(posts).toHaveLength(1);
  });

  it('never steals focus from another textarea when an answer finishes, while returning focus if focus stayed on body or in the panel', async () => {
    ask([said('user', 'Why is build-box offline?')], 'working');
    await mount('/sessions/s-1', { askSession: 's-ask' });
    const otherTextarea = document.createElement('textarea');
    otherTextarea.setAttribute('aria-label', 'Session composer');
    container.appendChild(otherTextarea);
    otherTextarea.focus();
    expect(document.activeElement).toBe(otherTextarea);

    // The Assistant's answer arrives while the user is typing in the session's composer.
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: helpAskQuery('s-ask').queryKey });
    });
    await settle();
    expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
    expect(document.activeElement).toBe(otherTextarea);

    // Conversely, if focus stayed on body when an answer finishes, returning focus to the Assistant's box is allowed.
    const askTextarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    askTextarea.focus();
    await act(async () => typeText(askTextarea, 'And after that?'));
    await act(async () => {
      askTextarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(askTextarea.disabled).toBe(true);
    document.body.focus();

    ask(
      [
        said('user', 'Why is build-box offline?'),
        said('assistant', 'Wake build-box.'),
        said('user', 'And after that?'),
        said('assistant', 'Turn off sleep.'),
      ],
      'answered',
    );
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: helpAskQuery('s-ask').queryKey });
    });
    await settle();
    expect(document.activeElement).toBe(pane().querySelector<HTMLTextAreaElement>('textarea'));
  });

  it('does not focus on open on a touch device (coarse pointer)', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }));

    await mount('/settings/machines');
    expect(document.activeElement).not.toBe(pane().querySelector('textarea'));

    await act(async () => root!.unmount());
    root = null;
    container.remove();

    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await mount('/settings/machines', { askSession: 's-ask' });
    expect(document.activeElement).not.toBe(pane().querySelector('textarea'));
  });

  it('blocks Enter with Safari IME keyCode 229 and isComposing false from sending a half-written question', async () => {
    await mount('/settings/machines');
    const textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => typeText(textarea, '半分'));

    await act(async () => {
      const safariCommitEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        keyCode: 229,
        which: 229,
        isComposing: false,
        bubbles: true,
        cancelable: true,
      });
      textarea.dispatchEvent(safariCommitEnter);
      expect(safariCommitEnter.defaultPrevented).toBe(false);
    });
    await settle();
    expect(posts).toEqual([]);
    expect(textarea.value).toBe('半分');

    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    });
    await settle();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: '/api/help/ask', body: { content: '半分' } });
  });

  it('sends plain text on Enter after compositionstart with no compositionend when the box was disabled and re-enabled', async () => {
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await mount('/settings/machines', { askSession: 's-ask' });
    const textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;

    await act(async () => {
      textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });

    ask(
      [
        said('user', 'Why is build-box offline?'),
        said('assistant', 'Wake build-box.'),
        said('user', 'Follow-up'),
      ],
      'working',
    );
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: helpAskQuery('s-ask').queryKey });
    });
    await settle();
    expect(textarea.disabled).toBe(true);

    ask(
      [
        said('user', 'Why is build-box offline?'),
        said('assistant', 'Wake build-box.'),
        said('user', 'Follow-up'),
        said('assistant', 'Done.'),
      ],
      'answered',
    );
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: helpAskQuery('s-ask').queryKey });
    });
    await settle();
    expect(textarea.disabled).toBe(false);

    posts = [];
    await act(async () => typeText(textarea, 'Plain question after disable'));
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: false, bubbles: true, cancelable: true }));
    });
    await settle();
    expect(posts).toEqual([{ url: '/api/help/ask/s-ask/messages', body: { content: 'Plain question after disable' } }]);
  });

  it('moving an open NewAsk GuidePanel into and out of a column host never steals focus from a textarea or button, while opening from its button and moving with focus inside the panel still focus the box', async () => {
    await mount('/sessions/s-1');
    // Close and re-open with focus on the opener button itself (as in a real browser click).
    await click(button('Close assistant')!);
    const opener = container.querySelector<HTMLButtonElement>('[data-testid="open"]')!;
    opener.focus();
    expect(document.activeElement).toBe(opener);
    await click(opener);
    expect(document.activeElement).toBe(pane().querySelector('textarea'));

    const otherTextarea = document.createElement('textarea');
    otherTextarea.setAttribute('aria-label', 'Session composer');
    const sessionRowBtn = document.createElement('button');
    sessionRowBtn.type = 'button';
    sessionRowBtn.textContent = 'Session row';
    container.append(otherTextarea, sessionRowBtn);

    // 1. Focus on another textarea: host appears and disappears -> focus stays on otherTextarea.
    otherTextarea.focus();
    expect(document.activeElement).toBe(otherTextarea);
    await act(async () => setColumnHost(true));
    await settle();
    expect(container.querySelector('[data-testid="column-host"]')!.contains(pane())).toBe(true);
    expect(document.activeElement).toBe(otherTextarea);

    await act(async () => setColumnHost(false));
    await settle();
    expect(container.querySelector('[data-testid="column-host"]')).toBeNull();
    expect(document.activeElement).toBe(otherTextarea);

    // 2. Focus on a button outside the panel: host appears and disappears -> focus stays on sessionRowBtn.
    sessionRowBtn.focus();
    expect(document.activeElement).toBe(sessionRowBtn);
    await act(async () => setColumnHost(true));
    await settle();
    expect(container.querySelector('[data-testid="column-host"]')!.contains(pane())).toBe(true);
    expect(document.activeElement).toBe(sessionRowBtn);

    await act(async () => setColumnHost(false));
    await settle();
    expect(document.activeElement).toBe(sessionRowBtn);

    // 3. Focus inside the panel when host appears and disappears -> focus is restored to the remounted box.
    pane().querySelector<HTMLTextAreaElement>('textarea')!.focus();
    expect(document.activeElement).toBe(pane().querySelector('textarea'));
    await act(async () => setColumnHost(true));
    await settle();
    expect(container.querySelector('[data-testid="column-host"]')!.contains(pane())).toBe(true);
    expect(document.activeElement).toBe(pane().querySelector('textarea'));

    await act(async () => setColumnHost(false));
    await settle();
    expect(document.activeElement).toBe(pane().querySelector('textarea'));
  });

  it('moving an open answered AskConversation GuidePanel into and out of a column host never steals focus from a textarea or button, and keeps focus when it was inside the panel', async () => {
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await mount('/sessions/s-1', { askSession: 's-ask' });
    // Close and re-open from focused opener button on an answered conversation.
    await click(button('Close assistant')!);
    const opener = container.querySelector<HTMLButtonElement>('[data-testid="open"]')!;
    opener.focus();
    await click(opener);
    expect(document.activeElement).toBe(pane().querySelector('textarea'));

    const otherTextarea = document.createElement('textarea');
    otherTextarea.setAttribute('aria-label', 'Session composer');
    const sessionRowBtn = document.createElement('button');
    sessionRowBtn.type = 'button';
    sessionRowBtn.textContent = 'Session row';
    container.append(otherTextarea, sessionRowBtn);

    // 1. Focus on a button outside the panel (stepping through session rows): host appears & disappears -> focus stays on sessionRowBtn.
    sessionRowBtn.focus();
    expect(document.activeElement).toBe(sessionRowBtn);
    await act(async () => setColumnHost(true));
    await settle();
    expect(container.querySelector('[data-testid="column-host"]')!.contains(pane())).toBe(true);
    expect(document.activeElement).toBe(sessionRowBtn);

    await act(async () => setColumnHost(false));
    await settle();
    expect(document.activeElement).toBe(sessionRowBtn);

    // 2. Focus on another textarea outside the panel: host appears & disappears -> focus stays on otherTextarea.
    otherTextarea.focus();
    expect(document.activeElement).toBe(otherTextarea);
    await act(async () => setColumnHost(true));
    await settle();
    expect(container.querySelector('[data-testid="column-host"]')!.contains(pane())).toBe(true);
    expect(document.activeElement).toBe(otherTextarea);

    await act(async () => setColumnHost(false));
    await settle();
    expect(document.activeElement).toBe(otherTextarea);

    // 3. Focus inside the panel when host appears & disappears -> focus returns to the remounted box.
    pane().querySelector<HTMLTextAreaElement>('textarea')!.focus();
    expect(document.activeElement).toBe(pane().querySelector('textarea'));
    await act(async () => setColumnHost(true));
    await settle();
    expect(container.querySelector('[data-testid="column-host"]')!.contains(pane())).toBe(true);
    expect(document.activeElement).toBe(pane().querySelector('textarea'));

    await act(async () => setColumnHost(false));
    await settle();
    expect(document.activeElement).toBe(pane().querySelector('textarea'));
  });

  it('Up-arrow in the Assistant composer recalls nothing', async () => {
    for (const key of [
      'orbit.composerHistory:',
      'orbit.composerHistory:null',
      'orbit.composerHistory:undefined',
      'orbit.composerHistory:s-ask',
      'orbit.composerHistory:assistant',
      'orbit.composerHistory:guide',
    ]) {
      localStorage.setItem(key, JSON.stringify(['secret session prompt']));
    }

    await mount('/settings/machines');
    let textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea.value).toBe('');

    await act(async () => {
      const up = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      textarea.dispatchEvent(up);
      expect(up.defaultPrevented).toBe(false);
    });
    expect(textarea.value).toBe('');

    // Send a question and verify follow-up composer in AskConversation also recalls nothing on Up-arrow.
    ask([said('user', 'Why is build-box offline?'), said('assistant', 'Wake build-box.')], 'answered');
    await act(async () => typeText(textarea, 'Why is build-box offline?'));
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();

    textarea = pane().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea.value).toBe('');
    await act(async () => {
      const up = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      textarea.dispatchEvent(up);
      expect(up.defaultPrevented).toBe(false);
    });
    expect(textarea.value).toBe('');
  });

  // Board 09 part 3.
  describe('images pasted or dropped on it', () => {
    const png = (name: string, type = 'image/png') => new File(['bytes'], name, { type });
    let uploads = 0;
    beforeEach(() => {
      uploads = 0;
      URL.createObjectURL = () => 'blob:shot';
      URL.revokeObjectURL = () => {};
      doors = (url, init) => (url === '/api/attachments' && init?.method === 'POST' ? [201, { id: `img-${(uploads += 1)}` }] : null);
      const base = vi.mocked(fetch).getMockImplementation()!;
      // The upload is multipart: it is not one of the JSON posts.
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        const answer = init?.body instanceof FormData ? doors(String(url), init) : null;
        return answer ? new Response(JSON.stringify(answer[1]), { status: answer[0] }) : base(url, init);
      });
    });
    const box = () => pane().querySelector<HTMLElement>('.composer-box')!;
    const line = () => box().querySelector('.help-ask-readonly')?.textContent;
    const chips = () => box().querySelectorAll('.composer-attach');
    async function paste(...files: File[]) {
      await act(async () => {
        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
          value: { getData: () => '', items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })) },
        });
        box().querySelector('textarea')!.dispatchEvent(event);
      });
      await settle();
    }

    it('go with the question, and the line beside Send says where they go', async () => {
      await mount('/settings/machines');
      await paste(png('shot.png'));
      expect(chips()).toHaveLength(1);
      expect(line()).toBe("Reads your images · they go with a report");

      const drop = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [png('dropped.webp', 'image/webp')] } });
      await act(async () => box().dispatchEvent(drop));
      await settle();
      expect(drop.defaultPrevented).toBe(true);
      expect(chips()).toHaveLength(2);

      await act(async () => typeText(box().querySelector('textarea')!, 'The button does nothing'));
      await click(box().querySelector<HTMLElement>('.composer-send')!);
      expect(posts[0]).toMatchObject({ url: '/api/help/ask', body: { content: 'The button does nothing', attachmentIds: ['img-1', 'img-2'] } });
    });

    it('are at most four, and images only', async () => {
      await mount('/settings/machines');
      await paste(png('notes.txt', 'text/plain'));
      expect(chips()).toHaveLength(0);
      await paste(...['1', '2', '3', '4', '5'].map((n) => png(`${n}.png`)));
      expect(chips()).toHaveLength(4);
      expect(uploads).toBe(4);
      await click(box().querySelector<HTMLElement>('.composer-attach-remove')!);
      expect(chips()).toHaveLength(3);
      await paste(png('6.png'));
      expect(chips()).toHaveLength(4);
    });

    it('are kept in the person’s own account, whichever one the tab is in', async () => {
      localStorage.setItem('orbit_token', `x.${btoa(JSON.stringify({ sub: 'u1' }))}.x`);
      await mount('/settings/machines');
      await paste(png('shot.png'));
      const upload = vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/attachments')!;
      expect((upload[1]!.headers as Record<string, string>)[ACCOUNT_HEADER]).toBe('u1');
    });

    it('cannot be sent without words, and are shown in the question once sent', async () => {
      await mount('/settings/machines');
      await paste(png('shot.png'));
      expect(box().querySelector<HTMLButtonElement>('.composer-send')!.disabled).toBe(true);
      await act(async () => root!.unmount());
      root = null;
      container.remove();
      ask([{ ...said('user', 'It does nothing'), attachmentIds: ['img-1'] }, said('assistant', 'What did you expect?')]);
      await mount('/', { askSession: 's-ask' });
      expect(pane().querySelectorAll('.help-ask-question .help-ask-images > *')).toHaveLength(1);
    });
  });

  it('syncs personal FirstRunGuide step on ask and follow-up and suppresses the duplicate conversation header inline', async () => {
    const fixture = JSON.parse(readWebFile('../shared/src/managed-runner-states.fixture.json')) as {
      states: { name: string; status: ManagedRunnerStatus }[];
    };
    const unmapped = fixture.states.find(({ status }) => status.runnerId === null && status.actions.canEnsure)!.status;
    ask([said('user', 'Can I skip this step?'), said('assistant', 'Yes, press Skip for now.')]);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const guideClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root!.render(
        <QueryClientProvider client={guideClient}>
          <MemoryRouter initialEntries={['/guide#model']}>
            <FirstRunGuide managed={{ status: unmapped, display: managedRunnerDisplay(unmapped)! }} runners={[]} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(container.querySelector('[data-step="model"]')?.getAttribute('data-highlighted')).toBe('true');

    const firstInput = container.querySelector<HTMLTextAreaElement>('.first-run-thread textarea.orbit-textarea')!;
    await act(async () => typeText(firstInput, 'Can I skip this step?'));
    await click(container.querySelector<HTMLElement>('.first-run-thread .composer-send')!);
    expect(posts[0]).toMatchObject({
      url: '/api/help/ask',
      body: { content: 'Can I skip this step?', guide: { flow: 'personal', step: 'model' } },
    });

    const embeddedPane = container.querySelector('[data-help-ask-session="s-ask"]')!;
    expect(embeddedPane.hasAttribute('data-help-embedded')).toBe(true);
    expect(embeddedPane.querySelector('.help-ask-head')).toBeNull();

    // Advance to Step 2 (Skip for now) and follow up: the new step ('workspace') rides with the follow-up.
    const skipBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Skip for now')!;
    await click(skipBtn);
    expect(container.querySelector('[data-step="workspace"]')).not.toBeNull();
    ask([said('user', 'Can I skip this step?'), said('assistant', 'Yes.'), said('user', 'What folder?'), said('assistant', 'Pick any git repo.')]);
    const followInput = embeddedPane.querySelector<HTMLTextAreaElement>('textarea.orbit-textarea')!;
    await act(async () => typeText(followInput, 'What folder?'));
    await click(embeddedPane.querySelector<HTMLElement>('.composer-send')!);
    expect(posts[1]).toMatchObject({
      url: '/api/help/ask/s-ask/messages',
      body: { content: 'What folder?', guide: { flow: 'personal', step: 'workspace' } },
    });
  });
});
